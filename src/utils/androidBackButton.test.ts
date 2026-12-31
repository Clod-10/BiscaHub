import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasInAppBackTarget,
  installMobileBackNavigationController,
  isSoftKeyboardVisiblyOpen,
  resolveAndroidBackAction,
  willStillHaveBackTargetAfterAction,
  type AndroidBackScreen,
  type CapacitorBackCapableWindow,
  type MobileBackTouchEventLike,
  type TableBackResult,
} from './androidBackButton';

test('resolveAndroidBackAction handles overlays, chat, match, lobby confirm, and clean homepage exit in priority order', () => {
  // Clean homepage -> exits app
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      isSoftKeyboardOpen: false,
    }),
    'exit_app'
  );

  // Soft keyboard open -> always ignored so OS dismisses keyboard first
  assert.equal(
    resolveAndroidBackAction({
      screen: 'LOBBY',
      chatOpen: true,
      isSoftKeyboardOpen: true,
    }),
    'ignore'
  );

  // Active APK download -> ignored
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      isSoftKeyboardOpen: false,
      isApkDownloading: true,
    }),
    'ignore'
  );

  // Confirm leave lobby beats everything else when open
  assert.equal(
    resolveAndroidBackAction({
      screen: 'LOBBY',
      chatOpen: true,
      confirmLeaveLobbyOpen: true,
      rulesOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_confirm_leave_lobby'
  );

  // Modals dismiss cleanly in priority order
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      crewSpotlightOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_crew_spotlight'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      downloadModalOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_download_modal'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      rulesOpen: true,
      privacyOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_rules'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      privacyOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_privacy'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      profileOpen: true,
      leaderboardOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_profile'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      reviewOpen: true,
      leaderboardOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_review'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      leaderboardOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_leaderboard'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      signInOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_signin'
  );

  // Chat open in Lobby or Match -> closes chat
  assert.equal(
    resolveAndroidBackAction({
      screen: 'LOBBY',
      chatOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_chat'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'PLAYING',
      chatOpen: true,
      isSoftKeyboardOpen: false,
    }),
    'close_chat'
  );

  // Lobby with no overlays -> opens lobby leave confirmation
  assert.equal(
    resolveAndroidBackAction({
      screen: 'LOBBY',
      chatOpen: false,
      isSoftKeyboardOpen: false,
    }),
    'open_confirm_leave_lobby'
  );

  // Match with no top-level modals/chat -> delegates to table handler
  assert.equal(
    resolveAndroidBackAction({
      screen: 'PLAYING',
      chatOpen: false,
      isSoftKeyboardOpen: false,
    }),
    'handle_table_back'
  );
});

test('hasInAppBackTarget and willStillHaveBackTargetAfterAction track mobile web history guard accurately', () => {
  assert.equal(hasInAppBackTarget({ screen: 'TITLE', chatOpen: false }), false);
  assert.equal(hasInAppBackTarget({ screen: 'TITLE', chatOpen: false, crewSpotlightOpen: true }), true);
  assert.equal(hasInAppBackTarget({ screen: 'TITLE', chatOpen: false, rulesOpen: true }), true);
  assert.equal(hasInAppBackTarget({ screen: 'LOBBY', chatOpen: false }), true);
  assert.equal(hasInAppBackTarget({ screen: 'PLAYING', chatOpen: false }), true);

  // Closing Crew Spotlight on clean Homepage leaves no more in-app targets
  assert.equal(
    willStillHaveBackTargetAfterAction(
      { screen: 'TITLE', chatOpen: false, crewSpotlightOpen: true },
      'close_crew_spotlight'
    ),
    false
  );

  // Closing Rules on clean Homepage leaves no more in-app targets
  assert.equal(
    willStillHaveBackTargetAfterAction(
      { screen: 'TITLE', chatOpen: false, rulesOpen: true },
      'close_rules'
    ),
    false
  );
  // Closing Rules while in Lobby still has Lobby as an active target
  assert.equal(
    willStillHaveBackTargetAfterAction(
      { screen: 'LOBBY', chatOpen: false, rulesOpen: true },
      'close_rules'
    ),
    true
  );
  // Leaving GAME_OVER directly to Homepage drops the guard; returning to Lobby keeps it
  assert.equal(
    willStillHaveBackTargetAfterAction(
      { screen: 'PLAYING', chatOpen: false },
      'handle_table_back',
      'left_to_title'
    ),
    false
  );
  assert.equal(
    willStillHaveBackTargetAfterAction(
      { screen: 'PLAYING', chatOpen: false },
      'handle_table_back',
      'left_to_lobby'
    ),
    true
  );
});

