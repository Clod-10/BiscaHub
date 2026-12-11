import type { RealtimePlayerEloDelta } from '../services/realtimeProtocol';

export type EloDeltaTone = 'positive' | 'negative' | 'neutral';

export interface FormattedMatchEloDelta {
  delta: number;
  deltaText: string;
  ariaLabel: string;
  tone: EloDeltaTone;
}

/**
 * Formats a player's ranked post-match ELO delta (points gained or lost in that match)
 * for the final standings UI.
 */
export function formatMatchEloDelta(
  update: RealtimePlayerEloDelta | null | undefined
): FormattedMatchEloDelta | null {
  if (!update) return null;
  const oldElo = Number.isFinite(update.oldElo) ? Math.round(update.oldElo) : 0;
  const newElo = Number.isFinite(update.newElo) ? Math.round(update.newElo) : 0;
  const delta = Number.isFinite(update.delta) ? Math.round(update.delta) : newElo - oldElo;
  const tone: EloDeltaTone = delta > 0 ? 'positive' : delta < 0 ? 'negative' : 'neutral';
  const deltaText = delta > 0 ? `+${delta}` : `${delta}`;
  return {
    delta,
    deltaText,
    ariaLabel: `Variazione ELO ${deltaText}`,
    tone,
  };
}
