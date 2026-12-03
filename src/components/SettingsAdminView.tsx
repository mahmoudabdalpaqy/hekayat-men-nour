import { useI18n } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  HardDrive,
  Save,
  Shield,
  Smartphone,
  Users,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useStudioData } from '../contexts/StudioDataContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { authFetch } from '../lib/apiClient';
import { PWAInstallButton } from './pwa/PWAStatusControls';
import { AccountDataPanel } from './AccountDataPanel';
import type { ActiveNavSection } from '../types/studio';

interface StorageStats {
  booksBytes: number;
  audioBytes: number;
  videosBytes: number;
  imagesBytes?: number;
  exportsBytes?: number;
  indexBytes: number;
  totalBytes: number;
  indexedBooksCount: number;
  indexedChunksCount: number;
}

const WEEK_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsAdminView({ onNavigate }: { onNavigate?: (sec: ActiveNavSection) => void }) {
  const { t } = useI18n();
  const { isAdmin, profile, tenantQuota, tenantUsage } = useAuth();
  const isOnline = useOnlineStatus();
  const pwaInstall = usePWAInstall();
  const {
    settings,
    saveUserSettings,
    adminTenants,
    adminAlerts,
    activityLogs,
    logActivity,
  } = useStudioData();

  const [channelName, setChannelName] = useState(settings?.channelName || 'حكايات من نور');
  const [defaultVoice, setDefaultVoice] = useState(settings?.defaultVoice || 'Charon');
  const [defaultAspectRatio, setDefaultAspectRatio] = useState<'16:9' | '9:16' | '1:1'>(
    settings?.defaultAspectRatio || '16:9'
  );
  const [reminderFrequency, setReminderFrequency] = useState<'daily' | 'three_times_weekly' | 'custom_days'>(
    settings?.reminderFrequency || 'daily'
  );
  const [reminderTime1, setReminderTime1] = useState(settings?.reminderTimes?.[0] || '10:00');
  const [reminderTime2, setReminderTime2] = useState(settings?.reminderTimes?.[1] || '20:00');
  const [reminderDays, setReminderDays] = useState<string[]>(
    settings?.reminderDays || ['الجمعة', 'الاثنين', 'الخميس']
  );
  const [weeklyPostTarget, setWeeklyPostTarget] = useState(settings?.weeklyPostTarget ?? 3);
  const [savedNotice, setSavedNotice] = useState(false);

  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);

  useEffect(() => {
    if (settings) {
      setChannelName(settings.channelName || 'حكايات من نور');
      setDefaultVoice(settings.defaultVoice || 'Charon');
      setDefaultAspectRatio(settings.defaultAspectRatio || '16:9');
      setReminderFrequency(settings.reminderFrequency || 'daily');
      setReminderTime1(settings.reminderTimes?.[0] || '10:00');
      setReminderTime2(settings.reminderTimes?.[1] || '20:00');
      setReminderDays(settings.reminderDays || ['الجمعة', 'الاثنين', 'الخميس']);
      setWeeklyPostTarget(settings.weeklyPostTarget ?? 3);
    }
  }, [settings]);

  useEffect(() => {
    authFetch('/api/storage/stats')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: StorageStats | null) => {
        if (d) setStorageStats(d);
      })
      .catch(() => undefined);
  }, []);

  const toggleDay = (day: string) => {
    setReminderDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveUserSettings({
      channelName: channelName.trim(),
      defaultVoice,
      defaultAspectRatio,
      reminderFrequency,
      reminderTimes: [reminderTime1, reminderTime2].filter(Boolean),
      reminderDays,
      weeklyPostTarget,
    });
    await logActivity({
      action: 'تحديث إعدادات الاستوديو وجدول التذكيرات',
      targetType: 'settings',
      details: `${reminderFrequency} · هدف أسبوعي ${weeklyPostTarget}`,
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  const totalTokens = activityLogs.reduce((sum, l) => sum + (l.aiTokensUsed || 0), 0);
  const totalEstimatedCost = activityLogs.reduce((sum, l) => sum + (l.estimatedCostUsd || 0), 0);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('st_title')}</h2>
        <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD]">
          {t('st_intro')}
        </p>
      </div>

      {/* PWA Installation & Security Status */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399]" />
            <h3 className="text-sm font-bold text-[#14201B] dark:text-[#F1F5F3]">
              {t('st_pwa')}
            </h3>
          </div>
          <p className="text-xs text-[#4F5E57] dark:text-[#A3B4AD]">
            {pwaInstall.isInstalled
              ? t('st_installed')
              : t('st_installable')}{' '}
            · {t('st_connection')}{' '}
            <strong>{isOnline ? t('online') : t('offline')}</strong> · {t('st_cache_note')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pwaInstall.isInstalled ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs font-medium text-[#0D5C46] dark:text-[#34D399]">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{t('st_app_installed')}</span>
            </span>
          ) : (
            <PWAInstallButton install={pwaInstall} />
          )}
        </div>
      </section>

      {/* Personal Workspace Quota Meter */}
      <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
          <div>
            <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">
              {t('st_quota')} ({profile?.planTier === 'future' ? t('st_plan_future') : t('st_plan_free')})
            </h3>
            <p className="text-xs text-[#5E6D66]">{t('st_limits')}</p>
          </div>
          <span className="text-xs font-mono px-2.5 py-1 rounded-md bg-[#0D5C46]/10 text-[#0D5C46] dark:text-[#34D399]">
            {profile?.accountStatus === 'suspended' ? t('st_disabled') : t('st_active')}
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530]">
            <p className="text-[#5E6D66] mb-1">{t('st_books')}</p>
            <p className="font-mono font-bold tabular-nums">
              {tenantUsage.booksCount} / {tenantQuota.maxBooks}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530]">
            <p className="text-[#5E6D66] mb-1">{t('st_storage')}</p>
            <p className="font-mono font-bold tabular-nums">
              {formatMb(storageStats?.totalBytes ?? tenantUsage.storageBytes)} / {formatMb(tenantQuota.maxStorageBytes)}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530]">
            <p className="text-[#5E6D66] mb-1">{t('st_stories')}</p>
            <p className="font-mono font-bold tabular-nums">
              {tenantUsage.storiesCount} / {tenantQuota.maxStories}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530]">
            <p className="text-[#5E6D66] mb-1">{t('st_projects')}</p>
            <p className="font-mono font-bold tabular-nums">
              {tenantUsage.videoProjectsCount} / {tenantQuota.maxVideoProjects}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#F8F8F6] dark:bg-[#111B18] border border-[#E4E6E1] dark:border-[#243530]">
            <p className="text-[#5E6D66] mb-1">{t('st_exports')}</p>
            <p className="font-mono font-bold tabular-nums">
              {tenantUsage.exportsCount} / {tenantQuota.maxExports}
            </p>
          </div>
        </div>
      </section>

      {/* Studio & Reminder Settings */}
      <form
        onSubmit={handleSave}
        className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between border-b border-[#E4E6E1] dark:border-[#243530] pb-3">
          <h3 className="text-lg font-bold text-[#14201B] dark:text-[#F1F5F3]">{t('st_studio')}</h3>
          <span className="text-xs text-[#5E6D66]">
            {t('st_role')}:{' '}
            {profile?.role === 'admin' ? t('role_admin') : profile?.role === 'reviewer' ? t('role_reviewer') : t('role_creator')}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_channel')}</span>
            <input
              type="text"
              value={channelName}
              onChange={(e) => setChannelName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            />
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_voice')}</span>
            <select
              value={defaultVoice}
              onChange={(e) => setDefaultVoice(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="Charon">{t('st_v_charon')}</option>
              <option value="Fenrir">{t('st_v_fenrir')}</option>
              <option value="Puck">{t('st_v_puck')}</option>
              <option value="Kore">{t('st_v_kore')}</option>
              <option value="Zephyr">{t('st_v_zephyr')}</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_ratio')}</span>
            <select
              value={defaultAspectRatio}
              onChange={(e) => setDefaultAspectRatio(e.target.value as '16:9' | '9:16' | '1:1')}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="16:9">{t('st_r169')}</option>
              <option value="9:16">{t('st_r916')}</option>
              <option value="1:1">{t('st_r11')}</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs pt-2 border-t border-[#E4E6E1] dark:border-[#243530]">
          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_freq')}</span>
            <select
              value={reminderFrequency}
              onChange={(e) => setReminderFrequency(e.target.value as 'daily' | 'three_times_weekly' | 'custom_days')}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm"
            >
              <option value="daily">{t('daily')}</option>
              <option value="three_times_weekly">{t('nt_3week')}</option>
              <option value="custom_days">{t('st_custom')}</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_t1')}</span>
            <input
              type="time"
              value={reminderTime1}
              onChange={(e) => setReminderTime1(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm tabular-nums"
            />
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_t2')}</span>
            <input
              type="time"
              value={reminderTime2}
              onChange={(e) => setReminderTime2(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm tabular-nums"
            />
          </label>

          <label className="space-y-1.5">
            <span className="font-medium block">{t('st_target')}</span>
            <input
              type="number"
              min={1}
              max={30}
              value={weeklyPostTarget}
              onChange={(e) => setWeeklyPostTarget(Math.max(1, Number(e.target.value) || 3))}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] bg-[#F8F8F6] dark:bg-[#111B18] text-sm tabular-nums"
            />
          </label>
        </div>

        <div className="space-y-2 text-xs">
          <span className="font-medium block">{t('st_days')}</span>
          <div className="flex flex-wrap gap-2">
            {WEEK_DAYS.map((day) => {
              const active = reminderDays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => toggleDay(day)}
                  className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                    active
                      ? 'bg-[#0D5C46] text-white border-[#0D5C46]'
                      : 'border-[#E4E6E1] dark:border-[#243530] text-[#4F5E57]'
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          {savedNotice ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-[#0D5C46] dark:text-[#34D399] font-medium">
              <CheckCircle2 className="w-4 h-4" />
              {t('st_saved')}
            </span>
          ) : (
            <span />
          )}
          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-sm font-medium cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{t('st_save')}</span>
          </button>
        </div>
      </form>

      {/* Personal Storage & AI Telemetry */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-[#5E6D66] flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#0D5C46]" />
            <span>{t('st_ai_use')}</span>
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums">
            {totalTokens.toLocaleString('en-US')} <span className="text-xs font-normal">{t('dash_tokens_unit')}</span>
          </p>
          <p className="text-xs text-[#5E6D66] font-mono tabular-nums">
            {t('st_cost')}: ${totalEstimatedCost.toFixed(4)}
          </p>
        </div>

        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-[#5E6D66] flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-[#0D5C46]" />
            <span>{t('st_storage_title')}</span>
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums">
            {storageStats ? formatMb(storageStats.totalBytes) : '—'}
          </p>
          <p className="text-xs text-[#5E6D66] font-mono tabular-nums">
            {t('st_books')}: {storageStats ? formatMb(storageStats.booksBytes) : '—'} · {t('st_video')}:{' '}
            {storageStats ? formatMb(storageStats.videosBytes) : '—'}
          </p>
        </div>

        <div className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-[#5E6D66] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-[#0D5C46]" />
            <span>{t('st_index')}</span>
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums">
            {storageStats?.indexedChunksCount ?? 0} <span className="text-xs font-normal">{t('st_chunks')}</span>
          </p>
          <p className="text-xs text-[#5E6D66] font-mono tabular-nums">
            {storageStats?.indexedBooksCount ?? 0} {t('st_books_private')}
          </p>
        </div>
      </section>

      {/* Dedicated Admin Console Entry Card (Admins Only) */}
      {isAdmin && onNavigate && (
        <section className="bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-[#14201B] dark:text-[#F1F5F3]">
              {t('st_admin_title')}
            </h3>
            <p className="text-xs text-[#5E6D66]">
              {t('st_admin_desc',{c: adminTenants.length, a: adminAlerts.length})}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => onNavigate('admin-customers')}
              className="px-3.5 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25] cursor-pointer"
            >
              {t('nav_admin_customers')}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin-dashboard')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white font-medium cursor-pointer"
            >
              <span>{t('st_open_admin')}</span>
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      )}
      <AccountDataPanel />
    </div>
  );
}
