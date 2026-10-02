#!/usr/bin/env bash
# Download the stage's 3D scene backgrounds into assets/scenes/<id>/ (gitignored).
#   services/scenes/fetch-scenes.sh          # skips scenes already there
# 360° photos: Poly Haven (CC0) — the tonemapped JPG becomes bg.jpg (4096×2048) + thumb.jpg,
# the 1k .hdr lights her (env.hdr). Earth for the space station: NASA Visible Earth (public domain).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/assets/scenes"
mkdir -p "$out"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# scene id → Poly Haven asset
scenes=(
  "cafe comfy_cafe"
  "forest misty_pines"
  "lake lakeside"
  "valley kiara_1_dawn"
  "garden chinese_garden"
  "city-night shanghai_bund"
  "fireplace fireplace"
)

shrink() { # <src> <dst> <width> <quality>
  python3 - "$@" <<'PY'
import sys
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
src, dst, w, q = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert('RGB')
im.resize((w, w // 2), Image.LANCZOS).save(dst, quality=q, optimize=True, progressive=True)
PY
}

for entry in "${scenes[@]}"; do
  read -r id asset <<<"$entry"
  dir="$out/$id"
  if [ -f "$dir/bg.jpg" ] && [ -f "$dir/env.hdr" ]; then
    echo "[scenes] $id: already there"
    continue
  fi
  mkdir -p "$dir"
  echo "[scenes] $id ← Poly Haven $asset"
  files="$(curl -fsSL "https://api.polyhaven.com/files/$asset")"
  jpg_url="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["tonemapped"]["url"])' "$files")"
  hdr_url="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["hdri"]["1k"]["hdr"]["url"])' "$files")"
  curl -fL --progress-bar -o "$tmp/$id.jpg" "$jpg_url"
  curl -fL --progress-bar -o "$dir/env.hdr" "$hdr_url"
  shrink "$tmp/$id.jpg" "$dir/bg.jpg" 4096 85
  shrink "$tmp/$id.jpg" "$dir/thumb.jpg" 512 80
  rm -f "$tmp/$id.jpg"
done

space="$out/space-station"
mkdir -p "$space"
if [ ! -f "$space/earth.jpg" ]; then
  echo "[scenes] space-station ← NASA Visible Earth"
  curl -fL --progress-bar -o "$tmp/earth.jpg" \
    https://eoimages.gsfc.nasa.gov/images/imagerecords/73000/73909/world.topo.bathy.200412.3x5400x2700.jpg
  shrink "$tmp/earth.jpg" "$space/earth.jpg" 4096 88
  curl -fL --progress-bar -o "$space/clouds.jpg" \
    https://eoimages.gsfc.nasa.gov/images/imagerecords/57000/57747/cloud_combined_2048.jpg
fi

cat >"$out/CREDITS.txt" <<'EOF'
360° scene photos: Poly Haven (https://polyhaven.com), CC0 —
  comfy_cafe, misty_pines, lakeside, kiara_1_dawn, chinese_garden, shanghai_bund, fireplace
Earth and clouds: NASA Visible Earth (Blue Marble, Reto Stöckli / NASA GSFC), public domain
EOF
echo "[scenes] done → $out"
