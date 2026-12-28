import {
  getNextTressettePlayerIndex,
  getTressetteIntegerPoints,
  TRESSETTE_HAND_TOTAL_POINTS,
  type TressetteMatchState,
} from './tressetteEngine';
import {
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from './tressetteAi';
import type { TressetteBayesianProfile } from './tressetteMaestroAi';

import {
  forwardLeakyMlpBatchSharedPrefix,
  forwardLeakyMlpScalar,
  type DecodedMlp,
} from '../rlMlp';
export {
  decodeQuantizedMlp,
  decodeQuantizedTensor,
  encodeQuantizedTensor,
  forwardLeakyMlpBatchSharedPrefix,
  forwardLeakyMlpScalar,
  type DecodedMlp,
  type QuantizedMlpWeights,
  type QuantizedTensor,
} from '../rlMlp';

export const TRESSETTE_Q_FEATURE_DIM = 102;
export const TRESSETTE_Q_V4_STATE_DIM = 196;
export const TRESSETTE_Q_V4_ACTION_DIM = 36;
export const TRESSETTE_Q_V4_DIM = TRESSETTE_Q_V4_STATE_DIM + TRESSETTE_Q_V4_ACTION_DIM; // 232
export const TRESSETTE_WORLD_VALUE_V4_DIM = 176;
export const TRESSETTE_Q_TARGET_SCALE = 10;

export interface TressetteTrickContext {
  leadSuitIdx: number;
  winningPower: number;
  winningPlayerIdx: number;
  trickThirds: number;
  hasAssoBastoni: boolean;
}

export interface TressetteQFeatureContext {
  state: TressetteMatchState;
  info: PublicTableKnowledge;
  profile: TressetteBayesianProfile;
  myHandFast: readonly FastCard[];
  legalFast: readonly FastCard[];
  trick: TressetteTrickContext | null;
}

interface PrecomputedTableState {
  suitCounts: Int32Array;
  has3: Uint8Array;
  has2: Uint8Array;
  hasAce: Uint8Array;
  lowGuards: Int32Array;
  highCount: Int32Array;
  oppVoidAfterCounts: Int32Array;
  oppVoidAllCounts: Int32Array;
  staticTail: Float32Array; // indices 32..101 (length 70)
  minLegalPower: number;
  legalPowerSpan: number;
}

const TAIL_START = 32;
const TAIL_LEN = TRESSETTE_Q_FEATURE_DIM - TAIL_START; // 70

function buildPrecomputedTableState(ctx: TressetteQFeatureContext): PrecomputedTableState {
  const { state, info, profile, myHandFast, legalFast, trick } = ctx;
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const target = Math.max(1, state.rules.targetScore);

  const suitCounts = new Int32Array(4);
  const has3 = new Uint8Array(4);
  const has2 = new Uint8Array(4);
  const hasAce = new Uint8Array(4);
  const lowGuards = new Int32Array(4);
  const highCount = new Int32Array(4);

  for (let i = 0; i < myHandFast.length; i++) {
    const fc = myHandFast[i];
    const s = fc.suitIdx;
    suitCounts[s]++;
    if (fc.rank === 3) has3[s] = 1;
    else if (fc.rank === 2) has2[s] = 1;
    else if (fc.rank === 1) hasAce[s] = 1;
    if (fc.power <= 3) lowGuards[s]++;
    if (fc.power >= 7) highCount[s]++;
  }

  let minLegalPower = 9;
  let maxLegalPower = 0;
  for (let i = 0; i < legalFast.length; i++) {
    const p = legalFast[i].power;
    if (p < minLegalPower) minLegalPower = p;
    if (p > maxLegalPower) maxLegalPower = p;
  }

  const oppVoidAllCounts = new Int32Array(4);
  const oppVoidAfterCounts = new Int32Array(4);
  for (let i = 0; i < n; i++) {
    if (i === botIdx) continue;
    const mask = info.knownVoidMask[i];
    for (let s = 0; s < 4; s++) {
      if ((mask & (1 << s)) !== 0) oppVoidAllCounts[s]++;
    }
  }
  let cursor = getNextTressettePlayerIndex(n, botIdx);
  for (let step = 0; step < info.remainingAfterMe; step++) {
    const mask = info.knownVoidMask[cursor];
    for (let s = 0; s < 4; s++) {
      if ((mask & (1 << s)) !== 0) oppVoidAfterCounts[s]++;
    }
    cursor = getNextTressettePlayerIndex(n, cursor);
  }

  const tail = new Float32Array(TAIL_LEN);
  let p = 0;

  // Group 3: 4 suits * 7 = 28 (indices 32..59)
  for (let s = 0; s < 4; s++) {
    tail[p++] = suitCounts[s] / 10;
    tail[p++] = has3[s];
    tail[p++] = has2[s];
    tail[p++] = hasAce[s];
    tail[p++] = Math.min(5, lowGuards[s]) / 5;
    tail[p++] = Math.min(5, Math.max(0, highCount[s] - lowGuards[s])) / 5;
    tail[p++] = info.unseenBySuit[s].length / 10;
  }

  // Group 4: Asso di Bastoni & Bastoni (10, indices 60..69)
  let tableHasBastoni2Or3 = 0;
  if (trick) {
    for (let i = 0; i < state.tableTrick.length; i++) {
      const c = state.tableTrick[i].card;
      if (c.suit === 'bastoni' && (c.rank === 2 || c.rank === 3)) {
        tableHasBastoni2Or3 = 1;
        break;
      }
    }
  }
  let probableAssoHolders = 0;
  for (let i = 0; i < n; i++) {
    if (i === botIdx) continue;
    if ((info.knownVoidMask[i] & (1 << 3)) === 0 && !profile.noAssoBastoniLikely[i]) {
      probableAssoHolders++;
    }
  }

  tail[p++] = info.assoBastoniInMyHand ? 1 : 0;
  tail[p++] = info.assoBastoniUnseen ? 1 : 0;
  tail[p++] = info.assoBastoniPlayed ? 1 : 0;
  tail[p++] = info.bastoniThreeUnseen ? 1 : 0;
  tail[p++] = info.bastoniTwoUnseen ? 1 : 0;
  tail[p++] = Math.min(4, lowGuards[3]) / 4;
  tail[p++] = info.assoBastoniUnseen && (has2[3] || has3[3]) && lowGuards[3] <= 1 ? 1 : 0;
  tail[p++] = trick && trick.hasAssoBastoni ? 1 : 0;
  tail[p++] = trick && trick.leadSuitIdx === 3 && trick.winningPower >= 8 ? 1 : 0;
  tail[p++] = probableAssoHolders / Math.max(1, n - 1);

  // Group 5: Trick & table geometry (12, indices 70..81)
  tail[p++] = state.tableTrick.length / n;
  tail[p++] = info.remainingAfterMe / Math.max(1, n - 1);
  tail[p++] = trick && trick.leadSuitIdx === 0 ? 1 : 0;
  tail[p++] = trick && trick.leadSuitIdx === 1 ? 1 : 0;
  tail[p++] = trick && trick.leadSuitIdx === 2 ? 1 : 0;
  tail[p++] = trick && trick.leadSuitIdx === 3 ? 1 : 0;
  tail[p++] = trick ? trick.winningPower / 9 : 0;
  tail[p++] = trick ? Math.min(33, trick.trickThirds) / 33 : 0;
  tail[p++] = trick && trick.trickThirds > 0 ? 1 : 0;
  tail[p++] = state.trickIndex === 0 ? 1 : 0;
  tail[p++] = info.cardsLeftInHand / 10;
  tail[p++] = n / 8;

  // Group 6: Fractional thirds, Cappotto, Sciacquone & standings (20, indices 82..101)
  const myThirds = state.players[botIdx].handThirds;
  const myMod3 = myThirds % 3;
  let othersIntPtsSum = 0;
  let maxOppScore = -1;
  let minOppScore = Infinity;
  let oppScoreSum = 0;
  for (let i = 0; i < n; i++) {
    if (i === botIdx) continue;
    othersIntPtsSum += getTressetteIntegerPoints(state.players[i].handThirds);
    const sc = state.players[i].score;
    oppScoreSum += sc;
    if (sc > maxOppScore) maxOppScore = sc;
    if (sc < minOppScore) minOppScore = sc;
  }
  const myScore = state.players[botIdx].score;
  const avgOppScore = oppScoreSum / Math.max(1, n - 1);
  const sciacquonePot = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersIntPtsSum);

  tail[p++] = Math.min(33, myThirds) / 33;
  tail[p++] = myMod3 === 0 ? 1 : 0;
  tail[p++] = myMod3 === 1 ? 1 : 0;
  tail[p++] = myMod3 === 2 ? 1 : 0;
  tail[p++] = 0; // index 86 filled per candidate
  tail[p++] = Math.min(21, othersIntPtsSum) / 21;
  tail[p++] = Math.min(TRESSETTE_HAND_TOTAL_POINTS, sciacquonePot) / TRESSETTE_HAND_TOTAL_POINTS;
  tail[p++] = info.cardsLeftInHand <= 2 ? 1 : 0;
  tail[p++] = info.cardsLeftInHand === 1 ? 1 : 0;
  tail[p++] = info.selfCappottoCandidate ? 1 : 0;
  tail[p++] = info.cappottoThreatIdx !== -1 ? 1 : 0;
  tail[p++] =
    trick && info.cappottoThreatIdx !== -1 && trick.winningPlayerIdx === info.cappottoThreatIdx ? 1 : 0;
  tail[p++] =
    trick && info.worstOpponentIdx !== -1 && trick.winningPlayerIdx === info.worstOpponentIdx ? 1 : 0;
  tail[p++] = Math.min(1.5, myScore / target);
  tail[p++] = Math.min(1.5, maxOppScore / target);
  tail[p++] = Math.min(1.5, minOppScore / target);
  tail[p++] = Math.max(-1, Math.min(1, (myScore - avgOppScore) / target));
  tail[p++] = Math.max(0, Math.min(1, (myScore / target - 0.65) / 0.35));
  tail[p++] = Math.max(0, Math.min(1, (maxOppScore / target - 0.65) / 0.35));
  tail[p++] = state.rules.leggeIvanEnabled && !state.leggeIvanUsed ? 1 : 0;

  // Keep variable referenced cleanly
  void tableHasBastoni2Or3;

  return {
    suitCounts,
    has3,
    has2,
    hasAce,
    lowGuards,
    highCount,
    oppVoidAfterCounts,
    oppVoidAllCounts,
    staticTail: tail,
    minLegalPower,
    legalPowerSpan: Math.max(1, maxLegalPower - minLegalPower),
  };
}

