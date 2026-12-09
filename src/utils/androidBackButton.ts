export type AndroidBackScreen = 'TITLE' | 'LOBBY' | 'PLAYING';
export type AndroidBackAction = 'close_chat' | 'exit_app' | 'ignore';

export interface AndroidBackState {
  screen: AndroidBackScreen;
  chatOpen: boolean;
  isSoftKeyboardOpen: boolean;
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

export interface CapacitorBackCapableWindow {
  innerWidth?: number;
  innerHeight?: number;
  visualViewport?: {
    height: number;
    offsetTop?: number;
  } | null;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      App?: CapacitorBackAppPlugin;
    };
  };
}

/**
 * Pure decision function for Android hardware/gesture Back events:
 * - Never act while the soft keyboard (IME) is visibly open.
 * - If Circus LiveChat is open, close the chat.
 * - If on Homepage (TITLE) with no blocking modal open, exit the app.
 * - In every other screen/state (Lobby, Match, Modals), ignore completely.
 */
export function resolveAndroidBackAction(state: AndroidBackState): AndroidBackAction {
  if (state.isSoftKeyboardOpen) {
    return 'ignore';
  }
  if (state.chatOpen) {
    return 'close_chat';
  }
  if (state.screen === 'TITLE' && !state.hasBlockingOverlayOpen) {
    return 'exit_app';
  }
  return 'ignore';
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

export function installAndroidBackButtonHandler(options: {
  win?: CapacitorBackCapableWindow;
  getState: () => Omit<AndroidBackState, 'isSoftKeyboardOpen'>;
  onCloseChat: () => void;
}): () => void {
  const isRealBrowserWindow =
    !options.win && typeof window !== 'undefined' && typeof document !== 'undefined';
  const win =
    options.win ??
    (typeof window !== 'undefined' ? (window as unknown as CapacitorBackCapableWindow) : undefined);

  if (!win) return () => undefined;

  let isNative = false;
  let appPlugin: CapacitorBackAppPlugin | undefined;
  try {
    isNative = Boolean(win.Capacitor?.isNativePlatform?.());
    appPlugin = isNative ? win.Capacitor?.Plugins?.App : undefined;
  } catch {
    return () => undefined;
  }

  if (!isNative || typeof appPlugin?.addListener !== 'function') {
    return () => undefined;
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
      // Allow vertical split-screen / multi-window resize when no editable input is focused
      const visualH =
        typeof win.visualViewport?.height === 'number' && win.visualViewport.height > 0
          ? Math.round(win.visualViewport.height)
          : h;
      const overlayInset = Math.max(0, h - visualH - Math.max(0, Math.round(win.visualViewport?.offsetTop ?? 0)));
      if (overlayInset <= 80) {
        baselineHeight = h;
      }
    }
  };

  win.addEventListener?.('resize', updateViewportBaseline);

  let disposed = false;
  let resolvedHandle: CapacitorBackListenerHandle | null = null;

  try {
    const maybeHandle = appPlugin.addListener('backButton', () => {
      if (disposed) return;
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
      const keyboardOpen = isSoftKeyboardVisiblyOpen({
        innerHeight: currentHeight,
        baselineInnerHeight: baselineHeight,
        visualHeight: win.visualViewport?.height,
        visualOffsetTop: win.visualViewport?.offsetTop,
      });

      const action = resolveAndroidBackAction({
        ...options.getState(),
        isSoftKeyboardOpen: keyboardOpen,
      });

      if (action === 'close_chat') {
        options.onCloseChat();
      } else if (action === 'exit_app') {
        try {
          void Promise.resolve(appPlugin?.exitApp?.()).catch(() => undefined);
        } catch {
          // Ignore native exitApp bridge error
        }
      }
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

  return () => {
    disposed = true;
    win.removeEventListener?.('resize', updateViewportBaseline);
    if (resolvedHandle && typeof resolvedHandle.remove === 'function') {
      try {
        void Promise.resolve(resolvedHandle.remove()).catch(() => undefined);
      } catch {
        // Ignore cleanup errors
      }
      resolvedHandle = null;
    }
  };
}
