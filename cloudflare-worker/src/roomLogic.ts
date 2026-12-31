import { getPendingRematchPlayerIds } from '../../src/games/rematch';
import {
  getGameSeatEligibility,
  isGameType,
  normalizeGameType,
  type GameType,
} from '../../src/games/gameTypes';
import {
  INITIAL_ELO,
  getPirateTitleByCode,
  isPirateTitleCode,
  type PirateTitleCode,
} from '../../src/games/elo';
import {
  RANKED_SOLO_MIN_BOTS,
  getBotDifficultyElo,
  isSpecialRuleId,
  isValidAvatarId,
  type AbandonVerdict,
  type AvatarId,
  type SpecialRuleId,
} from '../../src/services/accountProtocol';
import { MAX_REACTIONS_PER_ROUND } from '../../src/utils/handHelpers';
import {
  computeSoloAbandonEloLoss,
  SOLO_ABANDON_ELO_LOSS_SCALE,
} from '../../src/utils/soloAbandonPenalty';
import {
  extractMentionedUids,
  getChatBurstCooldownRemainingMs,
  isValidChatReactionEmoji,
  LIVE_CHAT_MAX_MESSAGES,
  pruneChatSendTimestamps,
  recordChatSendTimestamp,
  sanitizeChatMessageText,
  toggleChatMessageReaction,
  truncateChatReplyPreview,
  type RoomChatMetaSnapshot,
} from '../../src/utils/liveChat';
import type {
  ClientWsMessage,
  LobbyPlayer,
  RealtimeBotReaction,
  RealtimeChatMessage,
  RealtimeChatReplyRef,
  RealtimePlayerEloDelta,
  RealtimeRoomReaction,
  RealtimeRoomSnapshot,
  RejoinStatusHttpResponse,
} from '../../src/services/realtimeProtocol';
import {
  BID_PAUSE_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  normalizeBiscaRules,
  PREMOVE_ACTION_DELAY_MS,
  sanitizeBiscaMatchForViewer,
} from './games/biscaAdapter';
import type { RoomMatchState, RoomRules } from './games/gameAdapter';
import type {
  RankedBotOpponentInput,
  RankedHumanScoreInput,
  RankedMatchScoringPayload,
  UnrankedOnlineOfflineEntry,
  UnrankedOnlineOfflinePayload,
} from './auth/statsStore';
import { getServerGameAdapter, isServerGameRegistered } from './games/registry';
import {
  constantTimeEqual,
  createCryptoRng,
  generateSessionToken,
  isValidReclaimSecret,
  isValidRoomCode,
  isValidUserId,
  normalizePlayerNameKey,
  sanitizePlayerName,
  sliceCodePoints,
  stripUnsafeUnicode,
} from './security';

export {
  BID_PAUSE_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  PREMOVE_ACTION_DELAY_MS,
  normalizeBiscaRules as normalizeRules,
  sanitizeBiscaMatchForViewer as sanitizeMatchForViewer,
};
export type { RoomMatchState, RoomRules };
export const HOST_DISCONNECT_FAILOVER_MS = 15_000;
export const HOST_STALE_FAILOVER_MS = 10_000;
export const HEARTBEAT_PROBE_MS = 12_000;
export const HEARTBEAT_STALE_MS = 12_000;
export const EMPTY_ROOM_CLEANUP_MS = 10 * 60_000;
export const IDLE_ROOM_TTL_MS = 10 * 60_000;
export { MAX_REACTIONS_PER_ROUND };
export const MAX_HUMAN_REACTIONS_PER_HAND = MAX_REACTIONS_PER_ROUND;
export const NUDGE_ELIGIBLE_AFTER_MS = 10_000;
export const NUDGE_COOLDOWN_MS = 10_000;
const MAX_TRACKED_AUX_MAP_ENTRIES = 64;

function pruneRecordToLimit<T>(record: Record<string, T>, maxEntries: number): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.length <= maxEntries) return record;
  const trimmed: Record<string, T> = {};
  for (const k of keys.slice(-maxEntries)) {
    trimmed[k] = record[k];
  }
  return trimmed;
}

const BOT_CREW_NAMES = [
  'Jack Sparrow',
  'Davy Jones',
  'Barbossa',
  'Will Turner',
  'Pintel',
  'Ragetti',
  'Cotton',
] as const;

export const MAX_LOBBY_KICKS_BEFORE_BAN = 3;

export interface ServerRoomState {
  roomCode: string;
  hostUid: string;
  hostName: string;
  status: 'LOBBY' | 'PLAYING';
  /** Missing on rooms persisted before multi-game support: treat as 'bisca'. */
  gameType?: GameType;
  memberUids: string[];
  lobbyPlayers: LobbyPlayer[];
  /** Room uid -> public account userId for Google-authenticated players. */
  verifiedAccountsByUid?: Record<string, string>;
  /** Room uids belonging to verified Creator account(s) (purely cosmetic). */
  creatorUids?: string[];
  /** Room uid -> permanent One Piece pirate title code for the active room gameType (purely cosmetic). */
  playerTitlesByUid?: Record<string, PirateTitleCode>;
  /** Room uid -> cosmetic pirate avatar ID (verified server-side). */
  playerAvatarsByUid?: Record<string, AvatarId>;
  /** Server-private map of room uid -> independent pirate titles per gameType (used when switching gameType in lobby). */
  playerTitlesByGameByUid?: Record<string, Partial<Record<GameType, PirateTitleCode>>>;
  /** Server-private snapshot of active per-profile special rules by room uid. */
  memberSpecialRulesByUid?: Record<string, SpecialRuleId[]>;
  /** Server-private per-seat D1 rating snapshot (`elo` + `gamesPlayed`) captured at match start. */
  playerRatingsByUid?: Record<string, { elo: number; gamesPlayed: number }>;
  /** Ranked-match snapshot captured at match start (decides ELO/leaderboard eligibility). */
  matchRanked?: boolean;
  matchParticipants?: Record<string, { accountUserId?: string; isInitialBot: boolean }>;
  matchAbandonVerdicts?: Record<string, AbandonVerdict>;
  matchResultRecorded?: boolean;
  /** Per-seat ELO delta captured after D1 commits a ranked match result (room uid -> delta). */
  matchEloUpdates?: Record<string, RealtimePlayerEloDelta>;
  rules: RoomRules;
  match: RoomMatchState | null;
  memberTokens: Record<string, string>;
  memberSecrets?: Record<string, string>;
  pushTokens?: Record<string, string>;
  playerPings: Record<string, number>;
  offlineUids: string[];
  kickedUids: string[];
  kickStrikes: Record<string, number>;
  pastLobbyMembers: Record<string, string>;
  rematchReadyUids: string[];
  reactions: Record<string, RealtimeRoomReaction>;
  reactionUsageKey?: string;
  reactionCountsByUid?: Record<string, number>;
  botReaction?: RealtimeBotReaction;
  messages: RealtimeChatMessage[];
  chatMeta: RoomChatMetaSnapshot | null;
  lastChatSentAtByUid: Record<string, number>;
  recentChatSentAtByUid?: Record<string, number[]>;
  createdAt: number;
  updatedAt: number;
  matchSeq?: number;
  // Server-authoritative schedulers
  bidPauseUntil: number | null;
  turnStartedAt?: number | null;
  turnDeadlineAt: number | null;
  trickAdvanceAt: number | null;
  roundSummaryLockedUntil?: number | null;
  nextBotActionAt: number | null;
  hostFailoverAt: number | null;
  impatientReactionAt: number | null;
  impatientTurnKey: string | null;
  activeTurnKey?: string | null;
  lastNudgeAt?: number | null;
  nextBeersAt: number | null;
  lastManualRoundByBot: Record<string, number>;
  lastTrickAwardCount: number;
  lastTrickReactionKey: string | null;
  allDisconnectedSince: number | null;
}

export interface TurnNudgeEvent {
  targetUid: string;
  targetName: string;
  fromUid: string;
  fromName: string;
  sentAt: number;
}

export interface ChatReactionUpdateEvent {
  messageId: string;
  reactions: Record<string, string[]>;
  actorUid: string;
  targetSenderUid: string;
  added: boolean;
  sentAt: number;
}

export interface RoomActionOutcome {
  ok: true;
  state: ServerRoomState | null; // null => room closed & should be destroyed
  broadcastState?: boolean;
  kickedUid?: string;
  kickedReason?: string;
  kickedCanRejoin?: boolean;
  kickedCount?: number;
  convertedUid?: string;
  closedReason?: string;
  newChatMessage?: RealtimeChatMessage;
  updatedChatReaction?: ChatReactionUpdateEvent;
  nudgeEvent?: TurnNudgeEvent;
  extraPushAlerts?: RoomPushAlertIntent[];
  soloAbandonPenaltyPayload?: RankedMatchScoringPayload;
}

export interface RoomActionFailure {
  ok: false;
  code:
    | 'INVALID_CODE'
    | 'NOT_FOUND'
    | 'ALREADY_STARTED'
    | 'ROOM_FULL'
    | 'KICKED'
    | 'DUPLICATE_NAME'
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'INVALID_ACTION'
    | 'COOLDOWN';
  message: string;
  httpStatus?: number;
}

export type RoomResult = RoomActionOutcome | RoomActionFailure;

function hasDuplicateName(
  players: readonly LobbyPlayer[],
  candidateName: string,
  selfUid?: string
): boolean {
  const key = normalizePlayerNameKey(candidateName);
  if (!key) return false;
  return players.some((p) => p.id !== selfUid && normalizePlayerNameKey(p.name) === key);
}

function pickNextServerBotName(existing: readonly LobbyPlayer[], preferredName?: string): string {
  const used = new Set(existing.map((p) => normalizePlayerNameKey(p.name)));
  if (preferredName) {
    const clean = sanitizePlayerName(preferredName, '');
    if (clean && !used.has(normalizePlayerNameKey(clean))) {
      return clean;
    }
  }
  const hasPintel = used.has('pintel');
  const hasRagetti = used.has('ragetti');
  if (hasPintel && !hasRagetti) return 'Ragetti';
  if (hasRagetti && !hasPintel) return 'Pintel';

  const available = BOT_CREW_NAMES.filter((name) => !used.has(normalizePlayerNameKey(name)));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }
  let counter = existing.length + 1;
  while (used.has(`corsaro ${counter}`)) {
    counter += 1;
  }
  return `Corsaro ${counter}`;
}

export function getRoomMemberDisplayName(
  state: ServerRoomState,
  uid: string,
  fallback: string = 'Pirata'
): string {
  const fromLobby = state.lobbyPlayers.find((p) => p.id === uid)?.name;
  if (fromLobby) return fromLobby;
  if (state.match) {
    const adapter = getServerGameAdapter(state.gameType);
    const fromMatch = adapter.getPlayers(state.match).find((p) => p.id === uid)?.name;
    if (fromMatch) return fromMatch;
  }
  return fallback;
}

export function refreshMatchSchedules(
  state: ServerRoomState,
  nowMs: number,
  prevPhase?: string,
  prevRoundIndex?: number
): void {
  const match = state.match;
  if (state.status !== 'PLAYING' || !match) {
    state.bidPauseUntil = null;
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.trickAdvanceAt = null;
    state.nextBotActionAt = null;
    state.impatientReactionAt = null;
    state.impatientTurnKey = null;
    state.activeTurnKey = null;
    state.nextBeersAt = null;
    return;
  }
  const adapter = getServerGameAdapter(state.gameType);
  adapter.refreshMatchSchedules(match, state, nowMs, prevPhase, prevRoundIndex);
}