function fillCandidateFeatures(
  pre: PrecomputedTableState,
  ctx: TressetteQFeatureContext,
  card: FastCard,
  out: Float32Array
): void {
  const { state, info, myHandFast, trick } = ctx;
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const s = card.suitIdx;
  const isLeading = trick === null;
  const followsLeadSuit = !isLeading && s === trick.leadSuitIdx;
  const isVoidDiscard = !isLeading && !followsLeadSuit;
  const beatsCurrentTable = isLeading || (followsLeadSuit && card.power > trick.winningPower);
  const isSafeDuck = followsLeadSuit && !beatsCurrentTable;

  let candSuitLower = 0;
  let candSuitHigher = 0;
  for (let i = 0; i < myHandFast.length; i++) {
    const fc = myHandFast[i];
    if (fc.suitIdx !== s) continue;
    if (fc.power < card.power) candSuitLower++;
    else if (fc.power > card.power) candSuitHigher++;
  }

  const unseenInSuit = info.unseenBySuit[s];
  let unseenLower = 0;
  let unseenHigher = 0;
  for (let i = 0; i < unseenInSuit.length; i++) {
    if (unseenInSuit[i].power < card.power) unseenLower++;
    else unseenHigher++;
  }
  const unseenTotal = unseenInSuit.length;
  const nonVoidAfter = Math.max(0, info.remainingAfterMe - pre.oppVoidAfterCounts[s]);
  const probCandWinsTrick =
    isVoidDiscard || (!isLeading && !beatsCurrentTable)
      ? 0
      : nonVoidAfter === 0
        ? 1
        : unseenTotal === 0
          ? 1
          : Math.pow(Math.max(0, 1 - unseenHigher / unseenTotal), nonVoidAfter);

  const suitCount = pre.suitCounts[s];

  // Group 1 (0..17)
  out[0] = s === 0 ? 1 : 0;
  out[1] = s === 1 ? 1 : 0;
  out[2] = s === 2 ? 1 : 0;
  out[3] = s === 3 ? 1 : 0;
  out[4] = card.power / 9;
  out[5] = card.isAssoBastoni ? 1 : 0;
  out[6] = !card.isAssoBastoni && card.rank === 1 ? 1 : 0;
  out[7] = card.thirds === 1 ? 1 : 0;
  out[8] = card.rank === 3 ? 1 : 0;
  out[9] = card.rank === 2 ? 1 : 0;
  out[10] = card.power <= 3 ? 1 : 0;
  out[11] = isLeading ? 1 : 0;
  out[12] = followsLeadSuit ? 1 : 0;
  out[13] = isVoidDiscard ? 1 : 0;
  out[14] = beatsCurrentTable ? 1 : 0;
  out[15] = isSafeDuck ? 1 : 0;
  out[16] = followsLeadSuit && trick ? (card.power - trick.winningPower) / 9 : 0;
  out[17] = info.remainingAfterMe === 0 && beatsCurrentTable ? 1 : 0;

  // Group 2 (18..31)
  out[18] = suitCount / 10;
  out[19] = candSuitLower / 9;
  out[20] = candSuitHigher / 9;
  out[21] = suitCount === 1 ? 1 : 0;
  out[22] = suitCount === 2 ? 1 : 0;
  out[23] = unseenLower / 10;
  out[24] = unseenHigher / 10;
  out[25] = unseenTotal / 10;
  out[26] = probCandWinsTrick;
  out[27] = pre.oppVoidAllCounts[s] / Math.max(1, n - 1);
  out[28] = info.remainingAfterMe > 0 ? pre.oppVoidAfterCounts[s] / info.remainingAfterMe : 0;
  out[29] = (card.power - pre.minLegalPower) / pre.legalPowerSpan;
  out[30] = candSuitHigher === 0 ? 1 : 0;
  out[31] = candSuitLower === 0 ? 1 : 0;

  // Copy static tail (32..101) and update candidate-dependent index 86
  out.set(pre.staticTail, TAIL_START);
  const myMod3 = state.players[botIdx].handThirds % 3;
  const tThirds = trick ? trick.trickThirds : 0;
  out[86] = myMod3 + tThirds + card.thirds >= 3 ? 1 : 0;
}

