import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMentionSuggestion,
  canSendChatMessage,
  computeScrollTopForMessage,
  evaluateChatSwipeMove,
  extractMentionedUids,
  filterMentionCandidates,
  findActiveMentionQuery,
  findFirstUnreadMessageOnOpen,
  formatChatTimestamp,
  formatTypingIndicatorText,
  formatUnreadDividerLabel,
  getChatBurstCooldownRemainingMs,
  getChatCooldownRemainingMs,
  getChatMessageCharCount,
  isChatScrolledNearBottom,
  isSingleEmojiChatMessage,
  isValidChatReactionEmoji,
  LIVE_CHAT_BURST_MAX_MESSAGES,
  LIVE_CHAT_BURST_WINDOW_MS,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_CHAT_MAX_LENGTH,
  LIVE_CHAT_MAX_MESSAGES,
  LIVE_CHAT_QUICK_EMOJIS,
  LIVE_CHAT_REACTION_EMOJIS,
  LIVE_CHAT_SWIPE_MAX_PX,
  LIVE_CHAT_SWIPE_TRIGGER_PX,
  LIVE_CHAT_TYPING_THROTTLE_MS,
  LIVE_CHAT_TYPING_TTL_MS,
  parseChatMessageMentions,
  pruneTypingParticipants,
  recordChatSendTimestamp,
  resolveFirstUnreadMessageId,
  sanitizeChatMessageText,
  trackUnreadChatReaction,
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
  assert.ok(!(LIVE_CHAT_QUICK_EMOJIS as readonly string[]).includes('💀'));
});

test('isSingleEmojiChatMessage returns true only for a single emoji grapheme and zero other characters', () => {
  // Single emojis of every kind
  assert.equal(isSingleEmojiChatMessage('😂'), true);
  assert.equal(isSingleEmojiChatMessage('🏴‍☠️'), true);
  assert.equal(isSingleEmojiChatMessage('❤️'), true);
  assert.equal(isSingleEmojiChatMessage('👍🏽'), true);
  assert.equal(isSingleEmojiChatMessage('👨‍👩‍👧‍👦'), true);
  assert.equal(isSingleEmojiChatMessage('🇮🇹'), true);
  assert.equal(isSingleEmojiChatMessage('1️⃣'), true);
  assert.equal(isSingleEmojiChatMessage('  🔥  '), true);

  // Must be false for empty, plain text, numbers, symbols, multiple emojis, or mixed text
  assert.equal(isSingleEmojiChatMessage(''), false);
  assert.equal(isSingleEmojiChatMessage('   '), false);
  assert.equal(isSingleEmojiChatMessage('a'), false);
  assert.equal(isSingleEmojiChatMessage('1'), false);
  assert.equal(isSingleEmojiChatMessage('!'), false);
  assert.equal(isSingleEmojiChatMessage('©'), false);
  assert.equal(isSingleEmojiChatMessage('😂😂'), false);
  assert.equal(isSingleEmojiChatMessage('😂 🔥'), false);
  assert.equal(isSingleEmojiChatMessage('🏴‍☠️🏴‍☠️'), false);
  assert.equal(isSingleEmojiChatMessage('😂 ahah'), false);
  assert.equal(isSingleEmojiChatMessage('🔥!'), false);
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
  assert.deepEqual([...LIVE_CHAT_REACTION_EMOJIS], ['❤️', '🏴‍☠️', '😂', '😡', '🤡']);
  assert.equal(isValidChatReactionEmoji('🏴‍☠️'), true);
  assert.equal(isValidChatReactionEmoji('💀'), false);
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

  // Reply to current user's message (even without @mention) activates sticky @ badge
  const afterReplyToMe = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 5_000, replyToUid: 'uid-me' },
    currentUserId: 'uid-me',
    lastSeenAtMs: 4_000,
    prevCount: 0,
    prevMentioned: false,
  });
  assert.deepEqual(afterReplyToMe, { nextCount: 1, nextMentioned: true, nextLastSeenAtMs: 5_000 });

  // Reply to a third player does NOT activate @ badge for current user
  const afterReplyToThird = trackUnreadChatMeta({
    isOpen: false,
    meta: { senderUid: 'uid-other', lastSentAt: 6_000, replyToUid: 'uid-third' },
    currentUserId: 'uid-me',
    lastSeenAtMs: 5_000,
    prevCount: 0,
    prevMentioned: false,
  });
  assert.deepEqual(afterReplyToThird, { nextCount: 1, nextMentioned: false, nextLastSeenAtMs: 6_000 });

  assert.deepEqual(
    extractMentionedUids('Ciao @Jack e @Giulia, forza @Jack!', [
      { id: 'u-jack', name: 'Jack' },
      { id: 'u-giulia', name: 'Giulia' },
    ]),
    ['u-jack', 'u-giulia']
  );
});

