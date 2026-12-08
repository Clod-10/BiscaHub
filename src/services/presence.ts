export const ONLINE_PRESENCE_TIMEOUT_MS = 10_000;
export const HOST_FAILOVER_TIMEOUT_MS = 12_000;
export const LOBBY_PRESENCE_TIMEOUT_MS = 10_000;
export const LOBBY_HOST_FAILOVER_TIMEOUT_MS = 11_000;
export const LOBBY_HEARTBEAT_INTERVAL_MS = 3_000;
export const GAME_HEARTBEAT_INTERVAL_MS = 3_000;
export const NETWORK_OFFLINE_DEBOUNCE_MS = 2_800;

export interface NetworkDebounceController {
  isOnline: () => boolean;
  handleOfflineSignal: (bypassNavigatorCheck?: boolean) => void;
  handleOnlineSignal: () => void;
  dispose: () => void;
}

export function createDebouncedNetworkMonitor(params: {
  initialOnline?: boolean;
  debounceMs?: number;
  checkNavigatorOnline?: () => boolean;
  onChange: (online: boolean) => void;
}): NetworkDebounceController {
  const {
    initialOnline = true,
    debounceMs = NETWORK_OFFLINE_DEBOUNCE_MS,
    checkNavigatorOnline,
    onChange,
  } = params;

  let currentOnline = initialOnline;
  let offlineTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingBypassNavigatorCheck = false;
  let disposed = false;

  const clearOfflineTimer = () => {
    if (offlineTimer !== null) {
      clearTimeout(offlineTimer);
      offlineTimer = null;
    }
    pendingBypassNavigatorCheck = false;
  };

  const handleOnlineSignal = () => {
    if (disposed) return;
    clearOfflineTimer();
    if (!currentOnline) {
      currentOnline = true;
      onChange(true);
    }
  };

  const handleOfflineSignal = (bypassNavigatorCheck: boolean = false) => {
    if (disposed || !currentOnline) return;
    if (bypassNavigatorCheck) {
      pendingBypassNavigatorCheck = true;
    }
    if (offlineTimer !== null) return;
    offlineTimer = setTimeout(() => {
      const shouldBypass = pendingBypassNavigatorCheck;
      offlineTimer = null;
      pendingBypassNavigatorCheck = false;
      if (disposed) return;
      if (!shouldBypass && checkNavigatorOnline && checkNavigatorOnline()) {
        return;
      }
      if (currentOnline) {
        currentOnline = false;
        onChange(false);
      }
    }, debounceMs);
  };

  const dispose = () => {
    disposed = true;
    clearOfflineTimer();
  };

  return {
    isOnline: () => currentOnline,
    handleOfflineSignal,
    handleOnlineSignal,
    dispose,
  };
}

export function getPresenceTimeoutMs(status?: 'LOBBY' | 'PLAYING'): number {
  return status === 'LOBBY' ? LOBBY_PRESENCE_TIMEOUT_MS : ONLINE_PRESENCE_TIMEOUT_MS;
}

export function getHostFailoverTimeoutMs(status?: 'LOBBY' | 'PLAYING'): number {
  return status === 'LOBBY' ? LOBBY_HOST_FAILOVER_TIMEOUT_MS : HOST_FAILOVER_TIMEOUT_MS;
}

export const SAVED_ROOM_TTL_MS = 60_000;

export function isSavedRoomSessionFresh(
  savedAt: number,
  nowMs: number = Date.now(),
  ttlMs: number = SAVED_ROOM_TTL_MS
): boolean {
  if (!Number.isFinite(savedAt)) return false;
  return nowMs - savedAt <= ttlMs;
}

export function isUserStillRoomMember(
  room:
    | {
        status?: 'LOBBY' | 'PLAYING';
        memberUids?: readonly string[];
        kickedUids?: readonly string[];
        lobbyPlayers?: readonly { id: string; name?: string }[];
        match?: { players?: readonly { id: string; name?: string; isBot?: boolean }[] } | null;
      }
    | null
    | undefined,
  uid: string | null | undefined
): boolean {
  if (!room || !uid || !Array.isArray(room.memberUids)) return false;
  if (Array.isArray(room.kickedUids) && room.kickedUids.includes(uid)) return false;
  if (!room.memberUids.includes(uid)) return false;
  if (room.status !== 'PLAYING' && Array.isArray(room.lobbyPlayers)) {
    return room.lobbyPlayers.some((p) => p.id === uid);
  }
  if (room.status === 'PLAYING' && room.match && Array.isArray(room.match.players)) {
    return room.match.players.some((p) => p.id === uid && !p.isBot);
  }
  return true;
}

