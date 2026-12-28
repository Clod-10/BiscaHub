import {
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
} from './biscaEngine';
import { decodeQuantizedMlp, type DecodedMlp } from '../rlMlp';
import {
  MAESTRO_BID_V4_DIM,
  MAESTRO_PLAY_Q_V4_DIM,
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNet,
} from './biscaMaestroRlFeatures';
import {
  MAESTRO_BID_WEIGHTS,
  MAESTRO_PLAY_Q_WEIGHTS,
} from './biscaMaestroRlWeights';
import {
  CARD_ID_TO_DECK_IDX,
  DECK_SCORES,
  buildSimBaseContext,
  buildUnseenWinProbTable,
  cardScore,
  computeWorldLikelihood,
  estimateImplicitDeclarationsFast,
  evaluateAceDenariEndgameSabotage,
  evaluateDifficileTrapOpportunity,
  evaluateInfoSetTrick2Branches,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  inferTableTrickUpperBounds,
  isAceDenari,
  listCandidateActions,
  pickNearestValidBid,
  pickPlayoutMoveAvanzato,
  sampleOpponentHandsAvanzato,
  scoreMatchAwareOutcome,
  simulateRestOfRound,
  type SimCandidate,
} from './biscaAi';

function isCloudflareWorkerRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

function hashSeed32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let cachedMaestroBidNet: DecodedMlp | null = null;
function getDecodedMaestroBidNet(): DecodedMlp {
  if (!cachedMaestroBidNet) {
    cachedMaestroBidNet = decodeQuantizedMlp(MAESTRO_BID_WEIGHTS);
  }
  return cachedMaestroBidNet;
}

let cachedMaestroPlayQNet: DecodedMlp | null = null;
function getDecodedMaestroPlayQNet(): DecodedMlp {
  if (!cachedMaestroPlayQNet) {
    cachedMaestroPlayQNet = decodeQuantizedMlp(MAESTRO_PLAY_Q_WEIGHTS);
  }
  return cachedMaestroPlayQNet;
}

/**
 * Exact non-clairvoyant 1-card blind round declaration for Maestro:
 * Sequential Bayesian conditioning over each declared opponent using only visible opponent cards,
 * bid history, Bonus Balu, and survival equity. NEVER reads bot.hand[0].
 */
function chooseMaestroBlindDeclaration(
  state: BiscaMatchState,
  botIdx: number,
  forbidden: number | null
): number {
  const bot = state.players[botIdx];
  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const opponents = alivePlayers.filter((p) => p.id !== bot.id);
  const oppCards = opponents.flatMap((p) => p.hand);
  const unseen = getUnseenCards(state, oppCards);
  if (unseen.length === 0) return pickNearestValidBid(0, 1, forbidden);

  const unseenScores = unseen.map((c) => (isAceDenari(c) ? 10000 : cardScore(c, 'max')));

  const declaredOpponents = opponents.filter((p) => p.declaration !== null && p.hand.length > 0);
  const declaredSet = new Set(declaredOpponents.map((o) => o.id));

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
  const wrongPenalty = -13.0 - (fatalIfWrong ? (ivanUnavailable ? 115 : 12) : 0);
  const baluEligible =
    Boolean(state.rules.bonusLifeOnBlindWin) &&
    alivePlayers.length >= 4 &&
    bot.lives < state.rules.initialLives;
  const win1Reward = 15 + (baluEligible ? 5.8 : 0);
  const win0Reward = 15;

  let evBid1 = 0;
  let evBid0 = 0;
  let totalWeight = 0;

  for (let uIdx = 0; uIdx < unseen.length; uIdx++) {
    const candCard = unseen[uIdx];
    const candIsAce = isAceDenari(candCard);
    const candScoreForOpps = candIsAce ? 10000 : unseenScores[uIdx];

    let weight = 1;
    for (const opp of declaredOpponents) {
      const oppCard = opp.hand[0];
      const oppCardScore = isAceDenari(oppCard) ? 10000 : cardScore(oppCard, 'max');

      let maxVisibleToOpp = candScoreForOpps;
      let otherUndeclaredAces = 0;
      for (const other of opponents) {
        if (other.id === opp.id) continue;
        const oc = other.hand[0];
        if (!oc) continue;
        if (isAceDenari(oc)) {
          if (other.declaration === 1) maxVisibleToOpp = 10000;
          else if (!declaredSet.has(other.id)) otherUndeclaredAces++;
        } else {
          const sc = cardScore(oc, 'max');
          if (sc > maxVisibleToOpp) maxVisibleToOpp = sc;
        }
      }

      if (maxVisibleToOpp === 10000) {
        const like = opp.declaration === 0 ? 0.96 : 0.04;
        weight *= like;
        continue;
      }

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

      let oppWinProb = oppWinningDraws / unseen.length;
      if (otherUndeclaredAces > 0) oppWinProb *= 0.55;
      const probOppBids1 = 1 / (1 + Math.exp(-6.5 * (oppWinProb - 0.48)));
      const like = opp.declaration === 1 ? probOppBids1 : 1 - probOppBids1;
      weight *= Math.max(0.03, like);
    }

    totalWeight += weight;

    if (candIsAce) {
      evBid1 += weight * win1Reward;
      evBid0 += weight * win0Reward;
    } else if (declaredAceMaxCount > 0) {
      evBid1 += weight * wrongPenalty;
      evBid0 += weight * win0Reward;
    } else {
      const beatsNonAce = unseenScores[uIdx] > maxOppNonAce;
      if (!beatsNonAce) {
        evBid1 += weight * wrongPenalty;
        evBid0 += weight * win0Reward;
      } else if (undeclaredAceCount > 0) {
        const maxVisibleToAceHolder = Math.max(candScoreForOpps, maxOppNonAce);
        let aceHolderWinningDraws = 1;
        for (let k = 0; k < unseen.length; k++) {
          if (k === uIdx) continue;
          if (isAceDenari(unseen[k]) || unseenScores[k] > maxVisibleToAceHolder) {
            aceHolderWinningDraws++;
          }
        }
        const aceHolderWinProb = aceHolderWinningDraws / unseen.length;
        const probSingleAceBids1 = 1 / (1 + Math.exp(-6.5 * (aceHolderWinProb - 0.48)));
        const probBotWins = Math.pow(1 - probSingleAceBids1, undeclaredAceCount);
        evBid1 += weight * (probBotWins * win1Reward + (1 - probBotWins) * wrongPenalty);
        evBid0 += weight * ((1 - probBotWins) * win0Reward + probBotWins * wrongPenalty);
      } else {
        evBid1 += weight * win1Reward;
        evBid0 += weight * wrongPenalty;
      }
    }
  }

  if (totalWeight <= 1e-9) return pickNearestValidBid(0, 1, forbidden);
  return pickNearestValidBid(evBid1 > evBid0 ? 1 : 0, 1, forbidden);
}

export interface BiscaBayesianProfile {
  upperBounds: Map<number, number>;
  noAceDenariLikely: boolean[];
}

/**
 * Extracts 100% public non-clairvoyant deductions across the ENTIRE current round
 * (`state.roundTrickHistory` + `state.tableTrick`):
 * - Tightest upper bound on each opponent's remaining hand whenever they failed to overtake
 *   while needing tricks urgently (or late in a trick with <= 3 cards left).
 * - `noAceDenariLikely`: true if opponent declared 0 (unforced) or failed to play Asso di Denari
 *   when forced to win all remaining tricks and losing the current trick.
 */