test('resolveFirstUnreadMessageId and computeScrollTopForMessage pin to the first unread message', () => {
  const msgs = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'm4' }, { id: 'm5' }];
  // Batch of 3 new messages after m2 -> first unread is m3 (NOT m5)
  assert.equal(resolveFirstUnreadMessageId(msgs, 'm2', null), 'm3');
  // Subsequent messages arrive while m3 is still unread -> preserve m3
  const moreMsgs = [...msgs, { id: 'm6' }, { id: 'm7' }];
  assert.equal(resolveFirstUnreadMessageId(moreMsgs, 'm5', 'm3'), 'm3');
  // If m3 was evicted from the ring buffer, fall back cleanly to the first newly appended message
  const evicted = [{ id: 'm5' }, { id: 'm6' }, { id: 'm7' }];
  assert.equal(resolveFirstUnreadMessageId(evicted, 'm5', 'm3'), 'm6');

  // Scroll target stops at first unread near top of list with 10px padding, not at maxScrollTop
  const targetTop = computeScrollTopForMessage({
    currentScrollTop: 0,
    listTop: 100,
    nodeTop: 510,
    scrollHeight: 1200,
    clientHeight: 300,
    topPaddingPx: 10,
  });
  assert.equal(targetTop, 400);
  // Clamps cleanly at maxScrollTop when message is near bottom
  const clamped = computeScrollTopForMessage({
    currentScrollTop: 0,
    listTop: 100,
    nodeTop: 1150,
    scrollHeight: 1200,
    clientHeight: 300,
    topPaddingPx: 10,
  });
  assert.equal(clamped, 900);

  assert.equal(formatUnreadDividerLabel(1), '1 messaggio non letto');
  assert.equal(formatUnreadDividerLabel(5), '5 messaggi non letti');

  const history = [
    { id: 'm1', senderUid: 'u-me' },
    { id: 'm2', senderUid: 'u-jack' },
    { id: 'm3', senderUid: 'u-me' },
    { id: 'm4', senderUid: 'u-jack' },
    { id: 'm5', senderUid: 'u-giulia' },
    { id: 'm6', senderUid: 'u-jack' },
  ];
  assert.equal(findFirstUnreadMessageOnOpen(history, 'u-me', 0), null);
  assert.deepEqual(findFirstUnreadMessageOnOpen(history, 'u-me', 3), {
    messageId: 'm4',
    count: 3,
  });
  assert.deepEqual(findFirstUnreadMessageOnOpen(history, 'u-me', 1), {
    messageId: 'm6',
    count: 1,
  });
});

