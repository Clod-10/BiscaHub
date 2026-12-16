/**
 * Supported card games in BiscaHub.
 * Phase 3 activates 'tressette_perdere' alongside 'bisca'; 'briscola_chiamata' arrives in Phase 4.
 */
export type GameType = 'bisca' | 'tressette_perdere' | 'briscola_chiamata';

export const DEFAULT_GAME_TYPE: GameType = 'bisca';

export const ALL_GAME_TYPES: readonly GameType[] = [
  'bisca',
  'tressette_perdere',
  'briscola_chiamata',
];

/** Games that can actually be selected and started right now. */
export const PLAYABLE_GAME_TYPES: readonly GameType[] = ['bisca', 'tressette_perdere'];

export interface GameCatalogEntry {
  readonly id: GameType;
  readonly label: string;
  readonly fullTitle: string;
  readonly minPlayers: number;
  readonly maxPlayers: number;
}

export const GAME_CATALOG: Record<GameType, GameCatalogEntry> = {
  bisca: {
    id: 'bisca',
    label: 'Bisca',
    fullTitle: 'Bisca',
    minPlayers: 2,
    maxPlayers: 8,
  },
  tressette_perdere: {
    id: 'tressette_perdere',
    label: 'Tressette',
    fullTitle: 'Tressette a perdere',
    minPlayers: 4,
    maxPlayers: 8,
  },
  briscola_chiamata: {
    id: 'briscola_chiamata',
    label: 'Briscola a 5',
    fullTitle: 'Briscola a chiamata a 5',
    minPlayers: 5,
    maxPlayers: 5,
  },
};

export interface GameSeatEligibility {
  eligible: boolean;
  reason?: string;
}

export function isGameType(value: unknown): value is GameType {
  return typeof value === 'string' && (ALL_GAME_TYPES as readonly string[]).includes(value);
}

export function isPlayableGameType(
  value: unknown,
  playableGames: readonly GameType[] = PLAYABLE_GAME_TYPES
): value is GameType {
  return isGameType(value) && playableGames.includes(value);
}

/** Older rooms/snapshots have no gameType: they are always Bisca. */
export function normalizeGameType(value: unknown): GameType {
  return isGameType(value) ? value : DEFAULT_GAME_TYPE;
}

/**
 * The 3-tab game selector in the lobby stays hidden until at least 2 games
 * are playable, keeping the single-game Bisca UI completely unchanged in Phase 1.
 */
export function shouldShowGameSelector(
  playableGames: readonly GameType[] = PLAYABLE_GAME_TYPES
): boolean {
  return playableGames.length > 1;
}

/**
 * Evaluates whether the current lobby seat count fits the rules of `gameType`.
 * Used by the lobby game selector to disable incompatible tabs with an explicit reason.
 */
export function getGameSeatEligibility(
  gameType: GameType,
  playerCount: number
): GameSeatEligibility {
  const entry = GAME_CATALOG[gameType];
  const displayName = gameType === 'tressette_perdere' ? entry.fullTitle : entry.label;
  if (entry.minPlayers === entry.maxPlayers) {
    if (playerCount < entry.minPlayers) {
      return {
        eligible: false,
        reason: `${displayName}: servono esattamente ${entry.minPlayers} giocatori (ora siete ${playerCount})`,
      };
    }
    if (playerCount > entry.maxPlayers) {
      return {
        eligible: false,
        reason: `${displayName}: massimo ${entry.maxPlayers} giocatori (ora siete ${playerCount})`,
      };
    }
    return { eligible: true };
  }
  if (playerCount < entry.minPlayers) {
    return {
      eligible: false,
      reason: `${displayName}: servono almeno ${entry.minPlayers} giocatori (ora siete ${playerCount})`,
    };
  }
  if (playerCount > entry.maxPlayers) {
    return {
      eligible: false,
      reason: `${displayName}: massimo ${entry.maxPlayers} giocatori (ora siete ${playerCount})`,
    };
  }
  return { eligible: true };
}

const LAST_GAME_TYPE_STORAGE_KEY = 'biscahub_last_game_type';

export function getSavedLastGameType(
  playableGames: readonly GameType[] = PLAYABLE_GAME_TYPES
): GameType {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_GAME_TYPE;
    }
    const raw = window.localStorage.getItem(LAST_GAME_TYPE_STORAGE_KEY);
    return isPlayableGameType(raw, playableGames) ? raw : DEFAULT_GAME_TYPE;
  } catch {
    return DEFAULT_GAME_TYPE;
  }
}

export function saveLastGameType(gameType: GameType): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LAST_GAME_TYPE_STORAGE_KEY, gameType);
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}
