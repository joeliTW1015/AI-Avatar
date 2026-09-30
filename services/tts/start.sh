#!/usr/bin/env bash
# Starts the GPT-SoVITS HTTP API on 127.0.0.1:9880 (the endpoint in characters/*/character.json).
set -euo pipefail
cd "$(dirname "$0")/GPT-SoVITS"
source .venv/bin/activate
exec python api_v2.py -a 127.0.0.1 -p "${PORT:-9880}" -c GPT_SoVITS/configs/tts_infer.yaml
