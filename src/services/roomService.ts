import {
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type { BiscaMatchState, BiscaRules } from '../game/biscaEngine';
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
  reactions?: Record<string, RoomReaction>;
  botReaction?: RoomBotReaction;
  createdAt?: unknown;
  updatedAt?: unknown;
}

import {
  collectIncomingReactions,
  estimateServerClockOffsetMs,
  firestoreTimestampToMillis,
  getTimeoutDispatchDelayMs,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isPlayerPingRecent,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  resolveOnlinePlayerStatus,
} from './presence';

export {
  collectIncomingReactions,
  estimateServerClockOffsetMs,
  firestoreTimestampToMillis,
  getTimeoutDispatchDelayMs,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isPlayerPingRecent,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  resolveOnlinePlayerStatus,
};

export type RoomActionErrorCode =
  | 'INVALID_CODE'
  | 'NOT_FOUND'
  | 'ALREADY_STARTED'
  | 'ROOM_FULL'
  | 'DUPLICATE_NAME';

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

// Firestore forbids `undefined` values inside maps/arrays
export function sanitizeMatchForFirestore(match: BiscaMatchState): BiscaMatchState {
  return {
    rules: {
      initialLives: match.rules.initialLives,
      initialCards: match.rules.initialCards,
      turnTimerSeconds: match.rules.turnTimerSeconds,
      botDifficulty: match.rules.botDifficulty ?? 'intermedio',
    },
    players: match.players.map((p) => ({
      id: p.id,
      name: sanitizePlayerName(p.name, 'Pirata'),
      isBot: Boolean(p.isBot),
      lives: p.lives,
      eliminated: Boolean(p.eliminated),
      hand: p.hand.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
      declaration: p.declaration ?? null,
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
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    leggeIvanUsed: Boolean(match.leggeIvanUsed),
    history: match.history.map((h) => ({
      roundNumber: h.roundNumber,
      cardsCount: h.cardsCount,
      isBlind: Boolean(h.isBlind),
      leggeIvanTriggered: Boolean(h.leggeIvanTriggered),
      results: h.results.map((r) => ({
        playerId: r.playerId,
        name: sanitizePlayerName(r.name, 'Pirata'),
        declared: r.declared,
        won: r.won,
        livesDelta: r.livesDelta,
        livesAfter: r.livesAfter,
        eliminatedNow: Boolean(r.eliminatedNow),
        revivedByLeggeIvan: Boolean(r.revivedByLeggeIvan),
      })),
    })),
    winnerIds: [...match.winnerIds],
    awardEvents: (match.awardEvents ?? []).map((ev) => ({
      kind: ev.kind,
      playerId: ev.playerId,
      roundNumber: ev.roundNumber,
    })),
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
        },
        match: null,
        hostPingAt: serverTimestamp(),
        playerPings: { [hostUid]: serverTimestamp() },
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
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        throw new RoomActionError(
          'NOT_FOUND',
          `Nessuna stanza trovata con codice ${roomCode}. Controlla il codice o chiedi all’host di crearla.`
        );
      }

      const data = snap.data() as OnlineRoomDoc;
      if (hasDuplicatePlayerName(data.lobbyPlayers, cleanName, userUid)) {
        throw new RoomActionError(
          'DUPLICATE_NAME',
          `Nella stanza ${roomCode} c’è già un giocatore o bot con il nome "${cleanName}". Scegli un altro nome!`
        );
      }

      if (data.memberUids.includes(userUid)) {
        tx.update(roomRef, {
          [`playerPings.${userUid}`]: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return data;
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
        ...data,
        memberUids: nextMemberUids,
        lobbyPlayers: nextLobbyPlayers,
      };
    });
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
      if (data.hostUid === userUid || data.status !== 'LOBBY') return;
      if (!data.memberUids.includes(userUid)) return;

      const patch: Record<string, unknown> = {
        memberUids: data.memberUids.filter((uid) => uid !== userUid),
        lobbyPlayers: data.lobbyPlayers.filter((p) => p.id !== userUid),
        updatedAt: serverTimestamp(),
      };
      if (data.playerPings && userUid in data.playerPings) {
        patch[`playerPings.${userUid}`] = deleteField();
      }
      if (data.reactions && userUid in data.reactions) {
        patch[`reactions.${userUid}`] = deleteField();
      }
      tx.update(roomRef, patch);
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
    status?: 'LOBBY' | 'PLAYING';
    match?: BiscaMatchState | null;
  }
): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  const payload: Record<string, unknown> = {
    hostPingAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (patch.rules !== undefined) {
    payload.rules = {
      initialLives: patch.rules.initialLives,
      initialCards: patch.rules.initialCards,
      turnTimerSeconds: patch.rules.turnTimerSeconds,
      botDifficulty: patch.rules.botDifficulty ?? 'intermedio',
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

function isTransientFirestoreError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return (
    code === 'aborted' ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'resource-exhausted'
  );
}

export async function submitOnlineMatchTransition(
  roomCode: string,
  updater: (currentMatch: BiscaMatchState) => BiscaMatchState | null,
  actorUid?: string
): Promise<void> {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  const maxAttempts = 3;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      let committedAsHost: boolean | null = null;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const data = snap.data() as OnlineRoomDoc;
        if (data.status !== 'PLAYING' || !data.match) return;

        const nextMatch = updater(data.match);
        if (!nextMatch) return;

        const payload: Record<string, unknown> = {
          match: sanitizeMatchForFirestore(nextMatch),
          updatedAt: serverTimestamp(),
        };
        const isActorHost = Boolean(actorUid && actorUid === data.hostUid);
        if (isActorHost) {
          payload.hostPingAt = serverTimestamp();
        }
        committedAsHost = isActorHost;

        tx.update(roomRef, payload);
      });
      if (committedAsHost !== null && actorUid) {
        void pingRoomPresence(cleanCode, actorUid, committedAsHost);
      }
      return;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts - 1 && isTransientFirestoreError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
        continue;
      }
      break;
    }
  }

  if (lastError) {
    handleFirestoreError(lastError, OperationType.UPDATE, path);
  }
}

