import {
  playCard,
  setMatchPremove,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
  type EngineSuit,
} from '../game/biscaEngine';

export type HandSortMode = 'deal' | 'strength';

const SUIT_ORDER: Record<EngineSuit, number> = {
  denari: 4,
  coppe: 3,
  spade: 2,
  bastoni: 1,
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
      return aAceDenari ? -1 : 1;
    }
    const suitDiff = SUIT_ORDER[b.suit] - SUIT_ORDER[a.suit];
    if (suitDiff !== 0) return suitDiff;
    return b.rank - a.rank;
  });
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
    return {
      overlapPx,
      items: Array.from({ length: count }, (_, idx) => ({
        overlapPx: idx === 0 ? 0 : overlapPx,
        rotateDeg: 0,
        archPx: 0,
      })),
    };
  }

  // Fit comfortably inside 360px phones (~326px inner dock width) while keeping cards tappable.
  const overlapMap: Record<number, number> = {
    4: 24,
    5: 40,
    6: 50,
    7: 58,
    8: 64,
  };
  const baseOverlap = overlapMap[count] ?? requiredOverlap;
  const overlapPx = Math.min(72, Math.max(baseOverlap, requiredOverlap));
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

export function getTrickCompleteTimings(hasLiveStamps: boolean): {
  collectDelayMs: number;
  advanceDelayMs: number;
} {
  const extraPauseMs = hasLiveStamps ? 2000 : 0;
  return {
    collectDelayMs: 800 + extraPauseMs,
    advanceDelayMs: 1150 + extraPauseMs,
  };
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

export interface ConfirmPremoveResult {
  nextState: BiscaMatchState;
  playedImmediately: boolean;
}

export function applyConfirmPremoveTransition(
  current: BiscaMatchState,
  params: {
    actorId: string;
    cardId: string;
    aceChoice?: AceDenariChoice;
    expectedRound: number;
    isBidPauseActive?: boolean;
  }
): ConfirmPremoveResult | null {
  if (
    (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') ||
    current.roundIndex !== params.expectedRound
  ) {
    return null;
  }

  const actor = current.players.find((p) => p.id === params.actorId);
  if (!actor || actor.eliminated || actor.hand.length <= 1) {
    return null;
  }
  if (!actor.hand.some((c) => c.id === params.cardId)) {
    return null;
  }

  if (
    current.phase === 'PLAYING' &&
    current.players[current.turnIndex]?.id === params.actorId
  ) {
    if (params.isBidPauseActive) {
      return null;
    }
    try {
      return {
        nextState: playCard(current, params.actorId, params.cardId, params.aceChoice),
        playedImmediately: true,
      };
    } catch {
      return null;
    }
  }

  try {
    return {
      nextState: setMatchPremove(current, params.actorId, params.cardId, params.aceChoice),
      playedImmediately: false,
    };
  } catch {
    return null;
  }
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
  if (typeof navigator.vibrate !== 'function') return false;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return isCoarsePointer || window.innerWidth < 640;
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
  key: string;
  code?: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  targetTagName?: string | null;
  isContentEditable?: boolean;
}): boolean {
  const {
    screen,
    key,
    code,
    repeat = false,
    metaKey = false,
    ctrlKey = false,
    altKey = false,
    targetTagName,
    isContentEditable = false,
  } = params;

  if (screen !== 'TITLE' && screen !== 'LOBBY') return false;
  if (repeat || metaKey || ctrlKey || altKey) return false;
  const isSpace = code === 'Space' || key === ' ';
  if (!isSpace) return false;
  if (isContentEditable) return false;

  const upperTag = (targetTagName ?? '').toUpperCase();
  if (upperTag === 'INPUT' || upperTag === 'TEXTAREA' || upperTag === 'SELECT') {
    return false;
  }

  return true;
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
}): { nextState: BiscaMatchState; mode: 'played' | 'premoved' } | null {
  const {
    current,
    actorId,
    cardId,
    expectedRound,
    aceChoice,
    canceled = false,
    playDirectlyIfMyTurn = true,
  } = params;

  if (canceled) return null;
  if (current.roundIndex !== expectedRound) return null;
  if (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') return null;

  const actor = current.players.find((p) => p.id === actorId);
  if (!actor || actor.eliminated) return null;
  if (!actor.hand.some((c) => c.id === cardId)) return null;

  if (
    playDirectlyIfMyTurn &&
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
    nextState: setMatchPremove(current, actorId, cardId, aceChoice),
    mode: 'premoved',
  };
}

