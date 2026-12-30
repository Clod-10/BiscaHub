import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  DEFAULT_BRISCOLA_RULES,
  type BriscolaMatchState,
} from '../../../src/games/briscola/briscolaEngine';
import {
  applyClientAction,
  buildClientRoomSnapshot,
  buildOnlineMatchScoringPayload,
  buildSoloAbandonPenaltyPayload,
  createInitialRoomState,
  evaluateRoomPushAlerts,
  captureRoomAlertState,
  joinOrRejoinRoom,
  processServerAlarmTick,
  type ServerRoomState,
} from '../roomLogic';
import { briscolaServerAdapter, sanitizeBriscolaMatchForViewer } from './briscolaAdapter';
import { getServerGameAdapter, isServerGameRegistered } from './registry';

function createFivePlayerBriscolaLobby(options?: {
  nowMs?: number;
  humans?: number;
  allowSelfCall?: boolean;
  turnTimerSeconds?: number;
  botDifficulty?: 'principiante' | 'intermedio' | 'difficile' | 'maestro';
  hostAccountUserId?: string;
  hostElo?: number;
}) {
  const t0 = options?.nowMs ?? 1_700_000_000_000;
  const humans = options?.humans ?? 5;
  const hostUid = 'pirate_u01';
  const { state } = createInitialRoomState({
    roomCode: 'BRIS01',
    hostUid,
    hostName: 'Capitano',
    gameType: 'briscola_chiamata',
    rules: {
      ...DEFAULT_BRISCOLA_RULES,
      allowSelfCall: Boolean(options?.allowSelfCall),
      turnTimerSeconds: options?.turnTimerSeconds ?? 0,
      botDifficulty: options?.botDifficulty ?? 'difficile',
    },
    accountUserId: options?.hostAccountUserId ?? 'acc-u1',
    nowMs: t0,
  });

  const connected = new Set<string>([hostUid]);
  for (let i = 2; i <= humans; i++) {
    const uid = `pirate_u0${i}`;
    const joinRes = joinOrRejoinRoom({
      state,
      uid,
      playerName: `Pirata${i}`,
      accountUserId: `acc-u${i}`,
      nowMs: t0 + i * 10,
    });
    assert.equal(joinRes.ok, true);
    connected.add(uid);
  }
  for (let b = humans + 1; b <= 5; b++) {
    const res = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'add_bot' },
      connectedUids: connected,
      nowMs: t0 + b * 10,
    });
    assert.equal(res.ok, true);
  }
  if (typeof options?.hostElo === 'number') {
    state.playerRatingsByUid = { [hostUid]: { elo: options.hostElo, gamesPlayed: 25 } };
  }
  return { state, connected, t0, hostUid };
}