function resolveVerifiedTitlesByGame(
  rawMap: Partial<Record<GameType, PirateTitleCode>> | null | undefined,
  legacyTitleCode: PirateTitleCode | null | undefined,
  activeGameType: GameType
): Partial<Record<GameType, PirateTitleCode>> {
  if (rawMap !== undefined && rawMap !== null) {
    const clean: Partial<Record<GameType, PirateTitleCode>> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (isGameType(k) && isPirateTitleCode(v)) {
        clean[k] = v;
      }
    }
    return clean;
  }
  if (isPirateTitleCode(legacyTitleCode)) {
    return { [activeGameType]: legacyTitleCode };
  }
  return {};
}

function syncRoomTitlesForActiveGame(state: ServerRoomState): void {
  const activeGameType = getServerGameAdapter(state.gameType).gameType;
  const byGameByUid = state.playerTitlesByGameByUid ?? {};
  const nextTitles: Record<string, PirateTitleCode> = {};
  for (const uid of state.memberUids) {
    const code = byGameByUid[uid]?.[activeGameType];
    if (code && isPirateTitleCode(code)) {
      nextTitles[uid] = code;
    }
  }
  state.playerTitlesByUid = nextTitles;
  state.lobbyPlayers = state.lobbyPlayers.map((p) => {
    if (p.isBot) return p;
    const nextTitle = nextTitles[p.id];
    if (nextTitle) return { ...p, titleCode: nextTitle };
    if (!p.titleCode) return p;
    const copy = { ...p };
    delete copy.titleCode;
    return copy;
  });
}

export function createInitialRoomState(params: {
  roomCode: string;
  hostUid: string;
  hostName: string;
  gameType?: GameType;
  rules?: Partial<RoomRules>;
  reclaimSecret?: string | null;
  accountUserId?: string | null;
  specialRules?: readonly SpecialRuleId[] | null;
  isCreator?: boolean;
  titleCode?: PirateTitleCode | null;
  titlesByGame?: Partial<Record<GameType, PirateTitleCode>> | null;
  avatarId?: AvatarId | null;
  nowMs?: number;
}): { state: ServerRoomState; sessionToken: string } {
  const nowMs = params.nowMs ?? Date.now();
  const cleanName = sanitizePlayerName(params.hostName, 'Capitano');
  const adapter = getServerGameAdapter(params.gameType);
  const normalizedRules = adapter.normalizeRules(params.rules);
  const sessionToken = generateSessionToken();
  const memberSecrets: Record<string, string> = {};
  if (isValidReclaimSecret(params.reclaimSecret)) {
    memberSecrets[params.hostUid] = params.reclaimSecret;
  }
  const verifiedAccountId =
    typeof params.accountUserId === 'string' && params.accountUserId.trim().length > 0
      ? params.accountUserId.trim()
      : undefined;
  const cleanSpecialRules = (params.specialRules ?? []).filter(isSpecialRuleId);
  const verifiedCreator = Boolean(verifiedAccountId && params.isCreator === true);
  const verifiedTitlesMap = verifiedAccountId
    ? resolveVerifiedTitlesByGame(params.titlesByGame, params.titleCode, adapter.gameType)
    : undefined;
  const verifiedTitleCode = verifiedTitlesMap?.[adapter.gameType];
  const verifiedAvatarId =
    verifiedAccountId && isValidAvatarId(params.avatarId) ? params.avatarId : undefined;

  const state: ServerRoomState = {
    roomCode: params.roomCode,
    hostUid: params.hostUid,
    hostName: cleanName,
    status: 'LOBBY',
    gameType: adapter.gameType,
    memberUids: [params.hostUid],
    lobbyPlayers: [
      {
        id: params.hostUid,
        name: cleanName,
        isBot: false,
        ...(verifiedAccountId ? { accountUserId: verifiedAccountId } : {}),
        ...(verifiedCreator ? { isCreator: true } : {}),
        ...(verifiedTitleCode ? { titleCode: verifiedTitleCode } : {}),
        ...(verifiedAvatarId ? { avatarId: verifiedAvatarId } : {}),
      },
    ],
    verifiedAccountsByUid: verifiedAccountId ? { [params.hostUid]: verifiedAccountId } : {},
    creatorUids: verifiedCreator ? [params.hostUid] : [],
    playerTitlesByUid: verifiedTitleCode ? { [params.hostUid]: verifiedTitleCode } : {},
    playerTitlesByGameByUid: verifiedTitlesMap ? { [params.hostUid]: verifiedTitlesMap } : {},
    playerAvatarsByUid: verifiedAvatarId ? { [params.hostUid]: verifiedAvatarId } : {},
    memberSpecialRulesByUid:
      verifiedAccountId && cleanSpecialRules.length > 0
        ? { [params.hostUid]: cleanSpecialRules }
        : {},
    rules: normalizedRules,
    match: null,
    memberTokens: { [params.hostUid]: sessionToken },
    memberSecrets,
    pushTokens: {},
    playerPings: { [params.hostUid]: nowMs },
    offlineUids: [],
    kickedUids: [],
    kickStrikes: {},
    pastLobbyMembers: { [params.hostUid]: cleanName },
    rematchReadyUids: [],
    reactions: {},
    reactionUsageKey: '',
    reactionCountsByUid: {},
    messages: [],
    chatMeta: null,
    lastChatSentAtByUid: {},
    createdAt: nowMs,
    updatedAt: nowMs,
    matchSeq: 0,
    bidPauseUntil: null,
    turnStartedAt: null,
    turnDeadlineAt: null,
    trickAdvanceAt: null,
    roundSummaryLockedUntil: null,
    nextBotActionAt: null,
    hostFailoverAt: null,
    impatientReactionAt: null,
    impatientTurnKey: null,
    activeTurnKey: null,
    lastNudgeAt: null,
    nextBeersAt: null,
    lastManualRoundByBot: {},
    lastTrickAwardCount: 0,
    lastTrickReactionKey: null,
    allDisconnectedSince: null,
  };

  return { state, sessionToken };
}

export function verifyMemberToken(
  state: ServerRoomState | null,
  uid: string,
  token: string | null | undefined
): boolean {
  if (!state || !token || !isValidUserId(uid)) return false;
  if (!state.memberUids.includes(uid)) return false;
  if (state.kickedUids.includes(uid)) return false;
  const expected = state.memberTokens[uid];
  if (!expected) return false;
  return constantTimeEqual(expected, token);
}

