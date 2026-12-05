import { useCallback, useEffect, useState } from 'react';
import { Bookmark, BookmarkCheck, ListTree, Search, StickyNote, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';

export interface ReaderBookmark { id: string; bookId: string; page: number; label: string }
export interface ReaderNote { id: string; bookId: string; page: number; quote: string; text: string }
interface ReaderState { bookmarks: ReaderBookmark[]; notes: ReaderNote[] }

/** Bookmark this page, write a note (with the selected text as its quote), see this book's bookmarks and notes. */
export function ReaderTools({ bookId, page, onGoTo }: { bookId: string; page: number; onGoTo: (p: number) => void }) {
  const { t } = useI18n();
  const [state, setState] = useState<ReaderState>({ bookmarks: [], notes: [] });
  const [noteText, setNoteText] = useState('');
  const [quote, setQuote] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  // Chapter index (mandate 9.2): detected sections of this book, loaded on first open.
  const [indexOpen, setIndexOpen] = useState(false);
  const [sections, setSections] = useState<Array<{ title: string; page: number }> | null>(null);
  const [sectionsErr, setSectionsErr] = useState(false);
  const [custom, setCustom] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Array<{ title: string; page: number }>>([]);
  const [newTitle, setNewTitle] = useState('');
  // Search inside the book (mandate 9).
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Array<{ page: number; count: number; snippet: string }> | null>(null);
  const runFind = async () => {
    setMsg(null);
    try {
      const r = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}/find?q=${encodeURIComponent(q)}`);
      if (!r.ok) throw new Error();
      setHits(((await r.json()) as { pages: Array<{ page: number; count: number; snippet: string }> }).pages);
    } catch { setMsg(t('rd_err')); }
  };
  const saveIndex = async (list: Array<{ title: string; page: number }>) => {
    const r = await authFetch('/api/reader/sections', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookId, sections: list }) });
    if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setMsg(j.error || t('rd_err')); return; }
    setSections(((await r.json()) as { sections: Array<{ title: string; page: number }> }).sections); setCustom(true); setEditing(false);
  };
  const resetIndex = async () => {
    const r = await authFetch(`/api/reader/sections/${encodeURIComponent(bookId)}`, { method: 'DELETE' });
    if (!r.ok) { setMsg(t('rd_err')); return; }
    const g = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}/sections`);
    if (g.ok) setSections(((await g.json()) as { sections: Array<{ title: string; page: number }> }).sections);
    setCustom(false); setEditing(false);
  };
  const toggleIndex = async () => {
    const next = !indexOpen;
    setIndexOpen(next);
    if (!next || sections !== null) return;
    try {
      const r = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}/sections`);
      if (!r.ok) throw new Error();
      const j = (await r.json()) as { sections: Array<{ title: string; page: number }>; custom?: boolean };
      setSections(j.sections); setCustom(!!j.custom);
    } catch { setSectionsErr(true); }
  };

  const load = useCallback(async () => {
    try {
      const r = await authFetch('/api/reader/state');
      if (!r.ok) throw new Error();
      const j = (await r.json()) as ReaderState;
      setState({ bookmarks: j.bookmarks.filter((b) => b.bookId === bookId), notes: j.notes.filter((n) => n.bookId === bookId) });
    } catch { setMsg(t('rd_err')); }
  }, [bookId, t]);
  useEffect(() => { void load(); }, [load]);

  const call = async (method: string, url: string, body?: unknown) => {
    setMsg(null);
    try {
      const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; throw new Error(j.error || t('rd_err')); }
      await load();
      return true;
    } catch (e) { setMsg(e instanceof Error ? e.message : t('rd_err')); return false; }
  };

  const here = state.bookmarks.find((b) => b.page === page);
  const captureSelection = () => { const s = window.getSelection()?.toString().trim() ?? ''; setQuote(s.slice(0, 1000)); };

  return (
    <div className="border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm" data-testid="reader-tools">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="rd-bookmark" onClick={() => (here ? call('DELETE', `/api/reader/bookmarks/${here.id}`) : call('POST', '/api/reader/bookmarks', { bookId, page }))}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29]">
          {here ? <BookmarkCheck className="w-4 h-4 text-[#0D5C46]" /> : <Bookmark className="w-4 h-4" />}
          <span>{here ? t('rd_unmark') : t('rd_mark')}</span>
        </button>
        <button type="button" data-testid="rd-use-selection" onClick={captureSelection}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29]">
          <StickyNote className="w-4 h-4" /><span>{t('rd_use_selection')}</span>
        </button>
        <button type="button" data-testid="rd-index" onClick={() => void toggleIndex()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29]">
          <ListTree className="w-4 h-4" /><span>{t('rd_index')}</span>
        </button>
      </div>
      <div className="flex gap-2">
        <input data-testid="rd-find-input" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} placeholder={t('rd_find_ph')}
          onKeyDown={(e) => { if (e.key === 'Enter') void runFind(); }}
          className="flex-1 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1.5 text-sm" />
        <button type="button" data-testid="rd-find-btn" onClick={() => void runFind()} disabled={q.trim().length < 2}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium disabled:opacity-40">
          <Search className="w-4 h-4" /><span>{t('rd_find_btn')}</span>
        </button>
      </div>
      {hits !== null && (
        <div data-testid="rd-find-results" className="max-h-56 overflow-y-auto rounded-lg border border-[#E4E6E1] dark:border-[#243530] p-2">
          {hits.length === 0 && <p className="text-xs text-[#5E6D66] dark:text-[#9DB3AB]">{t('rd_find_none')}</p>}
          <ul className="space-y-1">
            {hits.map((h) => (
              <li key={h.page}>
                <button type="button" data-testid="rd-find-hit" onClick={() => onGoTo(h.page)} className="w-full text-start px-2 py-1.5 rounded text-xs hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29]">
                  <span className="font-medium text-[#0D5C46] dark:text-[#34D399]">{t('rd_page')} {h.page}</span> <span className="text-[#5E6D66]">· {h.count} {t('rd_find_hits')}</span>
                  <span className="block text-[#4F5E57] dark:text-[#A3B4AD]">{h.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {indexOpen && (
        <div data-testid="rd-index-panel" className="max-h-56 overflow-y-auto rounded-lg border border-[#E4E6E1] dark:border-[#243530] p-2">
          {sectionsErr && <p className="text-xs text-red-700 dark:text-red-300">{t('rd_err')}</p>}
          {!sectionsErr && sections === null && <p className="text-xs text-[#5E6D66]">...</p>}
          {sections !== null && sections.length === 0 && <p className="text-xs text-[#5E6D66] dark:text-[#9DB3AB]">{t('rd_index_empty')}</p>}
          {sections !== null && custom && <p className="text-[11px] text-[#5E6D66] dark:text-[#9DB3AB] mb-1">{t('rd_idx_custom')}</p>}
          {sections !== null && editing && (
            <div data-testid="rd-idx-editor" className="space-y-1 mb-2">
              {draft.map((d, i) => (
                <div key={i} className="flex items-center gap-1 text-xs">
                  <input value={d.title} maxLength={200} onChange={(e) => setDraft(draft.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} className="flex-1 rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-1.5 py-1" />
                  <span className="text-[#5E6D66]">{d.page}</span>
                  <button type="button" aria-label={t('rd_delete')} onClick={() => setDraft(draft.filter((_, j) => j !== i))} className="text-red-700"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
              <div className="flex items-center gap-1 text-xs">
                <input data-testid="rd-idx-new-title" value={newTitle} maxLength={200} onChange={(e) => setNewTitle(e.target.value)} placeholder={t('rd_idx_title_ph')} className="flex-1 rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-1.5 py-1" />
                <button type="button" data-testid="rd-idx-add" disabled={!newTitle.trim()} onClick={() => { setDraft([...draft, { title: newTitle.trim(), page }].sort((a, b) => a.page - b.page)); setNewTitle(''); }} className="px-2 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] disabled:opacity-40">{t('rd_idx_add')}</button>
              </div>
              <button type="button" data-testid="rd-idx-save" onClick={() => void saveIndex(draft)} className="px-3 py-1 rounded bg-[#0D5C46] text-white text-xs">{t('rd_idx_save')}</button>
            </div>
          )}
          {sections !== null && !editing && (
            <div className="flex gap-2 mb-1">
              <button type="button" data-testid="rd-idx-edit" onClick={() => { setDraft(sections.map((x) => ({ ...x }))); setEditing(true); }} className="text-[11px] underline">{t('rd_idx_edit')}</button>
              {custom && <button type="button" data-testid="rd-idx-reset" onClick={() => void resetIndex()} className="text-[11px] underline">{t('rd_idx_reset')}</button>}
            </div>
          )}
          {sections !== null && sections.length > 0 && !editing && (
            <ul className="space-y-0.5">
              {sections.map((s) => (
                <li key={`${s.page}-${s.title}`}>
                  <button type="button" data-testid="rd-index-item" onClick={() => onGoTo(s.page)}
                    className={`w-full text-start px-2 py-1.5 rounded text-xs hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] ${s.page === page ? 'font-bold text-[#0D5C46] dark:text-[#34D399]' : ''}`}>
                    {s.title} <span className="text-[#5E6D66]">· {t('rd_page')} {s.page}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {quote && <blockquote data-testid="rd-quote" className="border-s-4 border-[#0D5C46] ps-3 text-xs text-[#4F5E57] dark:text-[#A3B4AD]">{quote}</blockquote>}
      <div className="flex gap-2">
        <textarea data-testid="rd-note-text" value={noteText} onChange={(e) => setNoteText(e.target.value)} maxLength={4000} rows={2} placeholder={t('rd_note_ph')}
          className="flex-1 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-transparent p-2 text-sm" />
        <button type="button" data-testid="rd-add-note" disabled={!noteText.trim()}
          onClick={async () => { if (await call('POST', '/api/reader/notes', { bookId, page, quote, text: noteText })) { setNoteText(''); setQuote(''); } }}
          className="px-3 py-1.5 rounded-lg bg-[#0D5C46] text-white text-xs font-medium disabled:opacity-40">{t('rd_add_note')}</button>
      </div>
      {msg && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{msg}</p>}
      {state.bookmarks.length > 0 && (
        <div data-testid="rd-bookmarks" className="flex flex-wrap gap-1.5">
          {[...state.bookmarks].sort((a, b) => a.page - b.page).map((b) => (
            <button key={b.id} type="button" onClick={() => onGoTo(b.page)} className="px-2 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] text-xs">{t('rd_page')} {b.page}{b.label ? `: ${b.label}` : ''}</button>
          ))}
        </div>
      )}
      {state.notes.length > 0 && (
        <ul data-testid="rd-notes" className="space-y-2">
          {[...state.notes].sort((a, b) => a.page - b.page).map((n) => (
            <li key={n.id} className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-2 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => onGoTo(n.page)} className="font-medium text-[#0D5C46] dark:text-[#34D399]">{t('rd_page')} {n.page}</button>
                <button type="button" aria-label={t('rd_delete')} onClick={() => { if (window.confirm(t('rd_confirm_delete'))) void call('DELETE', `/api/reader/notes/${n.id}`); }} className="text-red-700"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
              {n.quote && <blockquote className="border-s-2 border-[#0D5C46] ps-2 text-[#4F5E57] dark:text-[#A3B4AD]">{n.quote}</blockquote>}
              <p className="whitespace-pre-wrap">{n.text}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
