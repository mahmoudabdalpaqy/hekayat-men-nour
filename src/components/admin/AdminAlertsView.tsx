import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Eye,
  FolderArchive,
  RefreshCw,
} from 'lucide-react';
import { useStudioData } from '../../contexts/StudioDataContext';
import type { ActiveNavSection } from '../../types/studio';
import { formatArabicDateTime } from './adminUtils';

interface AdminAlertsViewProps {
  onInspectCustomer: (uid: string) => void;
  onNavigate: (sec: ActiveNavSection) => void;
}

export function AdminAlertsView({ onInspectCustomer, onNavigate }: AdminAlertsViewProps) {
  const { adminAlerts, quarantinedFiles, fetchAdminAlerts } = useStudioData();
  const [severityFilter, setSeverityFilter] = useState<'all' | 'critical' | 'warning' | 'info'>('all');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchAdminAlerts();
  }, [fetchAdminAlerts]);

  const handleRefresh = async () => {
    setLoading(true);
    try {
      await fetchAdminAlerts();
    } finally {
      setLoading(false);
    }
  };

  const filteredAlerts = useMemo(() => {
    if (severityFilter === 'all') return adminAlerts;
    return adminAlerts.filter((a) => a.severity === severityFilter);
  }, [adminAlerts, severityFilter]);

  const criticalCount = adminAlerts.filter((a) => a.severity === 'critical').length;
  const warningCount = adminAlerts.filter((a) => a.severity === 'warning').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">مركز تنبيهات الإدارة</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            مراقبة حقيقية لتجاوز الحصص، الإخفاقات المتكررة في الرفع أو التصدير، والملفات المعزولة بدون مالك.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs font-medium cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>فحص التنبيهات الآن</span>
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">إجمالي التنبيهات النشطة</span>
          <strong className="text-2xl font-mono tabular-nums">{adminAlerts.length}</strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">تنبيهات حرجة (100% / متكررة)</span>
          <strong className="text-2xl font-mono tabular-nums text-red-700 dark:text-red-400">{criticalCount}</strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">تحذيرات (80%-90% / تخزين)</span>
          <strong className="text-2xl font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {warningCount}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">ملفات في الحجر (Quarantine)</span>
          <strong className="text-2xl font-mono tabular-nums">{quarantinedFiles.length}</strong>
        </div>
      </div>

      {/* Severity Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {(
          [
            { id: 'all', label: `الكل (${adminAlerts.length})` },
            { id: 'critical', label: `حرجة (${criticalCount})` },
            { id: 'warning', label: `تحذيرات (${warningCount})` },
            { id: 'info', label: 'معلوماتية' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSeverityFilter(tab.id)}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
              severityFilter === tab.id
                ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                : 'bg-white dark:bg-[#16211E] border-[#E4E6E1] dark:border-[#243530] text-[#4F5E57] dark:text-[#A3B4AD]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Alerts List */}
      {filteredAlerts.length === 0 ? (
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-10 text-center space-y-2 text-xs">
          <CheckCircle2 className="w-7 h-7 mx-auto text-emerald-600 dark:text-emerald-400" />
          <p className="font-bold text-sm">لا توجد تنبيهات نشطة في هذا التصنيف حالياً</p>
          <p className="text-[#5E6D66]">المنصة تعمل بشكل طبيعي وجميع العملاء ضمن حدود الاستخدام السليمة.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredAlerts.map((alert) => {
            const isCritical = alert.severity === 'critical';
            return (
              <div
                key={alert.id}
                className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 flex flex-wrap items-start justify-between gap-4"
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  {isCritical ? (
                    <AlertOctagon className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[11px] font-bold ${
                          isCritical ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        [{isCritical ? 'حرج' : alert.severity === 'warning' ? 'تحذير' : 'تنبيه'}]
                      </span>
                      <h3 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">{alert.title}</h3>
                      {alert.metricValue && (
                        <span className="font-mono tabular-nums text-xs text-[#5E6D66]">({alert.metricValue})</span>
                      )}
                    </div>
                    <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">{alert.description}</p>
                    <p className="text-[11px] text-[#5E6D66] font-mono tabular-nums">
                      {formatArabicDateTime(alert.createdAt)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 text-xs">
                  {alert.tenantUid && (
                    <button
                      type="button"
                      onClick={() => onInspectCustomer(alert.tenantUid!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#0D5C46]/40 text-[#0D5C46] dark:text-[#34D399] hover:bg-[#0D5C46]/10 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>فتح ملف العميل</span>
                    </button>
                  )}
                  {(alert.category === 'quota_exceeded' || alert.category === 'quota_warning') && (
                    <button
                      type="button"
                      onClick={() => onNavigate('admin-quotas')}
                      className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25] cursor-pointer"
                    >
                      تعديل الحصص
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Quarantined Legacy Files Panel */}
      {quarantinedFiles.length > 0 && (
        <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <FolderArchive className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <span>ملفات معزولة في مجلد legacy_quarantine ({quarantinedFiles.length})</span>
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs font-mono">
            {quarantinedFiles.map((file) => (
              <div
                key={file}
                className="px-3 py-2 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530] truncate"
              >
                {file}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
