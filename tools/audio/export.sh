#!/usr/bin/env bash
# export.sh [masters_dir] [out_dir]
# WAV masters -> .ogg (Opus 96k VBR; this ffmpeg has no libvorbis) + .m4a (AAC 128k) for the browser, then reports sizes.
# Defaults: sfx_src/masters -> public/sfx (run from the project root).
set -euo pipefail
IN="${1:-sfx_src/masters}"
OUT="${2:-public/sfx}"
mkdir -p "$OUT"
shopt -s nullglob
files=("$IN"/*.wav)
if [ ${#files[@]} -eq 0 ]; then
  echo "no .wav masters in $IN"
  exit 1
fi
for f in "${files[@]}"; do
  base="$(basename "$f" .wav)"
  # music: long files played quietly under the sfx -> lower bitrate keeps the download small
  case "$base" in music_*) ob=64k; ab=80k ;; *) ob=96k; ab=128k ;; esac
  ffmpeg -hide_banner -loglevel error -y -i "$f" -c:a libopus -b:a $ob -vbr on "$OUT/$base.ogg"
  ffmpeg -hide_banner -loglevel error -y -i "$f" -c:a aac -b:a $ab -movflags +faststart "$OUT/$base.m4a"
  printf '%-40s wav %7s  ogg %7s  m4a %7s\n' "$base" \
    "$(du -h "$f" | cut -f1)" "$(du -h "$OUT/$base.ogg" | cut -f1)" "$(du -h "$OUT/$base.m4a" | cut -f1)"
done
ogg_total=$(find "$OUT" -name '*.ogg' -exec stat -f%z {} + | awk '{s+=$1} END {print s+0}')
m4a_total=$(find "$OUT" -name '*.m4a' -exec stat -f%z {} + | awk '{s+=$1} END {print s+0}')
echo "total ogg: $((ogg_total / 1024)) KB   total m4a: $((m4a_total / 1024)) KB   (budget: 3072 KB per format)"
