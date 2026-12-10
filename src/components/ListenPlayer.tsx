import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, Loader2, Square } from 'lucide-react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';

type Voice = 'arzcs_male' | 'arzcs_female';

interface ListenPlayerProps {
  bookId: string;
  bookTitle: string;
  page: number;
  totalPages: number;
  onAdvance: (page: number) => void;
}

/**
 * Listen to a book, page by page, with the local Egyptian voice.
 *
 * The voice is generated on this machine (free, offline, CPU only) one page at a time, so a book of
 * a thousand pages costs nothing until he actually reaches a page. The next page is prepared while
 * the current one plays, and the page number is the position: when he comes back, the reader opens
 * where he stopped listening. Changing the voice is the select beside the button - nothing else.
 */
export function ListenPlayer({ bookId, bookTitle, page, totalPages, onAdvance }: ListenPlayerProps) {
  const { t } = useI18n();
  const [listening, setListening] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voice, setVoice] = useState<Voice>('arzcs_male');
  // Speed is playback speed, not synthesis speed: the audio is already on disk, so changing it is
  // instant and costs nothing. Pitch stays the same (preservesPitch), so it does not sound sped up.
  const [speed, setSpeed] = useState<number>(() => {
    const saved = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('hk-listen-speed')) : NaN;
    return Number.isFinite(saved) && saved >= 0.5 && saved <= 2 ? saved : 1;
  });
  const [readyPage, setReadyPage] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urls = useRef<Map<string, string>>(new Map());
  const listeningRef = useRef(false);
  const speedRef = useRef(1);
  const voiceRef = useRef<Voice>('arzcs_male');
  const advanceRef = useRef(onAdvance);
  advanceRef.current = onAdvance;

  const keyFor = (p: number, v: Voice) => `${p}:${v}`;

  const loadPage = useCallback(
    async (p: number, v: Voice): Promise<string> => {
      const cached = urls.current.get(keyFor(p, v));
      if (cached) return cached;
      const res = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page: p, voice: v }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || t('ls_failed'));
      }
      const meta = (await res.json()) as { audioUrl: string };
      const audio = await authFetch(meta.audioUrl);
      if (!audio.ok) throw new Error(t('ls_failed'));
      const blob = await audio.blob();
      const url = URL.createObjectURL(blob);
      urls.current.set(keyFor(p, v), url);
      return url;
    },
    [bookId, t]
  );

  const playPage = useCallback(
    async (p: number, v: Voice) => {
      setError(null);
      setPreparing(true);
      try {
        const url = await loadPage(p, v);
        setReadyPage(p);
        const el = audioRef.current;
        if (!el) return;
        el.src = url;
        el.playbackRate = speedRef.current;
        el.preservesPitch = true;
        await el.play().catch(() => undefined);
        // Prepare the next page while this one plays: by the time it ends, the audio is on disk.
        if (p < totalPages) void loadPage(p + 1, v).catch(() => undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('ls_failed'));
        setListening(false);
        listeningRef.current = false;
      } finally {
        setPreparing(false);
      }
    },
    [loadPage, totalPages, t]
  );

  // The page is the position: when the reader turns a page while listening, that page plays.
  useEffect(() => {
    if (!listening) return;
    void playPage(page, voiceRef.current);
  }, [page, listening, playPage]);

  useEffect(() => {
    listeningRef.current = listening;
  }, [listening]);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  useEffect(() => {
    speedRef.current = speed;
    if (audioRef.current) audioRef.current.playbackRate = speed;
    try {
      localStorage.setItem('hk-listen-speed', String(speed));
    } catch {
      // private mode: the speed just is not remembered
    }
  }, [speed]);

  useEffect(
    () => () => {
      for (const url of urls.current.values()) URL.revokeObjectURL(url);
      urls.current.clear();
    },
    []
  );

  const start = () => {
    setListening(true);
    listeningRef.current = true;
    void playPage(page, voice);
  };

  const stop = () => {
    setListening(false);
    listeningRef.current = false;
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
    }
  };

  const onEnded = () => {
    if (!listeningRef.current) return;
    if (page < totalPages) advanceRef.current(page + 1);
    else stop();
  };

  const onVoiceChange = (v: Voice) => {
    setVoice(v);
    voiceRef.current = v;
    if (listening) void playPage(page, v);
  };

  // Background play: the page keeps reading while he works in another window, and the system's
  // own controls (headset buttons, media keys, lock screen) can pause it.
  useEffect(() => {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    if (!listening) {
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: bookTitle || t('ls_book'),
      artist: t('ls_app'),
      album: t('ls_page_of', { page: String(page) }),
    });
    navigator.mediaSession.playbackState = 'playing';
    navigator.mediaSession.setActionHandler('pause', () => stop());
    navigator.mediaSession.setActionHandler('play', () => start());
    return () => {
      navigator.mediaSession.setActionHandler('pause', null);
      navigator.mediaSession.setActionHandler('play', null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, page, bookTitle, t]);

  return (
    <div
      data-testid="ls-bar"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 sm:px-6 py-2.5 border-b border-[#E4E6E1] dark:border-[#243530] bg-[#FCFBF8] dark:bg-[#121C19] text-xs"
    >
      <audio ref={audioRef} onEnded={onEnded} preload="auto" className="hidden" />
      {!listening ? (
        <button
          type="button"
          data-testid="ls-start"
          onClick={start}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D5C46] text-white hover:bg-[#0A4A38]"
        >
          <Headphones className="w-3.5 h-3.5" />
          <span>{t('ls_listen')}</span>
        </button>
      ) : (
        <button
          type="button"
          data-testid="ls-stop"
          onClick={stop}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#16211E]"
        >
          <Square className="w-3.5 h-3.5" />
          <span>{t('ls_stop')}</span>
        </button>
      )}

      <label className="flex items-center gap-1.5">
        <span className="opacity-70">{t('ls_speed')}</span>
        <select
          data-testid="ls-speed"
          aria-label={t('ls_speed')}
          value={String(speed)}
          onChange={(e) => setSpeed(Number(e.target.value))}
          className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-1.5 py-0.5"
        >
          <option value="0.85">{t('ls_speed_slow')}</option>
          <option value="1">{t('ls_speed_normal')}</option>
          <option value="1.15">{t('ls_speed_fast')}</option>
          <option value="1.3">{t('ls_speed_faster')}</option>
        </select>
      </label>

      <label className="flex items-center gap-1.5">
        <span className="opacity-70">{t('ls_voice')}</span>
        <select
          data-testid="ls-voice"
          aria-label={t('ls_voice')}
          value={voice}
          onChange={(e) => onVoiceChange(e.target.value as Voice)}
          className="rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-1.5 py-0.5"
        >
          <option value="arzcs_male">{t('ls_voice_male')}</option>
          <option value="arzcs_female">{t('ls_voice_female')}</option>
        </select>
      </label>

      {preparing && (
        <span data-testid="ls-preparing" className="inline-flex items-center gap-1.5 text-[#5E6D66] dark:text-[#9DB0A8]">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {t('ls_preparing')}
        </span>
      )}
      {listening && !preparing && readyPage !== null && (
        <span data-testid="ls-playing" data-page={readyPage} className="text-[#0D5C46] dark:text-[#34D399]">
          {t('ls_playing_page', { page: String(readyPage) })}
        </span>
      )}
      {error && (
        <span data-testid="ls-error" className="text-red-700 dark:text-red-300">
          {error}
        </span>
      )}
      {!listening && !error && <span className="opacity-60">{t('ls_hint')}</span>}
    </div>
  );
}
