#!/usr/bin/env bash
# Rebuild the two stand-alone, fast-start renditions from the original master.
# Both frame rates divide 60 exactly. Keep keyframes a second apart for seeking.
set -euo pipefail
cd "$(dirname "$0")/../public/launch"
ffmpeg -nostdin -loglevel error -y -threads 4 -i Xpectrum.mp4 \
  -filter_complex '[0:v]split[a][b];[a]fps=30,scale=640:360:flags=lanczos[main];[b]fps=20,scale=512:288:flags=lanczos[small]' \
  -map '[main]' -map 0:a:0 -c:v libx264 -threads 2 -preset medium -pix_fmt yuv420p \
  -profile:v baseline -level:v 3.0 -g 30 -crf 22 -maxrate 425k -bufsize 500k \
  -c:a aac -profile:a aac_low -ar 44100 -ac 2 -b:a 96k -movflags +faststart tour-360.mp4 \
  -map '[small]' -map 0:a:0 -c:v libx264 -threads 2 -preset medium -pix_fmt yuv420p \
  -profile:v baseline -level:v 3.0 -g 20 -crf 25 -maxrate 190k -bufsize 245k \
  -c:a aac -profile:a aac_low -ar 44100 -ac 2 -b:a 64k -movflags +faststart tour-lite.mp4
