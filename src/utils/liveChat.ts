export const LIVE_CHAT_MAX_LENGTH = 200;
export const LIVE_CHAT_MAX_MESSAGES = 200;
export const LIVE_CHAT_COOLDOWN_MS = 2_500;

export const LIVE_CHAT_QUICK_EMOJIS = ['🏴‍☠️', '😂', '🍻', '🦜', '🔥', '💀', '👏', '😱'] as const;

export interface RoomChatMetaSnapshot {
  senderUid: string;
  lastSentAt: number;
}

export function shouldShowRoomLiveChat(isOnline: boolean): boolean {
  return Boolean(isOnline);
}

export function sanitizeChatMessageText(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return Array.from(cleaned).slice(0, LIVE_CHAT_MAX_LENGTH).join('');
}

export function getChatMessageCharCount(text: string): number {
  return Array.from(text).length;
}

export function getChatCooldownRemainingMs(
  lastSentAtMs: number | null | undefined,
  nowMs: number = Date.now(),
  cooldownMs: number = LIVE_CHAT_COOLDOWN_MS
): number {
  if (typeof lastSentAtMs !== 'number' || !Number.isFinite(lastSentAtMs) || lastSentAtMs <= 0) {
    return 0;
  }
  return Math.max(0, cooldownMs - Math.max(0, nowMs - lastSentAtMs));
}

export function canSendChatMessage(params: {
  text: string;
  lastSentAtMs: number | null | undefined;
  nowMs?: number;
  isSending?: boolean;
  cooldownMs?: number;
}): boolean {
  if (params.isSending) return false;
  if (!sanitizeChatMessageText(params.text)) return false;
  return (
    getChatCooldownRemainingMs(
      params.lastSentAtMs,
      params.nowMs ?? Date.now(),
      params.cooldownMs ?? LIVE_CHAT_COOLDOWN_MS
    ) === 0
  );
}

export function formatChatTimestamp(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return '';
  }
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      return '';
    }
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

export function trackUnreadChatMeta(params: {
  isOpen: boolean;
  meta: RoomChatMetaSnapshot | null | undefined;
  currentUserId: string | undefined;
  lastSeenAtMs: number;
  prevCount: number;
}): {
  nextCount: number;
  nextLastSeenAtMs: number;
} {
  const { isOpen, meta, currentUserId, lastSeenAtMs, prevCount } = params;
  const metaTs =
    meta && typeof meta.lastSentAt === 'number' && Number.isFinite(meta.lastSentAt)
      ? meta.lastSentAt
      : null;

  if (isOpen) {
    return {
      nextCount: 0,
      nextLastSeenAtMs: metaTs !== null ? Math.max(lastSeenAtMs, metaTs) : lastSeenAtMs,
    };
  }

  if (!meta || metaTs === null || metaTs <= lastSeenAtMs) {
    return {
      nextCount: Math.max(0, prevCount),
      nextLastSeenAtMs: lastSeenAtMs,
    };
  }

  if (currentUserId && meta.senderUid === currentUserId) {
    return {
      nextCount: Math.max(0, prevCount),
      nextLastSeenAtMs: metaTs,
    };
  }

  return {
    nextCount: Math.min(99, Math.max(0, prevCount) + 1),
    nextLastSeenAtMs: metaTs,
  };
}
