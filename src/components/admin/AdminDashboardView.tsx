import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  FileCheck2,
  Film,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  Video,
} from 'lucide-react';
import { useStudioData } from '../../contexts/StudioDataContext';
import { AdminServicesPanel } from './AdminServicesPanel';
import { AdminContentSummaryPanel } from './AdminContentSummaryPanel';
import type { ActiveNavSection } from '../../types/studio';
import {
  formatArabicDateTime,
  formatBytesReadable,
  getQuotaThresholdLabel,
  translateAuditAction,
} from './adminUtils';

interface AdminDashboardViewProps {
  onNavigate: (sec: ActiveNavSection) => void;
  onSelectCustomerUid?: (uid: string) => void;
}

export function AdminDashboardView({ onNavigate, onSelectCustomerUid }: AdminDashboardViewProps) {
  const {
    adminDashboard,
    adminAuditLogs,
    adminAlerts,
    fetchAdminDashboard,
    refreshAdminData,
  } = useStudioData();

  const [range, setRange] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredBucket, setHoveredBucket] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchAdminDashboard(range)
      .then((res) => {
        if (active && !res) {
          setError('تعذر جلب إحصائيات المنصة من الخادم.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [range, fetchAdminDashboard]);

  const handleRefresh = async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([refreshAdminData(), fetchAdminDashboard(range)]);
    } catch {
      setError('حدث خطأ أثناء تحديث بيانات لوحة الإدارة.');
    } finally {
      setLoading(false);
    }
  };

  const totals = adminDashboard?.totals;
  const series = adminDashboard?.timeSeries ?? [];
  const nearLimitTenants = adminDashboard?.nearLimitTenants ?? [];

  const maxActivityVal = Math.max(
    1,
    ...series.map((p) => p.booksUploaded + p.storiesCreated + p.verificationsRun + p.exportsCompleted + p.newClients)
  );

  const activeHoverPoint = series.find((s) => s.key === hoveredBucket) || series[series.length - 1] || null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">
            لوحة تحكم إدارة المنصة
          </h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            إحصائيات حقيقية مباشرة من سجل العملاء والقرص الصلب · معزولة تماماً عن مساحتك الشخصية.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 md:shrink-0">
          <div className="inline-flex rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] p-0.5 text-xs">
            {(
              [
                { id: 'daily', label: 'يومياً (14 يوماً)' },
                { id: 'weekly', label: 'أسبوعياً (8 أسابيع)' },
                { id: 'monthly', label: 'شهرياً (6 أشهر)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                  range === opt.id
                    ? 'bg-[#0D5C46] text-white font-medium'
                    : 'text-[#4F5E57] dark:text-[#A3B4AD] hover:text-[#14201B] dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25] whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={handleRefresh} className="underline font-medium cursor-pointer">
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* Primary KPI Grid (11 Real Platform Metrics) */}
      {!totals && loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {Array.from({ length: 11 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 rounded-xl border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] animate-pulse p-4"
            />
          ))}
        </div>
      ) : (
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>إجمالي العملاء</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalTenants ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>الحسابات النشطة</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {totals?.activeTenants ?? 0}
            </p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <UserX className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
              <span>الحسابات الموقوفة</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
              {totals?.suspendedTenants ?? 0}
            </p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>العملاء الجدد (7 أيام)</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.newTenantsLast7Days ?? 0}</p>
            <p className="text-[10px] text-[#5E6D66] font-mono tabular-nums">
              30 يوماً: {totals?.newTenantsLast30Days ?? 0}
            </p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>الكتب المرفوعة</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalBooks ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>القصص المنشأة</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalStories ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <FileCheck2 className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>عمليات التحقق</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalVerifications ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <Film className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>مشاريع الفيديو</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalVideoProjects ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <Video className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>عمليات التصدير</span>
            </p>
            <p className="text-2xl font-bold font-mono tabular-nums">{totals?.totalExports ?? 0}</p>
          </div>

          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-[#0D5C46] dark:text-[#34D399]" />
              <span>إجمالي التخزين المستخدم</span>
            </p>
            <p className="text-lg font-bold font-mono tabular-nums">
              {formatBytesReadable(totals?.totalStorageBytes ?? 0)}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('admin-alerts')}
            className="text-start bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] hover:border-amber-400 rounded-xl p-4 space-y-1 col-span-2 lg:col-span-2 cursor-pointer transition-colors"
          >
            <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3] flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>عملاء قرب استهلاك الحصة (80%+) والتنبيهات</span>
            </p>
            <div className="flex items-baseline gap-4 font-mono tabular-nums">
              <span className="text-2xl font-bold text-amber-700 dark:text-amber-400">
                {totals?.nearLimitCount ?? 0} عميل
              </span>
              <span className="text-xs text-[#5E6D66]">
                100% ممتلئ: {totals?.atLimitCount ?? 0} · تنبيهات مفتوحة: {adminAlerts.length}
              </span>
            </div>
          </button>
        </section>
      )}

      {/* Growth & Activity Chart + Near-Limit Watchlist */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <div>
              <h3 className="text-base font-bold flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399]" />
                <span>نمو الاستخدام والنشاط التشغيلي</span>
              </h3>
              <p className="text-xs text-[#5E6D66]">
                رصد الزمن الحقيقي لتسجيل العملاء والكتب والقصص والتحقق والتصديرات (بيانات فعلية مسجلة).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0D5C46] dark:bg-[#34D399]" /> عملاء جدد
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-sky-600 dark:bg-sky-400" /> كتب وقصص وتحقق
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-600 dark:bg-amber-400" /> تصدير MP4
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-red-600 dark:bg-red-400" /> إخفاقات
              </span>
            </div>
          </div>

          {series.length === 0 ? (
            <div className="py-16 text-center text-xs text-[#5E6D66]">
              لا توجد بيانات زمنية مسجلة بعد لعرض الرسم البياني.
            </div>
          ) : (
            <div className="space-y-4">
              {/* Responsive Bar Visualization */}
              <div className="w-full overflow-x-auto pb-2" tabIndex={0} role="region" aria-label="الرسم البياني للنشاط">
                <div className="min-w-[520px] h-56 flex items-end gap-2 pt-6 border-b border-[#E4E6E1] dark:border-[#243530]">
                  {series.map((pt) => {
                    const contentOps = pt.booksUploaded + pt.storiesCreated + pt.verificationsRun;
                    const total = pt.newClients + contentOps + pt.exportsCompleted + pt.failures;
                    const clientH = Math.round((pt.newClients / maxActivityVal) * 165);
                    const contentH = Math.round((contentOps / maxActivityVal) * 165);
                    const exportH = Math.round((pt.exportsCompleted / maxActivityVal) * 165);
                    const failH = Math.round((pt.failures / maxActivityVal) * 165);
                    const isSelected = activeHoverPoint?.key === pt.key;

                    return (
                      <div
                        key={pt.key}
                        onMouseEnter={() => setHoveredBucket(pt.key)}
                        className={`flex-1 flex flex-col items-center gap-1.5 group cursor-pointer px-0.5 ${
                          isSelected ? 'opacity-100' : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        <span className="text-[10px] font-mono tabular-nums text-[#5E6D66]">
                          {total > 0 ? total : ''}
                        </span>
                        <div className="w-full max-w-[30px] flex flex-col justify-end h-44 rounded-t-md bg-[#F8F8F6] dark:bg-[#111B18] overflow-hidden border border-[#E4E6E1]/60 dark:border-[#243530]/60">
                          {pt.failures > 0 && (
                            <div
                              style={{ height: `${Math.max(4, failH)}px` }}
                              className="w-full bg-red-600 dark:bg-red-400"
                              title={`إخفاقات: ${pt.failures}`}
                            />
                          )}
                          {pt.exportsCompleted > 0 && (
                            <div
                              style={{ height: `${Math.max(4, exportH)}px` }}
                              className="w-full bg-amber-600 dark:bg-amber-400"
                              title={`تصديرات: ${pt.exportsCompleted}`}
                            />
                          )}
                          {contentOps > 0 && (
                            <div
                              style={{ height: `${Math.max(4, contentH)}px` }}
                              className="w-full bg-sky-600 dark:bg-sky-400"
                              title={`كتب/قصص/تحقق: ${contentOps}`}
                            />
                          )}
                          {pt.newClients > 0 && (
                            <div
                              style={{ height: `${Math.max(4, clientH)}px` }}
                              className="w-full bg-[#0D5C46] dark:bg-[#34D399]"
                              title={`عملاء جدد: ${pt.newClients}`}
                            />
                          )}
                        </div>
                        <span className="text-[10px] text-[#5E6D66] dark:text-[#98ABA3] truncate max-w-full whitespace-nowrap">
                          {pt.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Active Bucket Numeric Breakdown Bar */}
              {activeHoverPoint && (
                <div className="grid grid-cols-3 md:grid-cols-6 gap-2 p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530] text-xs">
                  <div>
                    <span className="text-[10px] text-[#5E6D66] block">الفترة</span>
                    <span className="font-bold">{activeHoverPoint.label}</span>
                  </div>
                  <div className="font-mono tabular-nums">
                    <span className="text-[10px] text-[#5E6D66] block">عملاء جدد</span>
                    <span className="font-bold">{activeHoverPoint.newClients}</span>
                  </div>
                  <div className="font-mono tabular-nums">
                    <span className="text-[10px] text-[#5E6D66] block">كتب مرفوعة</span>
                    <span className="font-bold">{activeHoverPoint.booksUploaded}</span>
                  </div>
                  <div className="font-mono tabular-nums">
                    <span className="text-[10px] text-[#5E6D66] block">قصص وتحقق</span>
                    <span className="font-bold">
                      {activeHoverPoint.storiesCreated} / {activeHoverPoint.verificationsRun}
                    </span>
                  </div>
                  <div className="font-mono tabular-nums">
                    <span className="text-[10px] text-[#5E6D66] block">تصديرات MP4</span>
                    <span className="font-bold">{activeHoverPoint.exportsCompleted}</span>
                  </div>
                  <div className="font-mono tabular-nums">
                    <span className="text-[10px] text-[#5E6D66] block">إخفاقات مسجلة</span>
                    <span className={`font-bold ${activeHoverPoint.failures > 0 ? 'text-red-600' : ''}`}>
                      {activeHoverPoint.failures}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Near Quota Watchlist */}
        <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <h3 className="text-base font-bold flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>عملاء قرب الحد الأقصى</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('admin-customers')}
              className="text-xs text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
            >
              عرض الكل
            </button>
          </div>

          {nearLimitTenants.length === 0 ? (
            <div className="py-10 text-center space-y-2 text-xs text-[#5E6D66]">
              <p>جميع العملاء حالياً دون عتبة 80% من استهلاك الحصة.</p>
              <button
                type="button"
                onClick={() => onNavigate('admin-quotas')}
                className="text-[#0D5C46] dark:text-[#34D399] underline cursor-pointer"
              >
                إدارة قوالب الحصص
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {nearLimitTenants.slice(0, 6).map((item) => {
                const badge = getQuotaThresholdLabel(item.percentages.maxPct);
                return (
                  <div
                    key={item.uid}
                    className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold truncate">{item.displayName}</span>
                      <span className={`font-mono tabular-nums font-bold ${badge.textClass}`}>
                        {item.percentages.maxPct}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-sm bg-[#E4E6E1] dark:bg-[#243530] overflow-hidden">
                      <div
                        className={`h-full ${badge.barClass}`}
                        style={{ width: `${Math.min(100, item.percentages.maxPct)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#5E6D66]">
                      <span className="truncate">{badge.label}</span>
                      {onSelectCustomerUid && (
                        <button
                          type="button"
                          onClick={() => onSelectCustomerUid(item.uid)}
                          className="text-[#0D5C46] dark:text-[#34D399] hover:underline shrink-0 cursor-pointer"
                        >
                          معاينة
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Recent Admin Audit Summary */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-3">
        <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
          <h3 className="text-base font-bold">أحدث العمليات الإدارية المسجلة في سجل التدقيق</h3>
          <button
            type="button"
            onClick={() => onNavigate('admin-audit')}
            className="text-xs text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
          >
            فتح سجل التدقيق الكامل ←
          </button>
        </div>

        {adminAuditLogs.length === 0 ? (
          <p className="text-xs text-[#5E6D66] py-4">لا توجد عمليات إدارية مسجلة حتى الآن.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                <tr>
                  <th className="py-2.5 px-3 font-medium">الإجراء</th>
                  <th className="py-2.5 px-3 font-medium">المنفذ</th>
                  <th className="py-2.5 px-3 font-medium">العميل المستهدف</th>
                  <th className="py-2.5 px-3 font-medium">التفاصيل</th>
                  <th className="py-2.5 px-3 font-medium">الوقت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                {adminAuditLogs.slice(0, 6).map((log) => (
                  <tr key={log.id} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40">
                    <td className="py-2.5 px-3 font-medium text-[#0D5C46] dark:text-[#34D399]">
                      {translateAuditAction(log.action)}
                    </td>
                    <td className="py-2.5 px-3">{log.adminEmail}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{log.targetTenantEmail || log.targetTenantUid}</td>
                    <td className="py-2.5 px-3 text-[#5E6D66] max-w-xs truncate">{log.details || '—'}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-[#5E6D66] whitespace-nowrap">
                      {formatArabicDateTime(log.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {/* Services status + zero-cost policy (mandate 16), display only */}
      <AdminContentSummaryPanel />
      <AdminServicesPanel />
    </div>
  );
}
