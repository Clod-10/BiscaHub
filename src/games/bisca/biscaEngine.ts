import type { SpecialRuleId } from '../../services/accountProtocol';

export type EngineSuit = 'denari' | 'coppe' | 'spade' | 'bastoni';
export type EngineRank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface CardInstance {
  id: string;
  suit: EngineSuit;
  rank: EngineRank;
}

export type BotDifficulty = 'principiante' | 'intermedio' | 'difficile';

export interface BiscaRules {
  initialLives: number; // 1 | 2 | 3 | 5
  initialCards: number; // 3 | 4 | 5 | 6 | 8 (ciclo fisso N -> 1 -> N)
  turnTimerSeconds: number; // 15 | 20 | 30 | 0 (illimitato)
  botDifficulty: BotDifficulty;
  bonusLifeOnBlindWin?: boolean;
  ghostViewOnEliminated?: boolean;
  botPersonalities?: boolean;
}

export const DEFAULT_BISCA_RULES: BiscaRules = {
  initialLives: 3,
  initialCards: 5,
  turnTimerSeconds: 0,
  botDifficulty: 'intermedio',
  bonusLifeOnBlindWin: false,
  ghostViewOnEliminated: true,
  botPersonalities: false,
};

export type AceDenariChoice = 'max' | 'min';

export interface PlayedCard {
  playerId: string;
  card: CardInstance;
  aceChoice?: AceDenariChoice;
}

export interface PlayerState {
  id: string;
  name: string;
  isBot: boolean;
  lives: number;
  eliminated: boolean;
  hand: CardInstance[];
  declaration: number | null;
  tricksWon: number;
}

export interface RoundHistoryEntry {
  roundNumber: number;
  cardsCount: number;
  isBlind: boolean;
  leggeIvanTriggered: boolean;
  leggeIvanPerpetualTriggered?: boolean;
  blindBonusTriggered?: boolean;
  tiebreakReplayTriggered?: boolean;
  tiebreakSignedLives?: number;
  results: {
    playerId: string;
    name: string;
    declared: number;
    won: number;
    livesDelta: number;
    livesAfter: number;
    signedLivesAfter?: number;
    eliminatedNow: boolean;
    revivedByLeggeIvan: boolean;
    survivedByTiebreak?: boolean;
    bonusLifeByBlindWin?: boolean;
  }[];
}

export type MatchPhase =
  | 'BIDDING'
  | 'PLAYING'
  | 'TRICK_COMPLETE'
  | 'ROUND_SUMMARY'
  | 'GAME_OVER';

export interface MatchAwardEvent {
  kind:
    | 'attonnato'
    | 'piccionato'
    | 'serpente'
    | 'marraffa'
    | 'armadio'
    | 'armadio_a_parete'
    | 'emote'
    | 'ping'
    | 'offline';
  playerId: string;
  roundNumber: number;
  emoji?: string;
  text?: string;
  direction?: 'up' | 'down';
  targetPlayerId?: string;
}

export interface MatchPremove {
  playerId: string;
  cardId: string;
  aceChoice?: AceDenariChoice;
}

export const MAX_FIRESTORE_AWARD_EVENTS = 100;

export function boundMatchAwardEventsForFirestore(
  events: readonly MatchAwardEvent[] | undefined,
  maxLen: number = MAX_FIRESTORE_AWARD_EVENTS
): MatchAwardEvent[] {
  if (!events || events.length === 0 || maxLen <= 0) return [];

  const realAwards: MatchAwardEvent[] = [];
  const offlines: MatchAwardEvent[] = [];
  const pings: MatchAwardEvent[] = [];
  const emotes: MatchAwardEvent[] = [];

  for (const ev of events) {
    if (ev.kind === 'offline') {
      offlines.push(ev);
    } else if (ev.kind === 'ping') {
      pings.push(ev);
    } else if (ev.kind === 'emote') {
      emotes.push(ev);
    } else {
      realAwards.push(ev);
    }
  }

  // Never discard real game awards (attonnato, piccionato, serpente, marraffa, armadio, armadio_a_parete):
  // dropping them breaks final badge counts and live trap stamp tracking in long matches.
  const keptReal = realAwards;
  let remaining = Math.max(0, maxLen - keptReal.length);

  const takeLatest = (list: MatchAwardEvent[], cap: number): MatchAwardEvent[] => {
    if (remaining <= 0 || list.length === 0) return [];
    const allowed = Math.min(cap, remaining, list.length);
    remaining -= allowed;
    return list.slice(-allowed);
  };

  // Prioritize offline status markers, then live pings, then emotes in remaining slots
  const keptOfflines = takeLatest(offlines, 8);
  const keptPings = takeLatest(pings, 8);
  const keptEmotes = takeLatest(emotes, 8);

  return [...keptReal, ...keptOfflines, ...keptPings, ...keptEmotes];
}

export interface BiscaMatchState {
  rules: BiscaRules;
  players: PlayerState[];
  roundIndex: number; // 0-based
  roundSequence: number[];
  dealerIndex: number;
  turnIndex: number;
  leadPlayerIndex: number;
  phase: MatchPhase;
  tableTrick: PlayedCard[];
  playedInRound: CardInstance[];
  lastTrickWinnerId: string | null;
  lastTrickMessage: string | null;
  leggeIvanUsed: boolean;
  /**
   * Snapshotted per-player special rules for this match (keyed by seat playerId).
   * Populated server-side from verified profile rules (or offline cache) at match start.
   * Never contains Google sub or email.
   */
  specialRulesByPlayer?: Record<string, SpecialRuleId[]>;
  history: RoundHistoryEntry[];
  winnerIds: string[];
  awardEvents?: MatchAwardEvent[];
  premoves?: MatchPremove[];
}

export function playerHasSpecialRule(
  state: Pick<BiscaMatchState, 'specialRulesByPlayer'>,
  playerId: string,
  ruleId: SpecialRuleId
): boolean {
  const rules = state.specialRulesByPlayer?.[playerId];
  return Boolean(rules && rules.includes(ruleId));
}

export function isPerpetualLeggeIvanActiveForPlayer(
  state: Pick<BiscaMatchState, 'rules' | 'leggeIvanUsed' | 'specialRulesByPlayer' | 'players'>,
  playerId: string
): boolean {
  if (state.rules.initialLives <= 1 || state.leggeIvanUsed) {
    return false;
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isBot || player.eliminated) {
    return false;
  }
  return playerHasSpecialRule(state, playerId, 'legge_ivan_perpetua');
}

/**
 * Computes the scope key for per-hand (per-mano) quick-phrase limits.
 * - BIDDING and trick 1 PLAYING share `${roundIndex}-0`.
 * - During TRICK_COMPLETE, `tricksWon` was just incremented for the finished trick,
 *   so we subtract 1 to keep reactions to the completed trick in that same mano.
 * - Advancing to trick k+1 (`PLAYING`) or starting a new round immediately yields a new key.
 */
export function getBiscaHandReactionKey(
  state: Pick<BiscaMatchState, 'roundIndex' | 'phase' | 'players'>
): string {
  const completedTricks = state.players.reduce((acc, p) => acc + p.tricksWon, 0);
  const activeHandIndex =
    state.phase === 'TRICK_COMPLETE'
      ? Math.max(0, completedTricks - 1)
      : completedTricks;
  return `${state.roundIndex}-${activeHandIndex}`;
}

// Gerarchia fissa dei semi: Denari > Coppe > Spade > Bastoni
const SUIT_WEIGHTS: Record<EngineSuit, number> = {
  denari: 4,
  coppe: 3,
  spade: 2,
  bastoni: 1,
};

