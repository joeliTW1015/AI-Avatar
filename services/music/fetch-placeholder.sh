#!/usr/bin/env bash
# Fill the music library with a few placeholder tracks, one folder per category.
#   services/music/fetch-placeholder.sh [library-folder]   (default ~/AI_Avatar/Music)
# Music by Kevin MacLeod (incompetech.com), CC-BY 4.0 — credits are written to CREDITS.txt.
# Replace or add your own files any time: <library>/<Category>/<Title>.mp3
set -euo pipefail
lib="${1:-$HOME/AI_Avatar/Music}"

tracks=(
  "Piano|Gymnopedie No 1"
  "Piano|Meditation Impromptu 01"
  "Piano|Peaceful Desolation"
  "Chill|Bossa Antigua"
  "Chill|Lobby Time"
  "Chill|Wallpaper"
  "Ambient|Dreamer"
  "Ambient|Floating Cities"
  "Ambient|Calmant"
  "Upbeat|Carefree"
  "Upbeat|Easy Lemon"
  "Upbeat|Local Forecast - Elevator"
)

credits="$lib/CREDITS.txt"
mkdir -p "$lib"
for t in "${tracks[@]}"; do
  cat="${t%%|*}"
  title="${t#*|}"
  dst="$lib/$cat/$title.mp3"
  mkdir -p "$lib/$cat"
  if [ -f "$dst" ]; then
    echo "[music] $cat / $title: already there"
    continue
  fi
  echo "[music] $cat / $title"
  curl -fL --progress-bar -o "$dst.part" \
    "https://incompetech.com/music/royalty-free/mp3-royaltyfree/${title// /%20}.mp3"
  mv "$dst.part" "$dst"
done

{
  echo "Placeholder music by Kevin MacLeod (incompetech.com)"
  echo "Licensed under Creative Commons: By Attribution 4.0 — http://creativecommons.org/licenses/by/4.0/"
  echo
  for t in "${tracks[@]}"; do echo "\"${t#*|}\" Kevin MacLeod (incompetech.com)"; done
} >"$credits"
echo "[music] done → $lib"
