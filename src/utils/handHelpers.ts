import {
  playCard,
  setMatchPremove,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
  type EngineSuit,
} from '../games/bisca/biscaEngine';

export type HandSortMode = 'deal' | 'strength';

const SUIT_ORDER: Record<EngineSuit, number> = {
  bastoni: 1,
  spade: 2,
  coppe: 3,
  denari: 4,
};

function isAssoDiDenari(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

export function sortHandCards(hand: CardInstance[], mode: HandSortMode): CardInstance[] {
  if (mode === 'deal' || hand.length <= 1) {
    return hand;
  }
  return [...hand].sort((a, b) => {
    const aAceDenari = isAssoDiDenari(a);
    const bAceDenari = isAssoDiDenari(b);
    if (aAceDenari !== bAceDenari) {
      return aAceDenari ? 1 : -1;
    }
    const suitDiff = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    return a.rank - b.rank;
  });
}

export function getOpponentVisibleHand(
  hand: CardInstance[],
  isGhostViewActive: boolean
): CardInstance[] {
  return isGhostViewActive ? sortHandCards(hand, 'strength') : hand;
}

export interface MobileFanStyle {
  overlapPx: number;
  rotateDeg: number;
  archPx: number;
}

export function getMobileFanMetrics(
  count: number,
  maxWidthPx: number = 326
): {
  overlapPx: number;
  items: MobileFanStyle[];
} {
  if (count <= 1) {
    return {
      overlapPx: 0,
      items: Array.from({ length: count }, () => ({
        overlapPx: 0,
        rotateDeg: 0,
        archPx: 0,
      })),
    };
  }

  const cardWidth = 96;
  const requiredOverlap = Math.max(
    0,
    Math.ceil((count * cardWidth - maxWidthPx) / Math.max(1, count - 1))
  );

  if (count <= 3) {
    const overlapPx = count * cardWidth <= maxWidthPx ? 0 : requiredOverlap;
    const subtleAngle = count === 2 ? 1.8 : 2.4;
    const center = (count - 1) / 2;
    return {
      overlapPx,
      items: Array.from({ length: count }, (_, idx) => {
        const norm = center === 0 ? 0 : (idx - center) / center;
        return {
          overlapPx: idx === 0 ? 0 : overlapPx,
          rotateDeg: Number((norm * subtleAngle).toFixed(2)),
          archPx: Math.round(norm * norm * 3),
        };
      }),
    };
  }

  // Fit comfortably inside phones while keeping 4-5 card rows uncluttered and 6+ fallback compact.
  const overlapMap: Record<number, number> = {
    6: 50,
    7: 58,
    8: 64,
  };
  const overlapPx =
    count <= 5
      ? Math.min(72, requiredOverlap)
      : Math.min(72, Math.max(overlapMap[count] ?? requiredOverlap, requiredOverlap));
  const maxAngle = count >= 7 ? 3.5 : 3;
  const center = (count - 1) / 2;

  const items = Array.from({ length: count }, (_, idx) => {
    const norm = center === 0 ? 0 : (idx - center) / center; // -1..1
    return {
      overlapPx: idx === 0 ? 0 : overlapPx,
      rotateDeg: Number((norm * maxAngle).toFixed(2)),
      archPx: Math.round(norm * norm * 6),
    };
  });

  return { overlapPx, items };
}

export interface MobileHandRow {
  cards: CardInstance[];
  metrics: {
    overlapPx: number;
    items: MobileFanStyle[];
  };
}

/**
 * Splits mobile hand into balanced curved rows across all card counts:
 * - 1..5 cards: single spacious curved fan row
 * - 6..10 cards: 2 balanced overlapping rows (3+3, 4+3, 4+4, 5+4, 5+5)
 *   so cards remain easy to read and tap on Android apps and mobile browsers.
 */
export function buildMobileHandRows(
  hand: readonly CardInstance[],
  maxWidthPx: number = 326
): MobileHandRow[] {
  if (hand.length === 0) return [];
  if (hand.length <= 5) {
    return [
      {
        cards: [...hand],
        metrics: getMobileFanMetrics(hand.length, maxWidthPx),
      },
    ];
  }
  const topCount = Math.ceil(hand.length / 2);
  const topRow = hand.slice(0, topCount);
  const bottomRow = hand.slice(topCount);
  return [
    {
      cards: topRow,
      metrics: getMobileFanMetrics(topRow.length, maxWidthPx),
    },
    {
      cards: bottomRow,
      metrics: getMobileFanMetrics(bottomRow.length, maxWidthPx),
    },
  ];
}

export interface SwipeDragResult {
  x: number;
  y: number;
  rot: number;
  active: boolean;
  shouldPlay: boolean;
}

export function getSwipeTowardCenterOffset(params: {
  dx: number;
  dy: number;
  cardCenterX: number;
  viewportCenterX: number;
}): SwipeDragResult {
  const { dx, dy, cardCenterX, viewportCenterX } = params;
  const isUpwardMotion = dy < -8 && dy < -Math.abs(dx) * 0.45;
  if (!isUpwardMotion) {
    return { x: 0, y: 0, rot: 0, active: false, shouldPlay: false };
  }

  const y = Math.max(-84, dy);
  const progress = Math.min(1, Math.abs(y) / 68);
  const toCenterX = viewportCenterX - cardCenterX;
  const rawX = dx * 0.35 + toCenterX * 0.55 * progress;
  const x = Math.round(Math.max(-110, Math.min(110, rawX)));
  const rot = Number(Math.max(-10, Math.min(10, (x / 110) * 8)).toFixed(2));
  const shouldPlay = dy <= -32 && dy < -Math.abs(dx) * 0.45;

  return { x, y, rot, active: true, shouldPlay };
}

export function getTrickCompleteTimings(
  hasLiveStamps: boolean,
  isFinalTrickOfRound: boolean = false
): {
  collectDelayMs: number;
  advanceDelayMs: number;
} {
  const extraPauseMs = hasLiveStamps ? 2000 : 0;
  const baseCollectDelayMs = 800 + extraPauseMs;
  const baseAdvanceDelayMs = 1150 + extraPauseMs;

  if (!isFinalTrickOfRound) {
    return {
      collectDelayMs: baseCollectDelayMs,
      advanceDelayMs: baseAdvanceDelayMs,
    };
  }

  return {
    collectDelayMs: Math.max(1650, baseCollectDelayMs),
    advanceDelayMs: Math.max(2000, baseAdvanceDelayMs),
  };
}

export function shouldPlayCountdownTick(params: {
  turnTimerSeconds: number;
  remainingSeconds: number;
  lastTickedSecond: number | null;
  isMyTurn: boolean;
  isBidPauseActive: boolean;
  isAutoLastCardTurn: boolean;
  isSubmittingBid?: boolean;
  phase: string;
}): boolean {
  if (params.turnTimerSeconds <= 0) return false;
  if (
    params.phase !== 'BIDDING' &&
    params.phase !== 'AUCTION' &&
    params.phase !== 'CALL_CARD' &&
    params.phase !== 'PLAYING'
  ) {
    return false;
  }
  if (
    !params.isMyTurn ||
    params.isBidPauseActive ||
    params.isAutoLastCardTurn ||
    params.isSubmittingBid
  ) {
    return false;
  }
  if (params.remainingSeconds < 1 || params.remainingSeconds > 5) return false;
  return params.lastTickedSecond !== params.remainingSeconds;
}

export function shouldTriggerPiccionatoParrotFlight(
  phase: string,
  trickAwards: readonly { kind: string }[],
  tableTrick: readonly { card: { suit: string; rank: number } }[]
): boolean {
  if (phase !== 'TRICK_COMPLETE') return false;
  if (!trickAwards.some((ev) => ev.kind === 'piccionato')) return false;
  return tableTrick.some((play) => play.card.suit === 'denari' && play.card.rank === 1);
}

export function shouldAceDenariShowParrotFled(params: {
  phase: string;
  hasPiccionatoStampVisible: boolean;
  flightTrickSig: string | null | undefined;
  currentTrickSig: string;
}): boolean {
  return (
    params.phase === 'TRICK_COMPLETE' &&
    params.hasPiccionatoStampVisible &&
    Boolean(params.flightTrickSig) &&
    params.flightTrickSig === params.currentTrickSig
  );
}

export const PARROT_FLIGHT_DURATION_MS = 2800;

export interface ParrotFlightFrame {
  progress: number;
  x: number;
  y: number;
  scale: number;
  rotateDeg: number;
  opacity: number;
  flapScaleX: number;
  flapScaleY: number;
  flapOffsetY: number;
  flapTiltDeg: number;
}

function evalCubicBezier1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const inv = 1 - t;
  return (
    inv * inv * inv * p0 +
    3 * inv * inv * t * p1 +
    3 * inv * t * t * p2 +
    t * t * t * p3
  );
}

