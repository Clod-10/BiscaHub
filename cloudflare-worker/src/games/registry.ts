import { normalizeGameType, type GameType } from '../../../src/games/gameTypes';
import { biscaServerAdapter } from './biscaAdapter';
import { briscolaServerAdapter } from './briscolaAdapter';
import { tressetteServerAdapter } from './tressetteAdapter';
import type { RoomMatchState, RoomRules, ServerGameAdapter } from './gameAdapter';

export type RegisteredServerGameAdapter = ServerGameAdapter<RoomRules, RoomMatchState>;

const REGISTERED_ADAPTERS: Partial<Record<GameType, RegisteredServerGameAdapter>> = {
  bisca: biscaServerAdapter as unknown as RegisteredServerGameAdapter,
  tressette_perdere: tressetteServerAdapter as unknown as RegisteredServerGameAdapter,
  briscola_chiamata: briscolaServerAdapter as unknown as RegisteredServerGameAdapter,
};

/**
 * Returns the server game adapter for a room's gameType.
 * Rooms persisted before multi-game support (undefined) or referencing an
 * unimplemented game fall back safely to Bisca.
 */
export function getServerGameAdapter(gameType?: GameType): RegisteredServerGameAdapter {
  const normalized = normalizeGameType(gameType);
  return REGISTERED_ADAPTERS[normalized] ?? (biscaServerAdapter as unknown as RegisteredServerGameAdapter);
}

export function isServerGameRegistered(gameType: GameType): boolean {
  return Boolean(REGISTERED_ADAPTERS[gameType]);
}
