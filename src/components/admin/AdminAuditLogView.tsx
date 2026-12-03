import { useEffect, useMemo, useState } from 'react';
import { History, Lock, RefreshCw, Search } from 'lucide-react';
import { useStudioData } from '../../contexts/StudioDataContext';
import { formatArabicDateTime, translateAuditAction } from './adminUtils';

function formatAuditValue(val: unknown): string {
  if (val === undefined || val === null) return '—';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val, null, 0);
  } catch {
    return String(val);
  }
}

export function AdminAuditLogView() {
  const { adminAuditLogs, refreshAdminData } = useStudioData();
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    refreshAdminData();
  }, [refreshAdminData]);

  const uniqueActions = useMemo(() => {
    const set = new Set<string>();
    for (const l of adminAuditLogs) set.add(l.action);
    return Array.from(set);
  }, [adminAuditLogs]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return adminAuditLogs.filter((l) => {
      if (actionFilter !== 'all' && l.action !== actionFilter) return false;
      if (q) {
        const hay = `${l.action} ${l.adminEmail} ${l.actorName || ''} ${l.targetTenantUid} ${l.targetTenantEmail || ''} ${l.details || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [adminAuditLogs, actionFilter, search]);

  const handleRefresh = async () => {
    setLoading(true);
    try {
      await refreshAdminData();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">سجل التدقيق غير القابل للتغيير</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            توثيق شامل لكل تعديلات الحصص والصلاحيات وحالات الحساب وعمليات المعاينة مع مقارنة القيم القديمة والجديدة.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs font-medium cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>تحديث السجل</span>
        </button>
      </div>

      <div className="p-3.5 rounded-xl border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs text-[#4F5E57] dark:text-[#A3B4AD] flex items-center gap-2">
        <Lock className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
        <span>
          سجل التدقيق محمي بصلاحية الإلحاق فقط (Append-Only): يمنع الخادم تعديل أو حذف أي سجل من طرف العملاء أو واجهة المستخدم لضمان سلامة المراجعة.
        </span>
      </div>

      {/* Filters */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-[#5E6D66] absolute end-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالمنفذ أو العميل المستهدف أو التفاصيل..."
            className="w-full ps-9 pe-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
          />
        </div>

        <select aria-label="تصفية حسب نوع الإجراء"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
        >
          <option value="all">كل أنواع الإجراءات ({adminAuditLogs.length})</option>
          {uniqueActions.map((act) => (
            <option key={act} value={act}>
              {translateAuditAction(act)}
            </option>
          ))}
        </select>
      </section>

      {/* Audit Table */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5E6D66] space-y-2">
            <History className="w-6 h-6 mx-auto text-[#5E6D66]" />
            <p>لا توجد سجلات مطابقة في سجل التدقيق حتى الآن.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                <tr>
                  <th className="py-3 px-4 font-medium">الإجراء</th>
                  <th className="py-3 px-4 font-medium">المنفذ</th>
                  <th className="py-3 px-4 font-medium">الحساب المستهدف</th>
                  <th className="py-3 px-4 font-medium">القيمة القديمة ← الجديدة</th>
                  <th className="py-3 px-4 font-medium">الوقت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530] align-top">
                {filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40">
                    <td className="py-3 px-4 space-y-0.5">
                      <p className="font-bold text-[#0D5C46] dark:text-[#34D399]">
                        {translateAuditAction(log.action)}
                      </p>
                      <p className="font-mono text-[10px] text-[#5E6D66]">{log.action}</p>
                    </td>
                    <td className="py-3 px-4 space-y-0.5">
                      <p className="font-medium">{log.actorName || log.adminEmail}</p>
                      <p className="text-[11px] text-[#5E6D66] font-mono">{log.adminEmail}</p>
                    </td>
                    <td className="py-3 px-4 space-y-0.5">
                      <p className="font-mono text-[11px]">{log.targetTenantEmail || log.targetTenantUid}</p>
                      <p className="font-mono text-[10px] text-[#5E6D66]">{log.targetTenantUid}</p>
                    </td>
                    <td className="py-3 px-4 space-y-1 max-w-md">
                      {log.oldValue !== undefined || log.newValue !== undefined ? (
                        <div className="space-y-1 font-mono text-[11px] break-all">
                          {log.oldValue !== undefined && (
                            <p className="text-red-700 dark:text-red-400">
                              <span className="font-sans font-medium">السابقة: </span>
                              {formatAuditValue(log.oldValue)}
                            </p>
                          )}
                          {log.newValue !== undefined && (
                            <p className="text-emerald-700 dark:text-emerald-400">
                              <span className="font-sans font-medium">الجديدة: </span>
                              {formatAuditValue(log.newValue)}
                            </p>
                          )}
                        </div>
                      ) : (
                        <p className="text-[#5E6D66]">{log.details || '—'}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-[#5E6D66] whitespace-nowrap">
                      {formatArabicDateTime(log.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
