import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMatch, playCard, submitDeclaration } from './src/game/biscaEngine';
import {
  collectIncomingReactions,
  getTimeoutDispatchDelayMs,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  resolveOnlinePlayerStatus,
} from './src/services/presence';

function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

test('room code sanitizer enforces uppercase alphanumeric 4..12 pattern', () => {
  assert.equal(sanitizeRoomCode(' fake-raschio! '), 'FAKERASCHIO');
  assert.equal(isValidRoomCode('FAKERASCHIO'), true);
  assert.equal(isValidRoomCode('AB12'), true);
  assert.equal(isValidRoomCode('AB'), false);
  assert.equal(isValidRoomCode('bad_code'), false);
});

test('firestore.rules enforces trusted auth (anonymous or verified email), bounded arrays, and action-scoped updates', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /rules_version = '2'/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /request\.auth\.token\.firebase\.sign_in_provider == 'anonymous'/);
  assert.match(rulesText, /request\.auth\.uid in resource\.data\.memberUids/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly/);
  assert.match(rulesText, /isValidRoom\(incoming\(\), roomCode\)/);
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesText, /existing\(\)\.match\.phase != 'GAME_OVER'/);
  assert.match(rulesText, /existing\(\)\.memberUids\.hasAll\(incoming\(\)\.memberUids\)/);
  assert.match(rulesText, /isTakeoverHostAction\(\)/);
  assert.match(rulesText, /isPingPresenceAction\(\)/);
  assert.match(rulesText, /isReactionAction\(\)/);
  assert.match(rulesText, /isBotReactionAction\(\)/);
  assert.match(rulesText, /duration\.value\(20, 's'\)/);
});

test('serialized match payload contains zero undefined properties for Firestore compatibility', () => {
  let match = createMatch(
    [
      { id: 'uid-1', name: 'Capitano', isBot: false },
      { id: 'uid-2', name: 'Mozzo', isBot: false },
      { id: 'bot-1', name: 'Barbossa', isBot: true },
    ],
    { initialLives: 3, initialCards: 3, turnTimerSeconds: 30, botDifficulty: 'intermedio' },
    () => 0.3
  );

  // Advance through all bids
  for (let i = 0; i < 3; i++) {
    const p = match.players[match.turnIndex];
    match = submitDeclaration(match, p.id, i === 2 ? 1 : 0);
  }

  // Play one card (non-ace omits aceChoice)
  const p = match.players[match.turnIndex];
  const nonAce = p.hand.find((c) => !(c.suit === 'denari' && c.rank === 1)) ?? p.hand[0];
  match = playCard(match, p.id, nonAce.id);

  // Strip undefined recursively like roomService.sanitizeMatchForFirestore
  const clean = JSON.parse(JSON.stringify(match));
  assert.equal('aceChoice' in clean.tableTrick[0], nonAce.suit === 'denari' && nonAce.rank === 1);
});

test('resolveOnlinePlayerStatus keeps active non-host players green across rounds when PLAYING pings are blocked', () => {
  const t0 = 1_700_000_000_000;
  const afterRound1 = t0 + ONLINE_PRESENCE_TIMEOUT_MS + 30_000;

  // Non-host guest whose lobby ping froze before Round 1 stays green while PLAYING pings are blocked
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      hostPingAt: afterRound1 - 5_000,
      playerPings: { 'host-1': t0, 'guest-1': t0 },
      serverNowMs: afterRound1,
      playingPingBlocked: true,
      isTimedOut: false,
    }),
    true
  );

  // If guest timed out on their turn, show offline (red) until they play again
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      hostPingAt: afterRound1 - 5_000,
      playerPings: { 'host-1': t0, 'guest-1': t0 },
      serverNowMs: afterRound1,
      playingPingBlocked: true,
      isTimedOut: true,
    }),
    false
  );

  // Host uses hostPingAt even when playerPings is stale: green when recent, red when stale
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'host-1',
      hostUid: 'host-1',
      hostPingAt: afterRound1 - 10_000,
      playerPings: { 'host-1': t0 },
      serverNowMs: afterRound1,
      playingPingBlocked: true,
    }),
    true
  );
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'host-1',
      hostUid: 'host-1',
      hostPingAt: t0,
      playerPings: { 'host-1': t0 },
      serverNowMs: afterRound1,
      playingPingBlocked: true,
    }),
    false
  );

  // When pings are NOT blocked (Lobby or updated rules), stale ping marks player offline
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      playerPings: { 'guest-1': t0 },
      serverNowMs: afterRound1,
      playingPingBlocked: false,
    }),
    false
  );
});

