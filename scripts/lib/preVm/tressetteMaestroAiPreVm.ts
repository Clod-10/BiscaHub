import type { CardInstance } from '../../../src/games/bisca/biscaEngine';
import {
  getNextTressettePlayerIndex,
  getTressetteLeggeIvanReviveScore,
  TRESSETTE_HAND_TOTAL_POINTS,
  type TressetteMatchState,
  type TressettePlayedCard,
} from '../../../src/games/tressette/tressetteEngine';
import {
  buildPublicKnowledge,
  canonicalizeBotHand,
  findRolloutCappottoThreat,
  getCurrentTrickState,
  getFastLegalIndices,
  getTressettePersonalityTraits,
  pickExactPenultimateLastOpponentCard,
  pickFastRolloutCard,
  sampleDeterminizedHands,
  scoreCandidatePenalty,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../../../src/games/tressette/tressetteAi';
import {
  decodeQuantizedMlp,
  scoreTressetteCandidatesWithQNet,
  type DecodedMlp,
} from '../../../src/games/tressette/tressetteRlFeatures';
import { TRESSETTE_Q_WEIGHTS } from './tressetteRlWeightsPreVm';

const BASTONI_IDX = 3;

let cachedDecodedQNet: DecodedMlp | null = null;
function getDecodedTressetteQNet(): DecodedMlp {
  if (!cachedDecodedQNet) {
    cachedDecodedQNet = decodeQuantizedMlp(TRESSETTE_Q_WEIGHTS);
  }
  return cachedDecodedQNet;
}

function isCloudflareWorkerRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

export interface TressetteBayesianProfile {
  enrichedInfo: PublicTableKnowledge;
  noAssoBastoniLikely: boolean[];
  overtakeLowCeiling: { suitIdx: number; maxLowPower: number }[][];
}

/**
 * Extracts 100% public non-clairvoyant deductions from `trickHistory` + `tableTrick`:
 * - Void suits observed across any trick in the hand
 * - Trick-0 Bastoni lead rule (leading Bastoni on trick 0 proves player held ONLY Bastoni!)
 * - Asso di Bastoni likelihood signals (discarding non-Asso or failing to dump under 3/2 Bastoni)
 * - Last-seat overtakes implying absence of lower cards in that suit
 */
export function buildTressetteBayesianProfile(
  state: TressetteMatchState,
  info: PublicTableKnowledge
): TressetteBayesianProfile {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const voidMask = new Uint8Array(info.knownVoidMask);
  const noAssoBastoniLikely = new Array<boolean>(n).fill(false);
  const overtakeLowCeiling: { suitIdx: number; maxLowPower: number }[][] = Array.from(
    { length: n },
    () => []
  );

  const playerIdxById = new Map(state.players.map((p, idx) => [p.id, idx]));
  const completedTricks: readonly (readonly TressettePlayedCard[])[] =
    state.trickHistory && state.trickHistory.length > 0
      ? state.trickHistory
      : state.lastTrick && state.lastTrick.length > 0
        ? [state.lastTrick]
        : [];
  const hasFullHistory = Boolean(state.trickHistory && state.trickHistory.length === state.trickIndex);
  const allPublicTricks: readonly (readonly TressettePlayedCard[])[] =
    state.tableTrick.length > 0 ? [...completedTricks, state.tableTrick] : completedTricks;

  const runningThirds = new Int32Array(n);

  for (let tIdx = 0; tIdx < allPublicTricks.length; tIdx++) {
    const trick = allPublicTricks[tIdx];
    if (trick.length === 0) continue;

    const first = toFastCard(trick[0].card);
    const leadSuit = first.suitIdx;
    const leadPIdx = playerIdxById.get(trick[0].playerId);

    const isVerifiedTrickZero =
      (tIdx === 0 && hasFullHistory) || (state.trickIndex === 0 && trick === state.tableTrick);
    if (
      isVerifiedTrickZero &&
      leadSuit === BASTONI_IDX &&
      leadPIdx !== undefined &&
      leadPIdx !== botIdx
    ) {
      voidMask[leadPIdx] |= 1 | 2 | 4; // Void in denari, coppe, spade
    }

    let currentHighPower = first.power;
    let trickThirds = first.thirds;

    for (let pos = 1; pos < trick.length; pos++) {
      const play = trick[pos];
      const fc = toFastCard(play.card);
      const pIdx = playerIdxById.get(play.playerId);

      if (pIdx !== undefined && pIdx !== botIdx) {
        const oppCappotto = findRolloutCappottoThreat(runningThirds, n) === pIdx;
        if (fc.suitIdx !== leadSuit) {
          voidMask[pIdx] |= 1 << leadSuit;
          if (!fc.isAssoBastoni && !oppCappotto && (hasFullHistory ? tIdx >= 1 : state.trickIndex >= 1)) {
            noAssoBastoniLikely[pIdx] = true;
          }
        } else {
          if (leadSuit === BASTONI_IDX && currentHighPower >= 8 && !fc.isAssoBastoni && !oppCappotto) {
            noAssoBastoniLikely[pIdx] = true;
          }
          if (
            fc.power > currentHighPower &&
            pos === trick.length - 1 &&
            trickThirds >= 1 &&
            !oppCappotto
          ) {
            overtakeLowCeiling[pIdx].push({ suitIdx: leadSuit, maxLowPower: currentHighPower });
          }
        }
      }

      trickThirds += fc.thirds;
      if (fc.suitIdx === leadSuit && fc.power > currentHighPower) {
        currentHighPower = fc.power;
      }
    }

    if (hasFullHistory && trick.length === n) {
      let winIdx = leadPIdx ?? 0;
      let winPwr = first.power;
      for (let pos = 1; pos < trick.length; pos++) {
        const fc = toFastCard(trick[pos].card);
        if (fc.suitIdx === leadSuit && fc.power > winPwr) {
          winPwr = fc.power;
          winIdx = playerIdxById.get(trick[pos].playerId) ?? winIdx;
        }
      }
      runningThirds[winIdx] += trickThirds;
    }
  }

  return {
    enrichedInfo: { ...info, knownVoidMask: voidMask },
    noAssoBastoniLikely,
    overtakeLowCeiling,
  };
}

function computeWorldBayesianWeight(
  hands: readonly (readonly FastCard[])[],
  profile: TressetteBayesianProfile
): number {
  let w = 1.0;
  const n = profile.enrichedInfo.playerCount;
  const botIdx = profile.enrichedInfo.botIdx;

  for (let i = 0; i < n; i++) {
    if (i === botIdx) continue;
    const h = hands[i];
    if (profile.noAssoBastoniLikely[i]) {
      for (let k = 0; k < h.length; k++) {
        if (h[k].isAssoBastoni) {
          w *= 0.05;
          break;
        }
      }
    }
    const ceilings = profile.overtakeLowCeiling[i];
    if (ceilings.length > 0) {
      for (let c = 0; c < ceilings.length; c++) {
        const { suitIdx, maxLowPower } = ceilings[c];
        for (let k = 0; k < h.length; k++) {
          if (h[k].suitIdx === suitIdx && h[k].power < maxLowPower) {
            w *= 0.3;
          }
        }
      }
    }
  }
  return Math.max(0.05, w);
}

/**
 * Rich match-equity terminal penalty evaluator for Tressette Maestro (LOWER = BETTER):
 * - Exact Sciacquone & Cappotto & Legge Ivan
 * - Full pairwise rank standing utility if match ends (`maxScore >= targetScore`)
 * - Nonlinear score-proximity risk multiplier
 */
export function scoreMaestroTerminalHand(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  handThirds: Int32Array,
  lastTrickWinnerIdx: number
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const target = state.rules.targetScore;

  let othersSum = 0;
  const rawPts = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    rawPts[i] = Math.floor(handThirds[i] / 3);
    if (i !== lastTrickWinnerIdx) {
      othersSum += rawPts[i];
    }
  }

  const sciacquone = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersSum);
  const isCappotto = othersSum === 0 && sciacquone >= TRESSETTE_HAND_TOTAL_POINTS;

  let myHandDelta = 0;
  const finalScores = new Int32Array(n);
  let anyOver = false;
  for (let i = 0; i < n; i++) {
    const delta = isCappotto
      ? i === lastTrickWinnerIdx
        ? 0
        : TRESSETTE_HAND_TOTAL_POINTS
      : i === lastTrickWinnerIdx
        ? sciacquone
        : rawPts[i];
    finalScores[i] = state.players[i].score + delta;
    if (finalScores[i] >= target) anyOver = true;
    if (i === botIdx) myHandDelta = delta;
  }

  if (anyOver && state.rules.leggeIvanEnabled && !state.leggeIvanUsed) {
    const reviveScore = getTressetteLeggeIvanReviveScore(target);
    anyOver = false;
    for (let i = 0; i < n; i++) {
      if (finalScores[i] >= target) {
        finalScores[i] = Math.min(finalScores[i], reviveScore);
      }
    }
  }

  let maxScore = -1;
  let maxCount = 0;
  for (let i = 0; i < n; i++) {
    const sc = finalScores[i];
    if (sc > maxScore) {
      maxScore = sc;
      maxCount = 1;
    } else if (sc === maxScore) {
      maxCount++;
    }
  }

  const myProx = Math.max(0, finalScores[botIdx]) / Math.max(1, target);
  let penalty = myHandDelta * (1.0 + 0.35 * myProx * myProx);

  const matchEnds = maxScore >= target && maxCount === 1;
  if (matchEnds) {
    let strictlyBetter = 0;
    let tied = 0;
    const mySc = finalScores[botIdx];
    for (let i = 0; i < n; i++) {
      if (i === botIdx) continue;
      if (finalScores[i] < mySc) strictlyBetter++;
      else if (finalScores[i] === mySc) tied++;
    }
    const rankPos = strictlyBetter + tied * 0.5;
    const lossFrac = rankPos / Math.max(1, n - 1);
    penalty += (lossFrac - 0.5) * 32 + (mySc === maxScore ? 10 : 0);
  } else {
    let oppSum = 0;
    for (let i = 0; i < n; i++) {
      if (i !== botIdx) oppSum += finalScores[i];
    }
    const avgOpp = oppSum / Math.max(1, n - 1);
    penalty += (finalScores[botIdx] - avgOpp) * 0.04;
  }

  return penalty;
}

