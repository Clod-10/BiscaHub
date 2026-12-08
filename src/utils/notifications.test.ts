import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMatchStartNotificationPayload,
  buildTurnNotificationPayload,
  getBrowserNotificationPermission,
  initNativeNotificationLifecycle,
  installFirstOpenNotificationPrompt,
  isBrowserNotificationSupported,
  NATIVE_NOTIFICATION_CHANNEL_ID,
  NATIVE_NOTIF_PERM_CACHE_KEY,
  NOTIFICATIONS_FIRST_PROMPT_KEY,
  refreshBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  shouldNotifyMatchStarted,
  shouldNotifyMyTurn,
  showBrowserNotification,
  type NotificationCapableWindow,
} from './notifications';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

test('shouldNotifyMatchStarted triggers only on online LOBBY -> PLAYING transition when hidden and granted', () => {
  assert.equal(
    shouldNotifyMatchStarted({
      isOnline: true,
      prevStatus: 'LOBBY',
      nextStatus: 'PLAYING',
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    true
  );

  assert.equal(
    shouldNotifyMatchStarted({
      isOnline: false,
      prevStatus: 'LOBBY',
      nextStatus: 'PLAYING',
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  assert.equal(
    shouldNotifyMatchStarted({
      isOnline: true,
      prevStatus: 'PLAYING',
      nextStatus: 'PLAYING',
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  assert.equal(
    shouldNotifyMatchStarted({
      isOnline: true,
      prevStatus: 'LOBBY',
      nextStatus: 'PLAYING',
      isPageHidden: false,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  assert.equal(
    shouldNotifyMatchStarted({
      isOnline: true,
      prevStatus: 'LOBBY',
      nextStatus: 'PLAYING',
      isPageHidden: true,
      permission: 'default',
      enabled: true,
    }),
    false
  );
});

test('shouldNotifyMyTurn triggers only on rising edge in online hidden tab when enabled and granted', () => {
  assert.equal(
    shouldNotifyMyTurn({
      isOnline: true,
      isMyTurn: true,
      wasMyTurn: false,
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    true
  );

  assert.equal(
    shouldNotifyMyTurn({
      isOnline: true,
      isMyTurn: true,
      wasMyTurn: true,
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  assert.equal(
    shouldNotifyMyTurn({
      isOnline: true,
      isMyTurn: true,
      wasMyTurn: false,
      isPageHidden: false,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  assert.equal(
    shouldNotifyMyTurn({
      isOnline: true,
      isMyTurn: true,
      wasMyTurn: false,
      isPageHidden: true,
      permission: 'granted',
      enabled: false,
    }),
    false
  );

  assert.equal(
    shouldNotifyMyTurn({
      isOnline: true,
      isMyTurn: true,
      wasMyTurn: false,
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
      isMatchStartTransition: true,
    }),
    false
  );
});

test('notification payloads distinguish bidding, playing, and match start cleanly without app name', () => {
  const start = buildMatchStartNotificationPayload('PIRATA');
  assert.equal(start.tag, 'biscahub-start-PIRATA');
  assert.equal(start.title, 'La tua partita online è iniziata!');
  assert.equal(start.body, 'Torna al tuo posto, mozzo!');
  assert.equal(/biscahub/i.test(`${start.title} ${start.body}`), false);

  const bid = buildTurnNotificationPayload({ roomCode: 'PIRATA', phase: 'BIDDING' });
  assert.ok(bid);
  assert.equal(bid.title, 'È il tuo turno di dichiarare!');
  assert.equal(bid.body, "Quanti anni sull'Olandese betti?");
  assert.equal(/biscahub/i.test(`${bid.title} ${bid.body}`), false);
  assert.equal(bid.tag, 'biscahub-turn-PIRATA');

  const play = buildTurnNotificationPayload({ roomCode: 'PIRATA', phase: 'PLAYING' });
  assert.ok(play);
  assert.equal(play.title, 'È il tuo turno!');
  assert.equal(play.body, 'Butta una carta e attonna il serpiente!');
  assert.equal(/biscahub/i.test(`${play.title} ${play.body}`), false);

  assert.equal(buildTurnNotificationPayload({ roomCode: 'PIRATA', phase: 'TRICK_COMPLETE' }), null);
});

test('Capacitor LocalNotifications bridge supports permission check, request, channel creation, and schedule', async () => {
  const storage = createMemoryStorage();
  const scheduledCalls: Array<Record<string, unknown>> = [];
  const createdChannels: Array<Record<string, unknown>> = [];
  let displayState: 'prompt' | 'granted' | 'denied' = 'prompt';

  const nativeWin: NotificationCapableWindow = {
    localStorage: storage,
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        LocalNotifications: {
          checkPermissions: async () => ({ display: displayState }),
          requestPermissions: async () => {
            displayState = 'granted';
            return { display: displayState };
          },
          createChannel: async (ch) => {
            createdChannels.push(ch);
          },
          schedule: async (opts) => {
            scheduledCalls.push(opts);
            return opts;
          },
        },
      },
    },
  };

  assert.equal(isBrowserNotificationSupported(nativeWin), true);
  assert.equal(getBrowserNotificationPermission(nativeWin), 'default');

  const refusedSend = await showBrowserNotification(
    buildMatchStartNotificationPayload('CIURMA'),
    nativeWin
  );
  assert.equal(refusedSend, false);
  assert.equal(scheduledCalls.length, 0);

  const reqPerm = await requestBrowserNotificationPermission(nativeWin);
  assert.equal(reqPerm, 'granted');
  assert.equal(storage.getItem(NATIVE_NOTIF_PERM_CACHE_KEY), 'granted');
  assert.equal(getBrowserNotificationPermission(nativeWin), 'granted');
  assert.equal(createdChannels.length, 1);
  assert.equal(createdChannels[0].id, NATIVE_NOTIFICATION_CHANNEL_ID);

  const sentStart = await showBrowserNotification(
    buildMatchStartNotificationPayload('CIURMA'),
    nativeWin
  );
  assert.equal(sentStart, true);
  assert.equal(scheduledCalls.length, 1);
  const firstNotif = (scheduledCalls[0].notifications as Array<Record<string, unknown>>)[0];
  assert.equal(firstNotif.id, 1001);
  assert.equal(firstNotif.smallIcon, 'ic_stat_biscahub');
  assert.equal(firstNotif.largeIcon, 'ic_notif_large');
  assert.equal(firstNotif.iconColor, '#d4a74a');

  const refreshed = await refreshBrowserNotificationPermission(nativeWin);
  assert.equal(refreshed, 'granted');
});

test('initNativeNotificationLifecycle survives synchronous throws and non-Promise Capacitor listener handles', () => {
  const throwingWin: NotificationCapableWindow = {
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        App: {
          addListener: () => {
            throw new Error('Capacitor App plugin bridge error');
          },
        },
      },
    },
  };
  assert.doesNotThrow(() => initNativeNotificationLifecycle(throwingWin));

  const syncHandleWin: NotificationCapableWindow = {
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        App: {
          addListener: (() => ({ remove: async () => {} })) as unknown as NonNullable<
            NonNullable<NonNullable<NotificationCapableWindow['Capacitor']>['Plugins']>['App']
          >['addListener'],
        },
      },
    },
  };
  assert.doesNotThrow(() => initNativeNotificationLifecycle(syncHandleWin));
});

test('installFirstOpenNotificationPrompt still refreshes native permission on subsequent launches', async () => {
  const storage = createMemoryStorage();
  storage.setItem(NOTIFICATIONS_FIRST_PROMPT_KEY, '1');
  let checkCalls = 0;

  const nativeWin: NotificationCapableWindow = {
    localStorage: storage,
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        BiscaUpdater: {
          showNotification: async () => ({ shown: true }),
          checkNotificationPermission: async () => {
            checkCalls += 1;
            return { display: 'granted' };
          },
        },
      },
    },
  };

  const cleanup = installFirstOpenNotificationPrompt(nativeWin);
  await new Promise((resolve) => setTimeout(resolve, 10));
  cleanup();

  assert.equal(checkCalls, 1);
  assert.equal(storage.getItem(NATIVE_NOTIF_PERM_CACHE_KEY), 'granted');
  assert.equal(getBrowserNotificationPermission(nativeWin), 'granted');
});
