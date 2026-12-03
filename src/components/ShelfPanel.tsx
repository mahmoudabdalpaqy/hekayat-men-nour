import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n, type MessageKey } from '../i18n';
import { useStudioData } from '../contexts/StudioDataContext';
import { authFetch } from '../lib/apiClient';

const LICENSES = ['public-domain', 'cc0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'publisher-open-access', 'permission-granted'] as const;
const STATE_KEY: Record<string, MessageKey> = { draft: 'sh_s_draft', pending_review: 'sh_s_pending', approved: 'sh_s_approved', published: 'sh_s_published', rejected: 'sh_s_rejected', withdrawn: 'sh_s_withdrawn' };
interface Meta { author: string; publisher: string; year: number | null; language: string; category: string; source: string; license: string; licenseNote: string; readUrl: string }
interface Mine { description?: string; id: string; storyId: string; kind: string; state: string; title: string; book?: Meta; history: Array<{ at: string; from: string; to: string; by: string; reason: string }> }
interface ShelfBook extends Meta { id: string; title: string; description: string }
const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const btn = 'px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] disabled:opacity-40';
const inp = 'rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs';

/** The public shelf: a separate list of legally published books (metadata and a link, no file, no text). Owner side plus the shelf itself. */
export function ShelfPanel() {
  const { t } = useI18n();
  const { books } = useStudioData();
  const [mine, setMine] = useState<Mine[]>([]);
  const [shelf, setShelf] = useState<ShelfBook[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState('');
  const [form, setForm] = useState({ author: '', publisher: '', year: '', language: 'ar', category: '', source: '', license: '', licenseNote: '', readUrl: '', description: '' });
  const [consent, setConsent] = useState<Record<string, { c: boolean; r: boolean }>>({});

  const call = useCallback(async (method: string, url: string, body?: unknown) => {
    setMsg(null);
    try {
      const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) throw new Error(String(j.error ?? t('sh_err')));
      return j;
    } catch (e) { setMsg(e instanceof Error ? e.message : t('sh_err')); return null; }
  }, [t]);
  const load = useCallback(async () => {
    const a = await call('GET', '/api/sharing/mine'); if (a) setMine(((a.shares as Mine[]) ?? []).filter((s) => s.kind === 'book'));
    const b = await call('GET', '/api/shelf'); if (b) setShelf((b.books as ShelfBook[]) ?? []);
  }, [call]);
  useEffect(() => { void load(); }, [load]);

  const bookPayload = (src: { author: string; publisher: string; year: string | number | null; language: string; category: string; source: string; license: string; licenseNote: string; readUrl: string }, description: string) => ({ author: src.author, publisher: src.publisher, year: src.year === null || src.year === '' ? null : Number(src.year), language: src.language, category: src.category, source: src.source, license: src.license, licenseNote: src.licenseNote, readUrl: src.readUrl, description });
  const onPick = (id: string) => {
    setPick(id);
    const b = books.find((x) => x.id === id);
    if (b) setForm((f) => ({ ...f, author: b.author ?? '', publisher: b.publisher ?? '', year: b.publishYear ?? '', language: b.language || 'ar', category: String(b.category ?? '') }));
  };
  const create = async () => {
    const b = books.find((x) => x.id === pick); if (!b) return;
    const p = bookPayload(form, form.description);
    if (await call('POST', '/api/sharing', { kind: 'book', storyId: b.id, title: b.title, text: form.description, book: p })) { setPick(''); await load(); }
  };
  const shown = useMemo(() => shelf.filter((b) => !q.trim() || `${b.title} ${b.author}`.toLowerCase().includes(q.trim().toLowerCase())), [shelf, q]);

  return (
    <section data-testid="shelf-panel" className={box}>
      <h3 className="text-lg font-bold">{t('shf_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('shf_intro')}</p>
      <div className="grid grid-cols-2 gap-2">
        <select data-testid="shf-pick" value={pick} onChange={(e) => onPick(e.target.value)} className={`${inp} col-span-2`}>
          <option value="">{t('shf_pick')}</option>
          {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
        </select>
        {pick && (<>
          <input data-testid="shf-author" className={inp} placeholder={t('shf_author')} value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} />
          <input className={inp} placeholder={t('shf_publisher')} value={form.publisher} onChange={(e) => setForm({ ...form, publisher: e.target.value })} />
          <input className={inp} placeholder={t('shf_year')} value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} />
          <input className={inp} placeholder={t('shf_language')} value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} />
          <input className={inp} placeholder={t('shf_category')} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          <input data-testid="shf-source" className={inp} placeholder={t('shf_source')} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
          <select data-testid="shf-license" className={inp} value={form.license} onChange={(e) => setForm({ ...form, license: e.target.value })}>
            <option value="">{t('shf_license_ph')}</option>
            {LICENSES.map((l) => <option key={l} value={l}>{t(`shf_lic_${l}` as MessageKey)}</option>)}
          </select>
          <input className={inp} placeholder={t('shf_license_note')} value={form.licenseNote} onChange={(e) => setForm({ ...form, licenseNote: e.target.value })} />
          <input data-testid="shf-url" dir="ltr" className={`${inp} col-span-2`} placeholder={t('shf_url')} value={form.readUrl} onChange={(e) => setForm({ ...form, readUrl: e.target.value })} />
          <textarea className={`${inp} col-span-2`} placeholder={t('shf_desc')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <button type="button" data-testid="shf-create" className={btn} disabled={!form.license || !form.author.trim() || !form.source.trim()} onClick={() => void create()}>{t('shf_create')}</button>
        </>)}
      </div>
      {msg && <p role="alert" data-testid="shf-msg" className="text-xs text-red-700 dark:text-red-300">{msg}</p>}
      <ul className="space-y-3">
        {mine.map((s) => {
          const c = consent[s.id] ?? { c: false, r: false };
          return (
            <li key={s.id} data-testid="shf-item" className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2"><strong>{s.title}</strong><span data-testid="shf-state" className="text-xs px-2 py-0.5 rounded border border-[#E4E6E1] dark:border-[#243530]">{t(STATE_KEY[s.state] ?? 'sh_s_draft')}</span></div>
              {s.state === 'draft' && (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid="shf-consent" checked={c.c} onChange={(e) => setConsent({ ...consent, [s.id]: { ...c, c: e.target.checked } })} />{t('shf_consent')}</label>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid="shf-rights" checked={c.r} onChange={(e) => setConsent({ ...consent, [s.id]: { ...c, r: e.target.checked } })} />{t('shf_rights')}</label>
                  <button type="button" data-testid="shf-request" disabled={!c.c || !c.r || !s.book} className={btn} onClick={() => { void call('POST', `/api/sharing/${s.id}/request-review`, { kind: 'book', title: s.title, text: s.description ?? '', book: s.book, consent: c.c, ownsRights: c.r }).then(() => load()); }}>{t('shf_request')}</button>
                </div>
              )}
              {s.state === 'approved' && <button type="button" data-testid="shf-publish" className={btn} onClick={() => { if (window.confirm(t('shf_publish_confirm'))) void call('POST', `/api/sharing/${s.id}/publish`, { consent: true }).then(() => load()); }}>{t('shf_publish')}</button>}
              {['draft', 'pending_review', 'approved', 'published'].includes(s.state) && <button type="button" data-testid="shf-withdraw" className={btn} onClick={() => { if (window.confirm(t('sh_withdraw_confirm'))) void call('POST', `/api/sharing/${s.id}/withdraw`, {}).then(() => load()); }}>{t('shf_withdraw')}</button>}
            </li>
          );
        })}
      </ul>
      <h4 className="font-bold pt-2">{t('shf_list_title')}</h4>
      <input data-testid="shf-search" className={`${inp} w-full`} placeholder={t('shf_search')} value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="text-xs text-[#5E6D66]">{t('shf_unverified_note')}</p>
      <ul data-testid="shf-list" className="space-y-2">
        {shown.length === 0 && <li className="text-xs text-[#5E6D66]">{t('shf_empty')}</li>}
        {shown.map((b) => (
          <li key={b.id} data-testid="shf-book" className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-1 text-xs">
            <strong className="text-sm">{b.title}</strong>
            <div>{b.author}{b.publisher ? ` · ${b.publisher}` : ''}{b.year ? ` · ${b.year}` : ''} · {b.language}{b.category ? ` · ${b.category}` : ''}</div>
            <div>{t(`shf_lic_${b.license}` as MessageKey)}{b.licenseNote ? ` (${b.licenseNote})` : ''} · {b.source}</div>
            {b.description && <p className="whitespace-pre-wrap">{b.description}</p>}
            {b.readUrl ? <a href={b.readUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline">{t('shf_open')}</a> : <span>{t('shf_no_link')}</span>}
            <button type="button" className={`${btn} ms-2`} onClick={() => { const r = window.prompt(t('sh_report_prompt')); if (r && r.trim()) void call('POST', `/api/shelf/${b.id}/report`, { reason: r }); }}>{t('sh_report')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
