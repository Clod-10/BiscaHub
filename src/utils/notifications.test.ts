import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChatMentionNotificationPayload,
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
  shouldNotifyChatMention,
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
  assert.equal(start.eventKey, 'match_start:PIRATA');
  assert.equal(start.title, 'La tua partita online è iniziata!');
  assert.equal(start.body, 'Torna al tuo posto, mozzo!');
  assert.equal(/biscahub/i.test(`${start.title} ${start.body}`), false);

  const bid = buildTurnNotificationPayload({
    roomCode: 'PIRATA',
    phase: 'BIDDING',
    roundIndex: 2,
    turnIndex: 1,
  });
  assert.ok(bid);
  assert.equal(bid.title, 'È il tuo turno di dichiarare!');
  assert.equal(bid.body, 'Quanti anni sull’Olandese betti?');
  assert.equal(bid.eventKey, 'turn_bid:PIRATA:r2:t1');
  assert.equal(/biscahub/i.test(`${bid.title} ${bid.body}`), false);
  assert.equal(bid.tag, 'biscahub-turn-PIRATA');

  const play = buildTurnNotificationPayload({
    roomCode: 'PIRATA',
    phase: 'PLAYING',
    roundIndex: 2,
    turnIndex: 1,
    playedCount: 4,
  });
  assert.ok(play);
  assert.equal(play.title, 'È il tuo turno!');
  assert.equal(play.body, 'Butta una carta e attonna il serpiente!');
  assert.equal(play.eventKey, 'turn_play:PIRATA:r2:p4:t1');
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

test('showBrowserNotification deduplicates apostrophe variants and duplicate eventKeys while forwarding eventKey', async () => {
  const storage = createMemoryStorage();
  storage.setItem(NATIVE_NOTIF_PERM_CACHE_KEY, 'granted');
  const shownCalls: Array<{ id: number; title: string; body: string; eventKey?: string }> = [];

  const nativeWin: NotificationCapableWindow = {
    localStorage: storage,
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        BiscaUpdater: {
          showNotification: async (opts) => {
            shownCalls.push(opts);
            return { shown: true };
          },
        },
      },
    },
  };

  // Same bid turn with curly vs straight apostrophe -> only shown once
  await showBrowserNotification(
    {
      title: 'È il tuo turno di dichiarare!',
      body: 'Quanti anni sull’Olandese betti?',
      tag: 'biscahub-turn-DEDUP1',
      eventKey: 'turn_bid:DEDUP1:r0:t1',
    },
    nativeWin
  );
  await showBrowserNotification(
    {
      title: 'È il tuo turno di dichiarare!',
      body: "Quanti anni sull'Olandese betti?",
      tag: 'biscahub-turn-DEDUP1',
    },
    nativeWin
  );
  await showBrowserNotification(
    {
      title: 'È il tuo turno di dichiarare!',
      body: 'Quanti anni sull’Olandese betti?',
      tag: 'biscahub-turn-DEDUP1',
      eventKey: 'turn_bid:DEDUP1:r0:t1',
    },
    nativeWin
  );
  assert.equal(shownCalls.length, 1);
  assert.equal(shownCalls[0].eventKey, 'turn_bid:DEDUP1:r0:t1');

  // Distinct play turn with a new eventKey -> allowed through immediately
  await showBrowserNotification(
    {
      title: 'È il tuo turno!',
      body: 'Butta una carta e attonna il serpiente!',
      tag: 'biscahub-turn-DEDUP1',
      eventKey: 'turn_play:DEDUP1:r0:p0:t1',
    },
    nativeWin
  );
  await showBrowserNotification(
    {
      title: 'È il tuo turno!',
      body: 'Butta una carta e attonna il serpiente!',
      tag: 'biscahub-turn-DEDUP1',
      eventKey: 'turn_play:DEDUP1:r0:p2:t1',
    },
    nativeWin
  );
  assert.equal(shownCalls.length, 3);
  assert.equal(shownCalls[1].eventKey, 'turn_play:DEDUP1:r0:p0:t1');
  assert.equal(shownCalls[2].eventKey, 'turn_play:DEDUP1:r0:p2:t1');
});

test('shouldNotifyChatMention triggers only for other-user mentions while page is hidden with notifications enabled and granted', () => {
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_alice',
      currentUserId: 'u_bob',
      mentionedUids: ['u_bob'],
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    true
  );

  // Foreground -> suppressed
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_alice',
      currentUserId: 'u_bob',
      mentionedUids: ['u_bob'],
      isPageHidden: false,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  // Self-mention -> suppressed
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_bob',
      currentUserId: 'u_bob',
      mentionedUids: ['u_bob'],
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    false
  );

  // Notifications disabled or not granted -> suppressed
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_alice',
      currentUserId: 'u_bob',
      mentionedUids: ['u_bob'],
      isPageHidden: true,
      permission: 'granted',
      enabled: false,
    }),
    false
  );
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_alice',
      currentUserId: 'u_bob',
      mentionedUids: ['u_bob'],
      isPageHidden: true,
      permission: 'denied',
      enabled: true,
    }),
    false
  );

  // User not mentioned -> suppressed
  assert.equal(
    shouldNotifyChatMention({
      isOnline: true,
      senderUid: 'u_alice',
      currentUserId: 'u_bob',
      mentionedUids: ['u_charlie'],
      isPageHidden: true,
      permission: 'granted',
      enabled: true,
    }),
    false
  );
});

test('buildChatMentionNotificationPayload matches server FCM eventKey format and truncates long previews', () => {
  const shortPayload = buildChatMentionNotificationPayload({
    roomCode: 'MNTN01',
    messageId: 'msg-123',
    senderName: 'Capitano',
    text: 'Ehi @Barbarossa tocca quasi a te!',
  });
  assert.equal(shortPayload.title, 'Capitano ti ha menzionato in chat!');
  assert.equal(shortPayload.body, 'Ehi @Barbarossa tocca quasi a te!');
  assert.equal(shortPayload.tag, 'biscahub-mention-MNTN01');
  assert.equal(shortPayload.eventKey, 'chat_mention:MNTN01:msg-123');
  assert.equal(/biscahub/i.test(`${shortPayload.title} ${shortPayload.body}`), false);

  const longText = 'A'.repeat(140);
  const longPayload = buildChatMentionNotificationPayload({
    roomCode: 'MNTN01',
    messageId: 'msg-124',
    senderName: 'Capitano',
    text: longText,
  });
  assert.ok(longPayload.body.length <= 90);
  assert.ok(longPayload.body.endsWith('…'));
});
