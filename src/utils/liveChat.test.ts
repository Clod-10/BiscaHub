import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMentionSuggestion,
  canSendChatMessage,
  extractMentionedUids,
  filterMentionCandidates,
  findActiveMentionQuery,
  formatChatTimestamp,
  formatTypingIndicatorText,
  getChatBurstCooldownRemainingMs,
  getChatCooldownRemainingMs,
  getChatMessageCharCount,
  isChatScrolledNearBottom,
  isValidChatReactionEmoji,
  LIVE_CHAT_BURST_MAX_MESSAGES,
  LIVE_CHAT_BURST_WINDOW_MS,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_CHAT_MAX_LENGTH,
  LIVE_CHAT_MAX_MESSAGES,
  LIVE_CHAT_QUICK_EMOJIS,
  LIVE_CHAT_REACTION_EMOJIS,
  LIVE_CHAT_TYPING_THROTTLE_MS,
  LIVE_CHAT_TYPING_TTL_MS,
  parseChatMessageMentions,
  pruneTypingParticipants,
  recordChatSendTimestamp,
  sanitizeChatMessageText,
  shouldShowRoomLiveChat,
  toggleChatMessageReaction,
  trackUnreadChatMeta,
  truncateChatReplyPreview,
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

test('anti-spam cooldown enforces 2.5s delay for legacy single-timestamp callers and allows 3-message burst in 6s window', () => {
  assert.equal(LIVE_CHAT_COOLDOWN_MS, 2500);
  assert.equal(LIVE_CHAT_BURST_MAX_MESSAGES, 3);
  assert.equal(LIVE_CHAT_BURST_WINDOW_MS, 6000);
  const t0 = 1_700_000_000_000;

  // Legacy helper
  assert.equal(getChatCooldownRemainingMs(0, t0), 0);
  assert.equal(getChatCooldownRemainingMs(t0, t0 + 500), 2000);
  assert.equal(getChatCooldownRemainingMs(t0, t0 + 2500), 0);

  // Burst helper: 3 quick messages allowed without waiting, 4th blocked until oldest expires
  let history: number[] = [];
  assert.equal(canSendChatMessage({ text: 'Ahaha', recentSentTimestamps: history, nowMs: t0 }), true);
  history = recordChatSendTimestamp(history, t0);
  assert.equal(getChatBurstCooldownRemainingMs(history, t0 + 200), 0);
  history = recordChatSendTimestamp(history, t0 + 200);
  assert.equal(getChatBurstCooldownRemainingMs(history, t0 + 400), 0);
  history = recordChatSendTimestamp(history, t0 + 400);

  // 4th message within 6s window must wait until t0 + 6000
  assert.equal(getChatBurstCooldownRemainingMs(history, t0 + 500), 5500);
  assert.equal(canSendChatMessage({ text: 'Spam', recentSentTimestamps: history, nowMs: t0 + 500 }), false);
  // Once t0 exits the 6s window, 1 slot immediately reopens
  assert.equal(getChatBurstCooldownRemainingMs(history, t0 + 6000), 0);
  assert.equal(canSendChatMessage({ text: 'Ok ora!', recentSentTimestamps: history, nowMs: t0 + 6000 }), true);
  assert.equal(
    canSendChatMessage({ text: '   ', recentSentTimestamps: [], nowMs: t0 + 7000 }),
    false
  );
  assert.equal(
    canSendChatMessage({ text: 'Ciao', recentSentTimestamps: [], nowMs: t0, isSending: true }),
    false
  );
});

