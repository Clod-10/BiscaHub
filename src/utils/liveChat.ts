export const LIVE_CHAT_MAX_LENGTH = 200;
export const LIVE_CHAT_MAX_MESSAGES = 200;
export const LIVE_CHAT_COOLDOWN_MS = 2_500;
export const LIVE_CHAT_BURST_MAX_MESSAGES = 3;
export const LIVE_CHAT_BURST_WINDOW_MS = 6_000;
export const LIVE_CHAT_REPLY_PREVIEW_MAX_LENGTH = 90;
export const LIVE_CHAT_TYPING_THROTTLE_MS = 3_000;
export const LIVE_CHAT_TYPING_TTL_MS = 4_200;

export const LIVE_CHAT_QUICK_EMOJIS = ['🏴‍☠️', '😂', '🍻', '🦜', '🔥', '👏', '😱'] as const;
export const LIVE_CHAT_REACTION_EMOJIS = ['❤️', '🏴‍☠️', '😂', '😡', '🤡'] as const;
export type LiveChatReactionEmoji = (typeof LIVE_CHAT_REACTION_EMOJIS)[number];

const VALID_REACTION_SET = new Set<string>(LIVE_CHAT_REACTION_EMOJIS);

export interface RoomChatReactionMeta {
  actorUid: string;
  targetSenderUid: string;
  sentAt: number;
}

export interface RoomChatMetaSnapshot {
  senderUid: string;
  lastSentAt: number;
  mentionedUids?: string[];
  replyToUid?: string;
  lastReaction?: RoomChatReactionMeta;
}

export interface ChatMentionCandidate {
  id: string;
  name: string;
}

export interface ActiveMentionQuery {
  start: number;
  end: number;
  query: string;
}

export interface ChatTextSegment {
  text: string;
  isMention: boolean;
  isSelfMention: boolean;
  mentionedUid?: string;
}

export interface ChatTypingParticipant {
  uid: string;
  name: string;
  expiresAt: number;
}

export function shouldShowRoomLiveChat(isOnline: boolean): boolean {
  return Boolean(isOnline);
}

export function isValidChatReactionEmoji(emoji: unknown): emoji is LiveChatReactionEmoji {
  return typeof emoji === 'string' && VALID_REACTION_SET.has(emoji);
}

