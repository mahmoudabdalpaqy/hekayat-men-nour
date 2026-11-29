import { useI18n } from '../i18n';
import { useStarterBookCount } from '../lib/useStarterBooks';
import { ArrowUpLeft, Bell, BookOpen, CalendarClock, CheckCircle2, Film, Sparkles } from 'lucide-react';
import { useStudioData } from '../contexts/StudioDataContext';
import type { ActiveNavSection } from '../types/studio';

interface DashboardViewProps {
  onNavigate: (section: ActiveNavSection) => void;
}

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const { t } = useI18n();
  const { books, stories, videoProjects, posts, notifications, activityLogs } = useStudioData();

  const addedStoriesCount = stories.length;
  const verifiedStoriesCount = stories.filter(
    (s) => s.reviewStatus === 'verified' || s.reviewStatus === 'approved'
  ).length;
  const producedVideosCount = videoProjects.filter((v) => v.exportStatus === 'exported').length;
  const scheduledPostsCount = posts.filter((p) => p.publishStatus === 'scheduled').length;
  const unreadNotifs = notifications.filter((n) => !n.read);

  const starterCount = useStarterBookCount();
  const stats = [
    {
      label: t('dash_stat_stories'),
      value: addedStoriesCount,
      sub: t('lib_total_count',{n: books.length, m: starterCount}),
      action: () => onNavigate('verify'),
    },
    {
      label: t('dash_stat_verified'),
      value: verifiedStoriesCount,
      sub: t('dash_sub_approved',{n: stories.filter((s) => s.reviewStatus === 'approved').length}),
      action: () => onNavigate('verify'),
    },
    {
      label: t('dash_stat_videos'),
      value: producedVideosCount,
      sub: t('dash_sub_projects',{n: videoProjects.length}),
      action: () => onNavigate('video-library'),
    },
    {
      label: t('dash_stat_posts'),
      value: scheduledPostsCount,
      sub: t('dash_sub_published',{n: posts.filter((p) => p.publishStatus === 'published').length}),
      action: () => onNavigate('publishing'),
    },
  ];

  const workflowSteps: Array<{
    step: string;
    title: string;
    desc: string;
    target: ActiveNavSection;
    cta: string;
  }> = [
    {
      step: '01',
      title: t('dash_s1_title'),
      desc: t('dash_s1_desc'),
      target: 'library',
      cta: t('dash_s1_cta'),
    },
    {
      step: '02',
      title: t('dash_s2_title'),
      desc: t('dash_s2_desc'),
      target: 'verify',
      cta: t('dash_s2_cta'),
    },
    {
      step: '03',
      title: t('dash_s3_title'),
      desc: t('dash_s3_desc'),
      target: 'video-studio',
      cta: t('dash_s3_cta'),
    },
    {
      step: '04',
      title: t('dash_s4_title'),
      desc: t('dash_s4_desc'),
      target: 'publishing',
      cta: t('dash_s4_cta'),
    },
  ];

  return (
    <div className="space-y-8">
      {/* Hero Banner */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-7 p-6 lg:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-3">
            <p className="text-xs font-medium text-[#8C651D] dark:text-[#E5C88B]">
              {t('dash_hero_kicker')}
            </p>
            <h2 className="text-2xl lg:text-3xl font-bold text-[#14201B] dark:text-[#F1F5F3] leading-snug" style={{ textWrap: 'balance' }}>
              {t('dash_hero_title')}
            </h2>
            <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed max-w-2xl">
              {t('dash_hero_body')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('generate')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>{t('dash_cta_generate')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-sm font-medium text-[#14201B] dark:text-[#F1F5F3] hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] transition-colors whitespace-nowrap cursor-pointer"
            >
              <BookOpen className="w-4 h-4" />
              <span>{t('dash_cta_upload')}</span>
            </button>
          </div>
        </div>
        <div className="lg:col-span-5 relative min-h-[210px] bg-[#14201B]">
          <img
            src="/src/assets/images/story_cover_architecture_1795085902379.jpg"
            alt={t('dash_hero_alt')}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0D1A15]/80 via-transparent to-transparent flex items-end p-5">
            <p className="text-xs text-white/90">
              {t('dash_lib_now')}: <span className="tabular-nums font-semibold">{books.length}</span> {t('dash_refs')} ·{' '}
              <span className="tabular-nums font-semibold">{verifiedStoriesCount}</span> {t('dash_verified')}
            </p>
          </div>
        </div>
      </section>

      {/* 4 Key Statistics */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <button
            key={stat.label}
            type="button"
            onClick={stat.action}
            className="text-start bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 hover:border-[#0D5C46]/50 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs text-[#5E6D66] dark:text-[#98ABA3] mb-2">
              <span>{stat.label}</span>
              <ArrowUpLeft className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity text-[#0D5C46]" />
            </div>
            <p className="text-3xl font-bold tabular-nums text-[#14201B] dark:text-[#F1F5F3] mb-1">
              {stat.value}
            </p>
            <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{stat.sub}</p>
          </button>
        ))}
      </section>

      {/* Connected 4-Step Pipeline */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('dash_pipeline')}</h3>
          <span className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('dash_pipeline_sub')}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {workflowSteps.map((item) => (
            <div
              key={item.step}
              className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <span className="text-xs font-mono tabular-nums text-[#8C651D] dark:text-[#E5C88B]">
                  {t('dash_stage',{n: item.step})}
                </span>
                <h4 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">{item.title}</h4>
                <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">{item.desc}</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate(item.target)}
                className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline self-start cursor-pointer"
              >
                {item.cta} ←
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Recent Activities & Alerts */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('dash_activity')}</h3>
            <span className="text-xs text-[#5E6D66] tabular-nums">{t('dash_records',{n: activityLogs.length})}</span>
          </div>

          {activityLogs.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#5E6D66] dark:text-[#98ABA3] space-y-2">
              <CheckCircle2 className="w-7 h-7 mx-auto opacity-40" />
              <p>{t('dash_no_activity')}</p>
            </div>
          ) : (
            <div className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
              {activityLogs.slice(0, 6).map((log) => (
                <div key={log.id} className="py-3 flex items-start justify-between gap-4 text-sm">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-medium text-[#14201B] dark:text-[#F1F5F3] truncate">{log.action}</p>
                    <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3] truncate">
                      {log.actorName} · {log.details || log.targetType}
                    </p>
                  </div>
                  {log.aiTokensUsed > 0 && (
                    <span className="text-xs font-mono tabular-nums text-[#5E6D66] shrink-0">
                      {t('dash_tokens',{n: log.aiTokensUsed.toLocaleString('en-US')})}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('dash_alerts')}</h3>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
            >
              {t('dash_view_all',{n: unreadNotifs.length})}
            </button>
          </div>

          <div className="space-y-3">
            {stories.filter((s) => s.reviewStatus !== 'approved').length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('verify')}
                className="w-full text-start p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 flex items-start gap-3 cursor-pointer"
              >
                <Bell className="w-4 h-4 text-amber-700 dark:text-amber-300 mt-0.5 shrink-0" />
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">
                    {t('dash_pending_stories',{n: stories.filter((s) => s.reviewStatus !== 'approved').length})}
                  </p>
                  <p className="text-[#5E6D66] dark:text-[#98ABA3]">{t('dash_review_hint')}</p>
                </div>
              </button>
            )}

            {videoProjects.filter((v) => v.exportStatus !== 'exported').length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('video-studio')}
                className="w-full text-start p-3.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] flex items-start gap-3 cursor-pointer"
              >
                <Film className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] mt-0.5 shrink-0" />
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">
                    {t('dash_pending_videos',{n: videoProjects.filter((v) => v.exportStatus !== 'exported').length})}
                  </p>
                  <p className="text-[#5E6D66] dark:text-[#98ABA3]">{t('dash_export_hint')}</p>
                </div>
              </button>
            )}

            {unreadNotifs.slice(0, 3).map((n) => (
              <div
                key={n.id}
                className="p-3.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] flex items-start gap-3"
              >
                <CalendarClock className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] mt-0.5 shrink-0" />
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">{n.title}</p>
                  <p className="text-[#5E6D66] dark:text-[#98ABA3]">{n.body}</p>
                </div>
              </div>
            ))}

            {unreadNotifs.length === 0 &&
              stories.filter((s) => s.reviewStatus !== 'approved').length === 0 &&
              videoProjects.filter((v) => v.exportStatus !== 'exported').length === 0 && (
                <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3] py-6 text-center">
                  {t('dash_no_alerts')}
                </p>
              )}
          </div>
        </div>
      </section>
    </div>
  );
}
