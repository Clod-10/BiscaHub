import type {
  BotDifficulty,
  CardInstance,
  EngineRank,
  EngineSuit,
} from '../bisca/biscaEngine';
import type { SpecialRuleId } from '../../services/accountProtocol';

export const TRESSETTE_MIN_PLAYERS = 4;
export const TRESSETTE_MAX_PLAYERS = 8;

export const TRESSETTE_TARGET_SCORE_OPTIONS = [31, 51, 71, 101] as const;
export type TressetteTargetScore = (typeof TRESSETTE_TARGET_SCORE_OPTIONS)[number];

export const DEFAULT_TRESSETTE_TARGET_SCORE: TressetteTargetScore = 71;
export const TRESSETTE_HAND_TOTAL_POINTS = 21;
export const TRESSETTE_TOTAL_DECK_THIRDS = 62;

export const TRESSETTE_LEGGE_IVAN_REVIVE_BY_TARGET: Readonly<Record<TressetteTargetScore, number>> = {
  31: 25,
  51: 45,
  71: 65,
  101: 95,
};

export function getTressetteLeggeIvanReviveScore(targetScore: TressetteTargetScore): number {
  return TRESSETTE_LEGGE_IVAN_REVIVE_BY_TARGET[targetScore] ?? Math.max(0, targetScore - 6);
}

export interface TressetteRules {
  targetScore: TressetteTargetScore; // 31 | 51 | 71 | 101 (default 71)
  turnTimerSeconds: number; // 15 | 20 | 30 | 0 (illimitato)
  botDifficulty: BotDifficulty;
  botPersonalities?: boolean;
  leggeIvanEnabled?: boolean;
}

export const DEFAULT_TRESSETTE_RULES: TressetteRules = {
  targetScore: DEFAULT_TRESSETTE_TARGET_SCORE,
  turnTimerSeconds: 0,
  botDifficulty: 'intermedio',
  botPersonalities: false,
  leggeIvanEnabled: false,
};

export type TressettePhase =
  | 'PLAYING'
  | 'TRICK_COMPLETE'
  | 'ROUND_SUMMARY'
  | 'GAME_OVER';

export interface TressettePlayedCard {
  playerId: string;
  card: CardInstance;
}

export interface TressettePremove {
  playerId: string;
  cardId: string;
}

export interface TressettePlayerState {
  id: string;
  name: string;
  isBot: boolean;
  /** Cumulative penalty points across hands (lower is better). */
  score: number;
  hand: CardInstance[];
  /** Tricks won during the current hand. */
  tricksWon: number;
  /** Raw thirds accumulated from tricks won in the current hand (display integer floor only). */
  handThirds: number;
}

export interface TressetteHandPlayerResult {
  playerId: string;
  name: string;
  tricksWon: number;
  cardThirds: number;
  /** Integer card points before Sciacquone/Cappotto: Math.floor(cardThirds / 3). */
  rawCardPoints: number;
  wonLastTrick: boolean;
  /** Actual integer penalty points added to cumulative score for this hand. */
  pointsDelta: number;
  totalScoreAfter: number;
  isCappottoMaker: boolean;
  sufferedCappotto: boolean;
  revivedByLeggeIvan?: boolean;
}

export interface TressetteHandHistoryEntry {
  handNumber: number; // 1-based
  cardsPerPlayer: number;
  /** Random 5 removed and revealed to all players in 7-player hands (null otherwise). */
  exposedRemovedCard: CardInstance | null;
  lastTrickWinnerId: string;
  /** Points computed by Sciacquone (21 - othersSum) before any Cappotto inversion. */
  sciacquonePoints: number;
  /** Player who hit 21 in the hand (takes 0 while every other player takes +21), or null. */
  cappottoPlayerId: string | null;
  /** True when max score reached targetScore with 2+ players tied at the top (extra hand forced). */
  tiebreakOvertimeTriggered: boolean;
  tiedWorstPlayerIds?: string[];
  leggeIvanTriggered?: boolean;
  leggeIvanPerpetualTriggered?: boolean;
  leggeIvanReviveScore?: number;
  results: TressetteHandPlayerResult[];
}

export type TressetteAwardId =
  | 're_dei_pirati'
  | 'divinita'
  | 'armadio'
  | 'armadio_a_parete'
  | 'miracolato'
  | 'ivano'
  | 'sarto'
  | 'bastonato'
  | 're_dei_boschi'
  | 'serpiente'
  | 'spazzino'
  | 'intoccabile';

export interface TressetteAward {
  id: TressetteAwardId;
  label: string;
  description: string;
  count?: number;
}

export interface TressetteAwardEvent {
  kind: 'armadio' | 'armadio_a_parete' | 'bastonato' | 'serpiente' | 'asso_bastoni_taken';
  playerId: string;
  roundNumber: number; // 1-based hand number
  trickIndex?: number; // 0-based trick index (for trick events)
  targetPlayerId?: string;
}

export const TRESSETTE_AWARD_DEFINITIONS: readonly TressetteAward[] = [
  {
    id: 're_dei_pirati',
    label: 'Re dei Pirati',
    description: 'Vince senza usare la Legge Ivan.',
  },
  {
    id: 'divinita',
    label: 'Divinità',
    description: 'Vince la partita con una media inferiore a 2 punti a mano.',
  },
  {
    id: 'armadio',
    label: 'Armadio',
    description: 'Tutte e tre le figure dello stesso seme in una mano.',
  },
  {
    id: 'armadio_a_parete',
    label: 'ARMADIO',
    description:
      'Tutte e tre le figure concatenate con almeno il 7 o l’Asso dello stesso seme in una mano.',
  },
  {
    id: 'miracolato',
    label: 'Miracolato',
    description: 'Rientra in partita grazie alla Legge Ivan e vince il match.',
  },
  {
    id: 'ivano',
    label: 'Ivano',
    description: 'Rientra in partita grazie alla Legge Ivan e perde comunque la partita.',
  },
  {
    id: 'sarto',
    label: 'Sarto',
    description:
      'Realizza un Cappotto (nessun altro giocatore supera i ⅔ di punto nella mano).',
  },
  {
    id: 'bastonato',
    label: 'Bastonato',
    description:
      'Prende l’Asso di Bastoni vincendo la presa con una carta inferiore al Fante (4, 5, 6 o 7).',
  },
  {
    id: 're_dei_boschi',
    label: 'Re dei Boschi',
    description: 'Prende più Assi di Bastoni di tutti nel corso della partita.',
  },
  {
    id: 'serpiente',
    label: 'Serpiente',
    description: 'Scarica l’Asso di Bastoni su un avversario su un seme diverso.',
  },
  {
    id: 'spazzino',
    label: 'Spazzino',
    description: 'Subisce uno Sciacquone con almeno 3 punti di resto oltre alle proprie carte.',
  },
  {
    id: 'intoccabile',
    label: 'Intoccabile',
    description: 'Chiude un’intera mano a 0 punti (no Cappotto).',
  },
];

