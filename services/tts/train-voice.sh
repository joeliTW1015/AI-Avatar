#!/usr/bin/env bash
# Fine-tune GPT-SoVITS on characters/<name>/voice/dataset (made by extract-voice.sh).
#   services/tts/train-voice.sh <character> [extra train_voice.py args]
# Stop the TTS server first; training needs most of the GPU memory.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
name="$1"
shift

if ss -ltn 2>/dev/null | grep -q ':9880 '; then
  echo "The TTS server is running on :9880. Stop it (Ctrl+C in its terminal) and run this again." >&2
  exit 1
fi

cd "$here/GPT-SoVITS"
# shellcheck disable=SC1091
source .venv/bin/activate
python "$here/train_voice.py" --character-dir "$repo/characters/$name" --name "$name" "$@"
