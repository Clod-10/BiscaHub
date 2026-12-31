import type {
  AceDenariChoice,
  BiscaMatchState,
  CardInstance,
} from './bisca/biscaEngine';
import { computeMatchStandings, isAceOfDenari } from './bisca/biscaEngine';
import type {
  BriscolaMatchState,
  BriscolaPlayedCard,
} from './briscola/briscolaEngine';
import { computeBriscolaStandings } from './briscola/briscolaEngine';
import type { BriscolaInitialHandSnapshot } from './briscola/briscolaMaestroAnalysis';
import { sortBriscolaDisplayHand } from './briscola/briscolaUiHelpers';
import type { GameType } from './gameTypes';
import type { MaestroAccentTone } from './maestroAnalysis';
import type {
  TressetteMatchState,
  TressettePlayedCard,
} from './tressette/tressetteEngine';
import {
  computeTressetteStandings,
  getLegalCardsForTressettePlay,
} from './tressette/tressetteEngine';
import { sortTressetteDisplayHand } from './tressette/tressetteUiHelpers';
import { sortHandCards } from '../utils/handHelpers';

export type MoveClassification =
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

export const MOVE_CLASSIFICATION_ORDER: readonly MoveClassification[] = [
  'best',
  'excellent',
  'good',
  'inaccuracy',
  'mistake',
  'blunder',
];

export interface MoveClassificationMeta {
  symbol: string;
  label: string;
  pluralLabel: string;
  textClass: string;
  bgClass: string;
  borderClass: string;
  dotColor: string;
}

export const MOVE_CLASSIFICATION_META: Readonly<
  Record<MoveClassification, MoveClassificationMeta>
> = {
  best: {
    symbol: '★',
    label: 'Perfetta',
    pluralLabel: 'Perfette',
    textClass: 'text-[#34d399]',
    bgClass: 'bg-[#0d2a1c]',
    borderClass: 'border-[#34d399]/65',
    dotColor: '#22c55e',
  },
  excellent: {
    symbol: '👍',
    label: 'Ottima',
    pluralLabel: 'Ottime',
    textClass: 'text-[#a3e635]',
    bgClass: 'bg-[#17280d]',
    borderClass: 'border-[#a3e635]/55',
    dotColor: '#84cc16',
  },
  good: {
    symbol: '✓',
    label: 'Buona',
    pluralLabel: 'Buone',
    textClass: 'text-[#a3e635]',
    bgClass: 'bg-[#17280d]',
    borderClass: 'border-[#a3e635]/55',
    dotColor: '#84cc16',
  },
  inaccuracy: {
    symbol: '?!',
    label: 'Imprecisione',
    pluralLabel: 'Imprecisioni',
    textClass: 'text-[#facc15]',
    bgClass: 'bg-[#2a210a]',
    borderClass: 'border-[#facc15]/55',
    dotColor: '#eab308',
  },
  mistake: {
    symbol: '?',
    label: 'Errore',
    pluralLabel: 'Errori',
    textClass: 'text-[#fb923c]',
    bgClass: 'bg-[#2c190c]',
    borderClass: 'border-[#fb923c]/60',
    dotColor: '#f97316',
  },
  blunder: {
    symbol: '??',
    label: 'Errore grave',
    pluralLabel: 'Errori gravi',
    textClass: 'text-[#fb7185]',
    bgClass: 'bg-[#2d1115]',
    borderClass: 'border-[#f43f5e]/65',
    dotColor: '#f43f5e',
  },
};

