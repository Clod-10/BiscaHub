const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

export interface KeyboardMetricsInput {
  layoutHeight: number;
  visualHeight?: number;
  visualOffsetTop?: number;
  isTouchOrCompact: boolean;
  hasFocusedEditable: boolean;
}

export interface KeyboardMetricsResult {
  keyboardInsetPx: number;
  keyboardActive: boolean;
  viewportTop: number;
  effectiveViewportHeight: number;
}

export interface InputScrollAdjustmentInput {
  inputTop: number;
  inputBottom: number;
  viewportTop: number;
  viewportHeight: number;
  keyboardActive: boolean;
}

export function isEditableKeyboardElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;

  if (el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }

  if (el instanceof HTMLTextAreaElement) {
    return !el.disabled && !el.readOnly;
  }

  return el.isContentEditable || el.getAttribute('contenteditable') === 'true';
}

export function computeKeyboardMetrics(input: KeyboardMetricsInput): KeyboardMetricsResult {
  const layoutHeight = Math.max(1, Math.round(input.layoutHeight));
  const visualHeight =
    typeof input.visualHeight === 'number' && input.visualHeight > 0
      ? Math.round(input.visualHeight)
      : layoutHeight;
  const viewportTop =
    typeof input.visualOffsetTop === 'number' && Number.isFinite(input.visualOffsetTop)
      ? Math.max(0, Math.round(input.visualOffsetTop))
      : 0;

  const reportedInset = Math.max(0, layoutHeight - visualHeight - viewportTop);
  const keyboardReportedOpen = reportedInset > 48;

  if (keyboardReportedOpen) {
    return {
      keyboardInsetPx: reportedInset,
      keyboardActive: true,
      viewportTop,
      effectiveViewportHeight: visualHeight,
    };
  }

  if (input.isTouchOrCompact && input.hasFocusedEditable) {
    const estimatedKeyboardPx = Math.max(200, Math.round(layoutHeight * 0.48));
    return {
      keyboardInsetPx: estimatedKeyboardPx,
      keyboardActive: true,
      viewportTop,
      effectiveViewportHeight: Math.max(180, layoutHeight - estimatedKeyboardPx),
    };
  }

  return {
    keyboardInsetPx: 0,
    keyboardActive: false,
    viewportTop,
    effectiveViewportHeight: visualHeight,
  };
}

export function computeInputScrollAdjustment(input: InputScrollAdjustmentInput): number {
  const inputHeight = Math.max(24, Math.round(input.inputBottom - input.inputTop));
  const topClearance = 20;
  const bottomClearance = input.keyboardActive
    ? Math.min(72, Math.max(32, Math.round(input.viewportHeight * 0.14)))
    : 20;

  const safeTop = input.viewportTop + topClearance;
  const safeBottom = Math.max(
    safeTop + inputHeight,
    input.viewportTop + input.viewportHeight - bottomClearance
  );

  if (input.inputTop >= safeTop && input.inputBottom <= safeBottom) {
    return 0;
  }

  const preferredTop =
    input.viewportTop + Math.round((input.viewportHeight - inputHeight) * 0.38);
  const targetTop = Math.max(
    safeTop,
    Math.min(safeBottom - inputHeight, preferredTop)
  );

  return Math.round(input.inputTop - targetTop);
}

function isTouchOrCompactEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const isNativeCapacitor = Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
      ?.isNativePlatform?.()
  );
  if (isNativeCapacitor) return true;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return isCoarsePointer || window.innerWidth <= 768;
}

