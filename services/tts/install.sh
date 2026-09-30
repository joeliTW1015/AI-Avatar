#!/usr/bin/env bash
# Installs GPT-SoVITS into services/tts/GPT-SoVITS with a uv-managed venv (CUDA 12.8 wheels for RTX 50xx).
# Mirrors the upstream install.sh without conda. Re-runnable: finished steps are skipped.
#   --with-uvr5   also fetch UVR5 vocal-separation weights (~520 MB), needed by extract-voice.sh
set -euo pipefail
cd "$(dirname "$0")"

WITH_UVR5=false
for arg in "$@"; do
  case "$arg" in
    --with-uvr5) WITH_UVR5=true ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

HF="https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/main"
TORCH_INDEX="${TORCH_INDEX:-https://download.pytorch.org/whl/cu128}"

[ -d GPT-SoVITS ] || git clone --depth 1 https://github.com/RVC-Boss/GPT-SoVITS.git
cd GPT-SoVITS

[ -d .venv ] || uv venv --python 3.11 .venv
# shellcheck disable=SC1091
source .venv/bin/activate

echo "==> PyTorch ($TORCH_INDEX)"
uv pip install torch torchaudio --index-url "$TORCH_INDEX"
# The CUDA build of torchcodec needs NVIDIA NPP libs that aren't in the wheel set; the CPU build
# only decodes reference audio, which is plenty fast.
TORCH_MINOR=$(python -c "import torch; print('.'.join(torch.__version__.split('.')[:2]))")
case "$TORCH_MINOR" in
  2.11) uv pip install "torchcodec==0.11.*" --index-url https://pypi.org/simple ;;
  *) uv pip install torchcodec --index-url https://pypi.org/simple ;;
esac
echo "==> Python dependencies"
uv pip install -r extra-req.txt --no-deps
uv pip install -r requirements.txt

fetch_zip() { # url dest
  local tmp; tmp=$(mktemp --suffix=.zip)
  wget --tries=25 --wait=5 --read-timeout=40 -q --show-progress "$1" -O "$tmp"
  unzip -q -o "$tmp" -d "$2"
  rm -f "$tmp"
}

if [ ! -d GPT_SoVITS/pretrained_models/sv ]; then
  echo "==> Pretrained models"
  fetch_zip "$HF/pretrained_models.zip" GPT_SoVITS
fi
if [ ! -d GPT_SoVITS/text/G2PWModel ]; then
  echo "==> G2PW model (Chinese polyphones)"
  fetch_zip "$HF/G2PWModel.zip" GPT_SoVITS/text
fi

if $WITH_UVR5 && ! find tools/uvr5/uvr5_weights -mindepth 1 ! -name '.gitignore' | grep -q .; then
  echo "==> UVR5 weights"
  fetch_zip "$HF/uvr5_weights.zip" tools/uvr5
fi

PY_PREFIX=$(python -c "import sys; print(sys.prefix)")
if [ ! -d "$PY_PREFIX/nltk_data" ]; then
  echo "==> NLTK data"
  fetch_zip "$HF/nltk_data.zip" "$PY_PREFIX"
fi
JTALK=$(python -c "import os, pyopenjtalk; print(os.path.dirname(pyopenjtalk.__file__))")
if [ ! -d "$JTALK/open_jtalk_dic_utf_8-1.11" ]; then
  echo "==> Open JTalk dictionary"
  wget -q --show-progress "$HF/open_jtalk_dic_utf_8-1.11.tar.gz" -O - | tar -xz -C "$JTALK"
fi

python -c "import torch; print('torch', torch.__version__, 'cuda', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
echo "Done. Start the server with: services/tts/start.sh"
