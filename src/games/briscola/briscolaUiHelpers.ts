import { RANK_NAMES, SUIT_LABELS } from '../../data/deck';
import {
  BID_BALANCE_BANNER_DURATION_MS,
  buildMobileHandRows,
  getDesktopFanMetrics,
  type DesktopFanItemStyle,
  type MobileHandRow,
} from '../../utils/handHelpers';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_TOTAL_HAND_POINTS,
  getBriscolaAuctionBidBounds,
  getBriscolaTrickPoints,
  playBriscolaCard,
  resolveBriscolaTrickWinner,
  setBriscolaPremove,
  sortBriscolaHand,
  type BriscolaAuctionState,
  type BriscolaHandHistoryEntry,
  type BriscolaHandPlayerResult,
  type BriscolaMatchState,
  type BriscolaPlayedCard,
  type BriscolaPlayerRole,
} from './briscolaEngine';

export type BriscolaHandSortMode = 'deal' | 'suit';

export const BRISCOLA_SORT_CYCLE: readonly BriscolaHandSortMode[] = ['deal', 'suit'];

/** Suit order in Call-Card picker matching BiscaHub fixed order. */
export const BRISCOLA_CALL_SUITS: readonly EngineSuit[] = [
  'bastoni',
  'spade',
  'coppe',
  'denari',
];

/** Ranks in Call-Card picker ordered strongest-to-weakest so high cards are top-row. */
export const BRISCOLA_CALL_RANKS: readonly EngineRank[] = [
  1, 3, 10, 9, 8, 7, 6, 5, 4, 2,
];

export function getNextBriscolaSortMode(
  current: BriscolaHandSortMode
): BriscolaHandSortMode {
  return current === 'deal' ? 'suit' : 'deal';
}

export function getBriscolaSortLabel(mode: BriscolaHandSortMode): string {
  return mode === 'suit' ? 'Per seme e forza' : 'Ordine pescata';
}

export function sortBriscolaDisplayHand(
  hand: readonly CardInstance[],
  mode: BriscolaHandSortMode
): CardInstance[] {
  if (mode === 'deal' || hand.length <= 1) {
    return [...hand];
  }
  return sortBriscolaHand(hand, 'suit');
}

export type BriscolaMobileHandRow = MobileHandRow;

/**
 * Mobile hand layout for 1..8 cards:
 * - 1..5 cards: single spacious curved fan row
 * - 6..8 cards: 2 balanced curved rows (3+3, 4+3, 4+4) so every card is easy to tap
 */
export function buildBriscolaMobileHandRows(
  hand: readonly CardInstance[],
  maxWidthPx: number = 326
): BriscolaMobileHandRow[] {
  return buildMobileHandRows(hand, maxWidthPx);
}

export interface BriscolaDesktopHandLayout {
  containerClass: string;
  cardSize: 'md' | 'lg';
  fanMetrics: DesktopFanItemStyle[];
}

/**
 * Desktop hand layout for 1..8 cards:
 * - 1..5 cards: curved single-row arc with large cards
 * - 6 cards: 3x2 grid with large cards
 * - 7..8 cards: 4x2 grid with large cards
 */
export function getBriscolaDesktopHandLayout(
  cardCount: number
): BriscolaDesktopHandLayout {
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
    containerClass:
      'hidden sm:flex sm:flex-nowrap items-end justify-center xl:justify-end pt-4 pb-2',
    cardSize: 'lg',
    fanMetrics: getDesktopFanMetrics(cardCount),
  };
}

export function getBriscolaOpponentMobileOverlapClass(cardCount: number): string {
  if (cardCount >= 8) return '-space-x-[41px]';
  if (cardCount >= 6) return '-space-x-10';
  if (cardCount === 5) return '-space-x-9';
  return '-space-x-8';
}

