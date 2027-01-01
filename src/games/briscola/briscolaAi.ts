import type {
  BotDifficulty,
  CardInstance,
  EngineRank,
  EngineSuit,
} from '../bisca/biscaEngine';
import {
  getBotPersonalityForName,
  type BotPersonalityId,
} from '../bisca/botPersonalities';
import { getBotDifficultyElo } from '../../services/accountProtocol';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  BRISCOLA_TOTAL_HAND_POINTS,
  BRISCOLA_TRICKS_PER_HAND,
  buildBriscolaFullDeck,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  getBriscolaAuctionBidBounds,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getCallableBriscolaCards,
  getNextBriscolaPlayerIndex,
  isBriscolaCarico,
  resolveBriscolaTrickWinner,
  type BriscolaMatchState,
  type BriscolaPlayedCard,
} from './briscolaEngine';

import {
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  shouldBriscolaMaestroRevealPartner,
} from './briscolaMaestroAi';

const ALL_SUITS: readonly EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];
const CALL_RANK_PRIORITY: readonly EngineRank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];
const FULL_DECK: readonly CardInstance[] = buildBriscolaFullDeck();

// ============================================================================
// 6 CREW PERSONALITIES FOR BRISCOLA A 5
// ============================================================================

export interface BriscolaPersonalityTraits {
  personalityId: BotPersonalityId | 'neutral';
  /** Additive points shift on auction ceiling (+ bolder, - cautious). */
  auctionBidBias: number;
  /** Probability of making a +2/+3 jump raise when comfortable in auction. */
  jumpRaiseTendency: number;
  /** Extra weight on blocking a match-leader in auction and card play (Barbossa). */
  leaderTargetWeight: number;
  /** Extra preference for early trump cuts / aggressive carico plays. */
  cutAggressionBias: number;
  /** Tendency to reveal early (+) vs stay hidden longer (-) as secret partner. */
  earlyRevealBias: number;
  /** Preference for deceptive lower-card calls (e.g., 2/4 when holding top trumps). */
  sneakyCallBias: number;
  /** Extra sensitivity to match targetScore proximity (Cotton). */
  scoreboardAdaptWeight: number;
  /** Small controlled variance among near-tied choices (Jack Sparrow / Will Turner). */
  closeCallVariance: number;
}

const NEUTRAL_PERSONALITY_TRAITS: BriscolaPersonalityTraits = {
  personalityId: 'neutral',
  auctionBidBias: 0,
  jumpRaiseTendency: 0.05,
  leaderTargetWeight: 1.0,
  cutAggressionBias: 0.0,
  earlyRevealBias: 0.0,
  sneakyCallBias: 0.0,
  scoreboardAdaptWeight: 1.0,
  closeCallVariance: 0.0,
};

const BRISCOLA_PERSONALITY_MAP: Readonly<Record<BotPersonalityId, BriscolaPersonalityTraits>> = {
  // Jack Sparrow: deceptive low-card calls, stays hidden longer, controlled unpredictability
  imprevedibile: {
    personalityId: 'imprevedibile',
    auctionBidBias: 0.8,
    jumpRaiseTendency: 0.14,
    leaderTargetWeight: 1.05,
    cutAggressionBias: 0.12,
    earlyRevealBias: -0.35,
    sneakyCallBias: 0.55,
    scoreboardAdaptWeight: 1.0,
    closeCallVariance: 0.25,
  },
  // Davy Jones: bold bidder, loves big raises, aggressive trump cuts and solo calls
  aggressivo: {
    personalityId: 'aggressivo',
    auctionBidBias: 2.0,
    jumpRaiseTendency: 0.35,
    leaderTargetWeight: 1.15,
    cutAggressionBias: 0.32,
    earlyRevealBias: 0.1,
    sneakyCallBias: 0.0,
    scoreboardAdaptWeight: 1.0,
    closeCallVariance: 0.0,
  },
  // Barbossa: ruthless leader-hunter in auction and play, punishes overbidders
  spietato: {
    personalityId: 'spietato',
    auctionBidBias: 0.4,
    jumpRaiseTendency: 0.12,
    leaderTargetWeight: 2.0,
    cutAggressionBias: 0.28,
    earlyRevealBias: 0.0,
    sneakyCallBias: 0.05,
    scoreboardAdaptWeight: 1.2,
    closeCallVariance: 0.0,
  },
  // Will Turner: impulsive early cuts, quick reveals, enthusiastic jump raises
  impulsivo: {
    personalityId: 'impulsivo',
    auctionBidBias: 1.5,
    jumpRaiseTendency: 0.42,
    leaderTargetWeight: 0.95,
    cutAggressionBias: 0.42,
    earlyRevealBias: 0.45,
    sneakyCallBias: 0.0,
    scoreboardAdaptWeight: 0.9,
    closeCallVariance: 0.16,
  },
  // Pintel & Ragetti: cautious bidders, conserve trumps, stay safely hidden
  guardingo: {
    personalityId: 'guardingo',
    auctionBidBias: -1.9,
    jumpRaiseTendency: 0.0,
    leaderTargetWeight: 0.95,
    cutAggressionBias: -0.35,
    earlyRevealBias: -0.3,
    sneakyCallBias: 0.1,
    scoreboardAdaptWeight: 1.1,
    closeCallVariance: 0.0,
  },
  // Cotton: master of match scoreboard opportunism (pushes to close targetScore, folds safely when +1 suffices)
  opportunista: {
    personalityId: 'opportunista',
    auctionBidBias: 0.0,
    jumpRaiseTendency: 0.08,
    leaderTargetWeight: 1.25,
    cutAggressionBias: 0.05,
    earlyRevealBias: 0.05,
    sneakyCallBias: 0.15,
    scoreboardAdaptWeight: 2.1,
    closeCallVariance: 0.0,
  },
};

export function getBriscolaPersonalityTraits(
  playerName: string,
  botPersonalitiesEnabled: boolean | undefined
): BriscolaPersonalityTraits {
  if (!botPersonalitiesEnabled) {
    return NEUTRAL_PERSONALITY_TRAITS;
  }
  const profile = getBotPersonalityForName(playerName);
  return BRISCOLA_PERSONALITY_MAP[profile.id] ?? NEUTRAL_PERSONALITY_TRAITS;
}

// ============================================================================
// TIMEOUT DIFFICULTY SELECTOR (CLOSEST AI TIER TO HUMAN ELO)
// ============================================================================

const TIMEOUT_TIER_CANDIDATES: readonly BotDifficulty[] = [
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
];

/**
 * Selects the Briscola AI difficulty tier whose ELO is closest to the human's ELO.
 * Anonymous players (`elo == null` or non-finite) always map to `principiante` (1000).
 */
export function getBriscolaTimeoutDifficultyForElo(
  humanElo: number | null | undefined
): BotDifficulty {
  if (typeof humanElo !== 'number' || !Number.isFinite(humanElo)) {
    return 'principiante';
  }
  let bestTier: BotDifficulty = 'principiante';
  let bestDist = Infinity;
  for (const tier of TIMEOUT_TIER_CANDIDATES) {
    const tierElo = getBotDifficultyElo(tier, 'briscola_chiamata');
    const dist = Math.abs(humanElo - tierElo);
    if (dist < bestDist) {
      bestDist = dist;
      bestTier = tier;
    }
  }
  return bestTier;
}

// ============================================================================
// PUBLIC KNOWLEDGE & 100% NON-CLAIRVOYANT BAYESIAN PARTNER INFERENCE
// ============================================================================

export interface BriscolaPartnerBelief {
  /** Viewer's own exact role (always derivable strictly from own hand + callerId + calledCard). */
  selfRole: 'caller' | 'partner' | 'defender';
  /** Known solo flag when revealed OR when viewer is the caller, else null. */
  knownSolo: boolean | null;
  /** Posterior probability that each playerId is the partner (0 for callerId). */
  partnerProbByPlayerId: Record<string, number>;
  /** Posterior probability that the caller is playing solo (1 vs 4). */
  soloProb: number;
  /** Posterior probability that each playerId is on the viewer's OWN team. */
  teammateProbByPlayerId: Record<string, number>;
}

export interface BriscolaPublicKnowledge {
  viewerId: string;
  viewerIdx: number;
  callerId: string;
  callerIdx: number;
  briscolaSuit: EngineSuit;
  calledCard: CardInstance;
  auctionBid: number;
  myHand: CardInstance[];
  seenIds: Set<string>;
  unseenCards: CardInstance[];
  unseenTrumps: CardInstance[];
  unseenPoints: number;
  handCountByPlayerId: Record<string, number>;
  belief: BriscolaPartnerBelief;
}

/**
 * Infers secret partner probabilities strictly from:
 * - viewer's own hand (`myHand`)
 * - public state (`callerId`, `calledCard`, `partnerRevealed`, `partnerId` ONLY when revealed)
 * - public play history (`trickHistory`, `tableTrick`, `auction.actions`)
 * NEVER reads any other player's hand or hidden `partnerId` / `isSoloCall`.
 */