export function buildBiscaBayesianProfile(
  state: BiscaMatchState,
  botIdx: number
): BiscaBayesianProfile {
  const n = state.players.length;
  const upperBounds = new Map<number, number>();
  const noAceDenariLikely = new Array<boolean>(n).fill(false);

  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const roundCards = getCardsForCurrentRound(state);
  const playerIdxById = new Map(state.players.map((p, idx) => [p.id, idx]));

  // Unforced declaration === 0 rules out Asso di Denari (universal Bisca bot rule + strong human prior)
  for (let i = 0; i < n; i++) {
    if (i === botIdx || state.players[i].eliminated) continue;
    const pl = state.players[i];
    if (pl.declaration === 0 && roundCards >= 2) {
      const wasDealerForcedOff1 = i === state.dealerIndex && roundCards === 2;
      if (!wasDealerForcedOff1) {
        noAceDenariLikely[i] = true;
      }
    }
  }

  const completed = state.roundTrickHistory ?? [];
  const allTricks = state.tableTrick.length > 0 ? [...completed, state.tableTrick] : completed;
  const wonSoFar = new Int32Array(n);

  for (let tIdx = 0; tIdx < allTricks.length; tIdx++) {
    const trick = allTricks[tIdx];
    const cardsBeforeTrick = Math.max(1, roundCards - tIdx);
    let runningBest = -20000;
    const isCurrentTrick = tIdx === completed.length && state.tableTrick.length > 0;

    for (let pos = 0; pos < trick.length; pos++) {
      const play = trick[pos];
      const sc = cardScore(play.card, play.aceChoice ?? 'max');
      const pIdx = playerIdxById.get(play.playerId);

      if (pIdx !== undefined && pIdx !== botIdx && !state.players[pIdx].eliminated) {
        const opp = state.players[pIdx];
        const needed = opp.declaration !== null ? opp.declaration - wonSoFar[pIdx] : 0;
        const wasLate = pos >= Math.max(1, activeCount - 2);

        if (pos > 0 && sc < runningBest && needed > 0) {
          if (needed >= cardsBeforeTrick || (wasLate && cardsBeforeTrick <= 3)) {
            const prev = upperBounds.get(pIdx);
            if (prev === undefined || runningBest < prev) {
              upperBounds.set(pIdx, runningBest);
            }
          }
          if (needed >= cardsBeforeTrick && !isAceDenari(play.card)) {
            noAceDenariLikely[pIdx] = true;
          }
        }
        // Playing non-Ace last/desperate in a completed trick doesn't mean Ace is gone if already seen
        if (isCurrentTrick && pos === 0 && needed >= cardsBeforeTrick && cardsBeforeTrick === 1 && !isAceDenari(play.card)) {
          noAceDenariLikely[pIdx] = true;
        }
      }

      if (sc > runningBest) {
        runningBest = sc;
      }
    }

    if (!isCurrentTrick && trick.length > 0) {
      let winIdx = playerIdxById.get(trick[0].playerId) ?? 0;
      let winSc = cardScore(trick[0].card, trick[0].aceChoice ?? 'max');
      for (let pos = 1; pos < trick.length; pos++) {
        const sc = cardScore(trick[pos].card, trick[pos].aceChoice ?? 'max');
        if (sc > winSc) {
          winSc = sc;
          winIdx = playerIdxById.get(trick[pos].playerId) ?? winIdx;
        }
      }
      wonSoFar[winIdx] += 1;
    }
  }

  return { upperBounds, noAceDenariLikely };
}

export function computeBiscaBayesianWorldWeight(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  unseenSorted: CardInstance[],
  winProbTable: Float64Array,
  usedPureUniform: boolean,
  profile: BiscaBayesianProfile
): number {
  let w = computeWorldLikelihood(state, botIdx, hands, unseenSorted, winProbTable, usedPureUniform);
  if (usedPureUniform) return w;

  for (let i = 0; i < state.players.length; i++) {
    if (i === botIdx || state.players[i].eliminated) continue;
    const h = hands[i];
    const ub = profile.upperBounds.get(i);
    if (profile.noAceDenariLikely[i]) {
      for (let k = 0; k < h.length; k++) {
        if (isAceDenari(h[k])) {
          w *= 0.12;
          break;
        }
      }
    }
    if (ub !== undefined) {
      for (let k = 0; k < h.length; k++) {
        if (isAceDenari(h[k])) continue;
        if (cardScore(h[k], 'max') > ub) {
          w *= 0.45;
        }
      }
    }
  }
  return Math.max(0.03, w);
}

function scoreOutcomeFromCounts(
  state: BiscaMatchState,
  actorIdx: number,
  won: Int32Array,
  decls: readonly number[],
  ivanUnavailable: boolean,
  isBidding: boolean
): number {
  const actor = state.players[actorIdx];
  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (i === actorIdx || state.players[i].eliminated) continue;
    const loss = Math.abs((decls[i] ?? 0) - won[i]);
    oppLossSum += loss;
    if (loss > 0) {
      const livesAfter = state.players[i].lives - loss;
      if (livesAfter <= 0) oppEliminations++;
      else if (livesAfter === 1) oppDroppedToOne++;
    }
  }
  return scoreMatchAwareOutcome(
    won[actorIdx],
    decls[actorIdx] ?? 0,
    actor.lives,
    ivanUnavailable,
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    isBidding
  );
}

const EXACT2_MAX_PLAYERS = 8;
const EXACT2_MAX_DEPTH = 18;
const EXACT2_C0 = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_C1 = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_CNT = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_NEXT_ALIVE = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_LIVES = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_DECL = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_WON = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_ALIVE_LIST = new Int32Array(EXACT2_MAX_PLAYERS);
const EXACT2_DEPTH_OUT: Int32Array[] = Array.from({ length: EXACT2_MAX_DEPTH }, () => new Int32Array(EXACT2_MAX_PLAYERS));
const EXACT2_BEST_OUT: Int32Array[] = Array.from({ length: EXACT2_MAX_DEPTH }, () => new Int32Array(EXACT2_MAX_PLAYERS));

/**
 * Exact backward-induction solver for Bisca endgames with <= 2 cards remaining per player
 * on a determinized world `hands`. Each acting player chooses the legal move maximizing their
 * own `scoreMatchAwareOutcome`. Falls back cleanly to `pickPlayoutMoveAvanzato` if `activeTotal > 6`.
 */
