import { useCallback, useEffect, useState } from 'react';
import {
  getBrowserNotificationPermission,
  getSavedNotificationsEnabled,
  initNativeNotificationLifecycle,
  isBrowserNotificationSupported,
  NOTIFICATIONS_CHANGED_EVENT,
  refreshBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  saveNotificationsEnabled,
  type BrowserNotificationPermission,
} from '../utils/notifications';

export function useNotificationControl() {
  const supported = isBrowserNotificationSupported();
  const [permission, setPermission] = useState<BrowserNotificationPermission>(() =>
    getBrowserNotificationPermission()
  );
  const [enabled, setEnabled] = useState<boolean>(() => getSavedNotificationsEnabled());

  useEffect(() => {
    if (!supported || typeof window === 'undefined') return;
    try {
      initNativeNotificationLifecycle();
    } catch {
      // Ignore native bridge initialization errors
    }
    void refreshBrowserNotificationPermission()
      .then((nextPerm) => {
        setPermission(nextPerm);
      })
      .catch(() => {});
    const sync = () => {
      setPermission(getBrowserNotificationPermission());
      setEnabled(getSavedNotificationsEnabled());
    };
    const onFocus = () => {
      sync();
      void refreshBrowserNotificationPermission()
        .then((nextPerm) => {
          setPermission(nextPerm);
        })
        .catch(() => {});
    };
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, sync);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, sync);
      window.removeEventListener('focus', onFocus);
    };
  }, [supported]);

  const toggleNotifications = useCallback(async () => {
    if (!supported) return;
    const currentPerm = await refreshBrowserNotificationPermission();
    setPermission(currentPerm);

    if (currentPerm === 'denied') {
      return;
    }

    if (currentPerm === 'default') {
      const nextPerm = await requestBrowserNotificationPermission();
      setPermission(nextPerm);
      if (nextPerm === 'granted') {
        saveNotificationsEnabled(true);
        setEnabled(true);
      }
      return;
    }

    const nextEnabled = !getSavedNotificationsEnabled();
    saveNotificationsEnabled(nextEnabled);
    setEnabled(nextEnabled);
  }, [supported]);

  const isActive = supported && permission === 'granted' && enabled;

  return {
    supported,
    permission,
    enabled,
    isActive,
    toggleNotifications,
  };
}
