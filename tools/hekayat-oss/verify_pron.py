#!/usr/bin/env python3
"""Prove the two Egyptian defects are fixed in the engine's phonemes, not just in our hopes.

Mahmoud's verdict on the first cut was «حرف ال ق بينطقه ا» and «واللهجة مش مظبوطه». Both are
phoneme-level claims, so this checks phonemes:

  python3 verify_pron.py --model-dir models/tiny-voca-neural

ق must come out as q (not ʔ), and the 3rd-person ـه must come out as o (not u).
Exit 0 all pass, 1 a defect is back, 3 the model is not installed.
"""
from __future__ import annotations
import argparse, os, sys

# word -> substring that must appear in its phonemes
QAF = {
    "أسقف": "q", "الصدقة": "q", "بيقبل": "q", "فقيده": "q", "قاله": "q",
    "قالهاله": "q", "قرب": "q", "قوم": "q", "واتنقل": "q", "وقت": "q",
}
HEH = {
    "منه": "o", "إنه": "o", "قاله": "o", "حبسه": "o", "دينه": "o", "صاحبه": "o",
    "علامته": "o", "لنفسه": "o", "وبعده": "o", "قالهاله": "o", "دينهم": "o",
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                        "models", "tiny-voca-neural"))
    args = ap.parse_args()
    md = os.path.abspath(args.model_dir)
    if not os.path.isdir(os.path.join(md, "code")):
        print(f"model not installed in {md}", file=sys.stderr)
        return 3
    os.environ.setdefault("ARZ_ESPEAK_ROOT", os.path.join(md, "espeak-arz", "build"))
    os.environ.setdefault("DIZIONE_DATA", os.path.join(md, "phonemizer"))
    sys.path.insert(0, os.path.join(md, "code"))
    from arz_frontend.phonemize import phonemize_words

    fails = 0
    for title, table in (("ق -> q", QAF), ("3rd-person ـه -> o", HEH)):
        words = list(table)
        phones = phonemize_words(words)
        bad = [(w, p) for w, p in zip(words, phones) if table[w] not in p]
        print(f"{title}: {len(words) - len(bad)}/{len(words)} ok")
        for w, p in bad:
            print(f"   BAD {w:10s} {p}")
        fails += len(bad)
    return 0 if fails == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