export function getBriscolaOpponentDesktopOverlapClass(
  cardCount: number,
  compactDesktop: boolean
): string {
  if (compactDesktop) {
    if (cardCount >= 6) return '-space-x-[54px]';
    if (cardCount === 5) return '-space-x-12';
    if (cardCount === 4) return '-space-x-10';
    return '-space-x-5';
  }
  if (cardCount >= 8) return '-space-x-[52px]';
  if (cardCount >= 6) return '-space-x-12';
  if (cardCount === 5) return '-space-x-11';
  if (cardCount === 4) return '-space-x-8';
  return '-space-x-4';
}

const SHORT_RANK_LABELS: Readonly<Record<EngineRank, string>> = {
  1: 'Asso',
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: 'Fante',
  9: 'Cav.',
  10: 'Re',
};

export function formatBriscolaCardFullLabel(
  card: Pick<CardInstance, 'suit' | 'rank'>
): string {
  return `${RANK_NAMES[card.rank]} di ${SUIT_LABELS[card.suit]}`;
}

export function formatBriscolaCardShortLabel(
  card: Pick<CardInstance, 'suit' | 'rank'>
): string {
  return `${SHORT_RANK_LABELS[card.rank]} ${SUIT_LABELS[card.suit]}`;
}

export function formatBriscolaRankButtonLabel(rank: EngineRank): string {
  return SHORT_RANK_LABELS[rank];
}

export function formatBriscolaRoleLabel(
  role: BriscolaPlayerRole,
  isSoloCall: boolean = false
): string {
  if (role === 'caller') {
    return isSoloCall ? 'Da solo' : 'Chiamante';
  }
  if (role === 'partner') {
    return 'Socio';
  }
  return 'Difesa';
}

export function formatBriscolaSignedScore(score: number): string {
  if (score > 0) return `+${score}`;
  return String(score);
}

export type BriscolaScoreTone = 'leader' | 'positive' | 'neutral' | 'negative';

export function getBriscolaScoreTone(
  score: number,
  targetScore: number
): BriscolaScoreTone {
  const safeTarget = Math.max(1, targetScore);
  if (score >= safeTarget) return 'leader';
  if (score >= Math.max(1, safeTarget - 1)) return 'positive';
  if (score < 0) return 'negative';
  return 'neutral';
}

export function getBriscolaScoreTextClass(tone: BriscolaScoreTone): string {
  switch (tone) {
    case 'leader':
      return 'text-[#34d399] font-bold';
    case 'positive':
      return 'text-[#6ee7b7] font-semibold';
    case 'negative':
      return 'text-[#fca5a5]';
    case 'neutral':
      return 'text-[#f5d078]';
  }
}

export interface BriscolaAuctionQuickRaise {
  deltaLabel: string;
  amount: number;
}

/**
 * Returns quick-raise presets (+1, +5, +10) relative to the current highest bid
 * (or relative to 60 on the mandatory opening bid, yielding 61 / 65 / 70),
 * clamped to 120 and deduplicated cleanly.
 */
export function getBriscolaAuctionQuickRaises(
  auction: Pick<BriscolaAuctionState, 'highestBid'>
): BriscolaAuctionQuickRaise[] {
  const bounds = getBriscolaAuctionBidBounds(auction);
  if (!bounds) return [];

  const base = auction.highestBid ?? BRISCOLA_MIN_BID - 1;
  const deltas = [1, 5, 10];
  const seen = new Set<number>();
  const raises: BriscolaAuctionQuickRaise[] = [];

  for (const delta of deltas) {
    const amount = Math.max(bounds.minBid, Math.min(BRISCOLA_MAX_BID, base + delta));
    if (seen.has(amount)) continue;
    seen.add(amount);
    const effectiveDelta = amount - base;
    raises.push({
      deltaLabel: auction.highestBid === null && amount === BRISCOLA_MIN_BID ? 'Min' : `+${effectiveDelta}`,
      amount,
    });
  }

  return raises;
}