export function solveBiscaExact2Card(
  state: BiscaMatchState,
  evalBotIdx: number,
  initialHands: readonly (readonly CardInstance[])[],
  decls: readonly number[],
  initialWon: readonly number[],
  initialTrickScores: readonly { playerIdx: number; score: number }[],
  nextTurnIdx: number,
  isBidding: boolean = false
): number {
  const n = state.players.length;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  let activeTotal = 0;
  for (let i = 0; i < n; i++) {
    if (!state.players[i].eliminated) {
      EXACT2_ALIVE_LIST[activeTotal++] = i;
    }
  }

  if (activeTotal > 6 || n > EXACT2_MAX_PLAYERS) {
    // Fast safe fallback for 7-8p tables to prevent exponential branching
    const curHands = initialHands.map((h) => [...h]);
    const wonArr = new Int32Array(n);
    for (let i = 0; i < n; i++) wonArr[i] = initialWon[i] ?? 0;
    const simBase = buildSimBaseContext(state);
    const activeHand = curHands[nextTurnIdx];
    if (!activeHand || activeHand.length === 0) {
      return scoreOutcomeFromCounts(state, evalBotIdx, wonArr, decls, ivanUnavailable, isBidding);
    }
    const cands = listCandidateActions(activeHand);
    const res = simulateRestOfRound(
      state,
      nextTurnIdx,
      evalBotIdx,
      curHands,
      [...decls],
      cands[0],
      false,
      true,
      simBase
    );
    return scoreMatchAwareOutcome(
      res.botWon,
      res.botDecl,
      state.players[evalBotIdx].lives,
      ivanUnavailable,
      res.oppLossSum,
      res.oppEliminations,
      res.oppDroppedToOne,
      isBidding
    );
  }

  const c0 = EXACT2_C0;
  const c1 = EXACT2_C1;
  const cnt = EXACT2_CNT;
  const nextAlive = EXACT2_NEXT_ALIVE;
  const lives = EXACT2_LIVES;
  const declArr = EXACT2_DECL;
  const won = EXACT2_WON;
  const aliveList = EXACT2_ALIVE_LIST;

  for (let a = 0; a < activeTotal; a++) {
    const i = aliveList[a];
    nextAlive[i] = aliveList[(a - 1 + activeTotal) % activeTotal];
    lives[i] = state.players[i].lives;
    declArr[i] = decls[i] ?? 0;
    won[i] = initialWon[i] ?? 0;
    const h = initialHands[i];
    const len = h.length;
    cnt[i] = len;
    c0[i] = len >= 1 ? cardScore(h[0], 'max') : -1;
    c1[i] = len >= 2 ? cardScore(h[1], 'max') : -1;
  }

  let initBestP = -1;
  let initBestSc = -20000;
  for (let i = 0; i < initialTrickScores.length; i++) {
    const t = initialTrickScores[i];
    if (t.score > initBestSc) {
      initBestSc = t.score;
      initBestP = t.playerIdx;
    }
  }

  const copyWon = (dst: Int32Array, src: Int32Array): void => {
    for (let a = 0; a < activeTotal; a++) {
      const i = aliveList[a];
      dst[i] = src[i];
    }
  };

  const evalActor = (actorIdx: number, wonBuf: Int32Array): number => {
    const diff = Math.abs(declArr[actorIdx] - wonBuf[actorIdx]);
    let oppTerm = 0;
    if (!isBidding) {
      let oppLossSum = 0;
      let oppElims = 0;
      let oppDrop1 = 0;
      for (let k = 0; k < activeTotal; k++) {
        const i = aliveList[k];
        if (i === actorIdx) continue;
        const loss = Math.abs(declArr[i] - wonBuf[i]);
        if (loss > 0) {
          oppLossSum += loss;
          const la = lives[i] - loss;
          if (la <= 0) oppElims++;
          else if (la === 1) oppDrop1++;
        }
      }
      oppTerm = oppLossSum * 0.28 + oppElims * 1.35 + oppDrop1 * 0.28;
    }
    if (diff === 0) return 15 + oppTerm;
    const livesAfter = lives[actorIdx] - diff;
    let penalty = -diff * 12.5;
    if (livesAfter <= 0) {
      penalty -= ivanUnavailable ? 112 : 12;
    } else if (livesAfter === 1 && lives[actorIdx] > 1) {
      penalty -= 3.8;
    }
    return penalty + oppTerm * 0.35;
  };

  const solveNode = (
    trickLen: number,
    bestP: number,
    bestSc: number,
    turnIdx: number,
    depth: number,
    skips: number = 0
  ): void => {
    const out = EXACT2_DEPTH_OUT[depth];
    if (trickLen >= activeTotal) {
      if (bestP >= 0) won[bestP] += 1;
      if (bestP >= 0 && cnt[bestP] > 0) {
        solveNode(0, -1, -20000, bestP, depth + 1, 0);
        copyWon(out, EXACT2_DEPTH_OUT[depth + 1]);
      } else {
        copyWon(out, won);
      }
      if (bestP >= 0) won[bestP] -= 1;
      return;
    }

    const rem = cnt[turnIdx];
    const nxt = nextAlive[turnIdx];
    if (rem === 0) {
      if (skips + 1 >= activeTotal) {
        solveNode(activeTotal, bestP, bestSc, nxt, depth, 0);
        return;
      }
      solveNode(trickLen, bestP, bestSc, nxt, depth, skips + 1);
      return;
    }

    const nextDepth = depth + 1;
    const childOut = EXACT2_DEPTH_OUT[nextDepth];
    const localBest = EXACT2_BEST_OUT[depth];

    if (rem === 1) {
      const sc = c0[turnIdx];
      cnt[turnIdx] = 0;
      if (sc !== 10000) {
        const np = sc > bestSc ? turnIdx : bestP;
        const ns = sc > bestSc ? sc : bestSc;
        solveNode(trickLen + 1, np, ns, nxt, nextDepth, 0);
        copyWon(out, childOut);
        cnt[turnIdx] = 1;
        return;
      }
      solveNode(trickLen + 1, turnIdx, 10000, nxt, nextDepth, 0);
      const uMax = evalActor(turnIdx, childOut);
      copyWon(localBest, childOut);
      const minP = bestP === -1 ? turnIdx : bestP;
      const minS = bestSc === -20000 ? -10000 : bestSc;
      solveNode(trickLen + 1, minP, minS, nxt, nextDepth, 0);
      const uMin = evalActor(turnIdx, childOut);
      copyWon(out, uMax >= uMin ? localBest : childOut);
      cnt[turnIdx] = 1;
      return;
    }

    const s0 = c0[turnIdx];
    const s1 = c1[turnIdx];
    let bestUtil = -Infinity;
    const minP = bestP === -1 ? turnIdx : bestP;
    const minS = bestSc === -20000 ? -10000 : bestSc;

    cnt[turnIdx] = 1;
    c0[turnIdx] = s1;
    {
      const np = s0 > bestSc ? turnIdx : bestP;
      const ns = s0 > bestSc ? s0 : bestSc;
      solveNode(trickLen + 1, np, ns, nxt, nextDepth, 0);
      const u = evalActor(turnIdx, childOut);
      if (u > bestUtil) {
        bestUtil = u;
        copyWon(localBest, childOut);
      }
      if (s0 === 10000) {
        solveNode(trickLen + 1, minP, minS, nxt, nextDepth, 0);
        const uMin = evalActor(turnIdx, childOut);
        if (uMin > bestUtil) {
          bestUtil = uMin;
          copyWon(localBest, childOut);
        }
      }
    }

    c0[turnIdx] = s0;
    {
      const np = s1 > bestSc ? turnIdx : bestP;
      const ns = s1 > bestSc ? s1 : bestSc;
      solveNode(trickLen + 1, np, ns, nxt, nextDepth, 0);
      const u = evalActor(turnIdx, childOut);
      if (u > bestUtil) {
        bestUtil = u;
        copyWon(localBest, childOut);
      }
      if (s1 === 10000) {
        solveNode(trickLen + 1, minP, minS, nxt, nextDepth, 0);
        const uMin = evalActor(turnIdx, childOut);
        if (uMin > bestUtil) {
          bestUtil = uMin;
          copyWon(localBest, childOut);
        }
      }
    }

    cnt[turnIdx] = 2;
    copyWon(out, localBest);
  };

  solveNode(initialTrickScores.length, initBestP, initBestSc, nextTurnIdx, 0, 0);
  return evalActor(evalBotIdx, EXACT2_DEPTH_OUT[0]);
}

/**
 * Finishes the current trick on a cloned world `hands` using `pickPlayoutMoveAvanzato`
 * for remaining seats, returning the post-trick state snapshot ready for `scoreBiscaWorldValue`.
 */
