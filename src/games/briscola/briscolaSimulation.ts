import type { BotDifficulty } from '../bisca/biscaEngine';
import {
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  shouldBriscolaBotRevealPartner,
} from './briscolaAi';
import {
  advanceAfterBriscolaTrick,
  callBriscolaCard,
  canRevealBriscolaPartner,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
} from './briscolaEngine';

const DEFAULT_MAX_SIMULATED_HANDS = 80;
const MAX_STEPS_PER_HAND = 128;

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

/**
 * Wraps the real `briscolaAi` engine into a `BriscolaSimulationAgent`.
 * Supports a lightweight difficulty override (e.g. `intermedio` when the room is `difficile`/`maestro`)
 * so rapid bot-only simulations finish well within Cloudflare Worker CPU budgets without mutating
 * `state.rules.botDifficulty`.
 */
export function createAiBriscolaSimulationAgent(
  difficultyOverride?: BotDifficulty
): BriscolaSimulationAgent {
  return {
    chooseAuctionAction(state, playerId, rng) {
      return chooseBriscolaBotAuctionAction(state, playerId, difficultyOverride, rng);
    },
    chooseCalledCard(state, playerId, rng) {
      return chooseBriscolaBotCalledCard(state, playerId, difficultyOverride, rng);
    },
    shouldRevealPartner(state, playerId, rng) {
      return shouldBriscolaBotRevealPartner(state, playerId, difficultyOverride, rng);
    },
    choosePlayCard(state, playerId, rng) {
      return chooseBriscolaBotPlay(state, playerId, difficultyOverride, rng).id;
    },
  };
}

/**
 * Simulates a bot-only Briscola a 5 match through the REAL engine & AI until `GAME_OVER`,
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
  const lightweightDifficulty: BotDifficulty =
    state.rules.botDifficulty === 'principiante' ? 'principiante' : 'intermedio';
  const agent = options?.agent ?? createAiBriscolaSimulationAgent(lightweightDifficulty);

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
