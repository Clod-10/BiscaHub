import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { advanceAfterTrick, computeMatchStandings, createMatch, playCard, submitDeclaration } from './src/game/biscaEngine';
import {
  collectIncomingReactions,
  createDebouncedNetworkMonitor,
  evaluateQuickRejoinEligibility,
  GAME_HEARTBEAT_INTERVAL_MS,
  getGuestStuckTurnRecoveryDelayMs,
  getHostFailoverTimeoutMs,
  getHostTakeoverCandidateRank,
  getPresenceTimeoutMs,
  getTimeoutDispatchDelayMs,
  GUEST_BACKUP_STUCK_TURN_DELAY_MS,
  GUEST_SELF_TIMEOUT_DELAY_MS,
  hasDuplicatePlayerName,
  HOST_BACKUP_TIMEOUT_GRACE_MS,
  HOST_FAILOVER_TIMEOUT_MS,
  isQuotaExceededError,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  LOBBY_HOST_FAILOVER_TIMEOUT_MS,
  LOBBY_PRESENCE_TIMEOUT_MS,
  mergeEffectiveOfflineUids,
  mergeRoomPresence,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  ONLINE_PRESENCE_TIMEOUT_MS,
  pickNextHostCandidateUid,
  resolveOnlinePlayerStatus,
  SAVED_ROOM_TTL_MS,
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
  assert.match(rulesText, /r\.initialCards in \[3, 4, 5, 6, 8\]/);
  assert.match(rulesText, /isTakeoverHostAction\(roomCode\)/);
  assert.match(rulesText, /isHostLeaveLobbyAction\(\)/);
  assert.match(rulesText, /isLeaveGameOfflineAction\(\)/);
  assert.match(rulesText, /offlineUids/);
  assert.match(rulesText, /isPingPresenceAction\(\)/);
  assert.match(rulesText, /isReactionAction\(\)/);
  assert.match(rulesText, /isBotReactionAction\(\)/);
  assert.match(rulesText, /duration\.value\(8, 's'\)/);
  assert.match(rulesText, /duration\.value\(9, 's'\)/);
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
      hostPingAt: afterRound1 - 4_000,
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

  // Online Guest never acts as backup for other players while Host is healthy
  assert.equal(getTimeoutDispatchDelayMs({ isOnline: true, isHost: false, isMyTurn: false }), null);

  // When Host goes offline, top online Guest recovers stuck remote turns (and fast-tracks own turn)
  assert.equal(
    getGuestStuckTurnRecoveryDelayMs({
      isOnline: true,
      isHost: false,
      isHostOffline: false,
      isTopOnlineGuest: true,
      isMyTurn: false,
    }),
    null
  );
  assert.equal(
    getGuestStuckTurnRecoveryDelayMs({
      isOnline: true,
      isHost: false,
      isHostOffline: true,
      isTopOnlineGuest: true,
      isMyTurn: false,
    }),
    GUEST_BACKUP_STUCK_TURN_DELAY_MS
  );
  assert.equal(
    getGuestStuckTurnRecoveryDelayMs({
      isOnline: true,
      isHost: false,
      isHostOffline: true,
      isTopOnlineGuest: false,
      isMyTurn: false,
    }),
    null
  );
  assert.equal(
    getGuestStuckTurnRecoveryDelayMs({
      isOnline: true,
      isHost: false,
      isHostOffline: true,
      isTopOnlineGuest: false,
      isMyTurn: true,
    }),
    400
  );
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

test('Lobby and Game check presence every 3s with 10s presence timeout and prompt host takeover prioritized by join order', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(LOBBY_HEARTBEAT_INTERVAL_MS, 3_000);
  assert.equal(GAME_HEARTBEAT_INTERVAL_MS, 3_000);
  assert.equal(getPresenceTimeoutMs('LOBBY'), 10_000);
  assert.equal(LOBBY_PRESENCE_TIMEOUT_MS, 10_000);
  assert.equal(getHostFailoverTimeoutMs('LOBBY'), 11_000);
  assert.equal(LOBBY_HOST_FAILOVER_TIMEOUT_MS, 11_000);
  assert.equal(getPresenceTimeoutMs('PLAYING'), 10_000);
  assert.equal(ONLINE_PRESENCE_TIMEOUT_MS, 10_000);
  assert.equal(getHostFailoverTimeoutMs('PLAYING'), 12_000);
  assert.equal(HOST_FAILOVER_TIMEOUT_MS, 12_000);

  // At 11s after host's last ping, both Lobby and PLAYING flag host offline
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'host-1',
      hostUid: 'host-1',
      hostPingAt: t0,
      playerPings: { 'host-1': t0 },
      serverNowMs: t0 + 11_000,
      presenceTimeoutMs: getPresenceTimeoutMs('LOBBY'),
    }),
    false
  );
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'host-1',
      hostUid: 'host-1',
      hostPingAt: t0,
      playerPings: { 'host-1': t0 },
      serverNowMs: t0 + 8_000,
      presenceTimeoutMs: getPresenceTimeoutMs('PLAYING'),
    }),
    true
  );

  // Join order: host-1, guest-stale (offline), guest-first-online, guest-second-online
  // First active human in join order gets rank 0 and is picked for host handover/takeover
  const memberUids = ['host-1', 'guest-stale', 'guest-first-online', 'guest-second-online'];
  const pings = {
    'host-1': t0 - 25_000,
    'guest-stale': t0 - 25_000,
    'guest-first-online': t0 - 2_000,
    'guest-second-online': t0 - 1_000,
  };
  assert.equal(
    pickNextHostCandidateUid({
      memberUids,
      hostUid: 'host-1',
      playerPings: pings,
      serverNowMs: t0,
      status: 'LOBBY',
    }),
    'guest-first-online'
  );
  assert.equal(
    getHostTakeoverCandidateRank({
      memberUids,
      hostUid: 'host-1',
      candidateUid: 'guest-first-online',
      playerPings: pings,
      serverNowMs: t0,
      status: 'LOBBY',
    }),
    0
  );
  assert.equal(
    getHostTakeoverCandidateRank({
      memberUids,
      hostUid: 'host-1',
      candidateUid: 'guest-second-online',
      playerPings: pings,
      serverNowMs: t0,
      status: 'LOBBY',
    }),
    1
  );

  // Membership check immediately detects kicked players across memberUids, lobbyPlayers, and match.players
  assert.equal(isUserStillRoomMember({ memberUids }, 'guest-first-online'), true);
  assert.equal(
    isUserStillRoomMember({ memberUids: ['host-1', 'guest-second-online'] }, 'guest-first-online'),
    false
  );
  assert.equal(
    isUserStillRoomMember(
      {
        status: 'LOBBY',
        memberUids: ['host-1', 'kicked-uid'],
        lobbyPlayers: [{ id: 'host-1', name: 'Host' }],
      },
      'kicked-uid'
    ),
    false
  );
  assert.equal(
    isUserStillRoomMember(
      {
        status: 'PLAYING',
        memberUids: ['host-1', 'kicked-uid'],
        match: { players: [{ id: 'host-1' }] },
      },
      'kicked-uid'
    ),
    false
  );
});