export interface TressetteMatchState {
  gameType: 'tressette_perdere';
  rules: TressetteRules;
  players: TressettePlayerState[];
  /** 0-based hand counter (matches ServerGameAdapter.getRoundIndex). */
  roundIndex: number;
  /** 0-based trick counter inside the current hand (0 = first trick with Bastoni restriction). */
  trickIndex: number;
  cardsPerPlayer: number;
  dealerIndex: number;
  turnIndex: number;
  leadPlayerIndex: number;
  phase: TressettePhase;
  tableTrick: TressettePlayedCard[];
  lastTrick: TressettePlayedCard[];
  trickHistory?: TressettePlayedCard[][];
  playedInRound: CardInstance[];
  /** All cards removed from the 40-card deck for this hand (four 4s in 6p; four 4s + random 5 in 7p). */
  removedCards: CardInstance[];
  /** The random 5 removed and shown publicly to all players in 7-player hands (null for other counts). */
  exposedRemovedCard: CardInstance | null;
  /** Publicly observable voids deduced from earlier tricks in the current hand (100% fair info). */
  knownVoidSuitsByPlayer?: Record<string, EngineSuit[]>;
  lastTrickWinnerId: string | null;
  lastTrickMessage: string | null;
  leggeIvanUsed?: boolean;
  /**
   * Verified per-profile special rules snapshotted at match start, keyed by player ID.
   * Never contains Google sub or email.
   */
  specialRulesByPlayer?: Record<string, SpecialRuleId[]>;
  history: TressetteHandHistoryEntry[];
  /** Player(s) with the lowest final score on GAME_OVER (supports ex aequo winners). */
  winnerIds: string[];
  /** The unique player with the highest final score >= targetScore on GAME_OVER (null before GAME_OVER). */
  loserId: string | null;
  awardEvents?: TressetteAwardEvent[];
  /** Player IDs whose dealt hand in the current round qualifies for automatic "Busso" (3-2-A same suit, or >= 3 of rank 3/2/1). */
  bussoPlayerIds?: string[];
  premoves: TressettePremove[];
}

export interface CreateTressetteMatchOptions {
  randomizeSeating?: boolean;
  randomizeDealer?: boolean;
  specialRulesByPlayer?: Record<string, readonly SpecialRuleId[]>;
}

export function playerHasTressetteSpecialRule(
  state: Pick<TressetteMatchState, 'specialRulesByPlayer'>,
  playerId: string,
  ruleId: SpecialRuleId
): boolean {
  const rules = state.specialRulesByPlayer?.[playerId];
  return Boolean(rules && rules.includes(ruleId));
}

export function isPerpetualLeggeIvanActiveForTressettePlayer(
  state: Pick<TressetteMatchState, 'rules' | 'leggeIvanUsed' | 'specialRulesByPlayer' | 'players'>,
  playerId: string
): boolean {
  if (!state.rules.leggeIvanEnabled || state.leggeIvanUsed) {
    return false;
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isBot) {
    return false;
  }
  return playerHasTressetteSpecialRule(state, playerId, 'legge_ivan_perpetua');
}

export interface TressetteDeckPlan {
  cardsPerPlayer: number;
  removeAllFours: boolean;
  removeRandomFive: boolean;
}

export interface TressetteStandingRow {
  rank: number;
  playerId: string;
  name: string;
  isBot: boolean;
  score: number;
  isWinner: boolean;
  isLast: boolean;
  cappottiMade: number;
  cappottiSuffered: number;
  handsPlayed: number;
  avgPointsPerHand: number;
  awards: TressetteAward[];
}

export interface TressetteMatchPlayerStatsRow {
  playerId: string;
  rank: number;
  isWinner: boolean;
  tressette: {
    handsPlayed: number;
    pointsTotal: number;
    cappottiMade: number;
    cappottiSuffered: number;
    isLast: boolean;
  };
  badges: Record<string, number>;
}

const ALL_SUITS: readonly EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
const ALL_RANKS: readonly EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const ALLOWED_TIMERS = new Set([0, 15, 20, 30]);
const ALLOWED_DIFFICULTIES = new Set<BotDifficulty>([
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
]);
const ALLOWED_TARGETS = new Set<number>(TRESSETTE_TARGET_SCORE_OPTIONS);

/**
 * Tressette rank strength (weakest 0 -> strongest 9):
 * 4 < 5 < 6 < 7 < Fante(8) < Cavallo(9) < Re(10) < Asso(1) < Due(2) < Tre(3)
 */
const TRESSETTE_RANK_POWER: Readonly<Record<EngineRank, number>> = {
  4: 0,
  5: 1,
  6: 2,
  7: 3,
  8: 4,
  9: 5,
  10: 6,
  1: 7,
  2: 8,
  3: 9,
};

const SUIT_SORT_ORDER: Readonly<Record<EngineSuit, number>> = {
  bastoni: 0,
  spade: 1,
  coppe: 2,
  denari: 3,
};

function shuffleArray<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(rng() * (i + 1))));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function normalizeTressetteRules(
  raw?: Partial<TressetteRules> | null
): TressetteRules {
  const rawTarget = Number(raw?.targetScore);
  const targetScore: TressetteTargetScore = ALLOWED_TARGETS.has(rawTarget)
    ? (rawTarget as TressetteTargetScore)
    : DEFAULT_TRESSETTE_RULES.targetScore;

  const rawTimer = Number(raw?.turnTimerSeconds);
  const turnTimerSeconds = ALLOWED_TIMERS.has(rawTimer)
    ? rawTimer
    : DEFAULT_TRESSETTE_RULES.turnTimerSeconds;

  const botDifficulty: BotDifficulty =
    typeof raw?.botDifficulty === 'string' &&
    ALLOWED_DIFFICULTIES.has(raw.botDifficulty as BotDifficulty)
      ? (raw.botDifficulty as BotDifficulty)
      : DEFAULT_TRESSETTE_RULES.botDifficulty;

  return {
    targetScore,
    turnTimerSeconds,
    botDifficulty,
    botPersonalities:
      raw?.botPersonalities === undefined
        ? Boolean(DEFAULT_TRESSETTE_RULES.botPersonalities)
        : Boolean(raw.botPersonalities),
    leggeIvanEnabled: Boolean(raw?.leggeIvanEnabled),
  };
}