export function evaluateParrotFlightFrame(
  elapsedMs: number,
  params: {
    startX: number;
    startY: number;
    startScale: number;
    viewportWidth: number;
    viewportHeight: number;
    durationMs?: number;
  }
): ParrotFlightFrame {
  const durationMs = Math.max(1, params.durationMs ?? PARROT_FLIGHT_DURATION_MS);
  const t = Math.max(0, Math.min(1, elapsedMs / durationMs));

  // Smooth C^inf time progression: energetic launch off the card easing into a calm glide
  const u = 0.35 * t + 0.65 * (1 - (1 - t) * (1 - t));

  const dxEnd = Math.min(
    540,
    Math.max(240, (params.viewportWidth - params.startX) * 0.72 + 120)
  );
  const dyEnd = -Math.max(220, Math.min(340, params.startY * 0.78 + 70));

  // Continuous forward-right ascending arc (matching Cotton's right-facing sprite)
  const bezierX = evalCubicBezier1D(0, 0.12 * dxEnd, 0.58 * dxEnd, dxEnd, u);
  const bezierY = evalCubicBezier1D(0, 0.52 * dyEnd, 0.74 * dyEnd, dyEnd, u);
  const thermalSoarY = -Math.sin(u * Math.PI * 2) * 8 * Math.sin(u * Math.PI);

  const scale = evalCubicBezier1D(params.startScale, 1.28, 1.04, 0.72, t);
  const rotateDeg = -4 + 14 * Math.sin(t * Math.PI) * (1 - t) - 10 * t * t;

  let opacity = 1;
  if (t > 0.76) {
    const fadeT = (t - 0.76) / 0.24;
    // Smoothstep fade out
    opacity = Math.max(0, 1 - fadeT * fadeT * (3 - 2 * fadeT));
  }

  // Integrated dynamic wingbeat frequency: rapid burst at takeoff (6.0Hz) settling to glide (3.2Hz)
  const durationSec = durationMs / 1000;
  const flapPhase = 2 * Math.PI * durationSec * (6.0 * t - 1.4 * t * t);
  const wingBeat = 0.5 * (1 - Math.cos(flapPhase));

  return {
    progress: t,
    x: Number(bezierX.toFixed(2)),
    y: Number((bezierY + thermalSoarY).toFixed(2)),
    scale: Number(scale.toFixed(4)),
    rotateDeg: Number(rotateDeg.toFixed(2)),
    opacity: Number(opacity.toFixed(4)),
    flapScaleX: Number((1 + 0.055 * wingBeat).toFixed(4)),
    flapScaleY: Number((1 - 0.135 * wingBeat).toFixed(4)),
    flapOffsetY: Number((3.4 * wingBeat).toFixed(2)),
    flapTiltDeg: Number((-3.2 + 6.8 * wingBeat).toFixed(2)),
  };
}