export type RecordedMatchDecision =
  | {
      kind: 'bisca_bid';
      handNumber: number;
      roundIndex: number;
      stateBefore: BiscaMatchState;
      chosenBid: number;
      cardsInRound: number;
    }
  | {
      kind: 'bisca_play';
      handNumber: number;
      roundIndex: number;
      trickNumber: number;
      stateBefore: BiscaMatchState;
      chosenCard: CardInstance;
      chosenAceChoice?: AceDenariChoice;
    }
  | {
      kind: 'tressette_play';
      handNumber: number;
      roundIndex: number;
      trickNumber: number;
      stateBefore: TressetteMatchState;
      chosenCard: CardInstance;
    }
  | {
      kind: 'briscola_auction';
      handNumber: number;
      roundIndex: number;
      snapshot: BriscolaInitialHandSnapshot;
    }
  | {
      kind: 'briscola_call';
      handNumber: number;
      roundIndex: number;
      snapshot: BriscolaInitialHandSnapshot;
      chosenCard: CardInstance;
      isSolo: boolean;
    }
  | {
      kind: 'briscola_play';
      handNumber: number;
      roundIndex: number;
      trickNumber: number;
      stateBefore: BriscolaMatchState;
      chosenCard: CardInstance;
    };

export interface RecordedMatchSummaryMeta {
  id: string;
  gameType: GameType;
  isOnline: boolean;
  playedAt: number;
  humanId: string;
  humanName: string;
  playerCount: number;
  playerNames: string[];
  humanRank: number;
  humanWon: boolean;
  humanResultLabel: string;
  totalHands: number;
  totalDecisions: number;
  handOutcomes: Array<{ handNumber: number; summaryLabel: string }>;
}

export interface RecordedMatchForReview {
  version: 1;
  meta: RecordedMatchSummaryMeta;
  decisions: RecordedMatchDecision[];
}

export interface ReviewTablePlayer {
  id: string;
  name: string;
  isBot: boolean;
  scoreLabel: string;
  subLabel?: string;
  roleTag?: 'C' | 'S' | '1v4' | null;
}

export interface ReviewTableTrickEntry {
  playerId: string;
  playerName: string;
  card: CardInstance;
  aceChoice?: AceDenariChoice;
}

export interface ReviewTableSnapshot {
  players: ReviewTablePlayer[];
  humanId: string;
  humanHand: CardInstance[];
  isBlindRound?: boolean;
  opponentVisibleCards?: Record<string, CardInstance>;
  tableTrick: ReviewTableTrickEntry[];
  contextBadges: string[];
  calledCardPreview?: {
    userCard: CardInstance;
    maestroCard: CardInstance;
    userIsSolo: boolean;
    maestroIsSolo: boolean;
  };
}

export interface ReviewedMove {
  index: number;
  handNumber: number;
  stepLabel: string;
  kind: RecordedMatchDecision['kind'];
  classification: MoveClassification;
  accuracyScore: number; // 0..100
  evalBefore: number; // -100..+100
  evalAfter: number; // -100..+100
  evLoss: number;
  userActionLabel: string;
  bestActionLabel: string;
  userCard: CardInstance | null;
  userAceChoice?: AceDenariChoice;
  bestCard: CardInstance | null;
  bestAceChoice?: AceDenariChoice;
  shortReason: string;
  snapshot: ReviewTableSnapshot;
}

export interface MatchReviewHandSummary {
  handNumber: number;
  accuracyPct: number;
  movesCount: number;
  summaryLabel: string;
}

export interface MatchReviewReport {
  version: 1;
  analyzedAt: number;
  accuracyPct: number;
  estimatedRating: number;
  tierLabel: string;
  accentTone: MaestroAccentTone;
  counts: Record<MoveClassification, number>;
  hands: MatchReviewHandSummary[];
  moves: ReviewedMove[];
}

export function getBiscaRoundCardCount(state: BiscaMatchState): number {
  const seq = state.roundSequence;
  if (!seq || seq.length === 0) return state.rules.initialCards;
  return seq[state.roundIndex % seq.length] ?? state.rules.initialCards;
}

export function isBiscaBlindRoundState(state: BiscaMatchState): boolean {
  return getBiscaRoundCardCount(state) === 1;
}

function makePlaceholderCard(id: string): CardInstance {
  return { id, suit: 'bastoni', rank: 1 };
}

function cloneCard(card: CardInstance): CardInstance {
  return { id: card.id, suit: card.suit, rank: card.rank };
}