export function extractTressetteQFeatures(
  ctx: TressetteQFeatureContext,
  card: FastCard,
  out: Float32Array = new Float32Array(TRESSETTE_Q_FEATURE_DIM)
): Float32Array {
  const pre = buildPrecomputedTableState(ctx);
  fillCandidateFeatures(pre, ctx, card, out);
  return out;
}

const SHARED_Q_FEATURE_BUF = new Float32Array(TRESSETTE_Q_FEATURE_DIM);
const SHARED_TRESSETTE_V4_PREFIX = new Float32Array(TRESSETTE_Q_V4_STATE_DIM);
const SHARED_TRESSETTE_V4_SUFFIXES = new Float32Array(10 * TRESSETTE_Q_V4_ACTION_DIM);
const SHARED_TRESSETTE_WORLD_BUF = new Float32Array(TRESSETTE_WORLD_VALUE_V4_DIM);

function fillTressetteQV4Prefix(
  pre: PrecomputedTableState,
  ctx: TressetteQFeatureContext,
  out: Float32Array
): void {
  out.fill(0);
  const { state, info, profile, myHandFast, trick } = ctx;
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const target = Math.max(1, state.rules.targetScore);

  // 0..39: 40-bit myHand mask
  for (let i = 0; i < myHandFast.length; i++) {
    out[myHandFast[i].deckIdx] = 1;
  }
  // 40..79: 40-bit unseen mask
  for (let i = 0; i < info.unseenCards.length; i++) {
    out[40 + info.unseenCards[i].deckIdx] = 1;
  }

  // 80..111: 4 suits * 8 = 32
  let p = 80;
  for (let s = 0; s < 4; s++) {
    const uList = info.unseenBySuit[s];
    let unseenThirds = 0;
    let unseenHigh = 0;
    let unseenFigs = 0;
    let unseenLow = 0;
    for (let i = 0; i < uList.length; i++) {
      const fc = uList[i];
      unseenThirds += fc.thirds;
      if (fc.rank === 3 || fc.rank === 2 || fc.rank === 1) unseenHigh++;
      else if (fc.rank >= 8) unseenFigs++;
      else unseenLow++;
    }
    const myVulnHigh = Math.max(0, pre.highCount[s] - pre.lowGuards[s]);
    out[p++] = Math.min(33, unseenThirds) / 33;
    out[p++] = unseenHigh / 3;
    out[p++] = unseenFigs / 3;
    out[p++] = unseenLow / 4;
    out[p++] = pre.suitCounts[s] / 10;
    out[p++] = Math.min(5, pre.lowGuards[s]) / 5;
    out[p++] = Math.min(4, myVulnHigh) / 4;
    out[p++] = info.remainingAfterMe > 0 ? pre.oppVoidAfterCounts[s] / info.remainingAfterMe : 0;
  }

  // Track seats acting after botIdx in current trick
  const afterSet = new Set<number>();
  let cur = getNextTressettePlayerIndex(n, botIdx);
  for (let step = 0; step < info.remainingAfterMe; step++) {
    afterSet.add(cur);
    cur = getNextTressettePlayerIndex(n, cur);
  }

  // 112..171: 5 clockwise opponents * 12 = 60
  p = 112;
  let othersIntPtsSum = 0;
  let maxOppScore = -1;
  let oppScoreSum = 0;
  let probableAssoHolders = 0;
  for (let i = 0; i < n; i++) {
    if (i === botIdx) continue;
    othersIntPtsSum += getTressetteIntegerPoints(state.players[i].handThirds);
    const sc = state.players[i].score;
    oppScoreSum += sc;
    if (sc > maxOppScore) maxOppScore = sc;
    if ((info.knownVoidMask[i] & (1 << 3)) === 0 && !profile.noAssoBastoniLikely[i]) {
      probableAssoHolders++;
    }
  }

  cur = botIdx;
  let slots = 0;
  for (let step = 0; step < n - 1 && slots < 5; step++) {
    cur = getNextTressettePlayerIndex(n, cur);
    if (cur === botIdx) break;
    const opp = state.players[cur];
    const t = opp.handThirds;
    const mod3 = t % 3;
    const vMask = info.knownVoidMask[cur];
    const isWinner = Boolean(trick && trick.winningPlayerIdx === cur);
    out[p++] = 1;
    out[p++] = Math.min(33, t) / 33;
    out[p++] = mod3 === 1 ? 1 : 0;
    out[p++] = mod3 === 2 ? 1 : 0;
    out[p++] = Math.min(1.5, opp.score / target);
    out[p++] = Math.max(0, Math.min(1, (opp.score / target - 0.65) / 0.35));
    out[p++] = (vMask & 1) !== 0 ? 1 : 0;
    out[p++] = (vMask & 2) !== 0 ? 1 : 0;
    out[p++] = (vMask & 4) !== 0 ? 1 : 0;
    out[p++] = (vMask & 8) !== 0 ? 1 : 0;
    out[p++] = profile.noAssoBastoniLikely[cur] ? 1 : 0;
    out[p++] = isWinner ? 1 : afterSet.has(cur) ? 0.5 : 0;
    slots++;
  }

  // 172..195: 24 globals
  p = 172;
  const myThirds = state.players[botIdx].handThirds;
  const myScore = state.players[botIdx].score;
  const avgOppScore = oppScoreSum / Math.max(1, n - 1);
  const sciacquonePot = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersIntPtsSum);

  out[p++] = info.assoBastoniInMyHand ? 1 : 0;
  out[p++] = info.assoBastoniUnseen ? 1 : 0;
  out[p++] = info.assoBastoniPlayed ? 1 : 0;
  out[p++] = info.bastoniThreeUnseen ? 1 : 0;
  out[p++] = info.bastoniTwoUnseen ? 1 : 0;
  out[p++] = probableAssoHolders / Math.max(1, n - 1);
  out[p++] = state.tableTrick.length / n;
  out[p++] = info.remainingAfterMe / Math.max(1, n - 1);
  out[p++] = trick && trick.leadSuitIdx === 0 ? 1 : 0;
  out[p++] = trick && trick.leadSuitIdx === 1 ? 1 : 0;
  out[p++] = trick && trick.leadSuitIdx === 2 ? 1 : 0;
  out[p++] = trick && trick.leadSuitIdx === 3 ? 1 : 0;
  out[p++] = trick ? trick.winningPower / 9 : 0;
  out[p++] = trick ? Math.min(33, trick.trickThirds) / 33 : 0;
  out[p++] = trick && trick.hasAssoBastoni ? 1 : 0;
  out[p++] = info.cardsLeftInHand / 10;
  out[p++] = n / 8;
  out[p++] = Math.min(33, myThirds) / 33;
  out[p++] = Math.min(1.5, myScore / target);
  out[p++] = Math.max(-1, Math.min(1, (myScore - avgOppScore) / target));
  out[p++] = info.selfCappottoCandidate ? 1 : 0;
  out[p++] = info.cappottoThreatIdx !== -1 ? 1 : 0;
  out[p++] = Math.min(TRESSETTE_HAND_TOTAL_POINTS, sciacquonePot) / TRESSETTE_HAND_TOTAL_POINTS;
  out[p++] = state.rules.leggeIvanEnabled && !state.leggeIvanUsed ? 1 : 0;
}

