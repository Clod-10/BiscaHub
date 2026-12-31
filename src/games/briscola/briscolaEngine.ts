import type {
  BotDifficulty,
  CardInstance,
  EngineRank,
  EngineSuit,
} from '../bisca/biscaEngine';

export const BRISCOLA_PLAYER_COUNT = 5;
export const BRISCOLA_MIN_PLAYERS = 5;
export const BRISCOLA_MAX_PLAYERS = 5;
export const BRISCOLA_CARDS_PER_PLAYER = 8;
export const BRISCOLA_TRICKS_PER_HAND = 8;
export const BRISCOLA_TOTAL_HAND_POINTS = 120;
export const BRISCOLA_MIN_BID = 61;
export const BRISCOLA_MAX_BID = 120;

export const BRISCOLA_TARGET_SCORE_OPTIONS = [3, 4, 5, 6] as const;
export type BriscolaTargetScore = (typeof BRISCOLA_TARGET_SCORE_OPTIONS)[number];
export const DEFAULT_BRISCOLA_TARGET_SCORE: BriscolaTargetScore = 4;

export interface BriscolaRules {
  targetScore: BriscolaTargetScore; // 3 | 4 | 5 | 6 (default 4)
  allowSelfCall: boolean; // default true (1 vs 4 self-call)
  showLivePoints: boolean; // default false (optional public captured points counter)
  turnTimerSeconds: number; // 15 | 20 | 30 | 0 (unlimited)
  botDifficulty: BotDifficulty;
  botPersonalities?: boolean;
}

export const DEFAULT_BRISCOLA_RULES: BriscolaRules = {
  targetScore: DEFAULT_BRISCOLA_TARGET_SCORE,
  allowSelfCall: true,
  showLivePoints: false,
  turnTimerSeconds: 0,
  botDifficulty: 'intermedio',
  botPersonalities: false,
};

export type BriscolaPhase =
  | 'AUCTION'
  | 'CALL_CARD'
  | 'PLAYING'
  | 'TRICK_COMPLETE'
  | 'ROUND_SUMMARY'
  | 'GAME_OVER';

export type BriscolaPlayerRole = 'caller' | 'partner' | 'defender';
export type BriscolaPartnerRevealReason = 'card_played' | 'manual';

export interface BriscolaPlayedCard {
  playerId: string;
  card: CardInstance;
}

export interface BriscolaPremove {
  playerId: string;
  cardId: string;
}

export interface BriscolaAuctionAction {
  playerId: string;
  type: 'bid' | 'pass';
  amount?: number;
}

export interface BriscolaAuctionState {
  /** Seat index of the forced first bidder (right of dealer). */
  openerIndex: number;
  /** Highest bid placed so far (null before the mandatory opening bid). */
  highestBid: number | null;
  /** Player ID currently holding the highest bid (null before the opening bid). */
  highestBidderId: string | null;
  /** Player IDs who have permanently passed in the current hand's auction. */
  passedPlayerIds: string[];
  /** Chronological log of auction actions in the current hand. */
  actions: BriscolaAuctionAction[];
}

export interface BriscolaPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  /** Cumulative match score across hands (can go negative; table sum is always 0). */
  score: number;
  hand: CardInstance[];
  /** Tricks won during the current hand. */
  tricksWon: number;
  /** Card points captured during the current hand (0..120). */
  handPoints: number;
}

export interface BriscolaHandPlayerResult {
  playerId: string;
  name: string;
  role: BriscolaPlayerRole;
  tricksWon: number;
  cardPoints: number;
  scoreDelta: number;
  totalScoreAfter: number;
}

export interface BriscolaHandHistoryEntry {
  handNumber: number; // 1-based
  callerId: string;
  /** Secret partner ID, or null when the caller played solo (1 vs 4). */
  partnerId: string | null;
  isSoloCall: boolean;
  auctionBid: number;
  calledCard: CardInstance;
  briscolaSuit: EngineSuit;
  partnerRevealedBy: BriscolaPartnerRevealReason | null;
  /** 0-based trick index (0..7) at which the partner/solo role was revealed. */
  partnerRevealedTrickIndex: number | null;
  /** Number of cards already on the table when revealed (0 = start of trick). */
  partnerRevealedTableLength?: number | null;
  /** True when the partner played a carico (Asso or 3) on a trick won by the caller before the last trick. */
  partnerPassedCaricoToCallerBeforeLastTrick?: boolean;
  callerTeamPoints: number;
  defenderTeamPoints: number;
  callerTeamWon: boolean;
  results: BriscolaHandPlayerResult[];
}

export type BriscolaAwardId =
  | 're_dei_pirati'
  | 'divinita'
  | 'lupo_solitario'
  | 'napoli'
  | 'asta_audace'
  | 'socio_fantasma'
  | 'colpo_di_scena'
  | 'difesa_di_ferro'
  | 'ruba_carico'
  | 'briscola_minima'
  | 'rimonta'
  | 're_d_asta';

export interface BriscolaAward {
  id: BriscolaAwardId;
  label: string;
  description: string;
  count?: number;
}

export type BriscolaAwardEvent =
  | {
      kind: 'ruba_carico';
      playerId: string;
      roundNumber: number; // 1-based hand number
      trickIndex: number; // 0-based trick index (0..7)
      capturedPoints: number;
    }
  | {
      kind: 'napoli';
      playerId: string;
      roundNumber: number; // 1-based hand number
      suit: EngineSuit;
    };

export const BRISCOLA_AWARD_DEFINITIONS: readonly BriscolaAward[] = [
  {
    id: 're_dei_pirati',
    label: 'Re dei Pirati',
    description: 'Vince la partita senza ex aequo.',
  },
  {
    id: 'divinita',
    label: 'Divinità',
    description: 'Conquista tutti i 120 punti della mano.',
  },
  {
    id: 'lupo_solitario',
    label: 'Lupo Solitario',
    description: 'Vince una mano chiamandosi da solo.',
  },
  {
    id: 'napoli',
    label: 'Napoli',
    description: 'Asso, Tre e Re di briscola in una singola mano.',
  },
  {
    id: 'asta_audace',
    label: 'Miliardario',
    description: 'Vince un’asta da 90 o più punti e mantiene la chiamata.',
  },
  {
    id: 'socio_fantasma',
    label: '007',
    description: 'Resta socio segreto fino all’ultima presa senza passare carichi al Chiamante e vince la mano.',
  },
  {
    id: 'colpo_di_scena',
    label: 'Surprise!',
    description: 'Si rivela con il tasto "Rivelati" entro la 3ª presa e vince la mano.',
  },
  {
    id: 'difesa_di_ferro',
    label: 'Maldini',
    description: 'Da difensore fa cadere una chiamata da 90 o più punti.',
  },
  {
    id: 'ruba_carico',
    label: 'Lupin',
    description: 'Conquista almeno 25 punti con una carta non di briscola o con una briscola inferiore al Fante.',
  },
  {
    id: 'briscola_minima',
    label: 'GOAT',
    description: 'Vince la mano da chiamante avendo chiamato una carta inferiore al Fante.',
  },
  {
    id: 'rimonta',
    label: 'Remuntada',
    description: 'Vince la partita dopo essere sceso a -2 o meno in classifica.',
  },
  {
    id: 're_d_asta',
    label: 'Re d’Asta',
    description: 'Vince e mantiene più aste di tutti nella partita (almeno 2).',
  },
];

