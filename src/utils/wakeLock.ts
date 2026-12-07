export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockDocumentLike {
  visibilityState?: DocumentVisibilityState;
  addEventListener: (type: 'visibilitychange', listener: () => void) => void;
  removeEventListener: (type: 'visibilitychange', listener: () => void) => void;
}

export interface WakeLockController {
  setActive: (active: boolean) => void;
  dispose: () => void;
  isLocked: () => boolean;
}

export function createWakeLockController(deps?: {
  nav?: WakeLockNavigatorLike | null;
  doc?: WakeLockDocumentLike | null;
}): WakeLockController {
  const nav: WakeLockNavigatorLike | null =
    deps && 'nav' in deps
      ? (deps.nav ?? null)
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as WakeLockNavigatorLike)
        : null;

  const doc: WakeLockDocumentLike | null =
    deps && 'doc' in deps
      ? (deps.doc ?? null)
      : typeof document !== 'undefined'
        ? document
        : null;

  let active = false;
  let disposed = false;
  let requesting = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let visibilityListening = false;

  const detachSentinelRelease = (target: WakeLockSentinelLike | null) => {
    if (!target) return;
    try {
      target.removeEventListener?.('release', onSentinelRelease);
    } catch {
      // Ignore cleanup errors
    }
  };

  function onSentinelRelease() {
    sentinel = null;
  }

  const releaseCurrent = async () => {
    const current = sentinel;
    sentinel = null;
    if (!current) return;
    detachSentinelRelease(current);
    try {
      if (!current.released) {
        await current.release();
      }
    } catch {
      // Ignore release errors on unsupported/closing contexts
    }
  };

  const requestLock = async () => {
    if (!active || disposed || requesting || sentinel) return;
    if (doc?.visibilityState === 'hidden') return;
    const requestFn = nav?.wakeLock?.request;
    if (typeof requestFn !== 'function') return;

    requesting = true;
    try {
      const acquired = await nav!.wakeLock!.request('screen');
      if (!active || disposed) {
        try {
          if (!acquired.released) {
            await acquired.release();
          }
        } catch {
          // Ignore release errors
        }
        return;
      }
      sentinel = acquired;
      try {
        acquired.addEventListener?.('release', onSentinelRelease);
      } catch {
        // Ignore listener errors
      }
    } catch {
      // Silently ignore NotAllowedError / AbortError / low-battery restrictions
    } finally {
      requesting = false;
    }
  };

  const onVisibilityChange = () => {
    if (!active || disposed) return;
    if (doc?.visibilityState !== 'hidden') {
      void requestLock();
    }
  };

  const ensureVisibilityListener = (listen: boolean) => {
    if (!doc) return;
    if (listen && !visibilityListening) {
      doc.addEventListener('visibilitychange', onVisibilityChange);
      visibilityListening = true;
    } else if (!listen && visibilityListening) {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      visibilityListening = false;
    }
  };

  return {
    setActive(nextActive: boolean) {
      if (disposed) return;
      active = nextActive;
      if (nextActive) {
        ensureVisibilityListener(true);
        void requestLock();
      } else {
        ensureVisibilityListener(false);
        void releaseCurrent();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active = false;
      ensureVisibilityListener(false);
      void releaseCurrent();
    },
    isLocked() {
      return Boolean(sentinel && !sentinel.released);
    },
  };
}