export function inferBriscolaPartnerProbabilities(
  state: BriscolaMatchState,
  viewerId: string,
  beliefDamping: number = 1.0
): BriscolaPartnerBelief {
  const players = state.players;
  const viewer = players.find((p) => p.id === viewerId);
  const callerId = state.callerId ?? '';
  const calledCard = state.calledCard;
  const briscolaSuit = state.briscolaSuit;

  const zeroMap = (): Record<string, number> => {
    const m: Record<string, number> = {};
    for (const p of players) m[p.id] = 0;
    return m;
  };

  if (!viewer || !callerId || !calledCard || !briscolaSuit) {
    const partnerProbByPlayerId = zeroMap();
    const teammateProbByPlayerId = zeroMap();
    if (viewer) teammateProbByPlayerId[viewer.id] = 1;
    return {
      selfRole: viewerId === callerId ? 'caller' : 'defender',
      knownSolo: null,
      partnerProbByPlayerId,
      soloProb: 0,
      teammateProbByPlayerId,
    };
  }

  // Check ONLY viewer's own hand and public played cards
  const selfHoldsCalledCard = viewer.hand.some((c) => c.id === calledCard.id);
  const calledPlayPublic =
    state.trickHistory.flat().find((play) => play.card.id === calledCard.id) ??
    state.tableTrick.find((play) => play.card.id === calledCard.id) ??
    null;

  // Case 1: Role is already publicly revealed (by card_played OR manual reveal)
  if (state.partnerRevealed) {
    const revealedPartnerId = calledPlayPublic
      ? calledPlayPublic.playerId === callerId
        ? null
        : calledPlayPublic.playerId
      : state.isSoloCall
        ? null
        : state.partnerId;
    const isSolo = revealedPartnerId === null;
    const partnerProbByPlayerId = zeroMap();
    if (revealedPartnerId) partnerProbByPlayerId[revealedPartnerId] = 1;

    const selfRole: 'caller' | 'partner' | 'defender' =
      viewerId === callerId
        ? 'caller'
        : revealedPartnerId === viewerId
          ? 'partner'
          : 'defender';

    const teammateProbByPlayerId = zeroMap();
    for (const p of players) {
      const pIsCallerTeam = p.id === callerId || p.id === revealedPartnerId;
      const selfIsCallerTeam = selfRole !== 'defender';
      teammateProbByPlayerId[p.id] = pIsCallerTeam === selfIsCallerTeam ? 1 : 0;
    }

    return {
      selfRole,
      knownSolo: isSolo,
      partnerProbByPlayerId,
      soloProb: isSolo ? 1 : 0,
      teammateProbByPlayerId,
    };
  }

  // Case 2: Viewer is the CALLER and holds the called card -> knows 100% they are solo!
  if (viewerId === callerId && selfHoldsCalledCard) {
    const partnerProbByPlayerId = zeroMap();
    const teammateProbByPlayerId = zeroMap();
    teammateProbByPlayerId[viewerId] = 1;
    return {
      selfRole: 'caller',
      knownSolo: true,
      partnerProbByPlayerId,
      soloProb: 1,
      teammateProbByPlayerId,
    };
  }

  // Case 3: Viewer is NOT the caller and holds the called card -> knows 100% they are the partner!
  if (viewerId !== callerId && selfHoldsCalledCard) {
    const partnerProbByPlayerId = zeroMap();
    partnerProbByPlayerId[viewerId] = 1;
    const teammateProbByPlayerId = zeroMap();
    teammateProbByPlayerId[viewerId] = 1;
    teammateProbByPlayerId[callerId] = 1;
    return {
      selfRole: 'partner',
      knownSolo: false,
      partnerProbByPlayerId,
      soloProb: 0,
      teammateProbByPlayerId,
    };
  }

  // Case 4: Viewer does NOT hold calledCard -> Bayesian update from public trick history!
  const selfRole: 'caller' | 'defender' = viewerId === callerId ? 'caller' : 'defender';
  const canBeSolo = selfRole === 'defender' && Boolean(state.rules.allowSelfCall);

  const candidateIds = players
    .filter((p) => {
      if (p.id === viewerId) return false;
      if (p.id === callerId && !canBeSolo) return false;
      return p.hand.length > 0;
    })
    .map((p) => p.id);

  const logScores = new Map<string, number>();
  for (const cid of candidateIds) {
    if (cid === callerId) {
      const bid = state.auctionBid ?? BRISCOLA_MIN_BID;
      const soloPrior = bid >= 90 ? 0.14 : bid >= 78 ? 0.08 : 0.04;
      logScores.set(cid, Math.log(soloPrior));
    } else {
      logScores.set(cid, 0);
    }
  }

  const allTricks: readonly (readonly BriscolaPlayedCard[])[] =
    state.tableTrick.length > 0
      ? [...state.trickHistory, state.tableTrick]
      : state.trickHistory;

  for (const trick of allTricks) {
    if (trick.length < 2) continue;

    for (let pos = 1; pos < trick.length; pos++) {
      const play = trick[pos];
      const actorId = play.playerId;
      if (actorId === callerId || !logScores.has(actorId)) continue;

      const priorPlays = trick.slice(0, pos);
      const winnerBefore = resolveBriscolaTrickWinner(priorPlays, briscolaSuit);
      const winnerAfter = resolveBriscolaTrickWinner(trick.slice(0, pos + 1), briscolaSuit);
      const ptsBefore = getBriscolaTrickPoints(priorPlays);
      const cardPts = getBriscolaCardPoints(play.card);
      const isTrump = play.card.suit === briscolaSuit;
      const isCarico = isBriscolaCarico(play.card);
      const isLast = pos === BRISCOLA_PLAYER_COUNT - 1;
      const callerAlreadyPlayed = priorPlays.some((p) => p.playerId === callerId);
      const callerWinningBefore = winnerBefore.playerId === callerId;
      const winnerBeforeStrongTrump =
        winnerBefore.card.suit === briscolaSuit &&
        (winnerBefore.card.rank === 1 || winnerBefore.card.rank === 3 || winnerBefore.card.rank === 10);
      const actorWon = winnerAfter.playerId === actorId;

      let delta = 0;

      if (callerWinningBefore) {
        if (!actorWon) {
          // Feeding points onto the caller — HUGE partner signal, especially onto an unbeatable trump Ace/3!
          if (isCarico && !isTrump) {
            delta +=
              isLast || winnerBefore.card.suit === briscolaSuit && winnerBefore.card.rank === 1
                ? 2.65
                : winnerBeforeStrongTrump || pos >= 3
                  ? 2.05
                  : 1.3;
          } else if (cardPts >= 3 && !isTrump) {
            delta += isLast || winnerBeforeStrongTrump ? 0.95 : 0.48;
          } else if (cardPts === 0 && isLast && ptsBefore >= 10) {
            delta += 0.35;
          }
        } else {
          // Beat the caller! Strong defender signal
          if (ptsBefore >= 10 || isTrump) {
            delta -= isLast ? 2.3 : 1.75;
          } else if (ptsBefore >= 4) {
            delta -= 0.95;
          } else {
            delta -= 0.35;
          }
        }
      } else if (callerAlreadyPlayed) {
        if (!actorWon) {
          // Feeding points to a non-caller when caller already lost the trick -> strong defender signal
          if (isCarico && !isTrump) {
            delta -= isLast ? 2.2 : 1.45;
          } else if (cardPts >= 3 && !isTrump) {
            delta -= isLast ? 0.65 : 0.35;
          }
        } else {
          const callerPlay = priorPlays.find((p) => p.playerId === callerId);
          if (callerPlay && isBriscolaCarico(callerPlay.card) && isTrump) {
            delta += 1.5;
          } else if (ptsBefore >= 12 && isTrump && callerPlay && getBriscolaCardPoints(callerPlay.card) >= 3) {
            delta += 0.7;
          }
        }
      } else if (!actorWon && isCarico && !isTrump && winnerBefore.card.suit !== briscolaSuit) {
        if (winnerBefore.card.rank === 1) {
          delta -= 0.35;
        }
      }

      if (delta !== 0) {
        logScores.set(actorId, (logScores.get(actorId) ?? 0) + delta * beliefDamping);
      }
    }
  }

  const partnerProbByPlayerId = zeroMap();
  let soloProb = 0;

  if (candidateIds.length > 0) {
    let maxLog = -Infinity;
    for (const cid of candidateIds) {
      const v = logScores.get(cid) ?? 0;
      if (v > maxLog) maxLog = v;
    }
    let sumExp = 0;
    const weights = new Map<string, number>();
    for (const cid of candidateIds) {
      const w = Math.exp(Math.max(-12, Math.min(12, (logScores.get(cid) ?? 0) - maxLog)));
      weights.set(cid, w);
      sumExp += w;
    }
    for (const cid of candidateIds) {
      const prob = sumExp > 0 ? (weights.get(cid) ?? 0) / sumExp : 1 / candidateIds.length;
      if (cid === callerId) {
        soloProb = prob;
      } else {
        partnerProbByPlayerId[cid] = prob;
      }
    }
  }

  const teammateProbByPlayerId = zeroMap();
  for (const p of players) {
    if (p.id === viewerId) {
      teammateProbByPlayerId[p.id] = 1;
    } else if (selfRole === 'caller') {
      teammateProbByPlayerId[p.id] = partnerProbByPlayerId[p.id] ?? 0;
    } else {
      teammateProbByPlayerId[p.id] =
        p.id === callerId ? 0 : Math.max(0, Math.min(1, 1 - (partnerProbByPlayerId[p.id] ?? 0)));
    }
  }

  return {
    selfRole,
    knownSolo: selfRole === 'caller' ? false : canBeSolo ? null : false,
    partnerProbByPlayerId,
    soloProb,
    teammateProbByPlayerId,
  };
}