export interface BriscolaMatchState {
  gameType: 'briscola_chiamata';
  rules: BriscolaRules;
  players: BriscolaPlayerState[];
  /** 0-based hand counter (matches ServerGameAdapter.getRoundIndex). */
  roundIndex: number;
  /** 0-based trick counter inside the current hand (0..7). */
  trickIndex: number;
  dealerIndex: number;
  turnIndex: number;
  leadPlayerIndex: number;
  phase: BriscolaPhase;
  auction: BriscolaAuctionState;
  /** Auction winner ID (null during AUCTION). */
  callerId: string | null;
  /** Winning bid amount 61..120 (null during AUCTION). */
  auctionBid: number | null;
  /** Specific card called by the auction winner (null until CALL_CARD completes). */
  calledCard: CardInstance | null;
  /** Trump suit equal to `calledCard.suit` (null until CALL_CARD completes). */
  briscolaSuit: EngineSuit | null;
  /**
   * Secret partner ID (null when `isSoloCall` or before CALL_CARD).
   * Server sanitizer MUST mask this for non-partner viewers while `!partnerRevealed`.
   */
  partnerId: string | null;
  /**
   * True when the caller called a card in their own hand (1 vs 4).
   * Server sanitizer MUST mask this as false for non-caller viewers while `!partnerRevealed`.
   */
  isSoloCall: boolean;
  /** True once the called card is played OR the partner/solo caller pressed "Rivelati". */
  partnerRevealed: boolean;
  partnerRevealedBy: BriscolaPartnerRevealReason | null;
  partnerRevealedTrickIndex: number | null;
  partnerRevealedTableLength?: number | null;
  tableTrick: BriscolaPlayedCard[];
  lastTrick: BriscolaPlayedCard[];
  trickHistory: BriscolaPlayedCard[][];
  playedInRound: CardInstance[];
  lastTrickWinnerId: string | null;
  lastTrickMessage: string | null;
  history: BriscolaHandHistoryEntry[];
  /** Player(s) with the highest score >= targetScore on GAME_OVER (ex aequo only on equal max). */
  winnerIds: string[];
  awardEvents: BriscolaAwardEvent[];
  premoves: BriscolaPremove[];
}

export interface CreateBriscolaMatchOptions {
  randomizeSeating?: boolean;
  randomizeDealer?: boolean;
}

export interface BriscolaStandingRow {
  rank: number;
  playerId: string;
  name: string;
  isBot: boolean;
  score: number;
  isWinner: boolean;
  isLast: boolean;
  handsPlayed: number;
  auctionsWon: number;
  auctionsSucceeded: number;
  auctionBidSum: number;
  avgAuctionBid: number;
  timesPartner: number;
  soloWins: number;
  awards: BriscolaAward[];
}

export interface BriscolaMatchPlayerStatsRow {
  playerId: string;
  rank: number;
  isWinner: boolean;
  briscola: {
    auctionsWon: number;
    auctionsSucceeded: number;
    auctionBidSum: number;
    timesPartner: number;
    soloWins: number;
    isLast: boolean;
  };
  badges: Record<string, number>;
}

const ALL_SUITS: readonly EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];
const ALL_RANKS: readonly EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const ALLOWED_TIMERS = new Set([0, 15, 20, 30]);
const ALLOWED_DIFFICULTIES = new Set<BotDifficulty>([
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
]);
const ALLOWED_TARGETS = new Set<number>(BRISCOLA_TARGET_SCORE_OPTIONS);

/**
 * Briscola rank strength (weakest 0 -> strongest 9):
 * 2 < 4 < 5 < 6 < 7 < Fante(8) < Cavallo(9) < Re(10) < 3 < Asso(1)
 */
const BRISCOLA_RANK_POWER: Readonly<Record<EngineRank, number>> = {
  2: 0,
  4: 1,
  5: 2,
  6: 3,
  7: 4,
  8: 5,
  9: 6,
  10: 7,
  3: 8,
  1: 9,
};

const BRISCOLA_CARD_POINTS: Readonly<Record<EngineRank, number>> = {
  1: 11,
  3: 10,
  10: 4,
  9: 3,
  8: 2,
  7: 0,
  6: 0,
  5: 0,
  4: 0,
  2: 0,
};

/** Fixed BiscaHub suit sort order: Bastoni -> Spade -> Coppe -> Denari. */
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

export function normalizeBriscolaRules(
  raw?: Partial<BriscolaRules> | null
): BriscolaRules {
  const rawTarget = Number(raw?.targetScore);
  const targetScore: BriscolaTargetScore = ALLOWED_TARGETS.has(rawTarget)
    ? (rawTarget as BriscolaTargetScore)
    : DEFAULT_BRISCOLA_RULES.targetScore;

  const rawTimer = Number(raw?.turnTimerSeconds);
  const turnTimerSeconds = ALLOWED_TIMERS.has(rawTimer)
    ? rawTimer
    : DEFAULT_BRISCOLA_RULES.turnTimerSeconds;

  const botDifficulty: BotDifficulty =
    typeof raw?.botDifficulty === 'string' &&
    ALLOWED_DIFFICULTIES.has(raw.botDifficulty as BotDifficulty)
      ? (raw.botDifficulty as BotDifficulty)
      : DEFAULT_BRISCOLA_RULES.botDifficulty;

  return {
    targetScore,
    allowSelfCall:
      raw?.allowSelfCall === undefined
        ? DEFAULT_BRISCOLA_RULES.allowSelfCall
        : Boolean(raw.allowSelfCall),
    showLivePoints: Boolean(raw?.showLivePoints),
    turnTimerSeconds,
    botDifficulty,
    botPersonalities:
      raw?.botPersonalities === undefined
        ? Boolean(DEFAULT_BRISCOLA_RULES.botPersonalities)
        : Boolean(raw.botPersonalities),
  };
}

