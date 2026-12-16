import { SUIT_LABELS } from '../../data/deck';
import {
  getDesktopFanMetrics,
  getMobileFanMetrics,
  type DesktopFanItemStyle,
  type MobileFanStyle,
} from '../../utils/handHelpers';
import type { CardInstance, EngineSuit } from '../bisca/biscaEngine';
import {
  getLegalCardsForTressettePlay,
  isAssoDiBastoni,
  isFirstTrickBastoniRestricted,
  playTressetteCard,
  setTressettePremove,
  sortTressetteHand,
  type TressetteHandHistoryEntry,
  type TressetteHandPlayerResult,
  type TressetteMatchState,
  type TressettePlayedCard,
} from './tressetteEngine';

export type TressetteHandSortMode = 'suit' | 'power' | 'deal';

export const TRESSETTE_SORT_CYCLE: readonly TressetteHandSortMode[] = ['suit', 'power', 'deal'];

export function getNextTressetteSortMode(current: TressetteHandSortMode): TressetteHandSortMode {
  const idx = TRESSETTE_SORT_CYCLE.indexOf(current);
  return TRESSETTE_SORT_CYCLE[(idx + 1) % TRESSETTE_SORT_CYCLE.length];
}

export function getTressetteSortLabel(mode: TressetteHandSortMode): string {
  switch (mode) {
    case 'suit':
      return 'Per seme';
    case 'power':
      return 'Per forza';
    case 'deal':
      return 'Pescata';
  }
}

export function getTressetteSortShortLabel(mode: TressetteHandSortMode): string {
  switch (mode) {
    case 'suit':
      return 'Seme';
    case 'power':
      return 'Forza';
    case 'deal':
      return 'Pescata';
  }
}

export function formatTressetteSciacquoneCopy(params: {
  playerName: string;
  rawCardPoints: number;
  sciacquonePoints: number;
}): string {
  const resto = Math.max(0, params.sciacquonePoints - params.rawCardPoints);
  if (resto > 0) {
    const ptsWord = params.rawCardPoints === 1 ? 'punto' : 'punti';
    return `${params.playerName} totalizza ${params.rawCardPoints} ${ptsWord} + ${resto} di resto`;
  }
  const totalWord = params.sciacquonePoints === 1 ? 'punto' : 'punti';
  return `${params.playerName} totalizza ${params.sciacquonePoints} ${totalWord}`;
}

export function sortTressetteDisplayHand(
  hand: readonly CardInstance[],
  mode: TressetteHandSortMode
): CardInstance[] {
  if (mode === 'deal' || hand.length <= 1) {
    return [...hand];
  }
  return sortTressetteHand(hand, mode);
}

export interface TressetteMobileHandRow {
  cards: CardInstance[];
  metrics: {
    overlapPx: number;
    items: MobileFanStyle[];
  };
}

/**
 * Mobile hand layout tailored for 1..10 cards:
 * - 1..8 cards: single compact curved fan (identical comfort to Bisca)
 * - 9..10 cards (4-player Tressette start): 2 balanced curved rows (5+4 or 5+5)
 *   so every card remains spacious and easy to tap on 360px smartphones.
 */