/**
 * Compacts and sanitizes a Bisca match state for non-clairvoyant client review storage.
 * - Drops heavy history/awardEvents/premoves.
 * - Masks opponent hands unless it's a 1-card blind round (where opponent cards are public).
 * - Masks the viewer's own card during blind BIDDING so neither UI nor AI ever leaks it.
 */
export function compactBiscaStateForReview(
  state: BiscaMatchState,
  humanId: string
): BiscaMatchState {
  const isBlind = isBiscaBlindRoundState(state);
  const maskSelfInBlindBid = isBlind && state.phase === 'BIDDING';

  const players = state.players.map((p, pIdx) => {
    const isSelf = p.id === humanId;
    let hand: CardInstance[];
    if (isSelf) {
      hand = maskSelfInBlindBid
        ? p.hand.map((_, cIdx) => makePlaceholderCard(`h-self-${cIdx}`))
        : p.hand.map(cloneCard);
    } else if (isBlind) {
      hand = p.hand.map(cloneCard);
    } else {
      hand = p.hand.map((_, cIdx) => makePlaceholderCard(`h-${pIdx}-${cIdx}`));
    }
    return {
      ...p,
      hand,
    };
  });

  return {
    ...state,
    rules: { ...state.rules },
    players,
    roundSequence: [...state.roundSequence],
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      card: cloneCard(t.card),
      ...(t.aceChoice ? { aceChoice: t.aceChoice } : {}),
    })),
    roundTrickHistory: (state.roundTrickHistory ?? []).map((trick) =>
      trick.map((t) => ({
        playerId: t.playerId,
        card: cloneCard(t.card),
        ...(t.aceChoice ? { aceChoice: t.aceChoice } : {}),
      }))
    ),
    playedInRound: (state.playedInRound ?? []).map(cloneCard),
    history: [],
    winnerIds: [],
    awardEvents: [],
    premoves: [],
  };
}

/**
 * Compacts and sanitizes a Tressette match state for non-clairvoyant review storage.
 */
export function compactTressetteStateForReview(
  state: TressetteMatchState,
  humanId: string
): TressetteMatchState {
  const players = state.players.map((p, pIdx) => ({
    ...p,
    hand:
      p.id === humanId
        ? p.hand.map(cloneCard)
        : p.hand.map((_, cIdx) => makePlaceholderCard(`h-${pIdx}-${cIdx}`)),
  }));

  const knownVoids: Record<string, TressetteMatchState['removedCards'][number]['suit'][]> = {};
  if (state.knownVoidSuitsByPlayer) {
    for (const [pid, suits] of Object.entries(state.knownVoidSuitsByPlayer)) {
      knownVoids[pid] = [...suits];
    }
  }

  return {
    ...state,
    rules: { ...state.rules },
    players,
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      card: cloneCard(t.card),
    })),
    lastTrick: state.lastTrick.map((t) => ({
      playerId: t.playerId,
      card: cloneCard(t.card),
    })),
    trickHistory: (state.trickHistory ?? []).map((trick) =>
      trick.map((t) => ({ playerId: t.playerId, card: cloneCard(t.card) }))
    ),
    playedInRound: state.playedInRound.map(cloneCard),
    removedCards: state.removedCards.map(cloneCard),
    exposedRemovedCard: state.exposedRemovedCard ? cloneCard(state.exposedRemovedCard) : null,
    knownVoidSuitsByPlayer: knownVoids,
    history: [],
    winnerIds: [],
    loserId: null,
    awardEvents: [],
    bussoPlayerIds: state.bussoPlayerIds ? [...state.bussoPlayerIds] : undefined,
    premoves: [],
  };
}

/**
 * Compacts and sanitizes a Briscola a 5 match state for non-clairvoyant review storage.
 */
