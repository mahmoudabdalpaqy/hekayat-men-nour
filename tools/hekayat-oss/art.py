"""Scene art for the Hekayat local renderer.

Pure PIL. No network, no GPU, no model files, no text-shaping packages:
Pillow's libraqm does Arabic shaping and bidi natively (direction="rtl", language="ar").

Deterministic: same scenes.json in, same PNGs out.
"""
from __future__ import annotations

import math
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont

try:  # optional: only used for film grain
    import numpy as _np
except Exception:  # pragma: no cover
    _np = None

# ---------------------------------------------------------------- palette
INK_TOP = (7, 19, 31)
INK_BOTTOM = (13, 34, 53)
GLOW = (30, 60, 92)
GOLD = (200, 162, 74)
GOLD_LIGHT = (227, 197, 107)
CREAM = (244, 232, 202)
MUTED = (166, 186, 206)

FONT_DIR = "/usr/share/fonts/truetype/noto"
FONT_CANDIDATES = {
    "title": [f"{FONT_DIR}/NotoKufiArabic-Bold.ttf", f"{FONT_DIR}/NotoSansArabic-Bold.ttf"],
    "kicker": [f"{FONT_DIR}/NotoKufiArabic-Medium.ttf", f"{FONT_DIR}/NotoSansArabic-Medium.ttf"],
    "body": [f"{FONT_DIR}/NotoNaskhArabic-Regular.ttf", f"{FONT_DIR}/NotoSansArabic-Regular.ttf"],
    "chip": [f"{FONT_DIR}/NotoSansArabic-SemiBold.ttf", f"{FONT_DIR}/NotoKufiArabic-SemiBold.ttf"],
}
_rtl = {"direction": "rtl", "language": "ar"}


def load_font(kind: str, size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES[kind]:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    raise RuntimeError(f"no Arabic font for '{kind}': install fonts-noto-core / fonts-noto-ui-core")


# ---------------------------------------------------------------- text (RTL native)
def text_width(text: str, font: ImageFont.FreeTypeFont) -> float:
    return font.getlength(text, **_rtl)


def wrap_rtl(text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur: list[str] = []
    for word in words:
        candidate = " ".join(cur + [word])
        if cur and text_width(candidate, font) > max_w:
            lines.append(" ".join(cur))
            cur = [word]
        else:
            cur.append(word)
    if cur:
        lines.append(" ".join(cur))
    return lines


def draw_rtl(d, xy, text, font, fill, anchor="ra"):
    d.text(xy, text, font=font, fill=fill, anchor=anchor, **_rtl)
    return text_width(text, font)


def draw_block(d, xy, text, font, fill, max_w, line_gap=1.30):
    """Right-aligned wrapped Arabic block. xy is the top-right corner. Returns (height, lines)."""
    x, y = xy
    lines = wrap_rtl(text, font, max_w)
    step = int(font.size * line_gap)
    for i, line in enumerate(lines):
        draw_rtl(d, (x, y + i * step), line, font, fill)
    return len(lines) * step, lines


def measure_block(text, font, max_w, line_gap=1.30):
    return len(wrap_rtl(text, font, max_w)) * int(font.size * line_gap)


# ---------------------------------------------------------------- background
def background(w: int, h: int, seed: int = 7) -> Image.Image:
    img = Image.new("RGB", (w, h), INK_TOP)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=tuple(int(INK_TOP[i] + (INK_BOTTOM[i] - INK_TOP[i]) * t) for i in range(3)))

    glow = Image.new("L", (w, h), 0)
    ImageDraw.Draw(glow).ellipse([-w * 0.30, -h * 0.60, w * 0.90, h * 0.70], fill=120)
    glow = glow.filter(ImageFilter.GaussianBlur(int(min(w, h) * 0.14)))
    img = Image.composite(Image.new("RGB", (w, h), GLOW), img, glow.point(lambda v: int(v * 0.5)))

    if _np is not None:
        rnd = _np.random.default_rng(seed)
        arr = _np.asarray(img).astype(_np.int16)
        noise = rnd.integers(-6, 7, size=(h, w, 1), dtype=_np.int16)
        img = Image.fromarray(_np.clip(arr + noise, 0, 255).astype(_np.uint8))
    else:
        rnd = random.Random(seed)
        px = img.load()
        for y in range(h):
            for x in range(w):
                n = rnd.randint(-6, 6)
                r, g, b = px[x, y]
                px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)), max(0, min(255, b + n)))
    return img


def vignette(img: Image.Image, strength: int = 150) -> Image.Image:
    w, h = img.size
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).ellipse([-w * 0.25, -h * 0.35, w * 1.25, h * 1.35], fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(int(min(w, h) * 0.08)))
    dark = Image.new("RGB", (w, h), (0, 0, 0))
    return Image.composite(img, Image.blend(img, dark, strength / 255), mask)


