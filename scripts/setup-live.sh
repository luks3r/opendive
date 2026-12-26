#!/bin/bash
# Apple Silicon, Homebrew and uv. Run before packaging OpenDive Dialog.
set -euo pipefail
cd "$(dirname "$0")/.."
base=vendor/live
mkdir -p "$base"
if [[ ! -x /opt/homebrew/bin/llama-server ]]; then
  brew install llama.cpp
fi
revision=f4da93e8a9299b9e92c1f7d9816175abf6799fe8
if [[ ! -d "$base/skyduplex" ]]; then
  git clone --no-checkout https://github.com/lose4578/skyduplex.git "$base/skyduplex"
  git -C "$base/skyduplex" checkout --detach "$revision"
fi
[[ "$(git -C "$base/skyduplex" rev-parse HEAD)" == "$revision" ]] || { echo "Expected SkyDuplex $revision" >&2; exit 1; }
python="$base/venv/bin/python"
if [[ ! -x "$python" ]]; then
  uv venv --python 3.12 "$base/venv"
fi
uv pip install --python "$python" torch==2.16.0 mlx-vlm==0.8.6 mlx-audio==0.6.13 websockets \
  sherpa-onnx==2.0.4 onnxruntime==1.32.0 \
  git+https://github.com/aystream/gigaam-mlx.git@3cc96995b7e5d8b5e427933f35b089670567eef6
"$python" -I - <<'PY'
from pathlib import Path
from runpy import run_path
from huggingface_hub import snapshot_download
cache = Path.home()/".cache/huggingface/hub"
for name, revision in run_path("scripts/live-worker.py")["ASR_MODELS"].values():
    snapshot_download("mlx-community/"+name, revision=revision, allow_patterns=["*.json","*.safetensors","*.model","*.txt","*.vocab"], cache_dir=cache, token=False)
for name, revision, files in [
    ("OpenIntelligenceNet/LFM3-Omni-2B-Uncensored","23b95a548729b23363732625d2f40f05f5c9a55f",
     ["*.json","*.jinja","*.safetensors"]),
    ("aystream/GigaAM-v4-e2e-rnnt-mlx","d9bf6960e5987a19fc4d4b60544b61c509f4b6e4",
     ["weights.safetensors","config.json","tokenizer.model"]),
    ("mlx-community/Qwen3.5-4B-MLX-4bit","32f3e8ecf65426fc3306969496342d504bfa13f3",
     ["*.json","*.jinja","*.safetensors"]),
    ("Traly/SkyDuplex-Qwen3.5-4B-GGUF","dc4890a9349b8cf28707a08ca8fbe76164da29b4",
     ["SkyDuplex-Qwen3.5-4B-Q4_K_M.gguf","mmproj-F16.gguf"]),
    ("IdanTayree/d1-2B-Desktop-OS-EN-HE-v4-MLX-8bit","82cf872d3cbde7c61f4456b2bbccdeddb0c0363b",
     ["*.json","*.jinja","model.safetensors"]),
    ("Uddipan242/LFM3-VL-2B-ComputerUse","1dfc0a563aec71135b42caf10df28d003149ffb5",
     ["gguf/LFM3-VL-2B-ComputerUse-Q4_K_M.gguf","gguf/mmproj-LFM3-VL-2B-ComputerUse-F16.gguf"]),
]:
    snapshot_download(name, revision=revision, allow_patterns=files, cache_dir=cache, token=False)
PY
