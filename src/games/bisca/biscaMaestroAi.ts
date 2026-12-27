import {
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
} from './biscaEngine';
import { decodeQuantizedMlp, type DecodedMlp } from '../rlMlp';
import {
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNet,
} from './biscaMaestroRlFeatures';
import {
  MAESTRO_BID_WEIGHTS,
  MAESTRO_PLAY_Q_WEIGHTS,
} from './biscaMaestroRlWeights';
import {
  CARD_ID_TO_DECK_IDX,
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

export interface BiscaMaestroTuneParams {
  bidGapThreshold?: number;
  bidPimcBlend?: number;
  bidRolloutScale?: number;
  playGapThreshold?: number;
  playPimcBlendEnd?: number;
  playPimcBlendMid?: number;
  play2PlyBlend?: number;
  playRolloutScale?: number;
  workerBudgetMs?: number;
}

export interface BiscaMaestroNets {
  bid?: DecodedMlp;
  play?: DecodedMlp;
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

  const netScores = scoreMaestroBidsWithNet(
    nets?.bid ?? getDecodedMaestroBidNet(),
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
  const bidGapThreshold = tune?.bidGapThreshold ?? 3.8;
  const bidPimcBlend = tune?.bidPimcBlend ?? 0.48;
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
  const workerBudgetMs = tune?.workerBudgetMs ?? 8;
  const maxContenders = isWorker ? 2 : 3;
  const contenders = ranked
    .filter((item, idx) => idx < 2 || ranked[0].netScore - item.netScore < bidGapThreshold)
    .slice(0, maxContenders);

  const declSig = state.players
    .map((p) => (p.eliminated ? 'x' : p.declaration === null ? '_' : String(p.declaration)))
    .join(',');
  const seedStr = `mbid:${state.roundIndex}:${botId}:${bot.hand.map((c) => c.id).join(',')}:${declSig}:${Math.floor(rng() * 1e6)}`;
  const simRng = createMulberry32(hashSeed32(seedStr));
  const simBaseCtx = buildSimBaseContext(state);
  const upperBounds = inferTableTrickUpperBounds(state, botIdx);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  const rollouts = isWorker
    ? Math.max(
        12,
        Math.min(
          40,
          Math.floor((950 * scale) / Math.max(1, contenders.length * cardsCount * alivePlayers.length))
        )
      )
    : Math.max(12, Math.round(72 * scale));

  const botLeads2Card = actualLeadIdx === botIdx && cardsCount === 2;
  const bot2CardLeads = botLeads2Card ? listCandidateActions(bot.hand) : null;
  const rolloutTotals = new Float64Array(contenders.length);
  const lead2Totals = bot2CardLeads
    ? contenders.map(() => new Float64Array(bot2CardLeads.length))
    : null;
  let totalWorldWeight = 0;

  const t0 = isWorker ? Date.now() : 0;
  const minWorlds = 10;

  for (let w = 0; w < rollouts; w++) {
    if (isWorker && w >= minWorlds && Date.now() - t0 >= workerBudgetMs) break;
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
  const upperBounds = inferTableTrickUpperBounds(state, botIdx);

  let currentBestScore = -20000;
  for (const p of state.tableTrick) {
    const sc = cardScore(p.card, p.aceChoice ?? 'max');
    if (sc > currentBestScore) currentBestScore = sc;
  }

  const maestroQValues = scoreMaestroPlayCandidatesWithQNet(
    nets?.play ?? getDecodedMaestroPlayQNet(),
    state,
    botIdx,
    candidates,
    unseenSorted,
    winProbTable,
    upperBounds
  );

  const rankedIndices = candidates.map((_, i) => i).sort((a, b) => maestroQValues[b] - maestroQValues[a]);
  const maxQ = maestroQValues[rankedIndices[0]];
  const secondQ = rankedIndices.length >= 2 ? maestroQValues[rankedIndices[1]] : -Infinity;
  const topQGap = maxQ - secondQ;

  const tune = nets?.tune;
  const playGapThreshold = tune?.playGapThreshold ?? 0;
  const blendEnd = tune?.playPimcBlendEnd ?? 0.30;
  const blendMid = tune?.playPimcBlendMid ?? 0.0;
  const isEndgame3 = legal.length <= 3;
  const activePlayBlend = isEndgame3 ? blendEnd : blendMid;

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
    const workerBudgetMs = tune?.workerBudgetMs ?? 8;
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

    const t0 = isWorker ? Date.now() : 0;
    const minWorlds = 10;

    if (isEndgame3 && (!isWorker || activeAliveCount <= 6)) {
      const evalCands = rankedIndices.slice(0, Math.min(3, candidates.length));
      const rollouts = isWorker
        ? Math.max(
            14,
            Math.min(
              48,
              Math.floor(
                (900 * scale) /
                  Math.max(1, evalCands.length * activeAliveCount * (legal.length === 2 ? 1.7 : 2.3))
              )
            )
          )
        : Math.max(14, Math.round((legal.length === 2 ? 96 : 80) * scale));

      const wonBuckets = evalCands.map(() => new Map<string, number>());
      const lostBuckets = evalCands.map(() => new Map<string, number>());
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        if (isWorker && w >= minWorlds && Date.now() - t0 >= workerBudgetMs) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls =
          knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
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

        for (let k = 0; k < evalCands.length; k++) {
          const cIdx = evalCands[k];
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
      const evalCands = rankedIndices.slice(0, Math.min(isWorker ? 2 : 3, candidates.length));
      const rollouts = isWorker
        ? Math.max(
            12,
            Math.min(
              36,
              Math.floor(
                (950 * scale) / Math.max(1, evalCands.length * legal.length * activeAliveCount)
              )
            )
          )
        : Math.max(12, Math.round(72 * scale));

      const pimcTotals = new Float64Array(evalCands.length);
      let totalWorldWeight = 0;

      for (let w = 0; w < rollouts; w++) {
        if (isWorker && w >= minWorlds && Date.now() - t0 >= workerBudgetMs) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls =
          knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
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

        for (let k = 0; k < evalCands.length; k++) {
          const cIdx = evalCands[k];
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
          pimcTotals[k] +=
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

      if (totalWorldWeight > 1e-6) {
        const pimcAvgs = evalCands.map((_, k) => pimcTotals[k] / totalWorldWeight);

        if (
          legal.length <= 5 &&
          evalCands.length >= 2 &&
          (!isWorker || Date.now() - t0 < workerBudgetMs * 0.65)
        ) {
          const topOrder = evalCands.map((_, k) => k).sort((a, b) => pimcAvgs[b] - pimcAvgs[a]);
          if (pimcAvgs[topOrder[0]] - pimcAvgs[topOrder[1]] < 1.8) {
            const fPair = [evalCands[topOrder[0]], evalCands[topOrder[1]]];
            const ply2Worlds = isWorker ? 16 : 48;
            const wonBuckets = [new Map<string, number>(), new Map<string, number>()];
            const lostBuckets = [new Map<string, number>(), new Map<string, number>()];
            let ply2Weight = 0;

            for (let w = 0; w < ply2Worlds; w++) {
              if (isWorker && w >= 8 && Date.now() - t0 >= workerBudgetMs) break;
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
