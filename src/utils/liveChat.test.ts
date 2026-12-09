import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canSendChatMessage,
  formatChatTimestamp,
  getChatCooldownRemainingMs,
  getChatMessageCharCount,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_CHAT_MAX_LENGTH,
  LIVE_CHAT_MAX_MESSAGES,
  LIVE_CHAT_QUICK_EMOJIS,
  sanitizeChatMessageText,
  shouldShowRoomLiveChat,
  trackUnreadChatMeta,
} from './liveChat';

test('shouldShowRoomLiveChat exposes chat strictly for online rooms only', () => {
  assert.equal(shouldShowRoomLiveChat(true), true);
  assert.equal(shouldShowRoomLiveChat(false), false);
});

test('sanitizeChatMessageText trims newlines/extra spaces and clamps at 200 Unicode characters including emojis', () => {
  assert.equal(sanitizeChatMessageText('   \n\t  '), '');
  assert.equal(sanitizeChatMessageText('  Ciao\n\nciurma!  '), 'Ciao ciurma!');

  const longEmojiText = '🏴‍☠️'.repeat(50) + 'x'.repeat(210);
  const cleaned = sanitizeChatMessageText(longEmojiText);
  assert.equal(getChatMessageCharCount(cleaned), LIVE_CHAT_MAX_LENGTH);
  assert.ok(cleaned.startsWith('🏴‍☠️'), 'ZWJ pirate flag emoji must stay intact');
  assert.equal(sanitizeChatMessageText('Ciao\u200B\u202Eciurma\uFEFF'), 'Ciaociurma');
  assert.equal(LIVE_CHAT_MAX_LENGTH, 200);
  assert.equal(LIVE_CHAT_MAX_MESSAGES, 200);
  assert.ok(LIVE_CHAT_QUICK_EMOJIS.includes('🏴‍☠️'));
});

test('anti-spam cooldown enforces 2.5s delay between sends cleanly', () => {
  assert.equal(LIVE_CHAT_COOLDOWN_MS, 2500);
  const sentAt = 1_700_000_000_000;

  assert.equal(getChatCooldownRemainingMs(0, sentAt), 0);
  assert.equal(getChatCooldownRemainingMs(sentAt, sentAt + 500), 2000);
  assert.equal(getChatCooldownRemainingMs(sentAt, sentAt + 2500), 0);

  assert.equal(
    canSendChatMessage({ text: 'Buona presa!', lastSentAtMs: sentAt, nowMs: sentAt + 1000 }),
    false
  );
  assert.equal(
    canSendChatMessage({ text: 'Buona presa!', lastSentAtMs: sentAt, nowMs: sentAt + 2500 }),
    true
  );
  assert.equal(
    canSendChatMessage({ text: '   ', lastSentAtMs: sentAt, nowMs: sentAt + 5000 }),
    false
  );
  assert.equal(
    canSendChatMessage({ text: 'Ciao', lastSentAtMs: 0, nowMs: sentAt, isSending: true }),
    false
  );
});

test('trackUnreadChatMeta increments only for new messages from others while chat is closed', () => {
  // Own message while closed advances lastSeenAt without adding unread badge
  const afterMine = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-me', lastSentAt: 2_000 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 1_000,
    prevCount: 0,
  });
  assert.deepEqual(afterMine, { nextCount: 0, nextLastSeenAtMs: 2_000 });

  // Message from another player while closed increments unread count
  const afterOther = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 3_000 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 2_000,
    prevCount: 0,
  });
  assert.deepEqual(afterOther, { nextCount: 1, nextLastSeenAtMs: 3_000 });

  // Duplicate snapshot with same lastSentAt does not double-count
  const duplicateSnap = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 3_000 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 3_000,
    prevCount: 1,
  });
  assert.deepEqual(duplicateSnap, { nextCount: 1, nextLastSeenAtMs: 3_000 });

  // Opening chat clears unread badge immediately
  const opened = trackUnreadChatMeta({
    isOpen: true,
    meta: { senderUid: 'uid-other', lastSentAt: 4_000 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 3_000,
    prevCount: 2,
  });
  assert.deepEqual(opened, { nextCount: 0, nextLastSeenAtMs: 4_000 });
});

test('formatChatTimestamp formats HH:MM safely and ignores invalid timestamps', () => {
  assert.equal(formatChatTimestamp(null), '');
  assert.equal(formatChatTimestamp(0), '');
  assert.equal(formatChatTimestamp(1e20), '');
  const formatted = formatChatTimestamp(Date.UTC(2026, 0, 15, 14, 5));
  assert.match(formatted, /^\d{2}:\d{2}$/);
});
