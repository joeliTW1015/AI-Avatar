#!/usr/bin/env bash
# Convert a character's XPS rip into characters/<name>/model.vrm.
#   services/avatar/convert-xps.sh <character> [path/to/model.mesh.ascii or binary .mesh]
# Needs Blender (BLENDER=path, default ~/.local/opt/blender/blender). Output is gitignored.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
name="$1"
dir="$repo/characters/$name"
src="${2:-$({ ls "$dir"/source/xna/*.mesh.ascii "$dir"/source/xps/texts/*.mesh 2>/dev/null || true; } | head -1)}"
blender="${BLENDER:-$HOME/.local/opt/blender/blender}"
build="$dir/source/build"
mkdir -p "$build"
"$blender" -b --factory-startup --python "$here/xps_to_glb.py" -- "$src" "$build/$name.glb" "$name" 2>&1 | grep -E '^\[xps\]|Error|Traceback'
node "$here/glb_to_vrm.mjs" "$build/$name.glb" "$dir/model.vrm" "$(node -p "require('$dir/character.json').name")"
