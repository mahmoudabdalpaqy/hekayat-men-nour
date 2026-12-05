import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';
import { EntryEditor, type EntryDraft } from './ContentEditors';

interface Source { title: string; page?: string; url?: string; bookId?: string }
interface Claim { id: string; kind: string; text: string; sources: Source[] }
interface Note { at: string; by: string; note: string; decision: string }
interface Entry { relations?: { entryId: string; kind: string }[]; id: string; kind: string; title: string; aliases?: string[]; dates?: EntryDraft['dates']; summary: string; claims: Claim[]; verification: string; origin: 'human' | 'ai'; reviewNotes: Note[] }

const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const inp = 'rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs';
const btn = 'rounded border border-[#E4E6E1] dark:border-[#243530] px-3 py-1 text-xs font-bold';
const KINDS = ['person', 'event', 'place', 'battle', 'date', 'term', 'book', 'author'] as const;

function SourceLine({ s }: { s: Source }) {
  const label = `${s.title}${s.page ? ` · ${s.page}` : ''}`;
  return s.url ? <a className="underline" href={s.url} target="_blank" rel="noreferrer">{label}</a> : <span>{label}</span>;
}

/** Reader view: verified entries only, each claim shown with the source it can be checked against. */
export function EncyclopediaPanel() {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const load = useCallback(async () => {
    const r = await authFetch(`/api/encyclopedia?q=${encodeURIComponent(q.trim())}`);
    const j = (await r.json().catch(() => ({}))) as { entries?: Entry[] };
    setEntries(r.ok ? j.entries ?? [] : []);
  }, [q]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section data-testid="encyclopedia-panel" className={box}>
      <h3 className="text-lg font-bold">{t('enc_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('enc_intro')}</p>
      <input data-testid="enc-search" className={`${inp} w-full`} placeholder={t('enc_search_ph')} value={q} onChange={(e) => setQ(e.target.value)} />
      {entries && entries.length === 0 && <p data-testid="enc-empty" className="text-xs">{t('enc_empty')}</p>}
      {(entries ?? []).map((e) => (
        <article key={e.id} data-testid="enc-item" className="border-t pt-2 space-y-1">
          <h4 className="font-bold">{e.title} <span className="text-xs font-normal">({t(`enc_kind_${e.kind}` as never)})</span></h4>
          <p>{e.summary}</p>
          <ul className="text-xs list-disc ps-5">{e.claims.map((c) => <li key={c.id}>{c.kind !== 'fact' && <b>[{t(`enc_claim_${c.kind}` as never)}] </b>}{c.sources.map((s, i) => <span key={i}><SourceLine s={s} /> </span>)}</li>)}</ul>
        </article>
      ))}
    </section>
  );
}

/** Admin view: draft from a real book page, review, send back or verify. Verification is refused by the server for the author. */
export function AdminEncyclopediaPanel() {
  const { t } = useI18n();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [bookId, setBookId] = useState('');
  const [page, setPage] = useState('1');
  const [kind, setKind] = useState<string>('term');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(async () => {
    const r = await authFetch('/api/admin/encyclopedia');
    const j = (await r.json().catch(() => ({}))) as { entries?: Entry[] };
    if (r.ok) setEntries(j.entries ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);
  const call = async (url: string, method: string, body?: unknown) => {
    setMsg(null);
    const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) setMsg(j.error || t('enc_error'));
    else setMsg(t('enc_done'));
    await load();
  };
  return (
    <section data-testid="admin-encyclopedia" className={box}>
      <h3 className="text-lg font-bold">{t('enc_admin_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('enc_admin_intro')}</p>
      <div className="grid grid-cols-2 gap-2">
        <input data-testid="enc-book" className={inp} placeholder={t('enc_book_ph')} value={bookId} onChange={(e) => setBookId(e.target.value)} />
        <input data-testid="enc-page" className={inp} type="number" min={1} value={page} onChange={(e) => setPage(e.target.value)} />
        <input data-testid="enc-title" className={inp} placeholder={t('enc_title_ph')} value={title} onChange={(e) => setTitle(e.target.value)} />
        <select data-testid="enc-kind" className={inp} value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{t(`enc_kind_${k}` as never)}</option>)}</select>
      </div>
      <button data-testid="enc-draft" className={btn} onClick={() => void call('/api/admin/encyclopedia/draft', 'POST', { bookId, page: Number(page), kind, title })}>{t('enc_draft')}</button>
      {msg && <p data-testid="enc-msg" role="status" className="text-xs">{msg}</p>}
      {creating
        ? <EntryEditor others={entries} onCancel={() => setCreating(false)} onSaved={() => { setCreating(false); void load(); }} />
        : <button data-testid="enc-new" className={btn} onClick={() => setCreating(true)}>{t('ed_entry_new')}</button>}
      <input data-testid="enc-note" className={`${inp} w-full`} placeholder={t('enc_note_ph')} value={note} onChange={(e) => setNote(e.target.value)} />
      {entries.map((e) => (
        <article key={e.id} data-testid="enc-admin-item" className="border-t pt-2 space-y-1">
          <h4 className="font-bold">{e.title} <span data-testid="enc-state" className="text-xs font-normal">[{t(`enc_state_${e.verification}` as never)}{e.origin === 'ai' ? ` · ${t('enc_ai_origin')}` : ''}]</span></h4>
          <p className="text-xs">{e.summary}</p>
          <ul className="text-xs list-disc ps-5">{e.claims.map((c) => <li key={c.id}>{c.sources.map((s, i) => <span key={i}><SourceLine s={s} /> </span>)}</li>)}</ul>
          {editing === e.id && <EntryEditor others={entries} entry={e as unknown as EntryDraft} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
          <div className="flex gap-2">
            <button data-testid="enc-edit" className={btn} onClick={() => setEditing(editing === e.id ? null : e.id)}>{t('ed_edit')}</button>
            <button data-testid="enc-verify" className={btn} onClick={() => void call(`/api/admin/encyclopedia/${e.id}/review`, 'POST', { decision: 'verified', note })}>{t('enc_verify')}</button>
            <button data-testid="enc-sendback" className={btn} onClick={() => void call(`/api/admin/encyclopedia/${e.id}/review`, 'POST', { decision: 'sent_back', note })}>{t('enc_sendback')}</button>
            <button data-testid="enc-delete" className={btn} onClick={() => void call(`/api/admin/encyclopedia/${e.id}`, 'DELETE')}>{t('enc_delete')}</button>
          </div>
        </article>
      ))}
    </section>
  );
}
