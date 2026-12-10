import {
  advanceAfterTrick,
  boundMatchAwardEventsForFirestore,
  chooseBotDeclaration,
  chooseBotPlay,
  clearMatchPremove,
  convertPlayerToBot,
  createMatch,
  DEFAULT_BISCA_RULES,
  getCardsForRound,
  getForbiddenDeclaration,
  isAceOfDenari,
  playCard,
  setMatchPremove,
  startNextRound,
  submitDeclaration,
  type AceDenariChoice,
  type BiscaMatchState,
  type BiscaRules,
  type CardInstance,
} from '../../src/game/biscaEngine';
import {
  chooseAnytimeBeersBotReaction,
  chooseImpatientBotReaction,
  evaluateBotTrickReaction,
} from '../../src/game/botReactions';
import { getPendingRematchPlayerIds } from '../../src/game/rematch';
import { DEFAULT_GAME_TYPE, normalizeGameType, type GameType } from '../../src/games/gameTypes';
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
  RealtimeRoomReaction,
  RealtimeRoomSnapshot,
  RejoinStatusHttpResponse,
} from '../../src/services/realtimeProtocol';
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

export const BID_PAUSE_DURATION_MS = 5_000;
export const BOT_ACTION_DELAY_MS = 650;
export const PREMOVE_ACTION_DELAY_MS = 140;
export const HOST_DISCONNECT_FAILOVER_MS = 15_000;
export const HOST_STALE_FAILOVER_MS = 10_000;
export const HEARTBEAT_PROBE_MS = 12_000;
export const HEARTBEAT_STALE_MS = 12_000;
export const EMPTY_ROOM_CLEANUP_MS = 10 * 60_000;
export const IDLE_ROOM_TTL_MS = 10 * 60_000;
export const MAX_HUMAN_REACTIONS_PER_ROUND = 3;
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

const VALID_LIVES = new Set([1, 2, 3, 5]);
const VALID_CARDS = new Set([3, 4, 5, 6, 8]);
const VALID_TIMERS = new Set([0, 15, 20, 30]);
const VALID_DIFFICULTIES = new Set(['principiante', 'intermedio', 'difficile']);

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
  rules: BiscaRules;
  match: BiscaMatchState | null;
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
  reactionUsageRoundIndex?: number;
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

export function normalizeRules(raw: Partial<BiscaRules> | undefined): BiscaRules {
  const initialLives =
    raw && VALID_LIVES.has(Number(raw.initialLives))
      ? (Number(raw.initialLives) as BiscaRules['initialLives'])
      : DEFAULT_BISCA_RULES.initialLives;
  const initialCards =
    raw && VALID_CARDS.has(Number(raw.initialCards))
      ? (Number(raw.initialCards) as BiscaRules['initialCards'])
      : DEFAULT_BISCA_RULES.initialCards;
  const turnTimerSeconds =
    raw && VALID_TIMERS.has(Number(raw.turnTimerSeconds))
      ? (Number(raw.turnTimerSeconds) as BiscaRules['turnTimerSeconds'])
      : DEFAULT_BISCA_RULES.turnTimerSeconds;
  const botDifficulty =
    raw && typeof raw.botDifficulty === 'string' && VALID_DIFFICULTIES.has(raw.botDifficulty)
      ? (raw.botDifficulty as BiscaRules['botDifficulty'])
      : DEFAULT_BISCA_RULES.botDifficulty;
  const bonusLifeOnBlindWin = initialLives > 1 ? Boolean(raw?.bonusLifeOnBlindWin) : false;
  const ghostViewOnEliminated =
    raw?.ghostViewOnEliminated === undefined
      ? Boolean(DEFAULT_BISCA_RULES.ghostViewOnEliminated)
      : Boolean(raw.ghostViewOnEliminated);

  return {
    initialLives,
    initialCards,
    turnTimerSeconds,
    botDifficulty,
    bonusLifeOnBlindWin,
    ghostViewOnEliminated,
  };
}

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

function getTrickCompleteAdvanceMs(
  hasLiveStamps: boolean,
  isFinalTrickOfRound: boolean
): number {
  const extraPauseMs = hasLiveStamps ? 2_000 : 0;
  const baseAdvanceMs = 1_150 + extraPauseMs;
  return isFinalTrickOfRound ? Math.max(2_000, baseAdvanceMs) : baseAdvanceMs;
}

function countLiveTrapAwards(match: BiscaMatchState): number {
  return (match.awardEvents ?? []).filter(
    (ev) => ev.kind === 'attonnato' || ev.kind === 'piccionato' || ev.kind === 'serpente'
  ).length;
}

function computeTurnKey(match: BiscaMatchState): string {
  return `${match.roundIndex}-${match.phase}-${match.turnIndex}-${match.tableTrick.length}`;
}

