import type { BiscaMatchState } from '../games/bisca/biscaEngine';
import type { BriscolaMatchState } from '../games/briscola/briscolaEngine';
import {
  computePairwiseEloUpdates,
  INITIAL_ELO,
  MIN_ELO_FLOOR,
  type EloParticipant,
  type MatchLuckContext,
} from '../games/elo';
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
  /** Short human-readable Italian explanation shown in the leave confirmation warning. */
  reason?: string;
}

function formatItalianAvg(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace('.', ',');
}

/**
 * Computes the exact positive ELO points deducted for a mid-game solo ranked abandon
 * (half of the normal last-place loss against the table's bots), mirroring `statsStore.ts`
 * bit-for-bit so the leave confirmation modal displays the exact penalty applied on D1.
 */
export function computeSoloAbandonEloLoss(params: {
  humanElo: number;
  humanGamesPlayed?: number;
  botCount: number;
  botElo: number;
  luckContext?: MatchLuckContext | null;
  eloLossScale?: number;
}): number {
  const botCount = Math.max(0, Math.floor(params.botCount));
  if (botCount <= 0) return 0;

  const oldElo = Number.isFinite(params.humanElo) ? Math.round(params.humanElo) : INITIAL_ELO;
  const scale =
    typeof params.eloLossScale === 'number' &&
    Number.isFinite(params.eloLossScale) &&
    params.eloLossScale > 0 &&
    params.eloLossScale < 1
      ? params.eloLossScale
      : SOLO_ABANDON_ELO_LOSS_SCALE;

  const participants: EloParticipant[] = [
    {
      id: 'human',
      elo: oldElo,
      gamesPlayed: params.humanGamesPlayed ?? 0,
      rank: botCount + 1,
      isBot: false,
    },
    ...Array.from({ length: botCount }, (_, idx) => ({
      id: `bot-${idx + 1}`,
      elo: params.botElo,
      rank: idx + 1,
      isBot: true,
    })),
  ];

  const updates = computePairwiseEloUpdates(participants, {
    luckContext: params.luckContext,
  });
  const update = updates.human;
  if (!update || update.delta >= 0) {
    return 0;
  }

  const scaledLoss = Math.max(1, Math.round(Math.abs(update.delta) * scale));
  const nextElo = Math.max(MIN_ELO_FLOOR, oldElo - scaledLoss);
  return Math.max(0, oldElo - nextElo);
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
    return {
      isPenalizable: true,
      reason: 'Sei già stato eliminato da questa partita.',
    };
  }
  if (match.history.length < SOLO_ABANDON_MIN_COMPLETED_ROUNDS) {
    return { isPenalizable: false };
  }
  const baseLives = Math.max(0, human.lives);
  const humanLives = getBiscaEffectiveLives(match, human);
  const avgBotLives =
    bots.reduce((acc, b) => acc + getBiscaEffectiveLives(match, b), 0) / bots.length;
  if (humanLives < avgBotLives) {
    const avgFmt = formatItalianAvg(avgBotLives);
    const reason =
      humanLives < baseLives
        ? `Hai meno vite effettive della media dei bot (${humanLives} contro ${avgFmt} con il round in corso).`
        : `Hai meno vite della media dei bot (${humanLives} contro ${avgFmt}).`;
    return { isPenalizable: true, reason };
  }
  return { isPenalizable: false };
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
  if (humanScore > avgBotScore) {
    return {
      isPenalizable: true,
      reason: `Hai più punti penalità della media dei bot (${humanScore} contro ${formatItalianAvg(avgBotScore)}).`,
    };
  }
  return { isPenalizable: false };
}

/**
 * Evaluates whether abandoning an in-progress ranked solo Briscola a 5 match vs bots
 * should incur the anti-farming ELO penalty (half of last-place loss):
 * - Never penalizes after GAME_OVER.
 * - Never penalizes early exits (< 2 completed hands).
 * - After >= 2 completed hands, penalizes ONLY when strictly trailing the bots' average
 *   cumulative match score (higher score is better; scores may be negative).
 */
export function evaluateBriscolaSoloAbandonStatus(
  match: BriscolaMatchState | null | undefined,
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
  const humanScore = human.score;
  const avgBotScore = bots.reduce((acc, b) => acc + b.score, 0) / bots.length;
  if (humanScore < avgBotScore) {
    return {
      isPenalizable: true,
      reason: `Hai meno punti della media dei bot (${humanScore} contro ${formatItalianAvg(avgBotScore)}).`,
    };
  }
  return { isPenalizable: false };
}
