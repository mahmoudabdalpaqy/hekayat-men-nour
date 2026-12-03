import type { SaveState } from '../lib/draftClient';
import { draftStatusText } from '../lib/draftClient';

const TONE: Record<string, string> = {
  info: 'text-[#5B6B66] dark:text-[#9DB3AB]',
  ok: 'text-emerald-700 dark:text-emerald-400',
  warn: 'text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 dark:text-amber-200 dark:bg-amber-950 dark:border-amber-800',
  error: 'text-red-900 bg-red-50 border border-red-300 rounded-lg px-3 py-2 font-semibold dark:text-red-200 dark:bg-red-950 dark:border-red-800',
};

/** One line: what is saved, where, and when. Says "على الخادم" only when the server really has the draft. */
export function DraftStatus({ state, notice, onDismiss }: { state: SaveState; notice?: string | null; onDismiss?: () => void }) {
  const s = draftStatusText(state);
  return (
    <div dir="rtl" className="space-y-1" data-testid="draft-status">
      {notice && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <span>{notice}</span>
          {onDismiss && <button type="button" onClick={onDismiss} className="shrink-0 underline">إخفاء</button>}
        </div>
      )}
      {s.text && <p role="status" aria-live="polite" data-state={state.kind} className={`text-sm ${TONE[s.tone]}`}>{s.text}</p>}
    </div>
  );
}