export function toggleChatMessageReaction(
  currentReactions: Record<string, string[]> | undefined,
  uid: string,
  emoji: string
): Record<string, string[]> {
  if (!uid || !isValidChatReactionEmoji(emoji)) {
    return currentReactions ? { ...currentReactions } : {};
  }

  const next: Record<string, string[]> = {};
  const hadSameReaction = Boolean(currentReactions?.[emoji]?.includes(uid));

  // Single active reaction per user per message: clicking another swaps, clicking the same removes
  for (const allowedEmoji of LIVE_CHAT_REACTION_EMOJIS) {
    const existing = currentReactions?.[allowedEmoji] ?? [];
    const filtered = existing.filter((id) => id !== uid);
    if (allowedEmoji === emoji && !hadSameReaction) {
      filtered.push(uid);
    }
    if (filtered.length > 0) {
      next[allowedEmoji] = filtered;
    }
  }

  return next;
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

const SINGLE_EMOJI_GRAPHEME_RE =
  /^(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F?)(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined;

function splitGraphemes(text: string): string[] {
  if (cachedGraphemeSegmenter === undefined) {
    cachedGraphemeSegmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;
  }
  if (cachedGraphemeSegmenter) {
    return Array.from(cachedGraphemeSegmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

/**
 * Returns true if and only if the chat message consists of a single Unicode emoji
 * grapheme and zero other characters (no letters, digits, punctuation, or extra emojis).
 */
export function isSingleEmojiChatMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const graphemes = splitGraphemes(trimmed);
  if (graphemes.length !== 1) return false;
  return SINGLE_EMOJI_GRAPHEME_RE.test(graphemes[0]);
}

export function truncateChatReplyPreview(
  raw: string,
  maxLength: number = LIVE_CHAT_REPLY_PREVIEW_MAX_LENGTH
): string {
  const cleaned = sanitizeChatMessageText(raw);
  const chars = Array.from(cleaned);
  if (chars.length <= maxLength) return cleaned;
  return `${chars.slice(0, Math.max(1, maxLength - 1)).join('').trimEnd()}…`;
}

export function getChatMessageCharCount(text: string): number {
  return Array.from(text).length;
}

export function pruneChatSendTimestamps(
  timestamps: readonly number[] | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = LIVE_CHAT_BURST_WINDOW_MS
): number[] {
  if (!Array.isArray(timestamps) || timestamps.length === 0) return [];
  const cutoff = nowMs - windowMs;
  return timestamps
    .filter((ts) => typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff && ts <= nowMs + 60_000)
    .sort((a, b) => a - b);
}

export function recordChatSendTimestamp(
  timestamps: readonly number[] | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = LIVE_CHAT_BURST_WINDOW_MS
): number[] {
  const pruned = pruneChatSendTimestamps(timestamps, nowMs, windowMs);
  return [...pruned, nowMs].slice(-LIVE_CHAT_BURST_MAX_MESSAGES);
}

export function getChatBurstCooldownRemainingMs(
  timestamps: readonly number[] | null | undefined,
  nowMs: number = Date.now(),
  burstLimit: number = LIVE_CHAT_BURST_MAX_MESSAGES,
  windowMs: number = LIVE_CHAT_BURST_WINDOW_MS
): number {
  const active = pruneChatSendTimestamps(timestamps, nowMs, windowMs);
  if (active.length < burstLimit) return 0;
  const oldestBlocking = active[active.length - burstLimit];
  return Math.max(0, oldestBlocking + windowMs - nowMs);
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
  lastSentAtMs?: number | null | undefined;
  recentSentTimestamps?: readonly number[] | null | undefined;
  nowMs?: number;
  isSending?: boolean;
  cooldownMs?: number;
}): boolean {
  if (params.isSending) return false;
  if (!sanitizeChatMessageText(params.text)) return false;
  const nowMs = params.nowMs ?? Date.now();
  if (params.recentSentTimestamps !== undefined) {
    return getChatBurstCooldownRemainingMs(params.recentSentTimestamps, nowMs) === 0;
  }
  return (
    getChatCooldownRemainingMs(
      params.lastSentAtMs,
      nowMs,
      params.cooldownMs ?? LIVE_CHAT_COOLDOWN_MS
    ) === 0
  );
}

export function isChatScrolledNearBottom(params: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  thresholdPx?: number;
}): boolean {
  const threshold = params.thresholdPx ?? 48;
  const distanceFromBottom = params.scrollHeight - (params.scrollTop + params.clientHeight);
  return distanceFromBottom <= threshold;
}

export function resolveFirstUnreadMessageId(
  messages: ReadonlyArray<{ id: string }>,
  prevLastId: string | null,
  currentFirstUnreadId: string | null
): string | null {
  if (messages.length === 0) return null;
  if (currentFirstUnreadId && messages.some((m) => m.id === currentFirstUnreadId)) {
    return currentFirstUnreadId;
  }
  const prevIdx = prevLastId ? messages.findIndex((m) => m.id === prevLastId) : -1;
  if (prevIdx >= 0 && prevIdx + 1 < messages.length) {
    return messages[prevIdx + 1].id;
  }
  return messages[messages.length - 1].id;
}

export function computeScrollTopForMessage(params: {
  currentScrollTop: number;
  listTop: number;
  nodeTop: number;
  scrollHeight: number;
  clientHeight: number;
  topPaddingPx?: number;
}): number {
  const padding = params.topPaddingPx ?? 10;
  const maxScrollTop = Math.max(0, params.scrollHeight - params.clientHeight);
  const desired = params.currentScrollTop + (params.nodeTop - params.listTop) - padding;
  return Math.min(maxScrollTop, Math.max(0, desired));
}

export function formatUnreadDividerLabel(count: number): string {
  const safe = Math.max(1, Math.min(99, Math.floor(count)));
  return safe === 1 ? '1 messaggio non letto' : `${safe} messaggi non letti`;
}

export function findFirstUnreadMessageOnOpen(
  messages: ReadonlyArray<{ id: string; senderUid: string }>,
  currentUserId: string,
  unreadCount: number
): { messageId: string; count: number } | null {
  if (unreadCount <= 0 || messages.length === 0) return null;
  let foundCount = 0;
  let firstMatchId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.senderUid !== currentUserId) {
      foundCount += 1;
      firstMatchId = msg.id;
      if (foundCount >= unreadCount) {
        break;
      }
    }
  }
  if (!firstMatchId || foundCount <= 0) return null;
  return {
    messageId: firstMatchId,
    count: Math.min(99, foundCount),
  };
}