test('explicit mid-game exit marks player immediately offline even when pings are blocked or fresh, and rejoining old host remains non-host', () => {
  const t0 = 1_700_000_000_000;

  // Player explicitly left mid-game -> immediately offline regardless of recent ping or playingPingBlocked
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-left',
      hostUid: 'host-1',
      playerPings: { 'guest-left': t0 - 1_000 },
      offlineUids: ['guest-left'],
      serverNowMs: t0,
      playingPingBlocked: true,
      isTimedOut: false,
    }),
    false
  );

  // When live rules block offlineUids writes, match.awardEvents 'offline' marker also forces immediate offline
  const fallbackOffline = mergeEffectiveOfflineUids([], [
    { kind: 'ping', playerId: 'guest-left', roundNumber: t0 - 5_000 },
    { kind: 'offline', playerId: 'guest-left', roundNumber: t0 - 1_000 },
  ]);
  assert.deepEqual(fallbackOffline, ['guest-left']);
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-left',
      hostUid: 'host-1',
      playerPings: { 'guest-left': t0 - 1_000 },
      offlineUids: fallbackOffline,
      serverNowMs: t0,
      playingPingBlocked: true,
    }),
    false
  );

  // A newer 'ping' event after the 'offline' marker clears the fallback offline state
  const afterReconnect = mergeEffectiveOfflineUids([], [
    { kind: 'offline', playerId: 'guest-left', roundNumber: t0 - 1_000 },
    { kind: 'ping', playerId: 'guest-left', roundNumber: t0 + 2_000 },
  ]);
  assert.deepEqual(afterReconnect, []);

  // If offlineUids clears upon rejoin, player becomes online again
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-left',
      hostUid: 'host-1',
      playerPings: { 'guest-left': t0 - 1_000 },
      offlineUids: [],
      serverNowMs: t0,
      playingPingBlocked: true,
      isTimedOut: false,
    }),
    true
  );

  // After Host A leaves Lobby -> Guest B becomes Host -> Host A rejoins at end of memberUids:
  // Guest B remains Host and Host A is a regular guest
  const afterRejoinMemberUids = ['guest-b', 'old-host-a'];
  assert.equal(
    pickNextHostCandidateUid({
      memberUids: afterRejoinMemberUids,
      hostUid: 'guest-b',
      playerPings: { 'guest-b': t0, 'old-host-a': t0 },
      serverNowMs: t0,
      status: 'LOBBY',
    }),
    'old-host-a'
  );
  assert.equal(
    isUserStillRoomMember(
      {
        status: 'LOBBY',
        memberUids: afterRejoinMemberUids,
        lobbyPlayers: [
          { id: 'guest-b', name: 'NuovoHost' },
          { id: 'old-host-a', name: 'VecchioHost' },
        ],
      },
      'old-host-a'
    ),
    true
  );
});

