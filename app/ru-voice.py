"""Private stdin/stdout worker. 16 kHz mono PCM and ordered microphone controls."""
import base64
import collections
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import sherpa_onnx as sherpa


class SmartTurn:
    """Smart Turn 3.2 CPU uses Whisper's 8-second, 80-band log-mel input."""

    def __init__(self, path):
        import onnxruntime as ort

        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.model = ort.InferenceSession(
            str(path), options, providers=["CPUExecutionProvider"]
        )
        self.window = np.hanning(401)[:-1].astype(np.float32)
        # Slaney mel scale, area-normalized triangular filters over 0..8 kHz.
        step = np.log(6.4) / 27
        mel = np.linspace(0, 15 + np.log(8) / step, 82)
        hz = np.where(mel < 15, mel * (200 / 3), 1000 * np.exp((mel - 15) * step))
        slopes = hz[:, None] - np.arange(201) * 40
        widths = np.diff(hz)[:, None]
        bands = np.maximum(0, np.minimum(-slopes[:-2] / widths[:-1], slopes[2:] / widths[1:]))
        self.filters = (bands * 2 / (widths[:-1] + widths[1:])).astype(np.float32)

    def probability(self, samples):
        audio = np.asarray(samples[-128000:], dtype=np.float32)
        audio = np.pad(audio, (128000 - len(audio), 0))
        audio = (audio - audio.mean()) / np.sqrt(audio.var() + 1e-7)
        frames = np.lib.stride_tricks.sliding_window_view(
            np.pad(audio, 200, mode="reflect"), 400
        )[:-1:160]
        power = np.abs(np.fft.rfft(frames * self.window)) ** 2
        log = np.log10(np.maximum(1e-10, self.filters @ power.T))
        features = (np.maximum(log, log.max() - 8) + 4) / 4
        inputs = {"input_features": features[None].astype(np.float32)}
        return self.model.run(None, inputs)[0].item()


model_path = Path("smart-turn-v3.2-cpu.onnx")
turn = SmartTurn(model_path) if model_path.is_file() else None

