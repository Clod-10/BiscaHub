import {
  arrayRemove,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  boundMatchAwardEventsForFirestore,
  type BiscaMatchState,
  type BiscaRules,
} from '../game/biscaEngine';
import type { LobbyPlayer } from '../components/BiscaLobby';
import { db, handleFirestoreError, OperationType } from '../firebase';

export interface RoomReaction {
  emoji: string;
  text: string;
  sentAt?: unknown;
}

export interface RoomBotReaction extends RoomReaction {
  botId: string;
}

export interface OnlineRoomDoc {
  roomCode: string;
  hostUid: string;
  hostName: string;
  status: 'LOBBY' | 'PLAYING';
  memberUids: string[];
  lobbyPlayers: LobbyPlayer[];
  rules: BiscaRules;
  match: BiscaMatchState | null;
  hostPingAt?: unknown;
  playerPings?: Record<string, unknown>;
  offlineUids?: string[];
  kickedUids?: string[];
  reactions?: Record<string, RoomReaction>;
  botReaction?: RoomBotReaction;
  createdAt?: unknown;
  updatedAt?: unknown;
}

import {
  collectIncomingReactions,
  createDebouncedNetworkMonitor,
  estimateServerClockOffsetMs,
  evaluateQuickRejoinEligibility,
  firestoreTimestampToMillis,
  GAME_HEARTBEAT_INTERVAL_MS,
  getHostFailoverTimeoutMs,
  getHostTakeoverCandidateRank,
  getPresenceTimeoutMs,
  getTimeoutDispatchDelayMs,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isPlayerPingRecent,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  LOBBY_HOST_FAILOVER_TIMEOUT_MS,
  LOBBY_PRESENCE_TIMEOUT_MS,
  mergeEffectiveOfflineUids,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  pickNextHostCandidateUid,
  resolveOnlinePlayerStatus,
  SAVED_ROOM_TTL_MS,
  type NetworkDebounceController,
  type QuickRejoinEligibility,
} from './presence';

export {
  collectIncomingReactions,
  createDebouncedNetworkMonitor,
  estimateServerClockOffsetMs,
  evaluateQuickRejoinEligibility,
  firestoreTimestampToMillis,
  GAME_HEARTBEAT_INTERVAL_MS,
  getHostFailoverTimeoutMs,
  getHostTakeoverCandidateRank,
  getPresenceTimeoutMs,
  getTimeoutDispatchDelayMs,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isPlayerPingRecent,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  LOBBY_HOST_FAILOVER_TIMEOUT_MS,
  LOBBY_PRESENCE_TIMEOUT_MS,
  mergeEffectiveOfflineUids,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  pickNextHostCandidateUid,
  resolveOnlinePlayerStatus,
  SAVED_ROOM_TTL_MS,
  type NetworkDebounceController,
  type QuickRejoinEligibility,
};

export type RoomActionErrorCode =
  | 'INVALID_CODE'
  | 'NOT_FOUND'
  | 'ALREADY_STARTED'
  | 'ROOM_FULL'
  | 'DUPLICATE_NAME'
  | 'KICKED';