export function getTressetteDeckPlan(playerCount: number): TressetteDeckPlan {
  switch (playerCount) {
    case 4:
      return { cardsPerPlayer: 10, removeAllFours: false, removeRandomFive: false };
    case 5:
      return { cardsPerPlayer: 8, removeAllFours: false, removeRandomFive: false };
    case 6:
      return { cardsPerPlayer: 6, removeAllFours: true, removeRandomFive: false };
    case 7:
      return { cardsPerPlayer: 5, removeAllFours: true, removeRandomFive: true };
    case 8:
      return { cardsPerPlayer: 5, removeAllFours: false, removeRandomFive: false };
    default:
      throw new Error(
        `Tressette a perdere richiede da ${TRESSETTE_MIN_PLAYERS} a ${TRESSETTE_MAX_PLAYERS} giocatori (ricevuti: ${playerCount}).`
      );
  }
}

export function buildTressetteHandDeck(
  playerCount: number,
  rng: () => number = Math.random
): {
  deck: CardInstance[];
  removedCards: CardInstance[];
  exposedRemovedCard: CardInstance | null;
  cardsPerPlayer: number;
} {
  const plan = getTressetteDeckPlan(playerCount);
  const fullDeck: CardInstance[] = [];
  for (const suit of ALL_SUITS) {
    for (const rank of ALL_RANKS) {
      fullDeck.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }

  const removedCards: CardInstance[] = [];
  let exposedRemovedCard: CardInstance | null = null;

  let remaining = fullDeck;
  if (plan.removeAllFours) {
    for (const card of fullDeck) {
      if (card.rank === 4) {
        removedCards.push(card);
      }
    }
    remaining = remaining.filter((c) => c.rank !== 4);
  }

  if (plan.removeRandomFive) {
    const fives = remaining.filter((c) => c.rank === 5);
    const pickIdx = Math.min(fives.length - 1, Math.max(0, Math.floor(rng() * fives.length)));
    exposedRemovedCard = fives[pickIdx];
    removedCards.push(exposedRemovedCard);
    remaining = remaining.filter((c) => c.id !== exposedRemovedCard!.id);
  }

  return {
    deck: shuffleArray(remaining, rng),
    removedCards,
    exposedRemovedCard,
    cardsPerPlayer: plan.cardsPerPlayer,
  };
}

export function getTressetteRankPower(rank: EngineRank): number {
  return TRESSETTE_RANK_POWER[rank];
}

export function compareTressetteSameSuitRank(a: EngineRank, b: EngineRank): number {
  return TRESSETTE_RANK_POWER[a] - TRESSETTE_RANK_POWER[b];
}

export function isAssoDiBastoni(card: Pick<CardInstance, 'suit' | 'rank'>): boolean {
  return card.suit === 'bastoni' && card.rank === 1;
}

/**
 * Returns the penalty value of a card in thirds (3 thirds = 1 full point):
 * - Asso di Bastoni: 11 points = 33 thirds
 * - Other Aces (Denari, Coppe, Spade): 1 point = 3 thirds
 * - Re (10), Cavallo (9), Fante (8), Due (2), Tre (3): 1/3 point = 1 third
 * - 7, 6, 5, 4: 0 thirds
 */
export function getTressetteCardThirds(card: Pick<CardInstance, 'suit' | 'rank'>): number {
  if (card.rank === 1) {
    return card.suit === 'bastoni' ? 33 : 3;
  }
  if (
    card.rank === 3 ||
    card.rank === 2 ||
    card.rank === 10 ||
    card.rank === 9 ||
    card.rank === 8
  ) {
    return 1;
  }
  return 0;
}

export function getTressetteTrickThirds(trick: readonly TressettePlayedCard[]): number {
  let sum = 0;
  for (const play of trick) {
    sum += getTressetteCardThirds(play.card);
  }
  return sum;
}

/** Display helper: only integer points are ever shown on screen (extra thirds are truncated). */
export function getTressetteIntegerPoints(thirds: number): number {
  return Math.floor(Math.max(0, thirds) / 3);
}

/** Counterclockwise turn/dealer progression matching BiscaHub seating order (right of dealer). */
export function getNextTressettePlayerIndex(playerCount: number, fromIndex: number): number {
  if (playerCount <= 0) return 0;
  return (fromIndex - 1 + playerCount) % playerCount;
}

export function sortTressetteHand(
  hand: readonly CardInstance[],
  mode: 'suit' | 'power' = 'suit'
): CardInstance[] {
  const copy = [...hand];
  if (mode === 'power') {
    copy.sort((a, b) => {
      const powerDiff = TRESSETTE_RANK_POWER[a.rank] - TRESSETTE_RANK_POWER[b.rank];
      if (powerDiff !== 0) return powerDiff;
      return SUIT_SORT_ORDER[a.suit] - SUIT_SORT_ORDER[b.suit];
    });
    return copy;
  }
  copy.sort((a, b) => {
    const suitDiff = SUIT_SORT_ORDER[a.suit] - SUIT_SORT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    return TRESSETTE_RANK_POWER[a.rank] - TRESSETTE_RANK_POWER[b.rank];
  });
  return copy;
}

/**
 * Computes legal plays for Tressette a perdere:
 * - Follow suit is mandatory whenever the player holds at least one card of the lead suit.
 * - On the FIRST trick of every hand (`trickIndex === 0`), NO ONE may play Bastoni unless they
 *   have no non-Bastoni cards at all (applies to leading, following, and discarding).
 */
export function getLegalCardsForTressettePlay(params: {
  hand: readonly CardInstance[];
  tableTrick: readonly TressettePlayedCard[];
  trickIndex: number;
}): CardInstance[] {
  const { hand, tableTrick, trickIndex } = params;
  if (hand.length === 0) return [];

  let pool: readonly CardInstance[] = hand;
  if (trickIndex === 0) {
    const nonBastoni = hand.filter((c) => c.suit !== 'bastoni');
    if (nonBastoni.length > 0) {
      pool = nonBastoni;
    }
  }

  if (tableTrick.length > 0) {
    const leadSuit = tableTrick[0].card.suit;
    const sameSuit = pool.filter((c) => c.suit === leadSuit);
    if (sameSuit.length > 0) {
      return sameSuit;
    }
  }

  return [...pool];
}

/**
 * True when Bastoni cards in the player's hand are currently blocked specifically
 * because it is the first trick of the hand (useful for subtle table UI messaging).
 */
export function isFirstTrickBastoniRestricted(params: {
  hand: readonly CardInstance[];
  tableTrick: readonly TressettePlayedCard[];
  trickIndex: number;
}): boolean {
  const { hand, tableTrick, trickIndex } = params;
  if (trickIndex !== 0) return false;
  const hasBastoni = hand.some((c) => c.suit === 'bastoni');
  if (!hasBastoni) return false;
  const hasNonBastoni = hand.some((c) => c.suit !== 'bastoni');
  if (!hasNonBastoni) return false;
  if (tableTrick.length === 0) return true;
  const leadSuit = tableTrick[0].card.suit;
  if (leadSuit === 'bastoni') return true;
  // Void in lead suit -> discarding, where Bastoni would otherwise be legal
  return !hand.some((c) => c.suit === leadSuit);
}

/**
 * Resolves the winner of a completed trick:
 * highest Tressette rank among cards matching the lead suit (no trump suit).
 */
export function resolveTressetteTrickWinner(
  trick: readonly TressettePlayedCard[]
): TressettePlayedCard {
  if (trick.length === 0) {
    throw new Error('Impossibile determinare il vincitore di una presa vuota.');
  }
  const leadSuit = trick[0].card.suit;
  let winner = trick[0];
  let bestPower = TRESSETTE_RANK_POWER[winner.card.rank];

  for (let i = 1; i < trick.length; i++) {
    const play = trick[i];
    if (play.card.suit !== leadSuit) continue;
    const power = TRESSETTE_RANK_POWER[play.card.rank];
    if (power > bestPower) {
      bestPower = power;
      winner = play;
    }
  }

  return winner;
}

/**
 * Pure end-of-hand scoring implementing truncation of leftover thirds, Sciacquone, and Cappotto:
 * - Every player other than the last-trick winner gets `Math.floor(handThirds / 3)`.
 * - The last-trick winner gets `21 - sum(integer points of all other players)` (Sciacquone),
 *   so every normal hand distributes exactly 21 integer points.
 * - If the last-trick winner closes at 21 (i.e. all other players scored 0 integer points),
 *   Cappotto triggers: the Cappotto maker takes 0 and every other player takes +21.
 */
export function scoreTressetteHand(params: {
  players: readonly Pick<
    TressettePlayerState,
    'id' | 'name' | 'score' | 'tricksWon' | 'handThirds'
  >[];
  lastTrickWinnerId: string;
}): {
  results: TressetteHandPlayerResult[];
  sciacquonePoints: number;
  cappottoPlayerId: string | null;
} {
  const { players, lastTrickWinnerId } = params;
  if (!players.some((p) => p.id === lastTrickWinnerId)) {
    throw new Error(`Vincitore dell'ultima presa non trovato: ${lastTrickWinnerId}`);
  }

  const rawById = new Map<string, number>();
  let othersSum = 0;

  for (const p of players) {
    const rawInt = getTressetteIntegerPoints(p.handThirds);
    rawById.set(p.id, rawInt);
    if (p.id !== lastTrickWinnerId) {
      othersSum += rawInt;
    }
  }

  const sciacquonePoints = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersSum);
  const isCappotto = sciacquonePoints >= TRESSETTE_HAND_TOTAL_POINTS && othersSum === 0;
  const cappottoPlayerId = isCappotto ? lastTrickWinnerId : null;

  const results: TressetteHandPlayerResult[] = players.map((p) => {
    const rawCardPoints = rawById.get(p.id) ?? 0;
    const wonLastTrick = p.id === lastTrickWinnerId;
    const isCappottoMaker = isCappotto && wonLastTrick;
    const sufferedCappotto = isCappotto && !wonLastTrick;

    let pointsDelta: number;
    if (isCappotto) {
      pointsDelta = wonLastTrick ? 0 : TRESSETTE_HAND_TOTAL_POINTS;
    } else {
      pointsDelta = wonLastTrick ? sciacquonePoints : rawCardPoints;
    }

    return {
      playerId: p.id,
      name: p.name,
      tricksWon: p.tricksWon,
      cardThirds: p.handThirds,
      rawCardPoints,
      wonLastTrick,
      pointsDelta,
      totalScoreAfter: p.score + pointsDelta,
      isCappottoMaker,
      sufferedCappotto,
    };
  });

  return {
    results,
    sciacquonePoints,
    cappottoPlayerId,
  };
}

