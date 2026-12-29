import type { BiscaMatchState } from '../games/bisca/biscaEngine';
import type { TressetteMatchState } from '../games/tressette/tressetteEngine';

/**
 * Minimum completed rounds/hands before abandoning a ranked solo-vs-bots match
 * incurs the anti-farming ELO penalty (exiting earlier incurs no penalty).
 */
export const SOLO_ABANDON_MIN_COMPLETED_ROUNDS = 2;

/**
 * Fraction of the normal last-place ELO loss deducted when abandoning a losing
 * ranked solo-vs-bots match mid-game.
 */
export const SOLO_ABANDON_ELO_LOSS_SCALE = 0.5;

export interface SoloAbandonStatus {
  isPenalizable: boolean;
}

function getBiscaEffectiveLives(
  match: BiscaMatchState,
  player: BiscaMatchState['players'][number]
): number {
  if (player.eliminated) return 0;
  const baseLives = Math.max(0, player.lives);
  if (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') {
    return baseLives;
  }
  if (player.declaration === null) {
    return baseLives;
  }
  const hasCardInTrick = match.tableTrick.some((t) => t.playerId === player.id);
  const maxAdditionalWins = player.hand.length + (hasCardInTrick ? 1 : 0);
  const overBust = Math.max(0, player.tricksWon - player.declaration);
  const underBust = Math.max(0, player.declaration - (player.tricksWon + maxAdditionalWins));
  const guaranteedLoss = Math.max(overBust, underBust);
  return Math.max(0, baseLives - guaranteedLoss);
}

/**
 * Evaluates whether abandoning an in-progress ranked solo Bisca match vs bots should
 * incur the anti-farming ELO penalty (half of last-place loss):
 * - Never penalizes after GAME_OVER.
 * - Always penalizes if the human is already eliminated.
 * - Never penalizes early exits (< 2 completed rounds).
 * - After >= 2 completed rounds, penalizes ONLY when strictly trailing the bots' average
 *   effective lives (including mathematically irreversible busts in the active round).
 */
export function evaluateBiscaSoloAbandonStatus(
  match: BiscaMatchState | null | undefined,
  humanPlayerId: string
): SoloAbandonStatus {
  if (!match || match.phase === 'GAME_OVER') {
    return { isPenalizable: false };
  }
  const human = match.players.find((p) => p.id === humanPlayerId && !p.isBot);
  if (!human) {
    return { isPenalizable: false };
  }
  const bots = match.players.filter((p) => p.id !== humanPlayerId && p.isBot);
  if (bots.length === 0) {
    return { isPenalizable: false };
  }
  if (human.eliminated) {
    return { isPenalizable: true };
  }
  if (match.history.length < SOLO_ABANDON_MIN_COMPLETED_ROUNDS) {
    return { isPenalizable: false };
  }
  const humanLives = getBiscaEffectiveLives(match, human);
  const avgBotLives =
    bots.reduce((acc, b) => acc + getBiscaEffectiveLives(match, b), 0) / bots.length;
  return { isPenalizable: humanLives < avgBotLives };
}

function getTressetteEffectiveScore(
  match: TressetteMatchState,
  player: TressetteMatchState['players'][number]
): number {
  if (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') {
    return player.score + Math.floor(Math.max(0, player.handThirds) / 3);
  }
  return player.score;
}

/**
 * Evaluates whether abandoning an in-progress ranked solo Tressette a perdere match vs bots
 * should incur the anti-farming ELO penalty (half of last-place loss):
 * - Never penalizes after GAME_OVER.
 * - Never penalizes early exits (< 2 completed hands).
 * - After >= 2 completed hands, penalizes ONLY when strictly trailing the bots' average
 *   effective score (higher score is worse in Tressette a perdere; includes live integer
 *   card points already captured in the active hand).
 */
export function evaluateTressetteSoloAbandonStatus(
  match: TressetteMatchState | null | undefined,
  humanPlayerId: string
): SoloAbandonStatus {
  if (!match || match.phase === 'GAME_OVER') {
    return { isPenalizable: false };
  }
  const human = match.players.find((p) => p.id === humanPlayerId && !p.isBot);
  if (!human) {
    return { isPenalizable: false };
  }
  const bots = match.players.filter((p) => p.id !== humanPlayerId && p.isBot);
  if (bots.length === 0) {
    return { isPenalizable: false };
  }
  if (match.history.length < SOLO_ABANDON_MIN_COMPLETED_ROUNDS) {
    return { isPenalizable: false };
  }
  const humanScore = getTressetteEffectiveScore(match, human);
  const avgBotScore =
    bots.reduce((acc, b) => acc + getTressetteEffectiveScore(match, b), 0) / bots.length;
  return { isPenalizable: humanScore > avgBotScore };
}
