import { useI18n } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Film,
  LayoutGrid,
  Loader2,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import { useAiOff } from '../hooks/useAiOff';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { authFetch } from '../lib/apiClient';
import { useDraft } from '../hooks/useDraft';
import { DraftStatus } from './DraftStatus';
import { STORY_CATEGORIES, type StoryCategory, type StoryRecord } from '../types/studio';

interface StoryVerificationViewProps {
  selectedStoryId: string | null;
  onSelectStory: (storyId: string | null) => void;
  onOpenPage: (bookId: string, pageNum: number) => void;
  onSendToStudio: (storyId: string, mode: 'whiteboard' | 'infographic' | 'storytelling') => void;
  onSendToPublishing: (storyId: string) => void;
}

export function StoryVerificationView({
  selectedStoryId,
  onSelectStory,
  onOpenPage,
  onSendToStudio,
  onSendToPublishing,
}: StoryVerificationViewProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const isOnline = useOnlineStatus();
  const aiOff = useAiOff();
  const { stories, books, saveStoryRecord, approveStory, deleteStoryRecord, logActivity } = useStudioData();

  const activeStory: StoryRecord | undefined = stories.find((s) => s.id === selectedStoryId);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<StoryCategory>('قصص الصحابة');
  const [originalText, setOriginalText] = useState('');
  const [revisedText, setRevisedText] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draft = useDraft({
    uid: user?.uid,
    id: 'story-verification',
    enabled: !selectedStoryId,
    value: { title, category, originalText, revisedText },
    apply: (d) => { setTitle(d.title); setCategory(d.category); setOriginalText(d.originalText); setRevisedText(d.revisedText); },
    isPristine: (v) => !v.title.trim() && !v.originalText.trim() && !v.revisedText.trim(),
  });

  useEffect(() => {
    if (activeStory) {
      setTitle(activeStory.title);
      setCategory(activeStory.category);
      setOriginalText(activeStory.originalText);
      setRevisedText(activeStory.revisedText || activeStory.originalText);
    } else {
      setTitle('');
      setCategory('قصص الصحابة');
      setOriginalText('');
      setRevisedText('');
    }
    setError(null);
  }, [activeStory?.id]);

  const handleAnalyzeAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !title.trim() || !originalText.trim()) return;
    setVerifying(true);
    setError(null);

    try {
      const isNew = !activeStory;
      const storyId = activeStory?.id || `story_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      // 1) Save the text as a plain draft (client may only write unprotected fields).
      await saveStoryRecord(
        {
          id: storyId,
          ownerId: activeStory?.ownerId || user.uid,
          title: title.trim(),
          category,
          originType: activeStory?.originType || 'user_submitted',
          originalText: originalText.trim(),
          ...(activeStory?.revisedText ? { revisedText: activeStory.revisedText } : {}),
          summary: activeStory?.summary || 'قصة قيد التحقق',
          coverImage: activeStory?.coverImage || '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
          targetDurationSec: activeStory?.targetDurationSec || 180,
          reviewStatus: 'draft',
          publishStatus: 'draft',
          verifiedRatio: 0,
        },
        isNew
      );

      // 2) The server verifies against the library and writes the result (ratio, events, references) itself.
      const res = await authFetch('/api/stories/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), storyText: originalText.trim(), storyId }),
      });

      const report = (await res.json()) as {
        error?: string;
        verifiedRatio: number;
        verificationEvents?: unknown[];
        revisedText: string;
        usage?: { tokensUsed: number; estimatedCostUsd: number };
      };

      if (!res.ok) throw new Error(report.error || t('sv_err'));

      setRevisedText(report.revisedText || originalText.trim());
      onSelectStory(storyId);

      await logActivity({
        action: `مراجعة وتحقيق قصة: ${title.trim()}`,
        targetType: 'story',
        targetId: storyId,
        details: `نسبة التحقق: ${report.verifiedRatio}% · ${report.verificationEvents?.length ?? 0} حدث`,
        aiTokensUsed: report.usage?.tokensUsed ?? 0,
        estimatedCostUsd: report.usage?.estimatedCostUsd ?? 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sv_err2'));
    } finally {
      setVerifying(false);
    }
  };

  const handleSaveRevisedDraft = async () => {
    if (!activeStory) return;
    setSaving(true);
    try {
      await saveStoryRecord(
        {
          ...activeStory,
          title: title.trim() || activeStory.title,
          category,
          originalText: originalText.trim() || activeStory.originalText,
          revisedText: revisedText.trim(),
        },
        false
      );
    } finally {
      setSaving(false);
    }
  };

  const handleHumanApproval = async () => {
    if (!activeStory) return;
    setSaving(true);
    try {
      if (revisedText.trim() !== (activeStory.revisedText || '').trim()) {
        await saveStoryRecord({ ...activeStory, revisedText: revisedText.trim() }, false);
      }
      await approveStory(activeStory.id);
      await logActivity({
        action: `اعتماد القصة بشرياً: ${activeStory.title}`,
        targetType: 'story',
        targetId: activeStory.id,
        details: 'جاهزة لإنتاج الفيديو والنشر',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sv_err2'));
    } finally {
      setSaving(false);
    }
  };

  const classificationStyle = (cls: string): string => {
    if (cls.includes('ثابتة') || cls.includes('صحيحة')) {
      return 'text-emerald-700 dark:text-emerald-300';
    }
    if (cls.includes('مختلف') || cls.includes('ضعيفة')) {
      return 'text-amber-700 dark:text-amber-300';
    }
    return 'text-red-700 dark:text-red-300';
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sv_title')}</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('sv_intro',{n: books.length})}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onSelectStory(null)}
          className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] cursor-pointer"
        >
          {t('sv_new')}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Saved Stories Sidebar List */}
        <aside className="lg:col-span-4 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E4E6E1] dark:border-[#243530] flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sv_log')}</h3>
            <span className="text-xs font-mono tabular-nums text-[#5E6D66]">{stories.length}</span>
          </div>

          {stories.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#5E6D66] dark:text-[#98ABA3]">
              {t('sv_none')}
            </div>
          ) : (
            <div className="divide-y divide-[#E4E6E1] dark:divide-[#243530] max-h-[540px] overflow-y-auto">
              {stories.map((s) => {
                const isSelected = s.id === selectedStoryId;
                return (
                  <div
                    key={s.id}
                    className={`p-4 flex items-start justify-between gap-2 transition-colors ${
                      isSelected ? 'bg-[#0D5C46]/8 dark:bg-[#0D5C46]/20' : 'hover:bg-[#F8F8F6] dark:hover:bg-[#111B18]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectStory(s.id)}
                      className="text-start flex-1 min-w-0 space-y-1 cursor-pointer"
                    >
                      <p className="text-sm font-semibold text-[#14201B] dark:text-[#F1F5F3] truncate">{s.title}</p>
                      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                        {s.category} ·{' '}
                        <span className="tabular-nums">{t('sv_documented',{n: s.verifiedRatio})}</span> ·{' '}
                        <span className={s.reviewStatus === 'approved' ? 'text-[#0D5C46] dark:text-[#34D399] font-medium' : ''}>
                          {s.reviewStatus === 'approved'
                            ? t('sv_approved')
                            : s.reviewStatus === 'verified'
                            ? t('sv_checked')
                            : t('sv_draft')}
                        </span>
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void deleteStoryRecord(s.id);
                        if (isSelected) onSelectStory(null);
                      }}
                      className="p-1 text-[#5E6D66] hover:text-red-600 shrink-0 cursor-pointer"
                      title={t('sv_delete')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Main Editor & Verification Report */}
        <div className="lg:col-span-8 space-y-6">
          <form
            onSubmit={handleAnalyzeAndSave}
            className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4"
          >
            <DraftStatus draft={draft} />
            {aiOff && (
              <div role="status" data-testid="sv-ai-off" className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100 dark:border-amber-800 px-4 py-3 text-sm">
                {t('sv_ai_off')}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="md:col-span-2 space-y-1.5 text-xs">
                <span className="font-medium block">{t('sv_f_title')}</span>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('sv_ph_title')}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
                />
              </label>

              <label className="space-y-1.5 text-xs">
                <span className="font-medium block">{t('sv_f_type')}</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as StoryCategory)}
                  className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
                >
                  {STORY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1.5 text-xs">
              <span className="font-medium block">{t('sv_f_text')}</span>
              <textarea
                rows={7}
                required
                value={originalText}
                onChange={(e) => setOriginalText(e.target.value)}
                placeholder={t('sv_ph_text')}
                className="w-full px-4 py-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm leading-relaxed"
              />
            </label>

            {books.length === 0 && (
              <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{t('sv_empty_lib')}</span>
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="submit"
                disabled={aiOff || verifying || !isOnline}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
              >
                {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>
                  {!isOnline
                    ? t('sv_needs_online')
                    : verifying
                    ? t('sv_working')
                    : t('sv_btn')}
                </span>
              </button>
            </div>
          </form>

          {/* 5-Phase Verification Report */}
          {activeStory && activeStory.verificationEvents && (
            <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E4E6E1] dark:border-[#243530] pb-4">
                <div>
                  <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sv_report')}</h3>
                  <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                    {t('sv_status')}:{' '}
                    <strong className={activeStory.reviewStatus === 'approved' ? 'text-[#0D5C46] dark:text-[#34D399]' : 'text-amber-700 dark:text-amber-300'}>
                      {activeStory.reviewStatus === 'approved' ? t('sv_status_ok') : t('sv_status_wait')}
                    </strong>
                  </p>
                </div>
                <div className="text-end">
                  <p className="text-xs text-[#5E6D66]">{t('sv_ratio')}</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-[#0D5C46] dark:text-[#34D399]">
                    {activeStory.verifiedRatio}%
                  </p>
                </div>
              </div>

              {activeStory.narrationsDifferNote && (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/20 space-y-1">
                  <p className="text-xs font-bold text-amber-800 dark:text-amber-200">{t('sv_diff')}</p>
                  <p className="text-sm text-[#14201B] dark:text-[#F1F5F3] leading-relaxed">
                    {activeStory.narrationsDifferNote}
                  </p>
                </div>
              )}

              {/* Verification Table */}
              <div className="overflow-x-auto border border-[#E4E6E1] dark:border-[#243530] rounded-xl">
                <table className="w-full text-start text-xs">
                  <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-[#5E6D66] dark:text-[#98ABA3] border-b border-[#E4E6E1] dark:border-[#243530]">
                    <tr>
                      <th className="py-3 px-3 font-medium">{t('sv_th_event')}</th>
                      <th className="py-3 px-3 font-medium">{t('sv_th_result')}</th>
                      <th className="py-3 px-3 font-medium">{t('sv_th_source')}</th>
                      <th className="py-3 px-3 font-medium">{t('sv_th_vol')}</th>
                      <th className="py-3 px-3 font-medium">{t('sv_th_page')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                    {activeStory.verificationEvents.map((ev, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-3 px-3 space-y-1 max-w-xs">
                          <p className="font-medium text-[#14201B] dark:text-[#F1F5F3]">{ev.event}</p>
                          {ev.notes && <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">{ev.notes}</p>}
                        </td>
                        <td className={`py-3 px-3 font-semibold whitespace-nowrap ${classificationStyle(ev.classification)}`}>
                          {ev.classification}
                        </td>
                        <td className="py-3 px-3 text-[#4F5E57] dark:text-[#A3B4AD]">
                          <p>{ev.sourceBook}</p>
                          {ev.author && ev.author !== 'غير محدد' && (
                            <p className="text-[11px] text-[#5E6D66]">{ev.author}</p>
                          )}
                        </td>
                        <td className="py-3 px-3 tabular-nums">{ev.volume}</td>
                        <td className="py-3 px-3 space-y-1">
                          <p className="tabular-nums">{t('sg_printed')}: {ev.printedPage}</p>
                          {ev.pdfPage && (
                            <p className="tabular-nums text-[11px] text-[#5E6D66]">PDF: {ev.pdfPage}</p>
                          )}
                          {ev.bookId && ev.pdfPage && (
                            <button
                              type="button"
                              onClick={() => onOpenPage(ev.bookId!, ev.pdfPage!)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{t('sv_open_page')}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Correction Notes & Suggestions */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-4 rounded-xl border border-[#E4E6E1] dark:border-[#243530] space-y-2">
                  <p className="font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sv_unproven')}</p>
                  {[...(activeStory.needsCorrectionEvents || []), ...(activeStory.unverifiedEvents || [])].length === 0 ? (
                    <p className="text-[#5E6D66]">{t('sv_no_conflict')}</p>
                  ) : (
                    <ul className="list-disc ps-4 space-y-1 text-[#4F5E57] dark:text-[#A3B4AD]">
                      {activeStory.needsCorrectionEvents?.map((item, i) => (
                        <li key={`c-${i}`}>{item}</li>
                      ))}
                      {activeStory.unverifiedEvents?.map((item, i) => (
                        <li key={`u-${i}`}>{item} ({t('sv_unproven_tag')})</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="p-4 rounded-xl border border-[#E4E6E1] dark:border-[#243530] space-y-2">
                  <p className="font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sv_suggestions')}</p>
                  {(activeStory.suggestions || []).length === 0 ? (
                    <p className="text-[#5E6D66]">{t('sv_no_notes')}</p>
                  ) : (
                    <ul className="list-disc ps-4 space-y-1 text-[#4F5E57] dark:text-[#A3B4AD]">
                      {activeStory.suggestions?.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Phase 5: Revised Story + Human Approval */}
              <div className="space-y-3 pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">
                    {t('sv_revised')}
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveRevisedDraft}
                    className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                  >
                    {t('sv_save_edits')}
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={revisedText}
                  onChange={(e) => setRevisedText(e.target.value)}
                  className="w-full px-4 py-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#FCFBF8] dark:bg-[#121C19] text-sm font-display leading-loose"
                />

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  {activeStory.reviewStatus !== 'approved' ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleHumanApproval}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{t('sv_approve')}</span>
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSendToStudio(activeStory.id, 'whiteboard')}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium cursor-pointer"
                      >
                        <Film className="w-4 h-4" />
                        <span>{t('sv_make_video')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSendToStudio(activeStory.id, 'infographic')}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] cursor-pointer"
                      >
                        <LayoutGrid className="w-4 h-4" />
                        <span>{t('sv_make_info')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSendToPublishing(activeStory.id)}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        <span>{t('sv_prepare_pub')}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