describe('briscolaServerAdapter & online Briscola a 5', () => {
  it('registers briscola_chiamata in server registry and strictly enforces exactly 5 seats to start', () => {
    assert.equal(isServerGameRegistered('briscola_chiamata'), true);
    assert.equal(getServerGameAdapter('briscola_chiamata'), briscolaServerAdapter);
    assert.equal(briscolaServerAdapter.minPlayers, 5);
    assert.equal(briscolaServerAdapter.maxPlayers, 5);

    const t0 = 1_700_000_000_000;
    const { state } = createInitialRoomState({
      roomCode: 'BRIS5P',
      hostUid: 'u1',
      hostName: 'Capitano',
      gameType: 'briscola_chiamata',
      nowMs: t0,
    });
    const connected = new Set(['u1']);

    // 4 players -> rejected
    for (let i = 0; i < 3; i++) {
      applyClientAction({ state, uid: 'u1', msg: { type: 'add_bot' }, connectedUids: connected, nowMs: t0 + 10 });
    }
    const start4 = applyClientAction({ state, uid: 'u1', msg: { type: 'start_match' }, connectedUids: connected, nowMs: t0 + 20 });
    assert.equal(start4.ok, false);

    // 6 players -> rejected
    applyClientAction({ state, uid: 'u1', msg: { type: 'add_bot' }, connectedUids: connected, nowMs: t0 + 30 });
    applyClientAction({ state, uid: 'u1', msg: { type: 'add_bot' }, connectedUids: connected, nowMs: t0 + 40 });
    assert.equal(state.lobbyPlayers.length, 6);
    const start6 = applyClientAction({ state, uid: 'u1', msg: { type: 'start_match' }, connectedUids: connected, nowMs: t0 + 50 });
    assert.equal(start6.ok, false);

    // Remove 1 bot -> exactly 5 players -> starts in AUCTION!
    const botToDrop = state.lobbyPlayers.find((p) => p.isBot)!.id;
    applyClientAction({
      state,
      uid: 'u1',
      msg: { type: 'remove_player', targetId: botToDrop },
      connectedUids: connected,
      nowMs: t0 + 60,
    });
    assert.equal(state.lobbyPlayers.length, 5);
    const start5 = applyClientAction({ state, uid: 'u1', msg: { type: 'start_match' }, connectedUids: connected, nowMs: t0 + 70 });
    assert.equal(start5.ok, true);
    assert.equal(state.status, 'PLAYING');
    assert.equal((state.match as BriscolaMatchState).phase, 'AUCTION');
  });

  it('strictly masks opponent hands, premoves, awardEvents, secret partnerId, and solo flag per viewer before reveal', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 5,
      allowSelfCall: true,
    });
    const started = applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(started.ok, true);

    // Finish auction: opener bids 120 immediately -> enters CALL_CARD
    let match = state.match as BriscolaMatchState;
    const openerId = match.players[match.turnIndex].id;
    const bidRes = applyClientAction({
      state,
      uid: openerId,
      msg: {
        type: 'briscola_bid',
        amount: BRISCOLA_MAX_BID,
        roundIndex: match.roundIndex,
        turnIndex: match.turnIndex,
      },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    assert.equal(bidRes.ok, true);
    match = state.match as BriscolaMatchState;
    assert.equal(match.phase, 'CALL_CARD');
    assert.equal(match.callerId, openerId);

    // 1) Normal 2v3 call: pick a card held by another player
    const otherPlayer = match.players.find((p) => p.id !== openerId)!;
    const calledCardId = otherPlayer.hand[0].id;
    const callRes = applyClientAction({
      state,
      uid: openerId,
      msg: { type: 'briscola_call_card', cardId: calledCardId, roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: t0 + 300,
    });
    assert.equal(callRes.ok, true);
    match = state.match as BriscolaMatchState;
    assert.equal(match.phase, 'PLAYING');
    assert.equal(match.partnerId, otherPlayer.id);
    assert.equal(match.partnerRevealed, false);

    // Inject synthetic awardEvents (including secret hand-based napoli) and a premove to verify sanitization
    match.awardEvents = [
      { kind: 'ruba_carico', playerId: otherPlayer.id, roundNumber: 1, trickIndex: 0, capturedPoints: 11 },
      { kind: 'napoli', playerId: otherPlayer.id, roundNumber: 1, suit: 'bastoni' },
    ];
    const defender = match.players.find((p) => p.id !== openerId && p.id !== otherPlayer.id)!;
    applyClientAction({
      state,
      uid: defender.id,
      msg: { type: 'set_premove', cardId: defender.hand[0].id, roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: t0 + 350,
    });

    // Check caller view (MUST NOT see partnerId, opponent hands, defender premove, or awardEvents!)
    const callerView = sanitizeBriscolaMatchForViewer(state.match as BriscolaMatchState, openerId);
    assert.equal(callerView.partnerId, null);
    assert.equal(callerView.isSoloCall, false);
    assert.equal(callerView.awardEvents.length, 0);
    for (const seat of callerView.players) {
      if (seat.id === openerId) {
        assert.equal(seat.hand.some((c) => c.id.startsWith('hidden-')), false);
      } else {
        assert.equal(seat.hand.every((c) => c.id.startsWith('hidden-')), true);
      }
    }
    assert.equal(callerView.premoves[0]?.cardId, 'hidden-premove');

    // Check defender view (MUST NOT see partnerId or isSoloCall!)
    const defenderView = sanitizeBriscolaMatchForViewer(state.match as BriscolaMatchState, defender.id);
    assert.equal(defenderView.partnerId, null);
    assert.equal(defenderView.isSoloCall, false);
    assert.equal(defenderView.premoves[0]?.cardId, defender.hand[0].id);

    // Check secret partner view (knows their own partnerId, still cannot see others' hands)
    const partnerView = sanitizeBriscolaMatchForViewer(state.match as BriscolaMatchState, otherPlayer.id);
    assert.equal(partnerView.partnerId, otherPlayer.id);
    assert.equal(partnerView.isSoloCall, false);

    // Secret partner presses "Rivelati" OUT OF TURN (it's currently caller's turn!)
    assert.equal((state.match as BriscolaMatchState).players[(state.match as BriscolaMatchState).turnIndex].id, openerId);
    const nonPartnerReveal = applyClientAction({
      state,
      uid: defender.id,
      msg: { type: 'briscola_reveal_partner', roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: t0 + 400,
    });
    assert.equal(nonPartnerReveal.ok, false);

    const revealRes = applyClientAction({
      state,
      uid: otherPlayer.id,
      msg: { type: 'briscola_reveal_partner', roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: t0 + 410,
    });
    assert.equal(revealRes.ok, true);
    const postRevealDefenderView = sanitizeBriscolaMatchForViewer(
      state.match as BriscolaMatchState,
      defender.id
    );
    assert.equal(postRevealDefenderView.partnerRevealed, true);
    assert.equal(postRevealDefenderView.partnerId, otherPlayer.id);

    // 2) Solo 1 vs 4 anti-cheat: defenders MUST NOT see `isSoloCall: true` before reveal!
    const soloMatch: BriscolaMatchState = {
      ...(state.match as BriscolaMatchState),
      partnerId: null,
      isSoloCall: true,
      partnerRevealed: false,
      partnerRevealedBy: null,
    };
    const soloCallerView = sanitizeBriscolaMatchForViewer(soloMatch, openerId);
    assert.equal(soloCallerView.isSoloCall, true);
    assert.equal(soloCallerView.partnerId, null);

    const soloDefenderView = sanitizeBriscolaMatchForViewer(soloMatch, defender.id);
    assert.equal(soloDefenderView.isSoloCall, false);
    assert.equal(soloDefenderView.partnerId, null);

    // GAME_OVER exposes full awardEvents & partner/solo details
    const gameOverView = sanitizeBriscolaMatchForViewer(
      { ...soloMatch, phase: 'GAME_OVER', partnerRevealed: true },
      defender.id
    );
    assert.equal(gameOverView.awardEvents.length, 2);
    assert.equal(gameOverView.isSoloCall, true);
  });

  it('enforces AUCTION timeout (61 if forced opener else Pass) and ELO-nearest AI timeout on CALL_CARD', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 5,
      allowSelfCall: false,
      turnTimerSeconds: 15,
    });
    // Set explicit D1 ratings on players (one anonymous without rating, one 2050, one 2380)
    state.playerRatingsByUid = {
      pirate_u01: { elo: 2050, gamesPlayed: 30 },
      pirate_u02: { elo: 2380, gamesPlayed: 50 },
      // pirate_u03..u05 omitted -> treated as anonymous -> principiante (1000)
    };

    applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });

    const openerId = (state.match as BriscolaMatchState).players[(state.match as BriscolaMatchState).turnIndex].id;
    assert.ok(state.turnDeadlineAt !== null);

    // 1) Timeout on forced opener -> automatically bids 61!
    const tAfterOpenerTimeout = state.turnDeadlineAt! + 10;
    const tick1 = processServerAlarmTick(state, connected, tAfterOpenerTimeout);
    assert.equal(tick1.changed, true);
    let m = state.match as BriscolaMatchState;
    assert.equal(m.auction.highestBid, BRISCOLA_MIN_BID);
    assert.equal(m.auction.highestBidderId, openerId);

    // 2) Timeout on all 4 subsequent players -> each passes automatically -> opener enters CALL_CARD!
    for (let i = 0; i < 4; i++) {
      assert.equal(m.phase, 'AUCTION');
      const deadline = state.turnDeadlineAt!;
      const tick = processServerAlarmTick(state, connected, deadline + 10);
      assert.equal(tick.changed, true);
      m = state.match as BriscolaMatchState;
    }
    assert.equal(m.phase, 'CALL_CARD');
    assert.equal(m.callerId, openerId);

    // 3) Timeout on CALL_CARD -> automatically calls a legal non-own card using ELO-nearest AI -> enters PLAYING!
    const callerHandIds = new Set(m.players.find((p) => p.id === openerId)!.hand.map((c) => c.id));
    const callDeadline = state.turnDeadlineAt!;
    const callTick = processServerAlarmTick(state, connected, callDeadline + 10);
    assert.equal(callTick.changed, true);
    m = state.match as BriscolaMatchState;
    assert.equal(m.phase, 'PLAYING');
    assert.ok(m.calledCard && !callerHandIds.has(m.calledCard.id));
    assert.equal(m.briscolaSuit, m.calledCard.suit);
  });

  it('computes exact soloAbandonEloLoss preview, emits half-loss abandon penalty, and produces valid ranked scoring payload + push alerts', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 1,
      botDifficulty: 'difficile',
      hostAccountUserId: 'acc-solo',
      hostElo: 1400,
    });
    state.pushTokens = { pirate_u01: 'fcm_token_valid_briscola_1234567890' };

    const prevAlert = captureRoomAlertState(state, t0);
    const startRes = applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    assert.equal(startRes.ok, true);
    assert.equal(state.matchRanked, true);

    // Host snapshot includes exact positive soloAbandonEloLoss preview; non-host/other uid does not
    const hostSnap = buildClientRoomSnapshot(state, 'pirate_u01', connected, t0 + 110);
    assert.ok(typeof hostSnap.soloAbandonEloLoss === 'number' && hostSnap.soloAbandonEloLoss > 0);
    const otherSnap = buildClientRoomSnapshot(state, 'other', connected, t0 + 110);
    assert.equal(otherSnap.soloAbandonEloLoss, undefined);

    // Before 2 completed hands -> no abandon penalty
    assert.equal(buildSoloAbandonPenaltyPayload(state), null);

    // After 2 completed hands with human trailing bot average -> penalty payload emitted with luckContext
    const m = state.match as BriscolaMatchState;
    const botSeats = m.players.filter((p) => p.id !== 'pirate_u01');
    m.history = [
      {
        handNumber: 1,
        callerId: 'pirate_u01',
        partnerId: botSeats[0].id,
        isSoloCall: false,
        auctionBid: 70,
        calledCard: { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
        briscolaSuit: 'bastoni',
        partnerRevealedBy: 'card_played',
        partnerRevealedTrickIndex: 4,
        callerTeamPoints: 50,
        defenderTeamPoints: 70,
        callerTeamWon: false,
        results: [],
      },
      {
        handNumber: 2,
        callerId: botSeats[1].id,
        partnerId: botSeats[2].id,
        isSoloCall: false,
        auctionBid: 65,
        calledCard: { id: 'coppe-1', suit: 'coppe', rank: 1 },
        briscolaSuit: 'coppe',
        partnerRevealedBy: 'card_played',
        partnerRevealedTrickIndex: 5,
        callerTeamPoints: 80,
        defenderTeamPoints: 40,
        callerTeamWon: true,
        results: [],
      },
    ];
    for (const p of m.players) {
      p.score = p.id === 'pirate_u01' ? -3 : 1;
    }

    const penalty = buildSoloAbandonPenaltyPayload(state);
    assert.ok(penalty);
    assert.equal(penalty.gameType, 'briscola_chiamata');
    assert.equal(penalty.eloLossScale, 0.5);
    assert.equal(penalty.skipGamesPlayed, true);
    assert.deepEqual(penalty.luckContext, { briscolaTargetScore: 4 });
    assert.equal(penalty.bots.length, 4);
    assert.equal(penalty.humans[0].rank, 5);

    // Push alert for AUCTION turn when active player becomes human
    const humanIdx = m.players.findIndex((p) => p.id === 'pirate_u01');
    m.phase = 'AUCTION';
    m.turnIndex = humanIdx;
    const alerts = evaluateRoomPushAlerts({
      prev: { status: 'PLAYING', phase: 'AUCTION', activeHumanTurnUid: null },
      nextState: state,
      actorUid: null,
      nowMs: t0 + 200,
    });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].eventType, 'turn_bid');
    assert.ok(prevAlert !== null);

    // On GAME_OVER, buildOnlineMatchScoringPayload extracts briscola D1 stats & luckContext
    m.phase = 'GAME_OVER';
    m.winnerIds = [m.players.find((p) => p.id !== 'pirate_u01')!.id];
    const scoring = buildOnlineMatchScoringPayload(state);
    assert.ok(scoring);
    assert.equal(scoring.gameType, 'briscola_chiamata');
    assert.deepEqual(scoring.luckContext, { briscolaTargetScore: 4 });
    assert.ok(scoring.humans[0].briscola);
    assert.equal(scoring.humans[0].briscola.auctionsWon, 1);
  });
});
