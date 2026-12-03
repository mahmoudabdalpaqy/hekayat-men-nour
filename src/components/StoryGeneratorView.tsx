import { useI18n } from '../i18n';
import { useStarterBookCount } from '../lib/useStarterBooks';
import React, { useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, ExternalLink, Loader2, Sparkles } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { authFetch } from '../lib/apiClient';
import { useDraft } from '../hooks/useDraft';
import { DraftStatus } from './DraftStatus';
import { STORY_CATEGORIES, type StoryCategory, type StoryReferenceItem } from '../types/studio';

interface GeneratedStoryResult {
  title: string;
  summary: string;
  storyText: string;
  eventsWithCitations: Array<{ event: string; citation: string; authenticityGrade: string }>;
  references: StoryReferenceItem[];
  insufficientSources: boolean;
  warningMessage: string;
  demo?: boolean;
  usage?: { tokensUsed: number; estimatedCostUsd: number };
}

interface StoryGeneratorViewProps {
  onOpenPage: (bookId: string, pageNum: number) => void;
  onSavedToVerify: (storyId: string) => void;
}

// Set only by `vite build --mode demo` (Start-Demo.bat). The normal build is never in this mode.
const IS_DEMO_BUILD = import.meta.env.MODE === 'demo';

export function StoryGeneratorView({ onOpenPage, onSavedToVerify }: StoryGeneratorViewProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const isOnline = useOnlineStatus();
  const { books, saveStoryRecord, logActivity } = useStudioData();
  const starterCount = useStarterBookCount();

  const [prompt, setPrompt] = useState(
    IS_DEMO_BUILD
      ? 'إسلام عمر بن الخطاب'
      : 'اكتب لي قصة إسلامية عن عدل عمر بن الخطاب رضي الله عنه، مدتها مناسبة لفيديو مدته 3 دقائق'
  );
  const [category, setCategory] = useState<StoryCategory>('قصص الصحابة');
  const [targetDurationSec, setTargetDurationSec] = useState(180);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<GeneratedStoryResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const draft = useDraft({
    uid: user?.uid,
    id: 'story-generator',
    value: { prompt, category, targetDurationSec },
    apply: (d) => { setPrompt(d.prompt); setCategory(d.category); setTargetDurationSec(d.targetDurationSec); },
    isPristine: (v) => !v.prompt.trim(),
  });

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !prompt.trim()) return;
    setGenerating(true);
    setError(null);

    try {
      const res = await authFetch('/api/stories/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          category,
          targetDurationSec,
        }),
      });

      const data = (await res.json()) as GeneratedStoryResult & { error?: string };
      if (!res.ok) throw new Error(data.error || t('sg_err'));
      setResult(data);

      if (data.usage?.tokensUsed) {
        await logActivity({
          action: `تأليف قصة موثقة من المكتبة: ${data.title}`,
          targetType: 'story',
          details: `${data.references.length} مرجع · المدة المستهدفة ${targetDurationSec} ثانية`,
          aiTokensUsed: data.usage.tokensUsed,
          estimatedCostUsd: data.usage.estimatedCostUsd,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sg_err2'));
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveForApproval = async () => {
    if (!user || !result || !result.storyText) return;
    setSaving(true);
    try {
      const storyId = `story_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await saveStoryRecord(
        {
          id: storyId,
          ownerId: user.uid,
          title: result.title,
          category,
          originType: 'ai_generated',
          originalText: result.storyText,
          revisedText: result.storyText,
          summary: result.summary,
          coverImage: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
          targetDurationSec,
          reviewStatus: 'draft',
          publishStatus: 'draft',
          verifiedRatio: 0,
        },
        true
      );
      // The server re-verifies the saved text against the library and records the result; the client cannot.
      const vr = await authFetch('/api/stories/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: result.title, storyText: result.storyText, storyId }),
      });
      if (!vr.ok) {
        const ve = (await vr.json().catch(() => ({}))) as { error?: string };
        setError(ve.error || t('sg_err2'));
        return;
      }
      onSavedToVerify(storyId);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sg_title')}</h2>
        {!IS_DEMO_BUILD && (
        <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
          {t('sg_intro_a')} ({t('lib_total_count',{n: books.length, m: starterCount})}){t('sg_intro_b')}
        </p>
        )}
      </div>

      {IS_DEMO_BUILD && (
        <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 text-xs space-y-1">
          <p className="font-bold text-amber-900 dark:text-amber-200">{t('sg_demo_title')}</p>
          <p className="text-[#4F5E57] dark:text-[#CBD5D0] leading-relaxed">{t('sg_demo_before')}</p>
        </div>
      )}

      <form
        onSubmit={handleGenerate}
        className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-5"
      >
        <DraftStatus state={draft.state} notice={draft.notice} onDismiss={draft.dismissNotice} />
        <label className="block space-y-1.5 text-xs">
          <span className="font-medium block">{t('sg_f_prompt')}</span>
          <textarea
            rows={3}
            required
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t('sg_ph')}
            className="w-full px-4 py-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
          />
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="space-y-1.5 text-xs">
            <span className="font-medium block">{t('lib_th_category')}</span>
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

          <label className="space-y-1.5 text-xs">
            <span className="font-medium block">{t('sg_f_duration')}</span>
            <select
              value={targetDurationSec}
              onChange={(e) => setTargetDurationSec(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value={30}>{t('sg_d30')}</option>
              <option value={60}>{t('sg_d60')}</option>
              <option value={180}>{t('sg_d180')}</option>
              <option value={300}>{t('sg_d300')}</option>
              <option value={600}>{t('sg_d600')}</option>
            </select>
          </label>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={generating || !isOnline}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span>
              {!isOnline
                ? t('sg_needs_online')
                : generating
                ? t('sg_working')
                : t('sg_btn')}
            </span>
          </button>
        </div>
      </form>

      {result && (
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-6">
          {result.insufficientSources && (
            <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-bold text-amber-900 dark:text-amber-200">{t('sg_warn')}</p>
                <p className="text-[#4F5E57] dark:text-[#CBD5D0] leading-relaxed">{result.warningMessage}</p>
              </div>
            </div>
          )}

          {result.demo && (
            <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 text-xs">
              <p className="font-bold text-amber-900 dark:text-amber-200">{t('sg_demo_result')}</p>
            </div>
          )}

          {result.storyText && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E4E6E1] dark:border-[#243530] pb-4">
                <div>
                  <h3 className="text-xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{result.title}</h3>
                  <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3] mt-1">{result.summary}</p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveForApproval}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{saving ? t('saving') : t('sg_save')}</span>
                </button>
              </div>

              <div className="p-5 rounded-xl bg-[#FCFBF8] dark:bg-[#121C19] border border-[#E4E6E1] dark:border-[#243530]">
                <p className="text-base font-display leading-loose text-[#14201B] dark:text-[#E6ECE9] whitespace-pre-wrap">
                  {result.storyText}
                </p>
              </div>

              {result.eventsWithCitations.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sg_events')}</h4>
                  <div className="divide-y divide-[#E4E6E1] dark:divide-[#243530] border border-[#E4E6E1] dark:border-[#243530] rounded-xl">
                    {result.eventsWithCitations.map((item, idx) => (
                      <div key={idx} className="p-3.5 text-xs space-y-1">
                        <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">{item.event}</p>
                        <p className="text-[#4F5E57] dark:text-[#A3B4AD]">
                          {t('sg_citation')}: {item.citation} ·{' '}
                          <span className="text-[#0D5C46] dark:text-[#34D399] font-medium">
                            {t('sg_grade')}: {item.authenticityGrade}
                          </span>
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.references.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('sg_refs')}</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {result.references.map((ref, i) => (
                      <div
                        key={i}
                        className="p-3 rounded-lg border border-[#E4E6E1] dark:border-[#243530] flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{ref.bookTitle}</p>
                          <p className="text-[#5E6D66] truncate">
                            {ref.author} · {t('lib_vol_abbr')} {ref.volume} · {t('sg_printed')}: {ref.printedPage}
                          </p>
                        </div>
                        {ref.bookId && ref.pdfPage && (
                          <button
                            type="button"
                            onClick={() => onOpenPage(ref.bookId!, ref.pdfPage!)}
                            className="inline-flex items-center gap-1 text-[#0D5C46] dark:text-[#34D399] hover:underline shrink-0 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>{t('open')}</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {!result.storyText && (
            <div className="py-6 text-center text-xs text-[#5E6D66]">
              <BookOpen className="w-7 h-7 mx-auto mb-2 opacity-40" />
              <p>{t('sg_add_books')}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