export function buildBriscolaPublicKnowledge(
  state: BriscolaMatchState,
  viewerId: string,
  beliefDamping: number = 1.0
): BriscolaPublicKnowledge {
  const viewerIdx = state.players.findIndex((p) => p.id === viewerId);
  const callerIdx = state.players.findIndex((p) => p.id === state.callerId);
  if (viewerIdx === -1 || callerIdx === -1 || !state.briscolaSuit || !state.calledCard || !state.callerId) {
    throw new Error(`Stato pubblico Briscola incompleto per ${viewerId}.`);
  }

  const myHand = [...state.players[viewerIdx].hand];
  const seenIds = new Set<string>();
  for (const c of state.playedInRound) seenIds.add(c.id);
  for (const c of myHand) seenIds.add(c.id);

  const unseenCards: CardInstance[] = [];
  const unseenTrumps: CardInstance[] = [];
  let unseenPoints = 0;
  for (const card of FULL_DECK) {
    if (seenIds.has(card.id)) continue;
    unseenCards.push(card);
    if (card.suit === state.briscolaSuit) unseenTrumps.push(card);
    unseenPoints += getBriscolaCardPoints(card);
  }

  const handCountByPlayerId: Record<string, number> = {};
  for (const p of state.players) {
    handCountByPlayerId[p.id] = p.hand.length;
  }

  const belief = inferBriscolaPartnerProbabilities(state, viewerId, beliefDamping);

  return {
    viewerId,
    viewerIdx,
    callerId: state.callerId,
    callerIdx,
    briscolaSuit: state.briscolaSuit,
    calledCard: state.calledCard,
    auctionBid: state.auctionBid ?? BRISCOLA_MIN_BID,
    myHand,
    seenIds,
    unseenCards,
    unseenTrumps,
    unseenPoints,
    handCountByPlayerId,
    belief,
  };
}

// ============================================================================
// FAST ROLLOUT ENGINE (SHARED BY PIMC PLAY + PIMC AUCTION/CALL)
// ============================================================================

function pickFastRolloutCard(
  hand: readonly CardInstance[],
  trick: readonly BriscolaPlayedCard[],
  actorIdx: number,
  playerIds: readonly string[],
  callerIdx: number,
  partnerIdx: number | null,
  briscolaSuit: EngineSuit,
  partnerRevealed: boolean
): CardInstance {
  if (hand.length === 1) return hand[0];
  const actorId = playerIds[actorIdx];
  const isActorCallerTeam = actorIdx === callerIdx || actorIdx === partnerIdx;

  let lowestLiscio: CardInstance | null = null;
  let lowestLiscioPow = 99;
  let lowestNonTrump: CardInstance | null = null;
  let lowestNonTrumpScore = 999;
  let highestNonTrumpPtsCard: CardInstance | null = null;
  let highestNonTrumpPts = -1;
  let lowestTrump: CardInstance | null = null;
  let lowestTrumpPow = 99;
  let trumpCount = 0;

  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    const pts = getBriscolaCardPoints(c);
    const pow = getBriscolaRankPower(c.rank);
    if (c.suit === briscolaSuit) {
      trumpCount += 1;
      if (pow < lowestTrumpPow) {
        lowestTrumpPow = pow;
        lowestTrump = c;
      }
    } else {
      if (pts === 0 && pow < lowestLiscioPow) {
        lowestLiscioPow = pow;
        lowestLiscio = c;
      }
      const s = pts * 20 + pow;
      if (s < lowestNonTrumpScore) {
        lowestNonTrumpScore = s;
        lowestNonTrump = c;
      }
      if (pts > highestNonTrumpPts) {
        highestNonTrumpPts = pts;
        highestNonTrumpPtsCard = c;
      }
    }
  }

  if (trick.length === 0) {
    // Caller with heavy trump control can lead low trump to drain defender trumps
    if (isActorCallerTeam && trumpCount >= 4 && lowestTrump && getBriscolaCardPoints(lowestTrump) === 0) {
      return lowestTrump;
    }
    if (lowestLiscio) return lowestLiscio;
    if (lowestNonTrump) return lowestNonTrump;
    return lowestTrump ?? hand[0];
  }

  const ptsOnTable = getBriscolaTrickPoints(trick);
  const winnerBefore = resolveBriscolaTrickWinner(trick, briscolaSuit);
  const wbIdx = playerIds.indexOf(winnerBefore.playerId);
  const wbIsCallerTeam = wbIdx === callerIdx || wbIdx === partnerIdx;
  const actorKnowsTeam =
    partnerRevealed || actorIdx === partnerIdx || (actorIdx === callerIdx && partnerIdx === null);
  const knownTeammateWinning = actorKnowsTeam && wbIsCallerTeam === isActorCallerTeam;
  const isLast = trick.length === BRISCOLA_PLAYER_COUNT - 1;

  // Feed highest non-trump carico/figure to a safely winning teammate!
  if (
    knownTeammateWinning &&
    (isLast ||
      (winnerBefore.card.suit === briscolaSuit &&
        (winnerBefore.card.rank === 1 || winnerBefore.card.rank === 3 || trick.length >= 3)))
  ) {
    if (highestNonTrumpPtsCard && highestNonTrumpPts >= 3) {
      return highestNonTrumpPtsCard;
    }
    return lowestLiscio ?? lowestNonTrump ?? lowestTrump ?? hand[0];
  }

  // Try to win trick if valuable enough and NOT already securely won by our teammate
  const wantPointsThreshold = isLast ? 4 : 9;
  if (!knownTeammateWinning && (ptsOnTable >= wantPointsThreshold || (isLast && ptsOnTable >= 2))) {
    let bestWinNonTrump: CardInstance | null = null;
    let bestWinNonTrumpPts = -1;
    let bestWinTrump: CardInstance | null = null;
    let bestWinTrumpPow = 99;
    let safeHighTrump: CardInstance | null = null;
    let safeHighTrumpPow = -1;

    for (let i = 0; i < hand.length; i++) {
      const c = hand[i];
      const winner = resolveBriscolaTrickWinner(
        [...trick, { playerId: actorId, card: c }],
        briscolaSuit
      );
      if (winner.playerId !== actorId) continue;
      if (c.suit === briscolaSuit) {
        const pow = getBriscolaRankPower(c.rank);
        if (pow < bestWinTrumpPow) {
          bestWinTrumpPow = pow;
          bestWinTrump = c;
        }
        if (pow > safeHighTrumpPow) {
          safeHighTrumpPow = pow;
          safeHighTrump = c;
        }
      } else {
        const pts = getBriscolaCardPoints(c);
        if (pts > bestWinNonTrumpPts) {
          bestWinNonTrumpPts = pts;
          bestWinNonTrump = c;
        }
      }
    }

    if (bestWinNonTrump) return bestWinNonTrump;
    // If cutting a massive pot (>= 15 pts) while enemies still act after us, protect with a stronger trump
    if (safeHighTrump && ptsOnTable >= 15 && !isLast && winnerBefore.card.suit !== briscolaSuit) {
      return safeHighTrump;
    }
    if (bestWinTrump && (ptsOnTable >= 10 || (isLast && ptsOnTable >= 4))) {
      return bestWinTrump;
    }
  }

  return lowestLiscio ?? lowestNonTrump ?? lowestTrump ?? hand[0];
}

/**
 * Simulates a full 8-trick Briscola hand from deal given the caller's exact hand and chosen callCardId.
 * Strictly non-clairvoyant: deals all 32 unseen cards randomly to the other 4 players.
 * Returns callerTeamPoints (0..120).
 */
function simulateFullHandFromCall(
  callerHand: readonly CardInstance[],
  calledCard: CardInstance,
  isSolo: boolean,
  rng: () => number
): number {
  const callerIds = new Set(callerHand.map((c) => c.id));
  const pool = FULL_DECK.filter((c) => !callerIds.has(c.id) && (isSolo || c.id !== calledCard.id));

  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const playerIds = ['p0', 'p1', 'p2', 'p3', 'p4'];
  const hands: CardInstance[][] = [[...callerHand], [], [], [], []];
  const partnerIdx = isSolo ? null : 1 + Math.floor(rng() * 4);

  if (partnerIdx !== null) {
    hands[partnerIdx].push(calledCard);
  }
  let cursor = 0;
  for (let i = 1; i < BRISCOLA_PLAYER_COUNT; i++) {
    while (hands[i].length < 8 && cursor < pool.length) {
      hands[i].push(pool[cursor++]);
    }
  }

  const points = [0, 0, 0, 0, 0];
  let turnIdx = 0; // caller leads Trick 1
  let partnerRevealed = false;
  let trick: BriscolaPlayedCard[] = [];

  for (let step = 0; step < 40; step++) {
    const chosen = pickFastRolloutCard(
      hands[turnIdx],
      trick,
      turnIdx,
      playerIds,
      0,
      partnerIdx,
      calledCard.suit,
      partnerRevealed
    );
    const pos = hands[turnIdx].findIndex((c) => c.id === chosen.id);
    if (pos >= 0) hands[turnIdx].splice(pos, 1);
    trick.push({ playerId: playerIds[turnIdx], card: chosen });
    if (chosen.id === calledCard.id) partnerRevealed = true;

    if (trick.length === BRISCOLA_PLAYER_COUNT) {
      const win = resolveBriscolaTrickWinner(trick, calledCard.suit);
      const wIdx = Number(win.playerId.slice(1));
      points[wIdx] += getBriscolaTrickPoints(trick);
      trick = [];
      turnIdx = wIdx;
    } else {
      turnIdx = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, turnIdx);
    }
  }

  return points[0] + (partnerIdx !== null ? points[partnerIdx] : 0);
}

// ============================================================================
// CALIBRATED HAND EVALUATION FOR AUCTION & CALL_CARD (100% NON-CLAIRVOYANT)
// ============================================================================

export interface SuitCallEvaluation {
  suit: EngineSuit;
  callCard: CardInstance;
  isSolo: boolean;
  expectedTeamPoints: number;
  safeMaxBid: number;
}

