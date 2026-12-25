"""Private stdin/stdout worker. Only 16 kHz mono PCM enters this process."""
import base64
import collections
import json
import sys

import numpy as np
import sherpa_onnx as sherpa


recognizer = sherpa.OnlineRecognizer.from_transducer(
    tokens="tokens.txt",
    encoder="encoder.int8.onnx",
    decoder="decoder.onnx",
    joiner="joiner.int8.onnx",
)
config = sherpa.VadModelConfig()
config.silero_vad.model = "silero_vad.onnx"
config.silero_vad.min_speech_duration = 0.1
config.silero_vad.min_silence_duration = 0.92
config.silero_vad.max_speech_duration = 60
vad = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=65)


def emit(event, text=""):
    print(json.dumps([generation, event, text]), flush=True)


def decode(samples):
    stream.accept_waveform(16000, samples)
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    return recognizer.get_result(stream).strip()


generation = 0
# Keep the onset while Silero accumulates evidence. Feed every sample to the
# decoder at most once. Never submit the prefix of an overlong command.
prefix = collections.deque(maxlen=12)
buffer = b""
stream = None
emit("ready")
for line in sys.stdin.buffer:
    if line == b"\n":
        generation += 1
        vad.reset()
        prefix.clear()
        buffer = b""
        stream = None
        continue
    buffer += base64.b64decode(line, validate=False)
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
        blocks += 1
        if blocks > 30 * 16000 // 512:
            sys.exit("Speech limit reached")
        text = decode(samples)
        if not vad.empty():
            vad.pop()
            # Drain the decoder's last context window without recording more.
            stream.input_finished()
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            emit("final", recognizer.get_result(stream).strip())
            stream = None
        elif text and text != previous:
            emit("partial", text)
            previous = text