export function buildTressetteMobileHandRows(
  hand: readonly CardInstance[],
  maxWidthPx: number = 326
): TressetteMobileHandRow[] {
  if (hand.length === 0) return [];
  if (hand.length <= 8) {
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

export interface TressetteDesktopHandLayout {
  containerClass: string;
  cardSize: 'md' | 'lg';
  fanMetrics: DesktopFanItemStyle[];
}

/**
 * Desktop hand layout supporting 1..10 cards cleanly:
 * - 1..5 cards: single curved arc with large cards
 * - 6 cards: 3x2 grid with large cards
 * - 7..8 cards: 4x2 grid with large cards
 * - 9..10 cards: 5x2 grid with medium cards so 10-card hands never overflow laptops
 */
export function getTressetteDesktopHandLayout(cardCount: number): TressetteDesktopHandLayout {
  if (cardCount >= 9) {
    return {
      containerClass: 'hidden sm:grid sm:grid-cols-5 gap-2 pt-2 justify-items-center',
      cardSize: 'md',
      fanMetrics: getDesktopFanMetrics(cardCount),
    };
  }
  if (cardCount >= 7) {
    return {
      containerClass: 'hidden sm:grid sm:grid-cols-4 gap-2 pt-3 justify-items-center',
      cardSize: 'lg',
      fanMetrics: getDesktopFanMetrics(cardCount),
    };
  }
  if (cardCount === 6) {
    return {
      containerClass: 'hidden sm:grid sm:grid-cols-3 gap-2 pt-3 justify-items-center',
      cardSize: 'lg',
      fanMetrics: getDesktopFanMetrics(cardCount),
    };
  }
  return {
    containerClass: 'hidden sm:flex sm:flex-nowrap items-end justify-center xl:justify-end pt-4 pb-2',
    cardSize: 'lg',
    fanMetrics: getDesktopFanMetrics(cardCount),
  };
}

export function getTressetteOpponentMobileOverlapClass(cardCount: number): string {
  if (cardCount >= 9) return '-space-x-[43px]';
  if (cardCount >= 8) return '-space-x-[41px]';
  if (cardCount >= 6) return '-space-x-10';
  if (cardCount === 5) return '-space-x-9';
  return '-space-x-8';
}

export function getTressetteOpponentDesktopOverlapClass(
  cardCount: number,
  compactDesktop: boolean
): string {
  if (compactDesktop) {
    if (cardCount >= 9) return '-space-x-[58px]';
    if (cardCount >= 6) return '-space-x-[54px]';
    if (cardCount === 5) return '-space-x-12';
    if (cardCount === 4) return '-space-x-10';
    return '-space-x-5';
  }
  if (cardCount >= 9) return '-space-x-[56px]';
  if (cardCount >= 8) return '-space-x-[52px]';
  if (cardCount >= 6) return '-space-x-12';
  if (cardCount === 5) return '-space-x-11';
  if (cardCount === 4) return '-space-x-8';
  return '-space-x-4';
}

export interface TressettePlayConstraintHint {
  kind: 'bastoni_blocked' | 'follow_suit';
  suit: EngineSuit;
  text: string;
}

/**
 * Returns a concise hint pill explaining why some cards in the player's hand are dimmed:
 * - Trick-1 Bastoni prohibition (opening or discarding)
 * - Mandatory follow-suit when the player holds cards of the lead suit
 */
export function getTressettePlayConstraintHint(params: {
  hand: readonly CardInstance[];
  tableTrick: readonly TressettePlayedCard[];
  trickIndex: number;
}): TressettePlayConstraintHint | null {
  const { hand, tableTrick, trickIndex } = params;
  if (hand.length <= 1) return null;

  if (isFirstTrickBastoniRestricted({ hand, tableTrick, trickIndex })) {
    if (tableTrick.length === 0) {
      return {
        kind: 'bastoni_blocked',
        suit: 'bastoni',
        text: '1ª presa: non puoi uscire a Bastoni',
      };
    }
    return {
      kind: 'bastoni_blocked',
      suit: 'bastoni',
      text: '1ª presa: vietato scartare Bastoni',
    };
  }

  if (tableTrick.length > 0) {
    const leadSuit = tableTrick[0].card.suit;
    const hasLeadSuit = hand.some((c) => c.suit === leadSuit);
    const hasOtherSuit = hand.some((c) => c.suit !== leadSuit);
    if (hasLeadSuit && hasOtherSuit) {
      return {
        kind: 'follow_suit',
        suit: leadSuit,
        text: `Rispondi a ${SUIT_LABELS[leadSuit]}`,
      };
    }
  }

  return null;
}

/**
 * Trick completion timing aligned with server `tressetteAdapter.ts`:
 * - Normal trick: 800ms collect, 1150ms advance
 * - Trick containing Asso di Bastoni (+11): 1450ms collect, 1850ms advance
 * - Final trick of the hand: >= 1650ms collect, >= 2000ms advance
 */
export function getTressetteTrickTimings(
  tableTrick: readonly TressettePlayedCard[],
  isFinalTrickOfHand: boolean
): {
  hasAssoDiBastoni: boolean;
  collectDelayMs: number;
  advanceDelayMs: number;
} {
  const hasAssoDiBastoni = tableTrick.some((t) => isAssoDiBastoni(t.card));
  const baseCollect = hasAssoDiBastoni ? 1450 : 800;
  const baseAdvance = hasAssoDiBastoni ? 1850 : 1150;

  if (!isFinalTrickOfHand) {
    return {
      hasAssoDiBastoni,
      collectDelayMs: baseCollect,
      advanceDelayMs: baseAdvance,
    };
  }

  return {
    hasAssoDiBastoni,
    collectDelayMs: Math.max(1650, baseCollect),
    advanceDelayMs: Math.max(2000, baseAdvance),
  };
}

export type TressetteScoreTone = 'safe' | 'caution' | 'warning' | 'danger';

export function getTressetteScoreTone(score: number, targetScore: number): TressetteScoreTone {
  const safeTarget = Math.max(1, targetScore);
  if (score >= safeTarget) return 'danger';
  if (score >= Math.ceil(safeTarget * 0.75)) return 'warning';
  if (score >= Math.ceil(safeTarget * 0.45)) return 'caution';
  return 'safe';
}

export function getTressetteScoreTextClass(tone: TressetteScoreTone): string {
  switch (tone) {
    case 'danger':
      return 'text-[#f87171] font-bold';
    case 'warning':
      return 'text-[#fb923c] font-semibold';
    case 'caution':
      return 'text-[#f5d078]';
    case 'safe':
      return 'text-[#6ee7b7]';
  }
}

/**
 * Resolves offline confirmation of a Tressette premove modal:
 * - If it is already the player's turn and the card is legal, plays it immediately.
 * - If it is already the player's turn and the card is illegal (follow-suit / Trick-1 Bastoni),
 *   returns null so the player must pick a legal card.
 * - Otherwise locks the premove when the player holds > 1 card.
 */
export function resolveTressettePremoveConfirmationTransition(params: {
  current: TressetteMatchState;
  actorId: string;
  cardId: string;
  expectedRound: number;
  canceled?: boolean;
  playDirectlyIfMyTurn?: boolean;
}): { mode: 'played' | 'premoved'; nextState: TressetteMatchState } | null {
  const {
    current,
    actorId,
    cardId,
    expectedRound,
    canceled = false,
    playDirectlyIfMyTurn = true,
  } = params;

  if (canceled) return null;
  if (
    (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') ||
    current.roundIndex !== expectedRound
  ) {
    return null;
  }

  const actor = current.players.find((p) => p.id === actorId);
  if (!actor || actor.isBot) return null;
  if (!actor.hand.some((c) => c.id === cardId)) return null;

  const isMyTurnNow =
    current.phase === 'PLAYING' && current.players[current.turnIndex]?.id === actorId;

  if (isMyTurnNow) {
    if (!playDirectlyIfMyTurn) return null;
    const legal = getLegalCardsForTressettePlay({
      hand: actor.hand,
      tableTrick: current.tableTrick,
      trickIndex: current.trickIndex,
    });
    if (!legal.some((c) => c.id === cardId)) {
      return null;
    }
    return {
      mode: 'played',
      nextState: playTressetteCard(current, actorId, cardId),
    };
  }

  if (actor.hand.length <= 1) return null;
  return {
    mode: 'premoved',
    nextState: setTressettePremove(current, actorId, cardId),
  };
}

export type TressetteKeyAction =
  | { type: 'select_card'; cardId: string | null }
  | { type: 'confirm_card'; cardId: string }
  | { type: 'close_reactions' }
  | { type: 'noop' };

export function resolveTressetteTableKeyAction(params: {
  key: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  targetTagName?: string | null;
  isContentEditable?: boolean;
  modalBlocked: boolean;
  canPlayOrPremove: boolean;
  interactiveCardIds: readonly string[];
  selectedCardId: string | null;
  reactionsOpen: boolean;
}): TressetteKeyAction {
  const {
    key,
    repeat,
    metaKey,
    ctrlKey,
    altKey,
    targetTagName,
    isContentEditable,
    modalBlocked,
    canPlayOrPremove,
    interactiveCardIds,
    selectedCardId,
    reactionsOpen,
  } = params;

  if (repeat || metaKey || ctrlKey || altKey || modalBlocked) {
    return { type: 'noop' };
  }

  const tag = (targetTagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isContentEditable) {
    return { type: 'noop' };
  }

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

export interface RankedTressetteHandRow {
  rank: number;
  result: TressetteHandPlayerResult;
}

/**
 * Orders hand summary rows by cumulative score ascending (lower is better),
 * preserving ties with standard competition ranking (1, 1, 3...).
 */
export function computeTressetteHandSummaryRows(
  entry: Pick<TressetteHandHistoryEntry, 'results'>
): RankedTressetteHandRow[] {
  const sorted = [...entry.results].sort((a, b) => {
    if (a.totalScoreAfter !== b.totalScoreAfter) {
      return a.totalScoreAfter - b.totalScoreAfter;
    }
    return a.pointsDelta - b.pointsDelta;
  });

  let prevRank = 1;
  return sorted.map((result, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const isTie = Boolean(prev && prev.totalScoreAfter === result.totalScoreAfter);
    const rank = idx === 0 ? 1 : isTie ? prevRank : idx + 1;
    prevRank = rank;
    return { rank, result };
  });
}