export const LEGGE_IVAN_ENTER_MS = 550;
export const LEGGE_IVAN_HOLD_MS = 2000;
export const LEGGE_IVAN_EXIT_MS = 550;
export const LEGGE_IVAN_OVERLAY_DURATION_MS =
  LEGGE_IVAN_ENTER_MS + LEGGE_IVAN_HOLD_MS + LEGGE_IVAN_EXIT_MS;

export const LEGGE_IVAN_SPRITE_FRAME_COUNT = 4;
export const LEGGE_IVAN_SPRITE_FRAME_MS = 140;
export const LEGGE_IVAN_SPRITE_SEQUENCE = [0, 1, 2, 3, 3, 2, 1] as const;

export interface LeggeIvanPeekFrame {
  progress: number;
  phase: 'enter' | 'hold' | 'exit' | 'done';
  x: number;
  y: number;
  scale: number;
  rotateDeg: number;
  opacity: number;
  spriteFrameIndex: number;
  animOffsetX: number;
  animOffsetY: number;
  animScaleX: number;
  animScaleY: number;
  animTiltDeg: number;
}

/**
 * Evaluates a smooth center-screen Legge Ivan slide animation:
 * slides in from off-screen left (`enterMs`) to center viewport (`x = 0`),
 * holds steady for `holdMs` (2s) while `spriteFrameIndex` advances through the 4x1 sprite sheet
 * via requestAnimationFrame (driving real body/arm/cutlass/wink motion on all browsers/WebViews),
 * and slides cleanly back out left (`exitMs`).
 */
export function evaluateLeggeIvanPeekFrame(
  elapsedMs: number,
  options?: {
    viewportWidth?: number;
    enterMs?: number;
    holdMs?: number;
    exitMs?: number;
  }
): LeggeIvanPeekFrame {
  const viewportWidth = Math.max(320, options?.viewportWidth ?? 1280);
  const offscreenX = -Math.round(viewportWidth * 0.5 + 200);
  const enterMs = Math.max(1, options?.enterMs ?? LEGGE_IVAN_ENTER_MS);
  const holdMs = Math.max(0, options?.holdMs ?? LEGGE_IVAN_HOLD_MS);
  const exitMs = Math.max(1, options?.exitMs ?? LEGGE_IVAN_EXIT_MS);
  const totalMs = enterMs + holdMs + exitMs;
  const clampedElapsed = Math.max(0, Math.min(totalMs, elapsedMs));
  const progress = Number((clampedElapsed / totalMs).toFixed(4));

  if (clampedElapsed >= totalMs) {
    return {
      progress: 1,
      phase: 'done',
      x: offscreenX,
      y: 18,
      scale: 0.86,
      rotateDeg: -10,
      opacity: 0,
      spriteFrameIndex: 0,
      animOffsetX: 0,
      animOffsetY: 0,
      animScaleX: 1,
      animScaleY: 1,
      animTiltDeg: 0,
    };
  }

  const spriteStep =
    Math.floor(clampedElapsed / LEGGE_IVAN_SPRITE_FRAME_MS) % LEGGE_IVAN_SPRITE_SEQUENCE.length;
  const spriteFrameIndex = LEGGE_IVAN_SPRITE_SEQUENCE[spriteStep];

  if (clampedElapsed < enterMs) {
    const t = clampedElapsed / enterMs;
    const eased = 1 - Math.pow(1 - t, 3);
    return {
      progress,
      phase: 'enter',
      x: Number((offscreenX * (1 - eased)).toFixed(2)),
      y: Number((18 * (1 - eased)).toFixed(2)),
      scale: Number((0.86 + 0.14 * eased).toFixed(4)),
      rotateDeg: Number((-10 * (1 - eased)).toFixed(2)),
      opacity: Number(Math.min(1, t / 0.2).toFixed(4)),
      spriteFrameIndex,
      animOffsetX: 0,
      animOffsetY: 0,
      animScaleX: 1,
      animScaleY: 1,
      animTiltDeg: 0,
    };
  }

  if (clampedElapsed < enterMs + holdMs) {
    return {
      progress,
      phase: 'hold',
      x: 0,
      y: 0,
      scale: 1,
      rotateDeg: 0,
      opacity: 1,
      spriteFrameIndex,
      animOffsetX: 0,
      animOffsetY: 0,
      animScaleX: 1,
      animScaleY: 1,
      animTiltDeg: 0,
    };
  }

  const t = (clampedElapsed - enterMs - holdMs) / exitMs;
  const eased = Math.pow(t, 3);
  const opacity = t > 0.78 ? Math.max(0, 1 - (t - 0.78) / 0.22) : 1;
  return {
    progress,
    phase: 'exit',
    x: Number((offscreenX * eased).toFixed(2)),
    y: Number((18 * eased).toFixed(2)),
    scale: Number((1 - 0.14 * eased).toFixed(4)),
    rotateDeg: Number((-10 * eased).toFixed(2)),
    opacity: Number(opacity.toFixed(4)),
    spriteFrameIndex,
    animOffsetX: 0,
    animOffsetY: 0,
    animScaleX: 1,
    animScaleY: 1,
    animTiltDeg: 0,
  };
}

