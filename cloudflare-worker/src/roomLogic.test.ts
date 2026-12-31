import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BISCA_RULES, getForbiddenDeclaration } from '../../src/games/bisca/biscaEngine';
import { getBotDifficultyElo } from '../../src/services/accountProtocol';
import {
  applyClientAction,
  applyRecordedMatchEloUpdates,
  BID_PAUSE_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  buildClientRoomSnapshot,
  buildOnlineMatchScoringPayload,
  buildSoloAbandonPenaltyPayload,
  buildUnrankedOnlineOfflineStatsPayload,
  captureRoomAlertState,
  createInitialRoomState,
  EMPTY_ROOM_CLEANUP_MS,
  evaluateRejoinStatus,
  evaluateRoomPollStatus,
  evaluateRoomPushAlerts,
  findStaleConnectedUids,
  getNextScheduledAlarmMs,
  getRoomMemberDisplayName,
  handleMemberConnected,
  handleMemberDisconnected,
  HEARTBEAT_PROBE_MS,
  HEARTBEAT_STALE_MS,
  HOST_DISCONNECT_FAILOVER_MS,
  HOST_STALE_FAILOVER_MS,
  IDLE_ROOM_TTL_MS,
  isRoomHibernatablePhase,
  isValidFcmToken,
  joinOrRejoinRoom,
  MAX_DIRTY_PERSIST_INTERVAL_MS,
  MAX_HUMAN_REACTIONS_PER_HAND,
  NUDGE_COOLDOWN_MS,
  NUDGE_ELIGIBLE_AFTER_MS,
  PREMOVE_ACTION_DELAY_MS,
  processServerAlarmTick,
  sanitizeMatchForViewer,
  shouldPersistRoomCheckpoint,
  verifyMemberToken,
} from './roomLogic';
import { parseFcmServiceAccount } from './fcm';
import { biscaServerAdapter } from './games/biscaAdapter';
import { briscolaServerAdapter } from './games/briscolaAdapter';
import { tressetteServerAdapter } from './games/tressetteAdapter';
import { getServerGameAdapter, isServerGameRegistered } from './games/registry';
import {
  extractBearerToken,
  extractWsSubprotocolToken,
  isOriginAllowed,
} from './security';

describe('Cloudflare Worker security helpers', () => {
  it('enforces strict CORS origin allowlist', () => {
    assert.equal(isOriginAllowed('https://biscahub.ai.studio'), true);
    assert.equal(
      isOriginAllowed('https://ais-pre-njisdsqgo5exmlqk2e3rxa-267297260159.europe-west2.run.app'),
      true
    );
    assert.equal(isOriginAllowed('http://localhost:3000'), true);
    assert.equal(isOriginAllowed('capacitor://localhost'), true);
    // Wildcards on run.app, ai.studio, workers.dev are strictly rejected
    assert.equal(isOriginAllowed('https://preview-123.run.app'), false);
    assert.equal(isOriginAllowed('https://evil.ai.studio'), false);
    assert.equal(isOriginAllowed('https://biscahub-realtime.example.workers.dev'), false);
    assert.equal(isOriginAllowed('https://evil.example.com'), false);
    assert.equal(isOriginAllowed(null), false);
    assert.equal(
      isOriginAllowed('https://custom.biscahub.it', 'https://custom.biscahub.it'),
      true
    );
  });

  it('extracts WebSocket subprotocol token and Bearer token cleanly', () => {
    const validHex = 'a'.repeat(48);
    const ws = extractWsSubprotocolToken(`biscahub-v1, token.${validHex}`, 'biscahub-v1');
    assert.equal(ws.acceptedProtocol, 'biscahub-v1');
    assert.equal(ws.token, validHex);

    const invalidWs = extractWsSubprotocolToken('biscahub-v1, token.not-hex!', 'biscahub-v1');
    assert.equal(invalidWs.token, null);

    assert.equal(extractBearerToken(`Bearer ${validHex}`), validHex);
    assert.equal(extractBearerToken('Bearer short'), null);
  });
});

describe('Cloudflare Worker room lifecycle & lobby rules', () => {
  it('creates a room, joins a guest, rejects duplicate names, and supports bot addition & kick', () => {
    const t0 = 1_700_000_000_000;
    const { state, sessionToken: hostToken } = createInitialRoomState({
      roomCode: 'PIRATA',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano Jack',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });

    assert.equal(verifyMemberToken(state, 'pirate_host_0001', hostToken), true);
    assert.equal(verifyMemberToken(state, 'pirate_host_0001', '0'.repeat(48)), false);

    // Duplicate name rejected
    const dup = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: '  capitano   jack ',
      nowMs: t0 + 100,
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_NAME');

    // Valid join succeeds
    const joined = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Elizabeth',
      nowMs: t0 + 200,
    });
    assert.equal(joined.ok, true);
    if (!joined.ok) return;
    assert.equal(verifyMemberToken(state, 'pirate_guest_0002', joined.sessionToken), true);
    assert.equal(state.lobbyPlayers.length, 2);

    // Non-host cannot add bot or change rules
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    const guestBotTry = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'add_bot' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(guestBotTry.ok, false);

    // Host adds Pintel, then next auto-bot MUST be Ragetti!
    const addPintel = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Pintel' },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(addPintel.ok, true);

    const addNext = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot' },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(addNext.ok, true);
    assert.equal(state.lobbyPlayers[state.lobbyPlayers.length - 1].name, 'Ragetti');

    // Strike 1: host kicks guest -> token revoked, NOT permanently banned, quick-rejoin works
    const kick1 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'remove_player', targetId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: t0 + 600,
    });
    assert.equal(kick1.ok, true);
    if (kick1.ok) {
      assert.equal(kick1.kickedUid, 'pirate_guest_0002');
      assert.equal(kick1.kickedCanRejoin, true);
      assert.equal(kick1.kickedCount, 1);
    }
    assert.equal(verifyMemberToken(state, 'pirate_guest_0002', joined.sessionToken), false);
    assert.equal(evaluateRejoinStatus(state, 'pirate_guest_0002').eligible, true);

    const rejoinAfterKick1 = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Elizabeth',
      nowMs: t0 + 650,
    });
    assert.equal(rejoinAfterKick1.ok, true);

    // Voluntary leave from lobby -> quick-rejoin still works while lobby stays open
    const leaveRes = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'leave_room' },
      connectedUids: connected,
      nowMs: t0 + 680,
    });
    assert.equal(leaveRes.ok, true);
    assert.equal(evaluateRejoinStatus(state, 'pirate_guest_0002').eligible, true);
    const rejoinAfterLeave = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Elizabeth',
      nowMs: t0 + 700,
    });
    assert.equal(rejoinAfterLeave.ok, true);

    // Strike 2: host kicks guest again -> still allowed to rejoin
    const kick2 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'remove_player', targetId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: t0 + 750,
    });
    assert.equal(kick2.ok, true);
    if (kick2.ok) {
      assert.equal(kick2.kickedCanRejoin, true);
      assert.equal(kick2.kickedCount, 2);
    }
    assert.equal(evaluateRejoinStatus(state, 'pirate_guest_0002').eligible, true);
    const rejoinAfterKick2 = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Elizabeth',
      nowMs: t0 + 800,
    });
    assert.equal(rejoinAfterKick2.ok, true);

    // Strike 3: 3rd kick from the same lobby -> permanently banned from rejoining
    const kick3 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'remove_player', targetId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: t0 + 850,
    });
    assert.equal(kick3.ok, true);
    if (kick3.ok) {
      assert.equal(kick3.kickedCanRejoin, false);
      assert.equal(kick3.kickedCount, 3);
    }
    const rejoinAfterKick3 = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Elizabeth',
      nowMs: t0 + 900,
    });
    assert.equal(rejoinAfterKick3.ok, false);
    if (!rejoinAfterKick3.ok) assert.equal(rejoinAfterKick3.code, 'KICKED');
    assert.equal(evaluateRejoinStatus(state, 'pirate_guest_0002').reason, 'kicked');
  });

  it('auto-transfers host on disconnect after 8s and cleans up empty rooms after 10m', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'HOST01',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Guest', nowMs: t0 + 100 });

    // Host drops cleanly while guest remains connected -> 15s failover
    assert.equal(HOST_DISCONNECT_FAILOVER_MS, 15_000);
    assert.equal(HOST_STALE_FAILOVER_MS, 10_000);
    const remaining = new Set(['pirate_guest_0002']);
    handleMemberDisconnected(state, 'pirate_host_0001', remaining, t0 + 1_000);
    assert.equal(state.offlineUids.includes('pirate_host_0001'), true);
    assert.equal(state.hostFailoverAt, t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS);

    // Tick before 15s failover deadline -> still original host
    const earlyTick = processServerAlarmTick(
      state,
      remaining,
      t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS - 1_000
    );
    assert.equal(earlyTick.state?.hostUid, 'pirate_host_0001');

    // Tick after 15s failover deadline -> guest promoted to host
    const failoverTick = processServerAlarmTick(
      state,
      remaining,
      t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS + 500
    );
    assert.equal(failoverTick.changed, true);
    assert.equal(failoverTick.state?.hostUid, 'pirate_guest_0002');

    // Reconnect original host and verify stale heartbeat drop uses 10s post-stale failover (12s + 10s total)
    handleMemberConnected(state, 'pirate_host_0001', t0 + 20_000);
    const remainingOrig = new Set(['pirate_host_0001']);
    handleMemberDisconnected(
      state,
      'pirate_guest_0002',
      remainingOrig,
      t0 + 20_000 + HEARTBEAT_STALE_MS,
      HOST_STALE_FAILOVER_MS
    );
    assert.equal(state.hostFailoverAt, t0 + 20_000 + HEARTBEAT_STALE_MS + HOST_STALE_FAILOVER_MS);
    const beforeStaleFailover = processServerAlarmTick(
      state,
      remainingOrig,
      t0 + 20_000 + HEARTBEAT_STALE_MS + HOST_STALE_FAILOVER_MS - 1
    );
    assert.equal(beforeStaleFailover.state?.hostUid, 'pirate_guest_0002');
    const atStaleFailover = processServerAlarmTick(
      state,
      remainingOrig,
      t0 + 20_000 + HEARTBEAT_STALE_MS + HOST_STALE_FAILOVER_MS
    );
    assert.equal(atStaleFailover.changed, true);
    assert.equal(atStaleFailover.state?.hostUid, 'pirate_host_0001');

    // Last connected player drops -> empty room cleaned up after 10 minutes
    const emptySet = new Set<string>();
    handleMemberDisconnected(state, 'pirate_host_0001', emptySet, t0 + 50_000);
    const cleanupTick = processServerAlarmTick(
      state,
      emptySet,
      t0 + 50_000 + EMPTY_ROOM_CLEANUP_MS + 1
    );
    assert.equal(cleanupTick.state, null);
  });
});