export class RoomActionError extends Error {
  code: RoomActionErrorCode;
  constructor(code: RoomActionErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

export function sanitizePlayerName(raw: string, fallback = 'Pirata'): string {
  const trimmed = raw.trim().slice(0, 24);
  return trimmed.length > 0 ? trimmed : fallback;
}

function generateCandidateCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// Firestore forbids `undefined` values inside maps/arrays, and Enterprise rules
// reject comparing `null` or negative unary literals on optional fields, so
// undeclared (`null`) bids are stored as `9` (outside [0..8]) and transient null
// trick strings are omitted on write, then hydrated back to `null` on read.
export function sanitizeMatchForFirestore(match: BiscaMatchState): BiscaMatchState {
  return {
    rules: {
      initialLives: match.rules.initialLives,
      initialCards: match.rules.initialCards,
      turnTimerSeconds: match.rules.turnTimerSeconds,
      botDifficulty: match.rules.botDifficulty ?? 'intermedio',
      bonusLifeOnBlindWin: Boolean(match.rules.bonusLifeOnBlindWin),
    },
    players: match.players.map((p) => ({
      id: p.id,
      name: sanitizePlayerName(p.name, 'Pirata'),
      isBot: Boolean(p.isBot),
      lives: p.lives,
      eliminated: Boolean(p.eliminated),
      hand: p.hand.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
      declaration:
        typeof p.declaration === 'number' && p.declaration >= 0 && p.declaration <= 8
          ? p.declaration
          : 9,
      tricksWon: p.tricksWon,
    })),
    roundIndex: match.roundIndex,
    roundSequence: [...match.roundSequence],
    dealerIndex: match.dealerIndex,
    turnIndex: match.turnIndex,
    leadPlayerIndex: match.leadPlayerIndex,
    phase: match.phase,
    tableTrick: match.tableTrick.map((t) =>
      t.aceChoice
        ? {
            playerId: t.playerId,
            card: { id: t.card.id, suit: t.card.suit, rank: t.card.rank },
            aceChoice: t.aceChoice,
          }
        : {
            playerId: t.playerId,
            card: { id: t.card.id, suit: t.card.suit, rank: t.card.rank },
          }
    ),
    playedInRound: (match.playedInRound ?? []).map((c) => ({
      id: c.id,
      suit: c.suit,
      rank: c.rank,
    })),
    lastTrickWinnerId:
      typeof match.lastTrickWinnerId === 'string'
        ? match.lastTrickWinnerId.slice(0, 128)
        : '',
    lastTrickMessage:
      typeof match.lastTrickMessage === 'string'
        ? match.lastTrickMessage.slice(0, 200)
        : '',
    leggeIvanUsed: Boolean(match.leggeIvanUsed),
    history: match.history.map((h) => ({
      roundNumber: h.roundNumber,
      cardsCount: h.cardsCount,
      isBlind: Boolean(h.isBlind),
      leggeIvanTriggered: Boolean(h.leggeIvanTriggered),
      blindBonusTriggered: Boolean(h.blindBonusTriggered),
      results: h.results.map((r) => ({
        playerId: r.playerId,
        name: sanitizePlayerName(r.name, 'Pirata'),
        declared: r.declared,
        won: r.won,
        livesDelta: r.livesDelta,
        livesAfter: r.livesAfter,
        eliminatedNow: Boolean(r.eliminatedNow),
        revivedByLeggeIvan: Boolean(r.revivedByLeggeIvan),
        bonusLifeByBlindWin: Boolean(r.bonusLifeByBlindWin),
      })),
    })),
    winnerIds: [...match.winnerIds],
    awardEvents: boundMatchAwardEventsForFirestore(match.awardEvents ?? []).map((ev) => {
      const base: {
        kind: typeof ev.kind;
        playerId: string;
        roundNumber: number;
        emoji?: string;
        text?: string;
        direction?: 'up' | 'down';
        targetPlayerId?: string;
      } = {
        kind: ev.kind,
        playerId: ev.playerId,
        roundNumber: ev.roundNumber,
      };
      if (ev.kind === 'emote') {
        base.emoji = (ev.emoji ?? '').slice(0, 8);
        base.text = (ev.text ?? '').slice(0, 40);
      }
      if (ev.direction === 'up' || ev.direction === 'down') {
        base.direction = ev.direction;
      }
      if (typeof ev.targetPlayerId === 'string' && ev.targetPlayerId.length > 0) {
        base.targetPlayerId = ev.targetPlayerId.slice(0, 128);
      }
      return base;
    }),
    premoves: (match.premoves ?? []).map((pm) =>
      pm.aceChoice
        ? { playerId: pm.playerId, cardId: pm.cardId, aceChoice: pm.aceChoice }
        : { playerId: pm.playerId, cardId: pm.cardId }
    ),
  } as BiscaMatchState;
}

export function hydrateMatchFromFirestore(match: BiscaMatchState): BiscaMatchState {
  return {
    ...match,
    rules: {
      ...match.rules,
      bonusLifeOnBlindWin: Boolean(match.rules?.bonusLifeOnBlindWin),
    },
    players: (match.players ?? []).map((p) => ({
      ...p,
      declaration:
        typeof p.declaration === 'number' && p.declaration >= 0 && p.declaration <= 8
          ? p.declaration
          : null,
    })),
    history: (match.history ?? []).map((h) => ({
      ...h,
      blindBonusTriggered: Boolean(h.blindBonusTriggered),
      results: (h.results ?? []).map((r) => ({
        ...r,
        bonusLifeByBlindWin: Boolean(r.bonusLifeByBlindWin),
      })),
    })),
    lastTrickWinnerId:
      typeof match.lastTrickWinnerId === 'string' && match.lastTrickWinnerId.length > 0
        ? match.lastTrickWinnerId
        : null,
    lastTrickMessage:
      typeof match.lastTrickMessage === 'string' && match.lastTrickMessage.length > 0
        ? match.lastTrickMessage
        : null,
    playedInRound: match.playedInRound ?? [],
    awardEvents: match.awardEvents ?? [],
    premoves: match.premoves ?? [],
  };
}

function hydrateOnlineRoomDoc(room: OnlineRoomDoc): OnlineRoomDoc {
  if (!room.match) return room;
  return {
    ...room,
    match: hydrateMatchFromFirestore(room.match),
  };
}

export async function createOnlineRoom(
  hostUid: string,
  hostNameRaw: string,
  rules: BiscaRules
): Promise<string> {
  const hostName = sanitizePlayerName(hostNameRaw, 'Pirata');

  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateCandidateCode();
    const path = `rooms/${roomCode}`;
    const roomRef = doc(db, 'rooms', roomCode);

    try {
      const existing = await getDoc(roomRef);
      if (existing.exists()) {
        continue;
      }
      await setDoc(roomRef, {
        roomCode,
        hostUid,
        hostName,
        status: 'LOBBY',
        memberUids: [hostUid],
        lobbyPlayers: [{ id: hostUid, name: hostName, isBot: false }],
        rules: {
          initialLives: rules.initialLives,
          initialCards: rules.initialCards,
          turnTimerSeconds: rules.turnTimerSeconds,
          botDifficulty: rules.botDifficulty ?? 'intermedio',
          bonusLifeOnBlindWin: Boolean(rules.bonusLifeOnBlindWin),
        },
        match: null,
        hostPingAt: serverTimestamp(),
        playerPings: { [hostUid]: serverTimestamp() },
        kickedUids: [],
        reactions: {},
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return roomCode;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  throw new Error('Impossibile generare un codice stanza libero. Riprova.');
}

export async function joinOnlineRoom(
  rawCode: string,
  userUid: string,
  userNameRaw: string
): Promise<OnlineRoomDoc> {
  const roomCode = sanitizeRoomCode(rawCode);
  if (!isValidRoomCode(roomCode)) {
    throw new RoomActionError(
      'INVALID_CODE',
      'Inserisci un codice stanza valido (4–12 lettere o numeri).'
    );
  }

  const cleanName = sanitizePlayerName(userNameRaw, 'Corsaro');
  const path = `rooms/${roomCode}`;
  const roomRef = doc(db, 'rooms', roomCode);

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        throw new RoomActionError(
          'NOT_FOUND',
          `Nessuna stanza trovata con codice ${roomCode}. Controlla il codice o chiedi all’host di crearla.`
        );
      }

      const data = snap.data() as OnlineRoomDoc;
      if (Array.isArray(data.kickedUids) && data.kickedUids.includes(userUid)) {
        throw new RoomActionError(
          'KICKED',
          `Sei stato rimosso dalla stanza ${roomCode} dall’host e non puoi rientrare.`
        );
      }
      if (hasDuplicatePlayerName(data.lobbyPlayers, cleanName, userUid)) {
        throw new RoomActionError(
          'DUPLICATE_NAME',
          `Nella stanza ${roomCode} c’è già un giocatore o bot con il nome "${cleanName}". Scegli un altro nome!`
        );
      }

      if (data.memberUids.includes(userUid)) {
        if (data.status === 'PLAYING') {
          if (!data.match || data.match.phase === 'GAME_OVER') {
            throw new RoomActionError(
              'ALREADY_STARTED',
              `La partita nella stanza ${roomCode} è già terminata.`
            );
          }
          const seat = data.match.players.find((p) => p.id === userUid);
          if (!seat || seat.isBot) {
            throw new RoomActionError(
              'ALREADY_STARTED',
              `La partita nella stanza ${roomCode} è già in corso e il tuo posto è stato affidato a un bot.`
            );
          }
        } else if (!data.lobbyPlayers.some((p) => p.id === userUid && !p.isBot)) {
          throw new RoomActionError(
            'NOT_FOUND',
            `Il tuo posto nella stanza ${roomCode} non è più disponibile.`
          );
        }

        return { room: data, alreadyMember: true as const };
      }

      if (data.status !== 'LOBBY') {
        throw new RoomActionError(
          'ALREADY_STARTED',
          `La partita nella stanza ${roomCode} è già iniziata.`
        );
      }

      if (data.memberUids.length >= 8 || data.lobbyPlayers.length >= 8) {
        throw new RoomActionError(
          'ROOM_FULL',
          `La stanza ${roomCode} è già al completo (8/8 pirati).`
        );
      }

      const nextMemberUids = [...data.memberUids, userUid];
      const nextLobbyPlayers: LobbyPlayer[] = [
        ...data.lobbyPlayers,
        { id: userUid, name: cleanName, isBot: false },
      ];

      tx.update(roomRef, {
        memberUids: nextMemberUids,
        lobbyPlayers: nextLobbyPlayers,
        updatedAt: serverTimestamp(),
      });

      return {
        room: {
          ...data,
          memberUids: nextMemberUids,
          lobbyPlayers: nextLobbyPlayers,
        },
        alreadyMember: false as const,
      };
    });

    if (txResult.alreadyMember) {
      const isHostMember = txResult.room.hostUid === userUid;
      const needsOfflineClear =
        Array.isArray(txResult.room.offlineUids) &&
        txResult.room.offlineUids.includes(userUid);
      const hasMatchOfflineMarker = Boolean(
        txResult.room.match?.awardEvents?.some(
          (ev) => ev.kind === 'offline' && ev.playerId === userUid
        )
      );
      const pingResult = await pingRoomPresence(
        roomCode,
        userUid,
        isHostMember,
        needsOfflineClear
      );
      if (pingResult === 'permission-denied' && hasMatchOfflineMarker) {
        await sendMatchPingFallback(roomCode, userUid);
      }
      if (pingResult === 'ok' && needsOfflineClear && txResult.room.offlineUids) {
        return hydrateOnlineRoomDoc({
          ...txResult.room,
          offlineUids: txResult.room.offlineUids.filter((uid) => uid !== userUid),
        });
      }
    }

    return hydrateOnlineRoomDoc(txResult.room);
  } catch (error) {
    if (error instanceof RoomActionError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function leaveOnlineRoom(roomCode: string, userUid: string): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return;
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const data = snap.data() as OnlineRoomDoc;
      if (data.status !== 'LOBBY' || !data.memberUids.includes(userUid)) return;

      const remainingMemberUids = data.memberUids.filter((uid) => uid !== userUid);
      const remainingLobbyPlayers = data.lobbyPlayers.filter((p) => p.id !== userUid);

      if (data.hostUid === userUid) {
        if (remainingMemberUids.length === 0) {
          tx.delete(roomRef);
          return;
        }
        const nextHostUid =
          pickNextHostCandidateUid({
            memberUids: data.memberUids,
            hostUid: userUid,
            playerPings: data.playerPings,
            serverNowMs: Date.now(),
            status: 'LOBBY',
          }) ?? remainingMemberUids[0];
        const nextHostName = sanitizePlayerName(
          remainingLobbyPlayers.find((p) => p.id === nextHostUid)?.name ?? 'Capitano',
          'Capitano'
        );
        const hostLeavePatch: Record<string, unknown> = {
          hostUid: nextHostUid,
          hostName: nextHostName,
          hostPingAt: serverTimestamp(),
          memberUids: remainingMemberUids,
          lobbyPlayers: remainingLobbyPlayers,
          updatedAt: serverTimestamp(),
        };
        if (data.playerPings && userUid in data.playerPings) {
          hostLeavePatch[`playerPings.${userUid}`] = deleteField();
        }
        if (data.reactions && userUid in data.reactions) {
          hostLeavePatch[`reactions.${userUid}`] = deleteField();
        }
        if (Array.isArray(data.offlineUids) && data.offlineUids.includes(userUid)) {
          hostLeavePatch.offlineUids = data.offlineUids.filter((uid) => uid !== userUid);
        }
        tx.update(roomRef, hostLeavePatch);
        return;
      }

      const patch: Record<string, unknown> = {
        memberUids: remainingMemberUids,
        lobbyPlayers: remainingLobbyPlayers,
        updatedAt: serverTimestamp(),
      };
      if (data.playerPings && userUid in data.playerPings) {
        patch[`playerPings.${userUid}`] = deleteField();
      }
      if (data.reactions && userUid in data.reactions) {
        patch[`reactions.${userUid}`] = deleteField();
      }
      if (Array.isArray(data.offlineUids) && data.offlineUids.includes(userUid)) {
        patch.offlineUids = data.offlineUids.filter((uid) => uid !== userUid);
      }
      tx.update(roomRef, patch);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function leaveOnlineGame(roomCode: string, userUid: string): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode) || !userUid) return;
  const roomRef = doc(db, 'rooms', cleanCode);

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const data = snap.data() as OnlineRoomDoc;
        if (data.status !== 'PLAYING' || data.hostUid === userUid || !data.memberUids.includes(userUid)) {
          return;
        }

        const nextOfflineUids = Array.from(new Set([...(data.offlineUids ?? []), userUid]));
        const patch: Record<string, unknown> = {
          offlineUids: nextOfflineUids,
          updatedAt: serverTimestamp(),
        };
        if (data.playerPings && userUid in data.playerPings) {
          patch[`playerPings.${userUid}`] = deleteField();
        }
        tx.update(roomRef, patch);
      });
      return;
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        await sendMatchOfflineFallback(cleanCode, userUid);
        return;
      }
      if (attempt < 3 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 90 * (attempt + 1)));
        continue;
      }
      return;
    }
  }
}