export type QuickRejoinEligibility =
  | {
      eligible: true;
      roomCode: string;
      status: 'LOBBY' | 'PLAYING';
      playerName: string;
      playerCount: number;
      roundNumber: number;
    }
  | {
      eligible: false;
      reason: 'missing' | 'kicked' | 'not-member' | 'game-over' | 'replaced-by-bot';
    };

export function evaluateQuickRejoinEligibility(
  room:
    | {
        roomCode?: string;
        status?: 'LOBBY' | 'PLAYING';
        memberUids?: readonly string[];
        kickedUids?: readonly string[];
        lobbyPlayers?: readonly { id: string; name: string; isBot?: boolean }[];
        match?: {
          phase?: string;
          roundIndex?: number;
          players?: readonly { id: string; name: string; isBot?: boolean }[];
        } | null;
      }
    | null
    | undefined,
  uid: string | null | undefined
): QuickRejoinEligibility {
  if (!room || !uid || !Array.isArray(room.memberUids)) {
    return { eligible: false, reason: 'missing' };
  }
  if (Array.isArray(room.kickedUids) && room.kickedUids.includes(uid)) {
    return { eligible: false, reason: 'kicked' };
  }
  if (!room.memberUids.includes(uid)) {
    return { eligible: false, reason: 'not-member' };
  }

  const status = room.status === 'PLAYING' ? 'PLAYING' : 'LOBBY';
  if (status === 'PLAYING') {
    if (!room.match || room.match.phase === 'GAME_OVER') {
      return { eligible: false, reason: 'game-over' };
    }
    const seat = room.match.players?.find((p) => p.id === uid);
    if (!seat) {
      return { eligible: false, reason: 'not-member' };
    }
    if (seat.isBot) {
      return { eligible: false, reason: 'replaced-by-bot' };
    }
    return {
      eligible: true,
      roomCode: room.roomCode ?? '',
      status: 'PLAYING',
      playerName: seat.name,
      playerCount: room.match.players?.length ?? room.lobbyPlayers?.length ?? 0,
      roundNumber: (room.match.roundIndex ?? 0) + 1,
    };
  }

  const lobbySeat = room.lobbyPlayers?.find((p) => p.id === uid && !p.isBot);
  if (!lobbySeat) {
    return { eligible: false, reason: 'not-member' };
  }
  return {
    eligible: true,
    roomCode: room.roomCode ?? '',
    status: 'LOBBY',
    playerName: lobbySeat.name,
    playerCount: room.lobbyPlayers?.length ?? 0,
    roundNumber: 0,
  };
}

export function getPrioritizedNonHostUids(params: {
  memberUids: readonly string[];
  hostUid: string;
  playerPings?: Record<string, unknown>;
  serverNowMs: number;
  status?: 'LOBBY' | 'PLAYING';
}): string[] {
  const { memberUids, hostUid, playerPings, serverNowMs, status } = params;
  const timeoutMs = getPresenceTimeoutMs(status);
  const nonHostUids = memberUids.filter((uid) => uid !== hostUid);
  const onlineNonHosts = nonHostUids.filter((uid) =>
    isPlayerPingRecent(playerPings?.[uid], serverNowMs, timeoutMs)
  );
  return [
    ...onlineNonHosts,
    ...nonHostUids.filter((uid) => !onlineNonHosts.includes(uid)),
  ];
}

export function pickNextHostCandidateUid(params: {
  memberUids: readonly string[];
  hostUid: string;
  playerPings?: Record<string, unknown>;
  serverNowMs: number;
  status?: 'LOBBY' | 'PLAYING';
}): string | null {
  const prioritized = getPrioritizedNonHostUids(params);
  return prioritized[0] ?? null;
}