export function compactBriscolaStateForReview(
  state: BriscolaMatchState,
  humanId: string
): BriscolaMatchState {
  const revealSecretRole =
    state.partnerRevealed || state.callerId === humanId || state.partnerId === humanId;

  const players = state.players.map((p, pIdx) => ({
    ...p,
    hand:
      p.id === humanId
        ? p.hand.map(cloneCard)
        : p.hand.map((_, cIdx) => makePlaceholderCard(`h-${pIdx}-${cIdx}`)),
  }));

  return {
    ...state,
    rules: { ...state.rules },
    players,
    auction: {
      ...state.auction,
      passedPlayerIds: [...state.auction.passedPlayerIds],
      actions: state.auction.actions.map((a) => ({ ...a })),
    },
    calledCard: state.calledCard ? cloneCard(state.calledCard) : null,
    partnerId: revealSecretRole ? state.partnerId : null,
    isSoloCall: revealSecretRole ? state.isSoloCall : false,
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      card: cloneCard(t.card),
    })),
    lastTrick: state.lastTrick.map((t) => ({
      playerId: t.playerId,
      card: cloneCard(t.card),
    })),
    trickHistory: state.trickHistory.map((trick) =>
      trick.map((t) => ({ playerId: t.playerId, card: cloneCard(t.card) }))
    ),
    playedInRound: state.playedInRound.map(cloneCard),
    history: [],
    winnerIds: [],
    awardEvents: [],
    premoves: [],
  };
}

function findPlayedCardBetweenHands(
  prevHand: readonly CardInstance[],
  nextHand: readonly CardInstance[]
): CardInstance | null {
  const nextIds = new Set(nextHand.map((c) => c.id));
  for (const card of prevHand) {
    if (!nextIds.has(card.id)) return card;
  }
  return null;
}

function removeCardsFromPlayedList(
  playedInRound: readonly CardInstance[],
  cardsToRemove: readonly CardInstance[]
): CardInstance[] {
  const removeIds = new Set(cardsToRemove.map((c) => c.id));
  return playedInRound.filter((c) => !removeIds.has(c.id));
}

function findTrickContainingHuman(
  nextTableTrick: readonly { playerId: string; card: CardInstance }[],
  nextTrickHistory: readonly (readonly { playerId: string; card: CardInstance }[])[] | undefined,
  prevTrickHistoryLen: number,
  humanId: string
): { trick: readonly { playerId: string; card: CardInstance }[]; humanPos: number } | null {
  const tablePos = nextTableTrick.findIndex((t) => t.playerId === humanId);
  if (tablePos >= 0) {
    return { trick: nextTableTrick, humanPos: tablePos };
  }
  if (nextTrickHistory && nextTrickHistory.length > prevTrickHistoryLen) {
    const completed = nextTrickHistory[nextTrickHistory.length - 1];
    const pos = completed.findIndex((t) => t.playerId === humanId);
    if (pos >= 0) {
      return { trick: completed, humanPos: pos };
    }
  }
  return null;
}

export function getDecisionDedupKey(decision: RecordedMatchDecision): string {
  if (decision.kind === 'bisca_bid') {
    return `bisca_bid:${decision.roundIndex}`;
  }
  if (decision.kind === 'briscola_auction') {
    return `briscola_auction:${decision.roundIndex}`;
  }
  if (decision.kind === 'briscola_call') {
    return `briscola_call:${decision.roundIndex}`;
  }
  return `${decision.kind}:${decision.roundIndex}:${decision.trickNumber}`;
}

/**
 * Pure transition detector for Bisca (works identically offline, online, on premove and timeout).
 */