export interface BriscolaAuctionSeatStatus {
  kind: 'highest' | 'passed' | 'bidding' | 'waiting';
  label: string;
  bid?: number;
}

export function getBriscolaAuctionSeatStatus(
  state: Pick<BriscolaMatchState, 'phase' | 'players' | 'turnIndex' | 'auction'>,
  playerId: string
): BriscolaAuctionSeatStatus {
  if (state.auction.passedPlayerIds.includes(playerId)) {
    return { kind: 'passed', label: 'Foldato' };
  }
  if (state.auction.highestBidderId === playerId && state.auction.highestBid !== null) {
    return {
      kind: 'highest',
      label: `Asta ${state.auction.highestBid}`,
      bid: state.auction.highestBid,
    };
  }
  const active = state.players[state.turnIndex];
  if (state.phase === 'AUCTION' && active?.id === playerId) {
    for (let i = state.auction.actions.length - 1; i >= 0; i--) {
      const act = state.auction.actions[i];
      if (act.playerId === playerId && act.type === 'bid' && typeof act.amount === 'number') {
        return { kind: 'bidding', label: `Offre ${act.amount}`, bid: act.amount };
      }
    }
    return { kind: 'bidding', label: '' };
  }
  for (let i = state.auction.actions.length - 1; i >= 0; i--) {
    const act = state.auction.actions[i];
    if (act.playerId === playerId && act.type === 'bid' && typeof act.amount === 'number') {
      return { kind: 'waiting', label: `Offre ${act.amount}`, bid: act.amount };
    }
  }
  return { kind: 'waiting', label: 'In attesa' };
}

/**
 * Picks the suit with the most Briscola card points in hand as the initial tab in `CALL_CARD`,
 * breaking ties by card count and fixed suit order (`Bastoni -> Spade -> Coppe -> Denari`).
 */
export function getPreferredBriscolaCallSuit(hand: readonly CardInstance[]): EngineSuit {
  let bestSuit: EngineSuit = 'bastoni';
  let bestCount = -1;
  let bestPoints = -1;
  for (const suit of BRISCOLA_CALL_SUITS) {
    const cards = hand.filter((c) => c.suit === suit);
    const pts = cards.reduce(
      (sum, c) => sum + (c.rank === 1 ? 11 : c.rank === 3 ? 10 : c.rank === 10 ? 4 : c.rank === 9 ? 3 : c.rank === 8 ? 2 : 0),
      0
    );
    if (pts > bestPoints || (pts === bestPoints && cards.length > bestCount)) {
      bestSuit = suit;
      bestCount = cards.length;
      bestPoints = pts;
    }
  }
  return bestSuit;
}

/** Duration of the brief modal pause when the Socio or 1vsALL caller is revealed (3s). */
export const BRISCOLA_REVEAL_PAUSE_DURATION_MS = 3000;

/**
 * Trick completion timing aligned with server `briscolaAdapter.ts`:
 * - Normal trick: 800ms collect, 1150ms advance
 * - Heavy trick (>= 15 card points on the felt): 1250ms collect, 1650ms advance
 * - Final trick of the hand: >= 1650ms collect, >= 2000ms advance
 * - Revealed partner/solo on trick: 3000ms (2350ms collect)
 */
export function getBriscolaTrickTimings(
  tableTrick: readonly BriscolaPlayedCard[],
  isFinalTrickOfHand: boolean,
  revealedOnThisTrick: boolean = false
): {
  trickPoints: number;
  isHeavyTrick: boolean;
  collectDelayMs: number;
  advanceDelayMs: number;
} {
  const trickPoints = getBriscolaTrickPoints(tableTrick);
  const isHeavyTrick = trickPoints >= 15;
  if (revealedOnThisTrick) {
    return {
      trickPoints,
      isHeavyTrick,
      collectDelayMs: BRISCOLA_REVEAL_PAUSE_DURATION_MS - 650,
      advanceDelayMs: BRISCOLA_REVEAL_PAUSE_DURATION_MS,
    };
  }
  const baseCollect = isHeavyTrick ? 1250 : 800;
  const baseAdvance = isHeavyTrick ? 1650 : 1150;

  if (!isFinalTrickOfHand) {
    return {
      trickPoints,
      isHeavyTrick,
      collectDelayMs: baseCollect,
      advanceDelayMs: baseAdvance,
    };
  }

  return {
    trickPoints,
    isHeavyTrick,
    collectDelayMs: Math.max(1650, baseCollect),
    advanceDelayMs: Math.max(2000, baseAdvance),
  };
}