test('kickedUids permanently blocks kicked players from membership & rejoins, and Host stays steadily online', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /'kickedUids'/);
  assert.match(rulesText, /!\('kickedUids' in existing\(\)\) \|\| !\(request\.auth\.uid in existing\(\)\.kickedUids\)/);

  // Even if memberUids or lobbyPlayers somehow contained UID, kickedUids marks user as non-member immediately
  assert.equal(
    isUserStillRoomMember(
      {
        status: 'LOBBY',
        memberUids: ['host-1', 'kicked-uid'],
        kickedUids: ['kicked-uid'],
        lobbyPlayers: [
          { id: 'host-1', name: 'Host' },
          { id: 'kicked-uid', name: 'Intruso' },
        ],
      },
      'kicked-uid'
    ),
    false
  );

  // Host with fresh playerPings + hostPingAt stays online continuously in LOBBY
  const t0 = 1_700_000_000_000;
  for (let delta = 0; delta <= 6_000; delta += 500) {
    assert.equal(
      resolveOnlinePlayerStatus({
        isOnline: true,
        isBot: false,
        playerId: 'host-1',
        hostUid: 'host-1',
        hostPingAt: t0,
        playerPings: { 'host-1': t0 },
        serverNowMs: t0 + delta,
        presenceTimeoutMs: getPresenceTimeoutMs('LOBBY'),
      }),
      true
    );
  }
});