def scrim(img: Image.Image, fade_from: float = 0.34, alpha: int = 190) -> Image.Image:
    """Darken the right side (where the text sits) so type always has contrast."""
    w, h = img.size
    grad = Image.new("L", (w, 1), 0)
    for x in range(w):
        t = x / max(1, w - 1)
        v = 0 if t < fade_from else int(alpha * ((t - fade_from) / (1 - fade_from)) ** 1.3)
        grad.putpixel((x, 0), v)
    grad = grad.resize((w, h))
    return Image.composite(Image.new("RGB", (w, h), (3, 9, 15)), img, grad)


# ---------------------------------------------------------------- ornaments
def layer(size):
    lay = Image.new("RGBA", size, (0, 0, 0, 0))
    return lay, ImageDraw.Draw(lay)


def corner_brackets(d, w, h, pad=44, arm=46, color=(*GOLD, 140), width=2):
    for cx, cy, sx, sy in ((pad, pad, 1, 1), (w - pad, pad, -1, 1), (pad, h - pad, 1, -1), (w - pad, h - pad, -1, -1)):
        d.line([(cx, cy), (cx + arm * sx, cy)], fill=color, width=width)
        d.line([(cx, cy), (cx, cy + arm * sy)], fill=color, width=width)


def eight_star(d, cx, cy, r, color, width=2):
    for rot in (0, math.pi / 4):
        pts = [(cx + r * math.cos(rot + i * math.pi / 2), cy + r * math.sin(rot + i * math.pi / 2)) for i in range(4)]
        d.polygon(pts, outline=color, width=width)


# ---------------------------------------------------------------- motifs
def motif_arch(d, w, h, color, width=3):
    base = h * 0.92
    for i, scale in enumerate((1.0, 0.80, 0.60)):
        cw = w * 0.20 * scale
        cx = w * 0.5
        top = base - h * 0.66 * scale
        shoulder = base - h * 0.36 * scale
        col = max(2, width - i)
        d.line([(cx - cw, base), (cx - cw, shoulder)], fill=color, width=col)
        d.line([(cx + cw, base), (cx + cw, shoulder)], fill=color, width=col)
        d.arc([cx - cw * 2, shoulder - (shoulder - top) * 2, cx, shoulder], 270, 360, fill=color, width=col)
        d.arc([cx, shoulder - (shoulder - top) * 2, cx + cw * 2, shoulder], 180, 270, fill=color, width=col)
    eight_star(d, w * 0.5, h * 0.14, min(w, h) * 0.045, color, width=2)


def motif_manuscript(d, w, h, color, width=3):
    x0, x1 = w * 0.28, w * 0.72
    y0, y1 = h * 0.28, h * 0.82
    d.rounded_rectangle([x0, y0, x1, y1], radius=10, outline=color, width=width)
    for i in range(1, 7):
        y = y0 + (y1 - y0) * i / 7
        d.line([(x0 + 22, y), (x1 - 22, y)], fill=color, width=1)
    d.arc([x0 - 30, y0 - 8, x0 + 30, y1 + 8], 90, 270, fill=color, width=width)
    d.arc([x1 - 30, y0 - 8, x1 + 30, y1 + 8], 270, 90, fill=color, width=width)
    d.line([(x1 + 50, y1 - 12), (x1 + 130, y0 - 46)], fill=color, width=width)


def motif_desert(d, w, h, color, width=3):
    base = h * 0.80
    for i, (amp, off, a) in enumerate(((0.11, 0.00, 255), (0.08, 0.10, 190), (0.05, 0.19, 140))):
        pts = []
        for x in range(0, w + 1, 8):
            t = x / w
            pts.append((x, base - amp * h * math.sin(t * math.pi * 1.4 + off * 6) - off * h))
        d.line(pts, fill=(*color[:3], a), width=max(1, width - i))
    d.arc([w * 0.38, h * 0.14, w * 0.62, h * 0.38], 0, 360, fill=color, width=width)
    for i in range(4):
        cx = w * (0.30 + i * 0.05)
        d.arc([cx - 10, base - h * 0.17, cx + 10, base - h * 0.11], 200, 340, fill=color, width=2)


def motif_lantern(d, w, h, color, width=3):
    cx = w * 0.5
    d.line([(cx, h * 0.05), (cx, h * 0.24)], fill=color, width=width)
    d.polygon(
        [(cx - w * 0.07, h * 0.30), (cx + w * 0.07, h * 0.30), (cx + w * 0.05, h * 0.66), (cx - w * 0.05, h * 0.66)],
        outline=color,
        width=width,
    )
    d.line([(cx - w * 0.085, h * 0.30), (cx + w * 0.085, h * 0.30)], fill=color, width=width + 1)
    d.line([(cx - w * 0.065, h * 0.66), (cx + w * 0.065, h * 0.66)], fill=color, width=width + 1)
    d.arc([cx - w * 0.026, h * 0.39, cx + w * 0.026, h * 0.53], 300, 240, fill=color, width=2)
    d.arc([cx - w * 0.012, h * 0.395, cx + w * 0.036, h * 0.525], 120, 240, fill=color, width=2)
    for i in range(3):
        d.line([(cx, h * 0.66), (cx + (i - 1) * 16, h * 0.75)], fill=color, width=2)


