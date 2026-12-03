import re,sys
def add(k,a,e):
    if "  %s:"%k in open('src/i18n/ar.ts',encoding='utf8').read(): return
    for f,v in (('src/i18n/ar.ts',a),('src/i18n/en.ts',e)):
        t=open(f,encoding='utf8').read()
        i=t.rstrip().rfind('};'); t=t[:i]+"  %s: '%s',\n"%(k,v.replace("'","\\'"))+t[i:]; open(f,'w',encoding='utf8').write(t)
def hook(p, fn, extra=''):
    s=open(p,encoding='utf8').read()
    m=re.search(r"export function %s\([^)]*\)[^{]*\{\n"%fn,s)
    s=s[:m.end()]+"  const { t } = useI18n();\n"+s[m.end():]
    depth=p.count('/')-1
    rel='../'*(depth-1) if depth>1 else '../'
    s="import { useI18n } from '%si18n';\n"%('../' * (p.count('/')-1))+s
    open(p,'w',encoding='utf8').write(s)
def rep(p, pairs):
    s=open(p,encoding='utf8').read()
    for old,new,k,a,e in pairs:
        if old not in s: print('MISSING',old[:50]); continue
        s=s.replace(old,new)
        if k: add(k,a,e)
    open(p,'w',encoding='utf8').write(s)