export function buildBriscolaFullDeck(): CardInstance[] {
  const deck: CardInstance[] = [];
  for (const suit of ALL_SUITS) {
    for (const rank of ALL_RANKS) {
      deck.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }
  return deck;
}

export function buildShuffledBriscolaDeck(rng: () => number = Math.random): CardInstance[] {
  return shuffleArray(buildBriscolaFullDeck(), rng);
}

export function getBriscolaRankPower(rank: EngineRank): number {
  return BRISCOLA_RANK_POWER[rank];
}

export function compareBriscolaSameSuitRank(a: EngineRank, b: EngineRank): number {
  return BRISCOLA_RANK_POWER[a] - BRISCOLA_RANK_POWER[b];
}

export function getBriscolaCardPoints(card: Pick<CardInstance, 'rank'>): number {
  return BRISCOLA_CARD_POINTS[card.rank];
}

export function isBriscolaCarico(card: Pick<CardInstance, 'rank'>): boolean {
  return card.rank === 1 || card.rank === 3;
}

export function getBriscolaTrickPoints(trick: readonly BriscolaPlayedCard[]): number {
  let sum = 0;
  for (const play of trick) {
    sum += BRISCOLA_CARD_POINTS[play.card.rank];
  }
  return sum;
}

/** Counterclockwise turn/dealer progression matching BiscaHub seating order (right of dealer). */
export function getNextBriscolaPlayerIndex(playerCount: number, fromIndex: number): number {
  if (playerCount <= 0) return 0;
  return (fromIndex - 1 + playerCount) % playerCount;
}

/**
 * Sorts a Briscola hand from weakest to strongest:
 * - `'suit'` (default): grouped by suit `Bastoni -> Spade -> Coppe -> Denari`,
 *   weakest to strongest within each suit (`2 < 4 < 5 < 6 < 7 < Fante < Cavallo < Re < 3 < Asso`).
 * - `'power'`: weakest to strongest globally; when `briscolaSuit` is provided,
 *   trump cards sort after non-trump cards.
 */
export function sortBriscolaHand(
  hand: readonly CardInstance[],
  mode: 'suit' | 'power' = 'suit',
  briscolaSuit: EngineSuit | null = null
): CardInstance[] {
  const copy = [...hand];
  if (mode === 'power') {
    copy.sort((a, b) => {
      if (briscolaSuit) {
        const aTrump = a.suit === briscolaSuit ? 1 : 0;
        const bTrump = b.suit === briscolaSuit ? 1 : 0;
        if (aTrump !== bTrump) return aTrump - bTrump;
      }
      const powerDiff = BRISCOLA_RANK_POWER[a.rank] - BRISCOLA_RANK_POWER[b.rank];
      if (powerDiff !== 0) return powerDiff;
      return SUIT_SORT_ORDER[a.suit] - SUIT_SORT_ORDER[b.suit];
    });
    return copy;
  }
  copy.sort((a, b) => {
    const suitDiff = SUIT_SORT_ORDER[a.suit] - SUIT_SORT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    return BRISCOLA_RANK_POWER[a.rank] - BRISCOLA_RANK_POWER[b.rank];
  });
  return copy;
}

export function getLegalCardsForBriscolaPlay(hand: readonly CardInstance[]): CardInstance[] {
  return [...hand];
}

/**
 * Resolves the winner of a completed Briscola trick:
 * - Highest card of `briscolaSuit` wins if at least one trump was played.
 * - Otherwise highest card of the led suit (`trick[0].card.suit`) wins.
 */
export function resolveBriscolaTrickWinner(
  trick: readonly BriscolaPlayedCard[],
  briscolaSuit: EngineSuit
): BriscolaPlayedCard {
  if (trick.length === 0) {
    throw new Error('Impossibile determinare il vincitore di una presa vuota.');
  }
  const leadSuit = trick[0].card.suit;
  let winner = trick[0];

  for (let i = 1; i < trick.length; i++) {
    const play = trick[i];
    const winnerIsTrump = winner.card.suit === briscolaSuit;
    const playIsTrump = play.card.suit === briscolaSuit;

    if (playIsTrump && !winnerIsTrump) {
      winner = play;
      continue;
    }
    if (playIsTrump && winnerIsTrump) {
      if (BRISCOLA_RANK_POWER[play.card.rank] > BRISCOLA_RANK_POWER[winner.card.rank]) {
        winner = play;
      }
      continue;
    }
    if (!winnerIsTrump && play.card.suit === leadSuit) {
      if (BRISCOLA_RANK_POWER[play.card.rank] > BRISCOLA_RANK_POWER[winner.card.rank]) {
        winner = play;
      }
    }
  }

  return winner;
}

export function getBriscolaAuctionBidBounds(
  auction: Pick<BriscolaAuctionState, 'highestBid'>
): { minBid: number; maxBid: number } | null {
  if (auction.highestBid === null) {
    return { minBid: BRISCOLA_MIN_BID, maxBid: BRISCOLA_MAX_BID };
  }
  if (auction.highestBid >= BRISCOLA_MAX_BID) {
    return null;
  }
  return {
    minBid: auction.highestBid + 1,
    maxBid: BRISCOLA_MAX_BID,
  };
}

export function canPassBriscolaAuction(
  state: Pick<BriscolaMatchState, 'phase' | 'players' | 'turnIndex' | 'auction'>,
  playerId: string
): boolean {
  if (state.phase !== 'AUCTION') return false;
  const active = state.players[state.turnIndex];
  if (!active || active.id !== playerId) return false;
  if (state.auction.passedPlayerIds.includes(playerId)) return false;
  // Mandatory first bidder cannot pass before an opening bid is placed
  if (state.auction.highestBid === null) return false;
  // Current highest bidder cannot pass over themselves
  if (state.auction.highestBidderId === playerId) return false;
  return true;
}

/**
 * Deterministic timeout fallback for AUCTION:
 * - Forced first bidder opens at 61 (`BRISCOLA_MIN_BID`).
 * - Everyone else passes.
 */
export function getBriscolaAuctionTimeoutAction(
  state: Pick<BriscolaMatchState, 'phase' | 'players' | 'turnIndex' | 'auction'>,
  playerId: string
): { type: 'bid'; amount: number } | { type: 'pass' } {
  if (!canPassBriscolaAuction(state, playerId)) {
    return { type: 'bid', amount: BRISCOLA_MIN_BID };
  }
  return { type: 'pass' };
}

/**
 * Lists all cards that the auction winner is allowed to call in `CALL_CARD`,
 * ordered by suit (`Bastoni -> Spade -> Coppe -> Denari`) and weakest-to-strongest rank.
 * Excludes cards currently in the caller's hand when `rules.allowSelfCall` is false.
 */
export function getCallableBriscolaCards(
  state: Pick<BriscolaMatchState, 'phase' | 'rules' | 'players' | 'callerId'>,
  playerId: string
): CardInstance[] {
  if (state.phase !== 'CALL_CARD' || state.callerId !== playerId) {
    return [];
  }
  const caller = state.players.find((p) => p.id === playerId);
  if (!caller) return [];
  const fullOrdered = sortBriscolaHand(buildBriscolaFullDeck(), 'suit');
  if (state.rules.allowSelfCall) {
    return fullOrdered;
  }
  const ownIds = new Set(caller.hand.map((c) => c.id));
  return fullOrdered.filter((c) => !ownIds.has(c.id));
}

/**
 * True when `playerId` can press "Rivelati" / "Sono da solo!" right now.
 * Allowed at ANY moment during `PLAYING` (even out of turn) for:
 * - the secret partner (normal 2 vs 3 hand), OR
 * - the solo caller (1 vs 4 self-call hand),
 * as long as `partnerRevealed` is still false.
 */
export function canRevealBriscolaPartner(
  state: Pick<
    BriscolaMatchState,
    'phase' | 'partnerRevealed' | 'isSoloCall' | 'callerId' | 'partnerId'
  >,
  playerId: string
): boolean {
  if (state.phase !== 'PLAYING' || state.partnerRevealed) {
    return false;
  }
  if (state.isSoloCall) {
    return state.callerId === playerId;
  }
  return state.partnerId === playerId;
}

function findNextActiveAuctionIndex(
  players: readonly BriscolaPlayerState[],
  fromIndex: number,
  passedSet: ReadonlySet<string>
): number {
  let cursor = fromIndex;
  for (let step = 0; step < players.length; step++) {
    cursor = getNextBriscolaPlayerIndex(players.length, cursor);
    if (!passedSet.has(players[cursor].id)) {
      return cursor;
    }
  }
  return fromIndex;
}

export function dealBriscolaHand(
  state: BriscolaMatchState,
  rng: () => number = Math.random
): BriscolaMatchState {
  if (state.players.length !== BRISCOLA_PLAYER_COUNT) {
    throw new Error(
      `Briscola a chiamata richiede esattamente ${BRISCOLA_PLAYER_COUNT} giocatori (ricevuti: ${state.players.length}).`
    );
  }
  const deck = buildShuffledBriscolaDeck(rng);
  const players: BriscolaPlayerState[] = state.players.map((p, idx) => ({
    ...p,
    hand: deck.slice(
      idx * BRISCOLA_CARDS_PER_PLAYER,
      (idx + 1) * BRISCOLA_CARDS_PER_PLAYER
    ),
    tricksWon: 0,
    handPoints: 0,
  }));

  const openerIndex = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, state.dealerIndex);

  return {
    ...state,
    players,
    trickIndex: 0,
    turnIndex: openerIndex,
    leadPlayerIndex: openerIndex,
    phase: 'AUCTION',
    auction: {
      openerIndex,
      highestBid: null,
      highestBidderId: null,
      passedPlayerIds: [],
      actions: [],
    },
    callerId: null,
    auctionBid: null,
    calledCard: null,
    briscolaSuit: null,
    partnerId: null,
    isSoloCall: false,
    partnerRevealed: false,
    partnerRevealedBy: null,
    partnerRevealedTrickIndex: null,
    partnerRevealedTableLength: null,
    tableTrick: [],
    lastTrick: [],
    trickHistory: [],
    playedInRound: [],
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    premoves: [],
  };
}

