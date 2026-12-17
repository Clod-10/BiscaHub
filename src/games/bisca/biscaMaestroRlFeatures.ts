import type { AceDenariChoice, BiscaMatchState, CardInstance } from './biscaEngine';
import {
  CARD_ID_TO_DECK_IDX,
  buildUnseenWinProbTable,
  cardScore,
  evaluateAceDenariEndgameSabotage,
  evaluateDifficileTrapOpportunity,
  getCardsForCurrentRound,
  getNextAliveIdx,
  getUnseenCards,
  inferTableTrickUpperBounds,
  isAceDenari,
  type SimCandidate,
} from './biscaAi';
import { forwardLeakyMlpScalar, type DecodedMlp } from '../rlMlp';

export const MAESTRO_BID_FEATURE_DIM = 84;
export const MAESTRO_PLAY_Q_FEATURE_DIM = 88;
export const MAESTRO_BISCA_TARGET_SCALE = 15;

export interface MaestroBidFeatureInput {
  state: BiscaMatchState;
  botIdx: number;
  cardsCount: number;
  seatOffsetFromLeader: number;
  isDealer: boolean;
  forbidden: number | null;
  candidateBid: number;
  unseenPool?: CardInstance[];
  winProbTable?: Float64Array;
}

export function extractMaestroBidFeatures(
  input: MaestroBidFeatureInput,
  out: Float32Array = new Float32Array(MAESTRO_BID_FEATURE_DIM)
): Float32Array {
  const { state, botIdx, cardsCount, seatOffsetFromLeader, isDealer, forbidden, candidateBid } = input;
  const bot = state.players[botIdx];
  const hand = bot.hand;
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const activePlayers = Math.max(2, alivePlayers.length);
  const numOpps = Math.max(1, activePlayers - 1);
  const safeCards = Math.max(1, cardsCount);
  const unseen = input.unseenPool ?? getUnseenCards(state, hand);
  const winProbTable = input.winProbTable ?? buildUnseenWinProbTable(unseen, numOpps);

  // Sort own hand descending by cardScore(max)
  const sorted = [...hand]
    .map((c) => {
      const idx = CARD_ID_TO_DECK_IDX.get(c.id) ?? 0;
      const isAce = isAceDenari(c);
      const wp = isAce ? 0.96 : winProbTable[idx];
      return { c, idx, isAce, wp };
    })
    .sort((a, b) => b.idx - a.idx);

  let p = 0;
  // Group 1: 8 slots * 3 = 24
  for (let k = 0; k < 8; k++) {
    if (k < sorted.length) {
      out[p++] = sorted[k].wp;
      out[p++] = sorted[k].idx / 39;
      out[p++] = sorted[k].isAce ? 1 : 0;
    } else {
      out[p++] = 0;
      out[p++] = 0;
      out[p++] = 0;
    }
  }

  // Group 2: Hand profile & traps (10)
  let hasAceDenari = false;
  let cleanWinners = 0;
  let cleanLosers = 0;
  let midTraps = 0;
  let sumWinProbs = 0;
  let maxGap = 0;
  for (let i = 0; i < sorted.length; i++) {
    const it = sorted[i];
    if (it.isAce) hasAceDenari = true;
    if (it.wp >= 0.80) cleanWinners++;
    if (it.wp <= 0.18) cleanLosers++;
    if (it.wp >= 0.25 && it.wp <= 0.70) midTraps++;
    sumWinProbs += it.wp;
    if (i > 0) {
      const gap = (sorted[i - 1].idx - it.idx) / 39;
      if (gap > maxGap) maxGap = gap;
    }
  }

  out[p++] = hasAceDenari ? 1 : 0;
  out[p++] = cleanWinners / safeCards;
  out[p++] = cleanLosers / safeCards;
  out[p++] = midTraps / safeCards;
  out[p++] = sumWinProbs / safeCards;
  out[p++] = Math.min(1, sumWinProbs / 8);
  out[p++] = sorted.length > 0 ? sorted[0].wp : 0;
  out[p++] = sorted.length > 0 ? sorted[sorted.length - 1].wp : 0;
  out[p++] = maxGap;
  out[p++] = safeCards / 8;

  // Group 3: Analytic Poisson-Binomial distribution (8)
  const dp = new Float64Array(cardsCount + 1);
  dp[0] = 1;
  let nonAceCount = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].isAce) continue;
    const w = Math.max(0, Math.min(1, sorted[i].wp));
    nonAceCount++;
    for (let k = nonAceCount; k >= 1; k--) {
      dp[k] = dp[k] * (1 - w) + dp[k - 1] * w;
    }
    dp[0] *= 1 - w;
  }

  let pExact = 0;
  let pUnder = 0;
  let pOver = 0;
  let pOff1 = 0;
  let pOff2 = 0;
  let expAbsErr = 0;
  if (hasAceDenari) {
    // Ace Denari gives +-1 trick flexibility: choose MAX if non-Ace wins = candidateBid-1, MIN if = candidateBid
    const reachWithMax = candidateBid - 1 >= 0 ? dp[candidateBid - 1] : 0;
    const reachWithMin = dp[candidateBid];
    pExact = Math.min(1, 0.90 * (reachWithMax + reachWithMin));
    for (let k = 0; k <= nonAceCount; k++) {
      const dist = k === candidateBid || k === candidateBid - 1 ? 0 : k < candidateBid - 1 ? candidateBid - 1 - k : k - candidateBid;
      if (k < candidateBid - 1) pUnder += dp[k];
      else if (k > candidateBid) pOver += dp[k];
      if (dist === 1) pOff1 += dp[k];
      else if (dist >= 2) pOff2 += dp[k];
      expAbsErr += dist * dp[k];
    }
  } else {
    pExact = dp[candidateBid];
    for (let k = 0; k <= nonAceCount; k++) {
      const dist = Math.abs(k - candidateBid);
      if (k < candidateBid) pUnder += dp[k];
      else if (k > candidateBid) pOver += dp[k];
      if (dist === 1) pOff1 += dp[k];
      else if (dist >= 2) pOff2 += dp[k];
      expAbsErr += dist * dp[k];
    }
  }

  out[p++] = pExact;
  out[p++] = pUnder;
  out[p++] = pOver;
  out[p++] = pOff1;
  out[p++] = pOff2;
  out[p++] = expAbsErr / safeCards;
  out[p++] = Math.max(-1, Math.min(1, (candidateBid - sumWinProbs) / safeCards));
  out[p++] = Math.min(1, Math.abs(candidateBid - sumWinProbs) / safeCards);

  // Group 4: Candidate & public opponent declarations (24)
  let othersDeclared = 0;
  let declaredOppsCount = 0;
  let zeroBiddersCount = 0;
  let maxOppBid = 0;
  let minOppBid = cardsCount;
  let oppsAt1Life = 0;
  let oppsAt2Lives = 0;
  let minOppLives = Infinity;
  let maxOppLives = 0;
  let sumOppLives = 0;
  const maxLives = Math.max(1, state.rules.initialLives);

  for (const opp of alivePlayers) {
    if (opp.id === bot.id) continue;
    if (opp.lives <= 1) oppsAt1Life++;
    else if (opp.lives === 2) oppsAt2Lives++;
    if (opp.lives < minOppLives) minOppLives = opp.lives;
    if (opp.lives > maxOppLives) maxOppLives = opp.lives;
    sumOppLives += opp.lives;

    if (opp.declaration !== null) {
      declaredOppsCount++;
      othersDeclared += opp.declaration;
      if (opp.declaration === 0) zeroBiddersCount++;
      if (opp.declaration > maxOppBid) maxOppBid = opp.declaration;
      if (opp.declaration < minOppBid) minOppBid = opp.declaration;
    }
  }
  if (declaredOppsCount === 0) minOppBid = 0;

  let unseenHasAce = 0;
  let unseenTopDenari = 0;
  for (let i = 0; i < unseen.length; i++) {
    const c = unseen[i];
    if (c.suit === 'denari') {
      if (c.rank === 1) unseenHasAce = 1;
      else if (c.rank >= 8) unseenTopDenari++;
    }
  }

  out[p++] = candidateBid / safeCards;
  out[p++] = candidateBid === 0 ? 1 : 0;
  out[p++] = candidateBid === cardsCount ? 1 : 0;
  out[p++] = candidateBid === 1 ? 1 : 0;
  out[p++] = candidateBid === 2 ? 1 : 0;
  out[p++] = activePlayers / 8;
  out[p++] = seatOffsetFromLeader / numOpps;
  out[p++] = seatOffsetFromLeader === 0 ? 1 : 0;
  out[p++] = isDealer ? 1 : 0;
  out[p++] = forbidden !== null ? 1 : 0;
  out[p++] = forbidden !== null ? Math.max(-1, Math.min(1, (candidateBid - forbidden) / safeCards)) : 0;
  out[p++] = declaredOppsCount / numOpps;
  out[p++] = (numOpps - declaredOppsCount) / numOpps;
  out[p++] = Math.min(2, othersDeclared / safeCards);
  out[p++] = Math.max(-1, Math.min(2, (othersDeclared + candidateBid - cardsCount) / safeCards));
  out[p++] = zeroBiddersCount / numOpps;
  out[p++] = maxOppBid / safeCards;
  out[p++] = minOppBid / safeCards;
  out[p++] = declaredOppsCount > 0 ? othersDeclared / declaredOppsCount / safeCards : 0;
  out[p++] = (numOpps - declaredOppsCount) / activePlayers;
  out[p++] = (activePlayers * safeCards) / 40;
  out[p++] = unseenHasAce;
  out[p++] = unseenTopDenari / 3;
  out[p++] = state.roundSequence.length > 0 ? state.roundIndex / state.roundSequence.length : 0;

  // Group 5: Survival, Lives & Legge Ivan (18)
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1 ? 1 : 0;
  const fatalAt1Life = bot.lives <= 1 && ivanUnavailable === 1 ? 1 : 0;
  const avgOppLives = sumOppLives / numOpps;

  out[p++] = Math.min(1.5, bot.lives / maxLives);
  out[p++] = bot.lives <= 1 ? 1 : 0;
  out[p++] = bot.lives === 2 ? 1 : 0;
  out[p++] = ivanUnavailable;
  out[p++] = fatalAt1Life;
  out[p++] = oppsAt1Life / numOpps;
  out[p++] = oppsAt2Lives / numOpps;
  out[p++] = Math.min(1.5, (Number.isFinite(minOppLives) ? minOppLives : 0) / maxLives);
  out[p++] = Math.min(1.5, maxOppLives / maxLives);
  out[p++] = Math.min(1.5, avgOppLives / maxLives);
  out[p++] = Math.max(-1, Math.min(1, (bot.lives - avgOppLives) / maxLives));
  out[p++] = bot.lives >= maxOppLives ? 1 : 0;
  out[p++] = oppsAt1Life > 0 ? (ivanUnavailable ? 1 : 0.4) : 0;
  out[p++] = (candidateBid / safeCards) * fatalAt1Life;
  out[p++] = (expAbsErr / safeCards) * (fatalAt1Life ? 1.0 : 0.25);
  out[p++] = state.rules.bonusLifeOnBlindWin ? 1 : 0;
  out[p++] = cardsCount === 2 ? 1 : 0;
  out[p++] = cardsCount === 3 ? 1 : 0;

  return out;
}

