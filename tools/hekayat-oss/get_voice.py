#!/usr/bin/env python3
"""Download the Arabic Piper voice, one time. No account, no key, no quota.

  python3 get_voice.py                     # ar_JO-kareem-medium (default in scenes.json)
  python3 get_voice.py --voice ar_JO-kareem-low
"""
from __future__ import annotations

import argparse
import os
import sys
import urllib.request

BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"


def url_for(voice: str, ext: str) -> str:
    # ar_JO-kareem-medium -> ar/ar_JO/kareem/medium
    lang, speaker, quality = voice.split("-")
    family = lang.split("_")[0]
    return f"{BASE}/{family}/{lang}/{speaker}/{quality}/{voice}.onnx{ext}"


def fetch(url: str, dest: str) -> None:
    if os.path.exists(dest) and os.path.getsize(dest) > 1024:
        print(f"have {dest}")
        return
    print(f"get  {url}")
    tmp = dest + ".part"
    with urllib.request.urlopen(url, timeout=120) as resp, open(tmp, "wb") as fh:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
    os.replace(tmp, dest)
    print(f"saved {dest} ({os.path.getsize(dest)} bytes)")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="ar_JO-kareem-medium")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "voices"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    for ext in ("", ".json"):
        fetch(url_for(args.voice, ext), os.path.join(args.out, f"{args.voice}.onnx{ext}"))
    print("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
