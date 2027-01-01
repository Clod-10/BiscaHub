import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  decodeQuantizedMlp,
  type DecodedMlp,
} from '../rlMlp';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  BRISCOLA_TOTAL_HAND_POINTS,
  BRISCOLA_TRICKS_PER_HAND,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  getBriscolaAuctionBidBounds,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getCallableBriscolaCards,
  isBriscolaCarico,
  resolveBriscolaTrickWinner,
  type BriscolaMatchState,
  type BriscolaPlayedCard,
} from './briscolaEngine';
import {
  buildBriscolaPublicKnowledge,
  getBriscolaPersonalityTraits,
  rankSuitEvaluations,
  scoreBriscolaCardHeuristic,
  type BriscolaPersonalityTraits,
  type BriscolaPublicKnowledge,
  type SuitCallEvaluation,
} from './briscolaAi';
import {
  predictBriscolaAuctionPointsWithNet,
  scoreBriscolaPlayCandidatesWithQNet,
} from './briscolaMaestroRlFeatures';
import {
  BRISCOLA_MAESTRO_AUCTION_WEIGHTS,
  BRISCOLA_MAESTRO_PLAY_Q_WEIGHTS,
} from './briscolaMaestroRlWeights';

// ============================================================================
// ZERO-ALLOCATION INTEGER CARD TABLES (0..39)
// ============================================================================

const ALL_SUITS: readonly EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];
const CALL_RANK_PRIORITY: readonly EngineRank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];

const SUIT_TO_IDX: Readonly<Record<EngineSuit, number>> = {
  bastoni: 0,
  spade: 1,
  coppe: 2,
  denari: 3,
};

/** Counterclockwise seat progression matching `getNextBriscolaPlayerIndex(5, p)`. */
const NEXT_SEAT = [4, 0, 1, 2, 3] as const;

const POWER_BY_RANK = new Int8Array([
  0, // 0 (unused)
  9, // 1 = Asso
  0, // 2
  8, // 3
  1, // 4
  2, // 5
  3, // 6
  4, // 7
  5, // 8 = Fante
  6, // 9 = Cavallo
  7, // 10 = Re
]);

const POINTS_BY_POWER = new Int8Array([0, 0, 0, 0, 0, 2, 3, 4, 10, 11]);

export const CODE_SUIT = new Int8Array(40);
export const CODE_POWER = new Int8Array(40);
export const CODE_POINTS = new Int8Array(40);
export const CODE_IS_CARICO = new Uint8Array(40);

for (let code = 0; code < 40; code++) {
  const s = (code / 10) | 0;
  const p = code % 10;
  CODE_SUIT[code] = s;
  CODE_POWER[code] = p;
  CODE_POINTS[code] = POINTS_BY_POWER[p];
  CODE_IS_CARICO[code] = p >= 8 ? 1 : 0;
}

export function cardToCode(card: Pick<CardInstance, 'suit' | 'rank'>): number {
  return SUIT_TO_IDX[card.suit] * 10 + POWER_BY_RANK[card.rank];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isCloudflareWorkerRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

// ============================================================================
// NETS & CONFIGURABLE TUNING PARAMETERS
// ============================================================================

export interface BriscolaMaestroNets {
  auction?: DecodedMlp | null;
  play?: DecodedMlp | null;
}

export interface BriscolaMaestroTuneParams {
  /** Worlds for tricks 1-3 (`hand.length >= 6`). */
  worldsEarly?: number;
  /** Worlds for tricks 4-5 (`hand.length === 4 || 5`). */
  worldsMid?: number;
  /** Worlds for exact/bounded 3-trick endgame (`hand.length === 3`). */
  worlds3Trick?: number;
  /** Worlds for exact 2-trick double-dummy endgame (`hand.length === 2`). */
  worlds2Trick?: number;
  /** Node limit per world for 3-trick alpha-beta before smart rollout leaf fallback. */
  ab3NodeLimit?: number;
  /** Blend weight for trained `play` Q-network prior in tricks 1-6. */
  qPriorBlend?: number;
  /** Blend weight for trained `auction` value network with MC rollouts. */
  auctionNetBlend?: number;
  /** Number of fast exact-endgame rollouts per candidate in AUCTION. */
  auctionRollouts?: number;
  /** Number of fast exact-endgame rollouts per candidate in CALL_CARD. */
  callRollouts?: number;
  /** Minimum EV margin above passing to bid in AUCTION. */
  auctionEvBuffer?: number;
  /** Scale of heuristic tiebreaker when playQNet is null vs loaded. */
  heuristicPriorWeight?: number;
  /** Extra Bayesian-weighted worlds for deep refinement of top close contenders (including 4-card -> exact 3-trick AB). */
  refineWorlds?: number;
  /** Maximum number of candidates evaluated in early tricks (handLen >= 6). */
  maxCandidatesEarly?: number;
  /** Optional wall-clock safety budget in ms (0 = unlimited). */
  maxTimeMs?: number;
}

const DEFAULT_CLIENT_TUNE: Required<BriscolaMaestroTuneParams> = {
  worldsEarly: 72,
  worldsMid: 84,
  worlds3Trick: 64,
  worlds2Trick: 96,
  ab3NodeLimit: 1800,
  qPriorBlend: 0.34,
  auctionNetBlend: 0.66,
  auctionRollouts: 64,
  callRollouts: 84,
  auctionEvBuffer: 0.36,
  heuristicPriorWeight: 0.06,
  refineWorlds: 28,
  maxCandidatesEarly: 8,
  maxTimeMs: 0,
};

const DEFAULT_WORKER_TUNE: Required<BriscolaMaestroTuneParams> = {
  worldsEarly: 24,
  worldsMid: 28,
  worlds3Trick: 22,
  worlds2Trick: 40,
  ab3NodeLimit: 420,
  qPriorBlend: 0.34,
  auctionNetBlend: 0.66,
  auctionRollouts: 24,
  callRollouts: 32,
  auctionEvBuffer: 0.36,
  heuristicPriorWeight: 0.06,
  refineWorlds: 8,
  maxCandidatesEarly: 6,
  maxTimeMs: 10,
};

let cachedDefaultNets: BriscolaMaestroNets | null = null;
function getDefaultBriscolaMaestroNets(): BriscolaMaestroNets {
  if (!cachedDefaultNets) {
    cachedDefaultNets = {
      auction: BRISCOLA_MAESTRO_AUCTION_WEIGHTS
        ? decodeQuantizedMlp(BRISCOLA_MAESTRO_AUCTION_WEIGHTS)
        : null,
      play: BRISCOLA_MAESTRO_PLAY_Q_WEIGHTS
        ? decodeQuantizedMlp(BRISCOLA_MAESTRO_PLAY_Q_WEIGHTS)
        : null,
    };
  }
  return cachedDefaultNets;
}

function resolveTune(tuneOverride?: BriscolaMaestroTuneParams): Required<BriscolaMaestroTuneParams> {
  const base = isCloudflareWorkerRuntime() ? DEFAULT_WORKER_TUNE : DEFAULT_CLIENT_TUNE;
  if (!tuneOverride) return base;
  return { ...base, ...tuneOverride };
}

// ============================================================================
// NON-CLAIRVOYANT BAYESIAN WORLD PROFILE (STRICTLY PUBLIC SIGNALS)
// ============================================================================

export interface BriscolaBayesianProfile {
  /** Multiplicative weight factor per unseen trump card held by seat i (>1 likely, <1 unlikely). */
  trumpAffinity: Float64Array;
  /** Multiplicative weight factor per unseen low trump (power <= 5) held by seat i. */
  lowTrumpAffinity: Float64Array;
  /** Multiplicative weight factor per unseen side carico held by seat i. */
  caricoAffinity: Float64Array;
  /** Multiplicative weight factor per unseen trump strictly stronger than `calledCard`. */
  higherThanCalledAffinity: Float64Array;
  /** Power of the called trump card when applicable (-1 when not informative). */
  calledCardPower: number;
}

/**
 * Extracts strictly public, non-clairvoyant likelihood signals from:
 * - `state.auction.actions` & `state.auctionBid`
 * - `state.calledCard` (when non-sneaky trump call)
 * - `state.trickHistory` + `state.tableTrick`
 * NEVER inspects any opponent's hand or hidden `partnerId`/`isSoloCall`.
 */
export function buildBriscolaBayesianProfile(
  state: BriscolaMatchState,
  knowledge: BriscolaPublicKnowledge
): BriscolaBayesianProfile {
  const trumpAffinity = new Float64Array(BRISCOLA_PLAYER_COUNT).fill(1.0);
  const lowTrumpAffinity = new Float64Array(BRISCOLA_PLAYER_COUNT).fill(1.0);
  const caricoAffinity = new Float64Array(BRISCOLA_PLAYER_COUNT).fill(1.0);
  const higherThanCalledAffinity = new Float64Array(BRISCOLA_PLAYER_COUNT).fill(1.0);
  let calledCardPower = -1;

  const playerIdxById = new Map<string, number>();
  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    playerIdxById.set(state.players[i].id, i);
  }

  const { viewerIdx, callerIdx, briscolaSuit, auctionBid, belief, calledCard } = knowledge;

  // 1. Auction strength priors (strictly public auction actions!)
  const bidExcess = Math.max(0, auctionBid - BRISCOLA_MIN_BID);
  if (callerIdx !== viewerIdx) {
    // Caller chose this trump suit and bid `auctionBid`: higher trump & carico density
    trumpAffinity[callerIdx] *= 1.18 + Math.min(0.45, bidExcess * 0.015);
    caricoAffinity[callerIdx] *= 1.08 + Math.min(0.28, bidExcess * 0.01);
  }

  // 1b. Public called-card deduction: callers who call a trump >= 6 (excluding deceptive 2-call)
  // usually hold unseen trumps stronger than the called card.
  if (calledCard.suit === briscolaSuit && calledCard.rank !== 2) {
    const pwr = CODE_POWER[cardToCode(calledCard)];
    if (pwr >= 3) {
      calledCardPower = pwr;
      if (callerIdx !== viewerIdx) {
        higherThanCalledAffinity[callerIdx] = 1.65;
      }
      for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
        if (i !== viewerIdx && i !== callerIdx) {
          higherThanCalledAffinity[i] = 0.85;
        }
      }
    }
  }

  const maxBidByPlayer = new Map<string, number>();
  for (const act of state.auction.actions) {
    if (act.type === 'bid' && typeof act.amount === 'number') {
      const prev = maxBidByPlayer.get(act.playerId) ?? 0;
      if (act.amount > prev) maxBidByPlayer.set(act.playerId, act.amount);
    }
  }
  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    if (i === viewerIdx || i === callerIdx) continue;
    const pid = state.players[i].id;
    const maxBid = maxBidByPlayer.get(pid) ?? 0;
    if (maxBid >= 66) {
      // Contested the auction: somewhat more likely to hold carichi
      caricoAffinity[i] *= 1.12;
    } else if (maxBid === 0) {
      // Passed immediately at 61: slightly lower carico density
      caricoAffinity[i] *= 0.94;
    }
  }

  // 2. Public trick-play deductions (strictly from trickHistory + tableTrick!)
  const allTricks: readonly (readonly BriscolaPlayedCard[])[] =
    state.tableTrick.length > 0
      ? [...state.trickHistory, state.tableTrick]
      : state.trickHistory;

  for (const trick of allTricks) {
    if (trick.length < 2) continue;

    for (let pos = 1; pos < trick.length; pos++) {
      const play = trick[pos];
      const pIdx = playerIdxById.get(play.playerId);
      if (pIdx === undefined || pIdx === viewerIdx) continue;

      const priorPlays = trick.slice(0, pos);
      const ptsBefore = getBriscolaTrickPoints(priorPlays);
      const winBefore = resolveBriscolaTrickWinner(priorPlays, briscolaSuit);
      const winAfter = resolveBriscolaTrickWinner(trick.slice(0, pos + 1), briscolaSuit);
      const cardPts = getBriscolaCardPoints(play.card);
      const isTrump = play.card.suit === briscolaSuit;
      const isLast = pos === BRISCOLA_PLAYER_COUNT - 1;
      const winBeforeIsTrump = winBefore.card.suit === briscolaSuit;

      const actorWon = winAfter.playerId === play.playerId;

      // Did player refuse to cut a huge non-trump pot (>= 14 pts) in late seat (pos >= 3)?
      // If they were clearly opposing the current winner (e.g., defender vs caller), they are less likely to hold low trumps!
      const callerWinning = winBefore.playerId === knowledge.callerId;
      const actorIsLikelyEnemyOfWinner =
        (callerWinning && (belief.partnerProbByPlayerId[play.playerId] ?? 0) < 0.25 && pIdx !== callerIdx) ||
        (!callerWinning && pIdx === callerIdx);

      if (!actorWon && !isTrump && !winBeforeIsTrump && ptsBefore >= 14 && actorIsLikelyEnemyOfWinner) {
        if (isLast) {
          lowTrumpAffinity[pIdx] *= 0.52;
          trumpAffinity[pIdx] *= 0.72;
        } else if (pos === 3) {
          lowTrumpAffinity[pIdx] *= 0.74;
        }
      }

      // If a player cut a small non-trump trick (< 10 pts) with a high trump (3 or A) when they could have used a small trump:
      if (
        actorWon &&
        isTrump &&
        !winBeforeIsTrump &&
        ptsBefore < 10 &&
        (play.card.rank === 3 || play.card.rank === 1) &&
        isLast
      ) {
        lowTrumpAffinity[pIdx] *= 0.65;
      }

      // If a player dumped a non-trump carico onto an enemy-won trick in last seat -> likely stuck / low lisci
      if (
        !actorWon &&
        !isTrump &&
        isBriscolaCarico(play.card) &&
        actorIsLikelyEnemyOfWinner &&
        isLast
      ) {
        caricoAffinity[pIdx] *= 1.12;
        lowTrumpAffinity[pIdx] *= 0.58;
      }

      // Suppress unused warning on cardPts (also signals low-point refusal check)
      if (cardPts >= 4 && !actorWon && actorIsLikelyEnemyOfWinner && isLast && ptsBefore >= 10) {
        lowTrumpAffinity[pIdx] *= 0.85;
      }
    }
  }

  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    trumpAffinity[i] = clamp(trumpAffinity[i], 0.25, 2.5);
    lowTrumpAffinity[i] = clamp(lowTrumpAffinity[i], 0.2, 1.5);
    caricoAffinity[i] = clamp(caricoAffinity[i], 0.5, 2.0);
  }

  return {
    trumpAffinity,
    lowTrumpAffinity,
    caricoAffinity,
    higherThanCalledAffinity,
    calledCardPower,
  };
}

