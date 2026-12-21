# Rebuilding the local streaming codecs

The normal Vite build uses the four checked-in WebAssembly modules in
`src/lib/listening`. Each module is an independent, replaceable library.
A module receives only PCM and a bitrate. No user-supplied packet or media
container goes to any of these decoders. The codec's own encoder feeds its
decoder. Only the requested codec is fetched, by the delivery worker.
The host supplies no WASI filesystem, environment, logging or networking.

On x86-64 Linux install Bash, GNU make, curl, pkg-config, tar, gzip, xz and
[WASI SDK 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35).
Set `WASI_SDK_PATH` to the extracted SDK directory and run

```sh
export WASI_SDK_PATH=/opt/wasi-sdk
bash dsp/listening/build.sh
npm run build
```

To rebuild the modules outside the repository, download `build.sh.txt` and
`roundtrip.c.txt` from the site's `/codec-source/` directory, save them side
by side as `build.sh` and `roundtrip.c`, then run
`OUTPUT="$PWD/rebuilt" bash build.sh`. The script contains all configuration
options, the exact upstream URLs and SHA-256 checksums. To use local copies
of those archives set `ARCHIVES` to their absolute directory. The upstream
sources are unmodified. For a local modification, prepare a new source archive
with the same top-level directory and update its checksum in the script.

The bridge in `roundtrip.c` is licensed under LGPL 2.1 or later. The app
loads the modules dynamically. Replace a built module with an ABI-compatible
version under the same asset name, or replace the matching source-tree
module before running Vite. The exported interface is `memory`, `_initialize`,
`start`, `input`, `output`, `push` and `payload`. PCM is planar float32.
A final zero-length push drains delayed frames. Each render uses a fresh
instance of the cached module.

The FFmpeg 7.1.4 AAC-LC build excludes GPL and nonfree components and all
external codec libraries. MP3 uses LAME 3.100 and its HIP decoder. Opus 1.5.2
and Vorbis 1.3.7 with Ogg 1.3.5 use the reference Xiph implementations.
See `/third-party-notices.txt` for upstream credits, source and terms.
The separate sample rate converter is built with `npm run build:dsp`.