export async function markRoomMemberOffline(roomCode: string, userUid: string): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode) || !userUid) return;
  const roomRef = doc(db, 'rooms', cleanCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const data = snap.data() as OnlineRoomDoc;
      if (!data.memberUids.includes(userUid)) return;

      const existingOffline = Array.isArray(data.offlineUids) ? data.offlineUids : [];
      const nextOfflineUids = Array.from(new Set([...existingOffline, userUid])).slice(0, 8);
      const patch: Record<string, unknown> = {
        offlineUids: nextOfflineUids,
        updatedAt: serverTimestamp(),
      };
      if (data.playerPings && userUid in data.playerPings) {
        patch[`playerPings.${userUid}`] = deleteField();
      }
      tx.update(roomRef, patch);
    });
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      await sendMatchOfflineFallback(cleanCode, userUid);
    }
  }
}

export async function hostKickOnlinePlayer(roomCode: string, targetId: string): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return;
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const data = snap.data() as OnlineRoomDoc;
      if (data.status !== 'LOBBY' || targetId === data.hostUid) return;

      const nextPlayers = data.lobbyPlayers
        .filter((p) => p.id !== targetId)
        .map((p) => ({
          id: p.id,
          name: sanitizePlayerName(p.name, 'Pirata'),
          isBot: Boolean(p.isBot),
        }));
      const nextMemberUids = data.memberUids.filter((uid) => uid !== targetId);

      const payload: Record<string, unknown> = {
        lobbyPlayers: nextPlayers,
        memberUids: nextMemberUids,
        updatedAt: serverTimestamp(),
      };
      const isHumanTarget =
        data.memberUids.includes(targetId) ||
        data.lobbyPlayers.some((p) => p.id === targetId && !p.isBot);
      const existingKicked = Array.isArray(data.kickedUids) ? data.kickedUids : [];
      if (isHumanTarget && !existingKicked.includes(targetId) && existingKicked.length < 32) {
        payload.kickedUids = [...existingKicked, targetId];
      }
      if (data.playerPings && targetId in data.playerPings) {
        payload[`playerPings.${targetId}`] = deleteField();
      }
      if (data.reactions && targetId in data.reactions) {
        payload[`reactions.${targetId}`] = deleteField();
      }
      if (Array.isArray(data.offlineUids) && data.offlineUids.includes(targetId)) {
        payload.offlineUids = data.offlineUids.filter((uid) => uid !== targetId);
      }
      if (nextPlayers.length <= 5 && data.rules.initialCards === 6) {
        payload.rules = {
          initialLives: data.rules.initialLives,
          initialCards: 8,
          turnTimerSeconds: data.rules.turnTimerSeconds,
          botDifficulty: data.rules.botDifficulty ?? 'intermedio',
          bonusLifeOnBlindWin: Boolean(data.rules.bonusLifeOnBlindWin),
        };
      }
      tx.update(roomRef, payload);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function hostUpdateOnlineRoom(
  roomCode: string,
  patch: {
    rules?: BiscaRules;
    lobbyPlayers?: LobbyPlayer[];
    memberUids?: string[];
    removedPingUids?: string[];
    removedReactionUids?: string[];
    offlineUids?: string[];
    status?: 'LOBBY' | 'PLAYING';
    match?: BiscaMatchState | null;
  }
): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.rules !== undefined) {
    payload.rules = {
      initialLives: patch.rules.initialLives,
      initialCards: patch.rules.initialCards,
      turnTimerSeconds: patch.rules.turnTimerSeconds,
      botDifficulty: patch.rules.botDifficulty ?? 'intermedio',
      bonusLifeOnBlindWin: Boolean(patch.rules.bonusLifeOnBlindWin),
    };
  }
  if (patch.lobbyPlayers !== undefined) {
    payload.lobbyPlayers = patch.lobbyPlayers.map((p) => ({
      id: p.id,
      name: sanitizePlayerName(p.name, 'Pirata'),
      isBot: Boolean(p.isBot),
    }));
  }
  if (patch.memberUids !== undefined) {
    payload.memberUids = patch.memberUids;
  }
  if (patch.removedPingUids) {
    for (const uid of patch.removedPingUids) {
      payload[`playerPings.${uid}`] = deleteField();
    }
  }
  if (patch.removedReactionUids) {
    for (const uid of patch.removedReactionUids) {
      payload[`reactions.${uid}`] = deleteField();
    }
  }
  if (patch.offlineUids !== undefined) {
    payload.offlineUids = patch.offlineUids;
  } else if (patch.status === 'LOBBY' || patch.status === 'PLAYING') {
    payload.offlineUids = [];
  }
  if (patch.status !== undefined) {
    payload.status = patch.status;
  }
  if (patch.match !== undefined) {
    payload.match = patch.match ? sanitizeMatchForFirestore(patch.match) : null;
  }

  try {
    await updateDoc(roomRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function isTransientFirestoreError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (
    code === 'aborted' ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'resource-exhausted' ||
    code === 'failed-precondition' ||
    code === 'cancelled'
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return (
    message.includes('failed_precondition') ||
    message.includes('failed-precondition') ||
    message.includes('stored version') ||
    message.includes('aborted')
  );
}

function mergeAwardEventsWithPing(
  existingAwards: NonNullable<BiscaMatchState['awardEvents']>,
  actorId: string
): NonNullable<BiscaMatchState['awardEvents']> {
  const realAwards = existingAwards.filter(
    (ev) => ev.kind !== 'emote' && ev.kind !== 'ping' && ev.kind !== 'offline'
  );
  const emotes = existingAwards
    .filter((ev) => ev.kind === 'emote')
    .slice(-8);
  const otherOfflines = existingAwards
    .filter((ev) => ev.kind === 'offline' && ev.playerId !== actorId)
    .slice(-7);
  const otherPings = existingAwards
    .filter((ev) => ev.kind === 'ping' && ev.playerId !== actorId)
    .slice(-7);
  const maxSeq = existingAwards.reduce(
    (max, ev) =>
      (ev.kind === 'ping' || ev.kind === 'offline') && ev.roundNumber > max
        ? ev.roundNumber
        : max,
    0
  );
  return boundMatchAwardEventsForFirestore([
    ...realAwards,
    ...emotes,
    ...otherOfflines,
    ...otherPings,
    {
      kind: 'ping' as const,
      playerId: actorId.slice(0, 128),
      roundNumber: Math.max(Date.now(), maxSeq + 1),
    },
  ]);
}

function mergeAwardEventsWithOffline(
  existingAwards: NonNullable<BiscaMatchState['awardEvents']>,
  actorId: string
): NonNullable<BiscaMatchState['awardEvents']> {
  const realAwards = existingAwards.filter(
    (ev) => ev.kind !== 'emote' && ev.kind !== 'ping' && ev.kind !== 'offline'
  );
  const emotes = existingAwards
    .filter((ev) => ev.kind === 'emote')
    .slice(-8);
  const otherPings = existingAwards
    .filter((ev) => ev.kind === 'ping' && ev.playerId !== actorId)
    .slice(-7);
  const otherOfflines = existingAwards
    .filter((ev) => ev.kind === 'offline' && ev.playerId !== actorId)
    .slice(-7);
  const maxSeq = existingAwards.reduce(
    (max, ev) =>
      (ev.kind === 'ping' || ev.kind === 'offline') && ev.roundNumber > max
        ? ev.roundNumber
        : max,
    0
  );
  return boundMatchAwardEventsForFirestore([
    ...realAwards,
    ...emotes,
    ...otherPings,
    ...otherOfflines,
    {
      kind: 'offline' as const,
      playerId: actorId.slice(0, 128),
      roundNumber: Math.max(Date.now(), maxSeq + 1),
    },
  ]);
}

async function sendMatchOfflineFallback(
  roomCode: string,
  actorId: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode) || !actorId) return false;
  const roomRef = doc(db, 'rooms', cleanCode);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let wrote = false;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const data = snap.data() as OnlineRoomDoc;
        if (data.status !== 'PLAYING' || !data.match || data.match.phase === 'GAME_OVER') {
          return;
        }
        const hydratedMatch = hydrateMatchFromFirestore(data.match);
        const nextAwards = mergeAwardEventsWithOffline(
          hydratedMatch.awardEvents ?? [],
          actorId
        );
        tx.update(roomRef, {
          match: sanitizeMatchForFirestore({
            ...hydratedMatch,
            awardEvents: nextAwards,
          }),
          updatedAt: serverTimestamp(),
        });
        wrote = true;
      });
      return wrote;
    } catch (error) {
      if (attempt < 2 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 90 * (attempt + 1)));
        continue;
      }
      return false;
    }
  }
  return false;
}

