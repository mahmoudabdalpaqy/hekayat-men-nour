import { useState } from 'react';
import { ExternalLink, Loader2, Search } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n';
import { authFetch } from '../lib/apiClient';

type Availability = 'downloadable' | 'read_only' | 'metadata_only' | 'needs_purchase';
interface Rights { status: Availability; license: string; licenseUrl: string | null; note: string; downloadAllowed: boolean }
interface Book { id: string; title: string; author: string; year: number | null; language: string; subject: string | null; sourceName: string; sourcePageUrl: string; previewUrl: string | null; fullTextUrl: string | null; rights: Rights }
interface Adapter { id: string; name: string; ok: boolean; count: number; error?: string }

const RIGHTS_KEY: Record<Availability, MessageKey> = {
  downloadable: 'dsc_rights_downloadable',
  read_only: 'dsc_rights_read_only',
  metadata_only: 'dsc_rights_metadata_only',
  needs_purchase: 'dsc_rights_needs_purchase',
};
const RIGHTS_STYLE: Record<Availability, string> = {
  downloadable: 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-200',
  read_only: 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-200',
  metadata_only: 'bg-[#F3F4F1] text-[#5E6D66] border-[#E4E6E1] dark:bg-[#16211E] dark:text-[#98ABA3]',
  needs_purchase: 'bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-950 dark:text-rose-200',
};
const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const inp = 'rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs';

/**
 * Book discovery (mandate 8.3): search free legal sources and show, for every result, what its licence allows.
 * Nothing here downloads a book; the full-text link only appears when the server says the licence permits it.
 */
export function DiscoveryPanel() {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [books, setBooks] = useState<Book[]>([]);
  const [adapters, setAdapters] = useState<Adapter[]>([]);
  const [searched, setSearched] = useState(false);

  const search = async () => {
    if (!title.trim() && !author.trim()) {
      setMsg(t('dsc_need_query'));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const params = new URLSearchParams();
      if (title.trim()) params.set('title', title.trim());
      if (author.trim()) params.set('author', author.trim());
      if (language) params.set('language', language);
      const r = await authFetch(`/api/discovery/search?${params.toString()}`);
      const j = (await r.json().catch(() => ({}))) as { results?: Book[]; adapters?: Adapter[]; error?: string };
      if (!r.ok) throw new Error(j.error || t('dsc_error'));
      setBooks(j.results ?? []);
      setAdapters(j.adapters ?? []);
      setSearched(true);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t('dsc_error'));
      setBooks([]);
      setAdapters([]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="discovery-panel" className={box}>
      <h3 className="text-lg font-bold">{t('dsc_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('dsc_intro')}</p>
      <div className="grid grid-cols-2 gap-2">
        <input data-testid="dsc-title" className={`${inp} col-span-2`} placeholder={t('dsc_search_ph')} value={title} onChange={(e) => setTitle(e.target.value)} />
        <input data-testid="dsc-author" className={inp} placeholder={t('dsc_author_ph')} value={author} onChange={(e) => setAuthor(e.target.value)} />
        <select data-testid="dsc-lang" className={inp} value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">{t('dsc_any_lang')}</option>
          <option value="ar">{t('dsc_lang_ar')}</option>
          <option value="en">{t('dsc_lang_en')}</option>
        </select>
        <button type="button" data-testid="dsc-search" disabled={busy} onClick={() => void search()} className="col-span-2 inline-flex items-center justify-center gap-2 rounded-md bg-[#0D5C46] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          {busy ? t('dsc_searching') : t('dsc_search')}
        </button>
      </div>
      {msg && <p role="alert" data-testid="dsc-msg" className="text-xs text-red-700 dark:text-red-300">{msg}</p>}
      {adapters.length > 0 && (
        <p data-testid="dsc-adapters" className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">
          {t('dsc_sources')}: {adapters.map((a) => `${a.name} ${a.ok ? `(${a.count})` : t('dsc_source_failed')}`).join(' · ')}
        </p>
      )}
      {searched && books.length === 0 && !msg && <p data-testid="dsc-empty" className="text-xs">{t('dsc_empty')}</p>}
      <ul data-testid="dsc-results" className="space-y-2">
        {books.map((b) => (
          <li key={b.id} data-testid="dsc-item" data-book-id={b.id} className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-1 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>{b.title}</strong>
              <span data-testid="dsc-rights" data-state={b.rights.status} className={`px-2 py-0.5 rounded border ${RIGHTS_STYLE[b.rights.status]}`}>
                {t(RIGHTS_KEY[b.rights.status])}
              </span>
            </div>
            <div className="text-[#5E6D66] dark:text-[#98ABA3]">
              {b.author}
              {b.year ? ` · ${b.year}` : ''} · {b.language} · {b.sourceName}
            </div>
            <div data-testid="dsc-note" className="text-[11px]">{b.rights.note}</div>
            <div className="flex flex-wrap gap-3 pt-1">
              <a data-testid="dsc-source-link" href={b.sourcePageUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[#0D5C46] dark:text-[#34D399] hover:underline">
                <ExternalLink className="h-3 w-3" />{t('dsc_open_source')}
              </a>
              {b.fullTextUrl && b.rights.downloadAllowed && (
                <a data-testid="dsc-fulltext" href={b.fullTextUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[#0D5C46] dark:text-[#34D399] hover:underline">
                  <ExternalLink className="h-3 w-3" />{t('dsc_full_text')}
                </a>
              )}
              {b.previewUrl && (
                <a data-testid="dsc-preview" href={b.previewUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[#0D5C46] dark:text-[#34D399] hover:underline">
                  <ExternalLink className="h-3 w-3" />{t('dsc_preview')}
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