/**
 * Returns the round/hand overlay key when a Legge Ivan revival just triggered on
 * ROUND_SUMMARY in any supported game, or null otherwise.
 */
export function getLeggeIvanOverlayKey(params: {
  phase: string;
  roundIndex: number;
  latestEntry?: { leggeIvanTriggered?: boolean; roundNumber?: number; handNumber?: number } | null;
}): string | null {
  if (params.phase !== 'ROUND_SUMMARY' || !params.latestEntry?.leggeIvanTriggered) {
    return null;
  }
  const num = params.latestEntry.roundNumber ?? params.latestEntry.handNumber ?? params.roundIndex + 1;
  return `${params.roundIndex}:${num}`;
}

const VIBRATION_STORAGE_KEY = 'biscahub_vibrate_v1';

export function getSavedVibrationEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    const raw = window.localStorage.getItem(VIBRATION_STORAGE_KEY);
    return raw !== '0';
  } catch {
    return true;
  }
}

export function saveVibrationEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIBRATION_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage errors
  }
}

export function isMobileVibrationSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    const cap = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: { BiscaUpdater?: { vibrate?: (opts: { pattern: number[] }) => Promise<unknown> } };
        };
      }
    ).Capacitor;
    if (cap?.isNativePlatform?.()) {
      return true;
    }
  } catch {
    // Ignore Capacitor detection errors
  }
  if (typeof navigator.vibrate !== 'function') return false;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return isCoarsePointer || window.innerWidth < 640;
}

export function triggerMobileVibration(
  pattern: number | number[],
  amplitude?: number
): boolean {
  if (!isMobileVibrationSupported()) return false;
  const normalized = (Array.isArray(pattern) ? pattern : [pattern]).filter(
    (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
  );
  if (normalized.length === 0) return false;
  const safeAmplitude =
    typeof amplitude === 'number' && Number.isFinite(amplitude)
      ? Math.max(1, Math.min(255, Math.round(amplitude)))
      : undefined;

  // Prefer native Android Capacitor Vibrator plugin (works reliably even for async WebSocket
  // events like Ship Bell nudge where Chromium WebView blocks navigator.vibrate without a tap)
  try {
    const cap = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: {
            BiscaUpdater?: {
              vibrate?: (opts: { pattern: number[]; amplitude?: number }) => Promise<unknown>;
            };
          };
        };
      }
    ).Capacitor;
    if (cap?.isNativePlatform?.() && typeof cap.Plugins?.BiscaUpdater?.vibrate === 'function') {
      void Promise.resolve(
        cap.Plugins.BiscaUpdater.vibrate({
          pattern: normalized,
          ...(safeAmplitude !== undefined ? { amplitude: safeAmplitude } : {}),
        })
      ).catch(() => {
        try {
          navigator.vibrate?.(normalized);
        } catch {
          // Ignore fallback errors
        }
      });
      return true;
    }
  } catch {
    // Fall through to Web Vibration API
  }

  try {
    if (typeof navigator.vibrate === 'function') {
      return Boolean(navigator.vibrate(normalized));
    }
  } catch {
    // Ignore vibration errors
  }
  return false;
}

export const BID_BALANCE_BANNER_DURATION_MS = 5000;

export function shouldShowBidBalanceBanner(cardsCount: number): boolean {
  return cardsCount > 1;
}

export function shouldPlayHomepageThemeMusic(params: {
  screen: 'TITLE' | 'LOBBY' | 'PLAYING';
  matchPhase?: string | null;
}): boolean {
  return (
    params.screen === 'TITLE' ||
    params.screen === 'LOBBY' ||
    (params.screen === 'PLAYING' && params.matchPhase === 'GAME_OVER')
  );
}

export function shouldToggleMusicOnKeydown(params: {
  screen: 'TITLE' | 'LOBBY' | 'PLAYING';
  matchPhase?: string | null;
  key: string;
  code?: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  targetTagName?: string | null;
  targetRole?: string | null;
  isContentEditable?: boolean;
  isMobile?: boolean;
  hasOpenDialog?: boolean;
}): boolean {
  const {
    screen,
    matchPhase = null,
    key,
    code,
    repeat = false,
    metaKey = false,
    ctrlKey = false,
    altKey = false,
    targetTagName,
    targetRole,
    isContentEditable = false,
    isMobile = false,
    hasOpenDialog = false,
  } = params;

  if (isMobile) return false;
  if (hasOpenDialog) return false;
  if (!shouldPlayHomepageThemeMusic({ screen, matchPhase })) return false;
  if (repeat || metaKey || ctrlKey || altKey) return false;
  const isSpace = code === 'Space' || key === ' ';
  if (!isSpace) return false;
  if (isContentEditable) return false;

  const upperTag = (targetTagName ?? '').toUpperCase();
  if (
    upperTag === 'INPUT' ||
    upperTag === 'TEXTAREA' ||
    upperTag === 'SELECT' ||
    upperTag === 'BUTTON' ||
    upperTag === 'A'
  ) {
    return false;
  }
  const lowerRole = (targetRole ?? '').toLowerCase();
  if (
    lowerRole === 'textbox' ||
    lowerRole === 'searchbox' ||
    lowerRole === 'combobox' ||
    lowerRole === 'button' ||
    lowerRole === 'switch' ||
    lowerRole === 'tab' ||
    lowerRole === 'menuitem' ||
    lowerRole === 'checkbox' ||
    lowerRole === 'radio' ||
    lowerRole === 'link'
  ) {
    return false;
  }

  return true;
}