const lastTransitionPingAt = new Map<string, number>();
const TRANSITION_PING_THROTTLE_MS = 15_000;
const roomTransitionChains = new Map<string, Promise<unknown>>();

function enqueueRoomTransition<T>(roomCode: string, task: () => Promise<T>): Promise<T> {
  const prev = roomTransitionChains.get(roomCode) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next.then(
    () => {
      if (roomTransitionChains.get(roomCode) === cleanup) {
        roomTransitionChains.delete(roomCode);
      }
    },
    () => {
      if (roomTransitionChains.get(roomCode) === cleanup) {
        roomTransitionChains.delete(roomCode);
      }
    }
  );
  roomTransitionChains.set(roomCode, cleanup);
  return next;
}

export async function submitOnlineMatchTransition(
  roomCode: string,
  updater: (currentMatch: BiscaMatchState) => BiscaMatchState | null,
  actorUid?: string
): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  return enqueueRoomTransition(cleanCode, async () => {
    const maxAttempts = 14;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        let committedAsHost: boolean | null = null;
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(roomRef);
          if (!snap.exists()) return;
          const data = snap.data() as OnlineRoomDoc;
          if (data.status !== 'PLAYING' || !data.match) return;

          const nextMatch = updater(hydrateMatchFromFirestore(data.match));
          if (!nextMatch) return;

          const stampedMatch =
            actorUid && nextMatch.phase !== 'GAME_OVER'
              ? {
                  ...nextMatch,
                  awardEvents: mergeAwardEventsWithPing(
                    nextMatch.awardEvents ?? [],
                    actorUid
                  ),
                }
              : nextMatch;

          committedAsHost = Boolean(actorUid && actorUid === data.hostUid);
          tx.update(roomRef, {
            match: sanitizeMatchForFirestore(stampedMatch),
            updatedAt: serverTimestamp(),
          });
        });
        if (committedAsHost !== null && actorUid) {
          const pingKey = `${cleanCode}:${actorUid}`;
          const now = Date.now();
          const shouldSkipNonHostBlocked = !committedAsHost && blockedPingRooms.has(cleanCode);
          const lastPing = lastTransitionPingAt.get(pingKey) ?? 0;
          if (!shouldSkipNonHostBlocked && now - lastPing >= TRANSITION_PING_THROTTLE_MS) {
            lastTransitionPingAt.set(pingKey, now);
            void pingRoomPresence(cleanCode, actorUid, committedAsHost);
          }
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts - 1 && isTransientFirestoreError(error)) {
          const jitterDelay = Math.round(
            Math.min(320, (45 + Math.random() * 60) * (attempt + 1))
          );
          await new Promise((resolve) => setTimeout(resolve, jitterDelay));
          continue;
        }
        break;
      }
    }

    if (lastError) {
      handleFirestoreError(lastError, OperationType.UPDATE, path);
    }
  });
}