export function finishCurrentTrickAvanzato(
  state: BiscaMatchState,
  initialHands: readonly (readonly CardInstance[])[],
  decls: readonly number[],
  initialWon: readonly number[],
  initialTrickScores: readonly { playerIdx: number; score: number }[],
  nextTurnIdx: number,
  seenMaskBase: Uint8Array
): {
  hands: CardInstance[][];
  won: number[];
  winnerIdx: number;
} {
  const n = state.players.length;
  const eliminated = state.players.map((p) => p.eliminated);
  let activeTotal = 0;
  for (let i = 0; i < n; i++) {
    if (!eliminated[i]) activeTotal++;
  }
  const activeOppsTotal = Math.max(1, activeTotal - 1);
  const hands = initialHands.map((h) => [...h]);
  const won = initialWon.slice();
  const trickScores = initialTrickScores.map((t) => ({ playerIdx: t.playerIdx, score: t.score }));
  const seenMask = new Uint8Array(seenMaskBase);
  let currentTurn = nextTurnIdx;

  while (trickScores.length < activeTotal) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) {
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
      if (currentTurn === nextTurnIdx) break;
      continue;
    }
    const remOpps = activeTotal - trickScores.length - 1;
    let behindNeeds = false;
    let anyOppNeeds = false;
    let totalRemNeed = 0;
    let cursor = currentTurn;
    for (let step = 0; step < remOpps; step++) {
      cursor = getNextAliveIdx(eliminated, cursor);
      if (won[cursor] < (decls[cursor] ?? 0)) behindNeeds = true;
    }
    for (let i = 0; i < n; i++) {
      if (!eliminated[i]) {
        const needI = Math.max(0, (decls[i] ?? 0) - won[i]);
        totalRemNeed += needI;
        if (i !== currentTurn && needI > 0) anyOppNeeds = true;
      }
    }
    let maxUnseen = -1;
    for (let i = 0; i < pHand.length; i++) {
      const idx = CARD_ID_TO_DECK_IDX.get(pHand[i].id);
      if (idx !== undefined) seenMask[idx] += 1;
    }
    for (let i = 39; i >= 0; i--) {
      if (seenMask[i] === 0) {
        maxUnseen = DECK_SCORES[i];
        break;
      }
    }
    for (let i = 0; i < pHand.length; i++) {
      const idx = CARD_ID_TO_DECK_IDX.get(pHand[i].id);
      if (idx !== undefined) seenMask[idx] -= 1;
    }
    const mv = pickPlayoutMoveAvanzato(
      pHand,
      decls[currentTurn] ?? 0,
      won[currentTurn],
      trickScores,
      maxUnseen,
      behindNeeds,
      anyOppNeeds,
      remOpps,
      activeOppsTotal,
      totalRemNeed,
      true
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
  const winnerIdx = winEntry?.playerIdx ?? nextTurnIdx;
  if (winnerIdx >= 0 && winnerIdx < n) {
    won[winnerIdx] += 1;
  }
  return { hands, won, winnerIdx };
}

/**
 * Plays out remaining tricks with `pickPlayoutMoveAvanzato` and switches to exact
 * `solveBiscaExact2Card` backward induction the instant `<= 2` cards remain (when `activeTotal <= 6`).
 */
export function simulateRestOfRoundExact2(
  state: BiscaMatchState,
  actorIdx: number,
  evalBotIdx: number,
  initialHands: readonly (readonly CardInstance[])[],
  initialDecls: readonly number[],
  firstMove: SimCandidate,
  isBidding: boolean = false,
  baseCtx?: ReturnType<typeof buildSimBaseContext>
): number {
  const ctx = baseCtx ?? buildSimBaseContext(state);
  const n = state.players.length;
  const eliminated = ctx.eliminated;
  const activeTotal = ctx.activeTotal;
  const activeOppsTotal = Math.max(1, activeTotal - 1);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  const hands: CardInstance[][] = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const decls = initialDecls;
  const seenMask = new Uint8Array(ctx.baseSeenMask);

  const actorCardIdx = hands[actorIdx].findIndex((c) => c.id === firstMove.card.id);
  if (actorCardIdx >= 0) hands[actorIdx].splice(actorCardIdx, 1);
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  let trickScores: { playerIdx: number; score: number }[] = ctx.baseTrickScores.slice();
  trickScores.push({
    playerIdx: actorIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  let currentTurn = getNextAliveIdx(eliminated, actorIdx);

  const allAliveAtMost2 = (): boolean => {
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && hands[i].length > 2) return false;
    }
    return true;
  };

  if (hands[evalBotIdx].length > 0 && activeTotal <= 6 && allAliveAtMost2()) {
    return solveBiscaExact2Card(
      state,
      evalBotIdx,
      hands,
      decls,
      won,
      trickScores,
      currentTurn,
      isBidding
    );
  }

  let guard = 64;
  while (guard-- > 0) {
    while (trickScores.length < activeTotal) {
      const pHand = hands[currentTurn];
      if (pHand.length === 0) break;

      const remOpponents = activeTotal - trickScores.length - 1;
      let behindNeeds = false;
      let anyOppNeeds = false;
      let cursor = currentTurn;
      for (let step = 0; step < remOpponents; step++) {
        cursor = getNextAliveIdx(eliminated, cursor);
        if (won[cursor] < (decls[cursor] ?? 0)) behindNeeds = true;
      }
      let totalRemNeed = 0;
      for (let i = 0; i < n; i++) {
        if (!eliminated[i]) {
          const needI = Math.max(0, (decls[i] ?? 0) - won[i]);
          totalRemNeed += needI;
          if (i !== currentTurn && needI > 0) anyOppNeeds = true;
        }
      }

      let maxUnseen = -1;
      for (let i = 0; i < pHand.length; i++) {
        const idx = CARD_ID_TO_DECK_IDX.get(pHand[i].id);
        if (idx !== undefined) seenMask[idx] += 1;
      }
      for (let i = 39; i >= 0; i--) {
        if (seenMask[i] === 0) {
          maxUnseen = DECK_SCORES[i];
          break;
        }
      }
      for (let i = 0; i < pHand.length; i++) {
        const idx = CARD_ID_TO_DECK_IDX.get(pHand[i].id);
        if (idx !== undefined) seenMask[idx] -= 1;
      }

      const mv = pickPlayoutMoveAvanzato(
        pHand,
        decls[currentTurn] ?? 0,
        won[currentTurn],
        trickScores,
        maxUnseen,
        behindNeeds,
        anyOppNeeds,
        remOpponents,
        activeOppsTotal,
        totalRemNeed,
        true
      );
      const rmIdx = pHand.findIndex((c) => c.id === mv.card.id);
      if (rmIdx >= 0) pHand.splice(rmIdx, 1);
      const mDeckIdx = CARD_ID_TO_DECK_IDX.get(mv.card.id);
      if (mDeckIdx !== undefined) seenMask[mDeckIdx] = 1;
      trickScores.push({
        playerIdx: currentTurn,
        score: cardScore(mv.card, mv.aceChoice ?? 'max'),
      });
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
    }

    let winEntry = trickScores[0];
    for (let i = 1; i < trickScores.length; i++) {
      if (trickScores[i].score > winEntry.score) winEntry = trickScores[i];
    }
    if (winEntry && winEntry.playerIdx >= 0) {
      won[winEntry.playerIdx] += 1;
      currentTurn = winEntry.playerIdx;
    }

    if (hands[evalBotIdx].length === 0) break;
    trickScores = [];
    if (hands[evalBotIdx].length <= 2 && activeTotal <= 6) {
      return solveBiscaExact2Card(
        state,
        evalBotIdx,
        hands,
        decls,
        won,
        [],
        currentTurn,
        isBidding
      );
    }
  }

  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;
  if (!isBidding) {
    for (let i = 0; i < n; i++) {
      if (!eliminated[i] && i !== evalBotIdx) {
        const loss = Math.abs((decls[i] ?? 0) - won[i]);
        if (loss > 0) {
          oppLossSum += loss;
          const la = state.players[i].lives - loss;
          if (la <= 0) oppEliminations++;
          else if (la === 1) oppDroppedToOne++;
        }
      }
    }
  }
  return scoreMatchAwareOutcome(
    won[evalBotIdx],
    decls[evalBotIdx] ?? 0,
    state.players[evalBotIdx].lives,
    ivanUnavailable,
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    isBidding
  );
}