export function scoreMaestroBidsWithNet(
  net: DecodedMlp,
  baseInput: Omit<MaestroBidFeatureInput, 'candidateBid'>,
  bids: readonly number[]
): Float64Array {
  const buf = new Float32Array(MAESTRO_BID_FEATURE_DIM);
  const out = new Float64Array(bids.length);
  for (let i = 0; i < bids.length; i++) {
    extractMaestroBidFeatures({ ...baseInput, candidateBid: bids[i] }, buf);
    out[i] = forwardLeakyMlpScalar(net, buf) * MAESTRO_BISCA_TARGET_SCALE;
  }
  return out;
}

export interface MaestroPlayQInput {
  state: BiscaMatchState;
  botIdx: number;
  unseenSorted: CardInstance[];
  winProbTable: Float64Array;
  upperBounds: Map<number, number>;
  currentBestScore: number;
  currentBestDeckIdx: number;
  currentBestIsAceMin: boolean;
  currentBestIsAceMax: boolean;
  tableWinnerIdx: number;
}

function buildMaestroPlayQSharedInput(
  state: BiscaMatchState,
  botIdx: number,
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>
): MaestroPlayQInput {
  const bot = state.players[botIdx];
  const unseen = unseenSorted ?? getUnseenCards(state, bot.hand);
  const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
  const wpTable = winProbTable ?? buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));
  const ub = upperBounds ?? inferTableTrickUpperBounds(state, botIdx);

  let currentBestScore = -20000;
  let currentBestDeckIdx = -1;
  let currentBestIsAceMin = false;
  let currentBestIsAceMax = false;
  let tableWinnerIdx = -1;

  for (let i = 0; i < state.tableTrick.length; i++) {
    const play = state.tableTrick[i];
    const sc = cardScore(play.card, play.aceChoice ?? 'max');
    if (sc > currentBestScore) {
      currentBestScore = sc;
      currentBestDeckIdx = CARD_ID_TO_DECK_IDX.get(play.card.id) ?? 0;
      const isAce = isAceDenari(play.card);
      currentBestIsAceMin = isAce && play.aceChoice === 'min';
      currentBestIsAceMax = isAce && (play.aceChoice ?? 'max') === 'max';
      tableWinnerIdx = state.players.findIndex((p) => p.id === play.playerId);
    }
  }

  return {
    state,
    botIdx,
    unseenSorted: unseen,
    winProbTable: wpTable,
    upperBounds: ub,
    currentBestScore,
    currentBestDeckIdx,
    currentBestIsAceMin,
    currentBestIsAceMax,
    tableWinnerIdx,
  };
}

