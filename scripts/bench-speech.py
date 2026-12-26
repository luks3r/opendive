"""Offline MLX comparison. Same synthetic 16 kHz PCM for every recognizer."""

import runpy
import statistics
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path

Recognizer = runpy.run_path(str(Path(__file__).with_name("live-worker.py")))[
    "Recognizer"
]
import mlx.core as mx
import numpy as np


def synth(text, voice="Milena"):
    with tempfile.TemporaryDirectory() as d:
        path = str(Path(d) / "sample.wav")
        subprocess.run(
            ["say", "-v", voice, "-o", path, "--data-format=LEI16@16000", text],
            check=True,
        )
        with wave.open(path) as f:
            assert f.getframerate() == 16000 and f.getnchannels() == 1
            pcm = np.frombuffer(f.readframes(f.getnframes()), dtype="<i2")
        loud = np.flatnonzero(np.abs(pcm) > 250)
        return pcm[max(0, loud[0] - 1280) : loud[-1] + 1600].astype(np.float32) / 32768


def samples():
    return [
        synth("Мими, как думаешь, что это за штука? Посмотри внимательнее."),
        synth("Включи следующий шортс."),
        synth("Подожди, не первый, а предпоследний слева."),
        np.concatenate(
            [
                synth("Открой"),
                synth("YouTube Shorts", "Samantha"),
                synth("и посмотри, что там происходит."),
            ]
        ),
        synth("Compare DeepSeek and Apple Music.", "Samantha"),
        synth("Мими, открой YouTube Shorts и включи следующий ролик."),
    ]


def bench(key):
    audio = [mx.array(x) for x in samples()]
    print(key, "seconds", [round(x.size / 16000, 2) for x in audio])
    recognizer = Recognizer(key)
    model, options = recognizer.model, recognizer.options
    timings = []
    for trial in range(4):
        row = []
        for x in audio:
            start = time.monotonic()
            text = model.generate(x, **options).text.strip()
            mx.synchronize()
            ms = round((time.monotonic() - start) * 1000)
            row.append(ms)
            if not trial:
                print(ms, text, flush=True)
        if trial:
            timings.append(row)
    print(
        key,
        "warm_ms",
        [statistics.median(c) for c in zip(*timings)],
        "median",
        statistics.median(sum(timings, [])),
        "peak_GiB",
        round(mx.get_peak_memory() / 2**30, 2),
    )


if __name__ == "__main__":
    if sys.argv[1] == "stream":
        model = Recognizer("Nemotron").model
        data = samples()
        for delay in (80, 320, 560):
            for x in data:
                session = model.create_streaming_session(transcription_delay_ms=delay)
                words = []
                first = None
                t = time.monotonic()
                for i in range(0, len(x), 320):
                    session.feed(x[i : i + 320])
                    words.extend(session.step())
                    if first is None and "".join(words).strip():
                        first = (i + 320) // 16
                end = time.monotonic()
                session.close()
                while not session.done:
                    words.extend(session.step())
                print(
                    delay,
                    first,
                    round(1000 * (time.monotonic() - end)),
                    round(1000 * (time.monotonic() - t)),
                    "".join(words),
                    flush=True,
                )
    else:
        bench(sys.argv[1])