export type PingPresenceResult = 'ok' | 'host-only' | 'permission-denied' | 'error';

const blockedPingRooms = new Set<string>();

export async function pingRoomPresence(
  roomCode: string,
  userUid: string,
  isHost: boolean,
  clearOfflineUid: boolean = false
): Promise<PingPresenceResult> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return 'error';
  const roomRef = doc(db, 'rooms', cleanCode);

  if (!clearOfflineUid && blockedPingRooms.has(cleanCode)) {
    if (isHost) {
      try {
        await updateDoc(roomRef, {
          hostPingAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return 'host-only';
      } catch {
        return 'error';
      }
    }
    return 'permission-denied';
  }

  const basePingPayload: Record<string, unknown> = {
    [`playerPings.${userUid}`]: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (clearOfflineUid) {
    try {
      await updateDoc(roomRef, {
        ...basePingPayload,
        offlineUids: arrayRemove(userUid),
      });
      blockedPingRooms.delete(cleanCode);
      if (isHost) {
        try {
          await updateDoc(roomRef, {
            hostPingAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Ignore secondary host ping errors
        }
      }
      return 'ok';
    } catch (error) {
      if (!isPermissionDeniedError(error)) {
        return 'error';
      }
      // If offlineUids arrayRemove was rejected (e.g., field absent or PLAYING rules),
      // fall through and try the standard ping payload before marking the room blocked.
    }
  }

  try {
    await updateDoc(roomRef, basePingPayload);
    blockedPingRooms.delete(cleanCode);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      blockedPingRooms.add(cleanCode);
      if (isHost) {
        try {
          await updateDoc(roomRef, {
            hostPingAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return 'host-only';
        } catch {
          // Host ping fallback also denied; treat as permission-denied
        }
      }
      return 'permission-denied';
    }
    return 'error';
  }

  if (isHost) {
    try {
      await updateDoc(roomRef, {
        hostPingAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Host may have just stepped down or left; member ping already succeeded
    }
  }

  return 'ok';
}

export async function sendMatchPingFallback(
  roomCode: string,
  actorId: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const roomRef = doc(db, 'rooms', cleanCode);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let wrote = false;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const data = snap.data() as OnlineRoomDoc;
        if (data.status !== 'PLAYING' || !data.match || data.match.phase === 'GAME_OVER') {
          return;
        }
        const hydratedMatch = hydrateMatchFromFirestore(data.match);
        const nextAwards = mergeAwardEventsWithPing(
          hydratedMatch.awardEvents ?? [],
          actorId
        );
        tx.update(roomRef, {
          match: sanitizeMatchForFirestore({
            ...hydratedMatch,
            awardEvents: nextAwards,
          }),
          updatedAt: serverTimestamp(),
        });
        wrote = true;
      });
      return wrote;
    } catch (error) {
      if (attempt < 2 && isTransientFirestoreError(error)) {
        const jitterDelay = Math.round((90 + Math.random() * 80) * (attempt + 1));
        await new Promise((resolve) => setTimeout(resolve, jitterDelay));
        continue;
      }
      return false;
    }
  }
  return false;
}

export async function checkOnlineRoomMembership(
  roomCode: string,
  userUid: string
): Promise<'member' | 'kicked' | 'missing' | 'error'> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return 'missing';
  try {
    const snap = await getDocFromServer(doc(db, 'rooms', cleanCode));
    if (!snap.exists()) return 'missing';
    const room = snap.data() as OnlineRoomDoc;
    return isUserStillRoomMember(room, userUid) ? 'member' : 'kicked';
  } catch {
    return 'error';
  }
}

export type QuickRejoinCheckResult =
  | { status: 'eligible'; info: Extract<QuickRejoinEligibility, { eligible: true }> }
  | { status: 'ineligible'; reason: Extract<QuickRejoinEligibility, { eligible: false }>['reason'] }
  | { status: 'error' };

export async function checkQuickRejoinStatus(
  roomCode: string,
  userUid: string
): Promise<QuickRejoinCheckResult> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode) || !userUid) {
    return { status: 'ineligible', reason: 'missing' };
  }
  try {
    const snap = await getDocFromServer(doc(db, 'rooms', cleanCode));
    if (!snap.exists()) {
      return { status: 'ineligible', reason: 'missing' };
    }
    const room = snap.data() as OnlineRoomDoc;
    const verdict = evaluateQuickRejoinEligibility(room, userUid);
    if (!verdict.eligible) {
      return { status: 'ineligible', reason: verdict.reason };
    }
    return { status: 'eligible', info: verdict };
  } catch {
    return { status: 'error' };
  }
}