export const MAX_REACTIONS_PER_ROUND = 3;

export function hasRemainingRoundReactionQuota(
  countsByPlayer: Readonly<Record<string, number>> | undefined,
  playerId: string,
  maxPerRound: number = MAX_REACTIONS_PER_ROUND
): boolean {
  if (!countsByPlayer) return true;
  return (countsByPlayer[playerId] ?? 0) < maxPerRound;
}

export interface PirateQuickReaction {
  emoji: string;
  text: string;
}

export const AUTO_BID_REACTIONS: Readonly<Record<number, PirateQuickReaction>> = {
  0: { emoji: '🧐', text: 'Tarallo' },
  1: { emoji: '🫥', text: 'Mezzo Soldato' },
  2: { emoji: '🫡', text: 'Soldato Desmond' },
  3: { emoji: '🫡🫡🫡', text: 'Famiglia Desmond' },
};

export const PIRATE_QUICK_REACTIONS: readonly PirateQuickReaction[] = [
  { emoji: '🦜', text: 'Attonnato!' },
  { emoji: '😊', text: 'Godo!' },
  { emoji: '😏', text: 'Lo zì...' },
  { emoji: '😭', text: 'Stai a fa il bambino' },
  { emoji: '🤬', text: 'JAMOOOO' },
  { emoji: '🍺', text: 'Beers?' },
  { emoji: '🐍', text: 'Serpiente!' },
  { emoji: '😢', text: 'Gni gni gni' },
];

export const TRESSETTE_QUICK_REACTIONS: readonly PirateQuickReaction[] = [
  { emoji: '🚪', text: 'Busso' },
  { emoji: '🦅', text: 'Secco!' },
  { emoji: '🪵', text: 'Stecco!' },
  { emoji: '😊', text: 'Godo!' },
  { emoji: '😏', text: 'Lo zì...' },
  { emoji: '😭', text: 'Stai a fa il bambino' },
  { emoji: '🤬', text: 'JAMOOOO' },
  { emoji: '🍺', text: 'Beers?' },
  { emoji: '😢', text: 'Gni gni gni' },
];

export const BRISCOLA_QUICK_REACTIONS: readonly PirateQuickReaction[] = [
  { emoji: '💰', text: 'Carica!' },
  { emoji: '🪶', text: 'Liscia!' },
  { emoji: '📢', text: 'Chiamo!' },
  { emoji: '💥', text: 'Fallo cascà!' },
  { emoji: '😊', text: 'Godo!' },
  { emoji: '😏', text: 'Lo zì...' },
  { emoji: '😭', text: 'Stai a fa il bambino' },
  { emoji: '🤬', text: 'JAMOOOO' },
  { emoji: '🍺', text: 'Beers?' },
  { emoji: '🐍', text: 'Serpiente!' },
  { emoji: '😢', text: 'Gni gni gni' },
];

export interface OpponentGridSlot {
  gridClass: string;
  popoverAlign: 'left' | 'center' | 'right';
  ringOrder: number;
}

export interface CounterClockwiseOpponentLayout {
  gridColsClass: string;
  desktopSingleRow: boolean;
  compactDesktop: boolean;
  slots: OpponentGridSlot[];
}

/**
 * Computes responsive grid placement for opponents [opp_0 .. opp_{k-1}] where
 * counter-clockwise turn order from the bottom human seat proceeds:
 * Human (bottom) -> opp_{k-1} (right) -> ... -> opp_0 (left) -> Human (bottom).
 */