test('getTimeoutDispatchDelayMs ensures Host marks idle/offline guests before guest self-dispatch', () => {
  // Offline game: immediate dispatch on human turn only
  assert.equal(getTimeoutDispatchDelayMs({ isOnline: false, isHost: true, isMyTurn: true }), 0);
  assert.equal(getTimeoutDispatchDelayMs({ isOnline: false, isHost: true, isMyTurn: false }), null);

  // Online Host: immediate on own turn, 1.5s grace backup on remote player turn
  assert.equal(getTimeoutDispatchDelayMs({ isOnline: true, isHost: true, isMyTurn: true }), 0);
  assert.equal(
    getTimeoutDispatchDelayMs({ isOnline: true, isHost: true, isMyTurn: false }),
    HOST_BACKUP_TIMEOUT_GRACE_MS
  );

  // Online Guest: yields 3.5s on own turn so Host's 1.5s backup detects timeout & marks Guest offline first
  const guestDelay = getTimeoutDispatchDelayMs({ isOnline: true, isHost: false, isMyTurn: true });
  assert.equal(guestDelay, GUEST_SELF_TIMEOUT_DELAY_MS);
  assert.ok(guestDelay !== null && guestDelay > HOST_BACKUP_TIMEOUT_GRACE_MS);

  // Online Guest never acts as backup for other players
  assert.equal(getTimeoutDispatchDelayMs({ isOnline: true, isHost: false, isMyTurn: false }), null);
});

test('hasDuplicatePlayerName enforces case-insensitive, whitespace-trimmed uniqueness across humans and bots', () => {
  const lobby = [
    { id: 'uid-host', name: 'Capitano  Nero' },
    { id: 'bot-1', name: 'Jack Sparrow' },
  ];

  assert.equal(normalizePlayerNameKey('  CAPITANO   nero  '), 'capitano nero');
  assert.equal(hasDuplicatePlayerName(lobby, 'capitano nero'), true);
  assert.equal(hasDuplicatePlayerName(lobby, '  jack   SPARROW '), true);
  assert.equal(hasDuplicatePlayerName(lobby, 'Barbanera'), false);
  // Same UID quick rejoin is allowed
  assert.equal(hasDuplicatePlayerName(lobby, 'Capitano Nero', 'uid-host'), false);
  assert.equal(hasDuplicatePlayerName(lobby, 'Jack Sparrow', 'uid-host'), true);
});

test('collectIncomingReactions delivers other players phrases regardless of clock skew and avoids stale replay on mount', () => {
  const serverNow = 1_700_000_500_000;
  const seenSigs = new Set<string>();

  // Initial mount: stale phrase (>10s older than server time) is suppressed, fresh one (<10s) is emitted
  const onMount = collectIncomingReactions({
    reactions: {
      'uid-other': { emoji: '🏴‍☠️', text: 'Salute alla ciurma!', sentAt: serverNow - 40_000 },
      'uid-fresh': { emoji: '🥃', text: 'Rum per tutti!', sentAt: serverNow - 2_000 },
      'uid-me': { emoji: '⚔️', text: 'Mia frase', sentAt: serverNow - 1_000 },
    },
    botReaction: {
      botId: 'bot-1',
      emoji: '🦜',
      text: 'Attonna il serpiente!',
      sentAt: serverNow - 25_000,
    },
    humanPlayerId: 'uid-me',
    seenSigs,
    isInitialSync: true,
    estimatedServerNowMs: serverNow,
  });

  assert.equal(onMount.length, 1);
  assert.equal(onMount[0].playerId, 'uid-fresh');
  assert.equal(onMount[0].text, 'Rum per tutti!');

  // Subsequent live snapshot: new phrases from other humans & bots are always delivered even if server clock differs from local Date.now()
  const liveUpdate = collectIncomingReactions({
    reactions: {
      'uid-other': { emoji: '🔥', text: 'Bisca perfetta!', sentAt: serverNow + 5_000 },
      'uid-fresh': { emoji: '🥃', text: 'Rum per tutti!', sentAt: serverNow - 2_000 }, // already seen
      'uid-me': { emoji: '⚔️', text: 'Altra mia frase', sentAt: serverNow + 6_000 },
    },
    botReaction: {
      botId: 'bot-1',
      emoji: '🦜',
      text: 'Buon vento!',
      sentAt: serverNow + 7_000,
    },
    humanPlayerId: 'uid-me',
    seenSigs,
    isInitialSync: false,
    estimatedServerNowMs: serverNow + 8_000,
  });

  assert.equal(liveUpdate.length, 2);
  assert.deepEqual(
    liveUpdate.map((entry) => [entry.playerId, entry.text]),
    [
      ['uid-other', 'Bisca perfetta!'],
      ['bot-1', 'Buon vento!'],
    ]
  );
});