export function joinOrRejoinRoom(params: {
  state: ServerRoomState | null;
  uid: string;
  playerName: string;
  existingToken?: string | null;
  reclaimSecret?: string | null;
  accountUserId?: string | null;
  specialRules?: readonly SpecialRuleId[] | null;
  isCreator?: boolean;
  titleCode?: PirateTitleCode | null;
  titlesByGame?: Partial<Record<GameType, PirateTitleCode>> | null;
  avatarId?: AvatarId | null;
  nicknameReservedByAccount?: boolean;
  nowMs?: number;
}): { ok: true; state: ServerRoomState; sessionToken: string } | RoomActionFailure {
  const { state, uid, playerName, existingToken, reclaimSecret } = params;
  const nowMs = params.nowMs ?? Date.now();
  const verifiedAccountId =
    typeof params.accountUserId === 'string' && params.accountUserId.trim().length > 0
      ? params.accountUserId.trim()
      : undefined;
  const cleanSpecialRules = (params.specialRules ?? []).filter(isSpecialRuleId);
  const verifiedCreator = Boolean(verifiedAccountId && params.isCreator === true);
  const activeGameType: GameType = state ? getServerGameAdapter(state.gameType).gameType : 'bisca';
  const verifiedTitlesMap = verifiedAccountId
    ? resolveVerifiedTitlesByGame(params.titlesByGame, params.titleCode, activeGameType)
    : undefined;
  const verifiedTitleCode = verifiedTitlesMap?.[activeGameType];
  const verifiedAvatarId =
    verifiedAccountId && isValidAvatarId(params.avatarId) ? params.avatarId : undefined;
  if (!state) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: 'Nessuna stanza trovata con questo codice. Controlla il codice o chiedi al capitano di crearla.',
      httpStatus: 404,
    };
  }
  if (!isValidUserId(uid)) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Sessione giocatore non valida.',
      httpStatus: 401,
    };
  }

  const cleanName = sanitizePlayerName(playerName, 'Corsaro');
  if (state.kickedUids.includes(uid)) {
    return {
      ok: false,
      code: 'KICKED',
      message: `Sei stato rimosso ${MAX_LOBBY_KICKS_BEFORE_BAN} volte dalla stanza ${state.roomCode} dal capitano e non puoi più rientrare.`,
      httpStatus: 403,
    };
  }

  if (state.memberUids.includes(uid)) {
    const adapter = getServerGameAdapter(state.gameType);
    // Existing member rejoining
    if (state.status === 'PLAYING') {
      if (!state.match || adapter.isGameOver(state.match)) {
        return {
          ok: false,
          code: 'ALREADY_STARTED',
          message: `La partita nella stanza ${state.roomCode} è già terminata.`,
          httpStatus: 409,
        };
      }
      const seat = adapter.getPlayers(state.match).find((p) => p.id === uid);
      if (!seat || seat.isBot) {
        return {
          ok: false,
          code: 'ALREADY_STARTED',
          message: `La partita nella stanza ${state.roomCode} è già in corso e il tuo posto è stato affidato a un bot.`,
          httpStatus: 409,
        };
      }
    } else if (!state.lobbyPlayers.some((p) => p.id === uid && !p.isBot)) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Il tuo posto nella stanza ${state.roomCode} non è più disponibile.`,
        httpStatus: 404,
      };
    }

    const tokenMatches = Boolean(
      existingToken &&
        state.memberTokens[uid] &&
        constantTimeEqual(state.memberTokens[uid], existingToken)
    );
    const storedSecret = state.memberSecrets?.[uid];
    const secretMatches = Boolean(
      storedSecret &&
        isValidReclaimSecret(reclaimSecret) &&
        constantTimeEqual(storedSecret, reclaimSecret)
    );
    const seatIsOffline = state.offlineUids.includes(uid);
    const existingSeatName = getRoomMemberDisplayName(state, uid, '');
    const nameMatchesSeat =
      normalizePlayerNameKey(existingSeatName) === normalizePlayerNameKey(cleanName);

    // Proof of seat ownership:
    // 1. Valid in-memory session token, OR
    // 2. Matching private device reclaimSecret (never broadcast to other players), OR
    // 3. Legacy fallback ONLY when no reclaimSecret was ever registered AND seat is offline with matching name.
    const authorized =
      tokenMatches ||
      secretMatches ||
      (!storedSecret && seatIsOffline && nameMatchesSeat);

    if (!authorized) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Sessione non autorizzata per questo posto.',
        httpStatus: 403,
      };
    }

    if (!storedSecret && isValidReclaimSecret(reclaimSecret)) {
      state.memberSecrets = {
        ...(state.memberSecrets ?? {}),
        [uid]: reclaimSecret,
      };
    }

    const nextToken = tokenMatches && existingToken ? existingToken : generateSessionToken();
    state.memberTokens[uid] = nextToken;
    state.offlineUids = state.offlineUids.filter((id) => id !== uid);
    state.playerPings[uid] = nowMs;
    state.allDisconnectedSince = null;
    if (verifiedAccountId) {
      state.verifiedAccountsByUid = {
        ...(state.verifiedAccountsByUid ?? {}),
        [uid]: verifiedAccountId,
      };
      const nextCreatorUids = (state.creatorUids ?? []).filter((id) => id !== uid);
      if (verifiedCreator) {
        nextCreatorUids.push(uid);
      }
      state.creatorUids = nextCreatorUids;
      const nextTitles = { ...(state.playerTitlesByUid ?? {}) };
      if (verifiedTitleCode) {
        nextTitles[uid] = verifiedTitleCode;
      } else {
        delete nextTitles[uid];
      }
      state.playerTitlesByUid = nextTitles;
      state.playerTitlesByGameByUid = {
        ...(state.playerTitlesByGameByUid ?? {}),
        [uid]: verifiedTitlesMap ?? {},
      };
      const nextAvatars = { ...(state.playerAvatarsByUid ?? {}) };
      if (verifiedAvatarId) {
        nextAvatars[uid] = verifiedAvatarId;
      } else {
        delete nextAvatars[uid];
      }
      state.playerAvatarsByUid = nextAvatars;
      state.lobbyPlayers = state.lobbyPlayers.map((p) => {
        if (p.id !== uid || p.isBot) return p;
        const nextPlayer: LobbyPlayer = { ...p, accountUserId: verifiedAccountId };
        if (verifiedCreator) nextPlayer.isCreator = true;
        else delete nextPlayer.isCreator;
        if (verifiedTitleCode) nextPlayer.titleCode = verifiedTitleCode;
        else delete nextPlayer.titleCode;
        if (verifiedAvatarId) nextPlayer.avatarId = verifiedAvatarId;
        else delete nextPlayer.avatarId;
        return nextPlayer;
      });
      if (cleanSpecialRules.length > 0) {
        state.memberSpecialRulesByUid = {
          ...(state.memberSpecialRulesByUid ?? {}),
          [uid]: cleanSpecialRules,
        };
      } else if (state.memberSpecialRulesByUid && uid in state.memberSpecialRulesByUid) {
        delete state.memberSpecialRulesByUid[uid];
      }
    }
    if (state.hostUid === uid) {
      state.hostFailoverAt = null;
    }
    state.updatedAt = nowMs;
    return { ok: true, state, sessionToken: nextToken };
  }

  if (state.status !== 'LOBBY') {
    return {
      ok: false,
      code: 'ALREADY_STARTED',
      message: `La partita nella stanza ${state.roomCode} è già iniziata.`,
      httpStatus: 409,
    };
  }

  if (state.memberUids.length >= 8 || state.lobbyPlayers.length >= 8) {
    return {
      ok: false,
      code: 'ROOM_FULL',
      message: `La stanza ${state.roomCode} è già al completo (8/8 pirati).`,
      httpStatus: 409,
    };
  }

  if (params.nicknameReservedByAccount && !verifiedAccountId) {
    return {
      ok: false,
      code: 'DUPLICATE_NAME',
      message: `Il nickname "${cleanName}" appartiene a un account registrato. Scegli un altro nome o accedi con Google!`,
      httpStatus: 409,
    };
  }

  if (verifiedAccountId) {
    const duplicateAccountUid = Object.entries(state.verifiedAccountsByUid ?? {}).find(
      ([memberUid, accId]) =>
        memberUid !== uid &&
        accId === verifiedAccountId &&
        state.memberUids.includes(memberUid)
    );
    if (duplicateAccountUid) {
      return {
        ok: false,
        code: 'DUPLICATE_NAME',
        message: 'Il tuo account è già presente in questa stanza su un altro dispositivo o scheda.',
        httpStatus: 409,
      };
    }
  }

  if (hasDuplicateName(state.lobbyPlayers, cleanName, uid)) {
    return {
      ok: false,
      code: 'DUPLICATE_NAME',
      message: `Nella stanza ${state.roomCode} c’è già un giocatore o bot con il nome "${cleanName}". Scegli un altro nome!`,
      httpStatus: 409,
    };
  }

  const sessionToken = generateSessionToken();
  state.memberUids = [...state.memberUids, uid];
  state.lobbyPlayers = [
    ...state.lobbyPlayers,
    {
      id: uid,
      name: cleanName,
      isBot: false,
      ...(verifiedAccountId ? { accountUserId: verifiedAccountId } : {}),
      ...(verifiedCreator ? { isCreator: true } : {}),
      ...(verifiedTitleCode ? { titleCode: verifiedTitleCode } : {}),
      ...(verifiedAvatarId ? { avatarId: verifiedAvatarId } : {}),
    },
  ];
  if (verifiedAccountId) {
    state.verifiedAccountsByUid = {
      ...(state.verifiedAccountsByUid ?? {}),
      [uid]: verifiedAccountId,
    };
    if (verifiedCreator) {
      const existingCreators = state.creatorUids ?? [];
      if (!existingCreators.includes(uid)) {
        state.creatorUids = [...existingCreators, uid];
      }
    }
    state.playerTitlesByGameByUid = {
      ...(state.playerTitlesByGameByUid ?? {}),
      [uid]: verifiedTitlesMap ?? {},
    };
    if (verifiedTitleCode) {
      state.playerTitlesByUid = {
        ...(state.playerTitlesByUid ?? {}),
        [uid]: verifiedTitleCode,
      };
    }
    if (verifiedAvatarId) {
      state.playerAvatarsByUid = {
        ...(state.playerAvatarsByUid ?? {}),
        [uid]: verifiedAvatarId,
      };
    }
    if (cleanSpecialRules.length > 0) {
      state.memberSpecialRulesByUid = {
        ...(state.memberSpecialRulesByUid ?? {}),
        [uid]: cleanSpecialRules,
      };
    }
  }
  state.pastLobbyMembers = pruneRecordToLimit(
    {
      ...(state.pastLobbyMembers ?? {}),
      [uid]: cleanName,
    },
    MAX_TRACKED_AUX_MAP_ENTRIES
  );
  state.memberTokens[uid] = sessionToken;
  if (isValidReclaimSecret(reclaimSecret)) {
    state.memberSecrets = {
      ...(state.memberSecrets ?? {}),
      [uid]: reclaimSecret,
    };
  }
  state.playerPings[uid] = nowMs;
  state.offlineUids = state.offlineUids.filter((id) => id !== uid);
  state.allDisconnectedSince = null;
  state.updatedAt = nowMs;
  return { ok: true, state, sessionToken };
}

export function evaluateRejoinStatus(
  state: ServerRoomState | null,
  uid: string
): RejoinStatusHttpResponse {
  if (!state) {
    return { eligible: false, reason: 'missing' };
  }
  if (state.kickedUids.includes(uid)) {
    return { eligible: false, reason: 'kicked' };
  }
  if (state.status === 'PLAYING') {
    const adapter = getServerGameAdapter(state.gameType);
    if (!state.memberUids.includes(uid)) {
      return { eligible: false, reason: 'not-member' };
    }
    if (!state.match || adapter.isGameOver(state.match)) {
      return { eligible: false, reason: 'game-over' };
    }
    const players = adapter.getPlayers(state.match);
    const seat = players.find((p) => p.id === uid);
    if (!seat) return { eligible: false, reason: 'not-member' };
    if (seat.isBot) return { eligible: false, reason: 'replaced-by-bot' };
    return {
      eligible: true,
      roomCode: state.roomCode,
      status: 'PLAYING',
      playerName: seat.name,
      playerCount: players.length,
      roundNumber: adapter.getRoundIndex(state.match) + 1,
    };
  }

  const lobbySeat = state.lobbyPlayers.find((p) => p.id === uid && !p.isBot);
  if (lobbySeat) {
    return {
      eligible: true,
      roomCode: state.roomCode,
      status: 'LOBBY',
      playerName: lobbySeat.name,
      playerCount: state.lobbyPlayers.length,
      roundNumber: 0,
    };
  }

  // Before the 3rd kick strike, any player who previously entered this lobby
  // (whether they left voluntarily or were kicked 1–2 times) can quick-rejoin while a seat is open.
  const pastName = state.pastLobbyMembers?.[uid];
  if (pastName && state.lobbyPlayers.length < 8) {
    return {
      eligible: true,
      roomCode: state.roomCode,
      status: 'LOBBY',
      playerName: pastName,
      playerCount: state.lobbyPlayers.length,
      roundNumber: 0,
    };
  }

  return { eligible: false, reason: 'not-member' };
}

function isEligibleHumanHostCandidate(state: ServerRoomState, uid: string): boolean {
  if (!state.memberUids.includes(uid) || state.kickedUids.includes(uid)) return false;
  if (state.status === 'PLAYING' && state.match) {
    const adapter = getServerGameAdapter(state.gameType);
    const seat = adapter.getPlayers(state.match).find((p) => p.id === uid);
    return Boolean(seat && !seat.isBot);
  }
  return state.lobbyPlayers.some((p) => p.id === uid && !p.isBot);
}

function pickNextOnlineHostUid(
  state: ServerRoomState,
  connectedUids: ReadonlySet<string>,
  excludeUid: string
): string | null {
  const candidates = state.memberUids.filter(
    (uid) => uid !== excludeUid && isEligibleHumanHostCandidate(state, uid)
  );
  const isOnline = (uid: string) =>
    connectedUids.has(uid) && !state.offlineUids.includes(uid);

  if (state.status === 'PLAYING' && state.match) {
    const adapter = getServerGameAdapter(state.gameType);
    const matchPlayers = adapter.getPlayers(state.match);
    const activeOnline = candidates.find((uid) => {
      if (!isOnline(uid)) return false;
      const seat = matchPlayers.find((p) => p.id === uid);
      return Boolean(seat && !seat.eliminated);
    });
    if (activeOnline) return activeOnline;
  }

  const onlineCandidate = candidates.find(isOnline);
  return onlineCandidate ?? candidates[0] ?? null;
}

function promoteHost(state: ServerRoomState, nextHostUid: string, nowMs: number): void {
  state.hostUid = nextHostUid;
  state.hostName = getRoomMemberDisplayName(state, nextHostUid, 'Capitano');
  state.hostFailoverAt = null;
  state.offlineUids = state.offlineUids.filter((id) => id !== nextHostUid);
  state.playerPings[nextHostUid] = nowMs;
  state.updatedAt = nowMs;
}

export function handleMemberConnected(
  state: ServerRoomState,
  uid: string,
  nowMs: number
): boolean {
  if (!state.memberUids.includes(uid)) return false;
  state.offlineUids = state.offlineUids.filter((id) => id !== uid);
  state.playerPings[uid] = nowMs;
  state.allDisconnectedSince = null;
  if (state.hostUid === uid) {
    state.hostFailoverAt = null;
  } else if (
    state.offlineUids.includes(state.hostUid) &&
    state.hostFailoverAt === null &&
    isEligibleHumanHostCandidate(state, uid)
  ) {
    // Host was already offline with no failover timer (e.g. everyone had briefly dropped); start failover now
    state.hostFailoverAt = nowMs + HOST_DISCONNECT_FAILOVER_MS;
  }
  state.updatedAt = nowMs;
  return true;
}

export function findStaleConnectedUids(
  state: ServerRoomState,
  connectedUids: ReadonlySet<string>,
  nowMs: number
): string[] {
  const stale: string[] = [];
  for (const uid of connectedUids) {
    if (!state.memberUids.includes(uid)) continue;
    const lastPing = state.playerPings[uid] ?? state.updatedAt;
    if (nowMs - lastPing >= HEARTBEAT_STALE_MS) {
      stale.push(uid);
    }
  }
  return stale;
}

export function handleMemberDisconnected(
  state: ServerRoomState,
  uid: string,
  remainingConnectedUids: ReadonlySet<string>,
  nowMs: number,
  failoverDelayMs: number = HOST_DISCONNECT_FAILOVER_MS
): boolean {
  if (!state.memberUids.includes(uid)) return false;
  if (remainingConnectedUids.has(uid)) {
    // Another active tab/socket for the same uid is still connected
    return false;
  }
  let changed = false;
  if (!state.offlineUids.includes(uid)) {
    state.offlineUids = [...state.offlineUids, uid];
    changed = true;
  }
  if (state.hostUid === uid && state.memberUids.length > 1) {
    const hasOtherConnected = state.memberUids.some(
      (id) =>
        id !== uid &&
        remainingConnectedUids.has(id) &&
        isEligibleHumanHostCandidate(state, id)
    );
    if (hasOtherConnected && state.hostFailoverAt === null) {
      state.hostFailoverAt = nowMs + failoverDelayMs;
      changed = true;
    }
  }
  if (remainingConnectedUids.size === 0 && state.allDisconnectedSince === null) {
    state.allDisconnectedSince = nowMs;
    changed = true;
  }
  if (changed) {
    state.updatedAt = nowMs;
  }
  return changed;
}

export function applyClientAction(params: {
  state: ServerRoomState;
  uid: string;
  msg: ClientWsMessage;
  connectedUids: ReadonlySet<string>;
  nowMs?: number;
}): RoomResult {
  const { state, uid, msg, connectedUids } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!state.memberUids.includes(uid) || state.kickedUids.includes(uid)) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Non fai parte di questa stanza.',
    };
  }

  state.playerPings[uid] = nowMs;
  const adapter = getServerGameAdapter(state.gameType);

  switch (msg.type) {
    case 'ping':
    case 'pong':
    case 'sync':
    case 'request_chat':
    case 'register_push_token':
    case 'clear_push_token':
      return { ok: true, state, broadcastState: false };

    case 'set_game_type': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può cambiare il gioco in lobby.',
        };
      }
      if (!isGameType(msg.gameType) || !isServerGameRegistered(msg.gameType)) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'Questo gioco non è ancora disponibile.',
        };
      }
      const nextAdapter = getServerGameAdapter(msg.gameType);
      if (state.lobbyPlayers.length > nextAdapter.maxPlayers) {
        const humans = state.lobbyPlayers.filter((p) => !p.isBot);
        const bots = state.lobbyPlayers.filter((p) => p.isBot);
        if (humans.length === 1 && bots.length > 0 && humans.length <= nextAdapter.maxPlayers) {
          const targetBots = Math.max(0, nextAdapter.maxPlayers - humans.length);
          state.lobbyPlayers = [...humans, ...bots.slice(0, targetBots)];
        } else {
          const seatCheck = getGameSeatEligibility(msg.gameType, state.lobbyPlayers.length);
          return {
            ok: false,
            code: 'INVALID_ACTION',
            message: seatCheck.reason ?? 'Numero di giocatori non compatibile con questo gioco.',
          };
        }
      }
      if (state.gameType === nextAdapter.gameType) {
        return { ok: true, state, broadcastState: false };
      }
      state.gameType = nextAdapter.gameType;
      state.rules = nextAdapter.adjustRulesForLobbyCount(
        nextAdapter.normalizeRules(undefined),
        state.lobbyPlayers.length
      );
      syncRoomTitlesForActiveGame(state);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'update_rules': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può modificare le regole in lobby.',
        };
      }
      state.rules = adapter.normalizeRules(msg.rules);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'add_bot': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può aggiungere bot in lobby.',
        };
      }
      if (state.lobbyPlayers.length >= 8) {
        return {
          ok: false,
          code: 'ROOM_FULL',
          message: 'La stanza ha già raggiunto il massimo di 8 pirati.',
        };
      }
      const botName = pickNextServerBotName(
        state.lobbyPlayers,
        typeof msg.botName === 'string' ? msg.botName : undefined
      );
      state.lobbyPlayers = [
        ...state.lobbyPlayers,
        { id: `bot-${nowMs}-${Math.floor(Math.random() * 10000)}`, name: botName, isBot: true },
      ];
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'remove_player': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può rimuovere giocatori in lobby.',
        };
      }
      const targetId = msg.targetId;
      if (!targetId || targetId === state.hostUid) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Giocatore non valido.' };
      }
      const target = state.lobbyPlayers.find((p) => p.id === targetId);
      if (!target) {
        return { ok: true, state, broadcastState: false };
      }
      state.lobbyPlayers = state.lobbyPlayers.filter((p) => p.id !== targetId);
      state.rules = adapter.adjustRulesForLobbyCount(state.rules, state.lobbyPlayers.length);
      let kickedUid: string | undefined;
      let kickedReason: string | undefined;
      let kickedCanRejoin: boolean | undefined;
      let kickedCount: number | undefined;
      if (!target.isBot) {
        state.memberUids = state.memberUids.filter((id) => id !== targetId);
        state.offlineUids = state.offlineUids.filter((id) => id !== targetId);
        state.rematchReadyUids = state.rematchReadyUids.filter((id) => id !== targetId);
        delete state.playerPings[targetId];
        delete state.reactions[targetId];
        delete state.memberTokens[targetId];
        if (state.memberSecrets) {
          delete state.memberSecrets[targetId];
        }
        if (state.pushTokens) {
          delete state.pushTokens[targetId];
        }
        if (state.verifiedAccountsByUid) {
          delete state.verifiedAccountsByUid[targetId];
        }
        if (state.creatorUids) {
          state.creatorUids = state.creatorUids.filter((id) => id !== targetId);
        }
        if (state.playerTitlesByUid) {
          delete state.playerTitlesByUid[targetId];
        }
        if (state.playerTitlesByGameByUid) {
          delete state.playerTitlesByGameByUid[targetId];
        }
        if (state.playerAvatarsByUid) {
          delete state.playerAvatarsByUid[targetId];
        }
        if (state.memberSpecialRulesByUid) {
          delete state.memberSpecialRulesByUid[targetId];
        }
        if (state.playerRatingsByUid) {
          delete state.playerRatingsByUid[targetId];
        }
        state.pastLobbyMembers = pruneRecordToLimit(
          {
            ...(state.pastLobbyMembers ?? {}),
            [targetId]: target.name,
          },
          MAX_TRACKED_AUX_MAP_ENTRIES
        );
        const strikesMap = state.kickStrikes ?? {};
        const nextStrikes = (strikesMap[targetId] ?? 0) + 1;
        state.kickStrikes = pruneRecordToLimit(
          {
            ...strikesMap,
            [targetId]: nextStrikes,
          },
          MAX_TRACKED_AUX_MAP_ENTRIES
        );
        kickedUid = targetId;
        kickedCount = nextStrikes;
        if (nextStrikes >= MAX_LOBBY_KICKS_BEFORE_BAN) {
          if (!state.kickedUids.includes(targetId)) {
            state.kickedUids = [...state.kickedUids.slice(-31), targetId];
          }
          kickedCanRejoin = false;
          kickedReason = `Sei stato rimosso ${MAX_LOBBY_KICKS_BEFORE_BAN} volte dalla stanza dal capitano e non puoi più rientrare.`;
        } else {
          kickedCanRejoin = true;
          kickedReason =
            nextStrikes === 1
              ? 'Sei stato rimosso dalla stanza dal capitano (1° avviso: puoi ancora rientrare).'
              : 'Sei stato rimosso dalla stanza dal capitano (2° avviso: alla prossima rimozione non potrai più rientrare).';
        }
      }
      state.updatedAt = nowMs;
      return {
        ok: true,
        state,
        broadcastState: true,
        kickedUid,
        kickedReason,
        kickedCanRejoin,
        kickedCount,
      };
    }

    case 'start_match':
    case 'restart_match': {
      if (state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può avviare la partita.',
        };
      }
      const startValidation = adapter.validateStart(state.lobbyPlayers, state.rules);
      if (!startValidation.ok) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: startValidation.message,
        };
      }
      if (
        state.status === 'PLAYING' &&
        state.match &&
        adapter.isGameOver(state.match) &&
        getPendingRematchPlayerIds(
          adapter.getPlayers(state.match),
          state.hostUid,
          state.offlineUids,
          state.rematchReadyUids
        ).length > 0
      ) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'Aspetta che tutta la ciurma sia pronta per la rivincita.',
        };
      }
      const soloAbandonPenaltyPayload =
        state.status === 'PLAYING' && state.match && !adapter.isGameOver(state.match)
          ? buildSoloAbandonPenaltyPayload(state) ?? undefined
          : undefined;
      const resolvedRules = adapter.resolveRulesForMatchStart(
        state.rules,
        state.lobbyPlayers.length
      );
      const participantsSnapshot: Record<string, { accountUserId?: string; isInitialBot: boolean }> = {};
      const specialRulesSnapshot: Record<string, SpecialRuleId[]> = {};
      let verifiedHumansCount = 0;
      let initialBotsCount = 0;
      for (const p of state.lobbyPlayers) {
        if (p.isBot) {
          initialBotsCount += 1;
          participantsSnapshot[p.id] = { isInitialBot: true };
        } else {
          const accountUserId = state.verifiedAccountsByUid?.[p.id] ?? p.accountUserId;
          if (accountUserId) {
            verifiedHumansCount += 1;
            const memberRules = (state.memberSpecialRulesByUid?.[p.id] ?? []).filter(isSpecialRuleId);
            if (memberRules.length > 0) {
              specialRulesSnapshot[p.id] = memberRules;
            }
          }
          participantsSnapshot[p.id] = {
            ...(accountUserId ? { accountUserId } : {}),
            isInitialBot: false,
          };
        }
      }
      const hasInitialBots = initialBotsCount > 0;
      const isRankedMatch =
        (!hasInitialBots || adapter.isBotDifficultyRanked(resolvedRules)) &&
        (verifiedHumansCount >= 2 ||
          (verifiedHumansCount === 1 && initialBotsCount >= RANKED_SOLO_MIN_BOTS));

      state.rules = resolvedRules;
      state.status = 'PLAYING';
      state.matchSeq = (state.matchSeq ?? 0) + 1;
      state.matchRanked = isRankedMatch;
      state.matchParticipants = participantsSnapshot;
      state.matchAbandonVerdicts = {};
      state.matchResultRecorded = false;
      state.matchEloUpdates = undefined;
      state.rematchReadyUids = [];
      state.reactions = {};
      state.reactionCountsByUid = {};
      state.botReaction = undefined;
      state.lastManualRoundByBot = {};
      state.lastTrickAwardCount = 0;
      state.lastTrickReactionKey = null;
      state.roundSummaryLockedUntil = null;
      state.impatientTurnKey = null;
      state.activeTurnKey = null;
      state.turnStartedAt = null;
      state.lastNudgeAt = null;
      state.nextBeersAt = null;
      state.match = adapter.createMatch(state.lobbyPlayers, resolvedRules, createCryptoRng(), {
        specialRulesByPlayer:
          Object.keys(specialRulesSnapshot).length > 0 ? specialRulesSnapshot : undefined,
      });
      state.reactionUsageKey = adapter.getReactionScopeKey(state.match);
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return {
        ok: true,
        state,
        broadcastState: true,
        ...(soloAbandonPenaltyPayload ? { soloAbandonPenaltyPayload } : {}),
      };
    }

    case 'return_to_lobby': {
      if (state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può riportare la ciurma in lobby.',
        };
      }
      const soloAbandonPenaltyPayload = buildSoloAbandonPenaltyPayload(state) ?? undefined;
      state.status = 'LOBBY';
      state.match = null;
      state.matchRanked = false;
      state.matchParticipants = undefined;
      state.matchAbandonVerdicts = undefined;
      state.matchResultRecorded = false;
      state.matchEloUpdates = undefined;
      state.rematchReadyUids = [];
      state.reactionUsageKey = '';
      state.reactionCountsByUid = {};
      state.roundSummaryLockedUntil = null;
      state.activeTurnKey = null;
      state.turnStartedAt = null;
      state.lastNudgeAt = null;
      state.offlineUids = state.memberUids.filter((id) => !connectedUids.has(id));
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return {
        ok: true,
        state,
        broadcastState: true,
        ...(soloAbandonPenaltyPayload ? { soloAbandonPenaltyPayload } : {}),
      };
    }

    case 'leave_room': {
      if (state.status !== 'LOBBY') {
        return applyClientAction({
          state,
          uid,
          msg: { type: 'leave_game' },
          connectedUids,
          nowMs,
        });
      }
      const remainingMembers = state.memberUids.filter((id) => id !== uid);
      if (remainingMembers.length === 0) {
        return {
          ok: true,
          state: null,
          closedReason: 'La stanza è stata chiusa dal capitano.',
        };
      }
      const leavingSeat = state.lobbyPlayers.find((p) => p.id === uid && !p.isBot);
      if (leavingSeat) {
        state.pastLobbyMembers = {
          ...(state.pastLobbyMembers ?? {}),
          [uid]: leavingSeat.name,
        };
      }
      state.memberUids = remainingMembers;
      state.lobbyPlayers = state.lobbyPlayers.filter((p) => p.id !== uid);
      state.offlineUids = state.offlineUids.filter((id) => id !== uid);
      state.rematchReadyUids = state.rematchReadyUids.filter((id) => id !== uid);
      delete state.playerPings[uid];
      delete state.reactions[uid];
      delete state.memberTokens[uid];
      if (state.pushTokens) {
        delete state.pushTokens[uid];
      }
      if (state.verifiedAccountsByUid) {
        delete state.verifiedAccountsByUid[uid];
      }
      if (state.creatorUids) {
        state.creatorUids = state.creatorUids.filter((id) => id !== uid);
      }
      if (state.playerTitlesByUid) {
        delete state.playerTitlesByUid[uid];
      }
      if (state.playerTitlesByGameByUid) {
        delete state.playerTitlesByGameByUid[uid];
      }
      if (state.playerAvatarsByUid) {
        delete state.playerAvatarsByUid[uid];
      }
      if (state.memberSpecialRulesByUid) {
        delete state.memberSpecialRulesByUid[uid];
      }
      if (state.playerRatingsByUid) {
        delete state.playerRatingsByUid[uid];
      }
      state.rules = adapter.adjustRulesForLobbyCount(state.rules, state.lobbyPlayers.length);
      if (state.hostUid === uid) {
        const nextHost = pickNextOnlineHostUid(state, connectedUids, uid) ?? remainingMembers[0];
        promoteHost(state, nextHost, nowMs);
      }
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'leave_game': {
      if (state.status !== 'PLAYING') {
        return applyClientAction({
          state,
          uid,
          msg: { type: 'leave_room' },
          connectedUids,
          nowMs,
        });
      }
      if (state.hostUid === uid) {
        const soloAbandonPenaltyPayload = buildSoloAbandonPenaltyPayload(state) ?? undefined;
        state.status = 'LOBBY';
        state.match = null;
        state.matchRanked = false;
        state.matchParticipants = undefined;
        state.matchAbandonVerdicts = undefined;
        state.matchResultRecorded = false;
        state.matchEloUpdates = undefined;
        state.rematchReadyUids = [];
        state.activeTurnKey = null;
        state.turnStartedAt = null;
        state.lastNudgeAt = null;
        refreshMatchSchedules(state, nowMs);
        state.updatedAt = nowMs;
        return {
          ok: true,
          state,
          broadcastState: true,
          ...(soloAbandonPenaltyPayload ? { soloAbandonPenaltyPayload } : {}),
        };
      }
      if (!state.offlineUids.includes(uid)) {
        state.offlineUids = [...state.offlineUids, uid];
      }
      if (state.pushTokens) {
        delete state.pushTokens[uid];
      }
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'convert_to_bot': {
      const match = state.match;
      if (state.status !== 'PLAYING' || !match || state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo il capitano può affidare un posto al bot.',
        };
      }
      if (adapter.isGameOver(match)) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'La partita è già terminata.',
        };
      }
      if (msg.targetPlayerId === state.hostUid) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Non puoi sostituire il capitano.' };
      }
      const targetSeat = adapter.getPlayers(match).find((p) => p.id === msg.targetPlayerId);
      if (!targetSeat || targetSeat.isBot || targetSeat.eliminated) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'Puoi affidare al bot solo un giocatore umano ancora in partita.',
        };
      }
      const isTargetOffline =
        state.offlineUids.includes(msg.targetPlayerId) ||
        !connectedUids.has(msg.targetPlayerId);
      if (!isTargetOffline) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'Puoi affidare al bot solo un giocatore offline.',
        };
      }
      const targetParticipant = state.matchParticipants?.[msg.targetPlayerId];
      const requiresAbandonVerdict = Boolean(
        state.matchRanked && targetParticipant && !targetParticipant.isInitialBot && targetParticipant.accountUserId
      );
      if (requiresAbandonVerdict) {
        if (msg.abandonVerdict !== 'loss' && msg.abandonVerdict !== 'ignore') {
          return {
            ok: false,
            code: 'INVALID_ACTION',
            message: 'Scegli se l’abbandono vale come sconfitta o non conta per la classifica.',
          };
        }
      }
      const next = adapter.convertPlayerToBot(match, msg.targetPlayerId);
      if (next === match) {
        return { ok: true, state, broadcastState: false };
      }
      state.match = next;
      if (requiresAbandonVerdict && msg.abandonVerdict) {
        state.matchAbandonVerdicts = {
          ...(state.matchAbandonVerdicts ?? {}),
          [msg.targetPlayerId]: msg.abandonVerdict,
        };
      }
      if (state.pushTokens) {
        delete state.pushTokens[msg.targetPlayerId];
      }
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true, convertedUid: msg.targetPlayerId };
    }

    case 'toggle_rematch_ready': {
      if (
        state.status !== 'PLAYING' ||
        !state.match ||
        !adapter.isGameOver(state.match)
      ) {
        return { ok: true, state, broadcastState: false };
      }
      const set = new Set(state.rematchReadyUids);
      if (msg.ready) {
        set.add(uid);
      } else {
        set.delete(uid);
      }
      state.rematchReadyUids = Array.from(set);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'send_reaction': {
      const emoji =
        typeof msg.emoji === 'string'
          ? sliceCodePoints(stripUnsafeUnicode(msg.emoji).trim(), 8)
          : '';
      const text =
        typeof msg.text === 'string'
          ? sliceCodePoints(stripUnsafeUnicode(msg.text).trim().replace(/\s+/g, ' '), 40)
          : '';
      if (!emoji || !text) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Reazione non valida.' };
      }
      if (state.status === 'PLAYING' && state.match) {
        const scopeKey = adapter.getReactionScopeKey(state.match);
        if (state.reactionUsageKey !== scopeKey) {
          state.reactionUsageKey = scopeKey;
          state.reactionCountsByUid = {};
        }
        const counts = state.reactionCountsByUid ?? {};
        const used = counts[uid] ?? 0;
        const maxReactions = adapter.maxReactionsPerScope ?? MAX_REACTIONS_PER_ROUND;
        if (used >= maxReactions) {
          const scopeText =
            adapter.gameType === 'briscola_chiamata' ? 'questa presa' : 'questo round';
          return {
            ok: false,
            code: 'COOLDOWN',
            message: `Hai già usato tutte le ${maxReactions} frasi di ${scopeText}.`,
          };
        }
        state.reactionCountsByUid = {
          ...counts,
          [uid]: used + 1,
        };
      }
      state.reactions = {
        ...state.reactions,
        [uid]: { emoji, text, sentAt: nowMs },
      };
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'nudge_turn': {
      const match = state.match;
      if (state.status !== 'PLAYING' || !match) {
        return { ok: true, state, broadcastState: false };
      }
      const target = adapter.getNudgeTarget(match, state, nowMs);
      if (!target || target.playerId === uid) {
        return { ok: true, state, broadcastState: false };
      }
      const turnStartedAt = state.turnStartedAt ?? state.updatedAt;
      if (nowMs - turnStartedAt < NUDGE_ELIGIBLE_AFTER_MS) {
        return {
          ok: false,
          code: 'COOLDOWN',
          message: 'Attendi ancora qualche secondo prima di suonare la campana.',
        };
      }
      if (state.lastNudgeAt && nowMs - state.lastNudgeAt < NUDGE_COOLDOWN_MS) {
        return {
          ok: false,
          code: 'COOLDOWN',
          message: 'La campana è appena stata suonata, attendi un attimo.',
        };
      }
      const fromName = getRoomMemberDisplayName(state, uid, 'Un pirata');
      state.lastNudgeAt = nowMs;
      state.updatedAt = nowMs;
      const nudgeEvent: TurnNudgeEvent = {
        targetUid: target.playerId,
        targetName: target.playerName,
        fromUid: uid,
        fromName,
        sentAt: nowMs,
      };
      const targetToken = state.pushTokens?.[target.playerId];
      const extraPushAlerts: RoomPushAlertIntent[] | undefined = targetToken
        ? [
            {
              uid: target.playerId,
              token: targetToken,
              eventType: 'turn_nudge',
              roomCode: state.roomCode,
              eventKey: `turn_nudge:${state.roomCode}:${nowMs}`,
              title: '⚓ La ciurma ti aspetta!',
              body: `${fromName} ha suonato la campana: tocca a te!`,
            },
          ]
        : undefined;
      return {
        ok: true,
        state,
        broadcastState: true,
        nudgeEvent,
        extraPushAlerts,
      };
    }

    case 'send_chat': {
      const cleanText = sanitizeChatMessageText(typeof msg.text === 'string' ? msg.text : '');
      if (!cleanText) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Messaggio vuoto.' };
      }
      const existingHistory =
        state.recentChatSentAtByUid?.[uid] ??
        (state.lastChatSentAtByUid[uid] ? [state.lastChatSentAtByUid[uid]] : []);
      const activeWindow = pruneChatSendTimestamps(existingHistory, nowMs);
      if (getChatBurstCooldownRemainingMs(activeWindow, nowMs) > 0) {
        return {
          ok: false,
          code: 'COOLDOWN',
          message: 'Hai inviato troppi messaggi di fila. Attendi un attimo.',
        };
      }
      const senderName = getRoomMemberDisplayName(state, uid, 'Pirata');
      const chatId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${nowMs}-${Math.floor(createCryptoRng()() * 1_000_000)}`;

      let replyTo: RealtimeChatReplyRef | undefined;
      const trimmedReplyId = typeof msg.replyToId === 'string' ? msg.replyToId.trim() : '';
      if (trimmedReplyId.length > 0 && trimmedReplyId.length <= 128) {
        const target = state.messages.find((m) => m.id === trimmedReplyId);
        if (target) {
          replyTo = {
            id: target.id,
            senderUid: target.senderUid,
            senderName: target.senderName,
            text: truncateChatReplyPreview(target.text),
          };
        }
      }

      const chatMsg: RealtimeChatMessage = {
        id: chatId,
        senderUid: uid,
        senderName,
        text: cleanText,
        createdAtMs: nowMs,
        ...(replyTo ? { replyTo } : {}),
      };
      state.lastChatSentAtByUid = pruneRecordToLimit(
        {
          ...state.lastChatSentAtByUid,
          [uid]: nowMs,
        },
        MAX_TRACKED_AUX_MAP_ENTRIES
      );
      state.recentChatSentAtByUid = pruneRecordToLimit(
        {
          ...(state.recentChatSentAtByUid ?? {}),
          [uid]: recordChatSendTimestamp(activeWindow, nowMs),
        },
        MAX_TRACKED_AUX_MAP_ENTRIES
      );
      const humanParticipants = new Map<string, { id: string; name: string }>();
      for (const p of state.lobbyPlayers) {
        if (!p.isBot && p.id && p.name) {
          humanParticipants.set(p.id, { id: p.id, name: p.name });
        }
      }
      if (state.match) {
        for (const p of adapter.getPlayers(state.match)) {
          if (!p.isBot && p.id && p.name && !humanParticipants.has(p.id)) {
            humanParticipants.set(p.id, { id: p.id, name: p.name });
          }
        }
      }
      const mentionedUids = extractMentionedUids(cleanText, Array.from(humanParticipants.values()));
      state.messages = [...state.messages, chatMsg].slice(-LIVE_CHAT_MAX_MESSAGES);
      state.chatMeta = {
        senderUid: uid,
        lastSentAt: nowMs,
        ...(mentionedUids.length > 0 ? { mentionedUids } : {}),
        ...(replyTo && replyTo.senderUid !== uid ? { replyToUid: replyTo.senderUid } : {}),
      };
      state.updatedAt = nowMs;
      const mentionPreview = truncateChatReplyPreview(cleanText, 90);
      const mentionAlerts: RoomPushAlertIntent[] = [];
      for (const targetUid of new Set(mentionedUids)) {
        if (targetUid === uid) continue;
        const targetToken = state.pushTokens?.[targetUid];
        if (!targetToken) continue;
        mentionAlerts.push({
          uid: targetUid,
          token: targetToken,
          eventType: 'chat_mention',
          roomCode: state.roomCode,
          eventKey: `chat_mention:${state.roomCode}:${chatId}`,
          title: `${senderName} ti ha menzionato in chat!`,
          body: mentionPreview,
        });
      }
      return {
        ok: true,
        state,
        broadcastState: false,
        newChatMessage: chatMsg,
        ...(mentionAlerts.length > 0 ? { extraPushAlerts: mentionAlerts } : {}),
      };
    }

    case 'react_chat': {
      const messageId = typeof msg.messageId === 'string' ? msg.messageId.trim() : '';
      if (!messageId || messageId.length > 128 || !isValidChatReactionEmoji(msg.emoji)) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Reazione non valida.' };
      }
      const targetIdx = state.messages.findIndex((m) => m.id === messageId);
      if (targetIdx < 0) {
        return { ok: true, state, broadcastState: false };
      }
      const target = state.messages[targetIdx];
      const hadSameReaction = Boolean(target.reactions?.[msg.emoji]?.includes(uid));
      const added = !hadSameReaction;
      const nextReactions = toggleChatMessageReaction(target.reactions, uid, msg.emoji);
      const updatedMsg: RealtimeChatMessage = {
        ...target,
        ...(Object.keys(nextReactions).length > 0 ? { reactions: nextReactions } : { reactions: undefined }),
      };
      const nextMessages = [...state.messages];
      nextMessages[targetIdx] = updatedMsg;
      state.messages = nextMessages;
      if (added && target.senderUid !== uid) {
        const lastReaction = {
          actorUid: uid,
          targetSenderUid: target.senderUid,
          sentAt: nowMs,
        };
        state.chatMeta = state.chatMeta
          ? { ...state.chatMeta, lastReaction }
          : {
              senderUid: target.senderUid,
              lastSentAt: target.createdAtMs,
              lastReaction,
            };
      }
      state.updatedAt = nowMs;
      return {
        ok: true,
        state,
        broadcastState: false,
        updatedChatReaction: {
          messageId: target.id,
          reactions: nextReactions,
          actorUid: uid,
          targetSenderUid: target.senderUid,
          added,
          sentAt: nowMs,
        },
      };
    }

    case 'claim_host': {
      if (state.hostUid === uid) {
        return { ok: true, state, broadcastState: false };
      }
      if (!isEligibleHumanHostCandidate(state, uid)) {
        return { ok: true, state, broadcastState: false };
      }
      const hostOnline =
        connectedUids.has(state.hostUid) && !state.offlineUids.includes(state.hostUid);
      if (hostOnline) {
        return { ok: true, state, broadcastState: false };
      }
      if (state.hostFailoverAt !== null && nowMs < state.hostFailoverAt) {
        return { ok: true, state, broadcastState: false };
      }
      if (state.hostFailoverAt === null && !state.offlineUids.includes(state.hostUid)) {
        const lastHostPing = state.playerPings[state.hostUid] ?? state.updatedAt;
        if (nowMs - lastHostPing < HOST_DISCONNECT_FAILOVER_MS) {
          return { ok: true, state, broadcastState: false };
        }
      }
      promoteHost(state, uid, nowMs);
      return { ok: true, state, broadcastState: true };
    }

    default: {
      if (adapter.handlesAction(msg.type)) {
        if (state.status !== 'PLAYING' || !state.match) {
          return { ok: true, state, broadcastState: false };
        }
        const gameRes = adapter.applyGameAction({
          match: state.match,
          schedule: state,
          hostUid: state.hostUid,
          uid,
          msg,
          nowMs,
          rng: createCryptoRng(),
        });
        if (!gameRes.handled) {
          return { ok: false, code: 'INVALID_ACTION', message: 'Azione non riconosciuta.' };
        }
        if (!gameRes.ok) {
          return { ok: false, code: gameRes.code, message: gameRes.message };
        }
        state.match = gameRes.match;
        const nextScopeKey = adapter.getReactionScopeKey(state.match);
        if (state.reactionUsageKey !== nextScopeKey) {
          state.reactionUsageKey = nextScopeKey;
          state.reactionCountsByUid = {};
        }
        if (gameRes.broadcastState) {
          state.updatedAt = nowMs;
        }
        return { ok: true, state, broadcastState: gameRes.broadcastState };
      }
      return { ok: false, code: 'INVALID_ACTION', message: 'Azione non riconosciuta.' };
    }
  }
}

