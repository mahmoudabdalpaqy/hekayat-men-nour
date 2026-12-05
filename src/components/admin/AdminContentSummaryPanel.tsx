import { useEffect, useState } from 'react';
import { authFetch } from '../../lib/apiClient';

interface Summary {
  shares: { byState: Record<string, number>; openReports: number };
  encyclopedia: { byState: Record<string, number>; total: number };
  academy: { courses: number; questionsDraft: number; questionsApproved: number };
}
const box = 'bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-3';

/** Counts of content waiting for a human reviewer, including open reports. Display only. */
export function AdminContentSummaryPanel() {
  const [s, setS] = useState<Summary | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    void authFetch('/api/admin/content-summary').then(async (r) => { if (r.ok) setS((await r.json()) as Summary); else setErr(true); }).catch(() => setErr(true));
  }, []);
  if (err) return <section data-testid="admin-content-summary" className={box}><p className="text-sm">تعذر تحميل ملخص المحتوى.</p></section>;
  if (!s) return null;
  const n = (o: Record<string, number>, k: string) => o[k] ?? 0;
  return (
    <section data-testid="admin-content-summary" className={box}>
      <h3 className="text-lg font-bold">ما ينتظر المراجعة</h3>
      <ul className="text-sm space-y-1">
        <li data-testid="acs-reports">بلاغات مفتوحة على المشاركات: <b>{s.shares.openReports}</b></li>
        <li data-testid="acs-shares">مشاركات بانتظار القرار: <b>{n(s.shares.byState, 'pending_review')}</b> · منشورة: <b>{n(s.shares.byState, 'published')}</b></li>
        <li data-testid="acs-enc">الموسوعة: مسودات <b>{n(s.encyclopedia.byState, 'draft')}</b> · موثّقة <b>{n(s.encyclopedia.byState, 'verified')}</b> من <b>{s.encyclopedia.total}</b></li>
        <li data-testid="acs-acd">الأكاديمية: مسارات <b>{s.academy.courses}</b> · أسئلة بانتظار الاعتماد <b>{s.academy.questionsDraft}</b> · معتمدة <b>{s.academy.questionsApproved}</b></li>
      </ul>
    </section>
  );
}
