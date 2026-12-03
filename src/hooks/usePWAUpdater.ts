import { useRegisterSW } from 'virtual:pwa-register/react';

export function usePWAUpdater() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      // Poll for SW updates every 30 minutes & whenever connection returns
      window.setInterval(() => {
        if (navigator.onLine) {
          void registration.update().catch(() => undefined);
        }
      }, 30 * 60 * 1000);
      window.addEventListener('online', () => {
        void registration.update().catch(() => undefined);
      });
    },
    onRegisterError(err) {
      console.warn('Service Worker registration note:', err);
    },
  });

  return {
    needRefresh,
    offlineReady,
    applyUpdate: () => updateServiceWorker(true),
    dismissRefresh: () => setNeedRefresh(false),
    dismissOfflineReady: () => setOfflineReady(false),
  };
}
