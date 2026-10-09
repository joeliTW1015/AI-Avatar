#!/usr/bin/env bash
# Download sample 3D scans (Gaussian splats, .spz) for the stage into ~/AI_Avatar/Scenes/<slug>/.
#   services/scenes/fetch-splats.sh          # skips scans already there
# The files are Spark's example assets (sparkjs.dev, World Labs) — personal use; see CREDITS.txt.
# Each scan gets a scene.json (name, Chinese aliases, dark, placement behind her); the app shows
# them in Settings › Background › 3D scans. Override the folder with AVATAR_SPLATS_DIR.
set -euo pipefail
out="${AVATAR_SPLATS_DIR:-$HOME/AI_Avatar/Scenes}"
mkdir -p "$out"

# slug | url | scene.json (placement tuned by eye with the stage camera; backdrop is filled in on first load)
scans=(
  "painted-bedroom|https://storage.googleapis.com/forge-dev-public/painted_bedroom.spz|{\"name\": \"Painted bedroom\", \"zh\": \"彩繪臥室、房間\", \"file\": \"scene.spz\", \"flip\": true, \"position\": [0, 1.45, 1], \"yaw\": 0, \"scale\": 1}"
  "fireplace-room|https://sparkjs.dev/assets/splats/fireplace.spz|{\"name\": \"Fireplace room\", \"zh\": \"壁爐、客廳\", \"dark\": true, \"file\": \"scene.spz\", \"flip\": true, \"position\": [0, 0.15, -6.5], \"yaw\": 0, \"scale\": 1}"
  "greyscale-room|https://storage.googleapis.com/forge-dev-public/marble-scenes/greyscale-room.spz|{\"name\": \"Greyscale room\", \"zh\": \"灰白房間、白色房間、極簡\", \"file\": \"scene.spz\", \"flip\": true, \"position\": [0, 1.45, 1], \"yaw\": 0, \"scale\": 1}"
  "valley-3d|https://sparkjs.dev/assets/splats/valley.spz|{\"name\": \"Valley\", \"zh\": \"山谷、小屋、草原\", \"file\": \"scene.spz\", \"flip\": true, \"position\": [0, 0.5, -3], \"yaw\": 4.71, \"scale\": 1}"
)

for entry in "${scans[@]}"; do
  IFS='|' read -r slug url json <<<"$entry"
  dir="$out/$slug"
  if [ -f "$dir/scene.spz" ] && [ -f "$dir/scene.json" ]; then
    echo "[splats] $slug: already there"
    continue
  fi
  mkdir -p "$dir"
  if [ ! -f "$dir/scene.spz" ]; then
    echo "[splats] $slug ← $url"
    curl -fL --retry 3 -o "$dir/scene.spz.part" "$url"
    mv "$dir/scene.spz.part" "$dir/scene.spz"
  fi
  printf '%s\n' "$json" >"$dir/scene.json"
done

cat >"$out/CREDITS.txt" <<'EOF'
Sample 3D scans downloaded by services/scenes/fetch-splats.sh — personal use only.
Spark example assets (https://sparkjs.dev, https://github.com/sparkjsdev/spark/blob/main/examples/assets.json):
  painted-bedroom  painted_bedroom.spz (World Labs)
  fireplace-room   fireplace.spz
  greyscale-room   greyscale-room.spz (World Labs)
  valley-3d        valley.spz
EOF
echo "[splats] done → $out"
