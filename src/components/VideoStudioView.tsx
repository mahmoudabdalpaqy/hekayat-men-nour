import { useI18n } from '../i18n';
import { type MessageKey } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Film,
  Loader2,
  FileText,
  Mic,
  Pause,
  Play,
  Send,
  Cpu,
  Sparkles,
  Upload,
  Volume2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import { useAiOff } from '../hooks/useAiOff';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { OWNER_INSTRUCTION_REF, reviewSetDigest, sha256OfPng } from '../lib/depictionReview';
import { authFetch, fetchAuthorizedMediaUrl } from '../lib/apiClient';
import { getDimensions, loadImageElement, renderSceneToCanvas } from '../lib/canvasRenderer';
import type { StudioScene, VideoProject } from '../types/studio';
import { useDraft } from '../hooks/useDraft';
import { DraftStatus } from './DraftStatus';
import { AuthorizedAudio, AuthorizedDownloadLink } from './AuthorizedMedia';

interface VideoStudioViewProps {
  initialStoryId: string | null;
  /** A project built elsewhere (the library, from a book) opens straight into the studio. */
  initialProjectId?: string | null;
  initialMode: 'whiteboard' | 'infographic' | 'storytelling';
  onExportedToLibrary: () => void;
  onSendToPublishing: (storyId: string, videoProjectId: string, videoUrl: string) => void;
}

const VOICE_OPTIONS: Array<{ id: string; labelKey: MessageKey }> = [
  { id: 'Charon', labelKey: 'vs_v_charon' },
  { id: 'Fenrir', labelKey: 'vs_v_fenrir' },
  { id: 'Puck', labelKey: 'vs_v_puck' },
  { id: 'Kore', labelKey: 'vs_v_kore' },
  { id: 'Zephyr', labelKey: 'vs_v_zephyr' },
];

async function loadBackdrop(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  if (src.startsWith('/media/')) {
    try {
      return await loadImageElement(await fetchAuthorizedMediaUrl(src));
    } catch {
      return null;
    }
  }
  return loadImageElement(src);
}