/**
 * Void-aware & fractional-third-aware rollout move selector wrapping `pickFastRolloutCard`:
 * - When leading with Asso di Bastoni still out, avoids leading suits where opponents are publicly void
 * - Accounts for 2/3-third remainder risk on close trick-taking decisions
 */
function pickMaestroRolloutCard(
  hand: FastCard[],
  playerIdx: number,
  leadSuitIdx: number,
  winningPower: number,
  trickIndex: number,
  remainingAfter: number,
  trickThirds: number,
  assoBastoniStillOut: boolean,
  handThirds: Int32Array,
  info: PublicTableKnowledge
): number {
  const len = hand.length;
  if (len <= 1) return 0;

  const baseIdx = pickFastRolloutCard(
    hand,
    playerIdx,
    leadSuitIdx,
    winningPower,
    trickIndex,
    remainingAfter,
    trickThirds,
    assoBastoniStillOut,
    handThirds,
    info.playerCount
  );

  // Void-aware lead filter when Asso di Bastoni is still unseen & dangerous
  if (leadSuitIdx === -1 && assoBastoniStillOut && len >= 3) {
    const baseCard = hand[baseIdx];
    const baseBit = 1 << baseCard.suitIdx;
    let baseHasVoidOpp = false;
    for (let p = 0; p < info.playerCount; p++) {
      if (p !== playerIdx && (info.knownVoidMask[p] & baseBit) !== 0) {
        baseHasVoidOpp = true;
        break;
      }
    }
    if (baseHasVoidOpp) {
      let safeAltIdx = -1;
      let safeAltPower = Infinity;
      const legal = getFastLegalIndices(hand, -1, trickIndex);
      for (let k = 0; k < legal.length; k++) {
        const idx = legal[k];
        const fc = hand[idx];
        if (fc.isAssoBastoni) continue;
        const bit = 1 << fc.suitIdx;
        let oppVoid = false;
        for (let p = 0; p < info.playerCount; p++) {
          if (p !== playerIdx && (info.knownVoidMask[p] & bit) !== 0) {
            oppVoid = true;
            break;
          }
        }
        if (!oppVoid && fc.power <= safeAltPower && fc.power <= baseCard.power + 2) {
          safeAltPower = fc.power;
          safeAltIdx = idx;
        }
      }
      if (safeAltIdx !== -1) return safeAltIdx;
    }
  }

  return baseIdx;
}

