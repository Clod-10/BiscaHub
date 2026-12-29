import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  callBriscolaCard,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  getBriscolaAuctionBidBounds,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getCallableBriscolaCards,
  passBriscolaAuction,
  playBriscolaCard,
  resolveBriscolaTrickWinner,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
} from './briscolaEngine';

const DEFAULT_MAX_SIMULATED_HANDS = 80;
const MAX_STEPS_PER_HAND = 128;
const ALL_SUITS: readonly EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];
const CALL_PRIORITY_RANKS: readonly EngineRank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];

export interface BriscolaSimulationAgent {
  chooseAuctionAction(
    state: BriscolaMatchState,
    playerId: string,
    rng: () => number
  ): { type: 'bid'; amount: number } | { type: 'pass' };
  chooseCalledCard(
    state: BriscolaMatchState,
    playerId: string,
    rng: () => number
  ): string;
  shouldRevealPartner?(
    state: BriscolaMatchState,
    playerId: string,
    rng: () => number
  ): boolean;
  choosePlayCard(
    state: BriscolaMatchState,
    playerId: string,
    rng: () => number
  ): string;
}

export function canSimulateBriscolaBotsToEnd(state: BriscolaMatchState): boolean {
  if (state.phase === 'GAME_OVER') return false;
  return state.players.length > 0 && state.players.every((p) => p.isBot);
}

function estimateBestSuitAuctionCeiling(hand: readonly CardInstance[]): {
  suit: EngineSuit;
  ceiling: number;
} {
  let bestSuit: EngineSuit = 'bastoni';
  let bestCeiling = 55;

  for (const suit of ALL_SUITS) {
    const suitCards = hand.filter((c) => c.suit === suit);
    const otherCards = hand.filter((c) => c.suit !== suit);
    const suitPts = suitCards.reduce((acc, c) => acc + getBriscolaCardPoints(c), 0);
    const otherCarichi = otherCards.filter((c) => c.rank === 1 || c.rank === 3).length;
    const otherFigures = otherCards.filter((c) => c.rank >= 8).length;
    const hasAce = suitCards.some((c) => c.rank === 1);
    const hasThree = suitCards.some((c) => c.rank === 3);

    let ceiling =
      52 +
      suitCards.length * 6.5 +
      suitPts * 0.45 +
      (hasAce ? 4 : 0) +
      (hasThree ? 3 : 0) +
      otherCarichi * 3.5 +
      otherFigures * 1.2;

    // Missing top trump card means partner will hold a strong trump if we call it
    if (!hasAce) ceiling += 3;
    else if (!hasThree) ceiling += 2;

    ceiling = Math.min(95, Math.floor(ceiling));
    if (ceiling > bestCeiling) {
      bestCeiling = ceiling;
      bestSuit = suit;
    }
  }

  return { suit: bestSuit, ceiling: bestCeiling };
}

/**
 * Lightweight, 100% non-clairvoyant heuristic agent used as the default simulation policy
 * until Stage 2 plugs in the full 3-tier / Maestro AI.
 * Strictly inspects only the actor's own hand and public table state.
 */
