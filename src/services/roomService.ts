import type { AceDenariChoice, BiscaRules } from '../game/biscaEngine';
import {
  getRealtimeBaseUrl,
  getRealtimeWsBaseUrl,
  isRealtimeConfigured,
  REALTIME_NOT_CONFIGURED_MESSAGE,
} from '../config/realtime';
import {
  REALTIME_WS_SUBPROTOCOL,
  type ClientWsMessage,
  type CreateRoomHttpResponse,
  type JoinRoomHttpResponse,
  type RealtimeBotReaction,
  type RealtimeChatMessage,
  type RealtimeRoomReaction,
  type RealtimeRoomSnapshot,
  type RejoinStatusHttpResponse,
  type ServerWsMessage,
} from './realtimeProtocol';
import type { QuickRejoinEligibility } from './presence';
import { LIVE_CHAT_MAX_MESSAGES, type RoomChatMetaSnapshot } from '../utils/liveChat';

export {
  collectIncomingReactions,
  createDebouncedNetworkMonitor,
  estimateServerClockOffsetMs,
  evaluateQuickRejoinEligibility,
  firestoreTimestampToMillis,
  GAME_HEARTBEAT_INTERVAL_MS,
  getGuestStuckTurnRecoveryDelayMs,
  getHostFailoverTimeoutMs,
  getHostTakeoverCandidateRank,
  getPresenceTimeoutMs,
  getPrioritizedNonHostUids,
  getTimeoutDispatchDelayMs,
  GUEST_BACKUP_STUCK_TURN_DELAY_MS,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isPlayerPingRecent,
  isQuotaExceededError,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  LOBBY_HOST_FAILOVER_TIMEOUT_MS,
  LOBBY_PRESENCE_TIMEOUT_MS,
  mergeEffectiveOfflineUids,
  mergeRoomPresence,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  pickNextHostCandidateUid,
  resolveOnlinePlayerStatus,
  SAVED_ROOM_TTL_MS,
  type IncomingReactionEntry,
  type NetworkDebounceController,
  type QuickRejoinEligibility,
  type RoomPresenceEntry,
} from './presence';

export type OnlineRoomDoc = RealtimeRoomSnapshot;
export type RoomReaction = RealtimeRoomReaction;
export type RoomBotReaction = RealtimeBotReaction;
export type RoomChatMessage = RealtimeChatMessage;

export type RoomActionErrorCode =
  | 'NOT_CONFIGURED'
  | 'INVALID_CODE'
  | 'NOT_FOUND'
  | 'FULL'
  | 'ALREADY_STARTED'
  | 'DUPLICATE_NAME'
  | 'KICKED'
  | 'NOT_CONNECTED'
  | 'UNAUTHORIZED'
  | 'PERMISSION_DENIED'
  | 'NETWORK_ERROR'
  | 'ACTION_ERROR';

export class RoomActionError extends Error {
  readonly code: RoomActionErrorCode;

  constructor(code: RoomActionErrorCode, message: string) {
    super(message);
    this.name = 'RoomActionError';
    this.code = code;
  }
}

export function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

export function sanitizePlayerName(raw: string, fallback: string = 'Pirata'): string {
  const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
  return clean || fallback;
}

// Cryptographic room session tokens are kept STRICTLY in JS memory — NEVER persisted to localStorage.
const roomSessionTokens = new Map<string, string>();

function setSessionToken(roomCode: string, token: string): void {
  roomSessionTokens.set(sanitizeRoomCode(roomCode), token);
}

function getSessionToken(roomCode: string): string | undefined {
  return roomSessionTokens.get(sanitizeRoomCode(roomCode));
}

export function getRoomSessionToken(roomCode: string): string | undefined {
  return getSessionToken(roomCode);
}

export function clearSessionToken(roomCode: string): void {
  roomSessionTokens.delete(sanitizeRoomCode(roomCode));
}

interface HttpErrorPayload {
  code?: string;
  message?: string;
}