export function getHostTakeoverCandidateRank(params: {
  memberUids: readonly string[];
  hostUid: string;
  candidateUid: string;
  playerPings?: Record<string, unknown>;
  serverNowMs: number;
  status?: 'LOBBY' | 'PLAYING';
}): number {
  const prioritized = getPrioritizedNonHostUids(params);
  const idx = prioritized.indexOf(params.candidateUid);
  return idx >= 0 ? idx : Math.max(0, prioritized.length - 1);
}

export function firestoreTimestampToMillis(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object') {
    const maybe = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof maybe.toMillis === 'function') {
      return maybe.toMillis();
    }
    if (typeof maybe.seconds === 'number') {
      return maybe.seconds * 1000 + Math.floor((maybe.nanoseconds ?? 0) / 1e6);
    }
  }
  return null;
}

export function estimateServerClockOffsetMs(
  room: { playerPings?: Record<string, unknown>; hostPingAt?: unknown; updatedAt?: unknown } | null | undefined,
  myUid: string | null | undefined,
  localNowMs: number = Date.now()
): number | null {
  if (!room) return null;
  const myPingMs = myUid ? firestoreTimestampToMillis(room.playerPings?.[myUid]) : null;
  if (myPingMs !== null) {
    return myPingMs - localNowMs;
  }
  const hostPingMs = firestoreTimestampToMillis(room.hostPingAt);
  if (hostPingMs !== null) {
    return hostPingMs - localNowMs;
  }
  const updatedMs = firestoreTimestampToMillis(room.updatedAt);
  if (updatedMs !== null) {
    return updatedMs - localNowMs;
  }
  return null;
}

export interface RoomPresenceEntry {
  uid: string;
  lastPingAt?: unknown;
  offline?: boolean;
  online?: boolean;
}

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'resource-exhausted') return true;
  const message =
    error instanceof Error
      ? error.message.toLowerCase()
      : String((error as { message?: unknown }).message ?? '').toLowerCase();
  return (
    message.includes('resource-exhausted') ||
    message.includes('resource_exhausted') ||
    message.includes('quota exceeded')
  );
}

export function mergeRoomPresence(params: {
  roomPings?: Record<string, unknown>;
  hostPingAt?: unknown;
  hostUid?: string;
  offlineUids?: readonly string[];
  roomUpdatedAt?: unknown;
  presenceDocs?: Record<string, RoomPresenceEntry>;
  rtdbPresenceDocs?: Record<string, RoomPresenceEntry>;
}): {
  playerPings: Record<string, unknown>;
  hostPingAt: unknown;
  offlineUids: string[];
} {
  const {
    roomPings,
    hostPingAt,
    hostUid,
    offlineUids,
    roomUpdatedAt,
    presenceDocs,
    rtdbPresenceDocs,
  } = params;
  const mergedPings: Record<string, unknown> = { ...(roomPings ?? {}) };
  const mergedOfflineSet = new Set<string>(offlineUids ?? []);
  const roomUpdatedMs = firestoreTimestampToMillis(roomUpdatedAt);
  let mergedHostPingAt: unknown = hostPingAt;
  let mergedHostMs = firestoreTimestampToMillis(hostPingAt);

  const applyDocs = (docs: Record<string, RoomPresenceEntry> | undefined, trustOnlineRecovery: boolean) => {
    if (!docs) return;
    for (const [uid, entry] of Object.entries(docs)) {
      const entryMs = firestoreTimestampToMillis(entry.lastPingAt);
      const existingMs = firestoreTimestampToMillis(mergedPings[uid]);
      if (entryMs !== null && (existingMs === null || entryMs >= existingMs)) {
        mergedPings[uid] = entry.lastPingAt;
      }
      if (entry.offline === true) {
        mergedOfflineSet.add(uid);
      } else if (
        trustOnlineRecovery &&
        entry.online === true &&
        entry.offline === false &&
        entryMs !== null &&
        (roomUpdatedMs === null || entryMs >= roomUpdatedMs - 1_500)
      ) {
        mergedOfflineSet.delete(uid);
      }
      if (hostUid && uid === hostUid && entryMs !== null) {
        if (mergedHostMs === null || entryMs >= mergedHostMs) {
          mergedHostMs = entryMs;
          mergedHostPingAt = entry.lastPingAt;
        }
      }
    }
  };

  applyDocs(presenceDocs, false);
  applyDocs(rtdbPresenceDocs, true);

  return {
    playerPings: mergedPings,
    hostPingAt: mergedHostPingAt,
    offlineUids: Array.from(mergedOfflineSet),
  };
}