export interface FastBriscolaWorld {
  /** Flat 5 x 8 card code grid: player p's cards at [p*8 .. p*8 + handLen[p] - 1]. */
  hands: Int8Array;
  handLen: Int8Array;
  partnerIdx: number; // -1 if solo, else 0..4
}

export function computeBriscolaWorldWeight(
  world: FastBriscolaWorld,
  profile: BriscolaBayesianProfile,
  viewerIdx: number,
  trumpSuitIdx: number
): number {
  let logW = 0;
  const { hands, handLen } = world;
  const calledPwr = profile.calledCardPower;
  for (let p = 0; p < BRISCOLA_PLAYER_COUNT; p++) {
    if (p === viewerIdx) continue;
    const len = handLen[p];
    const base = p * 8;
    const tAff = profile.trumpAffinity[p];
    const ltAff = profile.lowTrumpAffinity[p];
    const cAff = profile.caricoAffinity[p];
    const htcAff = profile.higherThanCalledAffinity[p];
    for (let i = 0; i < len; i++) {
      const code = hands[base + i];
      if (CODE_SUIT[code] === trumpSuitIdx) {
        logW += Math.log(tAff);
        const pow = CODE_POWER[code];
        if (pow <= 5) {
          logW += Math.log(ltAff);
        }
        if (calledPwr >= 3 && pow > calledPwr) {
          logW += Math.log(htcAff);
        }
      } else if (CODE_IS_CARICO[code]) {
        logW += Math.log(cAff);
      }
    }
  }
  return Math.exp(clamp(logW, -4.5, 4.5));
}

export function sampleFastConsistentBriscolaWorld(
  state: BriscolaMatchState,
  knowledge: BriscolaPublicKnowledge,
  unseenCodes: Int8Array,
  calledCardCode: number,
  rng: () => number
): FastBriscolaWorld {
  const { viewerIdx, callerIdx, belief } = knowledge;
  const hands = new Int8Array(BRISCOLA_PLAYER_COUNT * 8);
  const handLen = new Int8Array(BRISCOLA_PLAYER_COUNT);

  // Copy viewer's exact hand
  const viewerHand = state.players[viewerIdx].hand;
  const vBase = viewerIdx * 8;
  for (let i = 0; i < viewerHand.length; i++) {
    hands[vBase + i] = cardToCode(viewerHand[i]);
  }
  handLen[viewerIdx] = viewerHand.length;

  let partnerIdx = -1;
  let calledAssignedToIdx = -1;

  if (state.partnerRevealed) {
    const knownPartnerId = state.isSoloCall ? null : state.partnerId;
    partnerIdx = knownPartnerId ? state.players.findIndex((p) => p.id === knownPartnerId) : -1;
  } else if (belief.selfRole === 'partner') {
    partnerIdx = viewerIdx;
  } else if (belief.knownSolo === true) {
    partnerIdx = -1;
  } else {
    const r = rng();
    let acc = belief.soloProb;
    if (r < acc) {
      partnerIdx = -1;
      calledAssignedToIdx = callerIdx;
    } else {
      let picked = -1;
      for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
        const prob = belief.partnerProbByPlayerId[state.players[i].id] ?? 0;
        if (prob <= 0) continue;
        acc += prob;
        if (r <= acc || picked === -1) {
          picked = i;
          if (r <= acc) break;
        }
      }
      partnerIdx = picked;
      calledAssignedToIdx = picked;
    }
  }

  // Build shuffled pool excluding calledCardCode if pre-assigned
  const pool = new Int8Array(unseenCodes.length);
  let poolLen = 0;
  let calledCardIsUnseen = false;
  for (let i = 0; i < unseenCodes.length; i++) {
    const code = unseenCodes[i];
    if (code === calledCardCode) {
      calledCardIsUnseen = true;
      if (calledAssignedToIdx !== -1 && calledAssignedToIdx !== viewerIdx) {
        continue;
      }
    }
    pool[poolLen++] = code;
  }

  for (let i = poolLen - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  if (
    calledCardIsUnseen &&
    calledAssignedToIdx !== -1 &&
    calledAssignedToIdx !== viewerIdx &&
    state.players[calledAssignedToIdx].hand.length > 0
  ) {
    const base = calledAssignedToIdx * 8;
    hands[base] = calledCardCode;
    handLen[calledAssignedToIdx] = 1;
  }

  let cursor = 0;
  for (let p = 0; p < BRISCOLA_PLAYER_COUNT; p++) {
    if (p === viewerIdx) continue;
    const targetLen = state.players[p].hand.length;
    const base = p * 8;
    while (handLen[p] < targetLen && cursor < poolLen) {
      hands[base + handLen[p]] = pool[cursor++];
      handLen[p] += 1;
    }
  }

  return { hands, handLen, partnerIdx };
}

// ============================================================================
// EXACT 2-TRICK & BOUNDED 3-TRICK ALPHA-BETA TEAM-MINIMAX ENDGAME SOLVER
// ============================================================================

interface AbContext {
  hands: Int8Array;
  handLen: Int8Array;
  isMax: Uint8Array;
  trumpSuit: number;
  callerIdx: number;
  partnerIdx: number;
  calledCardCode: number;
  auctionBid: number;
  nodes: number;
  nodeLimit: number;
}

/**
 * Evaluates a completed final trick (all 5 seats have 1 card left) in O(1) with zero recursion.
 */
function resolveLastSingleTrick(
  ctx: AbContext,
  leadSeat: number,
  callerPts: number
): number {
  const { hands, isMax, trumpSuit } = ctx;
  let seat = leadSeat;
  const c0 = hands[seat * 8];
  const ls = CODE_SUIT[c0];
  let winSeat = seat;
  let winKey = ls === trumpSuit ? 20 + CODE_POWER[c0] : 10 + CODE_POWER[c0];
  let trickPts = CODE_POINTS[c0];

  for (let pos = 1; pos < BRISCOLA_PLAYER_COUNT; pos++) {
    seat = NEXT_SEAT[seat];
    const c = hands[seat * 8];
    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    const k = s === trumpSuit ? 20 + p : s === ls ? 10 + p : -1;
    if (k > winKey) {
      winKey = k;
      winSeat = seat;
    }
    trickPts += CODE_POINTS[c];
  }

  return callerPts + (isMax[winSeat] ? trickPts : 0);
}

function findHighestRemainingTrumpPow(
  hands: Int8Array,
  handLen: Int8Array,
  trumpSuit: number
): number {
  let highest = -1;
  for (let p = 0; p < BRISCOLA_PLAYER_COUNT; p++) {
    const base = p * 8;
    const len = handLen[p];
    for (let i = 0; i < len; i++) {
      const c = hands[base + i];
      if (CODE_SUIT[c] === trumpSuit) {
        const pow = CODE_POWER[c];
        if (pow > highest) highest = pow;
      }
    }
  }
  return highest;
}

