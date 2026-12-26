#!/bin/bash
# Local experiment for macOS. No changes to the installed app or Whisper.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p vendor/ru-voice
cd vendor/ru-voice
models=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models
if [[ ! -f silero_vad.onnx ]]; then
  curl -fLSs "$models/silero_vad.onnx" -o silero_vad.onnx
fi
turn=smart-turn-v3.2-cpu.onnx
if [[ ! -f "$turn" ]]; then
  curl -fLSs "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/$turn" -o "$turn"
fi
shasum -a 256 -c <<'HASHES'
2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f  smart-turn-v3.2-cpu.onnx
9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6  silero_vad.onnx
HASHES
if [[ "${1:-}" == "--detectors-only" ]]; then exit 0; fi
if [[ ! -f ru.tar.bz2 ]]; then
  curl -fLSs "$models/sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16.tar.bz2" -o ru.tar.bz2
fi
echo '6ba68a01ff3c5445aaf2d61e9b97b026f1149dcc9049d11af3f44f55176341d8  ru.tar.bz2' | shasum -a 256 -c -
tar -xjf ru.tar.bz2 --strip-components=1
if [[ ! -x venv/bin/python ]]; then
  uv venv --python 3.14 venv
fi
uv pip install --python venv/bin/python sherpa-onnx==2.0.4 numpy==2.5.5 onnxruntime==1.32.0
