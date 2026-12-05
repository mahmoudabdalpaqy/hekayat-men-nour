import { lazy, Suspense, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  CalendarClock,
  Film,
  History,
  Home,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Settings,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Users,
  Video,
  X,
} from 'lucide-react';
const AdminAlertsView = lazy(() => import('./components/admin/AdminAlertsView').then((m) => ({ default: m.AdminAlertsView })));
const AdminAuditLogView = lazy(() => import('./components/admin/AdminAuditLogView').then((m) => ({ default: m.AdminAuditLogView })));
const AdminContentView = lazy(() => import('./components/admin/AdminContentView').then((m) => ({ default: m.AdminContentView })));
const AdminCustomersView = lazy(() => import('./components/admin/AdminCustomersView').then((m) => ({ default: m.AdminCustomersView })));
const AdminDashboardView = lazy(() => import('./components/admin/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView })));
const AdminQuotasView = lazy(() => import('./components/admin/AdminQuotasView').then((m) => ({ default: m.AdminQuotasView })));
import { DashboardView } from './components/DashboardView';
const QuranView = lazy(() => import('./components/QuranView').then((m) => ({ default: m.QuranView })));
const LibraryView = lazy(() => import('./components/LibraryView').then((m) => ({ default: m.LibraryView })));
import { LoginGate } from './components/LoginGate';
const NotificationsView = lazy(() => import('./components/NotificationsView').then((m) => ({ default: m.NotificationsView })));
const PublishingView = lazy(() => import('./components/PublishingView').then((m) => ({ default: m.PublishingView })));
const SettingsAdminView = lazy(() => import('./components/SettingsAdminView').then((m) => ({ default: m.SettingsAdminView })));
import { SourcePageModal } from './components/SourcePageModal';
const StoryGeneratorView = lazy(() => import('./components/StoryGeneratorView').then((m) => ({ default: m.StoryGeneratorView })));
const StoryVerificationView = lazy(() => import('./components/StoryVerificationView').then((m) => ({ default: m.StoryVerificationView })));
const VideoLibraryView = lazy(() => import('./components/VideoLibraryView').then((m) => ({ default: m.VideoLibraryView })));
const VideoStudioView = lazy(() => import('./components/VideoStudioView').then((m) => ({ default: m.VideoStudioView })));
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { StudioDataProvider, useStudioData } from './contexts/StudioDataContext';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { usePWAInstall } from './hooks/usePWAInstall';
import { usePWAUpdater } from './hooks/usePWAUpdater';
import {
  ConnectivityChip,
  PWAConnectivityAndUpdateBar,
  PWAInstallButton,
} from './components/pwa/PWAStatusControls';
import type { ActiveNavSection } from './types/studio';
import { I18nProvider, useI18n, type MessageKey } from './i18n';

const NAV_ITEMS: Array<{ id: ActiveNavSection; labelKey: MessageKey; icon: typeof Home }> = [
  { id: 'dashboard', labelKey: 'nav_dashboard', icon: Home },
  { id: 'library', labelKey: 'nav_library', icon: BookOpen },
  { id: 'quran', labelKey: 'nav_quran', icon: BookOpen },
  { id: 'verify', labelKey: 'nav_verify', icon: ShieldCheck },
  { id: 'generate', labelKey: 'nav_generate', icon: Sparkles },
  { id: 'video-studio', labelKey: 'nav_video_studio', icon: Film },
  { id: 'infographic', labelKey: 'nav_infographic', icon: LayoutGrid },
  { id: 'video-library', labelKey: 'nav_video_library', icon: Video },
  { id: 'publishing', labelKey: 'nav_publishing', icon: CalendarClock },
  { id: 'notifications', labelKey: 'nav_notifications', icon: Bell },
  { id: 'settings', labelKey: 'nav_settings', icon: Settings },
];

const ADMIN_NAV_ITEMS: Array<{ id: ActiveNavSection; labelKey: MessageKey; icon: typeof Home }> = [
  { id: 'admin-dashboard', labelKey: 'nav_admin_dashboard', icon: BarChart3 },
  { id: 'admin-customers', labelKey: 'nav_admin_customers', icon: Users },
  { id: 'admin-quotas', labelKey: 'nav_admin_quotas', icon: Sliders },
  { id: 'admin-audit', labelKey: 'nav_admin_audit', icon: History },
  { id: 'admin-alerts', labelKey: 'nav_admin_alerts', icon: AlertTriangle },
  { id: 'admin-content', labelKey: 'nav_admin_content', icon: Layers },
];

function StudioWorkspace() {
  const { user, profile, isAdmin, loading, accountSuspended, logout } = useAuth();
  const { t, dir, lang, setLang } = useI18n();
  const { notifications, adminAlerts } = useStudioData();

  const [activeSection, setActiveSection] = useState<ActiveNavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // While the side drawer is open the page behind it must not scroll.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const prevBody = document.body.style.overflow;
    const prevHtml = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prevBody; document.documentElement.style.overflow = prevHtml; };
  }, [mobileMenuOpen]);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('hekayat-theme-dark') === '1';
    } catch {
      return false;
    }
  });

  const isOnline = useOnlineStatus();
  const pwaInstall = usePWAInstall();
  const pwaUpdater = usePWAUpdater();

  // Cross-module handoff states
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(null);
  const [studioStoryId, setStudioStoryId] = useState<string | null>(null);
  // A video project built in the library (from a book) opens in the studio by id, without going through a story.
  const [studioProjectId, setStudioProjectId] = useState<string | null>(null);
  const [studioMode, setStudioMode] = useState<'whiteboard' | 'infographic' | 'storytelling'>('whiteboard');
  const [publishPrefill, setPublishPrefill] = useState<{
    storyId: string | null;
    videoProjectId?: string | null;
    videoUrl?: string | null;
  }>({ storyId: null });
  const [inspectCustomerUid, setInspectCustomerUid] = useState<string | null>(null);

  // Original Book Page Modal
  const [sourceModal, setSourceModal] = useState<{ bookId: string | null; pageNum: number }>({
    bookId: null,
    pageNum: 1,
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      window.localStorage.setItem('hekayat-theme-dark', darkMode ? '1' : '0');
    } catch {
      // ignore
    }
  }, [darkMode]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F8F6] dark:bg-[#0F1715] text-sm text-[#5E6D66]">
        {t('loading')}
      </div>
    );
  }

  if (!user) {
    return <LoginGate />;
  }

  if (accountSuspended) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F8F6] dark:bg-[#0F1715] p-6" dir={dir}>
        <div className="max-w-md w-full bg-white dark:bg-[#16211E] border border-red-200 dark:border-red-900 rounded-2xl p-8 text-center space-y-4">
          <h2 className="text-xl font-bold text-red-700 dark:text-red-300">{t('suspended_title')}</h2>
          <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">
            {t('suspended_body')}
          </p>
          <button
            type="button"
            onClick={logout}
            className="w-full py-2.5 px-4 rounded-xl bg-[#0D5C46] text-white text-sm font-medium cursor-pointer"
          >
            {t('logout')}
          </button>
        </div>
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const activeNavLabel =
    t(
      (NAV_ITEMS.find((n) => n.id === activeSection) ??
        (isAdmin ? ADMIN_NAV_ITEMS.find((n) => n.id === activeSection) : undefined) ??
        NAV_ITEMS[0]).labelKey
    );

  const navigateTo = (sec: ActiveNavSection) => {
    if (sec.startsWith('admin-') && !isAdmin) return;
    setActiveSection(sec);
    if (sec === 'infographic') setStudioMode('infographic');
    else if (sec === 'video-studio' && studioMode === 'infographic') setStudioMode('whiteboard');
    setMobileMenuOpen(false);
  };

  const openCustomerProfileFromAdmin = (uid: string) => {
    if (!isAdmin) return;
    setInspectCustomerUid(uid);
    navigateTo('admin-customers');
  };

  return (
    <div className="min-h-screen bg-[#F8F8F6] dark:bg-[#0F1715] text-[#14201B] dark:text-[#F1F5F3] flex" dir={dir}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-lg focus:bg-[#0D5C46] focus:text-white focus:text-sm"
      >
        {t('skip_to_content')}
      </a>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-[270px] shrink-0 flex-col justify-between border-e border-[#E4E6E1] dark:border-[#243530] bg-white dark:bg-[#141E1B]">
        <div>
          <div className="px-6 py-5 border-b border-[#E4E6E1] dark:border-[#243530]">
            <h1 className="text-xl font-bold text-[#0D5C46] dark:text-[#34D399] font-display whitespace-nowrap">
              {t('appName')}
            </h1>
            <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3] mt-0.5">Hekayat Men Nour</p>
          </div>

          <nav className="p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0D5C46] text-white'
                      : 'text-[#35443E] dark:text-[#CBD5D0] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate whitespace-nowrap">{t(item.labelKey)}</span>
                  </span>
                  {item.id === 'notifications' && unreadCount > 0 && (
                    <span className="font-mono tabular-nums text-[11px] font-bold">
                      {unreadCount}
                    </span>
                  )}
                </button>
              );
            })}

            {isAdmin && (
              <div className="pt-3 mt-3 border-t border-[#E4E6E1] dark:border-[#243530] space-y-1">
                <p className="px-3.5 py-1 text-[11px] font-bold text-[#5E6D66] dark:text-[#98ABA3]">
                  {t('admin_area')}
                </p>
                {ADMIN_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateTo(item.id)}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#0D5C46] text-white'
                          : 'text-[#35443E] dark:text-[#CBD5D0] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate whitespace-nowrap">{t(item.labelKey)}</span>
                      </span>
                      {item.id === 'admin-alerts' && adminAlerts.length > 0 && (
                        <span className="font-mono tabular-nums text-[11px] font-bold text-amber-600 dark:text-amber-400">
                          {adminAlerts.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </nav>
        </div>

        <div className="p-4 border-t border-[#E4E6E1] dark:border-[#243530] space-y-3">
          <div className="flex items-center gap-3">
            {profile?.photoURL ? (
              <img
                src={profile.photoURL}
                alt={profile.displayName}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-full object-cover border border-[#E4E6E1]"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-[#0D5C46]/15 text-[#0D5C46] flex items-center justify-center text-sm font-bold">
                {(profile?.displayName || 'م')[0]}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold truncate">{profile?.displayName || user.displayName}</p>
              <p className="text-[11px] text-[#5E6D66] dark:text-[#98ABA3]">
                {profile?.role === 'admin' ? t('role_admin') : profile?.role === 'reviewer' ? t('role_reviewer') : t('role_creator')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs font-medium text-[#5E6D66] hover:text-red-600 hover:border-red-200 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t('logout')}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-[#141E1B] h-full flex flex-col justify-between p-4 z-50 overflow-y-auto">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-[#E4E6E1] dark:border-[#243530]">
                <span className="text-lg font-bold text-[#0D5C46] dark:text-[#34D399] font-display">
                  {t('appName')}
                </span>
                <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1.5">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="mt-4 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateTo(item.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium ${
                        active
                          ? 'bg-[#0D5C46] text-white'
                          : 'text-[#35443E] dark:text-[#CBD5D0] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{t(item.labelKey)}</span>
                    </button>
                  );
                })}
                {isAdmin && (
                  <div className="pt-3 mt-3 border-t border-[#E4E6E1] dark:border-[#243530] space-y-1">
                    <p className="px-3 py-1 text-[11px] font-bold text-[#5E6D66] dark:text-[#98ABA3]">
                      {t('admin_area')}
                    </p>
                    {ADMIN_NAV_ITEMS.map((item) => {
                      const Icon = item.icon;
                      const active = activeSection === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigateTo(item.id)}
                          className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs font-medium ${
                            active
                              ? 'bg-[#0D5C46] text-white'
                              : 'text-[#35443E] dark:text-[#CBD5D0] hover:bg-[#F3F4F1] dark:hover:bg-[#1B2A25]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5">
                            <Icon className="w-4 h-4 shrink-0" />
                            <span>{t(item.labelKey)}</span>
                          </span>
                          {item.id === 'admin-alerts' && adminAlerts.length > 0 && (
                            <span className="font-mono tabular-nums text-[11px] font-bold">
                              {adminAlerts.length}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </nav>
            </div>
            <button
              type="button"
              onClick={logout}
              className="mt-6 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('logout')}</span>
            </button>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 3-Zone Top Bar */}
        <header className="sticky top-0 z-20 bg-white/95 dark:bg-[#141E1B]/95 backdrop-blur-xs border-b border-[#E4E6E1] dark:border-[#243530] px-4 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden shrink-0 p-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530]"
              aria-label={t('menu')}
            >
              <Menu className="w-4 h-4" />
            </button>
            <span className="hidden min-[480px]:inline text-sm font-bold truncate whitespace-nowrap">{activeNavLabel}</span>
          </div>

          <div className="hidden md:flex items-center gap-6 text-xs text-[#5E6D66] dark:text-[#98ABA3]">
            <button
              type="button"
              onClick={() => navigateTo('library')}
              className="hover:text-[#14201B] dark:hover:text-white whitespace-nowrap cursor-pointer"
            >
              {t('top_library')}
            </button>
            <button
              type="button"
              onClick={() => navigateTo('verify')}
              className="hover:text-[#14201B] dark:hover:text-white whitespace-nowrap cursor-pointer"
            >
              {t('top_review')}
            </button>
            <button
              type="button"
              onClick={() => navigateTo('video-studio')}
              className="hover:text-[#14201B] dark:hover:text-white whitespace-nowrap cursor-pointer"
            >
              {t('top_studio')}
            </button>
            <button
              type="button"
              onClick={() => navigateTo('publishing')}
              className="hover:text-[#14201B] dark:hover:text-white whitespace-nowrap cursor-pointer"
            >
              {t('top_publish')}
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ConnectivityChip isOnline={isOnline} />

            <PWAInstallButton install={pwaInstall} compact />

            <button
              type="button"
              onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
              lang={lang === 'ar' ? 'en' : 'ar'}
              className="px-3 py-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-xs text-[#5E6D66] hover:text-[#14201B] dark:hover:text-white cursor-pointer"
            >
              {t('switch_language')}
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 rounded-lg border border-[#E4E6E1] dark:border-[#243530] text-[#5E6D66] hover:text-[#14201B] dark:hover:text-white cursor-pointer"
              aria-label={t('toggle_theme')}
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => navigateTo('generate')}
              className="px-4 py-2 rounded-lg bg-[#0D5C46] hover:bg-[#094736] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              قصة جديدة
            </button>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 outline-none p-4 lg:p-8 max-w-[1320px] w-full mx-auto">
          <PWAConnectivityAndUpdateBar
            isOnline={isOnline}
            needRefresh={pwaUpdater.needRefresh}
            offlineReady={pwaUpdater.offlineReady}
            onApplyUpdate={() => void pwaUpdater.applyUpdate()}
            onDismissRefresh={pwaUpdater.dismissRefresh}
            onDismissOfflineReady={pwaUpdater.dismissOfflineReady}
          />
          <Suspense fallback={<div className="py-16 text-center text-sm text-[#5E6D66]" role="status">{t('loading_short')}</div>}>
          {activeSection === 'dashboard' && <DashboardView onNavigate={navigateTo} />}

          {activeSection === 'quran' && <QuranView />}

          {activeSection === 'library' && (
            <LibraryView
              onOpenPage={(bookId, pageNum) => setSourceModal({ bookId, pageNum })}
              onOpenVideoProject={(projectId) => {
                setStudioProjectId(projectId);
                setActiveSection('video-studio');
              }}
            />
          )}

          {activeSection === 'verify' && (
            <StoryVerificationView
              selectedStoryId={selectedStoryId}
              onSelectStory={setSelectedStoryId}
              onOpenPage={(bookId, pageNum) => setSourceModal({ bookId, pageNum })}
              onSendToStudio={(storyId, mode) => {
                setStudioStoryId(storyId);
                setStudioMode(mode);
                setActiveSection(mode === 'infographic' ? 'infographic' : 'video-studio');
              }}
              onSendToPublishing={(storyId) => {
                setPublishPrefill({ storyId });
                setActiveSection('publishing');
              }}
            />
          )}

          {activeSection === 'generate' && (
            <StoryGeneratorView
              onOpenPage={(bookId, pageNum) => setSourceModal({ bookId, pageNum })}
              onSavedToVerify={(storyId) => {
                setSelectedStoryId(storyId);
                setActiveSection('verify');
              }}
            />
          )}

          {(activeSection === 'video-studio' || activeSection === 'infographic') && (
            <VideoStudioView
              initialStoryId={studioStoryId}
              initialProjectId={studioProjectId}
              initialMode={activeSection === 'infographic' ? 'infographic' : studioMode}
              onExportedToLibrary={() => setActiveSection('video-library')}
              onSendToPublishing={(storyId, videoProjectId, videoUrl) => {
                setPublishPrefill({ storyId, videoProjectId, videoUrl });
                setActiveSection('publishing');
              }}
            />
          )}

          {activeSection === 'video-library' && (
            <VideoLibraryView
              onOpenStudio={(storyId, mode, projectId) => {
                // Continuing a saved project reopens that project with its own saved scenes, not a fresh run from the story.
                setStudioProjectId(projectId ?? null);
                if (storyId && !projectId) setStudioStoryId(storyId);
                if (mode) setStudioMode(mode);
                setActiveSection('video-studio');
              }}
              onSendToPublishing={(storyId, videoProjectId, videoUrl) => {
                setPublishPrefill({ storyId, videoProjectId, videoUrl });
                setActiveSection('publishing');
              }}
            />
          )}

          {activeSection === 'publishing' && (
            <PublishingView
              prefillStoryId={publishPrefill.storyId}
              prefillVideoProjectId={publishPrefill.videoProjectId}
              prefillVideoUrl={publishPrefill.videoUrl}
            />
          )}

          {activeSection === 'notifications' && <NotificationsView onNavigate={navigateTo} />}

          {activeSection === 'settings' && <SettingsAdminView onNavigate={navigateTo} />}

          {activeSection.startsWith('admin-') && !isAdmin && (
            <div className="bg-white dark:bg-[#16211E] border border-red-200 dark:border-red-900 rounded-xl p-8 text-center space-y-3">
              <h3 className="text-lg font-bold text-red-700 dark:text-red-300">{t('admin_denied_title')}</h3>
              <p className="text-xs text-[#5E6D66]">
                {t('admin_denied_body')}
              </p>
              <button
                type="button"
                onClick={() => navigateTo('dashboard')}
                className="px-4 py-2 rounded-lg bg-[#0D5C46] text-white text-xs font-medium cursor-pointer"
              >
                {t('back_home')}
              </button>
            </div>
          )}

          {isAdmin && activeSection === 'admin-dashboard' && (
            <AdminDashboardView onNavigate={navigateTo} onSelectCustomerUid={openCustomerProfileFromAdmin} />
          )}

          {isAdmin && activeSection === 'admin-customers' && (
            <AdminCustomersView
              initialInspectUid={inspectCustomerUid}
              onClearInitialInspect={() => setInspectCustomerUid(null)}
            />
          )}

          {isAdmin && activeSection === 'admin-quotas' && <AdminQuotasView />}

          {isAdmin && activeSection === 'admin-audit' && <AdminAuditLogView />}

          {isAdmin && activeSection === 'admin-alerts' && (
            <AdminAlertsView onInspectCustomer={openCustomerProfileFromAdmin} onNavigate={navigateTo} />
          )}

          {isAdmin && activeSection === 'admin-content' && <AdminContentView />}
          </Suspense>
        </main>
      </div>

      <SourcePageModal
        bookId={sourceModal.bookId}
        initialPage={sourceModal.pageNum}
        onClose={() => setSourceModal({ bookId: null, pageNum: 1 })}
      />
    </div>
  );
}

export default function App() {
  return (
    <I18nProvider>
    <AuthProvider>
      <StudioDataProvider>
        <StudioWorkspace />
      </StudioDataProvider>
    </AuthProvider>
    </I18nProvider>
  );
}