export function processServerAlarmTick(
  state: ServerRoomState,
  connectedUids: ReadonlySet<string>,
  nowMs: number
): {
  state: ServerRoomState | null;
  changed: boolean;
  soloAbandonPenaltyPayload?: RankedMatchScoringPayload;
} {
  // 1. Cleanup completely abandoned or idle rooms
  if (
    (connectedUids.size === 0 &&
      state.allDisconnectedSince !== null &&
      nowMs - state.allDisconnectedSince >= EMPTY_ROOM_CLEANUP_MS) ||
    nowMs - state.updatedAt >= IDLE_ROOM_TTL_MS
  ) {
    const soloAbandonPenaltyPayload = buildSoloAbandonPenaltyPayload(state) ?? undefined;
    return {
      state: null,
      changed: true,
      ...(soloAbandonPenaltyPayload ? { soloAbandonPenaltyPayload } : {}),
    };
  }

  let changed = false;

  // 2. Host disconnect auto-failover
  if (
    state.hostFailoverAt !== null &&
    nowMs >= state.hostFailoverAt &&
    !connectedUids.has(state.hostUid)
  ) {
    const nextHost = pickNextOnlineHostUid(state, connectedUids, state.hostUid);
    if (nextHost && connectedUids.has(nextHost)) {
      promoteHost(state, nextHost, nowMs);
      changed = true;
    } else {
      state.hostFailoverAt = null;
    }
  }

  const match = state.match;
  if (state.status !== 'PLAYING' || !match) {
    return { state, changed };
  }

  const adapter = getServerGameAdapter(state.gameType);
  const matchTick = adapter.processMatchAlarmTick(match, state, nowMs);
  state.match = matchTick.match;
  const nextScopeKey = adapter.getReactionScopeKey(state.match);
  if (state.reactionUsageKey !== nextScopeKey) {
    state.reactionUsageKey = nextScopeKey;
    state.reactionCountsByUid = {};
  }
  return { state, changed: changed || matchTick.changed };
}