export function detectTressetteHandArmadioKinds(
  hand: readonly CardInstance[]
): ('armadio' | 'armadio_a_parete')[] {
  if (hand.length < 3) return [];
  const kinds: ('armadio' | 'armadio_a_parete')[] = [];
  for (const suit of ALL_SUITS) {
    const ranks = new Set(hand.filter((c) => c.suit === suit).map((c) => c.rank));
    if (ranks.has(10) && ranks.has(9) && ranks.has(8)) {
      if (ranks.has(7) || ranks.has(1)) {
        kinds.push('armadio_a_parete');
      } else {
        kinds.push('armadio');
      }
    }
  }
  return kinds;
}

export function hasTressetteBussoHand(hand: readonly CardInstance[]): boolean {
  if (hand.length < 3) return false;
  let ones = 0;
  let twos = 0;
  let threes = 0;
  const suitMasks: Record<EngineSuit, number> = {
    denari: 0,
    coppe: 0,
    spade: 0,
    bastoni: 0,
  };
  for (const card of hand) {
    if (card.rank === 1) {
      ones += 1;
      suitMasks[card.suit] |= 1;
    } else if (card.rank === 2) {
      twos += 1;
      suitMasks[card.suit] |= 2;
    } else if (card.rank === 3) {
      threes += 1;
      suitMasks[card.suit] |= 4;
    }
  }
  if (ones >= 3 || twos >= 3 || threes >= 3) {
    return true;
  }
  return (
    suitMasks.denari === 7 ||
    suitMasks.coppe === 7 ||
    suitMasks.spade === 7 ||
    suitMasks.bastoni === 7
  );
}

export function dealTressetteHand(
  state: TressetteMatchState,
  rng: () => number = Math.random
): TressetteMatchState {
  const playerCount = state.players.length;
  const { deck, removedCards, exposedRemovedCard, cardsPerPlayer } = buildTressetteHandDeck(
    playerCount,
    rng
  );

  const handNumber = state.roundIndex + 1;
  const dealAwards: TressetteAwardEvent[] = [];
  const bussoPlayerIds: string[] = [];
  let cursor = 0;
  const players: TressettePlayerState[] = state.players.map((p) => {
    const dealt = deck.slice(cursor, cursor + cardsPerPlayer);
    cursor += cardsPerPlayer;
    for (const kind of detectTressetteHandArmadioKinds(dealt)) {
      dealAwards.push({ kind, playerId: p.id, roundNumber: handNumber });
    }
    if (hasTressetteBussoHand(dealt)) {
      bussoPlayerIds.push(p.id);
    }
    return {
      ...p,
      hand: dealt,
      tricksWon: 0,
      handThirds: 0,
    };
  });

  const firstLeader = getNextTressettePlayerIndex(playerCount, state.dealerIndex);

  return {
    ...state,
    players,
    trickIndex: 0,
    cardsPerPlayer,
    turnIndex: firstLeader,
    leadPlayerIndex: firstLeader,
    phase: 'PLAYING',
    tableTrick: [],
    lastTrick: [],
    trickHistory: [],
    playedInRound: [],
    removedCards,
    exposedRemovedCard,
    knownVoidSuitsByPlayer: {},
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    awardEvents: [...(state.awardEvents ?? []), ...dealAwards],
    bussoPlayerIds,
    premoves: [],
  };
}

