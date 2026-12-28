import {
  isAceTrapUniqueRemaining,
  isAttonnatoAdjacentRemaining,
  type AceDenariChoice,
  type BiscaMatchState,
  type BotDifficulty,
  type CardInstance,
  type EngineRank,
  type EngineSuit,
} from './biscaEngine';
import {
  extractBidFeatures,
  extractPlayActionFeatures,
  extractPlayFeatures,
  forwardMlp,
} from './biscaRlFeatures';
import {
  BID_VALUE_WEIGHTS,
  PLAY_Q_WEIGHTS,
  PLAY_VALUE_WEIGHTS,
} from './biscaRlWeights';
import {
  BASELINE_BOT_TABLE_ADAPT_STRENGTH,
  getBotPersonalityForName,
} from './botPersonalities';
import { chooseBiscaMaestroDeclaration, chooseBiscaMaestroPlay } from './biscaMaestroAi';

const SUIT_WEIGHTS: Record<EngineSuit, number> = {
  denari: 4,
  coppe: 3,
  spade: 2,
  bastoni: 1,
};

export const FULL_DECK_CATALOG: CardInstance[] = (() => {
  const suits: EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];
  const ranks: EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const out: CardInstance[] = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      out.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }
  // Keep strictly ascending by cardScore(..., 'max') so denari-1 (10000) is always index 39
  out.sort((a, b) => {
    const sa = a.suit === 'denari' && a.rank === 1 ? 10000 : SUIT_WEIGHTS[a.suit] * 100 + a.rank;
    const sb = b.suit === 'denari' && b.rank === 1 ? 10000 : SUIT_WEIGHTS[b.suit] * 100 + b.rank;
    return sa - sb;
  });
  return out;
})();

export const CARD_ID_TO_DECK_IDX = new Map<string, number>(
  FULL_DECK_CATALOG.map((c, idx) => [c.id, idx])
);
export const DECK_SCORES = FULL_DECK_CATALOG.map((c) =>
  c.suit === 'denari' && c.rank === 1
    ? 10000
    : SUIT_WEIGHTS[c.suit] * 100 + c.rank
);

export function buildUnseenWinProbTable(
  unseenSortedAsc: CardInstance[],
  numOpps: number
): Float64Array {
  const table = new Float64Array(40);
  const totalUnseen = Math.max(1, unseenSortedAsc.length);
  const unseenScores = unseenSortedAsc.map((c) => cardScore(c, 'max'));
  let uPtr = 0;
  for (let dIdx = 0; dIdx < 40; dIdx++) {
    const sc = DECK_SCORES[dIdx];
    while (uPtr < unseenScores.length && unseenScores[uPtr] < sc) {
      uPtr++;
    }
    table[dIdx] = Math.pow(uPtr / totalUnseen, numOpps) * 0.94;
  }
  return table;
}

export interface SimBaseContext {
  eliminated: boolean[];
  activeTotal: number;
  baseSeenMask: Uint8Array;
  baseTrickScores: { playerIdx: number; score: number }[];
}

export function buildSimBaseContext(state: BiscaMatchState): SimBaseContext {
  const eliminated = state.players.map((p) => p.eliminated);
  let activeTotal = 0;
  for (let i = 0; i < eliminated.length; i++) {
    if (!eliminated[i]) activeTotal++;
  }
  const baseSeenMask = new Uint8Array(40);
  const playedList = state.playedInRound ?? [];
  for (let i = 0; i < playedList.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(playedList[i].id);
    if (idx !== undefined) baseSeenMask[idx] = 1;
  }
  const baseTrickScores: { playerIdx: number; score: number }[] = [];
  for (let i = 0; i < state.tableTrick.length; i++) {
    const t = state.tableTrick[i];
    const idx = CARD_ID_TO_DECK_IDX.get(t.card.id);
    if (idx !== undefined) baseSeenMask[idx] = 1;
    baseTrickScores.push({
      playerIdx: state.players.findIndex((p) => p.id === t.playerId),
      score: cardScore(t.card, t.aceChoice ?? 'max'),
    });
  }
  return { eliminated, activeTotal, baseSeenMask, baseTrickScores };
}

export function sortHandAscInPlace(hand: CardInstance[]): void {
  // Insertion sort is fastest for tiny 1..8 card hands (zero comparator closure overhead)
  for (let i = 1; i < hand.length; i++) {
    const cur = hand[i];
    const curScore = cardScore(cur, 'max');
    let j = i - 1;
    while (j >= 0 && cardScore(hand[j], 'max') > curScore) {
      hand[j + 1] = hand[j];
      j--;
    }
    hand[j + 1] = cur;
  }
}

export function isAceDenari(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

export function cardScore(card: CardInstance, aceChoice: AceDenariChoice = 'max'): number {
  if (isAceDenari(card)) {
    return aceChoice === 'max' ? 10000 : -10000;
  }
  return SUIT_WEIGHTS[card.suit] * 100 + card.rank;
}

export function getCardsForCurrentRound(state: BiscaMatchState): number {
  return state.roundSequence[state.roundIndex % state.roundSequence.length];
}

export function getNextAliveIdx(eliminatedFlags: boolean[], fromIndex: number): number {
  const n = eliminatedFlags.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIndex - step + n) % n;
    if (!eliminatedFlags[idx]) {
      return idx;
    }
  }
  return fromIndex;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createMulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function getUnseenCards(state: BiscaMatchState, excludeCards: CardInstance[]): CardInstance[] {
  const seenIds = new Set<string>(excludeCards.map((c) => c.id));
  for (const c of state.playedInRound ?? []) {
    seenIds.add(c.id);
  }
  for (const p of state.tableTrick) {
    seenIds.add(p.card.id);
  }
  return FULL_DECK_CATALOG.filter((c) => !seenIds.has(c.id));
}

export function pickNearestValidBid(
  rawEstimate: number,
  cardsCount: number,
  forbidden: number | null
): number {
  const clamped = Math.max(0, Math.min(cardsCount, Math.round(rawEstimate)));
  if (forbidden === null || clamped !== forbidden) {
    return clamped;
  }
  const lower = clamped - 1;
  const upper = clamped + 1;
  if (lower >= 0 && upper <= cardsCount) {
    return Math.abs(rawEstimate - lower) <= Math.abs(rawEstimate - upper) ? lower : upper;
  }
  if (lower >= 0) return lower;
  return Math.min(cardsCount, upper);
}

export function getForbiddenBid(state: BiscaMatchState, playerIndex: number): number | null {
  const activePlayers = state.players.filter((p) => !p.eliminated);
  const cardsCount = getCardsForCurrentRound(state);
  if (cardsCount === 1 || playerIndex !== state.dealerIndex) {
    return null;
  }
  const allOthersDeclared = activePlayers.every(
    (p) => state.players[playerIndex].id === p.id || p.declaration !== null
  );
  if (!allOthersDeclared) {
    return null;
  }
  const sumSoFar = activePlayers.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
  const forbidden = cardsCount - sumSoFar;
  return forbidden >= 0 && forbidden <= cardsCount ? forbidden : null;
}

export function getSeatOffsetFromLeader(
  players: BiscaMatchState['players'],
  leadIndex: number,
  targetIdx: number
): number {
  const n = players.length;
  const eliminated = players.map((p) => p.eliminated);
  let cursor = eliminated[leadIndex] ? getNextAliveIdx(eliminated, leadIndex) : leadIndex;
  let offset = 0;
  for (let i = 0; i < n; i++) {
    if (cursor === targetIdx) return offset;
    cursor = getNextAliveIdx(eliminated, cursor);
    offset++;
  }
  return offset;
}

export function scoreBidWithRlNet(
  hand: CardInstance[],
  cardsCount: number,
  activePlayers: number,
  seatOffsetFromLeader: number,
  isDealer: boolean,
  othersDeclared: number,
  declaredOpponentsCount: number,
  zeroBiddersCount: number,
  candidateBid: number,
  unseenPool: CardInstance[]
): number {
  const feats = extractBidFeatures({
    hand,
    cardsCount,
    activePlayers,
    seatOffsetFromLeader,
    isDealer,
    othersDeclared,
    declaredOpponentsCount,
    zeroBiddersCount,
    candidateBid,
    unseenPool,
  });
  return forwardMlp(BID_VALUE_WEIGHTS, feats)[0];
}

/**
 * Sample hidden opponent hands without replacement from `unseenSortedAsc`,
 * conditioned on each opponent's remaining needed tricks vs remaining hand size.
 */
function sampleOpponentHands(
  state: BiscaMatchState,
  botIdx: number,
  unseenSortedAsc: CardInstance[],
  rng: () => number,
  conditioningStrength: number
): CardInstance[][] {
  const n = state.players.length;
  const hands: CardInstance[][] = Array.from({ length: n }, () => []);
  hands[botIdx] = [...state.players[botIdx].hand];

  const pool = [...unseenSortedAsc];
  const oppIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i !== botIdx && !state.players[i].eliminated && state.players[i].hand.length > 0) {
      oppIndices.push(i);
    }
  }

  for (let i = oppIndices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = oppIndices[i];
    oppIndices[i] = oppIndices[j];
    oppIndices[j] = tmp;
  }

  const activeCount = state.players.filter((p) => !p.eliminated && p.hand.length > 0).length;
  const roundCards = getCardsForCurrentRound(state);
  let declaredTricksRemaining = 0;
  let undeclaredActiveCount = 0;
  for (let i = 0; i < n; i++) {
    const p = state.players[i];
    if (p.eliminated || p.hand.length === 0) continue;
    if (p.declaration !== null) {
      declaredTricksRemaining += Math.max(0, p.declaration - p.tricksWon);
    } else {
      undeclaredActiveCount++;
    }
  }
  const avgUndeclaredNeed =
    undeclaredActiveCount > 0
      ? Math.max(0.2, (roundCards - declaredTricksRemaining) / undeclaredActiveCount)
      : roundCards / Math.max(2, activeCount);

  for (const oppIdx of oppIndices) {
    const opp = state.players[oppIdx];
    const count = Math.min(opp.hand.length, pool.length);
    const needed =
      opp.declaration !== null
        ? Math.max(0, opp.declaration - opp.tricksWon)
        : avgUndeclaredNeed;
    const targetRatio = count > 0 ? Math.min(0.95, Math.max(0.05, needed / count)) : 0.35;

    for (let k = 0; k < count; k++) {
      const denom = Math.max(1, pool.length - 1);
      let totalWeight = 0;
      const weights = new Array<number>(pool.length);
      for (let idx = 0; idx < pool.length; idx++) {
        const pct = idx / denom;
        const w = Math.exp(-Math.abs(pct - targetRatio) * conditioningStrength) + 0.16;
        weights[idx] = w;
        totalWeight += w;
      }
      let r = rng() * totalWeight;
      let chosenIdx = pool.length - 1;
      for (let idx = 0; idx < pool.length; idx++) {
        r -= weights[idx];
        if (r <= 0) {
          chosenIdx = idx;
          break;
        }
      }
      hands[oppIdx].push(pool[chosenIdx]);
      pool.splice(chosenIdx, 1);
    }
    sortHandAscInPlace(hands[oppIdx]);
  }
  sortHandAscInPlace(hands[botIdx]);

  return hands;
}

/**
 * Infer soft upper-bound card scores for opponents who already played in the current trick
 * and failed to overtake the table best despite still needing tricks.
 */
export function inferTableTrickUpperBounds(
  state: BiscaMatchState,
  botIdx: number
): Map<number, number> {
  const bounds = new Map<number, number>();
  if (state.tableTrick.length === 0) return bounds;

  const activeCount = state.players.filter((p) => !p.eliminated).length;
  let runningBest = -20000;

  for (let tIdx = 0; tIdx < state.tableTrick.length; tIdx++) {
    const play = state.tableTrick[tIdx];
    const score = cardScore(play.card, play.aceChoice ?? 'max');
    const pIdx = state.players.findIndex((p) => p.id === play.playerId);
    if (tIdx > 0 && pIdx >= 0 && pIdx !== botIdx) {
      const opp = state.players[pIdx];
      const needed = opp.declaration !== null ? opp.declaration - opp.tricksWon : 0;
      const cardsBeforePlay = opp.hand.length + 1;
      const wasLateInTrick = tIdx >= Math.max(1, activeCount - 2);
      // If opponent needed tricks urgently (or was late in trick needing tricks) and still ducked under runningBest,
      // they are unlikely to hold cards much stronger than runningBest.
      if (
        score < runningBest &&
        needed > 0 &&
        (needed >= cardsBeforePlay || (wasLateInTrick && cardsBeforePlay <= 3))
      ) {
        bounds.set(pIdx, runningBest);
      }
    }
    if (score > runningBest) {
      runningBest = score;
    }
  }
  return bounds;
}

/**
 * Realistic stratified opponent-hand sampler for the new Avanzato engine:
 * models a player needing `k` tricks out of `m` cards as holding ~`k` upper-tier
 * winning candidates + `(m - k)` lower/mid ducking cards (instead of `m` mediocre cards),
 * and softly respects current-trick upper-bound evidence.
 */
export function sampleOpponentHandsAvanzato(
  state: BiscaMatchState,
  botIdx: number,
  unseenSortedAsc: CardInstance[],
  rng: () => number,
  precomputedUpperBounds?: Map<number, number>
): { hands: CardInstance[][]; usedPureUniform: boolean } {
  const n = state.players.length;
  const hands: CardInstance[][] = Array.from({ length: n }, () => []);
  hands[botIdx] = [...state.players[botIdx].hand];
  sortHandAscInPlace(hands[botIdx]);

  const pool = [...unseenSortedAsc];
  const poolScores = unseenSortedAsc.map((c) => cardScore(c, 'max'));
  const declaredOppIndices: number[] = [];
  const undeclaredOppIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i !== botIdx && !state.players[i].eliminated && state.players[i].hand.length > 0) {
      if (state.players[i].declaration !== null) {
        declaredOppIndices.push(i);
      } else {
        undeclaredOppIndices.push(i);
      }
    }
  }

  const shuffleIndices = (arr: number[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  };
  shuffleIndices(declaredOppIndices);
  shuffleIndices(undeclaredOppIndices);

  const activeCount = state.players.filter((p) => !p.eliminated && p.hand.length > 0).length;
  const upperBounds = precomputedUpperBounds ?? inferTableTrickUpperBounds(state, botIdx);
  // Realistic winning percentile grows with table size (e.g. ~0.68 at 2p, ~0.82 at 4p, ~0.88 at 6p)
  const winnerAnchorPct = Math.min(0.92, Math.max(0.64, 1 - 0.72 / Math.max(2, activeCount)));

  const drawWeighted = (
    targetPct: number,
    sharpness: number,
    floorWeight: number,
    upperBoundScore?: number
  ): CardInstance => {
    const len = pool.length;
    const denom = Math.max(1, len - 1);
    let totalW = 0;
    const weights = new Float64Array(len);
    for (let idx = 0; idx < len; idx++) {
      const pct = idx / denom;
      let w = Math.exp(-Math.abs(pct - targetPct) * sharpness) + floorWeight;
      if (upperBoundScore !== undefined) {
        const sc = poolScores[idx];
        // Exempt Asso di Denari (10000): players routinely hold Ace while ducking a trick
        if (sc < 10000 && sc > upperBoundScore) {
          w *= 0.2;
        }
      }
      weights[idx] = w;
      totalW += w;
    }
    let r = rng() * totalW;
    let chosenIdx = len - 1;
    for (let idx = 0; idx < len; idx++) {
      r -= weights[idx];
      if (r <= 0) {
        chosenIdx = idx;
        break;
      }
    }
    const picked = pool[chosenIdx];
    pool.splice(chosenIdx, 1);
    poolScores.splice(chosenIdx, 1);
    return picked;
  };

  // Small uniform mixture (10% at 3+ cards, 0% at <=2 cards where bids are razor-sharp)
  // so forced-dealer or unusual lines never blindside the engine without diluting endgame signal.
  const botHandLen = state.players[botIdx]?.hand.length ?? 0;
  const usePureUniform = botHandLen >= 3 && rng() < 0.1;

  // 1) Declared opponents: calibrated gentle stratified proposal (avoids L^2 double-counting with likelihood)
  for (const oppIdx of declaredOppIndices) {
    const opp = state.players[oppIdx];
    const count = Math.min(opp.hand.length, pool.length);
    if (count === 0) continue;

    if (usePureUniform) {
      for (let k = 0; k < count; k++) {
        const idx = Math.floor(rng() * pool.length);
        hands[oppIdx].push(pool[idx]);
        pool.splice(idx, 1);
        poolScores.splice(idx, 1);
      }
      sortHandAscInPlace(hands[oppIdx]);
      continue;
    }

    const bound = upperBounds.get(oppIdx);
    const needed = Math.max(0, (opp.declaration ?? 0) - opp.tricksWon);
    const winnerSlots = Math.min(count, needed);
    const isDealerOpp = oppIdx === state.dealerIndex;
    const sharpnessScale = isDealerOpp ? 0.68 : 1.0;

    if (winnerSlots === 0) {
      for (let k = 0; k < count; k++) {
        hands[oppIdx].push(drawWeighted(0.24, 2.5 * sharpnessScale, 0.15, bound));
      }
    } else {
      for (let k = 0; k < winnerSlots; k++) {
        hands[oppIdx].push(drawWeighted(winnerAnchorPct, 2.7 * sharpnessScale, 0.16, bound));
      }
      for (let k = winnerSlots; k < count; k++) {
        hands[oppIdx].push(drawWeighted(0.38, 1.35 * sharpnessScale, 0.3, bound));
      }
    }
    sortHandAscInPlace(hands[oppIdx]);
  }

  // 2) Undeclared opponents: strictly uniform random draw from remaining unseen pool
  // (avoids artificially pulling high cards out of the undealt deck into opponents' hands)
  for (const oppIdx of undeclaredOppIndices) {
    const opp = state.players[oppIdx];
    const count = Math.min(opp.hand.length, pool.length);
    for (let k = 0; k < count; k++) {
      const idx = Math.floor(rng() * pool.length);
      hands[oppIdx].push(pool[idx]);
      pool.splice(idx, 1);
      poolScores.splice(idx, 1);
    }
    sortHandAscInPlace(hands[oppIdx]);
  }

  return { hands, usedPureUniform: usePureUniform };
}

