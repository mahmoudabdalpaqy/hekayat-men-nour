import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';

interface Surah { id: number; name: string; verses: number; revelation: string }
interface Verse { key: string; number: number; text: string }
interface Moshaf { id: number; name: string; server: string; surahs: number[] }
interface Reciter { id: number; name: string; moshafs: Moshaf[] }

async function getJson<T>(url: string): Promise<T> {
  const res = await authFetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || 'تعذر التحميل.');
  return data as T;
}

export function QuranView() {
  const { t, dir } = useI18n();
  const [surahs, setSurahs] = useState<Surah[]>([]);
  const [reciters, setReciters] = useState<Reciter[]>([]);
  const [surahId, setSurahId] = useState(1);
  const [verses, setVerses] = useState<Verse[]>([]);
  const [reciterId, setReciterId] = useState<number | null>(null);
  const [moshafId, setMoshafId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    getJson<{ surahs: Surah[] }>('/api/quran/surahs').then((d) => setSurahs(d.surahs)).catch((e) => setError(e.message));
    getJson<{ reciters: Reciter[] }>('/api/quran/reciters')
      .then((d) => {
        setReciters(d.reciters);
        const first = d.reciters.find((r) => r.moshafs.some((m) => m.surahs.length === 114)) ?? d.reciters[0];
        if (first) {
          setReciterId(first.id);
          setMoshafId((first.moshafs.find((m) => m.surahs.length === 114) ?? first.moshafs[0]).id);
        }
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    getJson<{ verses: Verse[] }>(`/api/quran/surah/${surahId}`)
      .then((d) => setVerses(d.verses))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [surahId]);

  const reciter = reciters.find((r) => r.id === reciterId) ?? null;
  const moshaf = reciter?.moshafs.find((m) => m.id === moshafId) ?? null;
  const hasAudio = Boolean(moshaf && moshaf.surahs.includes(surahId));
  const audioUrl = hasAudio && moshaf ? `${moshaf.server}${String(surahId).padStart(3, '0')}.mp3` : '';

  useEffect(() => {
    audioRef.current?.load();
  }, [audioUrl]);

  const filteredReciters = useMemo(
    () => reciters.filter((r) => !search.trim() || r.name.includes(search.trim())),
    [reciters, search]
  );
  const surah = surahs.find((s) => s.id === surahId);

  return (
    <div dir={dir} className="space-y-4 p-2">
      <h2 className="text-xl font-bold">{t('quran_title')}</h2>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span>{t('quran_surah')}</span>
          <select className="w-full rounded border p-2" value={surahId} onChange={(e) => setSurahId(Number(e.target.value))}>
            {surahs.map((s) => (
              <option key={s.id} value={s.id}>{s.id}. {s.name} ({s.verses} {t('quran_verses')}, {s.revelation})</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>{t('quran_search_reciter')}</span>
          <input className="w-full rounded border p-2" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('quran_search_ph')} />
        </label>
        <div className="space-y-1 text-sm">
          <span>{t('quran_reciter')}</span>
          <select aria-label={t('quran_reciter')}
            className="w-full rounded border p-2"
            value={reciterId ?? ''}
            onChange={(e) => {
              const r = reciters.find((x) => x.id === Number(e.target.value));
              if (r) { setReciterId(r.id); setMoshafId(r.moshafs[0].id); }
            }}
          >
            {filteredReciters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          {reciter && reciter.moshafs.length > 1 && (
            <select aria-label={t('quran_reciter')} className="mt-1 w-full rounded border p-2" value={moshafId ?? ''} onChange={(e) => setMoshafId(Number(e.target.value))}>
              {reciter.moshafs.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          )}
          {reciter && moshaf && reciter.moshafs.length === 1 && <p className="text-xs opacity-70">{moshaf.name}</p>}
        </div>
      </div>

      <div className="rounded border p-3">
        {hasAudio ? (
          <audio ref={audioRef} controls preload="none" className="w-full" src={audioUrl} />
        ) : (
          <p className="text-sm text-amber-700">{t('quran_no_audio')}</p>
        )}
      </div>

      {error && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}
      {loading && <p className="text-sm">{t('loading_short')}</p>}

      <div dir="rtl" lang="ar" className="rounded border p-4 leading-[2.4] text-2xl" style={{ fontFamily: "'Amiri', 'Scheherazade New', serif" }}>
        {surah && <h3 className="mb-2 text-center text-xl font-bold">{t('quran_surah_prefix')} {surah.name}</h3>}
        {verses.map((v) => (
          <span key={v.key}>
            {v.text} <span className="mx-1 text-base text-emerald-700">﴿{v.number.toLocaleString('ar-EG')}﴾</span>{' '}
          </span>
        ))}
      </div>

      <p className="text-xs opacity-70">
        {t('quran_attribution')}
      </p>
    </div>
  );
}
