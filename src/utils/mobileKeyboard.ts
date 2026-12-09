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
    input.viewportTop + Math.round((input.viewportHeight - inputHeight) * 0.34);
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
  return isCoarsePointer;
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
  let adjustedElement: HTMLElement | null = null;
  let currentInsetPx = 0;
  let lastAppliedMetricsInsetPx = 0;
  let sawReportedKeyboardShrink = false;
  let adjustTimerId: number | null = null;
  let blurTimeoutId: number | null = null;
  let paddingContainer: HTMLElement | null = null;
  let previousContainerPaddingBottom = '';

  const rootStyle = document.documentElement.style;

  const getScrollBehavior = (): ScrollBehavior => {
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return prefersReduced ? 'auto' : 'smooth';
  };

  const clearAdjustTimer = () => {
    if (adjustTimerId !== null) {
      window.clearTimeout(adjustTimerId);
      adjustTimerId = null;
    }
  };

  const resetKeyboardInset = () => {
    currentInsetPx = 0;
    lastAppliedMetricsInsetPx = 0;
    sawReportedKeyboardShrink = false;
    rootStyle.setProperty('--keyboard-inset', '0px');
    if (paddingContainer) {
      paddingContainer.style.paddingBottom = previousContainerPaddingBottom;
      paddingContainer = null;
      previousContainerPaddingBottom = '';
    }
    adjustedElement = null;
  };

  const applySettledScrollAdjustment = (targetEl: HTMLElement, force = false) => {
    if (!document.contains(targetEl) || document.activeElement !== targetEl) return;
    if (!force && adjustedElement === targetEl) return;

    const vv = window.visualViewport;
    const metrics = computeKeyboardMetrics({
      layoutHeight: window.innerHeight,
      visualHeight: vv?.height,
      visualOffsetTop: vv?.offsetTop,
      isTouchOrCompact: isTouchOrCompactEnvironment(),
      hasFocusedEditable: true,
    });

    if (!metrics.keyboardActive) return;
    lastAppliedMetricsInsetPx = metrics.keyboardInsetPx;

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

      adjustedElement = targetEl;
      if (Math.abs(containerDelta) > 6) {
        scrollableAncestor.scrollBy({
          top: containerDelta,
          behavior: getScrollBehavior(),
        });
      }
      return;
    }

    const rect = targetEl.getBoundingClientRect();
    const deltaY = computeInputScrollAdjustment({
      inputTop: rect.top,
      inputBottom: rect.bottom,
      viewportTop: metrics.viewportTop,
      viewportHeight: metrics.effectiveViewportHeight,
      keyboardActive: true,
    });

    adjustedElement = targetEl;
    if (Math.abs(deltaY) > 6) {
      const targetScrollY = Math.max(0, Math.round(window.scrollY + deltaY));
      const baseScrollHeight = Math.max(
        document.documentElement.scrollHeight,
        document.body.scrollHeight
      ) - currentInsetPx;
      const currentMaxScroll = Math.max(0, baseScrollHeight - window.innerHeight);
      const neededInset = Math.max(0, targetScrollY - currentMaxScroll);
      if (neededInset !== currentInsetPx) {
        currentInsetPx = neededInset;
        rootStyle.setProperty('--keyboard-inset', `${neededInset}px`);
      }
      window.requestAnimationFrame(() => {
        if (document.activeElement !== targetEl) return;
        window.scrollTo({
          top: targetScrollY,
          behavior: getScrollBehavior(),
        });
      });
    }
  };

  const scheduleSettledAdjustment = (targetEl: HTMLElement, delayMs: number, force = false) => {
    clearAdjustTimer();
    adjustTimerId = window.setTimeout(() => {
      adjustTimerId = null;
      applySettledScrollAdjustment(targetEl, force);
    }, delayMs);
  };

  const isSelfManagedKeyboardTarget = (el: Element | null): boolean =>
    Boolean(el && typeof el.closest === 'function' && el.closest('[data-keyboard-managed="true"]'));

  const handleFocusIn = (event: FocusEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (isSelfManagedKeyboardTarget(target)) {
      focusedEditable = null;
      clearAdjustTimer();
      resetKeyboardInset();
      return;
    }
    if (!isEditableKeyboardElement(target)) return;

    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
      blurTimeoutId = null;
    }

    focusedEditable = target;
    adjustedElement = null;
    // Wait until the soft keyboard finishes rising before scrolling so mobile browsers never flash unpainted tiles
    scheduleSettledAdjustment(target, 300);
  };

  const handleFocusOut = () => {
    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
    }
    blurTimeoutId = window.setTimeout(() => {
      blurTimeoutId = null;
      const active = document.activeElement;
      if (isSelfManagedKeyboardTarget(active)) {
        focusedEditable = null;
        clearAdjustTimer();
        resetKeyboardInset();
        return;
      }
      if (isEditableKeyboardElement(active)) {
        focusedEditable = active;
        adjustedElement = null;
        scheduleSettledAdjustment(active, 240);
        return;
      }
      focusedEditable = null;
      clearAdjustTimer();
      resetKeyboardInset();
    }, 180);
  };

  const handleViewportResize = () => {
    const vv = window.visualViewport;
    const reportedInset = vv
      ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
      : 0;

    if (focusedEditable && document.activeElement === focusedEditable) {
      if (reportedInset > 48) {
        sawReportedKeyboardShrink = true;
        if (
          adjustedElement !== focusedEditable ||
          Math.abs(reportedInset - lastAppliedMetricsInsetPx) > 24
        ) {
          scheduleSettledAdjustment(focusedEditable, 90, true);
        }
      } else if (sawReportedKeyboardShrink) {
        // Soft keyboard dismissed (e.g. Android Back button) while input remained focused
        clearAdjustTimer();
        resetKeyboardInset();
      }
      return;
    }

    if (reportedInset <= 48 && !focusedEditable) {
      resetKeyboardInset();
    }
  };

  document.addEventListener('focusin', handleFocusIn, true);
  document.addEventListener('focusout', handleFocusOut, true);
  window.visualViewport?.addEventListener('resize', handleViewportResize);
  window.visualViewport?.addEventListener('scroll', handleViewportResize);

  return () => {
    document.removeEventListener('focusin', handleFocusIn, true);
    document.removeEventListener('focusout', handleFocusOut, true);
    window.visualViewport?.removeEventListener('resize', handleViewportResize);
    window.visualViewport?.removeEventListener('scroll', handleViewportResize);
    if (blurTimeoutId !== null) {
      window.clearTimeout(blurTimeoutId);
    }
    clearAdjustTimer();
    resetKeyboardInset();
  };
}
