#!/bin/bash
# Local experiment for macOS. No changes to the installed app or Whisper.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p vendor/ru-voice
cd vendor/ru-voice
models=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models
if [[ ! -f ru.tar.bz2 ]]; then
  curl -fLSs "$models/sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16.tar.bz2" -o ru.tar.bz2
fi
if [[ ! -f silero_vad.onnx ]]; then
  curl -fLSs "$models/silero_vad.onnx" -o silero_vad.onnx
fi
shasum -a 256 -c <<'HASHES'
6ba68a01ff3c5445aaf2d61e9b97b026f1149dcc9049d11af3f44f55176341d8  ru.tar.bz2
9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6  silero_vad.onnx
HASHES
tar -xjf ru.tar.bz2 --strip-components=1
if [[ ! -x venv/bin/python ]]; then
  uv venv --python 3.14 venv
fi
uv pip install --python venv/bin/python sherpa-onnx==2.0.4 numpy==2.5.5