// Ordine fisso delle carte nello stesso seme: Asso (1) < 2 .. < 7 < Fante (8) < Cavallo (9) < Re (10)
const STANDARD_RANK_POWER: Record<EngineRank, number> = {
  1: 1,
  2: 2,
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  7: 7,
  8: 8,
  9: 9,
  10: 10,
};

export function shuffleArray<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function createShuffledDeck(rng: () => number = Math.random): CardInstance[] {
  const suits: EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
  const ranks: EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const deck: CardInstance[] = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }
  return shuffleArray(deck, rng);
}

export function getMaxCardsForCrew(playerCount: number): number {
  return Math.max(1, Math.floor(40 / Math.max(2, playerCount)));
}

export function getLobbyCardOptions(playerCount: number): number[] {
  return playerCount === 6 ? [3, 4, 5, 6] : [3, 4, 5, 8];
}

export function getEffectiveInitialCards(initialCards: number, playerCount: number): number {
  const maxAllowed = getMaxCardsForCrew(playerCount);
  return Math.max(1, Math.min(initialCards, maxAllowed));
}

export interface BidBalanceInfo {
  cardsCount: number;
  totalDeclared: number;
  delta: number;
  aliveCount: number;
  totalCardsInPlay: number;
}

export function computeBidBalanceInfo(state: BiscaMatchState): BidBalanceInfo {
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const totalDeclared = alivePlayers.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
  return {
    cardsCount,
    totalDeclared,
    delta: totalDeclared - cardsCount,
    aliveCount: alivePlayers.length,
    totalCardsInPlay: alivePlayers.length * cardsCount,
  };
}

// Ciclo carte fisso: discesa da initialCards fino a 1 e ripartenza immediata da initialCards
export function buildRoundSequence(initialCards: number, playerCount: number): number[] {
  const start = getEffectiveInitialCards(initialCards, playerCount);
  const down: number[] = [];
  for (let c = start; c >= 1; c--) {
    down.push(c);
  }
  return down;
}

export function getCardsForRound(roundIndex: number, sequence: number[]): number {
  return sequence[roundIndex % sequence.length];
}

