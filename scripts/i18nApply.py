#!/usr/bin/env python3
"""Helper used during the i18n migration: replace Arabic literals in a TSX file with t('key') calls
and append the keys to src/i18n/ar.ts and en.ts. Usage: i18nApply.py FILE mapping.json
mapping: [[arabic, key, english, mode]] mode: jsx|str|raw (raw = replace exact source text)."""
import json, re, sys
f, mp = sys.argv[1], sys.argv[2]
m = json.load(open(mp, encoding='utf8'))
s = open(f, encoding='utf8').read()
def esc(v): return "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"
ar = open('src/i18n/ar.ts', encoding='utf8').read(); en = open('src/i18n/en.ts', encoding='utf8').read()
for a, k, e, *mode in m:
    mode = mode[0] if mode else 'auto'
    if f"  {k}:" not in ar:
        for name in ('ar', 'en'):
            txt = ar if name == 'ar' else en
            val = a if name == 'ar' else e
            i = txt.rstrip().rfind('};')
            txt = txt[:i] + f"  {k}: {esc(val)},\n" + txt[i:]
            if name == 'ar': ar = txt
            else: en = txt
    n0 = s
    if mode in ('auto', 'jsx'):
        s = re.sub(r"(>\s*)" + re.escape(a) + r"(\s*<)", lambda x: x.group(1) + "{t('%s')}" % k + x.group(2), s)
        s = re.sub(r"(\n[ \t]+)" + re.escape(a) + r"(\n)", lambda x: x.group(1) + "{t('%s')}" % k + x.group(2), s)
    if mode in ('auto', 'str'):
        s = s.replace(f"'{a}'", f"t('{k}')").replace(f'"{a}"', f"t('{k}')")
        s = re.sub(r'=t\(\'%s\'\)' % k, "={t('%s')}" % k, s)
    if mode == 'raw':
        s = s.replace(a, k)
    if s == n0 and mode != 'raw': print('NOT REPLACED:', k, file=sys.stderr)
open(f, 'w', encoding='utf8').write(s)
open('src/i18n/ar.ts', 'w', encoding='utf8').write(ar); open('src/i18n/en.ts', 'w', encoding='utf8').write(en)
