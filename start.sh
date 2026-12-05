#!/usr/bin/env bash
# Hekayat Men Nour: one-click start for Linux and macOS.
# Nothing is installed system-wide and no admin/root is needed. On first run everything the app needs is
# downloaded into ./runtime: Node 24 (checksum-checked), ffmpeg + ffprobe, and the Arabic caption font.
# Everything stays inside this folder. Delete ./runtime to start over.
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
RT="$ROOT/runtime"
NODE_VER=v24.22.3
mkdir -p "$RT"

say() { printf '%s\n' "$*"; }

case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) say 'This launcher is for Linux and macOS. On Windows use Start-Hekayat.bat.'; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  arm64|aarch64) ARCH=arm64 ;;
  *) say "Unsupported CPU: $(uname -m)"; exit 1 ;;
esac

fetch() { # fetch <url> <out>
  if command -v curl >/dev/null 2>&1; then curl -fL --retry 2 --connect-timeout 20 --max-time 1200 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q --timeout=60 -O "$2" "$1"
  else say 'Need curl or wget to download what the app needs.'; return 1; fi
}

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# 1) Node 24 (required by the app). A compatible one already on PATH is used; otherwise a portable copy is
#    downloaded into runtime/. No admin, no system install.
NODE=""; NPM=""
if command -v node >/dev/null 2>&1; then
  v=$(node -p 'process.versions.node' 2>/dev/null || echo 0.0.0)
  major=${v%%.*}; minor=$(printf '%s' "${v#*.}" | cut -d. -f1)
  if [ "$major" = "24" ] && [ "${minor:-0}" -ge 12 ] 2>/dev/null; then
    NODE=$(command -v node); NPM=$(command -v npm || true)
  fi
fi
if [ -z "$NODE" ] || [ -z "$NPM" ]; then
  NODE_DIR="$RT/node-$NODE_VER-$OS-$ARCH"
  NODE="$NODE_DIR/bin/node"; NPM="$NODE_DIR/bin/npm"
  if [ ! -x "$NODE" ]; then
    say 'First run: downloading Node.js 24 (about 30 MB, one time)...'
    f="node-$NODE_VER-$OS-$ARCH.tar.gz"
    fetch "https://nodejs.org/dist/$NODE_VER/$f" "$RT/$f" || { say 'The Node.js download failed. Check the internet and run again.'; exit 1; }
    if fetch "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt" "$RT/SHASUMS256.txt" 2>/dev/null; then
      want=$(awk -v f="$f" '$2 == f { print $1 }' "$RT/SHASUMS256.txt")
      got=$(sha256_of "$RT/$f")
      if [ -z "$want" ] || [ "$want" != "$got" ]; then
        rm -f "$RT/$f" "$RT/SHASUMS256.txt"
        say 'The Node.js download failed the checksum check. Run again.'
        exit 1
      fi
    fi
    tar -xzf "$RT/$f" -C "$RT"
    rm -f "$RT/$f" "$RT/SHASUMS256.txt"
  fi
fi
export PATH="$(dirname "$NODE"):$PATH"

# 2) ffmpeg + ffprobe (video export and audio-file checks). Optional: the app runs without them.
#    Every download is pinned to a versioned URL and a SHA-256; a file that does not match is deleted, never used.
#    Keep these pins in sync with desktop/start.ps1 (scripts/check-provision-pins.mjs checks that they match).
FF_TAG=b6.1.1
FF_BASE="https://github.com/eugeneware/ffmpeg-static/releases/download/$FF_TAG"
ff_sha() {
  case "$1" in
    ffmpeg-linux-x64.gz)      echo bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa ;;
    ffprobe-linux-x64.gz)     echo 25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067 ;;
    ffmpeg-linux-arm64.gz)    echo 754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0 ;;
    ffprobe-linux-arm64.gz)   echo 2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8 ;;
    ffmpeg-darwin-x64.gz)     echo 929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106 ;;
    ffprobe-darwin-x64.gz)    echo d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186 ;;
    ffmpeg-darwin-arm64.gz)   echo 8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa ;;
    ffprobe-darwin-arm64.gz)  echo d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be ;;
    # Windows assets are fetched by desktop/start.ps1; they are listed here so both tables stay identical
    # (scripts/check-provision-pins.mjs fails the build if they drift).
    ffmpeg-win32-x64.gz)      echo 8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77 ;;
    ffprobe-win32-x64.gz)     echo f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d ;;
    *) echo '' ;;
  esac
}

# ff_get <asset> <out>: download one pinned asset and refuse it unless the SHA-256 matches.
ff_get() {
  local want got
  want=$(ff_sha "$1")
  if [ -z "$want" ]; then say "No pinned copy of $1 for this platform, so it is not installed."; return 1; fi
  fetch "$FF_BASE/$1" "$2" || return 1
  got=$(sha256_of "$2")
  if [ "$got" != "$want" ]; then
    rm -f "$2"
    say "The $1 download did not match its pinned SHA-256 and was deleted."
    return 1
  fi
  return 0
}