/**
 * Recursive simulator for Maestro rollouts & exact endgame bot branching,
 * scoring terminal states with `scoreMaestroTerminalHand`.
 */
function simulateMaestroFromMidTrick(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  hands: FastCard[][],
  handThirds: Int32Array,
  trickIndex: number,
  trickLen: number,
  leadSuitIdx: number,
  winningPower: number,
  winningIdx: number,
  currentTrickThirds: number,
  turnIdx: number,
  assoBastoniOut: boolean,
  exactEndgame: boolean
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  let lastTrickWinnerIdx = winningIdx;

  while (true) {
    while (trickLen < n) {
      const hand = hands[turnIdx];
      const remainingAfter = n - 1 - trickLen;

      if (exactEndgame && turnIdx === botIdx && hand.length >= 2) {
        const legal = getFastLegalIndices(hand, leadSuitIdx, trickIndex);
        if (legal.length > 1) {
          let bestVal = Infinity;
          for (let k = 0; k < legal.length; k++) {
            const pos = legal[k];
            const played = hand[pos];
            const clonedHands = hands.map((h) => [...h]);
            const clonedThirds = new Int32Array(handThirds);
            clonedHands[botIdx].splice(pos, 1);

            let nextLeadSuit = leadSuitIdx;
            let nextWinPwr = winningPower;
            let nextWinIdx = winningIdx;
            if (trickLen === 0) {
              nextLeadSuit = played.suitIdx;
              nextWinPwr = played.power;
              nextWinIdx = botIdx;
            } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
              nextWinPwr = played.power;
              nextWinIdx = botIdx;
            }

            const val = simulateMaestroFromMidTrick(
              state,
              info,
              clonedHands,
              clonedThirds,
              trickIndex,
              trickLen + 1,
              nextLeadSuit,
              nextWinPwr,
              nextWinIdx,
              currentTrickThirds + played.thirds,
              getNextTressettePlayerIndex(n, botIdx),
              assoBastoniOut && !played.isAssoBastoni,
              true
            );
            if (val < bestVal) bestVal = val;
          }
          return bestVal;
        }
      }

      let pickPos: number;
      if (hand.length <= 1) {
        pickPos = 0;
      } else if (exactEndgame && hand.length === 2 && remainingAfter === 0 && turnIdx !== botIdx) {
        pickPos = pickExactPenultimateLastOpponentCard(
          hands,
          handThirds,
          turnIdx,
          leadSuitIdx,
          winningPower,
          winningIdx,
          currentTrickThirds,
          trickIndex,
          n
        );
      } else {
        pickPos = pickMaestroRolloutCard(
          hand,
          turnIdx,
          leadSuitIdx,
          winningPower,
          trickIndex,
          remainingAfter,
          currentTrickThirds,
          assoBastoniOut,
          handThirds,
          info
        );
      }

      const played = hand[pickPos];
      hand.splice(pickPos, 1);

      if (trickLen === 0) {
        leadSuitIdx = played.suitIdx;
        winningPower = played.power;
        winningIdx = turnIdx;
      } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
        winningPower = played.power;
        winningIdx = turnIdx;
      }
      currentTrickThirds += played.thirds;
      if (played.isAssoBastoni) assoBastoniOut = false;
      trickLen++;
      turnIdx = getNextTressettePlayerIndex(n, turnIdx);
    }

    handThirds[winningIdx] += currentTrickThirds;
    lastTrickWinnerIdx = winningIdx;
    if (hands[botIdx].length === 0) break;

    trickIndex++;
    trickLen = 0;
    leadSuitIdx = -1;
    winningPower = -1;
    currentTrickThirds = 0;
    turnIdx = winningIdx;
  }

  return scoreMaestroTerminalHand(state, info, handThirds, lastTrickWinnerIdx);
}