function fillTressetteQV4Suffix(
  pre: PrecomputedTableState,
  ctx: TressetteQFeatureContext,
  card: FastCard,
  out: Float32Array,
  baseOffset: number
): void {
  const { state, info, myHandFast, trick } = ctx;
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const s = card.suitIdx;
  const isLeading = trick === null;
  const followsLeadSuit = !isLeading && s === trick.leadSuitIdx;
  const isVoidDiscard = !isLeading && !followsLeadSuit;
  const beatsCurrentTable = isLeading || (followsLeadSuit && card.power > trick.winningPower);
  const isSafeDuck = followsLeadSuit && !beatsCurrentTable;

  let candSuitLower = 0;
  let candSuitHigher = 0;
  for (let i = 0; i < myHandFast.length; i++) {
    const fc = myHandFast[i];
    if (fc.suitIdx !== s) continue;
    if (fc.power < card.power) candSuitLower++;
    else if (fc.power > card.power) candSuitHigher++;
  }

  const unseenInSuit = info.unseenBySuit[s];
  let unseenLower = 0;
  let unseenHigher = 0;
  let unseenLowerThirds = 0;
  let unseenHigherThirds = 0;
  for (let i = 0; i < unseenInSuit.length; i++) {
    const uc = unseenInSuit[i];
    if (uc.power < card.power) {
      unseenLower++;
      unseenLowerThirds += uc.thirds;
    } else {
      unseenHigher++;
      unseenHigherThirds += uc.thirds;
    }
  }
  const unseenTotal = unseenInSuit.length;
  const nonVoidAfter = Math.max(0, info.remainingAfterMe - pre.oppVoidAfterCounts[s]);
  const probCandWinsTrick =
    isVoidDiscard || (!isLeading && !beatsCurrentTable)
      ? 0
      : nonVoidAfter === 0
        ? 1
        : unseenTotal === 0
          ? 1
          : Math.pow(Math.max(0, 1 - unseenHigher / unseenTotal), nonVoidAfter);

  const suitCount = pre.suitCounts[s];
  const myMod3 = state.players[botIdx].handThirds % 3;
  const tThirds = trick ? trick.trickThirds : 0;
  const crossesInteger = myMod3 + tThirds + card.thirds >= 3 ? 1 : 0;
  const voidDumpAssoRisk =
    !card.isAssoBastoni &&
    info.assoBastoniUnseen &&
    isLeading &&
    pre.oppVoidAfterCounts[s] > 0
      ? 1
      : 0;

  let p = baseOffset;
  // 0..17
  out[p++] = s === 0 ? 1 : 0;
  out[p++] = s === 1 ? 1 : 0;
  out[p++] = s === 2 ? 1 : 0;
  out[p++] = s === 3 ? 1 : 0;
  out[p++] = card.power / 9;
  out[p++] = card.isAssoBastoni ? 1 : 0;
  out[p++] = !card.isAssoBastoni && card.rank === 1 ? 1 : 0;
  out[p++] = card.thirds === 1 ? 1 : 0;
  out[p++] = card.rank === 3 ? 1 : 0;
  out[p++] = card.rank === 2 ? 1 : 0;
  out[p++] = card.power <= 3 ? 1 : 0;
  out[p++] = isLeading ? 1 : 0;
  out[p++] = followsLeadSuit ? 1 : 0;
  out[p++] = isVoidDiscard ? 1 : 0;
  out[p++] = beatsCurrentTable ? 1 : 0;
  out[p++] = isSafeDuck ? 1 : 0;
  out[p++] = followsLeadSuit && trick ? (card.power - trick.winningPower) / 9 : 0;
  out[p++] = info.remainingAfterMe === 0 && beatsCurrentTable ? 1 : 0;
  // 18..31
  out[p++] = suitCount / 10;
  out[p++] = candSuitLower / 9;
  out[p++] = candSuitHigher / 9;
  out[p++] = suitCount === 1 ? 1 : 0;
  out[p++] = suitCount === 2 ? 1 : 0;
  out[p++] = unseenLower / 10;
  out[p++] = unseenHigher / 10;
  out[p++] = unseenTotal / 10;
  out[p++] = probCandWinsTrick;
  out[p++] = pre.oppVoidAllCounts[s] / Math.max(1, n - 1);
  out[p++] = info.remainingAfterMe > 0 ? pre.oppVoidAfterCounts[s] / info.remainingAfterMe : 0;
  out[p++] = (card.power - pre.minLegalPower) / pre.legalPowerSpan;
  out[p++] = candSuitHigher === 0 ? 1 : 0;
  out[p++] = candSuitLower === 0 ? 1 : 0;
  // 32..35 (4 new v4 action features)
  out[p++] = crossesInteger;
  out[p++] = Math.min(33, unseenHigherThirds) / 33;
  out[p++] = Math.min(33, unseenLowerThirds) / 33;
  out[p++] = voidDumpAssoRisk;
}