/**
 * Calibrated fast heuristic hand strength for Briscola a 5:
 * - Average 2v3 random team shares 48 pts; choosing trump + calling best missing card adds ~15-20 pts.
 * - Calibrated so real caller hands average ~64-73 pts and succeed ~58-68% of the time (no wild overbidding!).
 */
function evaluateSuitAndCallHeuristic(
  hand: readonly CardInstance[],
  suit: EngineSuit,
  allowSelfCall: boolean,
  traits: BriscolaPersonalityTraits
): SuitCallEvaluation {
  const trumps = hand.filter((c) => c.suit === suit);
  const nonTrumps = hand.filter((c) => c.suit !== suit);
  const ownSuitRanks = new Set(trumps.map((c) => c.rank));

  const hasAce = ownSuitRanks.has(1);
  const hasThree = ownSuitRanks.has(3);
  const hasKing = ownSuitRanks.has(10);
  const hasCavallo = ownSuitRanks.has(9);
  const hasFante = ownSuitRanks.has(8);

  const trumpCount = trumps.length;

  let voidSuits = 0;
  let singletonLowSuits = 0;
  let sideAces = 0;
  let sideThrees = 0;
  let sideFigures = 0;
  let vulnerableSideThrees = 0;

  for (const s of ALL_SUITS) {
    if (s === suit) continue;
    const cards = nonTrumps.filter((c) => c.suit === s);
    if (cards.length === 0) {
      voidSuits += 1;
      continue;
    }
    const sHasAce = cards.some((c) => c.rank === 1);
    const sHasThree = cards.some((c) => c.rank === 3);
    if (sHasAce) sideAces += 1;
    if (sHasThree) {
      sideThrees += 1;
      if (!sHasAce && cards.length >= 2) vulnerableSideThrees += 1;
    }
    for (const c of cards) {
      if (c.rank >= 8) sideFigures += 1;
    }
    if (cards.length === 1 && getBriscolaCardPoints(cards[0]) === 0) {
      singletonLowSuits += 1;
    }
  }

  const missingRanks = CALL_RANK_PRIORITY.filter((r) => !ownSuitRanks.has(r));
  let bestPartnerRank: EngineRank = missingRanks[0] ?? 2;

  if (hasAce && hasThree && hasKing && trumpCount >= 4 && missingRanks.length >= 2) {
    if (traits.sneakyCallBias >= 0.4 && missingRanks.includes(2)) {
      bestPartnerRank = 2;
    }
  }

  const calledCardBonus =
    bestPartnerRank === 1
      ? 11.5
      : bestPartnerRank === 3
        ? 9.2
        : bestPartnerRank === 10
          ? 4.6
          : bestPartnerRank === 9
            ? 3.4
            : bestPartnerRank === 8
              ? 2.4
              : 1.0;

  // Empirically anchored formula around 48 base team pts:
  const trumpHonors =
    (hasAce ? 7.8 : 0) +
    (hasThree ? 6.0 : 0) +
    (hasKing ? 2.4 : 0) +
    (hasCavallo ? 1.5 : 0) +
    (hasFante ? 0.9 : 0) +
    (hasAce && hasThree ? 3.0 : 0);

  const trumpLenBonus = (trumpCount - 2) * 5.2;
  const cutBonus = Math.min(trumpCount, voidSuits * 1.15 + singletonLowSuits * 0.5) * 3.4;
  const sideBonus =
    sideAces * 4.4 + sideThrees * 2.5 + sideFigures * 0.85 - vulnerableSideThrees * 1.5;

  const expectedTeamPoints =
    45.5 + trumpLenBonus + trumpHonors + cutBonus + sideBonus + calledCardBonus;

  const callCard: CardInstance = {
    id: `${suit}-${bestPartnerRank}`,
    suit,
    rank: bestPartnerRank,
  };

  let bestEval: SuitCallEvaluation = {
    suit,
    callCard,
    isSolo: false,
    expectedTeamPoints,
    // Conservative margin below mean so auction calls succeed reliably (>58%)
    safeMaxBid: Math.floor(expectedTeamPoints - 6.0),
  };

  // Solo 1 vs 4 evaluation when allowSelfCall is enabled and hand has monstrous trump dominance
  if (allowSelfCall && trumpCount >= 5 && hasAce && hasThree) {
    const expectedSolo =
      26 +
      trumpCount * 8.2 +
      (hasKing ? 5.5 : 0) +
      (hasCavallo ? 3.2 : 0) +
      sideAces * 6.5 +
      sideThrees * 3.0 +
      voidSuits * 5.5;
    const soloSafeMaxBid = Math.floor(expectedSolo - 11.0);
    const lowestOwnTrump = [...trumps].sort(
      (a, b) => getBriscolaRankPower(a.rank) - getBriscolaRankPower(b.rank)
    )[0];
    if (
      lowestOwnTrump &&
      soloSafeMaxBid >= BRISCOLA_MIN_BID + 6 &&
      soloSafeMaxBid > bestEval.safeMaxBid + 3
    ) {
      bestEval = {
        suit,
        callCard: lowestOwnTrump,
        isSolo: true,
        expectedTeamPoints: expectedSolo,
        safeMaxBid: soloSafeMaxBid,
      };
    }
  }

  return bestEval;
}

export function rankSuitEvaluations(
  hand: readonly CardInstance[],
  allowSelfCall: boolean,
  traits: BriscolaPersonalityTraits
): SuitCallEvaluation[] {
  return ALL_SUITS.map((suit) =>
    evaluateSuitAndCallHeuristic(hand, suit, allowSelfCall, traits)
  ).sort((a, b) => b.expectedTeamPoints - a.expectedTeamPoints);
}

/**
 * Monte Carlo EV auction evaluator for `difficile` / `maestro`:
 * Simulates `rollouts` real 8-trick hands for our top suit candidates and finds the true
 * win-probability-calibrated maximum bid (`P(teamPoints >= bid) >= targetWinProb`).
 */
function evaluateMonteCarloAuctionCeiling(params: {
  hand: readonly CardInstance[];
  allowSelfCall: boolean;
  traits: BriscolaPersonalityTraits;
  rollouts: number;
  targetWinProb: number;
  rng: () => number;
}): { bestEval: SuitCallEvaluation; mcSafeMaxBid: number } {
  const { hand, allowSelfCall, traits, rollouts, targetWinProb, rng } = params;
  const ranked = rankSuitEvaluations(hand, allowSelfCall, traits);
  const topCandidates = ranked.slice(0, 2);

  let bestEval = topCandidates[0];
  let bestSafeBid = BRISCOLA_MIN_BID - 10;

  for (const cand of topCandidates) {
    const samples: number[] = [];
    for (let i = 0; i < rollouts; i++) {
      samples.push(simulateFullHandFromCall(hand, cand.callCard, cand.isSolo, rng));
    }
    samples.sort((a, b) => a - b);
    // Quantile index where fraction >= targetWinProb succeeds
    // e.g. targetWinProb = 0.62 -> 38th percentile of samples
    const failFrac = Math.max(0.05, Math.min(0.6, 1 - targetWinProb));
    const qIdx = Math.min(samples.length - 1, Math.max(0, Math.floor(samples.length * failFrac)));
    const qBid = samples[qIdx];
    // Blend 70% empirical Monte Carlo quantile + 30% calibrated heuristic to eliminate sample jitter
    const blendedSafe = Math.round(qBid * 0.72 + cand.safeMaxBid * 0.28);
    if (blendedSafe > bestSafeBid) {
      bestSafeBid = blendedSafe;
      bestEval = cand;
    }
  }

  return { bestEval, mcSafeMaxBid: bestSafeBid };
}

/**
 * Decides the bot's AUCTION action (bid 61..120 or pass).
 * Strictly non-clairvoyant: inspects only `actor.hand`, public scores, and `state.auction`.
 */