export interface SimCandidate {
  card: CardInstance;
  aceChoice?: AceDenariChoice;
}

export function listCandidateActions(hand: CardInstance[]): SimCandidate[] {
  const candidates: SimCandidate[] = [];
  for (const card of hand) {
    if (isAceDenari(card)) {
      candidates.push({ card, aceChoice: 'max' });
      candidates.push({ card, aceChoice: 'min' });
    } else {
      candidates.push({ card });
    }
  }
  return candidates;
}

/**
 * Exact unseen-aware tactical playout policy used inside PIMC simulations.
 * Knows master cards (0 higher cards remaining in unseen), ducking, baiting,
 * shedding trap cards when full, and dual-purposing Asso di Denari.
 */
function pickPlayoutMove(
  hand: CardInstance[],
  declaration: number,
  tricksWon: number,
  tableTrickScores: { playerIdx: number; score: number }[],
  maxUnseenOppScore: number,
  remainingBehindNeedsTricks: boolean,
  anyOpponentNeedsTricks: boolean,
  remainingOpponentsToAct: number,
  handAlreadySorted: boolean = false
): SimCandidate {
  if (hand.length === 1) {
    const only = hand[0];
    if (isAceDenari(only)) {
      return { card: only, aceChoice: tricksWon < declaration ? 'max' : 'min' };
    }
    return { card: only };
  }

  const tricksNeeded = declaration - tricksWon;
  const needsTricks = tricksNeeded > 0;
  const rem = hand.length;

  const sorted = handAlreadySorted ? hand : [...hand];
  if (!handAlreadySorted) {
    sortHandAscInPlace(sorted);
  }
  // Because sorted is ascending and Asso di Denari has score 10000, if present it is always sorted[rem - 1]
  const lastCard = sorted[rem - 1];
  const ace = isAceDenari(lastCard) ? lastCard : undefined;
  const nonAceLen = ace ? rem - 1 : rem;

  const isMaster = (c: CardInstance) => {
    if (isAceDenari(c)) return true;
    return cardScore(c, 'max') > maxUnseenOppScore;
  };

  // Leading a trick
  if (tableTrickScores.length === 0) {
    if (!needsTricks) {
      // Keep Asso di Denari (min) as emergency shield if we hold a safe low card (<= Spade-5)
      if (nonAceLen > 0 && cardScore(sorted[0], 'max') <= 205) {
        return { card: sorted[0] };
      }
      if (ace) {
        return { card: ace, aceChoice: 'min' };
      }
      return { card: sorted[0] };
    }

    if (tricksNeeded >= rem) {
      return { card: lastCard, aceChoice: ace ? 'max' : undefined };
    }

    // Mathematical 100% lock: holding [nonAce, Asso di Denari] with 1 trick needed -> ALWAYS lead nonAce!
    if (tricksNeeded === 1 && rem === 2 && ace && nonAceLen === 1) {
      return { card: sorted[0] };
    }

    if (!anyOpponentNeedsTricks) {
      if (tricksNeeded === 1 && rem === 2) {
        for (let i = 0; i < nonAceLen; i++) {
          if (cardScore(sorted[i], 'max') > maxUnseenOppScore) {
            return { card: sorted[i] };
          }
        }
        if (ace) {
          return { card: ace, aceChoice: 'max' };
        }
      }
      if (nonAceLen > 1) {
        // Opponents all want 0 tricks: win moderately without burning top card/Ace
        return { card: sorted[Math.floor(nonAceLen / 2)] };
      }
    }

    let masterCount = 0;
    for (let i = 0; i < nonAceLen; i++) {
      if (cardScore(sorted[i], 'max') > maxUnseenOppScore) masterCount++;
    }
    const topNonAce = nonAceLen > 0 ? sorted[nonAceLen - 1] : undefined;
    // If we hold master control (or high Denari >= 6 / Asso) and only need 1 trick out of 3+ cards,
    // bait with a low card first to avoid getting forced into a 2nd trick later
    const hasAnchor =
      Boolean(ace) ||
      masterCount > 0 ||
      (topNonAce !== undefined && cardScore(topNonAce, 'max') >= 406);
    if (tricksNeeded === 1 && rem >= 3 && nonAceLen >= 2 && hasAnchor) {
      return { card: sorted[0] };
    }

    if (masterCount >= tricksNeeded && !(tricksNeeded === 1 && rem === 2) && nonAceLen >= 2) {
      // Tricks are already locked up: shed weakest non-master first
      return { card: sorted[0] };
    }

    if (
      nonAceLen >= 2 &&
      topNonAce !== undefined &&
      cardScore(topNonAce, 'max') >= 408 &&
      rem > tricksNeeded
    ) {
      return { card: sorted[Math.floor(nonAceLen / 2)] };
    }

    const fallback = topNonAce ?? lastCard;
    return { card: fallback, aceChoice: isAceDenari(fallback) ? 'max' : undefined };
  }

  // Following a trick
  let currentBestScore = -20000;
  for (let i = 0; i < tableTrickScores.length; i++) {
    if (tableTrickScores[i].score > currentBestScore) currentBestScore = tableTrickScores[i].score;
  }

  const nonAce = ace ? sorted.slice(0, nonAceLen) : sorted;
  const winningNonAce = nonAce.filter((c) => cardScore(c, 'max') > currentBestScore);
  const losingNonAce = nonAce.filter((c) => cardScore(c, 'max') < currentBestScore);

  if (!needsTricks) {
    if (losingNonAce.length > 0) {
      // Shed highest dangerous card safely underneath!
      return { card: losingNonAce[losingNonAce.length - 1] };
    }
    if (ace) {
      return { card: ace, aceChoice: 'min' };
    }
    return remainingOpponentsToAct === 0
      ? { card: sorted[sorted.length - 1] }
      : { card: sorted[0] };
  }

  if (tricksNeeded >= rem) {
    if (winningNonAce.length > 0) {
      const best =
        remainingOpponentsToAct === 0 || !remainingBehindNeedsTricks
          ? winningNonAce[0]
          : winningNonAce[winningNonAce.length - 1];
      return { card: best };
    }
    if (ace) return { card: ace, aceChoice: 'max' };
    return { card: nonAce[0] ?? sorted[0] };
  }

  if (winningNonAce.length > 0) {
    if (remainingOpponentsToAct === 0 || !remainingBehindNeedsTricks) {
      // Need exact 1 more trick and guaranteed to win now? Shed highest winning card so we keep weaker card to duck later!
      if (tricksNeeded === 1 && rem >= 2) {
        return { card: winningNonAce[winningNonAce.length - 1] };
      }
      return { card: winningNonAce[0] };
    }

    const masterWin = winningNonAce.find(isMaster);
    if (masterWin) {
      return { card: tricksNeeded >= 2 ? winningNonAce[0] : masterWin };
    }

    const solidCheapWin = winningNonAce.find((c) => {
      const sc = cardScore(c, 'max');
      return sc >= 308 && (remainingOpponentsToAct < 2 || rem < 3 || sc <= 405);
    });
    if (solidCheapWin) {
      return { card: solidCheapWin };
    }

    if (
      tricksNeeded === 1 &&
      rem >= 3 &&
      remainingOpponentsToAct >= 2 &&
      nonAce.length >= 2 &&
      cardScore(nonAce[0], 'max') <= 208
    ) {
      return { card: nonAce[0] };
    }

    const bestWin = winningNonAce[winningNonAce.length - 1];
    if (
      cardScore(bestWin, 'max') < 306 &&
      losingNonAce.length > 0 &&
      cardScore(losingNonAce[0], 'max') <= 204 &&
      rem >= 3
    ) {
      return { card: losingNonAce[0] };
    }
    return { card: winningNonAce[0] };
  }

  if (ace) {
    if (remainingOpponentsToAct === 0 || tricksNeeded >= rem || currentBestScore >= 404) {
      return { card: ace, aceChoice: 'max' };
    }
    if (nonAce.length >= 2 && cardScore(nonAce[0], 'max') <= 204) {
      return { card: nonAce[0] };
    }
    return { card: ace, aceChoice: 'max' };
  }

  return { card: nonAce[0] ?? sorted[0] };
}

/**
 * Upgraded tactical playout policy for the new Avanzato engine:
 * improves dangerous-card shedding while opponents still want tricks,
 * 2-card endgame tempo control, and 1vs1 lead discipline.
 */
export function pickPlayoutMoveAvanzato(
  hand: CardInstance[],
  declaration: number,
  tricksWon: number,
  tableTrickScores: { playerIdx: number; score: number }[],
  maxUnseenOppScore: number,
  remainingBehindNeedsTricks: boolean,
  anyOpponentNeedsTricks: boolean,
  remainingOpponentsToAct: number,
  activeOpponentsTotal: number,
  totalRemainingNeed: number = hand.length,
  handAlreadySorted: boolean = false
): SimCandidate {
  if (hand.length === 1) {
    const only = hand[0];
    if (isAceDenari(only)) {
      return { card: only, aceChoice: tricksWon < declaration ? 'max' : 'min' };
    }
    return { card: only };
  }

  const tricksNeeded = declaration - tricksWon;
  const needsTricks = tricksNeeded > 0;
  const rem = hand.length;
  const isOverDeclared = totalRemainingNeed > rem;
  const isUnderDeclared = totalRemainingNeed < rem;

  const sorted = handAlreadySorted ? hand : [...hand];
  if (!handAlreadySorted) {
    sortHandAscInPlace(sorted);
  }
  const lastCard = sorted[rem - 1];
  const ace = isAceDenari(lastCard) ? lastCard : undefined;
  const nonAceLen = ace ? rem - 1 : rem;

  const isMaster = (c: CardInstance) => {
    if (isAceDenari(c)) return true;
    return cardScore(c, 'max') > maxUnseenOppScore;
  };

  // Leading a trick
  if (tableTrickScores.length === 0) {
    if (!needsTricks) {
      // Only shed a medium danger card (Spade-8..Coppe-5) on lead in OVER-DECLARED rounds
      // while opponents are actively fighting for tricks and >= 3 tricks remain.
      if (isOverDeclared && anyOpponentNeedsTricks && rem >= 3 && nonAceLen >= 2) {
        const maxUnseenHier =
          maxUnseenOppScore >= 10000
            ? 40
            : maxUnseenOppScore >= 400
              ? 30 + (maxUnseenOppScore - 401)
              : maxUnseenOppScore >= 300
                ? 20 + (maxUnseenOppScore - 300)
                : maxUnseenOppScore >= 200
                  ? 10 + (maxUnseenOppScore - 200)
                  : Math.max(0, maxUnseenOppScore - 100);
        for (let i = nonAceLen - 1; i >= 0; i--) {
          const c = sorted[i];
          const sc = cardScore(c, 'max');
          if (sc >= 208 && sc <= 305 && sc < maxUnseenOppScore && getAiCardHierarchyIndex(c) <= maxUnseenHier - 2) {
            return { card: c };
          }
        }
      }
      if (nonAceLen > 0 && cardScore(sorted[0], 'max') <= 207) {
        return { card: sorted[0] };
      }
      // If we hold Asso di Denari and opponents still want tricks, save Ace MIN as unbeatable last-trick shield
      // whenever our lowest non-Ace can still lose to an unseen opponent card!
      if (ace && anyOpponentNeedsTricks && nonAceLen >= 1 && cardScore(sorted[0], 'max') < maxUnseenOppScore) {
        return { card: sorted[0] };
      }
      if (ace) {
        return { card: ace, aceChoice: 'min' };
      }
      return { card: sorted[0] };
    }

    if (tricksNeeded >= rem) {
      return { card: lastCard, aceChoice: ace ? 'max' : undefined };
    }

    // 2-card endgame precision when leading and needing exactly 1 trick
    if (rem === 2 && tricksNeeded === 1) {
      // Mathematical 100% lock: [nonAce, Asso di Denari] -> ALWAYS lead nonAce (if it wins, play Ace MIN; if it loses, play Ace MAX)
      if (ace && nonAceLen === 1) {
        return { card: sorted[0] };
      }
      const high = sorted[1];
      const low = sorted[0];
      if (!anyOpponentNeedsTricks || isUnderDeclared) {
        // Nobody wants tricks (or under-declared ducking round): cash stronger card now so we duck Trick 2 cleanly
        return { card: high, aceChoice: isAceDenari(high) ? 'max' : undefined };
      }
      // Opponents still want tricks: if we hold a master + a duckable weak card, lead the weak card to retain control for Trick 2!
      if (isMaster(high) && cardScore(low, 'max') <= 304) {
        return { card: low };
      }
      if (activeOpponentsTotal === 1 && !isMaster(high)) {
        // Heads-up without a guaranteed master: probe with low card if high is strong enough to win following Trick 2
        if (cardScore(high, 'max') >= 306 && cardScore(low, 'max') <= 208) {
          return { card: low };
        }
      }
      return { card: high, aceChoice: isAceDenari(high) ? 'max' : undefined };
    }

    if (!anyOpponentNeedsTricks && nonAceLen > 1) {
      // Nobody else wants tricks: if we only need 1 trick, cash our highest non-Ace now so our remaining hand is pure duckers!
      if (tricksNeeded === 1) {
        return { card: sorted[nonAceLen - 1] };
      }
      return { card: sorted[Math.floor(nonAceLen / 2)] };
    }

    let masterCount = 0;
    for (let i = 0; i < nonAceLen; i++) {
      if (cardScore(sorted[i], 'max') > maxUnseenOppScore) masterCount++;
    }
    const topNonAce = nonAceLen > 0 ? sorted[nonAceLen - 1] : undefined;
    const hasAnchor =
      Boolean(ace) ||
      masterCount > 0 ||
      (topNonAce !== undefined && cardScore(topNonAce, 'max') >= 406);
    if (tricksNeeded === 1 && rem >= 3 && nonAceLen >= 2 && hasAnchor) {
      return { card: sorted[0] };
    }

    if (masterCount >= tricksNeeded && nonAceLen >= 2) {
      return { card: sorted[0] };
    }

    if (
      nonAceLen >= 2 &&
      topNonAce !== undefined &&
      cardScore(topNonAce, 'max') >= 408 &&
      rem > tricksNeeded
    ) {
      return { card: sorted[Math.floor(nonAceLen / 2)] };
    }

    const fallback = topNonAce ?? lastCard;
    return { card: fallback, aceChoice: isAceDenari(fallback) ? 'max' : undefined };
  }

  // Following a trick
  let currentBestScore = -20000;
  for (let i = 0; i < tableTrickScores.length; i++) {
    if (tableTrickScores[i].score > currentBestScore) currentBestScore = tableTrickScores[i].score;
  }

  const nonAce = ace ? sorted.slice(0, nonAceLen) : sorted;
  const winningNonAce = nonAce.filter((c) => cardScore(c, 'max') > currentBestScore);
  const losingNonAce = nonAce.filter((c) => cardScore(c, 'max') < currentBestScore);

  if (!needsTricks) {
    if (losingNonAce.length > 0) {
      // Shed highest dangerous card safely underneath!
      return { card: losingNonAce[losingNonAce.length - 1] };
    }
    if (ace) {
      return { card: ace, aceChoice: 'min' };
    }
    // Forced to overtake: if we are last to act, dump our highest card so we don't win again later;
    // if opponents still act behind us and need tricks, play lowest winning card hoping they overtake us!
    return remainingOpponentsToAct === 0 || !remainingBehindNeedsTricks
      ? { card: sorted[sorted.length - 1] }
      : { card: sorted[0] };
  }

  if (tricksNeeded >= rem) {
    if (winningNonAce.length > 0) {
      const best =
        remainingOpponentsToAct === 0 || !remainingBehindNeedsTricks
          ? winningNonAce[0]
          : winningNonAce[winningNonAce.length - 1];
      return { card: best };
    }
    if (ace) return { card: ace, aceChoice: 'max' };
    return { card: nonAce[0] ?? sorted[0] };
  }

  if (winningNonAce.length > 0) {
    if (remainingOpponentsToAct === 0 || !remainingBehindNeedsTricks) {
      // Guaranteed win right now and need exactly 1 more trick:
      // spend the strongest winning card so our remaining hand is as weak/safe as possible to duck later!
      if (tricksNeeded === 1 && rem >= 2) {
        return { card: winningNonAce[winningNonAce.length - 1] };
      }
      return { card: winningNonAce[0] };
    }

    const masterWin = winningNonAce.find(isMaster);
    if (masterWin) {
      // When we only need 1 trick, burn our HIGHEST master so we don't get stuck winning an extra trick later!
      // When we need >= 2 tricks, cash our LOWEST guaranteed master (not a flimsy non-master that gets overtaken!).
      return {
        card: tricksNeeded >= 2 ? masterWin : winningNonAce[winningNonAce.length - 1],
      };
    }

    const solidCheapWin = winningNonAce.find((c) => {
      const sc = cardScore(c, 'max');
      return sc >= 308 && (remainingOpponentsToAct < 2 || rem < 3 || sc <= 405);
    });
    if (solidCheapWin) {
      return { card: solidCheapWin };
    }

    if (
      tricksNeeded === 1 &&
      rem >= 3 &&
      remainingOpponentsToAct >= 2 &&
      nonAce.length >= 2 &&
      cardScore(nonAce[0], 'max') <= 208
    ) {
      return { card: nonAce[0] };
    }

    const bestWin = winningNonAce[winningNonAce.length - 1];
    // On 2-card endgame needing 1 trick with opponents behind, play strongest winner to lock Trick 1 AND leave weaker duck card!
    if (rem === 2 && tricksNeeded === 1 && winningNonAce.length >= 2) {
      return { card: bestWin };
    }
    if (
      cardScore(bestWin, 'max') < 306 &&
      losingNonAce.length > 0 &&
      cardScore(losingNonAce[0], 'max') <= 204 &&
      rem >= 3
    ) {
      return { card: losingNonAce[0] };
    }
    return { card: winningNonAce[0] };
  }

  if (ace) {
    if (tricksNeeded >= rem) {
      return { card: ace, aceChoice: 'max' };
    }
    // If we ONLY need 1 trick, Asso di Denari alone guarantees it -> shed our highest losing danger card!
    if (tricksNeeded === 1 && losingNonAce.length > 0) {
      const highestLosing = losingNonAce[losingNonAce.length - 1];
      if (cardScore(highestLosing, 'max') >= 206 || rem >= 3) {
        return { card: highestLosing };
      }
    }
    // If we need >= 2 tricks, keep our other strong cards and shed the WEAKEST losing card instead!
    if (tricksNeeded >= 2 && losingNonAce.length > 0) {
      const lowestLosing = losingNonAce[0];
      if (cardScore(lowestLosing, 'max') <= 207) {
        return { card: lowestLosing };
      }
    }
    if (remainingOpponentsToAct === 0 || currentBestScore >= 406) {
      return { card: ace, aceChoice: 'max' };
    }
    return { card: ace, aceChoice: 'max' };
  }

  // Cannot win this trick: if we still need tricks later, keep our strongest remaining card and shed the weakest
  return { card: nonAce[0] ?? sorted[0] };
}