export interface BiscaMaestroTuneParams {
  bidGapThreshold?: number;
  bidPimcBlend?: number;
  bidRolloutScale?: number;
  bidWorldValueBlend?: number;
  playGapThreshold?: number;
  playPimcBlendEnd?: number;
  playPimcBlendMid?: number;
  play2PlyBlend?: number;
  playRolloutScale?: number;
  playWorldValueBlend?: number;
  useExact2Card?: boolean;
  use3CardExact2?: boolean;
  workerBudgetMs?: number;
  forceBudgetMs?: number;
  maxRollouts?: number;
}

export interface BiscaMaestroNets {
  bid?: DecodedMlp;
  play?: DecodedMlp;
  worldValue?: DecodedMlp;
  tune?: BiscaMaestroTuneParams;
}

/**
 * Bisca Maestro Declaration (100% fair / non-clairvoyant):
 * - Sequential exact blind Bayesian inference on 1-card rounds
 * - Self-Play Counterfactual RL Bid Network (`MAESTRO_BID_WEIGHTS`) on 2..8 card rounds
 * - Tight-bid Bayesian-weighted PIMC verification when top 2 neural bids are close
 */
export function chooseBiscaMaestroDeclaration(
  state: BiscaMatchState,
  botId: string,
  rng: () => number = Math.random,
  nets?: BiscaMaestroNets
): number {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot) return 0;

  const cardsCount = getCardsForCurrentRound(state);
  const forbidden = getForbiddenBid(state, botIdx);
  if (cardsCount === 1) {
    return chooseMaestroBlindDeclaration(state, botIdx, forbidden);
  }

  const alivePlayers = state.players.filter((p) => !p.eliminated);
  const numOpponents = Math.max(1, alivePlayers.length - 1);
  const eliminatedFlags = state.players.map((p) => p.eliminated);
  const actualLeadIdx = eliminatedFlags[state.leadPlayerIndex]
    ? getNextAliveIdx(eliminatedFlags, state.dealerIndex)
    : state.leadPlayerIndex;
  const seatOffset = getSeatOffsetFromLeader(state.players, actualLeadIdx, botIdx);
  const unseenSorted = getUnseenCards(state, bot.hand);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, numOpponents);
  const hasAceDenariInHand = bot.hand.some(isAceDenari);
  const disallowZeroForAce = hasAceDenariInHand && forbidden !== 1;

  const legalBids: number[] = [];
  for (let bid = 0; bid <= cardsCount; bid++) {
    if (forbidden !== null && bid === forbidden) continue;
    if (disallowZeroForAce && bid === 0) continue;
    legalBids.push(bid);
  }
  if (legalBids.length <= 1) return legalBids[0] ?? 0;

  const activeBidNet = nets?.bid ?? getDecodedMaestroBidNet();
  const netScores = scoreMaestroBidsWithNet(
    activeBidNet,
    {
      state,
      botIdx,
      cardsCount,
      seatOffsetFromLeader: seatOffset,
      isDealer: botIdx === state.dealerIndex,
      forbidden,
      unseenPool: unseenSorted,
      winProbTable,
    },
    legalBids
  );

  const ranked = legalBids
    .map((bid, i) => ({ bid, netScore: netScores[i] }))
    .sort((a, b) => b.netScore - a.netScore);

  const tune = nets?.tune;
  const isV4 =
    activeBidNet.inputDim === MAESTRO_BID_V4_DIM ||
    nets?.play?.inputDim === MAESTRO_PLAY_Q_V4_DIM;
  const bidGapThreshold = tune?.bidGapThreshold ?? (isV4 ? 3.8 : 3.8);
  const bidPimcBlend = tune?.bidPimcBlend ?? (isV4 ? 0.45 : 0.48);
  if (
    ranked.length < 2 ||
    bidGapThreshold <= 0 ||
    bidPimcBlend <= 0 ||
    ranked[0].netScore - ranked[1].netScore >= bidGapThreshold
  ) {
    return ranked[0].bid;
  }

  const isWorker = isCloudflareWorkerRuntime();
  const scale = tune?.bidRolloutScale ?? 1.0;
  const workerBudgetMs = tune?.workerBudgetMs ?? (isV4 ? 9 : 8);
  const hasBudget = isWorker || (tune?.forceBudgetMs !== undefined && tune.forceBudgetMs > 0);
  const effBudgetMs = tune?.forceBudgetMs ?? workerBudgetMs;
  const maxContenders = hasBudget ? 2 : 3;
  const contenders = ranked
    .filter((item, idx) => idx < 2 || ranked[0].netScore - item.netScore < bidGapThreshold)
    .slice(0, maxContenders);

  const declSig = state.players
    .map((p) => (p.eliminated ? 'x' : p.declaration === null ? '_' : String(p.declaration)))
    .join(',');
  const seedStr = `mbid:${state.roundIndex}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${declSig}:${Math.floor(rng() * 1e6)}`;
  const simRng = createMulberry32(hashSeed32(seedStr));
  const simBaseCtx = buildSimBaseContext(state);
  const profile = buildBiscaBayesianProfile(state, botIdx);
  const upperBounds = profile.upperBounds;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  const useExact2Card = tune?.useExact2Card ?? isV4;

  let rollouts = isWorker
    ? Math.max(
        16,
        Math.min(
          isV4 ? 48 : 40,
          Math.floor(
            ((isV4 ? 1200 : 950) * scale) /
              Math.max(1, contenders.length * cardsCount * alivePlayers.length)
          )
        )
      )
    : Math.max(24, Math.round((isV4 ? 120 : 72) * scale));
  if (tune?.maxRollouts && tune.maxRollouts > 0) {
    rollouts = Math.min(rollouts, tune.maxRollouts);
  }

  const botLeads2Card = actualLeadIdx === botIdx && cardsCount === 2;
  const bot2CardLeads = botLeads2Card ? listCandidateActions(bot.hand) : null;
  const rolloutTotals = new Float64Array(contenders.length);
  const lead2Totals = bot2CardLeads
    ? contenders.map(() => new Float64Array(bot2CardLeads.length))
    : null;
  const zeroWon = new Array<number>(state.players.length).fill(0);
  let totalWorldWeight = 0;

  const t0 = hasBudget ? Date.now() : 0;
  const minWorlds = hasBudget ? 8 : 10;

  for (let w = 0; w < rollouts; w++) {
    if (hasBudget && w >= minWorlds && Date.now() - t0 >= effBudgetMs) break;
    const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
    const hands = sampled.hands;
    const baseDecls = estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
    const worldW = isV4
      ? computeBiscaBayesianWorldWeight(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform,
          profile
        )
      : computeWorldLikelihood(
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
        const sc = cardScore(oppHand[oppHand.length - 1], 'max');
        if (sc > leaderMaxUnseen) leaderMaxUnseen = sc;
      }
    }

    totalWorldWeight += worldW;

    for (let cIdx = 0; cIdx < contenders.length; cIdx++) {
      const b = contenders[cIdx].bid;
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

      if (bot2CardLeads && lead2Totals) {
        const arr = lead2Totals[cIdx];
        for (let lIdx = 0; lIdx < bot2CardLeads.length; lIdx++) {
          let val: number;
          if (useExact2Card && alivePlayers.length <= 6) {
            const leadAct = bot2CardLeads[lIdx];
            const cHands = hands.map((h) => [...h]);
            const rm = cHands[botIdx].findIndex((c) => c.id === leadAct.card.id);
            if (rm >= 0) cHands[botIdx].splice(rm, 1);
            val = solveBiscaExact2Card(
              state,
              botIdx,
              cHands,
              decls,
              zeroWon,
              [{ playerIdx: botIdx, score: cardScore(leadAct.card, leadAct.aceChoice ?? 'max') }],
              getNextAliveIdx(eliminatedFlags, botIdx),
              true
            );
          } else {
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
            val = scoreMatchAwareOutcome(
              outcome.botWon,
              b,
              bot.lives,
              ivanUnavailable,
              outcome.oppLossSum,
              outcome.oppEliminations,
              outcome.oppDroppedToOne,
              true
            );
          }
          arr[lIdx] += val * worldW;
        }
      } else if (useExact2Card && cardsCount === 2 && alivePlayers.length <= 6) {
        const val = solveBiscaExact2Card(
          state,
          botIdx,
          hands,
          decls,
          zeroWon,
          [],
          actualLeadIdx,
          true
        );
        rolloutTotals[cIdx] += val * worldW;
      } else {
        let totalRemNeed = 0;
        let anyOppNeeds = false;
        for (let idx = 0; idx < decls.length; idx++) {
          if (!state.players[idx].eliminated) {
            totalRemNeed += decls[idx];
            if (idx !== actualLeadIdx && decls[idx] > 0) anyOppNeeds = true;
          }
        }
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
        let val: number;
        if (useExact2Card && alivePlayers.length <= 6) {
          val = simulateRestOfRoundExact2(
            state,
            actualLeadIdx,
            botIdx,
            hands,
            decls,
            leadMove,
            true,
            simBaseCtx
          );
        } else {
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
          val = scoreMatchAwareOutcome(
            outcome.botWon,
            b,
            bot.lives,
            ivanUnavailable,
            outcome.oppLossSum,
            outcome.oppEliminations,
            outcome.oppDroppedToOne,
            true
          );
        }
        rolloutTotals[cIdx] += val * worldW;
      }
    }
  }

  if (totalWorldWeight <= 1e-6) {
    return ranked[0].bid;
  }

  let bestBid = contenders[0].bid;
  let bestScore = -Infinity;
  for (let cIdx = 0; cIdx < contenders.length; cIdx++) {
    let pimcAvg: number;
    if (lead2Totals) {
      const arr = lead2Totals[cIdx];
      let bestLead = -Infinity;
      for (let lIdx = 0; lIdx < arr.length; lIdx++) {
        if (arr[lIdx] > bestLead) bestLead = arr[lIdx];
      }
      pimcAvg = bestLead / totalWorldWeight;
    } else {
      pimcAvg = rolloutTotals[cIdx] / totalWorldWeight;
    }
    const finalScore = (1 - bidPimcBlend) * contenders[cIdx].netScore + bidPimcBlend * pimcAvg;
    if (finalScore > bestScore) {
      bestScore = finalScore;
      bestBid = contenders[cIdx].bid;
    }
  }
  return bestBid;
}

