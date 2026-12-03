import type { SaveState } from '../lib/draftClient';
import { draftStatusText } from '../lib/draftClient';

const TONE: Record<string, string> = {
  info: 'text-[#5B6B66] dark:text-[#9DB3AB]',
  ok: 'text-emerald-700 dark:text-emerald-400',
  warn: 'text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 dark:text-amber-200 dark:bg-amber-950 dark:border-amber-800',
  error: 'text-red-900 bg-red-50 border border-red-300 rounded-lg px-3 py-2 font-semibold dark:text-red-200 dark:bg-red-950 dark:border-red-800',
};

/** One line: what is saved, where, and when. Says "على الخادم" only when the server really has the draft. */
type Conflict = { id: string; savedAt: string; content: unknown };
type Draft = { history?: { rev: number; savedAt: string; content: unknown; origin: string }[]; restoreVersion?: (rev: number) => void; state: SaveState; notice: string | null; dismissNotice: () => void; conflicts: Conflict[]; adoptConflict: (id: string) => Promise<void>; discardConflict: (id: string) => Promise<void> };

/** Every field of the other copy, not only the strings: numbers, choices, lists. Field names are shown as stored so nothing is hidden. */
const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));
const preview = (content: unknown): string[] =>
  content && typeof content === 'object' && !Array.isArray(content)
    ? Object.entries(content as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim().length === 0))
        .map(([k, v]) => { const t = show(v); return `${k}: ${t.length > 400 ? `${t.slice(0, 400)}…` : t}`; })
    : [show(content).slice(0, 400)];

/** Shown when two different versions of one draft met. The other version's text is shown in full here and stays pinned until the user chooses. */
function ConflictPanel({ draft }: { draft: Draft }) {
  return (
    <div data-testid="draft-conflicts" className="space-y-2">
      {draft.conflicts.map((c) => (
        <div key={c.id} className="rounded-lg border border-amber-300 bg-white p-3 text-sm dark:border-amber-800 dark:bg-[#16211E]">
          <p className="mb-2 font-semibold">النسخة الأخرى · حُفظت {new Date(c.savedAt).toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}</p>
          {preview(c.content).map((t, i) => <p key={i} data-testid="conflict-text" className="mb-1 whitespace-pre-wrap rounded bg-[#F4F5F2] p-2 text-xs dark:bg-[#1B2A25]">{t}</p>)}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => void draft.adoptConflict(c.id)} className="rounded-lg border border-[#0D5C46] px-3 text-xs">استخدم هذه النسخة (تبقى نسختي الحالية محفوظة هنا بدلاً منها)</button>
            <button type="button" onClick={() => { if (window.confirm('سيُحذف نص هذه النسخة الأخرى نهائياً. متأكد؟')) void draft.discardConflict(c.id); }} className="rounded-lg border border-red-300 px-3 text-xs text-red-800">احذف النسخة الأخرى</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function HistoryPanel({ draft }: { draft: Draft }) {
  const h = draft.history ?? [];
  if (h.length === 0 || !draft.restoreVersion) return null;
  return (
    <details data-testid="draft-history" className="rounded-lg border border-[#D8DDD7] p-2 text-xs dark:border-[#2A3A35]">
      <summary className="cursor-pointer">نسخ أقدم محفوظة على هذا الجهاز ({h.length})</summary>
      <div className="mt-2 space-y-2">
        {h.map((v) => (
          <div key={v.rev} className="rounded bg-[#F4F5F2] p-2 dark:bg-[#1B2A25]">
            <p className="mb-1 font-semibold">{new Date(v.savedAt).toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', second: '2-digit', day: 'numeric', month: 'short' })}</p>
            {preview(v.content).map((t, i) => <p key={i} data-testid="history-text" className="whitespace-pre-wrap">{t}</p>)}
            <button type="button" data-testid="history-restore" onClick={() => draft.restoreVersion?.(v.rev)} className="mt-1 rounded-lg border border-[#0D5C46] px-3">استرجع هذه النسخة</button>
          </div>
        ))}
      </div>
    </details>
  );
}

export function DraftStatus({ draft }: { draft: Draft }) {
  const { state, notice, dismissNotice: onDismiss } = draft;
  const s = draftStatusText(state);
  return (
    <div dir="rtl" className="space-y-1" data-testid="draft-status">
      {notice && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <span>{notice}</span>
          {onDismiss && <button type="button" onClick={onDismiss} className="shrink-0 underline">إخفاء</button>}
        </div>
      )}
      {draft.conflicts.length > 0 && <ConflictPanel draft={draft} />}
      <HistoryPanel draft={draft} />
      {s.text && <p role="status" aria-live="polite" data-state={state.kind} className={`text-sm ${TONE[s.tone]}`}>{s.text}</p>}
    </div>
  );
}
