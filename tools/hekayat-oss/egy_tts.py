#!/usr/bin/env python3
"""Egyptian Arabic narration with tiny-voca-neural (Apache-2.0, CPU only, 23 MB).

Same output contract as tts.py: one WAV per scene plus timings.json with caption
segments, so build_video.mjs does not care which engine made the voice.

One-time setup (downloads ~85 MB, builds the patched espeak-ng, ~1 min):
  bash setup_egy_voice.sh

Usage:
  python3 egy_tts.py --scenes scenes-eg.json --out build/audio-eg \
      [--voice arzcs_male|arzcs_female] [--model-dir models/tiny-voca-neural] [--speed 1.0]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import wave

SENT_SPLIT = re.compile(r"(?<=[.!?؟])\s+")
# The Egyptian front end drops Arabic-Indic numerals (٠-٩); ASCII digits are read, so map them first.
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")
GAP_SEC = 0.45   # real breath between sentences; narration needs room
TAIL_SEC = 0.55
SR = 24000


def wrap_line(text: str, max_chars: int = 44) -> list[str]:
    words = text.split()
    joined = " ".join(words)
    if len(joined) <= max_chars:
        return [joined]
    n = max(2, math.ceil((len(joined) + 1) / max_chars))
    target = math.ceil((len(joined) + 1) / n)
    lines, cur = [], []
    for word in words:
        if cur and len(" ".join(cur + [word])) > target and len(lines) < n - 1:
            lines.append(" ".join(cur))
            cur = [word]
        else:
            cur.append(word)
    if cur:
        lines.append(" ".join(cur))
    return lines


def sentences(text: str) -> list[str]:
    parts = [p.strip() for p in SENT_SPLIT.split(text.strip()) if p.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def pcm16(samples) -> bytes:
    import numpy as np

    return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def silence(seconds: float) -> bytes:
    return b"\x00\x00" * int(SR * seconds)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--voice", default="arzcs_male", choices=["arzcs_male", "arzcs_female"])
    ap.add_argument("--model-dir", default="models/tiny-voca-neural")
    ap.add_argument("--speed", type=float, default=0.92, help="0.25-4, 1.0 = normal; 0.92 is a modest slow-down")
    ap.add_argument("--gap", type=float, default=GAP_SEC, help="seconds of silence between sentences")
    ap.add_argument("--max-chars", type=int, default=42)
    ap.add_argument("--pron", default=None, help="JSON of whole-word pronunciation overrides (original -> spoken spelling)")
    args = ap.parse_args()

    model_dir = os.path.abspath(args.model_dir)
    if not os.path.isdir(os.path.join(model_dir, "code")):
        raise SystemExit(
            f"model not set up in {model_dir}. Run: bash setup_egy_voice.sh (one time, ~85 MB)"
        )
    # The patched espeak-ng and the phonemizer data are found through these two variables.
    os.environ.setdefault("ARZ_ESPEAK_ROOT", os.path.join(model_dir, "espeak-arz", "build"))
    os.environ.setdefault("DIZIONE_DATA", os.path.join(model_dir, "phonemizer"))
    sys.path.insert(0, os.path.join(model_dir, "code"))

    from pron import apply_overrides, load as load_pron

    pron = load_pron(args.pron)
    import torch

    torch.set_num_threads(max(1, (os.cpu_count() or 1)))
    import tiny_voca_neural as tvn

    ckpt = os.path.join(model_dir, "tiny-voca-neural-egyptian-code-switching.pt")
    model = tvn.load(ckpt)

    with open(args.scenes, encoding="utf-8") as fh:
        data = json.load(fh)
    os.makedirs(args.out, exist_ok=True)

    manifest = {"engine": "tiny-voca-neural-egyptian", "voice": args.voice, "sample_rate": SR, "scenes": []}
    for scene in data["scenes"]:
        sid = scene["sceneId"]
        body = silence(args.gap)
        cursor = args.gap
        segments = []
        for sentence in sentences(scene.get("narrationText", "")):
            # Speak ASCII digits (the front end drops ٠-٩) but keep the original text for captions.
            spoken, hits = apply_overrides(sentence.translate(AR_DIGITS), pron)
            if hits:
                print(f"  pron override: {', '.join(hits)}", flush=True)
            audio = tvn.speak(model, spoken, args.voice, speed=args.speed)
            dur = len(audio) / float(SR)
            pieces = wrap_line(sentence, args.max_chars)
            total_chars = sum(len(x) for x in pieces) or 1
            t = cursor
            for piece in pieces:
                share = dur * (len(piece) / total_chars)
                segments.append({"start": round(t, 3), "end": round(t + share, 3), "text": piece})
                t += share
            body += pcm16(audio) + silence(args.gap)
            cursor += dur + args.gap

        out_wav = os.path.join(args.out, f"{sid}.wav")
        body += silence(TAIL_SEC)
        with wave.open(out_wav, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(body)
        manifest["scenes"].append({
            "sceneId": sid,
            "order": scene.get("order"),
            "audio": out_wav,
            "duration": round(cursor + TAIL_SEC, 3),
            "segments": segments,
        })
        print(f"egy-tts {sid}: {cursor + TAIL_SEC:.2f}s, {len(segments)} caption lines", flush=True)

    with open(os.path.join(args.out, "timings.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"timings": os.path.join(args.out, "timings.json"),
                      "total_sec": round(sum(s["duration"] for s in manifest["scenes"]), 2)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