export function scoreTressetteCandidatesWithQNetV4(
  net: DecodedMlp,
  ctx: TressetteQFeatureContext
): Float64Array {
  const pre = buildPrecomputedTableState(ctx);
  fillTressetteQV4Prefix(pre, ctx, SHARED_TRESSETTE_V4_PREFIX);
  const count = ctx.legalFast.length;
  const suffixes =
    count * TRESSETTE_Q_V4_ACTION_DIM <= SHARED_TRESSETTE_V4_SUFFIXES.length
      ? SHARED_TRESSETTE_V4_SUFFIXES
      : new Float32Array(count * TRESSETTE_Q_V4_ACTION_DIM);
  for (let i = 0; i < count; i++) {
    fillTressetteQV4Suffix(pre, ctx, ctx.legalFast[i], suffixes, i * TRESSETTE_Q_V4_ACTION_DIM);
  }
  const out = new Float64Array(count);
  forwardLeakyMlpBatchSharedPrefix(
    net,
    SHARED_TRESSETTE_V4_PREFIX,
    TRESSETTE_Q_V4_STATE_DIM,
    TRESSETTE_Q_V4_ACTION_DIM,
    suffixes,
    count,
    out
  );
  for (let i = 0; i < count; i++) out[i] *= TRESSETTE_Q_TARGET_SCALE;
  return out;
}

