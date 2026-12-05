import { useI18n } from '../i18n';
import { Download, Film, Plus, Send } from 'lucide-react';
import { useStudioData } from '../contexts/StudioDataContext';
import { AuthorizedDownloadLink, AuthorizedVideo } from './AuthorizedMedia';
import { VideoPipelinePanel } from './VideoPipelinePanel';

interface VideoLibraryViewProps {
  onOpenStudio: (storyId?: string, mode?: 'whiteboard' | 'infographic' | 'storytelling', projectId?: string) => void;
  onSendToPublishing: (storyId: string, videoProjectId: string, videoUrl?: string) => void;
}

export function VideoLibraryView({ onOpenStudio, onSendToPublishing }: VideoLibraryViewProps) {
  const { t } = useI18n();
  const { videoProjects } = useStudioData();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('nav_video_library')}</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('vl_intro')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenStudio(undefined, 'whiteboard')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{t('vl_new')}</span>
        </button>
      </div>

      <VideoPipelinePanel onOpenStudio={onOpenStudio} />

      {videoProjects.length === 0 ? (
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl py-16 px-6 text-center space-y-3">
          <Film className="w-10 h-10 mx-auto text-[#5E6D66] opacity-40" />
          <p className="text-sm font-medium text-[#14201B] dark:text-[#F1F5F3]">{t('vl_none')}</p>
          <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">
            {t('vl_none_hint')}
          </p>
          <button
            type="button"
            onClick={() => onOpenStudio(undefined, 'whiteboard')}
            className="px-4 py-2 rounded-lg bg-[#0D5C46] text-white text-xs font-medium cursor-pointer"
          >
            {t('vl_open_studio')}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {videoProjects.map((proj) => (
            <div
              key={proj.id}
              className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden flex flex-col justify-between"
            >
              <div className="bg-[#14201B] aspect-video flex items-center justify-center">
                {proj.exportedVideoUrl ? (
                  <AuthorizedVideo src={proj.exportedVideoUrl} className="w-full h-full object-contain" />
                ) : (
                  <div className="text-center p-4 text-xs text-white/70 space-y-2">
                    <Film className="w-8 h-8 mx-auto opacity-50" />
                    <p>{t('vl_draft')}</p>
                  </div>
                )}
              </div>

              <div className="p-4 space-y-3">
                <div>
                  <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3] truncate">{proj.title}</h3>
                  <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3] mt-0.5">
                    {proj.mode === 'whiteboard'
                      ? t('mode_whiteboard')
                      : proj.mode === 'infographic'
                      ? t('mode_infographic')
                      : t('mode_story')}{' '}
                    · {proj.aspectRatio} · {proj.quality} ·{' '}
                    <span className="tabular-nums">{t('vl_scenes',{n: proj.scenes.length})}</span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
                  {proj.exportedVideoUrl ? (
                    <AuthorizedDownloadLink
                      href={proj.exportedVideoUrl}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{t('vl_download')}</span>
                    </AuthorizedDownloadLink>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenStudio(proj.storyId, proj.mode, proj.id)}
                      className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
                    >
                      {t('vl_continue')}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onSendToPublishing(proj.storyId, proj.id, proj.exportedVideoUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{t('vl_prepare')}</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
