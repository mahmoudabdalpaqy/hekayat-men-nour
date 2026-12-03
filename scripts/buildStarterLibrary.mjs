// يبني المكتبة المبدئية من نصوص OpenITI المفتوحة (سيرة وتاريخ).
// التشغيل: node scripts/buildStarterLibrary.mjs
// الناتج: data/starter/*.txt (كل صفحة مفصولة بـ \f) + data/starter/manifest.json (الترخيص لكل كتاب).
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.env.STARTER_OUT || 'data/starter');
fs.mkdirSync(OUT, { recursive: true });
const RAW = 'https://raw.githubusercontent.com/OpenITI';

const LICENSE_NOTE =
  'نص الكتاب الأصلي تراثي (المؤلف توفي قبل 1900) وتعتبره OpenITI ضمن الملك العام. النسخة الرقمية من مشروع OpenITI (جامعة ميريلاند ومعهد الإسماعيلية AKU-ISMC) وتوزّعها بترخيص Creative Commons يشترط ذكر المصدر وعدم الاستخدام التجاري ومشاركة التعديلات بالمثل. راجع https://openiti.org/docs/Terms%20of%20Use.html قبل أي استخدام تجاري.';

const BOOKS = [
  {
    id: 'openiti_ibn_hisham_sira',
    title: 'السيرة النبوية',
    author: 'ابن هشام (ت 213 هـ)',
    category: 'السيرة النبوية',
    volumes: 6,
    repo: '0225AH',
    path: 'data/0213IbnHisham/0213IbnHisham.SiraNabawiyya/0213IbnHisham.SiraNabawiyya.JK000797-ara1',
    edition: 'دار الجيل، بيروت 1411 هـ، تحقيق طه عبد الرؤوف سعد (نسخة OpenITI رقم JK000797)',
  },
  {
    id: 'openiti_waqidi_maghazi',
    title: 'المغازي',
    author: 'الواقدي (ت 207 هـ)',
    category: 'السيرة النبوية',
    volumes: 3,
    repo: '0225AH',
    path: 'data/0207Waqidi/0207Waqidi.Maghazi/0207Waqidi.Maghazi.Shamela0023680-ara1.mARkdown',
    edition: 'نسخة OpenITI رقم Shamela0023680 (منظّفة من الحواشي)',
  },
  {
    id: 'openiti_khayyat_tarikh',
    title: 'تاريخ خليفة بن خياط',
    author: 'خليفة بن خياط (ت 240 هـ)',
    category: 'التاريخ الإسلامي',
    volumes: 1,
    repo: '0250AH',
    path: 'data/0240IbnKhayyatCusfuri/0240IbnKhayyatCusfuri.Tarikh/0240IbnKhayyatCusfuri.Tarikh.JK000412-ara1.completed',
    edition: 'نسخة OpenITI رقم JK000412',
  },
];

function clean(raw) {
  const body = raw.split('#META#Header#End#').pop() ?? raw;
  const pages = [];
  let cur = [];
  let label = null;
  let curHeads = [];
  const flush = () => {
    const text = cur.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > 0) pages.push({ label, text, heads: curHeads });
    cur = [];
    curHeads = [];
  };
  const marked = body.replace(/PageV\d+P(\d+)/g, (_m, n) => `\n\u0001${Number(n)}\n`);
  for (const line0 of marked.split('\n')) {
    let line = line0.trim();
    const isHeading = /^#+\s*\|/.test(line); // OpenITI mARkdown: "# |" marks a real chapter heading (a bare "#" only starts a paragraph)
    if (line.startsWith('\u0001')) {
      flush();
      label = line.slice(1);
      continue;
    }
    line = line
      .replace(/^#+\s*/, '')
      .replace(/^\|+\s*/, '')
      .replace(/^~~/, '')
      .replace(/^PARATEXT\|?\s*/, '')
      .replace(/\bms\d+\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line || /^[#|~]+$/.test(line)) continue;
    cur.push(line);
    if (isHeading) curHeads.push(line);
  }
  flush();
  return pages;
}

const manifest = [];
for (const b of BOOKS) {
  const url = `${RAW}/${b.repo}/master/${b.path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${b.id}: ${res.status} ${url}`);
  const raw = await res.text();
  const pages = clean(raw);
  const txt = pages.map((p) => (p.label ? `ص ${p.label}\n${p.text}` : p.text)).join('\f');
  fs.writeFileSync(path.join(OUT, `${b.id}.txt`), txt, 'utf8');
  // real chapter headings with the page number they sit on (page = position in this file, 1-based, same as the index's PDF page)
  const heads = pages.flatMap((p, i) => p.heads.map((text) => ({ page: i + 1, text })));
  fs.writeFileSync(path.join(OUT, `${b.id}.headings.json`), JSON.stringify(heads), 'utf8');
  manifest.push({
    id: b.id,
    title: b.title,
    author: b.author,
    category: b.category,
    volumes: b.volumes,
    edition: b.edition,
    pages: pages.length,
    chars: txt.length,
    source: url,
    licence: LICENSE_NOTE,
    sourceName: 'OpenITI',
  });
  console.log(b.id, pages.length, 'pages', txt.length, 'chars');
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