test('isSoftKeyboardVisiblyOpen detects both overlay visualViewport shrink and Android adjustResize shrink', () => {
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 840, baselineInnerHeight: 840, visualHeight: 840 }),
    false
  );
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 840, baselineInnerHeight: 840, visualHeight: 520 }),
    true
  );
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 520, baselineInnerHeight: 840, visualHeight: 520 }),
    true
  );
});

test('installMobileBackNavigationController wires native Capacitor Android backButton across modals, lobby confirm, match, and homepage exit', () => {
  let backCallback: (() => void) | undefined;
  let removed = false;
  let exitCalls = 0;
  let closeChatCalls = 0;
  let closeRulesCalls = 0;
  let closeCrewSpotlightCalls = 0;
  let openLobbyConfirmCalls = 0;
  let closeLobbyConfirmCalls = 0;
  let tableBackCalls = 0;

  let currentScreen: AndroidBackScreen = 'TITLE';
  let currentChatOpen = false;
  let currentRulesOpen = false;
  let currentCrewSpotlightOpen = false;
  let currentConfirmLeaveLobby = false;

  const mockWin: CapacitorBackCapableWindow = {
    innerWidth: 390,
    innerHeight: 840,
    visualViewport: { height: 840, offsetTop: 0 },
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: {
        App: {
          addListener: (_eventName, cb) => {
            backCallback = cb;
            return {
              remove: () => {
                removed = true;
              },
            };
          },
          exitApp: () => {
            exitCalls += 1;
          },
        },
      },
    },
  };

  const controller = installMobileBackNavigationController({
    win: mockWin,
    getState: () => ({
      screen: currentScreen,
      chatOpen: currentChatOpen,
      crewSpotlightOpen: currentCrewSpotlightOpen,
      rulesOpen: currentRulesOpen,
      confirmLeaveLobbyOpen: currentConfirmLeaveLobby,
    }),
    onCloseChat: () => {
      closeChatCalls += 1;
      currentChatOpen = false;
    },
    onCloseCrewSpotlight: () => {
      closeCrewSpotlightCalls += 1;
      currentCrewSpotlightOpen = false;
    },
    onCloseRules: () => {
      closeRulesCalls += 1;
      currentRulesOpen = false;
    },
    onOpenConfirmLeaveLobby: () => {
      openLobbyConfirmCalls += 1;
      currentConfirmLeaveLobby = true;
    },
    onCloseConfirmLeaveLobby: () => {
      closeLobbyConfirmCalls += 1;
      currentConfirmLeaveLobby = false;
    },
    onHandleTableBack: (): TableBackResult => {
      tableBackCalls += 1;
      return 'opened_confirm';
    },
  });

  const triggerBack = () => {
    assert.ok(backCallback, 'backButton listener should be registered on native Capacitor');
    backCallback();
  };

  // 1a. Homepage with Crew Spotlight open -> closes only the enlarged card instead of exiting
  currentCrewSpotlightOpen = true;
  triggerBack();
  assert.equal(closeCrewSpotlightCalls, 1);
  assert.equal(currentCrewSpotlightOpen, false);
  assert.equal(exitCalls, 0);

  // 1b. Homepage with Rules modal -> closes Rules instead of exiting
  currentRulesOpen = true;
  triggerBack();
  assert.equal(closeRulesCalls, 1);
  assert.equal(currentRulesOpen, false);
  assert.equal(exitCalls, 0);

  // 2. Clean Homepage -> exits app
  triggerBack();
  assert.equal(exitCalls, 1);

  // 3. In Lobby -> first Back opens confirm leave modal, second Back closes it
  currentScreen = 'LOBBY';
  triggerBack();
  assert.equal(openLobbyConfirmCalls, 1);
  assert.equal(currentConfirmLeaveLobby, true);
  triggerBack();
  assert.equal(closeLobbyConfirmCalls, 1);
  assert.equal(currentConfirmLeaveLobby, false);

  // 4. In Match with chat open & keyboard visibly open -> ignored
  currentScreen = 'PLAYING';
  currentChatOpen = true;
  mockWin.innerHeight = 510;
  mockWin.visualViewport = { height: 510, offsetTop: 0 };
  triggerBack();
  assert.equal(closeChatCalls, 0);
  assert.equal(tableBackCalls, 0);

  // 5. Keyboard closes -> Back closes chat -> next Back delegates to table handler
  mockWin.innerHeight = 840;
  mockWin.visualViewport = { height: 840, offsetTop: 0 };
  triggerBack();
  assert.equal(closeChatCalls, 1);
  assert.equal(currentChatOpen, false);

  triggerBack();
  assert.equal(tableBackCalls, 1);

  // 6. Cleanup removes listener
  controller.dispose();
  assert.equal(removed, true);
});

