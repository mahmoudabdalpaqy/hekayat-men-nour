import { useCallback, useEffect, useState } from 'react';
import { useI18n, type MessageKey } from '../i18n';
import { useStudioData } from '../contexts/StudioDataContext';
import { authFetch } from '../lib/apiClient';

type State = 'draft' | 'pending_review' | 'approved' | 'published' | 'rejected' | 'withdrawn';
const STATE_KEY: Record<State, MessageKey> = { draft: 'sh_s_draft', pending_review: 'sh_s_pending', approved: 'sh_s_approved', published: 'sh_s_published', rejected: 'sh_s_rejected', withdrawn: 'sh_s_withdrawn' };
interface Hist { at: string; from: string; to: string; by: string; reason: string }
interface OwnerShare { id: string; kind?: string; storyId: string; state: State; title: string; verification: string; history: Hist[]; openReports: number }
interface ReviewShare extends OwnerShare { ownerUid: string; snapshot: { text: string; references: Array<{ bookTitle: string; author: string }>; book?: { author: string; publisher: string; year: number | null; language: string; license: string; licenseNote: string; source: string; readUrl: string } }; ownerConfirmedRights: boolean; reports: Array<{ id: string; reason: string; status: string }> }
interface Published { id: string; title: string; text: string; verification: string }

function useApi() {
  const { t } = useI18n();
  const [msg, setMsg] = useState<string | null>(null);
  const call = useCallback(async (method: string, url: string, body?: unknown) => {
    setMsg(null);
    try {
      const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j as { error?: string }).error || t('sh_err'));
      return j as Record<string, unknown>;
    } catch (e) { setMsg(e instanceof Error ? e.message : t('sh_err')); return null; }
  }, [t]);
  return { call, msg };
}

const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const btn = 'px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] disabled:opacity-40';

