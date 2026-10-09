#!/usr/bin/env bash
# Extract a character voice from a video/audio URL or local file into characters/<name>/.
#   services/tts/extract-voice.sh <url-or-file> <character> [speaker-lang] [--calm] [--calm-weight W]
# Needs: services/tts/install.sh --with-uvr5, and yt-dlp for URLs (uv tool install yt-dlp).
# The downloaded audio stays in characters/<name>/voice/ (gitignored). Personal use only.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
src="$1"
name="$2"
lang="${3:-en}"
extra=("${@:4}")  # e.g. --calm, --calm-weight 0.5, --min-sim 0.5
char_dir="$repo/characters/$name"
voice_dir="$char_dir/voice"
mkdir -p "$voice_dir"

if [ -f "$src" ]; then
  raw="$(realpath "$src")"
else
  raw="$voice_dir/raw.wav"
  if [ ! -f "$raw" ]; then
    yt-dlp --js-runtimes node -f bestaudio -x --audio-format wav -o "$voice_dir/raw.%(ext)s" "$src"
  fi
fi

cd "$here/GPT-SoVITS"
# shellcheck disable=SC1091
source .venv/bin/activate
python "$here/extract_voice.py" --input "$raw" --out "$voice_dir" --character-dir "$char_dir" --speaker "$name" --lang "$lang" "${extra[@]}"
