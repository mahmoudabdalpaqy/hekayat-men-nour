#!/usr/bin/env bash
# Linux/macOS equivalent of Start-Hekayat.bat. Needs Node 24+ and ffmpeg on PATH.
set -e
cd "$(dirname "$0")"
[ -d node_modules/tsx ] || npm ci --omit=dev --no-audit --no-fund
if [ ! -f .env ]; then
  read -r -p "Gemini API key: " K
  S=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf 'NODE_ENV=production\nHOST=127.0.0.1\nPORT=3000\nGEMINI_API_KEY=%s\nIMAGE_APPROVAL_SECRET=%s\nEMBEDDING_PROVIDER=local\n' "$K" "$S" > .env
  chmod 600 .env
fi
exec node node_modules/tsx/dist/cli.mjs server.ts