export function createHeuristicBriscolaSimulationAgent(): BriscolaSimulationAgent {
  return {
    chooseAuctionAction(state, playerId, rng) {
      const player = state.players.find((p) => p.id === playerId);
      if (!player) {
        return canPassBriscolaAuction(state, playerId)
          ? { type: 'pass' }
          : { type: 'bid', amount: BRISCOLA_MIN_BID };
      }
      const bounds = getBriscolaAuctionBidBounds(state.auction);
      if (!bounds) {
        return { type: 'pass' };
      }
      const { ceiling } = estimateBestSuitAuctionCeiling(player.hand);
      const jitter = Math.floor((rng() - 0.5) * 4);
      const targetCeiling = Math.max(BRISCOLA_MIN_BID, Math.min(BRISCOLA_MAX_BID, ceiling + jitter));

      if (!canPassBriscolaAuction(state, playerId)) {
        const openBid = Math.min(bounds.maxBid, Math.max(bounds.minBid, Math.min(targetCeiling, 65)));
        return { type: 'bid', amount: openBid };
      }

      if (bounds.minBid <= targetCeiling) {
        return { type: 'bid', amount: bounds.minBid };
      }
      return { type: 'pass' };
    },

    chooseCalledCard(state, playerId) {
      const player = state.players.find((p) => p.id === playerId);
      const callable = getCallableBriscolaCards(state, playerId);
      if (!player || callable.length === 0) {
        throw new Error(`Nessuna carta chiamabile per il bot ${playerId}.`);
      }

      const { suit } = estimateBestSuitAuctionCeiling(player.hand);
      const ownIds = new Set(player.hand.map((c) => c.id));
      const callableSet = new Set(callable.map((c) => c.id));

      // Prefer the strongest missing trump card in our best suit
      for (const rank of CALL_PRIORITY_RANKS) {
        const candidateId = `${suit}-${rank}`;
        if (callableSet.has(candidateId) && !ownIds.has(candidateId)) {
          return candidateId;
        }
      }

      // Fallback to any callable card of our best suit, else strongest callable card
      const sameSuit = callable.find((c) => c.suit === suit);
      return (sameSuit ?? callable[0]).id;
    },

    shouldRevealPartner(state, playerId) {
      if (!canRevealBriscolaPartner(state, playerId)) return false;
      // Reveal mid-hand once enough cards have been played and we are on the table
      return state.trickIndex >= 4 && state.players[state.turnIndex]?.id === playerId;
    },

    choosePlayCard(state, playerId) {
      const player = state.players.find((p) => p.id === playerId);
      const briscolaSuit = state.briscolaSuit;
      if (!player || player.hand.length === 0 || !briscolaSuit) {
        throw new Error(`Impossibile scegliere una carta per ${playerId}.`);
      }
      if (player.hand.length === 1) {
        return player.hand[0].id;
      }

      const hand = player.hand;
      const trick = state.tableTrick;
      const nonTrumps = hand.filter((c) => c.suit !== briscolaSuit);
      const trumps = hand.filter((c) => c.suit === briscolaSuit);

      const weakestCard = (cards: readonly CardInstance[]): CardInstance =>
        [...cards].sort((a, b) => {
          const ptsDiff = getBriscolaCardPoints(a) - getBriscolaCardPoints(b);
          if (ptsDiff !== 0) return ptsDiff;
          return getBriscolaRankPower(a.rank) - getBriscolaRankPower(b.rank);
        })[0];

      const strongestPointsCard = (cards: readonly CardInstance[]): CardInstance =>
        [...cards].sort((a, b) => {
          const ptsDiff = getBriscolaCardPoints(b) - getBriscolaCardPoints(a);
          if (ptsDiff !== 0) return ptsDiff;
          return getBriscolaRankPower(b.rank) - getBriscolaRankPower(a.rank);
        })[0];

      if (trick.length === 0) {
        // Lead: dump lowest-point non-trump when available
        return (nonTrumps.length > 0 ? weakestCard(nonTrumps) : weakestCard(trumps)).id;
      }

      const currentPoints = getBriscolaTrickPoints(trick);
      const currentWinner = resolveBriscolaTrickWinner(trick, briscolaSuit);
      const knownTeammateWinning =
        state.partnerRevealed &&
        !state.isSoloCall &&
        ((playerId === state.callerId && currentWinner.playerId === state.partnerId) ||
          (playerId === state.partnerId && currentWinner.playerId === state.callerId));

      // If our known teammate is winning and we are last to act, feed points!
      if (knownTeammateWinning && trick.length === state.players.length - 1 && nonTrumps.length > 0) {
        return strongestPointsCard(nonTrumps).id;
      }

      // If trick has significant points (>= 10), try winning cheaply
      if (currentPoints >= 10 && !knownTeammateWinning) {
        const winningCards = hand.filter((card) => {
          const winner = resolveBriscolaTrickWinner(
            [...trick, { playerId, card }],
            briscolaSuit
          );
          return winner.playerId === playerId;
        });
        if (winningCards.length > 0) {
          const nonTrumpWinners = winningCards.filter((c) => c.suit !== briscolaSuit);
          if (nonTrumpWinners.length > 0) {
            return strongestPointsCard(nonTrumpWinners).id;
          }
          return weakestCard(winningCards).id;
        }
      }

      // Otherwise shed lowest-value card (preferring non-trump)
      return (nonTrumps.length > 0 ? weakestCard(nonTrumps) : weakestCard(trumps)).id;
    },
  };
}

