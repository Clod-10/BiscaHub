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
  buildUnseenWinProbTable,
  cardScore,
  evaluateAceDenariEndgameSabotage,
  evaluateDifficileTrapOpportunity,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  inferTableTrickUpperBounds,
  isAceDenari,
  listCandidateActions,
  pickNearestValidBid,
} from './biscaAi';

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

export interface BiscaMaestroNets {
  bid?: DecodedMlp;
  play?: DecodedMlp;
}

/**
 * Bisca Maestro Declaration (100% fair / non-clairvoyant):
 * - Sequential exact blind Bayesian inference on 1-card rounds
 * - Self-Play Counterfactual RL Bid Network (`MAESTRO_BID_WEIGHTS`) on 2..8 card rounds
 */
export function chooseBiscaMaestroDeclaration(
  state: BiscaMatchState,
  botId: string,
  _rng: () => number = Math.random,
  nets?: BiscaMaestroNets
): number {
  void _rng;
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

  let bestBid = legalBids[0];
  let bestScore = netScores[0];
  for (let i = 1; i < legalBids.length; i++) {
    if (netScores[i] > bestScore) {
      bestScore = netScores[i];
      bestBid = legalBids[i];
    }
  }
  return bestBid;
}

/**
 * Bisca Maestro Card Play (100% fair / non-clairvoyant):
 * - Self-Play Counterfactual Q-Network (`MAESTRO_PLAY_Q_WEIGHTS`) with full roundTrickHistory bounds
 * - Safety-gated Piccionato / Attonnato / Ace Denari endgame sabotage + clean tie-breaker
 */
export function chooseBiscaMaestroPlay(
  state: BiscaMatchState,
  botId: string,
  nets?: BiscaMaestroNets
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

  let maxQ = -Infinity;
  for (let i = 0; i < maestroQValues.length; i++) {
    if (maestroQValues[i] > maxQ) maxQ = maestroQValues[i];
  }

  // Exact safety-gated Ace sabotage + Attonnato/Piccionato + clean card tie-break
  const needsTricks = bot.tricksWon < declared;
  let bestIdx = 0;
  let bestTotal = -Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const score = cardScore(cand.card, cand.aceChoice ?? 'max');
    const qGap = maxQ - maestroQValues[i];
    let tie = 0;
    let trapBonus = 0;

    const aceSab = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseenSorted);
    let aceSabBonus = 0;
    if (isAceDenari(cand.card)) {
      const safeForAce =
        maxQ < 0
          ? qGap <= 1.8
          : qGap <= (aceSab.sabotageCount >= 2 ? 1.55 : 1.15);
      if (aceSab.sabotageCount > 0 && safeForAce) aceSabBonus = aceSab.immediateBonus;
      if (aceSab.holdPenalty > 0) tie -= aceSab.holdPenalty * 0.45;
    }

    const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseenSorted);
    const maxSafeGap = trapEval.causesPiccionato ? 1.35 : 1.15;
    const isSimpleAndSafe = maxQ < 0 ? qGap <= 1.65 : qGap <= maxSafeGap;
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

    const total = maestroQValues[i] + trapBonus + tie;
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