test('chat reactions enforce the 5 allowed emojis and toggle/swap cleanly per user', () => {
  assert.deepEqual([...LIVE_CHAT_REACTION_EMOJIS], ['❤️', '💀', '😂', '😡', '🤡']);
  assert.equal(isValidChatReactionEmoji('🤡'), true);
  assert.equal(isValidChatReactionEmoji('🔥'), false);

  let reactions = toggleChatMessageReaction(undefined, 'u1', '😂');
  assert.deepEqual(reactions, { '😂': ['u1'] });

  // Second user adds same reaction
  reactions = toggleChatMessageReaction(reactions, 'u2', '😂');
  assert.deepEqual(reactions, { '😂': ['u1', 'u2'] });

  // u1 swaps from 😂 to 🤡
  reactions = toggleChatMessageReaction(reactions, 'u1', '🤡');
  assert.deepEqual(reactions, { '😂': ['u2'], '🤡': ['u1'] });

  // u1 clicks 🤡 again -> removes reaction cleanly
  reactions = toggleChatMessageReaction(reactions, 'u1', '🤡');
  assert.deepEqual(reactions, { '😂': ['u2'] });

  // Invalid emoji is ignored safely
  const unchanged = toggleChatMessageReaction(reactions, 'u1', '🚀');
  assert.deepEqual(unchanged, { '😂': ['u2'] });
});

test('truncateChatReplyPreview and isChatScrolledNearBottom handle edge cases cleanly', () => {
  assert.equal(truncateChatReplyPreview('Breve'), 'Breve');
  const clipped = truncateChatReplyPreview('a'.repeat(120), 20);
  assert.equal(Array.from(clipped).length, 20);
  assert.ok(clipped.endsWith('…'));

  assert.equal(
    isChatScrolledNearBottom({ scrollTop: 360, scrollHeight: 600, clientHeight: 200 }),
    true
  );
  assert.equal(
    isChatScrolledNearBottom({ scrollTop: 200, scrollHeight: 600, clientHeight: 200 }),
    false
  );
});

test('trackUnreadChatMeta increments only for new messages from others while chat is closed and tracks sticky @mentions', () => {
  // Own message while closed advances lastSeenAt without adding unread badge
  const afterMine = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-me', lastSentAt: 2_000, mentionedUids: ['uid-me'] },
    currentUserId: 'uid-me',
    lastSeenAtMs: 1_000,
    prevCount: 0,
    prevMentioned: false,
  });
  assert.deepEqual(afterMine, { nextCount: 0, nextMentioned: false, nextLastSeenAtMs: 2_000 });

  // Message from another player mentioning current user sets unread + mentioned
  const afterMention = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 3_000, mentionedUids: ['uid-me'] },
    currentUserId: 'uid-me',
    lastSeenAtMs: 2_000,
    prevCount: 0,
    prevMentioned: false,
  });
  assert.deepEqual(afterMention, { nextCount: 1, nextMentioned: true, nextLastSeenAtMs: 3_000 });

  // Follow-up message without mention keeps mentioned=true sticky until chat opens
  const afterFollowUp = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 3_500 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 3_000,
    prevCount: 1,
    prevMentioned: true,
  });
  assert.deepEqual(afterFollowUp, { nextCount: 2, nextMentioned: true, nextLastSeenAtMs: 3_500 });

  // Duplicate snapshot with same lastSentAt does not double-count
  const duplicateSnap = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 3_500 },
    currentUserId: 'uid-me',
    lastSeenAtMs: 3_500,
    prevCount: 2,
    prevMentioned: true,
  });
  assert.deepEqual(duplicateSnap, { nextCount: 2, nextMentioned: true, nextLastSeenAtMs: 3_500 });

  // Opening chat clears both unread count and @ mention badge immediately
  const opened = trackUnreadChatMeta({
    isOpen: true,
    meta: { senderUid: 'uid-other', lastSentAt: 4_000, mentionedUids: ['uid-me'] },
    currentUserId: 'uid-me',
    lastSeenAtMs: 3_500,
    prevCount: 2,
    prevMentioned: true,
  });
  assert.deepEqual(opened, { nextCount: 0, nextMentioned: false, nextLastSeenAtMs: 4_000 });

  assert.deepEqual(
    extractMentionedUids('Ciao @Jack e @Giulia, forza @Jack!', [
      { id: 'u-jack', name: 'Jack' },
      { id: 'u-giulia', name: 'Giulia' },
    ]),
    ['u-jack', 'u-giulia']
  );
});