const blockedReactionRooms = new Set<string>();
const blockedBotReactionRooms = new Set<string>();

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'permission-denied') return true;
  return error instanceof Error && error.message.toLowerCase().includes('permission');
}

async function sendMatchEmoteFallback(
  roomCode: string,
  actorId: string,
  emoji: string,
  text: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;
  const roomRef = doc(db, 'rooms', cleanCode);
  const cleanEmoji = emoji.slice(0, 8);
  const cleanText = text.slice(0, 40);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let wrote = false;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const data = snap.data() as OnlineRoomDoc;
        if (data.status !== 'PLAYING' || !data.match || data.match.phase === 'GAME_OVER') {
          return;
        }
        const hydratedMatch = hydrateMatchFromFirestore(data.match);
        const existingAwards = hydratedMatch.awardEvents ?? [];
        const realAwards = existingAwards.filter(
          (ev) => ev.kind !== 'emote' && ev.kind !== 'ping' && ev.kind !== 'offline'
        );
        const offlines = existingAwards
          .filter((ev) => ev.kind === 'offline')
          .slice(-8);
        const pings = existingAwards
          .filter((ev) => ev.kind === 'ping')
          .slice(-8);
        const otherEmotes = existingAwards
          .filter((ev) => ev.kind === 'emote' && ev.playerId !== actorId)
          .slice(-7);
        const maxEmoteSeq = existingAwards.reduce(
          (max, ev) => (ev.kind === 'emote' && ev.roundNumber > max ? ev.roundNumber : max),
          0
        );
        const nextAwards = boundMatchAwardEventsForFirestore([
          ...realAwards,
          ...offlines,
          ...pings,
          ...otherEmotes,
          {
            kind: 'emote' as const,
            playerId: actorId.slice(0, 128),
            roundNumber: Math.max(Date.now(), maxEmoteSeq + 1),
            emoji: cleanEmoji,
            text: cleanText,
          },
        ]);

        tx.update(roomRef, {
          match: sanitizeMatchForFirestore({
            ...hydratedMatch,
            awardEvents: nextAwards,
          }),
          updatedAt: serverTimestamp(),
        });
        wrote = true;
      });
      return wrote;
    } catch (error) {
      if (attempt < 2 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
        continue;
      }
      return false;
    }
  }
  return false;
}

