import { DurableObject } from 'cloudflare:workers';
import { isGameType, type GameType } from '../../src/games/gameTypes';
import { getServerGameAdapter, isServerGameRegistered } from './games/registry';
import {
  REALTIME_WS_SUBPROTOCOL,
  type ClientWsMessage,
  type RealtimePlayerEloDelta,
  type ServerWsMessage,
} from '../../src/services/realtimeProtocol';
import {
  isPirateTitleCode,
  type PirateTitleCode,
} from '../../src/games/elo';
import { isValidAvatarId, type AvatarId, type SpecialRuleId } from '../../src/services/accountProtocol';
import {
  applyClientAction,
  applyRecordedMatchEloUpdates,
  buildClientRoomSnapshot,
  buildOnlineMatchScoringPayload,
  buildUnrankedOnlineOfflineStatsPayload,
  captureRoomAlertState,
  createInitialRoomState,
  evaluateRejoinStatus,
  evaluateRoomPollStatus,
  evaluateRoomPushAlerts,
  getNextScheduledAlarmMs,
  getRoomMemberDisplayName,
  handleMemberConnected,
  handleMemberDisconnected,
  HEARTBEAT_STALE_MS,
  HOST_STALE_FAILOVER_MS,
  isRoomHibernatablePhase,
  isValidFcmToken,
  joinOrRejoinRoom,
  MAX_DIRTY_PERSIST_INTERVAL_MS,
  processServerAlarmTick,
  shouldPersistRoomCheckpoint,
  verifyMemberToken,
  type RoomPushAlertIntent,
  type RoomRules,
  type ServerRoomState,
  type SocketLivenessEntry,
} from './roomLogic';
import { sendFcmDataPush } from './fcm';
import {
  getAvatarsForUserIds,
  getCreatorUserIds,
  getLifetimeTitlesByGameForUserIds,
  getPlayerRatingSnapshotsForUserIds,
  getSpecialRulesForUserIds,
} from './auth/accountStore';
import {
  recordRankedOnlineMatch,
  recordUnrankedOnlineBotMatchAsOffline,
} from './auth/statsStore';
import {
  extractBearerToken,
  extractWsSubprotocolToken,
  isValidRoomCode,
  isValidUserId,
  MAX_HTTP_BODY_BYTES,
  MAX_WS_MESSAGE_BYTES,
} from './security';

const ROOM_STORAGE_KEY = 'room_state_v1';
const WS_RATE_WINDOW_MS = 5_000;
const WS_RATE_MAX_ACTIONS = 25;

interface SocketAttachment {
  uid: string;
  lastSeenAt?: number;
}

export interface WorkerEnv {
  BISCA_ROOMS: DurableObjectNamespace;
  DB?: D1Database;
  ALLOWED_ORIGINS?: string;
  FCM_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AUTH_SESSION_SECRET?: string;
}

function sanitizeTitlesByGameInput(
  raw: unknown
): Partial<Record<GameType, PirateTitleCode>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const clean: Partial<Record<GameType, PirateTitleCode>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isGameType(k) && isPirateTitleCode(v)) {
      clean[k] = v;
    }
  }
  return clean;
}

export class BiscaRoomDO extends DurableObject<WorkerEnv> {
  private roomState: ServerRoomState | null = null;
  private loaded = false;
  private stateDirty = false;
  private lastPersistedAt = 0;
  private scheduledAlarmAt: number | null = null;
  private wsRateBuckets = new WeakMap<WebSocket, { windowStartMs: number; count: number }>();
  private lastTypingAtByUid = new Map<string, number>();
  private lastReactAtByUid = new Map<string, number>();
  private recordingMatchKeys = new Set<string>();

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    // Keep auto-response for legacy raw "ping" frames
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private async loadState(): Promise<ServerRoomState | null> {
    if (!this.loaded) {
      this.roomState = (await this.ctx.storage.get<ServerRoomState>(ROOM_STORAGE_KEY)) ?? null;
      this.loaded = true;
    }
    return this.roomState;
  }