describe('Anti-cheat projection & full server-authoritative match flow', () => {
  it('masks opponents hands in normal rounds and masks own hand in blind round except Asso di Denari on own turn', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'SAFE99',
      hostUid: 'pirate_host_0001',
      hostName: 'Alice',
      rules: { ...DEFAULT_BISCA_RULES, initialCards: 3, ghostViewOnEliminated: true },
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Bob', nowMs: t0 + 50 });

    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(startRes.ok, true);
    assert.ok(state.match);

    // Normal 3-card round: Alice sees own cards, Bob's cards are masked
    const aliceView = sanitizeMatchForViewer(state.match, 'pirate_host_0001');
    const aliceSeat = aliceView.players.find((p) => p.id === 'pirate_host_0001')!;
    const bobSeatInAliceView = aliceView.players.find((p) => p.id === 'pirate_guest_0002')!;
    assert.equal(aliceSeat.hand.every((c) => !c.id.startsWith('hidden-')), true);
    assert.equal(bobSeatInAliceView.hand.every((c) => c.id.startsWith('hidden-')), true);

    // Simulate 1-card blind round
    const blindMatch = structuredClone(state.match);
    blindMatch.roundSequence = [1];
    blindMatch.roundIndex = 0;
    blindMatch.phase = 'PLAYING';
    const aliceIdx = blindMatch.players.findIndex((p) => p.id === 'pirate_host_0001');
    const bobIdx = blindMatch.players.findIndex((p) => p.id === 'pirate_guest_0002');
    blindMatch.players[aliceIdx].hand = [{ id: 'coppe-5', suit: 'coppe', rank: 5 }];
    blindMatch.players[bobIdx].hand = [{ id: 'denari-1', suit: 'denari', rank: 1 }];
    blindMatch.turnIndex = bobIdx;

    // Alice sees Bob's real card, her own card is hidden
    const blindAliceView = sanitizeMatchForViewer(blindMatch, 'pirate_host_0001');
    assert.equal(blindAliceView.players[aliceIdx].hand[0].id.startsWith('hidden-'), true);
    assert.equal(blindAliceView.players[bobIdx].hand[0].id, 'denari-1');

    // Bob has Asso di Denari AND it's Bob's turn -> revealed for MAX/MIN choice!
    const blindBobView = sanitizeMatchForViewer(blindMatch, 'pirate_guest_0002');
    assert.equal(blindBobView.players[bobIdx].hand[0].id, 'denari-1');
    assert.equal(blindBobView.players[aliceIdx].hand[0].id, 'coppe-5');

    // Vista Fantasma: eliminated player sees everyone's real hands
    const ghostMatch = structuredClone(state.match);
    ghostMatch.players[aliceIdx].eliminated = true;
    const ghostView = sanitizeMatchForViewer(ghostMatch, 'pirate_host_0001');
    assert.equal(
      ghostView.players.every((p) => p.hand.every((c) => !c.id.startsWith('hidden-'))),
      true
    );
  });

  it('runs 5s bid pause, bot turns, locked premove execution, and chat cooldown', () => {
    let now = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'GAME42',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      rules: { ...DEFAULT_BISCA_RULES, initialCards: 3, turnTimerSeconds: 15 },
      nowMs: now,
    });
    const connected = new Set(['pirate_host_0001']);
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: now + 10,
    });

    // Test Live Chat: 3-message burst allowed, 4th triggers COOLDOWN, server resolves replyToId & reactions
    const chat1 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Tutti a bordo!' },
      connectedUids: connected,
      nowMs: now + 20,
    });
    assert.equal(chat1.ok, true);
    const chat1Id = chat1.ok ? chat1.newChatMessage?.id : undefined;
    if (chat1.ok) assert.equal(chat1.newChatMessage?.text, 'Tutti a bordo!');
    assert.ok(chat1Id);

    const chat2 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Salpiamo subito!', replyToId: chat1Id },
      connectedUids: connected,
      nowMs: now + 200,
    });
    assert.equal(chat2.ok, true);
    if (chat2.ok) {
      assert.equal(chat2.newChatMessage?.replyTo?.id, chat1Id);
      assert.equal(chat2.newChatMessage?.replyTo?.text, 'Tutti a bordo!');
    }

    const chat3 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Terzo rapido!', replyToId: 'non-existent-id' },
      connectedUids: connected,
      nowMs: now + 400,
    });
    assert.equal(chat3.ok, true);
    if (chat3.ok) {
      assert.equal(chat3.newChatMessage?.replyTo, undefined);
    }

    const chatCooldown = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Quarto troppo veloce!' },
      connectedUids: connected,
      nowMs: now + 500,
    });
    assert.equal(chatCooldown.ok, false);
    if (!chatCooldown.ok) assert.equal(chatCooldown.code, 'COOLDOWN');

    // Message reaction: add ❤️, swap to 🤡, remove 🤡, and reject invalid emoji
    const reactAdd = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'react_chat', messageId: chat1Id, emoji: '❤️' },
      connectedUids: connected,
      nowMs: now + 520,
    });
    assert.equal(reactAdd.ok, true);
    if (reactAdd.ok) {
      assert.deepEqual(reactAdd.updatedChatReaction?.reactions, { '❤️': ['pirate_host_0001'] });
    }

    const reactSwap = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'react_chat', messageId: chat1Id, emoji: '🤡' },
      connectedUids: connected,
      nowMs: now + 540,
    });
    assert.equal(reactSwap.ok, true);
    if (reactSwap.ok) {
      assert.deepEqual(reactSwap.updatedChatReaction?.reactions, { '🤡': ['pirate_host_0001'] });
    }

    const reactInvalid = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'react_chat', messageId: chat1Id, emoji: '🚀' },
      connectedUids: connected,
      nowMs: now + 560,
    });
    assert.equal(reactInvalid.ok, false);

    // Start 2-player match (human + bot)
    now += 3_000;
    const start = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: now,
    });
    assert.equal(start.ok, true);
    assert.ok(state.match);
    assert.equal(state.match.phase, 'BIDDING');

    // Drive bidding phase (human bids valid value, server alarm drives bot bid)
    for (let step = 0; step < 6 && state.match.phase === 'BIDDING'; step++) {
      const actor = state.match.players[state.match.turnIndex];
      if (actor.isBot) {
        now += BOT_ACTION_DELAY_MS + 50;
        const tick = processServerAlarmTick(state, connected, now);
        assert.equal(tick.changed, true);
      } else {
        const forbidden =
          state.match.players.filter((p) => p.declaration === null).length === 1
            ? 3 - state.match.players.reduce((s, p) => s + (p.declaration ?? 0), 0)
            : -1;
        const bidVal = forbidden === 1 ? 0 : 1;
        now += 100;
        const bidRes = applyClientAction({
          state,
          uid: actor.id,
          msg: {
            type: 'bid',
            value: bidVal,
            roundIndex: state.match.roundIndex,
            turnIndex: state.match.turnIndex,
          },
          connectedUids: connected,
          nowMs: now,
        });
        assert.equal(bidRes.ok, true);
      }
    }

    assert.equal(state.match.phase, 'PLAYING');
    // 5s bid pause banner must be active!
    assert.ok(state.bidPauseUntil !== null && state.bidPauseUntil > now);

    // If bot is first to play, human can lock a premove during the pause, and server executes it after bot plays
    const humanSeat = state.match.players.find((p) => p.id === 'pirate_host_0001')!;
    const firstActor = state.match.players[state.match.turnIndex];
    if (firstActor.isBot) {
      const premoveCard = humanSeat.hand[0];
      const pmRes = applyClientAction({
        state,
        uid: humanSeat.id,
        msg: {
          type: 'set_premove',
          cardId: premoveCard.id,
          roundIndex: state.match.roundIndex,
        },
        connectedUids: connected,
        nowMs: now + 500,
      });
      assert.equal(pmRes.ok, true);
      assert.equal((state.match.premoves ?? []).length, 1);

      // Advance past 5s pause
      now += BID_PAUSE_DURATION_MS + 100;
      processServerAlarmTick(state, connected, now);
      // Bot plays
      now += BOT_ACTION_DELAY_MS + 50;
      processServerAlarmTick(state, connected, now);
      // Human premove auto-executes on server!
      now += PREMOVE_ACTION_DELAY_MS + 50;
      processServerAlarmTick(state, connected, now);
      assert.equal(state.match.phase, 'TRICK_COMPLETE');
    }

    // Snapshot builds cleanly with connected user online
    handleMemberConnected(state, 'pirate_host_0001', now);
    const snap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, now);
    assert.equal(snap.offlineUids.includes('pirate_host_0001'), false);
    assert.equal(snap.roomCode, 'GAME42');
    assert.equal(state.gameType, 'bisca');
    assert.equal(snap.gameType, 'bisca');
    // Rooms persisted before multi-game support (no gameType) are exposed as Bisca
    const legacyState = { ...state, gameType: undefined };
    assert.equal(buildClientRoomSnapshot(legacyState, 'pirate_host_0001', connected, now).gameType, 'bisca');
  });

  it('hibernates heartbeat alarms in LOBBY/GAME_OVER and keeps snappy 12s heartbeat eviction during active PLAYING', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'PING99',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    const joined = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Guest',
      nowMs: t0 + 100,
    });
    assert.equal(joined.ok, true);

    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    handleMemberConnected(state, 'pirate_host_0001', t0 + 200);
    handleMemberConnected(state, 'pirate_guest_0002', t0 + 200);

    const liveness = new Map([
      ['pirate_host_0001', { lastSeenAt: t0 + 200 }],
      ['pirate_guest_0002', { lastSeenAt: t0 + 200 }],
    ]);

    // In LOBBY, modular hibernation skips 12s heartbeat alarms and only schedules the idle TTL alarm
    assert.equal(isRoomHibernatablePhase(state), true);
    assert.equal(getNextScheduledAlarmMs(state, connected, liveness), state.updatedAt + IDLE_ROOM_TTL_MS);

    // Start the match -> active gameplay disables hibernation and immediately schedules 12s heartbeat eviction
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(startRes.ok, true);
    assert.equal(isRoomHibernatablePhase(state), false);
    assert.equal(getNextScheduledAlarmMs(state, connected, liveness), t0 + 200 + HEARTBEAT_STALE_MS);
    assert.equal(HEARTBEAT_PROBE_MS, HEARTBEAT_STALE_MS);

    // Host pings within the 12s window; just before 12s neither player is stale
    state.playerPings['pirate_host_0001'] = t0 + 200 + HEARTBEAT_STALE_MS - 1_000;
    assert.deepEqual(
      findStaleConnectedUids(state, connected, t0 + 200 + HEARTBEAT_STALE_MS - 1),
      []
    );

    // At +12s (HEARTBEAT_STALE_MS), silent guest is detected as stale while host remains healthy
    const stale = findStaleConnectedUids(state, connected, t0 + 200 + HEARTBEAT_STALE_MS);
    assert.deepEqual(stale, ['pirate_guest_0002']);

    // Evicting stale socket marks guest offline immediately in snapshot
    connected.delete('pirate_guest_0002');
    const changed = handleMemberDisconnected(
      state,
      'pirate_guest_0002',
      connected,
      t0 + 200 + HEARTBEAT_STALE_MS
    );
    assert.equal(changed, true);
    const snap = buildClientRoomSnapshot(
      state,
      'pirate_host_0001',
      connected,
      t0 + 200 + HEARTBEAT_STALE_MS
    );
    assert.equal(snap.offlineUids.includes('pirate_guest_0002'), true);
    assert.equal(snap.offlineUids.includes('pirate_host_0001'), false);

    // Once match reaches GAME_OVER, modular hibernation re-engages (skips 12s heartbeat alarms)
    state.match!.phase = 'GAME_OVER';
    assert.equal(isRoomHibernatablePhase(state), true);
    const gameOverAlarm = getNextScheduledAlarmMs(state, new Set(['pirate_host_0001']), liveness);
    assert.ok(
      gameOverAlarm === null || gameOverAlarm >= state.updatedAt + IDLE_ROOM_TTL_MS,
      `expected GAME_OVER alarm to skip 12s heartbeat, got ${gameOverAlarm}`
    );
  });

  it('marks guest offline on voluntary mid-game leave and keeps Rientra eligible to reclaim seat', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'LEAVE7',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Amico',
      nowMs: t0 + 100,
    });

    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(startRes.ok, true);
    assert.equal(state.status, 'PLAYING');

    // Guest voluntarily leaves table during active match
    const leaveRes = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'leave_game' },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(leaveRes.ok, true);
    if (leaveRes.ok) {
      assert.equal(leaveRes.broadcastState, true);
    }

    // Server closes leaving socket and excludes it when building broadcast snapshot
    connected.delete('pirate_guest_0002');
    const hostSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 500);
    assert.equal(hostSnap.offlineUids.includes('pirate_guest_0002'), true);
    assert.equal(hostSnap.offlineUids.includes('pirate_host_0001'), false);

    // Quick rejoin stays eligible while seat is still human
    const rejoinCheck = evaluateRejoinStatus(state, 'pirate_guest_0002');
    assert.equal(rejoinCheck.eligible, true);
    if (rejoinCheck.eligible) {
      assert.equal(rejoinCheck.status, 'PLAYING');
      assert.equal(rejoinCheck.playerName, 'Amico');
    }

    // Reclaiming seat via Rientra (without previous in-memory token) succeeds and clears offline status
    const rejoinRes = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Amico',
      nowMs: t0 + 2_000,
    });
    assert.equal(rejoinRes.ok, true);
    connected.add('pirate_guest_0002');
    const afterRejoinSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 2_000);
    assert.equal(afterRejoinSnap.offlineUids.includes('pirate_guest_0002'), false);
  });

  it('transfers host in PLAYING after HOST_DISCONNECT_FAILOVER_MS, skips bot-converted seats, and handles late-reconnecting guests', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'HOST99',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Guest2', nowMs: t0 + 50 });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0003', playerName: 'Guest3', nowMs: t0 + 60 });

    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002', 'pirate_guest_0003']);
    const started = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(started.ok, true);

    // Guest2 disconnects, then host converts Guest2 to a bot during match
    connected.delete('pirate_guest_0002');
    handleMemberDisconnected(state, 'pirate_guest_0002', connected, t0 + 150);
    const converted = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(converted.ok, true);

    // Host disconnects during active match -> failover scheduled at +5s
    connected.delete('pirate_host_0001');
    const hostDropped = handleMemberDisconnected(state, 'pirate_host_0001', connected, t0 + 1_000);
    assert.equal(hostDropped, true);
    assert.equal(state.hostFailoverAt, t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS);

    // Early claim_host before 5s grace window must NOT steal host prematurely
    const earlyClaim = applyClientAction({
      state,
      uid: 'pirate_guest_0003',
      msg: { type: 'claim_host' },
      connectedUids: connected,
      nowMs: t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS - 500,
    });
    assert.equal(earlyClaim.ok, true);
    assert.equal(state.hostUid, 'pirate_host_0001');

    // After 5s grace, alarm promotes Guest3 (skipping bot-converted Guest2!)
    const tick = processServerAlarmTick(
      state,
      connected,
      t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS
    );
    assert.equal(tick.changed, true);
    assert.equal(state.hostUid, 'pirate_guest_0003');

    // Now test late-reconnecting guest when host dropped while everyone else was offline
    connected.delete('pirate_guest_0003');
    connected.delete('pirate_guest_0002');
    handleMemberDisconnected(state, 'pirate_guest_0003', connected, t0 + 20_000);
    assert.equal(state.hostFailoverAt, null);

    // Original host (now a human seat) reconnects while new host (Guest3) is still offline
    handleMemberConnected(state, 'pirate_host_0001', t0 + 22_000);
    assert.equal(state.hostFailoverAt, t0 + 22_000 + HOST_DISCONNECT_FAILOVER_MS);
  });

  it('schedules stale eviction alarm for ghost members who joined via HTTP without opening a WebSocket', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'GHOST1',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_ghost_0002', playerName: 'Ghost', nowMs: t0 + 100 });

    // Only host opened WS; ghost never opened WS
    const connected = new Set(['pirate_host_0001']);
    const liveness = new Map([['pirate_host_0001', { lastSeenAt: t0 + 5_000 }]]);
    const nextAlarm = getNextScheduledAlarmMs(state, connected, liveness);
    assert.equal(nextAlarm, t0 + 100 + HEARTBEAT_STALE_MS);
  });

  it('evaluates FCM push alerts on match start (without duplicating first-bid) and on turn transitions, keeping tokens private', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'PUSH88',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Guest', nowMs: t0 + 100 });

    const hostToken = 'fcm_host_token_' + 'a'.repeat(40);
    const guestToken = 'fcm_guest_token_' + 'b'.repeat(40);
    assert.equal(isValidFcmToken(hostToken), true);
    assert.equal(isValidFcmToken('short'), false);
    assert.equal(isValidFcmToken('bad token with spaces ' + 'c'.repeat(30)), false);

    state.pushTokens = {
      pirate_host_0001: hostToken,
      pirate_guest_0002: guestToken,
    };

    // Client snapshot must NEVER expose private push tokens
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    const snap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 150) as unknown as Record<string, unknown>;
    assert.equal('pushTokens' in snap, false);

    // Match start: guest receives match_start ONLY (never duplicate turn_bid even if guest bids first), host (actor) receives none
    const beforeStart = captureRoomAlertState(state, t0 + 150);
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(startRes.ok, true);
    const startAlerts = evaluateRoomPushAlerts({
      prev: beforeStart,
      nextState: state,
      actorUid: 'pirate_host_0001',
      nowMs: t0 + 200,
    });
    assert.equal(startAlerts.length, 1);
    assert.equal(startAlerts[0].uid, 'pirate_guest_0002');
    assert.equal(startAlerts[0].eventType, 'match_start');
    assert.equal(startAlerts[0].eventKey, `match_start:${state.roomCode}`);
    assert.equal(startAlerts[0].token, guestToken);

    // Active bidder submits bid -> next bidder receives turn_bid alert
    assert.ok(state.match);
    const firstBidderUid = state.match.players[state.match.turnIndex].id;
    const secondBidderUid = state.match.players[(state.match.turnIndex + 1) % state.match.players.length].id;
    const beforeBid = captureRoomAlertState(state, t0 + 250);
    const bidRes = applyClientAction({
      state,
      uid: firstBidderUid,
      msg: {
        type: 'bid',
        value: 0,
        roundIndex: state.match.roundIndex,
        turnIndex: state.match.turnIndex,
      },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(bidRes.ok, true);
    const bidAlerts = evaluateRoomPushAlerts({
      prev: beforeBid,
      nextState: state,
      actorUid: firstBidderUid,
      nowMs: t0 + 300,
    });
    assert.equal(bidAlerts.length, 1);
    assert.equal(bidAlerts[0].uid, secondBidderUid);
    assert.equal(bidAlerts[0].eventType, 'turn_bid');
    assert.equal(bidAlerts[0].body, 'Quanti anni sull’Olandese betti?');
    assert.equal(
      bidAlerts[0].eventKey,
      `turn_bid:${state.roomCode}:r${state.match.roundIndex}:t${state.match.turnIndex}`
    );

    // Second bidder completes bidding -> enters 5s bid pause (no turn_play alert yet)
    const beforeLastBid = captureRoomAlertState(state, t0 + 350);
    const lastBidRes = applyClientAction({
      state,
      uid: secondBidderUid,
      msg: {
        type: 'bid',
        value: 1,
        roundIndex: state.match.roundIndex,
        turnIndex: state.match.turnIndex,
      },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(lastBidRes.ok, true);
    assert.ok(state.bidPauseUntil !== null);
    const duringPauseAlerts = evaluateRoomPushAlerts({
      prev: beforeLastBid,
      nextState: state,
      actorUid: secondBidderUid,
      nowMs: t0 + 400,
    });
    assert.equal(duringPauseAlerts.length, 0);

    // Alarm clears expired 5s bid pause -> sends exactly one turn_play alert with eventKey
    const pauseEndMs = state.bidPauseUntil! + 10;
    const beforePauseEnd = captureRoomAlertState(state, pauseEndMs);
    const pauseTick = processServerAlarmTick(state, connected, pauseEndMs);
    assert.equal(pauseTick.changed, true);
    assert.equal(state.bidPauseUntil, null);
    const afterPauseAlerts = evaluateRoomPushAlerts({
      prev: beforePauseEnd,
      nextState: state,
      actorUid: null,
      nowMs: pauseEndMs,
    });
    assert.equal(afterPauseAlerts.length, 1);
    assert.equal(afterPauseAlerts[0].eventType, 'turn_play');
    assert.equal(
      afterPauseAlerts[0].eventKey,
      `turn_play:${state.roomCode}:r${state.match.roundIndex}:p0:t${state.match.turnIndex}`
    );

    // Leaving room deletes user's push token
    applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'leave_room' },
      connectedUids: connected,
      nowMs: pauseEndMs + 100,
    });
    assert.equal(state.pushTokens?.['pirate_guest_0002'], undefined);
  });

  it('validates Firebase service account JSON strictly in parseFcmServiceAccount', () => {
    assert.equal(parseFcmServiceAccount(undefined), null);
    assert.equal(parseFcmServiceAccount('not-json'), null);
    assert.equal(parseFcmServiceAccount(JSON.stringify({ project_id: 'demo' })), null);
    const valid = parseFcmServiceAccount(
      JSON.stringify({
        project_id: 'biscahub-prod',
        client_email: 'firebase-adminsdk@biscahub-prod.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
      })
    );
    assert.ok(valid);
    assert.equal(valid.project_id, 'biscahub-prod');
  });

  it('prevents seat hijacking without reclaimSecret, preserves turn timer on premove, and enforces convert_to_bot', () => {
    const t0 = 1_700_000_000_000;
    const hostSecret = 'a'.repeat(48);
    const guestSecret = 'b'.repeat(48);
    const attackerSecret = 'c'.repeat(48);

    const { state } = createInitialRoomState({
      roomCode: 'SEC777',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      rules: { ...DEFAULT_BISCA_RULES, turnTimerSeconds: 20 },
      reclaimSecret: hostSecret,
      nowMs: t0,
    });
    const guestJoin = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      reclaimSecret: guestSecret,
      nowMs: t0 + 50,
    });
    assert.equal(guestJoin.ok, true);

    // Attacker trying to hijack guest's seat by uid with wrong secret MUST be rejected
    const hijack = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      reclaimSecret: attackerSecret,
      nowMs: t0 + 100,
    });
    assert.equal(hijack.ok, false);
    if (!hijack.ok) {
      assert.equal(hijack.code, 'UNAUTHORIZED');
    }

    // Legitimate guest reclaiming with matching reclaimSecret succeeds
    const validReclaim = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      reclaimSecret: guestSecret,
      nowMs: t0 + 150,
    });
    assert.equal(validReclaim.ok, true);

    // Register push token for guest so we can verify convert_to_bot clears it
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);
    state.pushTokens = {
      pirate_guest_0002: 'fcm_guest_token_' + 'x'.repeat(40),
    };
    assert.ok(state.pushTokens?.['pirate_guest_0002']);

    // Start match and finish bidding to reach PLAYING
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.ok(state.match);

    // Complete bidding for both humans
    const b1 = state.match.players[state.match.turnIndex].id;
    applyClientAction({
      state,
      uid: b1,
      msg: { type: 'bid', value: 0, roundIndex: state.match.roundIndex, turnIndex: state.match.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    const b2 = state.match.players[state.match.turnIndex].id;
    applyClientAction({
      state,
      uid: b2,
      msg: { type: 'bid', value: 1, roundIndex: state.match.roundIndex, turnIndex: state.match.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    const playStartMs = state.bidPauseUntil! + 10;
    processServerAlarmTick(state, connected, playStartMs);
    assert.equal(state.match.phase, 'PLAYING');
    const deadlineBeforePremove = state.turnDeadlineAt;
    assert.ok(deadlineBeforePremove !== null);

    // Non-active human sets premove -> turnDeadlineAt must NOT reset
    const activeUid = state.match.players[state.match.turnIndex].id;
    const waitingUid = activeUid === 'pirate_host_0001' ? 'pirate_guest_0002' : 'pirate_host_0001';
    const waitingPlayer = state.match.players.find((p) => p.id === waitingUid)!;
    const premoveRes = applyClientAction({
      state,
      uid: waitingUid,
      msg: { type: 'set_premove', cardId: waitingPlayer.hand[0].id, expectedRound: state.match.roundIndex },
      connectedUids: connected,
      nowMs: playStartMs + 3_000,
    });
    assert.equal(premoveRes.ok, true);
    assert.equal(state.turnDeadlineAt, deadlineBeforePremove);

    // Trying to convert an ONLINE guest to bot must be rejected
    const rejectOnlineConv = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: playStartMs + 3_500,
    });
    assert.equal(rejectOnlineConv.ok, false);

    // Once guest goes offline, convert guest to bot -> push token deleted, hand hidden from converted uid, and actions rejected
    connected.delete('pirate_guest_0002');
    handleMemberDisconnected(state, 'pirate_guest_0002', connected, playStartMs + 3_800);
    const convRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: playStartMs + 4_000,
    });
    assert.equal(convRes.ok, true);
    if (convRes.ok) {
      assert.equal(convRes.convertedUid, 'pirate_guest_0002');
    }
    assert.equal(state.pushTokens?.['pirate_guest_0002'], undefined);
    const convertedView = sanitizeMatchForViewer(state.match, 'pirate_guest_0002');
    const guestInView = convertedView.players.find((p) => p.id === 'pirate_guest_0002')!;
    assert.equal(guestInView.hand.every((c) => c.id.startsWith('hidden-')), true);
  });

  it('allows up to 3 human quick reactions per round and supports Suona la Campana (nudge_turn) with 10s delay and 10s cooldown', () => {
    assert.equal(NUDGE_ELIGIBLE_AFTER_MS, 10_000);
    assert.equal(NUDGE_COOLDOWN_MS, 10_000);
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'BELL88',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Ciurma', nowMs: t0 + 50 });
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);

    // Register FCM tokens for both players to verify turn_nudge push dispatch
    state.pushTokens = {
      pirate_host_0001: 'fcm_host_token_' + 'h'.repeat(40),
      pirate_guest_0002: 'fcm_guest_token_' + 'g'.repeat(40),
    };

    const matchStartMs = t0 + 100;
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: matchStartMs,
    });
    assert.ok(state.match);

    // 3 quick reactions allowed per player per round, 4th rejected
    assert.equal(MAX_HUMAN_REACTIONS_PER_HAND, 3);
    for (let i = 0; i < MAX_HUMAN_REACTIONS_PER_HAND; i++) {
      const res = applyClientAction({
        state,
        uid: 'pirate_host_0001',
        msg: { type: 'send_reaction', emoji: '🦜', text: 'Attonnato!' },
        connectedUids: connected,
        nowMs: matchStartMs + 500 + i * 100,
      });
      assert.equal(res.ok, true);
    }
    const snap2 = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, matchStartMs + 800);
    assert.equal(snap2.reactionCountsThisHand?.['pirate_host_0001'], 3);
    assert.equal(snap2.reactionCountsThisRound?.['pirate_host_0001'], 3);

    const fourth = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
      connectedUids: connected,
      nowMs: matchStartMs + 900,
    });
    assert.equal(fourth.ok, false);
    if (!fourth.ok) {
      assert.equal(fourth.code, 'COOLDOWN');
      assert.match(fourth.message, /3 frasi di questo round/);
    }

    // Other player still has their own independent 3-phrase quota in the same round
    const guestFirst = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
      connectedUids: connected,
      nowMs: matchStartMs + 950,
    });
    assert.equal(guestFirst.ok, true);

    // During TRICK_COMPLETE and next trick of the SAME round, quota stays locked (per-round cap)
    state.match.phase = 'TRICK_COMPLETE';
    state.match.players[0].tricksWon = 1;
    const stillLockedTrickComplete = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
      connectedUids: connected,
      nowMs: matchStartMs + 1_000,
    });
    assert.equal(stillLockedTrickComplete.ok, false);

    state.match.phase = 'PLAYING';
    const stillLockedSameRound = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
      connectedUids: connected,
      nowMs: matchStartMs + 1_050,
    });
    assert.equal(stillLockedSameRound.ok, false);

    // Reset happens automatically when roundIndex advances
    state.match.roundIndex += 1;
    state.match.players.forEach((p) => {
      p.tricksWon = 0;
    });
    const nextRoundSnap = buildClientRoomSnapshot(
      state,
      'pirate_host_0001',
      connected,
      matchStartMs + 1_080
    );
    assert.deepEqual(nextRoundSnap.reactionCountsThisHand, {});
    const nextRoundReaction = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
      connectedUids: connected,
      nowMs: matchStartMs + 1_100,
    });
    assert.equal(nextRoundReaction.ok, true);

    // Verify server-side bot reactions also obey the 3-phrases-per-round cap per bot
    const botRoom = createInitialRoomState({
      roomCode: 'BOTCAP',
      hostUid: 'pirate_host_0001',
      hostName: 'Host',
      nowMs: matchStartMs,
    }).state;
    const botConnected = new Set(['pirate_host_0001']);
    applyClientAction({
      state: botRoom,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: botConnected,
      nowMs: matchStartMs + 10,
    });
    applyClientAction({
      state: botRoom,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: botConnected,
      nowMs: matchStartMs + 20,
    });
    assert.ok(botRoom.match);
    const botSeat = botRoom.match.players.find((p) => p.isBot)!;
    const humanSeatIdx = botRoom.match.players.findIndex((p) => !p.isBot);
    botRoom.match.phase = 'PLAYING';
    botRoom.match.turnIndex = humanSeatIdx;
    botRoom.bidPauseUntil = null;
    botRoom.nextBotActionAt = null;
    botRoom.turnDeadlineAt = null;
    botRoom.nextBeersAt = null;

    for (let k = 0; k < MAX_HUMAN_REACTIONS_PER_HAND; k++) {
      botRoom.botReaction = undefined;
      botRoom.impatientReactionAt = matchStartMs + 10_000 + k * 1_000;
      const tick = processServerAlarmTick(botRoom, botConnected, botRoom.impatientReactionAt + 5);
      assert.equal(tick.changed, true);
      assert.equal(botRoom.botReaction?.botId, botSeat.id);
    }
    assert.equal(botRoom.reactionCountsByUid?.[botSeat.id], MAX_HUMAN_REACTIONS_PER_HAND);

    // 4th attempt in the same round is blocked for this bot
    botRoom.botReaction = undefined;
    botRoom.impatientReactionAt = matchStartMs + 20_000;
    processServerAlarmTick(botRoom, botConnected, botRoom.impatientReactionAt + 5);
    assert.equal(botRoom.botReaction, undefined);

    // Advancing to next round resets the bot's 3-phrase quota
    botRoom.match.roundIndex += 1;
    botRoom.impatientReactionAt = matchStartMs + 25_000;
    processServerAlarmTick(botRoom, botConnected, botRoom.impatientReactionAt + 5);
    assert.equal(botRoom.botReaction?.botId, botSeat.id);
    assert.equal(botRoom.reactionCountsByUid?.[botSeat.id], 1);

    // Ship bell nudge: too early (< 10s) fails
    const activeUid = state.match.players[state.match.turnIndex].id;
    const nudgerUid = activeUid === 'pirate_host_0001' ? 'pirate_guest_0002' : 'pirate_host_0001';
    const earlyNudge = applyClientAction({
      state,
      uid: nudgerUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: matchStartMs + NUDGE_ELIGIBLE_AFTER_MS - 1_000,
    });
    assert.equal(earlyNudge.ok, false);

    // Active player cannot nudge themselves (silent no-op, no nudgeEvent)
    const selfNudge = applyClientAction({
      state,
      uid: activeUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: matchStartMs + NUDGE_ELIGIBLE_AFTER_MS + 500,
    });
    assert.equal(selfNudge.ok, true);
    if (selfNudge.ok) {
      assert.equal(selfNudge.broadcastState, false);
      assert.equal(selfNudge.nudgeEvent, undefined);
    }

    // Waiting player nudges after 12s -> succeeds with nudgeEvent + FCM push alert
    const nudgeAt = matchStartMs + NUDGE_ELIGIBLE_AFTER_MS + 500;
    const nudgeOk = applyClientAction({
      state,
      uid: nudgerUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: nudgeAt,
    });
    assert.equal(nudgeOk.ok, true);
    if (nudgeOk.ok) {
      assert.equal(nudgeOk.nudgeEvent?.targetUid, activeUid);
      assert.equal(nudgeOk.nudgeEvent?.fromUid, nudgerUid);
      assert.equal(nudgeOk.extraPushAlerts?.length, 1);
      assert.equal(nudgeOk.extraPushAlerts?.[0].eventType, 'turn_nudge');
      assert.equal(nudgeOk.extraPushAlerts?.[0].uid, activeUid);
    }

    // Immediate second nudge blocked during 10s cooldown
    const duringCooldown = applyClientAction({
      state,
      uid: nudgerUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS - 1_000,
    });
    assert.equal(duringCooldown.ok, false);

    // Succeeds again after 10s cooldown
    const afterCooldown = applyClientAction({
      state,
      uid: nudgerUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 100,
    });
    assert.equal(afterCooldown.ok, true);

    // Host leaving back to lobby resets turnStartedAt and lastNudgeAt so next match starts clean
    const hostBackToLobby = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'leave_game' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 150,
    });
    assert.equal(hostBackToLobby.ok, true);
    assert.equal(state.status, 'LOBBY');
    assert.equal(state.turnStartedAt, null);
    assert.equal(state.lastNudgeAt, null);

    // Restart from lobby -> fresh match starts with clean turnStartedAt and null lastNudgeAt
    const restartedFromLobby = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 180,
    });
    assert.equal(restartedFromLobby.ok, true);
    assert.equal(state.lastNudgeAt, null);
    assert.equal(state.turnStartedAt, nudgeAt + NUDGE_COOLDOWN_MS + 180);

    // Rematch emits fresh match_start eventKey (different matchSeq)
    state.match.phase = 'GAME_OVER';
    state.rematchReadyUids = [];
    const pendingCrew = state.match.players.filter(
      (p) => !p.isBot && p.id !== state.hostUid && !state.offlineUids.includes(p.id)
    );
    assert.ok(pendingCrew.length > 0);
    // Rematch is blocked until every online human (host excluded) is ready
    const blockedRematch = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'restart_match' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 190,
    });
    assert.equal(blockedRematch.ok, false);
    assert.equal(state.match.phase, 'GAME_OVER');
    for (const p of pendingCrew) {
      const readyRes = applyClientAction({
        state,
        uid: p.id,
        msg: { type: 'toggle_rematch_ready', ready: true },
        connectedUids: connected,
        nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 195,
      });
      assert.equal(readyRes.ok, true);
    }
    const beforeRematch = captureRoomAlertState(state, nudgeAt + NUDGE_COOLDOWN_MS + 200);
    const rematchRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'restart_match' },
      connectedUids: connected,
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 300,
    });
    assert.equal(rematchRes.ok, true);
    const rematchAlerts = evaluateRoomPushAlerts({
      prev: beforeRematch,
      nextState: state,
      actorUid: 'pirate_host_0001',
      nowMs: nudgeAt + NUDGE_COOLDOWN_MS + 300,
    });
    assert.equal(rematchAlerts.length, 1);
    assert.equal(rematchAlerts[0].eventType, 'match_start');
    assert.notEqual(rematchAlerts[0].eventKey, `match_start:${state.roomCode}`);
  });

  it('defaults ghostViewOnEliminated to true (with opt-out) and populates chatMeta.mentionedUids on @mentions', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'MNT99',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      nowMs: t0,
    });
    assert.equal(state.rules.ghostViewOnEliminated, true);

    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Jack', nowMs: t0 + 50 });
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);

    // Host can explicitly disable Vista Fantasma
    const disableRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'update_rules', rules: { ...state.rules, ghostViewOnEliminated: false } },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(disableRes.ok, true);
    assert.equal(state.rules.ghostViewOnEliminated, false);

    // Mentioning @Claudio sets mentionedUids on chatMeta so closed-chat clients show @ badge
    const chatRes = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'send_chat', text: 'Ehi @Claudio avvia pure!' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(chatRes.ok, true);
    assert.deepEqual(state.chatMeta?.mentionedUids, ['pirate_host_0001']);
    assert.equal(state.chatMeta?.replyToUid, undefined);

    const guestMsgId = chatRes.ok ? chatRes.newChatMessage?.id : undefined;
    assert.ok(guestMsgId);

    // Replying to Jack's message (without @mention) sets replyToUid on chatMeta and client snapshot
    const replyRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Subito!', replyToId: guestMsgId },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(replyRes.ok, true);
    assert.equal(state.chatMeta?.replyToUid, 'pirate_guest_0002');
    const snap = buildClientRoomSnapshot(state, 'pirate_guest_0002', connected, t0 + 400);
    assert.equal(snap.chatMeta?.replyToUid, 'pirate_guest_0002');

    // Replying to own message must NOT set replyToUid
    const hostMsgId = replyRes.ok ? replyRes.newChatMessage?.id : undefined;
    assert.ok(hostMsgId);
    const selfReplyRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Aggiungo una cosa', replyToId: hostMsgId },
      connectedUids: connected,
      nowMs: t0 + 600,
    });
    assert.equal(selfReplyRes.ok, true);
    assert.equal(state.chatMeta?.replyToUid, undefined);
  });

  it('expires an idle room automatically after 10 minutes of inactivity', () => {
    assert.equal(IDLE_ROOM_TTL_MS, 10 * 60_000);

    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'IDLE10',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    const connected = new Set(['pirate_host_0001']);

    // Still alive 1ms before 10 minutes of inactivity
    const beforeExpiry = processServerAlarmTick(state, connected, t0 + IDLE_ROOM_TTL_MS - 1);
    assert.notEqual(beforeExpiry.state, null);

    // Deleted at exactly 10 minutes of inactivity even if a socket is still open
    const atExpiry = processServerAlarmTick(state, connected, t0 + IDLE_ROOM_TTL_MS);
    assert.equal(atExpiry.state, null);
    assert.equal(atExpiry.changed, true);
  });

  it('updates room updatedAt when ringing the ship bell (nudge_turn) and trims replyToId on send_chat', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'BELL01',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    const joinRes = joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Jack',
      existingToken: null,
      nowMs: t0 + 100,
    });
    assert.equal(joinRes.ok, true);
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);

    // Send a chat message and reply with padded replyToId
    const msgRes = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'send_chat', text: 'Pronti?' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(msgRes.ok, true);
    const msgId = msgRes.ok ? msgRes.newChatMessage?.id : undefined;
    assert.ok(msgId);

    const paddedReply = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Sì!', replyToId: `  ${msgId}  ` },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(paddedReply.ok, true);
    assert.equal(paddedReply.ok ? paddedReply.newChatMessage?.replyTo?.id : undefined, msgId);

    // Start match and wait 15s so ship bell unlocks, then nudge_turn must refresh state.updatedAt
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(startRes.ok, true);
    assert.ok(state.match);
    const activeUid = state.match.players[state.match.turnIndex].id;
    const otherUid = activeUid === 'pirate_host_0001' ? 'pirate_guest_0002' : 'pirate_host_0001';
    const bellAt = t0 + 25_000;
    const nudgeRes = applyClientAction({
      state,
      uid: otherUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: bellAt,
    });
    assert.equal(nudgeRes.ok, true);
    assert.equal(state.updatedAt, bellAt);

    // Reacting to another player's message marks added=true and updates chatMeta.lastReaction without changing lastSentAt
    const prevLastSentAt = state.chatMeta?.lastSentAt;
    const reactAdd = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'react_chat', messageId: msgId, emoji: '😂' },
      connectedUids: connected,
      nowMs: bellAt + 1000,
    });
    assert.equal(reactAdd.ok, true);
    if (reactAdd.ok) {
      assert.equal(reactAdd.updatedChatReaction?.added, true);
      assert.equal(reactAdd.updatedChatReaction?.actorUid, 'pirate_host_0001');
      assert.equal(reactAdd.updatedChatReaction?.targetSenderUid, 'pirate_guest_0002');
    }
    assert.equal(state.chatMeta?.lastSentAt, prevLastSentAt);
    assert.deepEqual(state.chatMeta?.lastReaction, {
      actorUid: 'pirate_host_0001',
      targetSenderUid: 'pirate_guest_0002',
      sentAt: bellAt + 1000,
    });

    // Toggling off the same reaction marks added=false and does not overwrite lastReaction
    const reactRemove = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'react_chat', messageId: msgId, emoji: '😂' },
      connectedUids: connected,
      nowMs: bellAt + 2000,
    });
    assert.equal(reactRemove.ok, true);
    if (reactRemove.ok) {
      assert.equal(reactRemove.updatedChatReaction?.added, false);
    }
    assert.equal(state.chatMeta?.lastReaction?.sentAt, bellAt + 1000);
  });
});