export function chooseBriscolaBotAuctionAction(
  state: BriscolaMatchState,
  playerId: string,
  difficultyOverride?: BotDifficulty,
  rng: () => number = Math.random
): { type: 'bid'; amount: number } | { type: 'pass' } {
  const actor = state.players.find((p) => p.id === playerId);
  const bounds = getBriscolaAuctionBidBounds(state.auction);
  const canPass = canPassBriscolaAuction(state, playerId);

  if (!actor || !bounds) {
    return canPass ? { type: 'pass' } : { type: 'bid', amount: BRISCOLA_MIN_BID };
  }

  const difficulty = difficultyOverride ?? state.rules.botDifficulty;
  if (difficulty === 'maestro') {
    return chooseBriscolaMaestroAuctionAction(state, playerId, rng);
  }
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const ranked = rankSuitEvaluations(actor.hand, state.rules.allowSelfCall, traits);
  const bestHeuristic = ranked[0];

  // Scoreboard awareness
  const target = state.rules.targetScore;
  const maxOtherScore = Math.max(
    ...state.players.filter((p) => p.id !== playerId).map((p) => p.score)
  );
  const leaderBidThreat =
    state.auction.highestBidderId !== null &&
    state.players.find((p) => p.id === state.auction.highestBidderId)?.score === maxOtherScore &&
    maxOtherScore >= target - 2;

  let scoreboardShift = 0;
  if (actor.score >= target - 2 && actor.score < target) {
    scoreboardShift += 2.0 * traits.scoreboardAdaptWeight;
  } else if (actor.score >= target - 1) {
    scoreboardShift -= 1.2 * traits.scoreboardAdaptWeight;
  }
  if (leaderBidThreat) {
    scoreboardShift += 1.8 * traits.leaderTargetWeight;
  }
  if (actor.score <= -2) {
    scoreboardShift += 1.2;
  }

  let maxBid: number;
  if (difficulty === 'principiante') {
    // Beginner: noisy hand valuation with mild overbidding, no suicidal 90+ bids on average hands
    const biasOverbid = 12.0;
    const noise = (rng() - 0.5) * 34;
    maxBid = Math.round(
      bestHeuristic.safeMaxBid + biasOverbid + traits.auctionBidBias * 0.6 + noise
    );
  } else if (difficulty === 'intermedio') {
    // Intermedio: decent heuristic with moderate overbid/noise
    const noise = (rng() - 0.5) * 26;
    maxBid = Math.round(
      bestHeuristic.safeMaxBid + 11.2 + traits.auctionBidBias + scoreboardShift * 0.45 + noise
    );
  } else {
    // Difficile: skip MC if hand is clearly too weak for bounds.minBid (fast early pass!)
    if (canPass && bestHeuristic.safeMaxBid + 10 < bounds.minBid) {
      return { type: 'pass' };
    }
    const rollouts = 6;
    // Require ~58% real win probability (since defending also earns +1 when opponents overbid!)
    const targetWinProb = canPass ? 0.6 : 0.55;
    const { mcSafeMaxBid } = evaluateMonteCarloAuctionCeiling({
      hand: actor.hand,
      allowSelfCall: state.rules.allowSelfCall,
      traits,
      rollouts,
      targetWinProb,
      rng,
    });
    const advNoise = (rng() - 0.5) * 12;
    const microNoise =
      traits.closeCallVariance > 0 ? (rng() - 0.5) * 3 * traits.closeCallVariance : 0;
    maxBid = Math.round(mcSafeMaxBid + 1.8 + traits.auctionBidBias + scoreboardShift + advNoise + microNoise);
  }

  const hardCap =
    difficulty === 'principiante'
      ? bestHeuristic.expectedTeamPoints >= 100
        ? 98
        : 92
      : bestHeuristic.expectedTeamPoints >= 104
        ? BRISCOLA_MAX_BID
        : 102;
  maxBid = Math.max(BRISCOLA_MIN_BID - 12, Math.min(hardCap, maxBid));

  if (!canPass) {
    if (maxBid <= BRISCOLA_MIN_BID + 3) {
      return { type: 'bid', amount: BRISCOLA_MIN_BID };
    }
    const openJump =
      rng() < traits.jumpRaiseTendency && maxBid >= 70
        ? Math.min(3, Math.floor((maxBid - BRISCOLA_MIN_BID) / 4))
        : 0;
    return {
      type: 'bid',
      amount: Math.min(bounds.maxBid, BRISCOLA_MIN_BID + openJump),
    };
  }

  if (bounds.minBid > maxBid) {
    return { type: 'pass' };
  }

  const headroom = maxBid - bounds.minBid;
  let raiseBy = 0;
  if (headroom >= 6 && rng() < traits.jumpRaiseTendency) {
    raiseBy = headroom >= 12 && rng() < 0.35 ? 3 : 2;
  } else if (difficulty === 'principiante' && headroom >= 3 && rng() < 0.4) {
    raiseBy = Math.min(headroom, 1 + Math.floor(rng() * 3));
  }

  return {
    type: 'bid',
    amount: Math.min(bounds.maxBid, bounds.minBid + raiseBy),
  };
}

/**
 * Decides which card the auction winner calls in `CALL_CARD`.
 * Strictly non-clairvoyant: inspects only `caller.hand`, `state.auctionBid`, and `rules.allowSelfCall`.
 */
export function chooseBriscolaBotCalledCard(
  state: BriscolaMatchState,
  playerId: string,
  difficultyOverride?: BotDifficulty,
  rng: () => number = Math.random
): string {
  const actor = state.players.find((p) => p.id === playerId);
  const callable = getCallableBriscolaCards(state, playerId);
  if (!actor || callable.length === 0) {
    throw new Error(`Nessuna carta chiamabile per ${playerId}.`);
  }

  const difficulty = difficultyOverride ?? state.rules.botDifficulty;
  if (difficulty === 'maestro') {
    return chooseBriscolaMaestroCalledCard(state, playerId, rng);
  }
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const callableSet = new Set(callable.map((c) => c.id));

  const ranked = rankSuitEvaluations(actor.hand, state.rules.allowSelfCall, traits);

  if (difficulty === 'principiante') {
    const ownIds = new Set(actor.hand.map((c) => c.id));
    const partnerCallable = callable.filter((c) => !ownIds.has(c.id));
    const pool = partnerCallable.length > 0 ? partnerCallable : callable;
    const suitRoll = rng();
    const chosenSuit =
      ranked.length >= 3 && suitRoll >= 0.8
        ? ranked[2].suit
        : ranked.length >= 2 && suitRoll >= 0.45
          ? ranked[1].suit
          : ranked[0].suit;
    const suitMissing = CALL_RANK_PRIORITY.map((r) => `${chosenSuit}-${r}`).filter((id) =>
      pool.some((c) => c.id === id)
    );
    if (suitMissing.length > 0) {
      const topSlice = suitMissing.slice(0, Math.min(4, suitMissing.length));
      return topSlice[Math.floor(rng() * topSlice.length)];
    }
    return pool[0].id;
  }

  if (difficulty === 'intermedio' && rng() < 0.45) {
    const secondEval = ranked[1];
    if (secondEval && callableSet.has(secondEval.callCard.id)) {
      return secondEval.callCard.id;
    }
  }

  // Difficile: verify top 2-3 candidate calls by real Monte Carlo win probability against auctionBid!
  if (difficulty === 'difficile') {
    const bid = state.auctionBid ?? BRISCOLA_MIN_BID;
    const candidates: SuitCallEvaluation[] = [];
    for (const ev of ranked.slice(0, 2)) {
      if (callableSet.has(ev.callCard.id)) {
        candidates.push(ev);
      }
    }
    // Also consider calling the 2nd strongest missing card in our best suit (if different)
    const topSuit = ranked[0].suit;
    const ownSuitRanks = new Set(actor.hand.filter((c) => c.suit === topSuit).map((c) => c.rank));
    const missingInTop = CALL_RANK_PRIORITY.filter((r) => !ownSuitRanks.has(r));
    if (missingInTop.length >= 2) {
      const altId = `${topSuit}-${missingInTop[1]}`;
      if (callableSet.has(altId) && !candidates.some((c) => c.callCard.id === altId)) {
        candidates.push({
          ...ranked[0],
          callCard: { id: altId, suit: topSuit, rank: missingInTop[1] },
          isSolo: false,
        });
      }
    }

    if (candidates.length >= 2) {
      const rollouts = 6;
      let bestId = candidates[0].callCard.id;
      let bestScore = -Infinity;
      for (const cand of candidates) {
        let wins = 0;
        let marginSum = 0;
        for (let i = 0; i < rollouts; i++) {
          const pts = simulateFullHandFromCall(actor.hand, cand.callCard, cand.isSolo, rng);
          if (pts >= bid) wins += 1;
          marginSum += pts - bid;
        }
        const winRate = wins / rollouts;
        const avgMargin = marginSum / rollouts;
        // Solo earns ±4 vs ±2, so require higher winRate (~60%+) to prefer solo over partner
        const evVal = cand.isSolo
          ? (4 * winRate - 2) * 1.4 + avgMargin * 0.015
          : (2 * winRate - 1) * 2.0 + avgMargin * 0.015;
        if (evVal > bestScore) {
          bestScore = evVal;
          bestId = cand.callCard.id;
        }
      }
      return bestId;
    }
  }

  const bestEval = ranked[0];
  if (callableSet.has(bestEval.callCard.id)) {
    return bestEval.callCard.id;
  }

  for (const rank of CALL_RANK_PRIORITY) {
    const id = `${bestEval.suit}-${rank}`;
    if (callableSet.has(id)) return id;
  }
  return callable[callable.length - 1].id;
}

// ============================================================================
// TACTICAL PARTNER / SOLO REVEAL DECISION ("Rivelati" / "Sono da solo!")
// ============================================================================

/**
 * Decides whether a bot (secret partner OR solo caller) should press "Rivelati" during PLAYING.
 * Strictly non-clairvoyant: inspects only own hand and public table state.
 */