export function isPlayerPingRecent(
  pingValue: unknown,
  serverNowMs: number,
  timeoutMs: number = ONLINE_PRESENCE_TIMEOUT_MS
): boolean {
  const pingMs = firestoreTimestampToMillis(pingValue);
  if (pingMs === null) return true;
  return serverNowMs - pingMs < timeoutMs;
}

export function resolveOnlinePlayerStatus(params: {
  isOnline: boolean;
  isBot: boolean;
  playerId: string;
  hostUid?: string;
  hostPingAt?: unknown;
  playerPings?: Record<string, unknown>;
  offlineUids?: readonly string[];
  serverNowMs: number;
  observedActivityMs?: number | null;
  localNowMs?: number;
  playingPingBlocked?: boolean;
  isTimedOut?: boolean;
  isLocalPlayerOffline?: boolean;
  presenceTimeoutMs?: number;
  authoritativePresence?: boolean;
}): boolean {
  const {
    isOnline,
    isBot,
    playerId,
    hostUid,
    hostPingAt,
    playerPings,
    offlineUids,
    serverNowMs,
    observedActivityMs = null,
    localNowMs = Date.now(),
    playingPingBlocked = false,
    isTimedOut = false,
    isLocalPlayerOffline = false,
    presenceTimeoutMs = ONLINE_PRESENCE_TIMEOUT_MS,
    authoritativePresence = false,
  } = params;

  if (!isOnline || isBot) return true;
  if (isLocalPlayerOffline) return false;
  if (offlineUids?.includes(playerId)) return false;
  if (authoritativePresence) return true;

  if (
    typeof observedActivityMs === 'number' &&
    Number.isFinite(observedActivityMs) &&
    localNowMs - observedActivityMs < presenceTimeoutMs
  ) {
    return true;
  }

  const playerPing = playerPings?.[playerId];
  if (hostUid && playerId === hostUid) {
    const hostMs = firestoreTimestampToMillis(hostPingAt);
    const playerMs = firestoreTimestampToMillis(playerPing);
    if (hostMs === null && playerMs === null) return true;
    const latestMs = Math.max(hostMs ?? -Infinity, playerMs ?? -Infinity);
    return serverNowMs - latestMs < presenceTimeoutMs;
  }

  if (playingPingBlocked) {
    if (typeof observedActivityMs === 'number' && Number.isFinite(observedActivityMs)) {
      return false;
    }
    return !isTimedOut;
  }

  return isPlayerPingRecent(playerPing, serverNowMs, presenceTimeoutMs);
}

export function mergeEffectiveOfflineUids(
  offlineUids?: readonly string[],
  awardEvents?: readonly { kind: string; playerId: string; roundNumber: number }[]
): string[] {
  const result = new Set<string>(offlineUids ?? []);
  if (!awardEvents || awardEvents.length === 0) {
    return Array.from(result);
  }
  const latestPingByPlayer = new Map<string, number>();
  const latestOfflineByPlayer = new Map<string, number>();
  for (const ev of awardEvents) {
    if (ev.kind === 'ping') {
      latestPingByPlayer.set(
        ev.playerId,
        Math.max(latestPingByPlayer.get(ev.playerId) ?? 0, ev.roundNumber)
      );
    } else if (ev.kind === 'offline') {
      latestOfflineByPlayer.set(
        ev.playerId,
        Math.max(latestOfflineByPlayer.get(ev.playerId) ?? 0, ev.roundNumber)
      );
    }
  }
  for (const [pid, offlineSeq] of latestOfflineByPlayer.entries()) {
    const pingSeq = latestPingByPlayer.get(pid) ?? 0;
    if (offlineSeq > pingSeq) {
      result.add(pid);
    }
  }
  return Array.from(result);
}

export const HOST_BACKUP_TIMEOUT_GRACE_MS = 1500;
export const GUEST_SELF_TIMEOUT_DELAY_MS = 3500;
export const GUEST_BACKUP_STUCK_TURN_DELAY_MS = 2800;

