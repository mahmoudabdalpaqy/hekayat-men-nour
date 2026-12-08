import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import { authFetch } from '../lib/apiClient';
import type { StudioScene } from '../types/studio';

type Status = 'pending' | 'running' | 'done' | 'needs_review' | 'skipped' | 'failed';
interface Stage { status: Status; detail?: string; error?: string }
interface Project {
  id: string; title: string; mode: 'auto' | 'interactive';
  stages: Record<string, Stage>;
  progress: { settled: number; total: number; next: string | null };
}
interface BookOption { id: string; title: string }

const STAGE_ORDER = ['source', 'extract', 'summary', 'script', 'scenes', 'visuals', 'voice', 'titles', 'subtitles', 'sources', 'preview', 'export'] as const;
const CHIP: Record<Status, string> = {
  done: 'bg-[#DDF3E8] text-[#0D5C46] dark:bg-[#12362B] dark:text-[#34D399]',
  skipped: 'bg-[#EEF0EC] text-[#5E6D66] dark:bg-[#1E2E29] dark:text-[#98ABA3]',
  needs_review: 'bg-[#FFF3CD] text-[#8A5A00] dark:bg-[#3A2F10] dark:text-[#F5C451]',
  running: 'bg-[#E1ECFA] text-[#1E4F8A]',
  failed: 'bg-[#FBE0E0] text-[#9B1C1C]',
  pending: 'bg-white text-[#5E6D66] border border-[#E4E6E1] dark:bg-[#16211E] dark:border-[#243530] dark:text-[#98ABA3]',
};

