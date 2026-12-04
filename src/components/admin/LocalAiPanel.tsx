import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../../lib/apiClient';

interface Local {
  device: { totalMemoryMB: number; cpuCores: number; platform: string };
  recommended: { tier: number; why: string };
  concurrencyLimit: number;
  ollama: { available: boolean; baseUrl: string; error?: string; models: Array<{ name: string; sizeBytes: number; fit: 'fits' | 'tight' | 'too-large' }> };
  disk: { modelsDir: string; freeBytes: number | null };
  maxModelBytes: number;
  assumes: string;
}
const gb = (b: number | null) => (b === null ? 'غير معروف' : `${(b / 1024 ** 3).toFixed(2)} جيجا`);
const FIT: Record<string, string> = { fits: 'يناسب', tight: 'ضيّق', 'too-large': 'أكبر من اللازم' };
const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const btn = 'px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] disabled:opacity-40';

/** Admin only. Facts about a local Ollama, and owner-pressed download/removal. Detection and recommendation: no feature uses a local model yet. */
export function LocalAiPanel() {
  const [d, setD] = useState<Local | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [quote, setQuote] = useState<{ name: string; sizeBytes: number; freeBytes: number | null; tooLarge: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const r = await authFetch('/api/admin/ai-local'); if (r.ok) setD((await r.json()) as Local); else setMsg('تعذّر التحميل'); } catch { setMsg('تعذّر التحميل'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const post = async (path: string, body: unknown) => {
    setBusy(true); setMsg(null);
    try {
      const r = await authFetch(`/api/admin/ai-local/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) { setMsg(String(j.error ?? 'فشل')); return null; }
      return j;
    } catch { setMsg('فشل الاتصال'); return null; } finally { setBusy(false); }
  };

  // M9 storage guard: this device's own storage estimate is checked BEFORE any pull request is made.
  // Low space refuses the download with a message and no network request for the model at all.
  const pullWithGuard = async () => {
    if (!quote) return;
    try {
      const est = await navigator.storage?.estimate?.();
      if (est && typeof est.quota === 'number' && typeof est.usage === 'number') {
        const free = est.quota - est.usage;
        if (quote.sizeBytes * 1.1 > free) {
          setMsg(`مرفوض: مساحة هذا الجهاز لا تكفي لتنزيل ${quote.name} (${gb(quote.sizeBytes)}). المتاح حسب تقدير المتصفح نحو ${gb(free)}. لم يبدأ أي تنزيل.`);
          return;
        }
      }
    } catch { /* no estimate available: the server-side disk check still guards */ }
    if (!window.confirm(`تنزيل ${quote.name} بحجم ${gb(quote.sizeBytes)}؟ يُحفظ النموذج على هذا الجهاز فقط، ولا تستخدمه أي ميزة في التطبيق بعد.`)) return;
    const r = await post('pull', { name: quote.name, confirmedSizeBytes: quote.sizeBytes });
    if (r) { setMsg(`نُزّل ${quote.name}`); setQuote(null); void load(); }
  };

  if (!d) return <div className={box} data-testid="local-ai-panel">{msg ?? '...'}</div>;
  return (
    <div className={box} data-testid="local-ai-panel">
      <h3 className="font-semibold">الذكاء الاصطناعي المحلي (كشف وتوصية فقط)</h3>
      <p className="text-xs opacity-80">لا توجد ميزة في التطبيق تستخدم نموذجاً محلياً بعد. هذه اللوحة تعرض الحقائق وتتيح التنزيل والحذف بضغطة منك فقط. {d.assumes}.</p>
      <ul className="text-xs space-y-1">
        <li>الذاكرة: {(d.device.totalMemoryMB / 1024).toFixed(1)} جيجا، الأنوية: {d.device.cpuCores}</li>
        <li>المستوى الموصى به: {d.recommended.tier} ({d.recommended.why}). ملاءمة النماذج للذاكرة تقدير بقاعدة تقريبية وليست قياساً.</li>
        <li>الحد الأقصى لعمليات الذكاء الاصطناعي المتزامنة: {d.concurrencyLimit}</li>
        <li>المساحة الفارغة لمجلد النماذج: {gb(d.disk.freeBytes)}</li>
        <li>أكبر نموذج يُسمح بتنزيله: {gb(d.maxModelBytes)} (تخمين غير مقيس: نحو 4 جيجا ذاكرة أثناء التشغيل على جهاز 8 جيجا بدون GPU؛ لم يُجرَّب مع نموذج حقيقي)</li>
      </ul>
      {d.ollama.available ? (
        <table className="w-full text-xs" data-testid="local-models">
          <thead><tr className="text-start"><th>النموذج</th><th>الحجم</th><th>الملاءمة للذاكرة</th><th>الحذف يحرّر</th><th /></tr></thead>
          <tbody>
            {d.ollama.models.length === 0 && <tr><td colSpan={5}>لا نماذج مثبّتة في Ollama.</td></tr>}
            {d.ollama.models.map((m) => (
              <tr key={m.name}>
                <td dir="ltr">{m.name}</td><td>{gb(m.sizeBytes)}</td><td>{FIT[m.fit]}</td><td>≈ {gb(m.sizeBytes)}</td>
                <td><button className={btn} disabled={busy} onClick={async () => {
                  if (!window.confirm(`حذف ${m.name}؟ سيحرّر نحو ${gb(m.sizeBytes)}.`)) return;
                  const r = await post('delete', { name: m.name });
                  if (r) { setMsg(`حُذف ${m.name}. المساحة المحرَّرة فعلياً: ${gb(r.freedBytes as number | null)}`); void load(); }
                }}>حذف</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="text-xs" data-testid="ollama-off">Ollama غير متاح: {d.ollama.error ?? ''} (ليس شرطاً لتشغيل التطبيق).</p>}
      {d.ollama.available && (
        <div className="space-y-2" data-testid="pull-box">
          <div className="flex gap-2">
            <input dir="ltr" className="flex-1 border rounded-lg px-2 py-1 bg-transparent" placeholder="اسم النموذج، مثال: name:tag" value={name} onChange={(e) => { setName(e.target.value); setQuote(null); }} />
            <button className={btn} disabled={busy || !name.trim()} onClick={async () => { const r = await post('size', { name: name.trim() }); if (r) setQuote(r as unknown as NonNullable<typeof quote>); }}>اعرض الحجم</button>
          </div>
          {quote && (
            <div className="text-xs space-y-1">
              <div>الحجم: {gb(quote.sizeBytes)} · المساحة الفارغة: {gb(quote.freeBytes)}</div>
              {quote.tooLarge ? <div className="text-red-600">أكبر من الحد المسموح لجهاز 8 جيجا. لن يُنزَّل.</div>
                : <button className={btn} disabled={busy} data-testid="pull-now" onClick={() => void pullWithGuard()}>نزّل الآن ({gb(quote.sizeBytes)})</button>}
            </div>
          )}
        </div>
      )}
      {msg && <div role="status" className="text-xs">{msg}</div>}
    </div>
  );
}