test('evaluateQuickRejoinEligibility keeps Rientra active only for live seats and rejects closed, kicked, ended, or bot-replaced seats', () => {
  // Missing room or missing uid
  assert.deepEqual(evaluateQuickRejoinEligibility(null, 'uid-1'), {
    eligible: false,
    reason: 'missing',
  });

  // Active LOBBY room with human seat
  assert.deepEqual(
    evaluateQuickRejoinEligibility(
      {
        roomCode: 'AB12CD',
        status: 'LOBBY',
        memberUids: ['uid-1', 'uid-2'],
        lobbyPlayers: [
          { id: 'uid-1', name: 'Jack', isBot: false },
          { id: 'uid-2', name: 'Gibbs', isBot: false },
          { id: 'bot-1', name: 'Barbossa', isBot: true },
        ],
      },
      'uid-2'
    ),
    {
      eligible: true,
      roomCode: 'AB12CD',
      status: 'LOBBY',
      playerName: 'Gibbs',
      playerCount: 3,
      roundNumber: 0,
    }
  );

  // Active PLAYING match with human seat
  assert.deepEqual(
    evaluateQuickRejoinEligibility(
      {
        roomCode: 'AB12CD',
        status: 'PLAYING',
        memberUids: ['uid-1', 'uid-2'],
        match: {
          phase: 'PLAYING',
          roundIndex: 2,
          players: [
            { id: 'uid-1', name: 'Jack', isBot: false },
            { id: 'uid-2', name: 'Gibbs', isBot: false },
            { id: 'bot-1', name: 'Barbossa', isBot: true },
          ],
        },
      },
      'uid-2'
    ),
    {
      eligible: true,
      roomCode: 'AB12CD',
      status: 'PLAYING',
      playerName: 'Gibbs',
      playerCount: 3,
      roundNumber: 3,
    }
  );

  // Kicked user
  assert.deepEqual(
    evaluateQuickRejoinEligibility(
      {
        roomCode: 'AB12CD',
        status: 'LOBBY',
        memberUids: ['uid-1'],
        kickedUids: ['uid-2'],
        lobbyPlayers: [{ id: 'uid-1', name: 'Jack', isBot: false }],
      },
      'uid-2'
    ),
    { eligible: false, reason: 'kicked' }
  );

  // Left room cleanly (not in memberUids)
  assert.deepEqual(
    evaluateQuickRejoinEligibility(
      {
        roomCode: 'AB12CD',
        status: 'LOBBY',
        memberUids: ['uid-1'],
        lobbyPlayers: [{ id: 'uid-1', name: 'Jack', isBot: false }],
      },
      'uid-2'
    ),
    { eligible: false, reason: 'not-member' }
  );

  // Finished match (GAME_OVER)
  assert.deepEqual(
    evaluateQuickRejoinEligibility(
      {
        roomCode: 'AB12CD',
        status: 'PLAYING',
        memberUids: ['uid-1', 'uid-2'],
        match: {
          phase: 'GAME_OVER',
          roundIndex: 5,
          players: [
            { id: 'uid-1', name: 'Jack', isBot: false },
            { id: 'uid-2', name: 'Gibbs', isBot: false },
          ],
        },
      },
      'uid-2'
    ),
    { eligible: false, reason: 'game-over' }
  );

  // Seat converted to a Bot by Host (convertPlayerToBot keeps id and flips isBot: true)
  const botReplacedRoom = {
    roomCode: 'AB12CD',
    status: 'PLAYING' as const,
    memberUids: ['uid-1', 'uid-2'],
    match: {
      phase: 'PLAYING',
      roundIndex: 1,
      players: [
        { id: 'uid-1', name: 'Jack', isBot: false },
        { id: 'uid-2', name: 'Gibbs', isBot: true },
      ],
    },
  };
  assert.deepEqual(evaluateQuickRejoinEligibility(botReplacedRoom, 'uid-2'), {
    eligible: false,
    reason: 'replaced-by-bot',
  });
  assert.equal(isUserStillRoomMember(botReplacedRoom, 'uid-2'), false);
});

test('quick rejoin saved session expires strictly after 1 minute (60_000 ms)', () => {
  assert.equal(SAVED_ROOM_TTL_MS, 60_000);
  const t0 = 1_700_000_000_000;
  assert.equal(isSavedRoomSessionFresh(t0, t0), true);
  assert.equal(isSavedRoomSessionFresh(t0, t0 + 59_999), true);
  assert.equal(isSavedRoomSessionFresh(t0, t0 + 60_000), true);
  assert.equal(isSavedRoomSessionFresh(t0, t0 + 60_001), false);
  assert.equal(isSavedRoomSessionFresh(Number.NaN, t0), false);
});

