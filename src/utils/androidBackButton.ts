export type AndroidBackScreen = 'TITLE' | 'LOBBY' | 'PLAYING';

export type AndroidBackAction =
  | 'close_confirm_leave_lobby'
  | 'close_lobby_invite'
  | 'close_crew_spotlight'
  | 'close_download_modal'
  | 'close_rules'
  | 'close_privacy'
  | 'close_profile'
  | 'close_friends'
  | 'close_review'
  | 'close_leaderboard'
  | 'close_signin'
  | 'close_chat'
  | 'handle_table_back'
  | 'open_confirm_leave_lobby'
  | 'exit_app'
  | 'ignore';

export type TableBackResult =
  | 'closed_overlay'
  | 'opened_confirm'
  | 'left_to_lobby'
  | 'left_to_title';

export interface AndroidBackState {
  screen: AndroidBackScreen;
  chatOpen: boolean;
  isSoftKeyboardOpen: boolean;
  confirmLeaveLobbyOpen?: boolean;
  lobbyInviteOpen?: boolean;
  crewSpotlightOpen?: boolean;
  downloadModalOpen?: boolean;
  rulesOpen?: boolean;
  privacyOpen?: boolean;
  profileOpen?: boolean;
  friendsOpen?: boolean;
  reviewOpen?: boolean;
  leaderboardOpen?: boolean;
  signInOpen?: boolean;
  nicknameOnboardingOpen?: boolean;
  isApkDownloading?: boolean;
  /** Legacy fallback flag treated as blocking overlay when specific modal flags aren't passed. */
  hasBlockingOverlayOpen?: boolean;
}

export interface CapacitorBackListenerHandle {
  remove?: () => Promise<void> | void;
}

export interface CapacitorBackAppPlugin {
  addListener?: (
    eventName: 'backButton',
    listenerFunc: (event?: { canGoBack?: boolean }) => void
  ) => Promise<CapacitorBackListenerHandle> | CapacitorBackListenerHandle;
  exitApp?: () => Promise<void> | void;
}

export interface MobileBackHistoryLike {
  state?: unknown;
  pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
  replaceState?: (data: unknown, unused: string, url?: string | URL | null) => void;
  back: () => void;
}

export interface MobileBackTouchPoint {
  clientX: number;
  clientY: number;
}

export interface MobileBackTouchEventLike {
  touches?: ArrayLike<MobileBackTouchPoint>;
  changedTouches?: ArrayLike<MobileBackTouchPoint>;
}

export interface CapacitorBackCapableWindow {
  innerWidth?: number;
  innerHeight?: number;
  location?: { href: string };
  history?: MobileBackHistoryLike;
  navigator?: {
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
  };
  matchMedia?: (query: string) => { matches: boolean };
  visualViewport?: {
    height: number;
    offsetTop?: number;
  } | null;
  addEventListener?: (type: string, listener: (...args: any[]) => void, options?: any) => void;
  removeEventListener?: (type: string, listener: (...args: any[]) => void, options?: any) => void;
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      App?: CapacitorBackAppPlugin;
    };
  };
}

const BACK_GUARD_STATE_KEY = '__biscahubBackGuard';

function isBackGuardState(raw: unknown): boolean {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      (raw as Record<string, unknown>)[BACK_GUARD_STATE_KEY] === true
  );
}

/**
 * Pure decision function for native mobile Back button / swipe events (Android & iOS, web/PWA & app):
 * - Never hijack while the soft keyboard (IME) is visibly open or an APK download is in progress.
 * - Dismiss topmost modal / chat overlay first.
 * - Inside an active match, delegate to the table handler (closes table overlays or opens confirm leave).
 * - Inside Lobby, open the Lobby Leave confirmation modal.
 * - On clean Homepage (TITLE) with no overlays, exit the native app (or let browser exit naturally).
 */