export function getCounterClockwiseOpponentLayout(
  opponentCount: number
): CounterClockwiseOpponentLayout {
  if (opponentCount <= 1) {
    return {
      gridColsClass: 'grid-cols-1 max-w-[180px] mx-auto w-full',
      desktopSingleRow: true,
      compactDesktop: false,
      slots: Array.from({ length: opponentCount }, () => ({
        gridClass: '',
        popoverAlign: 'center',
        ringOrder: 0,
      })),
    };
  }
  if (opponentCount === 2) {
    return {
      gridColsClass: 'grid-cols-2',
      desktopSingleRow: true,
      compactDesktop: false,
      slots: [
        { gridClass: '', popoverAlign: 'left', ringOrder: 1 },
        { gridClass: '', popoverAlign: 'right', ringOrder: 0 },
      ],
    };
  }
  if (opponentCount === 3) {
    return {
      gridColsClass: 'grid-cols-3',
      desktopSingleRow: true,
      compactDesktop: false,
      slots: [
        { gridClass: '', popoverAlign: 'left', ringOrder: 2 },
        { gridClass: '', popoverAlign: 'center', ringOrder: 1 },
        { gridClass: '', popoverAlign: 'right', ringOrder: 0 },
      ],
    };
  }
  if (opponentCount === 4) {
    // 5 players: top center [opp_1, opp_2], lower flanks [opp_0 left, opp_3 right]
    return {
      gridColsClass: 'grid-cols-6',
      desktopSingleRow: true,
      compactDesktop: false,
      slots: [
        { gridClass: 'col-start-1 row-start-2 col-span-2', popoverAlign: 'left', ringOrder: 3 },
        { gridClass: 'col-start-2 row-start-1 col-span-2', popoverAlign: 'left', ringOrder: 2 },
        { gridClass: 'col-start-4 row-start-1 col-span-2', popoverAlign: 'right', ringOrder: 1 },
        { gridClass: 'col-start-5 row-start-2 col-span-2', popoverAlign: 'right', ringOrder: 0 },
      ],
    };
  }
  if (opponentCount === 5) {
    // 6 players: top row [opp_1, opp_2, opp_3], lower flanks [opp_0 left, opp_4 right]
    return {
      gridColsClass: 'grid-cols-6',
      desktopSingleRow: true,
      compactDesktop: true,
      slots: [
        { gridClass: 'col-start-1 row-start-2 col-span-2', popoverAlign: 'left', ringOrder: 4 },
        { gridClass: 'col-start-1 row-start-1 col-span-2', popoverAlign: 'left', ringOrder: 3 },
        { gridClass: 'col-start-3 row-start-1 col-span-2', popoverAlign: 'center', ringOrder: 2 },
        { gridClass: 'col-start-5 row-start-1 col-span-2', popoverAlign: 'right', ringOrder: 1 },
        { gridClass: 'col-start-5 row-start-2 col-span-2', popoverAlign: 'right', ringOrder: 0 },
      ],
    };
  }
  if (opponentCount === 6) {
    // 7 players: top row [opp_1, opp_2, opp_3, opp_4], lower flanks [opp_0 left, opp_5 right]
    return {
      gridColsClass: 'grid-cols-4',
      desktopSingleRow: true,
      compactDesktop: true,
      slots: [
        { gridClass: 'col-start-1 row-start-2', popoverAlign: 'left', ringOrder: 5 },
        { gridClass: 'col-start-1 row-start-1', popoverAlign: 'left', ringOrder: 4 },
        { gridClass: 'col-start-2 row-start-1', popoverAlign: 'center', ringOrder: 3 },
        { gridClass: 'col-start-3 row-start-1', popoverAlign: 'center', ringOrder: 2 },
        { gridClass: 'col-start-4 row-start-1', popoverAlign: 'right', ringOrder: 1 },
        { gridClass: 'col-start-4 row-start-2', popoverAlign: 'right', ringOrder: 0 },
      ],
    };
  }
  // 8 players (7 opponents): top [opp_2, opp_3, opp_4], mid flanks [opp_1, opp_5], lower flanks [opp_0, opp_6]
  return {
    gridColsClass: 'grid-cols-6',
    desktopSingleRow: true,
    compactDesktop: true,
    slots: [
      { gridClass: 'col-start-1 row-start-3 col-span-2', popoverAlign: 'left', ringOrder: 6 },
      { gridClass: 'col-start-1 row-start-2 col-span-2', popoverAlign: 'left', ringOrder: 5 },
      { gridClass: 'col-start-1 row-start-1 col-span-2', popoverAlign: 'left', ringOrder: 4 },
      { gridClass: 'col-start-3 row-start-1 col-span-2', popoverAlign: 'center', ringOrder: 3 },
      { gridClass: 'col-start-5 row-start-1 col-span-2', popoverAlign: 'right', ringOrder: 2 },
      { gridClass: 'col-start-5 row-start-2 col-span-2', popoverAlign: 'right', ringOrder: 1 },
      { gridClass: 'col-start-5 row-start-3 col-span-2', popoverAlign: 'right', ringOrder: 0 },
    ],
  };
}

