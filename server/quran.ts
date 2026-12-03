import type { Express, RequestHandler } from 'express';

// مصحف مقروء ومسموع.
// النص: Quran.com API v4 (رواية حفص، الرسم العثماني).
// الصوت: mp3quran.net (يُبث من مصدره مباشرة ولا يُنسخ على خادمنا).
const QURAN_API = 'https://api.quran.com/api/v4';
const MP3QURAN_API = 'https://mp3quran.net/api/v3';
const TTL_MS = 24 * 60 * 60 * 1000;

interface CacheEntry<T> {
  at: number;
  value: T;
}
const cache = new Map<string, CacheEntry<unknown>>();

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as CacheEntry<T> | undefined;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  try {
    const value = await load();
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (err) {
    if (hit) return hit.value; // نستخدم النسخة القديمة لو المصدر واقع
    throw err;
  }
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': 'hekayat-men-nour' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`المصدر رجّع ${res.status}`);
  return res.json();
}

export interface QuranSurah {
  id: number;
  name: string;
  verses: number;
  revelation: string;
}
export interface QuranVerse {
  key: string;
  number: number;
  text: string;
}
export interface QuranReciterMoshaf {
  id: number;
  name: string;
  server: string;
  surahs: number[];
}
export interface QuranReciter {
  id: number;
  name: string;
  moshafs: QuranReciterMoshaf[];
}

export function loadSurahs(): Promise<QuranSurah[]> {
  return cached('surahs', async () => {
    const j = await getJson(`${QURAN_API}/chapters?language=ar`);
    return (j.chapters as any[]).map((c) => ({
      id: c.id,
      name: c.name_arabic,
      verses: c.verses_count,
      revelation: c.revelation_place === 'makkah' ? 'مكية' : 'مدنية',
    }));
  });
}

export function loadSurahVerses(n: number): Promise<QuranVerse[]> {
  return cached(`surah:${n}`, async () => {
    const j = await getJson(`${QURAN_API}/quran/verses/uthmani?chapter_number=${n}`);
    return (j.verses as any[]).map((v) => ({
      key: v.verse_key,
      number: Number(String(v.verse_key).split(':')[1]),
      text: v.text_uthmani,
    }));
  });
}

export function loadReciters(): Promise<QuranReciter[]> {
  return cached('reciters', async () => {
    const j = await getJson(`${MP3QURAN_API}/reciters?language=ar`);
    return (j.reciters as any[])
      .map((r) => ({
        id: r.id,
        name: r.name,
        moshafs: (r.moshaf as any[])
          .filter((m) => typeof m.server === 'string' && m.server.startsWith('https://'))
          .map((m) => ({
            id: m.id,
            name: m.name,
            server: m.server,
            surahs: String(m.surah_list || '')
              .split(',')
              .map(Number)
              .filter((x) => x >= 1 && x <= 114),
          })),
      }))
      .filter((r) => r.moshafs.length > 0);
  });
}

export function registerQuranRoutes(app: Express, requireAuth: RequestHandler): void {
  app.get('/api/quran/surahs', requireAuth, async (_req, res) => {
    try {
      res.json({ surahs: await loadSurahs() });
    } catch (err) {
      res.status(502).json({ error: 'تعذر تحميل قائمة السور من المصدر. جرّب بعد قليل.' });
    }
  });

  app.get('/api/quran/surah/:n', requireAuth, async (req, res) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1 || n > 114) {
      res.status(400).json({ error: 'رقم السورة غير صالح.' });
      return;
    }
    try {
      res.json({ surah: n, verses: await loadSurahVerses(n) });
    } catch (err) {
      res.status(502).json({ error: 'تعذر تحميل نص السورة من المصدر. جرّب بعد قليل.' });
    }
  });

  app.get('/api/quran/reciters', requireAuth, async (_req, res) => {
    try {
      res.json({ reciters: await loadReciters() });
    } catch (err) {
      res.status(502).json({ error: 'تعذر تحميل قائمة القرّاء من المصدر. جرّب بعد قليل.' });
    }
  });
}
