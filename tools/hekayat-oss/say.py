#!/usr/bin/env python3
"""Say one piece of text aloud with the local Egyptian voice. One call, one WAV, no cloud.

Built for reading a long book page by page: the caller hands over the text of one page, this
returns the audio for it. Nothing is held in memory between calls, so a book of a thousand pages
costs nothing until a page is actually listened to.

    python3 say.py --text-file page.txt --out page.wav --voice arzcs_male \
        --model-dir models/tiny-voca-neural

Prints one JSON line: {"seconds": 41.2, "chunks": 6, "chars": 1830, "voice": "arzcs_male"}.
Exit 3 when the model is not installed (message names the setup script).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import wave

SR = 24000
GAP_SEC = 0.22
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")
# A page of a real book often has no full stops at all (OpenITI texts run on). Splitting only on
# sentence punctuation would hand the model one 800-character lump, so line breaks, Arabic commas
# and semicolons count as boundaries too, and anything still too long is cut at a word boundary.
SENT_SPLIT = re.compile(r"(?<=[.!?؟])\s+|\n+")
# Chunk ceiling: one or two sentences is enough for natural prosody and keeps a page quick to start.
MAX_CHUNK_CHARS = 220


def sentences(text: str) -> list[str]:
    parts = [p.strip() for p in SENT_SPLIT.split(text.strip()) if p.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def _split_long(piece: str, limit: int) -> list[str]:
    """Break a run-on piece at a comma or a word boundary so no chunk exceeds the limit."""
    parts = re.split(r"(?<=[،؛:])\s+", piece)
    out: list[str] = []
    cur = ""
    for part in parts:
        if len(part) <= limit and not cur:
            cur = part
            continue
        if cur and len(cur) + 1 + len(part) <= limit:
            cur = f"{cur} {part}"
            continue
        if cur:
            out.append(cur)
            cur = ""
        if len(part) <= limit:
            cur = part
            continue
        words = part.split()
        for w in words:
            if cur and len(cur) + 1 + len(w) > limit:
                out.append(cur)
                cur = w
            else:
                cur = f"{cur} {w}".strip()
    if cur:
        out.append(cur)
    return out


def chunks(text: str, limit: int = MAX_CHUNK_CHARS) -> list[str]:
    out: list[str] = []
    cur = ""
    for s in sentences(text):
        for piece in ([s] if len(s) <= limit else _split_long(s, limit)):
            if cur and len(cur) + 1 + len(piece) > limit:
                out.append(cur)
                cur = piece
            else:
                cur = f"{cur} {piece}".strip()
    if cur:
        out.append(cur)
    return out


def pcm16(samples) -> bytes:
    import numpy as np
    return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def silence(seconds: float) -> bytes:
    return b"\x00" * (int(SR * seconds) * 2)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--text-file", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--voice", default="arzcs_male", choices=["arzcs_male", "arzcs_female"])
    ap.add_argument("--model-dir", default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                        "models", "tiny-voca-neural"))
    ap.add_argument("--speed", type=float, default=0.92)
    ap.add_argument("--pron", default="")
    args = ap.parse_args()

    model_dir = os.path.abspath(args.model_dir)
    if not os.path.isdir(os.path.join(model_dir, "code")):
        sys.stderr.write(f"Egyptian voice not installed in {model_dir}: run bash setup_egy_voice.sh\n")
        return 3
    os.environ.setdefault("ARZ_ESPEAK_ROOT", os.path.join(model_dir, "espeak-arz", "build"))
    os.environ.setdefault("DIZIONE_DATA", os.path.join(model_dir, "phonemizer"))
    sys.path.insert(0, os.path.join(model_dir, "code"))

    from pron import apply_overrides, load as load_pron
    pron = load_pron(args.pron or None)

    import torch
    torch.set_num_threads(max(1, os.cpu_count() or 1))
    import tiny_voca_neural as tvn
    model = tvn.load(os.path.join(model_dir, "tiny-voca-neural-egyptian-code-switching.pt"))

    with open(args.text_file, encoding="utf-8") as fh:
        text = fh.read()
    text = " ".join(text.split())
    pieces = chunks(text.translate(AR_DIGITS))
    body = b""
    for piece in pieces:
        spoken, _hits = apply_overrides(piece, pron)
        body += pcm16(tvn.speak(model, spoken, args.voice, speed=args.speed)) + silence(GAP_SEC)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)) or ".", exist_ok=True)
    with wave.open(args.out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(body)
    seconds = len(body) / (SR * 2)
    spoken_chars = sum(len(p) for p in pieces)
    print(json.dumps({"seconds": round(seconds, 2), "chunks": len(pieces), "chars": len(text),
                      "chars_spoken": spoken_chars, "voice": args.voice}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
