#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo "Dialog requires Apple Silicon." >&2; exit 1; }
bash scripts/setup-ru-voice.sh --detectors-only
base="$HOME/Library/Application Support/OpenDive Dialog/live"
python="$base/venv/bin/python"
if [[ ! -x "$python" ]]; then
  uv venv --python 3.12 "$base/venv"
fi
uv pip install --python "$python" sherpa-onnx==2.0.4 onnxruntime==1.32.0 huggingface_hub \
  git+https://github.com/aystream/gigaam-mlx.git@3cc96995b7e5d8b5e427933f35b089670567eef6
"$python" -I - <<'PY'
from pathlib import Path
from huggingface_hub import snapshot_download
from gigaam_mlx import load_model
snapshot_download("aystream/GigaAM-v4-e2e-rnnt-mlx",
    revision="d9bf6960e5987a19fc4d4b60544b61c509f4b6e4",
    allow_patterns=["weights.safetensors", "config.json", "tokenizer.model"],
    cache_dir=Path.home()/".cache/huggingface/hub", token=False)
PY
