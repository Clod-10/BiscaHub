import {
  advanceAfterTrick,
  boundMatchAwardEventsForFirestore,
  canSimulateBiscaBotsToEnd,
  playCard,
  startNextRound,
  submitDeclaration,
  type BiscaMatchState,
} from './biscaEngine';
import { chooseBotDeclaration, chooseBotPlay } from './biscaAi';

const DEFAULT_MAX_SIMULATED_ROUNDS = 200;
const MAX_STEPS_PER_ROUND = 512;

/**
 * Simulates the remainder of a Bisca match where only bots remain alive,
 * starting from `ROUND_SUMMARY` until `GAME_OVER`.
 * Preserves full round history and all 12 pirate badges accurately.
 * Uses lightweight tactical AI (`intermedio` when room is `difficile`) only inside
 * decision lookups so Worker CPU limits and mobile responsiveness stay safe without
 * mutating `rules.botDifficulty` on the actual match state.
 */
export function simulateBiscaBotsToEnd(
  state: BiscaMatchState,
  options?: { rng?: () => number; maxRounds?: number }
): BiscaMatchState {
  if (!canSimulateBiscaBotsToEnd(state)) {
    return state;
  }

  const rng = options?.rng ?? Math.random;
  const maxRounds = options?.maxRounds ?? DEFAULT_MAX_SIMULATED_ROUNDS;
  const lightweightDifficulty =
    state.rules.botDifficulty === 'principiante' ? 'principiante' : 'intermedio';

  const toAiView = (match: BiscaMatchState): BiscaMatchState =>
    match.rules.botDifficulty === lightweightDifficulty
      ? match
      : {
          ...match,
          rules: {
            ...match.rules,
            botDifficulty: lightweightDifficulty,
          },
        };

  let current = state;
  let roundsSimulated = 0;

  while (current.phase !== 'GAME_OVER' && roundsSimulated < maxRounds) {
    if (current.phase === 'ROUND_SUMMARY') {
      if (!canSimulateBiscaBotsToEnd(current)) {
        break;
      }
      current = startNextRound(current, rng);
      roundsSimulated += 1;
    }

    let steps = 0;
    while (
      steps < MAX_STEPS_PER_ROUND &&
      (current.phase === 'BIDDING' ||
        current.phase === 'PLAYING' ||
        current.phase === 'TRICK_COMPLETE')
    ) {
      steps += 1;
      if (current.phase === 'BIDDING') {
        const actor = current.players[current.turnIndex];
        if (!actor || actor.eliminated) {
          break;
        }
        const bid = chooseBotDeclaration(toAiView(current), actor.id, rng);
        current = submitDeclaration(current, actor.id, bid);
        continue;
      }

      if (current.phase === 'PLAYING') {
        const actor = current.players[current.turnIndex];
        if (!actor || actor.eliminated || actor.hand.length === 0) {
          break;
        }
        const move = chooseBotPlay(toAiView(current), actor.id);
        current = playCard(current, actor.id, move.cardId, move.aceChoice);
        continue;
      }

      current = advanceAfterTrick(current);
    }

    current = {
      ...current,
      awardEvents: boundMatchAwardEventsForFirestore(current.awardEvents ?? []),
    };

    if (steps >= MAX_STEPS_PER_ROUND && current.phase !== 'ROUND_SUMMARY' && current.phase !== 'GAME_OVER') {
      break;
    }
  }

  return current;
}