export function computeWorldLikelihood(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  unseenSortedAsc: CardInstance[],
  winProbTable?: Float64Array,
  usedPureUniform: boolean = false
): number {
  // Do not crush the intentional 10% uniform mixture worlds back down to 0.05
  if (usedPureUniform) return 1;
  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const numOpps = Math.max(1, activeCount - 1);
  const table = winProbTable ?? buildUnseenWinProbTable(unseenSortedAsc, numOpps);
  let logLik = 0;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (i === botIdx || p.eliminated || p.declaration === null || hands[i].length === 0) {
      continue;
    }
    const needed = Math.max(0, p.declaration - p.tricksWon);
    let exp = 0;
    const h = hands[i];
    for (let k = 0; k < h.length; k++) {
      const c = h[k];
      if (isAceDenari(c)) {
        exp += needed > 0 ? 0.92 : 0.08;
      } else {
        const dIdx = CARD_ID_TO_DECK_IDX.get(c.id);
        if (dIdx !== undefined) exp += table[dIdx];
      }
    }
    const diff = exp - needed;
    // Dealer is frequently forced off their preferred bid -> softer likelihood penalty
    const coeff = i === state.dealerIndex ? 0.48 : 0.85;
    logLik -= coeff * diff * diff;
  }

  return Math.max(0.05, Math.exp(logLik));
}

export function estimateImplicitDeclarationsFast(
  state: BiscaMatchState,
  hands: CardInstance[][],
  unseenSortedAsc: CardInstance[],
  winProbTable?: Float64Array
): number[] {
  const cardsCount = getCardsForCurrentRound(state);
  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const numOpps = Math.max(1, activeCount - 1);
  const table = winProbTable ?? buildUnseenWinProbTable(unseenSortedAsc, numOpps);

  let declaredSum = 0;
  for (const p of state.players) {
    if (!p.eliminated && p.declaration !== null) {
      declaredSum += p.declaration;
    }
  }
  const remainingTrickBudget = Math.max(0.5, cardsCount * 1.15 - declaredSum);
  const rawEstimates = state.players.map((p, idx) => {
    if (p.eliminated || p.declaration !== null) return 0;
    const h = hands[idx];
    if (h.length === 0) return 0;
    let exp = 0;
    for (let k = 0; k < h.length; k++) {
      const c = h[k];
      if (isAceDenari(c)) {
        exp += h.length >= 2 ? 0.72 : 0.95;
      } else {
        const dIdx = CARD_ID_TO_DECK_IDX.get(c.id);
        if (dIdx !== undefined) exp += table[dIdx];
      }
    }
    return exp;
  });

  const rawSum = rawEstimates.reduce((a, b) => a + b, 0);
  const scale = rawSum > remainingTrickBudget ? remainingTrickBudget / rawSum : 1;

  return state.players.map((p, idx) => {
    if (p.eliminated) return 0;
    if (p.declaration !== null) return p.declaration;
    if (hands[idx].length === 0) return 0;
    return Math.min(cardsCount, Math.max(0, Math.round(rawEstimates[idx] * scale)));
  });
}

export function maxUnseenOpponentScore(
  seenMask: Uint8Array,
  actorHand: CardInstance[]
): number {
  // Temporarily mark actor's hand as seen so only opponents' / dead unseen cards count
  for (let i = 0; i < actorHand.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(actorHand[i].id);
    if (idx !== undefined) seenMask[idx] += 1;
  }
  // FULL_DECK_CATALOG & DECK_SCORES are sorted ascending -> first unseen from 39 down is the exact max!
  let maxScore = -1;
  for (let i = 39; i >= 0; i--) {
    if (seenMask[i] === 0) {
      maxScore = DECK_SCORES[i];
      break;
    }
  }
  for (let i = 0; i < actorHand.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(actorHand[i].id);
    if (idx !== undefined) seenMask[idx] -= 1;
  }
  return maxScore;
}