export function createTressetteMatch(
  playerSpecs: readonly { id: string; name: string; isBot: boolean }[],
  rules: Partial<TressetteRules> = DEFAULT_TRESSETTE_RULES,
  rng: () => number = Math.random,
  options: CreateTressetteMatchOptions = {}
): TressetteMatchState {
  // Validate 4..8 player count upfront via deck plan
  const plan = getTressetteDeckPlan(playerSpecs.length);
  const normalizedRules = normalizeTressetteRules(rules);

  const orderedSpecs = options.randomizeSeating
    ? shuffleArray(playerSpecs, rng)
    : [...playerSpecs];

  const players: TressettePlayerState[] = orderedSpecs.map((spec) => ({
    id: spec.id,
    name: spec.name,
    isBot: spec.isBot,
    score: 0,
    hand: [],
    tricksWon: 0,
    handThirds: 0,
  }));

  let specialRulesByPlayer: Record<string, SpecialRuleId[]> | undefined;
  if (options.specialRulesByPlayer) {
    const cleaned: Record<string, SpecialRuleId[]> = {};
    for (const p of players) {
      if (p.isBot) continue;
      const rawList = options.specialRulesByPlayer[p.id];
      if (!rawList || rawList.length === 0) continue;
      const deduped = Array.from(new Set(rawList));
      if (deduped.length > 0) {
        cleaned[p.id] = deduped;
      }
    }
    if (Object.keys(cleaned).length > 0) {
      specialRulesByPlayer = cleaned;
    }
  }

  const dealerIndex =
    options.randomizeDealer && players.length > 0
      ? Math.min(players.length - 1, Math.max(0, Math.floor(rng() * players.length)))
      : 0;

  const firstLeader = getNextTressettePlayerIndex(players.length, dealerIndex);

  const initial: TressetteMatchState = {
    gameType: 'tressette_perdere',
    rules: normalizedRules,
    players,
    roundIndex: 0,
    trickIndex: 0,
    cardsPerPlayer: plan.cardsPerPlayer,
    dealerIndex,
    turnIndex: firstLeader,
    leadPlayerIndex: firstLeader,
    phase: 'PLAYING',
    tableTrick: [],
    lastTrick: [],
    trickHistory: [],
    playedInRound: [],
    removedCards: [],
    exposedRemovedCard: null,
    knownVoidSuitsByPlayer: {},
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    leggeIvanUsed: false,
    ...(specialRulesByPlayer ? { specialRulesByPlayer } : {}),
    history: [],
    winnerIds: [],
    loserId: null,
    awardEvents: [],
    bussoPlayerIds: [],
    premoves: [],
  };

  return dealTressetteHand(initial, rng);
}

export function playTressetteCard(
  state: TressetteMatchState,
  playerId: string,
  cardId: string
): TressetteMatchState {
  if (state.phase !== 'PLAYING') {
    throw new Error('Impossibile giocare una carta fuori dalla fase PLAYING.');
  }
  const activePlayer = state.players[state.turnIndex];
  if (!activePlayer || activePlayer.id !== playerId) {
    throw new Error('Non è il turno di questo giocatore.');
  }

  const card = activePlayer.hand.find((c) => c.id === cardId);
  if (!card) {
    throw new Error(`Carta ${cardId} non presente nella mano del giocatore.`);
  }

  const legalCards = getLegalCardsForTressettePlay({
    hand: activePlayer.hand,
    tableTrick: state.tableTrick,
    trickIndex: state.trickIndex,
  });
  if (!legalCards.some((c) => c.id === cardId)) {
    throw new Error(`Carta ${cardId} non giocabile in questa presa.`);
  }

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex
      ? { ...p, hand: p.hand.filter((c) => c.id !== cardId) }
      : p
  );
  const tableTrick: TressettePlayedCard[] = [...state.tableTrick, { playerId, card }];
  const playedInRound: CardInstance[] = [...state.playedInRound, card];
  const premoves = (state.premoves ?? []).filter((pm) => pm.playerId !== playerId);

  // Update publicly observable void suits deduced strictly from legal play rules
  const newlyRevealedVoids: EngineSuit[] = [];
  if (state.trickIndex === 0 && card.suit === 'bastoni') {
    newlyRevealedVoids.push('denari', 'coppe', 'spade');
  }
  if (state.tableTrick.length > 0) {
    const leadSuit = state.tableTrick[0].card.suit;
    if (card.suit !== leadSuit && !(state.trickIndex === 0 && leadSuit === 'bastoni')) {
      newlyRevealedVoids.push(leadSuit);
    }
  }

  let knownVoidSuitsByPlayer = state.knownVoidSuitsByPlayer ?? {};
  if (newlyRevealedVoids.length > 0) {
    const prevList = knownVoidSuitsByPlayer[playerId] ?? [];
    const merged = Array.from(new Set([...prevList, ...newlyRevealedVoids]));
    if (merged.length !== prevList.length) {
      knownVoidSuitsByPlayer = {
        ...knownVoidSuitsByPlayer,
        [playerId]: merged,
      };
    }
  }

  if (tableTrick.length < players.length) {
    const nextTurn = getNextTressettePlayerIndex(players.length, state.turnIndex);
    return {
      ...state,
      players,
      tableTrick,
      playedInRound,
      knownVoidSuitsByPlayer,
      turnIndex: nextTurn,
      premoves,
    };
  }

  const winnerPlay = resolveTressetteTrickWinner(tableTrick);
  const winnerIndex = players.findIndex((p) => p.id === winnerPlay.playerId);
  const winnerPlayer = players[winnerIndex];
  const trickThirds = getTressetteTrickThirds(tableTrick);
  const assoPlay = tableTrick.find((t) => isAssoDiBastoni(t.card));
  const hasAssoBastoni = Boolean(assoPlay);

  const trickAwardEvents: TressetteAwardEvent[] = [];
  if (assoPlay) {
    const handNumber = state.roundIndex + 1;
    trickAwardEvents.push({
      kind: 'asso_bastoni_taken',
      playerId: winnerPlayer.id,
      roundNumber: handNumber,
      trickIndex: state.trickIndex,
      targetPlayerId: assoPlay.playerId,
    });
    if (tableTrick[0].card.suit !== 'bastoni' && assoPlay.playerId !== winnerPlayer.id) {
      trickAwardEvents.push({
        kind: 'serpiente',
        playerId: assoPlay.playerId,
        roundNumber: handNumber,
        trickIndex: state.trickIndex,
        targetPlayerId: winnerPlayer.id,
      });
    }
    const winRank = winnerPlay.card.rank;
    if (winRank === 4 || winRank === 5 || winRank === 6 || winRank === 7) {
      trickAwardEvents.push({
        kind: 'bastonato',
        playerId: winnerPlayer.id,
        roundNumber: handNumber,
        trickIndex: state.trickIndex,
        targetPlayerId: assoPlay.playerId,
      });
    }
  }

  let lastTrickMessage = `Prende ${winnerPlayer.name}!`;
  if (hasAssoBastoni) {
    lastTrickMessage = `${winnerPlayer.name} si prende l’Asso di Bastoni! (+11)`;
  } else if (trickThirds >= 6) {
    const pts = getTressetteIntegerPoints(trickThirds);
    lastTrickMessage = `Prende ${winnerPlayer.name}! (+${pts} pt)`;
  }

  return {
    ...state,
    players,
    tableTrick,
    playedInRound,
    knownVoidSuitsByPlayer,
    phase: 'TRICK_COMPLETE',
    leadPlayerIndex: winnerIndex,
    turnIndex: winnerIndex,
    lastTrickWinnerId: winnerPlayer.id,
    lastTrickMessage,
    ...(trickAwardEvents.length > 0
      ? { awardEvents: [...(state.awardEvents ?? []), ...trickAwardEvents] }
      : {}),
    premoves,
  };
}