function simulateMaestroHandRollout(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  baseHands: FastCard[][],
  candidateCard: FastCard,
  exactEndgame: boolean
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const hands: FastCard[][] = baseHands.map((h) => [...h]);
  const handThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) handThirds[i] = state.players[i].handThirds;

  let assoBastoniOut = info.assoBastoniUnseen || info.assoBastoniInMyHand;
  let trickLen = state.tableTrick.length;
  let leadSuitIdx = -1;
  let winningPower = -1;
  let winningIdx = -1;
  let currentTrickThirds = 0;

  if (trickLen > 0) {
    const first = toFastCard(state.tableTrick[0].card);
    leadSuitIdx = first.suitIdx;
    winningPower = first.power;
    winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[0].playerId);
    currentTrickThirds = first.thirds;
    if (first.isAssoBastoni) assoBastoniOut = false;
    for (let k = 1; k < trickLen; k++) {
      const fc = toFastCard(state.tableTrick[k].card);
      currentTrickThirds += fc.thirds;
      if (fc.isAssoBastoni) assoBastoniOut = false;
      if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
        winningPower = fc.power;
        winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[k].playerId);
      }
    }
  }

  const botHand = hands[botIdx];
  const candPos = botHand.findIndex((c) => c.deckIdx === candidateCard.deckIdx);
  if (candPos !== -1) botHand.splice(candPos, 1);
  if (trickLen === 0) {
    leadSuitIdx = candidateCard.suitIdx;
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  } else if (candidateCard.suitIdx === leadSuitIdx && candidateCard.power > winningPower) {
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  }
  currentTrickThirds += candidateCard.thirds;
  if (candidateCard.isAssoBastoni) assoBastoniOut = false;
  trickLen++;

  return simulateMaestroFromMidTrick(
    state,
    info,
    hands,
    handThirds,
    state.trickIndex,
    trickLen,
    leadSuitIdx,
    winningPower,
    winningIdx,
    currentTrickThirds,
    getNextTressettePlayerIndex(n, botIdx),
    assoBastoniOut,
    exactEndgame
  );
}

