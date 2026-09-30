#!/usr/bin/env bash
# Local speech-to-text for dictation on 127.0.0.1:9881 (reuses the GPT-SoVITS venv: faster-whisper + CUDA).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/../tts/GPT-SoVITS/.venv/bin/activate"
exec python "$here/server.py"