describe('Server game adapter & registry', () => {
  it('resolves registered adapters for bisca, tressette_perdere & briscola_chiamata and falls back safely for legacy rooms', () => {
    assert.equal(getServerGameAdapter('bisca'), biscaServerAdapter);
    assert.equal(getServerGameAdapter(undefined), biscaServerAdapter);
    assert.equal(getServerGameAdapter('tressette_perdere'), tressetteServerAdapter);
    assert.equal(getServerGameAdapter('briscola_chiamata'), briscolaServerAdapter);
    assert.equal(isServerGameRegistered('bisca'), true);
    assert.equal(isServerGameRegistered('tressette_perdere'), true);
    assert.equal(isServerGameRegistered('briscola_chiamata'), true);
  });

  it('ignores late game-specific actions in LOBBY and computes /poll status via adapter', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'ADPT01',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      rules: { ...DEFAULT_BISCA_RULES, initialCards: 3, bonusLifeOnBlindWin: true },
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      nowMs: t0 + 100,
    });
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);

    // Late game packets arriving while in LOBBY are silent no-ops
    const lateBid = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'bid', value: 1, roundIndex: 0, turnIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(lateBid.ok, true);
    if (lateBid.ok) assert.equal(lateBid.broadcastState, false);

    // Lobby /poll status
    const lobbyPoll = evaluateRoomPollStatus(state, 'pirate_host_0001', t0 + 250);
    assert.equal(lobbyPoll.active, true);
    assert.equal(lobbyPoll.status, 'LOBBY');
    assert.equal(lobbyPoll.isMyTurn, false);
    assert.equal(getRoomMemberDisplayName(state, 'pirate_guest_0002'), 'Mozzo');

    // Start 2-player match -> adapter disables bonusLifeOnBlindWin automatically
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(startRes.ok, true);
    assert.equal(state.rules.bonusLifeOnBlindWin, false);
    assert.ok(state.match);

    const firstBidder = state.match.players[state.match.turnIndex].id;
    const otherPlayer = firstBidder === 'pirate_host_0001' ? 'pirate_guest_0002' : 'pirate_host_0001';
    assert.equal(evaluateRoomPollStatus(state, firstBidder, t0 + 350).isMyTurn, true);
    assert.equal(evaluateRoomPollStatus(state, otherPlayer, t0 + 350).isMyTurn, false);

    // Complete bidding -> 5s bid pause suppresses isMyTurn until pause expires
    applyClientAction({
      state,
      uid: firstBidder,
      msg: { type: 'bid', value: 1, roundIndex: state.match.roundIndex, turnIndex: state.match.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    applyClientAction({
      state,
      uid: otherPlayer,
      msg: { type: 'bid', value: 1, roundIndex: state.match.roundIndex, turnIndex: state.match.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(state.match.phase, 'PLAYING');
    const firstPlayer = state.match.players[state.match.turnIndex].id;
    const duringPause = evaluateRoomPollStatus(state, firstPlayer, t0 + 1_000);
    assert.equal(duringPause.bidPauseActive, true);
    assert.equal(duringPause.isMyTurn, false);

    const afterPause = evaluateRoomPollStatus(
      state,
      firstPlayer,
      t0 + 500 + BID_PAUSE_DURATION_MS + 100
    );
    assert.equal(afterPause.bidPauseActive, false);
    assert.equal(afterPause.isMyTurn, true);

    // GAME_OVER marks /poll active=false
    state.match.phase = 'GAME_OVER';
    const overPoll = evaluateRoomPollStatus(state, firstPlayer, t0 + 10_000);
    assert.equal(overPoll.active, false);
    assert.equal(overPoll.phase, 'GAME_OVER');
  });

  it('enforces host-only LOBBY validation on set_game_type and rejects unimplemented games', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'GAME06',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      nowMs: t0 + 100,
    });
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002']);

    // Guest cannot change game type
    const guestAttempt = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'set_game_type', gameType: 'bisca' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(guestAttempt.ok, false);

    // Switching to registered Briscola a 5 in LOBBY succeeds (with <= 5 seats) and resets rules to Briscola defaults
    const toBriscola = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'briscola_chiamata' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(toBriscola.ok, true);
    assert.equal(state.gameType, 'briscola_chiamata');
    assert.equal('allowSelfCall' in state.rules ? state.rules.allowSelfCall : null, false);

    // Host switching to registered Tressette in LOBBY succeeds and preserves shared rules
    const toTressette = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'tressette_perdere' },
      connectedUids: connected,
      nowMs: t0 + 350,
    });
    assert.equal(toTressette.ok, true);
    assert.equal(state.gameType, 'tressette_perdere');
    assert.equal('targetScore' in state.rules ? state.rules.targetScore : null, 71);

    // Host switching back to bisca succeeds
    const hostOk = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'bisca' },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(hostOk.ok, true);
    assert.equal(state.gameType, 'bisca');
  });

  it('tracks verified accounts in room snapshot while keeping specialRules private on server', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'VERIF1',
      hostUid: 'pirate_host_0001',
      hostName: 'Ivan',
      accountUserId: 'usr_ivan_001',
      specialRules: ['legge_ivan_perpetua'],
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Anonimo',
      nowMs: t0 + 100,
    });

    assert.deepEqual(state.memberSpecialRulesByUid, {
      pirate_host_0001: ['legge_ivan_perpetua'],
    });
    const snap = buildClientRoomSnapshot(
      state,
      'pirate_guest_0002',
      new Set(['pirate_host_0001', 'pirate_guest_0002']),
      t0 + 200
    );
    assert.deepEqual(snap.verifiedAccountsByUid, { pirate_host_0001: 'usr_ivan_001' });
    assert.equal(snap.lobbyPlayers[0].accountUserId, 'usr_ivan_001');
    assert.equal(snap.lobbyPlayers[1].accountUserId, undefined);
    assert.equal('memberSpecialRulesByUid' in snap, false);
  });

  it('determines ranked match eligibility at start, enforces abandon verdicts, and annuls on host leave', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'RANK01',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'intermedio' },
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Ivan',
      accountUserId: 'usr_ivan',
      nowMs: t0 + 100,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_anon_0003',
      playerName: 'Ospite',
      nowMs: t0 + 150,
    });
    const connected = new Set(['pirate_host_0001', 'pirate_guest_0002', 'pirate_anon_0003']);

    // Add an Intermedio bot -> NOT ranked!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(state.matchRanked, false);
    assert.equal(buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 350).isRankedMatch, undefined);

    // Host leaves mid-match -> returns to lobby, annulled
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'leave_game' },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(state.status, 'LOBBY');
    assert.equal(state.match, null);
    assert.equal(buildOnlineMatchScoringPayload(state), null);

    // Switch bot difficulty to Avanzato ('difficile') -> now RANKED!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'difficile' } },
      connectedUids: connected,
      nowMs: t0 + 450,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(state.matchRanked, true);
    assert.equal(buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 550).isRankedMatch, true);

    // Mark anonymous & guest offline before host can replace them with bots
    connected.delete('pirate_anon_0003');
    handleMemberDisconnected(state, 'pirate_anon_0003', connected, t0 + 560);
    connected.delete('pirate_guest_0002');
    handleMemberDisconnected(state, 'pirate_guest_0002', connected, t0 + 570);

    // Converting anonymous player needs NO abandonVerdict
    const convAnon = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_anon_0003' },
      connectedUids: connected,
      nowMs: t0 + 600,
    });
    assert.equal(convAnon.ok, true);

    // Converting verified player WITHOUT abandonVerdict is rejected
    const convMissingVerdict = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_guest_0002' },
      connectedUids: connected,
      nowMs: t0 + 650,
    });
    assert.equal(convMissingVerdict.ok, false);

    // Converting verified player WITH 'loss' succeeds
    const convLoss = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_guest_0002', abandonVerdict: 'loss' },
      connectedUids: connected,
      nowMs: t0 + 700,
    });
    assert.equal(convLoss.ok, true);

    // Even if the bot replacing Ivan "wins" the match, Ivan is forced to last place & isWinner=false
    assert.ok(state.match);
    state.match.phase = 'GAME_OVER';
    state.match.winnerIds = ['pirate_guest_0002'];
    for (const p of state.match.players) {
      p.eliminated = p.id !== 'pirate_guest_0002';
      p.lives = p.id === 'pirate_guest_0002' ? 2 : 0;
    }

    const payload = buildOnlineMatchScoringPayload(state);
    assert.ok(payload);
    // Humans: Claudio + Ivan (anonymous excluded!); Bots: only initial Avanzato bot (2000)
    assert.equal(payload.humans.length, 2);
    assert.equal(payload.bots.length, 1);
    assert.equal(payload.bots[0].elo, 2000);
    assert.deepEqual(payload.luckContext, {
      initialLives: state.rules.initialLives,
      initialCards: state.rules.initialCards,
    });
    const ivanScore = payload.humans.find((h) => h.accountUserId === 'usr_ivan')!;
    const claudioScore = payload.humans.find((h) => h.accountUserId === 'usr_claudio')!;
    assert.equal(ivanScore.isWinner, false);
    assert.equal(ivanScore.bisca, undefined, 'abandoned loss must not inherit replacement bot bisca stats');
    assert.equal(ivanScore.badges, undefined, 'abandoned loss must not inherit replacement bot badges');
    assert.ok(ivanScore.rank > claudioScore.rank, 'abandoned loss must rank strictly below finishing players');

    // If verdict were 'ignore', Ivan is excluded leaving only 1 human vs 1 initial bot (< RANKED_SOLO_MIN_BOTS=3),
    // so ranked scoring is cleanly skipped to prevent 1v1-bot ELO loopholes.
    state.matchAbandonVerdicts = { pirate_guest_0002: 'ignore' };
    const ignorePayload = buildOnlineMatchScoringPayload(state);
    assert.equal(ignorePayload, null);
  });

  it('ranks solo human vs >= 3 Avanzato bots (online only) and routes < 3 or non-Avanzato bot rooms to offline stats', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'SOLOB3',
      hostUid: 'pirate_host_0001',
      hostName: 'Clod.AI',
      accountUserId: 'usr_clod',
      nowMs: t0,
    });
    const connected = new Set(['pirate_host_0001']);

    // Add 2 Avanzato bots -> NOT ranked (< 3 bots), routes to offline stats ('difficile')!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'difficile' } },
      connectedUids: connected,
      nowMs: t0 + 10,
    });
    for (let i = 1; i <= 2; i++) {
      applyClientAction({
        state,
        uid: 'pirate_host_0001',
        msg: { type: 'add_bot', botName: `Bot${i}` },
        connectedUids: connected,
        nowMs: t0 + 10 + i * 10,
      });
    }
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(state.matchRanked, false);
    assert.ok(state.match);
    state.match.phase = 'GAME_OVER';
    state.match.winnerIds = ['pirate_host_0001'];
    for (const p of state.match.players) {
      p.eliminated = p.id !== 'pirate_host_0001';
      p.lives = p.id === 'pirate_host_0001' ? 2 : 0;
    }
    assert.equal(buildOnlineMatchScoringPayload(state), null);
    const twoBotOffline = buildUnrankedOnlineOfflineStatsPayload(state);
    assert.ok(twoBotOffline);
    assert.equal(twoBotOffline.entries.length, 1);
    assert.equal(twoBotOffline.entries[0].accountUserId, 'usr_clod');
    assert.equal(twoBotOffline.entries[0].request.botDifficulty, 'difficile');
    assert.equal(twoBotOffline.entries[0].request.won, true);

    // Return to lobby, add 3rd bot, test Intermedio -> NOT ranked, routes to offline stats ('intermedio')!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'return_to_lobby' },
      connectedUids: connected,
      nowMs: t0 + 150,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Bot3' },
      connectedUids: connected,
      nowMs: t0 + 160,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'intermedio' } },
      connectedUids: connected,
      nowMs: t0 + 170,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 180,
    });
    assert.equal(state.matchRanked, false);
    assert.ok(state.match);
    state.match.phase = 'GAME_OVER';
    state.match.winnerIds = ['pirate_host_0001'];
    for (const p of state.match.players) {
      p.eliminated = p.id !== 'pirate_host_0001';
      p.lives = p.id === 'pirate_host_0001' ? 2 : 0;
    }
    assert.equal(buildOnlineMatchScoringPayload(state), null);
    const intermedioOffline = buildUnrankedOnlineOfflineStatsPayload(state);
    assert.ok(intermedioOffline);
    assert.equal(intermedioOffline.entries[0].request.botDifficulty, 'intermedio');

    // Switch back to Avanzato with 3 bots -> RANKED! Online stats ONLY (no offline payload)!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'return_to_lobby' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'difficile' } },
      connectedUids: connected,
      nowMs: t0 + 210,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 220,
    });
    assert.equal(state.matchRanked, true);
    assert.equal(buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 230).isRankedMatch, true);

    assert.ok(state.match);
    state.match.phase = 'GAME_OVER';
    state.match.winnerIds = ['pirate_host_0001'];
    for (const p of state.match.players) {
      p.eliminated = p.id !== 'pirate_host_0001';
      p.lives = p.id === 'pirate_host_0001' ? 2 : 0;
    }
    const payload = buildOnlineMatchScoringPayload(state);
    assert.ok(payload);
    assert.equal(payload.humans.length, 1);
    assert.equal(payload.humans[0].accountUserId, 'usr_clod');
    assert.equal(payload.bots.length, 3);
    assert.ok(payload.bots.every((b) => b.elo === 2000));
    assert.equal(buildUnrankedOnlineOfflineStatsPayload(state), null);

    // Anonymous host + 3 Avanzato bots must NOT be ranked and must NOT emit offline payload
    const { state: anonState } = createInitialRoomState({
      roomCode: 'ANONB3',
      hostUid: 'pirate_anon_0001',
      hostName: 'Ospite',
      nowMs: t0,
    });
    const anonConnected = new Set(['pirate_anon_0001']);
    applyClientAction({
      state: anonState,
      uid: 'pirate_anon_0001',
      msg: { type: 'update_rules', rules: { ...anonState.rules, botDifficulty: 'difficile' } },
      connectedUids: anonConnected,
      nowMs: t0 + 10,
    });
    for (let i = 1; i <= 3; i++) {
      applyClientAction({
        state: anonState,
        uid: 'pirate_anon_0001',
        msg: { type: 'add_bot', botName: `Bot${i}` },
        connectedUids: anonConnected,
        nowMs: t0 + 10 + i * 10,
      });
    }
    applyClientAction({
      state: anonState,
      uid: 'pirate_anon_0001',
      msg: { type: 'start_match' },
      connectedUids: anonConnected,
      nowMs: t0 + 100,
    });
    assert.equal(anonState.matchRanked, false);
    assert.ok(anonState.match);
    anonState.match.phase = 'GAME_OVER';
    assert.equal(buildUnrankedOnlineOfflineStatsPayload(anonState), null);
  });

  it('snapshots server specialRules into Bisca match, preserves account info across leave/rejoin, and clears rule on bot takeover', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'IVAN99',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      rules: { ...DEFAULT_BISCA_RULES, initialLives: 2 },
      nowMs: t0,
    });
    const joinRes = joinOrRejoinRoom({
      state,
      uid: 'pirate_ivan_0002',
      playerName: 'Ivan',
      accountUserId: 'usr_ivan',
      specialRules: ['legge_ivan_perpetua'],
      reclaimSecret: 'reclaim_secret_ivan_123456',
      nowMs: t0 + 100,
    });
    assert.equal(joinRes.ok, true);
    const connected = new Set(['pirate_host_0001', 'pirate_ivan_0002']);

    // Start match -> server snapshots Ivan's legge_ivan_perpetua into match
    const startRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(startRes.ok, true);
    assert.ok(state.match);
    assert.deepEqual(state.match.specialRulesByPlayer, {
      pirate_ivan_0002: ['legge_ivan_perpetua'],
    });

    // Opponent snapshot sees match.specialRulesByPlayer (for visible marker) while room-level map stays private
    const snapForClaudio = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 250);
    assert.deepEqual(snapForClaudio.match?.specialRulesByPlayer, {
      pirate_ivan_0002: ['legge_ivan_perpetua'],
    });
    assert.equal('memberSpecialRulesByUid' in snapForClaudio, false);

    // Non-host leaves game temporarily -> verifiedAccountsByUid & memberSpecialRulesByUid stay intact for rejoin
    applyClientAction({
      state,
      uid: 'pirate_ivan_0002',
      msg: { type: 'leave_game' },
      connectedUids: new Set(['pirate_host_0001']),
      nowMs: t0 + 300,
    });
    assert.equal(state.verifiedAccountsByUid?.pirate_ivan_0002, 'usr_ivan');
    assert.deepEqual(state.memberSpecialRulesByUid?.pirate_ivan_0002, ['legge_ivan_perpetua']);

    // Rejoin succeeds and refreshes specialRules if updated server-side
    const rejoinRes = joinOrRejoinRoom({
      state,
      uid: 'pirate_ivan_0002',
      playerName: 'Ivan',
      reclaimSecret: 'reclaim_secret_ivan_123456',
      accountUserId: 'usr_ivan',
      specialRules: ['legge_ivan_perpetua'],
      nowMs: t0 + 400,
    });
    assert.equal(rejoinRes.ok, true);
    assert.deepEqual(state.memberSpecialRulesByUid?.pirate_ivan_0002, ['legge_ivan_perpetua']);

    // Ivan disconnects, then converting Ivan to bot strips his special rule from the active match
    connected.delete('pirate_ivan_0002');
    handleMemberDisconnected(state, 'pirate_ivan_0002', connected, t0 + 450);
    const convRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_ivan_0002', abandonVerdict: 'ignore' },
      connectedUids: connected,
      nowMs: t0 + 500,
    });
    assert.equal(convRes.ok, true);
    assert.equal(state.match.specialRulesByPlayer, undefined);
  });

  it('blocks anonymous new joins with reserved nicknames even when a fake Authorization token is sent, while permitting real rejoins', () => {
    const t0 = 1_700_000_000_000;
    const hostReclaimSecret = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
    const { state } = createInitialRoomState({
      roomCode: 'RESRV1',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      reclaimSecret: hostReclaimSecret,
      nowMs: t0,
    });

    // Anonymous new join with reserved nickname + fake existingToken must be rejected (409 DUPLICATE_NAME)
    const spoofed = joinOrRejoinRoom({
      state,
      uid: 'pirate_spoof_0002',
      playerName: 'Lolboy',
      existingToken: 'a'.repeat(48),
      nicknameReservedByAccount: true,
      nowMs: t0 + 100,
    });
    assert.equal(spoofed.ok, false);
    if (!spoofed.ok) {
      assert.equal(spoofed.code, 'DUPLICATE_NAME');
      assert.equal(spoofed.httpStatus, 409);
    }

    // Legitimate existing room member rejoining via reclaimSecret is still allowed even if name was reserved later
    const realRejoin = joinOrRejoinRoom({
      state,
      uid: 'pirate_host_0001',
      playerName: 'Claudio',
      reclaimSecret: hostReclaimSecret,
      nicknameReservedByAccount: true,
      nowMs: t0 + 200,
    });
    assert.equal(realRejoin.ok, true);
  });

  it('propagates creatorUids only for server-verified accounts and cleans up on kick or leave', () => {
    const t0 = 1_700_000_000_000;
    // Anonymous host cannot spoof isCreator without accountUserId
    const { state } = createInitialRoomState({
      roomCode: 'CRTR01',
      hostUid: 'pirate_anon_host',
      hostName: 'AnonHost',
      isCreator: true,
      nowMs: t0,
    });
    assert.deepEqual(state.creatorUids, []);
    assert.equal(state.lobbyPlayers[0].isCreator, undefined);

    // Verified Creator joins -> appears in creatorUids and snapshot
    const joinCreator = joinOrRejoinRoom({
      state,
      uid: 'pirate_creator_01',
      playerName: 'AI',
      accountUserId: 'usr_creator_1',
      isCreator: true,
      nowMs: t0 + 100,
    });
    assert.equal(joinCreator.ok, true);
    const connected = new Set(['pirate_anon_host', 'pirate_creator_01']);
    const snap = buildClientRoomSnapshot(state, 'pirate_anon_host', connected, t0 + 150);
    assert.deepEqual(snap.creatorUids, ['pirate_creator_01']);
    assert.equal(
      snap.lobbyPlayers.find((p) => p.id === 'pirate_creator_01')?.isCreator,
      true
    );

    // Leaving lobby removes Creator from creatorUids cleanly
    const leaveRes = applyClientAction({
      state,
      uid: 'pirate_creator_01',
      msg: { type: 'leave_room' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(leaveRes.ok, true);
    const snapAfterLeave = buildClientRoomSnapshot(
      state,
      'pirate_anon_host',
      new Set(['pirate_anon_host']),
      t0 + 250
    );
    assert.equal(snapAfterLeave.creatorUids, undefined);
  });

  it('emits chat_mention FCM push alerts only for other mentioned players with registered tokens', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'MNTN01',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0002', playerName: 'Barbarossa', nowMs: t0 + 50 });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0003', playerName: 'Mozzo', nowMs: t0 + 60 });
    joinOrRejoinRoom({ state, uid: 'pirate_guest_0004', playerName: 'Jack', nowMs: t0 + 70 });

    // Only Capitano, Barbarossa, and Jack have FCM push tokens registered; Mozzo does not
    state.pushTokens = {
      pirate_host_0001: 'fcm_host_token_' + 'h'.repeat(40),
      pirate_guest_0002: 'fcm_barb_token_' + 'b'.repeat(40),
      pirate_guest_0004: 'fcm_jack_token_' + 'j'.repeat(40),
    };
    const connected = new Set([
      'pirate_host_0001',
      'pirate_guest_0002',
      'pirate_guest_0003',
      'pirate_guest_0004',
    ]);

    // Host mentions Barbarossa (has token), Mozzo (no token), and self Capitano (must be excluded)
    const mentionRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Ehi @Barbarossa @Mozzo @Capitano pronti a partire?' },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(mentionRes.ok, true);
    if (mentionRes.ok) {
      assert.ok(mentionRes.newChatMessage);
      assert.equal(mentionRes.extraPushAlerts?.length, 1);
      const alert = mentionRes.extraPushAlerts![0];
      assert.equal(alert.uid, 'pirate_guest_0002');
      assert.equal(alert.token, state.pushTokens.pirate_guest_0002);
      assert.equal(alert.eventType, 'chat_mention');
      assert.equal(alert.roomCode, 'MNTN01');
      assert.equal(alert.eventKey, `chat_mention:MNTN01:${mentionRes.newChatMessage.id}`);
      assert.equal(alert.title, 'Capitano ti ha menzionato in chat!');
      assert.equal(alert.body, 'Ehi @Barbarossa @Mozzo @Capitano pronti a partire?');
    }

    // Message without mentions produces no extraPushAlerts
    const plainRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Buona partita a tutti!' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(plainRes.ok, true);
    if (plainRes.ok) {
      assert.equal(plainRes.extraPushAlerts, undefined);
    }
  });

  it('maps recorded ranked ELO deltas onto room seats, exposes them only on GAME_OVER, and clears them on rematch/lobby', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'ELOD01',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'difficile' },
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'Marco',
      accountUserId: 'usr_marco',
      nowMs: t0 + 10,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_p3_0003',
      playerName: 'Luca',
      accountUserId: 'usr_luca',
      nowMs: t0 + 20,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0004',
      playerName: 'Ospite',
      nowMs: t0 + 30,
    });
    const connected = new Set([
      'pirate_host_0001',
      'pirate_p2_0002',
      'pirate_p3_0003',
      'pirate_guest_0004',
    ]);
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Davy Jones' },
      connectedUids: connected,
      nowMs: t0 + 40,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 50,
    });
    assert.equal(state.matchRanked, true);
    assert.ok(state.match);

    // Mark Luca offline then abandoned with verdict 'ignore' -> must be excluded from matchEloUpdates
    connected.delete('pirate_p3_0003');
    handleMemberDisconnected(state, 'pirate_p3_0003', connected, t0 + 55);
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p3_0003', abandonVerdict: 'ignore' },
      connectedUids: connected,
      nowMs: t0 + 60,
    });

    const mapped = applyRecordedMatchEloUpdates(state, {
      usr_claudio: { oldElo: 1200, newElo: 1221, delta: 21 },
      usr_marco: { oldElo: 1250, newElo: 1236, delta: -14 },
      usr_luca: { oldElo: 1300, newElo: 1280, delta: -20 },
    });
    assert.deepEqual(mapped, {
      pirate_host_0001: { oldElo: 1200, newElo: 1221, delta: 21 },
      pirate_p2_0002: { oldElo: 1250, newElo: 1236, delta: -14 },
    });

    // While match is still active (not GAME_OVER), snapshot must NOT expose matchEloUpdates
    const midSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 70);
    assert.equal(midSnap.matchEloUpdates, undefined);

    // Once GAME_OVER is reached, snapshot exposes per-seat matchEloUpdates
    state.match.phase = 'GAME_OVER';
    const overSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 80);
    assert.deepEqual(overSnap.matchEloUpdates, {
      pirate_host_0001: { oldElo: 1200, newElo: 1221, delta: 21 },
      pirate_p2_0002: { oldElo: 1250, newElo: 1236, delta: -14 },
    });

    // Returning to lobby clears matchEloUpdates cleanly
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'return_to_lobby' },
      connectedUids: connected,
      nowMs: t0 + 90,
    });
    assert.equal(state.matchEloUpdates, undefined);
    const lobbySnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 100);
    assert.equal(lobbySnap.matchEloUpdates, undefined);
  });

  it('propagates verified pirate titles in snapshots and reflects newly unlocked titles immediately on GAME_OVER', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TITLE8',
      hostUid: 'pirate_host_0001',
      hostName: 'Shanks',
      accountUserId: 'usr_shanks',
      titleCode: 'IMP',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'Law',
      accountUserId: 'usr_law',
      titleCode: null,
      nowMs: t0 + 10,
    });
    const connected = new Set(['pirate_host_0001', 'pirate_p2_0002']);
    const lobbySnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 20);
    assert.equal(lobbySnap.playerTitlesByUid?.['pirate_host_0001'], 'IMP');
    assert.equal(lobbySnap.playerTitlesByUid?.['pirate_p2_0002'], undefined);

    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });
    applyRecordedMatchEloUpdates(state, {
      usr_shanks: {
        oldElo: 1790,
        newElo: 1815,
        delta: 25,
        unlockedTitleCode: 'F7',
        reachedMilestoneElo: 1800,
      },
      usr_law: {
        oldElo: 1790,
        newElo: 1812,
        delta: 22,
        unlockedTitleCode: 'F7',
        reachedMilestoneElo: 1800,
      },
    });
    state.match!.phase = 'GAME_OVER';
    const overSnap = buildClientRoomSnapshot(state, 'pirate_p2_0002', connected, t0 + 40);
    // Shanks already held IMP from another game -> unlocking F7 in this game must NOT downgrade IMP
    assert.equal(overSnap.playerTitlesByUid?.['pirate_host_0001'], 'IMP');
    assert.equal(
      state.lobbyPlayers.find((p) => p.id === 'pirate_host_0001')?.titleCode,
      'IMP'
    );
    assert.equal(overSnap.playerTitlesByUid?.['pirate_p2_0002'], 'F7');
    assert.equal(overSnap.matchEloUpdates?.['pirate_p2_0002']?.unlockedTitleCode, 'F7');
    assert.equal(overSnap.matchEloUpdates?.['pirate_p2_0002']?.reachedMilestoneElo, 1800);

    // Upgrading from F7 to AMM updates room title immediately
    applyRecordedMatchEloUpdates(state, {
      usr_law: {
        oldElo: 2195,
        newElo: 2210,
        delta: 15,
        unlockedTitleCode: 'AMM',
        reachedMilestoneElo: 2200,
      },
    });
    const upgradedSnap = buildClientRoomSnapshot(state, 'pirate_p2_0002', connected, t0 + 50);
    assert.equal(upgradedSnap.playerTitlesByUid?.['pirate_p2_0002'], 'AMM');
  });

  it('scopes room pirate titles strictly to the active gameType and updates them live on set_game_type', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'GAMET1',
      hostUid: 'pirate_host_0001',
      hostName: 'BiscaAdmiral',
      gameType: 'bisca',
      accountUserId: 'usr_admiral',
      titlesByGame: { bisca: 'AMM' },
      nowMs: t0,
    });
    const joinRes = joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'TresEmperor',
      accountUserId: 'usr_tres',
      titlesByGame: { tressette_perdere: 'IMP' },
      nowMs: t0 + 10,
    });
    assert.equal(joinRes.ok, true);

    const connected = new Set(['pirate_host_0001', 'pirate_p2_0002']);
    // In Bisca lobby: host shows AMM, guest has NO title in Bisca
    const biscaSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 15);
    assert.equal(biscaSnap.playerTitlesByUid?.['pirate_host_0001'], 'AMM');
    assert.equal(biscaSnap.playerTitlesByUid?.['pirate_p2_0002'], undefined);
    assert.equal(
      state.lobbyPlayers.find((p) => p.id === 'pirate_host_0001')?.titleCode,
      'AMM'
    );
    assert.equal(
      state.lobbyPlayers.find((p) => p.id === 'pirate_p2_0002')?.titleCode,
      undefined
    );

    // Switching room to Tressette immediately hides host's Bisca AMM and shows guest's Tressette IMP!
    const switchToTres = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'tressette_perdere' },
      connectedUids: connected,
      nowMs: t0 + 20,
    });
    assert.equal(switchToTres.ok, true);
    const tresSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 25);
    assert.equal(tresSnap.playerTitlesByUid?.['pirate_host_0001'], undefined);
    assert.equal(tresSnap.playerTitlesByUid?.['pirate_p2_0002'], 'IMP');
    assert.equal(
      state.lobbyPlayers.find((p) => p.id === 'pirate_host_0001')?.titleCode,
      undefined
    );
    assert.equal(
      state.lobbyPlayers.find((p) => p.id === 'pirate_p2_0002')?.titleCode,
      'IMP'
    );

    // Host unlocking F7 in Tressette promotes Tressette to F7 while preserving AMM in Bisca
    state.matchRanked = true;
    state.matchParticipants = {
      pirate_host_0001: { accountUserId: 'usr_admiral', isInitialBot: false },
      pirate_p2_0002: { accountUserId: 'usr_tres', isInitialBot: false },
    };
    applyRecordedMatchEloUpdates(state, {
      usr_admiral: {
        oldElo: 1790,
        newElo: 1815,
        delta: 25,
        unlockedTitleCode: 'F7',
        reachedMilestoneElo: 1800,
      },
    });
    assert.equal(state.playerTitlesByUid?.['pirate_host_0001'], 'F7');

    // Switching back to Bisca restores host's AMM and hides guest's Tressette IMP
    const switchBack = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'bisca' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });
    assert.equal(switchBack.ok, true);
    const backSnap = buildClientRoomSnapshot(state, 'pirate_host_0001', connected, t0 + 35);
    assert.equal(backSnap.playerTitlesByUid?.['pirate_host_0001'], 'AMM');
    assert.equal(backSnap.playerTitlesByUid?.['pirate_p2_0002'], undefined);
  });

  it('rejects duplicate Google account seats, blocks convert_to_bot on eliminated/GAME_OVER targets, and enforces solo-bot minimum after ignore verdicts', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'GUARD1',
      hostUid: 'pirate_host_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      rules: { initialLives: 2, initialCards: 3, turnTimerSeconds: 20, botDifficulty: 'difficile', bonusLifeOnBlindWin: true },
      nowMs: t0,
    });

    // 1. Same Google accountUserId trying to occupy a second seat is rejected with 409
    const dupAccountJoin = joinOrRejoinRoom({
      state,
      uid: 'pirate_alt_device_9999',
      playerName: 'ClaudioAlt',
      accountUserId: 'usr_claudio',
      nowMs: t0 + 10,
    });
    assert.equal(dupAccountJoin.ok, false);
    if (!dupAccountJoin.ok) {
      assert.equal(dupAccountJoin.httpStatus, 409);
    }

    // 2. 2 verified humans + 1 Avanzato bot starts ranked, but if 2nd human is converted with 'ignore',
    //    only 1 human + 1 initial bot remains (< RANKED_SOLO_MIN_BOTS=3), so ranked scoring MUST return null!
    const p2Join = joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'Marco',
      accountUserId: 'usr_marco',
      nowMs: t0 + 20,
    });
    assert.equal(p2Join.ok, true);
    const connected = new Set(['pirate_host_0001', 'pirate_p2_0002']);
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });
    const started = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 40,
    });
    assert.equal(started.ok, true);
    assert.equal(state.matchRanked, true);
    assert.ok(state.match);
    // Bonus Balu is disabled at 3 players (< 4), matching biscaEngine & lobby UI
    assert.equal(state.match.rules.bonusLifeOnBlindWin, false);

    // Eliminated offline target cannot be converted to bot
    connected.delete('pirate_p2_0002');
    handleMemberDisconnected(state, 'pirate_p2_0002', connected, t0 + 50);
    const p2Seat = state.match.players.find((p) => p.id === 'pirate_p2_0002')!;
    p2Seat.eliminated = true;
    const convEliminated = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p2_0002', abandonVerdict: 'ignore' },
      connectedUids: connected,
      nowMs: t0 + 55,
    });
    assert.equal(convEliminated.ok, false);

    // GAME_OVER match rejects convert_to_bot even on alive offline seat
    p2Seat.eliminated = false;
    state.match.phase = 'GAME_OVER';
    const convGameOver = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p2_0002', abandonVerdict: 'ignore' },
      connectedUids: connected,
      nowMs: t0 + 58,
    });
    assert.equal(convGameOver.ok, false);

    // Restoring PLAYING lets host convert offline alive Marco with 'ignore'
    state.match.phase = 'PLAYING';
    const convOk = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p2_0002', abandonVerdict: 'ignore' },
      connectedUids: connected,
      nowMs: t0 + 60,
    });
    assert.equal(convOk.ok, true);

    // When match ends, 1 human vs 1 initial bot is NOT eligible for ranked scoring
    state.match.phase = 'GAME_OVER';
    state.match.winnerIds = ['pirate_host_0001'];
    assert.equal(buildOnlineMatchScoringPayload(state), null);
  });

  it('allows first-to-act player to set/clear premove during 5s bid pause, executes it on pause end without spurious push, and supports host simulate_to_end for bot-only survivors', () => {
    const t0 = 1_700_500_000_000;
    const hostUid = 'pirate_host_0001';
    const { state } = createInitialRoomState({
      roomCode: 'SIM555',
      hostUid,
      hostName: 'Capitano',
      accountUserId: 'usr_cap',
      rules: { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3, turnTimerSeconds: 20, botDifficulty: 'difficile' },
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_guest_0002',
      playerName: 'Mozzo',
      nowMs: t0 + 5,
    });
    const connected = new Set([hostUid, 'pirate_guest_0002']);
    applyClientAction({ state, uid: hostUid, msg: { type: 'add_bot', botName: 'Barbanera' }, connectedUids: connected, nowMs: t0 + 10 });
    applyClientAction({ state, uid: hostUid, msg: { type: 'add_bot', botName: 'Sparrow' }, connectedUids: connected, nowMs: t0 + 15 });
    applyClientAction({ state, uid: hostUid, msg: { type: 'add_bot', botName: 'Morgan' }, connectedUids: connected, nowMs: t0 + 20 });

    const started = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });
    assert.equal(started.ok, true);
    assert.ok(state.match);
    assert.equal(state.matchRanked, true);

    // Advance bidding until PLAYING starts with 5s bidPauseUntil
    let simNow = t0 + 100;
    let safety = 0;
    while (state.match && state.match.phase === 'BIDDING' && safety < 20) {
      safety += 1;
      const bidder = state.match.players[state.match.turnIndex];
      if (bidder.isBot) {
        const tickAt = state.nextBotActionAt! + 5;
        processServerAlarmTick(state, connected, tickAt);
        simNow = tickAt;
      } else {
        const forbidden = getForbiddenDeclaration(state.match, state.match.turnIndex);
        const bidVal = forbidden === 0 ? 1 : 0;
        const bidRes = applyClientAction({
          state,
          uid: bidder.id,
          msg: { type: 'bid', value: bidVal, roundIndex: state.match.roundIndex, turnIndex: state.match.turnIndex },
          connectedUids: connected,
          nowMs: simNow + 20,
        });
        assert.equal(bidRes.ok, true, bidRes.ok ? undefined : `${bidRes.code}: ${bidRes.message}`);
        simNow += 20;
      }
    }
    assert.equal(state.match.phase, 'PLAYING');
    assert.ok(state.bidPauseUntil !== null);

    // Force turn onto human host as first-to-act during bidPauseUntil
    const hostIdx = state.match.players.findIndex((p) => p.id === hostUid);
    state.match.turnIndex = hostIdx;
    const hostCard = state.match.players[hostIdx].hand[0];

    const pausePremoveRes = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'set_premove', cardId: hostCard.id, roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: simNow + 100,
    });
    assert.equal(pausePremoveRes.ok, true);
    assert.equal(pausePremoveRes.broadcastState, true);
    assert.equal(state.match.tableTrick.length, 0);
    assert.equal(state.nextBotActionAt, state.bidPauseUntil! + PREMOVE_ACTION_DELAY_MS);

    // Clearing premove during pause cancels it and schedules normal turn timer from bidPauseUntil
    const clearPauseRes = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'clear_premove', roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: simNow + 200,
    });
    assert.equal(clearPauseRes.ok, true);
    assert.equal(state.match.premoves?.length ?? 0, 0);
    assert.equal(state.turnDeadlineAt, state.bidPauseUntil! + 20_000);

    // Re-set premove during pause and verify pause expiry emits no push and auto-plays after 140ms
    applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'set_premove', cardId: hostCard.id, roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: simNow + 300,
    });
    state.pushTokens = { [hostUid]: 'fcm_host_token_' + 'y'.repeat(40) };

    const pauseEndMs = state.bidPauseUntil! + 5;
    const beforePauseEnd = captureRoomAlertState(state, pauseEndMs);
    const pauseEndTick = processServerAlarmTick(state, connected, pauseEndMs);
    assert.equal(pauseEndTick.changed, true);
    assert.equal(state.bidPauseUntil, null);
    assert.equal(state.match.tableTrick.length, 0);
    const pauseEndAlerts = evaluateRoomPushAlerts({
      prev: beforePauseEnd,
      nextState: state,
      actorUid: null,
      nowMs: pauseEndMs,
    });
    assert.equal(pauseEndAlerts.length, 0);

    const premoveFireMs = state.nextBotActionAt! + 5;
    const fireTick = processServerAlarmTick(state, connected, premoveFireMs);
    assert.equal(fireTick.changed, true);
    assert.equal(state.match.tableTrick.length, 1);
    assert.equal(state.match.tableTrick[0].playerId, hostUid);
    assert.equal(state.match.tableTrick[0].card.id, hostCard.id);

    // Put match into ROUND_SUMMARY: reject simulate_to_end while humans are alive and from non-host
    state.match.phase = 'ROUND_SUMMARY';
    const rejectNonHost = applyClientAction({
      state,
      uid: 'pirate_guest_0002',
      msg: { type: 'simulate_to_end', roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: premoveFireMs + 50,
    });
    assert.equal(rejectNonHost.ok, false);
    if (!rejectNonHost.ok) {
      assert.equal(rejectNonHost.code, 'FORBIDDEN');
    }

    const rejectAliveHuman = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'simulate_to_end', roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: premoveFireMs + 60,
    });
    assert.equal(rejectAliveHuman.ok, false);
    if (!rejectAliveHuman.ok) {
      assert.equal(rejectAliveHuman.code, 'INVALID_ACTION');
    }

    // Eliminate both humans -> only bots remain alive -> host can simulate_to_end to GAME_OVER
    state.match.players = state.match.players.map((p) =>
      p.isBot ? p : { ...p, eliminated: true, lives: 0 }
    );
    const simRes = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'simulate_to_end', roundIndex: state.match.roundIndex },
      connectedUids: connected,
      nowMs: premoveFireMs + 100,
    });
    assert.equal(simRes.ok, true);
    assert.equal(state.match.phase, 'GAME_OVER');
    assert.equal(state.turnDeadlineAt, null);
    assert.equal(state.nextBotActionAt, null);
    assert.equal(state.match.rules.botDifficulty, 'difficile');

    const scoring = buildOnlineMatchScoringPayload(state);
    assert.ok(scoring !== null);
    assert.equal(scoring!.humans.length, 1);
    assert.equal(scoring!.bots.length, 3);
  });

  it('marks Maestro bot rooms ranked and assigns calibrated per-game Maestro bot ELO', () => {
    const t0 = 2_000_000;
    for (const gameType of ['bisca', 'tressette_perdere'] as const) {
      const hostUid = 'pirate_host_maestro';
      const { state } = createInitialRoomState({
        roomCode: gameType === 'bisca' ? 'MSTBSC' : 'MSTTRS',
        hostUid,
        hostName: 'Claudio',
        accountUserId: 'usr_claudio',
        nowMs: t0,
      });
      const connected = new Set([hostUid]);
      if (gameType === 'tressette_perdere') {
        const sw = applyClientAction({
          state,
          uid: hostUid,
          msg: { type: 'set_game_type', gameType: 'tressette_perdere' },
          connectedUids: connected,
          nowMs: t0 + 10,
        });
        assert.equal(sw.ok, true);
      }

      for (const botName of ['Barbossa', 'Davy Jones', 'Jack Sparrow']) {
        const add = applyClientAction({
          state,
          uid: hostUid,
          msg: { type: 'add_bot', botName },
          connectedUids: connected,
          nowMs: t0 + 20,
        });
        assert.equal(add.ok, true);
      }

      const upd = applyClientAction({
        state,
        uid: hostUid,
        msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'maestro' } },
        connectedUids: connected,
        nowMs: t0 + 30,
      });
      assert.equal(upd.ok, true);

      const start = applyClientAction({
        state,
        uid: hostUid,
        msg: { type: 'start_match' },
        connectedUids: connected,
        nowMs: t0 + 40,
      });
      assert.equal(start.ok, true);
      assert.equal(state.matchRanked, true);
      assert.ok(state.match);

      state.match.phase = 'GAME_OVER';
      state.match.winnerIds = [hostUid];
      if (gameType === 'bisca') {
        const m = state.match as import('../../src/games/bisca/biscaEngine').BiscaMatchState;
        m.players = m.players.map((p) => ({
          ...p,
          eliminated: p.id !== hostUid,
          lives: p.id === hostUid ? 2 : 0,
        }));
      } else {
        const m = state.match as import('../../src/games/tressette/tressetteEngine').TressetteMatchState;
        m.players = m.players.map((p, idx) => ({
          ...p,
          score: p.id === hostUid ? 10 : 60 + idx * 5,
        }));
      }

      const payload = buildOnlineMatchScoringPayload(state);
      assert.ok(payload !== null);
      assert.equal(payload.bots.length, 3);
      const expectedElo = getBotDifficultyElo('maestro', gameType);
      assert.equal(expectedElo, 2400);
      assert.ok(payload.bots.every((b) => b.elo === expectedElo));
    }
  });

  it('emits half-loss soloAbandonPenaltyPayload across leave_game, return_to_lobby, restart_match, and idle cleanup only when losing after >=2 rounds/hands', () => {
    const setupSoloRoom = (gameType: 'bisca' | 'tressette_perdere', nowMs: number) => {
      const hostUid = 'u-solo-host';
      const { state } = createInitialRoomState({
        roomCode: gameType === 'bisca' ? 'ABND1' : 'ABND2',
        hostUid,
        hostName: 'CapitanoSolo',
        accountUserId: 'acc-solo-host',
        nowMs,
      });
      const connected = new Set([hostUid]);
      if (gameType === 'tressette_perdere') {
        assert.equal(
          applyClientAction({ state, uid: hostUid, msg: { type: 'set_game_type', gameType }, connectedUids: connected, nowMs }).ok,
          true
        );
      }
      assert.equal(
        applyClientAction({
          state,
          uid: hostUid,
          msg: { type: 'update_rules', rules: { ...state.rules, botDifficulty: 'difficile' } },
          connectedUids: connected,
          nowMs,
        }).ok,
        true
      );
      for (const botName of ['Jack Sparrow', 'Barbossa', 'Cotton']) {
        assert.equal(
          applyClientAction({ state, uid: hostUid, msg: { type: 'add_bot', botName }, connectedUids: connected, nowMs }).ok,
          true
        );
      }
      assert.equal(
        applyClientAction({ state, uid: hostUid, msg: { type: 'start_match' }, connectedUids: connected, nowMs }).ok,
        true
      );
      return { state, hostUid, connected };
    };

    const setBiscaState = (
      state: ReturnType<typeof createInitialRoomState>['state'],
      hostUid: string,
      historyLen: number,
      humanLives: number,
      botLives: number
    ) => {
      const m = state.match as import('../../src/games/bisca/biscaEngine').BiscaMatchState;
      m.phase = 'PLAYING';
      m.history = Array.from({ length: historyLen }, (_, idx) => ({
        roundNumber: idx + 1,
        cardsCount: 5,
        results: [],
      }));
      m.players = m.players.map((p) => ({
        ...p,
        lives: p.id === hostUid ? humanLives : botLives,
        eliminated: (p.id === hostUid ? humanLives : botLives) <= 0,
        declaration: 1,
        tricksWon: 0,
      }));
    };

    const setTressetteState = (
      state: ReturnType<typeof createInitialRoomState>['state'],
      hostUid: string,
      historyLen: number,
      humanScore: number,
      botScore: number
    ) => {
      const m = state.match as import('../../src/games/tressette/tressetteEngine').TressetteMatchState;
      m.phase = 'PLAYING';
      m.history = Array.from({ length: historyLen }, (_, idx) => ({
        handNumber: idx + 1,
        results: [],
        cappottoByPlayerId: null,
      }));
      m.players = m.players.map((p) => ({
        ...p,
        score: p.id === hostUid ? humanScore : botScore,
        handThirds: 0,
      }));
    };

    // 1. Bisca: early exit (<2 rounds) & tied/ahead after 2 rounds -> NO penalty
    {
      const { state, hostUid, connected } = setupSoloRoom('bisca', 1000);
      setBiscaState(state, hostUid, 1, 1, 3);
      assert.equal(buildSoloAbandonPenaltyPayload(state), null);

      setBiscaState(state, hostUid, 2, 2, 2);
      assert.equal(buildSoloAbandonPenaltyPayload(state), null);

      setBiscaState(state, hostUid, 3, 3, 1);
      const res = applyClientAction({ state, uid: hostUid, msg: { type: 'leave_game' }, connectedUids: connected, nowMs: 2000 });
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.soloAbandonPenaltyPayload, undefined);
    }

    // 2. Bisca: losing after >= 2 rounds via leave_game, return_to_lobby, restart_match, and idle cleanup -> penalized
    for (const exitAction of ['leave_game', 'return_to_lobby', 'restart_match'] as const) {
      const { state, hostUid, connected } = setupSoloRoom('bisca', 1000);
      setBiscaState(state, hostUid, 2, 1, 3);
      const res = applyClientAction({ state, uid: hostUid, msg: { type: exitAction }, connectedUids: connected, nowMs: 2000 });
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.ok(res.soloAbandonPenaltyPayload, `expected penalty on ${exitAction}`);
        assert.equal(res.soloAbandonPenaltyPayload.eloLossScale, 0.5);
        assert.equal(res.soloAbandonPenaltyPayload.skipGamesPlayed, true);
        assert.equal(res.soloAbandonPenaltyPayload.humans[0].accountUserId, 'acc-solo-host');
        assert.equal(res.soloAbandonPenaltyPayload.humans[0].rank, 4);
        assert.equal(res.soloAbandonPenaltyPayload.bots.length, 3);
      }
    }

    // 3. Tressette: losing after >= 2 hands via empty-room alarm cleanup -> penalized; tied -> not penalized
    {
      const { state, hostUid } = setupSoloRoom('tressette_perdere', 1000);
      setTressetteState(state, hostUid, 2, 12, 12);
      assert.equal(buildSoloAbandonPenaltyPayload(state), null);

      setTressetteState(state, hostUid, 2, 30, 12);
      state.allDisconnectedSince = 2000;
      const tick = processServerAlarmTick(state, new Set(), 2000 + EMPTY_ROOM_CLEANUP_MS);
      assert.equal(tick.state, null);
      assert.ok(tick.soloAbandonPenaltyPayload);
      assert.equal(tick.soloAbandonPenaltyPayload.gameType, 'tressette_perdere');
      assert.equal(tick.soloAbandonPenaltyPayload.eloLossScale, 0.5);
      assert.equal(tick.soloAbandonPenaltyPayload.skipGamesPlayed, true);
    }

    // 4. Multi-human ranked room (2 humans + 2 bots) is NEVER touched by solo abandon penalty
    {
      const { state, hostUid, connected } = setupSoloRoom('bisca', 1000);
      // Add a second verified human participant to the snapshot
      state.matchParticipants = {
        ...state.matchParticipants,
        'u-second-human': { accountUserId: 'acc-second', isInitialBot: false },
      };
      setBiscaState(state, hostUid, 3, 1, 3);
      assert.equal(buildSoloAbandonPenaltyPayload(state), null);
      const res = applyClientAction({ state, uid: hostUid, msg: { type: 'leave_game' }, connectedUids: connected, nowMs: 2000 });
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.soloAbandonPenaltyPayload, undefined);
    }
  });

  it('tracks playerAvatarsByUid on create, join, rejoin, and cleans up on leave/kick', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'AVATAR',
      hostUid: 'u_host',
      hostName: 'Capitano',
      accountUserId: 'acc_host',
      avatarId: 'kraken',
      rules: DEFAULT_BISCA_RULES,
      nowMs: t0,
    });
    assert.deepEqual(state.playerAvatarsByUid, { u_host: 'kraken' });
    assert.equal(state.lobbyPlayers[0].avatarId, 'kraken');

    // Anonymous guest cannot spoof an avatar
    const anon = joinOrRejoinRoom({
      state,
      uid: 'u_anon',
      playerName: 'Ospite',
      avatarId: 'all_beers',
      nowMs: t0 + 50,
    });
    assert.equal(anon.ok, true);
    assert.equal(state.playerAvatarsByUid?.u_anon, undefined);

    const j1 = joinOrRejoinRoom({
      state,
      uid: 'u_guest',
      playerName: 'Mozzo',
      accountUserId: 'acc_guest',
      avatarId: 'cotton_parrot',
      nowMs: t0 + 100,
    });
    assert.equal(j1.ok, true);
    assert.deepEqual(state.playerAvatarsByUid, {
      u_host: 'kraken',
      u_guest: 'cotton_parrot',
    });

    // Rejoin preserves / refreshes avatar
    const rejoin = joinOrRejoinRoom({
      state,
      uid: 'u_guest',
      playerName: 'Mozzo',
      accountUserId: 'acc_guest',
      existingToken: j1.ok ? j1.sessionToken : undefined,
      avatarId: 'gatto_barile',
      nowMs: t0 + 200,
    });
    assert.equal(rejoin.ok, true);
    assert.equal(state.playerAvatarsByUid?.u_guest, 'gatto_barile');

    const snap = buildClientRoomSnapshot(state, 'u_host', new Set(['u_host', 'u_guest']), t0 + 300);
    assert.deepEqual(snap.playerAvatarsByUid, {
      u_host: 'kraken',
      u_guest: 'gatto_barile',
    });

    // Kick removes avatar from playerAvatarsByUid
    const kick = applyClientAction({
      state,
      uid: 'u_host',
      msg: { type: 'remove_player', targetId: 'u_guest' },
      connectedUids: new Set(['u_host', 'u_guest']),
      nowMs: t0 + 400,
    });
    assert.equal(kick.ok, true);
    assert.equal(state.playerAvatarsByUid?.u_guest, undefined);
    assert.equal(state.playerAvatarsByUid?.u_host, 'kraken');

    // Join again & self-leave removes avatar cleanly
    const j2 = joinOrRejoinRoom({
      state,
      uid: 'u_guest2',
      playerName: 'Marinaio',
      accountUserId: 'acc_guest2',
      avatarId: 'all_beers',
      nowMs: t0 + 500,
    });
    assert.equal(j2.ok, true);
    assert.equal(state.playerAvatarsByUid?.u_guest2, 'all_beers');
    const leave = applyClientAction({
      state,
      uid: 'u_guest2',
      msg: { type: 'leave_room' },
      connectedUids: new Set(['u_host', 'u_guest2']),
      nowMs: t0 + 600,
    });
    assert.equal(leave.ok, true);
    assert.equal(state.playerAvatarsByUid?.u_guest2, undefined);
  });

  it('shouldPersistRoomCheckpoint skips mid-trick/chat/reaction writes and flushes on checkpoints', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'CKPT01',
      hostUid: 'u_host',
      hostName: 'Capitano',
      gameType: 'briscola_chiamata',
      rules: { targetScore: 4, turnTimerSeconds: 15, botDifficulty: 'principiante' },
      nowMs: t0,
    });
    // Lobby always persists
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'LOBBY',
        prevPhase: null,
        nextState: state,
        connectedCount: 2,
        stateDirty: false,
        msSinceLastPersist: 0,
      }),
      true
    );

    // Move to active PLAYING match
    state.status = 'PLAYING';
    state.allDisconnectedSince = null;
    state.match = {
      ...(state.match ?? ({} as any)),
      phase: 'PLAYING',
    } as any;

    // Mid-trick play, chat, reaction, premove, TRICK_COMPLETE -> PLAYING skip SQLite
    for (const [prevPhase, actionType] of [
      ['PLAYING', 'play_card'],
      ['PLAYING', 'send_chat'],
      ['PLAYING', 'send_reaction'],
      ['PLAYING', 'set_premove'],
      ['TRICK_COMPLETE', undefined],
    ] as const) {
      assert.equal(
        shouldPersistRoomCheckpoint({
          prevStatus: 'PLAYING',
          prevPhase,
          nextState: state,
          actionType,
          connectedCount: 5,
          stateDirty: true,
          msSinceLastPersist: 3_000,
        }),
        false
      );
    }

    // Dirty safety flush after MAX_DIRTY_PERSIST_INTERVAL_MS
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'PLAYING',
        prevPhase: 'PLAYING',
        nextState: state,
        actionType: 'send_chat',
        connectedCount: 5,
        stateDirty: true,
        msSinceLastPersist: MAX_DIRTY_PERSIST_INTERVAL_MS,
      }),
      true
    );

    // Phase checkpoints always persist
    for (const nextPhase of ['TRICK_COMPLETE', 'ROUND_SUMMARY', 'GAME_OVER', 'CALL_CARD'] as const) {
      state.match = { ...(state.match as any), phase: nextPhase };
      assert.equal(
        shouldPersistRoomCheckpoint({
          prevStatus: 'PLAYING',
          prevPhase: 'PLAYING',
          nextState: state,
          connectedCount: 5,
          stateDirty: false,
          msSinceLastPersist: 100,
        }),
        true
      );
    }

    // AUCTION -> PLAYING persists
    state.match = { ...(state.match as any), phase: 'PLAYING' };
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'PLAYING',
        prevPhase: 'AUCTION',
        nextState: state,
        connectedCount: 5,
        stateDirty: false,
        msSinceLastPersist: 100,
      }),
      true
    );

    // Empty room / voluntary leave / kick / convert always persist
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'PLAYING',
        prevPhase: 'PLAYING',
        nextState: state,
        connectedCount: 0,
        stateDirty: false,
        msSinceLastPersist: 100,
      }),
      true
    );
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'PLAYING',
        prevPhase: 'PLAYING',
        nextState: state,
        isVoluntaryLeave: true,
        connectedCount: 4,
        stateDirty: false,
        msSinceLastPersist: 100,
      }),
      true
    );
    assert.equal(
      shouldPersistRoomCheckpoint({
        prevStatus: 'PLAYING',
        prevPhase: 'PLAYING',
        nextState: state,
        hasKickOrConvert: true,
        connectedCount: 4,
        stateDirty: false,
        msSinceLastPersist: 100,
      }),
      true
    );
  });
});
