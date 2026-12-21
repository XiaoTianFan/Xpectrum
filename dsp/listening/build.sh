#!/usr/bin/env bash
# Build the four independent codec reactors. The ordinary web build uses
# checked-in modules and requires neither a C toolchain nor network access.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
out=${OUTPUT:-"$src/../../src/lib/listening"}
: "${WASI_SDK_PATH:?Set WASI_SDK_PATH to the root of WASI SDK 35}"
export CC="$WASI_SDK_PATH/bin/clang" AR="$WASI_SDK_PATH/bin/llvm-ar"
export RANLIB="$WASI_SDK_PATH/bin/llvm-ranlib" NM="$WASI_SDK_PATH/bin/llvm-nm"
export CFLAGS="-O3 -msimd128 -DNDEBUG -D_WASI_EMULATED_SIGNAL -ffunction-sections -fdata-sections -fno-math-errno -Wno-error=incompatible-function-pointer-types -Wno-error=implicit-function-declaration"
jobs=${JOBS:-4}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
prefix="$root/prefix"
mkdir -p "$prefix/lib" "$prefix/include" "$out"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=
export CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib"
cd "$root"
fetch() {
  local url=$1 sha=$2 file=${1##*/}
  if [[ -n "${ARCHIVES:-}" && -f "$ARCHIVES/$file" ]]; then
    cp "$ARCHIVES/$file" "$file"
  else
    curl -fsSL --retry 2 "$url" -o "$file"
  fi
  echo "$sha  $file" | sha256sum -c -
  tar xf "$file"
}
fetch https://ffmpeg.org/releases/ffmpeg-7.1.4.tar.xz 71f4aac3573ed9060489cb62526a6c7dda815ae10993789611acd7be9fa9fbf4
fetch https://deb.debian.org/debian/pool/main/l/lame/lame_3.100.orig.tar.gz ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
fetch https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.xz c4d91be36fc8e54deae7575241e03f4211eb102afb3fc0775fbbc1b740016705
fetch https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b
fetch https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz 65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1
build() (
  cd "$1"
  shift
  ./configure --host=wasm32-unknown-none --with-pic=no --prefix="$prefix" --disable-shared --enable-static "$@"
  make -j"$jobs" install
)
build libogg-1.3.5 --disable-docs
build libvorbis-1.3.7 --disable-docs --disable-examples --disable-oggtest --with-ogg="$prefix"
build opus-1.5.2 --disable-doc --disable-extra-programs --disable-asm --disable-rtcd --disable-intrinsics --disable-stack-protector
build lame-3.100 --disable-frontend --disable-analyzer-hooks --disable-nasm --disable-mp3x
(
  cd ffmpeg-7.1.4
  ./configure --enable-cross-compile --target-os=none --arch=wasm32 --disable-everything --disable-iconv --disable-autodetect \
    --disable-doc --disable-programs --disable-network --disable-debug --disable-asm --disable-pthreads --disable-w32threads --disable-os2threads \
    --disable-avformat --disable-avfilter --disable-avdevice --disable-swresample --disable-swscale --disable-postproc --disable-hwaccels \
    --enable-encoder=aac --enable-decoder=aac --disable-runtime-cpudetect --enable-static \
    --cc="$CC" --nm="$NM" --ar="$AR" --ranlib="$RANLIB" --prefix="$prefix" --extra-cflags="$CFLAGS" --extra-ldflags="-lwasi-emulated-signal"
  make -j"$jobs" install
)
link() {
  local codec=$1
  shift
  "$CC" $CFLAGS $CPPFLAGS $LDFLAGS -mexec-model=reactor -Wl,--strip-all -Wl,-z,stack-size=1048576 \
    -DXP_${codec^^} "$src/roundtrip.c" "$@" -lm -lwasi-emulated-signal -lwasi-emulated-process-clocks -o "$out/$codec.wasm"
  chmod 644 "$out/$codec.wasm"
}
link aac -lavcodec -lavutil
link mp3 -lmp3lame
link opus -lopus
link vorbis -lvorbisenc -lvorbis -logg