export function getTimeoutDispatchDelayMs(params: {
  isOnline: boolean;
  isHost: boolean;
  isMyTurn: boolean;
}): number | null {
  const { isOnline, isHost, isMyTurn } = params;
  if (!isOnline) {
    return isMyTurn ? 0 : null;
  }
  if (isMyTurn) {
    return isHost ? 0 : GUEST_SELF_TIMEOUT_DELAY_MS;
  }
  return isHost ? HOST_BACKUP_TIMEOUT_GRACE_MS : null;
}

export function getGuestStuckTurnRecoveryDelayMs(params: {
  isOnline: boolean;
  isHost: boolean;
  isHostOffline: boolean;
  isTopOnlineGuest: boolean;
  isMyTurn: boolean;
}): number | null {
  const { isOnline, isHost, isHostOffline, isTopOnlineGuest, isMyTurn } = params;
  if (!isOnline || isHost || !isHostOffline) return null;
  if (isMyTurn) return 400;
  return isTopOnlineGuest ? GUEST_BACKUP_STUCK_TURN_DELAY_MS : null;
}

export function normalizePlayerNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function hasDuplicatePlayerName(
  players: readonly { id: string; name: string }[],
  candidateName: string,
  selfId?: string
): boolean {
  const target = normalizePlayerNameKey(candidateName);
  if (!target) return false;
  return players.some(
    (p) => p.id !== selfId && normalizePlayerNameKey(p.name) === target
  );
}

export interface IncomingReactionEntry {
  playerId: string;
  sig: string;
  emoji: string;
  text: string;
}

export function collectIncomingReactions(params: {
  reactions?: Record<string, { emoji: string; text: string; sentAt?: unknown }>;
  botReaction?: { botId: string; emoji: string; text: string; sentAt?: unknown };
  matchEmotes?: readonly {
    playerId: string;
    roundNumber: number;
    emoji?: string;
    text?: string;
  }[];
  humanPlayerId: string;
  seenSigs: Set<string>;
  isInitialSync: boolean;
  estimatedServerNowMs?: number | null;
}): IncomingReactionEntry[] {
  const {
    reactions,
    botReaction,
    matchEmotes,
    humanPlayerId,
    seenSigs,
    isInitialSync,
    estimatedServerNowMs = null,
  } = params;
  const incomingList: IncomingReactionEntry[] = [];

  const shouldSuppressOnMount = (sentMs: number): boolean => {
    if (!isInitialSync) return false;
    // On initial mount, only display reactions sent very recently (within 10s of server time);
    // stale phrases from previous matches are marked seen without replaying.
    if (estimatedServerNowMs !== null && Number.isFinite(estimatedServerNowMs)) {
      return sentMs < estimatedServerNowMs - 10_000;
    }
    return true;
  };

  if (reactions) {
    for (const [uid, r] of Object.entries(reactions)) {
      const ms = firestoreTimestampToMillis(r.sentAt);
      if (ms === null) continue;
      const sig = `u|${uid}|${ms}|${r.text}`;
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);
      if (uid === humanPlayerId) continue;
      if (shouldSuppressOnMount(ms)) continue;
      incomingList.push({ playerId: uid, sig, emoji: r.emoji, text: r.text });
    }
  }

  if (botReaction) {
    const ms = firestoreTimestampToMillis(botReaction.sentAt);
    if (ms !== null) {
      const sig = `b|${botReaction.botId}|${ms}|${botReaction.text}`;
      if (!seenSigs.has(sig)) {
        seenSigs.add(sig);
        if (!shouldSuppressOnMount(ms)) {
          incomingList.push({
            playerId: botReaction.botId,
            sig,
            emoji: botReaction.emoji,
            text: botReaction.text,
          });
        }
      }
    }
  }

  if (matchEmotes) {
    for (const ev of matchEmotes) {
      if (!ev.emoji || !ev.text) continue;
      const sig = `m|${ev.playerId}|${ev.roundNumber}|${ev.text}`;
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);
      if (ev.playerId === humanPlayerId) continue;
      if (isInitialSync) continue;
      incomingList.push({
        playerId: ev.playerId,
        sig,
        emoji: ev.emoji,
        text: ev.text,
      });
    }
  }

  return incomingList;
}