export function createBriscolaMatch(
  playerSpecs: readonly { id: string; name: string; isBot: boolean }[],
  rules: Partial<BriscolaRules> = DEFAULT_BRISCOLA_RULES,
  rng: () => number = Math.random,
  options: CreateBriscolaMatchOptions = {}
): BriscolaMatchState {
  if (playerSpecs.length !== BRISCOLA_PLAYER_COUNT) {
    throw new Error(
      `Briscola a chiamata richiede esattamente ${BRISCOLA_PLAYER_COUNT} giocatori (ricevuti: ${playerSpecs.length}).`
    );
  }

  const normalizedRules = normalizeBriscolaRules(rules);
  const orderedSpecs = options.randomizeSeating
    ? shuffleArray(playerSpecs, rng)
    : [...playerSpecs];

  const players: BriscolaPlayerState[] = orderedSpecs.map((spec) => ({
    id: spec.id,
    name: spec.name,
    isBot: spec.isBot,
    score: 0,
    hand: [],
    tricksWon: 0,
    handPoints: 0,
  }));

  const dealerIndex = options.randomizeDealer
    ? Math.min(BRISCOLA_PLAYER_COUNT - 1, Math.max(0, Math.floor(rng() * BRISCOLA_PLAYER_COUNT)))
    : 0;
  const openerIndex = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, dealerIndex);

  const initial: BriscolaMatchState = {
    gameType: 'briscola_chiamata',
    rules: normalizedRules,
    players,
    roundIndex: 0,
    trickIndex: 0,
    dealerIndex,
    turnIndex: openerIndex,
    leadPlayerIndex: openerIndex,
    phase: 'AUCTION',
    auction: {
      openerIndex,
      highestBid: null,
      highestBidderId: null,
      passedPlayerIds: [],
      actions: [],
    },
    callerId: null,
    auctionBid: null,
    calledCard: null,
    briscolaSuit: null,
    partnerId: null,
    isSoloCall: false,
    partnerRevealed: false,
    partnerRevealedBy: null,
    partnerRevealedTrickIndex: null,
    partnerRevealedTableLength: null,
    tableTrick: [],
    lastTrick: [],
    trickHistory: [],
    playedInRound: [],
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    history: [],
    winnerIds: [],
    awardEvents: [],
    premoves: [],
  };

  return dealBriscolaHand(initial, rng);
}

export function submitBriscolaBid(
  state: BriscolaMatchState,
  playerId: string,
  amount: number
): BriscolaMatchState {
  if (state.phase !== 'AUCTION') {
    throw new Error('Impossibile fare un’offerta fuori dalla fase AUCTION.');
  }
  const active = state.players[state.turnIndex];
  if (!active || active.id !== playerId) {
    throw new Error('Non è il turno di questo giocatore all’asta.');
  }
  if (state.auction.passedPlayerIds.includes(playerId)) {
    throw new Error('Un giocatore che ha passato non può rientrare nell’asta.');
  }
  if (!Number.isInteger(amount)) {
    throw new Error(`Offerta d’asta non valida: ${amount}.`);
  }
  const bounds = getBriscolaAuctionBidBounds(state.auction);
  if (!bounds || amount < bounds.minBid || amount > bounds.maxBid) {
    throw new Error(
      `L’offerta deve essere compresa tra ${bounds?.minBid ?? BRISCOLA_MAX_BID} e ${BRISCOLA_MAX_BID} (ricevuta: ${amount}).`
    );
  }

  const nextAuction: BriscolaAuctionState = {
    ...state.auction,
    highestBid: amount,
    highestBidderId: playerId,
    actions: [...state.auction.actions, { playerId, type: 'bid', amount }],
  };

  const passedSet = new Set(nextAuction.passedPlayerIds);
  const remainingBidders = state.players.filter((p) => !passedSet.has(p.id));
  const auctionFinished = amount >= BRISCOLA_MAX_BID || remainingBidders.length <= 1;

  if (auctionFinished) {
    const callerIndex = state.players.findIndex((p) => p.id === playerId);
    return {
      ...state,
      auction: nextAuction,
      phase: 'CALL_CARD',
      callerId: playerId,
      auctionBid: amount,
      turnIndex: callerIndex,
      leadPlayerIndex: callerIndex,
    };
  }

  const nextTurnIndex = findNextActiveAuctionIndex(state.players, state.turnIndex, passedSet);
  if (state.players[nextTurnIndex].id === playerId) {
    const callerIndex = state.players.findIndex((p) => p.id === playerId);
    return {
      ...state,
      auction: nextAuction,
      phase: 'CALL_CARD',
      callerId: playerId,
      auctionBid: amount,
      turnIndex: callerIndex,
      leadPlayerIndex: callerIndex,
    };
  }

  return {
    ...state,
    auction: nextAuction,
    turnIndex: nextTurnIndex,
  };
}

export function passBriscolaAuction(
  state: BriscolaMatchState,
  playerId: string
): BriscolaMatchState {
  if (state.phase !== 'AUCTION') {
    throw new Error('Impossibile passare fuori dalla fase AUCTION.');
  }
  const active = state.players[state.turnIndex];
  if (!active || active.id !== playerId) {
    throw new Error('Non è il turno di questo giocatore all’asta.');
  }
  if (state.auction.passedPlayerIds.includes(playerId)) {
    throw new Error('Questo giocatore ha già passato.');
  }
  if (state.auction.highestBid === null || state.auction.highestBidderId === null) {
    throw new Error('Il primo giocatore d’asta non può passare: deve aprire almeno a 61.');
  }
  if (state.auction.highestBidderId === playerId) {
    throw new Error('Il miglior offerente attuale non può passare.');
  }

  const passedPlayerIds = [...state.auction.passedPlayerIds, playerId];
  const passedSet = new Set(passedPlayerIds);
  const nextAuction: BriscolaAuctionState = {
    ...state.auction,
    passedPlayerIds,
    actions: [...state.auction.actions, { playerId, type: 'pass' }],
  };

  const remainingBidders = state.players.filter((p) => !passedSet.has(p.id));
  if (remainingBidders.length <= 1) {
    const winnerId = nextAuction.highestBidderId!;
    const callerIndex = state.players.findIndex((p) => p.id === winnerId);
    return {
      ...state,
      auction: nextAuction,
      phase: 'CALL_CARD',
      callerId: winnerId,
      auctionBid: nextAuction.highestBid!,
      turnIndex: callerIndex,
      leadPlayerIndex: callerIndex,
    };
  }

  const nextTurnIndex = findNextActiveAuctionIndex(state.players, state.turnIndex, passedSet);
  return {
    ...state,
    auction: nextAuction,
    turnIndex: nextTurnIndex,
  };
}

export function callBriscolaCard(
  state: BriscolaMatchState,
  playerId: string,
  cardId: string
): BriscolaMatchState {
  if (state.phase !== 'CALL_CARD') {
    throw new Error('Impossibile chiamare una carta fuori dalla fase CALL_CARD.');
  }
  if (state.callerId !== playerId) {
    throw new Error('Solo il vincitore dell’asta può chiamare la carta.');
  }
  const callerIndex = state.players.findIndex((p) => p.id === playerId);
  if (callerIndex === -1) {
    throw new Error(`Chiamante non trovato: ${playerId}`);
  }

  const callable = getCallableBriscolaCards(state, playerId);
  const chosenCard = callable.find((c) => c.id === cardId);
  if (!chosenCard) {
    throw new Error(`Carta ${cardId} non chiamabile con le regole attuali.`);
  }

  const holder = state.players.find((p) => p.hand.some((c) => c.id === cardId));
  if (!holder) {
    throw new Error(`Carta chiamata ${cardId} non presente in nessuna mano.`);
  }

  const isSoloCall = holder.id === playerId;

  return {
    ...state,
    calledCard: chosenCard,
    briscolaSuit: chosenCard.suit,
    partnerId: isSoloCall ? null : holder.id,
    isSoloCall,
    partnerRevealed: false,
    partnerRevealedBy: null,
    partnerRevealedTrickIndex: null,
    partnerRevealedTableLength: null,
    phase: 'PLAYING',
    trickIndex: 0,
    // Auction winner always leads Trick 1
    leadPlayerIndex: callerIndex,
    turnIndex: callerIndex,
    tableTrick: [],
    lastTrickMessage: null,
    premoves: [],
  };
}