export function extractMaestroPlayQFeatures(
  shared: MaestroPlayQInput,
  cand: SimCandidate,
  out: Float32Array = new Float32Array(MAESTRO_PLAY_Q_FEATURE_DIM),
  allCandidates?: readonly SimCandidate[]
): Float32Array {
  const {
    state,
    botIdx,
    unseenSorted,
    winProbTable,
    upperBounds,
    currentBestScore,
    currentBestDeckIdx,
    currentBestIsAceMin,
    currentBestIsAceMax,
    tableWinnerIdx,
  } = shared;
  const bot = state.players[botIdx];
  const eliminated = state.players.map((p) => p.eliminated);
  const activePlayers = Math.max(2, eliminated.filter((e) => !e).length);
  const numOpps = Math.max(1, activePlayers - 1);
  const tableLen = state.tableTrick.length;
  const remOpps = Math.max(0, activePlayers - 1 - tableLen);
  const isLeading = tableLen === 0;
  const isLastSeat = remOpps === 0;

  const isAce = isAceDenari(cand.card);
  const choice: AceDenariChoice = cand.aceChoice ?? 'max';
  const isAceMax = isAce && choice === 'max';
  const isAceMin = isAce && choice === 'min';
  const effScore = cardScore(cand.card, choice);
  const candDeckIdx = CARD_ID_TO_DECK_IDX.get(cand.card.id) ?? 0;
  const candWinProb = isAceMin ? 0 : isAceMax ? 1 : winProbTable[candDeckIdx];
  const candStrengthNorm = isAceMin ? -0.1 : candDeckIdx / 39;
  const beatsCurrentTable = isLeading || effScore > currentBestScore;

  let unseenAboveCand = 0;
  let unseenBelowCand = 0;
  let unseenHasAce = 0;
  for (let i = 0; i < unseenSorted.length; i++) {
    const uc = unseenSorted[i];
    if (isAceDenari(uc)) unseenHasAce = 1;
    const sc = cardScore(uc, 'max');
    if (sc > effScore) unseenAboveCand++;
    else unseenBelowCand++;
  }
  const uTotal = Math.max(1, unseenSorted.length);
  const isGuaranteedWin = beatsCurrentTable && (isLastSeat || unseenAboveCand === 0) ? 1 : 0;
  const isGuaranteedLoss = (!isLeading && !beatsCurrentTable) || isAceMin ? 1 : 0;

  // Candidate role flags across hand / candidates
  let minWinnerScore = Infinity;
  let maxWinnerScore = -Infinity;
  let minLoserScore = Infinity;
  let maxLoserScore = -Infinity;
  let handRankLower = 0;
  for (let i = 0; i < bot.hand.length; i++) {
    const scMax = cardScore(bot.hand[i], 'max');
    if (scMax < cardScore(cand.card, 'max')) handRankLower++;
  }
  if (allCandidates && allCandidates.length > 0) {
    for (let i = 0; i < allCandidates.length; i++) {
      const c = allCandidates[i];
      const sc = cardScore(c.card, c.aceChoice ?? 'max');
      const wins = isLeading || sc > currentBestScore;
      if (wins) {
        if (sc < minWinnerScore) minWinnerScore = sc;
        if (sc > maxWinnerScore) maxWinnerScore = sc;
      } else {
        if (sc < minLoserScore) minLoserScore = sc;
        if (sc > maxLoserScore) maxLoserScore = sc;
      }
    }
  }

  let p = 0;
  // Group 1: Candidate action (18)
  out[p++] = candWinProb;
  out[p++] = candStrengthNorm;
  out[p++] = isAce ? 1 : 0;
  out[p++] = isAceMax ? 1 : 0;
  out[p++] = isAceMin ? 1 : 0;
  out[p++] = beatsCurrentTable ? 1 : 0;
  out[p++] = isLeading ? 1 : 0;
  out[p++] = isLastSeat ? 1 : 0;
  out[p++] = isGuaranteedWin;
  out[p++] = isGuaranteedLoss;
  out[p++] = beatsCurrentTable && effScore === minWinnerScore ? 1 : 0;
  out[p++] = beatsCurrentTable && effScore === maxWinnerScore ? 1 : 0;
  out[p++] = !beatsCurrentTable && effScore === maxLoserScore ? 1 : 0;
  out[p++] = !beatsCurrentTable && effScore === minLoserScore ? 1 : 0;
  out[p++] = bot.hand.length > 1 ? handRankLower / (bot.hand.length - 1) : 0;
  out[p++] = unseenAboveCand / uTotal;
  out[p++] = unseenBelowCand / uTotal;
  out[p++] = isLeading
    ? 0
    : Math.max(-1, Math.min(1, ((isAceMin ? -4 : candDeckIdx) - (currentBestIsAceMin ? -4 : currentBestDeckIdx)) / 39));

  // Group 2: Remaining hand AFTER playing candidate (22)
  const remSorted = bot.hand
    .filter((c) => c.id !== cand.card.id)
    .map((c) => {
      const idx = CARD_ID_TO_DECK_IDX.get(c.id) ?? 0;
      const ace = isAceDenari(c);
      return { idx, ace, wp: ace ? 0.96 : winProbTable[idx] };
    })
    .sort((a, b) => b.idx - a.idx);

  let remExpectedWins = 0;
  let remHasAce = 0;
  for (let i = 0; i < remSorted.length; i++) {
    remExpectedWins += remSorted[i].wp;
    if (remSorted[i].ace) remHasAce = 1;
  }
  for (let k = 0; k < 6; k++) {
    if (k < remSorted.length) {
      out[p++] = remSorted[k].wp;
      out[p++] = remSorted[k].idx / 39;
      out[p++] = remSorted[k].ace ? 1 : 0;
    } else {
      out[p++] = 0;
      out[p++] = 0;
      out[p++] = 0;
    }
  }
  const declared = bot.declaration ?? 0;
  const myNeed = declared - bot.tricksWon;
  const remCardsNow = bot.hand.length;
  const remCardsAfter = Math.max(0, remCardsNow - 1);

  out[p++] = remCardsAfter / 8;
  out[p++] = remExpectedWins / 8;
  out[p++] = remHasAce;
  out[p++] = Math.max(
    -1,
    Math.min(1, (myNeed - (beatsCurrentTable ? candWinProb : 0)) / Math.max(1, remCardsAfter))
  );

  // Group 3: Current trick & opponent needs (24)
  let totalOppNeed = 0;
  let minOppLives = Infinity;
  let sumOppLives = 0;
  let oppsAt1Life = 0;
  let allDeclsKnown = 1;
  for (let i = 0; i < state.players.length; i++) {
    if (eliminated[i] || i === botIdx) continue;
    const pl = state.players[i];
    if (pl.declaration === null) allDeclsKnown = 0;
    totalOppNeed += Math.max(0, (pl.declaration ?? 0) - pl.tricksWon);
    if (pl.lives <= 1) oppsAt1Life++;
    if (pl.lives < minOppLives) minOppLives = pl.lives;
    sumOppLives += pl.lives;
  }

  let behindNeedsCount = 0;
  let behindUrgentCount = 0;
  let behindSatisfiedCount = 0;
  let behindAt1LifeCount = 0;
  let behindUBBelowCand = 0;
  let behindUBBelowTable = 0;
  const candEffForBehind = isAceMin ? -10000 : effScore;

  let cursor = botIdx;
  for (let step = 0; step < remOpps; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    const opp = state.players[cursor];
    const oppNeed = opp.declaration !== null ? opp.declaration - opp.tricksWon : 0.5;
    if (oppNeed > 0) behindNeedsCount++;
    else behindSatisfiedCount++;
    if (opp.declaration !== null && oppNeed === remCardsNow) behindUrgentCount++;
    if (opp.lives <= 1) behindAt1LifeCount++;
    const ub = upperBounds.get(cursor);
    if (ub !== undefined) {
      if (ub < candEffForBehind) behindUBBelowCand++;
      if (!isLeading && ub < currentBestScore) behindUBBelowTable++;
    }
  }
  const behindDenom = Math.max(1, remOpps);

  const tableWinner = tableWinnerIdx >= 0 ? state.players[tableWinnerIdx] : null;
  const tableWinnerNeeds =
    tableWinner && tableWinner.declaration !== null ? Math.max(0, tableWinner.declaration - tableWinner.tricksWon) : 0;
  const tableWinnerSatisfied =
    !isLeading && tableWinner && tableWinner.declaration !== null && tableWinner.tricksWon >= tableWinner.declaration ? 1 : 0;
  const tableWinnerAt1Life = !isLeading && tableWinner && tableWinner.lives <= 1 ? 1 : 0;

  const initialRoundCards = Math.max(1, getCardsForCurrentRound(state));

  out[p++] = tableLen / activePlayers;
  out[p++] = remOpps / numOpps;
  out[p++] = activePlayers / 8;
  out[p++] = isLeading ? 0 : currentBestIsAceMin ? -0.1 : currentBestDeckIdx / 39;
  out[p++] = isLeading || currentBestIsAceMin ? 0 : currentBestIsAceMax ? 1 : winProbTable[currentBestDeckIdx];
  out[p++] = currentBestIsAceMax ? 1 : 0;
  out[p++] = currentBestIsAceMin ? 1 : 0;
  out[p++] = tableWinnerNeeds / 8;
  out[p++] = tableWinnerSatisfied;
  out[p++] = tableWinnerAt1Life;
  out[p++] = remOpps > 0 ? behindNeedsCount / behindDenom : 0;
  out[p++] = remOpps > 0 ? behindUrgentCount / behindDenom : 0;
  out[p++] = remOpps > 0 ? behindSatisfiedCount / behindDenom : 0;
  out[p++] = Math.max(-1, Math.min(1, totalOppNeed / Math.max(1, activePlayers * remCardsNow)));
  out[p++] = Math.max(-1, Math.min(1, (totalOppNeed + Math.max(0, myNeed) - remCardsNow) / activePlayers));
  out[p++] = Math.max(-1, Math.min(1, myNeed / 8));
  out[p++] = myNeed <= 0 ? 1 : 0;
  out[p++] = myNeed === remCardsNow ? 1 : 0;
  out[p++] = myNeed > remCardsNow ? 1 : 0;
  out[p++] = myNeed < 0 ? 1 : 0;
  out[p++] = bot.tricksWon / 8;
  out[p++] = declared / 8;
  out[p++] = candWinProb * (myNeed > 0 ? 1 : -1);
  out[p++] = (state.playedInRound?.length ?? 0) / Math.max(1, activePlayers * initialRoundCards);

  // Group 4: Trick history inference & traps (12)
  let playedHighDenari = 0;
  for (const pc of state.playedInRound ?? []) {
    if (pc.suit === 'denari' && pc.rank >= 8) playedHighDenari++;
  }
  const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseenSorted);
  const aceSab = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseenSorted);
  const unseenTopCard = unseenSorted.length > 0 ? unseenSorted[unseenSorted.length - 1] : null;
  const unseenMedCard = unseenSorted.length > 0 ? unseenSorted[Math.floor(unseenSorted.length / 2)] : null;

  out[p++] = remOpps > 0 ? behindUBBelowCand / behindDenom : 0;
  out[p++] = remOpps > 0 ? behindUBBelowTable / behindDenom : 0;
  out[p++] = unseenTopCard ? (CARD_ID_TO_DECK_IDX.get(unseenTopCard.id) ?? 0) / 39 : 0;
  out[p++] = unseenMedCard ? (CARD_ID_TO_DECK_IDX.get(unseenMedCard.id) ?? 0) / 39 : 0;
  out[p++] = unseenHasAce;
  out[p++] = playedHighDenari / 3;
  out[p++] = ((state.playedInRound?.length ?? 0) + tableLen) / 40;
  out[p++] = remCardsNow <= 2 ? 1 : 0;
  out[p++] = remCardsNow === 2 ? 1 : 0;
  out[p++] = trapEval.causesPiccionato ? 1 : 0;
  out[p++] = Math.min(1, Math.max(-0.5, trapEval.immediateBonus / 3));
  out[p++] = Math.min(1, aceSab.sabotageCount / 3);

  // Group 5: Survival & lives (12)
  const maxLives = Math.max(1, state.rules.initialLives);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1 ? 1 : 0;
  const avgOppLives = sumOppLives / numOpps;

  out[p++] = Math.min(1.5, bot.lives / maxLives);
  out[p++] = bot.lives <= 1 ? 1 : 0;
  out[p++] = ivanUnavailable;
  out[p++] = bot.lives <= 1 && ivanUnavailable === 1 ? 1 : 0;
  out[p++] = oppsAt1Life / numOpps;
  out[p++] = remOpps > 0 ? behindAt1LifeCount / behindDenom : 0;
  out[p++] = tableWinner ? Math.min(1.5, tableWinner.lives / maxLives) : 0;
  out[p++] = Math.min(1.5, (Number.isFinite(minOppLives) ? minOppLives : 0) / maxLives);
  out[p++] = Math.min(1.5, avgOppLives / maxLives);
  out[p++] = Math.max(-1, Math.min(1, (bot.lives - avgOppLives) / maxLives));
  out[p++] = initialRoundCards / 8;
  out[p++] = allDeclsKnown;

  return out;
}