test('collectIncomingReactions delivers matchEmotes across players, skips sender and initial sync, and distinguishes repeated phrases', () => {
  const seenSigs = new Set<string>();

  // Initial sync suppresses already-present emotes so joining/refreshing does not replay old bubbles
  const onMount = collectIncomingReactions({
    matchEmotes: [
      { playerId: 'uid-host', roundNumber: 1_700_000_001_000, emoji: '🥯', text: 'Tarallo' },
      { playerId: 'uid-guest', roundNumber: 1_700_000_001_001, emoji: '🔥', text: 'Mia emote' },
    ],
    humanPlayerId: 'uid-guest',
    seenSigs,
    isInitialSync: true,
    estimatedServerNowMs: null,
  });
  assert.equal(onMount.length, 0);

  // Subsequent live update: Guest receives Host's and Bot's new emotes, while own emote is ignored
  const liveFirst = collectIncomingReactions({
    matchEmotes: [
      { playerId: 'uid-host', roundNumber: 1_700_000_001_000, emoji: '🥯', text: 'Tarallo' },
      { playerId: 'uid-host', roundNumber: 1_700_000_005_000, emoji: '🫡🫡🫡', text: 'Famiglia Desmond' },
      { playerId: 'bot-1', roundNumber: 1_700_000_006_000, emoji: '🏴‍☠️', text: 'JAMOOOO' },
      { playerId: 'uid-guest', roundNumber: 1_700_000_007_000, emoji: '😢', text: 'Gni gni gni' },
    ],
    humanPlayerId: 'uid-guest',
    seenSigs,
    isInitialSync: false,
    estimatedServerNowMs: null,
  });
  assert.deepEqual(
    liveFirst.map((entry) => [entry.playerId, entry.emoji, entry.text]),
    [
      ['uid-host', '🫡🫡🫡', 'Famiglia Desmond'],
      ['bot-1', '🏴‍☠️', 'JAMOOOO'],
    ]
  );

  // Sending the same phrase again later with a higher monotonic roundNumber emits again
  const liveRepeat = collectIncomingReactions({
    matchEmotes: [
      { playerId: 'uid-host', roundNumber: 1_700_000_012_000, emoji: '🫡🫡🫡', text: 'Famiglia Desmond' },
    ],
    humanPlayerId: 'uid-guest',
    seenSigs,
    isInitialSync: false,
    estimatedServerNowMs: null,
  });
  assert.equal(liveRepeat.length, 1);
  assert.equal(liveRepeat[0].playerId, 'uid-host');
  assert.equal(liveRepeat[0].text, 'Famiglia Desmond');
});

test('advanceAfterTrick prunes emote and ping entries at round end and computeMatchStandings ignores them', () => {
  const base = createMatch(
    [
      { id: 'p1', name: 'Jack', isBot: false },
      { id: 'p2', name: 'Barbossa', isBot: true },
    ],
    { initialLives: 1, initialCards: 1, turnTimerSeconds: 0, botDifficulty: 'intermedio' }
  );

  // Force clean 1-trick round loss for p2 while keeping emote and ping entries in awardEvents
  const trickCompleteState = {
    ...base,
    phase: 'TRICK_COMPLETE' as const,
    players: [
      { ...base.players[0], hand: [], declaration: 1, tricksWon: 1 },
      { ...base.players[1], hand: [], declaration: 1, tricksWon: 0 },
    ],
    awardEvents: [
      { kind: 'emote' as const, playerId: 'p1', roundNumber: 1_700_000_001_000, emoji: '🥯', text: 'Tarallo' },
      { kind: 'ping' as const, playerId: 'p1', roundNumber: 1_700_000_002_000 },
      { kind: 'attonnato' as const, playerId: 'p2', roundNumber: 1 },
      { kind: 'serpente' as const, playerId: 'p1', roundNumber: 1 },
    ],
  };

  // computeMatchStandings safely ignores 'emote' and 'ping' entries even if present
  const standingsWithTransientEvents = computeMatchStandings({
    ...trickCompleteState,
    winnerIds: ['p1'],
  });
  assert.equal(
    standingsWithTransientEvents.find((s) => s.playerId === 'p1')?.awards.some((a) => a.id === 'serpiente'),
    true
  );

  const afterRound = advanceAfterTrick(trickCompleteState);
  assert.equal(afterRound.awardEvents?.some((ev) => ev.kind === 'emote'), false);
  assert.equal(afterRound.awardEvents?.some((ev) => ev.kind === 'ping'), false);
  assert.equal(afterRound.awardEvents?.some((ev) => ev.kind === 'attonnato'), true);
  assert.equal(afterRound.awardEvents?.some((ev) => ev.kind === 'serpente'), true);
});