test('evaluateChatSwipeMove locks vertical scroll, ignores leftward drag, and triggers reply at threshold', () => {
  // Vertical scroll locks to Y and never offsets horizontally
  const vertical = evaluateChatSwipeMove({
    startX: 100,
    startY: 200,
    currentX: 104,
    currentY: 225,
    lockedAxis: 'none',
  });
  assert.deepEqual(vertical, { nextAxis: 'y', offsetX: 0, shouldTrigger: false });

  // Leftward swipe is ignored
  const left = evaluateChatSwipeMove({
    startX: 100,
    startY: 200,
    currentX: 70,
    currentY: 202,
    lockedAxis: 'none',
  });
  assert.deepEqual(left, { nextAxis: 'y', offsetX: 0, shouldTrigger: false });

  // Rightward drag below threshold slides cleanly without triggering yet
  const mid = evaluateChatSwipeMove({
    startX: 100,
    startY: 200,
    currentX: 132,
    currentY: 204,
    lockedAxis: 'none',
  });
  assert.deepEqual(mid, { nextAxis: 'x', offsetX: 32, shouldTrigger: false });

  // Crossing trigger threshold activates reply and caps damped slide at LIVE_CHAT_SWIPE_MAX_PX
  const trigger = evaluateChatSwipeMove({
    startX: 100,
    startY: 200,
    currentX: 100 + LIVE_CHAT_SWIPE_TRIGGER_PX,
    currentY: 205,
    lockedAxis: 'x',
  });
  assert.equal(trigger.nextAxis, 'x');
  assert.equal(trigger.shouldTrigger, true);
  assert.equal(trigger.offsetX, LIVE_CHAT_SWIPE_TRIGGER_PX);

  const farRight = evaluateChatSwipeMove({
    startX: 100,
    startY: 200,
    currentX: 350,
    currentY: 200,
    lockedAxis: 'x',
  });
  assert.equal(farRight.shouldTrigger, true);
  assert.equal(farRight.offsetX, LIVE_CHAT_SWIPE_MAX_PX);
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

  // Trailing space after a single-word mention must NOT re-match "Jack", while still offering "Jack Sparrow"
  const afterSingleSpace = filterMentionCandidates(players, 'Jack ', 'u1');
  assert.deepEqual(
    afterSingleSpace.map((p) => p.name),
    ['Jack Sparrow']
  );
  // Trailing space after a full name with no longer prefix matches closes the suggestion list
  assert.deepEqual(filterMentionCandidates(players, 'Giulia ', 'u1'), []);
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

test('trackUnreadChatReaction increments unread badge only for reactions from others on own messages while chat is closed', () => {
  // Another player reacts to my message while chat is closed -> +1 badge
  const ownMsg = trackUnreadChatReaction({
    isOpen: false,
    reaction: { actorUid: 'u2', targetSenderUid: 'u1', sentAt: 2000 },
    currentUserId: 'u1',
    lastReactionSeenAtMs: 1000,
    prevCount: 0,
  });
  assert.deepEqual(ownMsg, { nextCount: 1, nextLastReactionSeenAtMs: 2000 });

  // Duplicate timestamp (e.g. WS + room_state reconnect) -> deduplicated, no double count
  const dup = trackUnreadChatReaction({
    isOpen: false,
    reaction: { actorUid: 'u2', targetSenderUid: 'u1', sentAt: 2000 },
    currentUserId: 'u1',
    lastReactionSeenAtMs: ownMsg.nextLastReactionSeenAtMs,
    prevCount: ownMsg.nextCount,
  });
  assert.deepEqual(dup, { nextCount: 1, nextLastReactionSeenAtMs: 2000 });

  // Reaction to someone else's message -> ignored
  const otherMsg = trackUnreadChatReaction({
    isOpen: false,
    reaction: { actorUid: 'u2', targetSenderUid: 'u3', sentAt: 3000 },
    currentUserId: 'u1',
    lastReactionSeenAtMs: 2000,
    prevCount: 1,
  });
  assert.deepEqual(otherMsg, { nextCount: 1, nextLastReactionSeenAtMs: 3000 });

  // Self-reaction -> ignored
  const selfReact = trackUnreadChatReaction({
    isOpen: false,
    reaction: { actorUid: 'u1', targetSenderUid: 'u1', sentAt: 4000 },
    currentUserId: 'u1',
    lastReactionSeenAtMs: 3000,
    prevCount: 1,
  });
  assert.deepEqual(selfReact, { nextCount: 1, nextLastReactionSeenAtMs: 4000 });

  // While chat is open -> stays 0 and advances watermark
  const whileOpen = trackUnreadChatReaction({
    isOpen: true,
    reaction: { actorUid: 'u2', targetSenderUid: 'u1', sentAt: 5000 },
    currentUserId: 'u1',
    lastReactionSeenAtMs: 4000,
    prevCount: 1,
  });
  assert.deepEqual(whileOpen, { nextCount: 0, nextLastReactionSeenAtMs: 5000 });
});