export function simulateRestOfRound(
  state: BiscaMatchState,
  actorIdx: number,
  evalBotIdx: number,
  initialHands: CardInstance[][],
  initialDecls: number[],
  firstMove: SimCandidate,
  includePostTrickFeatures: boolean,
  useAvanzatoPlayout: boolean = false,
  baseCtx?: SimBaseContext
): {
  botWon: number;
  botDecl: number;
  oppLossSum: number;
  oppEliminations: number;
  oppDroppedToOne: number;
  postFirstTrickBotFeatures: number[] | null;
} {
  const ctx = baseCtx ?? buildSimBaseContext(state);
  const n = state.players.length;
  const eliminated = ctx.eliminated;
  const hands = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const decls = initialDecls;

  // 40-slot mask tracks played cards (count > 0 means already played on table/round)
  const seenMask = new Uint8Array(ctx.baseSeenMask);

  const actorCardIdx = hands[actorIdx].findIndex((c) => c.id === firstMove.card.id);
  if (actorCardIdx >= 0) {
    hands[actorIdx].splice(actorCardIdx, 1);
  }
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  let trickScores: { playerIdx: number; score: number }[] = ctx.baseTrickScores.slice();
  trickScores.push({
    playerIdx: actorIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  const activeTotal = ctx.activeTotal;
  let currentTurn = getNextAliveIdx(eliminated, actorIdx);
  let postFirstTrickBotFeatures: number[] | null = null;

  let maxSteps = 80;
  let trickNumber = 0;

  while (maxSteps-- > 0) {
    while (trickScores.length < activeTotal) {
      const pHand = hands[currentTurn];
      if (pHand.length === 0) {
        break;
      }

      const remOpponents = activeTotal - trickScores.length - 1;
      let behindNeeds = false;
      let anyOppNeeds = false;
      let cursor = currentTurn;
      for (let step = 0; step < remOpponents; step++) {
        cursor = getNextAliveIdx(eliminated, cursor);
        if (won[cursor] < decls[cursor]) behindNeeds = true;
      }
      let totalRemNeed = 0;
      for (let i = 0; i < n; i++) {
        if (!eliminated[i]) {
          const needI = Math.max(0, decls[i] - won[i]);
          totalRemNeed += needI;
          if (i !== currentTurn && needI > 0) {
            anyOppNeeds = true;
          }
        }
      }

      const maxUnseenScore = maxUnseenOpponentScore(seenMask, pHand);
      const move = useAvanzatoPlayout
        ? pickPlayoutMoveAvanzato(
            pHand,
            decls[currentTurn],
            won[currentTurn],
            trickScores,
            maxUnseenScore,
            behindNeeds,
            anyOppNeeds,
            remOpponents,
            Math.max(1, activeTotal - 1),
            totalRemNeed,
            true
          )
        : pickPlayoutMove(
            pHand,
            decls[currentTurn],
            won[currentTurn],
            trickScores,
            maxUnseenScore,
            behindNeeds,
            anyOppNeeds,
            remOpponents,
            true
          );
      const rmIdx = pHand.findIndex((c) => c.id === move.card.id);
      if (rmIdx >= 0) pHand.splice(rmIdx, 1);
      const mDeckIdx = CARD_ID_TO_DECK_IDX.get(move.card.id);
      if (mDeckIdx !== undefined) seenMask[mDeckIdx] = 1;

      trickScores.push({
        playerIdx: currentTurn,
        score: cardScore(move.card, move.aceChoice ?? 'max'),
      });
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
    }

    let winEntry = trickScores[0];
    for (let i = 1; i < trickScores.length; i++) {
      if (trickScores[i].score > winEntry.score) {
        winEntry = trickScores[i];
      }
    }
    if (winEntry && winEntry.playerIdx >= 0) {
      won[winEntry.playerIdx] += 1;
      currentTurn = winEntry.playerIdx;
    }

    trickNumber++;
    if (includePostTrickFeatures && trickNumber === 1 && hands[evalBotIdx].length > 0) {
      const botHand = hands[evalBotIdx];
      for (let i = 0; i < botHand.length; i++) {
        const idx = CARD_ID_TO_DECK_IDX.get(botHand[i].id);
        if (idx !== undefined) seenMask[idx] += 1;
      }
      const botUnseen: CardInstance[] = [];
      for (let i = 0; i < 40; i++) {
        if (seenMask[i] === 0) botUnseen.push(FULL_DECK_CATALOG[i]);
      }
      for (let i = 0; i < botHand.length; i++) {
        const idx = CARD_ID_TO_DECK_IDX.get(botHand[i].id);
        if (idx !== undefined) seenMask[idx] -= 1;
      }

      let oppsWanting = 0;
      let oppDeficit = 0;
      for (let i = 0; i < n; i++) {
        if (!eliminated[i] && i !== evalBotIdx) {
          const d = Math.max(0, decls[i] - won[i]);
          if (d > 0) oppsWanting++;
          oppDeficit += d;
        }
      }
      postFirstTrickBotFeatures = extractPlayFeatures({
        handAfterMove: botHand,
        tricksNeededAfterMove: decls[evalBotIdx] - won[evalBotIdx],
        totalCardsRemainingAfterMove: botHand.length,
        activeOpponents: Math.max(1, activeTotal - 1),
        opponentsStillWanting: oppsWanting,
        totalOppDeficit: oppDeficit,
        unseenPool: botUnseen,
        isLeadingNextLikely: currentTurn === evalBotIdx,
      });
    }

    const anyCardsLeft = hands.some((h, idx) => !eliminated[idx] && h.length > 0);
    if (!anyCardsLeft || hands[evalBotIdx].length === 0) {
      break;
    }

    trickScores = [];
    if (hands[currentTurn].length === 0) {
      const nextWithCards = hands.findIndex((h, idx) => !eliminated[idx] && h.length > 0);
      if (nextWithCards < 0) break;
      currentTurn = nextWithCards;
    }

    const leaderHand = hands[currentTurn];
    const remOppsLead = activeTotal - 1;
    let anyOppNeedsLead = false;
    let totalRemNeedLead = 0;
    for (let i = 0; i < n; i++) {
      if (!eliminated[i]) {
        const needI = Math.max(0, decls[i] - won[i]);
        totalRemNeedLead += needI;
        if (i !== currentTurn && needI > 0) {
          anyOppNeedsLead = true;
        }
      }
    }
    const maxUnseenLead = maxUnseenOpponentScore(seenMask, leaderHand);
    const leadMove = useAvanzatoPlayout
      ? pickPlayoutMoveAvanzato(
          leaderHand,
          decls[currentTurn],
          won[currentTurn],
          trickScores,
          maxUnseenLead,
          anyOppNeedsLead,
          anyOppNeedsLead,
          remOppsLead,
          Math.max(1, activeTotal - 1),
          totalRemNeedLead,
          true
        )
      : pickPlayoutMove(
          leaderHand,
          decls[currentTurn],
          won[currentTurn],
          trickScores,
          maxUnseenLead,
          anyOppNeedsLead,
          anyOppNeedsLead,
          remOppsLead,
          true
        );
    const leadRmIdx = leaderHand.findIndex((c) => c.id === leadMove.card.id);
    if (leadRmIdx >= 0) leaderHand.splice(leadRmIdx, 1);
    const lDeckIdx = CARD_ID_TO_DECK_IDX.get(leadMove.card.id);
    if (lDeckIdx !== undefined) seenMask[lDeckIdx] = 1;

    trickScores.push({
      playerIdx: currentTurn,
      score: cardScore(leadMove.card, leadMove.aceChoice ?? 'max'),
    });
    currentTurn = getNextAliveIdx(eliminated, currentTurn);
  }

  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  for (let i = 0; i < n; i++) {
    if (!eliminated[i] && i !== evalBotIdx) {
      const loss = Math.abs(decls[i] - won[i]);
      oppLossSum += loss;
      if (loss > 0) {
        const livesAfter = state.players[i].lives - loss;
        if (livesAfter <= 0) {
          // When Legge Ivan is still available, ANY player reaching <=0 lives is revived to 1 life (not eliminated)
          if (ivanUnavailable) {
            oppEliminations += 1;
          } else {
            oppDroppedToOne += 1;
          }
        } else if (livesAfter === 1 && state.players[i].lives > 1) {
          oppDroppedToOne += 1;
        }
      }
    }
  }

  return {
    botWon: won[evalBotIdx],
    botDecl: decls[evalBotIdx],
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    postFirstTrickBotFeatures,
  };
}

function scoreRoundOutcome(
  botWon: number,
  botDecl: number,
  botLives: number,
  leggeIvanUsed: boolean,
  oppLossSum: number
): number {
  const diff = Math.abs(botDecl - botWon);
  if (diff === 0) {
    return 14 + oppLossSum * 0.35;
  }
  const fatal = botLives - diff <= 0;
  let penalty = -diff * 12;
  if (fatal) {
    penalty -= leggeIvanUsed ? 95 : 8;
  }
  return penalty + oppLossSum * 0.15;
}

/**
 * Match-aware & survival-aware utility for the new Avanzato engine:
 * values avoiding low-life danger, strongly rewards eliminating rivals,
 * and scales pressure cleanly between bidding and playing.
 */
export function scoreMatchAwareOutcome(
  botWon: number,
  botDecl: number,
  botLives: number,
  leggeIvanUnavailable: boolean,
  oppLossSum: number,
  oppEliminations: number,
  oppDroppedToOne: number,
  isBiddingPhase: boolean
): number {
  const diff = Math.abs(botDecl - botWon);
  // Survival-first match utility: reward hurting/eliminating opponents ONLY as a secondary tie-breaker
  // so the bot never sacrifices its own exact-bid survival rate in 4+ player games.
  const oppTerm = isBiddingPhase
    ? 0
    : oppLossSum * 0.28 + oppEliminations * 1.35 + oppDroppedToOne * 0.28;

  if (diff === 0) {
    return 15 + oppTerm;
  }

  const livesAfter = botLives - diff;
  const fatal = livesAfter <= 0;
  let penalty = -diff * 12.5;
  if (fatal) {
    penalty -= leggeIvanUnavailable ? 112 : 12;
  } else if (livesAfter === 1 && botLives > 1) {
    penalty -= 3.8;
  }
  return penalty + oppTerm * 0.35;
}

/**
 * Exact non-clairvoyant Bayesian inference for 1-card blind rounds (new Avanzato):
 * uses only opponents' visible forehead cards and public declarations to compute
 * the posterior distribution over the bot's own hidden card, plus Bonus Balù utility.
 */
export function chooseBlindDeclarationAvanzato(
  state: BiscaMatchState,
  bot: BiscaMatchState['players'][number],
  alivePlayers: BiscaMatchState['players'],
  forbidden: number | null
): number {
  const opponents = alivePlayers.filter((p) => p.id !== bot.id);
  const oppCards = opponents.flatMap((p) => p.hand);
  const unseen = getUnseenCards(state, oppCards);
  if (unseen.length === 0) {
    return pickNearestValidBid(0, 1, forbidden);
  }

  const unseenScores = unseen.map((c) => (isAceDenari(c) ? 10000 : cardScore(c, 'max')));
  const declaredOpponents = opponents.filter((p) => p.declaration !== null && p.hand.length > 0);

  // Precompute max effective score among opponents OTHER than each declared opponent o
  const oppEffectiveScore = (opp: BiscaMatchState['players'][number]): number => {
    const c = opp.hand[0];
    if (!c) return -20000;
    if (isAceDenari(c)) {
      if (opp.declaration === 0) return -10000;
      return 10000;
    }
    return cardScore(c, 'max');
  };

  let maxOppNonAce = -20000;
  let declaredAceMaxCount = 0;
  let undeclaredAceCount = 0;
  for (const opp of opponents) {
    const c = opp.hand[0];
    if (!c) continue;
    if (isAceDenari(c)) {
      if (opp.declaration === 1) declaredAceMaxCount++;
      else if (opp.declaration === null) undeclaredAceCount++;
    } else {
      const sc = cardScore(c, 'max');
      if (sc > maxOppNonAce) maxOppNonAce = sc;
    }
  }

  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  const fatalIfWrong = bot.lives <= 1;
  const wrongPenalty = -12.5 - (fatalIfWrong ? (ivanUnavailable ? 105 : 10) : 0);
  const baluEligible =
    Boolean(state.rules.bonusLifeOnBlindWin) &&
    alivePlayers.length >= 4 &&
    bot.lives < state.rules.initialLives;
  const win1Reward = 15 + (baluEligible ? 5.2 : 0);
  const win0Reward = 15;

  let evBid1 = 0;
  let evBid0 = 0;
  let totalWeight = 0;

  for (let uIdx = 0; uIdx < unseen.length; uIdx++) {
    const candCard = unseen[uIdx];
    const candIsAce = isAceDenari(candCard);
    const candScoreForOpps = candIsAce ? 10000 : unseenScores[uIdx];

    // Bayesian likelihood given all already-declared opponents who SAW candCard on bot's forehead
    let weight = 1;
    for (const opp of declaredOpponents) {
      const oppCard = opp.hand[0];
      const oppCardScore = isAceDenari(oppCard) ? 10000 : cardScore(oppCard, 'max');

      let maxVisibleToOpp = candScoreForOpps;
      for (const other of opponents) {
        if (other.id === opp.id) continue;
        const sc = oppEffectiveScore(other);
        if (sc > maxVisibleToOpp) maxVisibleToOpp = sc;
      }

      // Count cards in unseenForOpp = (unseen \ {candCard}) U {oppCard} that beat maxVisibleToOpp
      let oppWinningDraws = 0;
      for (let k = 0; k < unseen.length; k++) {
        if (k === uIdx) continue;
        if (isAceDenari(unseen[k]) || unseenScores[k] > maxVisibleToOpp) {
          oppWinningDraws++;
        }
      }
      if (isAceDenari(oppCard) || oppCardScore > maxVisibleToOpp) {
        oppWinningDraws++;
      }

      const oppWinProb = oppWinningDraws / unseen.length;
      const probOppBids1 = 1 / (1 + Math.exp(-6.2 * (oppWinProb - 0.5)));
      const like = opp.declaration === 1 ? probOppBids1 : 1 - probOppBids1;
      weight *= Math.max(0.04, like);
    }

    totalWeight += weight;

    if (candIsAce) {
      // Asso di Denari succeeds on BOTH bid 1 (play MAX) and bid 0 (play MIN)!
      evBid1 += weight * win1Reward;
      evBid0 += weight * win0Reward;
    } else if (declaredAceMaxCount > 0) {
      // An opponent with Asso di Denari already declared 1 -> guaranteed to play MAX and win
      evBid1 += weight * wrongPenalty;
      evBid0 += weight * win0Reward;
    } else {
      const beatsNonAce = unseenScores[uIdx] > maxOppNonAce;
      if (!beatsNonAce) {
        evBid1 += weight * wrongPenalty;
        evBid0 += weight * win0Reward;
      } else if (undeclaredAceCount > 0) {
        // Compute realistic probability that an undeclared Asso di Denari holder bids 1 given the cards they see
        const maxVisibleToAceHolder = Math.max(candScoreForOpps, maxOppNonAce);
        let aceHolderWinningDraws = 1; // their own hidden Asso di Denari
        for (let k = 0; k < unseen.length; k++) {
          if (k === uIdx) continue;
          if (isAceDenari(unseen[k]) || unseenScores[k] > maxVisibleToAceHolder) {
            aceHolderWinningDraws++;
          }
        }
        const aceHolderWinProb = aceHolderWinningDraws / unseen.length;
        const probSingleAceBids1 = 1 / (1 + Math.exp(-6.2 * (aceHolderWinProb - 0.5)));
        const probBotWins = Math.pow(1 - probSingleAceBids1, undeclaredAceCount);
        evBid1 += weight * (probBotWins * win1Reward + (1 - probBotWins) * wrongPenalty);
        evBid0 += weight * ((1 - probBotWins) * win0Reward + probBotWins * wrongPenalty);
      } else {
        evBid1 += weight * win1Reward;
        evBid0 += weight * wrongPenalty;
      }
    }
  }

  // Fallback check if totalWeight degenerated
  if (totalWeight <= 1e-9) {
    return pickNearestValidBid(0, 1, forbidden);
  }
  const preferredBid = evBid1 > evBid0 ? 1 : 0;
  return pickNearestValidBid(preferredBid, 1, forbidden);
}

export function chooseSmartBotDeclaration(
  state: BiscaMatchState,
  botId: string,
  rng: () => number = Math.random
): number {
  const difficulty: BotDifficulty = state.rules.botDifficulty ?? 'intermedio';
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot) return 0;

  if (difficulty === 'maestro') {
    return chooseBiscaMaestroDeclaration(state, botId, rng);
  }

  const cardsCount = getCardsForCurrentRound(state);
  const forbidden = getForbiddenBid(state, botIdx);
  const isBlind = cardsCount === 1;
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const numOpponents = Math.max(1, alivePlayers.length - 1);

  // Blind 1-card evaluation
  if (isBlind) {
    if (difficulty === 'difficile') {
      return chooseBlindDeclarationAvanzato(state, bot, alivePlayers, forbidden);
    }

    const opponents = alivePlayers.filter((p) => p.id !== botId);
    const oppCards = opponents.flatMap((p) => p.hand);
    let maxOppScore = -20000;

    for (const opp of opponents) {
      for (const c of opp.hand) {
        if (isAceDenari(c)) {
          const aceScore = opp.declaration === 0 ? -10000 : 10000;
          if (aceScore > maxOppScore) maxOppScore = aceScore;
        } else {
          const s = cardScore(c, 'max');
          if (s > maxOppScore) maxOppScore = s;
        }
      }
    }

    // Principiante (~1000 ELO): rough by-eye blind read with beginner hesitation mistakes
    if (difficulty === 'principiante') {
      let bid = maxOppScore <= 306 ? 1 : 0;
      if (rng() < 0.29) {
        bid = 1 - bid;
      }
      return pickNearestValidBid(bid, cardsCount, forbidden);
    }

    // Intermedio (~1500 ELO): counts unseen cards beating max visible opponent card
    const unseen = getUnseenCards(state, oppCards);
    const winningDraws = unseen.filter((c) => {
      if (isAceDenari(c)) return true;
      return cardScore(c, 'max') > maxOppScore;
    }).length;
    const winProb = unseen.length > 0 ? winningDraws / unseen.length : 0;

    const declaredOpponents = opponents.filter((p) => p.declaration !== null);
    const declaredOnes = declaredOpponents.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
    let threshold = 0.5;
    if (declaredOnes >= 1) {
      threshold += 0.04;
    } else if (declaredOpponents.length >= Math.ceil(opponents.length / 2)) {
      threshold -= 0.04;
    }
    const bid = winProb + (rng() - 0.5) * 0.24 >= threshold ? 1 : 0;
    return pickNearestValidBid(bid, cardsCount, forbidden);
  }

  // Multi-card round: evaluate legal bids using Self-Play RL BidQNet
  const unseen = getUnseenCards(state, bot.hand);
  const declaredOpponents = alivePlayers.filter((p) => p.id !== botId && p.declaration !== null);
  const othersDeclared = declaredOpponents.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
  const zeroBidders = declaredOpponents.filter((p) => p.declaration === 0).length;

  const actualLeadIdx = state.players[state.leadPlayerIndex]?.eliminated
    ? getNextAliveIdx(
        state.players.map((p) => p.eliminated),
        state.dealerIndex
      )
    : state.leadPlayerIndex;
  const seatOffset = getSeatOffsetFromLeader(state.players, actualLeadIdx, botIdx);
  const isDealer = botIdx === state.dealerIndex;

  const hasAceDenariInHand = bot.hand.some(isAceDenari);
  // Global Bisca rule: a bot holding Asso di Denari NEVER declares 0 unless forced by the dealer
  // restriction (i.e. dealer is forbidden from declaring 1, so 0 vs 2+ is the only legal choice).
  const disallowZeroForAce = hasAceDenariInHand && forbidden !== 1;

  const personalitiesOn = Boolean(state.rules.botPersonalities);
  const personality = personalitiesOn ? getBotPersonalityForName(bot.name) : null;
  // Universal table bid-adaptation: all bots adapt slightly to declared table pressure,
  // while Cotton ('opportunista') adapts significantly more strongly when personalities are enabled.
  // For Avanzato without personalities, keep the extra heuristic gentle because Bayesian rollouts already model opponent bids.
  const tableAdaptStrength = personality
    ? personality.tableAdaptStrength
    : difficulty === 'difficile'
      ? 0.012
      : BASELINE_BOT_TABLE_ADAPT_STRENGTH;
  const expectedShareSoFar =
    declaredOpponents.length > 0
      ? (cardsCount * declaredOpponents.length) / Math.max(2, alivePlayers.length)
      : 0;
  const tableBidPressure =
    declaredOpponents.length > 0 ? othersDeclared - expectedShareSoFar : 0;

  const seedStr = `bid:${state.roundIndex}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${othersDeclared}:${Math.floor(rng() * 1e6)}`;
  const simRng = createMulberry32(hashSeed(seedStr));

  // Principiante (~1000 ELO): intuitive human-beginner heuristic without RL neural net or Monte Carlo search.
  // Still respects universal rules (no unforced 0 with Asso di Denari, mild table adaptation, optional personalities).
  if (difficulty === 'principiante') {
    const oppScale = Math.max(0.78, Math.min(1.22, 3 / Math.max(2, numOpponents)));
    let rawEst = 0;
    for (const c of bot.hand) {
      const sc = cardScore(c, 'max');
      if (isAceDenari(c)) {
        rawEst += 0.98;
      } else if (sc >= 406) {
        rawEst += 0.88 * oppScale;
      } else if (sc >= 402) {
        rawEst += 0.65 * oppScale;
      } else if (sc >= 307) {
        rawEst += 0.52 * oppScale;
      } else if (sc >= 304) {
        rawEst += 0.30 * oppScale;
      } else if (sc >= 208) {
        rawEst += 0.26 * oppScale;
      }
    }

    // Mild universal table pressure & optional personality nudge
    if (Math.abs(tableBidPressure) > 0.4) {
      rawEst += -Math.max(-2.0, Math.min(2.0, tableBidPressure)) * tableAdaptStrength * 2.5;
    }
    if (personality) {
      rawEst += personality.bidAggressionBias * 0.60;
      if (!disallowZeroForAce && personality.zeroBidBias !== 0 && rawEst < 0.95) {
        rawEst -= personality.zeroBidBias * 0.45;
      }
      if (personality.bidVariance > 0) {
        rawEst += (simRng() - 0.5) * 2 * personality.bidVariance * 1.8;
      }
    }
    // Universal forced-dealer rule: with [Asso di Denari, weak non-Ace] and forbidden===1, always bid 0 over reckless 2
    if (hasAceDenariInHand && forbidden === 1 && cardsCount === 2) {
      const nonAceCard = bot.hand.find((c) => !isAceDenari(c));
      if (nonAceCard && cardScore(nonAceCard, 'max') < 306) {
        return 0;
      }
    }

    // Realistic beginner misjudgment calibrated to ~1000 ELO without systematic overbid bias
    rawEst += (simRng() - 0.5) * 2.45;

    const legalBids: number[] = [];
    for (let b = 0; b <= cardsCount; b++) {
      if (forbidden !== null && b === forbidden) continue;
      if (disallowZeroForAce && b === 0) continue;
      legalBids.push(b);
    }
    if (legalBids.length === 0) return 0;

    let bestBid = legalBids[0];
    let bestDist = Infinity;
    for (const b of legalBids) {
      const dist = Math.abs(b - rawEst);
      if (dist < bestDist) {
        bestDist = dist;
        bestBid = b;
      }
    }
    return bestBid;
  }

  const rlScores: { bid: number; rlScore: number }[] = [];
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
    if (disallowZeroForAce && b === 0) continue;
    const rlScore = scoreBidWithRlNet(
      bot.hand,
      cardsCount,
      alivePlayers.length,
      seatOffset,
      isDealer,
      othersDeclared,
      declaredOpponents.length,
      zeroBidders,
      b,
      unseen
    );
    rlScores.push({ bid: b, rlScore });
  }

  rlScores.sort((a, b) => b.rlScore - a.rlScore);
  if (rlScores.length <= 1) {
    return rlScores[0]?.bid ?? 0;
  }

  const computeBidStyleAdjustment = (
    bid: number,
    anchorBid: number,
    bidRng: () => number
  ): number => {
    let adj = 0;
    const diffFromAnchor = bid - anchorBid;

    // 1. Table bid-pressure adaptation (all bots, strongest for Cotton):
    //    Over-declared table (pressure > 0) -> nudge toward lower/safer bids.
    //    Under-declared table (pressure < 0) -> nudge toward claiming unclaimed tricks.
    if (Math.abs(tableBidPressure) > 0.25 && diffFromAnchor !== 0) {
      const clampedPressure = Math.max(-2.5, Math.min(2.5, tableBidPressure));
      adj += -clampedPressure * tableAdaptStrength * Math.sign(diffFromAnchor);
    }

    // 2. Optional personality modifiers (bounded so strong bots never blunder)
    if (personality) {
      if (diffFromAnchor !== 0 && personality.bidAggressionBias !== 0) {
        adj += personality.bidAggressionBias * Math.sign(diffFromAnchor);
      }
      if (bid === 0 && !hasAceDenariInHand && personality.zeroBidBias !== 0) {
        adj += personality.zeroBidBias;
      }
      if (personality.bidVariance > 0) {
        adj += (bidRng() - 0.5) * 2 * personality.bidVariance;
      }
    }
    return adj;
  };

  const unseenSorted = [...unseen].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));
  const simBaseCtx = buildSimBaseContext(state);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, numOpponents);
  const upperBounds = inferTableTrickUpperBounds(state, botIdx);
  const isCloudflareWorkerRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  // New Avanzato ('difficile'): 2-stage progressive racing with stratified hand sampling,
  // upgraded tactical playouts, and survival/elimination-aware scoring
  if (difficulty === 'difficile') {
    // On Cloudflare Workers, focus rollouts on the top 4 RL bid candidates (99.9%+ recall) so
    // the same <4ms CPU budget yields ~3x deeper Monte Carlo accuracy on the real contending bids.
    const allCandidates = isCloudflareWorkerRuntime
      ? rlScores.slice(0, Math.min(4, rlScores.length))
      : rlScores;
    const workerBidWork1 = Math.max(1, allCandidates.length * cardsCount * alivePlayers.length);
    const workerBidWork2 = Math.max(1, Math.min(2, allCandidates.length) * cardsCount * alivePlayers.length);
    const stage1Rollouts = isCloudflareWorkerRuntime
      ? Math.max(8, Math.min(24, Math.floor(850 / workerBidWork1)))
      : 120;
    const stage2Rollouts = isCloudflareWorkerRuntime
      ? Math.max(12, Math.min(36, Math.floor(1050 / workerBidWork2)))
      : 240;

    const rolloutTotals = new Map<number, number>();
    const weightTotals = new Map<number, number>();
    for (const c of allCandidates) {
      rolloutTotals.set(c.bid, 0);
      weightTotals.set(c.bid, 0);
    }

    // On 2-card (always) and 3-card (browser/offline) rounds when bot leads Trick 1,
    // evaluate each bid under its optimal Trick-1 lead.
    const botLeadsShortRound =
      actualLeadIdx === botIdx && (cardsCount === 2 || (!isCloudflareWorkerRuntime && cardsCount === 3));
    const bot2CardLeads = botLeadsShortRound ? listCandidateActions(bot.hand) : null;
    const lead2Totals = bot2CardLeads
      ? new Map<number, number[]>(allCandidates.map((c) => [c.bid, new Array<number>(bot2CardLeads.length).fill(0)]))
      : null;

    const runBidBatch = (batchCandidates: typeof rlScores, count: number) => {
      for (let w = 0; w < count; w++) {
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const baseDecls = estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        const worldW = computeWorldLikelihood(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform
        );
        const dealerNeedsForbiddenCheck =
          cardsCount > 1 &&
          state.dealerIndex >= 0 &&
          state.dealerIndex < baseDecls.length &&
          !state.players[state.dealerIndex].eliminated &&
          state.players[state.dealerIndex].declaration === null &&
          state.dealerIndex !== botIdx;
        let dealerRawEst = 0;
        if (dealerNeedsForbiddenCheck) {
          const dHand = hands[state.dealerIndex];
          for (let k = 0; k < dHand.length; k++) {
            const c = dHand[k];
            if (isAceDenari(c)) {
              dealerRawEst += dHand.length >= 2 ? 0.72 : 0.95;
            } else {
              const dIdx = CARD_ID_TO_DECK_IDX.get(c.id);
              if (dIdx !== undefined) dealerRawEst += winProbTable[dIdx];
            }
          }
        }

        const leaderHand = hands[actualLeadIdx];
        if (leaderHand.length === 0) continue;
        let leaderMaxUnseen = -1;
        for (let p = 0; p < hands.length; p++) {
          if (p === actualLeadIdx || state.players[p].eliminated) continue;
          const oppHand = hands[p];
          if (oppHand.length > 0) {
            // oppHand is sorted ascending -> top card is always the last element
            const sc = cardScore(oppHand[oppHand.length - 1], 'max');
            if (sc > leaderMaxUnseen) leaderMaxUnseen = sc;
          }
        }

        for (const cand of batchCandidates) {
          const b = cand.bid;
          const decls = [...baseDecls];
          decls[botIdx] = b;
          if (dealerNeedsForbiddenCheck) {
            let sumWithoutDealer = 0;
            for (let idx = 0; idx < decls.length; idx++) {
              if (!state.players[idx].eliminated && idx !== state.dealerIndex) {
                sumWithoutDealer += decls[idx];
              }
            }
            const dealerForbidden = cardsCount - sumWithoutDealer;
            if (decls[state.dealerIndex] === dealerForbidden) {
              if (dealerForbidden <= 0) {
                decls[state.dealerIndex] = 1;
              } else if (dealerForbidden >= cardsCount) {
                decls[state.dealerIndex] = Math.max(0, cardsCount - 1);
              } else {
                decls[state.dealerIndex] =
                  dealerRawEst >= dealerForbidden ? dealerForbidden + 1 : dealerForbidden - 1;
              }
            }
          }

          let totalRemNeed = 0;
          let anyOppNeeds = false;
          for (let idx = 0; idx < decls.length; idx++) {
            if (!state.players[idx].eliminated) {
              totalRemNeed += decls[idx];
              if (idx !== actualLeadIdx && decls[idx] > 0) anyOppNeeds = true;
            }
          }
          if (bot2CardLeads && lead2Totals) {
            const arr = lead2Totals.get(b)!;
            for (let lIdx = 0; lIdx < bot2CardLeads.length; lIdx++) {
              const outcome = simulateRestOfRound(
                state,
                actualLeadIdx,
                botIdx,
                hands,
                decls,
                bot2CardLeads[lIdx],
                false,
                true,
                simBaseCtx
              );
              const val = scoreMatchAwareOutcome(
                outcome.botWon,
                b,
                bot.lives,
                ivanUnavailable,
                outcome.oppLossSum,
                outcome.oppEliminations,
                outcome.oppDroppedToOne,
                true
              );
              arr[lIdx] += val * worldW;
            }
            weightTotals.set(b, (weightTotals.get(b) ?? 0) + worldW);
          } else {
            const leadMove = pickPlayoutMoveAvanzato(
              leaderHand,
              decls[actualLeadIdx],
              0,
              [],
              leaderMaxUnseen,
              anyOppNeeds,
              anyOppNeeds,
              numOpponents,
              numOpponents,
              totalRemNeed,
              true
            );
            const outcome = simulateRestOfRound(
              state,
              actualLeadIdx,
              botIdx,
              hands,
              decls,
              leadMove,
              false,
              true,
              simBaseCtx
            );
            const val = scoreMatchAwareOutcome(
              outcome.botWon,
              b,
              bot.lives,
              ivanUnavailable,
              outcome.oppLossSum,
              outcome.oppEliminations,
              outcome.oppDroppedToOne,
              true
            );
            rolloutTotals.set(b, (rolloutTotals.get(b) ?? 0) + val * worldW);
            weightTotals.set(b, (weightTotals.get(b) ?? 0) + worldW);
          }
        }
      }
    };

    const getBidRolloutAvg = (bid: number): number => {
      const denom = Math.max(1e-6, weightTotals.get(bid) ?? 1);
      if (lead2Totals) {
        const arr = lead2Totals.get(bid);
        if (arr && arr.length > 0) {
          let best = -Infinity;
          for (let i = 0; i < arr.length; i++) {
            if (arr[i] > best) best = arr[i];
          }
          return best / denom;
        }
      }
      return (rolloutTotals.get(bid) ?? -Infinity) / denom;
    };

    // Stage 1: evaluate all legal bids
    runBidBatch(allCandidates, stage1Rollouts);

    // Stage 2: focus deep rollouts on top 3 contenders
    const rankedAfterStage1 = [...allCandidates].sort((a, b) => {
      const avgA = getBidRolloutAvg(a.bid);
      const avgB = getBidRolloutAvg(b.bid);
      return avgB / 15 + 0.03 * b.rlScore - (avgA / 15 + 0.03 * a.rlScore);
    });
    const finalistCap = isCloudflareWorkerRuntime ? 2 : 3;
    const finalists = rankedAfterStage1.slice(0, Math.min(finalistCap, rankedAfterStage1.length));
    if (finalists.length > 1) {
      runBidBatch(finalists, stage2Rollouts);
    }

    const rlWeight = 0.03;
    const scoredFinalists = finalists.map((cand) => {
      const avgRollout = getBidRolloutAvg(cand.bid);
      return {
        bid: cand.bid,
        baseCombined: (1 - rlWeight) * (avgRollout / 15) + rlWeight * cand.rlScore,
      };
    });
    // Anchor personality & table-pressure nudges to the post-Stage-2 leader (not stale Stage-1 order)
    let baseBestBid = scoredFinalists[0].bid;
    let bestBaseScore = scoredFinalists[0].baseCombined;
    for (let i = 1; i < scoredFinalists.length; i++) {
      if (scoredFinalists[i].baseCombined > bestBaseScore) {
        bestBaseScore = scoredFinalists[i].baseCombined;
        baseBestBid = scoredFinalists[i].bid;
      }
    }
    let bestBid = baseBestBid;
    let bestCombined = -Infinity;
    for (const item of scoredFinalists) {
      const styleGain = bestBaseScore - item.baseCombined <= 0.32 ? 2.2 : 1.0;
      const combined =
        item.baseCombined + computeBidStyleAdjustment(item.bid, baseBestBid, simRng) * styleGain;
      if (combined > bestCombined) {
        bestCombined = combined;
        bestBid = item.bid;
      }
    }
    return bestBid;
  }

  // Intermedio (~1500 ELO): solid human club-player bidding using the RL Bid Net directly
  // (without Monte Carlo rollout simulation or Bayesian hand inference) plus natural borderline judgment.
  let bestBid = rlScores[0].bid;
  let bestCombined = -Infinity;
  const baseBestBid = rlScores[0].bid;
  const evalCandidates = rlScores.slice(0, Math.min(rlScores.length, 3));

  for (const cand of evalCandidates) {
    // Natural human club-player uncertainty on close bids (~63-65% exact bid rate -> ~1500 ELO)
    const clubNoise = (simRng() - 0.5) * 2.15;
    const combined =
      cand.rlScore +
      clubNoise +
      computeBidStyleAdjustment(cand.bid, baseBestBid, simRng) * 2.4;
    if (combined > bestCombined) {
      bestCombined = combined;
      bestBid = cand.bid;
    }
  }

  return bestBid;
}