export function revealBriscolaPartner(
  state: BriscolaMatchState,
  playerId: string
): BriscolaMatchState {
  if (!canRevealBriscolaPartner(state, playerId)) {
    throw new Error('Rivelazione non consentita in questo momento.');
  }
  return {
    ...state,
    partnerRevealed: true,
    partnerRevealedBy: 'manual',
    partnerRevealedTrickIndex: state.trickIndex,
    partnerRevealedTableLength: state.tableTrick.length,
  };
}

export function playBriscolaCard(
  state: BriscolaMatchState,
  playerId: string,
  cardId: string
): BriscolaMatchState {
  if (state.phase !== 'PLAYING') {
    throw new Error('Impossibile giocare una carta fuori dalla fase PLAYING.');
  }
  if (!state.briscolaSuit || !state.calledCard) {
    throw new Error('Impossibile giocare prima che la carta di briscola sia stata chiamata.');
  }
  const activePlayer = state.players[state.turnIndex];
  if (!activePlayer || activePlayer.id !== playerId) {
    throw new Error('Non è il turno di questo giocatore.');
  }

  const card = activePlayer.hand.find((c) => c.id === cardId);
  if (!card) {
    throw new Error(`Carta ${cardId} non presente nella mano del giocatore.`);
  }

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex
      ? { ...p, hand: p.hand.filter((c) => c.id !== cardId) }
      : p
  );
  const tableTrick: BriscolaPlayedCard[] = [...state.tableTrick, { playerId, card }];
  const playedInRound: CardInstance[] = [...state.playedInRound, card];
  const premoves = (state.premoves ?? []).filter((pm) => pm.playerId !== playerId);

  const triggeredCardReveal = !state.partnerRevealed && card.id === state.calledCard.id;
  const partnerRevealed = state.partnerRevealed || triggeredCardReveal;
  const partnerRevealedBy = triggeredCardReveal ? 'card_played' : state.partnerRevealedBy;
  const partnerRevealedTrickIndex = triggeredCardReveal
    ? state.trickIndex
    : state.partnerRevealedTrickIndex;
  const partnerRevealedTableLength = triggeredCardReveal
    ? state.tableTrick.length
    : (state.partnerRevealedTableLength ?? null);

  if (tableTrick.length < players.length) {
    const nextTurn = getNextBriscolaPlayerIndex(players.length, state.turnIndex);
    return {
      ...state,
      players,
      tableTrick,
      playedInRound,
      partnerRevealed,
      partnerRevealedBy,
      partnerRevealedTrickIndex,
      partnerRevealedTableLength,
      turnIndex: nextTurn,
      premoves,
    };
  }

  const winnerPlay = resolveBriscolaTrickWinner(tableTrick, state.briscolaSuit);
  const winnerIndex = players.findIndex((p) => p.id === winnerPlay.playerId);
  const winnerPlayer = players[winnerIndex];
  const trickPoints = getBriscolaTrickPoints(tableTrick);

  const lastTrickMessage =
    trickPoints > 0
      ? `Prende ${winnerPlayer.name}! (+${trickPoints} pt)`
      : `Prende ${winnerPlayer.name}!`;

  return {
    ...state,
    players,
    tableTrick,
    playedInRound,
    partnerRevealed,
    partnerRevealedBy,
    partnerRevealedTrickIndex,
    partnerRevealedTableLength,
    phase: 'TRICK_COMPLETE',
    leadPlayerIndex: winnerIndex,
    turnIndex: winnerIndex,
    lastTrickWinnerId: winnerPlayer.id,
    lastTrickMessage,
    premoves,
  };
}

/**
 * Pure end-of-hand scoring for Briscola a chiamata a 5:
 * - Caller team wins when `callerTeamPoints >= auctionBid`.
 * - Normal 2 vs 3:
 *   - Won:  Caller +2, Partner +1, Defenders -1 each
 *   - Lost: Caller -2, Partner -1, Defenders +1 each
 * - Solo 1 vs 4:
 *   - Won:  Caller +4, Defenders -1 each
 *   - Lost: Caller -4, Defenders +1 each
 * - Cumulative table sum is ALWAYS 0; individual scores may go negative.
 */
export function scoreBriscolaHand(params: {
  players: readonly Pick<
    BriscolaPlayerState,
    'id' | 'name' | 'score' | 'tricksWon' | 'handPoints'
  >[];
  callerId: string;
  partnerId: string | null;
  isSoloCall: boolean;
  auctionBid: number;
}): {
  callerTeamPoints: number;
  defenderTeamPoints: number;
  callerTeamWon: boolean;
  results: BriscolaHandPlayerResult[];
} {
  const { players, callerId, partnerId, isSoloCall, auctionBid } = params;
  const caller = players.find((p) => p.id === callerId);
  if (!caller) {
    throw new Error(`Chiamante non trovato nel calcolo punti: ${callerId}`);
  }
  const effectivePartnerId = isSoloCall ? null : partnerId;
  if (!isSoloCall && (!effectivePartnerId || !players.some((p) => p.id === effectivePartnerId))) {
    throw new Error(`Socio non trovato nel calcolo punti: ${effectivePartnerId}`);
  }

  let callerTeamPoints = 0;
  let defenderTeamPoints = 0;
  for (const p of players) {
    const isCallerTeam = p.id === callerId || (effectivePartnerId !== null && p.id === effectivePartnerId);
    if (isCallerTeam) {
      callerTeamPoints += p.handPoints;
    } else {
      defenderTeamPoints += p.handPoints;
    }
  }

  const callerTeamWon = callerTeamPoints >= auctionBid;
  const sign = callerTeamWon ? 1 : -1;

  const results: BriscolaHandPlayerResult[] = players.map((p) => {
    let role: BriscolaPlayerRole;
    let scoreDelta: number;

    if (p.id === callerId) {
      role = 'caller';
      scoreDelta = (isSoloCall ? 4 : 2) * sign;
    } else if (effectivePartnerId !== null && p.id === effectivePartnerId) {
      role = 'partner';
      scoreDelta = 1 * sign;
    } else {
      role = 'defender';
      scoreDelta = -1 * sign;
    }

    return {
      playerId: p.id,
      name: p.name,
      role,
      tricksWon: p.tricksWon,
      cardPoints: p.handPoints,
      scoreDelta,
      totalScoreAfter: p.score + scoreDelta,
    };
  });

  return {
    callerTeamPoints,
    defenderTeamPoints,
    callerTeamWon,
    results,
  };
}

function collectHandRubaCaricoEvents(params: {
  tricks: readonly (readonly BriscolaPlayedCard[])[];
  briscolaSuit: EngineSuit;
  roundNumber: number;
}): BriscolaAwardEvent[] {
  const { tricks, briscolaSuit, roundNumber } = params;
  const fantePower = getBriscolaRankPower(8);

  const events: BriscolaAwardEvent[] = [];
  for (let trickIndex = 0; trickIndex < tricks.length; trickIndex++) {
    const trick = tricks[trickIndex];
    if (trick.length === 0) continue;
    const winnerPlay = resolveBriscolaTrickWinner(trick, briscolaSuit);
    const isTrump = winnerPlay.card.suit === briscolaSuit;
    if (isTrump && getBriscolaRankPower(winnerPlay.card.rank) >= fantePower) continue;

    const trickPoints = getBriscolaTrickPoints(trick);
    if (trickPoints >= 25) {
      events.push({
        kind: 'ruba_carico',
        playerId: winnerPlay.playerId,
        roundNumber,
        trickIndex,
        capturedPoints: trickPoints,
      });
    }
  }
  return events;
}

