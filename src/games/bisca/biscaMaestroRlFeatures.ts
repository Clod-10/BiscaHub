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
import {
  forwardLeakyMlpBatchSharedPrefix,
  forwardLeakyMlpScalar,
  type DecodedMlp,
} from '../rlMlp';
import type { BiscaBayesianProfile } from './biscaMaestroAi';

export const MAESTRO_BID_FEATURE_DIM = 84;
export const MAESTRO_PLAY_Q_FEATURE_DIM = 88;
export const MAESTRO_BID_V4_DIM = 136;
export const MAESTRO_PLAY_Q_V4_STATE_DIM = 88;
export const MAESTRO_PLAY_Q_V4_ACTION_DIM = 52;
export const MAESTRO_PLAY_Q_V4_DIM = MAESTRO_PLAY_Q_V4_STATE_DIM + MAESTRO_PLAY_Q_V4_ACTION_DIM; // 140
export const MAESTRO_WORLD_VALUE_V4_DIM = 124;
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

export function extractMaestroBidFeaturesV4(
  input: MaestroBidFeatureInput,
  out: Float32Array = new Float32Array(MAESTRO_BID_V4_DIM)
): Float32Array {
  extractMaestroBidFeatures(input, out);
  const { state, botIdx, cardsCount, candidateBid } = input;
  const bot = state.players[botIdx];
  const hand = bot.hand;
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const activePlayers = Math.max(2, alivePlayers.length);
  const safeCards = Math.max(1, cardsCount);
  const maxLives = Math.max(1, state.rules.initialLives);
  const unseen = input.unseenPool ?? getUnseenCards(state, hand);
  const winProbTable = input.winProbTable ?? buildUnseenWinProbTable(unseen, Math.max(1, activePlayers - 1));
  const eliminated = state.players.map((p) => p.eliminated);

  let p = MAESTRO_BID_FEATURE_DIM; // 84
  // 5 alive opponents clockwise after botIdx * 6 = 30 (indices 84..113)
  let cursor = botIdx;
  let slotsFilled = 0;
  for (let step = 0; step < state.players.length - 1 && slotsFilled < 5; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (cursor === botIdx) break;
    const opp = state.players[cursor];
    if (opp.eliminated) continue;
    out[p++] = 1;
    out[p++] = opp.declaration !== null ? 1 : 0;
    out[p++] = opp.declaration !== null ? opp.declaration / safeCards : 0;
    out[p++] = Math.min(1.5, opp.lives / maxLives);
    out[p++] = opp.lives <= 1 ? 1 : 0;
    out[p++] = cursor === state.dealerIndex ? 1 : 0;
    slotsFilled++;
  }
  while (slotsFilled < 5) {
    out[p++] = 0;
    out[p++] = 0;
    out[p++] = 0;
    out[p++] = 0;
    out[p++] = 0;
    out[p++] = 0;
    slotsFilled++;
  }

  // Hand suit counts & distributional extras (22, indices 114..135)
  let denariCount = 0;
  let coppeCount = 0;
  let spadeCount = 0;
  let bastoniCount = 0;
  let hasAce = false;
  let hasHighDenari = false;
  let maxUnseenScore = -1;
  for (let i = 0; i < unseen.length; i++) {
    const sc = cardScore(unseen[i], 'max');
    if (sc > maxUnseenScore) maxUnseenScore = sc;
  }
  let beatingMaxUnseen = 0;
  const wps: number[] = [];
  let nonAceLowOnly = true;
  const dp = new Float64Array(cardsCount + 1);
  dp[0] = 1;
  let nonAceCount = 0;

  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (c.suit === 'denari') {
      denariCount++;
      if (c.rank >= 8) hasHighDenari = true;
    } else if (c.suit === 'coppe') coppeCount++;
    else if (c.suit === 'spade') spadeCount++;
    else bastoniCount++;

    const ace = isAceDenari(c);
    const idx = CARD_ID_TO_DECK_IDX.get(c.id) ?? 0;
    const wp = ace ? 0.96 : winProbTable[idx];
    wps.push(wp);
    if (ace) {
      hasAce = true;
    } else {
      if (wp >= 0.35) nonAceLowOnly = false;
      nonAceCount++;
      const wClamped = Math.max(0, Math.min(1, wp));
      for (let k = nonAceCount; k >= 1; k--) {
        dp[k] = dp[k] * (1 - wClamped) + dp[k - 1] * wClamped;
      }
      dp[0] *= 1 - wClamped;
    }
    if (ace || cardScore(c, 'max') > maxUnseenScore) beatingMaxUnseen++;
  }
  wps.sort((a, b) => b - a);
  const meanWp = wps.length > 0 ? wps.reduce((a, b) => a + b, 0) / wps.length : 0;
  let wpVar = 0;
  for (let i = 0; i < wps.length; i++) {
    const d = wps[i] - meanWp;
    wpVar += d * d;
  }
  const stdWp = wps.length > 0 ? Math.sqrt(wpVar / wps.length) : 0;
  const probForBid = (b: number): number => {
    if (b < 0 || b > cardsCount) return 0;
    if (hasAce) {
      const rMax = b - 1 >= 0 && b - 1 <= nonAceCount ? dp[b - 1] : 0;
      const rMin = b <= nonAceCount ? dp[b] : 0;
      return Math.min(1, 0.90 * (rMax + rMin));
    }
    return b <= nonAceCount ? dp[b] : 0;
  };

  out[p++] = denariCount / safeCards;
  out[p++] = coppeCount / safeCards;
  out[p++] = spadeCount / safeCards;
  out[p++] = bastoniCount / safeCards;
  out[p++] = beatingMaxUnseen / safeCards;
  out[p++] = hasAce && hasHighDenari ? 1 : 0;
  out[p++] = hasAce && nonAceLowOnly ? 1 : 0;
  out[p++] = wps.length > 0 ? wps[wps.length - 1] : 0;
  out[p++] = wps.length > 1 ? wps[1] : 0;
  out[p++] = stdWp;
  out[p++] = probForBid(candidateBid + 1);
  out[p++] = probForBid(candidateBid - 1);
  out[p++] = cardsCount === 4 ? 1 : 0;
  out[p++] = cardsCount === 5 ? 1 : 0;
  out[p++] = cardsCount === 6 ? 1 : 0;
  out[p++] = cardsCount === 7 ? 1 : 0;
  out[p++] = cardsCount === 8 ? 1 : 0;
  out[p++] = activePlayers === 2 ? 1 : 0;
  out[p++] = activePlayers === 3 ? 1 : 0;
  out[p++] = activePlayers === 4 ? 1 : 0;
  out[p++] = activePlayers >= 6 ? 1 : 0;
  out[p++] = state.roundSequence.length > 0 ? state.roundIndex / state.roundSequence.length : 0;

  return out;
}