/** The 12 production stages of a video, saved on the server so a project survives closing the browser. */
export function VideoPipelinePanel({ onOpenStudio }: { onOpenStudio?: (storyId?: string, mode?: 'whiteboard' | 'infographic' | 'storytelling', projectId?: string) => void }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { books, videoProjects, saveVideoProject } = useStudioData();
  const [projects, setProjects] = useState<Project[]>([]);
  const [options, setOptions] = useState<BookOption[]>([]);
  const [bookId, setBookId] = useState('');
  const [mode, setMode] = useState<'auto' | 'interactive'>('auto');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await authFetch('/api/video-pipeline');
      if (r.ok) setProjects(((await r.json()) as { projects: Project[] }).projects);
    } catch { /* offline: the list stays as it was */ }
  }, []);

  useEffect(() => { if (user) void load(); }, [user, load]);
  useEffect(() => {
    if (!user) return;
    authFetch('/api/library/starter')
      .then((r) => (r.ok ? r.json() : { books: [] }))
      .then((d: { books?: Array<{ bookId: string; title: string; ready: boolean }> }) => {
        const starter = (d.books ?? []).filter((b) => b.ready).map((b) => ({ id: b.bookId, title: b.title }));
        const mine = books.map((b) => ({ id: b.id, title: b.title }));
        const all = [...mine, ...starter];
        setOptions(all);
        setBookId((cur) => cur || all[0]?.id || '');
      })
      .catch(() => setOptions(books.map((b) => ({ id: b.id, title: b.title }))));
  }, [user, books]);

  const call = async (key: string, path: string, method: string, body?: unknown) => {
    setBusy(key); setError(null);
    try {
      const r = await authFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error || t('vp_err'));
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : t('vp_err')); } finally { setBusy(null); }
  };

  // Opens the pipeline's scenes in the studio as an ordinary video project (id vid_<pipeline id>, created once so later
  // edits in the studio are never overwritten). The studio shows the live preview and does the export.
  const openInStudio = async (p: Project) => {
    if (!user) return;
    const studioId = `vid_${p.id}`;
    setBusy(`open-${p.id}`); setError(null);
    try {
      if (!videoProjects.some((v) => v.id === studioId)) {
        const r = await authFetch(`/api/video-pipeline/${p.id}`);
        const full = (await r.json().catch(() => ({}))) as { error?: string; artifacts?: { scenes?: StudioScene[] } };
        if (!r.ok) throw new Error(full.error || t('vp_err'));
        const scenes = full.artifacts?.scenes ?? [];
        if (scenes.length === 0) throw new Error(t('vp_err'));
        await saveVideoProject({
          id: studioId, ownerId: user.uid, storyId: '', title: p.title, mode: 'whiteboard', aspectRatio: '16:9',
          durationSec: scenes.reduce((n, sc) => n + sc.durationSec, 0), quality: '480p', fontFamily: 'IBM Plex Sans Arabic', themeColor: 'whiteboard',
          voiceName: 'Charon', voiceSpeed: 1, detailLevel: 'balanced', includeAppLogo: true, channelName: 'حكايات من نور',
          includeSourcesOutro: true, includeBackgroundAudio: false, scenes, exportStatus: 'draft',
        }, true);
      }
      onOpenStudio?.(undefined, 'whiteboard', studioId);
    } catch (e) { setError(e instanceof Error ? e.message : t('vp_err')); } finally { setBusy(null); }
  };

  // Interactive editing: text and duration of each scene. The server keeps pages, citations and visuals as they are.
  const [editing, setEditing] = useState<string | null>(null);
  const [draftScenes, setDraftScenes] = useState<Array<{ sceneId: string; narrationText: string; durationSec: number; sourceCitation: string }>>([]);
  const startEdit = async (p: Project) => {
    setBusy(`edit-${p.id}`); setError(null);
    try {
      const r = await authFetch(`/api/video-pipeline/${p.id}`);
      const full = (await r.json().catch(() => ({}))) as { error?: string; artifacts?: { scenes?: StudioScene[] } };
      if (!r.ok) throw new Error(full.error || t('vp_err'));
      setDraftScenes((full.artifacts?.scenes ?? []).map((sc) => ({ sceneId: sc.sceneId, narrationText: sc.narrationText, durationSec: sc.durationSec, sourceCitation: sc.sourceCitation })));
      setEditing(p.id);
    } catch (e) { setError(e instanceof Error ? e.message : t('vp_err')); } finally { setBusy(null); }
  };
  const saveEdit = async (p: Project) => {
    await call(`save-${p.id}`, `/api/video-pipeline/${p.id}/scenes`, 'PUT', { scenes: draftScenes.map((d) => ({ sceneId: d.sceneId, narrationText: d.narrationText, durationSec: d.durationSec })) });
    setEditing(null);
  };

  const create = () => call('create', '/api/video-pipeline', 'POST', { mode, title: options.find((o) => o.id === bookId)?.title, source: { kind: 'book', bookId }, settings: { durationSec: 90, maxScenes: 24 } });
  const waiting = (p: Project) => STAGE_ORDER.find((s) => p.stages[s]?.status === 'needs_review');

  return (
    <section data-testid="vp-panel" className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 space-y-4">
      <div>
        <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('vp_title')}</h3>
        <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('vp_intro')}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="space-y-1">
          <span className="block text-xs font-medium">{t('vp_book')}</span>
          <select data-testid="vp-book" value={bookId} onChange={(e) => setBookId(e.target.value)} className="px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] max-w-[16rem]">
            {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span className="block text-xs font-medium">{t('vp_mode')}</span>
          <select data-testid="vp-mode" value={mode} onChange={(e) => setMode(e.target.value as 'auto' | 'interactive')} className="px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]">
            <option value="auto">{t('vp_mode_auto')}</option>
            <option value="interactive">{t('vp_mode_interactive')}</option>
          </select>
        </label>
        <button type="button" data-testid="vp-create" disabled={!bookId || busy !== null} onClick={create} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium disabled:opacity-50 cursor-pointer">
          {busy === 'create' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{t('vp_create')}</span>
        </button>
      </div>
      {error && <p role="alert" data-testid="vp-error" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      {projects.length === 0 ? (
        <p data-testid="vp-none" className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('vp_none')}</p>
      ) : (
        <ul className="space-y-3">
          {projects.map((p) => {
            const w = waiting(p);
            return (
              <li key={p.id} data-testid="vp-project" data-project-id={p.id} className="border border-[#E4E6E1] dark:border-[#243530] rounded-lg p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{p.title}</span>
                  <span data-testid="vp-progress" className="text-xs tabular-nums text-[#5E6D66] dark:text-[#98ABA3]">{t('vp_progress', { a: p.progress.settled, b: p.progress.total })} · {p.mode === 'auto' ? t('vp_mode_auto') : t('vp_mode_interactive')}</span>
                </div>
                <ol className="flex flex-wrap gap-1.5">
                  {STAGE_ORDER.map((s, i) => (
                    <li key={s} data-testid="vp-stage" data-stage={s} data-status={p.stages[s]?.status} title={p.stages[s]?.error || p.stages[s]?.detail || ''} className={`px-2 py-1 rounded-md text-[11px] ${CHIP[p.stages[s]?.status ?? 'pending']}`}>
                      {i + 1}. {t(`vp_s_${s}`)}
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap gap-2">
                  {w && (
                    <button type="button" data-testid="vp-approve" disabled={busy !== null} onClick={() => call(p.id, `/api/video-pipeline/${p.id}/stages/${w}/approve`, 'POST')} className="px-3 py-1.5 rounded-lg bg-[#0D5C46] text-white text-xs cursor-pointer disabled:opacity-50">{t('vp_approve', { s: t(`vp_s_${w}`) })}</button>
                  )}
                  {p.stages.scenes?.status === 'done' || p.stages.scenes?.status === 'needs_review' ? (
                    <button type="button" data-testid="vp-open-studio" disabled={busy !== null || !onOpenStudio} onClick={() => openInStudio(p)} className="px-3 py-1.5 rounded-lg border border-[#0D5C46] text-[#0D5C46] dark:text-[#34D399] text-xs cursor-pointer disabled:opacity-50">{t('vp_open_studio')}</button>
                  ) : null}
                  {p.stages.scenes?.status === 'needs_review' ? (
                    <button type="button" data-testid="vp-edit" disabled={busy !== null} onClick={() => startEdit(p)} className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer disabled:opacity-50">{t('vp_edit')}</button>
                  ) : null}
                  {p.stages.voice?.status === 'needs_review' ? (
                    <button type="button" data-testid="vp-skip-voice" disabled={busy !== null} onClick={() => call(p.id, `/api/video-pipeline/${p.id}/stages/voice/skip`, 'POST')} className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer disabled:opacity-50">{t('vp_skip_voice')}</button>
                  ) : null}
                  <button type="button" data-testid="vp-run" disabled={busy !== null} onClick={() => call(p.id, `/api/video-pipeline/${p.id}/run`, 'POST')} className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer disabled:opacity-50">{t('vp_run')}</button>
                  <button type="button" data-testid="vp-delete" disabled={busy !== null} onClick={() => call(p.id, `/api/video-pipeline/${p.id}`, 'DELETE')} className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs text-red-700 cursor-pointer disabled:opacity-50">{t('vp_delete')}</button>
                </div>
                {editing === p.id && (
                  <div data-testid="vp-editor" className="space-y-2 pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
                    <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">{t('vp_edit_hint')}</p>
                    {draftScenes.map((d, i) => (
                      <div key={d.sceneId} data-testid="vp-edit-scene" className="space-y-1">
                        <textarea
                          data-testid="vp-edit-text"
                          value={d.narrationText}
                          maxLength={2000}
                          rows={2}
                          onChange={(e) => setDraftScenes((cur) => cur.map((x, k) => (k === i ? { ...x, narrationText: e.target.value } : x)))}
                          className="w-full px-2 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-xs"
                        />
                        <div className="flex items-center gap-2 text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">
                          <span>{d.sourceCitation}</span>
                          <label className="inline-flex items-center gap-1">{t('vp_seconds')}
                            <input type="number" min={1} max={120} value={d.durationSec} onChange={(e) => setDraftScenes((cur) => cur.map((x, k) => (k === i ? { ...x, durationSec: Number(e.target.value) || 1 } : x)))} className="w-16 px-1 py-0.5 rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent" />
                          </label>
                        </div>
                      </div>
                    ))}
                    <div className="flex gap-2">
                      <button type="button" data-testid="vp-edit-save" disabled={busy !== null} onClick={() => saveEdit(p)} className="px-3 py-1.5 rounded-lg bg-[#0D5C46] text-white text-xs cursor-pointer disabled:opacity-50">{t('vp_save')}</button>
                      <button type="button" onClick={() => setEditing(null)} className="px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer">{t('vp_cancel')}</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
