#!/usr/bin/env bash
# Turn a big Gaussian-splat file into a streamed Spark LoD scene (.rad) in ~/AI_Avatar/Scenes/<slug>/.
#   services/scenes/build-lod.sh <file.ply|.spz|.sog|.splat|.ksplat|.zip> [slug] [name]
#   services/scenes/build-lod.sh --setup      # only install Rust and build the tool
# A .zip (superspl.at download) is unpacked first and its largest splat file used; its license.txt
# becomes the scene's credit. First run installs Rust (rustup, ~/.cargo) if missing and builds
# Spark's build-lod (rust/build-lod at the Spark version the app uses) in ~/.cache/ai-avatar/spark.
# The app runs this for imports over 200 MB. Override the scenes folder with AVATAR_SPLATS_DIR.
set -euo pipefail
SPARK_TAG=v2.3.1
cache="${XDG_CACHE_HOME:-$HOME/.cache}/ai-avatar"
spark="$cache/spark"
tool="$spark/rust/target/release/build-lod"
out_root="${AVATAR_SPLATS_DIR:-$HOME/AI_Avatar/Scenes}"
export PATH="$HOME/.cargo/bin:$PATH"

setup() {
  [ -x "$tool" ] && return
  if ! command -v cargo >/dev/null; then
    echo "[lod] installing Rust (rustup)…"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
  fi
  if [ ! -d "$spark/.git" ]; then
    echo "[lod] fetching Spark $SPARK_TAG…"
    mkdir -p "$cache"
    git clone --quiet --depth 1 --branch "$SPARK_TAG" https://github.com/sparkjsdev/spark "$spark"
  fi
  echo "[lod] building build-lod (a few minutes, once)…"
  cargo build --quiet --release --manifest-path "$spark/rust/build-lod/Cargo.toml"
}

if [ "${1:-}" = "--setup" ]; then
  setup
  echo "[lod] ready: $tool"
  exit 0
fi

src="${1:?usage: build-lod.sh <splat file or .zip> [slug] [name]}"
[ -f "$src" ] || { echo "[lod] no such file: $src" >&2; exit 1; }
base="$(basename "$src")"
stem="${base%.*}"
slug="${2:-$(printf '%s' "$stem" | tr 'A-Z' 'a-z' | sed -E 's/\([0-9]+\)//g; s/[^a-z0-9]+/-/g; s/^-+|-+$//g' | cut -c1-48)}"
name="${3:-$(printf '%s' "$stem" | sed -E 's/ *\([0-9]+\)$//')}"
dest="$out_root/$slug"
[ -e "$dest" ] && { echo "[lod] $dest already exists" >&2; exit 1; }

setup
# Downloaded files are data only: unpacked into a fresh folder of their own, never run.
work="$(mktemp -d "$cache/lod-XXXXXX")"
trap 'rm -rf "$work"' EXIT
license=""
case "${base,,}" in
  *.zip)
    echo "[lod] unpacking $base…"
    unzip -q "$src" -d "$work/src"
    input="$(find "$work/src" -maxdepth 2 -type f \( -iname '*.ply' -o -iname '*.spz' -o -iname '*.sog' -o -iname '*.splat' -o -iname '*.ksplat' \) -printf '%s\t%p\n' | sort -rn | head -1 | cut -f2)"
    [ -n "$input" ] || { echo "[lod] no single splat file in $base (a streamed lod-meta.json download? use its .ply)" >&2; exit 1; }
    [ -f "$work/src/license.txt" ] && license="$(cat "$work/src/license.txt")"
    ;;
  *)
    mkdir -p "$work/src"
    input="$work/src/$base"
    ln -s "$(realpath "$src")" "$input"
    [[ "${base,,}" == *.sog ]] && license="$(unzip -p "$src" license.txt 2>/dev/null || true)"
    ;;
esac

echo "[lod] building LoD for $(basename "$input")…"
start=$SECONDS
(cd "$work/src" && "$tool" --quality "$(basename "$input")")
rad="$(find "$work/src" -maxdepth 1 -name '*-lod.rad' | head -1)"
[ -n "$rad" ] || { echo "[lod] build-lod wrote no .rad" >&2; exit 1; }

# Credit for CC-BY scenes: "Title — Author, License (Source)"
credit=""
if [ -n "$license" ]; then
  field() { printf '%s\n' "$license" | sed -n "s/^$1: *//p" | head -1 | tr -d '\r'; }
  credit="$(field Title) — $(field Author | sed -E 's/ *\(.*//'), $(field License) ($(field Source))"
fi

mkdir -p "$dest"
mv "$rad" "$dest/scene.rad"
python3 - "$dest/scene.json" "$name" "$credit" <<'PY'
import json, sys
path, name, credit = sys.argv[1:4]
meta = {"name": name, "file": "scene.rad"}
if credit:
    meta["credit"] = credit
open(path, "w").write(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
PY
echo "[lod] done in $((SECONDS - start)) s → $dest ($(du -h "$dest/scene.rad" | cut -f1))"