export function captureBiscaTransitionDecisions(
  prevState: BiscaMatchState,
  nextState: BiscaMatchState,
  humanId: string
): RecordedMatchDecision[] {
  if (prevState.roundIndex !== nextState.roundIndex) return [];
  const humanIdx = prevState.players.findIndex((p) => p.id === humanId);
  if (humanIdx === -1) return [];
  const prevHuman = prevState.players[humanIdx];
  const nextHuman = nextState.players[humanIdx];
  if (!nextHuman || prevHuman.eliminated) return [];

  const captured: RecordedMatchDecision[] = [];
  const handNumber = prevState.roundIndex + 1;
  const cardsInRound = getBiscaRoundCardCount(prevState);

  // 1) Declaration capture
  if (prevHuman.declaration === null && nextHuman.declaration !== null) {
    let bidStateBefore: BiscaMatchState = prevState;
    if (prevState.players[prevState.turnIndex]?.id !== humanId) {
      // Reconstruct declarations made right before human inside the same broadcast tick
      const patchedPlayers = prevState.players.map((p, idx) =>
        idx === humanIdx ? { ...p, declaration: null } : { ...p, declaration: nextState.players[idx]?.declaration ?? p.declaration }
      );
      bidStateBefore = {
        ...prevState,
        phase: 'BIDDING',
        turnIndex: humanIdx,
        players: patchedPlayers,
      };
    }
    captured.push({
      kind: 'bisca_bid',
      handNumber,
      roundIndex: prevState.roundIndex,
      stateBefore: compactBiscaStateForReview(bidStateBefore, humanId),
      chosenBid: nextHuman.declaration,
      cardsInRound,
    });
  }

  // 2) Card play capture (skip forced single non-Ace-Denari card)
  if (prevHuman.hand.length === nextHuman.hand.length + 1) {
    const playedCard = findPlayedCardBetweenHands(prevHuman.hand, nextHuman.hand);
    if (playedCard && !(prevHuman.hand.length === 1 && !isAceOfDenari(playedCard))) {
      const prevHistLen = prevState.roundTrickHistory?.length ?? 0;
      const found = findTrickContainingHuman(
        nextState.tableTrick,
        nextState.roundTrickHistory,
        prevHistLen,
        humanId
      );
      const humanEntry = (found?.trick[found.humanPos] as
        | { playerId: string; card: CardInstance; aceChoice?: AceDenariChoice }
        | undefined);
      const chosenAceChoice = isAceOfDenari(playedCard)
        ? (humanEntry?.aceChoice ?? 'max')
        : undefined;

      let stateBefore: BiscaMatchState = prevState;
      if (prevState.players[prevState.turnIndex]?.id !== humanId && found) {
        const prefixTrick = found.trick.slice(0, found.humanPos) as BiscaMatchState['tableTrick'];
        const cardsFromHumanOn = found.trick.slice(found.humanPos).map((t) => t.card);
        const playersBefore = prevState.players.map((p, idx) => {
          if (idx === humanIdx) return { ...p, hand: prevHuman.hand };
          return p;
        });
        stateBefore = {
          ...prevState,
          phase: 'PLAYING',
          turnIndex: humanIdx,
          players: playersBefore,
          tableTrick: prefixTrick,
          playedInRound: removeCardsFromPlayedList(nextState.playedInRound ?? [], cardsFromHumanOn),
        };
      }

      const trickNumber =
        found && nextState.tableTrick.every((t) => t.playerId !== humanId)
          ? prevHistLen + 1
          : prevHistLen + 1;

      captured.push({
        kind: 'bisca_play',
        handNumber,
        roundIndex: prevState.roundIndex,
        trickNumber,
        stateBefore: compactBiscaStateForReview(stateBefore, humanId),
        chosenCard: cloneCard(playedCard),
        ...(chosenAceChoice ? { chosenAceChoice } : {}),
      });
    }
  }

  return captured;
}

/**
 * Pure transition detector for Tressette a perdere.
 */