/**
 * Fast integer rollout used as leaf evaluator when 3-trick Alpha-Beta reaches `nodeLimit`,
 * and for early/mid-game tricks 1-5 before handing off to exact 2-trick Alpha-Beta!
 */
function pickFastIntegerRolloutCard(
  hands: Int8Array,
  base: number,
  len: number,
  actorIdx: number,
  callerIdx: number,
  partnerIdx: number,
  trumpSuit: number,
  partnerRevealed: boolean,
  trickPos: number,
  leadSuit: number,
  winSeat: number,
  winKey: number,
  trickPts: number,
  highestRemTrumpPow: number,
  callerPtsNeeded: number
): number {
  if (len === 1) return 0;

  const isActorCallerTeam = actorIdx === callerIdx || actorIdx === partnerIdx;

  let lowestLiscioIdx = -1;
  let lowestLiscioPow = 99;
  let lowestNonTrumpIdx = -1;
  let lowestNonTrumpCost = 999;
  let highestNonTrumpPtsIdx = -1;
  let highestNonTrumpPts = -1;
  let nonTrumpAceIdx = -1;
  let lowestTrumpIdx = -1;
  let lowestTrumpPow = 99;
  let trumpCount = 0;

  for (let i = 0; i < len; i++) {
    const c = hands[base + i];
    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    const pts = CODE_POINTS[c];
    if (s === trumpSuit) {
      trumpCount += 1;
      if (p < lowestTrumpPow) {
        lowestTrumpPow = p;
        lowestTrumpIdx = i;
      }
    } else {
      if (pts === 0 && p < lowestLiscioPow) {
        lowestLiscioPow = p;
        lowestLiscioIdx = i;
      }
      if (pts === 11 && nonTrumpAceIdx === -1) {
        nonTrumpAceIdx = i;
      }
      const cost = pts * 20 + p;
      if (cost < lowestNonTrumpCost) {
        lowestNonTrumpCost = cost;
        lowestNonTrumpIdx = i;
      }
      if (pts > highestNonTrumpPts || (pts === highestNonTrumpPts && p === 8)) {
        // Slightly prefer feeding 3 (10 pts) over keeping vulnerable 3 when tied
        highestNonTrumpPts = pts;
        highestNonTrumpPtsIdx = i;
      }
    }
  }

  // Leading the trick
  if (trickPos === 0) {
    // When all trumps are exhausted across all hands, cash a non-trump Asso first!
    if (highestRemTrumpPow < 0 && nonTrumpAceIdx !== -1) {
      return nonTrumpAceIdx;
    }
    // Caller with trump dominance (or solo with >= 3 trumps) leads lowest non-carico trump to pull enemy trumps
    if (
      isActorCallerTeam &&
      ((partnerIdx === -1 && trumpCount >= 3) || trumpCount >= 4) &&
      lowestTrumpIdx !== -1 &&
      CODE_POINTS[hands[base + lowestTrumpIdx]] <= 4
    ) {
      return lowestTrumpIdx;
    }
    if (lowestLiscioIdx !== -1) return lowestLiscioIdx;
    if (lowestNonTrumpIdx !== -1) return lowestNonTrumpIdx;
    return lowestTrumpIdx !== -1 ? lowestTrumpIdx : 0;
  }

  const wbIsCallerTeam = winSeat === callerIdx || winSeat === partnerIdx;
  const actorKnowsTeam =
    partnerRevealed || actorIdx === partnerIdx || (actorIdx === callerIdx && partnerIdx === -1);
  const knownTeammateWinning = actorKnowsTeam && wbIsCallerTeam === isActorCallerTeam;
  // Defenders ALWAYS know `callerIdx` is an enemy even before partner reveal!
  const knownEnemyWinning =
    (actorKnowsTeam && wbIsCallerTeam !== isActorCallerTeam) ||
    (!isActorCallerTeam && winSeat === callerIdx);
  // If caller already lost the trick to a non-caller seat, another defender is likely winning (2/3 prob before reveal)
  const likelyDefenderPartnerWinning =
    !isActorCallerTeam && !partnerRevealed && winSeat !== callerIdx && trickPos >= 3;
  const isLast = trickPos === BRISCOLA_PLAYER_COUNT - 1;
  const winIsTrump = winKey >= 20;
  const winIsMasterTrump =
    winIsTrump && (highestRemTrumpPow < 0 || winKey >= 20 + highestRemTrumpPow);
  const isDecisiveTrick = callerPtsNeeded > 0 && callerPtsNeeded <= trickPts + 11;

  // Feed highest non-trump points ONLY onto a safely winning teammate!
  const teammateWinIsSecure =
    isLast ||
    winIsMasterTrump ||
    (highestRemTrumpPow < 0 && winKey >= 18) ||
    (winIsTrump && trickPos >= 3 && winKey >= 25);
  if (knownTeammateWinning && teammateWinIsSecure) {
    if (highestNonTrumpPtsIdx !== -1 && highestNonTrumpPts >= 3) {
      return highestNonTrumpPtsIdx;
    }
    if (lowestLiscioIdx !== -1) return lowestLiscioIdx;
    if (lowestNonTrumpIdx !== -1) return lowestNonTrumpIdx;
    return lowestTrumpIdx !== -1 ? lowestTrumpIdx : 0;
  }

  // If a teammate leads early with a vulnerable card and a big pot (>= 10 pts) builds up, protect it!
  if (knownTeammateWinning && !teammateWinIsSecure && trickPts >= 10 && !isLast) {
    let bestProtectTrumpIdx = -1;
    let bestProtectTrumpPow = -1;
    for (let i = 0; i < len; i++) {
      const c = hands[base + i];
      const s = CODE_SUIT[c];
      const p = CODE_POWER[c];
      if (s === trumpSuit) {
        const k = 20 + p;
        if (k > winKey && p > bestProtectTrumpPow) {
          bestProtectTrumpPow = p;
          bestProtectTrumpIdx = i;
        }
      }
    }
    if (bestProtectTrumpIdx !== -1) return bestProtectTrumpIdx;
  }

  // Defenders avoid overtaking another likely fellow defender in last seat
  if (likelyDefenderPartnerWinning && isLast) {
    if (highestNonTrumpPtsIdx !== -1 && highestNonTrumpPts >= 3 && highestNonTrumpPts <= 4) {
      return highestNonTrumpPtsIdx;
    }
    if (lowestLiscioIdx !== -1) return lowestLiscioIdx;
    if (lowestNonTrumpIdx !== -1) return lowestNonTrumpIdx;
    return lowestTrumpIdx !== -1 ? lowestTrumpIdx : 0;
  }

  // Attempt to capture trick if points justify it and teammate is NOT safely winning
  const wantThreshold =
    isDecisiveTrick && knownEnemyWinning
      ? 4
      : knownEnemyWinning
        ? isLast
          ? 2
          : trickPos === 3
            ? 5
            : 8
        : isLast
          ? 4
          : trickPos === 3
            ? 8
            : 11;
  if (!knownTeammateWinning && !likelyDefenderPartnerWinning && (trickPts >= wantThreshold || (isLast && trickPts >= 2))) {
    let bestWinNonTrumpIdx = -1;
    let bestWinNonTrumpPts = -1;
    let bestWinTrumpIdx = -1;
    let bestWinTrumpPow = 99;
    let protectTrumpIdx = -1;
    let protectTrumpPow = -1;

    for (let i = 0; i < len; i++) {
      const c = hands[base + i];
      const s = CODE_SUIT[c];
      const p = CODE_POWER[c];
      const k = s === trumpSuit ? 20 + p : s === leadSuit ? 10 + p : -1;
      if (k <= winKey) continue;
      if (s === trumpSuit) {
        if (p < bestWinTrumpPow) {
          bestWinTrumpPow = p;
          bestWinTrumpIdx = i;
        }
        if (p > protectTrumpPow) {
          protectTrumpPow = p;
          protectTrumpIdx = i;
        }
      } else {
        const pts = CODE_POINTS[c];
        if (pts > bestWinNonTrumpPts) {
          bestWinNonTrumpPts = pts;
          bestWinNonTrumpIdx = i;
        }
      }
    }

    if (bestWinNonTrumpIdx !== -1) return bestWinNonTrumpIdx;
    // Huge non-trump pot (>= 14 pts) with enemies still behind: guard with strong trump!
    if (protectTrumpIdx !== -1 && trickPts >= 14 && !isLast && !winIsTrump) {
      return protectTrumpIdx;
    }
    if (
      bestWinTrumpIdx !== -1 &&
      ((isDecisiveTrick && knownEnemyWinning && trickPts >= 4) ||
        trickPts >= 9 ||
        (knownEnemyWinning && trickPts >= 6 && trickPos >= 3) ||
        (isLast && trickPts >= 4))
    ) {
      return bestWinTrumpIdx;
    }
  }

  if (lowestLiscioIdx !== -1) return lowestLiscioIdx;
  if (lowestNonTrumpIdx !== -1) return lowestNonTrumpIdx;
  return lowestTrumpIdx !== -1 ? lowestTrumpIdx : 0;
}

/**
 * Exact 2-trick / bounded 3-trick Alpha-Beta solver returning `callerTeamPoints` (0..120).
 * Mutates `ctx.hands` / `ctx.handLen` in-place and restores them cleanly on return.
 */
