#!/usr/bin/env bash
# Fetch the CyberLife logo (Detroit: Become Human — game IP, personal use only, gitignored) and
# turn it into an alpha mask the app tints with its own colours:
#   characters/_shared/brand/cyberlife-logo.png
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/characters/_shared/brand"
mkdir -p "$out"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
curl -fsSL -A "Mozilla/5.0" -o "$tmp" \
  "https://static.wikia.nocookie.net/detroit-become-human/images/9/93/CyberLife_Logo_DBH.jpg/revision/latest?cb=20180606035704"
python3 - "$tmp" "$out/cyberlife-logo.png" <<'PY'
import sys
from PIL import Image, ImageFilter
im = Image.open(sys.argv[1]).convert('L')
# The logo is dark on a light vignette: estimate the local background, keep what is darker.
bg = im.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(25))
W, H = im.size
a = Image.new('L', (W, H))
px, b, o = im.load(), bg.load(), a.load()
for y in range(H):
    for x in range(W):
        d = b[x, y] - px[x, y]
        v = 0 if d < 10 else min(255, int((d - 10) * 255 / 70))
        o[x, y] = v if v >= 40 else 0
a = a.crop(a.getbbox())
a = a.resize((a.width * 3, a.height * 3), Image.LANCZOS)
logo = Image.new('RGBA', a.size, (28, 36, 48, 0))
logo.putalpha(a)
logo.save(sys.argv[2])
PY
echo "[brand] $out/cyberlife-logo.png"