export function advanceAfterTressetteTrick(
  state: TressetteMatchState
): TressetteMatchState {
  if (state.phase !== 'TRICK_COMPLETE' || state.tableTrick.length === 0) {
    return state;
  }

  const winnerId =
    state.lastTrickWinnerId ?? resolveTressetteTrickWinner(state.tableTrick).playerId;
  const winnerIndex = state.players.findIndex((p) => p.id === winnerId);
  if (winnerIndex === -1) {
    throw new Error(`Vincitore della presa non trovato: ${winnerId}`);
  }

  const trickThirds = getTressetteTrickThirds(state.tableTrick);
  const updatedAfterTrick = state.players.map((p, idx) =>
    idx === winnerIndex
      ? {
          ...p,
          tricksWon: p.tricksWon + 1,
          handThirds: p.handThirds + trickThirds,
        }
      : p
  );

  const handFinished = updatedAfterTrick.every((p) => p.hand.length === 0);
  if (!handFinished) {
    return {
      ...state,
      players: updatedAfterTrick,
      trickIndex: state.trickIndex + 1,
      phase: 'PLAYING',
      leadPlayerIndex: winnerIndex,
      turnIndex: winnerIndex,
      lastTrick: [...state.tableTrick],
      trickHistory: [...(state.trickHistory ?? []), [...state.tableTrick]],
      tableTrick: [],
      lastTrickMessage: null,
    };
  }

  // Hand completed -> score with truncation + Sciacquone + Cappotto
  const { results, sciacquonePoints, cappottoPlayerId } = scoreTressetteHand({
    players: updatedAfterTrick,
    lastTrickWinnerId: winnerId,
  });

  const deltaById = new Map(results.map((r) => [r.playerId, r.pointsDelta]));
  const provisionalPlayers: TressettePlayerState[] = updatedAfterTrick.map((p) => ({
    ...p,
    score: p.score + (deltaById.get(p.id) ?? 0),
  }));

  const dyingPlayers = provisionalPlayers.filter((p) => p.score >= state.rules.targetScore);
  const dyingPlayerIds = new Set(dyingPlayers.map((p) => p.id));
  const leggeIvanTriggered =
    Boolean(state.rules.leggeIvanEnabled) &&
    !state.leggeIvanUsed &&
    dyingPlayerIds.size > 0;
  // Legge Ivan ∞+: se raggiunge/supera la soglia SOLO il giocatore con la regola speciale
  // (e nessun altro), rientra al punteggio di ripartenza e la Legge Ivan resta attiva.
  // Se succede insieme ad altri o a un altro pirata per primo, si consuma normalmente per tutti.
  const leggeIvanPerpetualTriggered =
    leggeIvanTriggered &&
    dyingPlayers.length === 1 &&
    !dyingPlayers[0].isBot &&
    playerHasTressetteSpecialRule(state, dyingPlayers[0].id, 'legge_ivan_perpetua');
  const reviveScore = getTressetteLeggeIvanReviveScore(state.rules.targetScore);
  const nextLeggeIvanUsed =
    Boolean(state.leggeIvanUsed) || (leggeIvanTriggered && !leggeIvanPerpetualTriggered);

  const scoredPlayers: TressettePlayerState[] = leggeIvanTriggered
    ? provisionalPlayers.map((p) =>
        dyingPlayerIds.has(p.id) ? { ...p, score: reviveScore } : p
      )
    : provisionalPlayers;

  const finalResults: TressetteHandPlayerResult[] = leggeIvanTriggered
    ? results.map((r) =>
        dyingPlayerIds.has(r.playerId)
          ? { ...r, totalScoreAfter: reviveScore, revivedByLeggeIvan: true }
          : r
      )
    : results;

  const maxScore = Math.max(...scoredPlayers.map((p) => p.score));
  const minScore = Math.min(...scoredPlayers.map((p) => p.score));
  const worstPlayers = scoredPlayers.filter((p) => p.score === maxScore);
  const thresholdReached = maxScore >= state.rules.targetScore;
  const matchEnded = thresholdReached && worstPlayers.length === 1;
  const tiebreakOvertimeTriggered = thresholdReached && worstPlayers.length > 1;

  const entry: TressetteHandHistoryEntry = {
    handNumber: state.roundIndex + 1,
    cardsPerPlayer: state.cardsPerPlayer,
    exposedRemovedCard: state.exposedRemovedCard,
    lastTrickWinnerId: winnerId,
    sciacquonePoints,
    cappottoPlayerId,
    tiebreakOvertimeTriggered,
    ...(tiebreakOvertimeTriggered
      ? { tiedWorstPlayerIds: worstPlayers.map((p) => p.id) }
      : {}),
    ...(leggeIvanTriggered
      ? {
          leggeIvanTriggered: true,
          leggeIvanReviveScore: reviveScore,
          ...(leggeIvanPerpetualTriggered ? { leggeIvanPerpetualTriggered: true } : {}),
        }
      : {}),
    results: finalResults,
  };

  return {
    ...state,
    players: scoredPlayers,
    phase: matchEnded ? 'GAME_OVER' : 'ROUND_SUMMARY',
    lastTrick: [...state.tableTrick],
    tableTrick: [],
    lastTrickMessage: null,
    leggeIvanUsed: nextLeggeIvanUsed,
    history: [...state.history, entry],
    winnerIds: matchEnded
      ? scoredPlayers.filter((p) => p.score === minScore).map((p) => p.id)
      : [],
    loserId: matchEnded ? worstPlayers[0].id : null,
    premoves: [],
  };
}

