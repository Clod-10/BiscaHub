import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../../../src/games/bisca/biscaEngine';
import {
  DEFAULT_TRESSETTE_RULES,
  getLegalCardsForTressettePlay,
  type TressetteMatchState,
} from '../../../src/games/tressette/tressetteEngine';
import {
  TRESSETTE_ASSO_ATTACKER_PHRASES,
  TRESSETTE_ASSO_TABLE_MOCK_PHRASES,
  TRESSETTE_ASSO_VICTIM_PHRASES,
} from '../../../src/games/tressette/tressetteBotReactions';
import {
  isBiscaRules,
  isTressetteMatchState,
  isTressetteRules,
} from '../../../src/services/realtimeProtocol';
import { LEGGE_IVAN_OVERLAY_DURATION_MS } from '../../../src/utils/handHelpers';
import {
  applyClientAction,
  BOT_ACTION_DELAY_MS,
  buildClientRoomSnapshot,
  buildOnlineMatchScoringPayload,
  buildUnrankedOnlineOfflineStatsPayload,
  captureRoomAlertState,
  createInitialRoomState,
  evaluateRoomPollStatus,
  evaluateRoomPushAlerts,
  handleMemberDisconnected,
  joinOrRejoinRoom,
  MAX_HUMAN_REACTIONS_PER_HAND,
  NUDGE_COOLDOWN_MS,
  NUDGE_ELIGIBLE_AFTER_MS,
  PREMOVE_ACTION_DELAY_MS,
  processServerAlarmTick,
  type ServerRoomState,
} from '../roomLogic';
import { sanitizeTressetteMatchForViewer, tressetteServerAdapter } from './tressetteAdapter';