export async function sendRoomReaction(
  roomCode: string,
  userUid: string,
  emoji: string,
  text: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;

  if (blockedReactionRooms.has(cleanCode)) {
    return sendMatchEmoteFallback(cleanCode, userUid, emoji, text);
  }

  const roomRef = doc(db, 'rooms', cleanCode);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await updateDoc(roomRef, {
        [`reactions.${userUid}`]: {
          emoji: emoji.slice(0, 8),
          text: text.slice(0, 40),
          sentAt: serverTimestamp(),
        },
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        blockedReactionRooms.add(cleanCode);
        return sendMatchEmoteFallback(cleanCode, userUid, emoji, text);
      }
      if (attempt < 2 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
        continue;
      }
      return false;
    }
  }
  return false;
}

export async function sendRoomBotReaction(
  roomCode: string,
  botId: string,
  emoji: string,
  text: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;

  if (blockedBotReactionRooms.has(cleanCode)) {
    return sendMatchEmoteFallback(cleanCode, botId, emoji, text);
  }

  const roomRef = doc(db, 'rooms', cleanCode);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await updateDoc(roomRef, {
        botReaction: {
          botId: botId.slice(0, 64),
          emoji: emoji.slice(0, 8),
          text: text.slice(0, 40),
          sentAt: serverTimestamp(),
        },
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        blockedBotReactionRooms.add(cleanCode);
        return sendMatchEmoteFallback(cleanCode, botId, emoji, text);
      }
      if (attempt < 1 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        continue;
      }
      return false;
    }
  }
  return false;
}