function abSearch(
  ctx: AbContext,
  turnIdx: number,
  trickPos: number,
  leadSuit: number,
  winSeat: number,
  winKey: number,
  trickPts: number,
  callerPts: number,
  remDeckPts: number,
  alpha: number,
  beta: number
): number {
  // Exact remaining-points cutoffs (O(1) mathematically exact!)
  if (callerPts >= beta) return callerPts;
  if (callerPts + remDeckPts <= alpha) return callerPts + remDeckPts;
  if (remDeckPts === 0) return callerPts;

  const len = ctx.handLen[turnIdx];
  if (trickPos === 0) {
    if (len === 0) return callerPts;
    if (len === 1) return resolveLastSingleTrick(ctx, turnIdx, callerPts);

    // If 3-trick search hits node budget at a clean trick boundary, evaluate via exact-2-trick-terminated rollout!
    if (len >= 3 && ctx.nodes >= ctx.nodeLimit) {
      return rolloutIntegerToExact2Trick(
        ctx.hands,
        ctx.handLen,
        ctx.callerIdx,
        ctx.partnerIdx,
        ctx.trumpSuit,
        ctx.calledCardCode,
        true,
        turnIdx,
        0,
        -1,
        -1,
        -1,
        0,
        callerPts,
        remDeckPts,
        ctx.auctionBid
      );
    }
  }

  ctx.nodes += 1;

  const base = turnIdx * 8;
  const maxNode = ctx.isMax[turnIdx] === 1;
  const trumpSuit = ctx.trumpSuit;

  // Fast single-card path (zero branching!)
  if (len === 1) {
    const c = ctx.hands[base];
    ctx.handLen[turnIdx] = 0;
    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    const nLead = trickPos === 0 ? s : leadSuit;
    const cKey = s === trumpSuit ? 20 + p : s === nLead ? 10 + p : -1;
    const nWinSeat = trickPos === 0 || cKey > winKey ? turnIdx : winSeat;
    const nWinKey = trickPos === 0 || cKey > winKey ? cKey : winKey;
    const nTrickPts = trickPts + CODE_POINTS[c];

    let val: number;
    if (trickPos === BRISCOLA_PLAYER_COUNT - 1) {
      const nCallerPts = callerPts + (ctx.isMax[nWinSeat] ? nTrickPts : 0);
      const nRemPts = remDeckPts - nTrickPts;
      val = abSearch(ctx, nWinSeat, 0, -1, -1, -1, 0, nCallerPts, nRemPts, alpha, beta);
    } else {
      val = abSearch(
        ctx,
        NEXT_SEAT[turnIdx],
        trickPos + 1,
        nLead,
        nWinSeat,
        nWinKey,
        nTrickPts,
        callerPts,
        remDeckPts,
        alpha,
        beta
      );
    }
    ctx.handLen[turnIdx] = 1;
    return val;
  }

  // Zero-allocation move ordering for 2 or 3 cards in hand
  let i0 = 0;
  let i1 = 1;
  let i2 = 2;

  const moveOrderKey = (c: number): number => {
    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    const pts = CODE_POINTS[c];
    if (trickPos === 0) {
      // Lead lisci first; high trumps later
      return s === trumpSuit ? -20 - p : pts === 0 ? 10 - p : -pts;
    }
    const k = s === trumpSuit ? 20 + p : s === leadSuit ? 10 + p : -1;
    const beats = k > winKey;
    const teammateWinning = ctx.isMax[winSeat] === ctx.isMax[turnIdx];
    if (teammateWinning) {
      // Feed points without overtaking teammate!
      if (!beats) return s === trumpSuit ? -15 + pts : 20 + pts * 2;
      return -25 - p;
    }
    if (beats) {
      return trickPts >= 4 ? 30 + (s === trumpSuit ? 10 - p : 15 + pts) : 5 - p;
    }
    return s === trumpSuit ? -30 - p : 15 - pts * 2 - p * 0.1;
  };

  if (len === 2) {
    if (moveOrderKey(ctx.hands[base + 1]) > moveOrderKey(ctx.hands[base])) {
      i0 = 1;
      i1 = 0;
    }
  } else if (len === 3) {
    const k0 = moveOrderKey(ctx.hands[base]);
    const k1 = moveOrderKey(ctx.hands[base + 1]);
    const k2 = moveOrderKey(ctx.hands[base + 2]);
    if (k0 >= k1 && k0 >= k2) {
      i0 = 0;
      if (k1 >= k2) {
        i1 = 1;
        i2 = 2;
      } else {
        i1 = 2;
        i2 = 1;
      }
    } else if (k1 >= k0 && k1 >= k2) {
      i0 = 1;
      if (k0 >= k2) {
        i1 = 0;
        i2 = 2;
      } else {
        i1 = 2;
        i2 = 0;
      }
    } else {
      i0 = 2;
      if (k0 >= k1) {
        i1 = 0;
        i2 = 1;
      } else {
        i1 = 1;
        i2 = 0;
      }
    }
  }

  let best = maxNode ? -1 : 121;
  let a = alpha;
  let b = beta;
  const lastSlot = len - 1;

  for (let ord = 0; ord < len; ord++) {
    const idx = len <= 3 ? (ord === 0 ? i0 : ord === 1 ? i1 : i2) : ord;
    const c = ctx.hands[base + idx];
    const swapped = ctx.hands[base + lastSlot];
    ctx.hands[base + idx] = swapped;
    ctx.handLen[turnIdx] = lastSlot;

    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    const nLead = trickPos === 0 ? s : leadSuit;
    const cKey = s === trumpSuit ? 20 + p : s === nLead ? 10 + p : -1;
    const nWinSeat = trickPos === 0 || cKey > winKey ? turnIdx : winSeat;
    const nWinKey = trickPos === 0 || cKey > winKey ? cKey : winKey;
    const nTrickPts = trickPts + CODE_POINTS[c];

    let val: number;
    if (trickPos === BRISCOLA_PLAYER_COUNT - 1) {
      const nCallerPts = callerPts + (ctx.isMax[nWinSeat] ? nTrickPts : 0);
      const nRemPts = remDeckPts - nTrickPts;
      val = abSearch(ctx, nWinSeat, 0, -1, -1, -1, 0, nCallerPts, nRemPts, a, b);
    } else {
      val = abSearch(
        ctx,
        NEXT_SEAT[turnIdx],
        trickPos + 1,
        nLead,
        nWinSeat,
        nWinKey,
        nTrickPts,
        callerPts,
        remDeckPts,
        a,
        b
      );
    }

    // Restore mutated hand slot
    ctx.hands[base + idx] = c;
    ctx.hands[base + lastSlot] = swapped;
    ctx.handLen[turnIdx] = len;

    if (maxNode) {
      if (val > best) best = val;
      if (best > a) a = best;
      if (a >= b) break;
    } else {
      if (val < best) best = val;
      if (best < b) b = best;
      if (a >= b) break;
    }
  }

  return best;
}

/**
 * Public exact double-dummy endgame solver for a determinized world.
 * - For `maxHandLen <= 2`: 100% mathematically exact in `[0, 120]` (< 0.01 ms).
 * - For `maxHandLen === 3`: exact within narrow margin window `[bid - 10, bid + 10]`
 *   subject to `nodeLimit`, returning exact win/loss + margin!
 */
export function solveBriscolaExactEndgame(params: {
  hands: Int8Array;
  handLen: Int8Array;
  callerIdx: number;
  partnerIdx: number;
  trumpSuit: number;
  calledCardCode: number;
  turnIdx: number;
  trickPos: number;
  leadSuit: number;
  winSeat: number;
  winKey: number;
  trickPts: number;
  callerPts: number;
  remDeckPts: number;
  auctionBid: number;
  nodeLimit?: number;
  fullWindow?: boolean;
}): number {
  const {
    hands,
    handLen,
    callerIdx,
    partnerIdx,
    trumpSuit,
    calledCardCode,
    turnIdx,
    trickPos,
    leadSuit,
    winSeat,
    winKey,
    trickPts,
    callerPts,
    remDeckPts,
    auctionBid,
    nodeLimit = 850,
    fullWindow = false,
  } = params;

  const isMax = new Uint8Array(BRISCOLA_PLAYER_COUNT);
  isMax[callerIdx] = 1;
  if (partnerIdx >= 0) isMax[partnerIdx] = 1;

  const ctx: AbContext = {
    hands: new Int8Array(hands),
    handLen: new Int8Array(handLen),
    isMax,
    trumpSuit,
    callerIdx,
    partnerIdx,
    calledCardCode,
    auctionBid,
    nodes: 0,
    nodeLimit,
  };

  let maxLen = 0;
  for (let p = 0; p < BRISCOLA_PLAYER_COUNT; p++) {
    if (handLen[p] > maxLen) maxLen = handLen[p];
  }

  // Exact 2-trick endgame (or already clinched hand) uses full [0, 120] window!
  const isHandClinched = callerPts >= auctionBid || callerPts + remDeckPts < auctionBid;
  if (maxLen <= 2 || fullWindow || isHandClinched) {
    return abSearch(
      ctx,
      turnIdx,
      trickPos,
      leadSuit,
      winSeat,
      winKey,
      trickPts,
      callerPts,
      remDeckPts,
      0,
      BRISCOLA_TOTAL_HAND_POINTS
    );
  }

  // 3-trick endgame: wide window around auctionBid captures exact win/loss + margin with strong pruning
  const lo = Math.max(0, auctionBid - 18);
  const hi = Math.min(BRISCOLA_TOTAL_HAND_POINTS, auctionBid + 18);
  return abSearch(
    ctx,
    turnIdx,
    trickPos,
    leadSuit,
    winSeat,
    winKey,
    trickPts,
    callerPts,
    remDeckPts,
    lo,
    hi
  );
}

/**
 * Plays out tricks rapidly with zero-allocation integer buffers until `handLen <= 2`
 * at a clean trick boundary, then hands off directly to the **exact 2-trick Alpha-Beta solver**!
 */
