import test from 'node:test';
import assert from 'node:assert/strict';
import { createWakeLockController, type WakeLockSentinelLike } from './wakeLock';

test('createWakeLockController acquires lock when active, re-acquires on visibility return, and releases on deactivate/dispose', async () => {
  let requestCount = 0;
  let releaseCount = 0;
  const state: {
    visibilityCb: (() => void) | null;
    latestSentinel: (WakeLockSentinelLike & { triggerRelease: () => void }) | null;
  } = {
    visibilityCb: null,
    latestSentinel: null,
  };

  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_type: 'visibilitychange', cb: () => void) => {
      state.visibilityCb = cb;
    },
    removeEventListener: (_type: 'visibilitychange', cb: () => void) => {
      if (state.visibilityCb === cb) state.visibilityCb = null;
    },
  };

  const nav = {
    wakeLock: {
      request: async () => {
        requestCount += 1;
        let onRelease: (() => void) | null = null;
        const sentinel = {
          released: false,
          async release() {
            this.released = true;
            releaseCount += 1;
            onRelease?.();
          },
          addEventListener(_type: 'release', cb: () => void) {
            onRelease = cb;
          },
          removeEventListener(_type: 'release', cb: () => void) {
            if (onRelease === cb) onRelease = null;
          },
          triggerRelease() {
            this.released = true;
            onRelease?.();
          },
        };
        state.latestSentinel = sentinel;
        return sentinel;
      },
    },
  };

  const ctrl = createWakeLockController({ nav, doc });
  ctrl.setActive(true);
  await Promise.resolve();
  assert.equal(requestCount, 1);
  assert.equal(ctrl.isLocked(), true);

  // Browser releases wake lock when backgrounded; returning to visible re-acquires cleanly
  doc.visibilityState = 'hidden';
  state.latestSentinel?.triggerRelease();
  assert.equal(ctrl.isLocked(), false);

  doc.visibilityState = 'visible';
  state.visibilityCb?.();
  await Promise.resolve();
  assert.equal(requestCount, 2);
  assert.equal(ctrl.isLocked(), true);

  ctrl.setActive(false);
  await Promise.resolve();
  assert.equal(releaseCount, 1);
  assert.equal(ctrl.isLocked(), false);
  assert.equal(state.visibilityCb, null);

  ctrl.setActive(true);
  await Promise.resolve();
  assert.equal(requestCount, 3);
  ctrl.dispose();
  await Promise.resolve();
  assert.equal(releaseCount, 2);
});

test('createWakeLockController handles missing Wake Lock API and async rejection silently', async () => {
  const noApiCtrl = createWakeLockController({ nav: {}, doc: null });
  noApiCtrl.setActive(true);
  assert.equal(noApiCtrl.isLocked(), false);
  noApiCtrl.dispose();

  const failingNav = {
    wakeLock: {
      request: async () => {
        throw new Error('NotAllowedError');
      },
    },
  };
  const failingCtrl = createWakeLockController({ nav: failingNav, doc: null });
  failingCtrl.setActive(true);
  await Promise.resolve();
  assert.equal(failingCtrl.isLocked(), false);
  failingCtrl.dispose();
});
