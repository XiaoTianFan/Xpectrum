#!/usr/bin/env bash
# Regenerate the on-demand film assets from the existing 60 fps master.
# Bump the directory in this script and film.js when replacing cached segments.
set -euo pipefail
cd "$(dirname "$0")/../public/launch"
out=film-v1
mkdir -p "$out"
echo -e '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS' > "$out/film.m3u8"

variant() {
  local height=$1 rate=$2 crf=$3 level=$4 avc=$5
  local dir="$out/$height"
  mkdir -p "$dir"
  # All renditions start on identical IDRs every two seconds. Mux the
  # soundtrack into each fragment for one request per interval on mobile.
  ffmpeg -nostdin -loglevel error -y -i Xpectrum.mp4 -map 0:v:0 -map 0:a:0 \
    -vf "fps=30,scale=-2:$height:flags=lanczos,format=yuv420p" \
    -c:v libx264 -preset fast -threads 3 -profile:v main -level:v "$level" \
    -g 60 -keyint_min 60 -sc_threshold 0 -crf "$crf" -maxrate "${rate}k" -bufsize "$((2*rate))k" \
    -c:a aac -ar 48000 -ac 2 -b:a 128k -f hls -hls_time 2 -hls_playlist_type vod \
    -hls_flags independent_segments -hls_segment_type fmp4 -hls_segment_filename "$dir/%02d.m4s" "$dir/index.m3u8"
  local peak=0 sum=0 count=0 bytes
  for file in "$dir"/*.m4s; do
    bytes=$(wc -c < "$file")
    if ((bytes > peak)); then peak=$bytes; fi
    sum=$((sum + bytes))
    count=$((count + 1))
  done
  # Peak and average bit rates for two-second segments, including audio.
  printf '#EXT-X-STREAM-INF:BANDWIDTH=%d,AVERAGE-BANDWIDTH=%d,RESOLUTION=%dx%d,FRAME-RATE=30.000,CODECS="avc1.4d40%s,mp4a.40.2"\n%d/index.m3u8\n' \
    "$((peak * 4))" "$((sum * 4 / count))" "$((height * 16 / 9))" "$height" "$avc" "$height" >> "$out/film.m3u8"
}
variant 360 400 25 3.0 1e
variant 540 900 23 3.1 1f
# Standalone fast-start MP4 for players without HLS or Media Source Extensions.
ffmpeg -nostdin -loglevel error -y -i "$out/540/index.m3u8" -c copy -movflags +faststart "$out/film.mp4"
variant 720 1700 21 3.1 1f
variant 1080 3600 19 4.0 28