export function VideoStudioView({
  initialStoryId,
  initialProjectId,
  initialMode,
  onExportedToLibrary,
  onSendToPublishing,
}: VideoStudioViewProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const isOnline = useOnlineStatus();
  const { stories, videoProjects, settings, saveVideoProject, markVideoExported, logActivity } = useStudioData();

  const approvedStories = stories.filter((s) => s.reviewStatus === 'approved' || s.reviewStatus === 'verified');
  const aiOff = useAiOff();
  const [selectedStoryId, setSelectedStoryId] = useState<string>(
    initialStoryId || approvedStories[0]?.id || ''
  );

  const selectedStory = stories.find((s) => s.id === selectedStoryId);

  const [projectId, setProjectId] = useState<string | null>(null);
  const [mode, setMode] = useState<'whiteboard' | 'infographic' | 'storytelling'>(initialMode);
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1'>(
    settings?.defaultAspectRatio || '16:9'
  );
  const [durationSec, setDurationSec] = useState(180);
  const [quality, setQuality] = useState<'480p' | '720p' | '1080p'>('720p');
  const [fontFamily, setFontFamily] = useState('IBM Plex Sans Arabic');
  const [themeColor, setThemeColor] = useState(initialMode === 'whiteboard' ? 'whiteboard' : 'emerald');
  const [voiceName, setVoiceName] = useState(settings?.defaultVoice || 'Charon');
  const [voiceSpeed, setVoiceSpeed] = useState(1);
  const [detailLevel, setDetailLevel] = useState<'concise' | 'balanced' | 'detailed'>('balanced');
  const [includeAppLogo, setIncludeAppLogo] = useState(true);
  const [channelName, setChannelName] = useState(settings?.channelName || 'حكايات من نور');
  const [includeSourcesOutro, setIncludeSourcesOutro] = useState(true);
  const [burnCaptions, setBurnCaptions] = useState(true);
  const [kenBurns, setKenBurns] = useState(true);
  const [commonsIdx, setCommonsIdx] = useState<number | null>(null);
  const [commonsQuery, setCommonsQuery] = useState('');
  const [commonsBusy, setCommonsBusy] = useState(false);
  const [commonsResults, setCommonsResults] = useState<
    Array<{ title: string; thumbUrl: string; license: string; author: string; credit: string }>
  >([]);
  const [producing, setProducing] = useState(false);
  const [includeBackgroundAudio, setIncludeBackgroundAudio] = useState(false);
  const [customAudioUrl, setCustomAudioUrl] = useState<string>('');

  const [scenes, setScenes] = useState<StudioScene[]>([]);
  // 'image' draws each scene over its bundled backdrop; 'none' draws text on a plain colour, which the frame review
  // covers directly. Switchable so the owner's answer about the bundled images is a one-line change.
  const [backdropMode, setBackdropMode] = useState<'image' | 'none'>('image');
  const scenesRef = useRef<StudioScene[]>([]);
  useEffect(() => {
    scenesRef.current = scenes;
  }, [scenes]);
  const [activeSceneIdx, setActiveSceneIdx] = useState(0);
  const [generatingScenes, setGeneratingScenes] = useState(false);
  const [generatingAudioIdx, setGeneratingAudioIdx] = useState<number | 'all' | null>(null);
  const [exportingMp4, setExportingMp4] = useState(false);
  const [srtBusy, setSrtBusy] = useState(false);
  const [srtMsg, setSrtMsg] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);
  const [exportedUrl, setExportedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Frames rendered at export size, shown to the reviewer before any of them is approved.
  const [review, setReview] = useState<{ frames: Array<{ url: string; hash: string; sceneIndex: number }>; resolve: (ok: boolean) => void } | null>(null);

  // Draft = the settings and the scene TEXT. Generated audio and backdrop images are large and re-creatable, so they are not in the draft.
  const draft = useDraft({
    uid: user?.uid,
    id: `video-studio-${mode}`,
    enabled: !projectId,
    value: {
      settings: { aspectRatio, durationSec, quality, fontFamily, themeColor, voiceName, voiceSpeed, detailLevel, includeAppLogo, channelName, includeSourcesOutro, burnCaptions, kenBurns, backdropMode },
      scenes: scenes.map(({ backdropImage: _b, audioUrl: _a, ...rest }) => rest),
    },
    apply: (d) => {
      const x = d.settings;
      setAspectRatio(x.aspectRatio); setDurationSec(x.durationSec); setQuality(x.quality); setFontFamily(x.fontFamily); setThemeColor(x.themeColor);
      setVoiceName(x.voiceName); setVoiceSpeed(x.voiceSpeed); setDetailLevel(x.detailLevel); setIncludeAppLogo(x.includeAppLogo); setChannelName(x.channelName);
      setIncludeSourcesOutro(x.includeSourcesOutro); setBurnCaptions(x.burnCaptions); setKenBurns(x.kenBurns);
      if (x.backdropMode === 'none' || x.backdropMode === 'image') setBackdropMode(x.backdropMode);
      if (d.scenes.length && scenesRef.current.length === 0) setScenes(d.scenes as StudioScene[]);
    },
    isPristine: (v) => v.scenes.length === 0,
  });

  // Live Preview Playback state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [sceneProgress, setSceneProgress] = useState(1);

  useEffect(() => {
    setMode(initialMode);
    if (initialMode === 'whiteboard') setThemeColor('whiteboard');
  }, [initialMode]);

  useEffect(() => {
    if (initialStoryId) {
      setSelectedStoryId(initialStoryId);
      const existingProj = videoProjects.find((v) => v.storyId === initialStoryId && v.mode === initialMode);
      if (existingProj) {
        setProjectId(existingProj.id);
        setScenes(existingProj.scenes);
        setExportedUrl(existingProj.exportedVideoUrl || null);
      }
    }
  }, [initialStoryId, initialMode, videoProjects.length]);

  // Open a project that was built outside the studio (a book turned into scenes in the library).
  useEffect(() => {
    if (!initialProjectId) return;
    const proj = videoProjects.find((v) => v.id === initialProjectId);
    if (!proj) return;
    setProjectId(proj.id);
    setScenes(proj.scenes);
    scenesRef.current = proj.scenes;
    setMode(proj.mode);
    setAspectRatio(proj.aspectRatio);
    setDurationSec(proj.durationSec);
    setQuality(proj.quality);
    setFontFamily(proj.fontFamily);
    setThemeColor(proj.themeColor);
    setVoiceName(proj.voiceName);
    setVoiceSpeed(proj.voiceSpeed);
    setDetailLevel(proj.detailLevel);
    setIncludeAppLogo(proj.includeAppLogo);
    setChannelName(proj.channelName || 'حكايات من نور');
    setIncludeSourcesOutro(proj.includeSourcesOutro);
    setIncludeBackgroundAudio(proj.includeBackgroundAudio);
    if (proj.customAudioUrl) setCustomAudioUrl(proj.customAudioUrl);
    setExportedUrl(proj.exportedVideoUrl || null);
    setActiveSceneIdx(0);
    if (proj.storyId) setSelectedStoryId(proj.storyId);
  }, [initialProjectId, videoProjects.length]);

  // Draw active scene on preview canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dims = getDimensions(aspectRatio, '720p');
    canvas.width = dims.width;
    canvas.height = dims.height;

    const currentScene = scenes[activeSceneIdx] || {
      sceneId: 'preview_placeholder',
      order: 1,
      title: selectedStory?.title || 'حكايات من نور – استوديو الإنتاج',
      narrationText: 'اختر قصة معتمدة ثم اضغط "إنشاء المشاهد البصرية" لبدء الإخراج والمونتاج.',
      subtitleText: 'اختر قصة معتمدة ثم اضغط "إنشاء المشاهد البصرية" لبدء الإخراج والمونتاج.',
      visualPrompt: 'عمارة إسلامية هادئة خالية من تجسيد الأشخاص',
      visualMotif: 'mosque_arch' as const,
      sourceCitation: 'المكتبة الإسلامية الموثقة',
      durationSec: 10,
      backdropImage: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
    };

    let active = true;
    loadBackdrop(backdropMode === 'none' ? undefined : currentScene.backdropImage).then((img) => {
      if (!active || !canvasRef.current) return;
      renderSceneToCanvas({
        canvas: canvasRef.current,
        scene: currentScene,
        sceneIndex: scenes.length > 0 ? activeSceneIdx : 0,
        totalScenes: Math.max(1, scenes.length),
        allScenes: scenes.length > 0 ? scenes : [currentScene],
        config: {
          mode,
          aspectRatio,
          themeColor,
          fontFamily,
          includeAppLogo,
          channelName,
          includeSourcesOutro,
          title: selectedStory?.title || 'حكايات من نور',
        },
        progress: sceneProgress,
        backdropImg: img,
      });
    });

    return () => {
      active = false;
    };
  }, [
    scenes,
    activeSceneIdx,
    mode,
    aspectRatio,
    themeColor,
    fontFamily,
    includeAppLogo,
    channelName,
    includeSourcesOutro,
    sceneProgress,
    selectedStory?.title,
  ]);

  // Real-time preview timer
  useEffect(() => {
    if (!isPlaying || scenes.length === 0) return;
    const current = scenes[activeSceneIdx];
    const durMs = (current?.durationSec || 8) * 1000;
    const start = performance.now();
    let rafId = 0;

    if (current?.audioUrl && audioRef.current) {
      fetchAuthorizedMediaUrl(current.audioUrl)
        .then((signedUrl) => {
          if (!audioRef.current) return;
          audioRef.current.src = signedUrl;
          audioRef.current.playbackRate = voiceSpeed;
          void audioRef.current.play().catch(() => undefined);
        })
        .catch(() => undefined);
    }

    const tick = (now: number) => {
      const elapsed = now - start;
      const p = Math.min(1, elapsed / durMs);
      setSceneProgress(p);
      if (elapsed >= durMs) {
        if (activeSceneIdx + 1 < scenes.length) {
          setActiveSceneIdx((i) => i + 1);
          setSceneProgress(0);
        } else {
          setIsPlaying(false);
          setSceneProgress(1);
        }
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSceneIdx, scenes, voiceSpeed]);

  // Subtitle file for the current scenes: the scenes' own words, timed per scene. Free and local.
  const downloadSrt = async () => {
    if (scenes.length === 0) return;
    setSrtBusy(true);
    setSrtMsg(null);
    try {
      const res = await authFetch('/api/studio/srt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: selectedStory?.title || videoProjects.find((v) => v.id === projectId)?.title || 'subtitles',
          scenes: scenes.map((s) => ({ text: s.narrationText, durationSec: s.durationSec })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; srt?: string; fileName?: string; segments?: number };
      if (!res.ok || typeof data.srt !== 'string') throw new Error(data.error || t('vs_err_srt'));
      const blob = new Blob([data.srt], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.fileName || 'subtitles.srt';
      a.click();
      URL.revokeObjectURL(url);
      setSrtMsg(t('vs_srt_done', { n: data.segments ?? 0 }));
    } catch (err) {
      setSrtMsg(err instanceof Error ? err.message : t('vs_err_srt'));
    } finally {
      setSrtBusy(false);
    }
  };

  const handleGenerateScenes = async () => {
    if (!user || !selectedStory) {
      setError(t('vs_err_story'));
      return;
    }
    setGeneratingScenes(true);
    setError(null);

    try {
      const refsText = (selectedStory.references || [])
        .map((r) => `${r.bookTitle} (${r.author}) ج${r.volume}`)
        .join('؛ ');

      const targetProjId = projectId || `vid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const isNew = !projectId;

      const res = await authFetch('/api/studio/scenes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: targetProjId,
          storyId: selectedStory.id,
          title: selectedStory.title,
          storyText: selectedStory.revisedText || selectedStory.originalText,
          mode,
          durationSec,
          detailLevel,
          referencesText: refsText,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        scenes: StudioScene[];
        usage?: { tokensUsed: number; estimatedCostUsd: number };
      };
      if (!res.ok) throw new Error(data.error || t('vs_err_scenes'));

      let nextScenes = data.scenes || [];
      if (includeSourcesOutro && (selectedStory.references?.length || 0) > 0) {
        nextScenes = [
          ...nextScenes,
          {
            sceneId: `scene_outro_${Date.now()}`,
            order: nextScenes.length + 1,
            title: 'المصادر والمراجع المعتمدة',
            narrationText: 'تم توثيق أحداث هذه القصة من المصادر الإسلامية المعتمدة.',
            subtitleText: (selectedStory.references || [])
              .slice(0, 3)
              .map((r) => `${r.bookTitle} - ${r.author}`)
              .join(' · '),
            visualPrompt: 'صفحة المراجع والمصادر التراثية',
            visualMotif: 'manuscript_scroll',
            sourceCitation: `${selectedStory.references?.length ?? 0} مراجع موثقة`,
            durationSec: 6,
            backdropImage: '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
          },
        ];
      }

      const newProjId = targetProjId;
      setProjectId(newProjId);
      setScenes(nextScenes);
      scenesRef.current = nextScenes;
      setActiveSceneIdx(0);

      await saveVideoProject(
        {
          id: newProjId,
          ownerId: user.uid,
          storyId: selectedStory.id,
          title: selectedStory.title,
          mode,
          aspectRatio,
          durationSec,
          quality,
          fontFamily,
          themeColor,
          voiceName,
          voiceSpeed,
          detailLevel,
          includeAppLogo,
          channelName,
          includeSourcesOutro,
          includeBackgroundAudio,
          ...(customAudioUrl ? { customAudioUrl } : {}),
          scenes: nextScenes,
          exportStatus: 'draft',
        },
        isNew
      );

      await logActivity({
        action: `توليد مشاهد ${mode === 'infographic' ? 'الإنفوجرافيك' : 'الفيديو'}: ${selectedStory.title}`,
        targetType: 'video',
        targetId: newProjId,
        details: `${nextScenes.length} مشهد · مقاس ${aspectRatio}`,
        aiTokensUsed: data.usage?.tokensUsed ?? 0,
        estimatedCostUsd: data.usage?.estimatedCostUsd ?? 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_scenes2'));
    } finally {
      setGeneratingScenes(false);
    }
  };

  const handleGenerateTtsForScene = async (index: number) => {
    const scene = scenes[index];
    if (!scene || !scene.narrationText.trim()) return;
    setGeneratingAudioIdx(index);
    setError(null);

    try {
      const res = await authFetch('/api/studio/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: scene.narrationText,
          voiceName,
          voiceSpeed,
        }),
      });
      const data = (await res.json()) as { error?: string; audioUrl: string };
      if (!res.ok) throw new Error(data.error || t('vs_err_audio'));

      const updated = scenes.map((s, idx) => (idx === index ? { ...s, audioUrl: data.audioUrl } : s));
      setScenes(updated);
      if (projectId && selectedStory && user) {
        await saveVideoProject(
          {
            id: projectId,
            ownerId: user.uid,
            storyId: selectedStory.id,
            title: selectedStory.title,
            mode,
            aspectRatio,
            durationSec,
            quality,
            fontFamily,
            themeColor,
            voiceName,
            voiceSpeed,
            detailLevel,
            includeAppLogo,
            channelName,
            includeSourcesOutro,
            includeBackgroundAudio,
            scenes: updated,
            exportStatus: 'draft',
          },
          false
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_voice'));
    } finally {
      setGeneratingAudioIdx(null);
    }
  };

  const handleGenerateAllTts = async (onlyMissing = false) => {
    if (scenes.length === 0) return;
    setGeneratingAudioIdx('all');
    setError(null);
    try {
      const updated = [...scenes];
      for (let i = 0; i < updated.length; i++) {
        if (!updated[i].narrationText.trim() || (onlyMissing && updated[i].audioUrl)) continue;
        const res = await authFetch('/api/studio/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: updated[i].narrationText,
            voiceName,
            voiceSpeed,
          }),
        });
        const data = (await res.json()) as { error?: string; audioUrl?: string };
        if (res.ok && data.audioUrl) {
          updated[i] = { ...updated[i], audioUrl: data.audioUrl };
        }
      }
      setScenes(updated);
      scenesRef.current = updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_voice_all'));
    } finally {
      setGeneratingAudioIdx(null);
    }
  };

  const handleUploadCustomAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('audio', file);
    const res = await authFetch('/api/studio/upload-audio', { method: 'POST', body: fd });
    const data = (await res.json()) as { audioUrl?: string; error?: string };
    if (res.ok && data.audioUrl) {
      setCustomAudioUrl(data.audioUrl);
    } else {
      setError(data.error || t('vs_err_upload'));
    }
  };

  const handleDownloadInfographicPng = () => {
    if (!canvasRef.current) return;
    const url = canvasRef.current.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = url;
    link.download = `infographic_${Date.now()}.png`;
    link.click();
  };

  const handleProduceAll = async () => {
    setProducing(true);
    setError(null);
    try {
      if (scenesRef.current.length === 0) await handleGenerateScenes();
      if (scenesRef.current.length === 0) return;
      await handleGenerateAllTts(true);
      await handleExportMp4();
    } finally {
      setProducing(false);
    }
  };

  const searchCommonsImages = async () => {
    if (!commonsQuery.trim()) return;
    setCommonsBusy(true);
    setError(null);
    try {
      const res = await authFetch(`/api/commons/search?q=${encodeURIComponent(commonsQuery.trim())}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('vs_err_img_search'));
      setCommonsResults(data.results ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_img_search'));
    } finally {
      setCommonsBusy(false);
    }
  };

  const useCommonsImage = async (idx: number, title: string) => {
    setCommonsBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/commons/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('vs_err_img_rejected'));
      updateSceneField(idx, { backdropImage: data.imageUrl, imageCredit: data.credit });
      setCommonsIdx(null);
      setCommonsResults([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_img_use'));
    } finally {
      setCommonsBusy(false);
    }
  };

  // Local render: free tools, no cloud, no key. The capability probe runs first, so a piece that is missing is named
  // in Arabic before anything is drawn, and the button never spins on a step that cannot run.
  const handleLocalRender = async () => {
    if (scenes.length === 0) return;
    setLocalBusy(true);
    setLocalMsg(null);
    try {
      const capsRes = await authFetch('/api/studio/local-render/capabilities');
      const caps = (await capsRes.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!capsRes.ok || !caps.ok) {
        setLocalMsg(caps.message || t('vs_local_missing'));
        return;
      }
      const dims = getDimensions(aspectRatio, '720p');
      const res = await authFetch('/api/studio/local-render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId || undefined, width: dims.width, height: dims.height, fps: 24, scenes }),
      });
      const data = (await res.json().catch(() => ({}))) as { videoUrl?: string; totalDurationSec?: number; error?: string };
      if (!res.ok || !data.videoUrl) {
        setLocalMsg(data.error || t('vs_local_failed'));
        return;
      }
      setExportedUrl(data.videoUrl);
      setLocalMsg(t('vs_local_done', { seconds: Math.round(data.totalDurationSec ?? 0) }));
    } catch (err) {
      setLocalMsg(err instanceof Error ? err.message : t('vs_local_failed'));
    } finally {
      setLocalBusy(false);
    }
  };

  const handleExportMp4 = async () => {
    const scenes = scenesRef.current;
    if (scenes.length === 0 || !user) {
      setError(t('vs_err_no_scenes'));
      return;
    }
    // A project made from a book summary has no story; its own title stands in.
    const exportTitle = selectedStory?.title || videoProjects.find((v) => v.id === projectId)?.title || 'حكايات من نور';
    const exportStoryId = selectedStory?.id || '';
    setExportingMp4(true);
    setError(null);

    try {
      const dims = getDimensions(aspectRatio, quality);
      const offscreen = document.createElement('canvas');
      offscreen.width = dims.width;
      offscreen.height = dims.height;

      const renderedSlides: Array<{
        pngDataUrl: string;
        durationSec: number;
        audioUrl?: string;
        captionText?: string;
        title?: string;
        approvalToken?: string;
        hasImportedImage?: boolean;
      }> = [];
      // Every frame is rendered first, so the frames the reviewer sees are exactly the frames that get exported.
      const drawn: Array<{ pngDataUrl: string; durationSec: number; audioUrl?: string; captionText?: string; title?: string; hasImportedImage: boolean; hash: string; sceneIndex: number }> = [];
      for (let i = 0; i < scenes.length; i++) {
        const sc = scenes[i];
        const img = await loadBackdrop(backdropMode === 'none' ? undefined : sc.backdropImage);
        renderSceneToCanvas({
          canvas: offscreen,
          scene: sc,
          sceneIndex: i,
          totalScenes: scenes.length,
          allScenes: scenes,
          config: {
            mode,
            aspectRatio,
            themeColor,
            fontFamily,
            includeAppLogo,
            channelName,
            includeSourcesOutro,
            title: exportTitle,
            showSubtitleBar: !burnCaptions,
          },
          progress: 1,
          backdropImg: img,
        });
        const frameUrl = offscreen.toDataURL('image/png');
        drawn.push({
          pngDataUrl: frameUrl,
          durationSec: sc.durationSec,
          audioUrl: sc.audioUrl,
          captionText: sc.narrationText,
          title: sc.title,
          hasImportedImage: backdropMode === 'none' ? false : Boolean(sc.backdropImage),
          hash: await sha256OfPng(frameUrl),
          sceneIndex: i,
        });
      }

      // The reviewer looks at the drawn frames before anything is approved. An imported image never takes this path.
      const anyImported = drawn.some((d) => d.hasImportedImage);
      if (!anyImported && drawn.length > 0) {
        const accepted = await new Promise<boolean>((resolve) =>
          setReview({ frames: drawn.map((d) => ({ url: d.pngDataUrl, hash: d.hash, sceneIndex: d.sceneIndex })), resolve })
        );
        setReview(null);
        if (!accepted) {
          setExportingMp4(false);
          return;
        }
      }
      const reviewedHashes = drawn.map((d) => d.hash);
      // One value that stands for the whole review, sent with the export so a token from another review is refused.
      const reviewSet = await reviewSetDigest(reviewedHashes);

      // The whole review travels in one request per slice. The server's guard counts requests, not frames, so a
      // twenty-plate review used to spend the entire allowance and leave nothing for a retry; a 429 now carries
      // Retry-After and the same slice is sent again after it, which is what lets a fifty-plate book finish too.
      const APPROVAL_SLICE = 20;
      for (let start = 0; start < drawn.length; start += APPROVAL_SLICE) {
        const slice = drawn.slice(start, start + APPROVAL_SLICE);
        const payload = {
          frames: slice.map((frame) => ({
            pngDataUrl: frame.pngDataUrl,
            // A scene with an imported image carries no attestation at all: it keeps the mandatory vision check.
            ...(frame.hasImportedImage
              ? {}
              : {
                  attestation: {
                    noImportedImage: true,
                    sceneNumbers: [frame.sceneIndex + 1],
                    reviewedFrameHashes: reviewedHashes,
                    ownerInstructionRef: OWNER_INSTRUCTION_REF,
                  },
                }),
          })),
        };
        let tokens: string[] | null = null;
        for (let attempt = 0; attempt < 4 && !tokens; attempt += 1) {
          const apRes = await authFetch('/api/studio/approve-frame', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const ap = (await apRes.json().catch(() => ({}))) as {
            approvals?: Array<{ approvalToken?: string }>;
            error?: string;
            code?: string;
          };
          if (apRes.ok && Array.isArray(ap.approvals) && ap.approvals.length === slice.length) {
            const got = ap.approvals.map((a) => a.approvalToken);
            if (got.every((tok): tok is string => typeof tok === 'string' && tok.length > 0)) tokens = got;
            else break;
          } else if (apRes.status === 429) {
            // Too many approval requests this minute: wait the time the server named and send the same slice again.
            const retryAfter = Number(apRes.headers.get('Retry-After') ?? '') || 10;
            const waitSec = Math.min(65, Math.max(1, retryAfter));
            setError(t('vs_approval_waiting', { seconds: waitSec }));
            await new Promise((r) => setTimeout(r, waitSec * 1000));
          } else {
            throw new Error(ap.error || 'رُفض أحد المشاهد في فحص سياسة عدم التجسيد.');
          }
        }
        if (!tokens) throw new Error(t('vs_approval_busy'));
        const approvedTokens = tokens;
        slice.forEach((frame, k) => {
          renderedSlides.push({
            approvalToken: approvedTokens[k],
            pngDataUrl: frame.pngDataUrl,
            durationSec: frame.durationSec,
            audioUrl: frame.audioUrl,
            captionText: frame.captionText,
            title: frame.title,
            hasImportedImage: frame.hasImportedImage,
          });
        });
      }

      const activeProjId = projectId || `vid_${Date.now()}`;
      if (!projectId) {
        setProjectId(activeProjId);
        await saveVideoProject(
          {
            id: activeProjId,
            ownerId: user.uid,
            storyId: exportStoryId,
            title: exportTitle,
            mode,
            aspectRatio,
            durationSec,
            quality,
            fontFamily,
            themeColor,
            voiceName,
            voiceSpeed,
            detailLevel,
            includeAppLogo,
            channelName,
            includeSourcesOutro,
            includeBackgroundAudio,
            scenes,
            exportStatus: 'draft',
          },
          true
        );
      }

      const res = await authFetch('/api/studio/export-mp4', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: activeProjId,
          storyId: exportStoryId,
          width: dims.width,
          height: dims.height,
          scenes: renderedSlides,
          reviewSet,
          customAudioUrl: customAudioUrl || undefined,
          burnCaptions,
          reveal: mode === 'whiteboard',
          kenBurns: mode === 'storytelling' && kenBurns,
        }),
      });
      const data = (await res.json()) as { error?: string; videoUrl: string; totalDurationSec: number };
      if (!res.ok) throw new Error(data.error || t('vs_err_export'));

      setExportedUrl(data.videoUrl);
      await markVideoExported(activeProjId, data.videoUrl);
      if (activeProjId.startsWith('vid_vp_')) {
        // A project that came from the video pipeline: exporting is the owner's go-ahead on the preview, and the export is reported so the 12 stages show it.
        const pid = activeProjId.slice(4);
        try {
          await authFetch(`/api/video-pipeline/${pid}/stages/preview/approve`, { method: 'POST' });
          await authFetch(`/api/video-pipeline/${pid}/stages/export/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoUrl: data.videoUrl }) });
        } catch { /* the video is exported either way; the stage list can be refreshed later */ }
      }
      await logActivity({
        action: `تصدير فيديو MP4: ${exportTitle}`,
        targetType: 'video',
        targetId: activeProjId,
        details: `${quality} · ${aspectRatio} · ${data.totalDurationSec} ثانية`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('vs_err_export2'));
    } finally {
      setExportingMp4(false);
    }
  };

  const updateSceneField = (idx: number, patch: Partial<StudioScene>) => {
    setScenes((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const currentProject: VideoProject | undefined = videoProjects.find((v) => v.id === projectId);

  return (
    <div className="space-y-8">
      <DraftStatus draft={draft} />
      {aiOff && (
        <div role="status" data-testid="vs-ai-off" className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100 dark:border-amber-800 px-4 py-3 text-sm">
          {t('vs_ai_off')}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">
            {mode === 'infographic' ? t('vs_title_info') : t('vs_title_video')}
          </h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('vs_intro')}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#EAECE7] dark:bg-[#1B2A25] rounded-lg">
          {(
            [
              { id: 'whiteboard', label: t('mode_whiteboard') },
              { id: 'infographic', label: t('mode_infographic') },
              { id: 'storytelling', label: t('mode_story') },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setMode(m.id);
                if (m.id === 'whiteboard') setThemeColor('whiteboard');
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === m.id
                  ? 'bg-white dark:bg-[#16211E] text-[#14201B] dark:text-[#F1F5F3] shadow-xs'
                  : 'text-[#5E6D66] dark:text-[#98ABA3]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Studio Config & Preview Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Controls Panel */}
        <div className="lg:col-span-5 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-4">
          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold block">{t('vs_f_story')}</span>
            <select
              value={selectedStoryId}
              onChange={(e) => setSelectedStoryId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="">{t('vs_choose')}</option>
              {stories.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.reviewStatus === 'approved' ? t('sv_approved') : t('status_under_review')})
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_duration')}</span>
              <select
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value={30}>{t('vs_d30')}</option>
                <option value={60}>{t('vs_d60')}</option>
                <option value={180}>{t('vs_d180')}</option>
                <option value={300}>{t('vs_d300')}</option>
                <option value={600}>{t('vs_d600')}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_size')}</span>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as '16:9' | '9:16' | '1:1')}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="16:9">{t('vs_r169')}</option>
                <option value="9:16">{t('vs_r916')}</option>
                <option value="1:1">{t('vs_r11')}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_quality')}</span>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value as '480p' | '720p' | '1080p')}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="480p">{t('vs_q_480')}</option>
                <option value="720p">HD 720p</option>
                <option value="1080p">Full HD 1080p</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_colors')}</span>
              <select
                value={themeColor}
                onChange={(e) => setThemeColor(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="whiteboard">{t('vs_c_white')}</option>
                <option value="emerald">{t('vs_c_emerald')}</option>
                <option value="parchment">{t('vs_c_parchment')}</option>
                <option value="night">{t('vs_c_night')}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_voice')}</span>
              <select
                value={voiceName}
                onChange={(e) => setVoiceName(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                {VOICE_OPTIONS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {t(v.labelKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_speed')} ({voiceSpeed}x)</span>
              <input
                type="range"
                min={0.75}
                max={1.25}
                step={0.05}
                value={voiceSpeed}
                onChange={(e) => setVoiceSpeed(Number(e.target.value))}
                className="w-full accent-[#0D5C46]"
              />
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_font')}</span>
              <select
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="IBM Plex Sans Arabic">IBM Plex Sans Arabic</option>
                <option value="Amiri">{t('vs_font_amiri')}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_backdrop')}</span>
              <select
                value={backdropMode}
                data-testid="vs-backdrop-mode"
                onChange={(e) => setBackdropMode(e.target.value === 'none' ? 'none' : 'image')}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="image">{t('vs_backdrop_image')}</option>
                <option value="none">{t('vs_backdrop_none')}</option>
              </select>
              {backdropMode === 'none' && (
                <span className="block text-[11px] leading-relaxed opacity-70">{t('vs_backdrop_none_note')}</span>
              )}
            </label>

            <label className="space-y-1">
              <span className="font-medium block">{t('vs_f_detail')}</span>
              <select
                value={detailLevel}
                onChange={(e) => setDetailLevel(e.target.value as 'concise' | 'balanced' | 'detailed')}
                className="w-full px-2.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
              >
                <option value="concise">{t('vs_detail_concise')}</option>
                <option value="balanced">{t('vs_detail_balanced')}</option>
                <option value="detailed">{t('vs_detail_detailed')}</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium block">{t('vs_f_channel')}</span>
            <input
              type="text"
              value={channelName}
              onChange={(e) => setChannelName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18]"
            />
          </label>

          <div className="space-y-2 text-xs pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={includeAppLogo} onChange={(e) => setIncludeAppLogo(e.target.checked)} />
              <span>{t('vs_logo')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSourcesOutro}
                onChange={(e) => setIncludeSourcesOutro(e.target.checked)}
              />
              <span>{t('vs_refs_slide')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={burnCaptions} onChange={(e) => setBurnCaptions(e.target.checked)} />
              <span>{t('vs_burn')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={kenBurns} onChange={(e) => setKenBurns(e.target.checked)} />
              <span>{t('vs_kenburns')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeBackgroundAudio}
                onChange={(e) => setIncludeBackgroundAudio(e.target.checked)}
              />
              <span>{t('vs_sfx')}</span>
            </label>
          </div>

          <div className="pt-2 border-t border-[#E4E6E1] dark:border-[#243530] space-y-2">
            <label className="block text-xs font-medium">{t('vs_ext_audio')}</label>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs cursor-pointer hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29]">
                <Upload className="w-3.5 h-3.5" />
                <span>{customAudioUrl ? t('vs_audio_attached') : t('vs_pick_audio')}</span>
                <input type="file" accept="audio/*" onChange={handleUploadCustomAudio} className="hidden" />
              </label>
              {customAudioUrl && (
                <button
                  type="button"
                  onClick={() => setCustomAudioUrl('')}
                  className="text-xs text-red-600 hover:underline cursor-pointer"
                >
                  {t('remove')}
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={aiOff || generatingScenes || !selectedStory || !isOnline}
            onClick={handleGenerateScenes}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium disabled:opacity-60 cursor-pointer"
          >
            {generatingScenes ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span>
              {!isOnline
                ? t('vs_scenes_online')
                : generatingScenes
                ? t('vs_splitting')
                : t('vs_make_scenes')}
            </span>
          </button>
        </div>

        {/* Live Preview Canvas & Export */}
        <div className="lg:col-span-7 bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('vs_preview')}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={scenes.length === 0}
                onClick={() => {
                  if (isPlaying) {
                    setIsPlaying(false);
                    audioRef.current?.pause();
                  } else {
                    setSceneProgress(0);
                    setIsPlaying(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium disabled:opacity-40 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? t('vs_stop_preview') : t('vs_play_preview')}</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadInfographicPng}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('vs_dl_png')}</span>
              </button>

              <button
                type="button"
                disabled={producing || exportingMp4 || generatingScenes || !selectedStory || !isOnline}
                onClick={() => void handleProduceAll()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#B48327] hover:bg-[#946a1f] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {producing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
                <span>{producing ? t('vs_producing') : t('vs_produce_all')}</span>
              </button>

              {review && (
                <div
                  role="dialog"
                  aria-modal="true"
                  data-testid="vs-frame-review"
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
                >
                  <div className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl bg-white p-5 text-right shadow-xl dark:bg-neutral-900">
                    <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                      مراجعة اللوحات قبل التصدير
                    </h3>
                    <p className="mt-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                      المشاهد التي يرسمها البرنامج بنفسه (نص وأشكال، بدون أي صورة مستوردة) تُراجع هنا لوحة لوحة قبل
                      التصدير، والتأكيد بتوقيعك أنت كمستخدم التطبيق. قاعدة أن المراجعة تكفي بدل الفحص المدفوع جاءت من
                      رسالة صاحب التطبيق، ويُسجَّل معها اسمك وأرقام المشاهد ووقتها. أي مشهد فيه صورة مستوردة لا يمر من
                      هنا ويظل محتاجاً فحص الرؤية.
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {review.frames.map((f) => (
                        <figure key={f.hash} className="rounded-lg border border-neutral-200 p-1 dark:border-neutral-700">
                          <img src={f.url} alt={`المشهد ${f.sceneIndex + 1}`} className="w-full rounded" />
                          <figcaption className="mt-1 text-center text-[11px] text-neutral-500">
                            المشهد {f.sceneIndex + 1}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                    <div className="mt-4 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => review.resolve(false)}
                        className="rounded-lg border border-neutral-300 px-4 py-1.5 text-xs font-medium text-neutral-700 cursor-pointer dark:border-neutral-600 dark:text-neutral-200"
                      >
                        إلغاء التصدير
                      </button>
                      <button
                        type="button"
                        data-testid="vs-frame-review-confirm"
                        onClick={() => review.resolve(true)}
                        className="rounded-lg bg-[#0D5C46] px-4 py-1.5 text-xs font-medium text-white cursor-pointer hover:bg-[#094736]"
                      >
                        راجعت كل اللوحات: نص وأشكال فقط، بدون صور مستوردة
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <button
                type="button"
                data-testid="vs-export-mp4"
                disabled={exportingMp4 || scenes.length === 0 || !isOnline}
                onClick={handleExportMp4}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {exportingMp4 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
                <span>{!isOnline ? t('needs_connection') : exportingMp4 ? t('vs_exporting') : t('vs_export')}</span>
              </button>

              <button
                type="button"
                data-testid="vs-local-render"
                disabled={localBusy || scenes.length === 0 || !isOnline}
                onClick={() => void handleLocalRender()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg border border-[#0D5C46] text-[#0D5C46] dark:text-[#34D399] dark:border-[#34D399] text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {localBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
                <span>{t('vs_local_render')}</span>
              </button>

              <button
                type="button"
                data-testid="vs-download-srt"
                disabled={srtBusy || scenes.length === 0}
                onClick={() => void downloadSrt()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] disabled:opacity-50 cursor-pointer"
              >
                {srtBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                <span>{t('vs_download_srt')}</span>
              </button>
            </div>
            {srtMsg && (
              <p data-testid="vs-srt-msg" className="mt-2 text-xs opacity-80">{srtMsg}</p>
            )}
            {scenes.length > 0 && (
              <p data-testid="vs-export-hint" className="mt-2 text-xs opacity-70">{t('vs_export_first_hint')}</p>
            )}
            {localMsg && (
              <p data-testid="vs-local-msg" className="mt-2 text-xs leading-relaxed opacity-90">{localMsg}</p>
            )}
          </div>

          <div className="bg-[#14201B] rounded-xl p-3 flex items-center justify-center overflow-hidden">
            <canvas
              ref={canvasRef}
              className={`rounded-lg shadow-sm ${
                aspectRatio === '9:16' ? 'max-h-[460px] w-auto' : 'w-full max-h-[420px] object-contain'
              }`}
            />
            <audio ref={audioRef} className="hidden" />
          </div>

          {exportedUrl && (
            <div data-testid="vs-export-done" className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <p className="font-bold text-[#0D5C46] dark:text-[#34D399]">{t('vs_export_ok')}</p>
                <p className="text-[#4F5E57] dark:text-[#A3B4AD]">{t('vs_saved_auto')}</p>
              </div>
              <div className="flex items-center gap-2">
                <AuthorizedDownloadLink
                  href={exportedUrl}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D5C46] text-white text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('vs_download')}</span>
                </AuthorizedDownloadLink>
                {selectedStory && currentProject && (
                  <button
                    type="button"
                    onClick={() => onSendToPublishing(selectedStory.id, currentProject.id, exportedUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#0D5C46]/40 text-[#0D5C46] dark:text-[#34D399] text-xs font-medium cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{t('vs_schedule')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onExportedToLibrary}
                  className="text-xs font-medium text-[#14201B] dark:text-[#F1F5F3] hover:underline cursor-pointer"
                >
                  {t('vs_open_lib')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scene-by-Scene Editor & TTS Generator */}
      {scenes.length > 0 && (
        <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
            <div>
              <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">
                {t('vs_edit_title',{n: scenes.length})}
              </h3>
              <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
                {t('vs_edit_hint')}
              </p>
            </div>
            <button
              type="button"
              disabled={aiOff || generatingAudioIdx !== null || !isOnline}
              onClick={() => void handleGenerateAllTts()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium disabled:opacity-60 cursor-pointer"
            >
              {generatingAudioIdx === 'all' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span>
                {!isOnline
                  ? t('needs_online')
                  : generatingAudioIdx === 'all'
                  ? t('vs_gen_voices')
                  : t('vs_gen_all')}
              </span>
            </button>
          </div>

          <div data-testid="vs-scene-list" className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {scenes.map((scene, idx) => (
              <div
                key={scene.sceneId}
                data-testid="vs-scene"
                onClick={() => setActiveSceneIdx(idx)}
                className={`p-4 rounded-xl border space-y-3 transition-colors cursor-pointer ${
                  activeSceneIdx === idx
                    ? 'border-[#0D5C46] bg-[#0D5C46]/5 dark:bg-[#0D5C46]/15'
                    : 'border-[#E4E6E1] dark:border-[#243530]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono tabular-nums text-[#8C651D] dark:text-[#E5C88B]">
                    {t('vs_scene_n',{n: idx + 1, s: scene.durationSec})}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={generatingAudioIdx !== null || !isOnline}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleGenerateTtsForScene(idx);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] text-[11px] font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] disabled:opacity-50 cursor-pointer"
                    >
                      {generatingAudioIdx === idx ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Mic className="w-3 h-3" />
                      )}
                      <span>{scene.audioUrl ? t('vs_regen') : t('vs_gen')}</span>
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  value={scene.title}
                  onChange={(e) => updateSceneField(idx, { title: e.target.value })}
                  className="w-full px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#111B18] text-xs font-bold"
                />

                <textarea
                  rows={2}
                  value={scene.narrationText}
                  onChange={(e) =>
                    updateSceneField(idx, {
                      narrationText: e.target.value,
                      subtitleText: e.target.value,
                    })
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#111B18] text-xs"
                  placeholder={t('vs_ph_narr')}
                />

                {/* "Where is this from?" - the page this scene's sentence was copied from. */}
                {scene.sourceCitation ? (
                  <p data-testid="vs-scene-citation" className="text-[11px] text-[#8C651D] dark:text-[#E5C88B]">
                    {t('vs_scene_source')}: {scene.sourceCitation}
                  </p>
                ) : null}

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <select aria-label={t('vs_f_motif')}
                    value={scene.visualMotif}
                    onChange={(e) =>
                      updateSceneField(idx, { visualMotif: e.target.value as StudioScene['visualMotif'] })
                    }
                    className="px-2 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#111B18]"
                  >
                    <option value="mosque_arch">{t('vs_s_arch')}</option>
                    <option value="manuscript_scroll">{t('vs_s_manuscript')}</option>
                    <option value="justice_scale">{t('vs_s_scale')}</option>
                    <option value="caravan_map">{t('vs_s_map')}</option>
                    <option value="desert_horizon">{t('vs_s_desert')}</option>
                    <option value="crescent_lantern">{t('vs_s_lantern')}</option>
                    <option value="palm_courtyard">{t('vs_s_palm')}</option>
                    <option value="timeline_milestone">{t('vs_s_milestone')}</option>
                  </select>

                  <input
                    type="number"
                    min={4}
                    max={60}
                    value={scene.durationSec}
                    onChange={(e) =>
                      updateSceneField(idx, { durationSec: Math.max(4, Number(e.target.value) || 8) })
                    }
                    className="px-2 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#111B18] tabular-nums"
                  />
                </div>

                <div className="text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      const opening = commonsIdx !== idx;
                      setCommonsIdx(opening ? idx : null);
                      setCommonsResults([]);
                      // Start from the scene's own Arabic title: specific Arabic terms return the old
                      // engravings and photographs that generic English queries miss.
                      setCommonsQuery(opening ? (scene.title || '').trim() : '');
                    }}
                    className="font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                  >
                    {scene.imageCredit ? t('vs_change_img') : t('vs_commons_img')}
                  </button>
                  {scene.imageCredit && <p className="mt-1 opacity-70">{scene.imageCredit}</p>}
                  {commonsIdx === idx && (
                    <div className="mt-2 space-y-2 rounded-lg border border-[#E4E6E1] p-2 dark:border-[#243530]">
                      <p className="opacity-70">
                        {t('vs_commons_note')}
                      </p>
                      <div className="flex gap-2">
                        <input
                          value={commonsQuery}
                          onChange={(e) => setCommonsQuery(e.target.value)}
                          placeholder={t('vs_commons_ph')}
                          className="flex-1 rounded border border-[#E4E6E1] bg-transparent px-2 py-1 dark:border-[#243530]"
                        />
                        <button
                          type="button"
                          disabled={commonsBusy}
                          onClick={() => void searchCommonsImages()}
                          className="rounded bg-[#0D5C46] px-3 py-1 text-white disabled:opacity-50 cursor-pointer"
                        >
                          {commonsBusy ? '...' : t('search')}
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {commonsResults.map((r) => (
                          <div key={r.title} className="space-y-1">
                            <img src={r.thumbUrl} alt="" className="h-20 w-full rounded object-cover" loading="lazy" />
                            <p className="truncate opacity-70" title={r.credit}>
                              {r.license}
                            </p>
                            <button
                              type="button"
                              disabled={commonsBusy}
                              onClick={() => void useCommonsImage(idx, r.title)}
                              className="font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer disabled:opacity-50"
                            >
                              {t('vs_approve_use')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {scene.audioUrl && (
                  <AuthorizedAudio src={scene.audioUrl} className="w-full h-8" />
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
