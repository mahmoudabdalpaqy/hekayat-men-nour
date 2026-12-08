#!/usr/bin/env python3
"""Narration sanity check: transcribe each scene with whisper.cpp and compare to the script.

A voice file that is noise, silent, or garbled still looks like a normal WAV. This catches it:
the transcript has to come back close to the text that was synthesized.

  python3 verify_voice.py --scenes scenes.json --audio build/run1/audio \
      --whisper-bin /path/to/whisper-cli --whisper-model /path/to/ggml-base.bin

Needs whisper.cpp (MIT): https://github.com/ggml-org/whisper.cpp - the app already has the same
tool wired in server/whisper.ts. Exit 0 pass, 1 mismatch, 3 whisper not configured.
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile

DIACRITICS = re.compile(r"[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]")
PUNCT = re.compile(r"[^\w\s\u0600-\u06ff]", re.UNICODE)


def norm(text: str) -> str:
    text = DIACRITICS.sub("", text)
    text = PUNCT.sub(" ", text)
    text = text.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا").replace("ة", "ه").replace("ى", "ي")
    return re.sub(r"\s+", " ", text).strip()


def similarity(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, norm(a).split(), norm(b).split()).ratio()


def transcribe(bin_path: str, model: str, wav: str) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        base = os.path.join(tmp, "out")
        proc = subprocess.run(
            [bin_path, "-m", model, "-f", wav, "-l", "ar", "-otxt", "-of", base, "-t", "2"],
            capture_output=True, text=True, timeout=900,
        )
        if proc.returncode != 0:
            raise SystemExit(f"whisper failed on {wav}: {proc.stderr[-500:]}")
        with open(base + ".txt", encoding="utf-8") as fh:
            return fh.read().strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True)
    ap.add_argument("--audio", required=True)
    ap.add_argument("--whisper-bin", default=os.environ.get("WHISPER_CPP_BIN", ""))
    ap.add_argument("--whisper-model", default=os.environ.get("WHISPER_MODEL", ""))
    ap.add_argument("--min-ratio", type=float, default=0.75)
    args = ap.parse_args()

    if not (args.whisper_bin and args.whisper_model and os.path.exists(args.whisper_bin)
            and os.path.exists(args.whisper_model)):
        sys.stderr.write(
            "whisper.cpp not configured: pass --whisper-bin and --whisper-model, or set "
            "WHISPER_CPP_BIN and WHISPER_MODEL. Build: "
            "git clone https://github.com/ggml-org/whisper.cpp && cmake -B build && cmake --build build -j\n"
        )
        return 3

    data = json.load(open(args.scenes, encoding="utf-8"))
    failures = 0
    for scene in data["scenes"]:
        wav = os.path.join(args.audio, f"{scene['sceneId']}.wav")
        if not os.path.exists(wav):
            print(f"FAIL {scene['sceneId']}: no audio")
            failures += 1
            continue
        heard = transcribe(args.whisper_bin, args.whisper_model, wav)
        ratio = similarity(heard, scene.get("narrationText", ""))
        ok = ratio >= args.min_ratio
        print(f"{'PASS' if ok else 'FAIL'} {scene['sceneId']} ratio={ratio:.2f}  heard: {heard[:90]}")
        failures += 0 if ok else 1
    print(json.dumps({"scenes": len(data["scenes"]), "failures": failures, "min_ratio": args.min_ratio}))
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