export function resolveAndroidBackAction(state: AndroidBackState): AndroidBackAction {
  if (state.isSoftKeyboardOpen || state.isApkDownloading) {
    return 'ignore';
  }
  if (state.confirmLeaveLobbyOpen) {
    return 'close_confirm_leave_lobby';
  }
  if (state.lobbyInviteOpen) {
    return 'close_lobby_invite';
  }
  if (state.crewSpotlightOpen) {
    return 'close_crew_spotlight';
  }
  if (state.downloadModalOpen) {
    return 'close_download_modal';
  }
  if (state.rulesOpen) {
    return 'close_rules';
  }
  if (state.privacyOpen) {
    return 'close_privacy';
  }
  if (state.profileOpen) {
    return 'close_profile';
  }
  if (state.friendsOpen) {
    return 'close_friends';
  }
  if (state.reviewOpen) {
    return 'close_review';
  }
  if (state.leaderboardOpen) {
    return 'close_leaderboard';
  }
  if (state.signInOpen) {
    return 'close_signin';
  }
  if (state.nicknameOnboardingOpen) {
    return 'ignore';
  }
  if (state.chatOpen) {
    return 'close_chat';
  }
  if (state.screen === 'PLAYING') {
    return 'handle_table_back';
  }
  if (state.screen === 'LOBBY') {
    return 'open_confirm_leave_lobby';
  }
  if (state.screen === 'TITLE' && !state.hasBlockingOverlayOpen) {
    return 'exit_app';
  }
  return 'ignore';
}

export function hasInAppBackTarget(
  state: Omit<AndroidBackState, 'isSoftKeyboardOpen'>
): boolean {
  if (state.screen === 'LOBBY' || state.screen === 'PLAYING') {
    return true;
  }
  return Boolean(
    state.confirmLeaveLobbyOpen ||
      state.lobbyInviteOpen ||
      state.crewSpotlightOpen ||
      state.downloadModalOpen ||
      state.rulesOpen ||
      state.privacyOpen ||
      state.profileOpen ||
      state.friendsOpen ||
      state.reviewOpen ||
      state.leaderboardOpen ||
      state.signInOpen ||
      state.nicknameOnboardingOpen ||
      state.chatOpen ||
      state.hasBlockingOverlayOpen
  );
}

export function willStillHaveBackTargetAfterAction(
  state: Omit<AndroidBackState, 'isSoftKeyboardOpen'>,
  action: AndroidBackAction,
  tableResult?: TableBackResult
): boolean {
  switch (action) {
    case 'close_confirm_leave_lobby':
      return hasInAppBackTarget({ ...state, confirmLeaveLobbyOpen: false });
    case 'close_lobby_invite':
      return hasInAppBackTarget({ ...state, lobbyInviteOpen: false });
    case 'close_crew_spotlight':
      return hasInAppBackTarget({ ...state, crewSpotlightOpen: false });
    case 'close_download_modal':
      return hasInAppBackTarget({ ...state, downloadModalOpen: false });
    case 'close_rules':
      return hasInAppBackTarget({ ...state, rulesOpen: false });
    case 'close_privacy':
      return hasInAppBackTarget({ ...state, privacyOpen: false });
    case 'close_profile':
      return hasInAppBackTarget({ ...state, profileOpen: false });
    case 'close_friends':
      return hasInAppBackTarget({ ...state, friendsOpen: false });
    case 'close_review':
      return hasInAppBackTarget({ ...state, reviewOpen: false });
    case 'close_leaderboard':
      return hasInAppBackTarget({ ...state, leaderboardOpen: false });
    case 'close_signin':
      return hasInAppBackTarget({ ...state, signInOpen: false });
    case 'close_chat':
      return hasInAppBackTarget({ ...state, chatOpen: false });
    case 'open_confirm_leave_lobby':
      return true;
    case 'handle_table_back':
      return tableResult !== 'left_to_title';
    case 'ignore':
      return hasInAppBackTarget(state);
    case 'exit_app':
      return false;
  }
}

export function isMobileBackEnvironment(win: CapacitorBackCapableWindow): boolean {
  const ua = win.navigator?.userAgent ?? '';
  const uaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isIPadDesktopUA =
    win.navigator?.platform === 'MacIntel' && (win.navigator?.maxTouchPoints ?? 0) > 1;
  const isCoarsePointer = Boolean(win.matchMedia?.('(pointer: coarse)').matches);
  const isNarrowViewport = typeof win.innerWidth === 'number' && win.innerWidth > 0 && win.innerWidth < 1024;
  return uaMobile || isIPadDesktopUA || isCoarsePointer || isNarrowViewport;
}

export function isIOSEdgeSwipeFallbackEnvironment(win: CapacitorBackCapableWindow): boolean {
  const ua = win.navigator?.userAgent ?? '';
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (win.navigator?.platform === 'MacIntel' && (win.navigator?.maxTouchPoints ?? 0) > 1);
  if (!isIOS) return false;
  const isNative = Boolean(win.Capacitor?.isNativePlatform?.());
  const isStandalone =
    win.navigator?.standalone === true ||
    Boolean(win.matchMedia?.('(display-mode: standalone)').matches);
  return isNative || isStandalone;
}

