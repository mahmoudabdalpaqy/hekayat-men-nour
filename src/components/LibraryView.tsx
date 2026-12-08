import { useI18n } from '../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, ExternalLink, FileUp, Loader2, Search, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useDraft } from '../hooks/useDraft';
import { DraftStatus } from './DraftStatus';
import { useStudioData } from '../contexts/StudioDataContext';
import { useAiOff } from '../hooks/useAiOff';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { authFetch } from '../lib/apiClient';
import { BOOK_CATEGORIES, type BookCategory, type IslamicBook, type StudioScene } from '../types/studio';
import { DiscoveryPanel } from './DiscoveryPanel';
import { EncyclopediaPanel } from './EncyclopediaPanel';
import { AcademyPanel } from './AcademyPanel';

interface RagMatch {
  matchedHeading?: string | null;
  section?: string | null;
  chunkId: string;
  bookId: string;
  bookTitle: string;
  author: string;
  category: string;
  edition: string;
  volumeNumber: number;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  fileUrl: string;
  originalText: string;
  score: number;
}

interface LibraryViewProps {
  onOpenPage: (bookId: string, pageNum: number) => void;
  /** Opens a video project the library just built from a book, so the reader can review and export it. */
  onOpenVideoProject?: (projectId: string) => void;
}