export function extractAllTressetteQFeatureVectorsV4(
  ctx: TressetteQFeatureContext
): Float32Array[] {
  const pre = buildPrecomputedTableState(ctx);
  const prefix = new Float32Array(TRESSETTE_Q_V4_STATE_DIM);
  fillTressetteQV4Prefix(pre, ctx, prefix);
  return ctx.legalFast.map((fc) => {
    const vec = new Float32Array(TRESSETTE_Q_V4_DIM);
    vec.set(prefix, 0);
    fillTressetteQV4Suffix(pre, ctx, fc, vec, TRESSETTE_Q_V4_STATE_DIM);
    return vec;
  });
}

export function extractTressetteWorldValueFeatures(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  hands: readonly (readonly FastCard[])[],
  handThirds: Int32Array | readonly number[],
  nextLeaderIdx: number,
  assoBastoniOut: boolean,
  out: Float32Array = new Float32Array(TRESSETTE_WORLD_VALUE_V4_DIM)
): Float32Array {
  out.fill(0);
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const target = Math.max(1, state.rules.targetScore);
  const botHand = hands[botIdx] ?? [];
  const cardsLeft = botHand.length;

  // 0..39: 40-bit bot hand mask
  const mySuitCount = [0, 0, 0, 0];
  const myHighCount = [0, 0, 0, 0];
  const myLowGuards = [0, 0, 0, 0];
  const myMinPwr = [99, 99, 99, 99];
  const myMaxPwr = [-1, -1, -1, -1];
  let botHasAsso = 0;
  for (let i = 0; i < botHand.length; i++) {
    const fc = botHand[i];
    out[fc.deckIdx] = 1;
    const s = fc.suitIdx;
    mySuitCount[s]++;
    if (fc.power >= 7) myHighCount[s]++;
    if (fc.power <= 3) myLowGuards[s]++;
    if (fc.power < myMinPwr[s]) myMinPwr[s] = fc.power;
    if (fc.power > myMaxPwr[s]) myMaxPwr[s] = fc.power;
    if (fc.isAssoBastoni) botHasAsso = 1;
  }

  // 40..109: 5 clockwise opponents * 14 = 70
  const remThirdsInSuit = [0, 0, 0, 0];
  const oppVoidCount = [0, 0, 0, 0];
  const oppLowerThanBotMin = [0, 0, 0, 0];
  const oppHigherThanBotMax = [0, 0, 0, 0];
  const oppHighCount = [0, 0, 0, 0];
  let othersIntPtsSum = 0;
  let maxOppScore = -1;
  let minOppScore = Infinity;
  let oppScoreSum = 0;
  let playersWithPts = 0;
  let onlyScorerIdx = -1;
  let onlyScorerPts = 0;

  for (let i = 0; i < n; i++) {
    const intPts = getTressetteIntegerPoints(handThirds[i] ?? 0);
    if (intPts > 0) {
      playersWithPts++;
      onlyScorerIdx = i;
      onlyScorerPts = intPts;
    }
    if (i === botIdx) continue;
    othersIntPtsSum += intPts;
    const sc = state.players[i].score;
    oppScoreSum += sc;
    if (sc > maxOppScore) maxOppScore = sc;
    if (sc < minOppScore) minOppScore = sc;

    const h = hands[i] ?? [];
    const hasSuit = [0, 0, 0, 0];
    for (let k = 0; k < h.length; k++) {
      const fc = h[k];
      const s = fc.suitIdx;
      hasSuit[s]++;
      remThirdsInSuit[s] += fc.thirds;
      if (fc.power >= 7) oppHighCount[s]++;
      if (mySuitCount[s] > 0) {
        if (fc.power < myMinPwr[s]) oppLowerThanBotMin[s]++;
        if (fc.power > myMaxPwr[s]) oppHigherThanBotMax[s]++;
      }
    }
    for (let s = 0; s < 4; s++) {
      if (hasSuit[s] === 0) oppVoidCount[s]++;
    }
  }

  let p = 40;
  let cur = botIdx;
  let slots = 0;
  for (let step = 0; step < n - 1 && slots < 5; step++) {
    cur = getNextTressettePlayerIndex(n, cur);
    if (cur === botIdx) break;
    const h = hands[cur] ?? [];
    const sCnt = [0, 0, 0, 0];
    let hasB3 = 0;
    let hasB2 = 0;
    let hasBA = 0;
    let highCnt = 0;
    let handT = 0;
    for (let k = 0; k < h.length; k++) {
      const fc = h[k];
      sCnt[fc.suitIdx]++;
      if (fc.suitIdx === 3) {
        if (fc.rank === 3) hasB3 = 1;
        else if (fc.rank === 2) hasB2 = 1;
        else if (fc.rank === 1) hasBA = 1;
      }
      if (fc.power >= 7) highCnt++;
      handT += fc.thirds;
    }
    const t = handThirds[cur] ?? 0;
    const mod3 = t % 3;
    out[p++] = sCnt[0] / 10;
    out[p++] = sCnt[1] / 10;
    out[p++] = sCnt[2] / 10;
    out[p++] = sCnt[3] / 10;
    out[p++] = hasB3;
    out[p++] = hasB2;
    out[p++] = hasBA;
    out[p++] = highCnt / 12;
    out[p++] = Math.min(33, handT) / 33;
    out[p++] = Math.min(33, t) / 33;
    out[p++] = mod3 === 1 ? 1 : 0;
    out[p++] = mod3 === 2 ? 1 : 0;
    out[p++] = Math.min(1.5, state.players[cur].score / target);
    out[p++] = nextLeaderIdx === cur ? 1 : 0;
    slots++;
  }

  // 110..141: 4 suits * 8 = 32
  p = 110;
  for (let s = 0; s < 4; s++) {
    const forcedHigh = Math.max(0, myHighCount[s] - myLowGuards[s]);
    const unguardedHigh = myHighCount[s] > 0 && myLowGuards[s] <= 1 ? 1 : 0;
    const assoThreat = s === 3 && assoBastoniOut && !botHasAsso ? 1 : 0;
    out[p++] = mySuitCount[s] / 10;
    out[p++] = Math.min(33, remThirdsInSuit[s]) / 33;
    out[p++] = oppVoidCount[s] / Math.max(1, n - 1);
    out[p++] = oppLowerThanBotMin[s] / 10;
    out[p++] = oppHigherThanBotMax[s] / 10;
    out[p++] = Math.min(4, forcedHigh) / 4;
    out[p++] = unguardedHigh;
    out[p++] = assoThreat;
  }

  // 142..175: 34 globals
  p = 142;
  const myThirds = handThirds[botIdx] ?? 0;
  const myMod3 = myThirds % 3;
  const sciacquonePot = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersIntPtsSum);
  const selfCappotto = playersWithPts === 1 && onlyScorerIdx === botIdx && onlyScorerPts >= 11 ? 1 : 0;
  const oppCappotto = playersWithPts === 1 && onlyScorerIdx !== botIdx && onlyScorerPts >= 10 ? 1 : 0;
  const myScore = state.players[botIdx].score;
  const avgOppScore = oppScoreSum / Math.max(1, n - 1);

  out[p++] = cardsLeft / 10;
  out[p++] = n / 8;
  out[p++] = nextLeaderIdx === botIdx ? 1 : 0;
  out[p++] = assoBastoniOut ? 1 : 0;
  out[p++] = botHasAsso;
  out[p++] = Math.min(33, myThirds) / 33;
  out[p++] = myMod3 === 0 ? 1 : 0;
  out[p++] = myMod3 === 1 ? 1 : 0;
  out[p++] = myMod3 === 2 ? 1 : 0;
  out[p++] = Math.min(21, othersIntPtsSum) / 21;
  out[p++] = Math.min(TRESSETTE_HAND_TOTAL_POINTS, sciacquonePot) / TRESSETTE_HAND_TOTAL_POINTS;
  out[p++] = selfCappotto;
  out[p++] = oppCappotto;
  out[p++] = Math.min(1.5, myScore / target);
  out[p++] = Math.min(1.5, maxOppScore / target);
  out[p++] = Math.min(1.5, (Number.isFinite(minOppScore) ? minOppScore : 0) / target);
  out[p++] = Math.max(-1, Math.min(1, (myScore - avgOppScore) / target));
  out[p++] = Math.max(0, Math.min(1, (myScore / target - 0.65) / 0.35));
  out[p++] = Math.max(0, Math.min(1, (maxOppScore / target - 0.65) / 0.35));
  out[p++] = state.rules.leggeIvanEnabled && !state.leggeIvanUsed ? 1 : 0;
  for (let s = 0; s < 4; s++) out[p++] = myHighCount[s] / 3;
  for (let s = 0; s < 4; s++) out[p++] = oppHighCount[s] / 3;
  for (let s = 0; s < 4; s++) out[p++] = Math.min(4, myLowGuards[s]) / 4;
  out[p++] = cardsLeft <= 2 ? 1 : 0;
  out[p++] = cardsLeft <= 3 ? 1 : 0;

  return out;
}

