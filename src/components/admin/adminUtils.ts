import type { AdminTenantSummary, QuotaPercentages } from '../../types/studio';

export function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatArabicDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatArabicShortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function computeClientPercentages(tenant: AdminTenantSummary): QuotaPercentages {
  if (tenant.quotaPercentages) return tenant.quotaPercentages;
  const q = tenant.quotaLimits;
  const u = tenant.usageCounters;
  const effectiveStorage = Math.max(tenant.diskUsage?.totalBytes ?? 0, u.storageBytes);
  const pct = (used: number, max: number) => Math.round((used / Math.max(1, max)) * 100);
  const books = pct(u.booksCount, q.maxBooks);
  const storage = pct(effectiveStorage, q.maxStorageBytes);
  const stories = pct(u.storiesCount, q.maxStories);
  const verifications = pct(u.verificationsCount, q.maxVerifications);
  const videoProjects = pct(u.videoProjectsCount, q.maxVideoProjects);
  const exports = pct(u.exportsCount, q.maxExports);
  const maxPct = Math.max(books, storage, stories, verifications, videoProjects, exports);

  let statusLevel: QuotaPercentages['statusLevel'] = 'normal';
  if (maxPct >= 100) statusLevel = 'exceeded100';
  else if (maxPct >= 90) statusLevel = 'critical90';
  else if (maxPct >= 80) statusLevel = 'warning80';

  return {
    books,
    storage,
    stories,
    verifications,
    videoProjects,
    exports,
    maxPct,
    statusLevel,
  };
}

export function getQuotaThresholdLabel(pct: number): {
  label: string;
  barClass: string;
  textClass: string;
} {
  if (pct >= 100) {
    return {
      label: 'مكتمل 100% — بلغ الحد الأقصى',
      barClass: 'bg-red-600 dark:bg-red-500',
      textClass: 'text-red-700 dark:text-red-400',
    };
  }
  if (pct >= 90) {
    return {
      label: 'حرج 90%+ — اقترب جداً من الامتلاء',
      barClass: 'bg-red-500 dark:bg-red-400',
      textClass: 'text-red-700 dark:text-red-400',
    };
  }
  if (pct >= 80) {
    return {
      label: 'تنبيه 80%+ — قارب الحد الأقصى',
      barClass: 'bg-amber-500 dark:bg-amber-400',
      textClass: 'text-amber-700 dark:text-amber-400',
    };
  }
  return {
    label: 'ضمن النطاق الطبيعي',
    barClass: 'bg-[#0D5C46] dark:bg-[#34D399]',
    textClass: 'text-[#0D5C46] dark:text-[#34D399]',
  };
}

export function translateAuditAction(action: string): string {
  const map: Record<string, string> = {
    SUPPORT_INSPECT_TENANT: 'معاينة حساب عميل (دعم)',
    SUPPORT_READ_BOOK_PAGE: 'قراءة صفحة مرجع (دعم)',
    SUSPEND_TENANT: 'إيقاف / تعطيل حساب عميل',
    ACTIVATE_TENANT: 'تفعيل حساب عميل',
    UPDATE_TENANT_ROLE: 'تغيير صلاحية عميل',
    UPDATE_TENANT_QUOTAS: 'تعديل حصص العميل',
    UPDATE_PLAN_TEMPLATE: 'تعديل قالب خطة حصص',
    ADMIN_MODERATE_CONTENT: 'قرار مراجعة محتوى',
  };
  return map[action] || action;
}

export function translateEventType(type: string): string {
  const map: Record<string, string> = {
    tenant_created: 'تسجيل حساب عميل جديد',
    book_uploaded: 'رفع وفهرسة كتاب',
    story_created: 'إنشاء قصة من المصادر',
    story_verified: 'فحص وتوثيق قصة',
    video_project_created: 'إنشاء مشروع فيديو',
    export_succeeded: 'تصدير فيديو MP4 بنجاح',
    upload_failed: 'فشل في رفع أو فهرسة كتاب',
    export_failed: 'فشل في تصدير الفيديو',
    operation_error: 'خطأ تشغيلي على الخادم',
  };
  return map[type] || type;
}