export function isSoftKeyboardVisiblyOpen(params: {
  innerHeight: number;
  baselineInnerHeight: number;
  visualHeight?: number;
  visualOffsetTop?: number;
}): boolean {
  const layoutH = Math.max(0, Math.round(params.innerHeight));
  const baselineH = Math.max(layoutH, Math.round(params.baselineInnerHeight));
  const visualH =
    typeof params.visualHeight === 'number' && params.visualHeight > 0
      ? Math.round(params.visualHeight)
      : layoutH;
  const visualOffsetTop =
    typeof params.visualOffsetTop === 'number' && Number.isFinite(params.visualOffsetTop)
      ? Math.max(0, Math.round(params.visualOffsetTop))
      : 0;

  // Overlay keyboard mode (visualViewport shrinks while innerHeight stays constant)
  const overlayInset = Math.max(0, layoutH - visualH - visualOffsetTop);
  if (overlayInset > 80) {
    return true;
  }

  // Android adjustResize mode (innerHeight itself shrinks while IME is visible)
  const resizeShrink = Math.max(0, baselineH - layoutH);
  return resizeShrink > 120;
}

function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
}

export interface MobileBackNavigationOptions {
  win?: CapacitorBackCapableWindow;
  getState: () => Omit<AndroidBackState, 'isSoftKeyboardOpen'>;
  onCloseChat: () => void;
  onCloseConfirmLeaveLobby?: () => void;
  onCloseLobbyInvite?: () => void;
  onCloseCrewSpotlight?: () => void;
  onOpenConfirmLeaveLobby?: () => void;
  onCloseDownloadModal?: () => void;
  onCloseRules?: () => void;
  onClosePrivacy?: () => void;
  onCloseProfile?: () => void;
  onCloseFriends?: () => void;
  onCloseReview?: () => void;
  onCloseLeaderboard?: () => void;
  onCloseSignIn?: () => void;
  onHandleTableBack?: () => TableBackResult;
}

export interface MobileBackNavigationController {
  syncHistoryGuard: (hasActiveTarget: boolean) => void;
  dispose: () => void;
}

/**
 * Installs unified mobile Back navigation across:
 * 1. Native Capacitor Android/iOS (`App.addListener('backButton')` + iOS edge-swipe fallback)
 * 2. Mobile Web & PWA on Android/iOS (`history.pushState` sentinel guard + `popstate` + iOS standalone swipe fallback)
 */
