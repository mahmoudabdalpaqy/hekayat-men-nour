#!/usr/bin/env python3
"""Render one PNG card per storyboard scene. CPU only, no network, deterministic.

Usage:
  python3 render_scenes.py --scenes scenes.json --out build/cards [--width 1280] [--height 720]
"""
from __future__ import annotations

import argparse
import json
import os
import sys

from PIL import Image

import art

AR_DIGITS = "٠١٢٣٤٥٦٧٨٩"


def ar_num(n: int) -> str:
    return "".join(AR_DIGITS[int(c)] for c in str(n))


def render_card(scene: dict, idx: int, total: int, width: int, height: int, out_path: str, brand: str = "حكايات من نور"):
    margin = int(width * 0.062)
    is_title = scene.get("kind") == "title"

    img = art.background(width, height, seed=17 + idx)
    img = art.draw_motif(img, scene.get("visualMotif", "manuscript_scroll"), alpha=110 if is_title else 92,
                         keep_left=0.58 if is_title else 0.54)
    img = art.vignette(img, 115)
    img = art.scrim(img, fade_from=0.30, alpha=205)

    lay, d = art.layer((width, height))
    art.corner_brackets(d, width, height, pad=margin - 16)

    # top row: brand right, scene counter left
    kicker = art.load_font("kicker", max(18, int(height * 0.036)))
    art.draw_rtl(d, (width - margin, margin - 6), brand, kicker, (*art.GOLD_LIGHT, 255))

    counter = art.load_font("body", max(16, int(height * 0.028)))
    label = f"المشهد {ar_num(idx)} من {ar_num(total)}"
    art.draw_rtl(d, (margin, margin - 2), label, counter, (*art.MUTED, 225), anchor="la")

    # progress ticks, top left under the counter
    bar_w, gap = int(width * 0.020), int(width * 0.005)
    for i in range(total):
        x = margin + i * (bar_w + gap)
        fill = (*art.GOLD, 235) if i == idx - 1 else (110, 132, 152, 85)
        d.rounded_rectangle([x, margin + int(height * 0.048), x + bar_w, margin + int(height * 0.048) + 3], radius=2, fill=fill)
    # headline block
    title_size = int(height * (0.112 if is_title else 0.086))
    title_font = art.load_font("title", title_size)
    max_w = int(width * (0.52 if is_title else 0.56))
    title = scene.get("title", "")
    block_h = art.measure_block(title, title_font, max_w, line_gap=1.22)
    top = int(height * (0.40 if is_title else 0.42)) - block_h // 2
    x_right = width - margin
    art.draw_block(d, (x_right, top), title, title_font, (*art.CREAM, 255), max_w, line_gap=1.22)

    rule_y = top + block_h + int(height * 0.020)
    d.line([(x_right - int(width * 0.155), rule_y), (x_right, rule_y)], fill=(*art.GOLD, 225), width=2)
    y = rule_y + int(height * 0.034)

    stat = (scene.get("statHighlight") or "").strip()
    if stat:
        chip_font = art.load_font("chip", max(18, int(height * 0.038)))
        tw = art.text_width(stat, chip_font)
        pad_x, pad_y = int(height * 0.026), int(height * 0.014)
        box = [x_right - tw - pad_x * 2, y, x_right, y + chip_font.size + pad_y * 2]
        d.rounded_rectangle(box, radius=int(height * 0.012), outline=(*art.GOLD, 160), width=2, fill=(8, 22, 34, 165))
        art.draw_rtl(d, (x_right - pad_x, box[1] + pad_y - 3), stat, chip_font, (*art.GOLD_LIGHT, 255))
        y = box[3] + int(height * 0.024)

    subtitle = (scene.get("subtitleText") or "").strip()
    if is_title and subtitle:
        sub_font = art.load_font("body", max(20, int(height * 0.046)))
        art.draw_block(d, (x_right, y), subtitle, sub_font, (*art.MUTED, 255), int(width * 0.46), line_gap=1.35)

    src = (scene.get("sourceCitation") or "").strip()
    if src:
        src_font = art.load_font("body", max(15, int(height * 0.027)))
        art.draw_rtl(d, (width - margin, margin + int(height * 0.052)), "المصدر: " + src, src_font, (*art.MUTED, 225))

    img = Image.alpha_composite(img.convert("RGBA"), lay).convert("RGB")
    img.save(out_path, "PNG", optimize=True)
    return out_path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=0)
    ap.add_argument("--height", type=int, default=0)
    args = ap.parse_args()

    with open(args.scenes, encoding="utf-8") as fh:
        data = json.load(fh)
    scenes = data["scenes"]
    width = args.width or data.get("width", 1280)
    height = args.height or data.get("height", 720)
    os.makedirs(args.out, exist_ok=True)

    made = []
    for i, scene in enumerate(scenes, start=1):
        path = os.path.join(args.out, f"{scene['sceneId']}.png")
        render_card(scene, i, len(scenes), width, height, path)
        made.append(path)
        print(f"card {i}/{len(scenes)} -> {path}", flush=True)
    print(json.dumps({"cards": made, "width": width, "height": height}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