function collectHandNapoliEvents(params: {
  tricks: readonly (readonly BriscolaPlayedCard[])[];
  briscolaSuit: EngineSuit;
  roundNumber: number;
}): BriscolaAwardEvent[] {
  const { tricks, briscolaSuit, roundNumber } = params;
  const trumpRanksByPlayer = new Map<string, Set<EngineRank>>();
  for (const trick of tricks) {
    for (const play of trick) {
      if (play.card.suit !== briscolaSuit) continue;
      let ranks = trumpRanksByPlayer.get(play.playerId);
      if (!ranks) {
        ranks = new Set<EngineRank>();
        trumpRanksByPlayer.set(play.playerId, ranks);
      }
      ranks.add(play.card.rank);
    }
  }

  const events: BriscolaAwardEvent[] = [];
  for (const [playerId, ranks] of trumpRanksByPlayer) {
    if (ranks.has(1) && ranks.has(3) && ranks.has(10)) {
      events.push({
        kind: 'napoli',
        playerId,
        roundNumber,
        suit: briscolaSuit,
      });
    }
  }
  return events;
}

function didPartnerPassCaricoToCallerBeforeLastTrick(params: {
  tricks: readonly (readonly BriscolaPlayedCard[])[];
  briscolaSuit: EngineSuit;
  callerId: string;
  partnerId: string | null;
  isSoloCall: boolean;
}): boolean {
  const { tricks, briscolaSuit, callerId, partnerId, isSoloCall } = params;
  if (isSoloCall || !partnerId) return false;
  const lastTrickIdx = BRISCOLA_TRICKS_PER_HAND - 1;
  for (let trickIndex = 0; trickIndex < Math.min(tricks.length, lastTrickIdx); trickIndex++) {
    const trick = tricks[trickIndex];
    if (trick.length === 0) continue;
    const winnerPlay = resolveBriscolaTrickWinner(trick, briscolaSuit);
    if (winnerPlay.playerId !== callerId) continue;
    const partnerPlay = trick.find((p) => p.playerId === partnerId);
    if (partnerPlay && isBriscolaCarico(partnerPlay.card)) {
      return true;
    }
  }
  return false;
}

export function advanceAfterBriscolaTrick(
  state: BriscolaMatchState
): BriscolaMatchState {
  if (state.phase !== 'TRICK_COMPLETE' || state.tableTrick.length === 0) {
    return state;
  }
  if (!state.briscolaSuit || !state.calledCard || !state.callerId || state.auctionBid === null) {
    throw new Error('Stato di mano Briscola incompleto durante la chiusura della presa.');
  }

  const winnerId =
    state.lastTrickWinnerId ??
    resolveBriscolaTrickWinner(state.tableTrick, state.briscolaSuit).playerId;
  const winnerIndex = state.players.findIndex((p) => p.id === winnerId);
  if (winnerIndex === -1) {
    throw new Error(`Vincitore della presa non trovato: ${winnerId}`);
  }

  const trickPoints = getBriscolaTrickPoints(state.tableTrick);
  const updatedAfterTrick = state.players.map((p, idx) =>
    idx === winnerIndex
      ? {
          ...p,
          tricksWon: p.tricksWon + 1,
          handPoints: p.handPoints + trickPoints,
        }
      : p
  );

  const completedTrickHistory = [...(state.trickHistory ?? []), [...state.tableTrick]];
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
      trickHistory: completedTrickHistory,
      tableTrick: [],
      lastTrickMessage: null,
    };
  }

  const { callerTeamPoints, defenderTeamPoints, callerTeamWon, results } = scoreBriscolaHand({
    players: updatedAfterTrick,
    callerId: state.callerId,
    partnerId: state.partnerId,
    isSoloCall: state.isSoloCall,
    auctionBid: state.auctionBid,
  });

  const deltaById = new Map(results.map((r) => [r.playerId, r.scoreDelta]));
  const scoredPlayers: BriscolaPlayerState[] = updatedAfterTrick.map((p) => ({
    ...p,
    score: p.score + (deltaById.get(p.id) ?? 0),
  }));

  const maxScore = Math.max(...scoredPlayers.map((p) => p.score));
  const matchEnded = maxScore >= state.rules.targetScore;
  const winnerIds = matchEnded
    ? scoredPlayers.filter((p) => p.score === maxScore).map((p) => p.id)
    : [];

  const handNumber = state.roundIndex + 1;
  // Evaluate trick-level Lupin & hand-level Napoli events ONLY after hand completion (zero anti-cheat leaks during PLAYING).
  const handAwardEvents: BriscolaAwardEvent[] = [
    ...collectHandRubaCaricoEvents({
      tricks: completedTrickHistory,
      briscolaSuit: state.briscolaSuit,
      roundNumber: handNumber,
    }),
    ...collectHandNapoliEvents({
      tricks: completedTrickHistory,
      briscolaSuit: state.briscolaSuit,
      roundNumber: handNumber,
    }),
  ];

  const entry: BriscolaHandHistoryEntry = {
    handNumber,
    callerId: state.callerId,
    partnerId: state.isSoloCall ? null : state.partnerId,
    isSoloCall: state.isSoloCall,
    auctionBid: state.auctionBid,
    calledCard: state.calledCard,
    briscolaSuit: state.briscolaSuit,
    partnerRevealedBy: state.partnerRevealedBy,
    partnerRevealedTrickIndex: state.partnerRevealedTrickIndex,
    partnerRevealedTableLength: state.partnerRevealedTableLength ?? null,
    partnerPassedCaricoToCallerBeforeLastTrick: didPartnerPassCaricoToCallerBeforeLastTrick({
      tricks: completedTrickHistory,
      briscolaSuit: state.briscolaSuit,
      callerId: state.callerId,
      partnerId: state.partnerId,
      isSoloCall: state.isSoloCall,
    }),
    callerTeamPoints,
    defenderTeamPoints,
    callerTeamWon,
    results,
  };

  return {
    ...state,
    players: scoredPlayers,
    phase: matchEnded ? 'GAME_OVER' : 'ROUND_SUMMARY',
    partnerRevealed: true,
    lastTrick: [...state.tableTrick],
    trickHistory: completedTrickHistory,
    tableTrick: [],
    lastTrickMessage: null,
    history: [...state.history, entry],
    winnerIds,
    awardEvents: [...(state.awardEvents ?? []), ...handAwardEvents],
    premoves: [],
  };
}

export function startNextBriscolaHand(
  state: BriscolaMatchState,
  rng: () => number = Math.random
): BriscolaMatchState {
  if (state.phase !== 'ROUND_SUMMARY') {
    throw new Error('Impossibile avviare una nuova mano fuori da ROUND_SUMMARY.');
  }
  const nextDealer = getNextBriscolaPlayerIndex(state.players.length, state.dealerIndex);
  return dealBriscolaHand(
    {
      ...state,
      roundIndex: state.roundIndex + 1,
      dealerIndex: nextDealer,
    },
    rng
  );
}

export function setBriscolaPremove(
  state: BriscolaMatchState,
  playerId: string,
  cardId: string,
  options?: { allowActiveTurn?: boolean }
): BriscolaMatchState {
  if (state.phase !== 'PLAYING' && state.phase !== 'TRICK_COMPLETE') {
    return state;
  }
  const playerIdx = state.players.findIndex((p) => p.id === playerId);
  if (playerIdx === -1) return state;
  const player = state.players[playerIdx];
  if (player.isBot || player.hand.length <= 1) return state;
  if (!options?.allowActiveTurn && state.phase === 'PLAYING' && state.turnIndex === playerIdx) {
    return state;
  }
  if (!player.hand.some((c) => c.id === cardId)) return state;

  const filtered = (state.premoves ?? []).filter((pm) => pm.playerId !== playerId);
  return {
    ...state,
    premoves: [...filtered, { playerId, cardId }],
  };
}

export function clearBriscolaPremove(
  state: BriscolaMatchState,
  playerId: string
): BriscolaMatchState {
  if (!state.premoves || state.premoves.length === 0) return state;
  const next = state.premoves.filter((pm) => pm.playerId !== playerId);
  if (next.length === state.premoves.length) return state;
  return {
    ...state,
    premoves: next,
  };
}

