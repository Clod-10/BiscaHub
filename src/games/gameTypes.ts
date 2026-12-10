/**
 * Supported card games in BiscaHub.
 * Only 'bisca' is playable today; the other ids are reserved for upcoming phases.
 */
export type GameType = 'bisca' | 'tressette_perdere' | 'briscola_chiamata';

export const DEFAULT_GAME_TYPE: GameType = 'bisca';

export const ALL_GAME_TYPES: readonly GameType[] = [
  'bisca',
  'tressette_perdere',
  'briscola_chiamata',
];

/** Games that can actually be selected and started right now. */
export const PLAYABLE_GAME_TYPES: readonly GameType[] = ['bisca'];

export function isGameType(value: unknown): value is GameType {
  return typeof value === 'string' && (ALL_GAME_TYPES as readonly string[]).includes(value);
}

/** Older rooms/snapshots have no gameType: they are always Bisca. */
export function normalizeGameType(value: unknown): GameType {
  return isGameType(value) ? value : DEFAULT_GAME_TYPE;
}
