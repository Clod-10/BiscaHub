import type { CardInstance, EngineSuit } from '../game/biscaEngine';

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