export function captureTressetteTransitionDecisions(
  prevState: TressetteMatchState,
  nextState: TressetteMatchState,
  humanId: string
): RecordedMatchDecision[] {
  if (prevState.roundIndex !== nextState.roundIndex) return [];
  const humanIdx = prevState.players.findIndex((p) => p.id === humanId);
  if (humanIdx === -1) return [];
  const prevHuman = prevState.players[humanIdx];
  const nextHuman = nextState.players[humanIdx];
  if (!nextHuman || prevHuman.hand.length !== nextHuman.hand.length + 1) return [];

  const playedCard = findPlayedCardBetweenHands(prevHuman.hand, nextHuman.hand);
  if (!playedCard) return [];

  const prevHistLen = prevState.trickHistory?.length ?? 0;
  const found = findTrickContainingHuman(
    nextState.tableTrick,
    nextState.trickHistory,
    prevHistLen,
    humanId
  );

  let stateBefore: TressetteMatchState = prevState;
  if (prevState.players[prevState.turnIndex]?.id !== humanId && found) {
    const prefixTrick = found.trick.slice(0, found.humanPos) as TressettePlayedCard[];
    const cardsFromHumanOn = found.trick.slice(found.humanPos).map((t) => t.card);
    const playersBefore = prevState.players.map((p, idx) =>
      idx === humanIdx ? { ...p, hand: prevHuman.hand } : p
    );
    stateBefore = {
      ...prevState,
      phase: 'PLAYING',
      turnIndex: humanIdx,
      players: playersBefore,
      tableTrick: prefixTrick,
      playedInRound: removeCardsFromPlayedList(nextState.playedInRound, cardsFromHumanOn),
    };
  }

  const legalCount = getLegalCardsForTressettePlay({
    hand: prevHuman.hand,
    tableTrick: stateBefore.tableTrick,
    trickIndex: stateBefore.trickIndex,
  }).length;
  if (legalCount <= 1) return [];

  return [
    {
      kind: 'tressette_play',
      handNumber: prevState.roundIndex + 1,
      roundIndex: prevState.roundIndex,
      trickNumber: stateBefore.trickIndex + 1,
      stateBefore: compactTressetteStateForReview(stateBefore, humanId),
      chosenCard: cloneCard(playedCard),
    },
  ];
}

/**
 * Pure transition detector for Briscola a 5 card plays.
 */
export function captureBriscolaTransitionPlay(
  prevState: BriscolaMatchState,
  nextState: BriscolaMatchState,
  humanId: string
): RecordedMatchDecision | null {
  if (prevState.roundIndex !== nextState.roundIndex) return null;
  const humanIdx = prevState.players.findIndex((p) => p.id === humanId);
  if (humanIdx === -1) return null;
  const prevHuman = prevState.players[humanIdx];
  const nextHuman = nextState.players[humanIdx];
  if (!nextHuman || prevHuman.hand.length !== nextHuman.hand.length + 1) return null;
  if (prevHuman.hand.length <= 1) return null;

  const playedCard = findPlayedCardBetweenHands(prevHuman.hand, nextHuman.hand);
  if (!playedCard) return null;

  const prevHistLen = prevState.trickHistory.length;
  const found = findTrickContainingHuman(
    nextState.tableTrick,
    nextState.trickHistory,
    prevHistLen,
    humanId
  );

  let stateBefore: BriscolaMatchState = prevState;
  if (prevState.players[prevState.turnIndex]?.id !== humanId && found) {
    const prefixTrick = found.trick.slice(0, found.humanPos) as BriscolaPlayedCard[];
    const cardsFromHumanOn = found.trick.slice(found.humanPos).map((t) => t.card);
    const playersBefore = prevState.players.map((p, idx) =>
      idx === humanIdx ? { ...p, hand: prevHuman.hand } : p
    );
    stateBefore = {
      ...prevState,
      phase: 'PLAYING',
      turnIndex: humanIdx,
      players: playersBefore,
      tableTrick: prefixTrick,
      playedInRound: removeCardsFromPlayedList(nextState.playedInRound, cardsFromHumanOn),
    };
  }

  return {
    kind: 'briscola_play',
    handNumber: prevState.roundIndex + 1,
    roundIndex: prevState.roundIndex,
    trickNumber: stateBefore.trickIndex + 1,
    stateBefore: compactBriscolaStateForReview(stateBefore, humanId),
    chosenCard: cloneCard(playedCard),
  };
}

/**
 * Helper to sort a player's hand canonically for mini-table rendering.
 */