  private getSocketLivenessMap(
    state: ServerRoomState,
    excludeSockets?: ReadonlySet<WebSocket>
  ): Map<string, SocketLivenessEntry> {
    const map = new Map<string, SocketLivenessEntry>();
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeSockets?.has(ws)) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.uid) continue;
      const lastSeenAt = att.lastSeenAt ?? state.playerPings[att.uid] ?? state.updatedAt;
      const existing = map.get(att.uid);
      if (!existing || lastSeenAt > existing.lastSeenAt) {
        map.set(att.uid, {
          lastSeenAt,
        });
      }
    }
    return map;
  }

  private async scheduleNextAlarm(
    state: ServerRoomState,
    excludeSockets?: ReadonlySet<WebSocket>,
    onlyIfEarlier: boolean = false
  ): Promise<void> {
    const connected = this.getConnectedUidSet(undefined, excludeSockets);
    const liveness = this.getSocketLivenessMap(state, excludeSockets);
    const nextAlarm = getNextScheduledAlarmMs(state, connected, liveness);
    const nowMs = Date.now();
    if (nextAlarm !== null) {
      const targetAt = Math.max(nowMs + 25, nextAlarm);
      if (
        onlyIfEarlier &&
        this.scheduledAlarmAt !== null &&
        this.scheduledAlarmAt > nowMs &&
        targetAt >= this.scheduledAlarmAt - 50
      ) {
        return;
      }
      if (onlyIfEarlier && this.scheduledAlarmAt === null) {
        const existingAlarm = await this.ctx.storage.getAlarm();
        if (existingAlarm !== null && existingAlarm > nowMs && targetAt >= existingAlarm - 50) {
          this.scheduledAlarmAt = existingAlarm;
          return;
        }
      }
      await this.ctx.storage.setAlarm(targetAt);
      this.scheduledAlarmAt = targetAt;
    } else {
      if (this.scheduledAlarmAt !== null) {
        await this.ctx.storage.deleteAlarm();
        this.scheduledAlarmAt = null;
      }
    }
  }

  private async saveState(
    state: ServerRoomState | null,
    excludeSockets?: ReadonlySet<WebSocket>,
    onlyIfEarlierAlarm: boolean = true,
    persistToStorage: boolean = true
  ): Promise<void> {
    this.roomState = state;
    this.loaded = true;
    if (state === null) {
      this.stateDirty = false;
      this.lastPersistedAt = 0;
      this.scheduledAlarmAt = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    if (persistToStorage) {
      await this.ctx.storage.put(ROOM_STORAGE_KEY, state);
      this.stateDirty = false;
      this.lastPersistedAt = Date.now();
    } else {
      this.stateDirty = true;
    }
    await this.scheduleNextAlarm(state, excludeSockets, onlyIfEarlierAlarm);
  }

  private refreshAllConnectedSocketLiveness(state: ServerRoomState, nowMs: number): void {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.uid) continue;
      ws.serializeAttachment({ uid: att.uid, lastSeenAt: nowMs } satisfies SocketAttachment);
      state.playerPings[att.uid] = nowMs;
    }
  }

  private getConnectedUidSet(
    excludeSocket?: WebSocket,
    excludeSockets?: ReadonlySet<WebSocket>
  ): Set<string> {
    const uids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeSocket && ws === excludeSocket) continue;
      if (excludeSockets?.has(ws)) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.uid) {
        uids.add(att.uid);
      }
    }
    return uids;
  }

  private sendJson(ws: WebSocket, payload: ServerWsMessage): boolean {
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private broadcastRoomState(
    state: ServerRoomState,
    nowMs: number = Date.now(),
    excludeSockets?: ReadonlySet<WebSocket>
  ): void {
    const connected = this.getConnectedUidSet(undefined, excludeSockets);
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeSockets?.has(ws)) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att?.uid) continue;
      const snapshot = buildClientRoomSnapshot(state, att.uid, connected, nowMs);
      this.sendJson(ws, { type: 'room_state', room: snapshot, serverNowMs: nowMs });
    }
  }

  private broadcastMessage(payload: ServerWsMessage): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(encoded);
      } catch {
        // Ignore closed sockets
      }
    }
  }

  private broadcastMessageExceptUid(excludeUid: string, payload: ServerWsMessage): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.uid === excludeUid) continue;
      try {
        ws.send(encoded);
      } catch {
        // Ignore closed sockets
      }
    }
  }

  private closeUserSockets(targetUid: string, payload?: ServerWsMessage): void {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.uid !== targetUid) continue;
      if (payload) {
        this.sendJson(ws, payload);
      }
      try {
        ws.close(1000, 'removed');
      } catch {
        // Ignore already-closed sockets
      }
    }
  }

  private closeAllSockets(payload: ServerWsMessage): void {
    for (const ws of this.ctx.getWebSockets()) {
      this.sendJson(ws, payload);
      try {
        ws.close(1000, 'room_closed');
      } catch {
        // Ignore already-closed sockets
      }
    }
  }

  private checkWsRateLimit(ws: WebSocket, nowMs: number): boolean {
    const existing = this.wsRateBuckets.get(ws);
    if (!existing || nowMs - existing.windowStartMs >= WS_RATE_WINDOW_MS) {
      this.wsRateBuckets.set(ws, { windowStartMs: nowMs, count: 1 });
      return true;
    }
    if (existing.count >= WS_RATE_MAX_ACTIONS) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  private dispatchPushAlerts(alerts: RoomPushAlertIntent[]): void {
    if (alerts.length === 0 || !this.env.FCM_SERVICE_ACCOUNT_JSON) return;
    const serviceAccountJson = this.env.FCM_SERVICE_ACCOUNT_JSON;
    this.ctx.waitUntil(
      (async () => {
        const invalidTokens: Array<{ uid: string; token: string }> = [];
        await Promise.all(
          alerts.map(async (alert) => {
            const res = await sendFcmDataPush(serviceAccountJson, {
              token: alert.token,
              title: alert.title,
              body: alert.body,
              eventType: alert.eventType,
              roomCode: alert.roomCode,
              eventKey: alert.eventKey,
            });
            if (res.invalidToken) {
              invalidTokens.push({ uid: alert.uid, token: alert.token });
            }
          })
        );
        if (invalidTokens.length > 0 && this.roomState?.pushTokens) {
          let removedAny = false;
          for (const { uid, token } of invalidTokens) {
            // Only delete if the stored token still matches the rejected token (avoid deleting a freshly refreshed token!)
            if (this.roomState.pushTokens[uid] === token) {
              delete this.roomState.pushTokens[uid];
              removedAny = true;
            }
          }
          if (removedAny) {
            await this.ctx.storage.put(ROOM_STORAGE_KEY, this.roomState);
          }
        }
      })()
    );
  }

  private jsonResponse(body: unknown, status: number = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const nowMs = Date.now();

    if (request.method === 'POST' && url.pathname === '/create') {
      const existing = await this.loadState();
      if (existing) {
        return this.jsonResponse({ code: 'ROOM_EXISTS', message: 'Codice stanza già in uso.' }, 409);
      }
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      if (rawText.length > MAX_HTTP_BODY_BYTES) {
        return this.jsonResponse({ code: 'PAYLOAD_TOO_LARGE', message: 'Richiesta troppo grande.' }, 413);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      const body = parsed as {
        roomCode?: string;
        hostUid?: string;
        hostName?: string;
        gameType?: GameType;
        rules?: Partial<RoomRules>;
        reclaimSecret?: string;
        accountUserId?: string;
        specialRules?: SpecialRuleId[];
        isCreator?: boolean;
        titleCode?: PirateTitleCode | null;
        titlesByGame?: Partial<Record<GameType, PirateTitleCode>> | null;
        avatarId?: AvatarId | null;
      };
      const roomCode = typeof body.roomCode === 'string' ? body.roomCode : '';
      const hostUid = typeof body.hostUid === 'string' ? body.hostUid : '';
      const hostName = typeof body.hostName === 'string' ? body.hostName : '';
      const gameType =
        typeof body.gameType === 'string' &&
        isGameType(body.gameType) &&
        isServerGameRegistered(body.gameType)
          ? body.gameType
          : undefined;
      const reclaimSecret = typeof body.reclaimSecret === 'string' ? body.reclaimSecret : null;
      const accountUserId = typeof body.accountUserId === 'string' ? body.accountUserId : null;
      const specialRules = Array.isArray(body.specialRules) ? body.specialRules : null;
      const isCreator = body.isCreator === true;
      const titleCode = isPirateTitleCode(body.titleCode) ? body.titleCode : null;
      const titlesByGame = sanitizeTitlesByGameInput(body.titlesByGame);
      const avatarId = isValidAvatarId(body.avatarId) ? body.avatarId : null;
      if (!isValidRoomCode(roomCode) || !isValidUserId(hostUid)) {
        return this.jsonResponse({ code: 'INVALID_CODE', message: 'Parametri stanza non validi.' }, 400);
      }
      const { state, sessionToken } = createInitialRoomState({
        roomCode,
        hostUid,
        hostName,
        ...(gameType ? { gameType } : {}),
        rules: body.rules,
        reclaimSecret,
        accountUserId,
        specialRules,
        isCreator,
        titleCode,
        ...(titlesByGame !== undefined ? { titlesByGame } : {}),
        ...(avatarId ? { avatarId } : {}),
        nowMs,
      });
      await this.saveState(state);
      const snapshot = buildClientRoomSnapshot(state, hostUid, new Set([hostUid]), nowMs);
      return this.jsonResponse({ roomCode, sessionToken, room: snapshot }, 201);
    }

    if (request.method === 'POST' && url.pathname === '/join') {
      const state = await this.loadState();
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      if (rawText.length > MAX_HTTP_BODY_BYTES) {
        return this.jsonResponse({ code: 'PAYLOAD_TOO_LARGE', message: 'Richiesta troppo grande.' }, 413);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.jsonResponse({ code: 'INVALID_BODY', message: 'Richiesta non valida.' }, 400);
      }
      const body = parsed as {
        uid?: string;
        playerName?: string;
        reclaimSecret?: string;
        accountUserId?: string;
        specialRules?: SpecialRuleId[];
        isCreator?: boolean;
        titleCode?: PirateTitleCode | null;
        titlesByGame?: Partial<Record<GameType, PirateTitleCode>> | null;
        avatarId?: AvatarId | null;
        nicknameReservedByAccount?: boolean;
      };
      const uid = typeof body.uid === 'string' ? body.uid : '';
      const playerName = typeof body.playerName === 'string' ? body.playerName : '';
      const reclaimSecret = typeof body.reclaimSecret === 'string' ? body.reclaimSecret : null;
      const accountUserId = typeof body.accountUserId === 'string' ? body.accountUserId : null;
      const specialRules = Array.isArray(body.specialRules) ? body.specialRules : null;
      const isCreator = body.isCreator === true;
      const titleCode = isPirateTitleCode(body.titleCode) ? body.titleCode : null;
      const titlesByGame = sanitizeTitlesByGameInput(body.titlesByGame);
      const avatarId = isValidAvatarId(body.avatarId) ? body.avatarId : null;
      const nicknameReservedByAccount = body.nicknameReservedByAccount === true;
      const existingToken = extractBearerToken(request.headers.get('Authorization'));
      const result = joinOrRejoinRoom({
        state,
        uid,
        playerName,
        existingToken,
        reclaimSecret,
        accountUserId,
        specialRules,
        isCreator,
        titleCode,
        ...(titlesByGame !== undefined ? { titlesByGame } : {}),
        ...(avatarId ? { avatarId } : {}),
        nicknameReservedByAccount,
        nowMs,
      });
      if (!result.ok) {
        return this.jsonResponse(
          { code: result.code, message: result.message },
          result.httpStatus ?? 400
        );
      }
      await this.saveState(result.state);
      this.broadcastRoomState(result.state, nowMs);
      const connected = this.getConnectedUidSet();
      connected.add(uid);
      const snapshot = buildClientRoomSnapshot(result.state, uid, connected, nowMs);
      return this.jsonResponse({
        roomCode: result.state.roomCode,
        sessionToken: result.sessionToken,
        room: snapshot,
      });
    }

    if (request.method === 'GET' && url.pathname === '/rejoin') {
      const uid = url.searchParams.get('uid') ?? '';
      if (!isValidUserId(uid)) {
        return this.jsonResponse({ eligible: false, reason: 'not-member' }, 200);
      }
      const state = await this.loadState();
      return this.jsonResponse(evaluateRejoinStatus(state, uid), 200);
    }

    if (request.method === 'GET' && url.pathname === '/alert-state') {
      const uid = url.searchParams.get('uid') ?? '';
      const token = extractBearerToken(request.headers.get('Authorization'));
      const state = await this.loadState();
      if (!state) {
        return this.jsonResponse({ active: false, code: 'NOT_FOUND' }, 404);
      }
      if (!verifyMemberToken(state, uid, token)) {
        return this.jsonResponse({ active: false, code: 'UNAUTHORIZED' }, 403);
      }
      return this.jsonResponse(evaluateRoomPollStatus(state, uid, nowMs), 200);
    }

    if (request.method === 'GET' && url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return this.jsonResponse({ code: 'UPGRADE_REQUIRED', message: 'WebSocket richiesto.' }, 426);
      }
      const uid = url.searchParams.get('uid') ?? '';
      const { acceptedProtocol, token } = extractWsSubprotocolToken(
        request.headers.get('Sec-WebSocket-Protocol'),
        REALTIME_WS_SUBPROTOCOL
      );
      const state = await this.loadState();
      if (!state) {
        return this.jsonResponse({ code: 'NOT_FOUND', message: 'Stanza chiusa o inesistente.' }, 404);
      }
      if (acceptedProtocol !== REALTIME_WS_SUBPROTOCOL || !verifyMemberToken(state, uid, token)) {
        return this.jsonResponse({ code: 'UNAUTHORIZED', message: 'Sessione non autorizzata.' }, 403);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      // Close any stale socket belonging to the same user before accepting the new one
      const superseded = new Set<WebSocket>();
      for (const existingWs of this.ctx.getWebSockets()) {
        const att = existingWs.deserializeAttachment() as SocketAttachment | null;
        if (att?.uid === uid) {
          superseded.add(existingWs);
          try {
            existingWs.close(1000, 'superseded');
          } catch {
            // Ignore
          }
        }
      }

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ uid, lastSeenAt: nowMs } satisfies SocketAttachment);

      const needsPersist =
        state.offlineUids.includes(uid) ||
        state.allDisconnectedSince !== null ||
        (state.hostUid === uid && state.hostFailoverAt !== null);
      handleMemberConnected(state, uid, nowMs);
      if (needsPersist) {
        await this.saveState(state, superseded);
      } else {
        await this.scheduleNextAlarm(state, superseded, true);
      }

      // Broadcast updated presence to everyone immediately (including initial snapshot to new client)
      this.broadcastRoomState(state, nowMs, superseded);

      const headers = new Headers();
      if (acceptedProtocol) {
        headers.set('Sec-WebSocket-Protocol', acceptedProtocol);
      }
      return new Response(null, { status: 101, webSocket: client, headers });
    }

    if (request.method === 'GET' && url.pathname === '/internal/verify-invite') {
      const accountUserId = url.searchParams.get('accountUserId') ?? '';
      if (!accountUserId) {
        return this.jsonResponse({ code: 'INVALID_REQUEST', message: 'Account mancante.' }, 400);
      }
      const state = await this.loadState();
      if (!state) {
        return this.jsonResponse(
          { code: 'ROOM_NOT_FOUND', message: 'La stanza non esiste più o è scaduta.' },
          404
        );
      }
      if (state.status !== 'LOBBY') {
        return this.jsonResponse(
          { code: 'ALREADY_STARTED', message: 'La partita è già iniziata: non puoi più inviare inviti.' },
          409
        );
      }
      const adapter = getServerGameAdapter(state.gameType);
      if (state.lobbyPlayers.length >= adapter.maxPlayers) {
        return this.jsonResponse(
          { code: 'ROOM_FULL', message: 'La stanza è già al completo.' },
          409
        );
      }
      const inviterInRoom = Object.entries(state.verifiedAccountsByUid ?? {}).some(
        ([memberUid, accId]) =>
          accId === accountUserId && state.memberUids.includes(memberUid)
      );
      if (!inviterInRoom) {
        return this.jsonResponse(
          { code: 'FORBIDDEN', message: 'Puoi invitare amici solo dalla stanza in cui ti trovi.' },
          403
        );
      }
      return this.jsonResponse({ ok: true }, 200);
    }

    return this.jsonResponse({ code: 'NOT_FOUND', message: 'Endpoint non trovato.' }, 404);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    if (message.length > MAX_WS_MESSAGE_BYTES) {
      this.sendJson(ws, {
        type: 'action_error',
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Messaggio troppo grande.',
      });
      return;
    }
    const nowMs = Date.now();
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.uid) {
      ws.close(1008, 'unauthorized');
      return;
    }

    // Stamp socket liveness in hibernation-safe attachment (zero SQLite write!)
    ws.serializeAttachment({ uid: att.uid, lastSeenAt: nowMs } satisfies SocketAttachment);

    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(message);
    } catch {
      this.sendJson(ws, {
        type: 'action_error',
        code: 'INVALID_ACTION',
        message: 'Messaggio non valido.',
      });
      return;
    }
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      this.sendJson(ws, {
        type: 'action_error',
        code: 'INVALID_ACTION',
        message: 'Messaggio non valido.',
      });
      return;
    }
    const parsed = parsedRaw as ClientWsMessage;

    const state = await this.loadState();
    if (!state) {
      this.sendJson(ws, { type: 'room_closed', reason: 'La stanza è stata chiusa dal capitano.' });
      ws.close(1000, 'room_closed');
      return;
    }

    if (parsed.type === 'ping' || parsed.type === 'pong') {
      const wasOffline = state.offlineUids.includes(att.uid);
      state.playerPings[att.uid] = nowMs;
      if (wasOffline) {
        handleMemberConnected(state, att.uid, nowMs);
        await this.saveState(state);
        if (parsed.type === 'ping') {
          this.sendJson(ws, { type: 'pong', serverNowMs: nowMs });
        }
        this.broadcastRoomState(state, nowMs);
        return;
      }
      // Zero storage writes on healthy heartbeats: reuse existing room-wide alarm
      await this.scheduleNextAlarm(state, undefined, true);
      if (parsed.type === 'ping') {
        this.sendJson(ws, { type: 'pong', serverNowMs: nowMs });
      }
      return;
    }

    if (parsed.type === 'sync') {
      const wasOffline = state.offlineUids.includes(att.uid);
      state.playerPings[att.uid] = nowMs;
      if (wasOffline) {
        handleMemberConnected(state, att.uid, nowMs);
        await this.saveState(state);
        this.broadcastRoomState(state, nowMs);
        return;
      }
      await this.scheduleNextAlarm(state, undefined, true);
      const connected = this.getConnectedUidSet();
      this.sendJson(ws, {
        type: 'room_state',
        room: buildClientRoomSnapshot(state, att.uid, connected, nowMs),
        serverNowMs: nowMs,
      });
      return;
    }

    if (parsed.type === 'request_chat') {
      state.playerPings[att.uid] = nowMs;
      await this.scheduleNextAlarm(state, undefined, true);
      this.sendJson(ws, {
        type: 'chat_history',
        messages: state.messages,
        serverNowMs: nowMs,
      });
      return;
    }

    if (parsed.type === 'chat_typing') {
      // Ephemeral typing indicator: zero storage writes, zero alarm changes, 2s per-user server throttle
      state.playerPings[att.uid] = nowMs;
      const prevTypingAt = this.lastTypingAtByUid.get(att.uid) ?? 0;
      if (nowMs - prevTypingAt >= 2_000) {
        this.lastTypingAtByUid.set(att.uid, nowMs);
        const senderName = getRoomMemberDisplayName(state, att.uid, 'Pirata');
        this.broadcastMessageExceptUid(att.uid, {
          type: 'chat_typing',
          uid: att.uid,
          senderName,
          sentAt: nowMs,
        });
      }
      return;
    }

    if (parsed.type === 'register_push_token') {
      state.playerPings[att.uid] = nowMs;
      if (isValidFcmToken(parsed.token)) {
        const cleanToken = parsed.token.trim();
        state.pushTokens = state.pushTokens ?? {};
        if (state.pushTokens[att.uid] !== cleanToken) {
          state.pushTokens[att.uid] = cleanToken;
          await this.ctx.storage.put(ROOM_STORAGE_KEY, state);
        }
      }
      return;
    }

    if (parsed.type === 'clear_push_token') {
      state.playerPings[att.uid] = nowMs;
      if (state.pushTokens && state.pushTokens[att.uid]) {
        delete state.pushTokens[att.uid];
        await this.ctx.storage.put(ROOM_STORAGE_KEY, state);
      }
      return;
    }

    if (parsed.type === 'react_chat') {
      const prevReactAt = this.lastReactAtByUid.get(att.uid) ?? 0;
      if (nowMs - prevReactAt < 350) {
        return;
      }
      this.lastReactAtByUid.set(att.uid, nowMs);
    }

    if (!this.checkWsRateLimit(ws, nowMs)) {
      this.sendJson(ws, {
        type: 'action_error',
        code: 'COOLDOWN',
        message: 'Troppe azioni ravvicinate. Attendi un attimo.',
      });
      return;
    }

    // Refresh profile special rules, Creator flag, and lifetime pirate titles from D1
    // right before snapshotting a new match so updates apply cleanly immediately.
    if (
      (parsed.type === 'start_match' || parsed.type === 'restart_match') &&
      state.hostUid === att.uid &&
      this.env.DB &&
      state.verifiedAccountsByUid &&
      Object.keys(state.verifiedAccountsByUid).length > 0
    ) {
      try {
        const accountIds = Object.values(state.verifiedAccountsByUid);
        const activeGameType = getServerGameAdapter(state.gameType).gameType;
        const [
          rulesByUserId,
          creatorAccountIds,
          titlesByGameByUserId,
          ratingsByUserId,
          avatarsByUserId,
        ] = await Promise.all([
          getSpecialRulesForUserIds(this.env.DB, accountIds),
          getCreatorUserIds(this.env.DB, accountIds),
          getLifetimeTitlesByGameForUserIds(this.env.DB, accountIds),
          getPlayerRatingSnapshotsForUserIds(this.env.DB, accountIds, activeGameType),
          getAvatarsForUserIds(this.env.DB, accountIds),
        ]);
        const refreshed: Record<string, SpecialRuleId[]> = {};
        const refreshedCreatorUids: string[] = [];
        const refreshedTitles: Record<string, PirateTitleCode> = {};
        const refreshedTitlesByGame: Record<string, Partial<Record<GameType, PirateTitleCode>>> = {};
        const refreshedRatings: Record<string, { elo: number; gamesPlayed: number }> = {};
        const refreshedAvatars: Record<string, AvatarId> = {};
        for (const [memberUid, accountUserId] of Object.entries(state.verifiedAccountsByUid)) {
          const rules = rulesByUserId[accountUserId];
          if (rules && rules.length > 0) {
            refreshed[memberUid] = rules;
          }
          if (creatorAccountIds.has(accountUserId)) {
            refreshedCreatorUids.push(memberUid);
          }
          const perGame = titlesByGameByUserId[accountUserId] ?? {};
          refreshedTitlesByGame[memberUid] = perGame;
          const titleCode = perGame[activeGameType];
          if (titleCode) {
            refreshedTitles[memberUid] = titleCode;
          }
          const rating = ratingsByUserId[accountUserId];
          if (rating) {
            refreshedRatings[memberUid] = rating;
          }
          const avatarId = avatarsByUserId[accountUserId];
          if (avatarId) {
            refreshedAvatars[memberUid] = avatarId;
          }
        }
        state.memberSpecialRulesByUid = refreshed;
        state.creatorUids = refreshedCreatorUids;
        state.playerTitlesByGameByUid = refreshedTitlesByGame;
        state.playerTitlesByUid = refreshedTitles;
        state.playerRatingsByUid = refreshedRatings;
        state.playerAvatarsByUid = refreshedAvatars;
        state.lobbyPlayers = state.lobbyPlayers.map((p) => {
          if (p.isBot) return p;
          const nextTitle = refreshedTitles[p.id];
          const nextAvatar = refreshedAvatars[p.id];
          const nextPlayer = { ...p };
          if (nextTitle) nextPlayer.titleCode = nextTitle;
          else delete nextPlayer.titleCode;
          if (nextAvatar) nextPlayer.avatarId = nextAvatar;
          else delete nextPlayer.avatarId;
          return nextPlayer;
        });
      } catch {
        // Keep existing snapshotted rules/titles if D1 is temporarily unreachable
      }
    }

    const prevStatus = state.status;
    const prevPhase = state.match?.phase ?? null;
    const wasHibernatable = isRoomHibernatablePhase(state);
    const prevAlertState = captureRoomAlertState(state, nowMs);
    const connected = this.getConnectedUidSet();
    const result = applyClientAction({
      state,
      uid: att.uid,
      msg: parsed,
      connectedUids: connected,
      nowMs,
    });

    if (!result.ok) {
      this.sendJson(ws, {
        type: 'action_error',
        code: result.code,
        message: result.message,
      });
      return;
    }

    if (result.soloAbandonPenaltyPayload) {
      this.recordSoloAbandonPenalty(result.soloAbandonPenaltyPayload, nowMs);
    }

    if (result.state === null) {
      await this.saveState(null);
      this.closeAllSockets({
        type: 'room_closed',
        reason: result.closedReason ?? 'La stanza è stata chiusa dal capitano.',
      });
      return;
    }

    const isVoluntaryLeave =
      (parsed.type === 'leave_game' && result.state.hostUid !== att.uid) ||
      (parsed.type === 'leave_room' && state.status === 'LOBBY') ||
      (parsed.type === 'leave_room' && state.status === 'PLAYING' && result.state.hostUid !== att.uid);

    let excludeSockets: Set<WebSocket> | undefined;
    if (isVoluntaryLeave) {
      excludeSockets = new Set<WebSocket>();
      for (const s of this.ctx.getWebSockets()) {
        const sAtt = s.deserializeAttachment() as SocketAttachment | null;
        if (sAtt?.uid === att.uid) {
          excludeSockets.add(s);
          try {
            s.close(1000, 'left');
          } catch {
            // Ignore already-closed sockets
          }
        }
      }
      const remainingConnected = this.getConnectedUidSet(undefined, excludeSockets);
      if (remainingConnected.size === 0 && result.state.allDisconnectedSince === null) {
        result.state.allDisconnectedSince = nowMs;
      }
    }

    const isNowHibernatable = isRoomHibernatablePhase(result.state);
    const hibernationModeChanged = wasHibernatable !== isNowHibernatable;
    if (wasHibernatable && !isNowHibernatable) {
      // Leaving hibernated LOBBY/GAME_OVER into active match: stamp all open sockets fresh
      // so the 12s active-play stale detector never evicts healthy players on wakeup.
      this.refreshAllConnectedSocketLiveness(result.state, nowMs);
    }

    const hasStateChange = Boolean(
      result.broadcastState ||
        result.newChatMessage ||
        result.updatedChatReaction ||
        result.kickedUid ||
        result.convertedUid ||
        result.nudgeEvent ||
        isVoluntaryLeave
    );
    if (hasStateChange) {
      const remainingConnectedCount = this.getConnectedUidSet(undefined, excludeSockets).size;
      const persistToStorage = shouldPersistRoomCheckpoint({
        prevStatus,
        prevPhase,
        nextState: result.state,
        actionType: parsed.type,
        isVoluntaryLeave,
        hasKickOrConvert: Boolean(result.kickedUid || result.convertedUid),
        connectedCount: remainingConnectedCount,
        stateDirty: this.stateDirty,
        msSinceLastPersist: nowMs - this.lastPersistedAt,
      });
      await this.saveState(
        result.state,
        excludeSockets,
        !hibernationModeChanged,
        persistToStorage
      );
    }

    if (result.kickedUid) {
      this.closeUserSockets(result.kickedUid, {
        type: 'kicked',
        reason: result.kickedReason ?? 'Sei stato rimosso dalla stanza dal capitano.',
        canRejoin: result.kickedCanRejoin ?? false,
        kickCount: result.kickedCount,
      });
    }

    if (result.convertedUid) {
      this.closeUserSockets(result.convertedUid, {
        type: 'kicked',
        reason: 'Il tuo posto è stato affidato a un bot dal capitano.',
        canRejoin: false,
      });
    }

    if (result.newChatMessage && result.state.chatMeta) {
      this.lastTypingAtByUid.delete(att.uid);
      this.broadcastMessage({
        type: 'chat_message',
        message: result.newChatMessage,
        chatMeta: result.state.chatMeta,
      });
    }

    if (result.updatedChatReaction) {
      this.broadcastMessage({
        type: 'chat_reaction',
        messageId: result.updatedChatReaction.messageId,
        reactions: result.updatedChatReaction.reactions,
        actorUid: result.updatedChatReaction.actorUid,
        targetSenderUid: result.updatedChatReaction.targetSenderUid,
        added: result.updatedChatReaction.added,
        sentAt: result.updatedChatReaction.sentAt,
      });
    }

    if (result.nudgeEvent) {
      this.broadcastMessage({
        type: 'turn_nudge',
        targetUid: result.nudgeEvent.targetUid,
        targetName: result.nudgeEvent.targetName,
        fromUid: result.nudgeEvent.fromUid,
        fromName: result.nudgeEvent.fromName,
        sentAt: result.nudgeEvent.sentAt,
      });
    }

    if (result.broadcastState) {
      this.broadcastRoomState(result.state, nowMs, excludeSockets);
    }

    this.maybeRecordCompletedMatch(result.state, nowMs);

    const transitionAlerts = evaluateRoomPushAlerts({
      prev: prevAlertState,
      nextState: result.state,
      actorUid: att.uid,
      nowMs,
    });
    const combinedAlerts = result.extraPushAlerts
      ? [...transitionAlerts, ...result.extraPushAlerts]
      : transitionAlerts;
    this.dispatchPushAlerts(combinedAlerts);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketDrop(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketDrop(ws);
  }

  private async handleSocketDrop(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.uid) return;
    this.lastTypingAtByUid.delete(att.uid);
    this.lastReactAtByUid.delete(att.uid);
    const state = await this.loadState();
    if (!state) return;
    const nowMs = Date.now();
    const dropped = new Set<WebSocket>([ws]);
    const remaining = this.getConnectedUidSet(ws);
    const changed = handleMemberDisconnected(state, att.uid, remaining, nowMs);
    if (changed) {
      await this.saveState(state, dropped, true, true);
      this.broadcastRoomState(state, nowMs, dropped);
    } else if (this.stateDirty && remaining.size === 0) {
      await this.saveState(state, dropped, true, true);
      this.broadcastRoomState(state, nowMs, dropped);
    } else if (state.memberUids.includes(att.uid) && !remaining.has(att.uid)) {
      await this.scheduleNextAlarm(state, dropped);
      this.broadcastRoomState(state, nowMs, dropped);
    }
  }

  async alarm(): Promise<void> {
    this.scheduledAlarmAt = null;
    const state = await this.loadState();
    if (!state) return;
    const nowMs = Date.now();
    const wasHibernatable = isRoomHibernatablePhase(state);
    const deadSockets = new Set<WebSocket>();
    const deadUids = new Set<string>();

    // Direct server-side stale eviction after HEARTBEAT_STALE_MS (12.0s) ONLY during active gameplay.
    // During LOBBY and GAME_OVER, sockets rely on Cloudflare WebSocket Hibernation + edge 'ping'/'pong'.
    if (!wasHibernatable) {
      for (const ws of this.ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as SocketAttachment | null;
        if (!att?.uid || !state.memberUids.includes(att.uid)) continue;
        const lastSeenAt = att.lastSeenAt ?? state.playerPings[att.uid] ?? state.updatedAt;
        const elapsed = nowMs - lastSeenAt;

        if (elapsed >= HEARTBEAT_STALE_MS) {
          deadSockets.add(ws);
          deadUids.add(att.uid);
          try {
            ws.close(1001, 'heartbeat_timeout');
          } catch {
            // Ignore already-closed sockets
          }
        }
      }
    }

    const connected = this.getConnectedUidSet(undefined, deadSockets);
    // Also detect ghost members who joined via HTTP /create or /join and never opened a WebSocket
    for (const uid of state.memberUids) {
      if (connected.has(uid) || state.offlineUids.includes(uid)) continue;
      const lastPing = state.playerPings[uid] ?? state.updatedAt;
      if (nowMs - lastPing >= HEARTBEAT_STALE_MS) {
        deadUids.add(uid);
      }
    }

    const prevStatus = state.status;
    const prevPhase = state.match?.phase ?? null;
    const prevAlertState = captureRoomAlertState(state, nowMs);
    let staleDisconnected = false;
    for (const uid of deadUids) {
      if (handleMemberDisconnected(state, uid, connected, nowMs, HOST_STALE_FAILOVER_MS)) {
        staleDisconnected = true;
      }
    }

    const tick = processServerAlarmTick(state, connected, nowMs);
    if (tick.soloAbandonPenaltyPayload) {
      this.recordSoloAbandonPenalty(tick.soloAbandonPenaltyPayload, nowMs);
    }
    if (tick.state === null) {
      await this.saveState(null);
      this.closeAllSockets({
        type: 'room_closed',
        reason: 'La stanza è stata chiusa per inattività.',
      });
      return;
    }

    const isNowHibernatable = isRoomHibernatablePhase(tick.state);
    if (tick.changed || staleDisconnected) {
      const persistToStorage = shouldPersistRoomCheckpoint({
        prevStatus,
        prevPhase,
        nextState: tick.state,
        staleDisconnected,
        connectedCount: connected.size,
        stateDirty: this.stateDirty,
        msSinceLastPersist: nowMs - this.lastPersistedAt,
      });
      await this.saveState(
        tick.state,
        deadSockets,
        wasHibernatable === isNowHibernatable,
        persistToStorage
      );
      this.broadcastRoomState(tick.state, nowMs, deadSockets);
      this.maybeRecordCompletedMatch(tick.state, nowMs);
      this.dispatchPushAlerts(
        evaluateRoomPushAlerts({
          prev: prevAlertState,
          nextState: tick.state,
          actorUid: null,
          nowMs,
        })
      );
    } else if (
      this.stateDirty &&
      (connected.size === 0 || nowMs - this.lastPersistedAt >= MAX_DIRTY_PERSIST_INTERVAL_MS)
    ) {
      await this.saveState(tick.state, deadSockets, false, true);
    } else {
      await this.scheduleNextAlarm(tick.state, deadSockets, false);
    }
  }

  private recordSoloAbandonPenalty(
    payload: import('./auth/statsStore').RankedMatchScoringPayload,
    nowMs: number
  ): void {
    if (!this.env.DB) return;
    if (this.recordingMatchKeys.has(payload.matchKey)) return;
    this.recordingMatchKeys.add(payload.matchKey);
    const db = this.env.DB;
    this.ctx.waitUntil(
      (async () => {
        try {
          await recordRankedOnlineMatch(db, payload, nowMs);
        } catch {
          // Best-effort penalty recording; `recorded_matches` prevents duplicates
        } finally {
          this.recordingMatchKeys.delete(payload.matchKey);
        }
      })()
    );
  }

  private maybeRecordCompletedMatch(state: ServerRoomState, nowMs: number): void {
    if (!this.env.DB) return;
    const rankedPayload = buildOnlineMatchScoringPayload(state);
    const offlinePayload = rankedPayload ? null : buildUnrankedOnlineOfflineStatsPayload(state);
    const matchKey = rankedPayload?.matchKey ?? offlinePayload?.matchKey;
    if (!matchKey) return;
    if (this.recordingMatchKeys.has(matchKey)) return;
    this.recordingMatchKeys.add(matchKey);
    const db = this.env.DB;
    const expectedMatchSeq = state.matchSeq;
    this.ctx.waitUntil(
      (async () => {
        try {
          let eloUpdatesByAccount: Record<string, RealtimePlayerEloDelta> | undefined;
          if (rankedPayload) {
            const res = await recordRankedOnlineMatch(db, rankedPayload, nowMs);
            if (res.recorded && res.eloUpdatesByAccount) {
              eloUpdatesByAccount = res.eloUpdatesByAccount;
            }
          } else if (offlinePayload) {
            await recordUnrankedOnlineBotMatchAsOffline(db, offlinePayload, nowMs);
          }
          const latest = await this.loadState();
          if (latest && latest.matchSeq === expectedMatchSeq) {
            let shouldBroadcast = false;
            if (eloUpdatesByAccount) {
              const mapped = applyRecordedMatchEloUpdates(latest, eloUpdatesByAccount);
              if (Object.keys(mapped).length > 0) {
                shouldBroadcast = true;
              }
            }
            if (!latest.matchResultRecorded || shouldBroadcast) {
              latest.matchResultRecorded = true;
              await this.ctx.storage.put(ROOM_STORAGE_KEY, latest);
              this.stateDirty = false;
              this.lastPersistedAt = Date.now();
            }
            if (shouldBroadcast) {
              this.broadcastRoomState(latest, Date.now());
            }
          }
        } catch {
          // Leave matchResultRecorded = false so a transient D1 failure can be retried;
          // `recorded_matches` guarantees idempotency if D1 already committed.
        } finally {
          this.recordingMatchKeys.delete(matchKey);
        }
      })()
    );
  }
}