export const LIVE_CHAT_SWIPE_ACTIVATE_PX = 10;
export const LIVE_CHAT_SWIPE_TRIGGER_PX = 48;
export const LIVE_CHAT_SWIPE_MAX_PX = 68;

export type ChatSwipeAxis = 'none' | 'x' | 'y';

export function evaluateChatSwipeMove(params: {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  lockedAxis: ChatSwipeAxis;
}): {
  nextAxis: ChatSwipeAxis;
  offsetX: number;
  shouldTrigger: boolean;
} {
  const dx = params.currentX - params.startX;
  const dy = params.currentY - params.startY;
  let nextAxis: ChatSwipeAxis = params.lockedAxis;

  if (nextAxis === 'y') {
    return { nextAxis: 'y', offsetX: 0, shouldTrigger: false };
  }

  if (nextAxis === 'none') {
    if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
      return { nextAxis: 'y', offsetX: 0, shouldTrigger: false };
    }
    if (dx < -8) {
      return { nextAxis: 'y', offsetX: 0, shouldTrigger: false };
    }
    if (dx >= LIVE_CHAT_SWIPE_ACTIVATE_PX && dx > Math.abs(dy) * 1.25) {
      nextAxis = 'x';
    } else {
      return { nextAxis: 'none', offsetX: 0, shouldTrigger: false };
    }
  }

  const raw = Math.max(0, dx);
  const damped =
    raw <= LIVE_CHAT_SWIPE_TRIGGER_PX
      ? raw
      : Math.min(
          LIVE_CHAT_SWIPE_MAX_PX,
          LIVE_CHAT_SWIPE_TRIGGER_PX + (raw - LIVE_CHAT_SWIPE_TRIGGER_PX) * 0.35
        );
  const offsetX = Math.round(damped);
  return {
    nextAxis: 'x',
    offsetX,
    shouldTrigger: offsetX >= LIVE_CHAT_SWIPE_TRIGGER_PX,
  };
}

export function findActiveMentionQuery(
  text: string,
  caretPos: number
): ActiveMentionQuery | null {
  if (!text || caretPos <= 0) return null;
  const safeCaret = Math.min(Math.max(0, caretPos), text.length);
  const beforeCaret = text.slice(0, safeCaret);
  const atIndex = beforeCaret.lastIndexOf('@');
  if (atIndex < 0) return null;
  if (atIndex > 0 && !/\s/.test(beforeCaret[atIndex - 1])) {
    return null;
  }
  const query = beforeCaret.slice(atIndex + 1);
  if (query.length > 24 || /[\r\n@]/.test(query)) {
    return null;
  }
  // Allow at most one internal space (e.g. "@Capitan Barba"), stop if trailing double-space
  if (/\s{2,}/.test(query)) {
    return null;
  }
  return {
    start: atIndex,
    end: safeCaret,
    query,
  };
}

export function filterMentionCandidates(
  candidates: readonly ChatMentionCandidate[],
  query: string,
  excludeUid?: string,
  maxResults: number = 5
): ChatMentionCandidate[] {
  const seen = new Set<string>();
  const rawLower = query.toLowerCase();
  const normalizedQuery = rawLower.trim();
  const hasTrailingSpace = rawLower.length > 0 && /\s$/.test(rawLower);
  const prefixMatches: ChatMentionCandidate[] = [];
  const containsMatches: ChatMentionCandidate[] = [];

  for (const candidate of candidates) {
    const cleanName = candidate.name.trim();
    if (!candidate.id || !cleanName) continue;
    if (excludeUid && candidate.id === excludeUid) continue;
    const dedupKey = candidate.id;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const lowerName = cleanName.toLowerCase();
    if (hasTrailingSpace) {
      // After "@Jack " only keep multi-word names starting with "jack " (e.g. "Jack Sparrow"), never re-match "Jack"
      if (lowerName.startsWith(rawLower)) {
        prefixMatches.push({ id: candidate.id, name: cleanName });
      }
    } else if (!normalizedQuery) {
      prefixMatches.push({ id: candidate.id, name: cleanName });
    } else if (lowerName.startsWith(normalizedQuery)) {
      prefixMatches.push({ id: candidate.id, name: cleanName });
    } else if (!normalizedQuery.includes(' ') && lowerName.includes(normalizedQuery)) {
      containsMatches.push({ id: candidate.id, name: cleanName });
    }
  }

  return [...prefixMatches, ...containsMatches].slice(0, maxResults);
}

