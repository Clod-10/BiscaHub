import {
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
} from './biscaEngine';
import { forwardMlp } from './biscaRlFeatures';
import { PLAY_VALUE_WEIGHTS } from './biscaRlWeights';
import {
  CARD_ID_TO_DECK_IDX,
  buildSimBaseContext,
  buildUnseenWinProbTable,
  cardScore,
  computeWorldLikelihood,
  estimateImplicitDeclarationsFast,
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
  maxUnseenOpponentScore,
  pickNearestValidBid,
  pickPlayoutMoveAvanzato,
  sampleOpponentHandsAvanzato,
  scoreBidWithRlNet,
  scoreCandidatesWithDmcQNet,
  scoreMatchAwareOutcome,
  simulateRestOfRound,
  type SimBaseContext,
  type SimCandidate,
} from './biscaAi';

function isCloudflareWorkerRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

function createFastRng(seedInput: number): () => number {
  let s = (seedInput | 0) ^ 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeSeed(state: BiscaMatchState, botIdx: number): number {
  let h = (state.roundIndex + 1) * 982451 + botIdx * 193 + state.tableTrick.length * 41;
  for (const p of state.players) {
    h = (Math.imul(h, 31) + p.lives * 13 + p.tricksWon * 7 + (p.declaration ?? 9) * 3) | 0;
  }
  return h;
}

function computeMaestroWorldWeight(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  unseenSorted: CardInstance[],
  winProbTable: Float64Array,
  usedPureUniform: boolean
): number {
  return computeWorldLikelihood(state, botIdx, hands, unseenSorted, winProbTable, usedPureUniform);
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

  // Speaking order from firstSpeaker = getNextAliveIdx? Note in biscaEngine, firstSpeaker is clockwise/counterclockwise:
  // Order of declared opponents relative to leadPlayerIndex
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
    // Sequential conditioning over opponents who already declared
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
        // Opponent saw someone already committed Ace MAX -> opponent loses 100% unless they bid 0!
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

/**
 * Fine-grained Information-Set 2-Ply Expectimax for Bisca Maestro:
 * Evaluates Trick-1 outcome AND groups Trick-2 branches by exact `trick1WinnerIdx` (`0..n-1`)
 * so averaging worlds before taking max captures exact Trick-2 seat order & tempo without strategy fusion!
 */
function evaluateMaestroInfoSetTrick2Branches(
  state: BiscaMatchState,
  botIdx: number,
  initialHands: CardInstance[][],
  decls: number[],
  firstMove: SimCandidate,
  baseCtx: SimBaseContext
): {
  infoKey: string;
  branches: { key: string; outcomeScore: number }[];
} {
  const n = state.players.length;
  const eliminated = baseCtx.eliminated;
  const hands = initialHands.map((h) => [...h]);
  const won = state.players.map((p) => p.tricksWon);
  const seenMask = new Uint8Array(baseCtx.baseSeenMask);

  const rmBot = hands[botIdx].findIndex((c) => c.id === firstMove.card.id);
  if (rmBot >= 0) hands[botIdx].splice(rmBot, 1);
  const firstIdx = CARD_ID_TO_DECK_IDX.get(firstMove.card.id);
  if (firstIdx !== undefined) seenMask[firstIdx] = 1;

  const trickScores: { playerIdx: number; score: number }[] = baseCtx.baseTrickScores.slice();
  trickScores.push({
    playerIdx: botIdx,
    score: cardScore(firstMove.card, firstMove.aceChoice ?? 'max'),
  });

  const activeTotal = baseCtx.activeTotal;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  let currentTurn = getNextAliveIdx(eliminated, botIdx);
  let guard = activeTotal + 2;
  while (guard-- > 0 && trickScores.length < activeTotal) {
    const pHand = hands[currentTurn];
    if (pHand.length === 0) {
      currentTurn = getNextAliveIdx(eliminated, currentTurn);
      continue;
    }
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
    const mv = pickPlayoutMoveAvanzato(
      pHand,
      decls[currentTurn],
      won[currentTurn],
      trickScores,
      maxUnseen,
      behindNeeds,
      anyOppNeeds,
      remOpps,
      Math.max(1, activeTotal - 1),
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
  const trick1WinnerIdx = winEntry?.playerIdx ?? botIdx;
  if (winEntry && winEntry.playerIdx >= 0) {
    won[winEntry.playerIdx] += 1;
    currentTurn = winEntry.playerIdx;
  }

  // Play Trick 2 up until botIdx's turn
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
    const mv = pickPlayoutMoveAvanzato(
      pHand,
      decls[currentTurn],
      won[currentTurn],
      t2Scores,
      maxUnseen,
      behindNeeds,
      anyOppNeeds,
      remOpps,
      Math.max(1, activeTotal - 1),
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
        const mv = pickPlayoutMoveAvanzato(
          pHand,
          decls[turn2],
          bWon[turn2],
          activeTrick,
          maxUnseen,
          behindNeeds,
          anyOppNeeds,
          remOpps,
          Math.max(1, activeTotal - 1),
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
        if (loss > 0) {
          const livesAfter = state.players[i].lives - loss;
          if (livesAfter <= 0) {
            if (ivanUnavailable) oppEliminations += 1;
            else oppDroppedToOne += 1;
          } else if (livesAfter === 1 && state.players[i].lives > 1) {
            oppDroppedToOne += 1;
          }
        }
      }
    }

    branches.push({
      key: `${c2.card.id}:${c2.aceChoice ?? ''}`,
      outcomeScore: scoreMatchAwareOutcome(
        bWon[botIdx],
        decls[botIdx],
        state.players[botIdx].lives,
        ivanUnavailable,
        oppLossSum,
        oppEliminations,
        oppDroppedToOne,
        false
      ),
    });
  }

  const infoKey = trick1WinnerIdx === botIdx ? 'W' : 'L';

  return { infoKey, branches };
}

/**
 * Bisca Maestro Declaration (100% fair / non-clairvoyant):
 * - Sequential exact blind Bayesian inference on 1-card rounds
 * - Deeper 2-stage CRN PIMC rollouts + short-round optimal Trick-1 lead search on 2..8 card rounds
 */
export function chooseBiscaMaestroDeclaration(
  state: BiscaMatchState,
  botId: string,
  rng: () => number = Math.random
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
  const declaredOpps = alivePlayers.filter((p) => p.id !== botId && p.declaration !== null);
  const othersDeclared = declaredOpps.reduce((acc, p) => acc + (p.declaration ?? 0), 0);
  const zeroBiddersCount = declaredOpps.filter((p) => p.declaration === 0).length;
  const eliminatedFlags = state.players.map((p) => p.eliminated);
  const actualLeadIdx = eliminatedFlags[state.leadPlayerIndex]
    ? getNextAliveIdx(eliminatedFlags, state.dealerIndex)
    : state.leadPlayerIndex;
  const seatOffset = getSeatOffsetFromLeader(state.players, actualLeadIdx, botIdx);
  const unseenSorted = getUnseenCards(state, bot.hand);
  const hasAceDenariInHand = bot.hand.some(isAceDenari);
  const disallowZeroForAce = hasAceDenariInHand && forbidden !== 1;

  const rlScores: { bid: number; rlScore: number }[] = [];
  for (let bid = 0; bid <= cardsCount; bid++) {
    if (forbidden !== null && bid === forbidden) continue;
    if (disallowZeroForAce && bid === 0) continue;
    rlScores.push({
      bid,
      rlScore: scoreBidWithRlNet(
        bot.hand,
        cardsCount,
        alivePlayers.length,
        seatOffset,
        botIdx === state.dealerIndex,
        othersDeclared,
        declaredOpps.length,
        zeroBiddersCount,
        bid,
        unseenSorted
      ),
    });
  }
  rlScores.sort((a, b) => b.rlScore - a.rlScore);
  if (rlScores.length <= 1) return rlScores[0]?.bid ?? 0;

  const isWorker = isCloudflareWorkerRuntime();
  const simRng = createFastRng(computeSeed(state, botIdx) ^ Math.floor(rng() * 0x7fffffff));
  const simBaseCtx = buildSimBaseContext(state);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, numOpponents);
  const upperBounds = new Map<number, number>();
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  const allCandidates = isWorker
    ? rlScores.slice(0, Math.min(4, rlScores.length))
    : rlScores;

  const stage1Rollouts = isWorker ? Math.max(36, Math.min(54, Math.floor(320 / Math.max(1, allCandidates.length)))) : 150;
  const stage2Rollouts = isWorker ? 72 : 280;

  const botLeadsShortRound =
    actualLeadIdx === botIdx && (cardsCount === 2 || (!isWorker && cardsCount === 3));
  const botShortLeads = botLeadsShortRound ? listCandidateActions(bot.hand) : null;
  const leadTotals = botShortLeads
    ? new Map<number, number[]>(allCandidates.map((c) => [c.bid, new Array<number>(botShortLeads.length).fill(0)]))
    : null;
  const rolloutTotals = new Map<number, number>(allCandidates.map((c) => [c.bid, 0]));
  const weightTotals = new Map<number, number>(allCandidates.map((c) => [c.bid, 0]));

  const startTime = Date.now();
  const msBudget = isWorker ? 7 : 26;

  const runBatch = (batch: typeof rlScores, count: number, minBeforeCutoff: number) => {
    for (let w = 0; w < count; w++) {
      if (w >= minBeforeCutoff && Date.now() - startTime >= msBudget) break;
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
          if (isAceDenari(c)) dealerRawEst += dHand.length >= 2 ? 0.72 : 0.95;
          else {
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

      for (const cand of batch) {
        const b = cand.bid;
        const decls = [...baseDecls];
        decls[botIdx] = b;
        if (dealerNeedsForbiddenCheck) {
          let sumWithoutDealer = 0;
          for (let idx = 0; idx < decls.length; idx++) {
            if (!state.players[idx].eliminated && idx !== state.dealerIndex) sumWithoutDealer += decls[idx];
          }
          const dealerForbidden = cardsCount - sumWithoutDealer;
          if (decls[state.dealerIndex] === dealerForbidden) {
            if (dealerForbidden <= 0) decls[state.dealerIndex] = 1;
            else if (dealerForbidden >= cardsCount) decls[state.dealerIndex] = Math.max(0, cardsCount - 1);
            else decls[state.dealerIndex] = dealerRawEst >= dealerForbidden ? dealerForbidden + 1 : dealerForbidden - 1;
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

        if (botShortLeads && leadTotals) {
          const arr = leadTotals.get(b)!;
          for (let lIdx = 0; lIdx < botShortLeads.length; lIdx++) {
            const outcome = simulateRestOfRound(
              state,
              actualLeadIdx,
              botIdx,
              hands,
              decls,
              botShortLeads[lIdx],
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

  const getBidAvg = (bid: number): number => {
    const denom = Math.max(1e-6, weightTotals.get(bid) ?? 1);
    if (leadTotals) {
      const arr = leadTotals.get(bid);
      if (arr && arr.length > 0) {
        let best = -Infinity;
        for (const v of arr) if (v > best) best = v;
        return best / denom;
      }
    }
    return (rolloutTotals.get(bid) ?? -Infinity) / denom;
  };

  runBatch(allCandidates, stage1Rollouts, isWorker ? 16 : 64);

  const rankedStage1 = [...allCandidates].sort((a, b) => {
    const sA = getBidAvg(a.bid) / 15 + 0.02 * a.rlScore;
    const sB = getBidAvg(b.bid) / 15 + 0.02 * b.rlScore;
    return sB - sA;
  });
  const finalists = rankedStage1.slice(0, Math.min(3, rankedStage1.length));
  if (finalists.length > 1) {
    runBatch(finalists, stage2Rollouts, 12);
  }

  let bestBid = finalists[0].bid;
  let bestScore = -Infinity;
  const rlWeight = 0.025;
  for (const cand of finalists) {
    const avg = getBidAvg(cand.bid);
    const total = (1 - rlWeight) * (avg / 15) + rlWeight * cand.rlScore;
    if (total > bestScore) {
      bestScore = total;
      bestBid = cand.bid;
    }
  }
  return bestBid;
}

/**
 * Bisca Maestro Card Play (100% fair / non-clairvoyant):
 * - Full-round `roundTrickHistory` upper + lower bounds inference
 * - Fine-grained seat-indexed Information-Set 2-Ply Expectimax on 2-3 card endgames (and 4-6 card finalists)
 * - Active RL PLAY_VALUE_WEIGHTS + PLAY_Q_WEIGHTS even in Worker mode + zero-risk trap tie-breaker
 */
export function chooseBiscaMaestroPlay(
  state: BiscaMatchState,
  botId: string
): { cardId: string; aceChoice?: AceDenariChoice } {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  const bot = state.players[botIdx];
  if (!bot || bot.hand.length === 0) {
    throw new Error('Bot has no cards');
  }

  const legal = bot.hand;
  const candidates = listCandidateActions(legal);
  if (candidates.length === 1) {
    return { cardId: candidates[0].card.id, ...(candidates[0].aceChoice ? { aceChoice: candidates[0].aceChoice } : {}) };
  }

  const isWorker = isCloudflareWorkerRuntime();
  const declared = bot.declaration ?? 0;
  const unseenSorted = getUnseenCards(state, bot.hand);
  const simBaseCtx = buildSimBaseContext(state);
  const activeAliveCount = Math.max(2, simBaseCtx.activeTotal);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeAliveCount - 1));
  const upperBounds = inferTableTrickUpperBounds(state, botIdx);
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;

  let currentBestScore = -20000;
  for (const p of state.tableTrick) {
    const sc = cardScore(p.card, p.aceChoice ?? 'max');
    if (sc > currentBestScore) currentBestScore = sc;
  }

  const dmcQValues = scoreCandidatesWithDmcQNet(state, botIdx, candidates, unseenSorted, currentBestScore);
  const simRng = createFastRng(computeSeed(state, botIdx));

  const allDeclarationsKnown = state.players.every((p) => p.eliminated || p.declaration !== null);
  const knownDecls = allDeclarationsKnown
    ? state.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0))
    : null;
  if (knownDecls) knownDecls[botIdx] = declared;

  const avgRollouts = new Array<number>(candidates.length).fill(-Infinity);
  const baseScores = new Array<number>(candidates.length).fill(-Infinity);
  let maxRollout = -Infinity;
  let maxBaseScore = -Infinity;
  let eligibleIndices = candidates.map((_, i) => i);

  const startTime = Date.now();
  const msBudget = isWorker ? 18 : 28;
  const rlPlayBonusScale = 0.48;
  const dmcQScale = 0.22;

  const runFine2Ply = (candIndices: number[], count: number, minWorlds: number) => {
    const buckets = candIndices.map(() => new Map<string, number>());
    let totalW = 0;

    for (let w = 0; w < count; w++) {
      if (w >= minWorlds && Date.now() - startTime >= msBudget) break;
      const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
      const hands = sampled.hands;
      const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
      if (!knownDecls) decls[botIdx] = declared;

      const worldW = computeMaestroWorldWeight(
        state,
        botIdx,
        hands,
        unseenSorted,
        winProbTable,
        sampled.usedPureUniform
      );
      totalW += worldW;

      for (let j = 0; j < candIndices.length; j++) {
        const cIdx = candIndices[j];
        const res = evaluateMaestroInfoSetTrick2Branches(
          state,
          botIdx,
          hands,
          decls,
          candidates[cIdx],
          simBaseCtx
        );
        for (const br of res.branches) {
          const fullKey = `${res.infoKey}|${br.key}`;
          buckets[j].set(fullKey, (buckets[j].get(fullKey) ?? 0) + br.outcomeScore * worldW);
        }
      }
    }

    const denom = Math.max(1e-6, totalW);
    for (let j = 0; j < candIndices.length; j++) {
      const i = candIndices[j];
      const bestByInfoKey = new Map<string, number>();
      for (const [fullKey, val] of buckets[j].entries()) {
        const sep = fullKey.indexOf('|');
        const infoKey = fullKey.slice(0, sep);
        const prev = bestByInfoKey.get(infoKey);
        if (prev === undefined || val > prev) {
          bestByInfoKey.set(infoKey, val);
        }
      }
      let totalExpected = 0;
      for (const v of bestByInfoKey.values()) {
        totalExpected += v;
      }
      const avg = totalExpected / denom;
      avgRollouts[i] = avg;
      const base = avg + dmcQValues[i] * dmcQScale;
      baseScores[i] = base;
      if (avg > maxRollout) maxRollout = avg;
      if (base > maxBaseScore) maxBaseScore = base;
    }
  };

  if (legal.length === 2 || (legal.length === 3 && (!isWorker || activeAliveCount <= 5))) {
    const count = isWorker ? (legal.length === 2 ? 100 : 72) : legal.length === 2 ? 340 : 300;
    runFine2Ply(eligibleIndices, count, isWorker ? (legal.length === 2 ? 48 : 36) : 80);
  } else {
    const stage1Count = isWorker ? Math.max(28, Math.min(44, Math.floor(240 / Math.max(1, candidates.length)))) : 120;
    const leafLimit = isWorker ? 0 : 36;
    const totals = new Array<number>(candidates.length).fill(0);
    const weights = new Array<number>(candidates.length).fill(0);
    const rlTotals = new Array<number>(candidates.length).fill(0);
    const rlCounts = new Array<number>(candidates.length).fill(0);

    const runPlayBatch = (indices: number[], batchCount: number, collectLeaves: number, minBeforeCut: number) => {
      for (let w = 0; w < batchCount; w++) {
        if (w >= minBeforeCut && Date.now() - startTime >= msBudget) break;
        const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, simRng, upperBounds);
        const hands = sampled.hands;
        const decls = knownDecls ?? estimateImplicitDeclarationsFast(state, hands, unseenSorted, winProbTable);
        if (!knownDecls) decls[botIdx] = declared;

        const worldW = computeMaestroWorldWeight(
          state,
          botIdx,
          hands,
          unseenSorted,
          winProbTable,
          sampled.usedPureUniform
        );

        for (const cIdx of indices) {
          const outcome = simulateRestOfRound(
            state,
            botIdx,
            botIdx,
            hands,
            decls,
            candidates[cIdx],
            w < collectLeaves,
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
            rlTotals[cIdx] += worldW * forwardMlp(PLAY_VALUE_WEIGHTS, outcome.postFirstTrickBotFeatures)[0];
            rlCounts[cIdx] += worldW;
          }
        }
      }
    };

    runPlayBatch(eligibleIndices, stage1Count, leafLimit, isWorker ? 16 : 48);

    const ranked = [...eligibleIndices].sort((a, b) => {
      const sA =
        totals[a] / Math.max(1e-6, weights[a]) +
        (rlCounts[a] > 0 ? rlTotals[a] / rlCounts[a] : 0) * rlPlayBonusScale +
        dmcQValues[a] * dmcQScale;
      const sB =
        totals[b] / Math.max(1e-6, weights[b]) +
        (rlCounts[b] > 0 ? rlTotals[b] / rlCounts[b] : 0) * rlPlayBonusScale +
        dmcQValues[b] * dmcQScale;
      return sB - sA;
    });

    const finalists = ranked.slice(0, Math.min(isWorker ? 2 : 3, ranked.length));
    eligibleIndices = finalists;

    if (!isWorker && finalists.length > 1 && legal.length >= 4 && legal.length <= 6) {
      const ply2Count = legal.length === 4 ? 200 : legal.length === 5 ? 160 : 120;
      runFine2Ply(finalists, ply2Count, 48);
      maxRollout = -Infinity;
      maxBaseScore = -Infinity;
      for (const i of finalists) {
        const avg1 = totals[i] / Math.max(1e-6, weights[i]);
        const avg = 0.72 * avgRollouts[i] + 0.28 * avg1;
        const rlV = rlCounts[i] > 0 ? rlTotals[i] / rlCounts[i] : 0;
        avgRollouts[i] = avg;
        baseScores[i] = avg + rlV * rlPlayBonusScale + dmcQValues[i] * dmcQScale;
        if (avg > maxRollout) maxRollout = avg;
        if (baseScores[i] > maxBaseScore) maxBaseScore = baseScores[i];
      }
    } else {
      if (finalists.length > 1) {
        runPlayBatch(finalists, isWorker ? 84 : 160, 0, isWorker ? 44 : 64);
      }
      for (const i of finalists) {
        const avg = totals[i] / Math.max(1e-6, weights[i]);
        const rlV = rlCounts[i] > 0 ? rlTotals[i] / rlCounts[i] : 0;
        avgRollouts[i] = avg;
        baseScores[i] = avg + rlV * rlPlayBonusScale + dmcQValues[i] * dmcQScale;
        if (avg > maxRollout) maxRollout = avg;
        if (baseScores[i] > maxBaseScore) maxBaseScore = baseScores[i];
      }
    }
  }

  // Exact safety-gated Ace sabotage + Attonnato/Piccionato/Serpente + clean card tie-break
  const needsTricks = bot.tricksWon < declared;
  let bestIdx = eligibleIndices[0];
  let bestTotal = -Infinity;
  for (const i of eligibleIndices) {
    const cand = candidates[i];
    const score = cardScore(cand.card, cand.aceChoice ?? 'max');
    const rolloutGap = maxRollout - avgRollouts[i];
    const baseGap = maxBaseScore - baseScores[i];
    let tie = 0;
    let trapBonus = 0;

    const aceSab = evaluateAceDenariEndgameSabotage(state, botIdx, cand, unseenSorted);
    let aceSabBonus = 0;
    if (isAceDenari(cand.card)) {
      const safeForAce =
        maxRollout < 0
          ? rolloutGap <= 1.8
          : rolloutGap <= (aceSab.sabotageCount >= 2 ? 1.55 : 1.15) &&
            baseGap <= (aceSab.sabotageCount >= 2 ? 1.8 : 1.35);
      if (aceSab.sabotageCount > 0 && safeForAce) aceSabBonus = aceSab.immediateBonus;
      if (aceSab.holdPenalty > 0) tie -= aceSab.holdPenalty * 0.45;
    }

    const trapEval = evaluateDifficileTrapOpportunity(state, botIdx, cand, unseenSorted);
    const maxSafeRolloutGap = trapEval.causesPiccionato ? 1.35 : 1.15;
    const maxSafeBaseGap = trapEval.causesPiccionato ? 1.65 : 1.45;
    const isSimpleAndSafe =
      maxRollout < 0
        ? rolloutGap <= 1.65
        : rolloutGap <= maxSafeRolloutGap && baseGap <= maxSafeBaseGap;
    const diffTrapBonus = isSimpleAndSafe ? trapEval.immediateBonus : 0;
    trapBonus += Math.max(aceSabBonus, diffTrapBonus);
    tie += trapEval.aceHoldAdjustment;

    if (!isAceDenari(cand.card)) {
      if (needsTricks) {
        tie += state.tableTrick.length > 0 && score > currentBestScore
          ? (500 - score) * 0.0002
          : (500 - score) * 0.0001;
      } else {
        tie += state.tableTrick.length > 0 && score < currentBestScore
          ? score * 0.0002
          : -score * 0.0001;
      }
    }

    const total = baseScores[i] + trapBonus + tie;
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