giga = os.getenv("MIMI_LOCAL_ASR") == "GigaAM"
if giga:
    import mlx.core as mx
    from gigaam_mlx import load_model

    mx.set_cache_limit(96 * 1024**2)
    weights = (Path.home() / ".cache/huggingface/hub/models--aystream--GigaAM-v4-e2e-rnnt-mlx"
               / "snapshots/d9bf6960e5987a19fc4d4b60544b61c509f4b6e4")
    recognizer, tokenizer = load_model("rnnt", repo_id=str(weights), dtype="float16")

    def new_stream():
        return recognizer.create_stream(tokenizer, future_context_ms=320)

    # Offline, bounded app audio only. This process cannot emit microphone events.
    if sys.argv[1:] == ["--clip"]:
        raw = sys.stdin.buffer.read(30 * 64000 + 1)
        if not raw or len(raw) > 30 * 64000 or len(raw) % 4:
            sys.exit(2)
        samples = np.frombuffer(raw, dtype="<f4")
        if not np.isfinite(samples).all():
            sys.exit(2)
        clip = new_stream()
        parts = []
        for pos in range(0, len(samples), 16000):
            part = clip.transcribe_partial(samples[pos:pos + 16000])
            if part:
                parts.append([pos // 16000, part])
        tail = clip.flush()
        if tail:
            parts.append([(len(samples) - 1) // 16000, tail])
        print(json.dumps(parts), flush=True)
        sys.exit(0)

    # Compile the Metal kernels before accepting the first microphone frame.
    warmup = new_stream()
    warmup.transcribe_partial(np.zeros(16000, dtype=np.float32))
    warmup.flush()
    del warmup
else:
    recognizer = sherpa.OnlineRecognizer.from_transducer(
        tokens="tokens.txt",
        encoder="encoder.int8.onnx",
        decoder="decoder.onnx",
        joiner="joiner.int8.onnx",
    )
    new_stream = recognizer.create_stream

config = sherpa.VadModelConfig()
config.silero_vad.model = "silero_vad.onnx"
config.silero_vad.min_speech_duration = 0.1
config.silero_vad.min_silence_duration = 0.4 if turn else 0.92
config.silero_vad.max_speech_duration = 185
vad = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=190)


def emit(event, text="", *extra):
    print(json.dumps([generation, event, text, *extra]), flush=True)


def decode(samples):
    if giga:
        return previous + stream.transcribe_partial(samples)
    stream.accept_waveform(16000, samples)
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    return recognizer.get_result(stream).strip()


def pause_blocks(text, probability):
    # Silero already waited ~400 ms. Each subsequent block is 32 ms.
    if giga:
        # Streaming text can still be incomplete. Use the acoustic turn score.
        return 56 if probability < 0.65 else 17
    if text in ("стоп", "остановись"):
        return 0
    if probability < 0.65 or text.endswith((
        " и", " а", " но", " что", " чтобы", " потому что", " чтобы ты",
        " если", " который", " которая", " которые", " например",
    )):
        return 56
    return 32 if len(text.split()) >= 20 else 17


# Only pass the exact endpointed utterance to the optional local second pass.
refine = os.getenv("MIMI_LOCAL_ASR") == "1"
utterance = bytearray()
generation = 0
# Keep the onset while Silero accumulates evidence. Feed every sample to the
# decoder at most once. Never submit the prefix of an overlong command.
prefix = collections.deque(maxlen=12)
buffer = b""
stream = None
held = False
remaining = None
emit("ready")
for line in sys.stdin.buffer:
    if line == b"\n":
        generation += 1
        vad.reset()
        prefix.clear()
        utterance.clear()
        buffer = b""
        stream = None
        held = False
        remaining = None
        continue
    if line == b"!hold\n":
        held = True
        remaining = None
        continue
    release = line == b"!release\n"
    if release:
        held = False
        if giga and stream is not None:
            # GigaAM has an explicit flush. Pad only the last partial VAD block.
            buffer = buffer.ljust(1024, b"\0")
        else:
            buffer += bytes(38400)
    else:
        buffer += base64.b64decode(line.strip(), validate=True)
    while len(buffer) >= 1024:
        samples = np.frombuffer(buffer[:1024], dtype="<i2").astype(np.float32) / 32768
        buffer = buffer[1024:]
        vad.accept_waveform(samples)
        if stream is None:
            prefix.append(samples)
            if not vad.is_speech_detected():
                continue
            emit("start")
            stream = new_stream()
            samples = np.concatenate(prefix)
            prefix.clear()
            previous = ""
            blocks = 0
            remaining = None
        blocks += 1
        if blocks > 180 * 16000 // 512:
            sys.exit("Speech limit reached")
        if refine:
            utterance.extend((samples * 32768).astype("<i2").tobytes())
        text = decode(samples)
        if not vad.empty():
            # A pause can belong to a larger utterance. Keep the same
            # decoder stream and generation across all intermediate pauses.
            if not held and not release:
                remaining = 0
                if turn:
                    probability = turn.probability(vad.front.samples)
                    remaining = pause_blocks(text, probability)
            vad.pop()
        elif vad.is_speech_detected():
            remaining = None
        elif remaining is not None:
            remaining -= 1
        if release:
            remaining = 0 if len(buffer) < 1024 else None
        if remaining == 0:
            # Drain the decoder's last context window without recording more.
            if giga:
                if release:
                    vad.reset()
                started = time.monotonic()
                transcript = (text + stream.flush()).strip()
                emit("final", transcript, None, round((time.monotonic() - started) * 1000))
            else:
                stream.input_finished()
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
                transcript = recognizer.get_result(stream).strip()
                if refine:
                    emit("final", transcript, base64.b64encode(utterance).decode("ascii"))
                    utterance.clear()
                else:
                    emit("final", transcript)
            stream = None
        elif text and text != previous:
            emit("partial", text)
            previous = text
