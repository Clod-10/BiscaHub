import { truncateChatReplyPreview } from './liveChat';

export const NOTIFICATIONS_STORAGE_KEY = 'biscahub_notifications_enabled_v1';
export const NATIVE_NOTIF_PERM_CACHE_KEY = 'biscahub_native_notif_perm_v1';
export const NOTIFICATIONS_FIRST_PROMPT_KEY = 'biscahub_notifications_first_prompt_v1';
export const NOTIFICATIONS_CHANGED_EVENT = 'biscahub-notifications-changed';
export const NATIVE_NOTIFICATION_CHANNEL_ID = 'biscahub-turns';

export type BrowserNotificationPermission = NotificationPermission | 'unsupported';

export interface LocalNotificationPayload {
  title: string;
  body: string;
  tag: string;
  eventKey?: string;
}

export interface CapacitorLocalNotificationsPlugin {
  checkPermissions?: () => Promise<{ display?: string }>;
  requestPermissions?: () => Promise<{ display?: string }>;
  createChannel?: (channel: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    visibility?: number;
    vibration?: boolean;
  }) => Promise<void>;
  schedule?: (options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      channelId?: string;
      smallIcon?: string;
      largeIcon?: string;
      iconColor?: string;
      autoCancel?: boolean;
    }>;
  }) => Promise<unknown>;
}

export interface NativeBackgroundRoomAlertPayload {
  enabled: boolean;
  apiBase: string;
  roomCode: string;
  uid: string;
  token: string;
  status: 'LOBBY' | 'PLAYING';
  phase: string;
  isMyTurn: boolean;
}

export interface CapacitorBiscaNotificationPlugin {
  showNotification?: (options: {
    id: number;
    title: string;
    body: string;
    eventKey?: string;
  }) => Promise<{ shown?: boolean }>;
  checkNotificationPermission?: () => Promise<{ display?: string }>;
  setBackgroundRoomAlert?: (
    options: NativeBackgroundRoomAlertPayload
  ) => Promise<{ active?: boolean }>;
  clearBackgroundRoomAlert?: () => Promise<{ active?: boolean }>;
  getPushToken?: () => Promise<{ token?: string; fcmReady?: boolean }>;
  addListener?: (
    event: 'fcmToken',
    cb: (data: { token?: string }) => void
  ) => Promise<{ remove?: () => Promise<void> }>;
}

export interface NotificationCapableWindow {
  Notification?: typeof Notification;
  localStorage?: Storage;
  dispatchEvent?: (event: Event) => boolean;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => void;
  focus?: () => void;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      LocalNotifications?: CapacitorLocalNotificationsPlugin;
      BiscaUpdater?: CapacitorBiscaNotificationPlugin;
      App?: {
        addListener?: (
          event: 'appStateChange',
          cb: (state: { isActive: boolean }) => void
        ) => Promise<{ remove?: () => Promise<void> }>;
      };
    };
  };
}

let nativeChannelCreated = false;
let nativeLifecycleHooked = false;
let nativeAppBackgrounded = false;
const recentNotificationTimestamps = new Map<string, number>();
const recentNotificationEventKeysByText = new Map<string, string>();
const recentNotificationEventTimestamps = new Map<string, number>();

const TEXT_DEDUP_WINDOW_MS = 10_000;
const EVENT_DEDUP_WINDOW_MS = 60_000;