test('formatChatTimestamp formats HH:MM safely and ignores invalid timestamps', () => {
  assert.equal(formatChatTimestamp(null), '');
  assert.equal(formatChatTimestamp(0), '');
  assert.equal(formatChatTimestamp(1e20), '');
  const formatted = formatChatTimestamp(Date.UTC(2026, 0, 15, 14, 5));
  assert.match(formatted, /^\d{2}:\d{2}$/);
});

test('@mention autocomplete finds query, filters players, and inserts cleanly', () => {
  assert.deepEqual(findActiveMentionQuery('Ciao @ja', 8), { start: 5, end: 8, query: 'ja' });
  assert.deepEqual(findActiveMentionQuery('@', 1), { start: 0, end: 1, query: '' });
  // Email addresses must NOT trigger mention popup
  assert.equal(findActiveMentionQuery('test@mail.com', 9), null);

  const players = [
    { id: 'u1', name: 'Capitano' },
    { id: 'u2', name: 'Jack' },
    { id: 'u3', name: 'Jack Sparrow' },
    { id: 'u4', name: 'Giulia' },
  ];
  const filtered = filterMentionCandidates(players, 'ja', 'u1');
  assert.deepEqual(
    filtered.map((p) => p.name),
    ['Jack', 'Jack Sparrow']
  );

  // Excludes self from autocomplete suggestions
  const allExceptMe = filterMentionCandidates(players, '', 'u1');
  assert.equal(allExceptMe.some((p) => p.id === 'u1'), false);

  const applied = applyMentionSuggestion('Ehi @ja tocca a te', { start: 4, end: 7 }, 'Jack Sparrow');
  assert.equal(applied.nextText, 'Ehi @Jack Sparrow tocca a te');
  assert.equal(applied.nextCaretPos, 'Ehi @Jack Sparrow '.length);
});

test('parseChatMessageMentions highlights longest matching player names and flags self-mentions', () => {
  const players = [
    { id: 'u1', name: 'Marco' },
    { id: 'u2', name: 'Marco Rossi' },
    { id: 'u3', name: 'Claudio' },
  ];
  const segments = parseChatMessageMentions(
    'Grande @Marco Rossi, ma attento @Claudio! (email@Marco.it)',
    players,
    'u3'
  );
  assert.deepEqual(segments, [
    { text: 'Grande ', isMention: false, isSelfMention: false },
    { text: '@Marco Rossi', isMention: true, isSelfMention: false, mentionedUid: 'u2' },
    { text: ', ma attento ', isMention: false, isSelfMention: false },
    { text: '@Claudio', isMention: true, isSelfMention: true, mentionedUid: 'u3' },
    { text: '! (email@Marco.it)', isMention: false, isSelfMention: false },
  ]);
});

test('typing indicator helpers prune expired entries and format Italian labels cleanly', () => {
  assert.equal(LIVE_CHAT_TYPING_THROTTLE_MS, 3000);
  assert.equal(LIVE_CHAT_TYPING_TTL_MS, 4200);
  const pruned = pruneTypingParticipants(
    [
      { uid: 'u1', name: 'Jack', expiresAt: 1000 },
      { uid: 'u2', name: 'Giulia', expiresAt: 5000 },
    ],
    2000
  );
  assert.deepEqual(pruned, [{ uid: 'u2', name: 'Giulia', expiresAt: 5000 }]);

  assert.equal(formatTypingIndicatorText([]), '');
  assert.equal(formatTypingIndicatorText(['Jack']), 'Jack sta scrivendo…');
  assert.equal(formatTypingIndicatorText(['Jack', 'Giulia']), 'Jack e Giulia stanno scrivendo…');
  assert.equal(
    formatTypingIndicatorText(['Jack', 'Giulia', 'Marco']),
    'Jack, Giulia e altri stanno scrivendo…'
  );
});