export function shouldBriscolaBotRevealPartner(
  state: BriscolaMatchState,
  playerId: string,
  difficultyOverride?: BotDifficulty,
  rng: () => number = Math.random
): boolean {
  if (!canRevealBriscolaPartner(state, playerId)) {
    return false;
  }
  const actor = state.players.find((p) => p.id === playerId);
  if (!actor || !state.briscolaSuit || !state.calledCard || !state.callerId) {
    return false;
  }
  if (!actor.hand.some((c) => c.id === state.calledCard!.id)) {
    return false;
  }

  const difficulty = difficultyOverride ?? state.rules.botDifficulty;
  if (difficulty === 'maestro') {
    return shouldBriscolaMaestroRevealPartner(state, playerId, rng);
  }
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);
  const isSoloCaller = state.callerId === playerId;

  if (isSoloCaller) {
    const bid = state.auctionBid ?? BRISCOLA_MIN_BID;
    if (state.trickIndex < BRISCOLA_TRICKS_PER_HAND - 1 && actor.handPoints >= bid) {
      return difficulty !== 'principiante' || rng() < 0.5;
    }
    if (
      traits.cutAggressionBias >= 0.35 &&
      state.trickIndex >= 4 &&
      state.trickIndex < BRISCOLA_TRICKS_PER_HAND - 1 &&
      actor.handPoints >= bid - 10
    ) {
      return rng() < 0.45;
    }
    return false;
  }

  if (state.trickIndex <= 1) {
    return difficulty === 'principiante' && rng() < 0.08;
  }
  if (state.trickIndex >= BRISCOLA_TRICKS_PER_HAND - 1) {
    return false;
  }

  if (difficulty === 'principiante') {
    return state.trickIndex >= 4 && rng() < 0.22;
  }

  // Trigger A: We are winning this trick and caller hasn't played yet -> reveal so caller feeds us!
  if (state.tableTrick.length > 0) {
    const callerPlayed = state.tableTrick.some((t) => t.playerId === state.callerId);
    const currentWinner = resolveBriscolaTrickWinner(state.tableTrick, state.briscolaSuit);
    if (!callerPlayed && currentWinner.playerId === playerId) {
      const trickPts = getBriscolaTrickPoints(state.tableTrick);
      if (trickPts >= 4 || currentWinner.card.suit === state.briscolaSuit) {
        const revealProb = Math.max(0.25, Math.min(0.95, 0.75 + traits.earlyRevealBias * 0.4));
        return rng() < revealProb;
      }
    }
  }

  // Trigger B: Mid-hand coordination when caller is about to act and bid isn't clinched yet
  if (state.trickIndex >= 3 && state.trickIndex <= 5) {
    const caller = state.players.find((p) => p.id === state.callerId);
    const knownTeamPts = actor.handPoints + (caller?.handPoints ?? 0);
    const bid = state.auctionBid ?? BRISCOLA_MIN_BID;
    if (knownTeamPts >= bid) {
      return false;
    }
    const myTrumps = actor.hand.filter((c) => c.suit === state.briscolaSuit).length;
    const isCallerTurn = state.players[state.turnIndex]?.id === state.callerId;
    if (isCallerTurn && myTrumps >= 2) {
      const prob = Math.max(0.08, Math.min(0.8, 0.35 + traits.earlyRevealBias * 0.55));
      return rng() < prob;
    }
  }

  return false;
}

// ============================================================================
// HEURISTIC CARD EVALUATION (FAST, NON-CLAIRVOYANT)
// ============================================================================

function countUnseenStrongerInSuit(
  unseenCards: readonly CardInstance[],
  suit: EngineSuit,
  power: number
): number {
  let count = 0;
  for (const c of unseenCards) {
    if (c.suit === suit && getBriscolaRankPower(c.rank) > power) {
      count += 1;
    }
  }
  return count;
}

export function scoreBriscolaCardHeuristic(params: {
  state: BriscolaMatchState;
  knowledge: BriscolaPublicKnowledge;
  card: CardInstance;
  traits: BriscolaPersonalityTraits;
}): number {
  const { state, knowledge, card, traits } = params;
  const {
    viewerId,
    viewerIdx,
    callerId,
    briscolaSuit,
    calledCard,
    myHand,
    unseenCards,
    unseenTrumps,
    belief,
  } = knowledge;

  const trick = state.tableTrick;
  const cardPts = getBriscolaCardPoints(card);
  const cardPower = getBriscolaRankPower(card.rank);
  const isTrump = card.suit === briscolaSuit;
  const isCarico = isBriscolaCarico(card);
  const isCalledCard = card.id === calledCard.id;
  const myTrumpsCount = myHand.filter((c) => c.suit === briscolaSuit).length;
  const isCallerTeam = belief.selfRole !== 'defender';

  const remainingAfter = BRISCOLA_PLAYER_COUNT - 1 - trick.length;
  let enemyProbAfter = 0;
  let teammateProbAfter = 0;
  let callerActsAfter = false;
  let cursor = viewerIdx;
  for (let step = 0; step < remainingAfter; step++) {
    cursor = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, cursor);
    const pid = state.players[cursor].id;
    const tmProb = belief.teammateProbByPlayerId[pid] ?? 0;
    teammateProbAfter += tmProb;
    enemyProbAfter += 1 - tmProb;
    if (pid === callerId) callerActsAfter = true;
  }

  let score = 0;

  // --- CASE 1: LEADING THE TRICK ---
  if (trick.length === 0) {
    const suitCardsInHand = myHand.filter((c) => c.suit === card.suit);
    const unseenSameSuit = unseenCards.filter((c) => c.suit === card.suit);
    const unseenStronger = countUnseenStrongerInSuit(unseenCards, card.suit, cardPower);

    if (isTrump) {
      if (isCallerTeam) {
        if (myTrumpsCount >= 3 && unseenTrumps.length >= 2) {
          score += 5.5 - cardPts * 0.45 - cardPower * 0.35;
          if (card.rank === 1 && state.trickIndex <= 3 && !state.partnerRevealed) {
            score -= 4.5;
          }
        } else {
          score -= 8.0 + cardPts * 0.55 + cardPower * 0.45;
        }
      } else {
        score -= 11.0 + cardPts * 0.5 + cardPower * 0.5;
        if (unseenTrumps.length === 0) {
          score += 14.0 + cardPts * 0.4;
        }
      }
    } else {
      if (cardPts === 0) {
        score += 7.5 - cardPower * 0.25;
        if (suitCardsInHand.length === 1 && myTrumpsCount >= 1) {
          score += 2.4 + traits.cutAggressionBias * 1.6;
        }
        const unseenSuitPts = unseenSameSuit.reduce((a, c) => a + getBriscolaCardPoints(c), 0);
        if (unseenSuitPts >= 10) {
          score += 1.2;
        }
      } else if (isCarico) {
        const danger = unseenTrumps.length > 0 ? 1.0 : 0.0;
        const suitBeatDanger = unseenStronger > 0 ? 1.0 : 0.0;
        score -= cardPts * (0.95 * danger + 0.55 * suitBeatDanger);
        if (unseenTrumps.length === 0 && unseenStronger === 0) {
          score += cardPts * 1.45;
        } else if (
          !isCallerTeam &&
          callerActsAfter &&
          state.trickIndex >= 4 &&
          unseenTrumps.length <= 1 &&
          unseenStronger === 0
        ) {
          score += 3.5;
        }
      } else {
        score += 2.0 - cardPts * 0.85;
        if (unseenTrumps.length === 0 && unseenStronger === 0) {
          score += cardPts * 1.1;
        }
      }
    }

    if (isCalledCard && !state.partnerRevealed && state.trickIndex <= 3 && isCallerTeam) {
      score -= 3.5 - traits.earlyRevealBias * 2.5;
    }

    return score;
  }

  // --- CASE 2: FOLLOWING / PLAYING AFTER LEAD ---
  const leadSuit = trick[0].card.suit;
  const ptsOnTable = getBriscolaTrickPoints(trick);
  const winnerBefore = resolveBriscolaTrickWinner(trick, briscolaSuit);
  const winnerAfter = resolveBriscolaTrickWinner([...trick, { playerId: viewerId, card }], briscolaSuit);
  const iTakeLead = winnerAfter.playerId === viewerId;
  const probWinnerBeforeTeammate = belief.teammateProbByPlayerId[winnerBefore.playerId] ?? 0;

  const winnerBeforeIsTrump = winnerBefore.card.suit === briscolaSuit;
  const winnerBeforePower = getBriscolaRankPower(winnerBefore.card.rank);
  const unseenTrumpsHigher = winnerBeforeIsTrump
    ? countUnseenStrongerInSuit(unseenCards, briscolaSuit, winnerBeforePower)
    : unseenTrumps.length;
  const unseenLeadHigher = winnerBeforeIsTrump
    ? 0
    : countUnseenStrongerInSuit(unseenCards, leadSuit, winnerBeforePower);

  const enemyThreatToBefore =
    remainingAfter === 0
      ? 0
      : Math.min(
          0.95,
          enemyProbAfter * (0.14 * unseenTrumpsHigher + 0.08 * unseenLeadHigher)
        );
  const probTeammateHoldsIfIDuck = probWinnerBeforeTeammate * (1 - enemyThreatToBefore);

  if (iTakeLead) {
    const myUnseenTrumpsHigher = isTrump
      ? countUnseenStrongerInSuit(unseenCards, briscolaSuit, cardPower)
      : unseenTrumps.length;
    const myUnseenLeadHigher = isTrump
      ? 0
      : countUnseenStrongerInSuit(unseenCards, leadSuit, cardPower);

    const enemyBeatMyProb =
      remainingAfter === 0
        ? 0
        : Math.min(
            0.95,
            enemyProbAfter * (0.17 * myUnseenTrumpsHigher + 0.1 * myUnseenLeadHigher)
          );
    const myHoldProb = 1 - enemyBeatMyProb;
    const totalTrickPts = ptsOnTable + cardPts;

    const expectedMyOutcome = totalTrickPts * (2 * myHoldProb - 1);
    const expectedDuckOutcome = ptsOnTable * (2 * probTeammateHoldsIfIDuck - 1);
    score += (expectedMyOutcome - expectedDuckOutcome) * 1.15;

    if (remainingAfter > 0 && teammateProbAfter > 0.35 && myHoldProb > 0.72) {
      score += teammateProbAfter * (isTrump ? 4.2 : 2.6);
    }

    if (isTrump) {
      score -= 4.8 + cardPower * 0.85 + cardPts * 0.55;
      if (ptsOnTable >= 4 && probWinnerBeforeTeammate < 0.45) {
        score += traits.cutAggressionBias * 3.5;
      }
      if (probTeammateHoldsIfIDuck > 0.75) {
        score -= 10.5 + cardPts * 0.5;
      }
    } else {
      if (myHoldProb > 0.78) {
        score += 3.2 + cardPts * 0.35;
      }
      if (probTeammateHoldsIfIDuck > 0.8 && remainingAfter > 0) {
        score -= 3.5;
      }
    }

    if (probWinnerBeforeTeammate < 0.25 && ptsOnTable >= 10) {
      const winnerPlayer = state.players.find((p) => p.id === winnerBefore.playerId);
      const maxScore = Math.max(...state.players.map((p) => p.score));
      if (winnerPlayer && winnerPlayer.score === maxScore && maxScore > 0) {
        score += 1.6 * traits.leaderTargetWeight;
      }
    }
  } else {
    if (probTeammateHoldsIfIDuck > 0.55) {
      const feedConfidence = (probTeammateHoldsIfIDuck - 0.5) * 2;
      if (!isTrump) {
        score += cardPts * (1.35 * feedConfidence) - cardPower * 0.1;
        if (card.rank === 3) score += 2.2 * feedConfidence;
      } else {
        score -= 7.5 + cardPower * 0.6;
        if (cardPts >= 10 && remainingAfter === 0 && feedConfidence > 0.85) {
          score += cardPts * 0.9;
        }
      }
    } else {
      // Enemy (or uncertain) is winning -> SHED LEAST VALUABLE CARD
      score -= cardPts * 1.55;
      if (isTrump) {
        score -= 8.5 + cardPower * 0.75;
      } else {
        score += 3.2 - cardPower * 0.22;
        const suitLen = myHand.filter((c) => c.suit === card.suit).length;
        if (suitLen === 1 && myTrumpsCount >= 1) {
          score += 1.1;
        }
      }
    }
  }

  if (isCalledCard && !state.partnerRevealed && state.trickIndex <= 3) {
    if (!iTakeLead && ptsOnTable < 10) {
      score -= 5.0 - traits.earlyRevealBias * 2.5;
    } else if (iTakeLead && ptsOnTable < 4) {
      score -= 3.5 - traits.earlyRevealBias * 2.0;
    }
  }

  return score;
}