export function resolvePremoveConfirmationTransition(params: {
  current: BiscaMatchState;
  actorId: string;
  cardId: string;
  expectedRound: number;
  aceChoice?: AceDenariChoice;
  canceled?: boolean;
  playDirectlyIfMyTurn?: boolean;
  allowActiveTurnPremove?: boolean;
}): { nextState: BiscaMatchState; mode: 'played' | 'premoved' } | null {
  const {
    current,
    actorId,
    cardId,
    expectedRound,
    aceChoice,
    canceled = false,
    playDirectlyIfMyTurn = true,
    allowActiveTurnPremove = false,
  } = params;

  if (canceled) return null;
  if (current.roundIndex !== expectedRound) return null;
  if (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') return null;

  const actor = current.players.find((p) => p.id === actorId);
  if (!actor || actor.eliminated) return null;
  if (!actor.hand.some((c) => c.id === cardId)) return null;

  if (
    playDirectlyIfMyTurn &&
    !allowActiveTurnPremove &&
    current.phase === 'PLAYING' &&
    current.players[current.turnIndex]?.id === actorId
  ) {
    return {
      nextState: playCard(current, actorId, cardId, aceChoice),
      mode: 'played',
    };
  }

  if (actor.hand.length <= 1) return null;

  return {
    nextState: setMatchPremove(
      current,
      actorId,
      cardId,
      aceChoice,
      allowActiveTurnPremove ? { allowActiveTurn: true } : undefined
    ),
    mode: 'premoved',
  };
}

export type GameTableKeyAction =
  | { type: 'noop' }
  | { type: 'select_ace_draft'; choice: AceDenariChoice }
  | { type: 'confirm_ace'; choice: AceDenariChoice }
  | { type: 'cancel_ace' }
  | { type: 'select_bid_draft'; value: number | null }
  | { type: 'confirm_bid'; value: number }
  | { type: 'select_card'; cardId: string | null }
  | { type: 'confirm_card'; cardId: string }
  | { type: 'close_reactions' };

export function resolveGameTableKeyAction(params: {
  key: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  targetTagName?: string | null;
  isContentEditable?: boolean;
  modalBlocked: boolean;
  pendingAceCardId: string | null;
  aceDraftChoice: AceDenariChoice | null;
  isHumanTurnToBid: boolean;
  isBidSubmitting: boolean;
  cardsCount: number;
  forbiddenBid: number | null;
  keyboardBidDraft: number | null;
  canPlayOrPremove: boolean;
  interactiveCardIds: readonly string[];
  selectedCardId: string | null;
  reactionsOpen: boolean;
}): GameTableKeyAction {
  const {
    key,
    repeat = false,
    metaKey = false,
    ctrlKey = false,
    altKey = false,
    targetTagName,
    isContentEditable = false,
    modalBlocked,
    pendingAceCardId,
    aceDraftChoice,
    isHumanTurnToBid,
    isBidSubmitting,
    cardsCount,
    forbiddenBid,
    keyboardBidDraft,
    canPlayOrPremove,
    interactiveCardIds,
    selectedCardId,
    reactionsOpen,
  } = params;

  if (repeat || metaKey || ctrlKey || altKey || isContentEditable) {
    return { type: 'noop' };
  }
  const upperTag = (targetTagName ?? '').toUpperCase();
  if (upperTag === 'INPUT' || upperTag === 'TEXTAREA' || upperTag === 'SELECT') {
    return { type: 'noop' };
  }
  if ((upperTag === 'BUTTON' || upperTag === 'A') && (key === 'Enter' || key === ' ')) {
    return { type: 'noop' };
  }
  if (modalBlocked) {
    return { type: 'noop' };
  }

  // 1. Asso di Denari MIN/MAX strategic modal (2-step safe: highlight then confirm or double-press)
  if (pendingAceCardId) {
    if (key === 'Escape') {
      return { type: 'cancel_ace' };
    }
    if (key === '1' || key === 'ArrowLeft') {
      if (key === '1' && aceDraftChoice === 'max') {
        return { type: 'confirm_ace', choice: 'max' };
      }
      return { type: 'select_ace_draft', choice: 'max' };
    }
    if (key === '2' || key === 'ArrowRight') {
      if (key === '2' && aceDraftChoice === 'min') {
        return { type: 'confirm_ace', choice: 'min' };
      }
      return { type: 'select_ace_draft', choice: 'min' };
    }
    if (key === 'Enter' && aceDraftChoice) {
      return { type: 'confirm_ace', choice: aceDraftChoice };
    }
    return { type: 'noop' };
  }

  // 2. Bidding phase (2-step safe: press digit / arrows to select, press Enter or repeat same digit to submit)
  if (isHumanTurnToBid && !isBidSubmitting) {
    if (key === 'Escape' && keyboardBidDraft !== null) {
      return { type: 'select_bid_draft', value: null };
    }
    if (/^[0-8]$/.test(key)) {
      const value = Number(key);
      if (value > cardsCount || value === forbiddenBid) {
        return { type: 'noop' };
      }
      if (keyboardBidDraft === value) {
        return { type: 'confirm_bid', value };
      }
      return { type: 'select_bid_draft', value };
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const legalBids: number[] = [];
      for (let n = 0; n <= cardsCount; n++) {
        if (n !== forbiddenBid) legalBids.push(n);
      }
      if (legalBids.length === 0) return { type: 'noop' };
      if (keyboardBidDraft === null || !legalBids.includes(keyboardBidDraft)) {
        return {
          type: 'select_bid_draft',
          value: key === 'ArrowRight' ? legalBids[0] : legalBids[legalBids.length - 1],
        };
      }
      const idx = legalBids.indexOf(keyboardBidDraft);
      const nextIdx =
        key === 'ArrowRight'
          ? (idx + 1) % legalBids.length
          : (idx - 1 + legalBids.length) % legalBids.length;
      return { type: 'select_bid_draft', value: legalBids[nextIdx] };
    }
    if (key === 'Enter' && keyboardBidDraft !== null) {
      if (keyboardBidDraft <= cardsCount && keyboardBidDraft !== forbiddenBid) {
        return { type: 'confirm_bid', value: keyboardBidDraft };
      }
    }
    return { type: 'noop' };
  }

  // 3. Playing or Premove hand navigation (ArrowLeft/ArrowRight to select, Enter to confirm/play)
  if (canPlayOrPremove && interactiveCardIds.length > 0) {
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (!selectedCardId || !interactiveCardIds.includes(selectedCardId)) {
        return {
          type: 'select_card',
          cardId:
            key === 'ArrowRight'
              ? interactiveCardIds[0]
              : interactiveCardIds[interactiveCardIds.length - 1],
        };
      }
      const idx = interactiveCardIds.indexOf(selectedCardId);
      const nextIdx =
        key === 'ArrowRight'
          ? (idx + 1) % interactiveCardIds.length
          : (idx - 1 + interactiveCardIds.length) % interactiveCardIds.length;
      return { type: 'select_card', cardId: interactiveCardIds[nextIdx] };
    }
    if (key === 'Enter' && selectedCardId && interactiveCardIds.includes(selectedCardId)) {
      return { type: 'confirm_card', cardId: selectedCardId };
    }
    if (key === 'Escape' && selectedCardId) {
      return { type: 'select_card', cardId: null };
    }
  }

  if (key === 'Escape' && reactionsOpen) {
    return { type: 'close_reactions' };
  }

  return { type: 'noop' };
}

export function getDesktopHandContainerClass(cardCount: number): string {
  if (cardCount >= 7) {
    return 'hidden sm:grid sm:grid-cols-4 gap-2 pt-3 justify-items-center';
  }
  if (cardCount === 6) {
    return 'hidden sm:grid sm:grid-cols-3 gap-2 pt-3 justify-items-center';
  }
  return 'hidden sm:flex sm:flex-nowrap items-end justify-center xl:justify-end pt-4 pb-2';
}

export interface DesktopFanItemStyle {
  rotateDeg: number;
  archPx: number;
  marginLeftPx: number;
}

/**
 * Returns subtle curved-fan rotation, vertical arch, and horizontal spacing/overlap
 * for desktop single-row hands (2-5 cards) so 5 cards always fit in one clean arc.
 * Hands of 1 card or 6+ cards (which use a 2-row grid) remain completely flat.
 */
