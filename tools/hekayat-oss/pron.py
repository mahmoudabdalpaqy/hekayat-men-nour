#!/usr/bin/env python3
"""Per-word pronunciation overrides for the Egyptian front end.

The arz espeak front end drops vowel length on some loanwords and place names
(الفارسي -> ilfˈarsi, عمورية -> ʕamurˈijja). A whole-word substitution to a
vocalised spelling that the same front end renders correctly fixes the phonemes
without touching the model, and the captions keep the original spelling.
"""
from __future__ import annotations
import json, re

PUNCT = "،.:؛!؟\"'()[]«»…"

def apply_overrides(text: str, table: dict) -> tuple[str, list[str]]:
    """Return (spoken_text, hits). Only whole tokens are replaced."""
    if not table:
        return text, []
    hits = []
    out = []
    for tok in text.split():
        core = tok.strip(PUNCT)
        if core in table:
            hits.append(core)
            out.append(tok.replace(core, table[core], 1))
        else:
            out.append(tok)
    return " ".join(out), hits

def load(path: str | None) -> dict:
    if not path:
        return {}
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)