function findScrollableAncestor(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement;
  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      current.scrollHeight > current.clientHeight + 2
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export function installMobileKeyboardAutoScroll(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  let focusedEditable: HTMLElement | null = null;
  let preKeyboardScrollY: number | null = null;
  let didAutoScroll = false;
  let lastWindowScrollTarget: number | null = null;
  let lastWindowScrollTargetAt = 0;
  let blurTimeoutId: number | null = null;
  let viewportRafId: number | null = null;
  let followUpTimers: number[] = [];
  let paddingContainer: HTMLElement | null = null;
  let previousContainerPaddingBottom = '';

  const rootStyle = document.documentElement.style;

  const getScrollBehavior = (): ScrollBehavior => {
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return prefersReduced ? 'auto' : 'smooth';
  };

  const clearFollowUpTimers = () => {
    for (const id of followUpTimers) {
      window.clearTimeout(id);
    }
    followUpTimers = [];
  };

  const resetKeyboardInset = (restoreScroll: boolean) => {
    lastWindowScrollTarget = null;
    rootStyle.setProperty('--keyboard-inset', '0px');
    if (paddingContainer) {
      paddingContainer.style.paddingBottom = previousContainerPaddingBottom;
      paddingContainer = null;
      previousContainerPaddingBottom = '';
    }
    if (restoreScroll && didAutoScroll && preKeyboardScrollY !== null) {
      const targetY = preKeyboardScrollY;
      didAutoScroll = false;
      preKeyboardScrollY = null;
      window.requestAnimationFrame(() => {
        if (Math.abs(window.scrollY - targetY) > 4) {
          window.scrollTo({ top: targetY, behavior: getScrollBehavior() });
        }
      });
    } else {
      didAutoScroll = false;
      preKeyboardScrollY = null;
    }
  };

  const applyScrollAdjustment = (targetEl: HTMLElement) => {
    if (!document.contains(targetEl) || document.activeElement !== targetEl) return;

    const vv = window.visualViewport;
    const metrics = computeKeyboardMetrics({
      layoutHeight: window.innerHeight,
      visualHeight: vv?.height,
      visualOffsetTop: vv?.offsetTop,
      isTouchOrCompact: isTouchOrCompactEnvironment(),
      hasFocusedEditable: true,
    });

    if (!metrics.keyboardActive) return;

    const scrollableAncestor = findScrollableAncestor(targetEl);
    if (scrollableAncestor) {
      if (paddingContainer && paddingContainer !== scrollableAncestor) {
        paddingContainer.style.paddingBottom = previousContainerPaddingBottom;
        paddingContainer = null;
      }
      if (!paddingContainer) {
        paddingContainer = scrollableAncestor;
        previousContainerPaddingBottom = scrollableAncestor.style.paddingBottom;
      }
      scrollableAncestor.style.paddingBottom = `${metrics.keyboardInsetPx}px`;

      const containerRect = scrollableAncestor.getBoundingClientRect();
      const inputRect = targetEl.getBoundingClientRect();
      const visibleContainerBottom = Math.min(
        containerRect.bottom,
        metrics.viewportTop + metrics.effectiveViewportHeight
      );
      const visibleContainerHeight = Math.max(
        140,
        visibleContainerBottom - Math.max(containerRect.top, metrics.viewportTop)
      );
      const containerDelta = computeInputScrollAdjustment({
        inputTop: inputRect.top,
        inputBottom: inputRect.bottom,
        viewportTop: Math.max(containerRect.top, metrics.viewportTop),
        viewportHeight: visibleContainerHeight,
        keyboardActive: true,
      });

      if (Math.abs(containerDelta) > 6) {
        scrollableAncestor.scrollBy({
          top: containerDelta,
          behavior: getScrollBehavior(),
        });
      }
      return;
    }

    rootStyle.setProperty('--keyboard-inset', `${metrics.keyboardInsetPx}px`);

    const rect = targetEl.getBoundingClientRect();
    const deltaY = computeInputScrollAdjustment({
      inputTop: rect.top,
      inputBottom: rect.bottom,
      viewportTop: metrics.viewportTop,
      viewportHeight: metrics.effectiveViewportHeight,
      keyboardActive: true,
    });

    if (Math.abs(deltaY) > 6) {
      if (preKeyboardScrollY === null) {
        preKeyboardScrollY = window.scrollY;
      }
      const nextScrollY = Math.max(0, Math.round(window.scrollY + deltaY));
      const now = Date.now();
      if (
        lastWindowScrollTarget !== null &&
        Math.abs(nextScrollY - lastWindowScrollTarget) <= 10 &&
        now - lastWindowScrollTargetAt < 500
      ) {
        return;
      }
      lastWindowScrollTarget = nextScrollY;
      lastWindowScrollTargetAt = now;
      didAutoScroll = true;
      window.scrollTo({
        top: nextScrollY,
        behavior: getScrollBehavior(),
      });
    }
  };

  const scheduleAdjustments = (targetEl: HTMLElement) => {
    clearFollowUpTimers();
    lastWindowScrollTarget = null;
    window.requestAnimationFrame(() => applyScrollAdjustment(targetEl));
    for (const delay of [140, 320, 480]) {
      const id = window.setTimeout(() => applyScrollAdjustment(targetEl), delay);
      followUpTimers.push(id);
    }
  };

  const handleFocusIn = (event: FocusEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!isEditableKeyboardElement(target)) return;

    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
      blurTimeoutId = null;
    }

    if (preKeyboardScrollY === null) {
      preKeyboardScrollY = window.scrollY;
    }

    focusedEditable = target;
    scheduleAdjustments(target);
  };

  const handleFocusOut = () => {
    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
    }
    blurTimeoutId = window.setTimeout(() => {
      blurTimeoutId = null;
      const active = document.activeElement;
      if (isEditableKeyboardElement(active)) {
        focusedEditable = active;
        scheduleAdjustments(active);
        return;
      }
      focusedEditable = null;
      clearFollowUpTimers();
      resetKeyboardInset(true);
    }, 180);
  };

  const handleViewportChange = () => {
    if (viewportRafId !== null) {
      window.cancelAnimationFrame(viewportRafId);
    }
    viewportRafId = window.requestAnimationFrame(() => {
      viewportRafId = null;
      const active = document.activeElement;
      if (isEditableKeyboardElement(active)) {
        focusedEditable = active;
        applyScrollAdjustment(active);
        return;
      }

      const vv = window.visualViewport;
      const metrics = computeKeyboardMetrics({
        layoutHeight: window.innerHeight,
        visualHeight: vv?.height,
        visualOffsetTop: vv?.offsetTop,
        isTouchOrCompact: isTouchOrCompactEnvironment(),
        hasFocusedEditable: false,
      });

      if (!metrics.keyboardActive && !focusedEditable) {
        resetKeyboardInset(true);
      }
    });
  };

  document.addEventListener('focusin', handleFocusIn, true);
  document.addEventListener('focusout', handleFocusOut, true);
  window.visualViewport?.addEventListener('resize', handleViewportChange);
  window.visualViewport?.addEventListener('scroll', handleViewportChange);
  window.addEventListener('resize', handleViewportChange);

  return () => {
    document.removeEventListener('focusin', handleFocusIn, true);
    document.removeEventListener('focusout', handleFocusOut, true);
    window.visualViewport?.removeEventListener('resize', handleViewportChange);
    window.visualViewport?.removeEventListener('scroll', handleViewportChange);
    window.removeEventListener('resize', handleViewportChange);
    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
    }
    if (viewportRafId !== null) {
      window.cancelAnimationFrame(viewportRafId);
    }
    clearFollowUpTimers();
    resetKeyboardInset(false);
  };
}