export function refreshMatchSchedules(
  state: ServerRoomState,
  nowMs: number,
  prevPhase?: BiscaMatchState['phase'],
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

  const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
  const isBlindRound = cardsCount === 1;

  // Trigger 5s post-dealer pause when transitioning BIDDING -> PLAYING on 2+ card rounds
  if (
    prevPhase === 'BIDDING' &&
    match.phase === 'PLAYING' &&
    prevRoundIndex === match.roundIndex &&
    !isBlindRound
  ) {
    state.bidPauseUntil = nowMs + BID_PAUSE_DURATION_MS;
  } else if (
    match.phase === 'BIDDING' ||
    match.phase === 'ROUND_SUMMARY' ||
    match.phase === 'GAME_OVER'
  ) {
    state.bidPauseUntil = null;
  } else if (state.bidPauseUntil !== null && nowMs >= state.bidPauseUntil) {
    state.bidPauseUntil = null;
  }

  const effectiveStartMs =
    state.bidPauseUntil !== null && state.bidPauseUntil > nowMs ? state.bidPauseUntil : nowMs;

  if (match.phase === 'TRICK_COMPLETE') {
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.nextBotActionAt = null;
    state.impatientReactionAt = null;
    state.activeTurnKey = null;
    const allTraps = (match.awardEvents ?? []).filter(
      (ev): ev is { kind: 'attonnato' | 'piccionato' | 'serpente'; playerId: string; roundNumber: number } =>
        ev.kind === 'attonnato' || ev.kind === 'piccionato' || ev.kind === 'serpente'
    );
    const newlyAdded = allTraps.slice(state.lastTrickAwardCount);
    const hasLiveStamps = newlyAdded.length > 0;
    const isFinalTrickOfRound = !match.players.some((p) => !p.eliminated && p.hand.length > 0);
    const advanceDelayMs = getTrickCompleteAdvanceMs(hasLiveStamps, isFinalTrickOfRound);
    if (state.trickAdvanceAt === null) {
      state.trickAdvanceAt = nowMs + advanceDelayMs;
    }

    // Contextual bot reaction for Attonnato/Piccionato/Serpiente
    const completedTricks = match.players.reduce((acc, p) => acc + p.tricksWon, 0);
    const trickKey = `${match.roundIndex}-${completedTricks}`;
    if (state.lastTrickReactionKey !== trickKey) {
      state.lastTrickReactionKey = trickKey;
      const decision = evaluateBotTrickReaction({
        trickAwards: newlyAdded,
        players: match.players,
        allowRandomBeers: false,
      });
      if (decision) {
        state.lastManualRoundByBot[decision.botId] = match.roundIndex;
        state.botReaction = {
          botId: decision.botId,
          emoji: decision.reaction.emoji,
          text: decision.reaction.text,
          sentAt: nowMs,
        };
      }
    }
    return;
  }

  // Leaving TRICK_COMPLETE resets trick timers and updates baseline trap award count
  state.trickAdvanceAt = null;
  state.lastTrickAwardCount = countLiveTrapAwards(match);

  if (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER') {
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.nextBotActionAt = null;
    state.impatientReactionAt = null;
    state.activeTurnKey = null;
    state.nextBeersAt = null;
    return;
  }

  const activePlayer = match.players[match.turnIndex];
  if (!activePlayer) {
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.nextBotActionAt = null;
    state.impatientReactionAt = null;
    state.activeTurnKey = null;
    return;
  }

  // Schedule occasional casual Beers? bot phrase during BIDDING/PLAYING
  const hasAliveBots = match.players.some((p) => p.isBot && !p.eliminated);
  if (hasAliveBots && state.nextBeersAt === null) {
    state.nextBeersAt = effectiveStartMs + 3_500 + Math.round(Math.random() * 8_000);
  } else if (!hasAliveBots) {
    state.nextBeersAt = null;
  }

  const isSingleCardPlay = match.phase === 'PLAYING' && activePlayer.hand.length === 1;
  const isHumanSingleAce =
    isSingleCardPlay && !activePlayer.isBot && isAceOfDenari(activePlayer.hand[0]);
  const isAutoLastCard = isSingleCardPlay && !isHumanSingleAce;

  const activePremove =
    match.phase === 'PLAYING' && !isBlindRound && !isSingleCardPlay && !activePlayer.isBot
      ? (match.premoves ?? []).find((pm) => pm.playerId === activePlayer.id) ?? null
      : null;

  if (activePremove && activePlayer.hand.some((c) => c.id === activePremove.cardId)) {
    state.nextBotActionAt = effectiveStartMs + PREMOVE_ACTION_DELAY_MS;
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.impatientReactionAt = null;
    state.activeTurnKey = null;
    return;
  }

  if (activePlayer.isBot || isAutoLastCard) {
    state.nextBotActionAt = effectiveStartMs + BOT_ACTION_DELAY_MS;
    state.turnStartedAt = null;
    state.turnDeadlineAt = null;
    state.impatientReactionAt = null;
    state.activeTurnKey = null;
    return;
  }

  // Human turn
  state.nextBotActionAt = null;
  const tKey = computeTurnKey(match);
  const isNewHumanTurn = state.activeTurnKey !== tKey;
  if (isNewHumanTurn) {
    state.activeTurnKey = tKey;
    state.turnStartedAt = effectiveStartMs;
  } else if (state.turnStartedAt == null) {
    state.turnStartedAt = effectiveStartMs;
  }
  if (match.rules.turnTimerSeconds > 0) {
    if (isNewHumanTurn || state.turnDeadlineAt === null) {
      state.turnDeadlineAt = effectiveStartMs + match.rules.turnTimerSeconds * 1000;
    }
  } else {
    state.turnDeadlineAt = null;
  }

  if (hasAliveBots && state.impatientTurnKey !== tKey) {
    state.impatientTurnKey = tKey;
    const impatientDelayMs =
      match.rules.turnTimerSeconds > 0
        ? Math.min(11_000, Math.max(7_000, Math.round(match.rules.turnTimerSeconds * 550)))
        : 11_000;
    state.impatientReactionAt = effectiveStartMs + impatientDelayMs;
  } else if (!hasAliveBots) {
    state.impatientReactionAt = null;
  }
}

