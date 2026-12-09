import { useEffect, useState } from 'react';
import { createDebouncedNetworkMonitor, NETWORK_OFFLINE_DEBOUNCE_MS } from '../services/presence';
import { detectIsIOSPlatform } from '../utils/pwaHelpers';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    setIsIOS(
      detectIsIOSPlatform(window.navigator.userAgent, window.navigator.maxTouchPoints ?? 0)
    );

    const onBeforeInstall = (e: Event) => {
      // Keep browser's native PWA install prompt available in the address bar
      // while still exposing the event if a caller wants to invoke install().
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(true);

  useEffect(() => {
    const monitor = createDebouncedNetworkMonitor({
      initialOnline: true,
      debounceMs: NETWORK_OFFLINE_DEBOUNCE_MS,
      checkNavigatorOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
      onChange: (online) => setIsOnline(online),
    });

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      monitor.handleOfflineSignal();
    }

    const onOnline = () => monitor.handleOnlineSignal();
    const onOffline = () => monitor.handleOfflineSignal();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      monitor.dispose();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