export function isAceOfDenari(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

export function getEffectiveCardScore(played: PlayedCard): number {
  const { card, aceChoice } = played;
  if (isAceOfDenari(card)) {
    const resolvedChoice: AceDenariChoice = aceChoice === 'min' ? 'min' : 'max';
    return resolvedChoice === 'max' ? 10000 : -10000;
  }
  const rankPower = STANDARD_RANK_POWER[card.rank];
  const suitWeight = SUIT_WEIGHTS[card.suit];
  return suitWeight * 100 + rankPower;
}

const SUIT_BASE_INDEX: Record<EngineSuit, number> = {
  bastoni: 0,
  spade: 10,
  coppe: 20,
  denari: 30,
};

/**
 * Total-order index in Bisca from 0 (Asso di Denari MIN) to 40 (Asso di Denari MAX):
 * 0 = Asso Denari MIN, 1..10 = Bastoni, 11..20 = Spade, 21..30 = Coppe, 31..39 = Denari 2..10, 40 = Asso Denari MAX.
 */
export function getCardHierarchyIndex(played: PlayedCard): number {
  if (isAceOfDenari(played.card)) {
    return played.aceChoice === 'min' ? 0 : 40;
  }
  if (played.card.suit === 'denari') {
    return 30 + (played.card.rank - 1);
  }
  return SUIT_BASE_INDEX[played.card.suit] + played.card.rank;
}

export function isAceTrapUniqueRemaining(
  victimHierIdx: number,
  direction: 'up' | 'down',
  earlierPlayedHierIndices: ReadonlySet<number>
): boolean {
  if (victimHierIdx < 1 || victimHierIdx > 39) return false;
  if (direction === 'up') {
    for (let h = victimHierIdx + 1; h <= 39; h++) {
      if (!earlierPlayedHierIndices.has(h)) return false;
    }
    return true;
  }
  for (let h = 1; h < victimHierIdx; h++) {
    if (!earlierPlayedHierIndices.has(h)) return false;
  }
  return true;
}

export function isAttonnatoAdjacentRemaining(
  victimHierIdx: number,
  killerHierIdx: number,
  direction: 'up' | 'down',
  earlierPlayedHierIndices: ReadonlySet<number>
): boolean {
  if (direction === 'up') {
    if (victimHierIdx < 1 || killerHierIdx > 39 || killerHierIdx <= victimHierIdx) {
      return false;
    }
    for (let h = victimHierIdx + 1; h < killerHierIdx; h++) {
      if (!earlierPlayedHierIndices.has(h)) return false;
    }
    return true;
  }
  if (victimHierIdx > 40 || killerHierIdx < 1 || killerHierIdx >= victimHierIdx) {
    return false;
  }
  for (let h = killerHierIdx + 1; h < victimHierIdx; h++) {
    if (!earlierPlayedHierIndices.has(h)) return false;
  }
  return true;
}

export function resolveTrickWinner(trick: PlayedCard[]): PlayedCard {
  if (trick.length === 0) {
    throw new Error('Cannot resolve an empty trick');
  }
  let best = trick[0];
  let bestScore = getEffectiveCardScore(best);

  for (let i = 1; i < trick.length; i++) {
    const candidate = trick[i];
    const score = getEffectiveCardScore(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

// Bisca classica senza obbligo di risposta al seme: tutte le carte in mano sono giocabili
export function getLegalCardsForPlay(hand: CardInstance[]): CardInstance[] {
  return hand;
}

// Senso antiorario (alla destra del mazziere / del giocatore di turno)
export function getNextAliveIndex(players: PlayerState[], fromIndex: number): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIndex - step + n) % n;
    if (!players[idx].eliminated) {
      return idx;
    }
  }
  return fromIndex;
}

export function getForbiddenDeclaration(
  state: BiscaMatchState,
  playerIndex: number
): number | null {
  const activePlayers = state.players.filter((p) => !p.eliminated);
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  // Divieto fisso del mazziere sui round da 2+ carte; libero nella mano alla cieca da 1 carta
  if (cardsCount === 1) {
    return null;
  }
  if (playerIndex !== state.dealerIndex) {
    return null;
  }
  const allOthersDeclared = activePlayers.every(
    (p) => state.players[playerIndex].id === p.id || p.declaration !== null
  );
  if (!allOthersDeclared) {
    return null;
  }
  const sumSoFar = activePlayers.reduce(
    (acc, p) => acc + (p.declaration ?? 0),
    0
  );
  const forbidden = cardsCount - sumSoFar;
  if (forbidden >= 0 && forbidden <= cardsCount) {
    return forbidden;
  }
  return null;
}

export interface CreateMatchOptions {
  randomizeSeating?: boolean;
  randomizeDealer?: boolean;
  specialRulesByPlayer?: Record<string, readonly SpecialRuleId[]>;
}

export function createMatch(
  playerSpecs: { id: string; name: string; isBot: boolean }[],
  rules: BiscaRules = DEFAULT_BISCA_RULES,
  rng: () => number = Math.random,
  options: CreateMatchOptions = {}
): BiscaMatchState {
  const orderedSpecs = options.randomizeSeating
    ? shuffleArray(playerSpecs, rng)
    : playerSpecs;

  const players: PlayerState[] = orderedSpecs.map((spec) => ({
    id: spec.id,
    name: spec.name,
    isBot: spec.isBot,
    lives: rules.initialLives,
    eliminated: false,
    hand: [],
    declaration: null,
    tricksWon: 0,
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
      ? Math.floor(rng() * players.length)
      : 0;

  const roundSequence = buildRoundSequence(rules.initialCards, players.length);
  const firstSpeaker = getNextAliveIndex(players, dealerIndex);
  const initial: BiscaMatchState = {
    rules: {
      ...rules,
      bonusLifeOnBlindWin: Boolean(rules.bonusLifeOnBlindWin),
      ghostViewOnEliminated:
        rules.ghostViewOnEliminated === undefined
          ? Boolean(DEFAULT_BISCA_RULES.ghostViewOnEliminated)
          : Boolean(rules.ghostViewOnEliminated),
      botPersonalities: Boolean(rules.botPersonalities),
    },
    players,
    roundIndex: 0,
    roundSequence,
    dealerIndex,
    turnIndex: firstSpeaker,
    leadPlayerIndex: firstSpeaker,
    phase: 'BIDDING',
    tableTrick: [],
    playedInRound: [],
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    leggeIvanUsed: false,
    ...(specialRulesByPlayer ? { specialRulesByPlayer } : {}),
    history: [],
    winnerIds: [],
    awardEvents: [],
    premoves: [],
  };

  return dealRound(initial, rng);
}

export function detectHandArmadioKinds(
  hand: readonly CardInstance[]
): ('armadio' | 'armadio_a_parete')[] {
  if (hand.length < 3) return [];
  const suits: EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
  const kinds: ('armadio' | 'armadio_a_parete')[] = [];
  for (const suit of suits) {
    const ranks = new Set(hand.filter((c) => c.suit === suit).map((c) => c.rank));
    if (ranks.has(10) && ranks.has(9) && ranks.has(8)) {
      if (ranks.has(7)) {
        kinds.push('armadio_a_parete');
      } else {
        kinds.push('armadio');
      }
    }
  }
  return kinds;
}

export function dealRound(
  state: BiscaMatchState,
  rng: () => number = Math.random
): BiscaMatchState {
  const deck = createShuffledDeck(rng);
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  let cursor = 0;

  const players = state.players.map((p) => {
    if (p.eliminated) {
      return { ...p, hand: [], declaration: null, tricksWon: 0 };
    }
    const hand = deck.slice(cursor, cursor + cardsCount);
    cursor += cardsCount;
    return { ...p, hand, declaration: null, tricksWon: 0 };
  });

  const roundNumber = state.roundIndex + 1;
  const dealAwards: MatchAwardEvent[] = [];
  for (const p of players) {
    if (p.eliminated) continue;
    for (const kind of detectHandArmadioKinds(p.hand)) {
      dealAwards.push({ kind, playerId: p.id, roundNumber });
    }
  }

  const firstSpeaker = getNextAliveIndex(players, state.dealerIndex);

  return {
    ...state,
    players,
    turnIndex: firstSpeaker,
    leadPlayerIndex: firstSpeaker,
    phase: 'BIDDING',
    tableTrick: [],
    playedInRound: [],
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    awardEvents: [...(state.awardEvents ?? []), ...dealAwards],
    premoves: [],
  };
}

export function submitDeclaration(
  state: BiscaMatchState,
  playerId: string,
  amount: number
): BiscaMatchState {
  if (state.phase !== 'BIDDING') {
    throw new Error('Not in bidding phase');
  }
  const currentPlayer = state.players[state.turnIndex];
  if (!currentPlayer || currentPlayer.id !== playerId) {
    throw new Error('Not this player turn to declare');
  }
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  if (amount < 0 || amount > cardsCount || !Number.isInteger(amount)) {
    throw new Error('Invalid declaration amount');
  }
  const forbidden = getForbiddenDeclaration(state, state.turnIndex);
  if (forbidden !== null && amount === forbidden) {
    throw new Error(`Dealer cannot declare ${forbidden}`);
  }

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex ? { ...p, declaration: amount } : p
  );

  const allDeclared = players.every((p) => p.eliminated || p.declaration !== null);
  if (allDeclared) {
    const firstPlayer = getNextAliveIndex(players, state.dealerIndex);
    return {
      ...state,
      players,
      phase: 'PLAYING',
      turnIndex: firstPlayer,
      leadPlayerIndex: firstPlayer,
    };
  }

  return {
    ...state,
    players,
    turnIndex: getNextAliveIndex(players, state.turnIndex),
  };
}

export function setMatchPremove(
  state: BiscaMatchState,
  playerId: string,
  cardId: string,
  aceChoice?: AceDenariChoice,
  options?: { allowActiveTurn?: boolean }
): BiscaMatchState {
  if (state.phase !== 'PLAYING' && state.phase !== 'TRICK_COMPLETE') {
    throw new Error('Premoves are only allowed during PLAYING or TRICK_COMPLETE phase');
  }
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  if (cardsCount <= 1) {
    throw new Error('Premoves are disabled in 1-card blind rounds');
  }
  if (state.phase === 'PLAYING' && !options?.allowActiveTurn) {
    const currentActor = state.players[state.turnIndex];
    if (currentActor?.id === playerId) {
      throw new Error('Cannot set premove when it is already your turn');
    }
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    throw new Error('Player cannot set premove');
  }
  if (player.hand.length <= 1) {
    throw new Error('Premoves are disabled when only 1 card remains in hand');
  }
  const card = player.hand.find((c) => c.id === cardId);
  if (!card) {
    throw new Error('Card not in player hand');
  }
  const entry: MatchPremove = isAceOfDenari(card)
    ? { playerId, cardId, aceChoice: aceChoice ?? 'max' }
    : { playerId, cardId };

  const others = (state.premoves ?? []).filter((pm) => pm.playerId !== playerId);
  return {
    ...state,
    premoves: [...others, entry],
  };
}

export function clearMatchPremove(
  state: BiscaMatchState,
  playerId: string
): BiscaMatchState {
  const existing = state.premoves ?? [];
  if (!existing.some((pm) => pm.playerId === playerId)) {
    return state;
  }
  return {
    ...state,
    premoves: existing.filter((pm) => pm.playerId !== playerId),
  };
}

export function playCard(
  state: BiscaMatchState,
  playerId: string,
  cardId: string,
  aceChoice?: AceDenariChoice
): BiscaMatchState {
  if (state.phase !== 'PLAYING') {
    throw new Error('Not in playing phase');
  }
  const currentPlayer = state.players[state.turnIndex];
  if (!currentPlayer || currentPlayer.id !== playerId) {
    throw new Error('Not this player turn to play');
  }
  const card = currentPlayer.hand.find((c) => c.id === cardId);
  if (!card) {
    throw new Error('Card not in player hand');
  }

  const resolvedAceChoice = isAceOfDenari(card) ? aceChoice ?? 'max' : undefined;

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex
      ? { ...p, hand: p.hand.filter((c) => c.id !== cardId) }
      : p
  );

  const tableTrick: PlayedCard[] = [
    ...state.tableTrick,
    { playerId, card, aceChoice: resolvedAceChoice },
  ];
  const playedInRound: CardInstance[] = [...(state.playedInRound ?? []), card];
  const remainingPremoves = (state.premoves ?? []).filter(
    (pm) => pm.playerId !== playerId
  );

  const aliveCount = players.filter((p) => !p.eliminated).length;
  if (tableTrick.length < aliveCount) {
    return {
      ...state,
      players,
      tableTrick,
      playedInRound,
      premoves: remainingPremoves,
      turnIndex: getNextAliveIndex(players, state.turnIndex),
    };
  }

  // Trick complete
  const winningPlay = resolveTrickWinner(tableTrick);
  const winnerIdx = players.findIndex((p) => p.id === winningPlay.playerId);
  const updatedPlayers = players.map((p, idx) =>
    idx === winnerIdx ? { ...p, tricksWon: p.tricksWon + 1 } : p
  );

  // Detect trick-level Attonnato / Piccionato / Serpiente / Marraffa events
  const roundNumber = state.roundIndex + 1;
  const newAwardEvents: MatchAwardEvent[] = [];
  const winnerPlayer = players[winnerIdx];
  const winnerPlayed = winningPlay;
  const winnerHierIdx = getCardHierarchyIndex(winnerPlayed);
  const winnerIdxInTrick = tableTrick.findIndex((t) => t.playerId === winningPlay.playerId);

  const currentTrickCardIds = new Set(tableTrick.map((t) => t.card.id));
  const earlierPlayedHierIndices = new Set<number>();
  for (const prevCard of playedInRound) {
    if (!currentTrickCardIds.has(prevCard.id)) {
      earlierPlayedHierIndices.add(
        getCardHierarchyIndex({ playerId: '', card: prevCard })
      );
    }
  }

  const canKillerStayCleanAfterTrick = (killerId: string): boolean => {
    const killer = updatedPlayers.find((p) => p.id === killerId);
    if (!killer) return false;
    const killerDeclared = killer.declaration ?? 0;
    return (
      killer.tricksWon <= killerDeclared &&
      killer.tricksWon + killer.hand.length >= killerDeclared
    );
  };

  for (let playIdx = 0; playIdx < tableTrick.length; playIdx++) {
    const play = tableTrick[playIdx];
    const actor = players.find((p) => p.id === play.playerId);
    if (!actor) continue;
    const declared = actor.declaration ?? 0;
    const neededBeforeTrick = actor.tricksWon < declared;
    const tricksRemainingIncludingThis = actor.hand.length + 1;
    const canStillHitBidBeforeTrick =
      actor.tricksWon <= declared && declared - actor.tricksWon <= tricksRemainingIncludingThis;
    const actorHierIdx = getCardHierarchyIndex(play);

    const hasOtherCardsAfterPlay = actor.hand.length > 0;

    // Case 1: Needed tricks, could still finish round without losing lives,
    // either played before the winning card (or had only 1 card left),
    // and got beaten by the immediately higher remaining card
    if (
      neededBeforeTrick &&
      canStillHitBidBeforeTrick &&
      play.playerId !== winningPlay.playerId &&
      (winnerIdxInTrick > playIdx || !hasOtherCardsAfterPlay)
    ) {
      if (
        isAceOfDenari(winnerPlayed.card) &&
        (winnerPlayed.aceChoice ?? 'max') === 'max' &&
        isAceTrapUniqueRemaining(actorHierIdx, 'up', earlierPlayedHierIndices)
      ) {
        newAwardEvents.push({
          kind: 'piccionato',
          playerId: actor.id,
          roundNumber,
          direction: 'up',
        });
        if (canKillerStayCleanAfterTrick(winningPlay.playerId)) {
          newAwardEvents.push({
            kind: 'marraffa',
            playerId: winningPlay.playerId,
            roundNumber,
            direction: 'up',
            targetPlayerId: actor.id,
          });
        }
      } else if (
        !isAceOfDenari(winnerPlayed.card) &&
        isAttonnatoAdjacentRemaining(actorHierIdx, winnerHierIdx, 'up', earlierPlayedHierIndices)
      ) {
        newAwardEvents.push({
          kind: 'attonnato',
          playerId: actor.id,
          roundNumber,
          direction: 'up',
        });
        if (canKillerStayCleanAfterTrick(winningPlay.playerId)) {
          newAwardEvents.push({
            kind: 'serpente',
            playerId: winningPlay.playerId,
            roundNumber,
            direction: 'up',
            targetPlayerId: actor.id,
          });
        }
      }
    }

    // Case 2: Had exact declared tricks so far (tricksWon === declared),
    // and got forced to exceed declaration by the immediately lower remaining card
    // played after theirs (or in a 1-card trick where victim had no choice)
    if (
      !neededBeforeTrick &&
      canStillHitBidBeforeTrick &&
      play.playerId === winnerPlayer?.id
    ) {
      const minAcePlay = tableTrick.find(
        (other, otherIdx) =>
          other.playerId !== play.playerId &&
          (otherIdx > playIdx || !hasOtherCardsAfterPlay) &&
          isAceOfDenari(other.card) &&
          other.aceChoice === 'min'
      );
      if (
        minAcePlay &&
        isAceTrapUniqueRemaining(actorHierIdx, 'down', earlierPlayedHierIndices)
      ) {
        newAwardEvents.push({
          kind: 'piccionato',
          playerId: actor.id,
          roundNumber,
          direction: 'down',
        });
        if (canKillerStayCleanAfterTrick(minAcePlay.playerId)) {
          newAwardEvents.push({
            kind: 'marraffa',
            playerId: minAcePlay.playerId,
            roundNumber,
            direction: 'down',
            targetPlayerId: actor.id,
          });
        }
      } else {
        const immediatelyLowerPlay = tableTrick.find(
          (other, otherIdx) =>
            other.playerId !== play.playerId &&
            (otherIdx > playIdx || !hasOtherCardsAfterPlay) &&
            !isAceOfDenari(other.card) &&
            isAttonnatoAdjacentRemaining(
              actorHierIdx,
              getCardHierarchyIndex(other),
              'down',
              earlierPlayedHierIndices
            )
        );
        if (immediatelyLowerPlay) {
          newAwardEvents.push({
            kind: 'attonnato',
            playerId: actor.id,
            roundNumber,
            direction: 'down',
          });
          if (canKillerStayCleanAfterTrick(immediatelyLowerPlay.playerId)) {
            newAwardEvents.push({
              kind: 'serpente',
              playerId: immediatelyLowerPlay.playerId,
              roundNumber,
              direction: 'down',
              targetPlayerId: actor.id,
            });
          }
        }
      }
    }
  }

  return {
    ...state,
    players: updatedPlayers,
    tableTrick,
    playedInRound,
    premoves: remainingPremoves,
    phase: 'TRICK_COMPLETE',
    lastTrickWinnerId: winningPlay.playerId,
    lastTrickMessage: `${updatedPlayers[winnerIdx].name} vince la presa`,
    awardEvents: [...(state.awardEvents ?? []), ...newAwardEvents],
  };
}

export function advanceAfterTrick(state: BiscaMatchState): BiscaMatchState {
  if (state.phase !== 'TRICK_COMPLETE') {
    return state;
  }
  const cardsRemaining = state.players.some((p) => !p.eliminated && p.hand.length > 0);
  if (cardsRemaining) {
    const resolvedWinnerId =
      state.lastTrickWinnerId ??
      (state.tableTrick.length > 0 ? resolveTrickWinner(state.tableTrick).playerId : null);
    const winnerIdx = state.players.findIndex((p) => p.id === resolvedWinnerId);
    const nextLead = winnerIdx >= 0 ? winnerIdx : state.leadPlayerIndex;
    const validPremoves = (state.premoves ?? []).filter((pm) => {
      const owner = state.players.find((p) => p.id === pm.playerId);
      return Boolean(
        owner &&
          !owner.eliminated &&
          owner.hand.length > 1 &&
          owner.hand.some((c) => c.id === pm.cardId)
      );
    });
    return {
      ...state,
      tableTrick: [],
      premoves: validPremoves,
      phase: 'PLAYING',
      turnIndex: nextLead,
      leadPlayerIndex: nextLead,
      lastTrickWinnerId: null,
      lastTrickMessage: null,
    };
  }

  // Round finished: score lives and apply Legge Ivan on the very first death(s)
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  const isBlind = cardsCount === 1;
  const alivePlayersBeforeScoring = state.players.filter((p) => !p.eliminated).length;
  const allowBlindBonusLife =
    isBlind &&
    Boolean(state.rules.bonusLifeOnBlindWin) &&
    state.rules.initialLives > 1 &&
    alivePlayersBeforeScoring >= 4;

  const provisional = state.players.map((p) => {
    if (p.eliminated) {
      return {
        player: p,
        declared: p.declaration ?? 0,
        won: p.tricksWon,
        livesDelta: 0,
        signedLivesAfter: 0,
        rawLivesAfter: 0,
        wouldDie: false,
        bonusLifeByBlindWin: false,
      };
    }
    const declared = p.declaration ?? 0;
    const diff = Math.abs(declared - p.tricksWon);
    let livesDelta = diff === 0 ? 0 : -diff;
    let signedLivesAfter = p.lives + livesDelta;
    let rawLivesAfter = Math.max(0, signedLivesAfter);
    let bonusLifeByBlindWin = false;

    if (allowBlindBonusLife && diff === 0 && declared === 1 && p.tricksWon === 1) {
      const gained = p.lives < state.rules.initialLives ? 1 : 0;
      livesDelta = gained;
      signedLivesAfter = Math.min(state.rules.initialLives, p.lives + gained);
      rawLivesAfter = signedLivesAfter;
      bonusLifeByBlindWin = gained > 0;
    }

    return {
      player: p,
      declared,
      won: p.tricksWon,
      livesDelta,
      signedLivesAfter,
      rawLivesAfter,
      wouldDie: signedLivesAfter <= 0,
      bonusLifeByBlindWin,
    };
  });

  const activeProvisional = provisional.filter((item) => !item.player.eliminated);
  const dyingItems = activeProvisional.filter((item) => item.wouldDie);
  const anyWouldDie = dyingItems.length > 0;
  // Legge Ivan non vale se la partita inizia con una sola vita a testa
  const leggeIvanEligible = state.rules.initialLives > 1;
  const leggeIvanTriggered = leggeIvanEligible && !state.leggeIvanUsed && anyWouldDie;
  // Legge Ivan perpetua: se muore SOLO il giocatore con la regola speciale (e nessun altro),
  // torna con 1 vita e la Legge Ivan resta attiva (non si consuma). Se muore insieme ad altri
  // o muoiono solo altri, tornano tutti con 1 vita e la legge si consuma normalmente.
  const leggeIvanPerpetualTriggered =
    leggeIvanTriggered &&
    dyingItems.length === 1 &&
    !dyingItems[0].player.isBot &&
    playerHasSpecialRule(state, dyingItems[0].player.id, 'legge_ivan_perpetua');
  const nextLeggeIvanUsed =
    state.leggeIvanUsed || (leggeIvanTriggered && !leggeIvanPerpetualTriggered);

  // Spareggio sulle vite rimanenti (anche negative) quando TUTTI i giocatori ancora in gara
  // scendono a <= 0 vite contemporaneamente senza che scatti la Legge Ivan:
  // - se c'è un solo giocatore con le vite rimanenti più alte (es. 0 vs -1 vs -1, o 0 vs -1 vs -2),
  //   vince subito la partita e gli altri si classificano in ordine di vite rimanenti (a parimerito se uguali);
  // - se due o più giocatori pareggiano al massimo delle vite rimanenti (es. 0/-1/0, 0/0/0, -2/-2/-2),
  //   chi ha meno vite viene eliminato e chi è in testa a parimerito rigioca il round successivo con 1 vita.
  const allActiveWouldDie =
    !leggeIvanTriggered &&
    activeProvisional.length > 0 &&
    activeProvisional.every((item) => item.wouldDie);

  let simultaneousWinnerId: string | null = null;
  let tiebreakReplayTriggered = false;
  let tiebreakSignedLives: number | undefined;
  const tiebreakSurvivorIds = new Set<string>();

  if (allActiveWouldDie) {
    const maxSignedLives = Math.max(...activeProvisional.map((item) => item.signedLivesAfter));
    const topContenders = activeProvisional.filter(
      (item) => item.signedLivesAfter === maxSignedLives
    );
    if (topContenders.length === 1) {
      simultaneousWinnerId = topContenders[0].player.id;
    } else {
      tiebreakReplayTriggered = true;
      tiebreakSignedLives = maxSignedLives;
      for (const item of topContenders) {
        tiebreakSurvivorIds.add(item.player.id);
      }
    }
  }

  const roundResults: RoundHistoryEntry['results'] = [];
  const updatedPlayers: PlayerState[] = provisional.map((item) => {
    const p = item.player;
    if (p.eliminated) {
      return p;
    }

    const revivedByLeggeIvan = leggeIvanTriggered && item.wouldDie;
    const survivedByTiebreak = tiebreakReplayTriggered && tiebreakSurvivorIds.has(p.id);
    const isSimultaneousSoleWinner = simultaneousWinnerId === p.id;
    const nextLives =
      revivedByLeggeIvan || survivedByTiebreak ? 1 : item.rawLivesAfter;
    const eliminatedNow =
      !revivedByLeggeIvan &&
      !survivedByTiebreak &&
      !isSimultaneousSoleWinner &&
      item.wouldDie;

    roundResults.push({
      playerId: p.id,
      name: p.name,
      declared: item.declared,
      won: item.won,
      livesDelta: item.livesDelta,
      livesAfter: nextLives,
      signedLivesAfter: item.signedLivesAfter,
      eliminatedNow,
      revivedByLeggeIvan,
      ...(survivedByTiebreak ? { survivedByTiebreak: true } : {}),
      bonusLifeByBlindWin: item.bonusLifeByBlindWin,
    });

    return {
      ...p,
      lives: nextLives,
      eliminated: eliminatedNow,
    };
  });

  const blindBonusTriggered = roundResults.some((r) => Boolean(r.bonusLifeByBlindWin));

  const historyEntry: RoundHistoryEntry = {
    roundNumber: state.roundIndex + 1,
    cardsCount,
    isBlind,
    leggeIvanTriggered,
    ...(leggeIvanPerpetualTriggered ? { leggeIvanPerpetualTriggered: true } : {}),
    ...(tiebreakReplayTriggered
      ? { tiebreakReplayTriggered: true, tiebreakSignedLives }
      : {}),
    blindBonusTriggered,
    results: roundResults,
  };

  // Attonnato / Piccionato (and their paired Serpiente / Marraffa) only count if the victim
  // actually lost lives in the corresponding direction (short of bid for 'up', over bid for 'down')
  const resultByPlayer = new Map(roundResults.map((r) => [r.playerId, r]));
  const currentRoundNum = historyEntry.roundNumber;
  const allAwards = state.awardEvents ?? [];
  const removedPairIndices = new Set<number>();

  for (let i = 0; i < allAwards.length; i++) {
    const ev = allAwards[i];
    if (
      ev.roundNumber !== currentRoundNum ||
      (ev.kind !== 'attonnato' && ev.kind !== 'piccionato')
    ) {
      continue;
    }
    const victimRes = resultByPlayer.get(ev.playerId);
    const validTrap = Boolean(
      victimRes &&
        victimRes.livesDelta < 0 &&
        (ev.direction === 'up'
          ? victimRes.won < victimRes.declared
          : ev.direction === 'down'
            ? victimRes.won > victimRes.declared
            : true)
    );
    if (!validTrap) {
      removedPairIndices.add(i);
      const nextEv = allAwards[i + 1];
      const expectedKillerKind = ev.kind === 'piccionato' ? 'marraffa' : 'serpente';
      if (
        nextEv &&
        nextEv.roundNumber === currentRoundNum &&
        (nextEv.kind === expectedKillerKind || nextEv.kind === 'serpente') &&
        (!nextEv.targetPlayerId || nextEv.targetPlayerId === ev.playerId)
      ) {
        removedPairIndices.add(i + 1);
      }
    }
  }

  const survivingAttonnatoTargets = new Set<string>();
  const survivingPiccionatoTargets = new Set<string>();
  for (let i = 0; i < allAwards.length; i++) {
    if (removedPairIndices.has(i)) continue;
    const ev = allAwards[i];
    if (ev.roundNumber !== currentRoundNum) continue;
    if (ev.kind === 'attonnato') {
      survivingAttonnatoTargets.add(ev.playerId);
    } else if (ev.kind === 'piccionato') {
      survivingPiccionatoTargets.add(ev.playerId);
    }
  }

  const filteredAwards = allAwards.filter((ev, idx) => {
    if (ev.kind === 'emote' || ev.kind === 'ping') {
      return false;
    }
    if (removedPairIndices.has(idx)) {
      return false;
    }
    if (
      ev.roundNumber === currentRoundNum &&
      (ev.kind === 'serpente' || ev.kind === 'marraffa')
    ) {
      const killerRes = resultByPlayer.get(ev.playerId);
      if (killerRes && killerRes.livesDelta < 0) {
        return false;
      }
      const targetPool =
        ev.kind === 'marraffa' ? survivingPiccionatoTargets : survivingAttonnatoTargets;
      if (ev.targetPlayerId && !targetPool.has(ev.targetPlayerId)) {
        return false;
      }
      if (!ev.targetPlayerId && targetPool.size === 0) {
        return false;
      }
    }
    return true;
  });

  const alivePlayers = updatedPlayers.filter((p) => !p.eliminated);
  if (alivePlayers.length <= 1) {
    let winnerIds: string[] = [];
    if (simultaneousWinnerId) {
      winnerIds = [simultaneousWinnerId];
    } else if (alivePlayers.length === 1) {
      winnerIds = [alivePlayers[0].id];
    } else if (roundResults.length > 0) {
      const maxSigned = Math.max(
        ...roundResults.map((r) => r.signedLivesAfter ?? r.livesAfter)
      );
      winnerIds = roundResults
        .filter((r) => (r.signedLivesAfter ?? r.livesAfter) === maxSigned)
        .map((r) => r.playerId);
    }
    return {
      ...state,
      players: updatedPlayers,
      tableTrick: [],
      premoves: [],
      phase: 'GAME_OVER',
      lastTrickWinnerId: null,
      lastTrickMessage: null,
      leggeIvanUsed: nextLeggeIvanUsed,
      history: [...state.history, historyEntry],
      winnerIds,
      awardEvents: filteredAwards,
    };
  }

  return {
    ...state,
    players: updatedPlayers,
    tableTrick: [],
    premoves: [],
    phase: 'ROUND_SUMMARY',
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    leggeIvanUsed: nextLeggeIvanUsed,
    history: [...state.history, historyEntry],
    awardEvents: filteredAwards,
  };
}

export function startNextRound(
  state: BiscaMatchState,
  rng: () => number = Math.random
): BiscaMatchState {
  if (state.phase !== 'ROUND_SUMMARY') {
    return state;
  }
  const nextDealer = getNextAliveIndex(state.players, state.dealerIndex);
  const nextState: BiscaMatchState = {
    ...state,
    roundIndex: state.roundIndex + 1,
    dealerIndex: nextDealer,
  };
  return dealRound(nextState, rng);
}

/**
 * Returns true when the match is paused between rounds and only bots remain alive,
 * allowing the host (or local player offline) to simulate the remaining bot-only match to completion.
 */
export function canSimulateBiscaBotsToEnd(state: BiscaMatchState): boolean {
  if (state.phase !== 'ROUND_SUMMARY') {
    return false;
  }
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  return alivePlayers.length >= 2 && alivePlayers.every((p) => p.isBot);
}

export function convertPlayerToBot(
  state: BiscaMatchState,
  playerId: string
): BiscaMatchState {
  const target = state.players.find((p) => p.id === playerId);
  if (!target || target.isBot) {
    return state;
  }
  const nextState: BiscaMatchState = {
    ...state,
    players: state.players.map((p) =>
      p.id === playerId
        ? {
            ...p,
            isBot: true,
          }
        : p
    ),
    premoves: (state.premoves ?? []).filter((pm) => pm.playerId !== playerId),
    awardEvents: (state.awardEvents ?? []).filter(
      (ev) => !(ev.kind === 'offline' && ev.playerId === playerId)
    ),
  };
  if (state.specialRulesByPlayer && playerId in state.specialRulesByPlayer) {
    const remaining = { ...state.specialRulesByPlayer };
    delete remaining[playerId];
    if (Object.keys(remaining).length > 0) {
      nextState.specialRulesByPlayer = remaining;
    } else {
      delete nextState.specialRulesByPlayer;
    }
  }
  return nextState;
}

export type PirateAwardId =
  | 're_dei_pirati'
  | 'divinita'
  | 'attonnato'
  | 'piccionato'
  | 'serpiente'
  | 'marraffa'
  | 'armadio'
  | 'armadio_a_parete'
  | 'kamikaze'
  | 'vile'
  | 'miracolato'
  | 'ivano'
  | 'all_in'
  | 'termopili';

export interface PirateAward {
  id: PirateAwardId;
  label: string;
  description: string;
  count?: number;
}

export const PIRATE_AWARD_DEFINITIONS: PirateAward[] = [
  {
    id: 're_dei_pirati',
    label: 'Re dei Pirati',
    description: 'Vince senza usare la Legge Ivan.',
  },
  {
    id: 'divinita',
    label: 'Divinità',
    description: 'Vince la partita senza perdere nemmeno una vita (con almeno 2 vite iniziali).',
  },
  {
    id: 'attonnato',
    label: 'Attonnato',
    description:
      "Beffato dalla carta immediatamente superiore o inferiore oppure da un'altra se tutte le carte intermedie sono già state giocate nel round.",
  },
  {
    id: 'piccionato',
    label: 'Piccionato',
    description:
      "Attonnato rigorosamente dall'Asso di Denari.",
  },
  {
    id: 'serpiente',
    label: 'Serpiente',
    description:
      'Ha attonnato un altro giocatore (senza usare l’Asso di Denari) e senza perdere vite nel round.',
  },
  {
    id: 'marraffa',
    label: 'Marraffa',
    description:
      'Ha piccionato un altro giocatore con l’Asso di Denari senza perdere vite nel round.',
  },
  {
    id: 'armadio',
    label: 'Armadio',
    description: 'Tutte e tre le figure dello stesso seme in una mano.',
  },
  {
    id: 'armadio_a_parete',
    label: 'ARMADIO',
    description: 'Tutte le figure più almeno il 7 in ordine dello stesso seme.',
  },
  {
    id: 'kamikaze',
    label: 'Kamikaze',
    description:
      'Media più alta di prese dichiarate rispetto alle carte ricevute nei round giocati.',
  },
  {
    id: 'vile',
    label: 'Vile',
    description:
      'Media più bassa di prese dichiarate rispetto alle carte ricevute nei round giocati.',
  },
  {
    id: 'miracolato',
    label: 'Miracolato',
    description: 'Resuscitato dalla Legge Ivan e poi vincitore.',
  },
  {
    id: 'ivano',
    label: 'Ivano',
    description: 'Resuscitato dalla Legge Ivan e poi primo eliminato.',
  },
  {
    id: 'all_in',
    label: 'All-In',
    description: 'Dichiara e centra tutte le prese in una mano da almeno 3 carte.',
  },
  {
    id: 'termopili',
    label: 'Termopili',
    description: 'Perde 2 o più vite in un solo round.',
  },
];

export function getLeggeIvanPlayerIds(history: RoundHistoryEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of history) {
    for (const r of entry.results) {
      if (r.revivedByLeggeIvan) {
        ids.add(r.playerId);
      }
    }
  }
  return ids;
}

export interface RoundSummaryRow {
  rank: number;
  result: RoundHistoryEntry['results'][number];
}

export function computeRoundSummaryRows(
  results: RoundHistoryEntry['results']
): RoundSummaryRow[] {
  const getSignedScore = (r: RoundHistoryEntry['results'][number]) =>
    r.signedLivesAfter ?? r.livesAfter;

  const sorted = [...results].sort((a, b) => {
    if (b.livesAfter !== a.livesAfter) return b.livesAfter - a.livesAfter;
    const signedDiff = getSignedScore(b) - getSignedScore(a);
    if (signedDiff !== 0) return signedDiff;
    return b.livesDelta - a.livesDelta;
  });

  let prevRank = 1;
  return sorted.map((result, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const isSameRank = Boolean(
      prev &&
        prev.livesAfter === result.livesAfter &&
        getSignedScore(prev) === getSignedScore(result)
    );
    const rank = idx === 0 ? 1 : isSameRank ? prevRank : idx + 1;
    prevRank = rank;
    return { rank, result };
  });
}

export interface PlayerStanding {
  rank: number;
  playerId: string;
  name: string;
  isBot: boolean;
  isWinner: boolean;
  lives: number;
  finalSignedLives?: number;
  eliminated: boolean;
  exactRounds: number;
  totalDeclared: number;
  totalErrors: number;
  survivedRounds: number;
  awards: PirateAward[];
}

export function computeMatchStandings(state: BiscaMatchState): PlayerStanding[] {
  const stats = new Map<
    string,
    {
      exactRounds: number;
      totalDeclared: number;
      playedRounds: number;
      totalCardsDealt: number;
      totalErrors: number;
      everLostLife: boolean;
      survivedRounds: number;
      revivedByIvan: boolean;
      eliminatedRound: number | null;
      eliminatedSignedLives: number | null;
      lastSignedLives: number | null;
      attonnatoCount: number;
      piccionatoCount: number;
      serpenteCount: number;
      marraffaCount: number;
      armadioCount: number;
      armadioPareteCount: number;
      allInCount: number;
      termopiliCount: number;
    }
  >();

  for (const p of state.players) {
    stats.set(p.id, {
      exactRounds: 0,
      totalDeclared: 0,
      playedRounds: 0,
      totalCardsDealt: 0,
      totalErrors: 0,
      everLostLife: false,
      survivedRounds: 0,
      revivedByIvan: false,
      eliminatedRound: null,
      eliminatedSignedLives: null,
      lastSignedLives: null,
      attonnatoCount: 0,
      piccionatoCount: 0,
      serpenteCount: 0,
      marraffaCount: 0,
      armadioCount: 0,
      armadioPareteCount: 0,
      allInCount: 0,
      termopiliCount: 0,
    });
  }

  const historyByRound = new Map(state.history.map((h) => [h.roundNumber, h]));
  const isTrapValidForRound = (ev: MatchAwardEvent): boolean => {
    const roundEntry = historyByRound.get(ev.roundNumber);
    if (!roundEntry) return true;
    const victimId =
      ev.kind === 'serpente' || ev.kind === 'marraffa' ? ev.targetPlayerId : ev.playerId;
    if (!victimId) return true;
    const victimResult = roundEntry.results.find((r) => r.playerId === victimId);
    if (!victimResult || victimResult.livesDelta >= 0) return false;
    if (ev.direction === 'up') return victimResult.won < victimResult.declared;
    if (ev.direction === 'down') return victimResult.won > victimResult.declared;
    return true;
  };

  const validAttonnatoByRound = new Map<number, Set<string>>();
  const validPiccionatoByRound = new Map<number, Set<string>>();
  for (const ev of state.awardEvents ?? []) {
    if (ev.kind === 'attonnato' && isTrapValidForRound(ev)) {
      let set = validAttonnatoByRound.get(ev.roundNumber);
      if (!set) {
        set = new Set<string>();
        validAttonnatoByRound.set(ev.roundNumber, set);
      }
      set.add(ev.playerId);
    } else if (ev.kind === 'piccionato' && isTrapValidForRound(ev)) {
      let set = validPiccionatoByRound.get(ev.roundNumber);
      if (!set) {
        set = new Set<string>();
        validPiccionatoByRound.set(ev.roundNumber, set);
      }
      set.add(ev.playerId);
    }
  }

  for (const ev of state.awardEvents ?? []) {
    const s = stats.get(ev.playerId);
    if (!s) continue;
    if (ev.kind === 'attonnato') {
      if (!isTrapValidForRound(ev)) {
        continue;
      }
      s.attonnatoCount += 1;
    } else if (ev.kind === 'piccionato') {
      if (!isTrapValidForRound(ev)) {
        continue;
      }
      s.piccionatoCount += 1;
    } else if (ev.kind === 'serpente') {
      const roundEntry = historyByRound.get(ev.roundNumber);
      if (roundEntry) {
        const targets = validAttonnatoByRound.get(ev.roundNumber);
        if (!targets || targets.size === 0) continue;
        if (ev.targetPlayerId && !targets.has(ev.targetPlayerId)) continue;
        if (ev.direction && !isTrapValidForRound(ev)) continue;
        const killerResult = roundEntry.results.find((r) => r.playerId === ev.playerId);
        if (killerResult && killerResult.livesDelta < 0) continue;
      }
      s.serpenteCount += 1;
    } else if (ev.kind === 'marraffa') {
      const roundEntry = historyByRound.get(ev.roundNumber);
      if (roundEntry) {
        const targets = validPiccionatoByRound.get(ev.roundNumber);
        if (!targets || targets.size === 0) continue;
        if (ev.targetPlayerId && !targets.has(ev.targetPlayerId)) continue;
        if (ev.direction && !isTrapValidForRound(ev)) continue;
        const killerResult = roundEntry.results.find((r) => r.playerId === ev.playerId);
        if (killerResult && killerResult.livesDelta < 0) continue;
      }
      s.marraffaCount += 1;
    } else if (ev.kind === 'armadio') {
      s.armadioCount += 1;
    } else if (ev.kind === 'armadio_a_parete') {
      s.armadioPareteCount += 1;
    }
  }

  for (const entry of state.history) {
    for (const r of entry.results) {
      const s = stats.get(r.playerId);
      if (!s) continue;
      s.survivedRounds = entry.roundNumber;
      s.playedRounds += 1;
      s.totalCardsDealt += Math.max(1, entry.cardsCount);
      s.totalDeclared += r.declared;
      const err = Math.abs(r.declared - r.won);
      s.totalErrors += err;
      if (err === 0) s.exactRounds += 1;
      if (r.livesDelta < 0) s.everLostLife = true;
      if (r.livesDelta <= -2) s.termopiliCount += 1;
      if (entry.cardsCount >= 3 && r.declared === entry.cardsCount && r.won === entry.cardsCount) {
        s.allInCount += 1;
      }
      if (typeof r.signedLivesAfter === 'number') {
        s.lastSignedLives = r.signedLivesAfter;
      }
      if (r.revivedByLeggeIvan) s.revivedByIvan = true;
      if (r.eliminatedNow && s.eliminatedRound === null) {
        s.eliminatedRound = entry.roundNumber;
        if (typeof r.signedLivesAfter === 'number') {
          s.eliminatedSignedLives = r.signedLivesAfter;
        }
      }
    }
  }

  const RATE_EPS = 1e-9;
  const eligibleDeclaredRates = Array.from(stats.values())
    .filter((s) => s.playedRounds > 0 && s.totalCardsDealt > 0)
    .map((s) => s.totalDeclared / s.totalCardsDealt);
  const maxDeclaredRate =
    eligibleDeclaredRates.length > 0 ? Math.max(...eligibleDeclaredRates) : 0;
  const minDeclaredRate =
    eligibleDeclaredRates.length > 0 ? Math.min(...eligibleDeclaredRates) : 0;
  const elimRounds = Array.from(stats.values())
    .map((s) => s.eliminatedRound)
    .filter((v): v is number => v !== null);
  const firstElimRound = elimRounds.length > 0 ? Math.min(...elimRounds) : null;
  const initialLives = state.rules?.initialLives ?? 0;

  const rawList: (Omit<PlayerStanding, 'rank'> & { _eliminatedSignedLives: number | null })[] =
    state.players.map((p) => {
    const s = stats.get(p.id)!;
    const isWinner = state.winnerIds.includes(p.id);
    const awards: PirateAward[] = [];

    if (isWinner && !s.revivedByIvan) {
      awards.push({
        id: 're_dei_pirati',
        label: 'Re dei Pirati',
        description: 'Vince senza usare la Legge Ivan',
      });
    }
    if (isWinner && !s.everLostLife && s.playedRounds > 0 && initialLives >= 2) {
      awards.push({
        id: 'divinita',
        label: 'Divinità',
        description: 'Vince la partita senza perdere nemmeno una vita',
      });
    }
    if (s.attonnatoCount > 0) {
      awards.push({
        id: 'attonnato',
        label: 'Attonnato',
        description: `Beffato di misura (${s.attonnatoCount}x)`,
        count: s.attonnatoCount,
      });
    }
    if (s.piccionatoCount > 0) {
      awards.push({
        id: 'piccionato',
        label: 'Piccionato',
        description: `Beffato dall’Asso di Denari (${s.piccionatoCount}x)`,
        count: s.piccionatoCount,
      });
    }
    if (s.serpenteCount > 0) {
      awards.push({
        id: 'serpiente',
        label: 'Serpiente',
        description: `Ha attonnato un altro giocatore (${s.serpenteCount}x)`,
        count: s.serpenteCount,
      });
    }
    if (s.marraffaCount > 0) {
      awards.push({
        id: 'marraffa',
        label: 'Marraffa',
        description: `Ha piccionato con l’Asso di Denari (${s.marraffaCount}x)`,
        count: s.marraffaCount,
      });
    }
    if (s.armadioCount > 0) {
      awards.push({
        id: 'armadio',
        label: 'Armadio',
        description: `Tutte le 3 figure dello stesso seme (${s.armadioCount}x)`,
        count: s.armadioCount,
      });
    }
    if (s.armadioPareteCount > 0) {
      awards.push({
        id: 'armadio_a_parete',
        label: 'ARMADIO',
        description: `Armadio + scala dello stesso seme (${s.armadioPareteCount}x)`,
        count: s.armadioPareteCount,
      });
    }
    const declaredRate =
      s.playedRounds > 0 && s.totalCardsDealt > 0
        ? s.totalDeclared / s.totalCardsDealt
        : null;
    const declaredRatePct = declaredRate !== null ? Math.round(declaredRate * 100) : 0;
    if (
      declaredRate !== null &&
      s.totalDeclared >= 2 &&
      Math.abs(declaredRate - maxDeclaredRate) < RATE_EPS
    ) {
      awards.push({
        id: 'kamikaze',
        label: 'Kamikaze',
        description: `${declaredRatePct}% delle carte dichiarate (${s.totalDeclared}/${s.totalCardsDealt} in ${s.playedRounds} round)`,
      });
    }
    if (
      declaredRate !== null &&
      eligibleDeclaredRates.length >= 2 &&
      maxDeclaredRate - minDeclaredRate > RATE_EPS &&
      Math.abs(declaredRate - minDeclaredRate) < RATE_EPS
    ) {
      awards.push({
        id: 'vile',
        label: 'Vile',
        description: `${declaredRatePct}% delle carte dichiarate (${s.totalDeclared}/${s.totalCardsDealt} in ${s.playedRounds} round)`,
      });
    }
    if (isWinner && s.revivedByIvan) {
      awards.push({
        id: 'miracolato',
        label: 'Miracolato',
        description: 'Resuscitato dalla Legge Ivan e poi vincitore',
      });
    }
    if (!isWinner && s.revivedByIvan && firstElimRound !== null && s.eliminatedRound === firstElimRound) {
      awards.push({
        id: 'ivano',
        label: 'Ivano',
        description: 'Primo eliminato in assoluto dopo aver usato la Legge Ivan',
      });
    }
    if (s.allInCount > 0) {
      awards.push({
        id: 'all_in',
        label: 'All-In',
        description: `Tutte le prese centrate in una mano da 3+ carte (${s.allInCount}x)`,
        count: s.allInCount,
      });
    }
    if (s.termopiliCount > 0) {
      awards.push({
        id: 'termopili',
        label: 'Termopili',
        description: `2 o più vite perse in un solo round (${s.termopiliCount}x)`,
        count: s.termopiliCount,
      });
    }

    return {
      playerId: p.id,
      name: p.name,
      isBot: p.isBot,
      isWinner,
      lives: p.lives,
      ...(s.lastSignedLives !== null ? { finalSignedLives: s.lastSignedLives } : {}),
      eliminated: p.eliminated,
      exactRounds: s.exactRounds,
      totalDeclared: s.totalDeclared,
      totalErrors: s.totalErrors,
      survivedRounds: s.survivedRounds,
      awards,
      _eliminatedSignedLives: s.eliminatedSignedLives,
    };
  });

  rawList.sort((a, b) => {
    if (a.isWinner !== b.isWinner) return a.isWinner ? -1 : 1;
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    if (b.lives !== a.lives) return b.lives - a.lives;
    if (b.survivedRounds !== a.survivedRounds) return b.survivedRounds - a.survivedRounds;
    if (a._eliminatedSignedLives !== null && b._eliminatedSignedLives !== null) {
      return b._eliminatedSignedLives - a._eliminatedSignedLives;
    }
    return a.totalErrors - b.totalErrors;
  });

  let prevRank = 1;
  return rawList.map((item, idx) => {
    const prev = idx > 0 ? rawList[idx - 1] : null;
    const sameSignedOrErrors =
      prev && prev._eliminatedSignedLives !== null && item._eliminatedSignedLives !== null
        ? prev._eliminatedSignedLives === item._eliminatedSignedLives
        : Boolean(prev && prev.totalErrors === item.totalErrors);
    const isTie = Boolean(
      prev &&
        prev.isWinner === item.isWinner &&
        prev.eliminated === item.eliminated &&
        prev.lives === item.lives &&
        prev.survivedRounds === item.survivedRounds &&
        sameSignedOrErrors
    );
    const rank = idx === 0 ? 1 : isTie ? prevRank : idx + 1;
    prevRank = rank;
    const { _eliminatedSignedLives: _unused, ...publicItem } = item;
    void _unused;
    return {
      ...publicItem,
      rank,
    };
  });
}

export function getFinalStandingsAwardSuffix(award: PirateAward): string | null {
  if (
    (award.id === 'attonnato' ||
      award.id === 'piccionato' ||
      award.id === 'serpiente' ||
      award.id === 'marraffa' ||
      award.id === 'all_in' ||
      award.id === 'termopili') &&
    typeof award.count === 'number' &&
    award.count > 1
  ) {
    return `x${award.count}`;
  }
  return null;
}