export function scoreTressetteWorldValue(
  net: DecodedMlp,
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  hands: readonly (readonly FastCard[])[],
  handThirds: Int32Array | readonly number[],
  nextLeaderIdx: number,
  assoBastoniOut: boolean
): number {
  extractTressetteWorldValueFeatures(
    state,
    info,
    hands,
    handThirds,
    nextLeaderIdx,
    assoBastoniOut,
    SHARED_TRESSETTE_WORLD_BUF
  );
  return forwardLeakyMlpScalar(net, SHARED_TRESSETTE_WORLD_BUF) * TRESSETTE_Q_TARGET_SCALE;
}

export function scoreTressetteCandidatesWithQNet(
  net: DecodedMlp,
  ctx: TressetteQFeatureContext
): Float64Array {
  if (net.inputDim === TRESSETTE_Q_V4_DIM) {
    return scoreTressetteCandidatesWithQNetV4(net, ctx);
  }
  const pre = buildPrecomputedTableState(ctx);
  const out = new Float64Array(ctx.legalFast.length);
  for (let i = 0; i < ctx.legalFast.length; i++) {
    fillCandidateFeatures(pre, ctx, ctx.legalFast[i], SHARED_Q_FEATURE_BUF);
    out[i] = forwardLeakyMlpScalar(net, SHARED_Q_FEATURE_BUF) * TRESSETTE_Q_TARGET_SCALE;
  }
  return out;
}

export function extractAllTressetteQFeatureVectors(
  ctx: TressetteQFeatureContext
): Float32Array[] {
  const pre = buildPrecomputedTableState(ctx);
  const vectors: Float32Array[] = new Array(ctx.legalFast.length);
  for (let i = 0; i < ctx.legalFast.length; i++) {
    const buf = new Float32Array(TRESSETTE_Q_FEATURE_DIM);
    fillCandidateFeatures(pre, ctx, ctx.legalFast[i], buf);
    vectors[i] = buf;
  }
  return vectors;
}

export function createDummyTressetteCard(cardId: string): FastCard {
  const [suit, rankStr] = cardId.split('-');
  return toFastCard({
    id: cardId,
    suit: suit as FastCard['suit'],
    rank: Number(rankStr) as FastCard['rank'],
  });
}