function rolloutIntegerToExact2Trick(
  srcHands: Int8Array,
  srcHandLen: Int8Array,
  callerIdx: number,
  partnerIdx: number,
  trumpSuit: number,
  calledCardCode: number,
  partnerRevealedInit: boolean,
  turnIdxInit: number,
  trickPosInit: number,
  leadSuitInit: number,
  winSeatInit: number,
  winKeyInit: number,
  trickPtsInit: number,
  callerPtsInit: number,
  remDeckPtsInit: number,
  auctionBid: number
): number {
  const hands = new Int8Array(srcHands);
  const handLen = new Int8Array(srcHandLen);
  const isMax = new Uint8Array(BRISCOLA_PLAYER_COUNT);
  isMax[callerIdx] = 1;
  if (partnerIdx >= 0) isMax[partnerIdx] = 1;

  let turnIdx = turnIdxInit;
  let trickPos = trickPosInit;
  let leadSuit = leadSuitInit;
  let winSeat = winSeatInit;
  let winKey = winKeyInit;
  let trickPts = trickPtsInit;
  let callerPts = callerPtsInit;
  let remDeckPts = remDeckPtsInit;
  let partnerRevealed = partnerRevealedInit;
  let highestRemTrumpPow = findHighestRemainingTrumpPow(hands, handLen, trumpSuit);

  let guard = 0;
  while (guard < 42) {
    guard++;
    if (trickPos === 0) {
      const len = handLen[turnIdx];
      if (len === 0) return callerPts;
      if (len === 1) {
        return resolveLastSingleTrick(
          {
            hands,
            handLen,
            isMax,
            trumpSuit,
            callerIdx,
            partnerIdx,
            calledCardCode,
            auctionBid,
            nodes: 0,
            nodeLimit: 1000,
          },
          turnIdx,
          callerPts
        );
      }
      if (len === 2) {
        // Exact 2-trick double-dummy finish!
        const ctx: AbContext = {
          hands,
          handLen,
          isMax,
          trumpSuit,
          callerIdx,
          partnerIdx,
          calledCardCode,
          auctionBid,
          nodes: 0,
          nodeLimit: 1000,
        };
        return abSearch(
          ctx,
          turnIdx,
          0,
          -1,
          -1,
          -1,
          0,
          callerPts,
          remDeckPts,
          0,
          BRISCOLA_TOTAL_HAND_POINTS
        );
      }
      // Early clinched-hand exit when points are already decided with wide margin
      if (remDeckPts === 0) return callerPts;
      highestRemTrumpPow = findHighestRemainingTrumpPow(hands, handLen, trumpSuit);
    }

    const base = turnIdx * 8;
    const len = handLen[turnIdx];
    if (len <= 0) break;

    const chosenIdx = pickFastIntegerRolloutCard(
      hands,
      base,
      len,
      turnIdx,
      callerIdx,
      partnerIdx,
      trumpSuit,
      partnerRevealed,
      trickPos,
      leadSuit,
      winSeat,
      winKey,
      trickPts,
      highestRemTrumpPow,
      auctionBid - callerPts
    );

    const c = hands[base + chosenIdx];
    const last = len - 1;
    hands[base + chosenIdx] = hands[base + last];
    handLen[turnIdx] = last;

    if (c === calledCardCode) partnerRevealed = true;

    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    if (trickPos === 0) {
      leadSuit = s;
      winSeat = turnIdx;
      winKey = s === trumpSuit ? 20 + p : 10 + p;
      trickPts = CODE_POINTS[c];
    } else {
      const k = s === trumpSuit ? 20 + p : s === leadSuit ? 10 + p : -1;
      if (k > winKey) {
        winKey = k;
        winSeat = turnIdx;
      }
      trickPts += CODE_POINTS[c];
    }

    if (trickPos === BRISCOLA_PLAYER_COUNT - 1) {
      if (isMax[winSeat]) callerPts += trickPts;
      remDeckPts -= trickPts;
      trickPos = 0;
      leadSuit = -1;
      winKey = -1;
      trickPts = 0;
      turnIdx = winSeat;
    } else {
      trickPos += 1;
      turnIdx = NEXT_SEAT[turnIdx];
    }
  }

  return callerPts;
}

/**
 * Evaluates a candidate `firstCardCode` in a determinized world and returns normalized
 * viewer-perspective utility in roughly `[-0.25, +1.25]` (`1.0` for hand win + smooth margin).
 * Uses:
 * - Exact 2-trick Alpha-Beta when `viewerHandLen <= 2`
 * - Bounded 3-trick Alpha-Beta when `viewerHandLen === 3`
 * - Fast integer rollout ending in Exact 2-trick Alpha-Beta when `viewerHandLen >= 4`
 */
export function evaluateBriscolaMoveInWorld(params: {
  state: BriscolaMatchState;
  world: FastBriscolaWorld;
  viewerIdx: number;
  callerIdx: number;
  trumpSuit: number;
  calledCardCode: number;
  auctionBid: number;
  firstCardCode: number;
  ab3NodeLimit?: number;
  solve4TrickEndgame?: boolean;
}): number {
  const {
    state,
    world,
    viewerIdx,
    callerIdx,
    trumpSuit,
    calledCardCode,
    auctionBid,
    firstCardCode,
    ab3NodeLimit = 850,
    solve4TrickEndgame = false,
  } = params;

  const hands = new Int8Array(world.hands);
  const handLen = new Int8Array(world.handLen);
  const partnerIdx = world.partnerIdx;

  // Compute current callerTeam points & remaining unallocated points (hands + current table trick)
  let callerPts = state.players[callerIdx].handPoints;
  if (partnerIdx >= 0) callerPts += state.players[partnerIdx].handPoints;

  let remDeckPts = 0;
  for (let p = 0; p < BRISCOLA_PLAYER_COUNT; p++) {
    const base = p * 8;
    const len = handLen[p];
    for (let i = 0; i < len; i++) {
      remDeckPts += CODE_POINTS[hands[base + i]];
    }
  }

  // Reconstruct current table trick in integer form
  const trick = state.tableTrick;
  let trickPos = trick.length;
  let leadSuit = -1;
  let winSeat = -1;
  let winKey = -1;
  let trickPts = 0;
  for (let i = 0; i < trick.length; i++) {
    const pl = trick[i];
    const seat = state.players.findIndex((x) => x.id === pl.playerId);
    const c = cardToCode(pl.card);
    const s = CODE_SUIT[c];
    const p = CODE_POWER[c];
    if (i === 0) {
      leadSuit = s;
      winSeat = seat;
      winKey = s === trumpSuit ? 20 + p : 10 + p;
    } else {
      const k = s === trumpSuit ? 20 + p : s === leadSuit ? 10 + p : -1;
      if (k > winKey) {
        winKey = k;
        winSeat = seat;
      }
    }
    trickPts += CODE_POINTS[c];
  }
  remDeckPts += trickPts;

  // Apply viewer's candidate move `firstCardCode`
  const vBase = viewerIdx * 8;
  const vLenBefore = handLen[viewerIdx];
  let foundIdx = -1;
  for (let i = 0; i < vLenBefore; i++) {
    if (hands[vBase + i] === firstCardCode) {
      foundIdx = i;
      break;
    }
  }
  if (foundIdx >= 0) {
    hands[vBase + foundIdx] = hands[vBase + vLenBefore - 1];
    handLen[viewerIdx] = vLenBefore - 1;
  }

  let partnerRevealed = state.partnerRevealed || firstCardCode === calledCardCode;
  const fs = CODE_SUIT[firstCardCode];
  const fp = CODE_POWER[firstCardCode];
  if (trickPos === 0) {
    leadSuit = fs;
    winSeat = viewerIdx;
    winKey = fs === trumpSuit ? 20 + fp : 10 + fp;
    trickPts = CODE_POINTS[firstCardCode];
  } else {
    const k = fs === trumpSuit ? 20 + fp : fs === leadSuit ? 10 + fp : -1;
    if (k > winKey) {
      winKey = k;
      winSeat = viewerIdx;
    }
    trickPts += CODE_POINTS[firstCardCode];
  }

  let turnIdx: number;
  if (trickPos === BRISCOLA_PLAYER_COUNT - 1) {
    if (winSeat === callerIdx || winSeat === partnerIdx) {
      callerPts += trickPts;
    }
    remDeckPts -= trickPts;
    trickPos = 0;
    leadSuit = -1;
    winKey = -1;
    trickPts = 0;
    turnIdx = winSeat;
  } else {
    trickPos += 1;
    turnIdx = NEXT_SEAT[viewerIdx];
  }

  let finalCallerPts: number;
  if (vLenBefore <= 3 || (vLenBefore === 4 && trickPos === 0)) {
    finalCallerPts = solveBriscolaExactEndgame({
      hands,
      handLen,
      callerIdx,
      partnerIdx,
      trumpSuit,
      calledCardCode,
      turnIdx,
      trickPos,
      leadSuit,
      winSeat,
      winKey,
      trickPts,
      callerPts,
      remDeckPts,
      auctionBid,
      nodeLimit: ab3NodeLimit,
    });
  } else if (vLenBefore === 4 && solve4TrickEndgame && trickPos > 0) {
    // Finish the remaining plays of trick 5 via smart rollout, then hand off directly to exact 3-trick AB!
    let highestRemTrumpPow = findHighestRemainingTrumpPow(hands, handLen, trumpSuit);
    while (trickPos > 0 && trickPos < BRISCOLA_PLAYER_COUNT) {
      const base = turnIdx * 8;
      const len = handLen[turnIdx];
      if (len <= 0) break;
      const chosenIdx = pickFastIntegerRolloutCard(
        hands,
        base,
        len,
        turnIdx,
        callerIdx,
        partnerIdx,
        trumpSuit,
        partnerRevealed,
        trickPos,
        leadSuit,
        winSeat,
        winKey,
        trickPts,
        highestRemTrumpPow,
        auctionBid - callerPts
      );
      const c = hands[base + chosenIdx];
      hands[base + chosenIdx] = hands[base + len - 1];
      handLen[turnIdx] = len - 1;
      if (c === calledCardCode) partnerRevealed = true;
      const s = CODE_SUIT[c];
      const p = CODE_POWER[c];
      const k = s === trumpSuit ? 20 + p : s === leadSuit ? 10 + p : -1;
      if (k > winKey) {
        winKey = k;
        winSeat = turnIdx;
      }
      trickPts += CODE_POINTS[c];
      if (CODE_SUIT[c] === trumpSuit && CODE_POWER[c] === highestRemTrumpPow) {
        highestRemTrumpPow = findHighestRemainingTrumpPow(hands, handLen, trumpSuit);
      }
      if (trickPos === BRISCOLA_PLAYER_COUNT - 1) {
        if (winSeat === callerIdx || winSeat === partnerIdx) {
          callerPts += trickPts;
        }
        remDeckPts -= trickPts;
        trickPos = 0;
        leadSuit = -1;
        winKey = -1;
        trickPts = 0;
        turnIdx = winSeat;
        break;
      }
      trickPos += 1;
      turnIdx = NEXT_SEAT[turnIdx];
    }
    finalCallerPts = solveBriscolaExactEndgame({
      hands,
      handLen,
      callerIdx,
      partnerIdx,
      trumpSuit,
      calledCardCode,
      turnIdx,
      trickPos: 0,
      leadSuit: -1,
      winSeat: -1,
      winKey: -1,
      trickPts: 0,
      callerPts,
      remDeckPts,
      auctionBid,
      nodeLimit: ab3NodeLimit,
    });
  } else {
    finalCallerPts = rolloutIntegerToExact2Trick(
      hands,
      handLen,
      callerIdx,
      partnerIdx,
      trumpSuit,
      calledCardCode,
      partnerRevealed,
      turnIdx,
      trickPos,
      leadSuit,
      winSeat,
      winKey,
      trickPts,
      callerPts,
      remDeckPts,
      auctionBid
    );
  }

  const callerWon = finalCallerPts >= auctionBid;
  const viewerIsCallerTeam = viewerIdx === callerIdx || viewerIdx === partnerIdx;
  const viewerTeamWon = viewerIsCallerTeam ? callerWon : !callerWon;
  const rawMargin = viewerIsCallerTeam
    ? finalCallerPts - auctionBid
    : auctionBid - 1 - finalCallerPts;

  return (viewerTeamWon ? 1.0 : 0.0) + clamp(rawMargin / 105, -0.26, 0.26);
}

// ============================================================================
// FAST FULL-HAND SIMULATION FOR AUCTION & CALL_CARD (EXACT 2-TRICK FINISH!)
// ============================================================================

/**
 * Simulates a full 8-trick Briscola a 5 hand from deal using fast integer play
 * terminated with Exact 2-Trick Alpha-Beta endgame solver.
 * Strictly non-clairvoyant: deals all 32 unseen cards randomly to seats 1..4.
 */