export function scoreMaestroBidsWithNet(
  net: DecodedMlp,
  baseInput: Omit<MaestroBidFeatureInput, 'candidateBid'>,
  bids: readonly number[]
): Float64Array {
  const isV4 = net.inputDim === MAESTRO_BID_V4_DIM;
  const buf = new Float32Array(isV4 ? MAESTRO_BID_V4_DIM : MAESTRO_BID_FEATURE_DIM);
  const out = new Float64Array(bids.length);
  for (let i = 0; i < bids.length; i++) {
    if (isV4) {
      extractMaestroBidFeaturesV4({ ...baseInput, candidateBid: bids[i] }, buf);
    } else {
      extractMaestroBidFeatures({ ...baseInput, candidateBid: bids[i] }, buf);
    }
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
const SHARED_BISCA_V4_PREFIX = new Float32Array(MAESTRO_PLAY_Q_V4_STATE_DIM);
const SHARED_BISCA_V4_SUFFIXES = new Float32Array(10 * MAESTRO_PLAY_Q_V4_ACTION_DIM);
const SHARED_BISCA_WORLD_BUF = new Float32Array(MAESTRO_WORLD_VALUE_V4_DIM);

function fillBiscaPlayQV4Prefix(
  shared: MaestroPlayQInput,
  profile: BiscaBayesianProfile | undefined,
  out: Float32Array
): {
  remCardsNow: number;
  myNeed: number;
  totalOppNeed: number;
  behindNeedsRatio: number;
  behindUrgentRatio: number;
  behindSatisfiedRatio: number;
  behindAt1LifeRatio: number;
  behindNoAceRatio: number;
  tableWinnerNeeds: number;
  tableWinnerAt1Life: number;
  activePlayers: number;
  behindOpps: number[];
  noAceLikely: readonly boolean[] | undefined;
} {
  out.fill(0);
  const {
    state,
    botIdx,
    unseenSorted,
    winProbTable,
    currentBestDeckIdx,
    currentBestIsAceMin,
    currentBestIsAceMax,
    tableWinnerIdx,
  } = shared;
  const upperBounds = profile?.upperBounds ?? shared.upperBounds;
  const noAceLikely = profile?.noAceDenariLikely;
  const bot = state.players[botIdx];
  const eliminated = state.players.map((p) => p.eliminated);
  const activePlayers = Math.max(2, eliminated.filter((e) => !e).length);
  const numOpps = Math.max(1, activePlayers - 1);
  const tableLen = state.tableTrick.length;
  const remOpps = Math.max(0, activePlayers - 1 - tableLen);
  const remCardsNow = Math.max(1, bot.hand.length);
  const maxLives = Math.max(1, state.rules.initialLives);
  const declared = bot.declaration ?? 0;
  const myNeed = declared - bot.tricksWon;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1 ? 1 : 0;

  // Track which alive seats act after botIdx in this trick
  const actsAfterSet = new Set<number>();
  const behindOpps: number[] = [];
  let cursor = botIdx;
  for (let step = 0; step < remOpps; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (cursor === botIdx) break;
    actsAfterSet.add(cursor);
    behindOpps.push(cursor);
  }

  let totalOppNeed = 0;
  let allDeclsKnown = 1;
  let minOppLives = Infinity;
  let sumOppLives = 0;
  let oppsAt1Life = 0;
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
  let behindNoAceCount = 0;
  let behindUBBelowTable = 0;
  const isLeading = tableLen === 0;
  for (let i = 0; i < behindOpps.length; i++) {
    const oIdx = behindOpps[i];
    const opp = state.players[oIdx];
    const need = opp.declaration !== null ? opp.declaration - opp.tricksWon : 0.5;
    if (need > 0) behindNeedsCount++;
    else behindSatisfiedCount++;
    if (opp.declaration !== null && need === remCardsNow) behindUrgentCount++;
    if (opp.lives <= 1) behindAt1LifeCount++;
    if (noAceLikely?.[oIdx]) behindNoAceCount++;
    const ub = upperBounds.get(oIdx);
    if (!isLeading && ub !== undefined && ub < shared.currentBestScore) {
      behindUBBelowTable++;
    }
  }
  const behindDenom = Math.max(1, behindOpps.length);

  // 0..39: 5 alive opponents clockwise after botIdx * 8
  let p = 0;
  cursor = botIdx;
  let slotsFilled = 0;
  for (let step = 0; step < state.players.length - 1 && slotsFilled < 5; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (cursor === botIdx) break;
    const opp = state.players[cursor];
    if (opp.eliminated) continue;
    const oppNeed = opp.declaration !== null ? opp.declaration - opp.tricksWon : 0.5;
    const ub = upperBounds.get(cursor);
    let ubNorm = 1;
    if (ub !== undefined) {
      if (ub <= -10000) ubNorm = 0;
      else if (ub >= 10000) ubNorm = 1;
      else {
        let bestIdx = 39;
        for (let k = 0; k < 40; k++) {
          const sc = k === 39 ? 10000 : ((k >= 30 ? 4 : k >= 20 ? 3 : k >= 10 ? 2 : 1) * 100 + ((k % 10) + 1));
          if (sc >= ub) {
            bestIdx = k;
            break;
          }
        }
        ubNorm = bestIdx / 39;
      }
    }
    out[p++] = 1;
    out[p++] = Math.max(-1, Math.min(1, oppNeed / remCardsNow));
    out[p++] = opp.declaration !== null && oppNeed <= 0 ? 1 : 0;
    out[p++] = opp.declaration !== null && oppNeed >= remCardsNow ? 1 : 0;
    out[p++] = Math.min(1.5, opp.lives / maxLives);
    out[p++] = ubNorm;
    out[p++] = noAceLikely?.[cursor] ? 1 : 0;
    out[p++] = actsAfterSet.has(cursor) ? 1 : 0;
    slotsFilled++;
  }
  p = 40;

  // 40..63: all 24 Group 3 v3 state scalars (including explicit myNeed flags, declared, tricksWon!)
  const tableWinner = tableWinnerIdx >= 0 ? state.players[tableWinnerIdx] : null;
  const tableWinnerNeeds =
    tableWinner && tableWinner.declaration !== null
      ? Math.max(0, tableWinner.declaration - tableWinner.tricksWon)
      : 0;
  const tableWinnerSatisfied =
    !isLeading &&
    tableWinner &&
    tableWinner.declaration !== null &&
    tableWinner.tricksWon >= tableWinner.declaration
      ? 1
      : 0;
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
  out[p++] = (state.playedInRound?.length ?? 0) / Math.max(1, activePlayers * initialRoundCards);
  out[p++] = remCardsNow / 8;

  // 64..75: all 12 Group 5 v3 survival scalars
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

  // 76..87: 12 card-counting state extras
  let unseenHasAce = 0;
  for (let i = 0; i < unseenSorted.length; i++) {
    if (isAceDenari(unseenSorted[i])) {
      unseenHasAce = 1;
      break;
    }
  }
  let playedHighDenari = 0;
  for (const pc of state.playedInRound ?? []) {
    if (pc.suit === 'denari' && pc.rank >= 8) playedHighDenari++;
  }
  const unseenTopCard = unseenSorted.length > 0 ? unseenSorted[unseenSorted.length - 1] : null;
  const unseenMedCard = unseenSorted.length > 0 ? unseenSorted[Math.floor(unseenSorted.length / 2)] : null;
  let myHandDenariCnt = 0;
  let myHandCoppeCnt = 0;
  let myHandHasAce = 0;
  for (let i = 0; i < bot.hand.length; i++) {
    const c = bot.hand[i];
    if (c.suit === 'denari') {
      myHandDenariCnt++;
      if (c.rank === 1) myHandHasAce = 1;
    } else if (c.suit === 'coppe') {
      myHandCoppeCnt++;
    }
  }

  out[p++] = remOpps > 0 ? behindUBBelowTable / behindDenom : 0;
  out[p++] = unseenTopCard ? (CARD_ID_TO_DECK_IDX.get(unseenTopCard.id) ?? 0) / 39 : 0;
  out[p++] = unseenMedCard ? (CARD_ID_TO_DECK_IDX.get(unseenMedCard.id) ?? 0) / 39 : 0;
  out[p++] = unseenHasAce;
  out[p++] = playedHighDenari / 3;
  out[p++] = ((state.playedInRound?.length ?? 0) + tableLen) / 40;
  out[p++] = remCardsNow <= 2 ? 1 : 0;
  out[p++] = remCardsNow === 2 ? 1 : 0;
  out[p++] = remOpps > 0 ? behindNoAceCount / behindDenom : 0;
  out[p++] = myHandDenariCnt / 8;
  out[p++] = myHandCoppeCnt / 8;
  out[p++] = myHandHasAce;

  return {
    remCardsNow,
    myNeed,
    totalOppNeed,
    behindNeedsRatio: remOpps > 0 ? behindNeedsCount / behindDenom : 0,
    behindUrgentRatio: remOpps > 0 ? behindUrgentCount / behindDenom : 0,
    behindSatisfiedRatio: remOpps > 0 ? behindSatisfiedCount / behindDenom : 0,
    behindAt1LifeRatio: remOpps > 0 ? behindAt1LifeCount / behindDenom : 0,
    behindNoAceRatio: remOpps > 0 ? behindNoAceCount / behindDenom : 0,
    tableWinnerNeeds,
    tableWinnerAt1Life,
    activePlayers,
    behindOpps,
    noAceLikely,
  };
}

function fillBiscaPlayQV4Suffix(
  shared: MaestroPlayQInput,
  pre: ReturnType<typeof fillBiscaPlayQV4Prefix>,
  profile: BiscaBayesianProfile | undefined,
  cand: SimCandidate,
  allCandidates: readonly SimCandidate[],
  out: Float32Array,
  baseOffset: number
): void {
  const {
    state,
    botIdx,
    unseenSorted,
    winProbTable,
    currentBestScore,
    currentBestDeckIdx,
    currentBestIsAceMin,
  } = shared;
  const upperBounds = profile?.upperBounds ?? shared.upperBounds;
  const bot = state.players[botIdx];
  const isLeading = state.tableTrick.length === 0;
  const isLastSeat = pre.behindOpps.length === 0;
  const isAce = isAceDenari(cand.card);
  const choice: AceDenariChoice = cand.aceChoice ?? 'max';
  const isAceMax = isAce && choice === 'max';
  const isAceMin = isAce && choice === 'min';
  const effScore = cardScore(cand.card, choice);
  const candDeckIdx = CARD_ID_TO_DECK_IDX.get(cand.card.id) ?? 0;
  const candWinProb = isAceMin ? 0 : isAceMax ? 1 : winProbTable[candDeckIdx];
  const candStrengthNorm = isAceMin ? -0.1 : candDeckIdx / 39;
  const beatsTable = isLeading || effScore > currentBestScore;

  let unseenAbove = 0;
  let unseenBelow = 0;
  for (let i = 0; i < unseenSorted.length; i++) {
    if (cardScore(unseenSorted[i], 'max') > effScore) unseenAbove++;
    else unseenBelow++;
  }
  const uTotal = Math.max(1, unseenSorted.length);
  const isGuaranteedWin = beatsTable && (isLastSeat || unseenAbove === 0) ? 1 : 0;
  const isGuaranteedLoss = (!isLeading && !beatsTable) || isAceMin ? 1 : 0;

  let minWinnerScore = Infinity;
  let maxWinnerScore = -Infinity;
  let minLoserScore = Infinity;
  let maxLoserScore = -Infinity;
  let handRankLower = 0;
  const candMaxSc = cardScore(cand.card, 'max');
  for (let i = 0; i < bot.hand.length; i++) {
    if (cardScore(bot.hand[i], 'max') < candMaxSc) handRankLower++;
  }
  for (let i = 0; i < allCandidates.length; i++) {
    const c = allCandidates[i];
    const sc = cardScore(c.card, c.aceChoice ?? 'max');
    if (isLeading || sc > currentBestScore) {
      if (sc < minWinnerScore) minWinnerScore = sc;
      if (sc > maxWinnerScore) maxWinnerScore = sc;
    } else {
      if (sc < minLoserScore) minLoserScore = sc;
      if (sc > maxLoserScore) maxLoserScore = sc;
    }
  }

  let p = baseOffset;
  // 0..17: exact Group 1 v3 Action (18)
  out[p++] = candWinProb;
  out[p++] = candStrengthNorm;
  out[p++] = isAce ? 1 : 0;
  out[p++] = isAceMax ? 1 : 0;
  out[p++] = isAceMin ? 1 : 0;
  out[p++] = beatsTable ? 1 : 0;
  out[p++] = isLeading ? 1 : 0;
  out[p++] = isLastSeat ? 1 : 0;
  out[p++] = isGuaranteedWin;
  out[p++] = isGuaranteedLoss;
  out[p++] = beatsTable && effScore === minWinnerScore ? 1 : 0;
  out[p++] = beatsTable && effScore === maxWinnerScore ? 1 : 0;
  out[p++] = !beatsTable && effScore === maxLoserScore ? 1 : 0;
  out[p++] = !beatsTable && effScore === minLoserScore ? 1 : 0;
  out[p++] = bot.hand.length > 1 ? handRankLower / (bot.hand.length - 1) : 0;
  out[p++] = unseenAbove / uTotal;
  out[p++] = unseenBelow / uTotal;
  out[p++] = isLeading
    ? 0
    : Math.max(
        -1,
        Math.min(1, ((isAceMin ? -4 : candDeckIdx) - (currentBestIsAceMin ? -4 : currentBestDeckIdx)) / 39)
      );

  // 18..39: exact Group 2 v3 Remaining hand post-move (top 6 cards * 3 + 4 = 22)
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
  const remCardsAfter = Math.max(0, bot.hand.length - 1);
  out[p++] = remCardsAfter / 8;
  out[p++] = remExpectedWins / 8;
  out[p++] = remHasAce;
  out[p++] = Math.max(
    -1,
    Math.min(1, (pre.myNeed - (beatsTable ? candWinProb : 0)) / Math.max(1, remCardsAfter))
  );

  // 40..51: 12 explicit need-action interactions, traps & suit flags
  const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseenSorted);
  const aceSab = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseenSorted);
  let behindUBBelowCand = 0;
  const candEffForBehind = isAceMin ? -10000 : effScore;
  for (let i = 0; i < pre.behindOpps.length; i++) {
    const ub = upperBounds.get(pre.behindOpps[i]);
    if (ub !== undefined && ub < candEffForBehind) {
      behindUBBelowCand++;
    }
  }
  const behindDenom = Math.max(1, pre.behindOpps.length);

  out[p++] = candWinProb * (pre.myNeed > 0 ? 1 : -1);
  out[p++] = pre.myNeed <= 0 && !beatsTable && !isLeading ? 1 : 0;
  out[p++] = pre.myNeed <= 0 && beatsTable && !isLeading ? 1 : 0;
  out[p++] = pre.myNeed > 0 && beatsTable ? 1 : 0;
  out[p++] = pre.behindOpps.length > 0 ? behindUBBelowCand / behindDenom : 0;
  out[p++] = trapEval.causesPiccionato ? 1 : 0;
  out[p++] = Math.min(1, Math.max(-0.5, trapEval.immediateBonus / 3));
  out[p++] = Math.min(1, aceSab.sabotageCount / 3);
  out[p++] = Math.min(1, aceSab.holdPenalty / 2);
  out[p++] = cand.card.suit === 'denari' ? 1 : 0;
  out[p++] = cand.card.suit === 'coppe' ? 1 : 0;
  out[p++] = cand.card.suit === 'bastoni' ? 1 : 0;
}