export function normalizeNotificationDedupText(raw: string): string {
  return raw
    .replace(/[\u2018\u2019`]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function getDefaultWin(): NotificationCapableWindow | undefined {
  return typeof window !== 'undefined'
    ? (window as unknown as NotificationCapableWindow)
    : undefined;
}

export function getCapacitorLocalNotificationsPlugin(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): CapacitorLocalNotificationsPlugin | undefined {
  try {
    if (!win?.Capacitor?.isNativePlatform?.()) {
      return undefined;
    }
    const plugin = win.Capacitor.Plugins?.LocalNotifications;
    return plugin && typeof plugin.schedule === 'function' ? plugin : undefined;
  } catch {
    return undefined;
  }
}

function mapCapacitorDisplayPermission(display: unknown): BrowserNotificationPermission {
  if (display === 'granted') return 'granted';
  if (display === 'denied') return 'denied';
  return 'default';
}

function readCachedNativePermission(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): BrowserNotificationPermission {
  try {
    const raw = win?.localStorage?.getItem(NATIVE_NOTIF_PERM_CACHE_KEY);
    if (raw === 'granted' || raw === 'denied' || raw === 'default') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'default';
}

function writeCachedNativePermission(
  perm: BrowserNotificationPermission,
  win: NotificationCapableWindow | undefined = getDefaultWin()
): void {
  try {
    const prev = readCachedNativePermission(win);
    if (perm === 'granted' || perm === 'denied' || perm === 'default') {
      win?.localStorage?.setItem(NATIVE_NOTIF_PERM_CACHE_KEY, perm);
    }
    if (prev !== perm && typeof Event !== 'undefined') {
      win?.dispatchEvent?.(new Event(NOTIFICATIONS_CHANGED_EVENT));
    }
  } catch {
    // Ignore storage errors
  }
}

export function isBrowserNotificationSupported(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): boolean {
  if (getCapacitorLocalNotificationsPlugin(win) || getNativeBiscaNotificationPlugin(win)) {
    return true;
  }
  return Boolean(win && 'Notification' in win && typeof win.Notification !== 'undefined');
}

export function getBrowserNotificationPermission(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): BrowserNotificationPermission {
  if (getCapacitorLocalNotificationsPlugin(win) || getNativeBiscaNotificationPlugin(win)) {
    return readCachedNativePermission(win);
  }
  if (!win || !('Notification' in win) || !win.Notification) {
    return 'unsupported';
  }
  return win.Notification.permission ?? 'default';
}

export function getNativeBiscaNotificationPlugin(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): CapacitorBiscaNotificationPlugin | undefined {
  try {
    if (!win?.Capacitor?.isNativePlatform?.()) {
      return undefined;
    }
    const plugin = win.Capacitor.Plugins?.BiscaUpdater;
    return plugin && typeof plugin.showNotification === 'function' ? plugin : undefined;
  } catch {
    return undefined;
  }
}

export function isNativeNotificationApp(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): boolean {
  try {
    return Boolean(win?.Capacitor?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function syncNativeBackgroundRoomAlert(
  payload: NativeBackgroundRoomAlertPayload,
  win: NotificationCapableWindow | undefined = getDefaultWin()
): void {
  const plugin = getNativeBiscaNotificationPlugin(win);
  if (!plugin?.setBackgroundRoomAlert) return;
  try {
    void Promise.resolve(plugin.setBackgroundRoomAlert(payload)).catch(() => {});
  } catch {
    // Ignore native bridge errors
  }
}

export function clearNativeBackgroundRoomAlert(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): void {
  const plugin = getNativeBiscaNotificationPlugin(win);
  if (!plugin?.clearBackgroundRoomAlert) return;
  try {
    void Promise.resolve(plugin.clearBackgroundRoomAlert()).catch(() => {});
  } catch {
    // Ignore native bridge errors
  }
}

export async function getNativeFcmPushToken(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): Promise<string | null> {
  const plugin = getNativeBiscaNotificationPlugin(win);
  if (!plugin?.getPushToken) return null;
  try {
    const res = await plugin.getPushToken();
    const token = typeof res?.token === 'string' ? res.token.trim() : '';
    return token.length >= 20 ? token : null;
  } catch {
    return null;
  }
}

export function subscribeNativeFcmPushToken(
  onToken: (token: string) => void,
  win: NotificationCapableWindow | undefined = getDefaultWin()
): () => void {
  const plugin = getNativeBiscaNotificationPlugin(win);
  if (!plugin?.addListener) return () => {};
  let removed = false;
  let handle: { remove?: () => Promise<void> } | null = null;
  try {
    void Promise.resolve(
      plugin.addListener('fcmToken', (data) => {
        if (removed) return;
        const token = typeof data?.token === 'string' ? data.token.trim() : '';
        if (token.length >= 20) {
          onToken(token);
        }
      })
    )
      .then((h) => {
        if (removed) {
          void h?.remove?.();
        } else {
          handle = h ?? null;
        }
      })
      .catch(() => {});
  } catch {
    return () => {};
  }
  return () => {
    removed = true;
    void handle?.remove?.();
  };
}

export async function refreshBrowserNotificationPermission(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): Promise<BrowserNotificationPermission> {
  const biscaNotif = getNativeBiscaNotificationPlugin(win);
  if (biscaNotif?.checkNotificationPermission) {
    try {
      const res = await biscaNotif.checkNotificationPermission();
      if (res?.display === 'granted' || res?.display === 'denied' || res?.display === 'prompt') {
        const mapped = mapCapacitorDisplayPermission(res.display);
        writeCachedNativePermission(mapped, win);
        return mapped;
      }
    } catch {
      // Fall through to LocalNotifications checkPermissions
    }
  }
  const nativePlugin = getCapacitorLocalNotificationsPlugin(win);
  if (nativePlugin?.checkPermissions) {
    try {
      const res = await nativePlugin.checkPermissions();
      const mapped = mapCapacitorDisplayPermission(res?.display);
      writeCachedNativePermission(mapped, win);
      return mapped;
    } catch {
      return readCachedNativePermission(win);
    }
  }
  return getBrowserNotificationPermission(win);
}

async function ensureNativeNotificationChannel(
  nativePlugin: CapacitorLocalNotificationsPlugin
): Promise<void> {
  if (nativeChannelCreated || typeof nativePlugin.createChannel !== 'function') {
    return;
  }
  try {
    await nativePlugin.createChannel({
      id: NATIVE_NOTIFICATION_CHANNEL_ID,
      name: 'Turni e Avvio Partita',
      description: 'Avvisi quando inizia la partita o tocca a te giocare su BiscaHub',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
    nativeChannelCreated = true;
  } catch {
    // Ignore channel errors on older Android versions
  }
}

export function initNativeNotificationLifecycle(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): void {
  if (nativeLifecycleHooked) return;
  try {
    if (!win?.Capacitor?.isNativePlatform?.()) return;
    const appPlugin = win.Capacitor.Plugins?.App;
    if (!appPlugin?.addListener) return;
    nativeLifecycleHooked = true;
    void Promise.resolve(
      appPlugin.addListener('appStateChange', (state) => {
        nativeAppBackgrounded = !state?.isActive;
        if (state?.isActive) {
          void refreshBrowserNotificationPermission(win);
        }
      })
    ).catch(() => {
      nativeLifecycleHooked = false;
    });
  } catch {
    nativeLifecycleHooked = false;
  }
}

export function getSavedNotificationsEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    return window.localStorage.getItem(NOTIFICATIONS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveNotificationsEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, enabled ? '1' : '0');
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
    }
  } catch {
    // Ignore storage errors
  }
}

export function isPageCurrentlyHidden(
  doc: Pick<Document, 'hidden' | 'visibilityState'> | undefined = typeof document !== 'undefined'
    ? document
    : undefined
): boolean {
  if (nativeAppBackgrounded) return true;
  if (!doc) return false;
  return Boolean(doc.hidden || doc.visibilityState !== 'visible');
}

export function shouldNotifyMatchStarted(params: {
  isOnline: boolean;
  prevStatus: string | null | undefined;
  nextStatus: string | null | undefined;
  isPageHidden: boolean;
  permission: BrowserNotificationPermission;
  enabled: boolean;
}): boolean {
  return (
    params.isOnline &&
    params.prevStatus === 'LOBBY' &&
    params.nextStatus === 'PLAYING' &&
    params.isPageHidden &&
    params.permission === 'granted' &&
    params.enabled
  );
}

export function shouldNotifyMyTurn(params: {
  isOnline: boolean;
  isMyTurn: boolean;
  wasMyTurn: boolean;
  isPageHidden: boolean;
  permission: BrowserNotificationPermission;
  enabled: boolean;
  isMatchStartTransition?: boolean;
}): boolean {
  return (
    params.isOnline &&
    params.isMyTurn &&
    !params.wasMyTurn &&
    !params.isMatchStartTransition &&
    params.isPageHidden &&
    params.permission === 'granted' &&
    params.enabled
  );
}

export function buildMatchStartNotificationPayload(roomCode: string): LocalNotificationPayload {
  const cleanCode = roomCode.trim() || 'CIURMA';
  return {
    title: 'La tua partita online è iniziata!',
    body: 'Torna al tuo posto, mozzo!',
    tag: `biscahub-start-${cleanCode}`,
    eventKey: `match_start:${cleanCode}`,
  };
}

export function buildTurnNotificationPayload(params: {
  roomCode?: string | null;
  phase: string;
  roundIndex?: number;
  turnIndex?: number;
  playedCount?: number;
}): LocalNotificationPayload | null {
  const cleanCode = params.roomCode?.trim() || 'ONLINE';
  if (params.phase === 'BIDDING') {
    const eventKey =
      typeof params.roundIndex === 'number' && typeof params.turnIndex === 'number'
        ? `turn_bid:${cleanCode}:r${params.roundIndex}:t${params.turnIndex}`
        : undefined;
    return {
      title: 'È il tuo turno di dichiarare!',
      body: 'Quanti anni sull’Olandese betti?',
      tag: `biscahub-turn-${cleanCode}`,
      ...(eventKey ? { eventKey } : {}),
    };
  }
  if (params.phase === 'AUCTION') {
    const eventKey =
      typeof params.roundIndex === 'number' && typeof params.turnIndex === 'number'
        ? `turn_auction:${cleanCode}:r${params.roundIndex}:t${params.turnIndex}`
        : undefined;
    return {
      title: 'È il tuo turno all’asta!',
      body: 'Rilancia o passa a Briscola a 5!',
      tag: `biscahub-turn-${cleanCode}`,
      ...(eventKey ? { eventKey } : {}),
    };
  }
  if (params.phase === 'CALL_CARD') {
    const eventKey =
      typeof params.roundIndex === 'number' && typeof params.turnIndex === 'number'
        ? `turn_call:${cleanCode}:r${params.roundIndex}:t${params.turnIndex}`
        : undefined;
    return {
      title: 'Hai vinto l’asta!',
      body: 'Scegli la carta da chiamare per la Briscola!',
      tag: `biscahub-turn-${cleanCode}`,
      ...(eventKey ? { eventKey } : {}),
    };
  }
  if (params.phase === 'PLAYING') {
    const eventKey =
      typeof params.roundIndex === 'number' &&
      typeof params.turnIndex === 'number' &&
      typeof params.playedCount === 'number'
        ? `turn_play:${cleanCode}:r${params.roundIndex}:p${params.playedCount}:t${params.turnIndex}`
        : undefined;
    return {
      title: 'È il tuo turno!',
      body: 'Butta una carta e attonna il serpiente!',
      tag: `biscahub-turn-${cleanCode}`,
      ...(eventKey ? { eventKey } : {}),
    };
  }
  return null;
}

export function shouldNotifyChatMention(params: {
  isOnline: boolean;
  senderUid: string | null | undefined;
  currentUserId: string | null | undefined;
  mentionedUids?: readonly string[] | null;
  isPageHidden: boolean;
  permission: BrowserNotificationPermission;
  enabled: boolean;
}): boolean {
  if (
    !params.isOnline ||
    !params.currentUserId ||
    !params.senderUid ||
    params.senderUid === params.currentUserId ||
    !params.isPageHidden ||
    params.permission !== 'granted' ||
    !params.enabled
  ) {
    return false;
  }
  return Array.isArray(params.mentionedUids) && params.mentionedUids.includes(params.currentUserId);
}

export function buildChatMentionNotificationPayload(params: {
  roomCode?: string | null;
  messageId?: string | null;
  senderName: string;
  text: string;
}): LocalNotificationPayload {
  const cleanCode = params.roomCode?.trim() || 'ONLINE';
  const cleanSender = params.senderName.trim() || 'Un pirata';
  const preview = truncateChatReplyPreview(params.text, 90) || 'Nuovo messaggio in chat';
  const cleanMessageId = params.messageId?.trim() || '';
  return {
    title: `${cleanSender} ti ha menzionato in chat!`,
    body: preview,
    tag: `biscahub-mention-${cleanCode}`,
    ...(cleanMessageId ? { eventKey: `chat_mention:${cleanCode}:${cleanMessageId}` } : {}),
  };
}

export async function requestBrowserNotificationPermission(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): Promise<BrowserNotificationPermission> {
  const nativePlugin = getCapacitorLocalNotificationsPlugin(win);
  if (nativePlugin) {
    await ensureNativeNotificationChannel(nativePlugin);
    try {
      const current = await nativePlugin.checkPermissions?.();
      if (current?.display === 'granted') {
        writeCachedNativePermission('granted', win);
        return 'granted';
      }
      const next = await nativePlugin.requestPermissions?.();
      const mapped = mapCapacitorDisplayPermission(next?.display ?? current?.display);
      writeCachedNativePermission(mapped, win);
      return mapped;
    } catch {
      return readCachedNativePermission(win);
    }
  }

  if (!win || !('Notification' in win) || !win.Notification) {
    return 'unsupported';
  }
  try {
    const notifApi = win.Notification;
    const result = await new Promise<NotificationPermission>((resolve) => {
      const maybePromise = notifApi.requestPermission((legacyPerm) => {
        resolve(legacyPerm);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        void maybePromise.then(resolve).catch(() => {
          resolve(notifApi.permission ?? 'default');
        });
      }
    });
    if (typeof Event !== 'undefined') {
      win.dispatchEvent?.(new Event(NOTIFICATIONS_CHANGED_EVENT));
    }
    return result;
  } catch {
    return getBrowserNotificationPermission(win);
  }
}

export async function requestNotificationsOnFirstOpen(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): Promise<BrowserNotificationPermission> {
  if (!isBrowserNotificationSupported(win)) {
    return 'unsupported';
  }
  try {
    if (win?.localStorage?.getItem(NOTIFICATIONS_FIRST_PROMPT_KEY) === '1') {
      return await refreshBrowserNotificationPermission(win);
    }
  } catch {
    // Ignore storage errors
  }

  const current = await refreshBrowserNotificationPermission(win);
  try {
    win?.localStorage?.setItem(NOTIFICATIONS_FIRST_PROMPT_KEY, '1');
  } catch {
    // Ignore storage errors
  }

  if (current === 'granted' || current === 'denied') {
    return current;
  }

  const next = await requestBrowserNotificationPermission(win);
  if (next === 'granted') {
    saveNotificationsEnabled(true);
  }
  return next;
}

export function installFirstOpenNotificationPrompt(
  win: NotificationCapableWindow | undefined = getDefaultWin()
): () => void {
  if (!win) {
    return () => {};
  }
  if (!isBrowserNotificationSupported(win)) {
    return () => {};
  }

  // Always wire native foreground/background tracking & refresh permission on every launch
  initNativeNotificationLifecycle(win);
  void refreshBrowserNotificationPermission(win);

  try {
    if (win.localStorage?.getItem(NOTIFICATIONS_FIRST_PROMPT_KEY) === '1') {
      return () => {};
    }
  } catch {
    return () => {};
  }

  const isNative = Boolean(
    getCapacitorLocalNotificationsPlugin(win) || getNativeBiscaNotificationPlugin(win)
  );
  if (isNative) {
    const timer = setTimeout(() => {
      void requestNotificationsOnFirstOpen(win);
    }, 550);
    return () => clearTimeout(timer);
  }

  // On web browsers, ask on the user's first tap/click so browsers never block the permission dialog
  const targetWin =
    typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function'
      ? win
      : typeof window !== 'undefined'
        ? window
        : undefined;
  if (!targetWin) {
    return () => {};
  }
  let triggered = false;
  const triggerOnce = () => {
    if (triggered) return;
    triggered = true;
    cleanup();
    void requestNotificationsOnFirstOpen(win);
  };
  const cleanup = () => {
    targetWin.removeEventListener?.('pointerdown', triggerOnce, true);
    targetWin.removeEventListener?.('keydown', triggerOnce, true);
  };
  targetWin.addEventListener?.('pointerdown', triggerOnce, true);
  targetWin.addEventListener?.('keydown', triggerOnce, true);
  return cleanup;
}

export async function showBrowserNotification(
  payload: LocalNotificationPayload,
  win: NotificationCapableWindow | undefined = getDefaultWin()
): Promise<boolean> {
  const dedupKey = `${payload.tag}|${normalizeNotificationDedupText(payload.title)}|${normalizeNotificationDedupText(payload.body)}`;
  const cleanEventKey = payload.eventKey?.trim() || '';
  const now = Date.now();
  if (cleanEventKey) {
    const prevEventAt = recentNotificationEventTimestamps.get(cleanEventKey);
    if (prevEventAt && now - prevEventAt < EVENT_DEDUP_WINDOW_MS) {
      return true;
    }
  }
  const prevShownAt = recentNotificationTimestamps.get(dedupKey);
  const prevEventForText = recentNotificationEventKeysByText.get(dedupKey) || '';
  const distinctKnownEvents = Boolean(
    cleanEventKey && prevEventForText && cleanEventKey !== prevEventForText
  );
  if (prevShownAt && now - prevShownAt < TEXT_DEDUP_WINDOW_MS && !distinctKnownEvents) {
    if (cleanEventKey) {
      recentNotificationEventTimestamps.set(cleanEventKey, now);
    }
    return true;
  }

  const recordShown = () => {
    if (recentNotificationTimestamps.size > 64) {
      for (const [k, ts] of recentNotificationTimestamps.entries()) {
        if (now - ts >= TEXT_DEDUP_WINDOW_MS) {
          recentNotificationTimestamps.delete(k);
          recentNotificationEventKeysByText.delete(k);
        }
      }
    }
    if (recentNotificationEventTimestamps.size > 64) {
      for (const [k, ts] of recentNotificationEventTimestamps.entries()) {
        if (now - ts >= EVENT_DEDUP_WINDOW_MS) {
          recentNotificationEventTimestamps.delete(k);
        }
      }
    }
    recentNotificationTimestamps.set(dedupKey, now);
    recentNotificationEventKeysByText.set(dedupKey, cleanEventKey);
    if (cleanEventKey) {
      recentNotificationEventTimestamps.set(cleanEventKey, now);
    }
  };

  const biscaNotif = getNativeBiscaNotificationPlugin(win);
  const nativePlugin = getCapacitorLocalNotificationsPlugin(win);

  if (biscaNotif || nativePlugin) {
    let perm = getBrowserNotificationPermission(win);
    if (perm !== 'granted') {
      perm = await refreshBrowserNotificationPermission(win);
    }
    if (perm !== 'granted') {
      return false;
    }
    // Single shared ID so newer game alerts cleanly replace outdated ones instead of piling up
    const id = 1001;

    // 1. Prefer direct native Android NotificationManager (IMPORTANCE_HIGH + sound + vibration + tap-to-open)
    if (biscaNotif?.showNotification) {
      try {
        const res = await biscaNotif.showNotification({
          id,
          title: payload.title,
          body: payload.body,
          ...(cleanEventKey ? { eventKey: cleanEventKey } : {}),
        });
        if (res?.shown) {
          recordShown();
          return true;
        }
      } catch {
        // Fall through to Capacitor LocalNotifications plugin
      }
    }

    // 2. Fallback to @capacitor/local-notifications
    if (nativePlugin) {
      try {
        await ensureNativeNotificationChannel(nativePlugin);
        await nativePlugin.schedule?.({
          notifications: [
            {
              id,
              title: payload.title,
              body: payload.body,
              channelId: NATIVE_NOTIFICATION_CHANNEL_ID,
              smallIcon: 'ic_stat_biscahub',
              largeIcon: 'ic_notif_large',
              iconColor: '#d4a74a',
              autoCancel: true,
            },
          ],
        });
        recordShown();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  if (getBrowserNotificationPermission(win) !== 'granted' || !win?.Notification) {
    return false;
  }
  const options: NotificationOptions = {
    body: payload.body,
    tag: payload.tag,
    icon: '/pwa-192x192.png',
    badge: '/favicon.png',
  };

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(payload.title, options);
        recordShown();
        return true;
      }
    }
  } catch {
    // Fallback to Notification constructor below
  }

  try {
    const notif = new win.Notification(payload.title, options);
    notif.onclick = () => {
      try {
        win.focus?.();
      } catch {
        // Ignore focus errors
      }
      notif.close();
    };
    recordShown();
    return true;
  } catch {
    return false;
  }
}
