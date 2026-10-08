#!/usr/bin/env bash
# Cut Detroit: Become Human's interface sounds out of YouTube uploads — game audio, personal use
# only, gitignored:
#   characters/_shared/sfx/<name>.ogg
# The notices (relationship, software instability, mission, unlock) come from AljilbaoX's
# chroma-key videos; the menu sounds (ui-*: hover, click, panels, toasts) from Jake Rutigliano's
# "Detroit Become Human - Menu sounds" (N6q0vsxHIGQ, ripped from the demo; no labels, so the
# picks below were matched by length, brightness and pitch direction).
# boot.ogg / shutdown.ogg are mixed from those clips (see the end). The app falls back to its
# synthesized sounds when a file is missing. Needs yt-dlp + ffmpeg.
# Re-running skips clips that already exist (FORCE=1 cuts them again).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$repo/characters/_shared/sfx"
mkdir -p "$out"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# name  video  start  end (seconds, from ffmpeg silencedetect)
CLIPS="
rel-up-big        FDQTS-NwCIs  0.40  2.10
rel-down-big      FDQTS-NwCIs  5.85  6.55
rel-up-small      TXmU66x1rmk  0.38  1.45
rel-down-small    TXmU66x1rmk  6.42  7.48
rel-state         Of8fxNq-5_M  0.56  1.52
path-good         Of8fxNq-5_M  6.58  8.02
path-bad          Of8fxNq-5_M  12.90 14.60
instability       pRWmZJHTU-4  0.90  2.50
mission-success   LHoamqv9cJc  0.95  2.80
mission-failed    LHoamqv9cJc  10.50 12.15
unlock            ugU1JCrMx3Q  2.68  3.70
ui-hover          N6q0vsxHIGQ  99.35  99.50
ui-click          N6q0vsxHIGQ  36.12  36.32
ui-tab            N6q0vsxHIGQ  69.38  69.70
ui-open           N6q0vsxHIGQ  85.30  86.60
ui-close          N6q0vsxHIGQ  102.00 102.90
ui-listen         N6q0vsxHIGQ  105.60 106.50
ui-unlisten       N6q0vsxHIGQ  108.65 109.60
ui-info           N6q0vsxHIGQ  6.40   7.10
ui-objective      N6q0vsxHIGQ  0.00   1.95
ui-complete       N6q0vsxHIGQ  8.85   10.80
ui-warn           N6q0vsxHIGQ  66.40  67.40
ui-alert          N6q0vsxHIGQ  91.85  92.85
"

audio() {
  local id="$1"
  if [ ! -f "$tmp/$id.wav" ]; then
    echo "[sfx] downloading $id" >&2
    yt-dlp -q --no-warnings -x --audio-format wav -o "$tmp/$id.%(ext)s" \
      "https://www.youtube.com/watch?v=$id" >&2 </dev/null
  fi
  echo "$tmp/$id.wav"
}

echo "$CLIPS" | while read -r name id from to; do
  [ -n "${name:-}" ] || continue
  dest="$out/$name.ogg"
  if [ -f "$dest" ] && [ -z "${FORCE:-}" ]; then continue; fi
  src="$(audio "$id")"
  case "$name" in
    ui-*)
      # Menu sounds are short (loudnorm needs seconds of audio): cut, then peak-normalize to
      # -6 dB with a longer fade so the menu's ambience under them doesn't stop abruptly.
      fade="$(awk "BEGIN { printf \"%.3f\", $to - $from - 0.08 }")"
      ffmpeg -nostdin -v error -y -ss "$from" -to "$to" -i "$src" \
        -af "afade=t=in:d=0.005,afade=t=out:st=$fade:d=0.08" "$tmp/cut.wav"
      peak="$(ffmpeg -nostdin -i "$tmp/cut.wav" -af volumedetect -f null - 2>&1 |
        sed -n 's/.*max_volume: \(-*[0-9.]*\) dB.*/\1/p')"
      gain="$(awk "BEGIN { printf \"%.1f\", -6 - ($peak) }")"
      ffmpeg -nostdin -v error -y -i "$tmp/cut.wav" -af "volume=${gain}dB" \
        -ar 48000 -c:a libvorbis -q:a 6 "$dest"
      ;;
    *)
      fade="$(awk "BEGIN { printf \"%.3f\", $to - $from - 0.03 }")"
      ffmpeg -nostdin -v error -y -ss "$from" -to "$to" -i "$src" \
        -af "afade=t=in:d=0.02,afade=t=out:st=$fade:d=0.03,loudnorm=I=-18:TP=-2" \
        -ar 48000 -c:a libvorbis -q:a 6 "$dest"
      ;;
  esac
  echo "[sfx] $name.ogg"
done
# The boot and shutdown sequences are mixed from the clips above (all game audio): boot = the panel
# whoosh, the rising objective notes, then the unlock shimmer; shutdown = the panel closing, the
# falling "stop listening" tone and the close sound pitched down as a low tail.
if [ -f "$out/ui-open.ogg" ] && [ -f "$out/ui-objective.ogg" ] && [ -f "$out/unlock.ogg" ] &&
  { [ ! -f "$out/boot.ogg" ] || [ -n "${FORCE:-}" ]; }; then
  ffmpeg -nostdin -v error -y -i "$out/ui-open.ogg" -i "$out/ui-objective.ogg" -i "$out/unlock.ogg" \
    -filter_complex "[0]volume=0.9[a];[1]adelay=650|650[b];[2]adelay=2250|2250,volume=0.8[c];[a][b][c]amix=inputs=3:normalize=0,afade=t=out:st=3.0:d=0.5,alimiter=limit=0.89" \
    -ar 48000 -c:a libvorbis -q:a 6 "$out/boot.ogg"
  echo "[sfx] boot.ogg"
fi
if [ -f "$out/ui-close.ogg" ] && [ -f "$out/ui-unlisten.ogg" ] &&
  { [ ! -f "$out/shutdown.ogg" ] || [ -n "${FORCE:-}" ]; }; then
  ffmpeg -nostdin -v error -y -i "$out/ui-close.ogg" -i "$out/ui-unlisten.ogg" -i "$out/ui-close.ogg" \
    -filter_complex "[0]volume=0.9[a];[1]adelay=350|350[b];[2]asetrate=33600,aresample=48000,adelay=800|800,volume=0.8[c];[a][b][c]amix=inputs=3:normalize=0,afade=t=out:st=1.9:d=0.5,alimiter=limit=0.89" \
    -ar 48000 -c:a libvorbis -q:a 6 "$out/shutdown.ogg"
  echo "[sfx] shutdown.ogg"
fi
echo "[sfx] done → $out"