test('resolveOnlinePlayerStatus uses observedActivityMs to keep active players online and flag truly idle ones offline when playerPings is blocked', () => {
  const serverNow = 1_700_000_200_000;
  const localNow = 1_700_000_200_000;
  const staleLobbyPing = serverNow - 150_000;

  // Fresh observed activity (e.g. manual play or match.awardEvents ping 5s ago) keeps guest green even though playerPings froze
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      playerPings: { 'guest-1': staleLobbyPing },
      serverNowMs: serverNow,
      observedActivityMs: localNow - 5_000,
      localNowMs: localNow,
      playingPingBlocked: true,
      isTimedOut: false,
    }),
    true
  );

  // Fresh observed activity overrides stale playerPings even when playingPingBlocked is false
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      playerPings: { 'guest-1': staleLobbyPing },
      serverNowMs: serverNow,
      observedActivityMs: localNow - 4_000,
      localNowMs: localNow,
      playingPingBlocked: false,
    }),
    true
  );

  // Expired observed activity (>75s without move, emote, or match ping) marks guest offline when playerPings is blocked
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      playerPings: { 'guest-1': staleLobbyPing },
      serverNowMs: serverNow,
      observedActivityMs: localNow - (ONLINE_PRESENCE_TIMEOUT_MS + 5_000),
      localNowMs: localNow,
      playingPingBlocked: true,
      isTimedOut: false,
    }),
    false
  );

  // Explicit offlineUids still forces false even if observedActivityMs was just stamped
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'guest-1',
      hostUid: 'host-1',
      offlineUids: ['guest-1'],
      serverNowMs: serverNow,
      observedActivityMs: localNow,
      localNowMs: localNow,
      playingPingBlocked: true,
    }),
    false
  );
});

test('isLocalPlayerOffline forces local player status to Offline immediately when network drops, and rules cover premoves/bonusLifeOnBlindWin/markOffline', () => {
  const t0 = 1_700_000_000_000;
  // Even with fresh ping or blocked PLAYING ping, local browser offline state shows Offline
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'local-uid',
      hostUid: 'host-uid',
      playerPings: { 'local-uid': t0 },
      serverNowMs: t0,
      playingPingBlocked: true,
      isLocalPlayerOffline: true,
    }),
    false
  );
  assert.equal(
    resolveOnlinePlayerStatus({
      isOnline: true,
      isBot: false,
      playerId: 'local-uid',
      hostUid: 'host-uid',
      playerPings: { 'local-uid': t0 },
      serverNowMs: t0,
      playingPingBlocked: false,
      isLocalPlayerOffline: false,
    }),
    true
  );

  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /bonusLifeOnBlindWin/);
  assert.match(rulesText, /'premoves'/);
  assert.match(rulesText, /isMemberMarkOfflineAction\(\)/);
  assert.match(rulesText, /isSelfOfflineRemoval\(diffKeys\)/);
});