export function getExecutableBriscolaPremove(
  state: BriscolaMatchState,
  playerId: string
): BriscolaPremove | null {
  if (state.phase !== 'PLAYING') return null;
  const active = state.players[state.turnIndex];
  if (!active || active.id !== playerId || active.isBot) return null;
  const pm = (state.premoves ?? []).find((item) => item.playerId === playerId);
  if (!pm) return null;
  return active.hand.some((c) => c.id === pm.cardId) ? pm : null;
}

export function convertBriscolaPlayerToBot(
  state: BriscolaMatchState,
  targetPlayerId: string
): BriscolaMatchState {
  const exists = state.players.some((p) => p.id === targetPlayerId && !p.isBot);
  if (!exists) return state;
  return {
    ...state,
    players: state.players.map((p) =>
      p.id === targetPlayerId ? { ...p, isBot: true } : p
    ),
    premoves: (state.premoves ?? []).filter((pm) => pm.playerId !== targetPlayerId),
  };
}

/** Maximum quick-reaction phrases per player per trick in Briscola a 5. */
export const BRISCOLA_MAX_REACTIONS_PER_TRICK = 2;

/**
 * Scope key for per-hand quick-phrase limits (legacy helper).
 * Stays constant across AUCTION, CALL_CARD, PLAYING, TRICK_COMPLETE, and ROUND_SUMMARY.
 */
export function getBriscolaHandReactionKey(
  state: Pick<BriscolaMatchState, 'roundIndex'>
): string {
  return String(state.roundIndex);
}

/**
 * Scope key for per-trick quick-phrase limits (2 non-automatic phrases per trick per player).
 * Groups AUCTION/CALL_CARD under `auction`, PLAYING/TRICK_COMPLETE under `t{trickIndex}`,
 * and ROUND_SUMMARY/GAME_OVER under `summary`.
 */
export function getBriscolaTrickReactionKey(
  state: Pick<BriscolaMatchState, 'roundIndex' | 'trickIndex' | 'phase'>
): string {
  if (state.phase === 'AUCTION' || state.phase === 'CALL_CARD') {
    return `${state.roundIndex}:auction`;
  }
  if (state.phase === 'ROUND_SUMMARY' || state.phase === 'GAME_OVER') {
    return `${state.roundIndex}:summary`;
  }
  return `${state.roundIndex}:t${state.trickIndex}`;
}

/**
 * Computes strictly public live point totals for optional `showLivePoints` UI.
 * Never reveals Caller+Partner team sum before `partnerRevealed === true`.
 */
export function getBriscolaPublicLivePoints(
  state: Pick<
    BriscolaMatchState,
    'players' | 'callerId' | 'partnerId' | 'isSoloCall' | 'partnerRevealed'
  > &
    Partial<
      Pick<BriscolaMatchState, 'phase' | 'tableTrick' | 'briscolaSuit' | 'lastTrickWinnerId'>
    >
): {
  pointsByPlayerId: Record<string, number>;
  displayPointsByPlayerId: Record<string, number>;
  callerPoints: number | null;
  callerTeamPoints: number | null;
  defenderTeamPoints: number | null;
} {
  const pointsByPlayerId: Record<string, number> = {};
  let totalCaptured = 0;
  for (const p of state.players) {
    pointsByPlayerId[p.id] = p.handPoints;
    totalCaptured += p.handPoints;
  }

  // Reflect the just-completed trick immediately during TRICK_COMPLETE before collect animation finishes
  if (
    state.phase === 'TRICK_COMPLETE' &&
    state.tableTrick &&
    state.tableTrick.length > 0
  ) {
    const winnerId =
      state.lastTrickWinnerId ??
      (state.briscolaSuit
        ? resolveBriscolaTrickWinner(state.tableTrick, state.briscolaSuit).playerId
        : null);
    if (winnerId && winnerId in pointsByPlayerId) {
      const trickPts = getBriscolaTrickPoints(state.tableTrick);
      pointsByPlayerId[winnerId] += trickPts;
      totalCaptured += trickPts;
    }
  }

  const callerPoints = state.callerId ? (pointsByPlayerId[state.callerId] ?? 0) : null;

  if (!state.partnerRevealed || !state.callerId) {
    return {
      pointsByPlayerId,
      displayPointsByPlayerId: { ...pointsByPlayerId },
      callerPoints,
      callerTeamPoints: null,
      defenderTeamPoints: null,
    };
  }

  const partnerPts =
    !state.isSoloCall && state.partnerId ? (pointsByPlayerId[state.partnerId] ?? 0) : 0;
  const callerTeamPoints = (callerPoints ?? 0) + partnerPts;
  const defenderTeamPoints = Math.max(0, totalCaptured - callerTeamPoints);

  const displayPointsByPlayerId: Record<string, number> = {};
  for (const p of state.players) {
    const isCallerTeam =
      p.id === state.callerId || (!state.isSoloCall && p.id === state.partnerId);
    displayPointsByPlayerId[p.id] = isCallerTeam ? callerTeamPoints : defenderTeamPoints;
  }

  return {
    pointsByPlayerId,
    displayPointsByPlayerId,
    callerPoints,
    callerTeamPoints,
    defenderTeamPoints,
  };
}

/**
 * Computes standings ordered by cumulative score descending (higher score = better rank).
 * Ties share the same rank using standard competition ranking (1, 1, 3, 4, 5).
 */
