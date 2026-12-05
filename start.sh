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
FF_DIR="$RT/ffmpeg"
export PATH="$FF_DIR/bin:$PATH"
if [ ! -x "$FF_DIR/bin/ffmpeg" ]; then
  say 'First run: downloading ffmpeg (about 30 MB, one time)...'
  mkdir -p "$FF_DIR/bin"
  ok=0
  if [ "$OS" = linux ] && command -v xz >/dev/null 2>&1; then
    a=amd64
    if [ "$ARCH" = arm64 ]; then a=arm64; fi
    if fetch "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-$a-static.tar.xz" "$RT/ffmpeg.tar.xz"; then
      mkdir -p "$RT/ffmpeg-x"
      if tar -xJf "$RT/ffmpeg.tar.xz" -C "$RT/ffmpeg-x" 2>/dev/null; then
        cp "$RT"/ffmpeg-x/*/ffmpeg "$RT"/ffmpeg-x/*/ffprobe "$FF_DIR/bin/" 2>/dev/null && ok=1
      fi
      rm -rf "$RT/ffmpeg-x" "$RT/ffmpeg.tar.xz"
    fi
  fi
  if [ "$ok" = 0 ]; then
    base="https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1"
    if fetch "$base/ffmpeg-$OS-$ARCH.gz" "$RT/ffmpeg.gz" && fetch "$base/ffprobe-$OS-$ARCH.gz" "$RT/ffprobe.gz"; then
      gunzip -c "$RT/ffmpeg.gz" > "$FF_DIR/bin/ffmpeg" && gunzip -c "$RT/ffprobe.gz" > "$FF_DIR/bin/ffprobe" && ok=1
    fi
    rm -f "$RT/ffmpeg.gz" "$RT/ffprobe.gz"
  fi
  if [ "$ok" = 1 ]; then
    chmod +x "$FF_DIR/bin/ffmpeg" "$FF_DIR/bin/ffprobe" 2>/dev/null || true
    "$FF_DIR/bin/ffmpeg" -version >/dev/null 2>&1 || ok=0
  fi
  if [ "$ok" = 0 ]; then
    rm -rf "$FF_DIR"
    say 'Note: ffmpeg could not be downloaded. The app still runs; video export and audio-file checks stay off until it is there.'
  fi
fi

# 3) Arabic caption font for burned-in captions (Noto Sans Arabic, free). Optional.
FONT_DIR="$RT/fonts"
if ! ls "$FONT_DIR"/*.ttf >/dev/null 2>&1; then
  if command -v unzip >/dev/null 2>&1; then
    say 'First run: downloading the Arabic caption font (about 18 MB)...'
    if fetch 'https://github.com/notofonts/arabic/releases/download/NotoSansArabic-v2.013/NotoSansArabic-v2.013.zip' "$RT/font.zip"; then
      mkdir -p "$FONT_DIR"
      unzip -o -j "$RT/font.zip" '*.ttf' -d "$FONT_DIR" >/dev/null 2>&1 || true
    fi
    rm -f "$RT/font.zip"
  fi
fi
if ls "$FONT_DIR"/*.ttf >/dev/null 2>&1; then export CAPTION_FONTS_DIR="$FONT_DIR"; fi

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