export function LibraryView({ onOpenPage, onOpenVideoProject }: LibraryViewProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const isOnline = useOnlineStatus();
  const { books, addBookRecord, deleteBookRecord, logActivity, saveVideoProject } = useStudioData();

  // The server owns the files and their indexes; Firestore is only a mirror. Reading the local list means a book the
  // owner uploaded is still there after the app restarts, even when the mirror is unavailable or empty.
  const [localBooks, setLocalBooks] = useState<IslamicBook[]>([]);
  useEffect(() => {
    if (!user) return;
    authFetch('/api/library/books')
      .then((r) => (r.ok ? r.json() : { books: [] }))
      .then((d: { books?: Array<Record<string, unknown>> }) => {
        const mapped = (d.books ?? []).map((b) => ({
          id: String(b.id),
          ownerId: String(b.ownerId ?? ''),
          title: String(b.title ?? ''),
          author: String(b.author ?? ''),
          category: (b.category ?? 'عام') as IslamicBook['category'],
          edition: String(b.edition ?? ''),
          volumesCount: 1,
          language: 'العربية',
          fileName: '',
          fileType: (b.fileType ?? 'pdf') as IslamicBook['fileType'],
          totalPages: Number(b.totalPages ?? 0),
          chunksCount: Number(b.chunksCount ?? 0),
          ocrUsed: b.ocrUsed === true,
          copyrightConfirmed: true,
          status: 'ready' as const,
        })) as IslamicBook[];
        setLocalBooks(mapped);
      })
      .catch(() => setLocalBooks([]));
  }, [user, books.length]);

  const allBooks = useMemo(() => {
    const byId = new Map<string, IslamicBook>();
    for (const b of books) byId.set(b.id, b);
    for (const b of localBooks) if (!byId.has(b.id)) byId.set(b.id, b);
    return [...byId.values()];
  }, [books, localBooks]);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCategory, setSearchCategory] = useState<string>('الكل');
  const [searching, setSearching] = useState(false);
  const [searchSummary, setSearchSummary] = useState<string | null>(null);
  const [aiGenerated, setAiGenerated] = useState(false);
  // Summaries are extractive: the sentences are copied from the book and each one keeps its page. No model, no cost.
  const aiOff = useAiOff();
  // Personal library organisation: folders, reading place, per-book export. All stored per user on the server.
  const [rdr, setRdr] = useState<{ folders: Array<{ id: string; name: string }>; bookFolders: Record<string, string>; progress: Record<string, { page: number }> }>({ folders: [], bookFolders: {}, progress: {} });
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [newFolder, setNewFolder] = useState('');
  const [rdrMsg, setRdrMsg] = useState<string | null>(null);
  const loadRdr = async () => { try { const r = await authFetch('/api/reader/state'); if (r.ok) setRdr(await r.json()); } catch { /* offline: folders stay as they were */ } };
  // The reading place and folders are per user, so this must also run once the login is ready: on a cold start the
  // first call can happen before the token exists, and a failed call left "continue reading" missing until reload.
  useEffect(() => { void loadRdr(); }, [books.length, user]);
  const rdrCall = async (method: string, url: string, body?: unknown) => {
    setRdrMsg(null);
    try {
      const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; throw new Error(j.error || t('rd_err')); }
      await loadRdr(); return true;
    } catch (e) { setRdrMsg(e instanceof Error ? e.message : t('rd_err')); return false; }
  };
  const exportBook = async (bookId: string, format: 'json' | 'txt') => {
    setRdrMsg(null);
    try {
      const r = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}/export${format === 'txt' ? '?format=txt' : ''}`);
      if (!r.ok) throw new Error(t('rd_err'));
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = url; a.download = `book-${bookId}.${format}`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { setRdrMsg(e instanceof Error ? e.message : t('rd_err')); }
  };
  const [insufficientEvidence, setInsufficientEvidence] = useState(false);
  const [searchResults, setSearchResults] = useState<RagMatch[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  // Six summary levels (mandate 10): 1 is a few sentences, 6 covers the most ground. Same sourced sentences either way.
  const [summaryLevelChoice, setSummaryLevelChoice] = useState<number>(3);
  // Optional page range (mandate 9): summarise only these pages, for books whose chapters were not recognised.
  const [summaryFrom, setSummaryFrom] = useState('');
  const [summaryTo, setSummaryTo] = useState('');
  const [bookSummary, setBookSummary] = useState<{
    bookId: string;
    title: string;
    text: string;
    method: string | null;
    level: number;
    lines: Array<{ text: string; page: number | null; printedPage: string | null; section: string | null }>;
    truncated: boolean;
    insufficient: boolean;
  } | null>(null);

  const [starterBooks, setStarterBooks] = useState<
    Array<{ bookId: string; title: string; author: string; totalPages: number; ready: boolean; sourceName: string; sourceUrl: string; licence: string }>
  >([]);
  useEffect(() => {
    if (!user) return;
    authFetch('/api/library/starter')
      .then((r) => (r.ok ? r.json() : { books: [] }))
      .then((d) => setStarterBooks(d.books ?? []))
      .catch(() => setStarterBooks([]));
  }, [user]);

  const [timelineTopic, setTimelineTopic] = useState('');
  const [timelineBusy, setTimelineBusy] = useState(false);
  const [timelineEvents, setTimelineEvents] = useState<
    Array<{ yearText: string; yearHijri: number | null; event: string; quote: string; bookTitle: string; page: number; bookId: string }> | null
  >(null);
  const buildTimeline = async () => {
    if (!timelineTopic.trim()) return;
    setTimelineBusy(true);
    setTimelineEvents(null);
    setSearchError(null);
    try {
      const res = await authFetch('/api/library/timeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: timelineTopic.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('lib_err_timeline'));
      setTimelineEvents(data.events ?? []);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t('lib_err_timeline'));
    } finally {
      setTimelineBusy(false);
    }
  };

  const summarizeBook = async (bookId: string, bookTitle: string) => {
    setSummarizingId(bookId);
    setBookSummary(null);
    setSearchError(null);
    try {
      const res = await authFetch(`/api/library/book/${bookId}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level: summaryLevelChoice,
          ...(Number(summaryFrom) >= 1 ? { fromPage: Math.floor(Number(summaryFrom)) } : {}),
          ...(Number(summaryTo) >= 1 ? { toPage: Math.floor(Number(summaryTo)) } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        summary?: string;
        method?: string;
        level?: number;
        truncated?: boolean;
        hasInsufficientEvidence?: boolean;
        lines?: Array<{ text?: string; pdfPageNumber?: number | null; printedPageNumber?: string | number | null; section?: string | null }>;
      };
      if (!res.ok) throw new Error(data.error || t('lib_err_summary'));
      // Extractive summary: each line is a sentence from the book with the page it came from.
      const lines = Array.isArray(data.lines)
        ? data.lines
            .filter((l) => typeof l.text === 'string' && l.text.trim() !== '')
            .map((l) => ({
              text: String(l.text),
              page: typeof l.pdfPageNumber === 'number' ? l.pdfPageNumber : null,
              printedPage: l.printedPageNumber !== null && l.printedPageNumber !== undefined && String(l.printedPageNumber).trim() !== '' ? String(l.printedPageNumber) : null,
              section: l.section ?? null,
            }))
        : [];
      setBookSummary({
        bookId,
        title: bookTitle,
        text: lines.length ? lines.map((l) => l.text).join('\n') : String(data.summary ?? ''),
        method: typeof data.method === 'string' ? data.method : null,
        level: typeof data.level === 'number' ? data.level : summaryLevelChoice,
        lines,
        truncated: Boolean(data.truncated),
        insufficient: Boolean(data.hasInsufficientEvidence),
      });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t('lib_err_summary'));
    } finally {
      setSummarizingId(null);
    }
  };

  // Video from a book: the server copies sentences out of the book (no model, no cost), and every scene keeps
  // the page it came from, so the video can always answer "where is this from?".
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoMsg, setVideoMsg] = useState<string | null>(null);
  const makeVideoFromSummary = async () => {
    if (!bookSummary || !user) return;
    setVideoBusy(true);
    setVideoMsg(null);
    try {
      const res = await authFetch(`/api/library/book/${bookSummary.bookId}/video-scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: bookSummary.level, durationSec: 120, maxScenes: 24 }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; scenes?: StudioScene[]; totalDurationSec?: number };
      if (!res.ok) throw new Error(data.error || t('lib_err_make_video'));
      const scenes = data.scenes ?? [];
      if (scenes.length === 0) throw new Error(t('lib_err_make_video'));
      const projectId = `vid_${Date.now()}_book`;
      await saveVideoProject(
        {
          id: projectId,
          ownerId: user.uid,
          storyId: '',
          title: `${bookSummary.title} — ${t('lib_make_video')}`,
          mode: 'whiteboard',
          aspectRatio: '16:9',
          durationSec: data.totalDurationSec ?? 120,
          quality: '720p',
          fontFamily: 'IBM Plex Sans Arabic',
          themeColor: 'whiteboard',
          voiceName: 'Charon',
          voiceSpeed: 1,
          detailLevel: 'balanced',
          includeAppLogo: true,
          channelName: 'حكايات من نور',
          includeSourcesOutro: true,
          includeBackgroundAudio: false,
          scenes,
          exportStatus: 'draft',
        },
        true,
      );
      setVideoMsg(t('lib_make_video_done', { n: scenes.length }));
      onOpenVideoProject?.(projectId);
    } catch (err) {
      setVideoMsg(err instanceof Error ? err.message : t('lib_err_make_video'));
    } finally {
      setVideoBusy(false);
    }
  };

  // Upload form state
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [category, setCategory] = useState<BookCategory>('السيرة النبوية');
  const [publisher, setPublisher] = useState('');
  const [edition, setEdition] = useState('');
  const [publishYear, setPublishYear] = useState('');
  const [volumesCount, setVolumesCount] = useState(1);
  const [language, setLanguage] = useState('العربية');
  const [forceOcr, setForceOcr] = useState(false);
  const [copyrightConfirmed, setCopyrightConfirmed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // The book fields are saved as a draft. The FILE itself is never saved (docs/DRAFTS_POLICY.md): after a reload the user picks it again.
  const draft = useDraft({
    uid: user?.uid,
    id: 'library-upload',
    value: { title, author, category, publisher, edition, publishYear, volumesCount, language },
    apply: (d) => { setTitle(d.title ?? ''); setAuthor(d.author ?? ''); if (d.category) setCategory(d.category); setPublisher(d.publisher ?? ''); setEdition(d.edition ?? ''); setPublishYear(d.publishYear ?? ''); setVolumesCount(d.volumesCount || 1); setLanguage(d.language || 'العربية'); setShowUploadForm(true); },
    isPristine: (v) => !v.title.trim() && !v.author.trim() && !v.publisher.trim() && !v.edition.trim() && !v.publishYear.trim(),
  });

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!selectedFile) {
      setUploadError(t('lib_err_nofile'));
      return;
    }
    if (!copyrightConfirmed) {
      setUploadError(t('lib_err_rights'));
      return;
    }

    setUploading(true);
    setUploadError(null);

    const bookId = `book_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('bookId', bookId);
      formData.append('title', title.trim());
      formData.append('author', author.trim());
      formData.append('category', category);
      formData.append('edition', edition.trim() || 'الطبعة الأولى');
      formData.append('volumesCount', String(volumesCount));
      formData.append('forceOcr', String(forceOcr && !aiOff));

      const res = await authFetch('/api/library/upload', {
        method: 'POST',
        body: formData,
      });

      const payload = (await res.json()) as {
        error?: string;
        fileUrl: string;
        fileType: 'pdf' | 'docx' | 'txt';
        totalPages: number;
        chunksCount: number;
        ocrUsed: boolean;
        usage?: { tokensUsed: number; estimatedCostUsd: number };
      };

      if (!res.ok) {
        throw new Error(payload.error || t('lib_err_upload'));
      }

      await addBookRecord({
        id: bookId,
        ownerId: user.uid,
        title: title.trim(),
        author: author.trim(),
        category,
        publisher: publisher.trim() || undefined,
        edition: edition.trim() || 'الطبعة الأولى',
        publishYear: publishYear.trim() || undefined,
        volumesCount,
        language: language.trim() || 'العربية',
        fileName: selectedFile.name,
        fileType: payload.fileType,
        fileUrl: payload.fileUrl,
        totalPages: payload.totalPages,
        chunksCount: payload.chunksCount,
        ocrUsed: payload.ocrUsed,
        copyrightConfirmed: true,
        status: 'ready',
      });

      await logActivity({
        action: `إضافة وفهرسة كتاب: ${title.trim()}`,
        targetType: 'book',
        targetId: bookId,
        details: `${payload.totalPages} صفحة · ${payload.chunksCount} مقطع دلالي${payload.ocrUsed ? ' · معالجة OCR' : ''}`,
        aiTokensUsed: payload.usage?.tokensUsed ?? 0,
        estimatedCostUsd: payload.usage?.estimatedCostUsd ?? 0,
      });

      // Reset form. The draft is then saved as this pristine state (saveFinal): the upload consumed the
      // metadata, so a later restore must find the empty form, not the old values. Nothing is deleted -
      // the older draft versions stay in the history ring (docs/DRAFTS_POLICY.md).
      setSelectedFile(null);
      setTitle('');
      setAuthor('');
      setPublisher('');
      setEdition('');
      setPublishYear('');
      setVolumesCount(1);
      setForceOcr(false);
      setCopyrightConfirmed(false);
      setShowUploadForm(false);
      void draft.saveFinal({ title: '', author: '', category, publisher: '', edition: '', publishYear: '', volumesCount: 1, language });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : t('lib_err_upload2'));
    } finally {
      setUploading(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim() || !user) return;
    setSearching(true);
    setSearchError(null);

    try {
      const res = await authFetch('/api/library/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: searchQuery.trim(),
          category: searchCategory,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        results: RagMatch[];
        summary: string;
        hasInsufficientEvidence: boolean;
        aiGenerated?: boolean;
        usage?: { tokensUsed: number; estimatedCostUsd: number };
      };
      if (!res.ok) throw new Error(data.error || t('lib_err_search'));

      setSearchResults(data.results || []);
      setSearchSummary(data.summary);
      setAiGenerated(data.aiGenerated === true);
      setInsufficientEvidence(Boolean(data.hasInsufficientEvidence));

      if (data.usage?.tokensUsed) {
        await logActivity({
          action: `بحث ذكي في المكتبة: ${searchQuery.trim().slice(0, 60)}`,
          targetType: 'book',
          details: `${data.results.length} نتيجة مطابقة`,
          aiTokensUsed: data.usage.tokensUsed,
          estimatedCostUsd: data.usage.estimatedCostUsd,
        });
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t('lib_err_search2'));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('lib_title')}</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('lib_intro')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowUploadForm((prev) => !prev)}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
        >
          <FileUp className="w-4 h-4" />
          <span>{showUploadForm ? t('lib_close_form') : t('lib_add_book')}</span>
        </button>
      </div>

      {/* Upload Book Form */}
      {showUploadForm && (
        <form
          onSubmit={handleUpload}
          className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-5"
        >
          <DraftStatus draft={draft} />
          <div className="border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('lib_form_title')}</h3>
            <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
              {t('lib_form_hint')}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_title')}</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('lib_ph_title')}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_author')}</span>
              <input
                type="text"
                required
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder={t('lib_ph_author')}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_category')}</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as BookCategory)}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              >
                {BOOK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_publisher')}</span>
              <input
                type="text"
                value={publisher}
                onChange={(e) => setPublisher(e.target.value)}
                placeholder={t('lib_ph_publisher')}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_edition')}</span>
              <input
                type="text"
                value={edition}
                onChange={(e) => setEdition(e.target.value)}
                placeholder={t('lib_ph_edition')}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_year')}</span>
              <input
                type="text"
                value={publishYear}
                onChange={(e) => setPublishYear(e.target.value)}
                placeholder={t('lib_ph_year')}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_volumes')}</span>
              <input
                type="number"
                min={1}
                max={100}
                value={volumesCount}
                onChange={(e) => setVolumesCount(Math.max(1, parseInt(e.target.value || '1', 10)))}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm tabular-nums"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_language')}</span>
              <input
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
              />
            </label>

            <label className="space-y-1.5 text-xs">
              <span className="font-medium block">{t('lib_f_file')}</span>
              <input
                type="file"
                required
                accept=".pdf,.docx,.doc,.txt"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="w-full px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
              />
            </label>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4 text-xs pt-2">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={forceOcr && !aiOff}
                disabled={aiOff}
                onChange={(e) => setForceOcr(e.target.checked)}
                className="rounded border-[#E4E6E1]"
              />
              <span>{t('lib_f_ocr')}</span>
              {aiOff && <span data-testid="lib-ocr-off" className="text-amber-800 dark:text-amber-300">{t('lib_ocr_off')}</span>}
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={copyrightConfirmed}
                onChange={(e) => setCopyrightConfirmed(e.target.checked)}
                className="rounded border-[#E4E6E1]"
              />
              <span>{t('lib_f_rights')}</span>
            </label>
          </div>

          {uploadError && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {uploadError}
            </div>
          )}

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowUploadForm(false)}
              className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium cursor-pointer"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={uploading || !isOnline}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium disabled:opacity-60 cursor-pointer"
            >
              {uploading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {!isOnline
                  ? t('needs_online')
                  : uploading
                  ? t('lib_indexing')
                  : t('lib_upload_btn')}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* Semantic RAG Search */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-5">
        <div className="space-y-1">
          <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('lib_search_title')}</h3>
          <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
            {t('lib_search_hint')}
          </p>
        </div>

        <form onSubmit={handleSearch} className="flex flex-col md:flex-row gap-3">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('lib_search_ph')}
            className="flex-1 px-4 py-2.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
          />
          <select aria-label={t('lib_f_category')}
            value={searchCategory}
            onChange={(e) => setSearchCategory(e.target.value)}
            className="px-3 py-2.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
          >
            <option value="الكل">{t('lib_all_cats')}</option>
            {BOOK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={searching || !isOnline}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium disabled:opacity-60 whitespace-nowrap cursor-pointer"
          >
            {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            <span>{!isOnline ? t('available_online') : searching ? t('searching') : t('lib_semantic')}</span>
          </button>
        </form>

        {searchError && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {searchError}
          </div>
        )}

        {(searchResults.length > 0 || searchSummary !== null || insufficientEvidence) && (
          <div data-testid="lib-search-output" className="space-y-4 pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
            <div
              className={`p-4 rounded-xl border ${
                insufficientEvidence && searchResults.length === 0
                  ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900'
                  : 'bg-[#F8F8F6] dark:bg-[#111B18] border-[#E4E6E1] dark:border-[#243530]'
              } space-y-1.5`}
            >
              <p className="text-xs font-semibold text-[#8C651D] dark:text-[#E5C88B]">
                {aiGenerated ? t('lib_ai_summary') : t('lib_matches_only')}
              </p>
              {searchResults.length === 0 && insufficientEvidence ? (
                <p data-testid="lib-search-empty" className="text-sm leading-relaxed text-[#14201B] dark:text-[#F1F5F3]">{t('lib_no_results')}</p>
              ) : (
                <p className="text-sm leading-relaxed text-[#14201B] dark:text-[#F1F5F3]">{searchSummary || t('lib_results_only')}</p>
              )}
            </div>

            {searchResults.length > 0 && (
              <div data-testid="lib-search-results" className="space-y-3">
                <h4 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">
                  {t('lib_orig_texts',{n: searchResults.length})}
                </h4>
                {searchResults.map((item) => (
                  <div
                    key={item.chunkId}
                    className="p-4 rounded-xl border border-[#E4E6E1] dark:border-[#243530] bg-[#FCFBF8] dark:bg-[#121C19] space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm text-[#14201B] dark:text-[#F1F5F3]">{item.bookTitle}</strong>
                        <span aria-hidden="true">·</span>
                        <span>{item.author}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.edition}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{t('lib_volume',{n: item.volumeNumber})}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{t('lib_pdf_page',{n: item.pdfPageNumber})}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {t('lib_printed_page')}: {item.printedPageNumber || t('unverified')}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenPage(item.bookId, item.pdfPageNumber)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#0D5C46]/30 text-[#0D5C46] dark:text-[#34D399] hover:bg-[#0D5C46]/10 font-medium cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t('lib_open_page')}</span>
                      </button>
                    </div>
                    {(item.matchedHeading || item.section) && (
                      <p className="text-xs font-semibold text-[#0D5C46] dark:text-[#34D399]">
                        {item.matchedHeading ? `${t('lib_matched_heading')}: ${item.matchedHeading}` : `${t('lib_section')}: ${item.section}`}
                      </p>
                    )}
                    <p className="text-base font-display leading-loose text-[#14201B] dark:text-[#E6ECE9]">
                      «{item.originalText}»
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Books Catalog */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E4E6E1] dark:border-[#243530] flex items-center justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('lib_index')}</h3>
            <label className="inline-flex items-center gap-2 text-xs text-[#5E6D66] dark:text-[#98ABA3]">
              <span>{t('lib_summary_level')}</span>
              <select
                aria-label={t('lib_summary_level')}
                data-testid="lib-summary-level"
                value={summaryLevelChoice}
                onChange={(e) => setSummaryLevelChoice(Number(e.target.value))}
                className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent text-xs py-1"
              >
                {[1, 2, 3, 4, 5, 6].map((l) => (
                  <option key={l} value={l}>{t('lib_summary_level_n', { n: l })}</option>
                ))}
              </select>
            </label>
            <input
              type="number" min={1} inputMode="numeric" data-testid="lib-summary-from" aria-label={t('lib_summary_from')} placeholder={t('lib_summary_from')}
              value={summaryFrom} onChange={(e) => setSummaryFrom(e.target.value)}
              className="w-20 rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent text-xs py-1 px-1.5"
            />
            <input
              type="number" min={1} inputMode="numeric" data-testid="lib-summary-to" aria-label={t('lib_summary_to')} placeholder={t('lib_summary_to')}
              value={summaryTo} onChange={(e) => setSummaryTo(e.target.value)}
              className="w-20 rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent text-xs py-1 px-1.5"
            />
          </div>
          <span className="text-xs text-[#5E6D66] tabular-nums">{t('dash_sub_books',{n: allBooks.length})}</span>
        </div>

        <div data-testid="lib-folders" className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-[#E4E6E1] dark:border-[#243530] text-xs">
          <button type="button" onClick={() => setFolderFilter('all')} className={`px-2.5 py-1 rounded border ${folderFilter === 'all' ? 'bg-[#0D5C46] text-white' : 'border-[#E4E6E1] dark:border-[#243530]'}`}>{t('lib_all_books')}</button>
          {rdr.folders.map((f) => (
            <span key={f.id} className="inline-flex items-center gap-1">
              <button type="button" onClick={() => setFolderFilter(f.id)} className={`px-2.5 py-1 rounded border ${folderFilter === f.id ? 'bg-[#0D5C46] text-white' : 'border-[#E4E6E1] dark:border-[#243530]'}`}>{f.name}</button>
              <button type="button" aria-label={t('lib_folder_delete')} title={t('lib_folder_delete')} onClick={() => { if (window.confirm(t('lib_folder_delete_confirm'))) { if (folderFilter === f.id) setFolderFilter('all'); void rdrCall('DELETE', `/api/reader/folders/${f.id}`); } }} className="text-[#5E6D66] hover:text-red-600">×</button>
            </span>
          ))}
          <input data-testid="lib-new-folder" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} maxLength={80} placeholder={t('lib_folder_new_ph')} className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1" />
          <button type="button" data-testid="lib-add-folder" disabled={!newFolder.trim()} onClick={async () => { if (await rdrCall('POST', '/api/reader/folders', { name: newFolder })) setNewFolder(''); }} className="px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] disabled:opacity-40">{t('lib_folder_add')}</button>
          {rdrMsg && <span role="alert" className="text-red-700 dark:text-red-300">{rdrMsg}</span>}
        </div>
        {allBooks.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-3">
            <BookOpen className="w-9 h-9 mx-auto text-[#5E6D66] opacity-40" />
            <p className="text-sm font-medium text-[#14201B] dark:text-[#F1F5F3]">{t('lib_empty')}</p>
            <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
              {t('lib_empty_hint')}
            </p>
            <button
              type="button"
              onClick={() => setShowUploadForm(true)}
              className="px-4 py-2 rounded-lg bg-[#0D5C46] text-white text-xs font-medium cursor-pointer"
            >
              {t('lib_add_now')}
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="bg-[#F8F8F6] dark:bg-[#111B18] text-xs text-[#5E6D66] dark:text-[#98ABA3] border-b border-[#E4E6E1] dark:border-[#243530]">
                <tr>
                  <th className="py-3 px-4 font-medium">{t('lib_th_book')}</th>
                  <th className="py-3 px-4 font-medium">{t('lib_th_category')}</th>
                  <th className="py-3 px-4 font-medium">{t('lib_th_edition')}</th>
                  <th className="py-3 px-4 font-medium">{t('lib_th_pages')}</th>
                  <th className="py-3 px-4 font-medium">{t('lib_th_actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
                {allBooks.filter((b) => folderFilter === 'all' || rdr.bookFolders[b.id] === folderFilter).map((book) => (
                  <tr key={book.id} data-testid="lib-book-row" data-book-id={book.id} className="hover:bg-[#F8F8F6]/70 dark:hover:bg-[#111B18]/60">
                    <td className="py-3 px-4">
                      <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">{book.title}</p>
                      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                        {book.author} · {book.fileType.toUpperCase()}
                        {book.ocrUsed ? ' · OCR' : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#4F5E57] dark:text-[#A3B4AD]">{book.category}</td>
                    <td className="py-3 px-4 text-xs text-[#4F5E57] dark:text-[#A3B4AD]">
                      {book.edition || t('unspecified')} · <span className="tabular-nums">{book.volumesCount}</span> {t('lib_vol_abbr')}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-[#4F5E57] dark:text-[#A3B4AD]">
                      {t('lib_pages_chunks',{p: book.totalPages, c: book.chunksCount})}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenPage(book.id, 1)}
                          className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                        >
                          {t('lib_browse')}
                        </button>
                        {rdr.progress[book.id] && (
                          <button type="button" data-testid="lib-continue" onClick={() => onOpenPage(book.id, rdr.progress[book.id].page)} className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer">
                            {t('lib_continue')} ({t('rd_page')} {rdr.progress[book.id].page})
                          </button>
                        )}
                        <select aria-label={t('lib_folder')} data-testid="lib-book-folder" value={rdr.bookFolders[book.id] ?? ''} onChange={(e) => void rdrCall('PUT', '/api/reader/book-folder', { bookId: book.id, folderId: e.target.value || null })} className="max-w-[110px] rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent text-xs py-0.5">
                          <option value="">{t('lib_no_folder')}</option>
                          {rdr.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                        <button type="button" data-testid="lib-export-json" onClick={() => void exportBook(book.id, 'json')} className="text-xs text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer">{t('lib_export_json')}</button>
                        <button type="button" data-testid="lib-export-txt" onClick={() => void exportBook(book.id, 'txt')} className="text-xs text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer">{t('lib_export_txt')}</button>
                        <select
                          aria-label={t('lib_summary_level')}
                          data-testid="lib-summary-level"
                          value={summaryLevelChoice}
                          onChange={(e) => setSummaryLevelChoice(Number(e.target.value))}
                          className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent text-xs py-0.5"
                        >
                          {[1, 2, 3, 4, 5, 6].map((l) => (
                            <option key={l} value={l}>{t('lib_summary_level_n', { n: l })}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          data-testid="lib-summarize"
                          disabled={summarizingId === book.id}
                          onClick={() => void summarizeBook(book.id, book.title)}
                          className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer disabled:opacity-50"
                        >
                          {summarizingId === book.id ? t('summarizing') : t('lib_summarize')}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteBookRecord(book.id)}
                          className="p-1.5 rounded text-[#5E6D66] hover:text-red-600 cursor-pointer"
                          title={t('lib_delete')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-6 rounded-lg border border-[#E4E6E1] p-4 dark:border-[#243530]">
          <p className="mb-2 font-bold">{t('lib_timeline')}</p>
          <div className="flex flex-wrap gap-2">
            <input
              value={timelineTopic}
              onChange={(e) => setTimelineTopic(e.target.value)}
              placeholder={t('lib_timeline_ph')}
              className="min-w-[220px] flex-1 rounded border border-[#E4E6E1] bg-transparent px-3 py-2 text-sm dark:border-[#243530]"
            />
            <button
              type="button"
              disabled={timelineBusy || !timelineTopic.trim()}
              onClick={() => void buildTimeline()}
              className="rounded bg-[#0D5C46] px-4 py-2 text-sm text-white disabled:opacity-50 cursor-pointer"
            >
              {timelineBusy ? t('extracting') : t('lib_timeline_btn')}
            </button>
          </div>
          {timelineEvents && timelineEvents.length === 0 && (
            <p className="mt-3 text-sm opacity-80">{t('lib_timeline_none')}</p>
          )}
          {timelineEvents && timelineEvents.length > 0 && (
            <ol className="mt-3 space-y-3 border-e-2 border-[#0D5C46] ps-4 text-sm">
              {timelineEvents.map((e, i) => (
                <li key={i}>
                  <p className="font-bold text-[#B48327]">{e.yearText}</p>
                  <p>{e.event}</p>
                  <p className="text-xs opacity-70">«{e.quote}»</p>
                  <button
                    type="button"
                    onClick={() => onOpenPage(e.bookId, e.page)}
                    className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                  >
                    {e.bookTitle} · {t('lib_page_abbr')} {e.page}
                  </button>
                </li>
              ))}
            </ol>
          )}
          <p className="mt-2 text-xs opacity-70">{t('lib_timeline_note')}</p>
        </div>
        {starterBooks.length > 0 && (
          <div className="mt-6 rounded-lg border border-[#E4E6E1] p-4 dark:border-[#243530]">
            <p className="mb-1 font-bold">{t('lib_starter')}</p>
            <p className="mb-3 text-xs leading-6 opacity-80">
              {t('lib_starter_src')}
            </p>
            <ul className="space-y-2 text-sm">
              {starterBooks.map((b) => (
                <li key={b.bookId} className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">{b.title}</span>
                  <span className="text-xs opacity-70">{b.author} · {b.totalPages} {t('lib_page_abbr')}</span>
                  <button
                    type="button"
                    disabled={!b.ready}
                    onClick={() => onOpenPage(b.bookId, 1)}
                    className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {t('browse')}
                  </button>
                  {rdr.progress[b.bookId] && (
                    <button
                      type="button"
                      data-testid="lib-continue-starter"
                      onClick={() => onOpenPage(b.bookId, rdr.progress[b.bookId].page)}
                      className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                    >
                      {t('lib_continue')} ({t('rd_page')} {rdr.progress[b.bookId].page})
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="lib-summarize-starter"
                    disabled={!b.ready || summarizingId === b.bookId}
                    onClick={() => void summarizeBook(b.bookId, b.title)}
                    className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {summarizingId === b.bookId ? t('summarizing') : t('summarize_short')}
                  </button>
                  <a href={b.sourceUrl} target="_blank" rel="noreferrer" className="text-xs underline opacity-70" title={b.licence}>
                    {t('lib_source_license')}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
        {bookSummary && (
          <div className="mt-4 rounded-lg border border-[#E4E6E1] p-4 text-sm leading-7 dark:border-[#243530]">
            <p className="mb-1 font-bold">{t('lib_summary_of')}: {bookSummary.title}</p>
            <p className="mb-1 text-xs opacity-70" data-testid="lib-summary-level-shown">{t('lib_summary_level_shown', { n: bookSummary.level })}</p>
            {bookSummary.lines.length > 0 ? (
              <ol data-testid="lib-summary-lines" className="list-decimal space-y-2 ps-5">
                {bookSummary.lines.map((l, i) => (
                  <li key={`${i}-${l.page ?? 'x'}`}>
                    <span>{l.text}</span>
                    <span className="ms-2 inline-flex flex-wrap items-center gap-2 text-xs opacity-80">
                      {l.page !== null && <span className="tabular-nums">{t('lib_pdf_page', { n: l.page })}</span>}
                      {l.printedPage !== null && <span>{t('lib_printed_page')}: {l.printedPage}</span>}
                      {l.page !== null && (
                        <button
                          type="button"
                          data-testid="lib-summary-open-page"
                          onClick={() => onOpenPage(bookSummary.bookId, l.page as number)}
                          className="font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                        >
                          {t('lib_open_page')}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="whitespace-pre-wrap">{bookSummary.text}</p>
            )}
            {bookSummary.truncated && (
              <p className="mt-2 text-xs text-amber-700">{bookSummary.lines.length ? t('lib_summary_trimmed') : t('lib_summary_partial')}</p>
            )}
            <p className="mt-2 text-xs opacity-70" data-testid="lib-summary-method">{bookSummary.method ? t('lib_summary_extractive_note') : t('lib_summary_note')}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                data-testid="lib-summary-to-video"
                disabled={videoBusy}
                onClick={() => void makeVideoFromSummary()}
                className="inline-flex items-center gap-2 rounded-md bg-[#0D5C46] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60 cursor-pointer"
              >
                {videoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {videoBusy ? t('lib_make_video_busy') : t('lib_make_video')}
              </button>
              {videoMsg && (
                <span data-testid="lib-summary-to-video-msg" className="text-xs opacity-80">
                  {videoMsg}
                </span>
              )}
            </div>
          </div>
        )}
      </section>
      <DiscoveryPanel />
      <EncyclopediaPanel />
      <AcademyPanel />
    </div>
  );
}
