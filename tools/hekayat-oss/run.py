#!/usr/bin/env python3
"""Hekayat local studio - one command, no cloud, no key.

    python3 run.py --scenes scenes.json --out build/run1
    python3 run.py --capabilities          # what is installed, what is missing
    python3 run.py --scenes scenes.json --out build/run1 --dry-run

Steps: probe -> cards (Pillow) -> narration -> captions+assembly (FFmpeg).
Two voices, both free and offline: "egyptian" (tiny-voca-neural, Apache-2.0, 23 MB, Egyptian
dialect) is the default; "piper" (ar_JO-kareem, Jordanian MSA) stays available for comparison.
Exit codes: 0 ok, 3 a required tool is missing (message names it and how to install it).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_EGY_MODEL = os.path.join(HERE, "models", "tiny-voca-neural")

VOICE_ENGINES = {
    "egyptian": {"script": "egy_tts.py", "default_voice": "arzcs_male"},
    "piper": {"script": "tts.py", "default_voice": "ar_JO-kareem-medium"},
}


def probe(voices_dir: str, voice: str, engine: str = "egyptian", egy_model_dir: str = "") -> dict:
    def which(name):
        return shutil.which(name) or (os.path.expanduser(f"~/.local/bin/{name}")
                                      if os.path.exists(os.path.expanduser(f"~/.local/bin/{name}")) else None)

    caps: dict = {"ok": True, "missing": [], "tools": {}}

    ffmpeg = which("ffmpeg")
    caps["tools"]["ffmpeg"] = {"path": ffmpeg}
    if not ffmpeg:
        caps["missing"].append("ffmpeg")

    ffprobe = which("ffprobe")
    caps["tools"]["ffprobe"] = {"path": ffprobe}
    if not ffprobe:
        caps["missing"].append("ffprobe")

    caps["tools"]["voice_engine"] = engine
    if engine == "piper":
        piper = which("piper") or which("piper-tts")
        caps["tools"]["piper"] = {"path": piper}
        if not piper:
            caps["missing"].append("piper")
        model = os.path.join(voices_dir, f"{voice}.onnx")
        caps["tools"]["voice"] = {"voice": voice, "path": model, "present": os.path.exists(model)}
        if not os.path.exists(model):
            caps["missing"].append(f"voice:{voice}")
    else:
        # The Egyptian voice is a local model plus the patched espeak it reads through.
        md = egy_model_dir or DEFAULT_EGY_MODEL
        ckpt = os.path.join(md, "tiny-voca-neural-egyptian-code-switching.pt")
        espeak = os.path.join(md, "espeak-arz", "build", "src", "espeak-ng")
        present = all(os.path.exists(x) for x in (ckpt, espeak, os.path.join(md, "code"), os.path.join(md, "phonemizer")))
        caps["tools"]["voice"] = {"engine": "egyptian", "voice": voice, "model_dir": md, "present": present}
        if not present:
            caps["missing"].append("egy-model")
        try:
            import torch  # noqa: F401
            caps["tools"]["torch"] = {"version": getattr(torch, "__version__", "?")}
        except Exception:
            caps["missing"].append("torch")

    try:
        import PIL  # noqa: F401
        caps["tools"]["pillow"] = {"version": getattr(PIL, "__version__", "?")}
    except Exception:
        caps["missing"].append("pillow")

    node = which("node")
    caps["tools"]["node"] = {"path": node}
    if not node:
        caps["missing"].append("node")

    if caps["missing"]:
        caps["ok"] = False
    return caps


def run_step(cmd: list[str], label: str) -> str:
    print(f"[{label}] {' '.join(cmd)}", flush=True)
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=HERE)
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout[-2000:] + proc.stderr[-2000:])
        raise SystemExit(f"{label} failed ({proc.returncode})")
    return proc.stdout


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", default="scenes.json")
    ap.add_argument("--out", default="build/run")
    ap.add_argument("--voices-dir", default="voices")
    ap.add_argument("--piper", default="")
    ap.add_argument("--width", type=int, default=0)
    ap.add_argument("--height", type=int, default=0)
    ap.add_argument("--fps", type=int, default=24)
    ap.add_argument("--voice-engine", choices=sorted(VOICE_ENGINES), default="",
                    help="egyptian (default, local Egyptian dialect) or piper (Jordanian MSA)")
    ap.add_argument("--egy-model-dir", default="", help="where the Egyptian voice is installed")
    ap.add_argument("--capabilities", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    scenes_path = args.scenes if os.path.isabs(args.scenes) else os.path.join(HERE, args.scenes)
    with open(scenes_path, encoding="utf-8") as fh:
        data = json.load(fh)
    engine = args.voice_engine or data.get("voiceEngine") or "egyptian"
    if engine not in VOICE_ENGINES:
        raise SystemExit(f"unknown voice engine {engine!r}; choose one of {sorted(VOICE_ENGINES)}")
    voice = data.get("voice") or VOICE_ENGINES[engine]["default_voice"]

    caps = probe(args.voices_dir if os.path.isabs(args.voices_dir) else os.path.join(HERE, args.voices_dir),
                 voice, engine, args.egy_model_dir)
    if args.capabilities:
        print(json.dumps(caps, ensure_ascii=False, indent=2))
        return 0 if caps["ok"] else 3
    if not caps["ok"]:
        print(json.dumps(caps, ensure_ascii=False, indent=2))
        sys.stderr.write(
            "missing: " + ", ".join(caps["missing"]) + "\n"
            "  ffmpeg/ffprobe : https://ffmpeg.org (GPL build) - one binary, put it on PATH\n"
            "  piper          : pip install piper-tts   (or the offline binary from piper releases)\n"
            "  voice model    : python3 get_voice.py --voice " + voice + "\n"
            "  Egyptian voice : bash setup_egy_voice.sh   (model + espeak + pronunciation fix)\n"
            "  torch          : pip install torch numpy --index-url https://download.pytorch.org/whl/cpu\n"
            "  pillow         : pip install pillow\n"
            "  node 22+       : https://nodejs.org\n"
        )
        return 3

    width = args.width or data.get("width", 1280)
    height = args.height or data.get("height", 720)
    os.makedirs(os.path.join(HERE, args.out), exist_ok=True)
    cards = os.path.join(args.out, "cards")
    audio = os.path.join(args.out, "audio")
    video = os.path.join(args.out, "video.mp4")

    if args.dry_run:
        print(json.dumps({"would_run": ["render_scenes.py", VOICE_ENGINES[engine]["script"], "build_video.mjs"], "out": video},
                         ensure_ascii=False))
        return 0

    py = sys.executable
    run_step([py, os.path.join(HERE, "render_scenes.py"), "--scenes", scenes_path, "--out", cards,
              "--width", str(width), "--height", str(height)], "cards")
    if engine == "egyptian":
        pron = os.path.join(HERE, "pron-eg.json")
        run_step([py, os.path.join(HERE, "egy_tts.py"), "--scenes", scenes_path, "--out", audio,
                  "--voice", voice,
                  "--model-dir", os.path.abspath(args.egy_model_dir or DEFAULT_EGY_MODEL)] +
                 (["--pron", pron] if os.path.exists(pron) else []), "voice")
    else:
        run_step([py, os.path.join(HERE, "tts.py"), "--scenes", scenes_path, "--out", audio,
                  "--voices-dir", os.path.join(HERE, args.voices_dir)] +
                 (["--piper", args.piper] if args.piper else []), "voice")
    run_step([caps["tools"]["node"]["path"], "--experimental-strip-types",
              os.path.join(HERE, "build_video.mjs"),
              "--scenes", scenes_path, "--cards", cards,
              "--timings", os.path.join(audio, "timings.json"),
              "--out", video, "--width", str(width), "--height", str(height), "--fps", str(args.fps)], "video")

    with open(os.path.join(os.path.dirname(video), "manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)
    print(json.dumps({"video": video, "bytes": manifest["bytes"], "seconds": manifest["durationSec"],
                      "scenes": len(manifest["scenes"]), "voice": voice, "voiceEngine": engine},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