export function scoreCandidatesWithDmcQNet(
  state: BiscaMatchState,
  botIdx: number,
  candidates: SimCandidate[],
  unseenPool: CardInstance[],
  currentBestTableScore: number
): number[] {
  const bot = state.players[botIdx];
  const alive = state.players.filter((p) => !p.eliminated);
  const activeOpps = Math.max(1, alive.length - 1);
  const remainingOppsToAct = Math.max(0, alive.length - 1 - state.tableTrick.length);
  const declared = bot.declaration ?? 0;

  let oppsWanting = 0;
  let oppDeficit = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== botIdx && !state.players[i].eliminated) {
      const p = state.players[i];
      const d = p.declaration !== null ? Math.max(0, p.declaration - p.tricksWon) : 1;
      if (d > 0) oppsWanting++;
      oppDeficit += d;
    }
  }

  return candidates.map((cand) => {
    const handAfterMove = bot.hand.filter((c) => c.id !== cand.card.id);
    const effScore = cardScore(cand.card, cand.aceChoice ?? 'max');
    const isLeadingMinAce =
      state.tableTrick.length === 0 && isAceDenari(cand.card) && cand.aceChoice === 'min';
    const willWinNow =
      !isLeadingMinAce && (state.tableTrick.length === 0 || effScore > currentBestTableScore);
    const tricksNeededAfterMove =
      declared - bot.tricksWon - (remainingOppsToAct === 0 && willWinNow ? 1 : 0);

    const feats = extractPlayActionFeatures({
      handAfterMove,
      tricksNeededAfterMove,
      totalCardsRemainingAfterMove: Math.max(1, handAfterMove.length),
      activeOpponents: activeOpps,
      opponentsStillWanting: oppsWanting,
      totalOppDeficit: oppDeficit,
      unseenPool,
      isLeadingNextLikely: willWinNow,
      playedCard: cand.card,
      playedEffectiveScore: effScore,
      isLeadingNow: state.tableTrick.length === 0,
      remainingOpponentsToAct: remainingOppsToAct,
      currentBestTableScore,
    });
    return forwardMlp(PLAY_Q_WEIGHTS, feats)[0];
  });
}

/**
 * Non-clairvoyant Information-Set 2-Ply Endgame evaluation when bot has 3 cards left:
 * finishes Trick 1, records whether bot won or lost Trick 1, and returns the round score
 * for EVERY legal Trick-2 continuation so the caller averages across worlds BEFORE taking max!
 */
