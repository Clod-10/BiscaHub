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
import { BID_PAUSE_DURATION_MS } from './biscaAdapter';
import {
  briscolaServerAdapter,
  BRISCOLA_REVEAL_PAUSE_DURATION_MS,
  sanitizeBriscolaMatchForViewer,
} from './briscolaAdapter';
import { BRISCOLA_BOT_PHRASE_PAUSE_MS } from '../../../src/games/briscola/briscolaBotReactions';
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
    // Human auction winner goes straight to CALL_CARD with zero 5s delay
    assert.equal(state.bidPauseUntil, null);

    // 1) Normal 2v3 call: accepted immediately for human caller
    const otherPlayer = match.players.find((p) => p.id !== openerId)!;
    const calledCardId = otherPlayer.hand[0].id;
    const callNowMs = t0 + 300;
    const callRes = applyClientAction({
      state,
      uid: openerId,
      msg: { type: 'briscola_call_card', cardId: calledCardId, roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: callNowMs,
    });
    assert.equal(callRes.ok, true);
    match = state.match as BriscolaMatchState;
    assert.equal(match.phase, 'PLAYING');
    assert.equal(match.partnerId, otherPlayer.id);
    assert.equal(match.partnerRevealed, false);
    // 5s called-card pause is active immediately after CALL_CARD -> PLAYING
    assert.equal(state.bidPauseUntil, callNowMs + BID_PAUSE_DURATION_MS);

    // During called-card pause, play_card is ignored while set_premove is allowed for caller (1st-to-act)
    const callerFirstCardId = match.players.find((p) => p.id === openerId)!.hand[0].id;
    const blockedPlay = applyClientAction({
      state,
      uid: openerId,
      msg: {
        type: 'play_card',
        cardId: callerFirstCardId,
        roundIndex: match.roundIndex,
        turnIndex: match.turnIndex,
      },
      connectedUids: connected,
      nowMs: callNowMs + 50,
    });
    assert.equal(blockedPlay.ok, true);
    assert.equal((state.match as BriscolaMatchState).tableTrick.length, 0);

    const callerPremoveRes = applyClientAction({
      state,
      uid: openerId,
      msg: { type: 'set_premove', cardId: callerFirstCardId, roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: callNowMs + 60,
    });
    assert.equal(callerPremoveRes.ok, true);
    assert.equal((state.match as BriscolaMatchState).premoves[0]?.cardId, callerFirstCardId);

    // Inject synthetic awardEvents (including secret hand-based napoli) and a premove to verify sanitization
    (state.match as BriscolaMatchState).awardEvents = [
      { kind: 'ruba_carico', playerId: otherPlayer.id, roundNumber: 1, trickIndex: 0, capturedPoints: 11 },
      { kind: 'napoli', playerId: otherPlayer.id, roundNumber: 1, suit: 'bastoni' },
    ];
    const defender = match.players.find((p) => p.id !== openerId && p.id !== otherPlayer.id)!;
    applyClientAction({
      state,
      uid: defender.id,
      msg: { type: 'set_premove', cardId: defender.hand[0].id, roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: callNowMs + 70,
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
    assert.equal(
      callerView.premoves.find((pm) => pm.playerId === defender.id)?.cardId,
      'hidden-premove'
    );

    // Check defender view (MUST NOT see partnerId or isSoloCall!)
    const defenderView = sanitizeBriscolaMatchForViewer(state.match as BriscolaMatchState, defender.id);
    assert.equal(defenderView.partnerId, null);
    assert.equal(defenderView.isSoloCall, false);
    assert.equal(
      defenderView.premoves.find((pm) => pm.playerId === defender.id)?.cardId,
      defender.hand[0].id
    );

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
      nowMs: callNowMs + 80,
    });
    assert.equal(nonPartnerReveal.ok, false);

    const revealNowMs = callNowMs + 90;
    const revealRes = applyClientAction({
      state,
      uid: otherPlayer.id,
      msg: { type: 'briscola_reveal_partner', roundIndex: match.roundIndex },
      connectedUids: connected,
      nowMs: revealNowMs,
    });
    assert.equal(revealRes.ok, true);
    // Revealing triggers a fresh 3s pause!
    assert.equal(state.bidPauseUntil, revealNowMs + BRISCOLA_REVEAL_PAUSE_DURATION_MS);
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

    // 2) Timeout on all 4 subsequent players -> each passes automatically -> opener enters CALL_CARD with 5s pause!
    for (let i = 0; i < 4; i++) {
      assert.equal(m.phase, 'AUCTION');
      const deadline = state.turnDeadlineAt!;
      const tick = processServerAlarmTick(state, connected, deadline + 10);
      assert.equal(tick.changed, true);
      m = state.match as BriscolaMatchState;
    }
    assert.equal(m.phase, 'CALL_CARD');
    assert.equal(m.callerId, openerId);
    assert.equal(state.bidPauseUntil, null);
    assert.ok(state.turnDeadlineAt !== null);

    // 3) Timeout on CALL_CARD -> automatically calls a legal non-own card using ELO-nearest AI -> enters PLAYING!
    const callerHandIds = new Set(m.players.find((p) => p.id === openerId)!.hand.map((c) => c.id));
    const callDeadline = state.turnDeadlineAt!;
    const callTick = processServerAlarmTick(state, connected, callDeadline + 10);
    assert.equal(callTick.changed, true);
    m = state.match as BriscolaMatchState;
    assert.equal(m.phase, 'PLAYING');
    assert.ok(m.calledCard && !callerHandIds.has(m.calledCard.id));
    assert.equal(m.briscolaSuit, m.calledCard.suit);
    assert.ok(state.bidPauseUntil !== null);
  });

  it('holds 5s server pause on CALL_CARD, PLAYING, and 5th-card TRICK_COMPLETE reveals', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 5,
      allowSelfCall: false,
      turnTimerSeconds: 15,
    });
    applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });

    let m = state.match as BriscolaMatchState;
    const openerId = m.players[m.turnIndex].id;
    applyClientAction({
      state,
      uid: openerId,
      msg: { type: 'briscola_bid', amount: 120, roundIndex: m.roundIndex, turnIndex: m.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 200,
    });
    const callAt = t0 + 250;
    m = state.match as BriscolaMatchState;
    const partner = m.players.find((p) => p.id !== openerId)!;
    const calledCardId = partner.hand[0].id;
    applyClientAction({
      state,
      uid: openerId,
      msg: { type: 'briscola_call_card', cardId: calledCardId, roundIndex: m.roundIndex },
      connectedUids: connected,
      nowMs: callAt,
    });
    assert.equal(state.bidPauseUntil, callAt + BID_PAUSE_DURATION_MS);

    // Also verify bot auction winner DOES trigger the 5s CALL_CARD pause
    const botLobby = createFivePlayerBriscolaLobby({
      humans: 1,
      allowSelfCall: false,
      turnTimerSeconds: 15,
    });
    applyClientAction({
      state: botLobby.state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: botLobby.connected,
      nowMs: t0 + 100,
    });
    const botMatch = botLobby.state.match as BriscolaMatchState;
    const botSeat = botMatch.players.find((p) => p.isBot)!;
    botMatch.turnIndex = botMatch.players.findIndex((p) => p.id === botSeat.id);
    botLobby.state.nextBotActionAt = t0 + 150;
    const botBidTick = processServerAlarmTick(botLobby.state, botLobby.connected, t0 + 160);
    // Keep advancing bots/passing if needed by forcing auction win with 120 bid
    void botBidTick;
    const bmNow = botLobby.state.match as BriscolaMatchState;
    bmNow.phase = 'AUCTION';
    bmNow.turnIndex = bmNow.players.findIndex((p) => p.id === botSeat.id);
    bmNow.auction.highestBid = null;
    bmNow.auction.highestBidderId = null;
    bmNow.auction.passedPlayerIds = bmNow.players.filter((p) => p.id !== botSeat.id).map((p) => p.id);
    bmNow.players[bmNow.turnIndex].isBot = true;
    botLobby.state.nextBotActionAt = t0 + 500;
    // Call alarm after bot takes forced win (or bid 120 directly via adapter-equivalent state)
    const botOpenerPassed = processServerAlarmTick(botLobby.state, botLobby.connected, t0 + 510);
    assert.equal(botOpenerPassed.changed, true);
    assert.equal((botLobby.state.match as BriscolaMatchState).phase, 'CALL_CARD');
    assert.equal((botLobby.state.match as BriscolaMatchState).callerId, botSeat.id);
    assert.equal(botLobby.state.bidPauseUntil, t0 + 510 + BID_PAUSE_DURATION_MS);

    // Clear called-card pause and play 4 cards so the partner plays the called card as the 5th card
    const playStart = callAt + BID_PAUSE_DURATION_MS + 10;
    const clearTick = processServerAlarmTick(state, connected, playStart);
    assert.equal(clearTick.changed, true);
    assert.equal(state.bidPauseUntil, null);

    // Reorder current trick so partner is strictly the 5th player to play the called card
    m = state.match as BriscolaMatchState;
    const nonPartnerOrder = m.players.filter((p) => p.id !== partner.id);
    for (let i = 0; i < 4; i++) {
      const pIdx = m.players.findIndex((p) => p.id === nonPartnerOrder[i].id);
      m.turnIndex = pIdx;
      const playRes = applyClientAction({
        state,
        uid: nonPartnerOrder[i].id,
        msg: {
          type: 'play_card',
          cardId: m.players[pIdx].hand[0].id,
          roundIndex: m.roundIndex,
          turnIndex: pIdx,
        },
        connectedUids: connected,
        nowMs: playStart + 100 + i * 50,
      });
      assert.equal(playRes.ok, true);
      m = state.match as BriscolaMatchState;
    }

    const partnerIdx = m.players.findIndex((p) => p.id === partner.id);
    m.turnIndex = partnerIdx;
    const fifthAt = playStart + 500;
    const fifthRes = applyClientAction({
      state,
      uid: partner.id,
      msg: {
        type: 'play_card',
        cardId: calledCardId,
        roundIndex: m.roundIndex,
        turnIndex: partnerIdx,
      },
      connectedUids: connected,
      nowMs: fifthAt,
    });
    assert.equal(fifthRes.ok, true);
    m = state.match as BriscolaMatchState;
    assert.equal(m.phase, 'TRICK_COMPLETE');
    assert.equal(m.partnerRevealed, true);
    // Extended to 3s pause on TRICK_COMPLETE when the 5th card reveals the partner!
    assert.equal(state.trickAdvanceAt, fifthAt + BRISCOLA_REVEAL_PAUSE_DURATION_MS);
    assert.equal(state.bidPauseUntil, fifthAt + BRISCOLA_REVEAL_PAUSE_DURATION_MS);
    assert.equal(BRISCOLA_REVEAL_PAUSE_DURATION_MS, 3000);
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

  it('executes human caller 1st-move premove automatically after the 5s card_called pause expires', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 5,
      allowSelfCall: false,
      turnTimerSeconds: 15,
    });
    applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });

    let m = state.match as BriscolaMatchState;
    const callerId = m.players[m.turnIndex].id;
    applyClientAction({
      state,
      uid: callerId,
      msg: { type: 'briscola_bid', amount: 120, roundIndex: m.roundIndex, turnIndex: m.turnIndex },
      connectedUids: connected,
      nowMs: t0 + 200,
    });

    m = state.match as BriscolaMatchState;
    const otherPlayer = m.players.find((p) => p.id !== callerId)!;
    const callAt = t0 + 300;
    applyClientAction({
      state,
      uid: callerId,
      msg: { type: 'briscola_call_card', cardId: otherPlayer.hand[0].id, roundIndex: m.roundIndex },
      connectedUids: connected,
      nowMs: callAt,
    });

    m = state.match as BriscolaMatchState;
    assert.equal(m.phase, 'PLAYING');
    assert.equal(m.players[m.turnIndex].id, callerId);
    assert.equal(state.bidPauseUntil, callAt + BID_PAUSE_DURATION_MS);

    // Caller locks a premove during the 5s card_called pause
    const premoveCardId = m.players[m.turnIndex].hand[0].id;
    const pmRes = applyClientAction({
      state,
      uid: callerId,
      msg: { type: 'set_premove', cardId: premoveCardId, roundIndex: m.roundIndex },
      connectedUids: connected,
      nowMs: callAt + 400,
    });
    assert.equal(pmRes.ok, true);
    m = state.match as BriscolaMatchState;
    assert.equal(m.premoves.length, 1);
    assert.equal(m.premoves[0].cardId, premoveCardId);
    assert.equal(m.tableTrick.length, 0);

    // At bidPauseUntil, pause clears and nextBotActionAt is scheduled shortly after
    const unpauseTick = processServerAlarmTick(state, connected, callAt + BID_PAUSE_DURATION_MS);
    assert.equal(unpauseTick.changed, true);
    assert.equal(state.bidPauseUntil, null);
    assert.ok(state.nextBotActionAt !== null);

    // Once alarm fires at nextBotActionAt, the premoved 1st card plays automatically!
    const execTick = processServerAlarmTick(state, connected, state.nextBotActionAt!);
    assert.equal(execTick.changed, true);
    m = state.match as BriscolaMatchState;
    assert.equal(m.tableTrick.length, 1);
    assert.equal(m.tableTrick[0].playerId, callerId);
    assert.equal(m.tableTrick[0].card.id, premoveCardId);
    assert.equal(m.premoves.length, 0);
  });

  it('auto-trims bots to 5 when solo human switches an 8-seat Bisca lobby to Briscola a 5, but rejects multi-human >5 lobbies', () => {
    // 1) Solo human + 7 bots on Bisca -> switching to Briscola succeeds and trims to 1 human + 4 bots (5)
    const { state: solo } = createInitialRoomState({
      roomCode: 'SOLO5',
      hostUid: 'pirate_u01',
      hostName: 'CapSol',
      gameType: 'bisca',
      nowMs: 1000,
    });
    solo.lobbyPlayers = [
      { id: 'pirate_u01', name: 'CapSol', isBot: false },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `bot-${i + 1}`,
        name: `Bot${i + 1}`,
        isBot: true,
      })),
    ];
    const soloRes = applyClientAction({
      state: solo,
      uid: 'pirate_u01',
      msg: { type: 'set_game_type', gameType: 'briscola_chiamata' },
      connectedUids: new Set(['pirate_u01']),
      nowMs: 1100,
    });
    assert.equal(soloRes.ok, true);
    assert.equal(solo.gameType, 'briscola_chiamata');
    assert.equal(solo.lobbyPlayers.length, 5);
    assert.equal(solo.lobbyPlayers.filter((p) => !p.isBot).length, 1);
    assert.equal(solo.lobbyPlayers.filter((p) => p.isBot).length, 4);

    // 2) 2 humans + 6 bots on Bisca -> switching to Briscola is still rejected and keeps 8 players
    const { state: multi } = createInitialRoomState({
      roomCode: 'MULT8',
      hostUid: 'pirate_u01',
      hostName: 'Cap1',
      gameType: 'bisca',
      nowMs: 1000,
    });
    multi.lobbyPlayers = [
      { id: 'pirate_u01', name: 'Cap1', isBot: false },
      { id: 'pirate_u02', name: 'Cap2', isBot: false },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `bot-${i + 1}`,
        name: `Bot${i + 1}`,
        isBot: true,
      })),
    ];
    const multiRes = applyClientAction({
      state: multi,
      uid: 'pirate_u01',
      msg: { type: 'set_game_type', gameType: 'briscola_chiamata' },
      connectedUids: new Set(['pirate_u01', 'pirate_u02']),
      nowMs: 1200,
    });
    assert.equal(multiRes.ok, false);
    if (!multiRes.ok) {
      assert.equal(multiRes.code, 'INVALID_ACTION');
    }
    assert.equal(multi.gameType, 'bisca');
    assert.equal(multi.lobbyPlayers.length, 8);
  });

  it('pauses 1.5s after a bot emits a pre-play tactical phrase before playing its queued card online', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 1,
      allowSelfCall: false,
      botDifficulty: 'principiante',
      turnTimerSeconds: 15,
    });
    applyClientAction({
      state,
      uid: 'pirate_u01',
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    const m = state.match as BriscolaMatchState;
    // Disable bot personalities so chatter rate is deterministic regardless of shuffled roster
    m.rules.botPersonalities = false;
    // Select actual bot seats after start_match shuffles the seating order
    const botIdx = m.players.findIndex((p) => p.isBot);
    const partnerIdx = m.players.findIndex((p, idx) => idx !== botIdx && p.isBot);
    assert.ok(botIdx >= 0 && partnerIdx >= 0);
    const bot0 = m.players[botIdx];
    m.phase = 'PLAYING';
    m.turnIndex = botIdx;
    m.callerId = bot0.id;
    m.partnerId = m.players[partnerIdx].id;
    m.isSoloCall = false;
    m.partnerRevealed = true;
    m.auctionBid = 70;
    m.briscolaSuit = 'bastoni';
    m.calledCard = { id: 'bastoni-2', suit: 'bastoni', rank: 2 };
    m.playedInRound = [];
    m.tableTrick = [];
    // Give bot0 bastoni-1 (Asso di briscola) & a liscio, so either Chiamo! or Carica! fires deterministically
    const otherHands = [
      [{ id: 'spade-4', suit: 'spade' as const, rank: 4 as const }, { id: 'denari-4', suit: 'denari' as const, rank: 4 as const }],
      [{ id: 'spade-5', suit: 'spade' as const, rank: 5 as const }, { id: 'denari-5', suit: 'denari' as const, rank: 5 as const }],
      [{ id: 'spade-6', suit: 'spade' as const, rank: 6 as const }, { id: 'denari-6', suit: 'denari' as const, rank: 6 as const }],
    ];
    let otherCursor = 0;
    for (let i = 0; i < m.players.length; i++) {
      if (i === botIdx) {
        m.players[i].hand = [
          { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
          { id: 'bastoni-5', suit: 'bastoni', rank: 5 },
        ];
      } else if (i === partnerIdx) {
        m.players[i].hand = [
          { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
          { id: 'coppe-4', suit: 'coppe', rank: 4 },
        ];
      } else {
        m.players[i].hand = otherHands[otherCursor++];
      }
    }

    let paused = false;
    const origRandom = Math.random;
    Math.random = () => 0.05;
    try {
      state.bidPauseUntil = null;
      state.pendingBriscolaBotPlay = null;
      state.lastBriscolaPrePlayKey = null;
      state.botReaction = undefined;
      state.nextBotActionAt = t0 + 1000;

      const tick1 = processServerAlarmTick(state, connected, t0 + 1000);
      assert.equal(tick1.changed, true);
      if (state.pendingBriscolaBotPlay) {
        paused = true;
        assert.ok(state.botReaction);
        assert.equal(m.tableTrick.length, 0);
        assert.equal(state.nextBotActionAt, t0 + 1000 + BRISCOLA_BOT_PHRASE_PAUSE_MS);
        const queuedCardId = state.pendingBriscolaBotPlay.cardId;

        const tick2 = processServerAlarmTick(state, connected, t0 + 1000 + BRISCOLA_BOT_PHRASE_PAUSE_MS);
        assert.equal(tick2.changed, true);
        assert.equal((state.match as BriscolaMatchState).tableTrick.length, 1);
        assert.equal((state.match as BriscolaMatchState).tableTrick[0].card.id, queuedCardId);
        assert.equal(state.pendingBriscolaBotPlay, null);
      }
    } finally {
      Math.random = origRandom;
    }
    assert.equal(paused, true, 'Expected bot to emit pre-play phrase and pause 1.5s before dropping card');
  });

  it('enforces 2 quick reactions per trick in Briscola and resets quota on the next trick', () => {
    const { state, connected, t0 } = createFivePlayerBriscolaLobby({
      humans: 5,
      allowSelfCall: false,
      botDifficulty: 'principiante',
      turnTimerSeconds: 15,
    });
    const hostUid = 'pirate_u01';
    applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'start_match' },
      connectedUids: connected,
      nowMs: t0 + 100,
    });
    const m = state.match as BriscolaMatchState;
    m.phase = 'PLAYING';
    m.trickIndex = 0;
    m.callerId = hostUid;
    m.auctionBid = 65;
    m.briscolaSuit = 'bastoni';
    m.calledCard = { id: 'bastoni-1', suit: 'bastoni', rank: 1 };

    const r1 = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'send_reaction', emoji: '🔥', text: 'Carica!' },
      connectedUids: connected,
      nowMs: t0 + 1000,
    });
    assert.equal(r1.ok, true);

    const r2 = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'send_reaction', emoji: '🪶', text: 'Liscia!' },
      connectedUids: connected,
      nowMs: t0 + 3000,
    });
    assert.equal(r2.ok, true);

    const r3 = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'send_reaction', emoji: '📣', text: 'Chiamo!' },
      connectedUids: connected,
      nowMs: t0 + 5000,
    });
    assert.equal(r3.ok, false);
    if (!r3.ok) {
      assert.equal(r3.code, 'COOLDOWN');
      assert.match(r3.message, /questa presa/i);
    }

    // Advance to next trick: quota resets cleanly back to 2
    m.trickIndex = 1;
    const rNextTrick = applyClientAction({
      state,
      uid: hostUid,
      msg: { type: 'send_reaction', emoji: '🔥', text: 'Carica!' },
      connectedUids: connected,
      nowMs: t0 + 7000,
    });
    assert.equal(rNextTrick.ok, true);
    const snap = buildClientRoomSnapshot(state, hostUid, connected, t0 + 7000);
    assert.equal(snap.reactionCountsThisHand?.[hostUid], 1);
  });
});
