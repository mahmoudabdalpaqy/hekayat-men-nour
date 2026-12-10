#!/usr/bin/env bash
# One-time setup for the Egyptian voice: Apache-2.0 model + the patched espeak-ng it needs.
# Needs: python3 with huggingface_hub, cmake, a C compiler, git. Downloads ~85 MB.
# No key, no account, no GPU. Runs on a normal laptop CPU.
#
#   bash setup_egy_voice.sh [model-dir]        # default: models/tiny-voca-neural
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${1:-$HERE/models/tiny-voca-neural}"
mkdir -p "$DIR"; export DIR
python3 - <<'PY'
import os
from huggingface_hub import snapshot_download
snapshot_download(
    "oddadmix/tiny-voca-neural-egyptian-code-switching",
    local_dir=os.environ["DIR"],
    allow_patterns=["*.pt", "code/**", "phonemizer/**", "samples/**", "espeak-ng-arz.tar.gz", "README.md", "LICENSE"],
)
PY
if [ ! -d "$DIR/espeak-arz/build" ]; then
  mkdir -p "$DIR/espeak-arz"
  tar xzf "$DIR/espeak-ng-arz.tar.gz" -C "$DIR/espeak-arz"
  ( cd "$DIR/espeak-arz" && cmake -B build -DCMAKE_BUILD_TYPE=Release \
      -DUSE_LIBPCAUDIO=OFF -DUSE_LIBSONIC=OFF -DUSE_MBROLA=OFF && cmake --build build -j"$(nproc)" )
fi
# The two defects he named (ق read as alef, the 3rd-person ـه read /u/) live in the dictionary.
bash "$HERE/apply_arz_dict.sh" "$DIR"
python3 -c "import torch, numpy; print('torch', torch.__version__, '| numpy', numpy.__version__)" || \
  echo "install the runtime first: pip install torch numpy --index-url https://download.pytorch.org/whl/cpu"
python3 "$HERE/verify_pron.py" --model-dir "$DIR"
echo "done. Egyptian voice ready in $DIR"
