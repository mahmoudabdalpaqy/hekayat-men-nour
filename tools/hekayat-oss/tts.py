# PLACEHOLDER VOICE - the voice is not chosen yet.
#
# The owner is still deciding which voice the channel uses, so this step keeps the Piper voice that was proven
# in the first pass (ar_JO-kareem-medium) as a stand-in. It sits behind the same interface as any future voice:
# scenes in, one audio file plus timings out, no network call. Replacing it means replacing this file, not the
# pipeline around it. Do not treat the current voice as a decision.
#!/usr/bin/env python3
"""Local Arabic narration with Piper (MIT/GPL-3 CLI, CPU only, no key, no quota).

Per sentence synthesis gives natural prosody; caption lines are timed inside each
sentence by character count, so subtitles stay within a few frames of the voice.

Usage:
  python3 tts.py --scenes scenes.json --out build/audio [--piper /path/to/piper]
                 [--voices-dir voices] [--model ar_JO-kareem-medium] [--length-scale 1.0]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import wave

SENT_SPLIT = re.compile(r"(?<=[.!?؟])\s+")
GAP_SEC = 0.22
TAIL_SEC = 0.55


def wav_duration(path: str) -> float:
    with wave.open(path, "rb") as w:
        return w.getnframes() / float(w.getframerate())


def read_wav(path: str):
    with wave.open(path, "rb") as w:
        params = w.getparams()
        return params, w.readframes(w.getnframes())


def write_wav(path: str, params, frames: bytes):
    with wave.open(path, "wb") as w:
        w.setparams(params)
        w.writeframes(frames)


def silence(params, seconds: float) -> bytes:
    n = int(params.framerate * seconds)
    return b"\x00" * (n * params.nchannels * params.sampwidth)


def wrap_line(text: str, max_chars: int = 44) -> list[str]:
    """Greedy wrap, but balanced: no orphan one-word last line."""
    words = text.split()
    if len(" ".join(words)) <= max_chars:
        return [" ".join(words)]
    n = max(2, math.ceil((len(" ".join(words)) + 1) / max_chars))
    target = math.ceil((len(" ".join(words)) + 1) / n)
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


def find_piper(explicit: str | None) -> str:
    if explicit:
        return explicit
    for name in ("piper", "piper-tts"):
        found = shutil.which(name)
        if found:
            return found
    local = os.path.expanduser("~/.local/bin/piper")
    if os.path.exists(local):
        return local
    raise SystemExit(
        "piper not found. Install it (pip install piper-tts) or pass --piper /path/to/piper. "
        "See README for the offline binary route."
    )


def synth_scene(piper: str, model: str, cfg: str, text: str, workdir: str, length_scale: float):
    """One piper call per scene (model loads once), one WAV per sentence line."""
    os.makedirs(workdir, exist_ok=True)
    for f in os.listdir(workdir):
        if f.endswith(".wav"):
            os.remove(os.path.join(workdir, f))
    lines = sentences(text)
    src = os.path.join(workdir, "in.txt")
    with open(src, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    cmd = [piper, "-m", model, "-i", src, "-d", workdir]
    if cfg:
        cmd[3:3] = ["-c", cfg]
    if length_scale and abs(length_scale - 1.0) > 1e-3:
        cmd += ["--length-scale", str(length_scale)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise SystemExit(f"piper failed: {proc.stderr.strip()[:800]}")
    wavs = sorted(f for f in os.listdir(workdir) if f.endswith(".wav"))
    if len(wavs) != len(lines):
        raise SystemExit(f"piper produced {len(wavs)} wavs for {len(lines)} sentences in {workdir}")
    return [os.path.join(workdir, w) for w in wavs], lines


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--piper", default=None)
    ap.add_argument("--voices-dir", default="voices")
    ap.add_argument("--model", default=None, help="voice name, e.g. ar_JO-kareem-medium")
    ap.add_argument("--length-scale", type=float, default=1.0, help=">1 slower, <1 faster")
    ap.add_argument("--max-chars", type=int, default=42)
    args = ap.parse_args()

    with open(args.scenes, encoding="utf-8") as fh:
        data = json.load(fh)
    voice = args.model or data.get("voice", "ar_JO-kareem-medium")
    model_path = os.path.join(args.voices_dir, f"{voice}.onnx")
    cfg_path = os.path.join(args.voices_dir, f"{voice}.onnx.json")
    if not os.path.exists(model_path):
        raise SystemExit(
            f"voice model missing: {model_path}. Download {voice}.onnx and {voice}.onnx.json "
            f"into {args.voices_dir}/ (see README, one-time, no key)."
        )
    piper = find_piper(args.piper)
    os.makedirs(args.out, exist_ok=True)

    manifest = {"voice": voice, "piper": piper, "scenes": []}
    for scene in data["scenes"]:
        sid = scene["sceneId"]
        work = os.path.join(args.out, "_parts", sid)
        wavs, lines = synth_scene(piper, model_path, cfg_path, scene.get("narrationText", ""), work,
                                  args.length_scale)

        params, first = read_wav(wavs[0])
        body = silence(params, GAP_SEC)
        cursor = GAP_SEC
        segments = []
        for wav_path, sentence in zip(wavs, lines):
            p, frames = read_wav(wav_path)
            dur = p.nframes / float(p.framerate)
            pieces = wrap_line(sentence, args.max_chars)
            total_chars = sum(len(x) for x in pieces) or 1
            t = cursor
            for piece in pieces:
                share = dur * (len(piece) / total_chars)
                segments.append({"start": round(t, 3), "end": round(t + share, 3), "text": piece})
                t += share
            body += frames + silence(p, GAP_SEC)
            cursor += dur + GAP_SEC

        out_wav = os.path.join(args.out, f"{sid}.wav")
        body += silence(params, TAIL_SEC)  # so the audio track matches the declared scene length
        write_wav(out_wav, params, body)
        total = cursor + TAIL_SEC
        manifest["scenes"].append({
            "sceneId": sid,
            "order": scene.get("order"),
            "audio": out_wav,
            "duration": round(total, 3),
            "segments": segments,
        })
        print(f"tts {sid}: {total:.2f}s, {len(segments)} caption lines", flush=True)

    with open(os.path.join(args.out, "timings.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"timings": os.path.join(args.out, "timings.json"),
                      "total_sec": round(sum(s["duration"] for s in manifest["scenes"]), 2)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
