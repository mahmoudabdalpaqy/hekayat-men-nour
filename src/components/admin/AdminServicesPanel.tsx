import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../../lib/apiClient';

/**
 * Mandate 16: services status, zero-cost state, allowed providers, local/external operation counts
 * and refusal reasons. Display only: nothing here changes any setting, and no monetary cost numbers
 * are shown (counts only), so the panel can never bypass or misstate the zero-cost policy.
 */

interface Services {
  server: { uptimeSec: number; node: string; platform: string; memoryRssMB: number };
  dataDir: { writable: boolean; freeBytes: number | null };
  registry: { mode: string; firestoreMirrorConfigured: boolean };
  export: { zeroCostLocked: boolean; ffmpegAvailable: boolean };
  indexing: { starterBooksReady: number; starterBooksTotal: number };
}
interface ZeroCost {
  locked: boolean;
  allowExternal: string[];
  day: string;
  providers: Array<{ id: string; label: string; execution: string; billable: boolean; allowedNow: boolean; blockedBy: string | null; callsToday: number; refusedToday: number }>;
}
interface AiStatus {
  operations: Array<{ id: string; label: string; provider: string; allowedNow: boolean; reason?: string; counts: { ok: number; blocked: number; error: number } }>;
  notBuilt: string[];
}

const box = 'bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4';
const gb = (b: number | null) => (b === null ? 'غير معروف' : `${(b / 1024 ** 3).toFixed(1)} جيجا`);
const ok = (v: boolean) => (v ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400');
const hhmm = (s: number) => (s < 3600 ? `${Math.floor(s / 60)} دقيقة` : `${Math.floor(s / 3600)} ساعة ${Math.floor((s % 3600) / 60)} دقيقة`);

export function AdminServicesPanel() {
  const [services, setServices] = useState<Services | null>(null);
  const [zero, setZero] = useState<ZeroCost | null>(null);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, z, a] = await Promise.all([
        authFetch('/api/admin/services'),
        authFetch('/api/admin/zero-cost'),
        authFetch('/api/admin/ai-status'),
      ]);
      if (!s.ok || !z.ok || !a.ok) { setErr('تعذر جلب حالة الخدمات.'); return; }
      setServices((await s.json()) as Services);
      setZero((await z.json()) as ZeroCost);
      setAi((await a.json()) as AiStatus);
    } catch { setErr('تعذر جلب حالة الخدمات.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (err) return <section className={box} data-testid="admin-services"><p className="text-sm text-red-700">{err}</p></section>;
  if (!services || !zero || !ai) return <section className={box} data-testid="admin-services"><p className="text-sm">...</p></section>;

  return (
    <section className={box} data-testid="admin-services">
      <h3 className="text-base font-bold">حالة الخدمات وسياسة صفر تكلفة</h3>

      <ul className="text-xs space-y-1" data-testid="services-list">
        <li>الخادم: <span className={ok(true)}>يعمل</span> منذ {hhmm(services.server.uptimeSec)} · Node <span dir="ltr">{services.server.node}</span> · ذاكرة {services.server.memoryRssMB} ميجا</li>
        <li>مجلد البيانات: <span className={ok(services.dataDir.writable)}>{services.dataDir.writable ? 'قابل للكتابة' : 'غير قابل للكتابة'}</span> · المساحة الفارغة {gb(services.dataDir.freeBytes)}</li>
        <li>السجل (قاعدة البيانات المحلية): ملفات JSON محلية{services.registry.firestoreMirrorConfigured ? ' · النسخة المرآتية في Firestore مفعّلة' : ' · لا توجد مرآة Firestore (وضع محلي)'}</li>
        <li>الذكاء الاصطناعي: <span className={ok(zero.locked)}>{zero.locked ? 'ZERO_COST_LOCKED مفعّل' : 'القفل مرفوع'}</span> · المزودون الخارجيون المسموحون: {zero.allowExternal.length === 0 ? 'لا أحد' : zero.allowExternal.join('، ')}</li>
        <li>التصدير: {services.export.zeroCostLocked ? 'موقوف بالقفل' : 'متاح'} · ffmpeg <span className={ok(services.export.ffmpegAvailable)}>{services.export.ffmpegAvailable ? 'موجود' : 'غير موجود'}</span></li>
        <li>الفهرسة: كتب البداية الجاهزة {services.indexing.starterBooksReady} من {services.indexing.starterBooksTotal}</li>
      </ul>

      <div className="overflow-x-auto">
        <table className="w-full text-xs" data-testid="providers-table">
          <thead><tr className="text-start border-b border-[#E4E6E1] dark:border-[#243530]"><th className="py-1">المزود</th><th>التنفيذ</th><th>مأذون الآن</th><th>سبب المنع</th><th>نداءات اليوم</th><th>مرفوض اليوم</th></tr></thead>
          <tbody>
            {zero.providers.map((p) => (
              <tr key={p.id} className="border-b border-[#F0F1EE] dark:border-[#1E2E29]">
                <td className="py-1">{p.label}</td>
                <td>{p.execution === 'external' ? 'خارجي' : 'محلي'}</td>
                <td className={ok(p.allowedNow)}>{p.allowedNow ? 'نعم' : 'لا'}</td>
                <td dir="ltr">{p.blockedBy ?? '—'}</td>
                <td>{p.callsToday}</td>
                <td>{p.refusedToday}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs" data-testid="ai-ops-table">
          <thead><tr className="text-start border-b border-[#E4E6E1] dark:border-[#243530]"><th className="py-1">العملية</th><th>المزود</th><th>مأذونة الآن</th><th>السبب إن مُنعت</th><th>ناجحة</th><th>ممنوعة</th><th>أخطاء</th></tr></thead>
          <tbody>
            {ai.operations.map((o) => (
              <tr key={o.id} className="border-b border-[#F0F1EE] dark:border-[#1E2E29]">
                <td className="py-1">{o.label}</td>
                <td>{o.provider}</td>
                <td className={ok(o.allowedNow)}>{o.allowedNow ? 'نعم' : 'لا'}</td>
                <td>{o.allowedNow ? '—' : o.reason ?? ''}</td>
                <td>{o.counts.ok}</td><td>{o.counts.blocked}</td><td>{o.counts.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {ai.notBuilt.length > 0 && (
        <p className="text-[11px] text-[#5E6D66] dark:text-[#9DB3AB]">غير مبني بعد (قولاً واحداً): {ai.notBuilt.join(' · ')}</p>
      )}
    </section>
  );
}