/**
 * Bisca Maestro Card Play (100% fair / non-clairvoyant):
 * - Self-Play Counterfactual Q-Network (`MAESTRO_PLAY_Q_WEIGHTS`) with full roundTrickHistory bounds
 * - Tight-decision Bayesian PIMC + Information-Set 2-Ply Expectimax verification
 * - Safety-gated Piccionato / Attonnato / Ace Denari endgame sabotage + clean tie-breaker
 */
export function chooseBiscaMaestroPlay(
  state: BiscaMatchState,
  botId: string,
  nets?: BiscaMaestroNets,
  rng?: () => number
): { cardId: string; aceChoice?: AceDenariChoice } {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot || bot.hand.length === 0) {
    throw new Error('Bot has no cards');
  }

  const legal = bot.hand;
  const candidates = listCandidateActions(legal);
  if (candidates.length === 1) {
    return {
      cardId: candidates[0].card.id,
      ...(candidates[0].aceChoice ? { aceChoice: candidates[0].aceChoice } : {}),
    };
  }

  const declared = bot.declaration ?? 0;
  const unseenSorted = getUnseenCards(state, bot.hand);
  const activeAliveCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeAliveCount - 1));
  const profile = buildBiscaBayesianProfile(state, botIdx);
  const upperBounds = profile.upperBounds;

  let currentBestScore = -20000;
  for (const p of state.tableTrick) {
    const sc = cardScore(p.card, p.aceChoice ?? 'max');
    if (sc > currentBestScore) currentBestScore = sc;
  }

  const activePlayNet = nets?.play ?? getDecodedMaestroPlayQNet();
  const maestroQValues = scoreMaestroPlayCandidatesWithQNet(
    activePlayNet,
    state,
    botIdx,
    candidates,
    unseenSorted,
    winProbTable,
    upperBounds,
    profile
  );

  const rankedIndices = candidates.map((_, i) => i).sort((a, b) => maestroQValues[b] - maestroQValues[a]);
  const maxQ = maestroQValues[rankedIndices[0]];
  const secondQ = rankedIndices.length >= 2 ? maestroQValues[rankedIndices[1]] : -Infinity;
  const topQGap = maxQ - secondQ;

  const tune = nets?.tune;
  const isV4 = activePlayNet.inputDim === MAESTRO_PLAY_Q_V4_DIM;
  const useExact2Card = tune?.useExact2Card ?? isV4;
  const use3CardExact2 = tune?.use3CardExact2 ?? false;
  const playGapThreshold = tune?.playGapThreshold ?? (isV4 ? 3.5 : 0);
  const blendEnd = tune?.playPimcBlendEnd ?? (isV4 ? 0.45 : 0.30);
  const blendMid = tune?.playPimcBlendMid ?? 0;
  const isEndgame3 = legal.length <= 3;
  const activePlayBlend =
    legal.length === 2
      ? blendEnd
      : legal.length === 3
        ? use3CardExact2
          ? blendEnd
          : blendMid
        : blendMid;

  const baseValues = new Float64Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    baseValues[i] = maestroQValues[i];
  }

  const applyZeroShiftBlend = (
    evalCands: number[],
    pimcAvgs: number[],
    activeBlend: number
  ): void => {
    const kLen = evalCands.length;
    if (kLen === 0 || activeBlend <= 0) return;
    let qSum = 0;
    let pSum = 0;
    for (let k = 0; k < kLen; k++) {
      qSum += maestroQValues[evalCands[k]];
      pSum += pimcAvgs[k];
    }
    const qMean = qSum / kLen;
    const pMean = pSum / kLen;
    const pRelClipped = new Float64Array(kLen);
    let pRelSum = 0;
    for (let k = 0; k < kLen; k++) {
      const clipped = Math.max(-8, Math.min(8, pimcAvgs[k] - pMean));
      pRelClipped[k] = clipped;
      pRelSum += clipped;
    }
    const pRelMean = pRelSum / kLen;
    for (let k = 0; k < kLen; k++) {
      const cIdx = evalCands[k];
      const qRel = maestroQValues[cIdx] - qMean;
      const pRel = pRelClipped[k] - pRelMean;
      baseValues[cIdx] = qMean + (1 - activeBlend) * qRel + activeBlend * pRel;
    }
  };

  if (
    candidates.length >= 2 &&
    playGapThreshold > 0 &&
    activePlayBlend > 0 &&
    topQGap < playGapThreshold
  ) {
    const isWorker = isCloudflareWorkerRuntime();
    const scale = tune?.playRolloutScale ?? 1.0;
    const workerBudgetMs = tune?.workerBudgetMs ?? (isV4 ? 9 : 8);
    const hasBudget = isWorker || (tune?.forceBudgetMs !== undefined && tune.forceBudgetMs > 0);
    const effBudgetMs = tune?.forceBudgetMs ?? workerBudgetMs;
    const play2PlyBlend = tune?.play2PlyBlend ?? 0.70;
    const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

    const tableKey = state.tableTrick.map((t) => `${t.playerId}:${t.card.id}`).join('|');
    const callerEntropy = rng ? `:${Math.floor(rng() * 1e6)}` : '';
    const seedStr = `mplay:${state.roundIndex}:${state.playedInRound?.length ?? 0}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${declared}:${bot.tricksWon}:${tableKey}${callerEntropy}`;
    const simRng = createMulberry32(hashSeed32(seedStr));
    const simBaseCtx = buildSimBaseContext(state);

    const allDeclsKnown = state.players.every((p) => p.eliminated || p.declaration !== null);
    const knownDecls = allDeclsKnown
      ? state.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0))
      : null;
    if (knownDecls) knownDecls[botIdx] = declared;

    const t0 = hasBudget ? Date.now() : 0;
    const minWorlds = hasBudget ? 8 : 10;
    const eliminatedFlags = state.players.map((p) => p.eliminated);
    const baseWon = state.players.map((p) => p.tricksWon);
    const nextAfterBot = getNextAliveIdx(eliminatedFlags, botIdx);

    if (legal.length === 2 && useExact2Card && activeAliveCount <= 6) {
      const evalCands = rankedIndices.slice(0, Math.min(3, candidates.length));
      let rollouts = isWorker
        ? Math.max(24, Math.min(48, Math.round(44 * scale)))
        : Math.max(36, Math.round(120 * scale));
      if (tune?.maxRollouts && tune.maxRollouts > 0) {
        rollouts = Math.min(rollouts, tune.maxRollouts);
      }
      const totals = new Float64Array(evalCands.length);
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        if (hasBudget && w >= minWorlds && Date.now() - t0 >= effBudgetMs) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls =
          knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;
        const worldW = computeBiscaBayesianWorldWeight(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform,
          profile
        );
        totalWorldWeight += worldW;

        for (let k = 0; k < evalCands.length; k++) {
          const act = candidates[evalCands[k]];
          const cHands = hands.map((h) => [...h]);
          const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
          if (rm >= 0) cHands[botIdx].splice(rm, 1);
          const tScores = simBaseCtx.baseTrickScores.slice();
          tScores.push({
            playerIdx: botIdx,
            score: cardScore(act.card, act.aceChoice ?? 'max'),
          });
          const val = solveBiscaExact2Card(
            state,
            botIdx,
            cHands,
            decls,
            baseWon,
            tScores,
            nextAfterBot,
            false
          );
          totals[k] += val * worldW;
        }
      }

      if (totalWorldWeight > 1e-6) {
        const pimcAvgs = evalCands.map((_, k) => totals[k] / totalWorldWeight);
        applyZeroShiftBlend(evalCands, pimcAvgs, blendEnd);
      }
    } else if (isEndgame3 && (!isWorker || activeAliveCount <= 6)) {
      const evalCands = rankedIndices.slice(0, Math.min(3, candidates.length));
      let rollouts = isWorker
        ? Math.max(
            14,
            Math.min(
              isV4 ? 48 : 48,
              Math.floor(
                (900 * scale) /
                  Math.max(1, evalCands.length * activeAliveCount * (legal.length === 2 ? 1.7 : 2.3))
              )
            )
          )
        : Math.max(14, Math.round((legal.length === 2 ? 96 : 80) * scale));
      if (tune?.maxRollouts && tune.maxRollouts > 0) {
        rollouts = Math.min(rollouts, tune.maxRollouts);
      }

      const wonBuckets = evalCands.map(() => new Map<string, number>());
      const lostBuckets = evalCands.map(() => new Map<string, number>());
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        if (hasBudget && w >= minWorlds && Date.now() - t0 >= effBudgetMs) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls =
          knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;
        const worldW = isV4
          ? computeBiscaBayesianWorldWeight(
              state,
              botIdx,
              hands,
              unseenSorted,
              winProbTable,
              sampled.usedPureUniform,
              profile
            )
          : computeWorldLikelihood(
              state,
              botIdx,
              hands,
              unseenSorted,
              winProbTable,
              sampled.usedPureUniform
            );
        totalWorldWeight += worldW;

        for (let k = 0; k < evalCands.length; k++) {
          const cIdx = evalCands[k];
          if (legal.length === 3 && useExact2Card && activeAliveCount <= 6) {
            const act = candidates[cIdx];
            const cHands = hands.map((h) => [...h]);
            const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
            if (rm >= 0) cHands[botIdx].splice(rm, 1);
            const tScores = simBaseCtx.baseTrickScores.slice();
            tScores.push({
              playerIdx: botIdx,
              score: cardScore(act.card, act.aceChoice ?? 'max'),
            });
            const afterT1 = finishCurrentTrickAvanzato(
              state,
              cHands,
              decls,
              baseWon,
              tScores,
              nextAfterBot,
              simBaseCtx.baseSeenMask
            );
            const wonTrick1 = afterT1.winnerIdx === botIdx;
            const bucket = wonTrick1 ? wonBuckets[k] : lostBuckets[k];
            // Advance Trick 2 to botIdx's turn using Avanzato playouts
            const t2Hands = afterT1.hands;
            const t2Won = afterT1.won;
            const t2Scores: { playerIdx: number; score: number }[] = [];
            let cur = afterT1.winnerIdx;
            let t2Guard = activeAliveCount + 2;
            while (t2Guard-- > 0 && cur !== botIdx && t2Scores.length < activeAliveCount) {
              const pH = t2Hands[cur];
              if (pH.length > 0) {
                const mv = pickPlayoutMoveAvanzato(
                  pH,
                  decls[cur],
                  t2Won[cur],
                  t2Scores,
                  10000,
                  true,
                  true,
                  Math.max(0, activeAliveCount - t2Scores.length - 1),
                  Math.max(1, activeAliveCount - 1),
                  2,
                  true
                );
                const rIdx = pH.findIndex((c) => c.id === mv.card.id);
                if (rIdx >= 0) pH.splice(rIdx, 1);
                t2Scores.push({ playerIdx: cur, score: cardScore(mv.card, mv.aceChoice ?? 'max') });
              }
              cur = getNextAliveIdx(eliminatedFlags, cur);
            }
            const botActs = listCandidateActions(t2Hands[botIdx]);
            for (let bIdx = 0; bIdx < botActs.length; bIdx++) {
              const bAct = botActs[bIdx];
              const bHands = t2Hands.map((h) => [...h]);
              const bRm = bHands[botIdx].findIndex((c) => c.id === bAct.card.id);
              if (bRm >= 0) bHands[botIdx].splice(bRm, 1);
              const bScores = t2Scores.slice();
              bScores.push({
                playerIdx: botIdx,
                score: cardScore(bAct.card, bAct.aceChoice ?? 'max'),
              });
              const val = solveBiscaExact2Card(
                state,
                botIdx,
                bHands,
                decls,
                t2Won,
                bScores,
                nextAfterBot,
                false
              );
              const key = `${bAct.card.id}:${bAct.aceChoice ?? ''}`;
              bucket.set(key, (bucket.get(key) ?? 0) + val * worldW);
            }
          } else {
            const res = evaluateInfoSetTrick2Branches(
              state,
              botIdx,
              hands,
              decls,
              candidates[cIdx],
              true,
              simBaseCtx
            );
            const bucket = res.wonTrick1 ? wonBuckets[k] : lostBuckets[k];
            for (const br of res.branches) {
              bucket.set(br.key, (bucket.get(br.key) ?? 0) + br.outcomeScore * worldW);
            }
          }
        }
      }

      if (totalWorldWeight > 1e-6) {
        const pimcAvgs = evalCands.map((_, k) => {
          let bestWon = 0;
          if (wonBuckets[k].size > 0) {
            bestWon = -Infinity;
            for (const v of wonBuckets[k].values()) {
              if (v > bestWon) bestWon = v;
            }
          }
          let bestLost = 0;
          if (lostBuckets[k].size > 0) {
            bestLost = -Infinity;
            for (const v of lostBuckets[k].values()) {
              if (v > bestLost) bestLost = v;
            }
          }
          return (bestWon + bestLost) / totalWorldWeight;
        });
        applyZeroShiftBlend(evalCands, pimcAvgs, blendEnd);
      }
    } else {
      const evalCands = rankedIndices.slice(0, Math.min(hasBudget ? 2 : 3, candidates.length));
      let rollouts = isWorker
        ? Math.max(
            12,
            Math.min(
              isV4 ? 44 : 36,
              Math.floor(
                ((isV4 ? 1100 : 950) * scale) /
                  Math.max(1, evalCands.length * legal.length * activeAliveCount)
              )
            )
          )
        : Math.max(12, Math.round((isV4 ? 96 : 72) * scale));
      if (tune?.maxRollouts && tune.maxRollouts > 0) {
        rollouts = Math.min(rollouts, tune.maxRollouts);
      }

      const pimcTotals = new Float64Array(evalCands.length);
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        if (hasBudget && w >= minWorlds && Date.now() - t0 >= effBudgetMs) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls =
          knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;
        const worldW = isV4
          ? computeBiscaBayesianWorldWeight(
              state,
              botIdx,
              hands,
              unseenSorted,
              winProbTable,
              sampled.usedPureUniform,
              profile
            )
          : computeWorldLikelihood(
              state,
              botIdx,
              hands,
              unseenSorted,
              winProbTable,
              sampled.usedPureUniform
            );
        totalWorldWeight += worldW;

        for (let k = 0; k < evalCands.length; k++) {
          const cIdx = evalCands[k];
          let val: number;
          if (useExact2Card && activeAliveCount <= 6) {
            val = simulateRestOfRoundExact2(
              state,
              botIdx,
              botIdx,
              hands,
              decls,
              candidates[cIdx],
              false,
              simBaseCtx
            );
          } else {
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
            val = scoreMatchAwareOutcome(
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
          pimcTotals[k] += worldW * val;
        }
      }

      if (totalWorldWeight > 1e-6) {
        const pimcAvgs = evalCands.map((_, k) => pimcTotals[k] / totalWorldWeight);

        if (
          legal.length <= 5 &&
          evalCands.length >= 2 &&
          (!hasBudget || Date.now() - t0 < effBudgetMs * 0.65)
        ) {
          const topOrder = evalCands.map((_, k) => k).sort((a, b) => pimcAvgs[b] - pimcAvgs[a]);
          if (pimcAvgs[topOrder[0]] - pimcAvgs[topOrder[1]] < 1.8) {
            const fPair = [evalCands[topOrder[0]], evalCands[topOrder[1]]];
            let ply2Worlds = isWorker ? 16 : 48;
            if (tune?.maxRollouts && tune.maxRollouts > 0) {
              ply2Worlds = Math.min(ply2Worlds, tune.maxRollouts);
            }
            const wonBuckets = [new Map<string, number>(), new Map<string, number>()];
            const lostBuckets = [new Map<string, number>(), new Map<string, number>()];
            let ply2Weight = 0;

            for (let w = 0; w < ply2Worlds; w++) {
              if (hasBudget && w >= 6 && Date.now() - t0 >= effBudgetMs) break;
              const sampled = sampleOpponentHandsAvanzato(
                state,
                botIdx,
                unseenSorted,
                simRng,
                upperBounds
              );
              const hands = sampled.hands;
              const decls =
                knownDecls ??
                estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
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

              for (let fIdx = 0; fIdx < 2; fIdx++) {
                const res = evaluateInfoSetTrick2Branches(
                  state,
                  botIdx,
                  hands,
                  decls,
                  candidates[fPair[fIdx]],
                  true,
                  simBaseCtx
                );
                const bucket = res.wonTrick1 ? wonBuckets[fIdx] : lostBuckets[fIdx];
                for (const br of res.branches) {
                  bucket.set(br.key, (bucket.get(br.key) ?? 0) + br.outcomeScore * worldW);
                }
              }
            }

            if (ply2Weight > 1e-6) {
              for (let fIdx = 0; fIdx < 2; fIdx++) {
                const k = topOrder[fIdx];
                let bestWon = 0;
                if (wonBuckets[fIdx].size > 0) {
                  bestWon = -Infinity;
                  for (const v of wonBuckets[fIdx].values()) {
                    if (v > bestWon) bestWon = v;
                  }
                }
                let bestLost = 0;
                if (lostBuckets[fIdx].size > 0) {
                  bestLost = -Infinity;
                  for (const v of lostBuckets[fIdx].values()) {
                    if (v > bestLost) bestLost = v;
                  }
                }
                const avg2Ply = (bestWon + bestLost) / ply2Weight;
                pimcAvgs[k] = play2PlyBlend * avg2Ply + (1 - play2PlyBlend) * pimcAvgs[k];
              }
            }
          }
        }

        applyZeroShiftBlend(evalCands, pimcAvgs, activePlayBlend);
      }
    }
  }

  let maxBase = -Infinity;
  for (let i = 0; i < baseValues.length; i++) {
    if (baseValues[i] > maxBase) maxBase = baseValues[i];
  }

  // Exact safety-gated Ace sabotage + Attonnato/Piccionato + clean card tie-break
  const needsTricks = bot.tricksWon < declared;
  let bestIdx = 0;
  let bestTotal = -Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const score = cardScore(cand.card, cand.aceChoice ?? 'max');
    const qGap = maxBase - baseValues[i];
    let tie = 0;
    let trapBonus = 0;

    const aceSab = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseenSorted);
    let aceSabBonus = 0;
    if (isAceDenari(cand.card)) {
      const safeForAce =
        maxBase < 0
          ? qGap <= 1.8
          : qGap <= (aceSab.sabotageCount >= 2 ? 1.55 : 1.15);
      if (aceSab.sabotageCount > 0 && safeForAce) aceSabBonus = aceSab.immediateBonus;
      if (aceSab.holdPenalty > 0) tie -= aceSab.holdPenalty * 0.45;
    }

    const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseenSorted);
    const maxSafeGap = trapEval.causesPiccionato ? 1.35 : 1.15;
    const isSimpleAndSafe = maxBase < 0 ? qGap <= 1.65 : qGap <= maxSafeGap;
    const diffTrapBonus = isSimpleAndSafe ? trapEval.immediateBonus : 0;
    trapBonus += Math.max(aceSabBonus, diffTrapBonus);
    tie += trapEval.aceHoldAdjustment;

    if (!isAceDenari(cand.card)) {
      if (needsTricks) {
        tie +=
          state.tableTrick.length > 0 && score > currentBestScore
            ? (500 - score) * 0.0002
            : (500 - score) * 0.0001;
      } else {
        tie +=
          state.tableTrick.length > 0 && score < currentBestScore
            ? score * 0.0002
            : -score * 0.0001;
      }
    }

    const total = baseValues[i] + trapBonus + tie;
    if (total > bestTotal) {
      bestTotal = total;
      bestIdx = i;
    }
  }

  const chosen = candidates[bestIdx];
  return {
    cardId: chosen.card.id,
    ...(chosen.aceChoice ? { aceChoice: chosen.aceChoice } : {}),
  };
}
