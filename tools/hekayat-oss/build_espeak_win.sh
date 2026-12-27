#!/usr/bin/env bash
# Build espeak-ng.exe for Windows from the arz fork, on a Linux box, with no Windows machine.
#
# Why this exists: the Egyptian voice needs the fork's espeak (its own rules, its own Cairene stress
# rule). A stock espeak-ng binary cannot replace it. His PC may not have a compiler, so the .exe has
# to be built here and shipped inside the ready folder.
#
#   bash build_espeak_win.sh [model-dir] [out-dir]
#
# Uses zig's bundled C compiler as a cross-compiler (pip install ziglang). The compiled voice data
# (espeak-ng-data) is platform independent, so it is taken from the native build - only the binary
# is rebuilt. Output: <out-dir>/espeak-ng.exe
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MODEL_DIR="${1:-$HERE/models/tiny-voca-neural}"
OUT="${2:-$HERE/build/win}"
SRC="$MODEL_DIR/espeak-arz"
[ -d "$SRC" ] || { echo "no espeak source at $SRC - run setup_egy_voice.sh first" >&2; exit 2; }

ZIG="$(python3 -c 'import ziglang,os;print(os.path.join(os.path.dirname(ziglang.__file__),"zig"))' 2>/dev/null || true)"
[ -x "$ZIG" ] || { echo "zig not found: python3 -m pip install ziglang" >&2; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '#!/bin/sh\nexec %s cc -target x86_64-windows-gnu "$@"\n' "$ZIG" > "$TMP/zcc"
printf '#!/bin/sh\nexec %s c++ -target x86_64-windows-gnu "$@"\n' "$ZIG" > "$TMP/zcxx"
chmod +x "$TMP/zcc" "$TMP/zcxx"

cmake -B "$TMP/build" -S "$SRC" \
  -DCMAKE_SYSTEM_NAME=Windows -DCMAKE_C_COMPILER="$TMP/zcc" -DCMAKE_CXX_COMPILER="$TMP/zcxx" \
  -DCMAKE_BUILD_TYPE=Release -DUSE_LIBPCAUDIO=OFF -DUSE_LIBSONIC=OFF -DUSE_MBROLA=OFF -DUSE_ASYNC=OFF \
  >/dev/null
cmake --build "$TMP/build" --target espeak-ng-bin -j"$(nproc)" >/dev/null
mkdir -p "$OUT"
cp "$TMP/build/src/espeak-ng.exe" "$OUT/espeak-ng.exe"
file "$OUT/espeak-ng.exe" || true
echo "built $OUT/espeak-ng.exe - copy it to <voice folder>/model/espeak-arz/build/src/ next to espeak-ng-data"