const SHARED_BISCA_Q_BUF = new Float32Array(MAESTRO_PLAY_Q_FEATURE_DIM);

export function scoreMaestroPlayCandidatesWithQNet(
  net: DecodedMlp,
  state: BiscaMatchState,
  botIdx: number,
  candidates: readonly SimCandidate[],
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>
): Float64Array {
  const shared = buildMaestroPlayQSharedInput(state, botIdx, unseenSorted, winProbTable, upperBounds);
  const out = new Float64Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    extractMaestroPlayQFeatures(shared, candidates[i], SHARED_BISCA_Q_BUF, candidates);
    out[i] = forwardLeakyMlpScalar(net, SHARED_BISCA_Q_BUF) * MAESTRO_BISCA_TARGET_SCALE;
  }
  return out;
}

export function extractAllMaestroPlayQFeatureVectors(
  state: BiscaMatchState,
  botIdx: number,
  candidates: readonly SimCandidate[],
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>
): Float32Array[] {
  const shared = buildMaestroPlayQSharedInput(state, botIdx, unseenSorted, winProbTable, upperBounds);
  return candidates.map((cand) =>
    extractMaestroPlayQFeatures(shared, cand, new Float32Array(MAESTRO_PLAY_Q_FEATURE_DIM), candidates)
  );
}
