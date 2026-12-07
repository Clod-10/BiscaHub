import {
  onDisconnect,
  onValue,
  ref,
  remove,
  serverTimestamp as rtdbServerTimestamp,
  set,
  type Unsubscribe,
} from 'firebase/database';
import { rtdb } from '../firebase';
import type { RoomPresenceEntry } from './presence';
import type { RoomChatMetaSnapshot } from '../utils/liveChat';

export type RtdbPingResult = 'ok' | 'unavailable' | 'fallback' | 'error';

const activeRtdbRooms = new Set<string>();
const blockedRtdbRooms = new Set<string>();

function normalizeCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

function isValidCode(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

function isRtdbPermissionOrConfigError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code ?? '').toLowerCase();
  if (code.includes('permission') || code === 'unavailable') {
    return true;
  }
  const msg =
    error instanceof Error
      ? error.message.toLowerCase()
      : String((error as { message?: unknown }).message ?? '').toLowerCase();
  return (
    msg.includes('permission_denied') ||
    msg.includes('permission denied') ||
    msg.includes('has been deactivated') ||
    msg.includes('database is not configured')
  );
}

export function isRtdbConfigured(): boolean {
  return Boolean(rtdb);
}

export function markRtdbRoomActive(roomCode: string): void {
  const cleanCode = normalizeCode(roomCode);
  if (!cleanCode || blockedRtdbRooms.has(cleanCode)) return;
  activeRtdbRooms.add(cleanCode);
}

export function isRtdbRoomActive(roomCode: string): boolean {
  if (!rtdb) return false;
  const cleanCode = normalizeCode(roomCode);
  if (!cleanCode) return false;
  return activeRtdbRooms.has(cleanCode) && !blockedRtdbRooms.has(cleanCode);
}

export function markRtdbRoomBlocked(roomCode: string): void {
  const cleanCode = normalizeCode(roomCode);
  if (!cleanCode) return;
  activeRtdbRooms.delete(cleanCode);
  blockedRtdbRooms.add(cleanCode);
}

export function isRtdbRoomBlocked(roomCode: string): boolean {
  const cleanCode = normalizeCode(roomCode);
  return cleanCode ? blockedRtdbRooms.has(cleanCode) : false;
}

export function clearRtdbRoomState(roomCode: string): void {
  const cleanCode = normalizeCode(roomCode);
  if (!cleanCode) return;
  activeRtdbRooms.delete(cleanCode);
  blockedRtdbRooms.delete(cleanCode);
}

export function subscribeToRtdbRoomPresence(params: {
  roomCode: string;
  uid: string;
  onPresence: (docs: Record<string, RoomPresenceEntry>) => void;
  onServerOffsetMs?: (offsetMs: number) => void;
  onFallbackRequired?: () => void;
}): Unsubscribe {
  const { roomCode, uid, onPresence, onServerOffsetMs, onFallbackRequired } = params;
  const cleanCode = normalizeCode(roomCode);
  const database = rtdb;

  if (!database || !isValidCode(cleanCode) || !uid || blockedRtdbRooms.has(cleanCode)) {
    onFallbackRequired?.();
    return () => {};
  }

  let disposed = false;
  let fallbackTriggered = false;
  let hasVerifiedConnection = false;
  try {
    const myPresenceRef = ref(database, `rooms/${cleanCode}/presence/${uid}`);
    const roomPresenceRef = ref(database, `rooms/${cleanCode}/presence`);
    const connectedRef = ref(database, '.info/connected');
    const offsetRef = ref(database, '.info/serverTimeOffset');

    const triggerFallback = () => {
      if (disposed || fallbackTriggered) return;
      fallbackTriggered = true;
      markRtdbRoomBlocked(cleanCode);
      onFallbackRequired?.();
    };

    // If RTDB WebSocket / long-polling cannot connect within 8s (e.g. corporate firewall or unprovisioned DB),
    // seamlessly fall back to Firestore presence so players never get stuck.
    const startupTimer = setTimeout(() => {
      if (!disposed && !hasVerifiedConnection) {
        triggerFallback();
      }
    }, 8_000);

    const markConnectedOk = () => {
      if (disposed || fallbackTriggered) return;
      hasVerifiedConnection = true;
      clearTimeout(startupTimer);
      markRtdbRoomActive(cleanCode);
    };

    const unsubOffset = onValue(
      offsetRef,
      (snap) => {
        if (disposed) return;
        const offset = snap.val();
        if (typeof offset === 'number' && Number.isFinite(offset)) {
          onServerOffsetMs?.(offset);
        }
      },
      () => {
        // Ignore offset read failure
      }
    );

    const unsubConnected = onValue(
      connectedRef,
      (snap) => {
        if (disposed || fallbackTriggered) return;
        if (snap.val() !== true) return;

        const offlinePayload = {
          uid,
          online: false,
          offline: true,
          lastPingAt: rtdbServerTimestamp(),
        };
        const onlinePayload = {
          uid,
          online: true,
          offline: false,
          lastPingAt: rtdbServerTimestamp(),
        };

        void onDisconnect(myPresenceRef)
          .set(offlinePayload)
          .then(() => {
            if (disposed || fallbackTriggered) return;
            return set(myPresenceRef, onlinePayload);
          })
          .then(() => {
            markConnectedOk();
          })
          .catch((err) => {
            if (isRtdbPermissionOrConfigError(err)) {
              triggerFallback();
            }
          });
      },
      () => {
        // Ignore transient .info/connected errors
      }
    );

    const unsubPresence = onValue(
      roomPresenceRef,
      (snap) => {
        if (disposed || fallbackTriggered) return;
        markConnectedOk();
        const raw = snap.val() as Record<string, Record<string, unknown>> | null;
        const docsMap: Record<string, RoomPresenceEntry> = {};
        if (raw && typeof raw === 'object') {
          for (const [entryUid, val] of Object.entries(raw)) {
            if (!val || typeof val !== 'object') continue;
            const resolvedUid = typeof val.uid === 'string' && val.uid ? val.uid : entryUid;
            docsMap[resolvedUid] = {
              uid: resolvedUid,
              online: Boolean(val.online),
              offline: Boolean(val.offline),
              lastPingAt: val.lastPingAt,
            };
          }
        }
        onPresence(docsMap);
      },
      (err) => {
        if (disposed) return;
        if (isRtdbPermissionOrConfigError(err)) {
          triggerFallback();
        }
      }
    );

    return () => {
      disposed = true;
      clearTimeout(startupTimer);
      unsubOffset();
      unsubConnected();
      unsubPresence();
    };
  } catch {
    markRtdbRoomBlocked(cleanCode);
    onFallbackRequired?.();
    return () => {};
  }
}