export function startNextTressetteHand(
  state: TressetteMatchState,
  rng: () => number = Math.random
): TressetteMatchState {
  if (state.phase !== 'ROUND_SUMMARY') {
    throw new Error('Impossibile avviare una nuova mano fuori da ROUND_SUMMARY.');
  }
  const nextDealer = getNextTressettePlayerIndex(state.players.length, state.dealerIndex);
  return dealTressetteHand(
    {
      ...state,
      roundIndex: state.roundIndex + 1,
      dealerIndex: nextDealer,
    },
    rng
  );
}

export function setTressettePremove(
  state: TressetteMatchState,
  playerId: string,
  cardId: string
): TressetteMatchState {
  if (state.phase !== 'PLAYING' && state.phase !== 'TRICK_COMPLETE') {
    return state;
  }
  const playerIdx = state.players.findIndex((p) => p.id === playerId);
  if (playerIdx === -1) return state;
  const player = state.players[playerIdx];
  if (player.isBot || player.hand.length <= 1) return state;
  if (state.phase === 'PLAYING' && state.turnIndex === playerIdx) return state;
  if (!player.hand.some((c) => c.id === cardId)) return state;

  const filtered = (state.premoves ?? []).filter((pm) => pm.playerId !== playerId);
  return {
    ...state,
    premoves: [...filtered, { playerId, cardId }],
  };
}

export function clearTressettePremove(
  state: TressetteMatchState,
  playerId: string
): TressetteMatchState {
  if (!state.premoves || state.premoves.length === 0) return state;
  const next = state.premoves.filter((pm) => pm.playerId !== playerId);
  if (next.length === state.premoves.length) return state;
  return {
    ...state,
    premoves: next,
  };
}

/**
 * Returns the player's locked premove ONLY if it is currently legal on their turn
 * (in Tressette, lead suit / Trick-1 Bastoni rules can invalidate a premoved card;
 * returning null signals the caller to clear it gracefully and wait for a legal choice).
 */
export function getExecutableTressettePremove(
  state: TressetteMatchState,
  playerId: string
): TressettePremove | null {
  if (state.phase !== 'PLAYING') return null;
  const active = state.players[state.turnIndex];
  if (!active || active.id !== playerId || active.isBot) return null;
  const pm = (state.premoves ?? []).find((item) => item.playerId === playerId);
  if (!pm) return null;
  const legal = getLegalCardsForTressettePlay({
    hand: active.hand,
    tableTrick: state.tableTrick,
    trickIndex: state.trickIndex,
  });
  return legal.some((c) => c.id === pm.cardId) ? pm : null;
}

export function convertTressettePlayerToBot(
  state: TressetteMatchState,
  targetPlayerId: string
): TressetteMatchState {
  const exists = state.players.some((p) => p.id === targetPlayerId && !p.isBot);
  if (!exists) return state;
  const nextState: TressetteMatchState = {
    ...state,
    players: state.players.map((p) =>
      p.id === targetPlayerId ? { ...p, isBot: true } : p
    ),
    premoves: (state.premoves ?? []).filter((pm) => pm.playerId !== targetPlayerId),
  };
  if (state.specialRulesByPlayer && targetPlayerId in state.specialRulesByPlayer) {
    const remaining = { ...state.specialRulesByPlayer };
    delete remaining[targetPlayerId];
    if (Object.keys(remaining).length > 0) {
      nextState.specialRulesByPlayer = remaining;
    } else {
      delete nextState.specialRulesByPlayer;
    }
  }
  return nextState;
}

/**
 * Computes the scope key for per-round quick-phrase limits (3 non-automatic phrases per round per player).
 * Stays constant across every trick and ROUND_SUMMARY of the round and resets when `roundIndex` advances.
 */
export function getTressetteHandReactionKey(state: Pick<TressetteMatchState, 'roundIndex'>): string {
  return String(state.roundIndex);
}

/**
 * Computes standings ordered by cumulative score ascending (lower score = better rank).
 * Ties share the same rank using standard competition ranking (1, 1, 3, 4).
 */
