import React, { useEffect, useState } from 'react';
import { CheckCircle2, Info, Save, Sliders } from 'lucide-react';
import { useStudioData } from '../../contexts/StudioDataContext';
import type { PlanTemplateConfig, PlanTier, TenantQuotaLimits } from '../../types/studio';
import { formatArabicDateTime, formatBytesMb } from './adminUtils';

export function AdminQuotasView() {
  const { planTemplates, adminTenants, fetchPlanTemplates, savePlanTemplate, updateUserQuotas } = useStudioData();

  const [editingTemplates, setEditingTemplates] = useState<Record<PlanTier, PlanTemplateConfig | null>>({
    free: null,
    future: null,
  });
  const [syncExistingByTier, setSyncExistingByTier] = useState<Record<PlanTier, boolean>>({
    free: false,
    future: false,
  });
  const [savingTier, setSavingTier] = useState<PlanTier | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Quick single-client quota assignment
  const [selectedUid, setSelectedUid] = useState('');
  const [customLimits, setCustomLimits] = useState<TenantQuotaLimits | null>(null);
  const [customTier, setCustomTier] = useState<PlanTier>('free');
  const [savingCustomer, setSavingCustomer] = useState(false);

  useEffect(() => {
    fetchPlanTemplates();
  }, [fetchPlanTemplates]);

  useEffect(() => {
    if (planTemplates.length > 0) {
      const freeTpl = planTemplates.find((p) => p.tier === 'free') || null;
      const futureTpl = planTemplates.find((p) => p.tier === 'future') || null;
      setEditingTemplates({
        free: freeTpl ? { ...freeTpl, quotaLimits: { ...freeTpl.quotaLimits } } : null,
        future: futureTpl ? { ...futureTpl, quotaLimits: { ...futureTpl.quotaLimits } } : null,
      });
    }
  }, [planTemplates]);

  useEffect(() => {
    if (!selectedUid) {
      setCustomLimits(null);
      return;
    }
    const t = adminTenants.find((x) => x.uid === selectedUid);
    if (t) {
      setCustomLimits({ ...t.quotaLimits });
      setCustomTier(t.planTier);
    }
  }, [selectedUid, adminTenants]);

  const handleSaveTemplate = async (tier: PlanTier) => {
    const tpl = editingTemplates[tier];
    if (!tpl) return;
    setSavingTier(tier);
    setError(null);
    setNotice(null);
    try {
      const res = await savePlanTemplate(tier, {
        nameAr: tpl.nameAr,
        descriptionAr: tpl.descriptionAr,
        quotaLimits: tpl.quotaLimits,
        applyToExistingTierTenants: syncExistingByTier[tier],
      });
      setNotice(
        syncExistingByTier[tier]
          ? `تم حفظ قالب (${tpl.nameAr}) وتحديث حصص ${res.updatedTenantsCount} عميل حالياً.`
          : `تم حفظ قالب (${tpl.nameAr}) بنجاح وسيُطبق على العملاء المعينين لهذا القالب.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ قالب الحصة.');
    } finally {
      setSavingTier(null);
    }
  };

  const handleSaveCustomerLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUid || !customLimits) return;
    setSavingCustomer(true);
    setError(null);
    setNotice(null);
    try {
      await updateUserQuotas(selectedUid, customLimits, customTier);
      const t = adminTenants.find((x) => x.uid === selectedUid);
      setNotice(`تم تحديث الحصص الخاصة بالعميل (${t?.displayName || selectedUid}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حصص العميل.');
    } finally {
      setSavingCustomer(false);
    }
  };

  const updateTemplateField = (tier: PlanTier, field: keyof TenantQuotaLimits, value: number) => {
    setEditingTemplates((prev) => {
      const current = prev[tier];
      if (!current) return prev;
      return {
        ...prev,
        [tier]: {
          ...current,
          quotaLimits: {
            ...current.quotaLimits,
            [field]: value,
          },
        },
      };
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">إدارة الحصص وقوالب الخطط</h2>
        <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
          تخصيص حدود الموارد للعملاء وقوالب الخطط الداخلية (مجانية بالكامل حالياً دون بوابات دفع أو اشتراكات).
        </p>
      </div>

      <div className="p-3.5 rounded-xl border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs text-[#4F5E57] dark:text-[#A3B4AD] flex items-center gap-2">
        <Info className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
        <span>
          جميع القوالب أدناه إعدادات حصص داخلية مجانية: «الخطة المجانية Free» للعملاء عند التسجيل، و«قالب التوسع المستقبلي Future» لتخصيص مساحات أكبر إدارياً دون أي فوترة.
        </span>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Plan Templates Grid (Free & Future) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {(['free', 'future'] as PlanTier[]).map((tier) => {
          const tpl = editingTemplates[tier];
          if (!tpl) {
            return (
              <div
                key={tier}
                className="h-72 rounded-xl border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] animate-pulse"
              />
            );
          }

          return (
            <section
              key={tier}
              className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3 border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
                <div>
                  <h3 className="text-base font-bold">{tpl.nameAr}</h3>
                  <p className="text-xs text-[#5E6D66] mt-0.5">{tpl.descriptionAr}</p>
                </div>
                <span className="text-[11px] font-mono text-[#5E6D66] uppercase">{tier}</span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span>حد الكتب (maxBooks)</span>
                  <input
                    type="number"
                    min={1}
                    value={tpl.quotaLimits.maxBooks}
                    onChange={(e) => updateTemplateField(tier, 'maxBooks', Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>حد التخزين بالميجابايت (MB)</span>
                  <input
                    type="number"
                    min={1}
                    value={Math.round(tpl.quotaLimits.maxStorageBytes / (1024 * 1024))}
                    onChange={(e) =>
                      updateTemplateField(
                        tier,
                        'maxStorageBytes',
                        Math.max(1, Number(e.target.value) || 1) * 1024 * 1024
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>حد القصص (maxStories)</span>
                  <input
                    type="number"
                    min={1}
                    value={tpl.quotaLimits.maxStories}
                    onChange={(e) => updateTemplateField(tier, 'maxStories', Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>حد التحقق (maxVerifications)</span>
                  <input
                    type="number"
                    min={1}
                    value={tpl.quotaLimits.maxVerifications}
                    onChange={(e) =>
                      updateTemplateField(tier, 'maxVerifications', Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>حد مشاريع الفيديو</span>
                  <input
                    type="number"
                    min={1}
                    value={tpl.quotaLimits.maxVideoProjects}
                    onChange={(e) =>
                      updateTemplateField(tier, 'maxVideoProjects', Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>حد تصديرات MP4</span>
                  <input
                    type="number"
                    min={1}
                    value={tpl.quotaLimits.maxExports}
                    onChange={(e) =>
                      updateTemplateField(tier, 'maxExports', Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#4F5E57] dark:text-[#A3B4AD] cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncExistingByTier[tier]}
                  onChange={(e) => setSyncExistingByTier((prev) => ({ ...prev, [tier]: e.target.checked }))}
                />
                <span>تطبيق الحدود المعدلة فوراً على العملاء الحاليين المسجلين على هذا القالب</span>
              </label>

              <div className="flex items-center justify-between pt-2 border-t border-[#E4E6E1] dark:border-[#243530] text-[11px] text-[#5E6D66]">
                <span>آخر تحديث: {formatArabicDateTime(tpl.updatedAt)}</span>
                <button
                  type="button"
                  disabled={savingTier === tier}
                  onClick={() => handleSaveTemplate(tier)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingTier === tier ? 'جارٍ الحفظ...' : 'حفظ القالب'}</span>
                </button>
              </div>
            </section>
          );
        })}
      </div>

      {/* Individual Client Quota Adjustment Panel */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
          <Sliders className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399]" />
          <h3 className="text-base font-bold">تخصيص حصة عميل محدد</h3>
        </div>

        <form onSubmit={handleSaveCustomerLimits} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span>اختر العميل</span>
              <select
                value={selectedUid}
                onChange={(e) => setSelectedUid(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="">— اختر حساب عميل لتعديل حصته —</option>
                {adminTenants.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    {t.displayName} ({t.email || t.uid}) — {t.planTier}
                  </option>
                ))}
              </select>
            </label>

            {customLimits && (
              <label className="space-y-1">
                <span>قالب الخطة المنسوب</span>
                <select
                  value={customTier}
                  onChange={(e) => setCustomTier(e.target.value as PlanTier)}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
                >
                  <option value="free">الخطة المجانية (free)</option>
                  <option value="future">قالب التوسع المستقبلي (future)</option>
                </select>
              </label>
            )}
          </div>

          {customLimits && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                <label className="space-y-1">
                  <span>الكتب</span>
                  <input
                    type="number"
                    min={1}
                    value={customLimits.maxBooks}
                    onChange={(e) =>
                      setCustomLimits({ ...customLimits, maxBooks: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>التخزين (MB)</span>
                  <input
                    type="number"
                    min={1}
                    value={Math.round(customLimits.maxStorageBytes / (1024 * 1024))}
                    onChange={(e) =>
                      setCustomLimits({
                        ...customLimits,
                        maxStorageBytes: Math.max(1, Number(e.target.value) || 1) * 1024 * 1024,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>القصص</span>
                  <input
                    type="number"
                    min={1}
                    value={customLimits.maxStories}
                    onChange={(e) =>
                      setCustomLimits({ ...customLimits, maxStories: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>التحقق</span>
                  <input
                    type="number"
                    min={1}
                    value={customLimits.maxVerifications}
                    onChange={(e) =>
                      setCustomLimits({
                        ...customLimits,
                        maxVerifications: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>مشاريع الفيديو</span>
                  <input
                    type="number"
                    min={1}
                    value={customLimits.maxVideoProjects}
                    onChange={(e) =>
                      setCustomLimits({
                        ...customLimits,
                        maxVideoProjects: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span>التصديرات</span>
                  <input
                    type="number"
                    min={1}
                    value={customLimits.maxExports}
                    onChange={(e) =>
                      setCustomLimits({ ...customLimits, maxExports: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] tabular-nums"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-[11px] text-[#5E6D66] font-mono tabular-nums">
                  الحد الأقصى المختار للتخزين: {formatBytesMb(customLimits.maxStorageBytes)}
                </span>
                <button
                  type="submit"
                  disabled={savingCustomer}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white font-medium cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingCustomer ? 'جارٍ الحفظ...' : 'حفظ حصص العميل'}</span>
                </button>
              </div>
            </>
          )}
        </form>
      </section>
    </div>
  );
}