// ============================================================================
// GUIDED PIMC DETERMINIZATION + ROLLOUT ENGINE (`difficile` / `maestro`)
// ============================================================================

interface DeterminizedWorld {
  hands: CardInstance[][];
  partnerIdx: number | null;
}

function sampleConsistentBriscolaWorld(
  state: BriscolaMatchState,
  knowledge: BriscolaPublicKnowledge,
  rng: () => number
): DeterminizedWorld {
  const { viewerIdx, callerIdx, calledCard, unseenCards, belief } = knowledge;
  const hands: CardInstance[][] = state.players.map((p, idx) =>
    idx === viewerIdx ? [...p.hand] : []
  );

  let partnerIdx: number | null = null;
  let calledCardAssignedToIdx: number | null = null;

  if (state.partnerRevealed) {
    const knownPartnerId = state.isSoloCall ? null : state.partnerId;
    partnerIdx = knownPartnerId ? state.players.findIndex((p) => p.id === knownPartnerId) : null;
  } else if (belief.selfRole === 'partner') {
    partnerIdx = viewerIdx;
  } else if (belief.knownSolo === true) {
    partnerIdx = null;
  } else {
    const r = rng();
    let acc = belief.soloProb;
    if (r < acc) {
      partnerIdx = null;
      calledCardAssignedToIdx = callerIdx;
    } else {
      let pickedIdx: number | null = null;
      for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
        const pid = state.players[i].id;
        const prob = belief.partnerProbByPlayerId[pid] ?? 0;
        if (prob <= 0) continue;
        acc += prob;
        if (r <= acc || pickedIdx === null) {
          pickedIdx = i;
          if (r <= acc) break;
        }
      }
      partnerIdx = pickedIdx;
      calledCardAssignedToIdx = pickedIdx;
    }
  }

  const pool = unseenCards.filter(
    (c) => !(calledCardAssignedToIdx !== null && c.id === calledCard.id)
  );
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  if (calledCardAssignedToIdx !== null && calledCardAssignedToIdx !== viewerIdx) {
    const need = state.players[calledCardAssignedToIdx].hand.length;
    if (need > 0 && unseenCards.some((c) => c.id === calledCard.id)) {
      hands[calledCardAssignedToIdx].push(calledCard);
    }
  }

  let cursor = 0;
  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    if (i === viewerIdx) continue;
    const need = state.players[i].hand.length - hands[i].length;
    for (let k = 0; k < need && cursor < pool.length; k++) {
      hands[i].push(pool[cursor++]);
    }
  }

  return { hands, partnerIdx };
}

function simulateWorldFromMove(params: {
  state: BriscolaMatchState;
  world: DeterminizedWorld;
  viewerIdx: number;
  callerIdx: number;
  briscolaSuit: EngineSuit;
  calledCardId: string;
  auctionBid: number;
  firstCard: CardInstance;
}): number {
  const {
    state,
    world,
    viewerIdx,
    callerIdx,
    briscolaSuit,
    calledCardId,
    auctionBid,
    firstCard,
  } = params;

  const playerIds = state.players.map((p) => p.id);
  const hands = world.hands.map((h) => [...h]);
  const points = state.players.map((p) => p.handPoints);
  let partnerRevealed = state.partnerRevealed;
  let trick: BriscolaPlayedCard[] = [...state.tableTrick];
  let turnIdx = viewerIdx;

  const firstPos = hands[viewerIdx].findIndex((c) => c.id === firstCard.id);
  if (firstPos >= 0) hands[viewerIdx].splice(firstPos, 1);
  trick.push({ playerId: playerIds[viewerIdx], card: firstCard });
  if (firstCard.id === calledCardId) partnerRevealed = true;

  if (trick.length === BRISCOLA_PLAYER_COUNT) {
    const win = resolveBriscolaTrickWinner(trick, briscolaSuit);
    const wIdx = playerIds.indexOf(win.playerId);
    points[wIdx] += getBriscolaTrickPoints(trick);
    trick = [];
    turnIdx = wIdx;
  } else {
    turnIdx = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, turnIdx);
  }

  let guard = 0;
  while (hands[turnIdx].length > 0 && guard < 45) {
    guard++;
    const chosen = pickFastRolloutCard(
      hands[turnIdx],
      trick,
      turnIdx,
      playerIds,
      callerIdx,
      world.partnerIdx,
      briscolaSuit,
      partnerRevealed
    );
    const idxInHand = hands[turnIdx].findIndex((c) => c.id === chosen.id);
    if (idxInHand >= 0) hands[turnIdx].splice(idxInHand, 1);
    trick.push({ playerId: playerIds[turnIdx], card: chosen });
    if (chosen.id === calledCardId) partnerRevealed = true;

    if (trick.length === BRISCOLA_PLAYER_COUNT) {
      const win = resolveBriscolaTrickWinner(trick, briscolaSuit);
      const wIdx = playerIds.indexOf(win.playerId);
      points[wIdx] += getBriscolaTrickPoints(trick);
      trick = [];
      turnIdx = wIdx;
    } else {
      turnIdx = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, turnIdx);
    }
  }

  const callerTeamPts =
    points[callerIdx] + (world.partnerIdx !== null ? points[world.partnerIdx] : 0);
  const callerWon = callerTeamPts >= auctionBid;
  const viewerIsCallerTeam = viewerIdx === callerIdx || viewerIdx === world.partnerIdx;
  const viewerTeamWon = viewerIsCallerTeam ? callerWon : !callerWon;

  const rawMargin = viewerIsCallerTeam
    ? callerTeamPts - auctionBid
    : auctionBid - 1 - callerTeamPts;
  return (viewerTeamWon ? 1.0 : 0.0) + Math.max(-0.28, Math.min(0.28, rawMargin / 110));
}

// ============================================================================
// MAIN CARD PLAY ENTRYPOINT (3 TIERS + MAESTRO PLACEHOLDER)
// ============================================================================

function evaluateLowTierSafeContext(
  state: BriscolaMatchState,
  knowledge: BriscolaPublicKnowledge,
  hand: readonly CardInstance[]
): {
  candidates: readonly CardInstance[];
  isLast: boolean;
  ptsOnTable: number;
  probWinnerTeammate: number;
  winnerIsSafeTeammate: boolean;
} {
  const { viewerId, briscolaSuit, belief, unseenTrumps } = knowledge;
  const trick = state.tableTrick;
  const isLast = trick.length === BRISCOLA_PLAYER_COUNT - 1;
  const ptsOnTable = trick.length > 0 ? getBriscolaTrickPoints(trick) : 0;

  if (hand.length <= 1) {
    return {
      candidates: hand,
      isLast,
      ptsOnTable,
      probWinnerTeammate: trick.length > 0
        ? belief.teammateProbByPlayerId[resolveBriscolaTrickWinner(trick, briscolaSuit).playerId] ?? 0
        : 0,
      winnerIsSafeTeammate: false,
    };
  }

  // When leading: avoid leading a bare off-suit carico while trumps are still unseen
  if (trick.length === 0) {
    let candidates: readonly CardInstance[] = hand;
    if (unseenTrumps.length > 0) {
      const safeLeads = hand.filter(
        (card) => !(card.suit !== briscolaSuit && isBriscolaCarico(card))
      );
      if (safeLeads.length > 0) candidates = safeLeads;
    }
    return {
      candidates,
      isLast: false,
      ptsOnTable: 0,
      probWinnerTeammate: 0,
      winnerIsSafeTeammate: false,
    };
  }

  const winnerBefore = resolveBriscolaTrickWinner(trick, briscolaSuit);
  const probWinnerTeammate = belief.teammateProbByPlayerId[winnerBefore.playerId] ?? 0;
  const winnerIsSafeTeammate =
    probWinnerTeammate >= 0.75 &&
    (isLast ||
      (winnerBefore.card.suit === briscolaSuit &&
        (winnerBefore.card.rank === 1 || winnerBefore.card.rank === 3)));

  // If teammate is safely winning: never overcut own teammate with a trump!
  if (winnerIsSafeTeammate) {
    const nonOvercuts = hand.filter((card) => {
      if (card.suit !== briscolaSuit) return true;
      const winnerAfter = resolveBriscolaTrickWinner(
        [...trick, { playerId: viewerId, card }],
        briscolaSuit
      );
      return winnerAfter.playerId !== viewerId;
    });
    return {
      candidates: nonOvercuts.length > 0 ? nonOvercuts : hand,
      isLast,
      ptsOnTable,
      probWinnerTeammate,
      winnerIsSafeTeammate,
    };
  }

  // When following an enemy or uncertain trick: never throw a losing carico!
  const safeCards = hand.filter((card) => {
    if (!isBriscolaCarico(card)) return true;
    const winnerAfter = resolveBriscolaTrickWinner(
      [...trick, { playerId: viewerId, card }],
      briscolaSuit
    );
    return winnerAfter.playerId === viewerId;
  });

  return {
    candidates: safeCards.length > 0 ? safeCards : hand,
    isLast,
    ptsOnTable,
    probWinnerTeammate,
    winnerIsSafeTeammate,
  };
}