/**
 * Information-Set 2-Ply Expectimax for Tressette Maestro:
 * Keys each Trick-2 decision bucket by exact `(trick1WinnerIdx, t2LeadSuit)` (`'LEAD'` if bot leads Trick 2)
 * so legal moves of the bot are identical across 100% of worlds in the same bucket -> zero denominator bias!
 */
function evaluateTressetteInfoSet2PlyBranches(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  baseHands: FastCard[][],
  candidateCard: FastCard
): {
  infoKey: string;
  branches: { id: string; penalty: number }[];
} {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const hands: FastCard[][] = baseHands.map((h) => [...h]);
  const handThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) handThirds[i] = state.players[i].handThirds;

  let assoBastoniOut = info.assoBastoniUnseen || info.assoBastoniInMyHand;
  let trickLen = state.tableTrick.length;
  let leadSuitIdx = -1;
  let winningPower = -1;
  let winningIdx = -1;
  let currentTrickThirds = 0;

  if (trickLen > 0) {
    const first = toFastCard(state.tableTrick[0].card);
    leadSuitIdx = first.suitIdx;
    winningPower = first.power;
    winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[0].playerId);
    currentTrickThirds = first.thirds;
    if (first.isAssoBastoni) assoBastoniOut = false;
    for (let k = 1; k < trickLen; k++) {
      const fc = toFastCard(state.tableTrick[k].card);
      currentTrickThirds += fc.thirds;
      if (fc.isAssoBastoni) assoBastoniOut = false;
      if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
        winningPower = fc.power;
        winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[k].playerId);
      }
    }
  }

  const botHand = hands[botIdx];
  const candPos = botHand.findIndex((c) => c.deckIdx === candidateCard.deckIdx);
  if (candPos !== -1) botHand.splice(candPos, 1);
  if (trickLen === 0) {
    leadSuitIdx = candidateCard.suitIdx;
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  } else if (candidateCard.suitIdx === leadSuitIdx && candidateCard.power > winningPower) {
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  }
  currentTrickThirds += candidateCard.thirds;
  if (candidateCard.isAssoBastoni) assoBastoniOut = false;
  trickLen++;

  let turnIdx = getNextTressettePlayerIndex(n, botIdx);
  while (trickLen < n) {
    const hand = hands[turnIdx];
    const remAfter = n - 1 - trickLen;
    const pickPos = pickMaestroRolloutCard(
      hand,
      turnIdx,
      leadSuitIdx,
      winningPower,
      state.trickIndex,
      remAfter,
      currentTrickThirds,
      assoBastoniOut,
      handThirds,
      info
    );
    const played = hand[pickPos];
    hand.splice(pickPos, 1);
    if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
      winningPower = played.power;
      winningIdx = turnIdx;
    }
    currentTrickThirds += played.thirds;
    if (played.isAssoBastoni) assoBastoniOut = false;
    trickLen++;
    turnIdx = getNextTressettePlayerIndex(n, turnIdx);
  }

  handThirds[winningIdx] += currentTrickThirds;
  const trick1WinnerIdx = winningIdx;

  // Play Trick 2 up until botIdx's turn
  const t2Index = state.trickIndex + 1;
  let t2Len = 0;
  let t2LeadSuit = -1;
  let t2WinPwr = -1;
  let t2WinIdx = trick1WinnerIdx;
  let t2Thirds = 0;
  turnIdx = trick1WinnerIdx;

  while (t2Len < n && turnIdx !== botIdx) {
    const hand = hands[turnIdx];
    const remAfter = n - 1 - t2Len;
    const pickPos =
      hand.length <= 1
        ? 0
        : hand.length === 2 && remAfter === 0
          ? pickExactPenultimateLastOpponentCard(
              hands,
              handThirds,
              turnIdx,
              t2LeadSuit,
              t2WinPwr,
              t2WinIdx,
              t2Thirds,
              t2Index,
              n
            )
          : pickMaestroRolloutCard(
              hand,
              turnIdx,
              t2LeadSuit,
              t2WinPwr,
              t2Index,
              remAfter,
              t2Thirds,
              assoBastoniOut,
              handThirds,
              info
            );
    const played = hand[pickPos];
    hand.splice(pickPos, 1);
    if (t2Len === 0) {
      t2LeadSuit = played.suitIdx;
      t2WinPwr = played.power;
      t2WinIdx = turnIdx;
    } else if (played.suitIdx === t2LeadSuit && played.power > t2WinPwr) {
      t2WinPwr = played.power;
      t2WinIdx = turnIdx;
    }
    t2Thirds += played.thirds;
    if (played.isAssoBastoni) assoBastoniOut = false;
    t2Len++;
    turnIdx = getNextTressettePlayerIndex(n, turnIdx);
  }

  const infoKey = trick1WinnerIdx === botIdx ? 'LEAD' : String(t2LeadSuit);
  const botT2Hand = hands[botIdx];
  const botT2Legal = getFastLegalIndices(botT2Hand, t2LeadSuit, t2Index);
  const useExactSubtree = botT2Hand.length <= 2 || (botT2Hand.length === 3 && info.unseenCards.length <= 12);
  const branches: { id: string; penalty: number }[] = [];

  for (let k = 0; k < botT2Legal.length; k++) {
    const pos = botT2Legal[k];
    const c2 = botT2Hand[pos];
    const bHands = hands.map((h) => [...h]);
    const bThirds = new Int32Array(handThirds);
    bHands[botIdx].splice(pos, 1);

    let nextLeadSuit = t2LeadSuit;
    let nextWinPwr = t2WinPwr;
    let nextWinIdx = t2WinIdx;
    if (t2Len === 0) {
      nextLeadSuit = c2.suitIdx;
      nextWinPwr = c2.power;
      nextWinIdx = botIdx;
    } else if (c2.suitIdx === t2LeadSuit && c2.power > t2WinPwr) {
      nextWinPwr = c2.power;
      nextWinIdx = botIdx;
    }

    const penalty = simulateMaestroFromMidTrick(
      state,
      info,
      bHands,
      bThirds,
      t2Index,
      t2Len + 1,
      nextLeadSuit,
      nextWinPwr,
      nextWinIdx,
      t2Thirds + c2.thirds,
      getNextTressettePlayerIndex(n, botIdx),
      assoBastoniOut && !c2.isAssoBastoni,
      useExactSubtree
    );
    branches.push({ id: c2.id, penalty });
  }

  return { infoKey, branches };
}