/** The owner's side: share one of my stories, ask for review (with consent), publish after approval, withdraw. Plus what others published. */
export function SharingPanel() {
  const { t } = useI18n();
  const { stories } = useStudioData();
  const { call, msg } = useApi();
  const [mine, setMine] = useState<OwnerShare[]>([]);
  const [feed, setFeed] = useState<Published[]>([]);
  const [pick, setPick] = useState('');
  const [consent, setConsent] = useState<Record<string, { c: boolean; r: boolean }>>({});

  const load = useCallback(async () => {
    const a = await call('GET', '/api/sharing/mine'); if (a) setMine((a.shares as OwnerShare[]) ?? []);
    const b = await call('GET', '/api/shared/stories'); if (b) setFeed((b.stories as Published[]) ?? []);
  }, [call]);
  useEffect(() => { void load(); }, [load]);
  const act = async (method: string, url: string, body?: unknown) => { if (await call(method, url, body)) await load(); };
  /** The text sent for review is the story as it is now; the server keeps this copy for the reviewer. */
  const storyBody = (storyId: string) => {
    const st = stories.find((x) => x.id === storyId);
    return { storyId, title: st?.title ?? '', text: st?.revisedText || st?.originalText || '', references: (st?.references ?? []).map((r) => ({ bookTitle: r.bookTitle, author: r.author, volume: r.volume })) };
  };

  return (
    <section data-testid="sharing-panel" className={box}>
      <h3 className="text-lg font-bold">{t('sh_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('sh_intro')}</p>
      <div className="flex flex-wrap gap-2">
        <select data-testid="sh-pick" value={pick} onChange={(e) => setPick(e.target.value)} className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs">
          <option value="">{t('sh_pick')}</option>
          {stories.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button type="button" data-testid="sh-create" disabled={!pick} className={btn} onClick={async () => { await act('POST', '/api/sharing', storyBody(pick)); setPick(''); }}>{t('sh_create')}</button>
      </div>
      {msg && <p role="alert" data-testid="sh-msg" className="text-xs text-red-700 dark:text-red-300">{msg}</p>}
      <ul className="space-y-3">
        {mine.filter((x) => x.kind !== 'book').map((s) => {
          const c = consent[s.id] ?? { c: false, r: false };
          return (
            <li key={s.id} data-testid="sh-item" className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong>{s.title}</strong>
                <span data-testid="sh-state" className="text-xs px-2 py-0.5 rounded bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530]">{t(STATE_KEY[s.state])}</span>
              </div>
              {s.verification !== 'approved' && <p className="text-xs text-amber-800 dark:text-amber-300">{t('sh_unverified')}</p>}
              {s.state === 'draft' && (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid="sh-consent" checked={c.c} onChange={(e) => setConsent({ ...consent, [s.id]: { ...c, c: e.target.checked } })} />{t('sh_consent')}</label>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid="sh-rights" checked={c.r} onChange={(e) => setConsent({ ...consent, [s.id]: { ...c, r: e.target.checked } })} />{t('sh_rights')}</label>
                  <button type="button" data-testid="sh-request" disabled={!c.c || !c.r} className={btn} onClick={() => void act('POST', `/api/sharing/${s.id}/request-review`, { ...storyBody(s.storyId), consent: c.c, ownsRights: c.r })}>{t('sh_request')}</button>
                </div>
              )}
              {s.state === 'approved' && <button type="button" data-testid="sh-publish" className={btn} onClick={() => { if (window.confirm(t('sh_publish_confirm'))) void act('POST', `/api/sharing/${s.id}/publish`, { consent: true }); }}>{t('sh_publish')}</button>}
              {(s.state === 'draft' || s.state === 'pending_review' || s.state === 'approved' || s.state === 'published') && <button type="button" data-testid="sh-withdraw" className={btn} onClick={() => { if (window.confirm(t('sh_withdraw_confirm'))) void act('POST', `/api/sharing/${s.id}/withdraw`, {}); }}>{t('sh_withdraw')}</button>}
              {s.openReports > 0 && <p className="text-xs text-red-700 dark:text-red-300">{t('sh_reports_open')}: {s.openReports}</p>}
              <details className="text-xs"><summary className="cursor-pointer">{t('sh_history')}</summary>
                <ul className="space-y-1 pt-1">{s.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString()} · {h.from} → {h.to} ({h.by}){h.reason ? `: ${h.reason}` : ''}</li>)}</ul>
              </details>
            </li>
          );
        })}
      </ul>
      <h4 className="font-bold pt-2">{t('sh_feed_title')}</h4>
      <ul data-testid="sh-feed" className="space-y-2">
        {feed.length === 0 && <li className="text-xs text-[#5E6D66]">{t('sh_feed_empty')}</li>}
        {feed.map((p) => (
          <li key={p.id} className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-1">
            <strong>{p.title}</strong>
            {p.verification !== 'approved' && <p className="text-xs text-amber-800 dark:text-amber-300">{t('sh_unverified_feed')}</p>}
            <p className="whitespace-pre-wrap text-xs">{p.text}</p>
            <button type="button" className={btn} onClick={() => { const r = window.prompt(t('sh_report_prompt')); if (r && r.trim()) void act('POST', `/api/shared/stories/${p.id}/report`, { reason: r }); }}>{t('sh_report')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The reviewer's side: waiting shares with the snapshot, decision with reason and copyright check, takedown, open reports. */
export function AdminSharingPanel() {
  const { t } = useI18n();
  const { call, msg } = useApi();
  const [rows, setRows] = useState<ReviewShare[]>([]);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [cr, setCr] = useState<Record<string, boolean>>({});
  const load = useCallback(async () => { const a = await call('GET', '/api/admin/sharing'); if (a) setRows((a.shares as ReviewShare[]) ?? []); }, [call]);
  useEffect(() => { void load(); }, [load]);
  const act = async (url: string, body: unknown) => { if (await call('POST', url, body)) await load(); };
  const live = rows.filter((r) => r.state === 'pending_review' || r.state === 'published' || r.state === 'approved');
  return (
    <section data-testid="admin-sharing" className={box}>
      <h3 className="text-lg font-bold">{t('sh_admin_title')}</h3>
      {msg && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{msg}</p>}
      {live.length === 0 && <p className="text-xs text-[#5E6D66]">{t('sh_admin_empty')}</p>}
      <ul className="space-y-3">
        {live.map((r) => (
          <li key={r.id} data-testid="adm-item" className="rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] p-3 space-y-2">
            <div className="flex justify-between gap-2"><strong>{r.title}</strong><span className="text-xs">{t(STATE_KEY[r.state])}</span></div>
            {r.kind === 'book' && r.snapshot.book && (
              <div data-testid="adm-book-meta" className="text-xs space-y-0.5 rounded border border-amber-300 p-2">
                <div>{r.snapshot.book.author} · {r.snapshot.book.publisher} · {r.snapshot.book.year ?? '—'} · {r.snapshot.book.language}</div>
                <div>{t(`shf_lic_${r.snapshot.book.license}` as MessageKey)} {r.snapshot.book.licenseNote} · {r.snapshot.book.source}</div>
                <div dir="ltr">{r.snapshot.book.readUrl || '—'}</div>
              </div>
            )}
            <p className="text-xs whitespace-pre-wrap max-h-40 overflow-y-auto">{r.snapshot.text}</p>
            <p className="text-xs">{t('sh_owner_rights')}: {r.ownerConfirmedRights ? '✓' : '—'}</p>
            {r.reports.filter((p) => p.status === 'open').map((p) => (
              <div key={p.id} className="text-xs text-red-700 dark:text-red-300 flex gap-2 items-center">
                <span>{t('sh_report')}: {p.reason}</span>
                <button type="button" className={btn} onClick={() => void act(`/api/admin/sharing/${r.id}/reports/${p.id}/dismiss`, {})}>{t('sh_dismiss')}</button>
              </div>
            ))}
            <input data-testid="adm-reason" value={reason[r.id] ?? ''} onChange={(e) => setReason({ ...reason, [r.id]: e.target.value })} placeholder={t('sh_reason_ph')} className="w-full rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs" />
            {r.state === 'pending_review' && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-xs"><input type="checkbox" data-testid="adm-copyright" checked={cr[r.id] ?? false} onChange={(e) => setCr({ ...cr, [r.id]: e.target.checked })} />{t('sh_copyright_checked')}</label>
                <button type="button" data-testid="adm-approve" className={btn} disabled={!cr[r.id]} onClick={() => void act(`/api/admin/sharing/${r.id}/decision`, { decision: 'approve', copyrightChecked: true, reason: reason[r.id] })}>{t('sh_approve')}</button>
                <button type="button" data-testid="adm-reject" className={btn} disabled={!(reason[r.id] ?? '').trim()} onClick={() => void act(`/api/admin/sharing/${r.id}/decision`, { decision: 'reject', reason: reason[r.id] })}>{t('sh_reject')}</button>
                <button type="button" data-testid="adm-correct" className={btn} disabled={!(reason[r.id] ?? '').trim()} onClick={() => void act(`/api/admin/sharing/${r.id}/decision`, { decision: 'request_correction', reason: reason[r.id] })}>{t('sh_correct')}</button>
              </div>
            )}
            {(r.state === 'published' || r.state === 'approved') && <button type="button" data-testid="adm-takedown" className={btn} disabled={!(reason[r.id] ?? '').trim()} onClick={() => void act(`/api/admin/sharing/${r.id}/takedown`, { reason: reason[r.id] })}>{t('sh_takedown')}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