export function getDesktopFanMetrics(count: number): DesktopFanItemStyle[] {
  if (count <= 1 || count >= 6) {
    return Array.from({ length: Math.max(0, count) }, () => ({
      rotateDeg: 0,
      archPx: 0,
      marginLeftPx: 0,
    }));
  }
  const maxAngle = count === 2 ? 2.0 : count === 3 ? 3.0 : count === 4 ? 3.8 : 4.4;
  const maxArch = count === 2 ? 2 : count === 3 ? 4 : count === 4 ? 6 : 8;
  const marginBetween = count === 5 ? -18 : count === 4 ? -6 : count === 3 ? 6 : 8;
  const center = (count - 1) / 2;
  return Array.from({ length: count }, (_, idx) => {
    const norm = center === 0 ? 0 : (idx - center) / center; // -1..1
    return {
      rotateDeg: Number((norm * maxAngle).toFixed(2)),
      archPx: Math.round(norm * norm * maxArch),
      marginLeftPx: idx === 0 ? 0 : marginBetween,
    };
  });
}

export interface Point2D {
  x: number;
  y: number;
}

export interface BoxRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes a smooth, viewport-clamped (x, y) translation vector from the center trick box
 * toward the winning player's seat so collected tricks glide directly to the winner on any screen.
 */
export function computeTrickCollectionVector(
  winnerRect: BoxRectLike | null | undefined,
  trickRect: BoxRectLike | null | undefined,
  isHumanFallback: boolean,
  isCompactViewport: boolean = false
): Point2D {
  if (!winnerRect || !trickRect) {
    return { x: 0, y: isHumanFallback ? 68 : -64 };
  }
  const trickCx = trickRect.left + trickRect.width / 2;
  const trickCy = trickRect.top + trickRect.height / 2;
  const winnerCx = winnerRect.left + winnerRect.width / 2;
  const winnerCy = winnerRect.top + winnerRect.height / 2;

  const maxX = isCompactViewport ? 140 : 280;
  const maxUpY = isCompactViewport ? 115 : 185;
  const maxDownY = isCompactViewport ? 105 : 155;

  const rawDx = (winnerCx - trickCx) * 0.72;
  const rawDy = (winnerCy - trickCy) * 0.72;

  const x = Math.round(Math.max(-maxX, Math.min(maxX, rawDx)));
  const y = Math.round(Math.max(-maxUpY, Math.min(maxDownY, rawDy)));

  // Guarantee noticeable vertical/radial travel even if centers are close
  if (Math.abs(x) < 12 && Math.abs(y) < 18) {
    return { x, y: isHumanFallback ? 64 : -60 };
  }
  return { x, y };
}

/**
 * Computes a crisp starting offset (fromX, fromY) so each played card glides into the center trick
 * from the direction of the player's seat (bottom for human, top/flank for opponents).
 */
export function getCardFlightOrigin(
  seatRect: BoxRectLike | null | undefined,
  trickRect: BoxRectLike | null | undefined,
  isHumanFallback: boolean,
  isCompactViewport: boolean = false
): Point2D {
  if (!seatRect || !trickRect) {
    return { x: 0, y: isHumanFallback ? 42 : -36 };
  }
  const trickCx = trickRect.left + trickRect.width / 2;
  const trickCy = trickRect.top + trickRect.height / 2;
  const seatCx = seatRect.left + seatRect.width / 2;
  const seatCy = seatRect.top + seatRect.height / 2;

  const maxX = isCompactViewport ? 68 : 120;
  const maxY = isCompactViewport ? 52 : 82;

  const x = Math.round(Math.max(-maxX, Math.min(maxX, (seatCx - trickCx) * 0.34)));
  const y = Math.round(Math.max(-maxY, Math.min(maxY, (seatCy - trickCy) * 0.34)));

  if (Math.abs(x) < 8 && Math.abs(y) < 12) {
    return { x, y: isHumanFallback ? 36 : -32 };
  }
  return { x, y };
}

export interface CenterTrickDragUiState {
  isActive: boolean;
  promptText: string | null;
  highlightTarget: 'none' | 'empty_slot' | 'trick_zone';
}

/**
 * Resolves unified drag feedback for both Bisca and Tressette tables:
 * - Replaces the center turn label in-place (never overlaps with an absolute label).
 * - Highlights ONLY the empty card slot when tableTrick is empty (no double rectangle),
 *   or ONLY the outer trick zone once cards are already on the felt.
 */
export function getCenterTrickDragUiState(params: {
  isDragging: boolean;
  isReadyToPlay: boolean;
  phase: string;
  tableTrickLength: number;
  canPlayNow: boolean;
  canPremoveNow: boolean;
}): CenterTrickDragUiState {
  const isActive =
    params.isDragging &&
    ((params.canPlayNow && params.phase === 'PLAYING') ||
      (params.canPremoveNow &&
        (params.phase === 'PLAYING' || params.phase === 'TRICK_COMPLETE')));

  if (!isActive) {
    return {
      isActive: false,
      promptText: null,
      highlightTarget: 'none',
    };
  }

  const promptText = params.canPlayNow
    ? params.isReadyToPlay
      ? 'Rilascia per giocare'
      : 'Trascina verso il banco'
    : params.isReadyToPlay
      ? 'Rilascia per premove'
      : 'Trascina per premove';

  return {
    isActive: true,
    promptText,
    highlightTarget: params.tableTrickLength === 0 ? 'empty_slot' : 'trick_zone',
  };
}