/**
 * Simulates a bot-only Briscola a 5 match through the REAL engine until `GAME_OVER`,
 * preserving complete hand history, cumulative scores, D1 stats, and all 12 pirate badges.
 */
export function simulateBriscolaBotsToEnd(
  state: BriscolaMatchState,
  options?: {
    rng?: () => number;
    maxHands?: number;
    agent?: BriscolaSimulationAgent;
  }
): BriscolaMatchState {
  if (!canSimulateBriscolaBotsToEnd(state)) {
    return state;
  }

  const rng = options?.rng ?? Math.random;
  const maxHands = options?.maxHands ?? DEFAULT_MAX_SIMULATED_HANDS;
  const agent = options?.agent ?? createHeuristicBriscolaSimulationAgent();

  let current = state;
  let handsSimulated = 0;

  while (current.phase !== 'GAME_OVER' && handsSimulated < maxHands) {
    if (current.phase === 'ROUND_SUMMARY') {
      if (!canSimulateBriscolaBotsToEnd(current)) break;
      current = startNextBriscolaHand(current, rng);
      handsSimulated += 1;
    }

    let steps = 0;
    while (
      steps < MAX_STEPS_PER_HAND &&
      (current.phase === 'AUCTION' ||
        current.phase === 'CALL_CARD' ||
        current.phase === 'PLAYING' ||
        current.phase === 'TRICK_COMPLETE')
    ) {
      steps += 1;

      if (current.phase === 'AUCTION') {
        const actor = current.players[current.turnIndex];
        if (!actor) break;
        const decision = agent.chooseAuctionAction(current, actor.id, rng);
        current =
          decision.type === 'bid'
            ? submitBriscolaBid(current, actor.id, decision.amount)
            : passBriscolaAuction(current, actor.id);
        continue;
      }

      if (current.phase === 'CALL_CARD') {
        const callerId = current.callerId;
        if (!callerId) break;
        const cardId = agent.chooseCalledCard(current, callerId, rng);
        current = callBriscolaCard(current, callerId, cardId);
        continue;
      }

      if (current.phase === 'PLAYING') {
        if (!current.partnerRevealed && agent.shouldRevealPartner) {
          const revealerId = current.isSoloCall ? current.callerId : current.partnerId;
          if (
            revealerId &&
            canRevealBriscolaPartner(current, revealerId) &&
            agent.shouldRevealPartner(current, revealerId, rng)
          ) {
            current = revealBriscolaPartner(current, revealerId);
          }
        }
        const actor = current.players[current.turnIndex];
        if (!actor || actor.hand.length === 0) break;
        const cardId = agent.choosePlayCard(current, actor.id, rng);
        current = playBriscolaCard(current, actor.id, cardId);
        continue;
      }

      current = advanceAfterBriscolaTrick(current);
    }

    if (
      steps >= MAX_STEPS_PER_HAND &&
      current.phase !== 'ROUND_SUMMARY' &&
      current.phase !== 'GAME_OVER'
    ) {
      break;
    }
  }

  return current;
}
