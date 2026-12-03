import { useI18n } from '../../i18n';
import { CheckCircle2, Download, RefreshCw, Share, Smartphone, Wifi, WifiOff, X } from 'lucide-react';
import type { usePWAInstall } from '../../hooks/usePWAInstall';

type InstallState = ReturnType<typeof usePWAInstall>;

interface PWAInstallButtonProps {
  install: InstallState;
  compact?: boolean;
}

export function PWAInstallButton({ install, compact = false }: PWAInstallButtonProps) {
  const { t } = useI18n();
  if (install.isInstalled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void install.triggerInstall()}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-[#0D5C46]/35 bg-[#0D5C46]/8 hover:bg-[#0D5C46]/15 text-[#0D5C46] dark:text-[#34D399] font-medium transition-colors whitespace-nowrap cursor-pointer ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`}
        title={t('pwa_install_title')}
        aria-label={t('pwa_install')}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={compact ? 'hidden min-[420px]:inline' : ''}>{t('pwa_install')}</span>
      </button>

      {install.showInstructionsModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-5 h-5 text-[#0D5C46] dark:text-[#34D399]" />
                <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('pwa_install_h')}</h3>
              </div>
              <button
                type="button"
                onClick={() => install.setShowInstructionsModal(false)}
                className="p-1 text-[#5E6D66] hover:text-[#14201B] dark:hover:text-white cursor-pointer"
                aria-label={t('close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {install.isIOS ? (
              <div className="space-y-3 text-xs leading-relaxed text-[#35443E] dark:text-[#CBD5D0]">
                <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">{t('pwa_ios')}</p>
                <ol className="list-decimal ps-5 space-y-2">
                  <li>{t('pwa_ios_1')}</li>
                  <li>{t('pwa_ios_2')}</li>
                  <li>{t('pwa_ios_3')}</li>
                </ol>
              </div>
            ) : (
              <div className="space-y-3 text-xs leading-relaxed text-[#35443E] dark:text-[#CBD5D0]">
                <p className="font-semibold text-[#14201B] dark:text-[#F1F5F3]">
                  {t('pwa_desktop')}
                </p>
                <ol className="list-decimal ps-5 space-y-2">
                  <li>{t('pwa_desk_1')}</li>
                  <li>{t('pwa_desk_2')}</li>
                </ol>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
              <button
                type="button"
                onClick={install.dismissInstallPrompt}
                className="px-4 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium cursor-pointer"
              >
                {t('pwa_got_it')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

interface PWAConnectivityBannerProps {
  isOnline: boolean;
  needRefresh: boolean;
  offlineReady: boolean;
  onApplyUpdate: () => void;
  onDismissRefresh: () => void;
  onDismissOfflineReady: () => void;
}

export function PWAConnectivityAndUpdateBar({
  isOnline,
  needRefresh,
  offlineReady,
  onApplyUpdate,
  onDismissRefresh,
  onDismissOfflineReady,
}: PWAConnectivityBannerProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 mb-4 empty:hidden">
      {!isOnline && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2.5 text-amber-900 dark:text-amber-200">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>
              {t('pwa_offline_msg')}
            </span>
          </div>
        </div>
      )}

      {needRefresh && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 text-[#0D5C46] dark:text-[#34D399] font-medium">
            <RefreshCw className="w-4 h-4 shrink-0" />
            <span>{t('pwa_update')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onApplyUpdate}
              className="px-3 py-1.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white font-medium cursor-pointer"
            >
              {t('pwa_update_now')}
            </button>
            <button
              type="button"
              onClick={onDismissRefresh}
              className="p-1 text-[#5E6D66] hover:text-[#14201B] dark:hover:text-white cursor-pointer"
              aria-label={t('pwa_snooze')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {offlineReady && isOnline && !needRefresh && (
        <div className="px-4 py-2.5 rounded-xl bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] flex items-center justify-between gap-3 text-xs text-[#4F5E57] dark:text-[#A3B4AD]">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
            <span>{t('pwa_offline_ready')}</span>
          </span>
          <button
            type="button"
            onClick={onDismissOfflineReady}
            className="p-1 text-[#5E6D66] hover:text-[#14201B] dark:hover:text-white cursor-pointer"
            aria-label={t('pwa_close_alert')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export function ConnectivityChip({ isOnline }: { isOnline: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border whitespace-nowrap ${
        isOnline
          ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-[#0D5C46] dark:text-[#34D399]'
          : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
      }`}
      title={isOnline ? t('pwa_connected') : t('pwa_disconnected')}
    >
      {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
      <span>{isOnline ? t('online') : t('offline')}</span>
    </span>
  );
}
