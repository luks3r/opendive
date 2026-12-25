"""Private stdin/stdout worker. 16 kHz mono PCM and ordered microphone controls."""
import base64
import collections
import json
import sys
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

recognizer = sherpa.OnlineRecognizer.from_transducer(
    tokens="tokens.txt",
    encoder="encoder.int8.onnx",
    decoder="decoder.onnx",
    joiner="joiner.int8.onnx",
)
config = sherpa.VadModelConfig()
config.silero_vad.model = "silero_vad.onnx"
config.silero_vad.min_speech_duration = 0.1
config.silero_vad.min_silence_duration = 0.4 if turn else 0.92
config.silero_vad.max_speech_duration = 185
vad = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=190)


def emit(event, text=""):
    print(json.dumps([generation, event, text]), flush=True)


def decode(samples):
    stream.accept_waveform(16000, samples)
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    return recognizer.get_result(stream).strip()


def pause_blocks(text, probability):
    # Silero already waited ~400 ms. Each subsequent block is 32 ms.
    if text in ("стоп", "остановись"):
        return 0
    if probability < 0.65 or text.endswith((
        " и", " а", " но", " что", " чтобы", " потому что", " чтобы ты",
        " если", " который", " которая", " которые", " например",
    )):
        return 56
    return 32 if len(text.split()) >= 20 else 17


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
            stream = recognizer.create_stream()
            samples = np.concatenate(prefix)
            prefix.clear()
            previous = ""
            blocks = 0
            remaining = None
        blocks += 1
        if blocks > 180 * 16000 // 512:
            sys.exit("Speech limit reached")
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
            stream.input_finished()
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            emit("final", recognizer.get_result(stream).strip())
            stream = None
        elif text and text != previous:
            emit("partial", text)
            previous = text
