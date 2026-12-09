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

function timestampToMillis(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  return null;
}

export function resolveOnlinePlayerStatus(params: {
  isOnline: boolean;
  isBot: boolean;
  playerId: string;
  offlineUids?: readonly string[];
  isLocalPlayerOffline?: boolean;
}): boolean {
  const {
    isOnline,
    isBot,
    playerId,
    offlineUids,
    isLocalPlayerOffline = false,
  } = params;

  if (!isOnline || isBot) return true;
  if (isLocalPlayerOffline) return false;
  if (offlineUids?.includes(playerId)) return false;
  return true;
}

export function normalizePlayerNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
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
  humanPlayerId: string;
  seenSigs: Set<string>;
  isInitialSync: boolean;
  estimatedServerNowMs?: number | null;
}): IncomingReactionEntry[] {
  const {
    reactions,
    botReaction,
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
      const ms = timestampToMillis(r.sentAt);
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
    const ms = timestampToMillis(botReaction.sentAt);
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

  return incomingList;
}