export interface SocketLivenessEntry {
  lastSeenAt: number;
}

/**
 * Modular Hibernation: returns true when the room is in an idle phase (LOBBY or GAME_OVER)
 * where Cloudflare WebSocket Hibernation + edge auto-response ('ping' -> 'pong') can keep
 * sockets alive at 0 GB-s without waking the Durable Object every 12s.
 * Active gameplay keeps the full 4s heartbeat / 12s stale eviction for crisp responsiveness.
 */
export function isRoomHibernatablePhase(state: ServerRoomState): boolean {
  if (state.status === 'LOBBY') return true;
  if (state.status === 'PLAYING' && state.match) {
    return getServerGameAdapter(state.gameType).isGameOver(state.match);
  }
  return false;
}

export const MAX_DIRTY_PERSIST_INTERVAL_MS = 25_000;

const ALWAYS_PERSIST_ACTION_TYPES = new Set<ClientWsMessage['type']>([
  'start_match',
  'restart_match',
  'return_to_lobby',
  'toggle_rematch_ready',
  'convert_to_bot',
  'leave_game',
  'leave_room',
  'remove_player',
  'add_bot',
  'update_rules',
  'set_game_type',
  'simulate_to_end',
  'next_round',
]);

/**
 * Option A Durable Object SQLite checkpoint policy:
 * keeps live state in RAM for instant WebSocket broadcasts and writes to SQLite
 * only on trick completion, phase transitions, lobby/lifecycle actions, empty-room
 * disconnects, or when dirty state exceeds `MAX_DIRTY_PERSIST_INTERVAL_MS` (25s).
 */