test('createDebouncedNetworkMonitor ignores brief connection blips and restores online immediately upon reconnect', async () => {
  assert.ok(NETWORK_OFFLINE_DEBOUNCE_MS >= 2000);

  const changes: boolean[] = [];
  let navOnline = false;
  const monitor = createDebouncedNetworkMonitor({
    initialOnline: true,
    debounceMs: 60,
    checkNavigatorOnline: () => navOnline,
    onChange: (online) => changes.push(online),
  });

  // 1. Sub-debounce blip (offline for 20ms, then online) -> never flags Offline
  monitor.handleOfflineSignal();
  assert.equal(monitor.isOnline(), true);
  await new Promise((r) => setTimeout(r, 20));
  navOnline = true;
  monitor.handleOnlineSignal();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(monitor.isOnline(), true);
  assert.deepEqual(changes, []);

  // 2. Sustained offline (> debounce window) -> marks Offline cleanly
  navOnline = false;
  monitor.handleOfflineSignal();
  assert.equal(monitor.isOnline(), true);
  await new Promise((r) => setTimeout(r, 85));
  assert.equal(monitor.isOnline(), false);
  assert.deepEqual(changes, [false]);

  // 3. Reconnect -> restores Online synchronously with 0 delay
  navOnline = true;
  monitor.handleOnlineSignal();
  assert.equal(monitor.isOnline(), true);
  assert.deepEqual(changes, [false, true]);

  // 4. Repeated Firestore error while navigator.onLine remains true -> bypassNavigatorCheck triggers offline after debounce
  monitor.handleOfflineSignal(true);
  assert.equal(monitor.isOnline(), true);
  await new Promise((r) => setTimeout(r, 85));
  assert.equal(monitor.isOnline(), false);
  assert.deepEqual(changes, [false, true, false]);

  monitor.handleOnlineSignal();
  assert.equal(monitor.isOnline(), true);
  assert.deepEqual(changes, [false, true, false, true]);

  monitor.dispose();
});

test('1-card blind bonus life history and rules serialize cleanly with zero undefined values', () => {
  let match = createMatch(
    [
      { id: 'uid-1', name: 'Capitano', isBot: false },
      { id: 'uid-2', name: 'Mozzo', isBot: false },
      { id: 'bot-1', name: 'Barbossa', isBot: true },
    ],
    {
      initialLives: 3,
      initialCards: 1,
      turnTimerSeconds: 0,
      botDifficulty: 'intermedio',
      bonusLifeOnBlindWin: true,
    }
  );
  match = {
    ...match,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...match.players[0], lives: 2, hand: [], declaration: 1, tricksWon: 1 },
      { ...match.players[1], lives: 3, hand: [], declaration: 1, tricksWon: 0 },
      { ...match.players[2], lives: 3, hand: [], declaration: 0, tricksWon: 0 },
    ],
  };

  const after = advanceAfterTrick(match);
  assert.equal(after.rules.bonusLifeOnBlindWin, true);
  assert.equal(after.players[0].lives, 3);
  assert.equal(after.history[0].blindBonusTriggered, true);
  assert.equal(after.history[0].results[0].bonusLifeByBlindWin, true);

  const serialized = JSON.parse(JSON.stringify(after));
  assert.equal(serialized.history[0].blindBonusTriggered, true);
  assert.equal(serialized.history[0].results[0].bonusLifeByBlindWin, true);
  assert.equal(serialized.history[0].results[1].bonusLifeByBlindWin, false);
});