export interface TressetteMaestroTuneParams {
  qWeightEarly?: number;
  qWeightMid?: number;
  heurWeight4p?: number;
  heurWeight6p?: number;
  qEndgameTieWeight?: number;
  ply2Blend?: number;
  workerBudgetMs?: number;
  workerStage1Scale?: number;
  workerPly2Target?: number;
}

/**
 * Tressette Maestro Engine (100% fair / non-clairvoyant):
 * - Full public `trickHistory` Bayesian void + Asso di Bastoni + overtake likelihood weighting
 * - Self-Play Counterfactual Q-Network (`TRESSETTE_Q_WEIGHTS`) blended adaptively by hand depth
 * - Exact endgame solver (<= 2 cards direct, 3 cards via bias-free 2-ply Information-Set Expectimax)
 * - Bias-free `(trick1WinnerIdx, t2LeadSuit)` 2-Ply Expectimax on finalists in 4..8 card mid-game
 * - Match-equity terminal evaluator (`scoreMaestroTerminalHand`) with Legge Ivan, Sciacquone & rank standing
 */
export function chooseTressetteMaestroPlay(
  state: TressetteMatchState,
  botId: string,
  rng: () => number = Math.random,
  tune?: TressetteMaestroTuneParams
): CardInstance {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  if (botIdx === -1) {
    throw new Error(`Bot ${botId} non trovato nella partita di Tressette.`);
  }
  const bot = state.players[botIdx];
  const orderedHand = canonicalizeBotHand(bot.hand);
  const legalCards = canonicalizeBotHand(
    orderedHand.filter((c) => {
      if (state.tableTrick.length > 0) {
        const leadSuit = state.tableTrick[0].card.suit;
        if (orderedHand.some((h) => h.suit === leadSuit)) return c.suit === leadSuit;
      }
      if (state.trickIndex === 0 && orderedHand.some((h) => h.suit !== 'bastoni')) {
        return c.suit !== 'bastoni';
      }
      return true;
    })
  );
  if (legalCards.length <= 1) {
    return legalCards[0] ?? bot.hand[0];
  }

  const legalFast = legalCards.map(toFastCard);
  const myHandFast = orderedHand.map(toFastCard);
  const rawInfo = buildPublicKnowledge(state, botIdx);
  const profile = buildTressetteBayesianProfile(state, rawInfo);
  const info = profile.enrichedInfo;
  const trick = getCurrentTrickState(state);
  const neutralTraits = getTressettePersonalityTraits('', false);

  const qValues = scoreTressetteCandidatesWithQNet(getDecodedTressetteQNet(), {
    state,
    info,
    profile: profile as Parameters<typeof scoreTressetteCandidatesWithQNet>[1]['profile'],
    myHandFast,
    legalFast,
    trick,
  });

  const scored = legalFast.map((fc, idx) => ({
    fc,
    qVal: qValues[idx],
    heuristic: scoreCandidatePenalty({
      card: fc,
      legalFast,
      myHandFast,
      state,
      info,
      trick,
      tier: 'difficile',
      traits: neutralTraits,
    }),
  }));

  const byHeur = [...scored].sort((a, b) => a.heuristic - b.heuristic);
  const byQ = [...scored].sort((a, b) => a.qVal - b.qVal);

  // Only short-circuit on clear heuristic dominates when Q-Net agrees on top card
  if (
    byHeur.length >= 2 &&
    byHeur[1].heuristic - byHeur[0].heuristic >= 28 &&
    byHeur[0].fc.deckIdx === byQ[0].fc.deckIdx
  ) {
    return legalCards.find((c) => c.id === byHeur[0].fc.id) ?? legalCards[0];
  }
  if (info.cardsLeftInHand <= 1) {
    return legalCards.find((c) => c.id === byHeur[0].fc.id) ?? legalCards[0];
  }

  const isWorker = isCloudflareWorkerRuntime();
  const startTime = Date.now();

  const useExactEndgame =
    info.cardsLeftInHand <= 2 ||
    (info.cardsLeftInHand === 3 && info.unseenCards.length <= 15);
  const maxCandidates = useExactEndgame
    ? scored.length
    : Math.min(scored.length, info.playerCount <= 5 ? 6 : 5);

  let candidates: typeof scored;
  if (useExactEndgame || scored.length <= maxCandidates) {
    candidates = byHeur;
  } else {
    // Union of top candidates from Q-Net and top candidates from heuristic
    const picked = new Set<number>();
    const union: typeof scored = [];
    let qi = 0;
    let hi = 0;
    while (union.length < maxCandidates && (qi < byQ.length || hi < byHeur.length)) {
      if (qi < byQ.length) {
        const it = byQ[qi++];
        if (!picked.has(it.fc.deckIdx)) {
          picked.add(it.fc.deckIdx);
          union.push(it);
          if (union.length >= maxCandidates) break;
        }
      }
      if (hi < byHeur.length) {
        const it = byHeur[hi++];
        if (!picked.has(it.fc.deckIdx)) {
          picked.add(it.fc.deckIdx);
          union.push(it);
        }
      }
    }
    candidates = union;
  }

  const workerStage1Scale = tune?.workerStage1Scale ?? 1.25;
  const stage1Rollouts =
    info.cardsLeftInHand === 3
      ? isWorker
        ? Math.round(48 * workerStage1Scale)
        : 80
      : useExactEndgame
        ? isWorker
          ? Math.round(72 * workerStage1Scale)
          : 104
        : isWorker
          ? Math.max(56, Math.min(96, Math.floor((380 * workerStage1Scale) / candidates.length)))
          : Math.max(80, Math.min(120, Math.floor(520 / candidates.length)));

  const rolloutWeightedSums = new Float64Array(candidates.length);
  let totalWorldWeight = 0;
  const msBudget = isWorker ? (tune?.workerBudgetMs ?? 14) : 26;
  const minWorlds = useExactEndgame ? 30 : 36;

  for (let w = 0; w < stage1Rollouts; w++) {
    if (w >= minWorlds && Date.now() - startTime >= msBudget) break;
    const detHands = sampleDeterminizedHands(state, info, rng);
    const worldW = computeWorldBayesianWeight(detHands, profile);
    totalWorldWeight += worldW;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const pen = simulateMaestroHandRollout(
        state,
        info,
        detHands,
        candidates[cIdx].fc,
        useExactEndgame
      );
      rolloutWeightedSums[cIdx] += pen * worldW;
    }
  }

  const heuristicWeight = useExactEndgame
    ? info.unseenCards.length <= 10
      ? 0.03
      : 0.06
    : info.playerCount >= 6
      ? (tune?.heurWeight6p ?? 0.14)
      : (tune?.heurWeight4p ?? 0.085);

  const qWeight = useExactEndgame
    ? (tune?.qEndgameTieWeight ?? 0.04)
    : info.cardsLeftInHand >= 7
      ? (tune?.qWeightEarly ?? 0.30)
      : (tune?.qWeightMid ?? 0.16);

  const stage1Avg = new Float64Array(candidates.length);
  const denom = Math.max(1e-6, totalWorldWeight);
  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const pimcScore = rolloutWeightedSums[cIdx] / denom + candidates[cIdx].heuristic * heuristicWeight;
    stage1Avg[cIdx] = qWeight * candidates[cIdx].qVal + (1 - qWeight) * pimcScore;
  }

  const rankedIndices = candidates.map((_, i) => i).sort((a, b) => stage1Avg[a] - stage1Avg[b]);
  let bestCard = candidates[rankedIndices[0]].fc;

  // Bias-free dense 5-bucket 2-Ply Information-Set refinement on top finalists in 4..8 card mid-game
  if (
    !useExactEndgame &&
    info.cardsLeftInHand >= 4 &&
    info.cardsLeftInHand <= 8 &&
    rankedIndices.length >= 2 &&
    Date.now() - startTime < msBudget
  ) {
    const finalists = rankedIndices.slice(0, Math.min(3, rankedIndices.length));
    if (stage1Avg[finalists[1]] - stage1Avg[finalists[0]] < 1.35) {
      const ply2Target = isWorker ? (tune?.workerPly2Target ?? 80) : 88;
      const buckets = finalists.map(() => new Map<string, number>());
      let ply2Weight = 0;
      const ply2Min = 24;

      for (let w = 0; w < ply2Target; w++) {
        if (w >= ply2Min && Date.now() - startTime >= msBudget) break;
        const detHands = sampleDeterminizedHands(state, info, rng);
        const worldW = computeWorldBayesianWeight(detHands, profile);
        ply2Weight += worldW;

        for (let fIdx = 0; fIdx < finalists.length; fIdx++) {
          const cIdx = finalists[fIdx];
          const res = evaluateTressetteInfoSet2PlyBranches(state, info, detHands, candidates[cIdx].fc);
          for (const br of res.branches) {
            const key = `${res.infoKey}|${br.id}`;
            buckets[fIdx].set(key, (buckets[fIdx].get(key) ?? 0) + br.penalty * worldW);
          }
        }
      }

      if (ply2Weight > 0) {
        const ply2Blend = tune?.ply2Blend ?? 0.70;
        let best2Ply = Infinity;
        for (let fIdx = 0; fIdx < finalists.length; fIdx++) {
          const cIdx = finalists[fIdx];
          const minByInfoKey = new Map<string, number>();
          for (const [fullKey, val] of buckets[fIdx].entries()) {
            const ik = fullKey.slice(0, fullKey.indexOf('|'));
            const prev = minByInfoKey.get(ik);
            if (prev === undefined || val < prev) minByInfoKey.set(ik, val);
          }
          let sumMin = 0;
          for (const v of minByInfoKey.values()) sumMin += v;
          const avg2Ply = sumMin / Math.max(1e-6, ply2Weight);
          const totalScore = avg2Ply * ply2Blend + stage1Avg[cIdx] * (1 - ply2Blend);
          if (totalScore < best2Ply) {
            best2Ply = totalScore;
            bestCard = candidates[cIdx].fc;
          }
        }
      }
    }
  }

  return legalCards.find((c) => c.id === bestCard.id) ?? legalCards[0];
}
