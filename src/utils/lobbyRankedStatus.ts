import type { BotDifficulty } from '../games/bisca/biscaEngine';
import { DEFAULT_GAME_TYPE, GAME_CATALOG, type GameType } from '../games/gameTypes';
import {
  RANKED_SOLO_MIN_BOTS,
  isRankedBotDifficulty,
} from '../services/accountProtocol';
import type { LobbyPlayer } from '../services/realtimeProtocol';

export interface LobbyRankedStatusInput {
  isOnline: boolean;
  gameType?: GameType;
  players: readonly Pick<LobbyPlayer, 'id' | 'isBot' | 'accountUserId'>[];
  verifiedAccountsByUid?: Record<string, string>;
  botDifficulty: BotDifficulty;
  currentUserId?: string;
}

export interface LobbyRankedStatus {
  isRanked: boolean;
  label: string;
  detail: string;
}

/**
 * Mirrors server-side ranked match eligibility in cloudflare-worker/src/roomLogic.ts:
 * - Offline matches are never ranked (recorded in offline stats only).
 * - Online matches are ranked when:
 *   1. Table has 2..8 players.
 *   2. If any bots are present, bot difficulty is Avanzato ('difficile') or Maestro ('maestro').
 *   3. At least 2 logged-in humans are seated, OR 1 logged-in human vs >= RANKED_SOLO_MIN_BOTS (3) Avanzato/Maestro bots.
 */
export function evaluateLobbyRankedStatus(input: LobbyRankedStatusInput): LobbyRankedStatus {
  const {
    isOnline,
    gameType = DEFAULT_GAME_TYPE,
    players,
    verifiedAccountsByUid,
    botDifficulty,
    currentUserId,
  } = input;

  if (!isOnline) {
    return {
      isRanked: false,
      label: 'Partita non classificata',
      detail: 'Modalità offline: non incide sull’ELO, valida solo per le statistiche offline.',
    };
  }

  let botCount = 0;
  let verifiedHumanCount = 0;
  let isCurrentUserVerified = false;

  for (const player of players) {
    if (player.isBot) {
      botCount += 1;
      continue;
    }
    const accountUserId = verifiedAccountsByUid?.[player.id] ?? player.accountUserId;
    if (accountUserId) {
      verifiedHumanCount += 1;
      if (currentUserId && player.id === currentUserId) {
        isCurrentUserVerified = true;
      }
    }
  }

  const hasBots = botCount > 0;
  const botsAreAdvanced = !hasBots || isRankedBotDifficulty(botDifficulty);
  const botTierText = botDifficulty === 'maestro' ? 'Maestro' : 'Avanzati';
  const gameMeta = GAME_CATALOG[gameType] ?? GAME_CATALOG[DEFAULT_GAME_TYPE];
  const enoughPlayers =
    players.length >= gameMeta.minPlayers && players.length <= gameMeta.maxPlayers;
  const isRanked =
    enoughPlayers &&
    botsAreAdvanced &&
    (verifiedHumanCount >= 2 || (verifiedHumanCount === 1 && botCount >= RANKED_SOLO_MIN_BOTS));

  if (isRanked) {
    let detail: string;
    if (verifiedHumanCount >= 2 && !hasBots) {
      detail = 'Valida per ELO e classifica globale.';
    } else if (verifiedHumanCount >= 2) {
      detail = `Valida per ELO e classifica globale (con bot ${botTierText}).`;
    } else {
      detail = `Valida per ELO e classifica globale (1 giocatore loggato contro ${botCount} bot ${botTierText}).`;
    }

    if (currentUserId && !isCurrentUserVerified) {
      detail += ' Accedi per registrare il tuo ELO.';
    }

    return {
      isRanked: true,
      label: 'Partita classificata',
      detail,
    };
  }

  if (verifiedHumanCount === 0) {
    return {
      isRanked: false,
      label: 'Partita non classificata',
      detail: `Serve almeno un giocatore loggato (almeno 2 loggati, oppure 1 loggato con almeno ${RANKED_SOLO_MIN_BOTS} bot Avanzati o Maestro).`,
    };
  }

  if (hasBots && !botsAreAdvanced) {
    if (verifiedHumanCount === 1 && botCount < RANKED_SOLO_MIN_BOTS) {
      return {
        isRanked: false,
        label: 'Partita non classificata',
        detail: `Imposta i bot su Avanzato o Maestro e aggiungi almeno ${RANKED_SOLO_MIN_BOTS} bot (oppure un altro giocatore loggato).`,
      };
    }
    return {
      isRanked: false,
      label: 'Partita non classificata',
      detail: 'Imposta la difficoltà dei bot su Avanzato o Maestro per renderla classificata (altrimenti conta nelle statistiche offline).',
    };
  }

  const missingBots = RANKED_SOLO_MIN_BOTS - botCount;
  if (verifiedHumanCount === 1 && botCount < RANKED_SOLO_MIN_BOTS) {
    if (botCount === 0) {
      return {
        isRanked: false,
        label: 'Partita non classificata',
        detail: `Invita almeno un altro giocatore loggato oppure aggiungi almeno ${RANKED_SOLO_MIN_BOTS} bot Avanzati o Maestro.`,
      };
    }

    return {
      isRanked: false,
      label: 'Partita non classificata',
      detail: `Da solo servono almeno ${RANKED_SOLO_MIN_BOTS} bot Avanzati o Maestro (${missingBots === 1 ? 'ne manca 1' : `ne mancano ${missingBots}`}) oppure un altro giocatore loggato.`,
    };
  }

  if (players.length < gameMeta.minPlayers) {
    const exactSeatCopy =
      gameMeta.minPlayers === gameMeta.maxPlayers
        ? `Servono esattamente ${gameMeta.minPlayers} giocatori (o bot Avanzati/Maestro)`
        : `Servono almeno ${gameMeta.minPlayers} giocatori o bot Avanzati/Maestro`;
    return {
      isRanked: false,
      label: 'Partita non classificata',
      detail: `${exactSeatCopy} per iniziare una partita classificata di ${gameMeta.fullTitle}.`,
    };
  }

  return {
    isRanked: false,
    label: 'Partita non classificata',
    detail: `Massimo ${gameMeta.maxPlayers} giocatori per ${gameMeta.fullTitle}.`,
  };
}