export function scoreMaestroPlayCandidatesWithQNetV4(
  net: DecodedMlp,
  state: BiscaMatchState,
  botIdx: number,
  candidates: readonly SimCandidate[],
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>,
  profile?: BiscaBayesianProfile
): Float64Array {
  const shared = buildMaestroPlayQSharedInput(
    state,
    botIdx,
    unseenSorted,
    winProbTable,
    profile?.upperBounds ?? upperBounds
  );
  const pre = fillBiscaPlayQV4Prefix(shared, profile, SHARED_BISCA_V4_PREFIX);
  const count = candidates.length;
  const suffixes =
    count * MAESTRO_PLAY_Q_V4_ACTION_DIM <= SHARED_BISCA_V4_SUFFIXES.length
      ? SHARED_BISCA_V4_SUFFIXES
      : new Float32Array(count * MAESTRO_PLAY_Q_V4_ACTION_DIM);
  for (let i = 0; i < count; i++) {
    fillBiscaPlayQV4Suffix(
      shared,
      pre,
      profile,
      candidates[i],
      candidates,
      suffixes,
      i * MAESTRO_PLAY_Q_V4_ACTION_DIM
    );
  }
  const out = new Float64Array(count);
  forwardLeakyMlpBatchSharedPrefix(
    net,
    SHARED_BISCA_V4_PREFIX,
    MAESTRO_PLAY_Q_V4_STATE_DIM,
    MAESTRO_PLAY_Q_V4_ACTION_DIM,
    suffixes,
    count,
    out
  );
  for (let i = 0; i < count; i++) out[i] *= MAESTRO_BISCA_TARGET_SCALE;
  return out;
}

