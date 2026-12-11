export interface CheerTargetCandidate {
  id: string;
  name: string;
  eliminated: boolean;
}

export const CHEER_REACTION_EMOJI = '📣';
export const MAX_CHEER_REACTION_CHARS = 40;

const CHEER_PREFIX = 'Tifo per te, ';
const CHEER_SUFFIX = '!';

function sliceCodePoints(input: string, maxLen: number): string {
  const chars = Array.from(input);
  if (chars.length <= maxLen) return input;
  return chars.slice(0, maxLen).join('');
}

/**
 * Returns the remaining active players that an eliminated player can cheer for.
 */
export function getAliveCheerTargets<T extends CheerTargetCandidate>(
  players: readonly T[],
  selfPlayerId: string
): T[] {
  return players.filter((p) => !p.eliminated && p.id !== selfPlayerId);
}

/**
 * Resolves the currently selected cheer target id, falling back to the first
 * alive player whenever the previous selection is absent or has been eliminated.
 */
export function resolveCheerTargetId(
  aliveTargets: readonly CheerTargetCandidate[],
  currentTargetId: string | null
): string | null {
  if (aliveTargets.length === 0) return null;
  if (currentTargetId && aliveTargets.some((p) => p.id === currentTargetId)) {
    return currentTargetId;
  }
  return aliveTargets[0].id;
}

/**
 * Formats the "Tifo per te, X!" reaction text, ensuring it stays within the
 * 40-character realtime reaction limit even for very long display names.
 */
export function buildCheerReactionText(targetName: string): string {
  const cleaned = targetName.trim().replace(/\s+/g, ' ') || 'Pirata';
  const maxNameLen = MAX_CHEER_REACTION_CHARS - CHEER_PREFIX.length - CHEER_SUFFIX.length;
  const chars = Array.from(cleaned);
  const safeName =
    chars.length <= maxNameLen
      ? cleaned
      : `${sliceCodePoints(cleaned, Math.max(1, maxNameLen - 1)).trimEnd()}…`;
  return `${CHEER_PREFIX}${safeName}${CHEER_SUFFIX}`;
}
