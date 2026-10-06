#!/usr/bin/env bash
# Build the CyberLife brand assets from the user's source images (game IP, personal use only,
# gitignored) in characters/_shared/brand/source/:
#   app-icon.png          the white rounded-square app icon (a screenshot of it)
#   logo-stack-black.png  hexagon + wordmark, black on white   -> cyberlife-logo.png (alpha mask)
#   logo-wide-white.png   hexagon beside the wordmark, white on the blue triangle wallpaper
#                                  -> cyberlife-logo-wide.png + cyberlife-mark.png (hexagon only)
# The app tints the masks with its own colours. The icon goes to apps/desktop/build/ + resources/.
#   services/brand/build-brand.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
python3 - "$repo" <<'PY'
import sys
from PIL import Image, ImageChops, ImageDraw

repo = sys.argv[1]
src = f'{repo}/characters/_shared/brand/source'
out = f'{repo}/characters/_shared/brand'
ink = (28, 36, 48)

def mask_png(alpha, path, pad=0):
    alpha = alpha.crop(alpha.getbbox())
    if pad:
        c = Image.new('L', (alpha.width + 2 * pad, alpha.height + 2 * pad), 0)
        c.paste(alpha, (pad, pad))
        alpha = c
    logo = Image.new('RGBA', alpha.size, ink + (0,))
    logo.putalpha(alpha)
    logo.save(path)
    print('wrote', path, logo.size)

def curve(a, lo, hi):
    return a.point(lambda v: 0 if v <= lo else 255 if v >= hi else int((v - lo) * 255 / (hi - lo)))

# Stack lockup: dark lines on white, upscaled 4x and re-sharpened.
g = Image.open(f'{src}/logo-stack-black.png').convert('L')
a = g.point(lambda v: 255 - v).resize((g.width * 4, g.height * 4), Image.LANCZOS)
mask_png(curve(a, 60, 190), f'{out}/cyberlife-logo.png', pad=8)

# Wide lockup: white on dark blue; the corner watermark is cropped away first.
im = Image.open(f'{src}/logo-wide-white.png').convert('RGB')
r = im.split()[0].crop((200, 700, 3650, 1450))
wide = curve(r, 70, 235)
mask_png(wide, f'{out}/cyberlife-logo-wide.png', pad=8)

# Mark: the hexagon alone, cut at the first empty gap of the wide lockup.
w = wide.crop(wide.getbbox())
cols = [w.crop((x, 0, x + 1, w.height)).getbbox() is not None for x in range(w.width)]
x = gap = 0
for i, on in enumerate(cols):
    gap = 0 if on else gap + 1
    if gap >= 60:  # the hexagon's own dashes have narrower gaps than the one before the text
        x = i - gap + 1
        break
mask_png(w.crop((0, 0, x, w.height)), f'{out}/cyberlife-mark.png', pad=8)

# App icon: the white rounded square, cut square, with our own antialiased rounded corners.
ic = Image.open(f'{src}/app-icon.png').convert('RGB')
mn = ImageChops.darker(ImageChops.darker(*ic.split()[:2]), ic.split()[2]).point(lambda v: 255 if v >= 250 else 0)
x0, y0, x1, y1 = mn.crop((0, 380, ic.width, 1100)).getbbox()
y0 += 380; y1 += 380
side = min(x1 - x0, y1 - y0)
cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
sq = ic.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side))
big = sq.resize((1024, 1024), Image.LANCZOS)
m = Image.new('L', (4096, 4096), 0)
ImageDraw.Draw(m).rounded_rectangle((0, 0, 4095, 4095), radius=int(4096 * 0.225), fill=255)
big.putalpha(m.resize((1024, 1024), Image.LANCZOS))
b = f'{repo}/apps/desktop/build'
for s in (16, 24, 32, 48, 64, 128, 256, 512):
    big.resize((s, s), Image.LANCZOS).save(f'{b}/icons/{s}x{s}.png')
big.resize((512, 512), Image.LANCZOS).save(f'{b}/icon.png')
big.resize((512, 512), Image.LANCZOS).save(f'{repo}/apps/desktop/resources/icon.png')
big.save(f'{b}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
big.save(f'{b}/icon.icns')
print('icon from', (x0, y0, x1, y1), '-> square', side)
PY