export function extractAllMaestroPlayQFeatureVectorsV4(
  state: BiscaMatchState,
  botIdx: number,
  candidates: readonly SimCandidate[],
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>,
  profile?: BiscaBayesianProfile
): Float32Array[] {
  const shared = buildMaestroPlayQSharedInput(
    state,
    botIdx,
    unseenSorted,
    winProbTable,
    profile?.upperBounds ?? upperBounds
  );
  const prefix = new Float32Array(MAESTRO_PLAY_Q_V4_STATE_DIM);
  const pre = fillBiscaPlayQV4Prefix(shared, profile, prefix);
  return candidates.map((cand) => {
    const vec = new Float32Array(MAESTRO_PLAY_Q_V4_DIM);
    vec.set(prefix, 0);
    fillBiscaPlayQV4Suffix(shared, pre, profile, cand, candidates, vec, MAESTRO_PLAY_Q_V4_STATE_DIM);
    return vec;
  });
}

export function extractBiscaWorldValueFeatures(
  state: BiscaMatchState,
  botIdx: number,
  hands: readonly (readonly CardInstance[])[],
  decls: readonly number[],
  tricksWon: readonly number[],
  nextLeaderIdx: number,
  out: Float32Array = new Float32Array(MAESTRO_WORLD_VALUE_V4_DIM)
): Float32Array {
  out.fill(0);
  const eliminated = state.players.map((p) => p.eliminated);
  const activePlayers = Math.max(2, eliminated.filter((e) => !e).length);
  const numOpps = Math.max(1, activePlayers - 1);
  const maxLives = Math.max(1, state.rules.initialLives);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1 ? 1 : 0;
  const bot = state.players[botIdx];
  const botHand = hands[botIdx] ?? [];
  const cardsLeft = Math.max(1, botHand.length);

  // 0..15: top 8 cards sorted desc of hands[botIdx] * 2
  const botSorted = botHand
    .map((c) => ({ idx: CARD_ID_TO_DECK_IDX.get(c.id) ?? 0, ace: isAceDenari(c) ? 1 : 0 }))
    .sort((a, b) => b.idx - a.idx);
  let p = 0;
  for (let k = 0; k < 8; k++) {
    if (k < botSorted.length) {
      out[p++] = botSorted[k].idx / 39;
      out[p++] = botSorted[k].ace;
    } else {
      out[p++] = 0;
      out[p++] = 0;
    }
  }

  // 16..23: bot scalars (8)
  const myNeed = (decls[botIdx] ?? 0) - (tricksWon[botIdx] ?? 0);
  out[p++] = Math.max(-1, Math.min(1, myNeed / 8));
  out[p++] = (tricksWon[botIdx] ?? 0) / 8;
  out[p++] = (decls[botIdx] ?? 0) / 8;
  out[p++] = Math.min(1.5, bot.lives / maxLives);
  out[p++] = bot.lives <= 1 ? 1 : 0;
  out[p++] = nextLeaderIdx === botIdx ? 1 : 0;
  out[p++] = botHand.length / 8;
  out[p++] = ivanUnavailable;

  // 24..113: 5 alive opponents clockwise * 18 = 90
  let totalOppNeed = 0;
  let oppsAt1Life = 0;
  let minOppLives = Infinity;
  let sumOppLives = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (eliminated[i] || i === botIdx) continue;
    const pl = state.players[i];
    totalOppNeed += Math.max(0, (decls[i] ?? 0) - (tricksWon[i] ?? 0));
    if (pl.lives <= 1) oppsAt1Life++;
    if (pl.lives < minOppLives) minOppLives = pl.lives;
    sumOppLives += pl.lives;
  }

  let cursor = botIdx;
  let slotsFilled = 0;
  for (let step = 0; step < state.players.length - 1 && slotsFilled < 5; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (cursor === botIdx) break;
    const opp = state.players[cursor];
    if (opp.eliminated) continue;
    const oppSorted = (hands[cursor] ?? [])
      .map((c) => ({ idx: CARD_ID_TO_DECK_IDX.get(c.id) ?? 0, ace: isAceDenari(c) ? 1 : 0 }))
      .sort((a, b) => b.idx - a.idx);
    for (let k = 0; k < 6; k++) {
      if (k < oppSorted.length) {
        out[p++] = oppSorted[k].idx / 39;
        out[p++] = oppSorted[k].ace;
      } else {
        out[p++] = 0;
        out[p++] = 0;
      }
    }
    const oppNeed = (decls[cursor] ?? 0) - (tricksWon[cursor] ?? 0);
    const oppRem = Math.max(1, oppSorted.length);
    out[p++] = 1;
    out[p++] = Math.max(-1, Math.min(1, oppNeed / 8));
    out[p++] = oppNeed <= 0 ? 1 : 0;
    out[p++] = oppNeed >= oppRem ? 1 : 0;
    out[p++] = Math.min(1.5, opp.lives / maxLives);
    out[p++] = nextLeaderIdx === cursor ? 1 : 0;
    slotsFilled++;
  }
  p = 114;

  // 114..123: 10 globals
  const avgOppLives = sumOppLives / numOpps;
  out[p++] = activePlayers / 8;
  out[p++] = Math.max(-1, Math.min(1, totalOppNeed / Math.max(1, activePlayers * cardsLeft)));
  out[p++] = Math.max(-1, Math.min(1, (totalOppNeed + Math.max(0, myNeed) - cardsLeft) / activePlayers));
  out[p++] = oppsAt1Life / numOpps;
  out[p++] = Math.min(1.5, (Number.isFinite(minOppLives) ? minOppLives : 0) / maxLives);
  out[p++] = Math.min(1.5, avgOppLives / maxLives);
  out[p++] = Math.max(-1, Math.min(1, (bot.lives - avgOppLives) / maxLives));
  out[p++] = botHand.length === 2 ? 1 : 0;
  out[p++] = botHand.length === 3 ? 1 : 0;
  out[p++] = getCardsForCurrentRound(state) / 8;

  return out;
}