def motif_map(d, w, h, color, width=3):
    pts = [(w * 0.20, h * 0.74), (w * 0.36, h * 0.48), (w * 0.52, h * 0.60), (w * 0.66, h * 0.32), (w * 0.82, h * 0.44)]
    for i in range(len(pts) - 1):
        (x0, y0), (x1, y1) = pts[i], pts[i + 1]
        for s in range(0, 12, 2):
            t0, t1 = s / 12, (s + 1) / 12
            d.line([(x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0), (x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1)], fill=color, width=2)
    for (x, y) in pts:
        d.ellipse([x - 7, y - 7, x + 7, y + 7], outline=color, width=2)
    cx, cy = w * 0.84, h * 0.76
    d.ellipse([cx - 30, cy - 30, cx + 30, cy + 30], outline=color, width=2)
    d.polygon([(cx, cy - 40), (cx + 9, cy), (cx, cy + 40), (cx - 9, cy)], outline=color, width=2)


def motif_scale(d, w, h, color, width=3):
    cx, top = w * 0.5, h * 0.26
    d.line([(cx, top), (cx, h * 0.76)], fill=color, width=width + 1)
    d.line([(cx - w * 0.19, top), (cx + w * 0.19, top)], fill=color, width=width)
    for sx in (-1, 1):
        x = cx + sx * w * 0.19
        d.line([(x, top), (x, top + h * 0.11)], fill=color, width=2)
        d.arc([x - w * 0.055, top + h * 0.07, x + w * 0.055, top + h * 0.19], 0, 180, fill=color, width=2)
    d.line([(cx - w * 0.11, h * 0.78), (cx + w * 0.11, h * 0.78)], fill=color, width=width + 1)
    eight_star(d, cx, top - h * 0.07, min(w, h) * 0.036, color, width=2)


def motif_palm(d, w, h, color, width=3):
    base = h * 0.82
    cx = w * 0.5
    d.line([(cx, base), (cx + 16, h * 0.32)], fill=color, width=width + 1)
    for ang in (-2.6, -2.1, -1.6, -1.1, -0.6, -0.1, 0.4):
        ex = cx + 16 + math.cos(ang) * w * 0.17
        ey = h * 0.32 + math.sin(ang) * h * 0.17
        d.line([(cx + 16, h * 0.32), (ex, ey)], fill=color, width=2)
    for i in range(4):
        x = w * (0.14 + i * 0.24)
        d.arc([x - w * 0.11, base - h * 0.32, x + w * 0.11, base + h * 0.10], 180, 360, fill=color, width=2)


def motif_timeline(d, w, h, color, width=3):
    x = w * 0.5
    d.line([(x, h * 0.16), (x, h * 0.84)], fill=color, width=width)
    for i in range(4):
        y = h * (0.22 + i * 0.19)
        d.ellipse([x - 10, y - 10, x + 10, y + 10], outline=color, width=2)
        d.line([(x + 22, y), (x + w * 0.17, y)], fill=color, width=2)


MOTIFS = {
    "mosque_arch": motif_arch,
    "manuscript_scroll": motif_manuscript,
    "desert_horizon": motif_desert,
    "crescent_lantern": motif_lantern,
    "caravan_map": motif_map,
    "justice_scale": motif_scale,
    "palm_courtyard": motif_palm,
    "timeline_milestone": motif_timeline,
}


def draw_motif(img: Image.Image, motif: str, alpha: int = 70, keep_left: float = 0.62, shift: float = -0.03) -> Image.Image:
    """Draw the motif 2x supersampled, nudged left of the headline, faded before the text column."""
    w, h = img.size
    cw, ch = int(w * 0.94), h
    lay, d = layer((cw * 2, ch * 2))
    MOTIFS.get(motif, motif_manuscript)(d, cw * 2, ch * 2, (*GOLD, alpha), 6)
    lay = lay.resize((cw, ch), Image.LANCZOS)
    shifted = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    shifted.paste(lay, (int(w * shift), 0))
    lay = shifted

    # horizontal fade mask so the ornament never runs under the headline
    fade = Image.new("L", (w, 1), 0)
    edge = int(w * keep_left)
    span = max(1, int(w * 0.16))
    for x in range(w):
        fade.putpixel((x, 0), 255 if x < edge else max(0, int(255 * (1 - (x - edge) / span))))
    lay.putalpha(Image.composite(lay.getchannel("A"), Image.new("L", (w, h), 0), fade.resize((w, h))))
    return Image.alpha_composite(img.convert("RGBA"), lay).convert("RGB")
