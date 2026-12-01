export const ONLINE_PRESENCE_TIMEOUT_MS = 75_000;
export const HOST_FAILOVER_TIMEOUT_MS = 60_000;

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
  room: { playerPings?: Record<string, unknown>; updatedAt?: unknown } | null | undefined,
  myUid: string | null | undefined,
  localNowMs: number = Date.now()
): number | null {
  if (!room) return null;
  const myPingMs = myUid ? firestoreTimestampToMillis(room.playerPings?.[myUid]) : null;
  if (myPingMs !== null) {
    return myPingMs - localNowMs;
  }
  const updatedMs = firestoreTimestampToMillis(room.updatedAt);
  if (updatedMs !== null) {
    return updatedMs - localNowMs;
  }
  return null;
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
  serverNowMs: number;
  playingPingBlocked?: boolean;
  isTimedOut?: boolean;
}): boolean {
  const {
    isOnline,
    isBot,
    playerId,
    hostUid,
    hostPingAt,
    playerPings,
    serverNowMs,
    playingPingBlocked = false,
    isTimedOut = false,
  } = params;

  if (!isOnline || isBot) return true;

  const playerPing = playerPings?.[playerId];
  if (hostUid && playerId === hostUid) {
    const hostMs = firestoreTimestampToMillis(hostPingAt);
    const playerMs = firestoreTimestampToMillis(playerPing);
    if (hostMs === null && playerMs === null) return true;
    const latestMs = Math.max(hostMs ?? -Infinity, playerMs ?? -Infinity);
    return serverNowMs - latestMs < ONLINE_PRESENCE_TIMEOUT_MS;
  }

  if (playingPingBlocked) {
    return !isTimedOut;
  }

  return isPlayerPingRecent(playerPing, serverNowMs);
}

export const HOST_BACKUP_TIMEOUT_GRACE_MS = 1500;
export const GUEST_SELF_TIMEOUT_DELAY_MS = 3500;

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