export function applyMentionSuggestion(
  text: string,
  range: Pick<ActiveMentionQuery, 'start' | 'end'>,
  playerName: string,
  maxLength: number = LIVE_CHAT_MAX_LENGTH
): { nextText: string; nextCaretPos: number } {
  const cleanName = playerName.trim();
  const insertion = `@${cleanName} `;
  const prefix = text.slice(0, range.start);
  const suffix = text.slice(range.end);
  const needsTrimmedSpace = suffix.startsWith(' ') ? suffix.slice(1) : suffix;
  const combined = `${prefix}${insertion}${needsTrimmedSpace}`;
  const chars = Array.from(combined);
  if (chars.length <= maxLength) {
    return {
      nextText: combined,
      nextCaretPos: prefix.length + insertion.length,
    };
  }
  const truncated = chars.slice(0, maxLength).join('');
  return {
    nextText: truncated,
    nextCaretPos: Math.min(truncated.length, prefix.length + insertion.length),
  };
}

function isMentionBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[\p{L}\p{N}_]/u.test(ch);
}

export function parseChatMessageMentions(
  text: string,
  participants: readonly ChatMentionCandidate[],
  currentUserId?: string
): ChatTextSegment[] {
  if (!text) return [];
  const validParticipants = participants
    .map((p) => ({ id: p.id, name: p.name.trim(), lowerName: p.name.trim().toLowerCase() }))
    .filter((p) => p.id && p.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length);

  if (validParticipants.length === 0 || !text.includes('@')) {
    return [{ text, isMention: false, isSelfMention: false }];
  }

  const lowerText = text.toLowerCase();
  const segments: ChatTextSegment[] = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < text.length) {
    const atPos = text.indexOf('@', cursor);
    if (atPos < 0) break;

    const prevChar = atPos > 0 ? text[atPos - 1] : undefined;
    let matched: (typeof validParticipants)[number] | null = null;

    if (isMentionBoundaryChar(prevChar)) {
      const afterAtPos = atPos + 1;
      for (const participant of validParticipants) {
        if (lowerText.startsWith(participant.lowerName, afterAtPos)) {
          const endPos = afterAtPos + participant.name.length;
          const nextChar = endPos < text.length ? text[endPos] : undefined;
          if (isMentionBoundaryChar(nextChar)) {
            matched = participant;
            break;
          }
        }
      }
    }

    if (matched) {
      if (atPos > plainStart) {
        segments.push({
          text: text.slice(plainStart, atPos),
          isMention: false,
          isSelfMention: false,
        });
      }
      const matchEnd = atPos + 1 + matched.name.length;
      segments.push({
        text: text.slice(atPos, matchEnd),
        isMention: true,
        isSelfMention: Boolean(currentUserId && matched.id === currentUserId),
        mentionedUid: matched.id,
      });
      cursor = matchEnd;
      plainStart = matchEnd;
    } else {
      cursor = atPos + 1;
    }
  }

  if (plainStart < text.length) {
    segments.push({
      text: text.slice(plainStart),
      isMention: false,
      isSelfMention: false,
    });
  }

  return segments.length > 0 ? segments : [{ text, isMention: false, isSelfMention: false }];
}

export function pruneTypingParticipants(
  entries: readonly ChatTypingParticipant[],
  nowMs: number = Date.now()
): ChatTypingParticipant[] {
  return entries.filter((entry) => entry.expiresAt > nowMs);
}