export async function pingRtdbRoomPresence(
  roomCode: string,
  uid: string
): Promise<RtdbPingResult> {
  const database = rtdb;
  const cleanCode = normalizeCode(roomCode);
  if (!database || !isValidCode(cleanCode) || !uid) {
    return 'unavailable';
  }
  if (blockedRtdbRooms.has(cleanCode)) {
    return 'fallback';
  }

  try {
    await set(ref(database, `rooms/${cleanCode}/presence/${uid}`), {
      uid,
      online: true,
      offline: false,
      lastPingAt: rtdbServerTimestamp(),
    });
    markRtdbRoomActive(cleanCode);
    return 'ok';
  } catch (err) {
    if (isRtdbPermissionOrConfigError(err)) {
      markRtdbRoomBlocked(cleanCode);
      return 'fallback';
    }
    return 'error';
  }
}

export async function markRtdbMemberOffline(
  roomCode: string,
  uid: string
): Promise<void> {
  const database = rtdb;
  const cleanCode = normalizeCode(roomCode);
  if (!database || !isValidCode(cleanCode) || !uid || blockedRtdbRooms.has(cleanCode)) {
    return;
  }
  try {
    await set(ref(database, `rooms/${cleanCode}/presence/${uid}`), {
      uid,
      online: false,
      offline: true,
      lastPingAt: rtdbServerTimestamp(),
    });
  } catch {
    // Best-effort offline signal
  }
}

export async function removeRtdbPresence(
  roomCode: string,
  uid: string
): Promise<void> {
  const database = rtdb;
  const cleanCode = normalizeCode(roomCode);
  if (!database || !isValidCode(cleanCode) || !uid) {
    return;
  }
  const myPresenceRef = ref(database, `rooms/${cleanCode}/presence/${uid}`);
  await onDisconnect(myPresenceRef)
    .cancel()
    .catch(() => {});
  await remove(myPresenceRef).catch(() => {});
}

export async function publishRtdbChatMeta(
  roomCode: string,
  senderUid: string
): Promise<void> {
  const database = rtdb;
  const cleanCode = normalizeCode(roomCode);
  if (!database || !isValidCode(cleanCode) || !senderUid || blockedRtdbRooms.has(cleanCode)) {
    return;
  }
  try {
    await set(ref(database, `rooms/${cleanCode}/chatMeta`), {
      senderUid,
      lastSentAt: rtdbServerTimestamp(),
    });
  } catch {
    // Best-effort unread indicator metadata
  }
}

export function subscribeToRtdbChatMeta(
  roomCode: string,
  onMeta: (meta: RoomChatMetaSnapshot | null) => void
): Unsubscribe {
  const database = rtdb;
  const cleanCode = normalizeCode(roomCode);
  if (!database || !isValidCode(cleanCode) || blockedRtdbRooms.has(cleanCode)) {
    return () => {};
  }

  try {
    return onValue(
      ref(database, `rooms/${cleanCode}/chatMeta`),
      (snap) => {
        const raw = snap.val() as { senderUid?: unknown; lastSentAt?: unknown } | null;
        if (
          raw &&
          typeof raw.senderUid === 'string' &&
          typeof raw.lastSentAt === 'number' &&
          Number.isFinite(raw.lastSentAt)
        ) {
          onMeta({
            senderUid: raw.senderUid,
            lastSentAt: raw.lastSentAt,
          });
        } else {
          onMeta(null);
        }
      },
      () => {
        // Ignore RTDB chatMeta permission/connection errors cleanly
      }
    );
  } catch {
    return () => {};
  }
}
