#!/usr/bin/env bash
# Capture the avatar's face holding each expression and tile them into one image.
#   face_grid.sh [prefix] [expr ...]      (default: neutral aa oh ee blink happy sad surprised angry)
# Output: $SHOTS/<prefix>-grid.png (one small image to inspect instead of nine screenshots).
# Needs a built app (npx --prefix apps/desktop electron-vite build).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
drive="$here/../../avatar-app-verify/scripts/drive.mjs"
export SHOTS="${SHOTS:-/tmp/ai-avatar-shots}"
prefix="${1:-face}"
shift || true
exprs=("$@")
[ ${#exprs[@]} -eq 0 ] && exprs=(neutral aa oh ee blink happy sad surprised angry)
# Freeze the idle animation and auto-expressions, frame the face, then hold one expression per shot.
steps=$(python3 - "$prefix" "${exprs[@]}" <<'PY'
import json, sys
prefix, names = sys.argv[1], sys.argv[2:]
allx = ["aa","ih","ou","ee","oh","PP","FF","TH","DD","kk","CH","SS","RR","blink","blinkLeft","blinkRight","happy","sad",
        "surprised","angry","relaxed","uneasy","pensive","happyL","happyR","browUp","browUpL","browUpR","smirkL","smirkR"]
steps = [{"wait": 8000}, {"eval": "(()=>{const v=window.__viewer; v.idle&&v.idle.stop(); v.expr=null; v.followCursor=false; const h=v.head; "
         "v.camera.position.set(h.x,h.y+0.012,h.z+1.0); v.controls.target.set(h.x,h.y+0.002,h.z); v.controls.update(); return 1})()"}, {"wait": 1500}]
# "name@deg" also opens the jaw (FaceRig) by deg degrees; "neutral@deg" is the jaw alone.
for n in names:
    expr, _, deg = n.partition("@")
    jaw = deg if deg else "0"  # hold the jaw still (it would follow the welcome line otherwise)
    steps.append({"eval": f"(()=>{{const v=window.__viewer; for (const k of {json.dumps(allx)}) v.setExpressionOverride(k, k==={json.dumps(expr)}?1:0); if (v.faceRig) v.faceRig.debugJaw={jaw}; return 1}})()"})
    steps.append({"wait": 350, "shot": f"{prefix}-{n}", "crop": [0.2, 0.18, 0.42, 0.62]})
print(json.dumps(steps))
PY
)
node "$drive" "$steps" | grep -E "step failed|pageerror" || true

python3 - "$SHOTS" "$prefix" "${exprs[@]}" <<'EOF'
import sys
from PIL import Image, ImageDraw
shots, prefix, names = sys.argv[1], sys.argv[2], sys.argv[3:]
ims = [Image.open(f"{shots}/{prefix}-{n}.png") for n in names]
w, h = ims[0].size
cols = 3 if len(ims) > 4 else len(ims)
rows = (len(ims) + cols - 1) // cols
grid = Image.new("RGB", (w * cols, h * rows), "white")
for i, (im, n) in enumerate(zip(ims, names)):
    x, y = (i % cols) * w, (i // cols) * h
    grid.paste(im, (x, y))
    ImageDraw.Draw(grid).text((x + 6, y + 4), n, fill=(47, 143, 216))
grid.thumbnail((1400, 1600))
out = f"{shots}/{prefix}-grid.png"
grid.save(out)
print(out)
EOF