test('installMobileBackNavigationController manages mobile web/PWA history guard and popstate cleanly without trapping Homepage', () => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  let pushCount = 0;
  let backCount = 0;
  let historyState: unknown = null;

  let currentScreen: AndroidBackScreen = 'TITLE';
  let currentRulesOpen = false;
  let currentConfirmLeaveLobby = false;

  const emit = (type: string, ...args: any[]) => {
    for (const fn of listeners.get(type) ?? []) {
      fn(...args);
    }
  };

  const mockWin: CapacitorBackCapableWindow = {
    innerWidth: 390,
    innerHeight: 844,
    location: { href: 'https://biscahub.pages.dev/' },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' },
    history: {
      get state() {
        return historyState;
      },
      pushState: (data) => {
        pushCount += 1;
        historyState = data;
      },
      replaceState: (data) => {
        historyState = data;
      },
      back: () => {
        backCount += 1;
        historyState = null;
        emit('popstate');
      },
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
  };

  const controller = installMobileBackNavigationController({
    win: mockWin,
    getState: () => ({
      screen: currentScreen,
      chatOpen: false,
      rulesOpen: currentRulesOpen,
      confirmLeaveLobbyOpen: currentConfirmLeaveLobby,
    }),
    onCloseChat: () => undefined,
    onCloseRules: () => {
      currentRulesOpen = false;
    },
    onOpenConfirmLeaveLobby: () => {
      currentConfirmLeaveLobby = true;
    },
    onCloseConfirmLeaveLobby: () => {
      currentConfirmLeaveLobby = false;
    },
  });

  // Opening Rules pushes a single history guard
  currentRulesOpen = true;
  controller.syncHistoryGuard(true);
  assert.equal(pushCount, 1);

  // Native mobile browser Back (popstate) closes Rules and does NOT re-push guard on clean Homepage
  historyState = null;
  emit('popstate');
  assert.equal(currentRulesOpen, false);
  assert.equal(pushCount, 1);

  // Entering Lobby pushes guard -> popstate opens Lobby confirm AND immediately re-pushes guard
  currentScreen = 'LOBBY';
  controller.syncHistoryGuard(true);
  assert.equal(pushCount, 2);

  historyState = null;
  emit('popstate');
  assert.equal(currentConfirmLeaveLobby, true);
  assert.equal(pushCount, 3);

  // Leaving Lobby via UI button pops our sentinel cleanly without firing another back action
  currentConfirmLeaveLobby = false;
  currentScreen = 'TITLE';
  controller.syncHistoryGuard(false);
  assert.equal(backCount, 1);
  assert.equal(currentConfirmLeaveLobby, false);

  controller.dispose();
});

test('installMobileBackNavigationController enables iOS standalone PWA left-edge swipe back without hijacking mid-screen swipes', () => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  let openConfirmCalls = 0;

  const emit = (type: string, ev: MobileBackTouchEventLike) => {
    for (const fn of listeners.get(type) ?? []) {
      fn(ev);
    }
  };

  const mockWin: CapacitorBackCapableWindow = {
    innerWidth: 390,
    innerHeight: 844,
    navigator: {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)',
      standalone: true,
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
  };

  const controller = installMobileBackNavigationController({
    win: mockWin,
    getState: () => ({
      screen: 'LOBBY',
      chatOpen: false,
      confirmLeaveLobbyOpen: false,
    }),
    onCloseChat: () => undefined,
    onOpenConfirmLeaveLobby: () => {
      openConfirmCalls += 1;
    },
  });

  // Mid-screen swipe (starts at x=120) must be ignored
  emit('touchstart', { touches: [{ clientX: 120, clientY: 300 }] });
  emit('touchend', { changedTouches: [{ clientX: 250, clientY: 305 }] });
  assert.equal(openConfirmCalls, 0);

  // Left-edge swipe (starts at x=12, ends at x=120) triggers Back cleanly
  emit('touchstart', { touches: [{ clientX: 12, clientY: 300 }] });
  emit('touchend', { changedTouches: [{ clientX: 120, clientY: 308 }] });
  assert.equal(openConfirmCalls, 1);

  controller.dispose();
});
