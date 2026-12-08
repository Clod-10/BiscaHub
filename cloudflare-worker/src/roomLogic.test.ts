import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BISCA_RULES } from '../../src/game/biscaEngine';
import {
  applyClientAction,
  BID_PAUSE_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  buildClientRoomSnapshot,
  captureRoomAlertState,
  createInitialRoomState,
  EMPTY_ROOM_CLEANUP_MS,
  evaluateRejoinStatus,
  evaluateRoomPushAlerts,
  findStaleConnectedUids,
  getNextScheduledAlarmMs,
  handleMemberConnected,
  handleMemberDisconnected,
  HEARTBEAT_PROBE_MS,
  HEARTBEAT_STALE_MS,
  HOST_DISCONNECT_FAILOVER_MS,
  isValidFcmToken,
  joinOrRejoinRoom,
  PREMOVE_ACTION_DELAY_MS,
  processServerAlarmTick,
  sanitizeMatchForViewer,
  verifyMemberToken,
} from './roomLogic';
import { parseFcmServiceAccount } from './fcm';
import {
  extractBearerToken,
  extractWsSubprotocolToken,
  isOriginAllowed,
} from './security';

describe('Cloudflare Worker security helpers', () => {
  it('enforces strict CORS origin allowlist', () => {
    assert.equal(isOriginAllowed('https://biscahub.ai.studio'), true);
    assert.equal(isOriginAllowed('http://localhost:3000'), true);
    assert.equal(isOriginAllowed('capacitor://localhost'), true);
    assert.equal(isOriginAllowed('https://preview-123.run.app'), true);
    assert.equal(isOriginAllowed('https://biscahub-realtime.example.workers.dev'), true);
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

    // Host drops while guest remains connected
    const remaining = new Set(['pirate_guest_0002']);
    handleMemberDisconnected(state, 'pirate_host_0001', remaining, t0 + 1_000);
    assert.equal(state.offlineUids.includes('pirate_host_0001'), true);
    assert.equal(state.hostFailoverAt, t0 + 1_000 + HOST_DISCONNECT_FAILOVER_MS);

    // Tick before failover deadline -> still original host
    const earlyTick = processServerAlarmTick(state, remaining, t0 + 5_000);
    assert.equal(earlyTick.state?.hostUid, 'pirate_host_0001');

    // Tick after failover deadline -> guest promoted to host
    const failoverTick = processServerAlarmTick(state, remaining, t0 + 9_500);
    assert.equal(failoverTick.changed, true);
    assert.equal(failoverTick.state?.hostUid, 'pirate_guest_0002');

    // Last connected player drops -> empty room cleaned up after 10 minutes
    const emptySet = new Set<string>();
    handleMemberDisconnected(state, 'pirate_guest_0002', emptySet, t0 + 10_000);
    const cleanupTick = processServerAlarmTick(
      state,
      emptySet,
      t0 + 10_000 + EMPTY_ROOM_CLEANUP_MS + 1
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

    // Test Live Chat + 2.5s server cooldown + 20-message cap
    const chat1 = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Tutti a bordo!' },
      connectedUids: connected,
      nowMs: now + 20,
    });
    assert.equal(chat1.ok, true);
    if (chat1.ok) assert.equal(chat1.newChatMessage?.text, 'Tutti a bordo!');

    const chatCooldown = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'send_chat', text: 'Troppo veloce!' },
      connectedUids: connected,
      nowMs: now + 500,
    });
    assert.equal(chatCooldown.ok, false);
    if (!chatCooldown.ok) assert.equal(chatCooldown.code, 'COOLDOWN');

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
  });

  it('detects stale silently-killed lobby members via heartbeat timeout and marks them offline', () => {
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

    // Next alarm schedules direct eviction at +5s (HEARTBEAT_STALE_MS) when socketLiveness is tracked
    const liveness = new Map([
      ['pirate_host_0001', { lastSeenAt: t0 + 200 }],
      ['pirate_guest_0002', { lastSeenAt: t0 + 200 }],
    ]);
    assert.equal(getNextScheduledAlarmMs(state, connected, liveness), t0 + 200 + HEARTBEAT_STALE_MS);
    assert.equal(HEARTBEAT_PROBE_MS, HEARTBEAT_STALE_MS);

    // Host pings within the 5s window; just before 5s neither player is stale
    state.playerPings['pirate_host_0001'] = t0 + 200 + HEARTBEAT_STALE_MS - 1_000;
    assert.deepEqual(
      findStaleConnectedUids(state, connected, t0 + 200 + HEARTBEAT_STALE_MS - 1),
      []
    );

    // At +5s (HEARTBEAT_STALE_MS), silent guest is detected as stale while host remains healthy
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

    // Host converts Guest2 to a bot during match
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
});