FF_DIR="$RT/ffmpeg"
export PATH="$FF_DIR/bin:$PATH"
if [ ! -x "$FF_DIR/bin/ffmpeg" ]; then
  say 'First run: downloading ffmpeg and ffprobe (about 60 MB, one time)...'
  mkdir -p "$FF_DIR/bin"
  ok=0
  if ff_get "ffmpeg-$OS-$ARCH.gz" "$RT/ffmpeg.gz" && ff_get "ffprobe-$OS-$ARCH.gz" "$RT/ffprobe.gz"; then
    gunzip -c "$RT/ffmpeg.gz" > "$FF_DIR/bin/ffmpeg" && gunzip -c "$RT/ffprobe.gz" > "$FF_DIR/bin/ffprobe" && ok=1
  fi
  rm -f "$RT/ffmpeg.gz" "$RT/ffprobe.gz"
  if [ "$ok" = 1 ]; then
    chmod +x "$FF_DIR/bin/ffmpeg" "$FF_DIR/bin/ffprobe" 2>/dev/null || true
    "$FF_DIR/bin/ffmpeg" -version >/dev/null 2>&1 && "$FF_DIR/bin/ffprobe" -version >/dev/null 2>&1 || ok=0
  fi
  if [ "$ok" = 0 ]; then
    rm -rf "$FF_DIR"
    say 'Note: ffmpeg could not be installed. The app still runs; video export and audio-file checks stay off until it is there.'
  fi
fi

# 3) Arabic caption font for burned-in captions (Noto Sans Arabic, free). Optional, pinned like ffmpeg.
FONT_URL='https://github.com/notofonts/arabic/releases/download/NotoSansArabic-v2.013/NotoSansArabic-v2.013.zip'
FONT_SHA='1301aceaea84c501cf2e6dcfb3182e2328c8eae5725817fcb239672bda7154f1'
FONT_DIR="$RT/fonts"
if ! ls "$FONT_DIR"/*.ttf >/dev/null 2>&1; then
  if command -v unzip >/dev/null 2>&1; then
    say 'First run: downloading the Arabic caption font (about 18 MB)...'
    if fetch "$FONT_URL" "$RT/font.zip"; then
      if [ "$(sha256_of "$RT/font.zip")" = "$FONT_SHA" ]; then
        mkdir -p "$FONT_DIR"
        unzip -o -j "$RT/font.zip" 'NotoSansArabic/full/ttf/NotoSansArabic-Regular.ttf' 'NotoSansArabic/full/ttf/NotoSansArabic-Bold.ttf' -d "$FONT_DIR" >/dev/null 2>&1 || true
      else
        say 'The Arabic font download did not match its pinned SHA-256 and was deleted.'
      fi
    fi
    rm -f "$RT/font.zip"
  fi
fi
if ls "$FONT_DIR"/*.ttf >/dev/null 2>&1; then export CAPTION_FONTS_DIR="$FONT_DIR"; fi

if [ "${HEKAYAT_PROVISION_ONLY:-}" = 1 ]; then
  say 'Provisioning finished (HEKAYAT_PROVISION_ONLY=1), not installing libraries.'
  exit 0
fi

# 4) App libraries (first run only, needs internet). The local embeddings run on the CPU, so the CUDA
#    build of onnxruntime (hundreds of MB) is skipped: smaller download, no GPU needed.
export ONNXRUNTIME_NODE_INSTALL_CUDA=skip
if [ ! -d "$ROOT/node_modules/tsx" ]; then
  say 'First run: installing the app libraries (a few minutes)...'
  "$NPM" ci --omit=dev --no-audit --no-fund || { say 'Installing the app libraries failed. Check the internet and run again.'; exit 1; }
fi

# 5) Build the app screens if this copy has none (a fresh git clone)
if [ ! -f "$ROOT/dist/index.html" ]; then
  say 'First run: building the app screens (a few minutes)...'
  "$NPM" ci --no-audit --no-fund || { say 'Installing the app libraries failed. Check the internet and run again.'; exit 1; }
  "$NPM" run build || { say 'Building the app screens failed.'; exit 1; }
fi

# 6) Local settings (.env stays on this machine; never share it)
ask_key() {
  printf '%s' 'Gemini API key (free, from aistudio.google.com then Get API key). Press Enter to skip: '
  local k=""
  read -r k || true
  printf '%s' "$k"
}
ENV_FILE="$ROOT/.env"
if [ ! -f "$ENV_FILE" ]; then
  K=$(ask_key)
  if [ -z "$K" ]; then
    say 'No key entered: the app opens, but AI story writing will not work. You will be asked again next time.'
  fi
  S=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf 'NODE_ENV=production\nHOST=127.0.0.1\nPORT=3000\nGEMINI_API_KEY=%s\nIMAGE_APPROVAL_SECRET=%s\nEMBEDDING_PROVIDER=local\n' "$K" "$S" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
elif ! grep -qE '^GEMINI_API_KEY=.+' "$ENV_FILE"; then
  K=$(ask_key)
  if [ -n "$K" ]; then
    grep -v '^GEMINI_API_KEY=' "$ENV_FILE" > "$ENV_FILE.tmp" || true
    printf 'GEMINI_API_KEY=%s\n' "$K" >> "$ENV_FILE.tmp"
    mv "$ENV_FILE.tmp" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
  fi
fi

# 7) Start the app
say 'Starting the app at http://127.0.0.1:3000 (close this window to stop)...'
exec "$NODE" "$ROOT/node_modules/tsx/dist/cli.mjs" "$ROOT/server.ts"