export function computeBriscolaStandings(
  state: BriscolaMatchState
): BriscolaStandingRow[] {
  const handsPlayed = state.history.length;
  const statsById = new Map<
    string,
    {
      auctionsWon: number;
      auctionsSucceeded: number;
      auctionBidSum: number;
      timesPartner: number;
      soloWins: number;
      reachedDeepNegative: boolean;
      cappotto120Count: number;
      napoliCount: number;
      astaAudaceCount: number;
      socioFantasmaCount: number;
      colpoDiScenaCount: number;
      difesaDiFerroCount: number;
      rubaCaricoCount: number;
      briscolaMinimaCount: number;
    }
  >();

  for (const p of state.players) {
    statsById.set(p.id, {
      auctionsWon: 0,
      auctionsSucceeded: 0,
      auctionBidSum: 0,
      timesPartner: 0,
      soloWins: 0,
      reachedDeepNegative: false,
      cappotto120Count: 0,
      napoliCount: 0,
      astaAudaceCount: 0,
      socioFantasmaCount: 0,
      colpoDiScenaCount: 0,
      difesaDiFerroCount: 0,
      rubaCaricoCount: 0,
      briscolaMinimaCount: 0,
    });
  }

  for (const ev of state.awardEvents ?? []) {
    const s = statsById.get(ev.playerId);
    if (!s) continue;
    if (ev.kind === 'ruba_carico') {
      s.rubaCaricoCount += 1;
    } else if (ev.kind === 'napoli') {
      s.napoliCount += 1;
    }
  }

  const fantePower = getBriscolaRankPower(8);
  for (let hIdx = 0; hIdx < state.history.length; hIdx++) {
    const h = state.history[hIdx];
    const isBeforeFinalHand = hIdx < state.history.length - 1;

    const callerStats = statsById.get(h.callerId);
    if (callerStats) {
      callerStats.auctionsWon += 1;
      callerStats.auctionBidSum += h.auctionBid;
      if (h.callerTeamWon) {
        callerStats.auctionsSucceeded += 1;
        if (h.isSoloCall) {
          callerStats.soloWins += 1;
        }
        if (h.auctionBid >= 90) {
          callerStats.astaAudaceCount += 1;
        }
        if (getBriscolaRankPower(h.calledCard.rank) < fantePower) {
          callerStats.briscolaMinimaCount += 1;
        }
      }
    }

    if (!h.isSoloCall && h.partnerId) {
      const partnerStats = statsById.get(h.partnerId);
      if (partnerStats) {
        partnerStats.timesPartner += 1;
        if (
          h.callerTeamWon &&
          h.partnerRevealedTrickIndex === BRISCOLA_TRICKS_PER_HAND - 1 &&
          !h.partnerPassedCaricoToCallerBeforeLastTrick
        ) {
          partnerStats.socioFantasmaCount += 1;
        }
      }
    }

    // Surprise! (colpo_di_scena): manual reveal within the first 3 tricks (trickIndex 0..2) leading to a hand win
    if (
      h.callerTeamWon &&
      h.partnerRevealedBy === 'manual' &&
      h.partnerRevealedTrickIndex !== null &&
      h.partnerRevealedTrickIndex < 3
    ) {
      const revealerId = h.isSoloCall ? h.callerId : h.partnerId;
      if (revealerId) {
        const revStats = statsById.get(revealerId);
        if (revStats) {
          revStats.colpoDiScenaCount += 1;
        }
      }
    }

    for (const r of h.results) {
      const s = statsById.get(r.playerId);
      if (!s) continue;
      if (isBeforeFinalHand && r.totalScoreAfter <= -2) {
        s.reachedDeepNegative = true;
      }
      if (r.role === 'defender') {
        if (!h.callerTeamWon && h.auctionBid >= 90) {
          s.difesaDiFerroCount += 1;
        }
        if (h.defenderTeamPoints === BRISCOLA_TOTAL_HAND_POINTS) {
          s.cappotto120Count += 1;
        }
      } else if (h.callerTeamPoints === BRISCOLA_TOTAL_HAND_POINTS) {
        s.cappotto120Count += 1;
      }
    }
  }

  const allStats = Array.from(statsById.values());
  const maxNapoli = Math.max(0, ...allStats.map((s) => s.napoliCount));
  const maxAstaAudace = Math.max(0, ...allStats.map((s) => s.astaAudaceCount));
  const maxSocioFantasma = Math.max(0, ...allStats.map((s) => s.socioFantasmaCount));
  const maxColpoDiScena = Math.max(0, ...allStats.map((s) => s.colpoDiScenaCount));
  const maxDifesaDiFerro = Math.max(0, ...allStats.map((s) => s.difesaDiFerroCount));
  const maxRubaCarico = Math.max(0, ...allStats.map((s) => s.rubaCaricoCount));
  const maxBriscolaMinima = Math.max(0, ...allStats.map((s) => s.briscolaMinimaCount));
  const maxAuctionsSucceeded = Math.max(0, ...allStats.map((s) => s.auctionsSucceeded));

  const winnerSet = new Set(state.winnerIds);
  const isOver = state.phase === 'GAME_OVER';
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const minScore = sorted.length > 0 ? sorted[sorted.length - 1].score : 0;

  let prevRank = 1;
  return sorted.map((p, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const isTie = Boolean(prev && prev.score === p.score);
    const rank = idx === 0 ? 1 : isTie ? prevRank : idx + 1;
    prevRank = rank;

    const s = statsById.get(p.id)!;
    const isWinner = isOver && winnerSet.has(p.id);
    const isLast = isOver && p.score === minScore;
    const isSoleWinner = isWinner && state.winnerIds.length === 1;
    const awards: BriscolaAward[] = [];

    if (isSoleWinner) {
      awards.push({
        id: 're_dei_pirati',
        label: 'Re dei Pirati',
        description: 'Vince la partita senza ex aequo',
      });
    }
    if (s.cappotto120Count > 0) {
      awards.push({
        id: 'divinita',
        label: 'Divinità',
        description: `Conquista tutti i 120 punti della mano (${s.cappotto120Count}x)`,
        count: s.cappotto120Count,
      });
    }
    if (s.soloWins > 0) {
      awards.push({
        id: 'lupo_solitario',
        label: 'Lupo Solitario',
        description: `Vince una mano chiamandosi da solo (${s.soloWins}x)`,
        count: s.soloWins,
      });
    }
    if (maxNapoli >= 1 && s.napoliCount === maxNapoli) {
      awards.push({
        id: 'napoli',
        label: 'Napoli',
        description: `Asso, Tre e Re di briscola in una singola mano (${s.napoliCount}x)`,
        count: s.napoliCount,
      });
    }
    if (maxAstaAudace >= 1 && s.astaAudaceCount === maxAstaAudace) {
      awards.push({
        id: 'asta_audace',
        label: 'Miliardario',
        description: `Vince e mantiene una chiamata da 90+ punti (${s.astaAudaceCount}x)`,
        count: s.astaAudaceCount,
      });
    }
    if (maxSocioFantasma >= 1 && s.socioFantasmaCount === maxSocioFantasma) {
      awards.push({
        id: 'socio_fantasma',
        label: '007',
        description: `Resta socio segreto fino all’ultima presa senza passare carichi al Chiamante (${s.socioFantasmaCount}x)`,
        count: s.socioFantasmaCount,
      });
    }
    if (maxColpoDiScena >= 1 && s.colpoDiScenaCount === maxColpoDiScena) {
      awards.push({
        id: 'colpo_di_scena',
        label: 'Surprise!',
        description: `Si rivela manualmente entro la 3ª presa e vince (${s.colpoDiScenaCount}x)`,
        count: s.colpoDiScenaCount,
      });
    }
    if (maxDifesaDiFerro >= 1 && s.difesaDiFerroCount === maxDifesaDiFerro) {
      awards.push({
        id: 'difesa_di_ferro',
        label: 'Maldini',
        description: `Da difensore fa cadere una chiamata da 90+ punti (${s.difesaDiFerroCount}x)`,
        count: s.difesaDiFerroCount,
      });
    }
    if (maxRubaCarico >= 1 && s.rubaCaricoCount === maxRubaCarico) {
      awards.push({
        id: 'ruba_carico',
        label: 'Lupin',
        description: `Conquista almeno 25 punti con una carta non di briscola o con una briscola inferiore al Fante (${s.rubaCaricoCount}x)`,
        count: s.rubaCaricoCount,
      });
    }
    if (maxBriscolaMinima >= 1 && s.briscolaMinimaCount === maxBriscolaMinima) {
      awards.push({
        id: 'briscola_minima',
        label: 'GOAT',
        description: `Vince da chiamante chiamando una carta inferiore al Fante (${s.briscolaMinimaCount}x)`,
        count: s.briscolaMinimaCount,
      });
    }
    if (isWinner && s.reachedDeepNegative) {
      awards.push({
        id: 'rimonta',
        label: 'Remuntada',
        description: 'Vince la partita dopo essere sceso a -2 o meno in classifica',
      });
    }
    if (maxAuctionsSucceeded >= 2 && s.auctionsSucceeded === maxAuctionsSucceeded) {
      awards.push({
        id: 're_d_asta',
        label: 'Re d’Asta',
        description: `Vince e mantiene più aste di tutti (${s.auctionsSucceeded})`,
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
      handsPlayed,
      auctionsWon: s.auctionsWon,
      auctionsSucceeded: s.auctionsSucceeded,
      auctionBidSum: s.auctionBidSum,
      avgAuctionBid:
        s.auctionsWon > 0 ? Number((s.auctionBidSum / s.auctionsWon).toFixed(1)) : 0,
      timesPartner: s.timesPartner,
      soloWins: s.soloWins,
      awards,
    };
  });
}

export function getBriscolaFinalStandingsAwardSuffix(award: BriscolaAward): string | null {
  if (
    (award.id === 'lupo_solitario' ||
      award.id === 'divinita' ||
      award.id === 'napoli' ||
      award.id === 'asta_audace' ||
      award.id === 'socio_fantasma' ||
      award.id === 'colpo_di_scena' ||
      award.id === 'difesa_di_ferro' ||
      award.id === 'ruba_carico' ||
      award.id === 'briscola_minima') &&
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
export function buildBriscolaMatchPlayerStats(
  state: BriscolaMatchState
): BriscolaMatchPlayerStatsRow[] {
  const standings = computeBriscolaStandings(state);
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
      briscola: {
        auctionsWon: row.auctionsWon,
        auctionsSucceeded: row.auctionsSucceeded,
        auctionBidSum: row.auctionBidSum,
        timesPartner: row.timesPartner,
        soloWins: row.soloWins,
        isLast: row.isLast,
      },
      badges,
    };
  });
}