export function computeTressetteStandings(
  state: TressetteMatchState
): TressetteStandingRow[] {
  const handsPlayed = state.history.length;
  const statsById = new Map<
    string,
    {
      cappottiMade: number;
      cappottiSuffered: number;
      revivedByIvan: boolean;
      armadioCount: number;
      armadioPareteCount: number;
      bastonatoCount: number;
      serpienteCount: number;
      assoTakenCount: number;
      spazzinoCount: number;
      intoccabileCount: number;
    }
  >();

  for (const p of state.players) {
    statsById.set(p.id, {
      cappottiMade: 0,
      cappottiSuffered: 0,
      revivedByIvan: false,
      armadioCount: 0,
      armadioPareteCount: 0,
      bastonatoCount: 0,
      serpienteCount: 0,
      assoTakenCount: 0,
      spazzinoCount: 0,
      intoccabileCount: 0,
    });
  }

  for (const ev of state.awardEvents ?? []) {
    const s = statsById.get(ev.playerId);
    if (!s) continue;
    if (ev.kind === 'armadio') s.armadioCount += 1;
    else if (ev.kind === 'armadio_a_parete') s.armadioPareteCount += 1;
    else if (ev.kind === 'bastonato') s.bastonatoCount += 1;
    else if (ev.kind === 'serpiente') s.serpienteCount += 1;
    else if (ev.kind === 'asso_bastoni_taken') s.assoTakenCount += 1;
  }

  for (const h of state.history) {
    for (const r of h.results) {
      const s = statsById.get(r.playerId);
      if (!s) continue;
      if (r.isCappottoMaker) s.cappottiMade += 1;
      if (r.sufferedCappotto) s.cappottiSuffered += 1;
      if (r.revivedByLeggeIvan) s.revivedByIvan = true;
      if (
        !h.cappottoPlayerId &&
        r.wonLastTrick &&
        h.sciacquonePoints - r.rawCardPoints >= 3
      ) {
        s.spazzinoCount += 1;
      }
      if (r.pointsDelta === 0 && !r.isCappottoMaker) {
        s.intoccabileCount += 1;
      }
    }
  }

  const allStats = Array.from(statsById.values());
  const maxAssoTaken = Math.max(0, ...allStats.map((s) => s.assoTakenCount));
  const maxArmadio = Math.max(0, ...allStats.map((s) => s.armadioCount));
  const maxArmadioParete = Math.max(0, ...allStats.map((s) => s.armadioPareteCount));
  const maxBastonato = Math.max(0, ...allStats.map((s) => s.bastonatoCount));
  const maxSerpiente = Math.max(0, ...allStats.map((s) => s.serpienteCount));
  const maxSpazzino = Math.max(0, ...allStats.map((s) => s.spazzinoCount));
  const maxIntoccabile = Math.max(0, ...allStats.map((s) => s.intoccabileCount));
  const winnerSet = new Set(state.winnerIds);
  const isOver = state.phase === 'GAME_OVER';

  const sorted = [...state.players].sort((a, b) => a.score - b.score);

  let prevRank = 1;
  return sorted.map((p, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const isTie = Boolean(prev && prev.score === p.score);
    const rank = idx === 0 ? 1 : isTie ? prevRank : idx + 1;
    prevRank = rank;

    const s = statsById.get(p.id)!;
    const isWinner = isOver && winnerSet.has(p.id);
    const isLast = isOver && state.loserId === p.id;
    const awards: TressetteAward[] = [];

    if (isWinner && !s.revivedByIvan) {
      awards.push({
        id: 're_dei_pirati',
        label: 'Re dei Pirati',
        description: 'Vince senza usare la Legge Ivan',
      });
    }
    if (isWinner && handsPlayed >= 1 && p.score < 2 * handsPlayed) {
      awards.push({
        id: 'divinita',
        label: 'Divinità',
        description: 'Vince con una media inferiore a 2 punti a mano',
      });
    }
    if (maxArmadio >= 1 && s.armadioCount === maxArmadio) {
      awards.push({
        id: 'armadio',
        label: 'Armadio',
        description: `Tutte e tre le figure dello stesso seme (${s.armadioCount}x)`,
        count: s.armadioCount,
      });
    }
    if (maxArmadioParete >= 1 && s.armadioPareteCount === maxArmadioParete) {
      awards.push({
        id: 'armadio_a_parete',
        label: 'ARMADIO',
        description: `Tutte e tre le figure concatenate con almeno il 7 o l’Asso dello stesso seme in una mano (${s.armadioPareteCount}x)`,
        count: s.armadioPareteCount,
      });
    }
    if (isWinner && s.revivedByIvan) {
      awards.push({
        id: 'miracolato',
        label: 'Miracolato',
        description: 'Rientrato con la Legge Ivan e poi vincitore',
      });
    }
    if (!isWinner && s.revivedByIvan && isLast) {
      awards.push({
        id: 'ivano',
        label: 'Ivano',
        description: 'Rientrato con la Legge Ivan e poi perdente finale',
      });
    }
    if (s.cappottiMade > 0) {
      awards.push({
        id: 'sarto',
        label: 'Sarto',
        description:
          'Realizza un Cappotto (nessun altro giocatore supera i ⅔ di punto nella mano)',
      });
    }
    if (maxBastonato >= 1 && s.bastonatoCount === maxBastonato) {
      awards.push({
        id: 'bastonato',
        label: 'Bastonato',
        description: `Prende l’Asso di Bastoni con 4, 5, 6 o 7 (${s.bastonatoCount}x)`,
        count: s.bastonatoCount,
      });
    }
    if (maxAssoTaken >= 1 && s.assoTakenCount === maxAssoTaken) {
      awards.push({
        id: 're_dei_boschi',
        label: 'Re dei Boschi',
        description: `Prende più Assi di Bastoni di tutti (${s.assoTakenCount})`,
      });
    }
    if (maxSerpiente >= 1 && s.serpienteCount === maxSerpiente) {
      awards.push({
        id: 'serpiente',
        label: 'Serpiente',
        description: `Scarica l’Asso di Bastoni su un seme diverso (${s.serpienteCount}x)`,
        count: s.serpienteCount,
      });
    }
    if (maxSpazzino >= 1 && s.spazzinoCount === maxSpazzino) {
      awards.push({
        id: 'spazzino',
        label: 'Spazzino',
        description: `Subisce uno Sciacquone con almeno 3 pt di resto (${s.spazzinoCount}x)`,
        count: s.spazzinoCount,
      });
    }
    if (maxIntoccabile >= 1 && s.intoccabileCount === maxIntoccabile) {
      awards.push({
        id: 'intoccabile',
        label: 'Intoccabile',
        description: `Chiude una mano a 0 punti (no Cappotto) (${s.intoccabileCount}x)`,
        count: s.intoccabileCount,
      });
    }

    return {
      rank,
      playerId: p.id,
      name: p.name,
      isBot: p.isBot,
      score: p.score,
      isWinner,
      isLast,
      cappottiMade: s.cappottiMade,
      cappottiSuffered: s.cappottiSuffered,
      handsPlayed,
      avgPointsPerHand:
        handsPlayed > 0 ? Number((p.score / handsPlayed).toFixed(2)) : 0,
      awards,
    };
  });
}

export function getTressetteFinalStandingsAwardSuffix(award: TressetteAward): string | null {
  if (
    (award.id === 'armadio' ||
      award.id === 'armadio_a_parete' ||
      award.id === 'bastonato' ||
      award.id === 'serpiente' ||
      award.id === 'spazzino' ||
      award.id === 'intoccabile') &&
    typeof award.count === 'number' &&
    award.count > 1
  ) {
    return `x${award.count}`;
  }
  return null;
}

/**
 * Extracts per-player score summary matching ServerGameAdapter / D1 statsStore schema.
 */
export function buildTressetteMatchPlayerStats(
  state: TressetteMatchState
): TressetteMatchPlayerStatsRow[] {
  const standings = computeTressetteStandings(state);
  return standings.map((row) => {
    const badges: Record<string, number> = {};
    for (const award of row.awards) {
      const qty = Math.max(1, Math.floor(award.count ?? 1));
      badges[award.id] = (badges[award.id] ?? 0) + qty;
    }
    return {
      playerId: row.playerId,
      rank: row.rank,
      isWinner: row.isWinner,
      tressette: {
        handsPlayed: row.handsPlayed,
        pointsTotal: row.score,
        cappottiMade: row.cappottiMade,
        cappottiSuffered: row.cappottiSuffered,
        isLast: row.isLast,
      },
      badges,
    };
  });
}