function card(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function asTressetteMatch(state: ServerRoomState): TressetteMatchState {
  assert.ok(isTressetteMatchState(state.match), 'expected TressetteMatchState');
  return state.match;
}

describe('Tressette server adapter & multi-game room lifecycle', () => {
  it('switches cleanly between Bisca and Tressette in LOBBY, normalizes rules, and enforces 4..8 players on start', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRES01',
      hostUid: 'pirate_host_0001',
      hostName: 'Capitano',
      rules: {
        initialLives: 3,
        initialCards: 5,
        turnTimerSeconds: 20,
        botDifficulty: 'difficile',
        botPersonalities: true,
      },
      nowMs: t0,
    });
    const connected = new Set(['pirate_host_0001']);

    // Switch to Tressette even with 1 player in lobby (to configure options before friends/bots join)
    const switchRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'tressette_perdere' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(switchRes.ok, true);
    assert.equal(state.gameType, 'tressette_perdere');
    assert.ok(isTressetteRules(state.rules));
    assert.equal(state.rules.targetScore, 71);
    assert.equal(state.rules.turnTimerSeconds, 0);
    assert.equal(state.rules.botDifficulty, 'intermedio');
    assert.equal(state.rules.botPersonalities, false);

    // Update Tressette rules (valid targetScore 51)
    const updRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: {
        type: 'update_rules',
        rules: {
          targetScore: 51,
          turnTimerSeconds: 15,
          botDifficulty: 'difficile',
          botPersonalities: true,
        },
      },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(updRes.ok, true);
    assert.ok(isTressetteRules(state.rules));
    assert.equal(state.rules.targetScore, 51);
    assert.equal(state.rules.turnTimerSeconds, 15);

    // Add 2 bots -> 3 players total -> start_match MUST be rejected (< 4)
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: t0 + 250,
    });
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Davy Jones' },
      connectedUids: connected,
      nowMs: t0 + 260,
    });
    const tooFew = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(tooFew.ok, false);
    if (!tooFew.ok) {
      assert.match(tooFew.message, /4 pirati/);
    }

    // Switch back to Bisca resets rules to Bisca defaults
    const backRes = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'bisca' },
      connectedUids: connected,
      nowMs: t0 + 320,
    });
    assert.equal(backRes.ok, true);
    assert.ok(isBiscaRules(state.rules));
    assert.equal(state.rules.turnTimerSeconds, 0);
    assert.equal(state.rules.botDifficulty, 'intermedio');
    assert.equal(state.rules.botPersonalities, false);

    // Switch back to Tressette resets rules to Tressette defaults & adds 3rd bot -> start_match succeeds!
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'set_game_type', gameType: 'tressette_perdere' },
      connectedUids: connected,
      nowMs: t0 + 340,
    });
    assert.ok(isTressetteRules(state.rules));
    assert.equal(state.rules.targetScore, 71);
    assert.equal(state.rules.turnTimerSeconds, 0);
    assert.equal(state.rules.botDifficulty, 'intermedio');
    assert.equal(state.rules.botPersonalities, false);
    assert.equal(state.rules.leggeIvanEnabled, false);
    applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'add_bot', botName: 'Jack Sparrow' },
      connectedUids: connected,
      nowMs: t0 + 350,
    });
    const started = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(started.ok, true);
    const match = asTressetteMatch(state);
    assert.equal(match.phase, 'PLAYING');
    assert.equal(match.cardsPerPlayer, 10);
    assert.equal(state.bidPauseUntil, null);

    // Bisca-only 'bid' action is rejected on a Tressette match
    const bidAttempt = applyClientAction({
      state,
      uid: 'pirate_host_0001',
      msg: { type: 'bid', value: 1, roundIndex: 0, turnIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 450,
    });
    assert.equal(bidAttempt.ok, false);
  });

  it('sanitizes opponent hands and premoves strictly while keeping 7p exposedRemovedCard and voids public', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRES7P',
      hostUid: 'pirate_p1_0001',
      hostName: 'Capitano',
      gameType: 'tressette_perdere',
      rules: DEFAULT_TRESSETTE_RULES,
      accountUserId: 'usr_p1',
      specialRules: ['legge_ivan_perpetua'], // inactive when leggeIvanEnabled is false (DEFAULT_TRESSETTE_RULES)
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'Mozzo',
      accountUserId: 'usr_p2',
      nowMs: t0 + 10,
    });
    const connected = new Set(['pirate_p1_0001', 'pirate_p2_0002']);
    for (let i = 0; i < 5; i++) {
      applyClientAction({
        state,
        uid: 'pirate_p1_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 20 + i,
      });
    }
    assert.equal(state.lobbyPlayers.length, 7);

    const start = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(start.ok, true);
    const match = asTressetteMatch(state);
    assert.equal(match.cardsPerPlayer, 5);
    assert.equal(match.removedCards.length, 5);
    assert.ok(match.exposedRemovedCard, '7-player hand must expose the removed 5');
    assert.equal(match.exposedRemovedCard!.rank, 5);

    // Put a synthetic premove on both humans and a public void
    const p1Seat = match.players.find((p) => p.id === 'pirate_p1_0001')!;
    const p2Seat = match.players.find((p) => p.id === 'pirate_p2_0002')!;
    match.premoves = [
      { playerId: p1Seat.id, cardId: p1Seat.hand[0].id },
      { playerId: p2Seat.id, cardId: p2Seat.hand[0].id },
    ];
    match.knownVoidSuitsByPlayer = { [p2Seat.id]: ['denari'] };

    const snapP1 = buildClientRoomSnapshot(state, 'pirate_p1_0001', connected, t0 + 200);
    assert.ok(isTressetteMatchState(snapP1.match));
    // Exposed removed 5 & voids are visible to every viewer
    assert.deepEqual(snapP1.match.exposedRemovedCard, match.exposedRemovedCard);
    assert.deepEqual(snapP1.match.knownVoidSuitsByPlayer, { [p2Seat.id]: ['denari'] });
    // P1 sees own real hand, every other seat is masked preserving length 5
    for (const seat of snapP1.match.players) {
      assert.equal(seat.hand.length, 5);
      if (seat.id === 'pirate_p1_0001') {
        assert.equal(seat.hand.every((c) => !c.id.startsWith('hidden-')), true);
      } else {
        assert.equal(seat.hand.every((c) => c.id.startsWith('hidden-')), true);
      }
    }
    // P1 sees own premove cardId, opponent premove cardId is masked
    assert.equal(
      snapP1.match.premoves.find((pm) => pm.playerId === p1Seat.id)?.cardId,
      p1Seat.hand[0].id
    );
    assert.equal(
      snapP1.match.premoves.find((pm) => pm.playerId === p2Seat.id)?.cardId,
      'hidden-premove'
    );

    // Direct sanitizer check for non-member viewer masks every seat
    const spectatorView = sanitizeTressetteMatchForViewer(match, 'unknown_viewer');
    assert.equal(
      spectatorView.players.every((p) => p.hand.every((c) => c.id.startsWith('hidden-'))),
      true
    );
  });

  it('rejects illegal Trick-1 Bastoni plays, follow-suit violations, and auto-cancels illegal premoves', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRESLG',
      hostUid: 'pirate_p1_0001',
      hostName: 'P1',
      gameType: 'tressette_perdere',
      rules: { ...DEFAULT_TRESSETTE_RULES, turnTimerSeconds: 20 },
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_p2_0002', playerName: 'P2', nowMs: t0 + 10 });
    joinOrRejoinRoom({ state, uid: 'pirate_p3_0003', playerName: 'P3', nowMs: t0 + 20 });
    joinOrRejoinRoom({ state, uid: 'pirate_p4_0004', playerName: 'P4', nowMs: t0 + 30 });
    const connected = new Set([
      'pirate_p1_0001',
      'pirate_p2_0002',
      'pirate_p3_0003',
      'pirate_p4_0004',
    ]);
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    const match = asTressetteMatch(state);

    // Deterministic Trick-1 hands with counterclockwise order: p1(0) -> p4(3) -> p3(2) -> p2(1)
    match.players = [
      { id: 'pirate_p1_0001', name: 'P1', isBot: false, score: 0, tricksWon: 0, handThirds: 0, hand: [card('denari', 5), card('bastoni', 1), card('coppe', 6)] },
      { id: 'pirate_p2_0002', name: 'P2', isBot: false, score: 0, tricksWon: 0, handThirds: 0, hand: [card('coppe', 7), card('spade', 6), card('bastoni', 4)] },
      { id: 'pirate_p3_0003', name: 'P3', isBot: false, score: 0, tricksWon: 0, handThirds: 0, hand: [card('spade', 5), card('bastoni', 10), card('coppe', 4)] },
      { id: 'pirate_p4_0004', name: 'P4', isBot: false, score: 0, tricksWon: 0, handThirds: 0, hand: [card('denari', 7), card('spade', 4), card('bastoni', 2)] },
    ];
    match.turnIndex = 0;
    match.leadPlayerIndex = 0;
    match.trickIndex = 0;
    match.tableTrick = [];
    match.premoves = [];

    // 1. Out-of-turn play rejected with FORBIDDEN
    const outOfTurn = applyClientAction({
      state,
      uid: 'pirate_p4_0004',
      msg: { type: 'play_card', cardId: 'denari-7', roundIndex: 0, turnIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 150,
    });
    assert.equal(outOfTurn.ok, false);
    if (!outOfTurn.ok) assert.equal(outOfTurn.code, 'FORBIDDEN');

    // 2. Leading Bastoni on Trick 1 when holding non-Bastoni is rejected
    const leadBastoni = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'play_card', cardId: 'bastoni-1', roundIndex: 0, turnIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 160,
    });
    assert.equal(leadBastoni.ok, false);
    if (!leadBastoni.ok) {
      assert.equal(leadBastoni.code, 'INVALID_ACTION');
      assert.match(leadBastoni.message, /Bastoni/);
    }

    // 3. P4 premoves spade-4 (off-suit if P1 leads denari!) and P3 premoves bastoni-10 (illegal on Trick 1!)
    applyClientAction({
      state,
      uid: 'pirate_p4_0004',
      msg: { type: 'set_premove', cardId: 'spade-4', roundIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 170,
    });
    applyClientAction({
      state,
      uid: 'pirate_p3_0003',
      msg: { type: 'set_premove', cardId: 'bastoni-10', roundIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 175,
    });
    assert.equal(asTressetteMatch(state).premoves.length, 2);

    // 4. P1 leads denari-5 -> P4's turn! P4 holds denari-7 so premove spade-4 is ILLEGAL -> auto-stripped!
    const p1Play = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'play_card', cardId: 'denari-5', roundIndex: 0, turnIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(p1Play.ok, true);
    const afterP1 = asTressetteMatch(state);
    assert.equal(afterP1.turnIndex, 3); // counterclockwise: 0 -> 3 (P4)
    assert.equal(
      afterP1.premoves.some((pm) => pm.playerId === 'pirate_p4_0004'),
      false,
      'illegal premove must be auto-stripped when turn arrives'
    );
    assert.equal(state.nextBotActionAt, null);
    assert.ok(state.turnDeadlineAt && state.turnDeadlineAt > t0 + 200);

    // 5. P4 trying to play spade-4 manually while holding denari-7 is rejected with follow-suit error
    const wrongSuit = applyClientAction({
      state,
      uid: 'pirate_p4_0004',
      msg: { type: 'play_card', cardId: 'spade-4', roundIndex: 0, turnIndex: 3 },
      connectedUids: connected,
      nowMs: t0 + 250,
    });
    assert.equal(wrongSuit.ok, false);
    if (!wrongSuit.ok) {
      assert.equal(wrongSuit.code, 'INVALID_ACTION');
      assert.match(wrongSuit.message, /seme/i);
    }

    // 6. P2 sets a LEGAL premove (coppe-7; P2 is void in denari and coppe is non-Bastoni!)
    applyClientAction({
      state,
      uid: 'pirate_p2_0002',
      msg: { type: 'set_premove', cardId: 'coppe-7', roundIndex: 0 },
      connectedUids: connected,
      nowMs: t0 + 260,
    });

    // 7. P4 plays denari-7 -> P3's turn! P3 is void in denari, holds spade-5 & bastoni-10; Trick-1 Bastoni premove auto-stripped!
    const p4Play = applyClientAction({
      state,
      uid: 'pirate_p4_0004',
      msg: { type: 'play_card', cardId: 'denari-7', roundIndex: 0, turnIndex: 3 },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(p4Play.ok, true);
    assert.equal(asTressetteMatch(state).turnIndex, 2); // P3
    assert.equal(
      asTressetteMatch(state).premoves.some((pm) => pm.playerId === 'pirate_p3_0003'),
      false,
      'illegal Trick-1 Bastoni premove must be auto-stripped'
    );

    // 8. P3 discarding bastoni-10 manually on Trick 1 is rejected
    const p3Bastoni = applyClientAction({
      state,
      uid: 'pirate_p3_0003',
      msg: { type: 'play_card', cardId: 'bastoni-10', roundIndex: 0, turnIndex: 2 },
      connectedUids: connected,
      nowMs: t0 + 350,
    });
    assert.equal(p3Bastoni.ok, false);

    // 9. P3 plays spade-5 -> P2's turn! P2's legal premove (coppe-7) schedules at +140ms and executes on alarm tick!
    const p3Play = applyClientAction({
      state,
      uid: 'pirate_p3_0003',
      msg: { type: 'play_card', cardId: 'spade-5', roundIndex: 0, turnIndex: 2 },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(p3Play.ok, true);
    assert.equal(state.nextBotActionAt, t0 + 400 + PREMOVE_ACTION_DELAY_MS);

    const premoveTick = processServerAlarmTick(state, connected, t0 + 400 + PREMOVE_ACTION_DELAY_MS);
    assert.equal(premoveTick.changed, true);
    const afterTrick = asTressetteMatch(state);
    assert.equal(afterTrick.phase, 'TRICK_COMPLETE');
    assert.equal(afterTrick.tableTrick.length, 4);
    assert.equal(afterTrick.lastTrickWinnerId, 'pirate_p4_0004');
  });

  it('supports turn timer auto-play, ship bell (nudge_turn), FCM push alerts, per-hand reaction quota, and bot reactions', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRESNT',
      hostUid: 'pirate_p1_0001',
      hostName: 'Capitano',
      gameType: 'tressette_perdere',
      rules: {
        targetScore: 71,
        turnTimerSeconds: 15,
        botDifficulty: 'intermedio',
        botPersonalities: true,
      },
      nowMs: t0,
    });
    joinOrRejoinRoom({ state, uid: 'pirate_p2_0002', playerName: 'Elena', nowMs: t0 + 10 });
    const connected = new Set(['pirate_p1_0001', 'pirate_p2_0002']);
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: t0 + 20,
    });
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'add_bot', botName: 'Davy Jones' },
      connectedUids: connected,
      nowMs: t0 + 25,
    });
    state.pushTokens = {
      pirate_p1_0001: 'fcm_token_p1_12345678901234567890',
      pirate_p2_0002: 'fcm_token_p2_12345678901234567890',
    };

    const prevAlert = captureRoomAlertState(state, t0 + 50);
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    // Match start notifies non-host Elena only (no duplicate first-turn alert)
    const startAlerts = evaluateRoomPushAlerts({
      prev: prevAlert,
      nextState: state,
      actorUid: 'pirate_p1_0001',
      nowMs: t0 + 100,
    });
    assert.equal(startAlerts.length, 1);
    assert.equal(startAlerts[0].uid, 'pirate_p2_0002');
    assert.equal(startAlerts[0].eventType, 'match_start');

    // Advance bots if needed until a human seat is active
    let now = t0 + 100;
    for (let step = 0; step < 6; step++) {
      const m = asTressetteMatch(state);
      const seat = m.players[m.turnIndex];
      if (m.phase === 'PLAYING' && !seat.isBot) break;
      now += BOT_ACTION_DELAY_MS + 10;
      processServerAlarmTick(state, connected, now);
    }

    const activeHuman = asTressetteMatch(state).players[asTressetteMatch(state).turnIndex];
    assert.equal(activeHuman.isBot, false);
    const otherHumanUid =
      activeHuman.id === 'pirate_p1_0001' ? 'pirate_p2_0002' : 'pirate_p1_0001';

    // /poll status reflects active human turn cleanly with bidPauseActive === false
    const pollActive = evaluateRoomPollStatus(state, activeHuman.id, now + 50);
    assert.equal(pollActive.active, true);
    assert.equal(pollActive.isMyTurn, true);
    assert.equal(pollActive.bidPauseActive, false);

    // Bell too early -> COOLDOWN
    const earlyBell = applyClientAction({
      state,
      uid: otherHumanUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: now + 2_000,
    });
    assert.equal(earlyBell.ok, false);
    if (!earlyBell.ok) assert.equal(earlyBell.code, 'COOLDOWN');

    // Bell after 10s -> succeeds with nudgeEvent + push alert; immediate retry -> COOLDOWN
    const bellAt = now + NUDGE_ELIGIBLE_AFTER_MS + 100;
    const bellOk = applyClientAction({
      state,
      uid: otherHumanUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: bellAt,
    });
    assert.equal(bellOk.ok, true);
    if (bellOk.ok) {
      assert.equal(bellOk.nudgeEvent?.targetUid, activeHuman.id);
      assert.equal(bellOk.extraPushAlerts?.[0]?.eventType, 'turn_nudge');
    }
    const bellSpam = applyClientAction({
      state,
      uid: otherHumanUid,
      msg: { type: 'nudge_turn' },
      connectedUids: connected,
      nowMs: bellAt + NUDGE_COOLDOWN_MS - 1_000,
    });
    assert.equal(bellSpam.ok, false);

    // Per-round human quick reaction quota (max 3 per round)
    assert.equal(MAX_HUMAN_REACTIONS_PER_HAND, 3);
    for (let r = 0; r < MAX_HUMAN_REACTIONS_PER_HAND; r++) {
      const rx = applyClientAction({
        state,
        uid: otherHumanUid,
        msg: { type: 'send_reaction', emoji: '🍺', text: 'Beers?' },
        connectedUids: connected,
        nowMs: bellAt + 200 + r * 50,
      });
      assert.equal(rx.ok, true);
    }
    const rxBlocked = applyClientAction({
      state,
      uid: otherHumanUid,
      msg: { type: 'send_reaction', emoji: '🔥', text: 'Godo!' },
      connectedUids: connected,
      nowMs: bellAt + 400,
    });
    assert.equal(rxBlocked.ok, false);

    // Turn timeout triggers legal bot-assisted auto-play and fires turn_play push if next turn is the other human
    const preTimeoutAlert = captureRoomAlertState(state, state.turnDeadlineAt!);
    const cardsBefore = activeHuman.hand.length;
    const timeoutAt = state.turnDeadlineAt! + 10;
    const timeoutTick = processServerAlarmTick(state, connected, timeoutAt);
    assert.equal(timeoutTick.changed, true);
    const updatedActive = asTressetteMatch(state).players.find((p) => p.id === activeHuman.id)!;
    assert.equal(updatedActive.hand.length, cardsBefore - 1);

    const turnAlerts = evaluateRoomPushAlerts({
      prev: preTimeoutAlert,
      nextState: state,
      actorUid: null,
      nowMs: timeoutAt,
    });
    for (const alert of turnAlerts) {
      assert.equal(alert.eventType, 'turn_play');
      assert.match(alert.body, /Asso di Bastoni/);
    }
  });

  it('runs a full ranked 4p Tressette match to GAME_OVER via actions & alarms, supports convert_to_bot verdicts, rematch gate, and scoring payloads', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRESRK',
      hostUid: 'pirate_p1_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      gameType: 'tressette_perdere',
      rules: {
        targetScore: 31,
        turnTimerSeconds: 0,
        botDifficulty: 'difficile',
        botPersonalities: true,
      },
      nowMs: t0,
    });
    joinOrRejoinRoom({
      state,
      uid: 'pirate_p2_0002',
      playerName: 'Marco',
      accountUserId: 'usr_marco',
      nowMs: t0 + 10,
    });
    const connected = new Set(['pirate_p1_0001', 'pirate_p2_0002']);
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'add_bot', botName: 'Barbossa' },
      connectedUids: connected,
      nowMs: t0 + 20,
    });
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'add_bot', botName: 'Jack Sparrow' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });

    const startRes = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(startRes.ok, true);
    assert.equal(state.matchRanked, true);

    // Play full match until GAME_OVER (humans play legal cards, bots/tricks advance via alarms)
    let now = t0 + 200;
    let safetySteps = 0;
    let sawRoundSummary = false;
    while (asTressetteMatch(state).phase !== 'GAME_OVER' && safetySteps < 600) {
      safetySteps += 1;
      const m = asTressetteMatch(state);

      if (m.phase === 'TRICK_COMPLETE') {
        assert.ok(state.trickAdvanceAt !== null);
        now = Math.max(now + 10, state.trickAdvanceAt!);
        const tick = processServerAlarmTick(state, connected, now);
        assert.equal(tick.changed, true);
        continue;
      }

      if (m.phase === 'ROUND_SUMMARY') {
        sawRoundSummary = true;
        // Non-host cannot start next hand
        const guestNext = applyClientAction({
          state,
          uid: 'pirate_p2_0002',
          msg: { type: 'next_round', roundIndex: m.roundIndex },
          connectedUids: connected,
          nowMs: now + 50,
        });
        assert.equal(guestNext.ok, false);

        // Host starts next hand
        now += 100;
        const hostNext = applyClientAction({
          state,
          uid: 'pirate_p1_0001',
          msg: { type: 'next_round', roundIndex: m.roundIndex },
          connectedUids: connected,
          nowMs: now,
        });
        assert.equal(hostNext.ok, true);
        continue;
      }

      const active = m.players[m.turnIndex];
      if (active.isBot || active.hand.length === 1) {
        assert.ok(state.nextBotActionAt !== null);
        now = Math.max(now + 10, state.nextBotActionAt!);
        const tick = processServerAlarmTick(state, connected, now);
        assert.equal(tick.changed, true);
      } else {
        const legal = getLegalCardsForTressettePlay({
          hand: active.hand,
          tableTrick: m.tableTrick,
          trickIndex: m.trickIndex,
        });
        assert.ok(legal.length > 0);
        now += 50;
        const played = applyClientAction({
          state,
          uid: active.id,
          msg: {
            type: 'play_card',
            cardId: legal[0].id,
            roundIndex: m.roundIndex,
            turnIndex: m.turnIndex,
          },
          connectedUids: connected,
          nowMs: now,
        });
        assert.equal(played.ok, true);
      }
    }

    const finished = asTressetteMatch(state);
    assert.equal(finished.phase, 'GAME_OVER');
    assert.equal(sawRoundSummary, true, 'target 31 must play at least 2 hands');
    assert.ok(finished.loserId !== null);
    assert.ok(finished.winnerIds.length >= 1);

    // Ranked scoring payload matches Tressette D1 contract & luckContext
    const scoring = buildOnlineMatchScoringPayload(state);
    assert.ok(scoring !== null);
    assert.equal(scoring!.gameType, 'tressette_perdere');
    assert.deepEqual(scoring!.luckContext, { tressetteTargetScore: 31 });
    assert.equal(scoring!.humans.length, 2);
    assert.equal(scoring!.bots.length, 2);
    for (const h of scoring!.humans) {
      assert.ok(h.tressette);
      assert.equal(h.tressette!.handsPlayed, finished.history.length);
      assert.equal(h.bisca, undefined);
    }

    // Rematch readiness gate: host cannot restart while online guest Marco is not ready
    const blockedRematch = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'restart_match' },
      connectedUids: connected,
      nowMs: now + 100,
    });
    assert.equal(blockedRematch.ok, false);

    applyClientAction({
      state,
      uid: 'pirate_p2_0002',
      msg: { type: 'toggle_rematch_ready', ready: true },
      connectedUids: connected,
      nowMs: now + 150,
    });
    const rematchOk = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'restart_match' },
      connectedUids: connected,
      nowMs: now + 200,
    });
    assert.equal(rematchOk.ok, true);
    assert.equal(asTressetteMatch(state).phase, 'PLAYING');
    assert.equal(asTressetteMatch(state).roundIndex, 0);

    // Abandonment verdict test: offline Marco converted with 'loss' -> last rank & no bot-polluted stats
    connected.delete('pirate_p2_0002');
    handleMemberDisconnected(state, 'pirate_p2_0002', connected, now + 300);

    const missingVerdict = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p2_0002' },
      connectedUids: connected,
      nowMs: now + 350,
    });
    assert.equal(missingVerdict.ok, false);

    const convLoss = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'convert_to_bot', targetPlayerId: 'pirate_p2_0002', abandonVerdict: 'loss' },
      connectedUids: connected,
      nowMs: now + 360,
    });
    assert.equal(convLoss.ok, true);
    assert.equal(
      asTressetteMatch(state).players.find((p) => p.id === 'pirate_p2_0002')?.isBot,
      true
    );

    // Simulate GAME_OVER with ex aequo winners (Claudio + Barbossa tied at 12, Marco bot at 15, Jack at 75)
    const m2 = asTressetteMatch(state);
    m2.phase = 'GAME_OVER';
    m2.players.forEach((p) => {
      if (p.id === 'pirate_p1_0001') p.score = 12;
      else if (p.id === 'pirate_p2_0002') p.score = 15;
      else if (p.name === 'Barbossa') p.score = 12;
      else p.score = 75;
    });
    m2.winnerIds = m2.players.filter((p) => p.score === 12).map((p) => p.id);
    m2.loserId = m2.players.find((p) => p.score === 75)!.id;

    const summary = tressetteServerAdapter.extractMatchScoreSummary(m2);
    const winners = summary.filter((s) => s.isWinner);
    assert.equal(winners.length, 2);
    assert.equal(winners.every((w) => w.rank === 1), true);

    const lossPayload = buildOnlineMatchScoringPayload(state);
    assert.ok(lossPayload);
    const marcoEntry = lossPayload!.humans.find((h) => h.accountUserId === 'usr_marco')!;
    const claudioEntry = lossPayload!.humans.find((h) => h.accountUserId === 'usr_claudio')!;
    assert.equal(claudioEntry.rank, 1);
    assert.equal(claudioEntry.isWinner, true);
    assert.equal(marcoEntry.isWinner, false);
    assert.ok(marcoEntry.rank > 4, 'abandon loss must rank strictly below all active seats');
    assert.equal(marcoEntry.tressette, undefined, 'abandon loss must not pollute stats with bot play');
  });

  it('routes unranked Tressette online bot matches (non-Avanzato) to offline stats instead of ranked ELO', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'TRESUN',
      hostUid: 'pirate_p1_0001',
      hostName: 'Claudio',
      accountUserId: 'usr_claudio',
      gameType: 'tressette_perdere',
      rules: {
        targetScore: 71,
        turnTimerSeconds: 0,
        botDifficulty: 'intermedio',
        botPersonalities: false,
      },
      nowMs: t0,
    });
    const connected = new Set(['pirate_p1_0001']);
    for (let i = 0; i < 3; i++) {
      applyClientAction({
        state,
        uid: 'pirate_p1_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 10 + i,
      });
    }
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 50,
    });
    assert.equal(state.matchRanked, false);

    const m = asTressetteMatch(state);
    m.phase = 'GAME_OVER';
    m.players[0].score = 10;
    m.players[1].score = 20;
    m.players[2].score = 30;
    m.players[3].score = 74;
    m.winnerIds = [m.players[0].id];
    m.loserId = m.players[3].id;

    assert.equal(buildOnlineMatchScoringPayload(state), null);
    const offlinePayload = buildUnrankedOnlineOfflineStatsPayload(state);
    assert.ok(offlinePayload !== null);
    assert.equal(offlinePayload!.gameType, 'tressette_perdere');
    assert.equal(offlinePayload!.entries.length, 1);
    assert.equal(offlinePayload!.entries[0].request.gameType, 'tressette_perdere');
    assert.equal(offlinePayload!.entries[0].request.botDifficulty, 'intermedio');
    assert.ok(offlinePayload!.entries[0].request.tressette);
  });

  it('propagates leggeIvanEnabled from update_rules into Tressette match and triggers server revival at 45 pts on targetScore 51', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'IVAN51',
      hostUid: 'pirate_p1_0001',
      hostName: 'Claudio',
      gameType: 'tressette_perdere',
      nowMs: t0,
    });
    const connected = new Set(['pirate_p1_0001']);
    for (let i = 0; i < 3; i++) {
      applyClientAction({
        state,
        uid: 'pirate_p1_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 10 + i,
      });
    }

    const rulesRes = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: {
        type: 'update_rules',
        rules: {
          targetScore: 51,
          turnTimerSeconds: 0,
          botDifficulty: 'intermedio',
          botPersonalities: false,
          leggeIvanEnabled: true,
        },
      },
      connectedUids: connected,
      nowMs: t0 + 25,
    });
    assert.equal(rulesRes.ok, true);

    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 35,
    });

    const m = asTressetteMatch(state);
    assert.equal(m.rules.targetScore, 51);
    assert.equal(m.rules.leggeIvanEnabled, true);
    assert.equal(m.leggeIvanUsed, false);

    // Prepare final trick where host breaches 51 (46 + 11 = 57) -> server alarm revives host at 45 and emits ROUND_SUMMARY
    const hostIdx = m.players.findIndex((p) => p.id === 'pirate_p1_0001');
    const idx1 = (hostIdx + 1) % 4;
    const idx2 = (hostIdx + 2) % 4;
    const idx3 = (hostIdx + 3) % 4;
    m.trickIndex = 9;
    m.leadPlayerIndex = hostIdx;
    m.turnIndex = hostIdx;
    m.tableTrick = [];
    m.players[hostIdx].score = 46;
    m.players[hostIdx].handThirds = 0;
    m.players[hostIdx].hand = [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }];
    m.players[idx1].score = 10;
    m.players[idx1].handThirds = 6;
    m.players[idx1].hand = [{ id: 'bastoni-1', suit: 'bastoni', rank: 1 }];
    m.players[idx2].score = 12;
    m.players[idx2].handThirds = 6;
    m.players[idx2].hand = [{ id: 'denari-4', suit: 'denari', rank: 4 }];
    m.players[idx3].score = 8;
    m.players[idx3].handThirds = 12;
    m.players[idx3].hand = [{ id: 'coppe-5', suit: 'coppe', rank: 5 }];

    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'play_card', cardId: 'bastoni-3', roundIndex: 0, turnIndex: hostIdx },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    let stepNow = t0 + 200;
    for (let i = 0; i < 3; i++) {
      stepNow = (state.nextBotActionAt ?? stepNow) + 5;
      processServerAlarmTick(state, connected, stepNow);
    }
    assert.equal(asTressetteMatch(state).phase, 'TRICK_COMPLETE');
    assert.equal(
      state.trickAdvanceAt,
      stepNow + 2_000,
      'Final trick of Tressette hand must wait 2000ms before ROUND_SUMMARY, matching Bisca'
    );

    const advanceAt = (state.trickAdvanceAt ?? stepNow) + 5;
    processServerAlarmTick(state, connected, advanceAt);
    const afterRevive = asTressetteMatch(state);
    assert.equal(afterRevive.phase, 'ROUND_SUMMARY');
    assert.equal(afterRevive.leggeIvanUsed, true);
    assert.equal(afterRevive.players[hostIdx].score, 45);
    assert.equal(afterRevive.history[0].leggeIvanTriggered, true);
    assert.equal(afterRevive.history[0].leggeIvanReviveScore, 45);

    // Server blocks next_round while Legge Ivan peek overlay is active, then unlocks seamlessly
    const blockedNext = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'next_round', roundIndex: afterRevive.roundIndex },
      connectedUids: connected,
      nowMs: advanceAt + LEGGE_IVAN_OVERLAY_DURATION_MS - 100,
    });
    assert.equal(blockedNext.ok, true);
    assert.equal(asTressetteMatch(state).phase, 'ROUND_SUMMARY');

    const unlockedNext = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'next_round', roundIndex: afterRevive.roundIndex },
      connectedUids: connected,
      nowMs: advanceAt + LEGGE_IVAN_OVERLAY_DURATION_MS + 10,
    });
    assert.equal(unlockedNext.ok, true);
    assert.equal(asTressetteMatch(state).phase, 'PLAYING');
    assert.equal(asTressetteMatch(state).roundIndex, afterRevive.roundIndex + 1);
  });

  it('hides secret armadio deal events before GAME_OVER and includes earned badges in scoring summary', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'ARMBAD',
      hostUid: 'pirate_p1_0001',
      hostName: 'Claudio',
      gameType: 'tressette_perdere',
      nowMs: t0,
    });
    const connected = new Set(['pirate_p1_0001']);
    for (let i = 0; i < 3; i++) {
      applyClientAction({
        state,
        uid: 'pirate_p1_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 10 + i,
      });
    }
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });

    const m = asTressetteMatch(state);
    const hostSeat = m.players.find((p) => p.id === 'pirate_p1_0001')!;
    const botSeats = m.players.filter((p) => p.isBot);
    assert.ok(hostSeat);
    assert.ok(botSeats.length >= 2);
    m.awardEvents = [
      { kind: 'armadio', playerId: botSeats[0].id, roundNumber: 1 },
      { kind: 'armadio_a_parete', playerId: botSeats[1].id, roundNumber: 1 },
      { kind: 'serpiente', playerId: hostSeat.id, roundNumber: 1, trickIndex: 2, targetPlayerId: botSeats[0].id },
    ];

    // Hidden during PLAYING, TRICK_COMPLETE, ROUND_SUMMARY
    for (const phase of ['PLAYING', 'TRICK_COMPLETE', 'ROUND_SUMMARY'] as const) {
      m.phase = phase;
      const view = sanitizeTressetteMatchForViewer(m, 'pirate_p1_0001');
      assert.equal(
        view.awardEvents?.some((ev) => ev.kind === 'armadio' || ev.kind === 'armadio_a_parete'),
        false
      );
      assert.equal(view.awardEvents?.some((ev) => ev.kind === 'serpiente'), true);
    }

    // Revealed on GAME_OVER and carried into extractMatchScoreSummary
    m.phase = 'GAME_OVER';
    m.winnerIds = [hostSeat.id];
    m.loserId = botSeats[0].id;
    const gameOverView = sanitizeTressetteMatchForViewer(m, 'pirate_p1_0001');
    assert.equal(
      gameOverView.awardEvents?.some((ev) => ev.kind === 'armadio'),
      true
    );

    const summary = tressetteServerAdapter.extractMatchScoreSummary(m);
    const hostSummary = summary.find((s) => s.playerId === hostSeat.id)!;
    assert.equal(hostSummary.badges.re_dei_pirati, 1);
    assert.equal(hostSummary.badges.serpiente, 1);
    const bot1Summary = summary.find((s) => s.playerId === botSeats[0].id)!;
    assert.equal(bot1Summary.badges.armadio, 1);
  });

  it('preserves server-computed bussoPlayerIds while masking opponent hands and emits Stecco!-eligible reactions on Asso di Bastoni', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'BUSSOS',
      hostUid: 'pirate_p1_0001',
      hostName: 'Claudio',
      gameType: 'tressette_perdere',
      nowMs: t0,
    });
    const connected = new Set(['pirate_p1_0001']);
    for (let i = 0; i < 3; i++) {
      applyClientAction({
        state,
        uid: 'pirate_p1_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 10 + i,
      });
    }
    applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });

    const m = asTressetteMatch(state);
    // Explicitly flag a bot seat (never assume players[1] due to randomizeSeating!)
    const botSeat = m.players.find((p) => p.isBot)!;
    m.bussoPlayerIds = [botSeat.id];
    m.awardEvents = [{ kind: 'armadio', playerId: botSeat.id, roundNumber: 1 }];
    const view = sanitizeTressetteMatchForViewer(m, 'pirate_p1_0001');
    assert.deepEqual(view.bussoPlayerIds, [botSeat.id]);
    const botView = view.players.find((p) => p.id === botSeat.id)!;
    assert.equal(
      botView.hand.every((c) => c.id.startsWith('hidden-')),
      true,
      'Opponent hands must remain masked even when player is flagged in bussoPlayerIds'
    );
    assert.equal(
      view.awardEvents?.some((ev) => ev.kind === 'armadio'),
      false,
      'Secret armadio badge event must stay hidden before GAME_OVER'
    );

    // Trigger an online TRICK_COMPLETE with Asso di Bastoni and verify server botReaction comes from Stecco!-eligible pools
    const hostIdx = m.players.findIndex((p) => p.id === 'pirate_p1_0001');
    const bot1Idx = (hostIdx + 1) % 4;
    const bot2Idx = (hostIdx + 2) % 4;
    const bot3Idx = (hostIdx + 3) % 4;
    m.phase = 'PLAYING';
    m.trickIndex = 2;
    m.leadPlayerIndex = hostIdx;
    m.turnIndex = hostIdx;
    m.tableTrick = [];
    m.players[hostIdx].hand = [
      { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
      { id: 'denari-4', suit: 'denari', rank: 4 },
    ];
    m.players[bot1Idx].hand = [
      { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
      { id: 'coppe-5', suit: 'coppe', rank: 5 },
    ];
    m.players[bot2Idx].hand = [
      { id: 'bastoni-4', suit: 'bastoni', rank: 4 },
      { id: 'coppe-6', suit: 'coppe', rank: 6 },
    ];
    m.players[bot3Idx].hand = [
      { id: 'bastoni-5', suit: 'bastoni', rank: 5 },
      { id: 'coppe-7', suit: 'coppe', rank: 7 },
    ];

    state.botReaction = undefined;
    state.lastTrickReactionKey = '';
    const played = applyClientAction({
      state,
      uid: 'pirate_p1_0001',
      msg: { type: 'play_card', cardId: 'bastoni-3', roundIndex: 0, turnIndex: hostIdx },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(played.ok, true);

    let stepNow = t0 + 200;
    for (let i = 0; i < 3; i++) {
      stepNow = (state.nextBotActionAt ?? stepNow) + 5;
      processServerAlarmTick(state, connected, stepNow);
    }

    assert.equal(asTressetteMatch(state).phase, 'TRICK_COMPLETE');
    assert.ok(state.botReaction, 'Expected online botReaction on Asso di Bastoni trick');
    const eligibleTexts = new Set<string>([
      ...TRESSETTE_ASSO_ATTACKER_PHRASES,
      ...TRESSETTE_ASSO_VICTIM_PHRASES,
      ...TRESSETTE_ASSO_TABLE_MOCK_PHRASES,
    ]);
    assert.ok(
      eligibleTexts.has(state.botReaction!.text),
      `Unexpected online bot reaction text: ${state.botReaction!.text}`
    );
    assert.equal(eligibleTexts.has('Stecco!'), true);

    // Verify online Tressette bots also enforce the 3-phrases-per-round cap per bot
    const latestMatch = asTressetteMatch(state);
    const botIds = [
      latestMatch.players[bot1Idx].id,
      latestMatch.players[bot2Idx].id,
      latestMatch.players[bot3Idx].id,
    ];
    const spokenBotId = state.botReaction!.botId;
    assert.equal(state.reactionCountsByUid?.[spokenBotId], 1);

    // Cap all 3 bots at 3 phrases in round 0 -> impatient alarm must not emit a 4th phrase
    latestMatch.phase = 'PLAYING';
    latestMatch.turnIndex = hostIdx;
    state.trickAdvanceAt = null;
    state.nextBotActionAt = null;
    state.turnDeadlineAt = null;
    state.nextBeersAt = null;
    state.reactionUsageKey = '0';
    state.reactionCountsByUid = Object.fromEntries(botIds.map((id) => [id, MAX_HUMAN_REACTIONS_PER_HAND]));
    state.botReaction = undefined;
    state.impatientReactionAt = stepNow + 5_000;
    processServerAlarmTick(state, connected, state.impatientReactionAt + 5);
    assert.equal(state.botReaction, undefined);

    // Advancing to round 1 resets bot quotas automatically
    latestMatch.roundIndex = 1;
    state.impatientReactionAt = stepNow + 10_000;
    processServerAlarmTick(state, connected, state.impatientReactionAt + 5);
    assert.ok(state.botReaction);
    assert.equal(state.reactionCountsByUid?.[state.botReaction!.botId], 1);
  });

  it('activates server-authoritative Legge Ivan ∞+ on Tressette targetScore 31 when leggeIvanEnabled is true', () => {
    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'IVAN31',
      hostUid: 'pirate_ivan_0001',
      hostName: 'Ivan',
      accountUserId: 'usr_ivan',
      specialRules: ['legge_ivan_perpetua'],
      gameType: 'tressette_perdere',
      rules: {
        targetScore: 31,
        turnTimerSeconds: 0,
        botDifficulty: 'intermedio',
        botPersonalities: false,
        leggeIvanEnabled: true,
      },
      nowMs: t0,
    });
    const connected = new Set(['pirate_ivan_0001']);
    for (let i = 0; i < 3; i++) {
      applyClientAction({
        state,
        uid: 'pirate_ivan_0001',
        msg: { type: 'add_bot' },
        connectedUids: connected,
        nowMs: t0 + 10 + i,
      });
    }
    const started = applyClientAction({
      state,
      uid: 'pirate_ivan_0001',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 30,
    });
    assert.equal(started.ok, true);

    const m = asTressetteMatch(state);
    assert.deepEqual(m.specialRulesByPlayer?.pirate_ivan_0001, ['legge_ivan_perpetua']);

    const ivanIdx = m.players.findIndex((p) => p.id === 'pirate_ivan_0001');
    const idx1 = (ivanIdx + 1) % 4;
    const idx2 = (ivanIdx + 2) % 4;
    const idx3 = (ivanIdx + 3) % 4;
    m.trickIndex = 9;
    m.leadPlayerIndex = ivanIdx;
    m.turnIndex = ivanIdx;
    m.tableTrick = [];
    m.players[ivanIdx].score = 26;
    m.players[ivanIdx].handThirds = 0;
    m.players[ivanIdx].hand = [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }];
    m.players[idx1].score = 6;
    m.players[idx1].handThirds = 6;
    m.players[idx1].hand = [{ id: 'bastoni-1', suit: 'bastoni', rank: 1 }];
    m.players[idx2].score = 8;
    m.players[idx2].handThirds = 6;
    m.players[idx2].hand = [{ id: 'denari-4', suit: 'denari', rank: 4 }];
    m.players[idx3].score = 4;
    m.players[idx3].handThirds = 12;
    m.players[idx3].hand = [{ id: 'coppe-5', suit: 'coppe', rank: 5 }];

    applyClientAction({
      state,
      uid: 'pirate_ivan_0001',
      msg: { type: 'play_card', cardId: 'bastoni-3', roundIndex: 0, turnIndex: ivanIdx },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    let stepNow = t0 + 200;
    for (let i = 0; i < 3; i++) {
      stepNow = (state.nextBotActionAt ?? stepNow) + 5;
      processServerAlarmTick(state, connected, stepNow);
    }
    const advanceAt = (state.trickAdvanceAt ?? stepNow) + 5;
    processServerAlarmTick(state, connected, advanceAt);

    const after = asTressetteMatch(state);
    assert.equal(after.phase, 'ROUND_SUMMARY');
    assert.equal(after.leggeIvanUsed, false, 'Legge Ivan ∞+ must stay unconsumed on solo Ivan revival');
    assert.equal(after.players[ivanIdx].score, 25, 'Solo Ivan must revive to 25 on targetScore 31');
    assert.equal(after.history[0].leggeIvanTriggered, true);
    assert.equal(after.history[0].leggeIvanPerpetualTriggered, true);
    assert.equal(after.history[0].leggeIvanReviveScore, 25);

    // next_round is locked during Legge Ivan overlay
    const blockedNext = applyClientAction({
      state,
      uid: 'pirate_ivan_0001',
      msg: { type: 'next_round', roundIndex: after.roundIndex },
      connectedUids: connected,
      nowMs: advanceAt + LEGGE_IVAN_OVERLAY_DURATION_MS - 100,
    });
    assert.equal(blockedNext.ok, true);
    assert.equal(asTressetteMatch(state).phase, 'ROUND_SUMMARY');

    // Converting Ivan to bot via adapter clears his perpetual rule
    const converted = tressetteServerAdapter.convertPlayerToBot(after, 'pirate_ivan_0001');
    assert.equal(converted.specialRulesByPlayer, undefined);
  });
});