export async function claimHostTakeover(
  roomCode: string,
  candidateUid: string,
  candidateName: string,
  serverClockOffsetMs: number = 0
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;
  const roomRef = doc(db, 'rooms', cleanCode);

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return false;
      const data = snap.data() as OnlineRoomDoc;
      if (data.hostUid === candidateUid || !data.memberUids.includes(candidateUid)) {
        return false;
      }

      const lastPingMs = firestoreTimestampToMillis(data.hostPingAt);
      const serverNowMs = Date.now() + serverClockOffsetMs;
      const baseFailoverMs = getHostFailoverTimeoutMs(data.status);
      const minElapsedMs = data.status === 'LOBBY' ? baseFailoverMs - 800 : baseFailoverMs - 5_000;
      if (lastPingMs !== null && serverNowMs - lastPingMs < minElapsedMs) {
        return false;
      }

      const seatName =
        data.lobbyPlayers.find((p) => p.id === candidateUid)?.name ??
        sanitizePlayerName(candidateName, 'Capitano');

      const takeoverPatch: Record<string, unknown> = {
        hostUid: candidateUid,
        hostName: seatName,
        hostPingAt: serverTimestamp(),
        [`playerPings.${candidateUid}`]: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (Array.isArray(data.offlineUids) && data.offlineUids.includes(candidateUid)) {
        takeoverPatch.offlineUids = data.offlineUids.filter((uid) => uid !== candidateUid);
      }
      tx.update(roomRef, takeoverPatch);
      return true;
    });
  } catch {
    return false;
  }
}

export interface OnlineRoomSnapshotMeta {
  hasPendingWrites: boolean;
  fromCache: boolean;
}

export function subscribeToOnlineRoom(
  roomCode: string,
  onRoom: (room: OnlineRoomDoc, meta: OnlineRoomSnapshotMeta) => void,
  onMissing: () => void,
  onError?: (error: unknown) => void
): Unsubscribe {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);
  let disposed = false;

  const unsub = onSnapshot(
    roomRef,
    (snap) => {
      if (disposed) return;
      if (!snap.exists()) {
        if (snap.metadata.fromCache) {
          void getDocFromServer(roomRef)
            .then((serverSnap) => {
              if (disposed) return;
              if (!serverSnap.exists()) {
                onMissing();
              } else {
                onRoom(
                  hydrateOnlineRoomDoc(
                    serverSnap.data({ serverTimestamps: 'estimate' }) as OnlineRoomDoc
                  ),
                  { hasPendingWrites: false, fromCache: false }
                );
              }
            })
            .catch((err) => {
              if (disposed) return;
              if (onError) {
                onError(err);
              }
            });
          return;
        }
        onMissing();
        return;
      }
      onRoom(
        hydrateOnlineRoomDoc(
          snap.data({ serverTimestamps: 'estimate' }) as OnlineRoomDoc
        ),
        {
          hasPendingWrites: snap.metadata.hasPendingWrites,
          fromCache: snap.metadata.fromCache,
        }
      );
    },
    (error) => {
      if (disposed) return;
      if (onError) {
        onError(error);
        return;
      }
      handleFirestoreError(error, OperationType.GET, path);
    }
  );

  return () => {
    disposed = true;
    unsub();
  };
}