export function sortReviewHandForGame(
  gameType: GameType,
  hand: readonly CardInstance[]
): CardInstance[] {
  if (gameType === 'tressette_perdere') {
    return sortTressetteDisplayHand(hand, 'suit');
  }
  if (gameType === 'briscola_chiamata') {
    return sortBriscolaDisplayHand(hand, 'suit');
  }
  return sortHandCards([...hand], 'strength');
}

export function buildCompletedMatchSummaryMeta(params: {
  matchId: string;
  gameType: GameType;
  match: BiscaMatchState | TressetteMatchState | BriscolaMatchState;
  humanId: string;
  humanName: string;
  isOnline: boolean;
  totalDecisions: number;
  playedAt?: number;
}): RecordedMatchSummaryMeta {
  const {
    matchId,
    gameType,
    match,
    humanId,
    humanName,
    isOnline,
    totalDecisions,
    playedAt = Date.now(),
  } = params;

  const playerNames = match.players.map((p) => p.name);
  let humanRank = 1;
  let humanWon = false;
  let humanResultLabel = '';
  let totalHands = 0;
  let handOutcomes: Array<{ handNumber: number; summaryLabel: string }> = [];

  if (gameType === 'tressette_perdere') {
    const tMatch = match as TressetteMatchState;
    const standings = computeTressetteStandings(tMatch);
    const mine = standings.find((s) => s.playerId === humanId);
    humanRank = mine?.rank ?? 1;
    humanWon = Boolean(mine?.isWinner);
    humanResultLabel = mine
      ? `${humanWon ? 'Vittoria' : `#${humanRank}`} · ${mine.score} pt`
      : 'Conclusa';
    totalHands = tMatch.history.length;
    handOutcomes = tMatch.history.map((h) => {
      const r = h.results.find((res) => res.playerId === humanId);
      return {
        handNumber: h.handNumber,
        summaryLabel: r ? `+${r.pointsDelta} pt` : '',
      };
    });
  } else if (gameType === 'briscola_chiamata') {
    const brMatch = match as BriscolaMatchState;
    const standings = computeBriscolaStandings(brMatch);
    const mine = standings.find((s) => s.playerId === humanId);
    humanRank = mine?.rank ?? 1;
    humanWon = Boolean(mine?.isWinner);
    const scoreText =
      mine && mine.score > 0 ? `+${mine.score}` : String(mine?.score ?? 0);
    humanResultLabel = mine
      ? `${humanWon ? 'Vittoria' : `#${humanRank}`} · ${scoreText} pt`
      : 'Conclusa';
    totalHands = brMatch.history.length;
    handOutcomes = brMatch.history.map((h) => {
      const r = h.results.find((res) => res.playerId === humanId);
      const d = r?.scoreDelta ?? 0;
      return {
        handNumber: h.handNumber,
        summaryLabel: r ? `${d > 0 ? '+' : ''}${d} pt` : '',
      };
    });
  } else {
    const bMatch = match as BiscaMatchState;
    const standings = computeMatchStandings(bMatch);
    const mine = standings.find((s) => s.playerId === humanId);
    humanRank = mine?.rank ?? 1;
    humanWon = Boolean(mine?.isWinner);
    humanResultLabel = mine
      ? humanWon
        ? 'Vittoria'
        : `#${humanRank} posto`
      : 'Conclusa';
    totalHands = bMatch.history.length;
    handOutcomes = bMatch.history.map((h) => {
      const r = h.results.find((res) => res.playerId === humanId);
      if (!r) return { handNumber: h.roundNumber, summaryLabel: '' };
      if (r.livesDelta === 0) return { handNumber: h.roundNumber, summaryLabel: 'Perfetto' };
      return {
        handNumber: h.roundNumber,
        summaryLabel: `${r.livesDelta > 0 ? '+' : ''}${r.livesDelta} vite`,
      };
    });
  }

  return {
    id: matchId,
    gameType,
    isOnline,
    playedAt,
    humanId,
    humanName,
    playerCount: match.players.length,
    playerNames,
    humanRank,
    humanWon,
    humanResultLabel,
    totalHands,
    totalDecisions,
    handOutcomes,
  };
}
