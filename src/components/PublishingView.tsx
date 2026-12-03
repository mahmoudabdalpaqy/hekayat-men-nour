import { useI18n } from '../i18n';
import { type MessageKey } from '../i18n';
import React, { useEffect, useState } from 'react';
import { Calendar, Check, Copy, Globe, Send, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import type { PublishPost } from '../types/studio';
import { AuthorizedVideo } from './AuthorizedMedia';
import { SharingPanel } from './SharingPanel';
import { ShelfPanel } from './ShelfPanel';

interface PublishingViewProps {
  prefillStoryId: string | null;
  prefillVideoProjectId?: string | null;
  prefillVideoUrl?: string | null;
}

const PLATFORMS = ['نشر داخل التطبيق', 'YouTube', 'Instagram Reels', 'TikTok', 'Facebook', 'X (تويتر)'];

const STATUS_LABELS: Record<PublishPost['publishStatus'], MessageKey> = {
  draft: 'status_draft',
  under_review: 'status_under_review',
  approved: 'status_approved',
  scheduled: 'status_scheduled',
  published: 'status_published',
};

export function PublishingView({
  prefillStoryId,
  prefillVideoProjectId,
  prefillVideoUrl,
}: PublishingViewProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { stories, videoProjects, posts, savePostRecord, deletePostRecord, createNotification, logActivity } =
    useStudioData();

  const [filterStatus, setFilterStatus] = useState<'all' | PublishPost['publishStatus']>('all');
  const [storyId, setStoryId] = useState<string>(prefillStoryId || '');
  const [videoProjectId, setVideoProjectId] = useState<string>(prefillVideoProjectId || '');
  const [title, setTitle] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [fullText, setFullText] = useState('');
  const [videoUrl, setVideoUrl] = useState(prefillVideoUrl || '');
  const [coverImage, setCoverImage] = useState('/src/assets/images/story_cover_architecture_1795085902379.jpg');
  const [publishStatus, setPublishStatus] = useState<PublishPost['publishStatus']>('draft');
  const [scheduledFor, setScheduledFor] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(['نشر داخل التطبيق', 'YouTube']);
  const [saving, setSaving] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (prefillStoryId) {
      setStoryId(prefillStoryId);
      const st = stories.find((s) => s.id === prefillStoryId);
      if (st) {
        setTitle(st.title);
        setShortDescription(st.summary || '');
        setFullText(st.revisedText || st.originalText);
        if (st.coverImage) setCoverImage(st.coverImage);
      }
    }
    if (prefillVideoProjectId) setVideoProjectId(prefillVideoProjectId);
    if (prefillVideoUrl) setVideoUrl(prefillVideoUrl);
  }, [prefillStoryId, prefillVideoProjectId, prefillVideoUrl, stories]);

  const handleStorySelect = (id: string) => {
    setStoryId(id);
    const st = stories.find((s) => s.id === id);
    if (st) {
      setTitle(st.title);
      setShortDescription(st.summary || '');
      setFullText(st.revisedText || st.originalText);
      if (st.coverImage) setCoverImage(st.coverImage);
      const vid = videoProjects.find((v) => v.storyId === id && v.exportedVideoUrl);
      if (vid) {
        setVideoProjectId(vid.id);
        setVideoUrl(vid.exportedVideoUrl || '');
      }
    }
  };

  const togglePlatform = (p: string) => {
    setSelectedPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const selectedStory = stories.find((s) => s.id === storyId);
  const isSelectedStoryApproved = selectedStory?.reviewStatus === 'approved';

  const handleSavePost = async (e: React.FormEvent) => {
    e.preventDefault();
    setPublishError(null);
    if (!user || !storyId || !title.trim() || !fullText.trim()) return;

    const st = stories.find((s) => s.id === storyId);
    const requiresApproval =
      publishStatus === 'approved' || publishStatus === 'scheduled' || publishStatus === 'published';
    if (requiresApproval && st?.reviewStatus !== 'approved') {
      setPublishError(
        t('pub_err_unapproved')
      );
      return;
    }

    setSaving(true);

    try {
      const postId = `post_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const nowIso = new Date().toISOString();
      const postReviewStatus: PublishPost['reviewStatus'] =
        st?.reviewStatus === 'approved'
          ? 'approved'
          : st?.reviewStatus === 'verified'
            ? 'verified'
            : st?.reviewStatus === 'under_review'
              ? 'under_review'
              : 'draft';

      await savePostRecord(
        {
          id: postId,
          ownerId: user.uid,
          storyId,
          videoProjectId: videoProjectId || undefined,
          title: title.trim(),
          shortDescription: shortDescription.trim() || undefined,
          fullText: fullText.trim(),
          coverImage,
          videoUrl: videoUrl || undefined,
          references: st?.references || [],
          reviewStatus: postReviewStatus,
          publishStatus,
          scheduledFor: publishStatus === 'scheduled' ? scheduledFor || nowIso.slice(0, 16) : undefined,
          platforms: selectedPlatforms,
          publishedAt: publishStatus === 'published' ? nowIso : undefined,
        },
        true
      );

      if (publishStatus === 'scheduled') {
        await createNotification({
          type: 'scheduled_post',
          title: `موعد نشر مجدول: ${title.trim()}`,
          body: `مجدول على (${selectedPlatforms.join('، ')}) بتاريخ ${scheduledFor || 'قريباً'}.`,
          relatedId: postId,
          dueAt: scheduledFor || nowIso,
        });
      }

      await logActivity({
        action: `${publishStatus === 'published' ? 'نشر محتوى' : 'جدولة منشور'}: ${title.trim()}`,
        targetType: 'post',
        targetId: postId,
        details: selectedPlatforms.join(' · '),
      });

      setTitle('');
      setShortDescription('');
      setFullText('');
      setScheduledFor('');
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : t('pub_err_save'));
    } finally {
      setSaving(false);
    }
  };

  const handleCopySocialPackage = (post: PublishPost) => {
    const refs = (post.references || [])
      .map((r) => `- ${r.bookTitle} (${r.author}) ج${r.volume} ص ${r.printedPage}`)
      .join('\n');
    const text = `${post.title}\n\n${post.shortDescription || ''}\n\n${post.fullText}\n\nالمصادر والمراجع:\n${refs || 'موثق من المكتبة الإسلامية'}`;
    void navigator.clipboard.writeText(text);
    setCopiedId(post.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const filteredPosts = posts.filter((p) => filterStatus === 'all' || p.publishStatus === filterStatus);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('pub_title')}</h2>
        <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
          {t('pub_intro')}
        </p>
      </div>

      {/* Create / Schedule Post Form */}
      <form
        onSubmit={handleSavePost}
        className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-5"
      >
        <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3] border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
          {t('pub_form_title')}
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <label className="space-y-1.5">
            <span className="font-medium block">{t('pub_f_story')}</span>
            <select
              required
              value={storyId}
              onChange={(e) => handleStorySelect(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="">{t('pub_choose')}</option>
              {stories.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('pub_f_status')}</span>
            <select
              value={publishStatus}
              onChange={(e) => {
                setPublishError(null);
                setPublishStatus(e.target.value as PublishPost['publishStatus']);
              }}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="draft">{t('status_draft')}</option>
              <option value="under_review">{t('status_under_review')}</option>
              <option value="approved" disabled={Boolean(storyId && !isSelectedStoryApproved)}>
                {t('status_approved')} {!isSelectedStoryApproved && storyId ? t('pub_needs_approval') : ''}
              </option>
              <option value="scheduled" disabled={Boolean(storyId && !isSelectedStoryApproved)}>
                {t('status_scheduled')} {!isSelectedStoryApproved && storyId ? t('pub_needs_approval') : ''}
              </option>
              <option value="published" disabled={Boolean(storyId && !isSelectedStoryApproved)}>
                {t('pub_publish_now')} {!isSelectedStoryApproved && storyId ? t('pub_needs_approval') : ''}
              </option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('pub_f_when')}</span>
            <input
              type="datetime-local"
              value={scheduledFor}
              onChange={(e) => setScheduledFor(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm tabular-nums"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <label className="space-y-1.5">
            <span className="font-medium block">{t('pub_f_title')}</span>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            />
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('pub_f_desc')}</span>
            <input
              type="text"
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            />
          </label>
        </div>

        <label className="block space-y-1.5 text-xs">
          <span className="font-medium block">{t('pub_f_full')}</span>
          <textarea
            rows={4}
            required
            value={fullText}
            onChange={(e) => setFullText(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
          />
        </label>

        <div className="space-y-2 text-xs">
          <span className="font-medium block">{t('pub_f_platforms')}</span>
          <div className="flex flex-wrap gap-2">
            {PLATFORMS.map((p) => {
              const active = selectedPlatforms.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => togglePlatform(p)}
                  className={`px-3 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0D5C46] bg-[#0D5C46] text-white'
                      : 'border-[#E4E6E1] dark:border-[#243530] text-[#4F5E57] dark:text-[#A3B4AD]'
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        {storyId && !isSelectedStoryApproved && (
          <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200">
            {t('pub_warn')}
          </div>
        )}

        {publishError && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {publishError}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || !storyId}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>{saving ? t('saving') : t('pub_save')}</span>
          </button>
        </div>
      </form>

      {/* Filter & Posts List */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('pub_library')}</h3>
          <div className="flex items-center gap-1 p-1 bg-[#EAECE7] dark:bg-[#1B2A25] rounded-lg overflow-x-auto">
            {(['all', 'draft', 'under_review', 'approved', 'scheduled', 'published'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilterStatus(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  filterStatus === st
                    ? 'bg-white dark:bg-[#16211E] text-[#14201B] dark:text-[#F1F5F3] shadow-xs'
                    : 'text-[#5E6D66] dark:text-[#98ABA3]'
                }`}
              >
                {st === 'all' ? t('all') : t(STATUS_LABELS[st])}
              </button>
            ))}
          </div>
        </div>

        {filteredPosts.length === 0 ? (
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl py-12 text-center text-xs text-[#5E6D66]">
            {t('pub_none')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {filteredPosts.map((post) => (
              <div
                key={post.id}
                className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden flex flex-col justify-between"
              >
                {post.videoUrl ? (
                  <AuthorizedVideo src={post.videoUrl} className="w-full aspect-video bg-[#14201B] object-contain" />
                ) : (
                  <img
                    src={post.coverImage || '/src/assets/images/story_cover_architecture_1795085902379.jpg'}
                    alt={post.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-44 object-cover"
                  />
                )}

                <div className="p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                    <span>
                      {t('pub_status')}: <strong className="text-[#0D5C46] dark:text-[#34D399]">{t(STATUS_LABELS[post.publishStatus])}</strong>
                      {post.scheduledFor ? ` · ${post.scheduledFor.replace('T', ' ')}` : ''}
                    </span>
                    <span>{post.platforms?.join(' · ') || t('pub_internal')}</span>
                  </div>

                  <h4 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{post.title}</h4>
                  <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD] line-clamp-3 leading-relaxed">
                    {post.shortDescription || post.fullText}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E4E6E1] dark:border-[#243530]">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleCopySocialPackage(post)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                      >
                        {copiedId === post.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedId === post.id ? t('pub_copied') : t('pub_copy')}</span>
                      </button>

                      {post.publishStatus !== 'published' && (() => {
                        const linkedStory = stories.find((s) => s.id === post.storyId);
                        const canPublish =
                          post.reviewStatus === 'approved' &&
                          (!linkedStory || linkedStory.reviewStatus === 'approved');
                        return canPublish ? (
                          <button
                            type="button"
                            onClick={() =>
                              savePostRecord(
                                {
                                  ...post,
                                  publishStatus: 'published',
                                  publishedAt: new Date().toISOString(),
                                },
                                false
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#8C651D] dark:text-[#E5C88B] hover:underline cursor-pointer"
                          >
                            <Globe className="w-3.5 h-3.5" />
                            <span>{t('pub_now')}</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-amber-700 dark:text-amber-300">
                            {t('pub_wait')}
                          </span>
                        );
                      })()}
                    </div>

                    <button
                      type="button"
                      onClick={() => deletePostRecord(post.id)}
                      className="p-1.5 text-[#5E6D66] hover:text-red-600 cursor-pointer"
                      title={t('pub_delete')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <SharingPanel />
      <ShelfPanel />
    </div>
  );
}