export function shouldPersistRoomCheckpoint(params: {
  prevStatus: ServerRoomState['status'];
  prevPhase: string | null;
  nextState: ServerRoomState;
  actionType?: ClientWsMessage['type'];
  isVoluntaryLeave?: boolean;
  hasKickOrConvert?: boolean;
  staleDisconnected?: boolean;
  connectedCount: number;
  stateDirty: boolean;
  msSinceLastPersist: number;
}): boolean {
  const {
    prevStatus,
    prevPhase,
    nextState,
    actionType,
    isVoluntaryLeave = false,
    hasKickOrConvert = false,
    staleDisconnected = false,
    connectedCount,
    stateDirty,
    msSinceLastPersist,
  } = params;

  if (connectedCount === 0 || nextState.allDisconnectedSince !== null) return true;
  if (nextState.status === 'LOBBY' || isRoomHibernatablePhase(nextState)) return true;
  if (prevStatus !== nextState.status) return true;
  if (isVoluntaryLeave || hasKickOrConvert || staleDisconnected) return true;
  if (actionType && ALWAYS_PERSIST_ACTION_TYPES.has(actionType)) return true;

  const nextPhase = nextState.match?.phase ?? null;
  if (nextPhase !== prevPhase) {
    if (
      nextPhase === 'TRICK_COMPLETE' ||
      nextPhase === 'ROUND_SUMMARY' ||
      nextPhase === 'GAME_OVER' ||
      nextPhase === 'CALL_CARD' ||
      (nextPhase === 'PLAYING' && prevPhase !== 'TRICK_COMPLETE')
    ) {
      return true;
    }
  }

  if (stateDirty && msSinceLastPersist >= MAX_DIRTY_PERSIST_INTERVAL_MS) {
    return true;
  }

  return false;
}