export function formatTypingIndicatorText(names: readonly string[]): string {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return '';
  if (clean.length === 1) return `${clean[0]} sta scrivendo…`;
  if (clean.length === 2) return `${clean[0]} e ${clean[1]} stanno scrivendo…`;
  return `${clean[0]}, ${clean[1]} e altri stanno scrivendo…`;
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

export function extractMentionedUids(
  text: string,
  participants: readonly ChatMentionCandidate[]
): string[] {
  const segments = parseChatMessageMentions(text, participants);
  const uids: string[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (segment.isMention && segment.mentionedUid && !seen.has(segment.mentionedUid)) {
      seen.add(segment.mentionedUid);
      uids.push(segment.mentionedUid);
    }
  }
  return uids;
}

export function trackUnreadChatMeta(params: {
  isOpen: boolean;
  meta: RoomChatMetaSnapshot | null | undefined;
  currentUserId: string | undefined;
  lastSeenAtMs: number;
  prevCount: number;
  prevMentioned?: boolean;
}): {
  nextCount: number;
  nextMentioned: boolean;
  nextLastSeenAtMs: number;
} {
  const { isOpen, meta, currentUserId, lastSeenAtMs, prevCount } = params;
  const prevMentioned = Boolean(params.prevMentioned);
  const metaTs =
    meta && typeof meta.lastSentAt === 'number' && Number.isFinite(meta.lastSentAt)
      ? meta.lastSentAt
      : null;

  if (isOpen) {
    return {
      nextCount: 0,
      nextMentioned: false,
      nextLastSeenAtMs: metaTs !== null ? Math.max(lastSeenAtMs, metaTs) : lastSeenAtMs,
    };
  }

  if (!meta || metaTs === null || metaTs <= lastSeenAtMs) {
    return {
      nextCount: Math.max(0, prevCount),
      nextMentioned: prevMentioned,
      nextLastSeenAtMs: lastSeenAtMs,
    };
  }

  if (currentUserId && meta.senderUid === currentUserId) {
    return {
      nextCount: Math.max(0, prevCount),
      nextMentioned: prevMentioned,
      nextLastSeenAtMs: metaTs,
    };
  }

  const mentionedMe = Boolean(
    currentUserId && Array.isArray(meta.mentionedUids) && meta.mentionedUids.includes(currentUserId)
  );
  const repliedToMe = Boolean(currentUserId && meta.replyToUid === currentUserId);

  return {
    nextCount: Math.min(99, Math.max(0, prevCount) + 1),
    nextMentioned: prevMentioned || mentionedMe || repliedToMe,
    nextLastSeenAtMs: metaTs,
  };
}

export function trackUnreadChatReaction(params: {
  isOpen: boolean;
  reaction: RoomChatReactionMeta | null | undefined;
  currentUserId: string | undefined;
  lastReactionSeenAtMs: number;
  prevCount: number;
}): {
  nextCount: number;
  nextLastReactionSeenAtMs: number;
} {
  const { isOpen, reaction, currentUserId, lastReactionSeenAtMs, prevCount } = params;
  const reactionTs =
    reaction && typeof reaction.sentAt === 'number' && Number.isFinite(reaction.sentAt)
      ? reaction.sentAt
      : null;

  if (isOpen) {
    return {
      nextCount: 0,
      nextLastReactionSeenAtMs:
        reactionTs !== null ? Math.max(lastReactionSeenAtMs, reactionTs) : lastReactionSeenAtMs,
    };
  }

  if (!reaction || reactionTs === null || reactionTs <= lastReactionSeenAtMs) {
    return {
      nextCount: Math.max(0, prevCount),
      nextLastReactionSeenAtMs: lastReactionSeenAtMs,
    };
  }

  if (
    !currentUserId ||
    reaction.targetSenderUid !== currentUserId ||
    reaction.actorUid === currentUserId
  ) {
    return {
      nextCount: Math.max(0, prevCount),
      nextLastReactionSeenAtMs: reactionTs,
    };
  }

  return {
    nextCount: Math.min(99, Math.max(0, prevCount) + 1),
    nextLastReactionSeenAtMs: reactionTs,
  };
}
