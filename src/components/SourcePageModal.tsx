import { useI18n } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, FileText, X } from 'lucide-react';
import { ReaderTools } from './ReaderTools';
import { ListenPlayer } from './ListenPlayer';
import { authFetch, getFreshIdToken, useAuthorizedMediaUrl } from '../lib/apiClient';

interface PagePayload {
  bookTitle: string;
  author: string;
  edition: string;
  fileUrl: string;
  fileType: string;
  totalPages: number;
  pdfPageNumber: number;
  printedPageNumber: string | null;
  text: string;
}

interface SourcePageModalProps {
  bookId: string | null;
  initialPage: number;
  onClose: () => void;
}

export function SourcePageModal({ bookId, initialPage, onClose }: SourcePageModalProps) {
  const { t } = useI18n();
  const [pageNum, setPageNum] = useState(Math.max(1, initialPage || 1));
  const [data, setData] = useState<PagePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdfRenderError, setPdfRenderError] = useState<string | null>(null);
  const authorizedFileUrl = useAuthorizedMediaUrl(data?.fileUrl);

  // Reading place is saved only when the reader turns a page on purpose, so opening a search hit does not move "continue reading".
  const savePosition = (p: number) => {
    if (!bookId) return;
    void authFetch('/api/reader/progress', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookId, page: p }) }).catch(() => undefined);
  };
  const goTo = (p: number) => { setPageNum(p); savePosition(p); };

  useEffect(() => {
    setPageNum(Math.max(1, initialPage || 1));
  }, [bookId, initialPage]);

  useEffect(() => {
    if (!bookId) return;
    let active = true;
    setLoading(true);
    setError(null);
    setPdfRenderError(null);

    authFetch(`/api/library/book/${encodeURIComponent(bookId)}/page/${pageNum}`)
      .then(async (res) => {
        if (!res.ok) {
          const j = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(j.error || t('sp_err'));
        }
        return res.json() as Promise<PagePayload>;
      })
      .then((payload) => {
        if (active) setData(payload);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : t('sp_err'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [bookId, pageNum]);

  // Render original PDF page via pdfjs-dist when fileType is pdf
  useEffect(() => {
    if (!data || data.fileType !== 'pdf' || !data.fileUrl || !canvasRef.current) return;
    let cancelled = false;

    (async () => {
      try {
        const token = await getFreshIdToken(false);
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url
        ).toString();
        const loadingTask = pdfjs.getDocument({
          url: data.fileUrl,
          httpHeaders: { Authorization: `Bearer ${token}` },
        });
        const pdf = await loadingTask.promise;
        if (cancelled) return;
        const clamped = Math.min(pdf.numPages, Math.max(1, data.pdfPageNumber));
        const page = await pdf.getPage(clamped);
        const viewport = page.getViewport({ scale: 1.35 });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      } catch (err) {
        if (!cancelled) {
          setPdfRenderError(err instanceof Error ? err.message : t('sp_err_pdf'));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [data]);

  if (!bookId) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" dir="rtl">
      <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-[#E4E6E1] dark:border-[#243530]">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3] truncate">
              {data?.bookTitle || t('sp_title')}
            </h3>
            <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
              {data ? `${data.author} · ${data.edition}` : t('loading_short')}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {authorizedFileUrl && (
              <a
                href={`${authorizedFileUrl}#page=${pageNum}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{t('sp_open_file')}</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] text-[#5E6D66]"
              aria-label={t('close')}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 sm:px-6 py-2.5 bg-[#F8F8F6] dark:bg-[#111B18] border-b border-[#E4E6E1] dark:border-[#243530] text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
            <span data-testid="sp-page-indicator" data-page={pageNum}>
              {t('sp_pdf_no')}: <strong>{pageNum}</strong> / {data?.totalPages ?? '—'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {t('lib_printed_page')}:{' '}
              <strong className={data?.printedPageNumber ? 'text-[#0D5C46] dark:text-[#34D399]' : 'text-amber-700 dark:text-amber-300'}>
                {data?.printedPageNumber || t('unverified')}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pageNum <= 1}
              onClick={() => goTo(Math.max(1, pageNum - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] disabled:opacity-40"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              <span>{t('previous')}</span>
            </button>
            <button
              type="button"
              disabled={Boolean(data && pageNum >= data.totalPages)}
              onClick={() => goTo(pageNum + 1)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E] disabled:opacity-40"
            >
              <span>{t('next')}</span>
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {bookId && (
          <ListenPlayer
            bookId={bookId}
            bookTitle={data?.bookTitle ?? ''}
            page={pageNum}
            totalPages={data?.totalPages ?? 0}
            onAdvance={goTo}
          />
        )}

        <div className="flex-1 overflow-y-auto p-6">
          {loading && (
            <div className="py-16 text-center text-sm text-[#5E6D66]">{t('sp_extracting')}</div>
          )}
          {error && (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {!loading && !error && data && (
            <div className={`grid grid-cols-1 ${data.fileType === 'pdf' ? 'lg:grid-cols-2' : ''} gap-6`}>
              {data.fileType === 'pdf' && (
                <div className="border border-[#E4E6E1] dark:border-[#243530] rounded-xl bg-[#F3F4F1] dark:bg-[#0F1715] p-3 flex flex-col items-center justify-center min-h-[380px]">
                  {pdfRenderError ? (
                    <div className="text-center space-y-2 p-6 text-xs text-[#5E6D66]">
                      <FileText className="w-8 h-8 mx-auto opacity-50" />
                      <p>{pdfRenderError}</p>
                    </div>
                  ) : (
                    <canvas ref={canvasRef} className="max-w-full h-auto rounded shadow-xs" />
                  )}
                </div>
              )}

              <div className="border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 bg-[#FCFBF8] dark:bg-[#121C19] space-y-3">
                <p className="text-xs font-medium text-[#8C651D] dark:text-[#E5C88B]">
                  {t('sp_orig_text')}
                </p>
                <div className="text-base font-display leading-loose text-[#14201B] dark:text-[#E6ECE9] whitespace-pre-wrap">
                  {data.text}
                </div>
              </div>
            </div>
          )}
          {bookId && !error && data && <div className="mt-6"><ReaderTools bookId={bookId} page={pageNum} onGoTo={goTo} /></div>}
        </div>
      </div>
    </div>
  );
}