export function getNextScheduledAlarmMs(
  state: ServerRoomState,
  connectedUids: ReadonlySet<string>,
  socketLiveness?: ReadonlyMap<string, SocketLivenessEntry>
): number | null {
  const candidates: number[] = [];
  if (state.bidPauseUntil !== null) candidates.push(state.bidPauseUntil);
  if (state.trickAdvanceAt !== null) candidates.push(state.trickAdvanceAt);
  if (state.nextBotActionAt !== null) candidates.push(state.nextBotActionAt);
  if (state.turnDeadlineAt !== null) candidates.push(state.turnDeadlineAt);
  if (state.hostFailoverAt !== null) candidates.push(state.hostFailoverAt);
  if (state.impatientReactionAt !== null) candidates.push(state.impatientReactionAt);
  if (state.nextBeersAt !== null) candidates.push(state.nextBeersAt);

  if (connectedUids.size === 0 && state.allDisconnectedSince !== null) {
    candidates.push(state.allDisconnectedSince + EMPTY_ROOM_CLEANUP_MS);
  } else if (!isRoomHibernatablePhase(state)) {
    for (const uid of connectedUids) {
      if (!state.memberUids.includes(uid)) continue;
      const entry = socketLiveness?.get(uid);
      const lastPing = entry?.lastSeenAt ?? state.playerPings[uid] ?? state.updatedAt;
      candidates.push(lastPing + HEARTBEAT_STALE_MS);
    }
  }
  // Also schedule eviction for any member who joined over HTTP but never completed WS handshake
  for (const uid of state.memberUids) {
    if (connectedUids.has(uid) || state.offlineUids.includes(uid)) continue;
    const lastPing = state.playerPings[uid] ?? state.updatedAt;
    candidates.push(lastPing + HEARTBEAT_STALE_MS);
  }
  candidates.push(state.updatedAt + IDLE_ROOM_TTL_MS);

  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function isValidFcmToken(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length >= 20 && trimmed.length <= 512 && /^[A-Za-z0-9:_-]+$/.test(trimmed);
}

export interface RoomAlertStateSnapshot {
  status: 'LOBBY' | 'PLAYING';
  phase: string;
  activeHumanTurnUid: string | null;
}

export interface RoomPushAlertIntent {
  uid: string;
  token: string;
  title: string;
  body: string;
  eventType: 'match_start' | 'turn_bid' | 'turn_play' | 'turn_nudge' | 'chat_mention';
  roomCode: string;
  eventKey: string;
}

export function captureRoomAlertState(
  state: ServerRoomState | null,
  _nowMs?: number
): RoomAlertStateSnapshot | null {
  if (!state) return null;
  const adapter = getServerGameAdapter(state.gameType);
  const match = state.status === 'PLAYING' ? state.match : null;
  const phase = match ? adapter.getPhase(match) : '';
  const activeHumanTurnUid = match ? adapter.getActiveHumanTurnUid(match, state) : null;
  return {
    status: state.status,
    phase,
    activeHumanTurnUid,
  };
}

export function evaluateRoomPushAlerts(params: {
  prev: RoomAlertStateSnapshot | null;
  nextState: ServerRoomState | null;
  actorUid?: string | null;
  nowMs: number;
}): RoomPushAlertIntent[] {
  const { prev, nextState, actorUid, nowMs } = params;
  if (!prev || !nextState) return [];
  const pushTokens = nextState.pushTokens;
  if (!pushTokens || Object.keys(pushTokens).length === 0) return [];

  const next = captureRoomAlertState(nextState, nowMs);
  if (!next) return [];

  const adapter = getServerGameAdapter(nextState.gameType);
  const alerts: RoomPushAlertIntent[] = [];
  const nextIsGameOver = nextState.match ? adapter.isGameOver(nextState.match) : false;
  const isMatchStartTransition =
    (prev.status === 'LOBBY' && next.status === 'PLAYING') ||
    (prev.phase === 'GAME_OVER' && next.status === 'PLAYING' && !nextIsGameOver);

  // 1. Match started (or rematch started from GAME_OVER): notify all non-host human members with a registered FCM token
  if (isMatchStartTransition) {
    const matchSeq = nextState.matchSeq ?? 1;
    const startEventKey =
      matchSeq > 1
        ? `match_start:${nextState.roomCode}:${matchSeq}`
        : `match_start:${nextState.roomCode}`;
    for (const uid of nextState.memberUids) {
      if (uid === actorUid) continue;
      const token = pushTokens[uid];
      if (!token) continue;
      alerts.push({
        uid,
        token,
        eventType: 'match_start',
        roomCode: nextState.roomCode,
        eventKey: startEventKey,
        title: 'La tua partita online è iniziata!',
        body: 'Torna al tuo posto, mozzo!',
      });
    }
    return alerts;
  }

  // 2. Active human turn rising edge (e.g. BIDDING or PLAYING after any post-bid pause)
  if (
    next.status === 'PLAYING' &&
    nextState.match &&
    next.activeHumanTurnUid &&
    next.activeHumanTurnUid !== prev.activeHumanTurnUid &&
    next.activeHumanTurnUid !== actorUid
  ) {
    const token = pushTokens[next.activeHumanTurnUid];
    if (token) {
      const turnAlert = adapter.buildTurnPushAlert(
        nextState.match,
        nextState.roomCode,
        next.activeHumanTurnUid
      );
      if (turnAlert) {
        alerts.push({
          uid: next.activeHumanTurnUid,
          token,
          ...turnAlert,
          roomCode: nextState.roomCode,
        });
      }
    }
  }

  return alerts;
}

export function evaluateRoomPollStatus(
  state: ServerRoomState,
  uid: string,
  nowMs: number
): {
  active: boolean;
  status: 'LOBBY' | 'PLAYING';
  phase: string;
  isMyTurn: boolean;
  bidPauseActive: boolean;
  serverNowMs: number;
} {
  const adapter = getServerGameAdapter(state.gameType);
  const match = state.status === 'PLAYING' ? state.match : null;
  const phase = match ? adapter.getPhase(match) : '';
  const bidPauseActive = Boolean(state.bidPauseUntil && nowMs < state.bidPauseUntil);
  const activeHumanUid = match
    ? adapter.getActiveHumanTurnUid(match, state, { checkBidPauseExpiryAtMs: nowMs })
    : null;
  const isMyTurn = activeHumanUid === uid;
  const active =
    state.status === 'LOBBY' ||
    (state.status === 'PLAYING' && Boolean(match) && !adapter.isGameOver(match!));
  return {
    active,
    status: state.status,
    phase,
    isMyTurn,
    bidPauseActive,
    serverNowMs: nowMs,
  };
}

export function buildClientRoomSnapshot(
  state: ServerRoomState,
  viewerUid: string,
  connectedUids: ReadonlySet<string>,
  nowMs: number = Date.now()
): RealtimeRoomSnapshot {
  const adapter = getServerGameAdapter(state.gameType);
  const effectivePings: Record<string, number> = { ...state.playerPings };
  const effectiveOffline = new Set<string>(state.offlineUids);

  for (const uid of state.memberUids) {
    if (connectedUids.has(uid)) {
      effectivePings[uid] = nowMs;
      effectiveOffline.delete(uid);
    }
  }

  const currentReactionScopeKey = state.match
    ? adapter.getReactionScopeKey(state.match)
    : null;
  const reactionCountsThisHand =
    state.status === 'PLAYING' &&
    state.match &&
    state.reactionUsageKey === currentReactionScopeKey &&
    state.reactionCountsByUid
      ? { ...state.reactionCountsByUid }
      : {};

  let soloAbandonEloLoss: number | undefined;
  if (
    state.status === 'PLAYING' &&
    state.match &&
    state.matchRanked &&
    !adapter.isGameOver(state.match) &&
    viewerUid === state.hostUid
  ) {
    const participants = state.matchParticipants ?? {};
    const humanEntries = Object.entries(participants).filter(([, info]) => !info.isInitialBot);
    const botCount = Object.values(participants).filter((info) => info.isInitialBot).length;
    if (
      humanEntries.length === 1 &&
      humanEntries[0][0] === viewerUid &&
      Boolean(humanEntries[0][1].accountUserId) &&
      botCount >= RANKED_SOLO_MIN_BOTS
    ) {
      const rating = state.playerRatingsByUid?.[viewerUid];
      const botElo = getBotDifficultyElo(state.rules.botDifficulty, adapter.gameType);
      const luckContext = adapter.getMatchLuckContext?.(state.rules);
      const loss = computeSoloAbandonEloLoss({
        humanElo: rating?.elo ?? INITIAL_ELO,
        humanGamesPlayed: rating?.gamesPlayed ?? 0,
        botCount,
        botElo,
        luckContext,
      });
      if (loss > 0) {
        soloAbandonEloLoss = loss;
      }
    }
  }

  return {
    roomCode: state.roomCode,
    hostUid: state.hostUid,
    hostName: state.hostName,
    status: state.status,
    gameType: normalizeGameType(state.gameType),
    memberUids: [...state.memberUids],
    lobbyPlayers: state.lobbyPlayers.map((p) => ({ ...p })),
    ...(state.verifiedAccountsByUid && Object.keys(state.verifiedAccountsByUid).length > 0
      ? { verifiedAccountsByUid: { ...state.verifiedAccountsByUid } }
      : {}),
    ...(state.creatorUids && state.creatorUids.length > 0
      ? { creatorUids: [...state.creatorUids] }
      : {}),
    ...(state.playerTitlesByUid && Object.keys(state.playerTitlesByUid).length > 0
      ? { playerTitlesByUid: { ...state.playerTitlesByUid } }
      : {}),
    ...(state.playerAvatarsByUid && Object.keys(state.playerAvatarsByUid).length > 0
      ? { playerAvatarsByUid: { ...state.playerAvatarsByUid } }
      : {}),
    ...(state.status === 'PLAYING' && state.matchRanked ? { isRankedMatch: true } : {}),
    ...(soloAbandonEloLoss !== undefined ? { soloAbandonEloLoss } : {}),
    ...(state.status === 'PLAYING' &&
    state.matchRanked &&
    state.match &&
    adapter.isGameOver(state.match) &&
    state.matchEloUpdates &&
    Object.keys(state.matchEloUpdates).length > 0
      ? { matchEloUpdates: { ...state.matchEloUpdates } }
      : {}),
    rules: { ...state.rules },
    match: state.match ? adapter.sanitizeMatchForViewer(state.match, viewerUid) : null,
    hostPingAt: effectivePings[state.hostUid] ?? state.updatedAt,
    playerPings: effectivePings,
    offlineUids: Array.from(effectiveOffline),
    kickedUids: [...state.kickedUids],
    rematchReadyUids: [...state.rematchReadyUids],
    reactions: { ...state.reactions },
    botReaction: state.botReaction ? { ...state.botReaction } : undefined,
    chatMeta: state.chatMeta
      ? {
          ...state.chatMeta,
          ...(state.chatMeta.mentionedUids ? { mentionedUids: [...state.chatMeta.mentionedUids] } : {}),
        }
      : null,
    serverNowMs: nowMs,
    turnStartedAt: state.turnStartedAt ?? null,
    turnDeadlineAt: state.turnDeadlineAt,
    bidPauseUntil: state.bidPauseUntil,
    lastNudgeAt: state.lastNudgeAt ?? null,
    reactionCountsThisHand,
    reactionCountsThisRound: reactionCountsThisHand,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}

/**
 * Builds the server-authoritative anti-farming penalty payload when a solo player
 * abandons an in-progress ranked match vs bots while strictly losing (after >= 2
 * completed rounds/hands, or already eliminated in Bisca).
 * Deducts half of the normal last-place ELO loss without incrementing `games_played`.
 */
export function buildSoloAbandonPenaltyPayload(
  state: ServerRoomState
): RankedMatchScoringPayload | null {
  if (
    state.status !== 'PLAYING' ||
    !state.match ||
    !state.matchRanked ||
    state.matchResultRecorded
  ) {
    return null;
  }
  const adapter = getServerGameAdapter(state.gameType);
  if (adapter.isGameOver(state.match)) {
    return null;
  }
  const participants = state.matchParticipants ?? {};
  const humanEntries: Array<{ uid: string; accountUserId?: string }> = [];
  const initialBotUids: string[] = [];
  for (const [participantUid, info] of Object.entries(participants)) {
    if (info.isInitialBot) {
      initialBotUids.push(participantUid);
    } else {
      humanEntries.push({ uid: participantUid, accountUserId: info.accountUserId });
    }
  }
  if (
    humanEntries.length !== 1 ||
    !humanEntries[0].accountUserId ||
    initialBotUids.length < RANKED_SOLO_MIN_BOTS
  ) {
    return null;
  }
  const soloHuman = humanEntries[0];
  const soloAccountUserId = soloHuman.accountUserId;
  if (!soloAccountUserId) {
    return null;
  }
  const abandonStatus = adapter.evaluateSoloAbandonStatus?.(state.match, soloHuman.uid);
  if (!abandonStatus?.isPenalizable) {
    return null;
  }
  const botElo = getBotDifficultyElo(state.rules.botDifficulty, adapter.gameType);
  const luckContext = adapter.getMatchLuckContext?.(state.rules);
  return {
    matchKey: `${state.roomCode}:${state.matchSeq ?? 1}:${state.createdAt}`,
    gameType: normalizeGameType(state.gameType),
    humans: [
      {
        accountUserId: soloAccountUserId,
        rank: initialBotUids.length + 1,
        isWinner: false,
      },
    ],
    bots: initialBotUids.map((id, idx) => ({
      id,
      rank: idx + 1,
      elo: botElo,
    })),
    ...(luckContext ? { luckContext } : {}),
    eloLossScale: SOLO_ABANDON_ELO_LOSS_SCALE,
    skipGamesPlayed: true,
  };
}

/**
 * Builds the server-authoritative ranked scoring payload when a valid online match
 * reaches GAME_OVER (once per match). Applies host abandon verdicts ('loss' = last place,
 * 'ignore' = excluded from ELO & stats), ignores anonymous humans, attaches luck-adjusted
 * match context (lives & starting cards), and includes initial Avanzato (2000) or Maestro (2400) bots.
 */
export function buildOnlineMatchScoringPayload(
  state: ServerRoomState
): RankedMatchScoringPayload | null {
  if (
    state.status !== 'PLAYING' ||
    !state.match ||
    !state.matchRanked ||
    state.matchResultRecorded
  ) {
    return null;
  }
  const adapter = getServerGameAdapter(state.gameType);
  if (!adapter.isGameOver(state.match)) {
    return null;
  }

  const summaries = adapter.extractMatchScoreSummary(state.match);
  const participants = state.matchParticipants ?? {};
  const abandonVerdicts = state.matchAbandonVerdicts ?? {};

  let maxActiveRank = 0;
  for (const s of summaries) {
    if (!abandonVerdicts[s.playerId] && s.rank > maxActiveRank) {
      maxActiveRank = s.rank;
    }
  }
  const abandonLossRank = (maxActiveRank > 0 ? maxActiveRank : summaries.length) + 1;

  const humans: RankedHumanScoreInput[] = [];
  const bots: RankedBotOpponentInput[] = [];

  const seenAccountIds = new Set<string>();
  for (const s of summaries) {
    const info = participants[s.playerId];
    if (!info) continue;

    if (info.isInitialBot) {
      bots.push({
        id: s.playerId,
        rank: s.rank,
        elo: getBotDifficultyElo(state.rules.botDifficulty, adapter.gameType),
      });
      continue;
    }

    if (!info.accountUserId) {
      // Anonymous human: ignored for ELO & stats
      continue;
    }

    if (seenAccountIds.has(info.accountUserId)) {
      // Defensive guard against duplicate account seats corrupting ELO
      continue;
    }

    const verdict = abandonVerdicts[s.playerId];
    if (verdict === 'ignore') {
      // Host marked abandon as "Non conta": excluded from ELO & stats
      continue;
    }

    seenAccountIds.add(info.accountUserId);
    const isForcedLoss = verdict === 'loss';
    humans.push({
      accountUserId: info.accountUserId,
      rank: isForcedLoss ? abandonLossRank : s.rank,
      isWinner: isForcedLoss ? false : s.isWinner,
      // Do not pollute an abandoned player's profile with stats or badges earned by the replacement bot
      ...(isForcedLoss
        ? {}
        : {
            bisca: s.bisca,
            tressette: s.tressette,
            briscola: s.briscola,
            badges: s.badges,
          }),
    });
  }

  // Re-enforce ranked eligibility after excluding any 'ignore'-verdict abandons
  // so 2 humans + 1 Avanzato bot cannot collapse into a ranked 1v1 vs 1 bot.
  if (
    humans.length === 0 ||
    humans.length + bots.length < 2 ||
    (humans.length < 2 && bots.length < RANKED_SOLO_MIN_BOTS)
  ) {
    return null;
  }

  const normalizedGameType = normalizeGameType(state.gameType);
  const luckContext = adapter.getMatchLuckContext?.(state.rules);
  return {
    matchKey: `${state.roomCode}:${state.matchSeq ?? 1}:${state.createdAt}`,
    gameType: normalizedGameType,
    humans,
    bots,
    ...(luckContext ? { luckContext } : {}),
  };
}

/**
 * Maps recorded per-account ELO deltas back onto room seat UIDs (ignoring initial bots,
 * anonymous players, and seats marked `ignore` by the host) and stores them on `state.matchEloUpdates`
 * so connected clients on the GAME_OVER screen can display each player's ELO variation.
 */
export function applyRecordedMatchEloUpdates(
  state: ServerRoomState,
  eloUpdatesByAccount: Readonly<Record<string, RealtimePlayerEloDelta>>
): Record<string, RealtimePlayerEloDelta> {
  if (!state.matchRanked || !state.matchParticipants) {
    state.matchEloUpdates = undefined;
    return {};
  }
  const abandonVerdicts = state.matchAbandonVerdicts ?? {};
  const mapped: Record<string, RealtimePlayerEloDelta> = {};
  for (const [roomUid, info] of Object.entries(state.matchParticipants)) {
    if (info.isInitialBot || !info.accountUserId) continue;
    if (abandonVerdicts[roomUid] === 'ignore') continue;
    const entry = eloUpdatesByAccount[info.accountUserId];
    if (!entry) continue;
    const unlockedTitleCode =
      entry.unlockedTitleCode && isPirateTitleCode(entry.unlockedTitleCode)
        ? entry.unlockedTitleCode
        : null;
    mapped[roomUid] = {
      oldElo: Math.round(entry.oldElo),
      newElo: Math.round(entry.newElo),
      delta: Math.round(entry.delta),
      ...(typeof entry.previousPeakElo === 'number'
        ? { previousPeakElo: Math.round(entry.previousPeakElo) }
        : {}),
      ...(typeof entry.newPeakElo === 'number'
        ? { newPeakElo: Math.round(entry.newPeakElo) }
        : {}),
      ...(unlockedTitleCode ? { unlockedTitleCode } : {}),
      ...(typeof entry.reachedMilestoneElo === 'number'
        ? { reachedMilestoneElo: Math.round(entry.reachedMilestoneElo) }
        : {}),
    };
    if (unlockedTitleCode) {
      const activeGameType = getServerGameAdapter(state.gameType).gameType;
      const existingMap = state.playerTitlesByGameByUid?.[roomUid] ?? {};
      const existingTitle =
        existingMap[activeGameType] ??
        state.playerTitlesByUid?.[roomUid] ??
        state.lobbyPlayers.find((p) => p.id === roomUid && !p.isBot)?.titleCode ??
        null;
      const shouldPromote =
        !existingTitle ||
        (getPirateTitleByCode(unlockedTitleCode)?.minElo ?? 0) >
          (getPirateTitleByCode(existingTitle)?.minElo ?? 0);
      if (shouldPromote) {
        state.playerTitlesByGameByUid = {
          ...(state.playerTitlesByGameByUid ?? {}),
          [roomUid]: {
            ...existingMap,
            [activeGameType]: unlockedTitleCode,
          },
        };
        state.playerTitlesByUid = {
          ...(state.playerTitlesByUid ?? {}),
          [roomUid]: unlockedTitleCode,
        };
        state.lobbyPlayers = state.lobbyPlayers.map((p) =>
          p.id === roomUid && !p.isBot ? { ...p, titleCode: unlockedTitleCode } : p
        );
      }
    }
  }
  state.matchEloUpdates = Object.keys(mapped).length > 0 ? mapped : undefined;
  return mapped;
}

/**
 * Builds an offline-stats payload for an unranked online match that included bots
 * (e.g. non-Avanzato bots or a solo logged-in player vs fewer than RANKED_SOLO_MIN_BOTS Avanzato bots).
 * Never runs for ranked matches or human-only rooms without bots.
 */
export function buildUnrankedOnlineOfflineStatsPayload(
  state: ServerRoomState
): UnrankedOnlineOfflinePayload | null {
  if (
    state.status !== 'PLAYING' ||
    !state.match ||
    state.matchRanked ||
    state.matchResultRecorded
  ) {
    return null;
  }
  const adapter = getServerGameAdapter(state.gameType);
  if (!adapter.isGameOver(state.match)) {
    return null;
  }

  const participants = state.matchParticipants ?? {};
  const hasInitialBots = Object.values(participants).some((p) => p.isInitialBot);
  if (!hasInitialBots) {
    return null;
  }

  const summaries = adapter.extractMatchScoreSummary(state.match);
  const seatById = new Map(adapter.getPlayers(state.match).map((p) => [p.id, p]));
  const normalizedGameType = normalizeGameType(state.gameType);
  const botDifficulty = state.rules.botDifficulty;
  const entries: UnrankedOnlineOfflineEntry[] = [];

  for (const s of summaries) {
    const info = participants[s.playerId];
    if (!info || info.isInitialBot || !info.accountUserId) {
      continue;
    }
    // Skip players who abandoned / were replaced by a bot mid-match
    const finalSeat = seatById.get(s.playerId);
    if (finalSeat?.isBot) {
      continue;
    }
    entries.push({
      accountUserId: info.accountUserId,
      request: {
        gameType: normalizedGameType,
        botDifficulty,
        won: s.isWinner,
        ...(s.bisca ? { bisca: s.bisca } : {}),
        ...(s.tressette ? { tressette: s.tressette } : {}),
        ...(s.briscola ? { briscola: s.briscola } : {}),
        ...(s.badges ? { badges: s.badges } : {}),
      },
    });
  }

  if (entries.length === 0) {
    return null;
  }

  return {
    matchKey: `offline:${state.roomCode}:${state.matchSeq ?? 1}:${state.createdAt}`,
    gameType: normalizedGameType,
    entries,
  };
}
