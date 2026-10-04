#!/usr/bin/env bash
# Turn sound files into reminder-alarm choices (Settings → Sound → Reminder alarm).
#   services/sfx/import-alarms.sh                 # the three bundled picks, from ~/Downloads
#   services/sfx/import-alarms.sh <id> <file>     # one more: id = ringtone | phone | rapid
# Writes characters/_shared/sfx/alarm-<id>.ogg (gitignored, personal use): leading silence cut,
# loudness evened out (-16 LUFS) so every alarm is about equally loud. Needs ffmpeg.
#
# Sources (freesound.net — check each licence before sharing anything):
#   ringtone  379416__fennelliott__cell-ringtone.wav
#   phone     508777__rvgerxini__ringing-ringtone.mp3
#   rapid     633161__knufds__ringtone-alert-fast.wav
set -euo pipefail
out="$(cd "$(dirname "$0")/../.." && pwd)/characters/_shared/sfx"
mkdir -p "$out"

convert() { # id file
  ffmpeg -v error -y -i "$2" \
    -af "silenceremove=start_periods=1:start_threshold=-50dB,loudnorm=I=-16:TP=-1.5:LRA=11" \
    -ac 2 -ar 44100 -c:a libvorbis -q:a 5 "$out/alarm-$1.ogg"
  echo "alarm-$1.ogg  $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out/alarm-$1.ogg") s"
}

if [ $# -eq 2 ]; then
  convert "$1" "$2"
else
  dl="$HOME/Downloads"
  convert ringtone "$dl/379416__fennelliott__cell-ringtone.wav"
  convert phone "$dl/508777__rvgerxini__ringing-ringtone.mp3"
  convert rapid "$dl/633161__knufds__ringtone-alert-fast.wav"
fi
