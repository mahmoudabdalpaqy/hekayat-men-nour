import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Search,
  Sliders,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useStudioData, type CustomerSupportInspection } from '../../contexts/StudioDataContext';
import type {
  AccountStatus,
  AdminTenantSummary,
  PlanTier,
  TenantQuotaLimits,
  UserRole,
} from '../../types/studio';
import {
  computeClientPercentages,
  formatArabicDateTime,
  formatArabicShortDate,
  formatBytesMb,
  formatBytesReadable,
  getQuotaThresholdLabel,
  translateEventType,
} from './adminUtils';

interface AdminCustomersViewProps {
  initialInspectUid?: string | null;
  onClearInitialInspect?: () => void;
}

type ConfirmActionState =
  | { type: 'status'; tenant: AdminTenantSummary; nextStatus: AccountStatus }
  | { type: 'role'; tenant: AdminTenantSummary; nextRole: UserRole }
  | null;

export function AdminCustomersView({ initialInspectUid, onClearInitialInspect }: AdminCustomersViewProps) {
  const { user } = useAuth();
  const {
    adminTenants,
    planTemplates,
    refreshAdminData,
    updateUserRole,
    updateUserStatus,
    updateUserQuotas,
    inspectCustomerWorkspace,
  } = useStudioData();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended' | 'near_limit'>('all');
  const [sortBy, setSortBy] = useState<'created_desc' | 'created_asc' | 'storage_desc' | 'usage_desc'>('created_desc');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);

  // Sensitive confirmation dialog
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState>(null);

  // Quota editor modal
  const [editingQuotaTenant, setEditingQuotaTenant] = useState<AdminTenantSummary | null>(null);
  const [quotaForm, setQuotaForm] = useState<TenantQuotaLimits | null>(null);
  const [planTierForm, setPlanTierForm] = useState<PlanTier>('free');
  const [savingQuota, setSavingQuota] = useState(false);

  // Detailed Client Profile & Support Drawer
  const [inspectLoadingUid, setInspectLoadingUid] = useState<string | null>(null);
  const [profileInspection, setProfileInspection] = useState<CustomerSupportInspection | null>(null);

  useEffect(() => {
    refreshAdminData();
  }, [refreshAdminData]);

  useEffect(() => {
    if (!initialInspectUid) return;
    setInspectLoadingUid(initialInspectUid);
    inspectCustomerWorkspace(initialInspectUid)
      .then((res) => setProfileInspection(res))
      .catch((err) =>
        setActionError(err instanceof Error ? err.message : 'تعذر فتح ملف العميل التفصيلي.')
      )
      .finally(() => {
        setInspectLoadingUid(null);
        onClearInitialInspect?.();
      });
  }, [initialInspectUid]);

  const filteredTenants = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = adminTenants.filter((t) => {
      if (q) {
        const matches =
          t.displayName.toLowerCase().includes(q) ||
          t.email.toLowerCase().includes(q) ||
          t.uid.toLowerCase().includes(q);
        if (!matches) return false;
      }
      if (statusFilter === 'active' && t.accountStatus !== 'active') return false;
      if (statusFilter === 'suspended' && t.accountStatus !== 'suspended') return false;
      if (statusFilter === 'near_limit' && computeClientPercentages(t).maxPct < 80) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'created_asc') return a.createdAt.localeCompare(b.createdAt);
      if (sortBy === 'created_desc') return b.createdAt.localeCompare(a.createdAt);
      if (sortBy === 'storage_desc') {
        const sb = b.diskUsage?.totalBytes ?? b.usageCounters.storageBytes;
        const sa = a.diskUsage?.totalBytes ?? a.usageCounters.storageBytes;
        return sb - sa;
      }
      return computeClientPercentages(b).maxPct - computeClientPercentages(a).maxPct;
    });
  }, [adminTenants, search, statusFilter, sortBy]);

  const handleOpenProfile = async (tenant: AdminTenantSummary) => {
    setActionError(null);
    setInspectLoadingUid(tenant.uid);
    try {
      const inspection = await inspectCustomerWorkspace(tenant.uid);
      setProfileInspection(inspection);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تحميل ملف العميل.');
    } finally {
      setInspectLoadingUid(null);
    }
  };

  const openQuotaEditor = (tenant: AdminTenantSummary) => {
    setActionError(null);
    setEditingQuotaTenant(tenant);
    setQuotaForm({ ...tenant.quotaLimits });
    setPlanTierForm(tenant.planTier);
  };

  const handleApplyTemplatePreset = (tier: PlanTier) => {
    const tpl = planTemplates.find((p) => p.tier === tier);
    setPlanTierForm(tier);
    if (tpl) {
      setQuotaForm({ ...tpl.quotaLimits });
    }
  };

  const handleSaveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQuotaTenant || !quotaForm) return;
    setSavingQuota(true);
    setActionError(null);
    try {
      await updateUserQuotas(editingQuotaTenant.uid, quotaForm, planTierForm);
      setActionNotice(`تم تحديث حصص العميل (${editingQuotaTenant.displayName}) وتسجيل العملية في سجل التدقيق.`);
      setEditingQuotaTenant(null);
      setQuotaForm(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تحديث حدود الاستخدام.');
    } finally {
      setSavingQuota(false);
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const { tenant } = confirmAction;
    setBusyUid(tenant.uid);
    setActionError(null);
    setActionNotice(null);
    try {
      if (confirmAction.type === 'status') {
        await updateUserStatus(tenant.uid, confirmAction.nextStatus);
        setActionNotice(
          confirmAction.nextStatus === 'suspended'
            ? `تم تعطيل حساب (${tenant.displayName}) ومنعه من الوصول للخادم.`
            : `تم إعادة تفعيل حساب (${tenant.displayName}).`
        );
      } else {
        await updateUserRole(tenant.uid, confirmAction.nextRole);
        setActionNotice(`تم تحديث صلاحية (${tenant.displayName}) إلى ${confirmAction.nextRole}.`);
      }
      setConfirmAction(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء.');
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">إدارة العملاء والحسابات</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            بحث متقدم، فرز حسب الاستهلاك أو التسجيل، تعديل الصلاحيات والحصص، ومعاينة ملف العميل التفصيلي.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E]">
          الإجمالي المعروض: {filteredTenants.length} / {adminTenants.length}
        </span>
      </div>

      {actionError && (
        <div className="p-3.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="cursor-pointer inline-flex items-center justify-center min-w-[44px] min-h-[44px]" aria-label="إغلاق">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionNotice && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            {actionNotice}
          </span>
          <button type="button" onClick={() => setActionNotice(null)} className="cursor-pointer inline-flex items-center justify-center min-w-[44px] min-h-[44px]" aria-label="إغلاق">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search, Filter & Sort Toolbar */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 text-[#5E6D66] absolute end-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم أو البريد الإلكتروني أو UID..."
            className="w-full ps-9 pe-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {(
            [
              { id: 'all', label: 'الكل' },
              { id: 'active', label: 'نشط' },
              { id: 'suspended', label: 'موقوف' },
              { id: 'near_limit', label: 'قرب الحد 80%+' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg border whitespace-nowrap cursor-pointer ${
                statusFilter === f.id
                  ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                  : 'border-[#E4E6E1] dark:border-[#243530] text-[#4F5E57] dark:text-[#A3B4AD]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <select aria-label="ترتيب العملاء"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          className="px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
        >
          <option value="created_desc">الأحدث تسجيلاً</option>
          <option value="created_asc">الأقدم تسجيلاً</option>
          <option value="usage_desc">الأعلى استهلاكاً للحصة (%)</option>
          <option value="storage_desc">الأكبر مساحة تخزين</option>
        </select>
      </section>

      {/* Customers Table */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
        {filteredTenants.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5E6D66] space-y-2">
            <p>لا توجد حسابات عملاء مطابقة لمعايير البحث والتصفية الحالية.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                <tr>
                  <th className="py-3 px-4 font-medium">العميل والمعرّف</th>
                  <th className="py-3 px-4 font-medium">الحالة والصلاحية</th>
                  <th className="py-3 px-4 font-medium">التخزين والحصة</th>
                  <th className="py-3 px-4 font-medium">الاستهلاك (كتب / قصص / تصدير)</th>
                  <th className="py-3 px-4 font-medium">التواريخ</th>
                  <th className="py-3 px-4 font-medium">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                {filteredTenants.map((t) => {
                  const pct = computeClientPercentages(t);
                  const threshold = getQuotaThresholdLabel(pct.maxPct);
                  const isSelf = t.uid === user?.uid;
                  const storageBytes = t.diskUsage?.totalBytes ?? t.usageCounters.storageBytes;

                  return (
                    <tr key={t.uid} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40 align-top">
                      <td className="py-3 px-4 space-y-1">
                        <div className="flex items-center gap-2 font-bold text-[#14201B] dark:text-[#F1F5F3]">
                          <span>{t.displayName}</span>
                          {pct.maxPct >= 80 && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                                pct.maxPct >= 100
                                  ? 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                              }`}
                            >
                              <AlertTriangle className="w-3 h-3" />
                              {pct.maxPct}%
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#5E6D66]">{t.email || 'بدون بريد مسجل'}</p>
                        <p className="text-[10px] font-mono text-[#5E6D66]">{t.uid}</p>
                      </td>

                      <td className="py-3 px-4 space-y-2">
                        <div className="text-[11px] font-medium flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded ${
                              t.accountStatus === 'active'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300'
                            }`}
                          >
                            {t.accountStatus === 'active' ? 'نشط' : 'موقوف'}
                          </span>
                          <span className="text-[#5E6D66]">
                            {t.planTier === 'future' ? 'توسع مستقبلي' : 'مجانية'}
                          </span>
                        </div>

                        <select aria-label="دور المستخدم"
                          value={t.role}
                          disabled={busyUid === t.uid}
                          onChange={(e) => {
                            const nextRole = e.target.value as UserRole;
                            if (nextRole !== t.role) {
                              setConfirmAction({ type: 'role', tenant: t, nextRole });
                            }
                          }}
                          className="px-2 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-[11px]"
                        >
                          <option value="creator">صانع محتوى (creator)</option>
                          <option value="reviewer">مراجع علمي (reviewer)</option>
                          <option value="admin">مدير النظام (admin)</option>
                        </select>
                      </td>

                      <td className="py-3 px-4 space-y-1.5 min-w-[170px]">
                        <div className="flex items-center justify-between font-mono tabular-nums text-[11px]">
                          <span className="font-semibold">
                            {formatBytesReadable(storageBytes)} / {formatBytesMb(t.quotaLimits.maxStorageBytes)}
                          </span>
                          <span className={threshold.textClass}>{pct.storage}%</span>
                        </div>
                        <div className="w-full h-1.5 rounded-sm bg-[#E4E6E1] dark:bg-[#243530] overflow-hidden">
                          <div
                            className={`h-full ${threshold.barClass}`}
                            style={{ width: `${Math.min(100, pct.maxPct)}%` }}
                          />
                        </div>
                        <p className="text-[10px] text-[#5E6D66]">أعلى نسبة حصة: {pct.maxPct}%</p>
                      </td>

                      <td className="py-3 px-4 font-mono tabular-nums space-y-1 text-[11px]">
                        <p>
                          كتب: {t.usageCounters.booksCount}/{t.quotaLimits.maxBooks} · قصص:{' '}
                          {t.usageCounters.storiesCount}/{t.quotaLimits.maxStories}
                        </p>
                        <p className="text-[#5E6D66]">
                          تحقق: {t.usageCounters.verificationsCount}/{t.quotaLimits.maxVerifications} · فيديو:{' '}
                          {t.usageCounters.videoProjectsCount}/{t.quotaLimits.maxVideoProjects} · تصدير:{' '}
                          {t.usageCounters.exportsCount}/{t.quotaLimits.maxExports}
                        </p>
                        {(t.recentFailuresCount ?? 0) > 0 && (
                          <p className="text-red-600 dark:text-red-400">
                            إخفاقات حديثة: {t.recentFailuresCount}
                          </p>
                        )}
                      </td>

                      <td className="py-3 px-4 space-y-1 text-[11px] text-[#5E6D66] whitespace-nowrap">
                        <p>التسجيل: {formatArabicShortDate(t.createdAt)}</p>
                        <p>آخر نشاط: {formatArabicShortDate(t.lastActivityAt)}</p>
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenProfile(t)}
                            disabled={inspectLoadingUid === t.uid}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#0D5C46]/40 text-[#0D5C46] dark:text-[#34D399] hover:bg-[#0D5C46]/10 whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            <span>{inspectLoadingUid === t.uid ? 'جارٍ الفتح...' : 'ملف العميل'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuotaEditor(t)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E4E6E1] dark:border-[#243530] hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] whitespace-nowrap cursor-pointer"
                          >
                            <Sliders className="w-3 h-3" />
                            <span>الحصص</span>
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmAction({
                                  type: 'status',
                                  tenant: t,
                                  nextStatus: t.accountStatus === 'active' ? 'suspended' : 'active',
                                })
                              }
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border whitespace-nowrap cursor-pointer ${
                                t.accountStatus === 'active'
                                  ? 'border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300'
                                  : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:text-emerald-300'
                              }`}
                            >
                              {t.accountStatus === 'active' ? (
                                <>
                                  <UserX className="w-3 h-3" />
                                  <span>إيقاف</span>
                                </>
                              ) : (
                                <>
                                  <UserCheck className="w-3 h-3" />
                                  <span>تفعيل</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Sensitive Action Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">
              {confirmAction.type === 'status'
                ? confirmAction.nextStatus === 'suspended'
                  ? 'تأكيد إيقاف حساب العميل'
                  : 'تأكيد إعادة تفعيل حساب العميل'
                : 'تأكيد تغيير صلاحية العميل'}
            </h3>
            <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">
              {confirmAction.type === 'status' ? (
                confirmAction.nextStatus === 'suspended' ? (
                  <>
                    سيتم إيقاف حساب <strong>{confirmAction.tenant.displayName}</strong> ({confirmAction.tenant.email || confirmAction.tenant.uid}) فوراً، ومنع دخوله أو استخدامه لجميع مسارات API مع الاحتفاظ ببياناته دون حذف.
                  </>
                ) : (
                  <>
                    سيتم إعادة تفعيل حساب <strong>{confirmAction.tenant.displayName}</strong> ليتمكن من استئناف العمل في مساحته الخاصة.
                  </>
                )
              ) : (
                <>
                  هل أنت متأكد من تغيير صلاحية <strong>{confirmAction.tenant.displayName}</strong> من{' '}
                  <span className="font-mono">{confirmAction.tenant.role}</span> إلى{' '}
                  <span className="font-mono font-bold">{confirmAction.nextRole}</span>؟ سيتم توثيق القيمة القديمة والجديدة في سجل التدقيق.
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={busyUid === confirmAction.tenant.uid}
                onClick={executeConfirmedAction}
                className={`px-4 py-2 rounded-lg text-white text-xs font-medium cursor-pointer ${
                  confirmAction.type === 'status' && confirmAction.nextStatus === 'suspended'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#0D5C46] hover:bg-[#094736]'
                }`}
              >
                {busyUid === confirmAction.tenant.uid ? 'جارٍ التنفيذ...' : 'تأكيد الإجراء'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Quota Modal */}
      {editingQuotaTenant && quotaForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleSaveQuota}
            className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
              <div>
                <h3 className="text-base font-bold">تعديل حصص العميل ({editingQuotaTenant.displayName})</h3>
                <p className="text-xs text-[#5E6D66] font-mono">{editingQuotaTenant.email || editingQuotaTenant.uid}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingQuotaTenant(null)}
                className="p-1.5 rounded-lg hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] inline-flex items-center justify-center min-w-[44px] min-h-[44px]" aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-[#5E6D66]">تعبئة سريعة من قالب:</span>
              <button
                type="button"
                onClick={() => handleApplyTemplatePreset('free')}
                className="px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25] cursor-pointer"
              >
                قالب المجانية
              </button>
              <button
                type="button"
                onClick={() => handleApplyTemplatePreset('future')}
                className="px-2.5 py-1 rounded border border-[#0D5C46]/40 text-[#0D5C46] dark:text-[#34D399] hover:bg-[#0D5C46]/10 cursor-pointer"
              >
                قالب التوسع المستقبلي
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span>القالب الإداري (داخلي)</span>
                <select
                  value={planTierForm}
                  onChange={(e) => setPlanTierForm(e.target.value as PlanTier)}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
                >
                  <option value="free">مجانية (free)</option>
                  <option value="future">توسع مستقبلي (future)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span>حد التخزين (MB)</span>
                <input
                  type="number"
                  min={1}
                  value={Math.round(quotaForm.maxStorageBytes / (1024 * 1024))}
                  onChange={(e) =>
                    setQuotaForm({
                      ...quotaForm,
                      maxStorageBytes: Math.max(1, Number(e.target.value) || 1) * 1024 * 1024,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span>حد الكتب</span>
                <input
                  type="number"
                  min={1}
                  value={quotaForm.maxBooks}
                  onChange={(e) => setQuotaForm({ ...quotaForm, maxBooks: Math.max(1, Number(e.target.value) || 1) })}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span>حد القصص</span>
                <input
                  type="number"
                  min={1}
                  value={quotaForm.maxStories}
                  onChange={(e) => setQuotaForm({ ...quotaForm, maxStories: Math.max(1, Number(e.target.value) || 1) })}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span>حد التحقق</span>
                <input
                  type="number"
                  min={1}
                  value={quotaForm.maxVerifications}
                  onChange={(e) =>
                    setQuotaForm({ ...quotaForm, maxVerifications: Math.max(1, Number(e.target.value) || 1) })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span>حد مشاريع الفيديو</span>
                <input
                  type="number"
                  min={1}
                  value={quotaForm.maxVideoProjects}
                  onChange={(e) =>
                    setQuotaForm({ ...quotaForm, maxVideoProjects: Math.max(1, Number(e.target.value) || 1) })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>

              <label className="space-y-1 col-span-2">
                <span>حد تصديرات MP4</span>
                <input
                  type="number"
                  min={1}
                  value={quotaForm.maxExports}
                  onChange={(e) => setQuotaForm({ ...quotaForm, maxExports: Math.max(1, Number(e.target.value) || 1) })}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingQuotaTenant(null)}
                className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingQuota}
                className="px-4 py-2 rounded-lg bg-[#0D5C46] text-white text-xs font-medium cursor-pointer"
              >
                {savingQuota ? 'جارٍ الحفظ...' : 'حفظ الحصص الجديدة'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detailed Client Profile Drawer / Modal */}
      {profileInspection && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-3xl w-full p-6 space-y-5 max-h-[88vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 border-b border-[#E4E6E1] dark:border-[#243530] pb-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold">{profileInspection.tenant.displayName}</h3>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      profileInspection.tenant.accountStatus === 'active'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300'
                    }`}
                  >
                    {profileInspection.tenant.accountStatus === 'active' ? 'حساب نشط' : 'حساب موقوف'}
                  </span>
                </div>
                <p className="text-xs text-[#5E6D66] font-mono">
                  {profileInspection.tenant.email || '—'} · UID: {profileInspection.tenant.uid}
                </p>
                <p className="text-[11px] text-[#5E6D66]">
                  تاريخ التسجيل: {formatArabicDateTime(profileInspection.tenant.createdAt)} · آخر نشاط:{' '}
                  {formatArabicDateTime(profileInspection.tenant.lastActivityAt)} · تم تسجيل هذه المعاينة في سجل التدقيق
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProfileInspection(null)}
                className="p-1.5 rounded-lg hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] cursor-pointer inline-flex items-center justify-center min-w-[44px] min-h-[44px]" aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Detailed 6-Quota Meters with 80% / 90% / 100% Warnings */}
            <div className="space-y-3">
              <h4 className="text-sm font-bold">نسب استهلاك الحصص التفصيلية (تنبيهات 80% / 90% / 100%)</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {(
                  [
                    {
                      label: 'الكتب المرفوعة',
                      used: profileInspection.tenant.usageCounters.booksCount,
                      max: profileInspection.tenant.quotaLimits.maxBooks,
                      pct: computeClientPercentages(profileInspection.tenant).books,
                    },
                    {
                      label: 'مساحة التخزين',
                      usedText: formatBytesReadable(
                        profileInspection.serverOverview?.diskUsage.totalBytes ??
                          profileInspection.tenant.usageCounters.storageBytes
                      ),
                      maxText: formatBytesMb(profileInspection.tenant.quotaLimits.maxStorageBytes),
                      pct: computeClientPercentages(profileInspection.tenant).storage,
                    },
                    {
                      label: 'القصص المنشأة',
                      used: profileInspection.tenant.usageCounters.storiesCount,
                      max: profileInspection.tenant.quotaLimits.maxStories,
                      pct: computeClientPercentages(profileInspection.tenant).stories,
                    },
                    {
                      label: 'عمليات التحقق',
                      used: profileInspection.tenant.usageCounters.verificationsCount,
                      max: profileInspection.tenant.quotaLimits.maxVerifications,
                      pct: computeClientPercentages(profileInspection.tenant).verifications,
                    },
                    {
                      label: 'مشاريع الفيديو',
                      used: profileInspection.tenant.usageCounters.videoProjectsCount,
                      max: profileInspection.tenant.quotaLimits.maxVideoProjects,
                      pct: computeClientPercentages(profileInspection.tenant).videoProjects,
                    },
                    {
                      label: 'عمليات تصدير MP4',
                      used: profileInspection.tenant.usageCounters.exportsCount,
                      max: profileInspection.tenant.quotaLimits.maxExports,
                      pct: computeClientPercentages(profileInspection.tenant).exports,
                    },
                  ] as const
                ).map((m) => {
                  const th = getQuotaThresholdLabel(m.pct);
                  return (
                    <div
                      key={m.label}
                      className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530] space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{m.label}</span>
                        <span className={`font-mono tabular-nums font-bold ${th.textClass}`}>{m.pct}%</span>
                      </div>
                      <div className="w-full h-1.5 rounded-sm bg-[#E4E6E1] dark:bg-[#243530] overflow-hidden">
                        <div className={`h-full ${th.barClass}`} style={{ width: `${Math.min(100, m.pct)}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#5E6D66]">
                        <span className="font-mono tabular-nums">
                          {'usedText' in m ? `${m.usedText} / ${m.maxText}` : `${m.used} / ${m.max}`}
                        </span>
                        <span>{th.label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Disk Breakdown & Workspace Counts */}
            {profileInspection.serverOverview && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
                <div className="p-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530]">
                  <span className="text-[11px] text-[#5E6D66] block font-sans">الكتب (Firestore / قرص)</span>
                  <strong>
                    {profileInspection.books.length} / {profileInspection.serverOverview.booksCount}
                  </strong>
                </div>
                <div className="p-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530]">
                  <span className="text-[11px] text-[#5E6D66] block font-sans">القصص</span>
                  <strong>{profileInspection.stories.length}</strong>
                </div>
                <div className="p-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530]">
                  <span className="text-[11px] text-[#5E6D66] block font-sans">مشاريع الفيديو</span>
                  <strong>{profileInspection.videoProjects.length}</strong>
                </div>
                <div className="p-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530]">
                  <span className="text-[11px] text-[#5E6D66] block font-sans">مساحة الكتب / الفيديو</span>
                  <strong>
                    {formatBytesReadable(profileInspection.serverOverview.diskUsage.booksBytes)} ·{' '}
                    {formatBytesReadable(profileInspection.serverOverview.diskUsage.videosBytes)}
                  </strong>
                </div>
              </div>
            )}

            {/* Recent Operational Events & Activity */}
            <div className="space-y-2 text-xs">
              <h4 className="font-bold">سجل آخر العمليات التشغيلية للعميل على الخادم</h4>
              {!profileInspection.recentEvents || profileInspection.recentEvents.length === 0 ? (
                <p className="text-[#5E6D66] py-2">لا توجد عمليات مسجلة حديثاً لهذا العميل.</p>
              ) : (
                <div className="max-h-48 overflow-y-auto divide-y divide-[#E4E6E1] dark:divide-[#243530] border border-[#E4E6E1] dark:border-[#243530] rounded-lg">
                  {profileInspection.recentEvents.map((ev) => (
                    <div key={ev.id} className="p-2.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-medium">{translateEventType(ev.type)}</span>
                        {ev.details && <span className="text-[#5E6D66] ms-2">· {ev.details}</span>}
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-[#5E6D66] shrink-0">
                        {formatArabicDateTime(ev.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