export function scoreBiscaWorldValue(
  net: DecodedMlp,
  state: BiscaMatchState,
  botIdx: number,
  hands: readonly (readonly CardInstance[])[],
  decls: readonly number[],
  tricksWon: readonly number[],
  nextLeaderIdx: number
): number {
  extractBiscaWorldValueFeatures(
    state,
    botIdx,
    hands,
    decls,
    tricksWon,
    nextLeaderIdx,
    SHARED_BISCA_WORLD_BUF
  );
  return forwardLeakyMlpScalar(net, SHARED_BISCA_WORLD_BUF) * MAESTRO_BISCA_TARGET_SCALE;
}

export function scoreMaestroPlayCandidatesWithQNet(
  net: DecodedMlp,
  state: BiscaMatchState,
  botIdx: number,
  candidates: readonly SimCandidate[],
  unseenSorted?: CardInstance[],
  winProbTable?: Float64Array,
  upperBounds?: Map<number, number>,
  profile?: BiscaBayesianProfile
): Float64Array {
  if (net.inputDim === MAESTRO_PLAY_Q_V4_DIM) {
    return scoreMaestroPlayCandidatesWithQNetV4(
      net,
      state,
      botIdx,
      candidates,
      unseenSorted,
      winProbTable,
      upperBounds,
      profile
    );
  }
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
