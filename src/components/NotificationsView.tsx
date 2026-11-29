import { useI18n } from '../i18n';
import { useEffect, useState } from 'react';
import { Bell, BellRing, Check, Clock, Film, Info, ShieldAlert } from 'lucide-react';
import { useStudioData } from '../contexts/StudioDataContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { ActiveNavSection } from '../types/studio';

interface NotificationsViewProps {
  onNavigate: (section: ActiveNavSection) => void;
}

export function NotificationsView({ onNavigate }: NotificationsViewProps) {
  const { t } = useI18n();
  const { stories, videoProjects, posts, notifications, settings, markNotificationRead, saveUserSettings } =
    useStudioData();
  const isOnline = useOnlineStatus();

  const [permState, setPermState] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const [swRegistered, setSwRegistered] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration('/')
        .then((reg) => {
          setSwRegistered(Boolean(reg));
        })
        .catch(() => setSwRegistered(false));
    }
  }, []);

  const unreviewedStories = stories.filter((s) => s.reviewStatus !== 'approved');
  const unexportedVideos = videoProjects.filter((v) => v.exportStatus !== 'exported');
  const scheduledPosts = posts.filter((p) => p.publishStatus === 'scheduled');

  const enablePushNotifications = async () => {
    setStatusMessage(null);
    if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) {
      setPermState('unsupported');
      setStatusMessage(t('nt_unsupported'));
      return;
    }

    const permission = await Notification.requestPermission();
    setPermState(permission);

    if (permission === 'granted') {
      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.ready.catch(() => undefined));
      if (reg) {
        setSwRegistered(true);
        if (isOnline) {
          await saveUserSettings({ browserNotificationsEnabled: true, fcmConfigured: true });
        }
        await reg.showNotification(t('nt_enabled_title'), {
          body: t('nt_enabled_body'),
          dir: 'rtl',
          lang: 'ar',
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
        });
        setStatusMessage(t('nt_test_ok'));
      } else {
        setStatusMessage(t('nt_need_https'));
      }
    } else if (permission === 'denied') {
      setStatusMessage(t('nt_denied'));
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('nt_title')}</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('nt_intro')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void enablePushNotifications()}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium cursor-pointer"
        >
          <BellRing className="w-4 h-4" />
          <span>
            {permState === 'granted'
              ? swRegistered
                ? t('nt_on_test')
                : t('nt_refresh')
              : t('nt_enable')}
          </span>
        </button>
      </div>

      {statusMessage && (
        <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530] text-xs text-[#14201B] dark:text-[#F1F5F3]">
          {statusMessage}
        </div>
      )}

      {/* Honest Platform & Browser Notification Limitations */}
      <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 flex items-start gap-3 text-xs text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">
        <Info className="w-4 h-4 text-[#8C651D] dark:text-[#E5C88B] shrink-0 mt-0.5" />
        <div>
          <p className="font-bold text-[#14201B] dark:text-[#F1F5F3] mb-0.5">
            {t('nt_tech_title')}
          </p>
          <p>
            {t('nt_tech_body')}
          </p>
        </div>
      </div>

      {/* Reminder Rules Summary */}
      <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="space-y-1">
          <p className="font-bold text-sm text-[#14201B] dark:text-[#F1F5F3]">{t('nt_schedule')}</p>
          <p className="text-[#4F5E57] dark:text-[#A3B4AD]">
            {t('nt_freq')}:{' '}
            {settings?.reminderFrequency === 'daily'
              ? t('daily')
              : settings?.reminderFrequency === 'three_times_weekly'
              ? t('nt_3week')
              : t('nt_custom_days')}{' '}
            · {t('nt_times')}: {(settings?.reminderTimes || ['10:00', '20:00']).join(', ')} · {t('nt_target')}:{' '}
            <span className="tabular-nums font-semibold">{settings?.weeklyPostTarget ?? 3}</span> {t('nt_posts_unit')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] hover:underline cursor-pointer"
        >
          {t('nt_edit')}
        </button>
      </div>

      {/* Live Operational Alerts */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('verify')}
          className="text-start bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-2 cursor-pointer hover:border-[#0D5C46]/50"
        >
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 text-xs font-semibold">
            <ShieldAlert className="w-4 h-4" />
            <span>{t('nt_stories')}</span>
          </div>
          <p className="text-2xl font-bold font-mono tabular-nums">{unreviewedStories.length}</p>
          <p className="text-xs text-[#5E6D66]">{t('nt_stories_hint')}</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('video-studio')}
          className="text-start bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-2 cursor-pointer hover:border-[#0D5C46]/50"
        >
          <div className="flex items-center gap-2 text-[#0D5C46] dark:text-[#34D399] text-xs font-semibold">
            <Film className="w-4 h-4" />
            <span>{t('nt_videos')}</span>
          </div>
          <p className="text-2xl font-bold font-mono tabular-nums">{unexportedVideos.length}</p>
          <p className="text-xs text-[#5E6D66]">{t('nt_videos_hint')}</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('publishing')}
          className="text-start bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-2 cursor-pointer hover:border-[#0D5C46]/50"
        >
          <div className="flex items-center gap-2 text-[#8C651D] dark:text-[#E5C88B] text-xs font-semibold">
            <Clock className="w-4 h-4" />
            <span>{t('dash_stat_posts')}</span>
          </div>
          <p className="text-2xl font-bold font-mono tabular-nums">{scheduledPosts.length}</p>
          <p className="text-xs text-[#5E6D66]">{t('nt_posts_hint')}</p>
        </button>
      </div>

      {/* Notifications Log */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E4E6E1] dark:border-[#243530] flex items-center justify-between">
          <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('nt_log')}</h3>
          <span className="text-xs font-mono tabular-nums text-[#5E6D66]">{notifications.length}</span>
        </div>

        {notifications.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#5E6D66] space-y-2">
            <Bell className="w-7 h-7 mx-auto opacity-40" />
            <p>{t('nt_none')}</p>
          </div>
        ) : (
          <div className="divide-y divide-[#E4E6E1] dark:divide-[#243530]">
            {notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex items-start justify-between gap-4 ${
                  n.read ? 'opacity-65' : 'bg-[#FCFBF8] dark:bg-[#121C19]'
                }`}
              >
                <div className="space-y-1 text-xs">
                  <p className="font-bold text-sm text-[#14201B] dark:text-[#F1F5F3]">{n.title}</p>
                  <p className="text-[#4F5E57] dark:text-[#A3B4AD]">{n.body}</p>
                  {n.dueAt && <p className="font-mono tabular-nums text-[#5E6D66]">{t('nt_due')}: {n.dueAt}</p>}
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => markNotificationRead(n.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E4E6E1] dark:border-[#243530] text-xs hover:bg-[#F3F4F1] dark:hover:bg-[#1E2E29] shrink-0 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('nt_read')}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
