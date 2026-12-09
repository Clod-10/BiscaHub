import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installAndroidBackButtonHandler,
  isSoftKeyboardVisiblyOpen,
  resolveAndroidBackAction,
  type AndroidBackScreen,
  type CapacitorBackCapableWindow,
} from './androidBackButton';

test('resolveAndroidBackAction only closes chat or exits on clean homepage and ignores all other cases', () => {
  // Homepage without modals or keyboard -> exits app
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      isSoftKeyboardOpen: false,
      hasBlockingOverlayOpen: false,
    }),
    'exit_app'
  );

  // Homepage with blocking modal (Rules/Privacy) -> ignored
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      isSoftKeyboardOpen: false,
      hasBlockingOverlayOpen: true,
    }),
    'ignore'
  );

  // Homepage with soft keyboard open -> ignored
  assert.equal(
    resolveAndroidBackAction({
      screen: 'TITLE',
      chatOpen: false,
      isSoftKeyboardOpen: true,
      hasBlockingOverlayOpen: false,
    }),
    'ignore'
  );

  // Lobby or Match with chat open and keyboard closed -> closes chat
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

  // Chat open while soft keyboard is visibly open -> ignored (keyboard handled by OS)
  assert.equal(
    resolveAndroidBackAction({
      screen: 'PLAYING',
      chatOpen: true,
      isSoftKeyboardOpen: true,
    }),
    'ignore'
  );

  // Lobby or Match with chat closed -> ignored
  assert.equal(
    resolveAndroidBackAction({
      screen: 'LOBBY',
      chatOpen: false,
      isSoftKeyboardOpen: false,
    }),
    'ignore'
  );
  assert.equal(
    resolveAndroidBackAction({
      screen: 'PLAYING',
      chatOpen: false,
      isSoftKeyboardOpen: false,
    }),
    'ignore'
  );
});

test('isSoftKeyboardVisiblyOpen detects both overlay visualViewport shrink and Android adjustResize shrink', () => {
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 840, baselineInnerHeight: 840, visualHeight: 840 }),
    false
  );
  // Overlay IME shrinks visualViewport
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 840, baselineInnerHeight: 840, visualHeight: 520 }),
    true
  );
  // adjustResize shrinks innerHeight itself relative to orientation baseline
  assert.equal(
    isSoftKeyboardVisiblyOpen({ innerHeight: 520, baselineInnerHeight: 840, visualHeight: 520 }),
    true
  );
});

test('installAndroidBackButtonHandler wires Capacitor App backButton listener cleanly', () => {
  let backCallback: (() => void) | undefined;
  let removed = false;
  let exitCalls = 0;
  let closeChatCalls = 0;

  let currentScreen: AndroidBackScreen = 'TITLE';
  let currentChatOpen = false;
  let currentOverlay = false;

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

  const dispose = installAndroidBackButtonHandler({
    win: mockWin,
    getState: () => ({
      screen: currentScreen,
      chatOpen: currentChatOpen,
      hasBlockingOverlayOpen: currentOverlay,
    }),
    onCloseChat: () => {
      closeChatCalls += 1;
      currentChatOpen = false;
    },
  });

  const triggerBack = () => {
    assert.ok(backCallback, 'backButton listener should be registered on native Capacitor');
    backCallback();
  };

  // 1. Homepage -> exits app
  triggerBack();
  assert.equal(exitCalls, 1);
  assert.equal(closeChatCalls, 0);

  // 2. Homepage with Rules modal -> ignored
  currentOverlay = true;
  triggerBack();
  assert.equal(exitCalls, 1);
  currentOverlay = false;

  // 3. In Match with chat closed -> ignored
  currentScreen = 'PLAYING';
  triggerBack();
  assert.equal(exitCalls, 1);
  assert.equal(closeChatCalls, 0);

  // 4. In Match with chat open & keyboard visibly open -> ignored
  currentChatOpen = true;
  mockWin.innerHeight = 510;
  mockWin.visualViewport = { height: 510, offsetTop: 0 };
  triggerBack();
  assert.equal(closeChatCalls, 0);
  assert.equal(currentChatOpen, true);

  // 5. Keyboard closes -> next Back press closes chat
  mockWin.innerHeight = 840;
  mockWin.visualViewport = { height: 840, offsetTop: 0 };
  triggerBack();
  assert.equal(closeChatCalls, 1);
  assert.equal(currentChatOpen, false);

  // 6. Cleanup removes listener
  dispose();
  assert.equal(removed, true);
});