function mapServerErrorCode(raw?: string): RoomActionErrorCode {
  switch (raw) {
    case 'INVALID_CODE':
      return 'INVALID_CODE';
    case 'NOT_FOUND':
      return 'NOT_FOUND';
    case 'FULL':
      return 'FULL';
    case 'ALREADY_STARTED':
      return 'ALREADY_STARTED';
    case 'DUPLICATE_NAME':
      return 'DUPLICATE_NAME';
    case 'KICKED':
      return 'KICKED';
    case 'UNAUTHORIZED':
      return 'UNAUTHORIZED';
    case 'FORBIDDEN':
    case 'FORBIDDEN_ORIGIN':
      return 'PERMISSION_DENIED';
    default:
      return 'ACTION_ERROR';
  }
}

async function fetchJsonWithTimeout<T>(
  path: string,
  init: RequestInit,
  timeoutMs: number = 10_000
): Promise<T> {
  if (!isRealtimeConfigured()) {
    throw new RoomActionError('NOT_CONFIGURED', REALTIME_NOT_CONFIGURED_MESSAGE);
  }
  const baseUrl = getRealtimeBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
    });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const errObj = (payload && typeof payload === 'object' ? payload : {}) as HttpErrorPayload;
      throw new RoomActionError(
        mapServerErrorCode(errObj.code),
        errObj.message || 'Errore di comunicazione con il server della stanza.'
      );
    }
    return payload as T;
  } catch (err) {
    if (err instanceof RoomActionError) {
      throw err;
    }
    throw new RoomActionError(
      'NETWORK_ERROR',
      'Impossibile raggiungere il server multiplayer. Controlla la connessione e riprova.'
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function createOnlineRoom(
  hostUid: string,
  hostName: string,
  rules: BiscaRules
): Promise<{ roomCode: string; room: OnlineRoomDoc }> {
  const cleanName = sanitizePlayerName(hostName, 'Capitano');
  const data = await fetchJsonWithTimeout<CreateRoomHttpResponse>('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hostUid,
      hostName: cleanName,
      rules,
    }),
  });
  setSessionToken(data.roomCode, data.sessionToken);
  return { roomCode: data.roomCode, room: data.room };
}