export function evaluateInfoSetTrick2Branches(
  state: BiscaMatchState,
  botIdx: number,
  initialHands: CardInstance[][],
  decls: number[],
  firstMove: SimCandidate,
  useAvanzatoPlayout: boolean = false,
  baseCtx?: SimBaseContext
): {
  wonTrick1: boolean;
  branches: { key: string; outcomeScore: number }[];
} {
  const ctx = baseCtx ?? buildSimBaseContext(state);
  const n = state.players.length;
  const eliminated = ctx.eliminated;
  const hands = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const seenMask = new Uint8Array(ctx.baseSeenMask);

  const rmBot = hands[botIdx].findIndex((c) => c.id === firstMove.card.id);
  if (rmBot >= 0) hands[botIdx].splice(rmBot, 1);
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  const trickScores: { playerIdx: number; score: number }[] = ctx.baseTrickScores.slice();
  trickScores.push({
    playerIdx: botIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  const activeTotal = ctx.activeTotal;
  const activeOppsTotal = Math.max(1, activeTotal - 1);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  let currentTurn = getNextAliveIdx(eliminated, botIdx);

  const chooseMove = (
    pHand: CardInstance[],
    decl: number,
    wCount: number,
    tScores: { playerIdx: number; score: number }[],
    maxUnseen: number,
    behindNeeds: boolean,
    anyOppNeeds: boolean,
    remOpps: number,
    totalRemNeed: number
  ) =>
    useAvanzatoPlayout
      ? pickPlayoutMoveAvanzato(
          pHand,
          decl,
          wCount,
          tScores,
          maxUnseen,
          behindNeeds,
          anyOppNeeds,
          remOpps,
          activeOppsTotal,
          totalRemNeed,
          true
        )
      : pickPlayoutMove(pHand, decl, wCount, tScores, maxUnseen, behindNeeds, anyOppNeeds, remOpps, true);

  while (trickScores.length < activeTotal) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) break;
    const remOpps = activeTotal - trickScores.length - 1;
    let behindNeeds = false;
    let anyOppNeeds = false;
    let totalRemNeed = 0;
    let cursor = currentTurn;
    for (let step = 0; step < remOpps; step++) {
      cursor = getNextAliveIdx(eliminated, cursor);
      if (won[cursor] < decls[cursor]) behindNeeds = true;
    }
    for (let i = 0; i < n; i++) {
      if (!eliminated[i]) {
        const needI = Math.max(0, decls[i] - won[i]);
        totalRemNeed += needI;
        if (i !== currentTurn && needI > 0) anyOppNeeds = true;
      }
    }
    const maxUnseen = maxUnseenOpponentScore(seenMask, pHand);
    const mv = chooseMove(
      pHand,
      decls[currentTurn],
      won[currentTurn],
      trickScores,
      maxUnseen,
      behindNeeds,
      anyOppNeeds,
      remOpps,
      totalRemNeed
    );
    const r = pHand.findIndex((c) => c.id === mv.card.id);
    if (r >= 0) pHand.splice(r, 1);
    const mIdx = CARD_ID_TO_DECK_IDX.get(mv.card.id);
    if (mIdx !== undefined) seenMask[mIdx] = 1;
    trickScores.push({ playerIdx: currentTurn, score: cardScore(mv.card, mv.aceChoice ?? 'max') });
    currentTurn = getNextAliveIdx(eliminated, currentTurn);
  }

  let winEntry = trickScores[0];
  for (let i = 1; i < trickScores.length; i++) {
    if (trickScores[i].score > winEntry.score) winEntry = trickScores[i];
  }
  const wonTrick1 = winEntry?.playerIdx === botIdx;
  if (winEntry && winEntry.playerIdx >= 0) {
    won[winEntry.playerIdx] += 1;
    currentTurn = winEntry.playerIdx;
  }

  const t2Scores: { playerIdx: number; score: number }[] = [];
  let t2Guard = activeTotal + 2;
  while (t2Guard-- > 0 && t2Scores.length < activeTotal && currentTurn !== botIdx) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) {
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
      continue;
    }
    const remOpps = activeTotal - t2Scores.length - 1;
    let behindNeeds = false;
    let anyOppNeeds = false;
    let totalRemNeed = 0;
    let cursor = currentTurn;
    for (let step = 0; step < remOpps; step++) {
      cursor = getNextAliveIdx(eliminated, cursor);
      if (won[cursor] < decls[cursor]) behindNeeds = true;
    }
    for (let i = 0; i < n; i++) {
      if (!eliminated[i]) {
        const needI = Math.max(0, decls[i] - won[i]);
        totalRemNeed += needI;
        if (i !== currentTurn && needI > 0) anyOppNeeds = true;
      }
    }
    const maxUnseen = maxUnseenOpponentScore(seenMask, pHand);
    const mv = chooseMove(
      pHand,
      decls[currentTurn],
      won[currentTurn],
      t2Scores,
      maxUnseen,
      behindNeeds,
      anyOppNeeds,
      remOpps,
      totalRemNeed
    );
    const r = pHand.findIndex((c) => c.id === mv.card.id);
    if (r >= 0) pHand.splice(r, 1);
    const mIdx = CARD_ID_TO_DECK_IDX.get(mv.card.id);
    if (mIdx !== undefined) seenMask[mIdx] = 1;
    t2Scores.push({ playerIdx: currentTurn, score: cardScore(mv.card, mv.aceChoice ?? 'max') });
    currentTurn = getNextAliveIdx(eliminated, currentTurn);
  }

  const botNextCandidates = listCandidateActions(hands[botIdx]);
  const branches: { key: string; outcomeScore: number }[] = [];

  for (const c2 of botNextCandidates) {
    const bHands = hands.map((h) => [...h]);
    const bWon = [...won];
    const bSeen = new Uint8Array(seenMask);
    const bScores = [...t2Scores];

    const rBot2 = bHands[botIdx].findIndex((c) => c.id === c2.card.id);
    if (rBot2 >= 0) bHands[botIdx].splice(rBot2, 1);
    const b2Idx = CARD_ID_TO_DECK_IDX.get(c2.card.id);
    if (b2Idx !== undefined) bSeen[b2Idx] = 1;
    bScores.push({ playerIdx: botIdx, score: cardScore(c2.card, c2.aceChoice ?? 'max') });

    let turn2 = getNextAliveIdx(eliminated, botIdx);
    let safety = 40;
    let activeTrick = bScores;

    while (safety-- > 0) {
      while (activeTrick.length < activeTotal) {
        const pHand = bHands[turn2];
        if (pHand.length === 0) break;
        const remOpps = activeTotal - activeTrick.length - 1;
        let behindNeeds = false;
        let anyOppNeeds = false;
        let totalRemNeed = 0;
        let cursor = turn2;
        for (let step = 0; step < remOpps; step++) {
          cursor = getNextAliveIdx(eliminated, cursor);
          if (bWon[cursor] < decls[cursor]) behindNeeds = true;
        }
        for (let i = 0; i < n; i++) {
          if (!eliminated[i]) {
            const needI = Math.max(0, decls[i] - bWon[i]);
            totalRemNeed += needI;
            if (i !== turn2 && needI > 0) anyOppNeeds = true;
          }
        }
        const maxUnseen = maxUnseenOpponentScore(bSeen, pHand);
        const mv = chooseMove(
          pHand,
          decls[turn2],
          bWon[turn2],
          activeTrick,
          maxUnseen,
          behindNeeds,
          anyOppNeeds,
          remOpps,
          totalRemNeed
        );
        const rm = pHand.findIndex((c) => c.id === mv.card.id);
        if (rm >= 0) pHand.splice(rm, 1);
        const mIdx = CARD_ID_TO_DECK_IDX.get(mv.card.id);
        if (mIdx !== undefined) bSeen[mIdx] = 1;
        activeTrick.push({ playerIdx: turn2, score: cardScore(mv.card, mv.aceChoice ?? 'max') });
        turn2 = getNextAliveIdx(eliminated, turn2);
      }

      let w2 = activeTrick[0];
      for (let i = 1; i < activeTrick.length; i++) {
        if (activeTrick[i].score > w2.score) w2 = activeTrick[i];
      }
      if (w2 && w2.playerIdx >= 0) {
        bWon[w2.playerIdx] += 1;
        turn2 = w2.playerIdx;
      }
      if (bHands[botIdx].length === 0) break;
      activeTrick = [];
    }

    let oppLossSum = 0;
    let oppEliminations = 0;
    let oppDroppedToOne = 0;
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== botIdx) {
        const loss = Math.abs(decls[i] - bWon[i]);
        oppLossSum += loss;
        if (useAvanzatoPlayout && loss > 0) {
          const livesAfter = state.players[i].lives - loss;
          if (livesAfter <= 0) {
            if (ivanUnavailable) {
              oppEliminations += 1;
            } else {
              oppDroppedToOne += 1;
            }
          } else if (livesAfter === 1 && state.players[i].lives > 1) {
            oppDroppedToOne += 1;
          }
        }
      }
    }
    const outcomeScore = useAvanzatoPlayout
      ? scoreMatchAwareOutcome(
          bWon[botIdx],
          decls[botIdx],
          state.players[botIdx].lives,
          ivanUnavailable,
          oppLossSum,
          oppEliminations,
          oppDroppedToOne,
          false
        )
      : scoreRoundOutcome(
          bWon[botIdx],
          decls[botIdx],
          state.players[botIdx].lives,
          ivanUnavailable,
          oppLossSum
        );
    branches.push({
      key: `${c2.card.id}:${c2.aceChoice ?? ''}`,
      outcomeScore,
    });
  }

  return { wonTrick1, branches };
}

function getAiCardHierarchyIndex(
  card: CardInstance,
  aceChoice?: AceDenariChoice
): number {
  if (isAceDenari(card)) {
    return (aceChoice ?? 'max') === 'max' ? 40 : 0;
  }
  if (card.suit === 'denari') {
    return 30 + (card.rank - 1);
  }
  const base =
    card.suit === 'bastoni' ? 0 : card.suit === 'spade' ? 10 : 20;
  return base + card.rank;
}

export interface DifficileTrapEvaluation {
  immediateBonus: number;
  aceHoldAdjustment: number;
  causesPiccionato: boolean;
  causesAttonnato: boolean;
}

export function evaluateDifficileTrapOpportunity(
  state: BiscaMatchState,
  botIdx: number,
  cand: { card: CardInstance; aceChoice?: AceDenariChoice },
  unseenPool?: CardInstance[]
): DifficileTrapEvaluation {
  const bot = state.players[botIdx];
  if (!bot) {
    return {
      immediateBonus: 0,
      aceHoldAdjustment: 0,
      causesPiccionato: false,
      causesAttonnato: false,
    };
  }

  const unseen = unseenPool ?? getUnseenCards(state, bot.hand);
  const unseenIds = new Set(unseen.map((c) => c.id));
  const declared = bot.declaration ?? 0;
  const needsTricks = bot.tricksWon < declared;

  const effScore = cardScore(cand.card, cand.aceChoice ?? 'max');
  const candHier = getAiCardHierarchyIndex(cand.card, cand.aceChoice);

  const eliminated = state.players.map((p) => p.eliminated);
  const activeCount = eliminated.filter((e) => !e).length;
  const remainingOppsToAct = Math.max(0, activeCount - 1 - state.tableTrick.length);
  const botIsLastInTrick = remainingOppsToAct === 0;

  let anyBehindNeeds = false;
  let cursor = botIdx;
  for (let step = 0; step < remainingOppsToAct; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    const opp = state.players[cursor];
    if (opp && !opp.eliminated && opp.declaration !== null && opp.tricksWon < opp.declaration) {
      anyBehindNeeds = true;
    }
  }

  let higherUnseenCount = 0;
  for (let i = 0; i < unseen.length; i++) {
    if (cardScore(unseen[i], 'max') > effScore) {
      higherUnseenCount++;
    }
  }

  let immediateBonus = 0;
  let causesPiccionato = false;
  let causesAttonnato = false;

  if (state.tableTrick.length > 0) {
    const currentTrickCardIds = new Set(state.tableTrick.map((t) => t.card.id));
    const earlierPlayedHierIndices = new Set<number>();
    for (const prevCard of state.playedInRound ?? []) {
      if (!currentTrickCardIds.has(prevCard.id)) {
        earlierPlayedHierIndices.add(getAiCardHierarchyIndex(prevCard));
      }
    }

    let currentBestPlay = state.tableTrick[0];
    let currentBestScore = cardScore(currentBestPlay.card, currentBestPlay.aceChoice ?? 'max');
    for (let i = 1; i < state.tableTrick.length; i++) {
      const play = state.tableTrick[i];
      const sc = cardScore(play.card, play.aceChoice ?? 'max');
      if (sc > currentBestScore) {
        currentBestScore = sc;
        currentBestPlay = play;
      }
    }

    if (effScore > currentBestScore) {
      const winCertainty =
        botIsLastInTrick || higherUnseenCount === 0
          ? 1
          : higherUnseenCount <= 2
            ? 0.78
            : higherUnseenCount <= 5
              ? 0.55
              : 0.3;

      for (const play of state.tableTrick) {
        const victim = state.players.find((p) => p.id === play.playerId);
        if (!victim || victim.id === bot.id || victim.eliminated || victim.declaration === null) {
          continue;
        }
        const neededBefore = victim.declaration - victim.tricksWon;
        const tricksRemIncludingThis = victim.hand.length + 1;
        if (neededBefore <= 0 || neededBefore > tricksRemIncludingThis) {
          continue;
        }
        const urgency = neededBefore === tricksRemIncludingThis ? 1.25 : 1;
        const oppHier = getAiCardHierarchyIndex(play.card, play.aceChoice);

        if (
          isAceDenari(cand.card) &&
          (cand.aceChoice ?? 'max') === 'max' &&
          isAceTrapUniqueRemaining(oppHier, 'up', earlierPlayedHierIndices)
        ) {
          causesPiccionato = true;
          immediateBonus += 2.6 * winCertainty * urgency;
        } else if (
          !isAceDenari(cand.card) &&
          isAttonnatoAdjacentRemaining(oppHier, candHier, 'up', earlierPlayedHierIndices)
        ) {
          causesAttonnato = true;
          immediateBonus += 1.65 * winCertainty * urgency;
        }
      }
    } else {
      const winVictim = state.players.find((p) => p.id === currentBestPlay.playerId);
      if (
        winVictim &&
        winVictim.id !== bot.id &&
        !winVictim.eliminated &&
        winVictim.declaration !== null &&
        winVictim.tricksWon === winVictim.declaration
      ) {
        let higherThanWinnerUnseen = 0;
        for (let i = 0; i < unseen.length; i++) {
          if (cardScore(unseen[i], 'max') > currentBestScore) {
            higherThanWinnerUnseen++;
          }
        }
        const holdCertainty = botIsLastInTrick
          ? 1
          : !anyBehindNeeds
            ? 0.9
            : higherThanWinnerUnseen === 0
              ? 0.95
              : higherThanWinnerUnseen <= 4
                ? 0.72
                : 0.35;
        const winnerHier = getAiCardHierarchyIndex(currentBestPlay.card, currentBestPlay.aceChoice);

        if (
          isAceDenari(cand.card) &&
          cand.aceChoice === 'min' &&
          isAceTrapUniqueRemaining(winnerHier, 'down', earlierPlayedHierIndices)
        ) {
          causesPiccionato = true;
          immediateBonus += 2.6 * holdCertainty;
        } else if (
          !isAceDenari(cand.card) &&
          isAttonnatoAdjacentRemaining(winnerHier, candHier, 'down', earlierPlayedHierIndices)
        ) {
          causesAttonnato = true;
          immediateBonus += 1.65 * holdCertainty;
        }
      }
    }
  }

  let aceHoldAdjustment = 0;
  if (isAceDenari(cand.card) && !causesPiccionato) {
    const canWaitForPiccionato =
      (needsTricks && unseenIds.has('denari-10')) ||
      (!needsTricks && unseenIds.has('bastoni-1'));
    aceHoldAdjustment = canWaitForPiccionato ? -0.35 : -0.04;
  }

  return {
    immediateBonus,
    aceHoldAdjustment,
    causesPiccionato,
    causesAttonnato,
  };
}

interface AceSabotageEval {
  sabotageCount: number;
  immediateBonus: number;
  holdPenalty: number;
}

/**
 * Evaluates universal Bisca Asso di Denari endgame strategy for ALL bots:
 * - Hold Asso di Denari for late/final tricks rather than wasting it early.
 * - Use it to sabotage ("attonnare") as many opponents as possible (at least 1 when viable):
 *   - As 'max': steal a trick that 1+ opponents on the table committed to / desperately need.
 *   - As 'min': duck beneath an already-satisfied opponent so they are forced to take an unwanted trick.
 */
export function evaluateAceDenariEndgameSabotage(
  state: BiscaMatchState,
  botIdx: number,
  cand: { card: CardInstance; aceChoice?: AceDenariChoice },
  unseen: readonly CardInstance[]
): AceSabotageEval {
  if (!isAceDenari(cand.card)) {
    return { sabotageCount: 0, immediateBonus: 0, holdPenalty: 0 };
  }
  const bot = state.players[botIdx];
  if (!bot) {
    return { sabotageCount: 0, immediateBonus: 0, holdPenalty: 0 };
  }

  const choice: AceDenariChoice = cand.aceChoice ?? 'max';
  const aliveCount = state.players.filter((p) => !p.eliminated).length;
  const remainingOppsToAct = Math.max(0, aliveCount - 1 - state.tableTrick.length);
  const botIsLastInTrick = remainingOppsToAct === 0;

  let sabotageCount = 0;
  let immediateBonus = 0;

  if (state.tableTrick.length > 0) {
    let currentBestPlay = state.tableTrick[0];
    let currentBestScore = cardScore(currentBestPlay.card, currentBestPlay.aceChoice ?? 'max');
    for (let i = 1; i < state.tableTrick.length; i++) {
      const play = state.tableTrick[i];
      const sc = cardScore(play.card, play.aceChoice ?? 'max');
      if (sc > currentBestScore) {
        currentBestScore = sc;
        currentBestPlay = play;
      }
    }

    if (choice === 'max') {
      // Ace = 11 wins the trick unconditionally! Count opponents on the table who get hurt.
      for (const play of state.tableTrick) {
        const opp = state.players.find((p) => p.id === play.playerId);
        if (!opp || opp.id === bot.id || opp.eliminated || opp.declaration === null) continue;
        const neededBefore = opp.declaration - opp.tricksWon;
        const tricksRemIncludingThis = opp.hand.length + 1;
        if (neededBefore <= 0 || neededBefore > tricksRemIncludingThis) continue;

        const playScore = cardScore(play.card, play.aceChoice ?? 'max');
        const isCurrentWinner = play.playerId === currentBestPlay.playerId;
        const isFatalMiss = neededBefore === tricksRemIncludingThis;
        // Count every opponent fatally sunk by losing this trick, plus the current trick leader trying to win
        if (isFatalMiss) {
          sabotageCount += 1;
          immediateBonus += isCurrentWinner ? 2.8 : 2.1;
        } else if (isCurrentWinner && playScore >= 306) {
          sabotageCount += 1;
          immediateBonus += 1.65;
        }
      }
      // Extra reward when sinking multiple opponents in a single Ace strike ("più sono meglio è")
      if (sabotageCount >= 2) {
        immediateBonus += (sabotageCount - 1) * 1.1;
      }
    } else {
      // Ace = 0 ('min'): check if the current trick winner is ALREADY satisfied and forced to bust!
      const winVictim = state.players.find((p) => p.id === currentBestPlay.playerId);
      if (
        winVictim &&
        winVictim.id !== bot.id &&
        !winVictim.eliminated &&
        winVictim.declaration !== null &&
        winVictim.tricksWon === winVictim.declaration
      ) {
        let higherUnseen = 0;
        for (let i = 0; i < unseen.length; i++) {
          if (cardScore(unseen[i], 'max') > currentBestScore) {
            higherUnseen += 1;
          }
        }
        const holdCertainty = botIsLastInTrick
          ? 1
          : higherUnseen === 0
            ? 0.95
            : higherUnseen <= 3
              ? 0.72
              : 0.35;
        sabotageCount = 1;
        immediateBonus += 2.6 * holdCertainty;
      }
    }
  }

  // Endgame holding: keep Asso di Denari for the final tricks ONLY when the bot can safely do so
  // without compromising its own exact bid (never as an absolute rule).
  let holdPenalty = 0;
  const botNeeded = (bot.declaration ?? 0) - bot.tricksWon;
  const mustWinAllRemaining = botNeeded >= bot.hand.length;
  if (bot.hand.length >= 2 && sabotageCount === 0 && !mustWinAllRemaining) {
    if (bot.hand.length >= 4) {
      holdPenalty = 1.15;
    } else if (bot.hand.length === 3) {
      holdPenalty = 0.85;
    } else {
      holdPenalty = 0.5;
    }
    // Leading the trick with Ace of Denari gives opponents zero chance to fall into a trap
    if (state.tableTrick.length === 0) {
      holdPenalty += 0.25;
    }
  }

  return { sabotageCount, immediateBonus, holdPenalty };
}

