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
  forwardLeakyMlpScalar,
  type DecodedMlp,
} from '../rlMlp';
export {
  decodeQuantizedMlp,
  decodeQuantizedTensor,
  encodeQuantizedTensor,
  forwardLeakyMlpScalar,
  type DecodedMlp,
  type QuantizedMlpWeights,
  type QuantizedTensor,
} from '../rlMlp';

export const TRESSETTE_Q_FEATURE_DIM = 102;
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

export function scoreTressetteCandidatesWithQNet(
  net: DecodedMlp,
  ctx: TressetteQFeatureContext
): Float64Array {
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