export async function joinOnlineRoom(
  rawCode: string,
  uid: string,
  playerName: string
): Promise<OnlineRoomDoc> {
  const code = sanitizeRoomCode(rawCode);
  if (!isValidRoomCode(code)) {
    throw new RoomActionError(
      'INVALID_CODE',
      'Inserisci un codice stanza valido (4–12 lettere o numeri).'
    );
  }
  const cleanName = sanitizePlayerName(playerName, 'Pirata');
  const existingToken = getSessionToken(code);
  const data = await fetchJsonWithTimeout<JoinRoomHttpResponse>(`/api/rooms/${code}/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(existingToken ? { Authorization: `Bearer ${existingToken}` } : {}),
    },
    body: JSON.stringify({
      uid,
      playerName: cleanName,
    }),
  });
  setSessionToken(data.roomCode, data.sessionToken);
  return data.room;
}

export type QuickRejoinCheckResult =
  | { status: 'eligible'; info: Extract<QuickRejoinEligibility, { eligible: true }> }
  | { status: 'ineligible' }
  | { status: 'unknown' };

export async function checkQuickRejoinStatus(
  rawCode: string,
  uid: string
): Promise<QuickRejoinCheckResult> {
  const code = sanitizeRoomCode(rawCode);
  if (!isValidRoomCode(code) || !uid || !isRealtimeConfigured()) {
    return { status: 'ineligible' };
  }
  try {
    const data = await fetchJsonWithTimeout<RejoinStatusHttpResponse>(
      `/api/rooms/${code}/rejoin?uid=${encodeURIComponent(uid)}`,
      { method: 'GET' },
      6_000
    );
    if (data.eligible && data.roomCode && data.status) {
      return {
        status: 'eligible',
        info: {
          eligible: true,
          roomCode: data.roomCode,
          status: data.status,
          playerName: data.playerName ?? 'Pirata',
          playerCount: data.playerCount ?? 0,
          roundNumber: data.roundNumber ?? 0,
        },
      };
    }
    return { status: 'ineligible' };
  } catch {
    return { status: 'unknown' };
  }
}

// ============================================================================
// Live WebSocket Connection Manager (single socket per room for game + chat)
// ============================================================================

interface ChatSubscriber {
  onMessages: (messages: RoomChatMessage[]) => void;
  onError?: (err: unknown) => void;
}

export interface RoomSubscriptionCallbacks {
  onState: (room: OnlineRoomDoc, serverNowMs: number) => void;
  onChatMeta?: (meta: RoomChatMetaSnapshot) => void;
  onClockOffset?: (offsetMs: number) => void;
  onConnectionChange?: (connected: boolean) => void;
  onKicked?: (reason: string, canRejoin?: boolean) => void;
  onClosed?: (reason: string) => void;
  onActionError?: (code: string, message: string) => void;
}

const CLIENT_RAW_PING_INTERVAL_MS = 2_800;
const CLIENT_JSON_PING_INTERVAL_MS = 8_000;
const CLIENT_WATCHDOG_TIMEOUT_MS = 5_600;
const CLIENT_HANDSHAKE_TIMEOUT_MS = 4_500;
const CLIENT_RESUME_ACK_TIMEOUT_MS = 1_800;

interface ActiveRoomConnection {
  roomCode: string;
  uid: string;
  playerName: string;
  ws: WebSocket | null;
  wsCreatedAt: number;
  disposed: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  resumeAckTimer: ReturnType<typeof setTimeout> | null;
  lastServerActivityAt: number;
  lastJsonPingAt: number;
  callbacks: RoomSubscriptionCallbacks;
  chatMessages: RoomChatMessage[];
  chatSubscribers: Set<ChatSubscriber>;
  pendingMessages: ClientWsMessage[];
}

let activeConnection: ActiveRoomConnection | null = null;

function notifyChatSubscribers(conn: ActiveRoomConnection): void {
  const copy = [...conn.chatMessages];
  for (const sub of conn.chatSubscribers) {
    try {
      sub.onMessages(copy);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function notifyChatError(conn: ActiveRoomConnection, err: Error): void {
  for (const sub of conn.chatSubscribers) {
    try {
      sub.onError?.(err);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function sendWsPayload(conn: ActiveRoomConnection, msg: ClientWsMessage): boolean {
  if (conn.disposed) return false;
  if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
    try {
      conn.ws.send(JSON.stringify(msg));
      conn.lastJsonPingAt = Date.now();
      return true;
    } catch {
      return false;
    }
  }
  // Queue non-ephemeral messages briefly if socket is mid-handshake
  if (msg.type !== 'ping' && msg.type !== 'sync' && conn.pendingMessages.length < 10) {
    conn.pendingMessages.push(msg);
  }
  return false;
}

function flushPendingMessages(conn: ActiveRoomConnection): void {
  if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
  const queued = conn.pendingMessages.splice(0, conn.pendingMessages.length);
  for (const msg of queued) {
    try {
      conn.ws.send(JSON.stringify(msg));
    } catch {
      break;
    }
  }
}

function clearResumeAckTimer(conn: ActiveRoomConnection): void {
  if (conn.resumeAckTimer !== null) {
    clearTimeout(conn.resumeAckTimer);
    conn.resumeAckTimer = null;
  }
}

function cleanupSocketOnly(conn: ActiveRoomConnection): void {
  if (conn.pingTimer !== null) {
    clearInterval(conn.pingTimer);
    conn.pingTimer = null;
  }
  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }
  clearResumeAckTimer(conn);
  if (conn.ws) {
    const oldWs = conn.ws;
    conn.ws = null;
    oldWs.onopen = null;
    oldWs.onmessage = null;
    oldWs.onclose = null;
    oldWs.onerror = null;
    try {
      if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
        oldWs.close(1000, 'cleanup');
      }
    } catch {
      // Ignore close errors
    }
  }
}

function scheduleReconnect(conn: ActiveRoomConnection): void {
  if (conn.disposed) return;
  if (conn.reconnectTimer !== null) return;
  const delayMs = Math.min(4_000, 300 * Math.pow(2, conn.reconnectAttempt));
  conn.reconnectAttempt = Math.min(conn.reconnectAttempt + 1, 5);
  conn.reconnectTimer = setTimeout(() => {
    conn.reconnectTimer = null;
    if (!conn.disposed) {
      void openRoomWebSocket(conn);
    }
  }, delayMs);
}

async function openRoomWebSocket(conn: ActiveRoomConnection): Promise<void> {
  if (conn.disposed || !isRealtimeConfigured()) return;
  cleanupSocketOnly(conn);

  let token = getSessionToken(conn.roomCode);
  if (!token) {
    try {
      const rejoined = await joinOnlineRoom(conn.roomCode, conn.uid, conn.playerName);
      if (conn.disposed) return;
      conn.callbacks.onState(rejoined, rejoined.serverNowMs);
      token = getSessionToken(conn.roomCode);
    } catch (err) {
      if (conn.disposed) return;
      if (
        err instanceof RoomActionError &&
        (err.code === 'NOT_FOUND' || err.code === 'KICKED' || err.code === 'ALREADY_STARTED')
      ) {
        conn.disposed = true;
        if (err.code === 'KICKED') {
          conn.callbacks.onKicked?.(err.message, false);
        } else {
          conn.callbacks.onClosed?.(err.message);
        }
        return;
      }
      conn.callbacks.onConnectionChange?.(false);
      scheduleReconnect(conn);
      return;
    }
  }

  if (!token || conn.disposed) return;

  const wsBase = getRealtimeWsBaseUrl();
  const wsUrl = `${wsBase}/api/rooms/${encodeURIComponent(conn.roomCode)}/ws?uid=${encodeURIComponent(
    conn.uid
  )}`;

  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl, [REALTIME_WS_SUBPROTOCOL, `token.${token}`]);
  } catch {
    conn.callbacks.onConnectionChange?.(false);
    scheduleReconnect(conn);
    return;
  }

  conn.ws = ws;
  conn.wsCreatedAt = Date.now();

  // Guard against mobile networks leaving a dead WebSocket stuck in CONNECTING for 30s+
  conn.handshakeTimer = setTimeout(() => {
    conn.handshakeTimer = null;
    if (conn.disposed || conn.ws !== ws) return;
    if (ws.readyState === WebSocket.CONNECTING) {
      cleanupSocketOnly(conn);
      conn.callbacks.onConnectionChange?.(false);
      scheduleReconnect(conn);
    }
  }, CLIENT_HANDSHAKE_TIMEOUT_MS);

  ws.onopen = () => {
    if (conn.disposed || conn.ws !== ws) return;
    if (conn.handshakeTimer !== null) {
      clearTimeout(conn.handshakeTimer);
      conn.handshakeTimer = null;
    }
    const openedAt = Date.now();
    conn.reconnectAttempt = 0;
    conn.lastServerActivityAt = openedAt;
    conn.lastJsonPingAt = openedAt;
    conn.callbacks.onConnectionChange?.(true);
    flushPendingMessages(conn);
    if (conn.chatSubscribers.size > 0) {
      sendWsPayload(conn, { type: 'request_chat' });
    }
    // Dual-tier heartbeat:
    // - Free raw "ping" every 2.8s (Cloudflare auto-responds "pong" with 0 DO wakeups/writes) + 5.6s local watchdog
    // - Lightweight JSON { type: 'ping' } every 8s to refresh server liveness attachment (0 storage writes)
    conn.pingTimer = setInterval(() => {
      if (conn.ws !== ws) return;
      const now = Date.now();
      if (now - conn.lastServerActivityAt >= CLIENT_WATCHDOG_TIMEOUT_MS) {
        cleanupSocketOnly(conn);
        conn.callbacks.onConnectionChange?.(false);
        scheduleReconnect(conn);
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        try {
          if (now - conn.lastJsonPingAt >= CLIENT_JSON_PING_INTERVAL_MS) {
            ws.send(JSON.stringify({ type: 'ping' }));
            conn.lastJsonPingAt = now;
          } else {
            ws.send('ping');
          }
        } catch {
          cleanupSocketOnly(conn);
          conn.callbacks.onConnectionChange?.(false);
          scheduleReconnect(conn);
        }
      }
    }, CLIENT_RAW_PING_INTERVAL_MS);
  };

  ws.onmessage = (event) => {
    if (conn.disposed || conn.ws !== ws) return;
    conn.lastServerActivityAt = Date.now();
    clearResumeAckTimer(conn);
    if (typeof event.data !== 'string') return;
    if (event.data === 'pong') {
      return;
    }
    let msg: ServerWsMessage;
    try {
      msg = JSON.parse(event.data) as ServerWsMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'room_state':
        conn.callbacks.onClockOffset?.(msg.serverNowMs - Date.now());
        conn.callbacks.onState(msg.room, msg.serverNowMs);
        if (msg.room.chatMeta) {
          conn.callbacks.onChatMeta?.(msg.room.chatMeta);
        }
        break;
      case 'chat_history':
        conn.chatMessages = msg.messages.slice(-LIVE_CHAT_MAX_MESSAGES);
        notifyChatSubscribers(conn);
        break;
      case 'chat_message': {
        if (!conn.chatMessages.some((m) => m.id === msg.message.id)) {
          conn.chatMessages = [...conn.chatMessages, msg.message].slice(-LIVE_CHAT_MAX_MESSAGES);
        }
        notifyChatSubscribers(conn);
        conn.callbacks.onChatMeta?.(msg.chatMeta);
        break;
      }
      case 'ping':
        // Server liveness probe: reply immediately even when WebView timers are throttled in background
        conn.callbacks.onClockOffset?.(msg.serverNowMs - Date.now());
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'pong' }));
          } catch {
            // Ignore send failure
          }
        }
        break;
      case 'pong':
        conn.callbacks.onClockOffset?.(msg.serverNowMs - Date.now());
        break;
      case 'kicked':
        conn.disposed = true;
        clearSessionToken(conn.roomCode);
        cleanupSocketOnly(conn);
        conn.callbacks.onKicked?.(
          msg.reason || 'Sei stato rimosso dalla stanza dall’host.',
          msg.canRejoin
        );
        break;
      case 'room_closed':
        conn.disposed = true;
        clearSessionToken(conn.roomCode);
        cleanupSocketOnly(conn);
        conn.callbacks.onClosed?.(msg.reason || 'La stanza è stata chiusa dall’host.');
        break;
      case 'action_error':
        conn.callbacks.onActionError?.(msg.code, msg.message);
        break;
    }
  };

  ws.onerror = () => {
    if (conn.disposed || conn.ws !== ws) return;
    notifyChatError(conn, new Error('Connessione chat momentaneamente instabile...'));
  };

  ws.onclose = (event) => {
    if (conn.disposed || conn.ws !== ws) return;
    cleanupSocketOnly(conn);
    conn.callbacks.onConnectionChange?.(false);
    // If closed cleanly because user was removed/room closed/left, don't reconnect
    if (
      event.reason === 'removed' ||
      event.reason === 'room_closed' ||
      event.reason === 'superseded' ||
      event.reason === 'left'
    ) {
      return;
    }
    // Clear cached token after repeated failures so next reconnect refreshes via /join
    if (conn.reconnectAttempt >= 2) {
      clearSessionToken(conn.roomCode);
    }
    scheduleReconnect(conn);
  };
}

export function subscribeToOnlineRoom(
  rawCode: string,
  uid: string,
  playerName: string,
  callbacks: RoomSubscriptionCallbacks
): () => void {
  const roomCode = sanitizeRoomCode(rawCode);
  if (activeConnection) {
    activeConnection.disposed = true;
    if (activeConnection.reconnectTimer !== null) {
      clearTimeout(activeConnection.reconnectTimer);
    }
    cleanupSocketOnly(activeConnection);
    activeConnection = null;
  }

  const conn: ActiveRoomConnection = {
    roomCode,
    uid,
    playerName: sanitizePlayerName(playerName, 'Pirata'),
    ws: null,
    wsCreatedAt: 0,
    disposed: false,
    reconnectAttempt: 0,
    reconnectTimer: null,
    pingTimer: null,
    handshakeTimer: null,
    resumeAckTimer: null,
    lastServerActivityAt: Date.now(),
    lastJsonPingAt: Date.now(),
    callbacks,
    chatMessages: [],
    chatSubscribers: new Set(),
    pendingMessages: [],
  };
  activeConnection = conn;

  const forceImmediateReconnect = () => {
    if (conn.disposed) return;
    if (conn.reconnectTimer !== null) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    conn.reconnectAttempt = 0;
    cleanupSocketOnly(conn);
    void openRoomWebSocket(conn);
  };

  const onVisibleOrOnline = (isNetworkRestore: boolean = false) => {
    if (conn.disposed) return;
    if (!isNetworkRestore && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    const now = Date.now();
    if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
      // If socket was silent longer than watchdog while backgrounded, assume half-open TCP and reconnect immediately
      if (isNetworkRestore || now - conn.lastServerActivityAt >= CLIENT_WATCHDOG_TIMEOUT_MS) {
        forceImmediateReconnect();
        return;
      }
      sendWsPayload(conn, { type: 'sync' });
      // Fast 1.8s resume-ack probe catches silent half-open mobile sockets right away
      clearResumeAckTimer(conn);
      const probedWs = conn.ws;
      conn.resumeAckTimer = setTimeout(() => {
        conn.resumeAckTimer = null;
        if (conn.disposed || conn.ws !== probedWs) return;
        conn.callbacks.onConnectionChange?.(false);
        forceImmediateReconnect();
      }, CLIENT_RESUME_ACK_TIMEOUT_MS);
    } else if (
      !conn.ws ||
      conn.ws.readyState === WebSocket.CLOSED ||
      conn.ws.readyState === WebSocket.CLOSING ||
      (conn.ws.readyState === WebSocket.CONNECTING &&
        (isNetworkRestore || now - conn.wsCreatedAt >= 1_500))
    ) {
      forceImmediateReconnect();
    }
  };

  const onNetworkOnline = () => onVisibleOrOnline(true);
  const onForegroundVisible = () => onVisibleOrOnline(false);

  const onNetworkOffline = () => {
    if (conn.disposed) return;
    cleanupSocketOnly(conn);
    conn.callbacks.onConnectionChange?.(false);
    scheduleReconnect(conn);
  };

  const onPageExit = () => {
    if (conn.disposed) return;
    if (conn.ws && (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING)) {
      try {
        conn.ws.close(1000, 'pagehide');
      } catch {
        // Ignore close errors during page unload
      }
    }
  };

  let appStateListenerHandle: { remove?: () => Promise<void> } | null = null;
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onNetworkOnline);
    window.addEventListener('offline', onNetworkOffline);
    window.addEventListener('focus', onForegroundVisible);
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);

    // Capacitor Android foreground resume -> immediate sync/reconnect
    try {
      const capApp = (
        window as unknown as {
          Capacitor?: {
            isNativePlatform?: () => boolean;
            Plugins?: {
              App?: {
                addListener?: (
                  event: 'appStateChange',
                  cb: (state: { isActive: boolean }) => void
                ) => Promise<{ remove?: () => Promise<void> }> | { remove?: () => Promise<void> };
              };
            };
          };
        }
      ).Capacitor?.Plugins?.App;
      if (capApp?.addListener) {
        void Promise.resolve(
          capApp.addListener('appStateChange', (state) => {
            if (state?.isActive) {
              onForegroundVisible();
            }
          })
        )
          .then((handle) => {
            if (conn.disposed) {
              void handle?.remove?.();
            } else {
              appStateListenerHandle = handle ?? null;
            }
          })
          .catch(() => {});
      }
    } catch {
      // Ignore native listener errors
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onForegroundVisible);
  }

  void openRoomWebSocket(conn);

  return () => {
    conn.disposed = true;
    if (conn.reconnectTimer !== null) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    if (appStateListenerHandle) {
      void appStateListenerHandle.remove?.();
      appStateListenerHandle = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onNetworkOnline);
      window.removeEventListener('offline', onNetworkOffline);
      window.removeEventListener('focus', onForegroundVisible);
      window.removeEventListener('pagehide', onPageExit);
      window.removeEventListener('beforeunload', onPageExit);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onForegroundVisible);
    }
    cleanupSocketOnly(conn);
    conn.chatSubscribers.clear();
    if (activeConnection === conn) {
      activeConnection = null;
    }
  };
}

function getActiveConnForRoom(rawCode: string): ActiveRoomConnection | null {
  const code = sanitizeRoomCode(rawCode);
  if (!activeConnection || activeConnection.disposed || activeConnection.roomCode !== code) {
    return null;
  }
  return activeConnection;
}

// ============================================================================
// Semantic Room & Match WebSocket Actions
// ============================================================================

export function sendOnlineUpdateRules(roomCode: string, rules: BiscaRules): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'update_rules', rules });
}

export function sendOnlineAddBot(roomCode: string, botName?: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'add_bot', botName });
}

export function sendOnlineRemovePlayer(roomCode: string, targetId: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'remove_player', targetId });
}

export function sendOnlineStartMatch(roomCode: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'start_match' });
}

export function sendOnlineRestartMatch(roomCode: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'restart_match' });
}

export function sendOnlineReturnToLobby(roomCode: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'return_to_lobby' });
}

export function sendOnlineBid(
  roomCode: string,
  value: number,
  roundIndex: number,
  turnIndex: number
): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'bid', value, roundIndex, turnIndex });
}

export function sendOnlinePlayCard(
  roomCode: string,
  cardId: string,
  roundIndex: number,
  turnIndex: number,
  aceChoice?: AceDenariChoice
): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, {
    type: 'play_card',
    cardId,
    ...(aceChoice ? { aceChoice } : {}),
    roundIndex,
    turnIndex,
  });
}

export function sendOnlineSetPremove(
  roomCode: string,
  cardId: string,
  roundIndex: number,
  aceChoice?: AceDenariChoice
): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, {
    type: 'set_premove',
    cardId,
    ...(aceChoice ? { aceChoice } : {}),
    roundIndex,
  });
}

export function sendOnlineClearPremove(roomCode: string, roundIndex: number): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'clear_premove', roundIndex });
}

export function sendOnlineNextRound(roomCode: string, roundIndex: number): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'next_round', roundIndex });
}

export function sendOnlineConvertPlayerToBot(roomCode: string, targetPlayerId: string): boolean {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'convert_to_bot', targetPlayerId });
}

export async function toggleOnlineRematchReady(
  roomCode: string,
  _uid: string,
  ready: boolean
): Promise<void> {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return;
  sendWsPayload(conn, { type: 'toggle_rematch_ready', ready });
}

export async function sendRoomReaction(
  roomCode: string,
  _uid: string,
  emoji: string,
  text: string
): Promise<void> {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return;
  sendWsPayload(conn, { type: 'send_reaction', emoji, text });
}

export async function leaveOnlineRoom(roomCode: string, _uid: string): Promise<void> {
  const conn = getActiveConnForRoom(roomCode);
  if (conn) {
    sendWsPayload(conn, { type: 'leave_room' });
  }
  clearSessionToken(roomCode);
}

export async function leaveOnlineGame(roomCode: string, _uid: string): Promise<void> {
  const conn = getActiveConnForRoom(roomCode);
  if (conn) {
    sendWsPayload(conn, { type: 'leave_game' });
  }
  clearSessionToken(roomCode);
}

export async function claimHostTakeover(roomCode: string): Promise<boolean> {
  const conn = getActiveConnForRoom(roomCode);
  if (!conn) return false;
  return sendWsPayload(conn, { type: 'claim_host' });
}

// ============================================================================
// Live Chat (over the same room WebSocket — zero extra connections!)
// ============================================================================

export function subscribeToRoomChatMessages(
  rawCode: string,
  onMessages: (messages: RoomChatMessage[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const conn = getActiveConnForRoom(rawCode);
  if (!conn) {
    onMessages([]);
    return () => {};
  }
  const subscriber: ChatSubscriber = { onMessages, onError };
  conn.chatSubscribers.add(subscriber);
  onMessages([...conn.chatMessages]);
  sendWsPayload(conn, { type: 'request_chat' });

  return () => {
    conn.chatSubscribers.delete(subscriber);
  };
}

export async function sendRoomChatMessage(
  rawCode: string,
  _uid: string,
  _senderName: string,
  rawText: string
): Promise<boolean> {
  const conn = getActiveConnForRoom(rawCode);
  if (!conn || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) {
    throw new Error('Connessione alla stanza non attiva. Riprova tra un attimo.');
  }
  return sendWsPayload(conn, { type: 'send_chat', text: rawText });
}