export type PingPresenceResult = 'ok' | 'permission-denied' | 'error';

export async function pingRoomPresence(
  roomCode: string,
  userUid: string,
  isHost: boolean
): Promise<PingPresenceResult> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return 'error';
  const roomRef = doc(db, 'rooms', cleanCode);

  const payload: Record<string, unknown> = {
    [`playerPings.${userUid}`]: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (isHost) {
    payload.hostPingAt = serverTimestamp();
  }

  try {
    await updateDoc(roomRef, payload);
    return 'ok';
  } catch (error) {
    const code =
      error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    const isPermDenied =
      code === 'permission-denied' ||
      (error instanceof Error && error.message.toLowerCase().includes('permission'));
    if (isPermDenied) {
      if (isHost) {
        try {
          await updateDoc(roomRef, {
            hostPingAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Ignore fallback errors
        }
      }
      return 'permission-denied';
    }
    return 'error';
  }
}

export async function sendRoomReaction(
  roomCode: string,
  userUid: string,
  emoji: string,
  text: string
): Promise<boolean> {
  const cleanCode = sanitizeRoomCode(roomCode);
  if (!isValidRoomCode(cleanCode)) return false;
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
      if (lastPingMs !== null && serverNowMs - lastPingMs < HOST_FAILOVER_TIMEOUT_MS - 5_000) {
        return false;
      }

      const seatName =
        data.lobbyPlayers.find((p) => p.id === candidateUid)?.name ??
        sanitizePlayerName(candidateName, 'Capitano');

      tx.update(roomRef, {
        hostUid: candidateUid,
        hostName: seatName,
        hostPingAt: serverTimestamp(),
        [`playerPings.${candidateUid}`]: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    });
  } catch {
    return false;
  }
}

export function subscribeToOnlineRoom(
  roomCode: string,
  onRoom: (room: OnlineRoomDoc) => void,
  onMissing: () => void,
  onError?: (error: unknown) => void
): Unsubscribe {
  const cleanCode = sanitizeRoomCode(roomCode);
  const path = `rooms/${cleanCode}`;
  const roomRef = doc(db, 'rooms', cleanCode);

  return onSnapshot(
    roomRef,
    (snap) => {
      if (!snap.exists()) {
        onMissing();
        return;
      }
      onRoom(snap.data() as OnlineRoomDoc);
    },
    (error) => {
      if (onError) {
        onError(error);
        return;
      }
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}
