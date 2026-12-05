import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Film,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useStudioData, type AdminPlatformContentSnapshot } from '../../contexts/StudioDataContext';
import { AdminSharingPanel } from '../SharingPanel';
import { AdminEncyclopediaPanel } from '../EncyclopediaPanel';
import { AdminAcademyPanel } from '../AcademyPanel';
import { LocalAiPanel } from './LocalAiPanel';
import type { StoryRecord } from '../../types/studio';

export function AdminContentView() {
  const { adminTenants, fetchAdminPlatformContent, adminModerateStory } = useStudioData();

  const [snapshot, setSnapshot] = useState<AdminPlatformContentSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'stories' | 'videos' | 'posts'>('stories');
  const [storyStatusFilter, setStoryStatusFilter] = useState<'all' | 'approved' | 'pending' | 'rejected'>('all');
  const [search, setSearch] = useState('');

  // Confirmation modal before admin story moderation decision
  const [confirmDecision, setConfirmDecision] = useState<{
    story: StoryRecord;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [moderatingId, setModeratingId] = useState<string | null>(null);

  const loadContent = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminPlatformContent();
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب محتوى المنصة للمراجعة الإدارية.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadContent();
  }, []);

  const tenantMap = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>();
    for (const t of adminTenants) {
      map.set(t.uid, { name: t.displayName, email: t.email });
    }
    return map;
  }, [adminTenants]);

  const ownerLabel = (ownerId: string) => {
    const info = tenantMap.get(ownerId);
    if (!info) return ownerId;
    return `${info.name} (${info.email || ownerId})`;
  };

  const stories = snapshot?.stories ?? [];
  const videos = snapshot?.videoProjects ?? [];
  const posts = snapshot?.posts ?? [];

  const storyCounts = useMemo(() => {
    const approved = stories.filter((s) => s.reviewStatus === 'approved').length;
    const rejected = stories.filter((s) => s.reviewStatus === 'rejected').length;
    const pending = stories.length - approved - rejected;
    return { approved, pending, rejected };
  }, [stories]);

  const scheduledPosts = posts.filter((p) => p.publishStatus === 'scheduled');
  const publishedPosts = posts.filter((p) => p.publishStatus === 'published');

  const filteredStories = useMemo(() => {
    const q = search.trim().toLowerCase();
    return stories.filter((s) => {
      if (storyStatusFilter === 'approved' && s.reviewStatus !== 'approved') return false;
      if (storyStatusFilter === 'rejected' && s.reviewStatus !== 'rejected') return false;
      if (storyStatusFilter === 'pending' && (s.reviewStatus === 'approved' || s.reviewStatus === 'rejected')) {
        return false;
      }
      if (q) {
        const hay = `${s.title} ${s.category} ${ownerLabel(s.ownerId)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [stories, storyStatusFilter, search, tenantMap]);

  const filteredVideos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return videos.filter((v) => {
      if (!q) return true;
      return `${v.title} ${v.mode} ${ownerLabel(v.ownerId)}`.toLowerCase().includes(q);
    });
  }, [videos, search, tenantMap]);

  const filteredPosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return posts.filter((p) => {
      if (!q) return true;
      return `${p.title} ${p.publishStatus} ${ownerLabel(p.ownerId)}`.toLowerCase().includes(q);
    });
  }, [posts, search, tenantMap]);

  const handleConfirmModeration = async () => {
    if (!confirmDecision) return;
    const { story, decision } = confirmDecision;
    setModeratingId(story.id);
    setError(null);
    try {
      await adminModerateStory(story.id, story.ownerId, decision, story.reviewStatus);
      setConfirmDecision(null);
      await loadContent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث قرار مراجعة القصة.');
    } finally {
      setModeratingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <AdminSharingPanel />
      <AdminEncyclopediaPanel />
      <AdminAcademyPanel />
      <LocalAiPanel />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">مراقبة وإدارة محتوى المنصة</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            متابعة القصص المعتمدة والمعلقة والمرفوضة، مشاريع الفيديو، والمنشورات المجدولة والمنشورة مع حفظ ملكية كل عميل دون دمجها في مساحتك الشخصية.
          </p>
        </div>

        <button
          type="button"
          onClick={loadContent}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs font-medium cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>تحديث المحتوى</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Content Overview KPIs */}
      <section className="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">القصص المعتمدة</span>
          <strong className="text-2xl font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {storyCounts.approved}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">قصص قيد المراجعة / المسودة</span>
          <strong className="text-2xl font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {storyCounts.pending}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">القصص المرفوضة</span>
          <strong className="text-2xl font-mono tabular-nums text-red-700 dark:text-red-400">
            {storyCounts.rejected}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">مشاريع الفيديو</span>
          <strong className="text-2xl font-mono tabular-nums">{videos.length}</strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">منشورات مجدولة</span>
          <strong className="text-2xl font-mono tabular-nums">{scheduledPosts.length}</strong>
        </div>
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-1">
          <span className="text-[#5E6D66] block">منشورات منشورة</span>
          <strong className="text-2xl font-mono tabular-nums text-[#0D5C46] dark:text-[#34D399]">
            {publishedPosts.length}
          </strong>
        </div>
      </section>

      {/* Tabs + Search Bar */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('stories')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer ${
              activeTab === 'stories'
                ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                : 'border-[#E4E6E1] dark:border-[#243530]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>القصص ({stories.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('videos')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer ${
              activeTab === 'videos'
                ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                : 'border-[#E4E6E1] dark:border-[#243530]'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>مشاريع الفيديو ({videos.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('posts')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer ${
              activeTab === 'posts'
                ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                : 'border-[#E4E6E1] dark:border-[#243530]'
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5" />
            <span>المنشورات ({posts.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[#5E6D66] absolute end-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالعنوان أو العميل المالك..."
              className="w-full ps-9 pe-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
            />
          </div>

          {activeTab === 'stories' && (
            <select aria-label="تصفية القصص حسب الحالة"
              value={storyStatusFilter}
              onChange={(e) => setStoryStatusFilter(e.target.value as typeof storyStatusFilter)}
              className="px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
            >
              <option value="all">كل الحالات</option>
              <option value="approved">معتمدة</option>
              <option value="pending">قيد المراجعة / مسودة</option>
              <option value="rejected">مرفوضة</option>
            </select>
          )}
        </div>
      </section>

      {/* Content Table */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#5E6D66]">جارٍ تحميل نظرة المحتوى من قاعدة البيانات...</div>
        ) : activeTab === 'stories' ? (
          filteredStories.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#5E6D66]">لا توجد قصص مطابقة في المنصة.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                  <tr>
                    <th className="py-3 px-4 font-medium">القصة والتصنيف</th>
                    <th className="py-3 px-4 font-medium">العميل المالك (معزول)</th>
                    <th className="py-3 px-4 font-medium">نسبة التوثيق</th>
                    <th className="py-3 px-4 font-medium">حالة المراجعة</th>
                    <th className="py-3 px-4 font-medium">إجراء إداري مسجل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                  {filteredStories.map((story) => (
                    <tr key={story.id} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40">
                      <td className="py-3 px-4 space-y-0.5">
                        <p className="font-bold">{story.title}</p>
                        <p className="text-[11px] text-[#5E6D66]">{story.category}</p>
                      </td>
                      <td className="py-3 px-4 text-[11px] font-mono text-[#4F5E57] dark:text-[#A3B4AD]">
                        {ownerLabel(story.ownerId)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums font-semibold">
                        {Math.round(story.verifiedRatio || 0)}%
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                            story.reviewStatus === 'approved'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : story.reviewStatus === 'rejected'
                                ? 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                          }`}
                        >
                          {story.reviewStatus === 'approved'
                            ? 'معتمدة'
                            : story.reviewStatus === 'rejected'
                              ? 'مرفوضة'
                              : story.reviewStatus === 'verified'
                                ? 'مفحوصة بانتظار الاعتماد'
                                : 'قيد المراجعة'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={story.reviewStatus === 'approved'}
                            onClick={() => setConfirmDecision({ story, decision: 'approved' })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-200 text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 dark:border-emerald-900 dark:text-emerald-300 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>اعتماد</span>
                          </button>
                          <button
                            type="button"
                            disabled={story.reviewStatus === 'rejected'}
                            onClick={() => setConfirmDecision({ story, decision: 'rejected' })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>رفض</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : activeTab === 'videos' ? (
          filteredVideos.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#5E6D66]">لا توجد مشاريع فيديو مسجلة حالياً.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                  <tr>
                    <th className="py-3 px-4 font-medium">عنوان المشروع</th>
                    <th className="py-3 px-4 font-medium">العميل المالك</th>
                    <th className="py-3 px-4 font-medium">النمط والأبعاد</th>
                    <th className="py-3 px-4 font-medium">حالة التصدير</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                  {filteredVideos.map((v) => (
                    <tr key={v.id} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40">
                      <td className="py-3 px-4 font-bold">{v.title}</td>
                      <td className="py-3 px-4 font-mono text-[11px] text-[#5E6D66]">{ownerLabel(v.ownerId)}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-[11px]">
                        {v.mode} · {v.aspectRatio} · {v.durationSec}s
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] ${
                            v.exportStatus === 'exported'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66]'
                          }`}
                        >
                          {v.exportStatus === 'exported' ? 'تم التصدير MP4' : v.exportStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : filteredPosts.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5E6D66]">لا توجد منشورات أو جدول نشر مسجل حالياً.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] border-b border-[#E4E6E1] dark:border-[#243530]">
                <tr>
                  <th className="py-3 px-4 font-medium">العنوان</th>
                  <th className="py-3 px-4 font-medium">العميل المالك</th>
                  <th className="py-3 px-4 font-medium">حالة النشر</th>
                  <th className="py-3 px-4 font-medium">موعد الجدولة / النشر</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                {filteredPosts.map((p) => (
                  <tr key={p.id} className="hover:bg-[#F8F8F6]/60 dark:hover:bg-[#1B2A25]/40">
                    <td className="py-3 px-4 font-bold">{p.title}</td>
                    <td className="py-3 px-4 font-mono text-[11px] text-[#5E6D66]">{ownerLabel(p.ownerId)}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] ${
                          p.publishStatus === 'published'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : p.publishStatus === 'scheduled'
                              ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                              : 'bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66]'
                        }`}
                      >
                        {p.publishStatus === 'published'
                          ? 'منشور'
                          : p.publishStatus === 'scheduled'
                            ? 'مجدول'
                            : p.publishStatus}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-[#5E6D66]">
                      {p.publishedAt || p.scheduledFor || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Moderation Confirmation Modal */}
      {confirmDecision && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-bold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399]" />
              <span>
                {confirmDecision.decision === 'approved' ? 'تأكيد اعتماد القصة إدارياً' : 'تأكيد رفض القصة إدارياً'}
              </span>
            </h3>
            <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">
              سيتم تحديث حالة القصة <strong>{confirmDecision.story.title}</strong> للمالك{' '}
              <span className="font-mono">{ownerLabel(confirmDecision.story.ownerId)}</span> إلى{' '}
              <strong>{confirmDecision.decision === 'approved' ? 'معتمدة' : 'مرفوضة'}</strong>، مع توثيق القرار في سجل التدقيق.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDecision(null)}
                className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={moderatingId === confirmDecision.story.id}
                onClick={handleConfirmModeration}
                className={`px-4 py-2 rounded-lg text-white text-xs font-medium cursor-pointer ${
                  confirmDecision.decision === 'rejected'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#0D5C46] hover:bg-[#094736]'
                }`}
              >
                {moderatingId === confirmDecision.story.id ? 'جارٍ التنفيذ...' : 'تأكيد القرار'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