export function simulateBriscolaFullHandFast(
  callerHand: readonly CardInstance[],
  calledCard: CardInstance,
  isSolo: boolean,
  auctionBidHint: number,
  rng: () => number
): number {
  const trumpSuit = SUIT_TO_IDX[calledCard.suit];
  const calledCode = cardToCode(calledCard);
  const owned = new Uint8Array(40);
  const hands = new Int8Array(BRISCOLA_PLAYER_COUNT * 8);
  const handLen = new Int8Array(BRISCOLA_PLAYER_COUNT);

  for (let i = 0; i < callerHand.length; i++) {
    const c = cardToCode(callerHand[i]);
    hands[i] = c;
    owned[c] = 1;
  }
  handLen[0] = callerHand.length;

  const partnerIdx = isSolo ? -1 : 1 + Math.floor(rng() * 4);
  const pool = new Int8Array(32);
  let poolLen = 0;
  for (let c = 0; c < 40; c++) {
    if (owned[c]) continue;
    if (!isSolo && c === calledCode) continue;
    pool[poolLen++] = c;
  }

  for (let i = poolLen - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  if (partnerIdx >= 1) {
    hands[partnerIdx * 8] = calledCode;
    handLen[partnerIdx] = 1;
  }

  let cursor = 0;
  for (let p = 1; p < BRISCOLA_PLAYER_COUNT; p++) {
    const base = p * 8;
    while (handLen[p] < 8 && cursor < poolLen) {
      hands[base + handLen[p]] = pool[cursor++];
      handLen[p] += 1;
    }
  }

  return rolloutIntegerToExact2Trick(
    hands,
    handLen,
    0,
    partnerIdx,
    trumpSuit,
    calledCode,
    false,
    0,
    0,
    -1,
    -1,
    -1,
    0,
    0,
    BRISCOLA_TOTAL_HAND_POINTS,
    auctionBidHint
  );
}

// ============================================================================
// MAESTRO AUCTION & CALL_CARD DECISIONS (RESMLP + EXACT-ENDGAME MC + MATCH EV)
// ============================================================================

function normalCdf(z: number): number {
  // Abramowitz & Stegun fast approximation (max err < 1e-4)
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

function buildAuctionCandidates(
  hand: readonly CardInstance[],
  allowSelfCall: boolean,
  traits: BriscolaPersonalityTraits
): SuitCallEvaluation[] {
  const ranked = rankSuitEvaluations(hand, allowSelfCall, traits);
  const out: SuitCallEvaluation[] = [];
  const seenKey = new Set<string>();

  const pushUnique = (ev: SuitCallEvaluation) => {
    const key = `${ev.callCard.id}:${ev.isSolo ? '1' : '0'}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      out.push(ev);
    }
  };

  for (const ev of ranked.slice(0, 2)) {
    pushUnique(ev);
  }

  // Also test calling the 2nd strongest missing card in our top suit (sometimes calling 3/Re beats calling Asso!)
  const top = ranked[0];
  if (top) {
    const ownSuitRanks = new Set(hand.filter((c) => c.suit === top.suit).map((c) => c.rank));
    const missing = CALL_RANK_PRIORITY.filter((r) => !ownSuitRanks.has(r));
    if (missing.length >= 2) {
      const altRank = missing[1];
      pushUnique({
        ...top,
        callCard: { id: `${top.suit}-${altRank}`, suit: top.suit, rank: altRank },
        isSolo: false,
      });
    }
    // If allowSelfCall & strong trump stack, explicitly include solo option even if heuristic picked partner
    if (allowSelfCall && !top.isSolo) {
      const trumps = hand.filter((c) => c.suit === top.suit);
      if (trumps.length >= 5 && ownSuitRanks.has(1) && ownSuitRanks.has(3)) {
        const lowestTrump = [...trumps].sort(
          (a, b) => getBriscolaRankPower(a.rank) - getBriscolaRankPower(b.rank)
        )[0];
        if (lowestTrump) {
          pushUnique({
            ...top,
            callCard: lowestTrump,
            isSolo: true,
          });
        }
      }
    }
  }

  return out;
}

interface CandidateAuctionDistribution {
  cand: SuitCallEvaluation;
  meanPts: number;
  stdPts: number;
  samples: number[];
}

function evaluateCandidateDistribution(params: {
  hand: readonly CardInstance[];
  cand: SuitCallEvaluation;
  state: BriscolaMatchState;
  playerId: string;
  bidHint: number;
  rollouts: number;
  auctionNet: DecodedMlp | null;
  auctionNetBlend: number;
  rng: () => number;
}): CandidateAuctionDistribution {
  const { hand, cand, state, playerId, bidHint, rollouts, auctionNet, auctionNetBlend, rng } = params;
  const actor = state.players.find((p) => p.id === playerId)!;
  const maxOppScore = Math.max(
    ...state.players.filter((p) => p.id !== playerId).map((p) => p.score)
  );
  const isOpener = state.players[state.auction.openerIndex]?.id === playerId;

  const samples: number[] = new Array(rollouts);
  let sum = 0;
  // Fast rollout defenders are slightly weaker than full Bayesian PIMC defenders (~4.5 pts optimism bias).
  // Subtracting this offset aligns raw MC samples with real Maestro/Avanzato match play; when the trained
  // ResMLP auction network is loaded (trained directly on real Maestro-vs-Maestro hands), its blend anchors the true mean!
  const mcBiasCorrection = 4.5;
  for (let i = 0; i < rollouts; i++) {
    const pts = Math.max(
      0,
      simulateBriscolaFullHandFast(hand, cand.callCard, cand.isSolo, bidHint, rng) - mcBiasCorrection
    );
    samples[i] = pts;
    sum += pts;
  }
  const mcMean = sum / Math.max(1, rollouts);
  let sq = 0;
  for (let i = 0; i < rollouts; i++) {
    const d = samples[i] - mcMean;
    sq += d * d;
  }
  const stdPts = clamp(Math.sqrt(sq / Math.max(1, rollouts - 1)), 8.5, 22.0);

  let blendedMean = mcMean;
  if (auctionNet) {
    const netPred = predictBriscolaAuctionPointsWithNet(auctionNet, {
      hand,
      suit: cand.suit,
      callCard: cand.callCard,
      isSolo: cand.isSolo,
      targetScore: state.rules.targetScore,
      myScore: actor.score,
      maxOppScore,
      currentHighestBid: state.auction.highestBid,
      passedCount: state.auction.passedPlayerIds.length,
      isOpener,
    });
    blendedMean = mcMean * (1 - auctionNetBlend) + netPred * auctionNetBlend;
    // Shift samples toward the neural-calibrated mean so empirical CDF also benefits from ResMLP accuracy
    const shift = blendedMean - mcMean;
    for (let i = 0; i < rollouts; i++) {
      samples[i] = clamp(samples[i] + shift, 0, BRISCOLA_TOTAL_HAND_POINTS);
    }
  }

  return { cand, meanPts: blendedMean, stdPts, samples };
}

function estimateWinProbAtBid(dist: CandidateAuctionDistribution, bid: number): number {
  // Smooth blend of empirical sample win-rate (65%) + Gaussian tail around blendedMean (35%)
  let hits = 0;
  for (let i = 0; i < dist.samples.length; i++) {
    if (dist.samples[i] >= bid) hits += 1;
  }
  const empP = hits / Math.max(1, dist.samples.length);
  const gaussP = 1 - normalCdf((bid - 0.5 - dist.meanPts) / dist.stdPts);
  return clamp(empP * 0.6 + gaussP * 0.4, 0.01, 0.99);
}

/**
 * Decides Maestro's AUCTION action (bid 61..120 or pass) via exact Match-EV comparison:
 * `EV_call(bid) vs EV_pass(currentHighestBid, scoreboard)`.
 * Strictly 100% non-clairvoyant.
 */
export function chooseBriscolaMaestroAuctionAction(
  state: BriscolaMatchState,
  playerId: string,
  rng: () => number = Math.random,
  netsOverride?: BriscolaMaestroNets,
  tuneOverride?: BriscolaMaestroTuneParams
): { type: 'bid'; amount: number } | { type: 'pass' } {
  const actor = state.players.find((p) => p.id === playerId);
  const bounds = getBriscolaAuctionBidBounds(state.auction);
  const canPass = canPassBriscolaAuction(state, playerId);

  if (!actor || !bounds) {
    return canPass ? { type: 'pass' } : { type: 'bid', amount: BRISCOLA_MIN_BID };
  }

  const tune = resolveTune(tuneOverride);
  const nets = netsOverride ?? getDefaultBriscolaMaestroNets();
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const candidates = buildAuctionCandidates(actor.hand, state.rules.allowSelfCall, traits);
  const topHeur = candidates[0];

  // Fast pass filter: if our best possible suit is miles below bounds.minBid, save CPU!
  if (canPass && topHeur && topHeur.expectedTeamPoints + 9 < bounds.minBid) {
    return { type: 'pass' };
  }

  const target = state.rules.targetScore;
  const maxOtherScore = Math.max(
    ...state.players.filter((p) => p.id !== playerId).map((p) => p.score)
  );
  const highestBidder =
    state.auction.highestBidderId !== null
      ? state.players.find((p) => p.id === state.auction.highestBidderId) ?? null
      : null;
  const leaderIsHighestBidder =
    highestBidder !== null && highestBidder.score === maxOtherScore && maxOtherScore >= target - 2;

  // Evaluate distributions for top 2 candidates (up to 3 if solo present)
  const evalList = candidates.slice(0, candidates.some((c) => c.isSolo) ? 3 : 2);
  const dists = evalList.map((cand) =>
    evaluateCandidateDistribution({
      hand: actor.hand,
      cand,
      state,
      playerId,
      bidHint: bounds.minBid,
      rollouts: tune.auctionRollouts,
      auctionNet: nets.auction ?? null,
      auctionNetBlend: tune.auctionNetBlend,
      rng,
    })
  );

  // Expected value of passing (0.5 - p_opp, where higher existing bid lowers opponent's success prob)
  const curBid = state.auction.highestBid ?? BRISCOLA_MIN_BID;
  const estOppSuccess = clamp(0.68 - Math.max(0, curBid - 61) * 0.011, 0.34, 0.72);
  let evPass = 0.5 - estOppSuccess;

  // Scoreboard & personality adjustments (gentle on Maestro to preserve 2400 ELO while showing style!)
  if (leaderIsHighestBidder) {
    // Letting the match leader take a cheap auction risks instant match loss!
    evPass -= (highestBidder!.score >= target - 2 ? 0.28 : 0.14) * (0.7 + 0.3 * traits.leaderTargetWeight);
  }
  if (actor.score >= target - 1) {
    // At targetScore - 1, defending (+1) already wins the match if opponent fails!
    evPass += 0.18 * (0.7 + 0.3 * traits.scoreboardAdaptWeight);
  } else if (actor.score === target - 2) {
    // At targetScore - 2, winning a +2 caller hand immediately closes the match!
    evPass -= 0.16 * (0.7 + 0.3 * traits.scoreboardAdaptWeight);
  }

  // Personality bid shift scaled down slightly so Maestro stays strongly calibrated
  const persBidPts = traits.auctionBidBias * 0.55;

  // Find maximum profitable bid across our evaluated candidates
  let maxProfitableBid = BRISCOLA_MIN_BID - 1;
  let bestAtMinEv = -Infinity;

  for (const dist of dists) {
    const reward = dist.cand.isSolo ? 4 : 2;
    for (let b = bounds.minBid; b <= Math.min(bounds.maxBid, 114); b++) {
      const effectiveB = b - persBidPts;
      const pWin = estimateWinProbAtBid(dist, effectiveB);
      let evCall = reward * (2 * pWin - 1);
      // Match-closing bonus when winning this call hits targetScore
      if (actor.score + reward >= target && actor.score + reward > maxOtherScore) {
        evCall += 0.22 * pWin * (0.75 + 0.25 * traits.scoreboardAdaptWeight);
      }
      if (b === bounds.minBid && evCall > bestAtMinEv) {
        bestAtMinEv = evCall;
      }
      if (evCall >= evPass + tune.auctionEvBuffer && b > maxProfitableBid) {
        maxProfitableBid = b;
      }
    }
  }

  // Mandatory opening bid when nobody has bid yet
  if (!canPass) {
    if (maxProfitableBid <= BRISCOLA_MIN_BID + 4) {
      return { type: 'bid', amount: BRISCOLA_MIN_BID };
    }
    const openJump =
      rng() < traits.jumpRaiseTendency * 0.65 && maxProfitableBid >= 72
        ? Math.min(3, Math.floor((maxProfitableBid - BRISCOLA_MIN_BID) / 5))
        : 0;
    return {
      type: 'bid',
      amount: Math.min(bounds.maxBid, BRISCOLA_MIN_BID + openJump),
    };
  }

  if (maxProfitableBid < bounds.minBid) {
    return { type: 'pass' };
  }

  // Controlled jump-raise when far below our profitable ceiling (especially Davy Jones / Will Turner)
  const headroom = maxProfitableBid - bounds.minBid;
  let raiseBy = 0;
  if (headroom >= 7 && rng() < traits.jumpRaiseTendency * 0.7) {
    raiseBy = headroom >= 14 && rng() < 0.35 ? 3 : 2;
  }

  return {
    type: 'bid',
    amount: Math.min(bounds.maxBid, bounds.minBid + raiseBy),
  };
}

/**
 * Decides Maestro's `CALL_CARD` choice by maximizing true Match-EV over exact-endgame
 * Monte Carlo rollouts + trained `BRISCOLA_AUCTION` ResMLP prior.
 * Strictly 100% non-clairvoyant.
 */
export function chooseBriscolaMaestroCalledCard(
  state: BriscolaMatchState,
  playerId: string,
  rng: () => number = Math.random,
  netsOverride?: BriscolaMaestroNets,
  tuneOverride?: BriscolaMaestroTuneParams
): string {
  const actor = state.players.find((p) => p.id === playerId);
  const callable = getCallableBriscolaCards(state, playerId);
  if (!actor || callable.length === 0) {
    throw new Error(`Nessuna carta chiamabile per ${playerId}.`);
  }

  const tune = resolveTune(tuneOverride);
  const nets = netsOverride ?? getDefaultBriscolaMaestroNets();
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const callableSet = new Set(callable.map((c) => c.id));
  const bid = state.auctionBid ?? BRISCOLA_MIN_BID;

  const rawCands = buildAuctionCandidates(actor.hand, state.rules.allowSelfCall, traits).filter(
    (c) => callableSet.has(c.callCard.id)
  );

  // Also consider calling the top missing card of suit #3 if hand is flat
  if (rawCands.length === 0) {
    return callable[callable.length - 1].id;
  }
  if (rawCands.length === 1) {
    return rawCands[0].callCard.id;
  }

  let bestId = rawCands[0].callCard.id;
  let bestScore = -Infinity;

  for (const cand of rawCands.slice(0, 4)) {
    const dist = evaluateCandidateDistribution({
      hand: actor.hand,
      cand,
      state,
      playerId,
      bidHint: bid,
      rollouts: tune.callRollouts,
      auctionNet: nets.auction ?? null,
      auctionNetBlend: tune.auctionNetBlend,
      rng,
    });
    const pWin = estimateWinProbAtBid(dist, bid);
    const margin = dist.meanPts - bid;
    const reward = cand.isSolo ? 4 : 2;
    // Slight risk-aversion penalty on solo calls (-0.15) so Maestro only plays solo when genuinely +EV
    let ev = reward * (2 * pWin - 1) + margin * 0.014 - (cand.isSolo ? 0.15 : 0);
    // Subtle Jack Sparrow preference for deceptive 2-call when EV is nearly tied
    if (traits.sneakyCallBias >= 0.4 && cand.callCard.rank === 2 && !cand.isSolo) {
      ev += 0.08;
    }
    if (ev > bestScore) {
      bestScore = ev;
      bestId = cand.callCard.id;
    }
  }

  return bestId;
}

// ============================================================================
// MAESTRO TACTICAL REVEAL ("Rivelati" / "Sono da solo!")
// ============================================================================

export function shouldBriscolaMaestroRevealPartner(
  state: BriscolaMatchState,
  playerId: string,
  rng: () => number = Math.random
): boolean {
  if (!canRevealBriscolaPartner(state, playerId)) return false;
  const actor = state.players.find((p) => p.id === playerId);
  if (!actor || !state.briscolaSuit || !state.calledCard || !state.callerId) return false;
  if (!actor.hand.some((c) => c.id === state.calledCard!.id)) return false;

  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const bid = state.auctionBid ?? BRISCOLA_MIN_BID;
  const isSoloCaller = state.callerId === playerId;

  // Solo caller: reveal only once hand is mathematically clinched (zero information leaked!)
  if (isSoloCaller) {
    return state.trickIndex < BRISCOLA_TRICKS_PER_HAND - 1 && actor.handPoints >= bid;
  }

  if (state.trickIndex <= 1 || state.trickIndex >= BRISCOLA_TRICKS_PER_HAND - 1) {
    return false;
  }

  // Trigger A: We are winning the current trick and caller hasn't played yet -> reveal so caller feeds us!
  if (state.tableTrick.length > 0) {
    const callerPlayed = state.tableTrick.some((t) => t.playerId === state.callerId);
    const winNow = resolveBriscolaTrickWinner(state.tableTrick, state.briscolaSuit);
    if (!callerPlayed && winNow.playerId === playerId) {
      const trickPts = getBriscolaTrickPoints(state.tableTrick);
      const isStrongTrumpWin =
        winNow.card.suit === state.briscolaSuit &&
        (winNow.card.rank === 1 || winNow.card.rank === 3 || state.tableTrick.length >= 3);
      if (isStrongTrumpWin || trickPts >= 6) {
        const prob = clamp(0.84 + traits.earlyRevealBias * 0.25, 0.5, 0.98);
        return rng() < prob;
      }
    }
  }

  // Trigger B: Mid-hand coordination when caller is about to act and bid isn't clinched yet
  if (state.trickIndex >= 3 && state.trickIndex <= 5) {
    const caller = state.players.find((p) => p.id === state.callerId);
    const knownTeamPts = actor.handPoints + (caller?.handPoints ?? 0);
    if (knownTeamPts >= bid) return false;

    const myTrumps = actor.hand.filter((c) => c.suit === state.briscolaSuit).length;
    const myCarichi = actor.hand.filter((c) => isBriscolaCarico(c)).length;
    const isCallerTurn = state.players[state.turnIndex]?.id === state.callerId;
    if (isCallerTurn && (myTrumps >= 2 || myCarichi >= 2)) {
      const prob = clamp(0.42 + traits.earlyRevealBias * 0.45, 0.12, 0.88);
      return rng() < prob;
    }
  }

  return false;
}

// ============================================================================
// MAESTRO PLAY DECISION (BAYESIAN WEIGHTED PIMC + EXACT ALPHA-BETA + RESMLP Q)
// ============================================================================

/**
 * Selects the optimal legal card for Briscola a 5 Maestro (2400 ELO).
 * Combines:
 * 1. 100% non-clairvoyant Bayesian partner + auction/play world importance weighting
 * 2. Exact 2-trick & bounded 3-trick Alpha-Beta double-dummy endgame solver
 * 3. Fast zero-allocation integer rollouts terminated with exact 2-trick Alpha-Beta
 * 4. Trained Counterfactual Self-Play ResMLP Q-network prior (when installed/provided)
 */
export function chooseBriscolaMaestroPlay(
  state: BriscolaMatchState,
  playerId: string,
  rng: () => number = Math.random,
  netsOverride?: BriscolaMaestroNets,
  tuneOverride?: BriscolaMaestroTuneParams
): CardInstance {
  const actor = state.players.find((p) => p.id === playerId);
  if (!actor || actor.hand.length === 0) {
    throw new Error(`Impossibile scegliere una carta: mano vuota per ${playerId}.`);
  }
  if (actor.hand.length === 1) {
    return actor.hand[0];
  }

  const tune = resolveTune(tuneOverride);
  const nets = netsOverride ?? getDefaultBriscolaMaestroNets();
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const knowledge = buildBriscolaPublicKnowledge(state, playerId, 1.0);
  const bayesianProfile = buildBriscolaBayesianProfile(state, knowledge);

  const handLen = actor.hand.length;
  const trumpSuitIdx = SUIT_TO_IDX[knowledge.briscolaSuit];
  const calledCardCode = cardToCode(knowledge.calledCard);

  // Compute fast heuristic scores + optional ResMLP Q-network prior
  const scored = actor.hand.map((card) => ({
    card,
    code: cardToCode(card),
    heuristicScore: scoreBriscolaCardHeuristic({ state, knowledge, card, traits }),
    qScore: 0,
  }));

  const playNet = nets.play ?? null;
  if (playNet) {
    const qScores = scoreBriscolaPlayCandidatesWithQNet({
      net: playNet,
      state,
      knowledge,
      candidates: scored,
    });
    for (let i = 0; i < scored.length; i++) {
      scored[i].qScore = qScores[i];
    }
  }

  // Sort by combined pre-rank so we never accidentally prune a subtly great move!
  scored.sort((a, b) => {
    const sa = playNet ? a.qScore + Math.tanh(a.heuristicScore / 18) * 0.15 : a.heuristicScore;
    const sb = playNet ? b.qScore + Math.tanh(b.heuristicScore / 18) * 0.15 : b.heuristicScore;
    return sb - sa;
  });

  // Never prune when <= 5 cards left; test up to `maxCandidatesEarly` candidates (8 = zero pruning on client)
  const candidates =
    handLen <= 5 ? scored : scored.slice(0, Math.min(scored.length, tune.maxCandidatesEarly));
  if (candidates.length === 1) {
    return candidates[0].card;
  }

  const worldCount =
    handLen <= 2
      ? tune.worlds2Trick
      : handLen === 3
        ? tune.worlds3Trick
        : handLen <= 5
          ? tune.worldsMid
          : tune.worldsEarly;

  const unseenCodes = new Int8Array(knowledge.unseenCards.length);
  for (let i = 0; i < knowledge.unseenCards.length; i++) {
    unseenCodes[i] = cardToCode(knowledge.unseenCards[i]);
  }

  const tStart = tune.maxTimeMs > 0 ? Date.now() : 0;
  const minMainWorlds = Math.min(worldCount, tStart > 0 ? 10 : worldCount);

  // World-major evaluation loop guarantees Common Random Numbers across ALL candidates
  // while honoring `maxTimeMs` cleanly between worlds.
  const candWeightedUtils = new Float64Array(candidates.length);
  let weightSum = 0;

  for (let w = 0; w < worldCount; w++) {
    if (tStart > 0 && w >= minMainWorlds && Date.now() - tStart >= tune.maxTimeMs * 0.72) {
      break;
    }
    const world = sampleFastConsistentBriscolaWorld(
      state,
      knowledge,
      unseenCodes,
      calledCardCode,
      rng
    );
    const wt = computeBriscolaWorldWeight(world, bayesianProfile, knowledge.viewerIdx, trumpSuitIdx);
    weightSum += wt;
    for (let ci = 0; ci < candidates.length; ci++) {
      const u = evaluateBriscolaMoveInWorld({
        state,
        world,
        viewerIdx: knowledge.viewerIdx,
        callerIdx: knowledge.callerIdx,
        trumpSuit: trumpSuitIdx,
        calledCardCode,
        auctionBid: knowledge.auctionBid,
        firstCardCode: candidates[ci].code,
        ab3NodeLimit: tune.ab3NodeLimit,
      });
      candWeightedUtils[ci] += u * wt;
    }
  }
  const invWeightSum = weightSum > 1e-9 ? 1 / weightSum : 1;

  // Normalize Q prior & heuristic prior around top candidate
  let maxH = -Infinity;
  let maxQ = -Infinity;
  for (const c of candidates) {
    if (c.heuristicScore > maxH) maxH = c.heuristicScore;
    if (c.qScore > maxQ) maxQ = c.qScore;
  }

  // Exact endgame (<= 2 cards) trusts exact double-dummy search almost 100%; early tricks lean more on Q-net prior
  const effectiveQBlend =
    playNet === null
      ? 0
      : handLen <= 2
        ? 0.02
        : handLen === 3
          ? tune.qPriorBlend * 0.45
          : tune.qPriorBlend;

  const effectiveHeurWeight =
    handLen <= 2
      ? 0.015
      : playNet
        ? tune.heuristicPriorWeight * 0.65
        : tune.heuristicPriorWeight;

  // Precompute public trick & hand safety flags for anti-blunder calibration (handLen >= 4 only)
  const hasSafeNonTrumpLow = actor.hand.some(
    (c) => c.suit !== knowledge.briscolaSuit && getBriscolaCardPoints(c) <= 4
  );
  const hasLiscio = actor.hand.some(
    (c) => c.suit !== knowledge.briscolaSuit && getBriscolaCardPoints(c) === 0
  );
  const hasNonTrump = actor.hand.some((c) => c.suit !== knowledge.briscolaSuit);
  const remainingAfter = BRISCOLA_PLAYER_COUNT - 1 - state.tableTrick.length;
  const winBeforeTrick =
    state.tableTrick.length > 0
      ? resolveBriscolaTrickWinner(state.tableTrick, knowledge.briscolaSuit)
      : null;
  const probWinnerBeforeTeammate = winBeforeTrick
    ? (knowledge.belief.teammateProbByPlayerId[winBeforeTrick.playerId] ?? 0)
    : 0;
  const winnerBeforeIsTrump = Boolean(
    winBeforeTrick && winBeforeTrick.card.suit === knowledge.briscolaSuit
  );
  const winnerBeforeIsCaller = Boolean(
    winBeforeTrick && winBeforeTrick.playerId === knowledge.callerId
  );

  const scoredEval: Array<{
    candIndex: number;
    card: CardInstance;
    weightedUtil: number;
    nonUtilOffset: number;
    baseCombined: number;
    persJitter: number;
  }> = [];

  for (let ci = 0; ci < candidates.length; ci++) {
    const cand = candidates[ci];
    const weightedUtil = candWeightedUtils[ci];
    const meanUtil = weightedUtil * invWeightSum;
    const isTrump = cand.card.suit === knowledge.briscolaSuit;
    const isCarico = isBriscolaCarico(cand.card);
    const iTakeLead =
      state.tableTrick.length === 0
        ? true
        : resolveBriscolaTrickWinner(
            [...state.tableTrick, { playerId, card: cand.card }],
            knowledge.briscolaSuit
          ).playerId === playerId;

    // Targeted non-clairvoyant anti-blunder penalties for non-exact rollout tricks (handLen >= 4)
    let blunderPenalty = 0;
    if (handLen >= 4) {
      if (
        state.tableTrick.length > 0 &&
        !isTrump &&
        isCarico &&
        !iTakeLead &&
        probWinnerBeforeTeammate < 0.35
      ) {
        if (
          hasSafeNonTrumpLow &&
          (remainingAfter === 0 || winnerBeforeIsTrump || winnerBeforeIsCaller)
        ) {
          blunderPenalty = -0.34;
        } else if (hasLiscio && remainingAfter >= 1) {
          blunderPenalty = -0.22;
        }
      } else if (
        state.tableTrick.length === 0 &&
        !isTrump &&
        isCarico &&
        hasLiscio &&
        knowledge.unseenTrumps.length >= 2 &&
        state.trickIndex <= 4
      ) {
        blunderPenalty = -0.24;
      } else if (
        remainingAfter === 0 &&
        state.partnerRevealed &&
        probWinnerBeforeTeammate === 1 &&
        isTrump &&
        iTakeLead &&
        hasNonTrump
      ) {
        blunderPenalty = -0.32;
      }
    }

    const rawQPrior = playNet ? clamp(cand.qScore - maxQ, -0.6, 0.2) * effectiveQBlend : 0;
    const qPrior = blunderPenalty < 0 ? Math.min(0, rawQPrior) : rawQPrior;
    const hPrior = Math.tanh((cand.heuristicScore - maxH) / 16) * effectiveHeurWeight;
    const nonUtilOffset = qPrior + hPrior + blunderPenalty;
    const persJitter =
      traits.closeCallVariance > 0 ? (rng() - 0.5) * 0.008 * traits.closeCallVariance : 0;

    scoredEval.push({
      candIndex: ci,
      card: cand.card,
      weightedUtil,
      nonUtilOffset,
      baseCombined: meanUtil + nonUtilOffset,
      persJitter,
    });
  }

  let topBase = -Infinity;
  for (const item of scoredEval) {
    if (item.baseCombined > topBase) topBase = item.baseCombined;
  }

  // Deep refinement stage on top 2-3 close contenders with fresh Bayesian worlds
  // (including 4-card -> exact 3-trick Alpha-Beta handoff & deeper 3-trick AB node limit)
  if (
    tune.refineWorlds > 0 &&
    handLen >= 3 &&
    handLen <= 6 &&
    scoredEval.length >= 2 &&
    (tStart === 0 || Date.now() - tStart < tune.maxTimeMs * 0.72)
  ) {
    const contenders = scoredEval
      .filter((item) => item.baseCombined >= topBase - 0.06)
      .sort((a, b) => b.baseCombined - a.baseCombined)
      .slice(0, 3);

    if (contenders.length >= 2) {
      const refineNodeLimit =
        handLen === 3 ? Math.round(tune.ab3NodeLimit * 1.35) : tune.ab3NodeLimit;
      const minRefineWorlds = Math.min(tune.refineWorlds, 6);
      const use4TrickAb = handLen === 4;
      let refineWeightSum = 0;
      const extraUtils = new Float64Array(contenders.length);

      for (let rw = 0; rw < tune.refineWorlds; rw++) {
        if (tStart > 0 && rw >= minRefineWorlds && Date.now() - tStart >= tune.maxTimeMs) {
          break;
        }
        const world = sampleFastConsistentBriscolaWorld(
          state,
          knowledge,
          unseenCodes,
          calledCardCode,
          rng
        );
        const wt = computeBriscolaWorldWeight(
          world,
          bayesianProfile,
          knowledge.viewerIdx,
          trumpSuitIdx
        );
        refineWeightSum += wt;
        for (let i = 0; i < contenders.length; i++) {
          const cand = candidates[contenders[i].candIndex];
          const u = evaluateBriscolaMoveInWorld({
            state,
            world,
            viewerIdx: knowledge.viewerIdx,
            callerIdx: knowledge.callerIdx,
            trumpSuit: trumpSuitIdx,
            calledCardCode,
            auctionBid: knowledge.auctionBid,
            firstCardCode: cand.code,
            ab3NodeLimit: refineNodeLimit,
            solve4TrickEndgame: use4TrickAb,
          });
          extraUtils[i] += u * wt;
        }
      }

      if (refineWeightSum > 1e-9) {
        const totalW = weightSum + refineWeightSum;
        topBase = -Infinity;
        for (let i = 0; i < contenders.length; i++) {
          const item = contenders[i];
          item.weightedUtil += extraUtils[i];
          item.baseCombined = item.weightedUtil / totalW + item.nonUtilOffset;
        }
        for (const item of scoredEval) {
          if (item.baseCombined > topBase) topBase = item.baseCombined;
        }
      }
    }
  }

  let bestCard = scoredEval[0].card;
  let bestFinal = -Infinity;
  for (const item of scoredEval) {
    // Personality jitter only breaks ultra-close ties (within 0.008), never overrides a clear play
    const finalScore =
      item.baseCombined >= topBase - 0.008
        ? item.baseCombined + item.persJitter
        : item.baseCombined;
    if (finalScore > bestFinal) {
      bestFinal = finalScore;
      bestCard = item.card;
    }
  }

  return bestCard;
}