function pickCheapestWinningCard(
  winningCards: readonly CardInstance[],
  briscolaSuit: EngineSuit
): CardInstance {
  return [...winningCards].sort((a, b) => {
    const aTrump = a.suit === briscolaSuit ? 1 : 0;
    const bTrump = b.suit === briscolaSuit ? 1 : 0;
    if (aTrump !== bTrump) return aTrump - bTrump;
    if (aTrump === 0) {
      // Non-trump winning card: prefer taking with highest non-trump points
      return getBriscolaCardPoints(b) - getBriscolaCardPoints(a);
    }
    return getBriscolaRankPower(a.rank) - getBriscolaRankPower(b.rank);
  })[0];
}

/**
 * Selects a legal card to play during `PLAYING` for `playerId`.
 * Strictly 100% non-clairvoyant across ALL difficulty levels and personalities.
 */
export function chooseBriscolaBotPlay(
  state: BriscolaMatchState,
  playerId: string,
  difficultyOverride?: BotDifficulty,
  rng: () => number = Math.random
): CardInstance {
  const actor = state.players.find((p) => p.id === playerId);
  if (!actor || actor.hand.length === 0) {
    throw new Error(`Impossibile scegliere una carta: mano vuota per ${playerId}.`);
  }
  if (actor.hand.length === 1) {
    return actor.hand[0];
  }

  const difficulty = difficultyOverride ?? state.rules.botDifficulty;
  if (difficulty === 'maestro') {
    return chooseBriscolaMaestroPlay(state, playerId, rng);
  }
  const traits = getBriscolaPersonalityTraits(actor.name, state.rules.botPersonalities);

  // Principiante (~1000 ELO): no carico gifts, no overcutting safe allies, captures 14+pt pots
  // on last seat, and feeds allies most of the time, with weak noisy mid-trick judgment.
  if (difficulty === 'principiante') {
    const knowledge = buildBriscolaPublicKnowledge(state, playerId, 0.0);
    const ctx = evaluateLowTierSafeContext(state, knowledge, actor.hand);
    const { candidates, isLast, ptsOnTable, probWinnerTeammate, winnerIsSafeTeammate } = ctx;
    if (candidates.length === 1) {
      return candidates[0];
    }

    if (isLast && state.tableTrick.length > 0) {
      if (probWinnerTeammate === 0 && ptsOnTable >= 14) {
        const winningCards = candidates.filter((card) => {
          const wa = resolveBriscolaTrickWinner(
            [...state.tableTrick, { playerId, card }],
            knowledge.briscolaSuit
          );
          return wa.playerId === playerId;
        });
        if (winningCards.length > 0) {
          const nonTrumpWins = winningCards.filter((c) => c.suit !== knowledge.briscolaSuit);
          if (nonTrumpWins.length > 0) {
            return pickCheapestWinningCard(nonTrumpWins, knowledge.briscolaSuit);
          }
          return rng() < 0.6
            ? pickCheapestWinningCard(winningCards, knowledge.briscolaSuit)
            : winningCards[Math.floor(rng() * winningCards.length)];
        }
      }

      if (winnerIsSafeTeammate) {
        const feedCarichi = candidates.filter((card) => {
          if (card.suit === knowledge.briscolaSuit || !isBriscolaCarico(card)) return false;
          const wa = resolveBriscolaTrickWinner(
            [...state.tableTrick, { playerId, card }],
            knowledge.briscolaSuit
          );
          return wa.playerId !== playerId;
        });
        if (feedCarichi.length > 0 && rng() < 0.35) {
          return [...feedCarichi].sort(
            (a, b) => getBriscolaCardPoints(b) - getBriscolaCardPoints(a)
          )[0];
        }
      }
    }

    let bestCard = candidates[0];
    let bestScore = -Infinity;
    for (const card of candidates) {
      const h = scoreBriscolaCardHeuristic({ state, knowledge, card, traits });
      const score = h * 0.02 + (rng() - 0.5) * 36;
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
    return bestCard;
  }

  // Intermedio (~1500 ELO): genuine club-player heuristic with weak Bayesian belief,
  // zero carico gifts, zero ally overcuts, reliable last-seat captures & feeds (no PIMC/MC).
  if (difficulty === 'intermedio') {
    const knowledge = buildBriscolaPublicKnowledge(state, playerId, 0.16);
    const ctx = evaluateLowTierSafeContext(state, knowledge, actor.hand);
    const { candidates, isLast, ptsOnTable, probWinnerTeammate, winnerIsSafeTeammate } = ctx;
    if (candidates.length === 1) {
      return candidates[0];
    }

    if (isLast && state.tableTrick.length > 0) {
      if (probWinnerTeammate === 0 && ptsOnTable >= 14) {
        const winningCards = candidates.filter((card) => {
          const wa = resolveBriscolaTrickWinner(
            [...state.tableTrick, { playerId, card }],
            knowledge.briscolaSuit
          );
          return wa.playerId === playerId;
        });
        if (winningCards.length > 0) {
          return pickCheapestWinningCard(winningCards, knowledge.briscolaSuit);
        }
      }

      if (winnerIsSafeTeammate) {
        const feedCarichi = candidates.filter((card) => {
          if (card.suit === knowledge.briscolaSuit || !isBriscolaCarico(card)) return false;
          const wa = resolveBriscolaTrickWinner(
            [...state.tableTrick, { playerId, card }],
            knowledge.briscolaSuit
          );
          return wa.playerId !== playerId;
        });
        if (feedCarichi.length > 0) {
          return [...feedCarichi].sort(
            (a, b) => getBriscolaCardPoints(b) - getBriscolaCardPoints(a)
          )[0];
        }
      }
    }

    let bestCard = candidates[0];
    let bestScore = -Infinity;
    for (const card of candidates) {
      const h = scoreBriscolaCardHeuristic({ state, knowledge, card, traits });
      const score = h * 0.35 + (rng() - 0.5) * (30 + traits.closeCallVariance * 3.5);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
    return bestCard;
  }

  // Difficile (~2000 ELO): solid heuristic early + Bayesian guided PIMC in the last 4 tricks
  const knowledge = buildBriscolaPublicKnowledge(state, playerId, 0.78);
  const scored = actor.hand
    .map((card) => ({
      card,
      h: scoreBriscolaCardHeuristic({ state, knowledge, card, traits }),
    }))
    .sort((a, b) => b.h - a.h);

  if (actor.hand.length >= 5) {
    let bestCard = scored[0].card;
    let bestScore = -Infinity;
    for (const entry of scored) {
      const score = entry.h + (rng() - 0.5) * (4.5 + traits.closeCallVariance * 2.0);
      if (score > bestScore) {
        bestScore = score;
        bestCard = entry.card;
      }
    }
    return bestCard;
  }

  const topH = scored[0].h;
  const maxCandidates = 3;
  // Prune strictly dominated blunder moves (> 12 heuristic points behind the best move)
  const candidates = scored
    .filter((entry, idx) => idx === 0 || topH - entry.h <= 12)
    .slice(0, maxCandidates);

  if (candidates.length === 1) {
    return candidates[0].card;
  }

  const worldCount = 6;

  const worlds: DeterminizedWorld[] = [];
  for (let w = 0; w < worldCount; w++) {
    worlds.push(sampleConsistentBriscolaWorld(state, knowledge, rng));
  }

  let bestCard = candidates[0].card;
  let bestVal = -Infinity;

  for (const cand of candidates) {
    let totalUtil = 0;
    for (let w = 0; w < worldCount; w++) {
      totalUtil += simulateWorldFromMove({
        state,
        world: worlds[w],
        viewerIdx: knowledge.viewerIdx,
        callerIdx: knowledge.callerIdx,
        briscolaSuit: knowledge.briscolaSuit,
        calledCardId: knowledge.calledCard.id,
        auctionBid: knowledge.auctionBid,
        firstCard: cand.card,
      });
    }
    const meanUtil = totalUtil / worldCount;
    // Scale-preserving heuristic prior so PIMC overrides close calls but respects clear tactical edges
    const hPrior = Math.tanh((cand.h - topH) / 14) * 0.22;
    const variance =
      (rng() - 0.5) * 0.14 +
      (traits.closeCallVariance > 0 ? (rng() - 0.5) * 0.025 * traits.closeCallVariance : 0);
    const combined = meanUtil + hPrior + variance;

    if (combined > bestVal) {
      bestVal = combined;
      bestCard = cand.card;
    }
  }

  return bestCard;
}
