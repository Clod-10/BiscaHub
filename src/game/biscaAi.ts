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

const SUIT_WEIGHTS: Record<EngineSuit, number> = {
  denari: 4,
  coppe: 3,
  spade: 2,
  bastoni: 1,
};

const FULL_DECK_CATALOG: CardInstance[] = (() => {
  const suits: EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
  const ranks: EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const out: CardInstance[] = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      out.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }
  return out;
})();

const CARD_ID_TO_DECK_IDX = new Map<string, number>(
  FULL_DECK_CATALOG.map((c, idx) => [c.id, idx])
);
const DECK_SCORES = FULL_DECK_CATALOG.map((c) =>
  c.suit === 'denari' && c.rank === 1
    ? 10000
    : SUIT_WEIGHTS[c.suit] * 100 + c.rank
);

function isAceDenari(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

function cardScore(card: CardInstance, aceChoice: AceDenariChoice = 'max'): number {
  if (isAceDenari(card)) {
    return aceChoice === 'max' ? 10000 : -10000;
  }
  return SUIT_WEIGHTS[card.suit] * 100 + card.rank;
}

function getCardsForCurrentRound(state: BiscaMatchState): number {
  return state.roundSequence[state.roundIndex % state.roundSequence.length];
}

function getNextAliveIdx(eliminatedFlags: boolean[], fromIndex: number): number {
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

function getUnseenCards(state: BiscaMatchState, excludeCards: CardInstance[]): CardInstance[] {
  const seenIds = new Set<string>(excludeCards.map((c) => c.id));
  for (const c of state.playedInRound ?? []) {
    seenIds.add(c.id);
  }
  for (const p of state.tableTrick) {
    seenIds.add(p.card.id);
  }
  return FULL_DECK_CATALOG.filter((c) => !seenIds.has(c.id));
}

function pickNearestValidBid(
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

function getForbiddenBid(state: BiscaMatchState, playerIndex: number): number | null {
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

function getSeatOffsetFromLeader(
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

function scoreBidWithRlNet(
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
  }

  return hands;
}

interface SimCandidate {
  card: CardInstance;
  aceChoice?: AceDenariChoice;
}

function listCandidateActions(hand: CardInstance[]): SimCandidate[] {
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
  remainingOpponentsToAct: number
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

  const sorted = [...hand].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));
  const nonAce = sorted.filter((c) => !isAceDenari(c));
  const ace = sorted.find(isAceDenari);

  const isMaster = (c: CardInstance) => {
    if (isAceDenari(c)) return true;
    return cardScore(c, 'max') > maxUnseenOppScore;
  };

  // Leading a trick
  if (tableTrickScores.length === 0) {
    if (!needsTricks) {
      // Keep Asso di Denari (min) as emergency shield if we hold a safe low card (<= Spade-5)
      if (nonAce.length > 0 && cardScore(nonAce[0], 'max') <= 205) {
        return { card: nonAce[0] };
      }
      if (ace) {
        return { card: ace, aceChoice: 'min' };
      }
      return { card: sorted[0] };
    }

    if (tricksNeeded >= rem) {
      const top = sorted[sorted.length - 1];
      return { card: top, aceChoice: isAceDenari(top) ? 'max' : undefined };
    }

    if (!anyOpponentNeedsTricks) {
      if (tricksNeeded === 1 && rem === 2) {
        const master = nonAce.find(isMaster) ?? ace;
        if (master) {
          return { card: master, aceChoice: isAceDenari(master) ? 'max' : undefined };
        }
      }
      if (nonAce.length > 1) {
        // Opponents all want 0 tricks: win moderately without burning top card/Ace
        return { card: nonAce[Math.floor(nonAce.length / 2)] };
      }
    }

    const masters = nonAce.filter(isMaster);
    // If we hold master control (or high Denari >= 6 / Asso) and only need 1 trick out of 3+ cards,
    // bait with a low card first to avoid getting forced into a 2nd trick later
    const hasAnchor =
      Boolean(ace) ||
      masters.length > 0 ||
      (nonAce.length > 0 && cardScore(nonAce[nonAce.length - 1], 'max') >= 406);
    if (tricksNeeded === 1 && rem >= 3 && nonAce.length >= 2 && hasAnchor) {
      return { card: nonAce[0] };
    }

    if (masters.length >= tricksNeeded && !(tricksNeeded === 1 && rem === 2) && nonAce.length >= 2) {
      // Tricks are already locked up: shed weakest non-master first
      return { card: nonAce[0] };
    }

    if (
      nonAce.length >= 2 &&
      cardScore(nonAce[nonAce.length - 1], 'max') >= 408 &&
      rem > tricksNeeded
    ) {
      return { card: nonAce[Math.floor(nonAce.length / 2)] };
    }

    const fallback = nonAce[nonAce.length - 1] ?? sorted[sorted.length - 1];
    return { card: fallback, aceChoice: isAceDenari(fallback) ? 'max' : undefined };
  }

  // Following a trick
  let currentBestScore = -20000;
  for (const t of tableTrickScores) {
    if (t.score > currentBestScore) currentBestScore = t.score;
  }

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

function computeWorldLikelihood(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  unseenSortedAsc: CardInstance[]
): number {
  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const numOpps = Math.max(1, activeCount - 1);
  const totalUnseen = Math.max(1, unseenSortedAsc.length);
  let logLik = 0;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (i === botIdx || p.eliminated || p.declaration === null || hands[i].length === 0) {
      continue;
    }
    const needed = Math.max(0, p.declaration - p.tricksWon);
    let exp = 0;
    for (const c of hands[i]) {
      if (isAceDenari(c)) {
        exp += needed > 0 ? 0.92 : 0.08;
      } else {
        const sc = cardScore(c, 'max');
        let weaker = 0;
        for (let k = 0; k < unseenSortedAsc.length; k++) {
          if (cardScore(unseenSortedAsc[k], 'max') < sc) weaker++;
          else break;
        }
        exp += Math.pow(weaker / totalUnseen, numOpps) * 0.94;
      }
    }
    const diff = exp - needed;
    logLik -= 0.85 * diff * diff;
  }

  return Math.max(0.05, Math.exp(logLik));
}

function estimateImplicitDeclarationsFast(
  state: BiscaMatchState,
  hands: CardInstance[][],
  unseenSortedAsc: CardInstance[]
): number[] {
  const cardsCount = getCardsForCurrentRound(state);
  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const numOpps = Math.max(1, activeCount - 1);
  const totalUnseen = Math.max(1, unseenSortedAsc.length);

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
    for (const c of h) {
      if (isAceDenari(c)) {
        exp += h.length >= 2 ? 0.72 : 0.95;
      } else {
        const sc = cardScore(c, 'max');
        let weaker = 0;
        for (let i = 0; i < unseenSortedAsc.length; i++) {
          if (cardScore(unseenSortedAsc[i], 'max') < sc) weaker++;
          else break;
        }
        exp += Math.pow(weaker / totalUnseen, numOpps) * 0.94;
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

function maxUnseenOpponentScore(
  seenMask: Uint8Array,
  actorHand: CardInstance[]
): number {
  // Temporarily mark actor's hand as seen so only opponents' / dead unseen cards count
  for (let i = 0; i < actorHand.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(actorHand[i].id);
    if (idx !== undefined) seenMask[idx] += 1;
  }
  let maxScore = -1;
  for (let i = 39; i >= 0; i--) {
    if (seenMask[i] === 0 && DECK_SCORES[i] > maxScore) {
      maxScore = DECK_SCORES[i];
    }
  }
  for (let i = 0; i < actorHand.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(actorHand[i].id);
    if (idx !== undefined) seenMask[idx] -= 1;
  }
  return maxScore;
}

function simulateRestOfRound(
  state: BiscaMatchState,
  actorIdx: number,
  evalBotIdx: number,
  initialHands: CardInstance[][],
  initialDecls: number[],
  firstMove: SimCandidate,
  includePostTrickFeatures: boolean
): {
  botWon: number;
  botDecl: number;
  oppLossSum: number;
  postFirstTrickBotFeatures: number[] | null;
} {
  const n = state.players.length;
  const eliminated = state.players.map((p) => p.eliminated);
  const hands = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const decls = initialDecls;

  // 40-slot mask tracks played cards (count > 0 means already played on table/round)
  const seenMask = new Uint8Array(40);
  const playedList = state.playedInRound ?? [];
  for (let i = 0; i < playedList.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(playedList[i].id);
    if (idx !== undefined) seenMask[idx] = 1;
  }
  for (let i = 0; i < state.tableTrick.length; i++) {
    const idx = CARD_ID_TO_DECK_IDX.get(state.tableTrick[i].card.id);
    if (idx !== undefined) seenMask[idx] = 1;
  }

  const actorCardIdx = hands[actorIdx].findIndex((c) => c.id === firstMove.card.id);
  if (actorCardIdx >= 0) {
    hands[actorIdx].splice(actorCardIdx, 1);
  }
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  let trickScores: { playerIdx: number; score: number }[] = state.tableTrick.map((t) => ({
    playerIdx: state.players.findIndex((p) => p.id === t.playerId),
    score: cardScore(t.card, t.aceChoice ?? 'max'),
  }));
  trickScores.push({
    playerIdx: actorIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  const activeTotal = eliminated.filter((e) => !e).length;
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
      for (let i = 0; i < n; i++) {
        if (!eliminated[i] && i !== currentTurn && won[i] < decls[i]) {
          anyOppNeeds = true;
        }
      }

      const maxUnseenScore = maxUnseenOpponentScore(seenMask, pHand);
      const move = pickPlayoutMove(
        pHand,
        decls[currentTurn],
        won[currentTurn],
        trickScores,
        maxUnseenScore,
        behindNeeds,
        anyOppNeeds,
        remOpponents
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
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== currentTurn && won[i] < decls[i]) {
        anyOppNeedsLead = true;
      }
    }
    const maxUnseenLead = maxUnseenOpponentScore(seenMask, leaderHand);
    const leadMove = pickPlayoutMove(
      leaderHand,
      decls[currentTurn],
      won[currentTurn],
      trickScores,
      maxUnseenLead,
      anyOppNeedsLead,
      anyOppNeedsLead,
      remOppsLead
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
  for (let i = 0; i < n; i++) {
    if (!eliminated[i] && i !== evalBotIdx) {
      oppLossSum += Math.abs(decls[i] - won[i]);
    }
  }

  return {
    botWon: won[evalBotIdx],
    botDecl: decls[evalBotIdx],
    oppLossSum,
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

export function chooseSmartBotDeclaration(
  state: BiscaMatchState,
  botId: string,
  rng: () => number = Math.random
): number {
  const difficulty: BotDifficulty = state.rules.botDifficulty ?? 'intermedio';
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot) return 0;

  const cardsCount = getCardsForCurrentRound(state);
  const forbidden = getForbiddenBid(state, botIdx);
  const isBlind = cardsCount === 1;
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const numOpponents = Math.max(1, alivePlayers.length - 1);

  // Blind 1-card exact evaluation + opponent-bid inference
  if (isBlind) {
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

    const unseen = getUnseenCards(state, oppCards);
    const winningDraws = unseen.filter((c) => {
      if (isAceDenari(c)) return true;
      return cardScore(c, 'max') > maxOppScore;
    }).length;
    const winProb = unseen.length > 0 ? winningDraws / unseen.length : 0;

    const declaredOpponents = opponents.filter((p) => p.declaration !== null);
    const declaredOnes = declaredOpponents.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
    let threshold = difficulty === 'difficile' ? 0.51 : difficulty === 'intermedio' ? 0.5 : 0.47;
    if (declaredOnes >= 1) {
      threshold += difficulty === 'difficile' ? 0.06 : difficulty === 'intermedio' ? 0.05 : 0.04;
    } else if (declaredOpponents.length >= Math.ceil(opponents.length / 2)) {
      threshold -= difficulty === 'difficile' ? 0.07 : difficulty === 'intermedio' ? 0.06 : 0.04;
    }

    const bid = winProb >= threshold ? 1 : 0;
    return pickNearestValidBid(bid, cardsCount, forbidden);
  }

  // Multi-card round: evaluate ALL legal bids using Self-Play RL BidQNet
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

  const rlScores: { bid: number; rlScore: number }[] = [];
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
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

  // Principiante: top 3, 20 rollouts
  // Intermedio ('intermedio'): top 3, 36 rollouts
  // Avanzato ('difficile'): ALL legal bids evaluated across 160 rollouts with Bayesian likelihood weighting
  const candidateLimit = difficulty === 'difficile' ? rlScores.length : 3;
  const topCandidates = rlScores.slice(0, candidateLimit);
  const unseenSorted = [...unseen].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));
  const isCloudflareWorkerRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const baseRollouts = difficulty === 'difficile' ? 160 : difficulty === 'intermedio' ? 36 : 20;
  // On Cloudflare Workers Free Tier (10ms CPU limit), bound worst-case candidate*rollout work safely
  const rollouts = isCloudflareWorkerRuntime
    ? Math.max(
        12,
        Math.min(
          baseRollouts,
          Math.floor(240 / Math.max(1, topCandidates.length * Math.max(1, bot.hand.length / 4)))
        )
      )
    : baseRollouts;
  const conditioning = difficulty === 'difficile' ? 2.8 : difficulty === 'intermedio' ? 2.2 : 1.5;

  const seedStr = `bid:${state.roundIndex}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${othersDeclared}:${Math.floor(rng() * 1e6)}`;
  const simRng = createMulberry32(hashSeed(seedStr));

  const rolloutTotals = new Map<number, number>();
  for (const c of topCandidates) {
    rolloutTotals.set(c.bid, 0);
  }
  let weightSum = 0;

  for (let w = 0; w < rollouts; w++) {
    const hands = sampleOpponentHands(state, botIdx, unseenSorted, simRng, conditioning);
    const baseDecls = estimateImplicitDeclarationsFast(state, hands, unseenSorted);
    const worldW =
      difficulty === 'difficile'
        ? computeWorldLikelihood(state, botIdx, hands, unseenSorted)
        : 1;
    weightSum += worldW;

    // Compute leader's max unseen opponent card accurately (excluding leader's own hand)
    const leaderHand = hands[actualLeadIdx];
    let leaderMaxUnseen = -1;
    for (let p = 0; p < hands.length; p++) {
      if (p === actualLeadIdx || state.players[p].eliminated) continue;
      const oppHand = hands[p];
      for (let k = 0; k < oppHand.length; k++) {
        const sc = cardScore(oppHand[k], 'max');
        if (sc > leaderMaxUnseen) leaderMaxUnseen = sc;
      }
    }

    for (const cand of topCandidates) {
      const b = cand.bid;
      const decls = [...baseDecls];
      decls[botIdx] = b;

      const leadMove = pickPlayoutMove(
        leaderHand,
        decls[actualLeadIdx],
        0,
        [],
        leaderMaxUnseen,
        true,
        decls.some(
          (d, idx) => idx !== actualLeadIdx && !state.players[idx].eliminated && d > 0
        ),
        numOpponents
      );
      const outcome = simulateRestOfRound(
        state,
        actualLeadIdx,
        botIdx,
        hands,
        decls,
        leadMove,
        false
      );
      const val = scoreRoundOutcome(
        outcome.botWon,
        b,
        bot.lives,
        state.leggeIvanUsed || state.rules.initialLives <= 1,
        difficulty === 'difficile' ? 0 : outcome.oppLossSum
      );
      rolloutTotals.set(b, (rolloutTotals.get(b) ?? 0) + val * worldW);
    }
  }

  let bestBid = topCandidates[0].bid;
  let bestCombined = -Infinity;
  const rlWeight = difficulty === 'difficile' ? 0.04 : difficulty === 'intermedio' ? 0.35 : 0.45;
  const denom = Math.max(1e-6, weightSum);

  for (const cand of topCandidates) {
    const avgRollout = (rolloutTotals.get(cand.bid) ?? -Infinity) / denom;
    const normalizedRollout = avgRollout / 14;
    const combined = (1 - rlWeight) * normalizedRollout + rlWeight * cand.rlScore;
    if (combined > bestCombined) {
      bestCombined = combined;
      bestBid = cand.bid;
    }
  }

  return bestBid;
}

function scoreCandidatesWithDmcQNet(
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
function evaluateInfoSetTrick2Branches(
  state: BiscaMatchState,
  botIdx: number,
  initialHands: CardInstance[][],
  decls: number[],
  firstMove: SimCandidate
): {
  wonTrick1: boolean;
  branches: { key: string; outcomeScore: number }[];
} {
  const n = state.players.length;
  const eliminated = state.players.map((p) => p.eliminated);
  const hands = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const seenMask = new Uint8Array(40);
  for (const c of state.playedInRound ?? []) {
    const idx = CARD_ID_TO_DECK_IDX.get(c.id);
    if (idx !== undefined) seenMask[idx] = 1;
  }
  for (const t of state.tableTrick) {
    const idx = CARD_ID_TO_DECK_IDX.get(t.card.id);
    if (idx !== undefined) seenMask[idx] = 1;
  }

  const rmBot = hands[botIdx].findIndex((c) => c.id === firstMove.card.id);
  if (rmBot >= 0) hands[botIdx].splice(rmBot, 1);
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  const trickScores: { playerIdx: number; score: number }[] = state.tableTrick.map((t) => ({
    playerIdx: state.players.findIndex((p) => p.id === t.playerId),
    score: cardScore(t.card, t.aceChoice ?? 'max'),
  }));
  trickScores.push({
    playerIdx: botIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  const activeTotal = eliminated.filter((e) => !e).length;
  let currentTurn = getNextAliveIdx(eliminated, botIdx);

  while (trickScores.length < activeTotal) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) break;
    const remOpps = activeTotal - trickScores.length - 1;
    let behindNeeds = false;
    let anyOppNeeds = false;
    let cursor = currentTurn;
    for (let step = 0; step < remOpps; step++) {
      cursor = getNextAliveIdx(eliminated, cursor);
      if (won[cursor] < decls[cursor]) behindNeeds = true;
    }
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== currentTurn && won[i] < decls[i]) anyOppNeeds = true;
    }
    const maxUnseen = maxUnseenOpponentScore(seenMask, pHand);
    const mv = pickPlayoutMove(pHand, decls[currentTurn], won[currentTurn], trickScores, maxUnseen, behindNeeds, anyOppNeeds, remOpps);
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
  while (t2Scores.length < activeTotal && currentTurn !== botIdx) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) {
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
      continue;
    }
    const remOpps = activeTotal - t2Scores.length - 1;
    let behindNeeds = false;
    let anyOppNeeds = false;
    let cursor = currentTurn;
    for (let step = 0; step < remOpps; step++) {
      cursor = getNextAliveIdx(eliminated, cursor);
      if (won[cursor] < decls[cursor]) behindNeeds = true;
    }
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== currentTurn && won[i] < decls[i]) anyOppNeeds = true;
    }
    const maxUnseen = maxUnseenOpponentScore(seenMask, pHand);
    const mv = pickPlayoutMove(pHand, decls[currentTurn], won[currentTurn], t2Scores, maxUnseen, behindNeeds, anyOppNeeds, remOpps);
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
        let cursor = turn2;
        for (let step = 0; step < remOpps; step++) {
          cursor = getNextAliveIdx(eliminated, cursor);
          if (bWon[cursor] < decls[cursor]) behindNeeds = true;
        }
        for (let i = 0; i < n; i++) {
          if (!eliminated[i] && i !== turn2 && bWon[i] < decls[i]) anyOppNeeds = true;
        }
        const maxUnseen = maxUnseenOpponentScore(bSeen, pHand);
        const mv = pickPlayoutMove(pHand, decls[turn2], bWon[turn2], activeTrick, maxUnseen, behindNeeds, anyOppNeeds, remOpps);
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
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== botIdx) oppLossSum += Math.abs(decls[i] - bWon[i]);
    }
    const outcomeScore = scoreRoundOutcome(
      bWon[botIdx],
      decls[botIdx],
      state.players[botIdx].lives,
      state.leggeIvanUsed || state.rules.initialLives <= 1,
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
      return { cardId: only.id, aceChoice: needsTricks ? 'max' : 'min' };
    }
    return { cardId: only.id };
  }

  const candidates = listCandidateActions(legal);
  const unseen = getUnseenCards(state, bot.hand);
  const unseenSorted = [...unseen].sort((a, b) => cardScore(a, 'max') - cardScore(b, 'max'));

  const currentBestScore =
    state.tableTrick.length > 0
      ? Math.max(...state.tableTrick.map((t) => cardScore(t.card, t.aceChoice ?? 'max')))
      : -20000;

  const isDifficile = difficulty === 'difficile';
  const isIntermedio = difficulty === 'intermedio';

  const dmcQValues = isDifficile
    ? scoreCandidatesWithDmcQNet(state, botIdx, candidates, unseenSorted, currentBestScore)
    : [];

  const isCloudflareWorkerRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const baseRollouts = isDifficile
    ? legal.length <= 3
      ? 140
      : 130
    : isIntermedio
      ? legal.length <= 3
        ? 80
        : 64
      : legal.length <= 3
        ? 36
        : 28;
  const rollouts = isCloudflareWorkerRuntime
    ? Math.max(
        14,
        Math.min(
          baseRollouts,
          Math.floor(240 / Math.max(1, candidates.length * Math.max(1, legal.length / 4)))
        )
      )
    : baseRollouts;
  const conditioning = isDifficile ? 2.6 : isIntermedio ? 2.2 : 1.5;
  const leafLimit = isDifficile ? Math.min(32, rollouts) : Math.min(16, rollouts);

  const tableKey = state.tableTrick.map((t) => `${t.playerId}:${t.card.id}`).join('|');
  const seedStr = `play:${state.roundIndex}:${state.playedInRound?.length ?? 0}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${declared}:${bot.tricksWon}:${tableKey}`;
  const simRng = createMulberry32(hashSeed(seedStr));

  const totals = new Array<number>(candidates.length).fill(0);
  const rlPlayTotals = new Array<number>(candidates.length).fill(0);
  const rlPlayCounts = new Array<number>(candidates.length).fill(0);
  let totalWorldWeight = 0;

  // In PLAYING phase all declarations are already known; avoid recomputing inside every rollout
  const allDeclarationsKnown = state.players.every((p) => p.eliminated || p.declaration !== null);
  const knownDecls = allDeclarationsKnown
    ? state.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0))
    : null;
  if (knownDecls) {
    knownDecls[botIdx] = declared;
  }

  // Non-clairvoyant Information-Set 2-Ply Expectimax only at 3 cards (2 remaining cards branch cleanly)
  const useInfoSet2Ply = isDifficile && legal.length === 3;
  const wonBuckets = useInfoSet2Ply ? candidates.map(() => new Map<string, number>()) : [];
  const lostBuckets = useInfoSet2Ply ? candidates.map(() => new Map<string, number>()) : [];

  for (let w = 0; w < rollouts; w++) {
    const hands = sampleOpponentHands(state, botIdx, unseenSorted, simRng, conditioning);
    const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted);
    if (!knownDecls) {
      decls[botIdx] = declared;
    }

    const worldW = isDifficile ? computeWorldLikelihood(state, botIdx, hands, unseenSorted) : 1;
    totalWorldWeight += worldW;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const cand = candidates[cIdx];
      if (useInfoSet2Ply) {
        const res = evaluateInfoSetTrick2Branches(state, botIdx, hands, decls, cand);
        const bucket = res.wonTrick1 ? wonBuckets[cIdx] : lostBuckets[cIdx];
        for (const br of res.branches) {
          bucket.set(br.key, (bucket.get(br.key) ?? 0) + br.outcomeScore * worldW);
        }
      } else {
        const outcome = simulateRestOfRound(
          state,
          botIdx,
          botIdx,
          hands,
          decls,
          cand,
          w < leafLimit
        );
        totals[cIdx] +=
          worldW *
          scoreRoundOutcome(
            outcome.botWon,
            outcome.botDecl,
            bot.lives,
            state.leggeIvanUsed || state.rules.initialLives <= 1,
            outcome.oppLossSum
          );
        if (outcome.postFirstTrickBotFeatures) {
          rlPlayTotals[cIdx] +=
            worldW * forwardMlp(PLAY_VALUE_WEIGHTS, outcome.postFirstTrickBotFeatures)[0];
          rlPlayCounts[cIdx] += worldW;
        }
      }
    }
  }

  const rlPlayBonusScale = isDifficile ? 0.65 : isIntermedio ? 1.4 : 1.8;
  const dmcQScale = isDifficile ? 0.28 : 0;
  const denom = Math.max(1e-6, totalWorldWeight);

  const avgRollouts = new Array<number>(candidates.length);
  const baseScores = new Array<number>(candidates.length);
  let maxRollout = -Infinity;
  let maxBaseScore = -Infinity;

  for (let i = 0; i < candidates.length; i++) {
    let avgRollout: number;
    if (useInfoSet2Ply) {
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
      avgRollout = (bestWon + bestLost) / denom;
    } else {
      avgRollout = totals[i] / denom;
    }

    const avgRlLeaf = rlPlayCounts[i] > 0 ? rlPlayTotals[i] / rlPlayCounts[i] : 0;
    const dmcQ = isDifficile ? dmcQValues[i] : 0;
    const baseScore = avgRollout + avgRlLeaf * rlPlayBonusScale + dmcQ * dmcQScale;

    avgRollouts[i] = avgRollout;
    baseScores[i] = baseScore;
    if (avgRollout > maxRollout) maxRollout = avgRollout;
    if (baseScore > maxBaseScore) maxBaseScore = baseScore;
  }

  let bestCandidate = candidates[0];
  let bestCombined = -Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const score = cardScore(cand.card, cand.aceChoice ?? 'max');
    let tie = 0;
    let trapBonus = 0;

    if (isDifficile) {
      const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseen);
      const rolloutGap = maxRollout - avgRollouts[i];
      const baseGap = maxBaseScore - baseScores[i];
      const isSimpleAndSafe =
        maxRollout < 0
          ? rolloutGap <= 1.5
          : rolloutGap <= 1.25 && baseGap <= 1.55;
      if (isSimpleAndSafe) {
        trapBonus += trapEval.immediateBonus;
      }
      tie += trapEval.aceHoldAdjustment;
    } else if (isAceDenari(cand.card)) {
      tie -= 0.04;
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