export function chooseSmartBotPlay(
  state: BiscaMatchState,
  botId: string
): { cardId: string; aceChoice?: AceDenariChoice } {
  const difficulty: BotDifficulty = state.rules.botDifficulty ?? 'intermedio';
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot || bot.hand.length === 0) {
    throw new Error('Bot has no cards');
  }

  const legal = bot.hand;
  const declared = bot.declaration ?? 0;
  const needsTricks = bot.tricksWon < declared;

  if (legal.length === 1) {
    const only = legal[0];
    if (isAceDenari(only)) {
      const canHitExactWithMax = bot.tricksWon + 1 === declared;
      const canHitExactWithMin = bot.tricksWon === declared;
      if (canHitExactWithMax) {
        return { cardId: only.id, aceChoice: 'max' };
      }
      if (canHitExactWithMin) {
        return { cardId: only.id, aceChoice: 'min' };
      }
      // Already busted either way on the final trick: pick whichever Ace choice sabotages MORE opponents!
      const unseenFinal = getUnseenCards(state, bot.hand);
      const maxEval = evaluateAceDenariEndgameSabotage(
        state,
        botIdx,
        { card: only, aceChoice: 'max' },
        unseenFinal
      );
      const minEval = evaluateAceDenariEndgameSabotage(
        state,
        botIdx,
        { card: only, aceChoice: 'min' },
        unseenFinal
      );
      if (maxEval.immediateBonus !== minEval.immediateBonus) {
        return {
          cardId: only.id,
          aceChoice: maxEval.immediateBonus > minEval.immediateBonus ? 'max' : 'min',
        };
      }
      return { cardId: only.id, aceChoice: needsTricks ? 'max' : 'min' };
    }
    return { cardId: only.id };
  }

  if (difficulty === 'maestro') {
    return chooseBiscaMaestroPlay(state, botId);
  }

  const candidates = listCandidateActions(legal);
  const unseen = getUnseenCards(state, bot.hand);
  const unseenSorted = [...unseen].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));

  const currentBestScore =
    state.tableTrick.length > 0
      ? Math.max(...state.tableTrick.map((t) => cardScore(t.card, t.aceChoice ?? 'max')))
      : -20000;

  // Calibrated 3-tier play architecture:
  // 'principiante' (~1000 ELO) -> Greedy human-beginner heuristic (no Monte Carlo, no RL/DMC, keeps Asso di Denari rules)
  // 'intermedio'   (~1500 ELO) -> Natural club-player tactical heuristic + RL bid net (no Monte Carlo, no 2-ply, no DMC)
  // 'difficile'    (~2000 ELO) -> Full Avanzato (stratified Bayesian sampling, 2-ply Info-Set Expectimax on 2..6 cards, DMC Q-Net, traps)
  const tableKey = state.tableTrick.map((t) => `${t.playerId}:${t.card.id}`).join('|');
  const seedStr = `play:${state.roundIndex}:${state.playedInRound?.length ?? 0}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${declared}:${bot.tricksWon}:${tableKey}`;
  const simRng = createMulberry32(hashSeed(seedStr));

  if (difficulty === 'principiante') {
    const personality = state.rules.botPersonalities ? getBotPersonalityForName(bot.name) : null;
    const nonAce = legal.filter((c) => !isAceDenari(c));
    const ace = legal.find((c) => isAceDenari(c));
    const mustWinAll = declared - bot.tricksWon >= legal.length;

    // Universal Asso di Denari sabotage check even for beginners when a clear trap is right on the table
    if (ace && state.tableTrick.length > 0) {
      const preferredChoice: AceDenariChoice = needsTricks ? 'max' : 'min';
      const sab = evaluateAceDenariEndgameSabotage(
        state,
        botIdx,
        { card: ace, aceChoice: preferredChoice },
        unseen
      );
      const sabProb = personality && personality.sabotageMultiplier > 1.2 ? 0.95 : 0.7;
      if (sab.sabotageCount > 0 && (sab.sabotageCount >= 2 || legal.length <= 2 || simRng() < sabProb)) {
        return { cardId: ace.id, aceChoice: preferredChoice };
      }
    }

    // Hold Asso di Denari for endgame when safe, except when ducking with no lower non-Ace card
    const hasSafeDuckNonAce =
      !needsTricks &&
      state.tableTrick.length > 0 &&
      nonAce.some((c) => cardScore(c, 'max') < currentBestScore);
    const mustDuckWithAce =
      Boolean(ace) && !needsTricks && state.tableTrick.length > 0 && !hasSafeDuckNonAce;
    const pool =
      ace && nonAce.length > 0 && !mustWinAll && !mustDuckWithAce ? nonAce : legal;
    const sortedPool = [...pool].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));

    let remainingOppNeedPri = 0;
    if (personality?.id === 'opportunista') {
      for (let p = 0; p < state.players.length; p++) {
        if (p !== botIdx && !state.players[p].eliminated && state.players[p].declaration !== null) {
          remainingOppNeedPri += Math.max(0, state.players[p].declaration! - state.players[p].tricksWon);
        }
      }
    }
    const saturatedPri = remainingOppNeedPri > legal.length;

    let chosenCard = sortedPool[0];
    if (needsTricks) {
      if (state.tableTrick.length === 0) {
        if (personality && personality.proactiveMidPlayBias >= 0.18 && sortedPool.length >= 3 && simRng() < 0.55) {
          chosenCard = sortedPool[Math.floor(sortedPool.length / 2)];
        } else {
          const topLeadProb = personality
            ? personality.earlyLeadTempoBias > 0.0005
              ? 0.56
              : personality.earlyLeadTempoBias < -0.0004
                ? 0.30
                : personality.id === 'opportunista' && !saturatedPri
                  ? 0.52
                  : 0.45
            : 0.45;
          chosenCard =
            simRng() < topLeadProb
              ? sortedPool[sortedPool.length - 1]
              : sortedPool[Math.floor(simRng() * sortedPool.length)];
        }
      } else {
        const beating = sortedPool.filter((c) => cardScore(c, 'max') > currentBestScore);
        if (beating.length > 0) {
          // 46% minimal winning card, 54% overspend a higher winning card or misread
          chosenCard =
            simRng() < 0.46
              ? beating[0]
              : sortedPool[Math.floor(simRng() * sortedPool.length)];
        } else {
          chosenCard =
            simRng() < 0.49
              ? sortedPool[0]
              : sortedPool[Math.floor(simRng() * sortedPool.length)];
        }
      }
    } else {
      if (state.tableTrick.length === 0) {
        const lowLeadProb =
          personality && (personality.earlyLeadTempoBias < -0.0004 || (personality.id === 'opportunista' && saturatedPri))
            ? 0.62
            : 0.47;
        chosenCard =
          simRng() < lowLeadProb
            ? sortedPool[0]
            : sortedPool[Math.floor(simRng() * sortedPool.length)];
      } else {
        const losing = sortedPool.filter((c) => cardScore(c, 'max') < currentBestScore);
        if (losing.length > 0) {
          // 48% highest losing card, 52% suboptimal discard
          chosenCard = simRng() < 0.48 ? losing[losing.length - 1] : sortedPool[Math.floor(simRng() * sortedPool.length)];
        } else {
          chosenCard =
            simRng() < 0.49
              ? sortedPool[0]
              : sortedPool[Math.floor(simRng() * sortedPool.length)];
        }
      }
    }

    if (isAceDenari(chosenCard)) {
      return { cardId: chosenCard.id, aceChoice: needsTricks ? 'max' : 'min' };
    }
    return { cardId: chosenCard.id };
  }

  // Intermedio (~1500 ELO): natural club-player tactical heuristic WITHOUT Monte Carlo search,
  // 2-ply expectimax, DMC Q-Net, or Bayesian hand inference.
  // Executes universal Asso di Denari endgame hold & sabotage cleanly while playing solid club Bisca.
  if (difficulty === 'intermedio') {
    const personality = state.rules.botPersonalities ? getBotPersonalityForName(bot.name) : null;
    const nonAce = legal.filter((c) => !isAceDenari(c));
    const ace = legal.find((c) => isAceDenari(c));
    const tricksNeeded = declared - bot.tricksWon;
    const mustWinAll = tricksNeeded >= legal.length;

    // 1. Universal Asso di Denari endgame sabotage check
    if (ace && state.tableTrick.length > 0) {
      const preferredChoice: AceDenariChoice = needsTricks ? 'max' : 'min';
      const sab = evaluateAceDenariEndgameSabotage(
        state,
        botIdx,
        { card: ace, aceChoice: preferredChoice },
        unseen
      );
      const minBonusThresh = personality && personality.sabotageMultiplier > 1.2 ? 1.1 : 1.5;
      if (sab.sabotageCount > 0 && (sab.sabotageCount >= 2 || legal.length <= 2 || sab.immediateBonus >= minBonusThresh)) {
        return { cardId: ace.id, aceChoice: preferredChoice };
      }
    }

    // 2. Hold Asso di Denari for endgame when safe (non-Ace cards available and not forced to win all)
    const pool = ace && nonAce.length > 0 && !mustWinAll ? nonAce : legal;
    const sortedPool = [...pool].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));

    let remainingOppNeedInt = 0;
    if (personality?.id === 'opportunista') {
      for (let p = 0; p < state.players.length; p++) {
        if (p !== botIdx && !state.players[p].eliminated && state.players[p].declaration !== null) {
          remainingOppNeedInt += Math.max(0, state.players[p].declaration! - state.players[p].tricksWon);
        }
      }
    }
    const saturatedInt = remainingOppNeedInt > legal.length;

    // Occasional natural club-player tactical imprecision on non-trivial multi-card tricks
    const isSharpClubMove = legal.length <= 2 || simRng() < 0.55;
    let chosenCard = sortedPool[0];

    if (needsTricks) {
      if (state.tableTrick.length === 0) {
        const topCard = sortedPool[sortedPool.length - 1];
        const highThresh = personality && personality.earlyLeadTempoBias < -0.0004 ? 308 : 406;
        const skipConserveDavy =
          personality && personality.earlyLeadTempoBias > 0.0005 && simRng() < 0.5;
        const conserveTopMaster =
          !mustWinAll &&
          !skipConserveDavy &&
          sortedPool.length >= 3 &&
          tricksNeeded < sortedPool.length &&
          cardScore(topCard, 'max') >= highThresh;
        if (conserveTopMaster) {
          // Club player conserves a high master early and probes with a lower/mid card
          chosenCard = isSharpClubMove
            ? sortedPool[Math.floor((sortedPool.length - 1) / 2)]
            : sortedPool[0];
        } else if (isSharpClubMove) {
          const preferMid =
            personality && personality.proactiveMidPlayBias > 0 && sortedPool.length >= 3 && simRng() < 0.45;
          chosenCard = preferMid
            ? sortedPool[Math.floor(sortedPool.length / 2)]
            : topCard;
        } else {
          chosenCard = sortedPool[Math.max(0, sortedPool.length - 2)];
        }
      } else {
        const beating = sortedPool.filter((c) => cardScore(c, 'max') > currentBestScore);
        if (beating.length > 0) {
          // Barbossa ('spietato') also spots immediate adjacent Attonnato strikes among winning cards
          let trapPick: CardInstance | null = null;
          if (personality && personality.sabotageMultiplier > 1.2) {
            const earlierHier = new Set<number>(
              (state.playedInRound ?? [])
                .filter((c) => !state.tableTrick.some((t) => t.card.id === c.id))
                .map((c) => getAiCardHierarchyIndex(c))
            );
            for (const candWin of beating) {
              const candH = getAiCardHierarchyIndex(candWin);
              for (const tp of state.tableTrick) {
                const opp = state.players.find((pl) => pl.id === tp.playerId);
                if (opp && !opp.eliminated && opp.declaration !== null && opp.tricksWon < opp.declaration) {
                  if (isAttonnatoAdjacentRemaining(getAiCardHierarchyIndex(tp.card, tp.aceChoice), candH, 'up', earlierHier)) {
                    trapPick = candWin;
                    break;
                  }
                }
              }
              if (trapPick) break;
            }
          }
          // Always play minimal winning card when conserving a high Denari master on partial follows
          const highTop = beating[beating.length - 1];
          const shouldConserveHigh = beating.length >= 2 && cardScore(highTop, 'max') >= 406;
          chosenCard =
            trapPick ??
            (isSharpClubMove || shouldConserveHigh
              ? beating[0]
              : beating[Math.min(beating.length - 1, 1)]);
        } else {
          chosenCard = isSharpClubMove
            ? sortedPool[0]
            : sortedPool[Math.min(sortedPool.length - 1, 1)];
        }
      }
    } else {
      if (state.tableTrick.length === 0) {
        if (personality?.id === 'opportunista' && !saturatedInt && sortedPool.length >= 3) {
          chosenCard = sortedPool[Math.floor(sortedPool.length / 2)];
        } else if (personality && personality.earlyLeadTempoBias < -0.0004) {
          chosenCard = sortedPool[0];
        } else {
          chosenCard = isSharpClubMove
            ? sortedPool[0]
            : sortedPool[Math.min(sortedPool.length - 1, 1)];
        }
      } else {
        const losing = sortedPool.filter((c) => cardScore(c, 'max') < currentBestScore);
        if (losing.length > 0) {
          // Club player sheds highest safe losing card most of the time
          chosenCard = isSharpClubMove
            ? losing[losing.length - 1]
            : losing[Math.max(0, losing.length - 2)];
        } else {
          // Forced to beat the trick: if holding Asso di Denari we can safely play Ace MIN!
          if (ace) {
            return { cardId: ace.id, aceChoice: 'min' };
          }
          chosenCard = isSharpClubMove
            ? sortedPool[0]
            : sortedPool[Math.min(sortedPool.length - 1, 1)];
        }
      }
    }

    if (isAceDenari(chosenCard)) {
      return { cardId: chosenCard.id, aceChoice: needsTricks ? 'max' : 'min' };
    }
    return { cardId: chosenCard.id };
  }

  const isNewAvanzato = difficulty === 'difficile';
  const hasAdvancedFeatures = isNewAvanzato;

  const dmcQValues = isNewAvanzato
    ? scoreCandidatesWithDmcQNet(state, botIdx, candidates, unseenSorted, currentBestScore)
    : [];

  const isCloudflareWorkerRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  const simBaseCtx = buildSimBaseContext(state);
  const activeAliveCount = Math.max(2, simBaseCtx.activeTotal);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeAliveCount - 1));
  const upperBounds = inferTableTrickUpperBounds(state, botIdx);

  // In PLAYING phase all declarations are already known; avoid recomputing inside every rollout
  const allDeclarationsKnown = state.players.every((p) => p.eliminated || p.declaration !== null);
  const knownDecls = allDeclarationsKnown
    ? state.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0))
    : null;
  if (knownDecls) {
    knownDecls[botIdx] = declared;
  }

  const rlPlayBonusScale = isNewAvanzato ? 0.48 : 0;
  const dmcQScale = isNewAvanzato ? 0.22 : 0;

  const avgRollouts = new Array<number>(candidates.length).fill(-Infinity);
  const baseScores = new Array<number>(candidates.length).fill(-Infinity);
  let maxRollout = -Infinity;
  let maxBaseScore = -Infinity;
  let eligibleCandidateIndices: number[] | null = null;

  if (isNewAvanzato) {
    // Exact Information-Set 2-Ply Expectimax on BOTH 2-card and 3-card endgames (bounded on Cloudflare Workers)
    const useInfoSet2Ply =
      (legal.length === 2 || legal.length === 3) &&
      (!isCloudflareWorkerRuntime || activeAliveCount <= 5);

    if (useInfoSet2Ply) {
      const worker2PlyWork = Math.max(1, candidates.length * activeAliveCount * (legal.length === 2 ? 1.8 : 2.5));
      const rollouts = isCloudflareWorkerRuntime
        ? Math.max(14, Math.min(56, Math.floor(900 / worker2PlyWork)))
        : legal.length === 2
          ? 320
          : 280;
      const wonBuckets = candidates.map(() => new Map<string, number>());
      const lostBuckets = candidates.map(() => new Map<string, number>());
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;

        const worldW = computeWorldLikelihood(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform
        );
        totalWorldWeight += worldW;

        for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
          const res = evaluateInfoSetTrick2Branches(
            state,
            botIdx,
            hands,
            decls,
            candidates[cIdx],
            true,
            simBaseCtx
          );
          const bucket = res.wonTrick1 ? wonBuckets[cIdx] : lostBuckets[cIdx];
          for (const br of res.branches) {
            bucket.set(br.key, (bucket.get(br.key) ?? 0) + br.outcomeScore * worldW);
          }
        }
      }

      const denom = Math.max(1e-6, totalWorldWeight);
      for (let i = 0; i < candidates.length; i++) {
        let bestWon = 0;
        if (wonBuckets[i].size > 0) {
          bestWon = -Infinity;
          for (const v of wonBuckets[i].values()) {
            if (v > bestWon) bestWon = v;
          }
        }
        let bestLost = 0;
        if (lostBuckets[i].size > 0) {
          bestLost = -Infinity;
          for (const v of lostBuckets[i].values()) {
            if (v > bestLost) bestLost = v;
          }
        }
        const avgRollout = (bestWon + bestLost) / denom;
        const baseScore = avgRollout + dmcQValues[i] * dmcQScale;
        avgRollouts[i] = avgRollout;
        baseScores[i] = baseScore;
        if (avgRollout > maxRollout) maxRollout = avgRollout;
        if (baseScore > maxBaseScore) maxBaseScore = baseScore;
      }
    } else if (legal.length <= 3) {
      // 2-card endgame (or 3-card 6-8p on Cloudflare Worker): run deep direct stratified rollouts across all candidates
      const workerEndWork = Math.max(1, candidates.length * legal.length * activeAliveCount);
      const rollouts = isCloudflareWorkerRuntime
        ? Math.max(16, Math.min(56, Math.floor(1400 / workerEndWork)))
        : 300;
      const totals = new Array<number>(candidates.length).fill(0);
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;

        const worldW = computeWorldLikelihood(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform
        );
        totalWorldWeight += worldW;

        for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
          const outcome = simulateRestOfRound(
            state,
            botIdx,
            botIdx,
            hands,
            decls,
            candidates[cIdx],
            false,
            true,
            simBaseCtx
          );
          totals[cIdx] +=
            worldW *
            scoreMatchAwareOutcome(
              outcome.botWon,
              outcome.botDecl,
              bot.lives,
              ivanUnavailable,
              outcome.oppLossSum,
              outcome.oppEliminations,
              outcome.oppDroppedToOne,
              false
            );
        }
      }

      const denom = Math.max(1e-6, totalWorldWeight);
      for (let i = 0; i < candidates.length; i++) {
        const avgRollout = totals[i] / denom;
        const baseScore = avgRollout + dmcQValues[i] * dmcQScale;
        avgRollouts[i] = avgRollout;
        baseScores[i] = baseScore;
        if (avgRollout > maxRollout) maxRollout = avgRollout;
        if (baseScore > maxBaseScore) maxBaseScore = baseScore;
      }
    } else {
      // 4+ cards: deep 2-stage progressive racing (plus 2-bucket 2-ply Trick-2 Expectimax on 4-card finalists in browser/offline!)
      const workerPlayWork1 = Math.max(1, candidates.length * legal.length * activeAliveCount);
      const workerPlayWork2 = Math.max(1, Math.min(2, candidates.length) * legal.length * activeAliveCount);
      const stage1Rollouts = isCloudflareWorkerRuntime
        ? Math.max(7, Math.min(22, Math.floor(950 / workerPlayWork1)))
        : 96;
      const stage2Rollouts = isCloudflareWorkerRuntime
        ? Math.max(12, Math.min(36, Math.floor(1100 / workerPlayWork2)))
        : 224;
      const leafLimit = isCloudflareWorkerRuntime ? 0 : Math.min(28, stage1Rollouts);

      const totals = new Array<number>(candidates.length).fill(0);
      const weights = new Array<number>(candidates.length).fill(0);
      const rlPlayTotals = new Array<number>(candidates.length).fill(0);
      const rlPlayCounts = new Array<number>(candidates.length).fill(0);

      const runPlayBatch = (candIndices: number[], count: number, collectLeafLimit: number) => {
        for (let w = 0; w < count; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
          const hands = sampled.hands;
          const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
          if (!knownDecls) decls[botIdx] = declared;

          const worldW = computeWorldLikelihood(
            state,
            botIdx,
            hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform
          );

          for (let j = 0; j < candIndices.length; j++) {
            const cIdx = candIndices[j];
            const outcome = simulateRestOfRound(
              state,
              botIdx,
              botIdx,
              hands,
              decls,
              candidates[cIdx],
              w < collectLeafLimit,
              true,
              simBaseCtx
            );
            totals[cIdx] +=
              worldW *
              scoreMatchAwareOutcome(
                outcome.botWon,
                outcome.botDecl,
                bot.lives,
                ivanUnavailable,
                outcome.oppLossSum,
                outcome.oppEliminations,
                outcome.oppDroppedToOne,
                false
              );
            weights[cIdx] += worldW;
            if (outcome.postFirstTrickBotFeatures) {
              rlPlayTotals[cIdx] +=
                worldW * forwardMlp(PLAY_VALUE_WEIGHTS, outcome.postFirstTrickBotFeatures)[0];
              rlPlayCounts[cIdx] += worldW;
            }
          }
        }
      };

      const allIndices = candidates.map((_, idx) => idx);
      runPlayBatch(allIndices, stage1Rollouts, leafLimit);

      const stage1Ranked = [...allIndices].sort((a, b) => {
        const avgA =
          totals[a] / Math.max(1e-6, weights[a]) +
          (rlPlayCounts[a] > 0 ? rlPlayTotals[a] / rlPlayCounts[a] : 0) * rlPlayBonusScale +
          dmcQValues[a] * dmcQScale;
        const avgB =
          totals[b] / Math.max(1e-6, weights[b]) +
          (rlPlayCounts[b] > 0 ? rlPlayTotals[b] / rlPlayCounts[b] : 0) * rlPlayBonusScale +
          dmcQValues[b] * dmcQScale;
        return avgB - avgA;
      });
      const finalistCap = isCloudflareWorkerRuntime ? 2 : 3;
      const finalists = stage1Ranked.slice(0, Math.min(finalistCap, stage1Ranked.length));
      eligibleCandidateIndices = finalists;

      // On 4..6-card tricks offline/browser, evaluate the top 3 finalists with 2-bucket 2-ply Trick-2 Expectimax!
      if (!isCloudflareWorkerRuntime && legal.length >= 4 && legal.length <= 6 && finalists.length > 1) {
        const ply2Rollouts = legal.length === 4 ? 180 : legal.length === 5 ? 140 : 100;
        const fWonBuckets = finalists.map(() => new Map<string, number>());
        const fLostBuckets = finalists.map(() => new Map<string, number>());
        let ply2Weight = 0;

        for (let w = 0; w < ply2Rollouts; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
          const hands = sampled.hands;
          const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
          if (!knownDecls) decls[botIdx] = declared;

          const worldW = computeWorldLikelihood(
            state,
            botIdx,
            hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform
          );
          ply2Weight += worldW;

          for (let fIdx = 0; fIdx < finalists.length; fIdx++) {
            const cIdx = finalists[fIdx];
            const res = evaluateInfoSetTrick2Branches(
              state,
              botIdx,
              hands,
              decls,
              candidates[cIdx],
              true,
              simBaseCtx
            );
            const bucket = res.wonTrick1 ? fWonBuckets[fIdx] : fLostBuckets[fIdx];
            for (const br of res.branches) {
              bucket.set(br.key, (bucket.get(br.key) ?? 0) + br.outcomeScore * worldW);
            }
          }
        }

        const ply2Denom = Math.max(1e-6, ply2Weight);
        for (let fIdx = 0; fIdx < finalists.length; fIdx++) {
          const i = finalists[fIdx];
          let bestWon = 0;
          if (fWonBuckets[fIdx].size > 0) {
            bestWon = -Infinity;
            for (const v of fWonBuckets[fIdx].values()) {
              if (v > bestWon) bestWon = v;
            }
          }
          let bestLost = 0;
          if (fLostBuckets[fIdx].size > 0) {
            bestLost = -Infinity;
            for (const v of fLostBuckets[fIdx].values()) {
              if (v > bestLost) bestLost = v;
            }
          }
          const avg2Ply = (bestWon + bestLost) / ply2Denom;
          const avg1Ply = totals[i] / Math.max(1e-6, weights[i]);
          const avgRollout = 0.72 * avg2Ply + 0.28 * avg1Ply;
          const avgRlLeaf = rlPlayCounts[i] > 0 ? rlPlayTotals[i] / rlPlayCounts[i] : 0;
          const baseScore = avgRollout + avgRlLeaf * rlPlayBonusScale + dmcQValues[i] * dmcQScale;
          avgRollouts[i] = avgRollout;
          baseScores[i] = baseScore;
          if (avgRollout > maxRollout) maxRollout = avgRollout;
          if (baseScore > maxBaseScore) maxBaseScore = baseScore;
        }
      } else {
        if (finalists.length > 1) {
          runPlayBatch(finalists, stage2Rollouts, 0);
        }

        for (const i of finalists) {
          const avgRollout = totals[i] / Math.max(1e-6, weights[i]);
          const avgRlLeaf = rlPlayCounts[i] > 0 ? rlPlayTotals[i] / rlPlayCounts[i] : 0;
          const baseScore = avgRollout + avgRlLeaf * rlPlayBonusScale + dmcQValues[i] * dmcQScale;
          avgRollouts[i] = avgRollout;
          baseScores[i] = baseScore;
          if (avgRollout > maxRollout) maxRollout = avgRollout;
          if (baseScore > maxBaseScore) maxBaseScore = baseScore;
        }
      }
    }
  }

  const personalitiesOn = Boolean(state.rules.botPersonalities);
  const personality = personalitiesOn ? getBotPersonalityForName(bot.name) : null;
  const sabotageMult = personality ? personality.sabotageMultiplier : 1;

  // Remaining table deficit for Cotton's opportunistic play adaptation
  let remainingOppNeed = 0;
  for (let p = 0; p < state.players.length; p++) {
    if (p === botIdx || state.players[p].eliminated) continue;
    const pl = state.players[p];
    if (pl.declaration !== null) {
      remainingOppNeed += Math.max(0, pl.declaration - pl.tricksWon);
    }
  }
  const tricksLeft = legal.length;

  const finalSelectionIndices = eligibleCandidateIndices ?? candidates.map((_, idx) => idx);
  let bestCandidate = candidates[finalSelectionIndices[0]];
  let bestCombined = -Infinity;

  for (const i of finalSelectionIndices) {
    const cand = candidates[i];
    const score = cardScore(cand.card, cand.aceChoice ?? 'max');
    let tie = 0;
    let trapBonus = 0;

    const rolloutGap = maxRollout - avgRollouts[i];
    const baseGap = maxBaseScore - baseScores[i];

    // Universal Ace of Denari endgame hold & multi-victim sabotage (avoid double-counting with Avanzato trapEval)
    const aceSabotage = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseen);
    let aceSabotageBonus = 0;
    if (isAceDenari(cand.card)) {
      const safeForAceStrike =
        maxRollout < 0
          ? rolloutGap <= 1.8
          : rolloutGap <= (aceSabotage.sabotageCount >= 2 ? 1.55 : 1.15) &&
            baseGap <= (aceSabotage.sabotageCount >= 2 ? 1.8 : 1.35);
      if (aceSabotage.sabotageCount > 0 && safeForAceStrike) {
        aceSabotageBonus = aceSabotage.immediateBonus * sabotageMult;
      }
      // Hold Ace for endgame ONLY when safe (softer on Avanzato since 2-ply rollout already models endgame value)
      if (aceSabotage.holdPenalty > 0) {
        tie -= aceSabotage.holdPenalty * (isNewAvanzato ? 0.45 : 1);
      }
    }

    if (hasAdvancedFeatures) {
      const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseen);
      const maxSafeRolloutGap = trapEval.causesPiccionato ? 1.35 : 1.15;
      const maxSafeBaseGap = trapEval.causesPiccionato ? 1.65 : 1.45;
      const isSimpleAndSafe =
        maxRollout < 0
          ? rolloutGap <= 1.65
          : rolloutGap <= maxSafeRolloutGap && baseGap <= maxSafeBaseGap;
      const diffTrapBonus = isSimpleAndSafe ? trapEval.immediateBonus * sabotageMult : 0;
      trapBonus += Math.max(aceSabotageBonus, diffTrapBonus);
      tie += trapEval.aceHoldAdjustment;
    } else {
      trapBonus += aceSabotageBonus;
    }

    if (!isAceDenari(cand.card)) {
      if (needsTricks) {
        if (state.tableTrick.length > 0 && score > currentBestScore) {
          tie += (500 - score) * 0.0002;
        } else {
          tie += (500 - score) * 0.0001;
        }
      } else {
        if (state.tableTrick.length > 0 && score < currentBestScore) {
          tie += score * 0.0002;
        } else {
          tie -= score * 0.0001;
        }
      }

      // Optional personality card-play tempo & style biases (bounded to close plays so bots stay sharp)
      if (personality && rolloutGap <= 1.1 && baseGap <= 1.3) {
        const isEarlyInRound = tricksLeft >= 3;
        if (isEarlyInRound && personality.earlyLeadTempoBias !== 0 && needsTricks) {
          tie += score * personality.earlyLeadTempoBias;
        }
        if (isEarlyInRound && personality.proactiveMidPlayBias !== 0) {
          const isMidCard = score >= 205 && score <= 406;
          if (isMidCard && needsTricks) {
            tie += personality.proactiveMidPlayBias;
          }
        }
        if (personality.id === 'opportunista' && tricksLeft >= 2) {
          // Cotton adapts play tempo to table saturation: ducks when table is crowded, claims early when open
          const saturated = remainingOppNeed > tricksLeft;
          if (saturated && !needsTricks && state.tableTrick.length > 0 && score < currentBestScore) {
            tie += 0.12;
          } else if (!saturated && needsTricks && score > currentBestScore) {
            tie += 0.12;
          }
        }
      }
    }

    const totalScore = baseScores[i] + trapBonus + tie;
    if (totalScore > bestCombined) {
      bestCombined = totalScore;
      bestCandidate = cand;
    }
  }

  return {
    cardId: bestCandidate.card.id,
    aceChoice: bestCandidate.aceChoice,
  };
}

export function chooseBotDeclaration(
  state: BiscaMatchState,
  botId: string,
  rng: () => number = Math.random
): number {
  return chooseSmartBotDeclaration(state, botId, rng);
}

export function chooseBotPlay(
  state: BiscaMatchState,
  botId: string
): { cardId: string; aceChoice?: AceDenariChoice } {
  return chooseSmartBotPlay(state, botId);
}