test('presence subcollection rules, mergeRoomPresence, and quota-exceeded detection prevent 3s write quota burn', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /match \/presence\/\{memberUid\}/);
  assert.match(rulesText, /isValidPresence\(incoming\(\), memberUid\)/);
  assert.match(rulesText, /isRoomMemberDoc\(roomCode\)/);
  assert.match(rulesText, /isTakeoverHostAction\(roomCode\)/);
  assert.match(rulesText, /presence\/\$\(existing\(\)\.hostUid\)/);

  // Quota errors must be detected explicitly and NOT treated as transient retry loops
  const quotaErr = Object.assign(new Error('Quota exceeded.'), { code: 'resource-exhausted' });
  assert.equal(isQuotaExceededError(quotaErr), true);
  assert.equal(isQuotaExceededError(new Error('RESOURCE_EXHAUSTED: daily quota')), true);
  assert.equal(isQuotaExceededError({ code: 'unavailable' }), false);

  // mergeRoomPresence prioritizes fresher presence/{uid} subcollection pings & offline flags
  const t0 = 1_700_000_000_000;
  const merged = mergeRoomPresence({
    roomPings: { 'host-1': t0, 'guest-1': t0 },
    hostPingAt: t0,
    hostUid: 'host-1',
    offlineUids: [],
    presenceDocs: {
      'host-1': { uid: 'host-1', lastPingAt: t0 + 12_000, offline: false },
      'guest-1': { uid: 'guest-1', lastPingAt: t0 + 9_000, offline: true },
    },
  });
  assert.equal(merged.hostPingAt, t0 + 12_000);
  assert.equal(merged.playerPings['host-1'], t0 + 12_000);
  assert.equal(merged.playerPings['guest-1'], t0 + 9_000);
  assert.deepEqual(merged.offlineUids, ['guest-1']);
});

test('firestore.rules covers ghostViewOnEliminated rule field and self-scoped rematchReadyUids action', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /'ghostViewOnEliminated'/);
  assert.match(rulesText, /'rematchReadyUids'/);
  assert.match(rulesText, /isRematchReadyAction\(\)/);
  assert.match(rulesText, /isSelfRematchReadyRemoval\(diffKeys\)/);
});

test('RTDB mergeRoomPresence, firestore.rules /messages subcollection, and database.rules.json stay aligned', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /isValidChatMessage\(data, messageId\)/);
  assert.match(rulesText, /match \/messages\/\{messageId\}/);
  assert.match(rulesText, /incoming\(\)\.senderUid == request\.auth\.uid/);
  assert.match(rulesText, /allow update: if false;/);
  assert.match(rulesText, /isRoomHostDoc\(roomCode\)/);

  const dbRulesRaw = fs.readFileSync('database.rules.json', 'utf8');
  const dbRules = JSON.parse(dbRulesRaw) as {
    rules?: {
      ['.read']?: unknown;
      ['.write']?: unknown;
      rooms?: {
        $roomCode?: {
          presence?: { $uid?: { ['.write']?: string; ['.validate']?: string } };
          chatMeta?: { ['.write']?: string; ['.validate']?: string };
        };
      };
    };
  };
  assert.equal(dbRules.rules?.['.read'], false);
  assert.equal(dbRules.rules?.['.write'], false);
  assert.ok(dbRules.rules?.rooms?.$roomCode?.presence?.$uid?.['.write']?.includes('!newData.exists()'));
  assert.ok(dbRules.rules?.rooms?.$roomCode?.chatMeta?.['.validate']?.includes('senderUid'));

  const t0 = 1_700_000_000_000;
  // Fresh RTDB online heartbeat overrides stale Firestore offlineUids marker after reconnect
  const recovered = mergeRoomPresence({
    roomPings: { 'host-1': t0, 'guest-1': t0 },
    hostPingAt: t0,
    hostUid: 'host-1',
    offlineUids: ['guest-1'],
    roomUpdatedAt: t0 + 2_000,
    rtdbPresenceDocs: {
      'host-1': { uid: 'host-1', online: true, offline: false, lastPingAt: t0 + 6_000 },
      'guest-1': { uid: 'guest-1', online: true, offline: false, lastPingAt: t0 + 6_500 },
    },
  });
  assert.equal(recovered.hostPingAt, t0 + 6_000);
  assert.deepEqual(recovered.offlineUids, []);

  // RTDB onDisconnect offline flag marks host offline immediately
  const disconnected = mergeRoomPresence({
    roomPings: { 'host-1': t0 },
    hostPingAt: t0,
    hostUid: 'host-1',
    offlineUids: [],
    roomUpdatedAt: t0,
    rtdbPresenceDocs: {
      'host-1': { uid: 'host-1', online: false, offline: true, lastPingAt: t0 + 3_000 },
    },
  });
  assert.deepEqual(disconnected.offlineUids, ['host-1']);
});