export function createInitialRoomState(params: {
  roomCode: string;
  hostUid: string;
  hostName: string;
  rules?: Partial<BiscaRules>;
  reclaimSecret?: string | null;
  nowMs?: number;
}): { state: ServerRoomState; sessionToken: string } {
  const nowMs = params.nowMs ?? Date.now();
  const cleanName = sanitizePlayerName(params.hostName, 'Capitano');
  const normalizedRules = normalizeRules(params.rules);
  const sessionToken = generateSessionToken();
  const memberSecrets: Record<string, string> = {};
  if (isValidReclaimSecret(params.reclaimSecret)) {
    memberSecrets[params.hostUid] = params.reclaimSecret;
  }

  const state: ServerRoomState = {
    roomCode: params.roomCode,
    hostUid: params.hostUid,
    hostName: cleanName,
    status: 'LOBBY',
    gameType: DEFAULT_GAME_TYPE,
    memberUids: [params.hostUid],
    lobbyPlayers: [{ id: params.hostUid, name: cleanName, isBot: false }],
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
    reactionUsageRoundIndex: -1,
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
  nowMs?: number;
}): { ok: true; state: ServerRoomState; sessionToken: string } | RoomActionFailure {
  const { state, uid, playerName, existingToken, reclaimSecret } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (!state) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: 'Nessuna stanza trovata con questo codice. Controlla il codice o chiedi all’host di crearla.',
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
      message: `Sei stato rimosso ${MAX_LOBBY_KICKS_BEFORE_BAN} volte dalla stanza ${state.roomCode} dall’host e non puoi più rientrare.`,
      httpStatus: 403,
    };
  }

  if (state.memberUids.includes(uid)) {
    // Existing member rejoining
    if (state.status === 'PLAYING') {
      if (!state.match || state.match.phase === 'GAME_OVER') {
        return {
          ok: false,
          code: 'ALREADY_STARTED',
          message: `La partita nella stanza ${state.roomCode} è già terminata.`,
          httpStatus: 409,
        };
      }
      const seat = state.match.players.find((p) => p.id === uid);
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
    const existingSeatName =
      state.lobbyPlayers.find((p) => p.id === uid)?.name ??
      state.match?.players.find((p) => p.id === uid)?.name ??
      '';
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
  state.lobbyPlayers = [...state.lobbyPlayers, { id: uid, name: cleanName, isBot: false }];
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
    if (!state.memberUids.includes(uid)) {
      return { eligible: false, reason: 'not-member' };
    }
    if (!state.match || state.match.phase === 'GAME_OVER') {
      return { eligible: false, reason: 'game-over' };
    }
    const seat = state.match.players.find((p) => p.id === uid);
    if (!seat) return { eligible: false, reason: 'not-member' };
    if (seat.isBot) return { eligible: false, reason: 'replaced-by-bot' };
    return {
      eligible: true,
      roomCode: state.roomCode,
      status: 'PLAYING',
      playerName: seat.name,
      playerCount: state.match.players.length,
      roundNumber: state.match.roundIndex + 1,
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
    const seat = state.match.players.find((p) => p.id === uid);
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
    const activeOnline = candidates.find((uid) => {
      if (!isOnline(uid)) return false;
      const seat = state.match?.players.find((p) => p.id === uid);
      return Boolean(seat && !seat.eliminated);
    });
    if (activeOnline) return activeOnline;
  }

  const onlineCandidate = candidates.find(isOnline);
  return onlineCandidate ?? candidates[0] ?? null;
}

function promoteHost(state: ServerRoomState, nextHostUid: string, nowMs: number): void {
  state.hostUid = nextHostUid;
  state.hostName =
    state.lobbyPlayers.find((p) => p.id === nextHostUid)?.name ??
    state.match?.players.find((p) => p.id === nextHostUid)?.name ??
    'Capitano';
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

  switch (msg.type) {
    case 'ping':
    case 'pong':
    case 'sync':
    case 'request_chat':
    case 'register_push_token':
    case 'clear_push_token':
      return { ok: true, state, broadcastState: false };

    case 'update_rules': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo l’host può modificare le regole in lobby.',
        };
      }
      state.rules = normalizeRules(msg.rules);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'add_bot': {
      if (state.hostUid !== uid || state.status !== 'LOBBY') {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo l’host può aggiungere bot in lobby.',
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
          message: 'Solo l’host può rimuovere giocatori in lobby.',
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
      if (state.lobbyPlayers.length <= 5 && state.rules.initialCards === 6) {
        state.rules = { ...state.rules, initialCards: 8 };
      }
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
          kickedReason = `Sei stato rimosso ${MAX_LOBBY_KICKS_BEFORE_BAN} volte dalla stanza dall’host e non puoi più rientrare.`;
        } else {
          kickedCanRejoin = true;
          kickedReason =
            nextStrikes === 1
              ? 'Sei stato rimosso dalla stanza dall’host (1° avviso: puoi ancora rientrare).'
              : 'Sei stato rimosso dalla stanza dall’host (2° avviso: alla prossima rimozione non potrai più rientrare).';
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
          message: 'Solo l’host può avviare la partita.',
        };
      }
      if (state.lobbyPlayers.length < 2) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: 'Servono almeno 2 pirati per iniziare.',
        };
      }
      if (
        state.status === 'PLAYING' &&
        state.match?.phase === 'GAME_OVER' &&
        getPendingRematchPlayerIds(
          state.match.players,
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
      const resolvedRules: BiscaRules =
        state.lobbyPlayers.length <= 2
          ? { ...state.rules, bonusLifeOnBlindWin: false }
          : state.rules;
      state.rules = resolvedRules;
      state.status = 'PLAYING';
      state.matchSeq = (state.matchSeq ?? 0) + 1;
      state.rematchReadyUids = [];
      state.reactions = {};
      state.reactionUsageRoundIndex = 0;
      state.reactionCountsByUid = {};
      state.botReaction = undefined;
      state.lastManualRoundByBot = {};
      state.lastTrickAwardCount = 0;
      state.lastTrickReactionKey = null;
      state.impatientTurnKey = null;
      state.activeTurnKey = null;
      state.turnStartedAt = null;
      state.lastNudgeAt = null;
      state.nextBeersAt = null;
      state.match = createMatch(state.lobbyPlayers, resolvedRules, createCryptoRng(), {
        randomizeSeating: true,
        randomizeDealer: true,
      });
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'return_to_lobby': {
      if (state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo l’host può riportare la ciurma in lobby.',
        };
      }
      state.status = 'LOBBY';
      state.match = null;
      state.rematchReadyUids = [];
      state.activeTurnKey = null;
      state.turnStartedAt = null;
      state.lastNudgeAt = null;
      state.offlineUids = state.memberUids.filter((id) => !connectedUids.has(id));
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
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
          closedReason: 'La stanza è stata chiusa dall’host.',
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
      if (state.lobbyPlayers.length <= 5 && state.rules.initialCards === 6) {
        state.rules = { ...state.rules, initialCards: 8 };
      }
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
        state.status = 'LOBBY';
        state.match = null;
        state.rematchReadyUids = [];
        state.activeTurnKey = null;
        state.turnStartedAt = null;
        state.lastNudgeAt = null;
        refreshMatchSchedules(state, nowMs);
        state.updatedAt = nowMs;
        return { ok: true, state, broadcastState: true };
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

    case 'bid': {
      const match = state.match;
      if (state.status !== 'PLAYING' || !match || match.phase !== 'BIDDING') {
        return { ok: true, state, broadcastState: false };
      }
      if (match.roundIndex !== msg.roundIndex || match.turnIndex !== msg.turnIndex) {
        return { ok: true, state, broadcastState: false };
      }
      const activeBidder = match.players[match.turnIndex];
      if (!activeBidder || activeBidder.isBot || activeBidder.id !== uid) {
        return { ok: false, code: 'FORBIDDEN', message: 'Non è il tuo turno di dichiarare.' };
      }
      const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
      if (!Number.isInteger(msg.value) || msg.value < 0 || msg.value > cardsCount) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Dichiarazione non valida.' };
      }
      const forbidden = getForbiddenDeclaration(match, match.turnIndex);
      if (forbidden !== null && msg.value === forbidden) {
        return {
          ok: false,
          code: 'INVALID_ACTION',
          message: `Come mazziere non puoi dichiarare ${forbidden}.`,
        };
      }
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      state.match = submitDeclaration(match, uid, msg.value);
      refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'play_card': {
      const match = state.match;
      if (state.status !== 'PLAYING' || !match || match.phase !== 'PLAYING') {
        return { ok: true, state, broadcastState: false };
      }
      if (state.bidPauseUntil !== null && nowMs < state.bidPauseUntil) {
        return { ok: true, state, broadcastState: false };
      }
      if (match.roundIndex !== msg.roundIndex || match.turnIndex !== msg.turnIndex) {
        return { ok: true, state, broadcastState: false };
      }
      const active = match.players[match.turnIndex];
      if (!active || active.isBot || active.id !== uid) {
        return { ok: false, code: 'FORBIDDEN', message: 'Non è il tuo turno.' };
      }
      const card = active.hand.find((c) => c.id === msg.cardId);
      if (!card) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Carta non presente in mano.' };
      }
      const aceChoice: AceDenariChoice | undefined = isAceOfDenari(card)
        ? msg.aceChoice === 'min'
          ? 'min'
          : 'max'
        : undefined;
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      state.match = playCard(match, uid, card.id, aceChoice);
      state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
      refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'set_premove': {
      const match = state.match;
      if (
        state.status !== 'PLAYING' ||
        !match ||
        (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
        match.roundIndex !== msg.roundIndex
      ) {
        return { ok: true, state, broadcastState: false };
      }
      const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
      if (cardsCount === 1) {
        return { ok: true, state, broadcastState: false };
      }
      const actor = match.players.find((p) => p.id === uid && !p.eliminated && !p.isBot);
      if (!actor || !actor.hand.some((c) => c.id === msg.cardId)) {
        return { ok: true, state, broadcastState: false };
      }
      const card = actor.hand.find((c) => c.id === msg.cardId)!;
      const aceChoice: AceDenariChoice | undefined = isAceOfDenari(card)
        ? msg.aceChoice === 'min'
          ? 'min'
          : 'max'
        : undefined;

      // If it already became this player's turn:
      // - if bid pause is over, play immediately;
      // - if bid pause is still active, no-op safely instead of throwing in setMatchPremove.
      const bidPauseActive = state.bidPauseUntil !== null && nowMs < state.bidPauseUntil;
      if (match.phase === 'PLAYING' && match.players[match.turnIndex]?.id === uid) {
        if (bidPauseActive) {
          return { ok: true, state, broadcastState: false };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        state.match = playCard(match, uid, card.id, aceChoice);
        state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
        refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
        state.updatedAt = nowMs;
        return { ok: true, state, broadcastState: true };
      }

      if (actor.hand.length <= 1) {
        return { ok: true, state, broadcastState: false };
      }
      state.match = setMatchPremove(match, uid, card.id, aceChoice);
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'clear_premove': {
      const match = state.match;
      if (
        state.status !== 'PLAYING' ||
        !match ||
        (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
        match.roundIndex !== msg.roundIndex
      ) {
        return { ok: true, state, broadcastState: false };
      }
      const next = clearMatchPremove(match, uid);
      if (next === match) {
        return { ok: true, state, broadcastState: false };
      }
      state.match = next;
      refreshMatchSchedules(state, nowMs);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'next_round': {
      const match = state.match;
      if (
        state.status !== 'PLAYING' ||
        !match ||
        match.phase !== 'ROUND_SUMMARY' ||
        match.roundIndex !== msg.roundIndex
      ) {
        return { ok: true, state, broadcastState: false };
      }
      if (state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo l’host può avviare il prossimo round.',
        };
      }
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      state.match = startNextRound(match, createCryptoRng());
      state.reactionUsageRoundIndex = state.match.roundIndex;
      state.reactionCountsByUid = {};
      refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
      state.updatedAt = nowMs;
      return { ok: true, state, broadcastState: true };
    }

    case 'convert_to_bot': {
      const match = state.match;
      if (state.status !== 'PLAYING' || !match || state.hostUid !== uid) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Solo l’host può affidare un posto al bot.',
        };
      }
      if (msg.targetPlayerId === state.hostUid) {
        return { ok: false, code: 'INVALID_ACTION', message: 'Non puoi sostituire l’host.' };
      }
      const next = convertPlayerToBot(match, msg.targetPlayerId);
      if (next === match) {
        return { ok: true, state, broadcastState: false };
      }
      state.match = next;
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
        state.match.phase !== 'GAME_OVER'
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
        const roundIdx = state.match.roundIndex;
        if (state.reactionUsageRoundIndex !== roundIdx) {
          state.reactionUsageRoundIndex = roundIdx;
          state.reactionCountsByUid = {};
        }
        const counts = state.reactionCountsByUid ?? {};
        const used = counts[uid] ?? 0;
        if (used >= MAX_HUMAN_REACTIONS_PER_ROUND) {
          return {
            ok: false,
            code: 'COOLDOWN',
            message: `Hai già usato tutte le ${MAX_HUMAN_REACTIONS_PER_ROUND} frasi di questo round.`,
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
      if (
        state.status !== 'PLAYING' ||
        !match ||
        (match.phase !== 'BIDDING' && match.phase !== 'PLAYING')
      ) {
        return { ok: true, state, broadcastState: false };
      }
      const bidPauseActive = state.bidPauseUntil !== null && nowMs < state.bidPauseUntil;
      if (match.phase === 'PLAYING' && bidPauseActive) {
        return { ok: true, state, broadcastState: false };
      }
      const active = match.players[match.turnIndex];
      if (!active || active.isBot || active.eliminated || active.id === uid) {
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
      const fromName =
        state.lobbyPlayers.find((p) => p.id === uid)?.name ??
        match.players.find((p) => p.id === uid)?.name ??
        'Un pirata';
      state.lastNudgeAt = nowMs;
      state.updatedAt = nowMs;
      const nudgeEvent: TurnNudgeEvent = {
        targetUid: active.id,
        targetName: active.name,
        fromUid: uid,
        fromName,
        sentAt: nowMs,
      };
      const targetToken = state.pushTokens?.[active.id];
      const extraPushAlerts: RoomPushAlertIntent[] | undefined = targetToken
        ? [
            {
              uid: active.id,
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
      const senderName =
        state.lobbyPlayers.find((p) => p.id === uid)?.name ??
        state.match?.players.find((p) => p.id === uid)?.name ??
        'Pirata';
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
        for (const p of state.match.players) {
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
      return { ok: true, state, broadcastState: false, newChatMessage: chatMsg };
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
      return { ok: false, code: 'INVALID_ACTION', message: 'Azione non riconosciuta.' };
    }
  }
}

export function processServerAlarmTick(
  state: ServerRoomState,
  connectedUids: ReadonlySet<string>,
  nowMs: number
): { state: ServerRoomState | null; changed: boolean } {
  // 1. Cleanup completely abandoned or idle rooms
  if (
    (connectedUids.size === 0 &&
      state.allDisconnectedSince !== null &&
      nowMs - state.allDisconnectedSince >= EMPTY_ROOM_CLEANUP_MS) ||
    nowMs - state.updatedAt >= IDLE_ROOM_TTL_MS
  ) {
    return { state: null, changed: true };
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

  // 3. Clear expired bid pause banner
  if (state.bidPauseUntil !== null && nowMs >= state.bidPauseUntil) {
    state.bidPauseUntil = null;
    refreshMatchSchedules(state, nowMs);
    changed = true;
  }

  // 4. Advance TRICK_COMPLETE
  if (match.phase === 'TRICK_COMPLETE' && state.trickAdvanceAt !== null && nowMs >= state.trickAdvanceAt) {
    const prevPhase = match.phase;
    const prevRound = match.roundIndex;
    state.trickAdvanceAt = null;
    state.match = advanceAfterTrick(match);
    refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
    state.updatedAt = nowMs;
    return { state, changed: true };
  }

  // 5. Bot turns, 1-card auto-play & locked human premoves
  if (
    (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
    (state.bidPauseUntil === null || nowMs >= state.bidPauseUntil) &&
    state.nextBotActionAt !== null &&
    nowMs >= state.nextBotActionAt
  ) {
    const active = match.players[match.turnIndex];
    if (active) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
      const isBlindRound = cardsCount === 1;

      if (match.phase === 'BIDDING' && active.isBot) {
        const bid = chooseBotDeclaration(match, active.id);
        state.match = submitDeclaration(match, active.id, bid);
        refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
        state.updatedAt = nowMs;
        return { state, changed: true };
      }

      if (match.phase === 'PLAYING') {
        const pm =
          !active.isBot && !isBlindRound && active.hand.length > 1
            ? (match.premoves ?? []).find((entry) => entry.playerId === active.id)
            : undefined;
        if (pm && active.hand.some((c) => c.id === pm.cardId)) {
          state.match = playCard(match, active.id, pm.cardId, pm.aceChoice);
          state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
          refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
          state.updatedAt = nowMs;
          return { state, changed: true };
        }
        if (active.hand.length === 1) {
          const lastCard = active.hand[0];
          if (active.isBot || !isAceOfDenari(lastCard)) {
            const aceChoice: AceDenariChoice | undefined = isAceOfDenari(lastCard)
              ? (active.declaration ?? 0) > active.tricksWon
                ? 'max'
                : 'min'
              : undefined;
            state.match = playCard(match, active.id, lastCard.id, aceChoice);
            state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
            refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
            state.updatedAt = nowMs;
            return { state, changed: true };
          }
        }
        if (active.isBot && active.hand.length > 0) {
          const move = chooseBotPlay(match, active.id);
          state.match = playCard(match, active.id, move.cardId, move.aceChoice);
          state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
          refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
          state.updatedAt = nowMs;
          return { state, changed: true };
        }
      }
    }
    state.nextBotActionAt = null;
  }

  // 6. Human decision timeout enforcement
  if (
    (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
    (state.bidPauseUntil === null || nowMs >= state.bidPauseUntil) &&
    state.turnDeadlineAt !== null &&
    nowMs >= state.turnDeadlineAt
  ) {
    const active = match.players[match.turnIndex];
    if (active && !active.isBot) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      if (match.phase === 'BIDDING') {
        const autoBid = chooseBotDeclaration(match, active.id);
        state.match = submitDeclaration(match, active.id, autoBid);
      } else if (active.hand.length > 0) {
        if (active.hand.length === 1 && isAceOfDenari(active.hand[0])) {
          state.match = playCard(match, active.id, active.hand[0].id, 'max');
        } else {
          const move = chooseBotPlay(match, active.id);
          state.match = playCard(match, active.id, move.cardId, move.aceChoice);
        }
        state.match.awardEvents = boundMatchAwardEventsForFirestore(state.match.awardEvents ?? []);
      }
      refreshMatchSchedules(state, nowMs, prevPhase, prevRound);
      state.updatedAt = nowMs;
      return { state, changed: true };
    }
  }

  // 7. Impatient bot reaction on slow human turn
  if (
    (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
    state.impatientReactionAt !== null &&
    nowMs >= state.impatientReactionAt
  ) {
    state.impatientReactionAt = null;
    const active = match.players[match.turnIndex];
    if (active && !active.isBot) {
      const picked = chooseImpatientBotReaction({
        players: match.players,
        activePlayerId: active.id,
      });
      if (picked) {
        state.lastManualRoundByBot[picked.botId] = match.roundIndex;
        state.botReaction = {
          botId: picked.botId,
          emoji: picked.reaction.emoji,
          text: picked.reaction.text,
          sentAt: nowMs,
        };
        state.updatedAt = nowMs;
        changed = true;
      }
    }
  }

  // 8. Occasional casual "Beers?" bot phrase
  if (
    (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
    state.nextBeersAt !== null &&
    nowMs >= state.nextBeersAt
  ) {
    state.nextBeersAt = nowMs + 6_000 + Math.round(Math.random() * 8_000);
    const decision = chooseAnytimeBeersBotReaction({
      players: match.players,
      roundIndex: match.roundIndex,
      lastManualRoundByBot: state.lastManualRoundByBot,
    });
    if (decision) {
      state.lastManualRoundByBot[decision.botId] = match.roundIndex;
      state.botReaction = {
        botId: decision.botId,
        emoji: decision.reaction.emoji,
        text: decision.reaction.text,
        sentAt: nowMs,
      };
      state.updatedAt = nowMs;
      changed = true;
    }
  }

  return { state, changed };
}

export interface SocketLivenessEntry {
  lastSeenAt: number;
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
  } else {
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
  eventType: 'match_start' | 'turn_bid' | 'turn_play' | 'turn_nudge';
  roomCode: string;
  eventKey: string;
}

export function captureRoomAlertState(
  state: ServerRoomState | null,
  _nowMs?: number
): RoomAlertStateSnapshot | null {
  if (!state) return null;
  const match = state.status === 'PLAYING' ? state.match : null;
  const phase = match?.phase ?? '';
  const bidPauseActive = state.bidPauseUntil !== null;
  const activeSeat = match ? match.players[match.turnIndex] : null;
  const activeHumanTurnUid =
    match &&
    activeSeat &&
    !activeSeat.isBot &&
    (phase === 'BIDDING' || (phase === 'PLAYING' && !bidPauseActive))
      ? activeSeat.id
      : null;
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

  const alerts: RoomPushAlertIntent[] = [];
  const isMatchStartTransition =
    (prev.status === 'LOBBY' && next.status === 'PLAYING') ||
    (prev.phase === 'GAME_OVER' && next.status === 'PLAYING' && next.phase !== 'GAME_OVER');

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

  // 2. Active human turn rising edge (BIDDING or PLAYING after any 5s bid pause)
  if (
    next.status === 'PLAYING' &&
    nextState.match &&
    next.activeHumanTurnUid &&
    next.activeHumanTurnUid !== prev.activeHumanTurnUid &&
    next.activeHumanTurnUid !== actorUid
  ) {
    const token = pushTokens[next.activeHumanTurnUid];
    if (token) {
      if (next.phase === 'BIDDING') {
        alerts.push({
          uid: next.activeHumanTurnUid,
          token,
          eventType: 'turn_bid',
          roomCode: nextState.roomCode,
          eventKey: `turn_bid:${nextState.roomCode}:r${nextState.match.roundIndex}:t${nextState.match.turnIndex}`,
          title: 'È il tuo turno di dichiarare!',
          body: 'Quanti anni sull’Olandese betti?',
        });
      } else if (next.phase === 'PLAYING') {
        alerts.push({
          uid: next.activeHumanTurnUid,
          token,
          eventType: 'turn_play',
          roomCode: nextState.roomCode,
          eventKey: `turn_play:${nextState.roomCode}:r${nextState.match.roundIndex}:p${nextState.match.playedInRound?.length ?? 0}:t${nextState.match.turnIndex}`,
          title: 'È il tuo turno!',
          body: 'Butta una carta e attonna il serpiente!',
        });
      }
    }
  }

  return alerts;
}

/**
 * Anti-cheat per-viewer state projection:
 * - Normal rounds: viewer only receives their own real hand; other players' hands are masked.
 * - 1-card blind rounds: viewer sees opponents' real cards; viewer's OWN card is masked
 *   UNLESS it's their turn to play and it's Asso di Denari (needed for MAX/MIN choice modal).
 * - Vista Fantasma: eliminated players receive all real hands when `ghostViewOnEliminated` is enabled.
 */
export function sanitizeMatchForViewer(
  match: BiscaMatchState,
  viewerUid: string
): BiscaMatchState {
  // Never leak hidden dealt-hand badges (armadio / armadio_a_parete) before GAME_OVER
  const sanitizedAwards =
    match.phase === 'GAME_OVER'
      ? match.awardEvents
      : (match.awardEvents ?? []).filter(
          (ev) => ev.kind !== 'armadio' && ev.kind !== 'armadio_a_parete'
        );

  if (match.phase === 'GAME_OVER') {
    return match;
  }
  if (match.phase === 'ROUND_SUMMARY') {
    return {
      ...match,
      awardEvents: sanitizedAwards,
    };
  }

  const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
  const isBlindRound = cardsCount === 1;
  const viewer = match.players.find((p) => p.id === viewerUid && !p.isBot);
  const canGhostPeek = Boolean(match.rules.ghostViewOnEliminated && viewer?.eliminated);
  const activePlayer = match.players[match.turnIndex];

  const maskedPlayers = match.players.map((player, pIdx) => {
    const isSelf = player.id === viewerUid && !player.isBot;
    let shouldReveal = false;

    if (canGhostPeek) {
      shouldReveal = true;
    } else if (isBlindRound) {
      if (!isSelf) {
        shouldReveal = true;
      } else if (
        match.phase === 'PLAYING' &&
        activePlayer?.id === viewerUid &&
        !activePlayer.isBot &&
        player.hand.length === 1 &&
        isAceOfDenari(player.hand[0])
      ) {
        shouldReveal = true;
      }
    } else {
      shouldReveal = isSelf;
    }

    if (shouldReveal) {
      return player;
    }

    const hiddenHand: CardInstance[] = player.hand.map((_, cIdx) => ({
      id: `hidden-${pIdx}-${cIdx}`,
      suit: 'bastoni',
      rank: 1,
    }));
    return { ...player, hand: hiddenHand };
  });

  // Mask other players' premove card IDs (keep playerId so "Premove pronta" badge works without leaking card!)
  const maskedPremoves = (match.premoves ?? []).map((pm) =>
    pm.playerId === viewerUid
      ? pm
      : { playerId: pm.playerId, cardId: 'hidden-premove' }
  );

  return {
    ...match,
    players: maskedPlayers,
    premoves: maskedPremoves,
    awardEvents: sanitizedAwards,
  };
}

export function buildClientRoomSnapshot(
  state: ServerRoomState,
  viewerUid: string,
  connectedUids: ReadonlySet<string>,
  nowMs: number = Date.now()
): RealtimeRoomSnapshot {
  const effectivePings: Record<string, number> = { ...state.playerPings };
  const effectiveOffline = new Set<string>(state.offlineUids);

  for (const uid of state.memberUids) {
    if (connectedUids.has(uid)) {
      effectivePings[uid] = nowMs;
      effectiveOffline.delete(uid);
    }
  }

  const currentRoundIdx = state.match?.roundIndex ?? -1;
  const reactionCountsThisRound =
    state.status === 'PLAYING' &&
    state.match &&
    state.reactionUsageRoundIndex === currentRoundIdx &&
    state.reactionCountsByUid
      ? { ...state.reactionCountsByUid }
      : {};

  return {
    roomCode: state.roomCode,
    hostUid: state.hostUid,
    hostName: state.hostName,
    status: state.status,
    gameType: normalizeGameType(state.gameType),
    memberUids: [...state.memberUids],
    lobbyPlayers: state.lobbyPlayers.map((p) => ({ ...p })),
    rules: { ...state.rules },
    match: state.match ? sanitizeMatchForViewer(state.match, viewerUid) : null,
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
    reactionCountsThisRound,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}