export function installMobileBackNavigationController(
  options: MobileBackNavigationOptions
): MobileBackNavigationController {
  const isRealBrowserWindow =
    !options.win && typeof window !== 'undefined' && typeof document !== 'undefined';
  const win =
    options.win ??
    (typeof window !== 'undefined' ? (window as unknown as CapacitorBackCapableWindow) : undefined);

  if (!win) {
    return {
      syncHistoryGuard: () => undefined,
      dispose: () => undefined,
    };
  }

  let isNative = false;
  let appPlugin: CapacitorBackAppPlugin | undefined;
  try {
    isNative = Boolean(win.Capacitor?.isNativePlatform?.());
    appPlugin = isNative ? win.Capacitor?.Plugins?.App : undefined;
  } catch {
    isNative = false;
    appPlugin = undefined;
  }

  let lastWidth = win.innerWidth ?? 0;
  let baselineHeight = win.innerHeight ?? 0;

  const updateViewportBaseline = () => {
    const w = win.innerWidth ?? 0;
    const h = win.innerHeight ?? 0;
    if (w !== lastWidth) {
      lastWidth = w;
      baselineHeight = h;
    } else if (h > baselineHeight) {
      baselineHeight = h;
    } else if (isRealBrowserWindow && h < baselineHeight && !isEditableElementFocused()) {
      const visualH =
        typeof win.visualViewport?.height === 'number' && win.visualViewport.height > 0
          ? Math.round(win.visualViewport.height)
          : h;
      const overlayInset = Math.max(
        0,
        h - visualH - Math.max(0, Math.round(win.visualViewport?.offsetTop ?? 0))
      );
      if (overlayInset <= 80) {
        baselineHeight = h;
      }
    }
  };

  win.addEventListener?.('resize', updateViewportBaseline);

  let disposed = false;
  let resolvedHandle: CapacitorBackListenerHandle | null = null;
  let guardPushed = false;
  let ignoringProgrammaticBack = false;
  let programmaticBackResetTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleTimeout = win.setTimeout ?? setTimeout;
  const clearScheduledTimeout = win.clearTimeout ?? clearTimeout;

  const clearProgrammaticTimer = () => {
    if (programmaticBackResetTimer !== null) {
      clearScheduledTimeout(programmaticBackResetTimer);
      programmaticBackResetTimer = null;
    }
  };

  const pushGuardIfPossible = () => {
    if (isNative || !win.history || !isMobileBackEnvironment(win)) return;
    if (guardPushed) return;
    try {
      const href = win.location?.href ?? '';
      win.history.pushState({ [BACK_GUARD_STATE_KEY]: true }, '', href || undefined);
      guardPushed = true;
    } catch {
      // Ignore restricted history API environments
    }
  };

  const popGuardProgrammaticallyIfNeeded = () => {
    if (isNative || !win.history || !guardPushed) return;
    guardPushed = false;
    ignoringProgrammaticBack = true;
    clearProgrammaticTimer();
    programmaticBackResetTimer = scheduleTimeout(() => {
      ignoringProgrammaticBack = false;
      programmaticBackResetTimer = null;
    }, 300);
    try {
      win.history.back();
    } catch {
      ignoringProgrammaticBack = false;
      clearProgrammaticTimer();
    }
  };

  const detectSoftKeyboardOpen = (): boolean => {
    const currentHeight = win.innerHeight ?? baselineHeight;
    if (isRealBrowserWindow && currentHeight < baselineHeight && !isEditableElementFocused()) {
      const visualH =
        typeof win.visualViewport?.height === 'number' && win.visualViewport.height > 0
          ? Math.round(win.visualViewport.height)
          : currentHeight;
      const overlayInset = Math.max(
        0,
        currentHeight - visualH - Math.max(0, Math.round(win.visualViewport?.offsetTop ?? 0))
      );
      if (overlayInset <= 80) {
        baselineHeight = currentHeight;
      }
    }
    return isSoftKeyboardVisiblyOpen({
      innerHeight: currentHeight,
      baselineInnerHeight: baselineHeight,
      visualHeight: win.visualViewport?.height,
      visualOffsetTop: win.visualViewport?.offsetTop,
    });
  };

  const dispatchBackEvent = (source: 'native' | 'popstate' | 'ios_edge_swipe') => {
    if (disposed) return;
    const rawState = options.getState();
    const keyboardOpen = source === 'popstate' ? false : detectSoftKeyboardOpen();
    const action = resolveAndroidBackAction({
      ...rawState,
      isSoftKeyboardOpen: keyboardOpen,
    });

    let tableResult: TableBackResult | undefined;
    switch (action) {
      case 'close_confirm_leave_lobby':
        options.onCloseConfirmLeaveLobby?.();
        break;
      case 'close_lobby_invite':
        options.onCloseLobbyInvite?.();
        break;
      case 'close_crew_spotlight':
        options.onCloseCrewSpotlight?.();
        break;
      case 'close_download_modal':
        options.onCloseDownloadModal?.();
        break;
      case 'close_rules':
        options.onCloseRules?.();
        break;
      case 'close_privacy':
        options.onClosePrivacy?.();
        break;
      case 'close_profile':
        options.onCloseProfile?.();
        break;
      case 'close_friends':
        options.onCloseFriends?.();
        break;
      case 'close_review':
        options.onCloseReview?.();
        break;
      case 'close_leaderboard':
        options.onCloseLeaderboard?.();
        break;
      case 'close_signin':
        options.onCloseSignIn?.();
        break;
      case 'close_chat':
        options.onCloseChat();
        break;
      case 'open_confirm_leave_lobby':
        options.onOpenConfirmLeaveLobby?.();
        break;
      case 'handle_table_back':
        tableResult = options.onHandleTableBack?.();
        break;
      case 'exit_app':
        if (source === 'native' && isNative) {
          try {
            void Promise.resolve(appPlugin?.exitApp?.()).catch(() => undefined);
          } catch {
            // Ignore native exitApp bridge error
          }
        }
        break;
      case 'ignore':
        break;
    }

    if (source === 'popstate') {
      const stillNeedsGuard = willStillHaveBackTargetAfterAction(rawState, action, tableResult);
      if (stillNeedsGuard) {
        pushGuardIfPossible();
      }
    }
  };

  // 1. Native Capacitor Android hardware / gesture Back listener
  if (isNative && typeof appPlugin?.addListener === 'function') {
    try {
      const maybeHandle = appPlugin.addListener('backButton', () => {
        dispatchBackEvent('native');
      });
      if (maybeHandle && typeof (maybeHandle as CapacitorBackListenerHandle).remove === 'function') {
        resolvedHandle = maybeHandle as CapacitorBackListenerHandle;
      } else {
        Promise.resolve(maybeHandle)
          .then((handle) => {
            if (!handle || typeof handle.remove !== 'function') return;
            if (disposed) {
              void Promise.resolve(handle.remove()).catch(() => undefined);
            } else {
              resolvedHandle = handle;
            }
          })
          .catch(() => undefined);
      }
    } catch {
      // Ignore synchronous Capacitor listener registration errors
    }
  }

  // 2. Mobile Web / PWA popstate listener (Android browser back button/swipe & iOS Safari edge-swipe)
  if (!isNative && win.history && isBackGuardState(win.history.state)) {
    try {
      win.history.replaceState?.(null, '', win.location?.href || undefined);
    } catch {
      // Ignore history replace errors
    }
  }

  const handlePopState = () => {
    if (disposed) return;
    if (ignoringProgrammaticBack) {
      ignoringProgrammaticBack = false;
      clearProgrammaticTimer();
      return;
    }
    if (isNative) return;
    // The browser just popped our sentinel guard entry
    guardPushed = false;
    if (!isMobileBackEnvironment(win)) return;
    dispatchBackEvent('popstate');
  };

  if (!isNative) {
    win.addEventListener?.('popstate', handlePopState);
  }

  // 3. iOS standalone PWA & iOS native Capacitor left-edge swipe fallback
  let swipeStart: { x: number; y: number; at: number } | null = null;
  const handleTouchStart = (e: MobileBackTouchEventLike) => {
    if (disposed || !isIOSEdgeSwipeFallbackEnvironment(win)) return;
    if (!e.touches || e.touches.length !== 1) {
      swipeStart = null;
      return;
    }
    const touch = e.touches[0];
    if (touch.clientX <= 24) {
      swipeStart = { x: touch.clientX, y: touch.clientY, at: Date.now() };
    } else {
      swipeStart = null;
    }
  };

  const handleTouchEnd = (e: MobileBackTouchEventLike) => {
    if (disposed || !swipeStart) return;
    const start = swipeStart;
    swipeStart = null;
    const touch = e.changedTouches?.[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    const elapsed = Date.now() - start.at;
    if (dx >= 72 && dx > dy * 1.8 && elapsed <= 650) {
      const currentState = options.getState();
      if (hasInAppBackTarget(currentState)) {
        dispatchBackEvent('ios_edge_swipe');
      }
    }
  };

  const handleTouchCancel = () => {
    swipeStart = null;
  };

  if (isIOSEdgeSwipeFallbackEnvironment(win)) {
    win.addEventListener?.('touchstart', handleTouchStart, { passive: true });
    win.addEventListener?.('touchend', handleTouchEnd, { passive: true });
    win.addEventListener?.('touchcancel', handleTouchCancel, { passive: true });
  }

  return {
    syncHistoryGuard: (hasActiveTarget: boolean) => {
      if (disposed || isNative) return;
      if (hasActiveTarget) {
        pushGuardIfPossible();
      } else if (guardPushed) {
        popGuardProgrammaticallyIfNeeded();
      }
    },
    dispose: () => {
      disposed = true;
      clearProgrammaticTimer();
      win.removeEventListener?.('resize', updateViewportBaseline);
      if (!isNative) {
        win.removeEventListener?.('popstate', handlePopState);
      }
      if (isIOSEdgeSwipeFallbackEnvironment(win)) {
        win.removeEventListener?.('touchstart', handleTouchStart);
        win.removeEventListener?.('touchend', handleTouchEnd);
        win.removeEventListener?.('touchcancel', handleTouchCancel);
      }
      if (resolvedHandle && typeof resolvedHandle.remove === 'function') {
        try {
          void Promise.resolve(resolvedHandle.remove()).catch(() => undefined);
        } catch {
          // Ignore cleanup errors
        }
        resolvedHandle = null;
      }
    },
  };
}

/** Backwards-compatible wrapper returning a single dispose function. */
export function installAndroidBackButtonHandler(
  options: MobileBackNavigationOptions
): () => void {
  const controller = installMobileBackNavigationController(options);
  return controller.dispose;
}