/**
 * Resolves offline confirmation of a Briscola premove modal:
 * - If it is already the player's turn during PLAYING and no decision pause is active, plays immediately.
 * - Otherwise locks the premove when the player holds > 1 card.
 */
export function resolveBriscolaPremoveConfirmationTransition(params: {
  current: BriscolaMatchState;
  actorId: string;
  cardId: string;
  expectedRound: number;
  canceled?: boolean;
  playDirectlyIfMyTurn?: boolean;
  isDecisionPauseActive?: boolean;
}): { mode: 'played' | 'premoved'; nextState: BriscolaMatchState } | null {
  const {
    current,
    actorId,
    cardId,
    expectedRound,
    canceled = false,
    playDirectlyIfMyTurn = true,
    isDecisionPauseActive = false,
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

  if (isMyTurnNow && !isDecisionPauseActive) {
    if (!playDirectlyIfMyTurn) return null;
    return {
      mode: 'played',
      nextState: playBriscolaCard(current, actorId, cardId),
    };
  }

  if (actor.hand.length <= 1) return null;
  return {
    mode: 'premoved',
    nextState: setBriscolaPremove(current, actorId, cardId, {
      allowActiveTurn: isMyTurnNow && isDecisionPauseActive,
    }),
  };
}

export type BriscolaKeyAction =
  | { type: 'select_card'; cardId: string | null }
  | { type: 'confirm_card'; cardId: string }
  | { type: 'auction_step_bid'; delta: number }
  | { type: 'auction_submit_bid' }
  | { type: 'auction_pass' }
  | { type: 'call_cycle_suit'; delta: -1 | 1 }
  | { type: 'call_cycle_rank'; delta: -1 | 1 }
  | { type: 'call_confirm' }
  | { type: 'close_reactions' }
  | { type: 'noop' };

export function resolveBriscolaTableKeyAction(params: {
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
  isHumanTurnAuction?: boolean;
  canHumanPassAuction?: boolean;
  isHumanTurnCallCard?: boolean;
  canConfirmCallCard?: boolean;
}): BriscolaKeyAction {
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
    isHumanTurnAuction = false,
    canHumanPassAuction = false,
    isHumanTurnCallCard = false,
    canConfirmCallCard = false,
  } = params;

  if (repeat || metaKey || ctrlKey || altKey || modalBlocked) {
    return { type: 'noop' };
  }

  const tag = (targetTagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isContentEditable) {
    return { type: 'noop' };
  }
  if ((tag === 'BUTTON' || tag === 'A') && (key === 'Enter' || key === ' ')) {
    return { type: 'noop' };
  }

  if (isHumanTurnAuction) {
    if (key === 'ArrowUp' || key === 'ArrowRight' || key === '+' || key === '=') {
      return { type: 'auction_step_bid', delta: 1 };
    }
    if (key === 'ArrowDown' || key === 'ArrowLeft' || key === '-') {
      return { type: 'auction_step_bid', delta: -1 };
    }
    if (key === 'PageUp') {
      return { type: 'auction_step_bid', delta: 5 };
    }
    if (key === 'PageDown') {
      return { type: 'auction_step_bid', delta: -5 };
    }
    if (key === 'Enter') {
      return { type: 'auction_submit_bid' };
    }
    if ((key === 'f' || key === 'F' || key === 'p' || key === 'P') && canHumanPassAuction) {
      return { type: 'auction_pass' };
    }
  }

  if (isHumanTurnCallCard) {
    if (key === 'ArrowUp') {
      return { type: 'call_cycle_suit', delta: -1 };
    }
    if (key === 'ArrowDown') {
      return { type: 'call_cycle_suit', delta: 1 };
    }
    if (key === 'ArrowLeft') {
      return { type: 'call_cycle_rank', delta: -1 };
    }
    if (key === 'ArrowRight') {
      return { type: 'call_cycle_rank', delta: 1 };
    }
    if (key === 'Enter' && canConfirmCallCard) {
      return { type: 'call_confirm' };
    }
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

export function getBriscolaDefenderTargetPoints(auctionBid: number): number {
  return Math.max(1, BRISCOLA_TOTAL_HAND_POINTS - auctionBid + 1);
}

export interface BriscolaViewerRoleTarget {
  roleSide: 'caller_team' | 'defender_team';
  targetPoints: number;
  knownPoints: number | null;
  status: 'reached' | 'failed' | 'pending';
}

export function getBriscolaViewerRoleTarget(params: {
  viewerId: string;
  callerId: string | null;
  partnerId: string | null;
  isSoloCall: boolean;
  partnerRevealed: boolean;
  auctionBid: number;
  showLivePoints: boolean;
  publicLivePoints: {
    pointsByPlayerId: Record<string, number>;
    callerPoints: number | null;
    callerTeamPoints: number | null;
    defenderTeamPoints: number | null;
  } | null;
}): BriscolaViewerRoleTarget {
  const {
    viewerId,
    callerId,
    partnerId,
    isSoloCall,
    partnerRevealed,
    auctionBid,
    showLivePoints,
    publicLivePoints,
  } = params;

  const isCaller = callerId !== null && callerId === viewerId;
  const isSecretPartner = !isSoloCall && partnerId !== null && partnerId === viewerId;
  const isCallerTeam = isCaller || isSecretPartner;
  const callerTarget = auctionBid;
  const defenderTarget = getBriscolaDefenderTargetPoints(auctionBid);
  const roleSide: 'caller_team' | 'defender_team' = isCallerTeam
    ? 'caller_team'
    : 'defender_team';
  const targetPoints = isCallerTeam ? callerTarget : defenderTarget;

  if (!showLivePoints || !publicLivePoints) {
    return { roleSide, targetPoints, knownPoints: null, status: 'pending' };
  }

  if (partnerRevealed) {
    const callerPts = publicLivePoints.callerTeamPoints ?? 0;
    const defPts = publicLivePoints.defenderTeamPoints ?? 0;
    if (isCallerTeam) {
      return {
        roleSide,
        targetPoints,
        knownPoints: callerPts,
        status: callerPts >= callerTarget ? 'reached' : defPts >= defenderTarget ? 'failed' : 'pending',
      };
    }
    return {
      roleSide,
      targetPoints,
      knownPoints: defPts,
      status: defPts >= defenderTarget ? 'reached' : callerPts >= callerTarget ? 'failed' : 'pending',
    };
  }

  // Strict anti-cheat pre-reveal perspective
  let totalCaptured = 0;
  for (const v of Object.values(publicLivePoints.pointsByPlayerId)) {
    totalCaptured += v;
  }
  const callerPts = publicLivePoints.callerPoints ?? 0;
  const myPts = publicLivePoints.pointsByPlayerId[viewerId] ?? 0;

  if (isCaller && isSoloCall) {
    const othersPts = Math.max(0, totalCaptured - myPts);
    return {
      roleSide,
      targetPoints,
      knownPoints: myPts,
      status: myPts >= callerTarget ? 'reached' : othersPts >= defenderTarget ? 'failed' : 'pending',
    };
  }

  if (isCaller) {
    return {
      roleSide,
      targetPoints,
      knownPoints: myPts,
      status: myPts >= callerTarget ? 'reached' : 'pending',
    };
  }

  if (isSecretPartner) {
    const teamPts = callerPts + myPts;
    const othersPts = Math.max(0, totalCaptured - teamPts);
    return {
      roleSide,
      targetPoints,
      knownPoints: teamPts,
      status: teamPts >= callerTarget ? 'reached' : othersPts >= defenderTarget ? 'failed' : 'pending',
    };
  }

  return {
    roleSide,
    targetPoints,
    knownPoints: myPts,
    status: myPts >= defenderTarget ? 'reached' : callerPts >= callerTarget ? 'failed' : 'pending',
  };
}

export interface BriscolaViewerHandOutcome {
  isCallerTeam: boolean;
  viewerWon: boolean;
  teamPoints: number;
  targetPoints: number;
  headline: string;
}

export function getBriscolaHandOutcomeForViewer(
  entry: Pick<
    BriscolaHandHistoryEntry,
    | 'callerId'
    | 'partnerId'
    | 'isSoloCall'
    | 'auctionBid'
    | 'callerTeamPoints'
    | 'defenderTeamPoints'
    | 'callerTeamWon'
  >,
  viewerId?: string | null
): BriscolaViewerHandOutcome {
  const isCallerTeam = !viewerId
    ? true
    : entry.callerId === viewerId || (!entry.isSoloCall && entry.partnerId === viewerId);
  const viewerWon = isCallerTeam ? entry.callerTeamWon : !entry.callerTeamWon;
  const teamPoints = isCallerTeam ? entry.callerTeamPoints : entry.defenderTeamPoints;
  const targetPoints = isCallerTeam
    ? entry.auctionBid
    : getBriscolaDefenderTargetPoints(entry.auctionBid);
  const headline = isCallerTeam
    ? viewerWon
      ? 'Chiamata riuscita!'
      : 'Chiamata fallita!'
    : viewerWon
      ? 'Difesa riuscita!'
      : 'Difesa battuta!';

  return {
    isCallerTeam,
    viewerWon,
    teamPoints,
    targetPoints,
    headline,
  };
}

/**
 * True when `playedCard` cuts an existing non-trump trick containing at least one carico
 * (Asso or 3) using a winning trump card.
 */
export function isBriscolaCaricoTrumpCut(
  trickBeforePlay: readonly BriscolaPlayedCard[],
  playedCard: CardInstance,
  briscolaSuit: EngineSuit | null
): boolean {
  if (!briscolaSuit || trickBeforePlay.length === 0) return false;
  if (trickBeforePlay[0].card.suit === briscolaSuit) return false;
  if (playedCard.suit !== briscolaSuit) return false;
  if (!trickBeforePlay.some((p) => p.card.rank === 1 || p.card.rank === 3)) return false;
  const winner = resolveBriscolaTrickWinner(
    [...trickBeforePlay, { playerId: '__probe__', card: playedCard }],
    briscolaSuit
  );
  return winner.playerId === '__probe__';
}

export interface RankedBriscolaHandRow {
  rank: number;
  result: BriscolaHandPlayerResult;
}

/**
 * Orders hand summary rows by cumulative score descending (higher is better),
 * preserving ties with standard competition ranking (1, 1, 3, 4, 5).
 */
export function computeBriscolaHandSummaryRows(
  entry: Pick<BriscolaHandHistoryEntry, 'results'>
): RankedBriscolaHandRow[] {
  const sorted = [...entry.results].sort((a, b) => {
    if (a.totalScoreAfter !== b.totalScoreAfter) {
      return b.totalScoreAfter - a.totalScoreAfter;
    }
    if (a.scoreDelta !== b.scoreDelta) {
      return b.scoreDelta - a.scoreDelta;
    }
    return b.cardPoints - a.cardPoints;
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
