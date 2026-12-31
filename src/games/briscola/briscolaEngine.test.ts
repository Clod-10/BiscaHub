import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_AWARD_DEFINITIONS,
  BRISCOLA_CARDS_PER_PLAYER,
  BRISCOLA_MAX_BID,
  BRISCOLA_MAX_REACTIONS_PER_TRICK,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  BRISCOLA_TARGET_SCORE_OPTIONS,
  BRISCOLA_TOTAL_HAND_POINTS,
  buildBriscolaFullDeck,
  buildBriscolaMatchPlayerStats,
  callBriscolaCard,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  clearBriscolaPremove,
  compareBriscolaSameSuitRank,
  computeBriscolaStandings,
  convertBriscolaPlayerToBot,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  getBriscolaAuctionBidBounds,
  getBriscolaAuctionTimeoutAction,
  getBriscolaCardPoints,
  getBriscolaFinalStandingsAwardSuffix,
  getBriscolaHandReactionKey,
  getBriscolaTrickReactionKey,
  getBriscolaPublicLivePoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getCallableBriscolaCards,
  getExecutableBriscolaPremove,
  getLegalCardsForBriscolaPlay,
  getNextBriscolaPlayerIndex,
  isBriscolaCarico,
  normalizeBriscolaRules,
  passBriscolaAuction,
  playBriscolaCard,
  resolveBriscolaTrickWinner,
  revealBriscolaPartner,
  scoreBriscolaHand,
  setBriscolaPremove,
  sortBriscolaHand,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaAwardId,
  type BriscolaMatchState,
} from './briscolaEngine';
import {
  canSimulateBriscolaBotsToEnd,
  simulateBriscolaBotsToEnd,
} from './briscolaSimulation';
import {
  getBriscolaTrickTimings,
  resolveBriscolaPremoveConfirmationTransition,
} from './briscolaUiHelpers';

function c(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makePlayers(count: number, allBots = false) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Pirata${idx + 1}`,
    isBot: allBots ? true : idx > 0,
  }));
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Completes an auction cleanly where `winnerId` bids `bid` and everyone else passes. */
function runSimpleAuction(
  initial: BriscolaMatchState,
  winnerId: string,
  bid: number
): BriscolaMatchState {
  let st = initial;
  let guard = 0;
  while (st.phase === 'AUCTION' && guard < 20) {
    guard++;
    const actor = st.players[st.turnIndex];
    if (actor.id === winnerId) {
      st = submitBriscolaBid(st, actor.id, bid);
    } else if (!canPassBriscolaAuction(st, actor.id)) {
      const opening = winnerId === actor.id ? bid : Math.min(BRISCOLA_MIN_BID, bid - 1);
      st = submitBriscolaBid(st, actor.id, Math.max(BRISCOLA_MIN_BID, opening));
    } else {
      st = passBriscolaAuction(st, actor.id);
    }
  }
  assert.equal(st.phase, 'CALL_CARD');
  assert.equal(st.callerId, winnerId);
  assert.equal(st.auctionBid, bid);
  return st;
}

/** Plays a single full trick of 5 cards specified by playerId -> cardId map and advances. */
function playControlledTrick(
  state: BriscolaMatchState,
  cardsByPlayer: Record<string, string>,
  advance = true
): BriscolaMatchState {
  let st = state;
  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    const actor = st.players[st.turnIndex];
    const cardId = cardsByPlayer[actor.id];
    assert.ok(cardId, `Missing planned card for ${actor.id}`);
    st = playBriscolaCard(st, actor.id, cardId);
  }
  assert.equal(st.phase, 'TRICK_COMPLETE');
  return advance ? advanceAfterBriscolaTrick(st) : st;
}

test('player count strictly enforces 5 players, 40-card deck totals 120 points, and card order/sorting match spec', () => {
  assert.throws(() => createBriscolaMatch(makePlayers(4)));
  assert.throws(() => createBriscolaMatch(makePlayers(6)));

  const deck = buildBriscolaFullDeck();
  assert.equal(deck.length, 40);
  assert.equal(new Set(deck.map((card) => card.id)).size, 40);
  assert.equal(
    deck.reduce((acc, card) => acc + getBriscolaCardPoints(card), 0),
    BRISCOLA_TOTAL_HAND_POINTS
  );

  // Exact card point table
  assert.equal(getBriscolaCardPoints(c('coppe', 1)), 11);
  assert.equal(getBriscolaCardPoints(c('coppe', 3)), 10);
  assert.equal(getBriscolaCardPoints(c('coppe', 10)), 4);
  assert.equal(getBriscolaCardPoints(c('coppe', 9)), 3);
  assert.equal(getBriscolaCardPoints(c('coppe', 8)), 2);
  for (const r of [7, 6, 5, 4, 2] as EngineRank[]) {
    assert.equal(getBriscolaCardPoints(c('denari', r)), 0);
  }
  assert.equal(isBriscolaCarico(c('spade', 1)), true);
  assert.equal(isBriscolaCarico(c('spade', 3)), true);
  assert.equal(isBriscolaCarico(c('spade', 10)), false);

  // Exact rank hierarchy: A > 3 > Re > Cavallo > Fante > 7 > 6 > 5 > 4 > 2
  const desc: EngineRank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];
  for (let i = 0; i < desc.length - 1; i++) {
    assert.ok(getBriscolaRankPower(desc[i]) > getBriscolaRankPower(desc[i + 1]));
    assert.ok(compareBriscolaSameSuitRank(desc[i], desc[i + 1]) > 0);
  }

  // Hand sort: Bastoni -> Spade -> Coppe -> Denari, weakest to strongest within each suit
  const unsorted = [
    c('denari', 1),
    c('bastoni', 3),
    c('coppe', 2),
    c('denari', 2),
    c('denari', 10),
    c('denari', 3),
    c('spade', 8),
    c('bastoni', 4),
  ];
  assert.deepEqual(
    sortBriscolaHand(unsorted, 'suit').map((card) => card.id),
    [
      'bastoni-4',
      'bastoni-3',
      'spade-8',
      'coppe-2',
      'denari-2',
      'denari-10',
      'denari-3',
      'denari-1',
    ]
  );

  // Power sort with briscolaSuit places trumps last (strongest)
  const powerSorted = sortBriscolaHand(
    [c('coppe', 2), c('denari', 1), c('spade', 3), c('coppe', 1)],
    'power',
    'coppe'
  );
  assert.deepEqual(
    powerSorted.map((card) => card.id),
    ['spade-3', 'denari-1', 'coppe-2', 'coppe-1']
  );

  // Match deals 8 cards per player with all 40 unique cards preserved in deal order
  const match = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, makeSeededRng(42));
  assert.equal(match.players.length, BRISCOLA_PLAYER_COUNT);
  assert.equal(match.phase, 'AUCTION');
  const allDealt = match.players.flatMap((p) => p.hand);
  assert.equal(allDealt.length, 40);
  assert.equal(new Set(allDealt.map((card) => card.id)).size, 40);
  for (const p of match.players) {
    assert.equal(p.hand.length, BRISCOLA_CARDS_PER_PLAYER);
  }
});

test('normalizeBriscolaRules validates targetScore, allowSelfCall, showLivePoints, timer, and botDifficulty', () => {
  assert.deepEqual(normalizeBriscolaRules(), DEFAULT_BRISCOLA_RULES);
  assert.equal(normalizeBriscolaRules({}).allowSelfCall, true);
  assert.equal(normalizeBriscolaRules({ allowSelfCall: false }).allowSelfCall, false);
  assert.deepEqual(
    normalizeBriscolaRules({
      targetScore: 99 as unknown as 4,
      allowSelfCall: true,
      showLivePoints: true,
      turnTimerSeconds: 45,
      botDifficulty: 'nope' as unknown as 'difficile',
      botPersonalities: true,
    }),
    {
      targetScore: 4,
      allowSelfCall: true,
      showLivePoints: true,
      turnTimerSeconds: 0,
      botDifficulty: 'intermedio',
      botPersonalities: true,
    }
  );
  for (const target of BRISCOLA_TARGET_SCORE_OPTIONS) {
    assert.equal(normalizeBriscolaRules({ targetScore: target }).targetScore, target);
  }
});

test('AUCTION enforces counterclockwise order from right of dealer, mandatory first bid >= 61, permanent passes, and instant finish on 120', () => {
  const rng = makeSeededRng(101);
  // Dealer = 0 -> right of dealer (counterclockwise) = (0 - 1 + 5) % 5 = 4 (p5)
  const initial = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, rng);
  assert.equal(initial.dealerIndex, 0);
  assert.equal(initial.auction.openerIndex, 4);
  assert.equal(initial.turnIndex, 4);
  assert.equal(getNextBriscolaPlayerIndex(5, 0), 4);
  assert.equal(getNextBriscolaPlayerIndex(5, 4), 3);

  // Opener cannot pass; timeout opens at 61
  assert.equal(canPassBriscolaAuction(initial, 'p5'), false);
  assert.throws(() => passBriscolaAuction(initial, 'p5'));
  assert.deepEqual(getBriscolaAuctionTimeoutAction(initial, 'p5'), { type: 'bid', amount: 61 });
  assert.deepEqual(getBriscolaAuctionBidBounds(initial.auction), { minBid: 61, maxBid: 120 });

  // Invalid bids rejected
  assert.throws(() => submitBriscolaBid(initial, 'p5', 60));
  assert.throws(() => submitBriscolaBid(initial, 'p5', 121));
  assert.throws(() => submitBriscolaBid(initial, 'p5', 61.5));
  assert.throws(() => submitBriscolaBid(initial, 'p4', 65)); // wrong turn

  // Full multi-round auction: p5(61) -> p4(65) -> p3(pass) -> p2(70) -> p1(pass) -> p5(71) -> p4(pass) -> p2(pass) -> p5 wins at 71
  let st = submitBriscolaBid(initial, 'p5', 61);
  assert.equal(st.turnIndex, 3); // p4
  assert.equal(canPassBriscolaAuction(st, 'p4'), true);
  assert.deepEqual(getBriscolaAuctionTimeoutAction(st, 'p4'), { type: 'pass' });
  assert.throws(() => submitBriscolaBid(st, 'p4', 61)); // must raise by >= +1

  st = submitBriscolaBid(st, 'p4', 65); // turn -> p3 (2)
  assert.equal(st.turnIndex, 2);
  st = passBriscolaAuction(st, 'p3'); // turn -> p2 (1)
  assert.equal(st.turnIndex, 1);
  st = submitBriscolaBid(st, 'p2', 70); // turn -> p1 (0)
  assert.equal(st.turnIndex, 0);
  st = passBriscolaAuction(st, 'p1'); // turn -> p5 (4)
  assert.equal(st.turnIndex, 4);
  st = submitBriscolaBid(st, 'p5', 71); // turn -> p4 (3)
  assert.equal(st.turnIndex, 3);
  st = passBriscolaAuction(st, 'p4'); // p3 already passed, so skips p3 -> p2 (1)
  assert.equal(st.turnIndex, 1);
  st = passBriscolaAuction(st, 'p2'); // only p5 remains -> CALL_CARD!

  assert.equal(st.phase, 'CALL_CARD');
  assert.equal(st.callerId, 'p5');
  assert.equal(st.auctionBid, 71);
  assert.equal(st.turnIndex, 4);
  assert.equal(st.leadPlayerIndex, 4);

  // Instant win on 120 (both on opening bid and on a later raise)
  const instantOpen = submitBriscolaBid(initial, 'p5', BRISCOLA_MAX_BID);
  assert.equal(instantOpen.phase, 'CALL_CARD');
  assert.equal(instantOpen.callerId, 'p5');
  assert.equal(instantOpen.auctionBid, 120);

  let raise120 = submitBriscolaBid(initial, 'p5', 61);
  raise120 = submitBriscolaBid(raise120, 'p4', 120);
  assert.equal(raise120.phase, 'CALL_CARD');
  assert.equal(raise120.callerId, 'p4');
  assert.equal(raise120.auctionBid, 120);
  assert.equal(raise120.turnIndex, 3);
});

test('CALL_CARD respects allowSelfCall toggle, sets briscolaSuit and secret partner, and caller leads Trick 1', () => {
  const baseNoSelf = createBriscolaMatch(
    makePlayers(5),
    { allowSelfCall: false },
    makeSeededRng(77)
  );
  const inCallNoSelf = runSimpleAuction(baseNoSelf, 'p2', 68);
  const callerHand = inCallNoSelf.players.find((p) => p.id === 'p2')!.hand;
  const callableNoSelf = getCallableBriscolaCards(inCallNoSelf, 'p2');
  assert.equal(callableNoSelf.length, 32);
  // Own cards cannot be called when allowSelfCall is false
  assert.throws(() => callBriscolaCard(inCallNoSelf, 'p2', callerHand[0].id));
  // Non-caller cannot call
  assert.throws(() => callBriscolaCard(inCallNoSelf, 'p1', callableNoSelf[0].id));

  // Calling another player's card sets briscolaSuit, secret partnerId, and caller leads Trick 1
  const targetCard = inCallNoSelf.players[3].hand[0]; // held by p4
  const playing = callBriscolaCard(inCallNoSelf, 'p2', targetCard.id);
  assert.equal(playing.phase, 'PLAYING');
  assert.equal(playing.calledCard?.id, targetCard.id);
  assert.equal(playing.briscolaSuit, targetCard.suit);
  assert.equal(playing.partnerId, 'p4');
  assert.equal(playing.isSoloCall, false);
  assert.equal(playing.partnerRevealed, false);
  assert.equal(playing.turnIndex, 1); // p2 leads Trick 1!
  assert.equal(playing.leadPlayerIndex, 1);

  // With allowSelfCall: true, all 40 cards are callable and calling own card starts a 1 vs 4 solo hand
  const baseSelf = createBriscolaMatch(
    makePlayers(5),
    { allowSelfCall: true },
    makeSeededRng(77)
  );
  const inCallSelf = runSimpleAuction(baseSelf, 'p2', 75);
  assert.equal(getCallableBriscolaCards(inCallSelf, 'p2').length, 40);
  const ownCard = inCallSelf.players[1].hand[0];
  const playingSolo = callBriscolaCard(inCallSelf, 'p2', ownCard.id);
  assert.equal(playingSolo.phase, 'PLAYING');
  assert.equal(playingSolo.calledCard?.id, ownCard.id);
  assert.equal(playingSolo.briscolaSuit, ownCard.suit);
  assert.equal(playingSolo.isSoloCall, true);
  assert.equal(playingSolo.partnerId, null);
  assert.equal(playingSolo.partnerRevealed, false);
  assert.equal(playingSolo.turnIndex, 1);
});

test('trick resolution follows Briscola rules (no follow-suit obligation, highest trump else highest led suit)', () => {
  // No trump played: highest card of led suit wins; off-suit Ace loses to 2 of led suit
  const ledWin = resolveBriscolaTrickWinner(
    [
      { playerId: 'p1', card: c('coppe', 2) },
      { playerId: 'p2', card: c('denari', 1) },
      { playerId: 'p3', card: c('spade', 3) },
      { playerId: 'p4', card: c('coppe', 7) },
      { playerId: 'p5', card: c('coppe', 3) },
    ],
    'bastoni'
  );
  assert.equal(ledWin.playerId, 'p5');
  assert.equal(
    getBriscolaTrickPoints([
      { playerId: 'p1', card: c('coppe', 2) },
      { playerId: 'p2', card: c('denari', 1) },
      { playerId: 'p3', card: c('spade', 3) },
      { playerId: 'p4', card: c('coppe', 7) },
      { playerId: 'p5', card: c('coppe', 3) },
    ]),
    31
  );

  // Single 2 of trump beats Asso of led suit
  const trumpWin = resolveBriscolaTrickWinner(
    [
      { playerId: 'p1', card: c('coppe', 1) },
      { playerId: 'p2', card: c('bastoni', 2) },
      { playerId: 'p3', card: c('coppe', 3) },
      { playerId: 'p4', card: c('denari', 1) },
      { playerId: 'p5', card: c('coppe', 10) },
    ],
    'bastoni'
  );
  assert.equal(trumpWin.playerId, 'p2');

  // Higher trump beats lower trump (Asso > 3 > Re)
  const overTrumpWin = resolveBriscolaTrickWinner(
    [
      { playerId: 'p1', card: c('coppe', 1) },
      { playerId: 'p2', card: c('bastoni', 10) },
      { playerId: 'p3', card: c('bastoni', 3) },
      { playerId: 'p4', card: c('bastoni', 1) },
      { playerId: 'p5', card: c('bastoni', 9) },
    ],
    'bastoni'
  );
  assert.equal(overTrumpWin.playerId, 'p4');

  // All cards in hand are always legal to play
  const sampleHand = [c('bastoni', 1), c('coppe', 4), c('denari', 9)];
  assert.equal(getLegalCardsForBriscolaPlay(sampleHand).length, 3);
});

test('partner & solo reveal works out-of-turn during PLAYING, auto-reveals on called card play, and hides live team sum pre-reveal', () => {
  // 1) Normal 2v3: out-of-turn manual reveal by secret partner
  const base = createBriscolaMatch(makePlayers(5), { showLivePoints: true }, makeSeededRng(202));
  const afterCall = callBriscolaCard(
    runSimpleAuction(base, 'p1', 70),
    'p1',
    base.players[2].hand[0].id // held by p3
  );
  assert.equal(afterCall.turnIndex, 0); // p1's turn, NOT p3's!
  assert.equal(canRevealBriscolaPartner(afterCall, 'p3'), true);
  assert.equal(canRevealBriscolaPartner(afterCall, 'p1'), false);
  assert.equal(canRevealBriscolaPartner(afterCall, 'p2'), false);
  assert.throws(() => revealBriscolaPartner(afterCall, 'p1'));
  assert.throws(() => revealBriscolaPartner(afterCall, 'p2'));

  // Before reveal: public live points must NOT expose callerTeamPoints and displayPointsByPlayerId stays individual
  const preLive = getBriscolaPublicLivePoints({
    ...afterCall,
    players: afterCall.players.map((p, idx) => ({
      ...p,
      handPoints: idx === 0 ? 15 : idx === 2 ? 20 : 10,
    })),
  });
  assert.equal(preLive.callerPoints, 15);
  assert.equal(preLive.callerTeamPoints, null);
  assert.equal(preLive.defenderTeamPoints, null);
  assert.deepEqual(preLive.displayPointsByPlayerId, {
    p1: 15,
    p2: 10,
    p3: 20,
    p4: 10,
    p5: 10,
  });

  // p3 reveals out-of-turn while it's p1's turn!
  const revealedManual = revealBriscolaPartner(afterCall, 'p3');
  assert.equal(revealedManual.partnerRevealed, true);
  assert.equal(revealedManual.partnerRevealedBy, 'manual');
  assert.equal(revealedManual.partnerRevealedTrickIndex, 0);
  assert.equal(revealedManual.turnIndex, 0); // turn unchanged
  assert.throws(() => revealBriscolaPartner(revealedManual, 'p3')); // cannot reveal twice

  // After reveal: public live points expose caller+partner team sum per player on displayPointsByPlayerId
  const postLive = getBriscolaPublicLivePoints({
    ...revealedManual,
    players: revealedManual.players.map((p, idx) => ({
      ...p,
      handPoints: idx === 0 ? 15 : idx === 2 ? 20 : 10,
    })),
  });
  assert.equal(postLive.callerTeamPoints, 35);
  assert.equal(postLive.defenderTeamPoints, 30);
  assert.deepEqual(postLive.displayPointsByPlayerId, {
    p1: 35,
    p2: 30,
    p3: 35,
    p4: 30,
    p5: 30,
  });

  // During TRICK_COMPLETE: pending trick points are added immediately before collect animation finishes
  const pendingTrickLive = getBriscolaPublicLivePoints({
    ...revealedManual,
    phase: 'TRICK_COMPLETE',
    briscolaSuit: 'bastoni',
    lastTrickWinnerId: 'p1',
    tableTrick: [
      { playerId: 'p1', card: c('bastoni', 1) }, // 11
      { playerId: 'p2', card: c('coppe', 3) }, // 10
    ],
    players: revealedManual.players.map((p, idx) => ({
      ...p,
      handPoints: idx === 0 ? 15 : idx === 2 ? 20 : 10,
    })),
  });
  assert.equal(pendingTrickLive.pointsByPlayerId.p1, 36);
  assert.equal(pendingTrickLive.callerTeamPoints, 56);
  assert.equal(pendingTrickLive.defenderTeamPoints, 30);
  assert.equal(pendingTrickLive.displayPointsByPlayerId.p1, 56);
  assert.equal(pendingTrickLive.displayPointsByPlayerId.p3, 56);
  assert.equal(pendingTrickLive.displayPointsByPlayerId.p2, 30);

  // Playing the called card later does NOT overwrite partnerRevealedBy: 'manual'
  let stepManual = playBriscolaCard(revealedManual, 'p1', revealedManual.players[0].hand[0].id);
  stepManual = playBriscolaCard(stepManual, 'p5', stepManual.players[4].hand[0].id);
  stepManual = playBriscolaCard(stepManual, 'p4', stepManual.players[3].hand[0].id);
  stepManual = playBriscolaCard(stepManual, 'p3', afterCall.calledCard!.id);
  assert.equal(stepManual.partnerRevealedBy, 'manual');

  // 2) Auto-reveal when called card is played without pressing Rivelati
  let stepAuto = playBriscolaCard(afterCall, 'p1', afterCall.players[0].hand[0].id);
  stepAuto = playBriscolaCard(stepAuto, 'p5', stepAuto.players[4].hand[0].id);
  stepAuto = playBriscolaCard(stepAuto, 'p4', stepAuto.players[3].hand[0].id);
  assert.equal(stepAuto.partnerRevealed, false);
  stepAuto = playBriscolaCard(stepAuto, 'p3', afterCall.calledCard!.id);
  assert.equal(stepAuto.partnerRevealed, true);
  assert.equal(stepAuto.partnerRevealedBy, 'card_played');
  assert.equal(stepAuto.partnerRevealedTrickIndex, 0);

  // 3) Solo 1v4: caller can press "Sono da solo!" even out of turn during PLAYING
  const baseSolo = createBriscolaMatch(
    makePlayers(5),
    { allowSelfCall: true },
    makeSeededRng(303)
  );
  const soloStart = callBriscolaCard(
    runSimpleAuction(baseSolo, 'p1', 80),
    'p1',
    baseSolo.players[0].hand[0].id
  );
  // Advance one card so it is p5's turn (p1 is now out of turn!)
  const otherCardInP1Hand = soloStart.players[0].hand[1].id;
  const soloOutOfTurn = playBriscolaCard(soloStart, 'p1', otherCardInP1Hand);
  assert.equal(soloOutOfTurn.turnIndex, 4); // p5's turn
  assert.equal(canRevealBriscolaPartner(soloOutOfTurn, 'p1'), true);
  assert.equal(canRevealBriscolaPartner(soloOutOfTurn, 'p5'), false);
  const soloRevealed = revealBriscolaPartner(soloOutOfTurn, 'p1');
  assert.equal(soloRevealed.partnerRevealed, true);
  assert.equal(soloRevealed.partnerRevealedBy, 'manual');
  assert.equal(soloRevealed.isSoloCall, true);
});

test('hand scoring (2v3 & 1v4), negative cumulative scores, zero-sum table, and highest-score-above-target win rule', () => {
  const players = makePlayers(5).map((p) => ({
    ...p,
    score: 0,
    tricksWon: 0,
    handPoints: 0,
  }));

  // Normal 2v3 exact threshold (callerTeam = 71 == auctionBid 71 -> WIN: +2, +1, -1, -1, -1)
  const win2v3 = scoreBriscolaHand({
    players: players.map((p, i) => ({ ...p, handPoints: i === 0 ? 41 : i === 2 ? 30 : 16 + (i === 1 ? 1 : 0) })),
    callerId: 'p1',
    partnerId: 'p3',
    isSoloCall: false,
    auctionBid: 71,
  });
  assert.equal(win2v3.callerTeamWon, true);
  assert.equal(win2v3.callerTeamPoints, 71);
  assert.deepEqual(
    win2v3.results.map((r) => r.scoreDelta),
    [2, -1, 1, -1, -1]
  );
  assert.equal(win2v3.results.reduce((a, r) => a + r.scoreDelta, 0), 0);

  // Normal 2v3 missed by 1 (70 < 71 -> LOSS: -2, -1, +1, +1, +1)
  const loss2v3 = scoreBriscolaHand({
    players: players.map((p, i) => ({ ...p, handPoints: i === 0 ? 40 : i === 2 ? 30 : i === 1 ? 20 : 15 })),
    callerId: 'p1',
    partnerId: 'p3',
    isSoloCall: false,
    auctionBid: 71,
  });
  assert.equal(loss2v3.callerTeamWon, false);
  assert.deepEqual(
    loss2v3.results.map((r) => r.scoreDelta),
    [-2, 1, -1, 1, 1]
  );
  assert.equal(loss2v3.results.reduce((a, r) => a + r.scoreDelta, 0), 0);

  // Solo 1v4 win (+4, -1, -1, -1, -1) and loss (-4, +1, +1, +1, +1)
  const winSolo = scoreBriscolaHand({
    players: players.map((p, i) => ({ ...p, handPoints: i === 0 ? 80 : 10 })),
    callerId: 'p1',
    partnerId: null,
    isSoloCall: true,
    auctionBid: 80,
  });
  assert.equal(winSolo.callerTeamWon, true);
  assert.deepEqual(winSolo.results.map((r) => r.scoreDelta), [4, -1, -1, -1, -1]);

  const lossSolo = scoreBriscolaHand({
    players: players.map((p, i) => ({ ...p, handPoints: i === 0 ? 79 : i === 1 ? 11 : 10 })),
    callerId: 'p1',
    partnerId: null,
    isSoloCall: true,
    auctionBid: 80,
  });
  assert.equal(lossSolo.callerTeamWon, false);
  assert.deepEqual(lossSolo.results.map((r) => r.scoreDelta), [-4, 1, 1, 1, 1]);

  // Win condition test: targetScore = 4; p1 goes 3 -> 5 (+2 caller), p2 goes 3 -> 4 (+1 partner).
  // Both reach >= 4, but ONLY p1 (5 > 4) must win!
  const base = createBriscolaMatch(makePlayers(5), { targetScore: 4 }, makeSeededRng(505));
  const finalTrickState: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 7,
    callerId: 'p1',
    partnerId: 'p2',
    isSoloCall: false,
    auctionBid: 61,
    calledCard: c('bastoni', 1),
    briscolaSuit: 'bastoni',
    partnerRevealed: true,
    partnerRevealedBy: 'card_played',
    partnerRevealedTrickIndex: 4,
    leadPlayerIndex: 0,
    turnIndex: 0,
    players: [
      { ...base.players[0], score: 3, handPoints: 40, tricksWon: 3, hand: [c('bastoni', 1)] },
      { ...base.players[1], score: 3, handPoints: 30, tricksWon: 2, hand: [c('coppe', 2)] },
      { ...base.players[2], score: -2, handPoints: 15, tricksWon: 1, hand: [c('spade', 2)] },
      { ...base.players[3], score: -2, handPoints: 14, tricksWon: 1, hand: [c('denari', 2)] },
      { ...base.players[4], score: -2, handPoints: 10, tricksWon: 0, hand: [c('coppe', 4)] },
    ],
  };

  const endedUnique = playControlledTrick(finalTrickState, {
    p1: 'bastoni-1',
    p5: 'coppe-4',
    p4: 'denari-2',
    p3: 'spade-2',
    p2: 'coppe-2',
  });
  assert.equal(endedUnique.phase, 'GAME_OVER');
  assert.equal(endedUnique.players[0].score, 5);
  assert.equal(endedUnique.players[1].score, 4);
  assert.equal(endedUnique.players[2].score, -3); // negative score allowed
  assert.deepEqual(endedUnique.winnerIds, ['p1']); // 5 beats 4!

  // Ex aequo win: targetScore = 4; p1 goes 2 -> 4 (+2), p2 goes 3 -> 4 (+1) -> BOTH win!
  const tieState: BriscolaMatchState = {
    ...finalTrickState,
    players: finalTrickState.players.map((p, idx) =>
      idx === 0 ? { ...p, score: 2 } : idx === 2 ? { ...p, score: -1 } : p
    ),
  };
  const endedTie = playControlledTrick(tieState, {
    p1: 'bastoni-1',
    p5: 'coppe-4',
    p4: 'denari-2',
    p3: 'spade-2',
    p2: 'coppe-2',
  });
  assert.equal(endedTie.phase, 'GAME_OVER');
  assert.equal(endedTie.players[0].score, 4);
  assert.equal(endedTie.players[1].score, 4);
  assert.deepEqual(endedTie.winnerIds, ['p1', 'p2']);

  // Standings ranking on tie: 1, 1, 3, 4, 5
  const tieStandings = computeBriscolaStandings(endedTie);
  assert.equal(tieStandings[0].rank, 1);
  assert.equal(tieStandings[1].rank, 1);
  assert.equal(tieStandings[2].rank, 3);
  assert.equal(tieStandings[0].isWinner, true);
  assert.equal(tieStandings[1].isWinner, true);
  assert.equal(tieStandings[2].isWinner, false);
});

test('premove, convertBriscolaPlayerToBot, reaction scope key, and counterclockwise dealer rotation across hands', () => {
  const base = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, makeSeededRng(808));
  assert.equal(getBriscolaHandReactionKey(base), '0');

  const inCall = runSimpleAuction(base, 'p2', 65);
  const playing = callBriscolaCard(inCall, 'p2', inCall.players[3].hand[0].id);
  // p1 is human, not currently active (p2 leads Trick 1)
  const p1Card = playing.players[0].hand[0].id;
  const withPremove = setBriscolaPremove(playing, 'p1', p1Card);
  assert.equal(withPremove.premoves.length, 1);
  assert.equal(getExecutableBriscolaPremove(withPremove, 'p1'), null); // not p1's turn yet

  // Cannot premove for bots or on own turn
  assert.equal(setBriscolaPremove(playing, 'p2', playing.players[1].hand[0].id).premoves.length, 0);

  // Advance p2 -> p1's turn: premove becomes executable
  const afterP2 = playBriscolaCard(withPremove, 'p2', withPremove.players[1].hand[0].id);
  assert.equal(afterP2.turnIndex, 0); // p1
  assert.deepEqual(getExecutableBriscolaPremove(afterP2, 'p1'), { playerId: 'p1', cardId: p1Card });

  // Clearing premove works
  const cleared = clearBriscolaPremove(afterP2, 'p1');
  assert.equal(getExecutableBriscolaPremove(cleared, 'p1'), null);

  // Converting human to bot removes premoves and marks isBot = true
  const converted = convertBriscolaPlayerToBot(withPremove, 'p1');
  assert.equal(converted.players[0].isBot, true);
  assert.equal(converted.premoves.length, 0);

  // Dealer rotates counterclockwise on startNextBriscolaHand
  const summaryState: BriscolaMatchState = { ...playing, phase: 'ROUND_SUMMARY', dealerIndex: 0 };
  const hand2 = startNextBriscolaHand(summaryState, makeSeededRng(809));
  assert.equal(hand2.roundIndex, 1);
  assert.equal(hand2.dealerIndex, 4);
  assert.equal(hand2.auction.openerIndex, 3);
  assert.equal(hand2.phase, 'AUCTION');
  assert.equal(getBriscolaHandReactionKey(hand2), '1');
});

test('all 12 Briscola a 5 official badges are mathematically reachable via real engine play and align with D1 stats', () => {
  assert.equal(BRISCOLA_AWARD_DEFINITIONS.length, 12);
  assert.equal(new Set(BRISCOLA_AWARD_DEFINITIONS.map((d) => d.id)).size, 12);
  assert.deepEqual(
    BRISCOLA_AWARD_DEFINITIONS.map((d) => d.label),
    [
      'Re dei Pirati',
      'Divinità',
      'Lupo Solitario',
      'Napoli',
      'Miliardario',
      '007',
      'Surprise!',
      'Maldini',
      'Lupin',
      'GOAT',
      'Remuntada',
      'Re d’Asta',
    ]
  );

  const unlocked = new Set<BriscolaAwardId>();

  // --- Scenario A: Multi-hand controlled match unlocking:
  // re_dei_pirati, divinita (checked in Scenario B), lupo_solitario, cappotto_120,
  // asta_audace, socio_fantasma, colpo_di_scena, difesa_di_ferro, ruba_carico,
  // briscola_minima, rimonta, re_d_asta
  const baseA = createBriscolaMatch(
    makePlayers(5),
    { targetScore: 6, allowSelfCall: true },
    makeSeededRng(901)
  );

  // Helper to inject exact 8-card hands so every trick is played through real playBriscolaCard/advanceAfterBriscolaTrick
  const playCustomHand = (
    st: BriscolaMatchState,
    hands: Record<string, CardInstance[]>,
    callerId: string,
    bid: number,
    calledCardId: string,
    manualRevealAt?: { trickIndex: number; playerId: string }
  ): BriscolaMatchState => {
    const withHands: BriscolaMatchState = {
      ...st,
      players: st.players.map((p) => ({ ...p, hand: [...hands[p.id]], tricksWon: 0, handPoints: 0 })),
    };
    const afterAuction = runSimpleAuction(withHands, callerId, bid);
    let cur = callBriscolaCard(afterAuction, callerId, calledCardId);

    for (let t = 0; t < 8; t++) {
      if (manualRevealAt && manualRevealAt.trickIndex === t && !cur.partnerRevealed) {
        cur = revealBriscolaPartner(cur, manualRevealAt.playerId);
      }
      // During PLAYING before final trick, awardEvents must NOT gain hand-in-progress ruba_carico (anti-cheat)
      const prevAwardCount = cur.awardEvents.length;
      const trickPlan: Record<string, string> = {};
      for (const p of cur.players) {
        trickPlan[p.id] = p.hand[0].id;
      }
      cur = playControlledTrick(cur, trickPlan, false);
      assert.equal(cur.awardEvents.length, prevAwardCount, 'No mid-hand awardEvents leak allowed');
      cur = advanceAfterBriscolaTrick(cur);
    }
    return cur;
  };

  // Hand 1: p1 bids 95, calls bastoni-2 (held by p2), loses (defenders win -> p1 drops to -2, defenders get Maldini!)
  // Trick 0: p1 leads denari-1 (11pt) + p4 coppe-10 (4pt) + p5 spade-1 (11pt) = 26pt, p3 cuts with bastoni-5 (< Fante) -> 1 Lupin!
  // Trick 1: p3 plays bastoni-1 (Asso >= Fante) capturing coppe-3 (10pt) + spade-3 (10pt) = 20pt -> MUST NOT award Lupin!
  const hand1Dealt: Record<string, CardInstance[]> = {
    p1: [c('denari', 1), c('coppe', 2), c('coppe', 4), c('coppe', 5), c('coppe', 6), c('spade', 2), c('spade', 4), c('spade', 5)],
    p2: [c('coppe', 7), c('spade', 6), c('spade', 7), c('denari', 2), c('denari', 4), c('denari', 5), c('denari', 6), c('bastoni', 2)],
    p3: [c('bastoni', 5), c('bastoni', 1), c('bastoni', 3), c('bastoni', 10), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 6)],
    p4: [c('coppe', 10), c('coppe', 3), c('coppe', 1), c('coppe', 9), c('coppe', 8), c('denari', 7), c('bastoni', 4), c('spade', 8)],
    p5: [c('spade', 1), c('spade', 3), c('spade', 10), c('spade', 9), c('denari', 3), c('denari', 10), c('denari', 9), c('denari', 8)],
  };
  // Defenders capture all 120 points -> Maldini (difesa_di_ferro) + Divinità (120pt) for defenders!
  // p3 also holds bastoni-1,3,10 -> 1 Napoli event evaluated only at end of hand!
  let matchA = playCustomHand(baseA, hand1Dealt, 'p1', 95, 'bastoni-2');
  assert.equal(matchA.phase, 'ROUND_SUMMARY');
  assert.equal(matchA.players[0].score, -2); // p1 dropped to -2 (setup for Remuntada!)
  assert.equal(
    matchA.awardEvents.filter((ev) => ev.kind === 'napoli' && ev.playerId === 'p3').length,
    1,
    'p3 held Asso+3+Re of briscola in Hand 1 -> 1 Napoli event'
  );
  assert.equal(
    matchA.awardEvents.filter((ev) => ev.kind === 'ruba_carico' && ev.playerId === 'p3').length,
    1,
    'Only the <Fante trick >=25pt should count for Lupin (not the Asso trump trick)'
  );
  const p3LupinEvent = matchA.awardEvents.find(
    (ev) => ev.kind === 'ruba_carico' && ev.playerId === 'p3'
  );
  assert.equal(p3LupinEvent?.kind === 'ruba_carico' ? p3LupinEvent.trickIndex : null, 0);

  // Hand 2: p1 bids 92, calls bastoni-2 (held by p2); p2 stays hidden until trick 7 (last trick) and wins ->
  // p1 gets asta_audace + briscola_minima, p2 gets socio_fantasma!
  // p1 goes -2 -> 0
  matchA = startNextBriscolaHand(matchA, makeSeededRng(902));
  const hand2Dealt: Record<string, CardInstance[]> = {
    p1: [c('bastoni', 1), c('bastoni', 3), c('bastoni', 10), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 6), c('bastoni', 5)],
    p2: [c('coppe', 10), c('coppe', 9), c('coppe', 8), c('spade', 10), c('spade', 9), c('denari', 10), c('bastoni', 4), c('bastoni', 2)],
    p3: [c('coppe', 1), c('coppe', 3), c('coppe', 7), c('coppe', 6), c('coppe', 5), c('coppe', 4), c('coppe', 2), c('spade', 8)],
    p4: [c('spade', 1), c('spade', 3), c('spade', 7), c('spade', 6), c('spade', 5), c('spade', 4), c('spade', 2), c('denari', 9)],
    p5: [c('denari', 1), c('denari', 3), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5), c('denari', 4), c('denari', 2)],
  };
  matchA = playCustomHand(matchA, hand2Dealt, 'p1', 92, 'bastoni-2');
  assert.equal(matchA.phase, 'ROUND_SUMMARY');
  assert.equal(matchA.players[0].score, 0);
  assert.equal(matchA.history[1].callerTeamPoints, 120);
  assert.equal(matchA.history[1].partnerRevealedBy, 'card_played');
  assert.equal(matchA.history[1].partnerRevealedTrickIndex, 7);
  assert.equal(matchA.history[1].partnerPassedCaricoToCallerBeforeLastTrick, false);

  // Hand 3: p1 bids 80, calls bastoni-10 (held by p3); p3 presses Rivelati manually at trick 2 ->
  // p3 gets colpo_di_scena; p1 goes 0 -> +2 (2nd succeeded auction -> re_d_asta!)
  matchA = startNextBriscolaHand(matchA, makeSeededRng(903));
  const hand3Dealt: Record<string, CardInstance[]> = {
    p1: [c('bastoni', 1), c('bastoni', 3), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 6), c('bastoni', 5), c('bastoni', 4)],
    p3: [c('coppe', 1), c('coppe', 3), c('spade', 1), c('spade', 3), c('denari', 1), c('denari', 3), c('bastoni', 2), c('bastoni', 10)],
    p2: [c('coppe', 10), c('coppe', 9), c('coppe', 8), c('coppe', 7), c('coppe', 6), c('coppe', 5), c('coppe', 4), c('coppe', 2)],
    p4: [c('spade', 10), c('spade', 9), c('spade', 8), c('spade', 7), c('spade', 6), c('spade', 5), c('spade', 4), c('spade', 2)],
    p5: [c('denari', 10), c('denari', 9), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5), c('denari', 4), c('denari', 2)],
  };
  matchA = playCustomHand(matchA, hand3Dealt, 'p1', 80, 'bastoni-10', {
    trickIndex: 2,
    playerId: 'p3',
  });
  assert.equal(matchA.phase, 'ROUND_SUMMARY');
  assert.equal(matchA.players[0].score, 2);
  assert.equal(matchA.history[2].partnerRevealedBy, 'manual');
  assert.equal(matchA.history[2].partnerRevealedTrickIndex, 2);

  // Hand 4: p1 calls SELF (bastoni-1 in own hand) at 100 and wins 1 vs 4 -> +4 -> score = 6 (>= targetScore 6 -> GAME_OVER!)
  // Putting bastoni-7 and bastoni-6 first wins 33pt and 30pt tricks with trump < Fante -> 2 Lupin (beats p3's 1)!
  // Unlocks lupo_solitario + re_dei_pirati + rimonta + re_d_asta (3 succeeded auctions)!
  matchA = startNextBriscolaHand(matchA, makeSeededRng(904));
  const hand4Dealt: Record<string, CardInstance[]> = {
    p1: [c('bastoni', 7), c('bastoni', 6), c('bastoni', 5), c('bastoni', 8), c('bastoni', 9), c('bastoni', 10), c('bastoni', 3), c('bastoni', 1)],
    p2: [c('coppe', 1), c('coppe', 3), c('coppe', 10), c('coppe', 9), c('coppe', 8), c('coppe', 7), c('coppe', 6), c('coppe', 5)],
    p3: [c('spade', 1), c('spade', 3), c('spade', 10), c('spade', 9), c('spade', 8), c('spade', 7), c('spade', 6), c('spade', 5)],
    p4: [c('denari', 1), c('denari', 3), c('denari', 10), c('denari', 9), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5)],
    p5: [c('bastoni', 4), c('bastoni', 2), c('coppe', 4), c('coppe', 2), c('spade', 4), c('spade', 2), c('denari', 4), c('denari', 2)],
  };
  matchA = playCustomHand(matchA, hand4Dealt, 'p1', 100, 'bastoni-1');
  assert.equal(matchA.phase, 'GAME_OVER');
  assert.deepEqual(matchA.winnerIds, ['p1']);

  const standingsA = computeBriscolaStandings(matchA);
  for (const row of standingsA) {
    for (const award of row.awards) {
      unlocked.add(award.id);
    }
  }

  // Verify specific badges & mutual exclusion & suffix formatting
  const p1Row = standingsA.find((r) => r.playerId === 'p1')!;
  const p2Row = standingsA.find((r) => r.playerId === 'p2')!;
  const p3Row = standingsA.find((r) => r.playerId === 'p3')!;
  assert.ok(p1Row.awards.some((a) => a.id === 're_dei_pirati'));
  assert.ok(p1Row.awards.some((a) => a.id === 'rimonta'));
  assert.ok(p1Row.awards.some((a) => a.id === 'lupo_solitario'));
  assert.ok(p1Row.awards.some((a) => a.id === 're_d_asta'));
  assert.ok(p1Row.awards.some((a) => a.id === 'briscola_minima'));
  const astaAudace = p1Row.awards.find((a) => a.id === 'asta_audace')!;
  assert.equal(astaAudace.count, 2); // Hand 2 (92) + Hand 4 (100)
  assert.equal(getBriscolaFinalStandingsAwardSuffix(astaAudace), 'x2');
  assert.equal(getBriscolaFinalStandingsAwardSuffix(p1Row.awards.find((a) => a.id === 're_d_asta')!), null);

  // p2 got socio_fantasma in Hand 2 and NOT colpo_di_scena
  assert.ok(p2Row.awards.some((a) => a.id === 'socio_fantasma'));
  assert.ok(!p2Row.awards.some((a) => a.id === 'colpo_di_scena'));
  // p3 got colpo_di_scena in Hand 3 and difesa_di_ferro in Hand 1;
  // p3 scored 1 ruba_carico in Hand 1, then p1 surpassed p3 in Hand 4 (leader-only counter!)
  assert.ok(p3Row.awards.some((a) => a.id === 'colpo_di_scena'));
  assert.ok(p3Row.awards.some((a) => a.id === 'difesa_di_ferro'));
  assert.ok(!p3Row.awards.some((a) => a.id === 'ruba_carico'));
  const p1RubaCarico = p1Row.awards.find((a) => a.id === 'ruba_carico')!;
  assert.ok(p1RubaCarico && (p1RubaCarico.count ?? 0) >= 2);
  assert.equal(getBriscolaFinalStandingsAwardSuffix(p1RubaCarico), `x${p1RubaCarico.count}`);
  // p1 won 120pt in Hands 2, 3, 4 -> Divinità (3x); held Napoli in Hands 2 & 4 -> leader-only Napoli (2x, beats p3's 1)!
  const p1Divinita = p1Row.awards.find((a) => a.id === 'divinita')!;
  assert.equal(p1Divinita.count, 3);
  assert.equal(getBriscolaFinalStandingsAwardSuffix(p1Divinita), 'x3');
  const p1Napoli = p1Row.awards.find((a) => a.id === 'napoli')!;
  assert.equal(p1Napoli.count, 2);
  assert.equal(getBriscolaFinalStandingsAwardSuffix(p1Napoli), 'x2');
  assert.ok(!p3Row.awards.some((a) => a.id === 'napoli'));

  // Verify D1 stats extraction matches exact hand history
  const statsA = buildBriscolaMatchPlayerStats(matchA);
  const p1Stats = statsA.find((s) => s.playerId === 'p1')!;
  assert.deepEqual(p1Stats.briscola, {
    auctionsWon: 4,
    auctionsSucceeded: 3,
    auctionBidSum: 95 + 92 + 80 + 100,
    timesPartner: 0,
    soloWins: 1,
    isLast: false,
  });
  assert.equal(p1Stats.badges.asta_audace, 2);
  assert.equal(p1Stats.badges.divinita, 3);
  assert.equal(p1Stats.badges.napoli, 2);
  assert.equal(p1Stats.badges.re_dei_pirati, 1);
  const p2Stats = statsA.find((s) => s.playerId === 'p2')!;
  assert.equal(p2Stats.briscola.timesPartner, 2); // Hand 1 + Hand 2
  const p3Stats = statsA.find((s) => s.playerId === 'p3')!;
  assert.equal(p3Stats.briscola.timesPartner, 1); // Hand 3

  // Every single one of the 12 defined badges was reached through real engine transitions!
  assert.equal(
    unlocked.size,
    12,
    `Missing badges: ${BRISCOLA_AWARD_DEFINITIONS.map((d) => d.id)
      .filter((id) => !unlocked.has(id))
      .join(', ')}`
  );
});

test('Re dei Pirati excludes ties, Surprise! cuts off after trick 3, GOAT checks <Fante, Napoli requires trump A+3+Re, Divinità requires 120pt, and Lupin checks <Fante & >=15pt', () => {
  // 1) Ex aequo at targetScore=4 -> NO Re dei Pirati for tied winners
  const baseTie = createBriscolaMatch(
    makePlayers(5),
    { targetScore: 4, allowSelfCall: false },
    makeSeededRng(1201)
  );
  const tiedState: BriscolaMatchState = {
    ...baseTie,
    phase: 'GAME_OVER',
    winnerIds: ['p1', 'p2'],
    players: baseTie.players.map((p, i) => ({
      ...p,
      score: i === 0 || i === 1 ? 4 : i === 2 ? -2 : -3,
    })),
  };
  const tiedStandings = computeBriscolaStandings(tiedState);
  for (const row of tiedStandings) {
    assert.ok(
      !row.awards.some((a) => a.id === 're_dei_pirati'),
      'Tied winners must NOT earn Re dei Pirati'
    );
  }

  // 2) Surprise! (colpo_di_scena) boundary: trick 3 (trickIndex=2) PASSES; trick 4 (trickIndex=3, even tableLen=0) FAILS.
  const makeSurpriseState = (trickIndex: number, tableLen: number, calledRank: EngineRank = 1): BriscolaMatchState => ({
    ...baseTie,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: baseTie.players.map((p, i) => ({ ...p, score: i === 0 ? 4 : -1 })),
    history: [
      {
        handNumber: 1,
        callerId: 'p1',
        partnerId: 'p2',
        isSoloCall: false,
        auctionBid: 70,
        calledCard: c('bastoni', calledRank),
        briscolaSuit: 'bastoni',
        partnerRevealedBy: 'manual',
        partnerRevealedTrickIndex: trickIndex,
        partnerRevealedTableLength: tableLen,
        callerTeamPoints: 80,
        defenderTeamPoints: 40,
        callerTeamWon: true,
        results: baseTie.players.map((p, i) => ({
          playerId: p.id,
          name: p.name,
          role: i === 0 ? 'caller' : i === 1 ? 'partner' : 'defender',
          tricksWon: i === 0 ? 5 : 1,
          cardPoints: i === 0 ? 80 : 10,
          scoreDelta: i === 0 ? 2 : i === 1 ? 1 : -1,
          totalScoreAfter: i === 0 ? 2 : i === 1 ? 1 : -1,
        })),
      },
    ],
  });
  const okTrick3 = computeBriscolaStandings(makeSurpriseState(2, 4)).find((r) => r.playerId === 'p2')!;
  const failStartTrick4 = computeBriscolaStandings(makeSurpriseState(3, 0)).find((r) => r.playerId === 'p2')!;
  const failMidTrick4 = computeBriscolaStandings(makeSurpriseState(3, 1)).find((r) => r.playerId === 'p2')!;
  assert.ok(okTrick3.awards.some((a) => a.id === 'colpo_di_scena'));
  assert.ok(!failStartTrick4.awards.some((a) => a.id === 'colpo_di_scena'));
  assert.ok(!failMidTrick4.awards.some((a) => a.id === 'colpo_di_scena'));

  // 2b) Divinità MUST NOT trigger on an 80pt clean win (requires 120pt)
  const clean80Standings = computeBriscolaStandings(makeSurpriseState(2, 0, 1));
  assert.ok(!clean80Standings.find((r) => r.playerId === 'p1')!.awards.some((a) => a.id === 'divinita'));

  // 2c) GOAT (briscola_minima): any trump card < Fante (e.g. 7, 5, 2) PASSES; Fante(8), Tre(3), Asso(1) FAIL
  assert.ok(computeBriscolaStandings(makeSurpriseState(2, 0, 7)).find((r) => r.playerId === 'p1')!.awards.some((a) => a.id === 'briscola_minima'));
  assert.ok(!computeBriscolaStandings(makeSurpriseState(2, 0, 8)).find((r) => r.playerId === 'p1')!.awards.some((a) => a.id === 'briscola_minima'));
  assert.ok(!computeBriscolaStandings(makeSurpriseState(2, 0, 3)).find((r) => r.playerId === 'p1')!.awards.some((a) => a.id === 'briscola_minima'));
  assert.ok(!computeBriscolaStandings(makeSurpriseState(2, 0, 1)).find((r) => r.playerId === 'p1')!.awards.some((a) => a.id === 'briscola_minima'));

  // 3) Lupin (ruba_carico): >=25pt with ANY card < Fante (trump OR non-trump).
  //    3a: Fante (8) on 28pt MUST NOT count; trump 7 on 24pt MUST NOT count; trump 6 on 25pt MUST count.
  //    Also verify Napoli does NOT trigger without A+3+Re of briscola in the same hand.
  const runLupinHand = (hands: Record<string, CardInstance[]>, seed: number): BriscolaMatchState => {
    const base = createBriscolaMatch(
      makePlayers(5),
      { targetScore: 6, allowSelfCall: false },
      makeSeededRng(seed)
    );
    let st: BriscolaMatchState = {
      ...base,
      players: base.players.map((p) => ({ ...p, hand: [...hands[p.id]], tricksWon: 0, handPoints: 0 })),
    };
    st = callBriscolaCard(runSimpleAuction(st, 'p1', 70), 'p1', 'bastoni-2');
    for (let t = 0; t < 8; t++) {
      const plan: Record<string, string> = {};
      for (const p of st.players) plan[p.id] = p.hand[0].id;
      st = advanceAfterBriscolaTrick(playControlledTrick(st, plan, false));
    }
    return st;
  };

  const lupinTrumpCur = runLupinHand(
    {
      // Trick 0: p3 cuts with bastoni-8 (Fante, 2pt) on coppe-1 (11) + spade-1 (11) + denari-10 (4) = 28pt -> MUST NOT count
      // Trick 1: p3 cuts with bastoni-7 (<Fante) on coppe-3 (10) + spade-10 (4) + denari-3 (10) = 24pt -> MUST NOT count
      // Trick 2: p3 cuts with bastoni-6 (<Fante) on denari-1 (11) + coppe-10 (4) + spade-3 (10) = 25pt -> MUST count!
      p1: [c('coppe', 1), c('coppe', 3), c('denari', 1), c('coppe', 4), c('coppe', 5), c('coppe', 6), c('coppe', 7), c('coppe', 9)],
      p2: [c('spade', 1), c('spade', 10), c('coppe', 10), c('spade', 8), c('spade', 5), c('spade', 6), c('spade', 7), c('bastoni', 2)],
      p3: [c('bastoni', 8), c('bastoni', 7), c('bastoni', 6), c('bastoni', 5), c('bastoni', 4), c('bastoni', 9), c('bastoni', 10), c('bastoni', 3)],
      p4: [c('denari', 10), c('denari', 3), c('denari', 4), c('denari', 5), c('denari', 6), c('denari', 7), c('denari', 8), c('denari', 9)],
      p5: [c('spade', 2), c('coppe', 2), c('spade', 3), c('spade', 9), c('spade', 4), c('denari', 2), c('bastoni', 1), c('coppe', 8)],
    },
    1202
  );
  const lupinTrumpEvents = lupinTrumpCur.awardEvents.filter((ev) => ev.kind === 'ruba_carico');
  assert.equal(lupinTrumpEvents.length, 1);
  assert.equal(lupinTrumpEvents[0].playerId, 'p3');
  assert.equal(lupinTrumpEvents[0].trickIndex, 2);
  assert.equal(lupinTrumpEvents[0].capturedPoints, 25);
  assert.equal(
    lupinTrumpCur.awardEvents.filter((ev) => ev.kind === 'napoli').length,
    0,
    'Napoli requires Asso, Tre AND Re of briscola in the same player hand (3+Re alone is not Napoli)'
  );

  // 3b: ANY NON-trump card (even Ace/3!) on 25pt MUST count; NON-trump on 24pt MUST NOT count;
  //     trump 3 (bastoni-3, outside 2..7) on 25+pt MUST NOT count.
  const lupinNonTrumpCur = runLupinHand(
    {
      // Trick 0: p1 leads coppe-1 (Asso, non-trump, 11pt) vs spade-1 (11) + denari-9 (3) + coppe-2 (0) + coppe-4 (0) = 25pt -> MUST count!
      // Trick 1: p1 leads coppe-6 (non-trump) vs denari-1 (11) + spade-3 (10) + denari-8 (2) + spade-2 (0) -> wait need 24pt: denari-1 (11) + spade-3 (10) + spade-9 (3) + coppe-4 (0) = 24pt -> MUST NOT count!
      // Trick 2: p2 cuts with bastoni-3 (trump 3, NOT in 2..7) on denari-3 (10) + coppe-3 (10) + spade-10 (4) + denari-10 (4) = 38pt -> MUST NOT count!
      p1: [c('coppe', 1), c('coppe', 6), c('coppe', 3), c('coppe', 7), c('coppe', 8), c('coppe', 9), c('coppe', 10), c('coppe', 5)],
      p2: [c('spade', 1), c('spade', 3), c('bastoni', 3), c('bastoni', 10), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 2)],
      p3: [c('denari', 9), c('denari', 1), c('denari', 3), c('bastoni', 6), c('bastoni', 5), c('bastoni', 4), c('bastoni', 1), c('spade', 8)],
      p4: [c('coppe', 2), c('spade', 9), c('spade', 10), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5), c('denari', 4)],
      p5: [c('coppe', 4), c('denari', 2), c('denari', 10), c('spade', 7), c('spade', 6), c('spade', 5), c('spade', 4), c('spade', 2)],
    },
    1204
  );
  const lupinNonTrumpEvents = lupinNonTrumpCur.awardEvents.filter((ev) => ev.kind === 'ruba_carico');
  assert.equal(lupinNonTrumpEvents.length, 1);
  assert.equal(lupinNonTrumpEvents[0].playerId, 'p1');
  assert.equal(lupinNonTrumpEvents[0].trickIndex, 0);
  assert.equal(lupinNonTrumpEvents[0].capturedPoints, 25);

  // 4) 007 (socio_fantasma) Option 2: passing a carico to caller before trick 7 disqualifies 007;
  //    playing a called carico on the 8th/last trick (trickIndex=7) does NOT disqualify 007.
  const playZeroZeroSevenHand = (
    hands: Record<string, CardInstance[]>,
    calledCardId: string
  ): BriscolaMatchState => {
    const base = createBriscolaMatch(
      makePlayers(5),
      { targetScore: 4, allowSelfCall: false },
      makeSeededRng(1203)
    );
    let st: BriscolaMatchState = {
      ...base,
      players: base.players.map((p) => ({ ...p, hand: [...hands[p.id]], tricksWon: 0, handPoints: 0 })),
    };
    st = callBriscolaCard(runSimpleAuction(st, 'p1', 70), 'p1', calledCardId);
    for (let t = 0; t < 8; t++) {
      const plan: Record<string, string> = {};
      for (const p of st.players) plan[p.id] = p.hand[0].id;
      st = advanceAfterBriscolaTrick(playControlledTrick(st, plan, false));
    }
    return st;
  };

  // 4a) Negative: p2 passes coppe-1 (carico) to caller p1 on trick 0 -> MUST NOT award 007
  const fail007Match = playZeroZeroSevenHand(
    {
      p1: [c('bastoni', 1), c('bastoni', 3), c('bastoni', 10), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 6), c('bastoni', 5)],
      p2: [c('coppe', 1), c('coppe', 9), c('coppe', 8), c('spade', 10), c('spade', 9), c('denari', 10), c('bastoni', 4), c('bastoni', 2)],
      p3: [c('coppe', 10), c('coppe', 3), c('coppe', 7), c('coppe', 6), c('coppe', 5), c('coppe', 4), c('coppe', 2), c('spade', 8)],
      p4: [c('spade', 1), c('spade', 3), c('spade', 7), c('spade', 6), c('spade', 5), c('spade', 4), c('spade', 2), c('denari', 9)],
      p5: [c('denari', 1), c('denari', 3), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5), c('denari', 4), c('denari', 2)],
    },
    'bastoni-2'
  );
  assert.equal(fail007Match.history[0].partnerPassedCaricoToCallerBeforeLastTrick, true);
  assert.ok(!computeBriscolaStandings(fail007Match).find((r) => r.playerId === 'p2')!.awards.some((a) => a.id === 'socio_fantasma'));

  // 4b) Positive: p1 calls bastoni-3 (carico held by p2 until trick 7), zero carichi passed in tricks 0..6 -> MUST award 007
  const ok007Match = playZeroZeroSevenHand(
    {
      p1: [c('bastoni', 10), c('bastoni', 9), c('bastoni', 8), c('bastoni', 7), c('bastoni', 6), c('bastoni', 5), c('bastoni', 4), c('bastoni', 1)],
      p2: [c('coppe', 10), c('coppe', 9), c('coppe', 8), c('spade', 10), c('spade', 9), c('denari', 10), c('bastoni', 2), c('bastoni', 3)],
      p3: [c('coppe', 1), c('coppe', 3), c('coppe', 7), c('coppe', 6), c('coppe', 5), c('coppe', 4), c('coppe', 2), c('spade', 8)],
      p4: [c('spade', 1), c('spade', 3), c('spade', 7), c('spade', 6), c('spade', 5), c('spade', 4), c('spade', 2), c('denari', 9)],
      p5: [c('denari', 1), c('denari', 3), c('denari', 8), c('denari', 7), c('denari', 6), c('denari', 5), c('denari', 4), c('denari', 2)],
    },
    'bastoni-3'
  );
  assert.equal(ok007Match.history[0].partnerPassedCaricoToCallerBeforeLastTrick, false);
  assert.ok(computeBriscolaStandings(ok007Match).find((r) => r.playerId === 'p2')!.awards.some((a) => a.id === 'socio_fantasma'));
});

test('simulateBriscolaBotsToEnd executes real engine to GAME_OVER across all targetScore values and preserves all invariants', () => {
  // Cannot simulate while human players remain
  const withHuman = createBriscolaMatch(makePlayers(5, false), DEFAULT_BRISCOLA_RULES, makeSeededRng(1));
  assert.equal(canSimulateBriscolaBotsToEnd(withHuman), false);
  assert.equal(simulateBriscolaBotsToEnd(withHuman), withHuman);

  // Simulate 20 full bot-only matches across target scores 3/4/5/6 and both allowSelfCall modes
  for (let i = 0; i < 20; i++) {
    const targetScore = BRISCOLA_TARGET_SCORE_OPTIONS[i % BRISCOLA_TARGET_SCORE_OPTIONS.length];
    const allowSelfCall = i % 2 === 1;
    const rng = makeSeededRng(4000 + i * 37);

    const initial = createBriscolaMatch(
      makePlayers(5, true),
      { targetScore, allowSelfCall, showLivePoints: false },
      rng,
      { randomizeSeating: true, randomizeDealer: true }
    );
    assert.equal(canSimulateBriscolaBotsToEnd(initial), true);

    const finished = simulateBriscolaBotsToEnd(initial, { rng, maxHands: 120 });
    assert.equal(finished.phase, 'GAME_OVER', `Match #${i} (target=${targetScore}) must terminate`);
    assert.ok(finished.history.length >= 1);
    assert.ok(finished.winnerIds.length >= 1);

    // Table sum of cumulative scores is ALWAYS 0
    const scoreSum = finished.players.reduce((acc, p) => acc + p.score, 0);
    assert.equal(scoreSum, 0);

    // Winners strictly equal all players tied at maxScore >= targetScore
    const maxScore = Math.max(...finished.players.map((p) => p.score));
    assert.ok(maxScore >= targetScore);
    const expectedWinners = finished.players
      .filter((p) => p.score === maxScore)
      .map((p) => p.id)
      .sort();
    assert.deepEqual([...finished.winnerIds].sort(), expectedWinners);

    // Every hand distributed exactly 120 card points and zero-sum score deltas
    for (const h of finished.history) {
      assert.equal(h.callerTeamPoints + h.defenderTeamPoints, BRISCOLA_TOTAL_HAND_POINTS);
      assert.equal(
        h.results.reduce((acc, r) => acc + r.cardPoints, 0),
        BRISCOLA_TOTAL_HAND_POINTS
      );
      assert.equal(
        h.results.reduce((acc, r) => acc + r.scoreDelta, 0),
        0
      );
      assert.ok(h.auctionBid >= BRISCOLA_MIN_BID && h.auctionBid <= BRISCOLA_MAX_BID);
      if (!allowSelfCall) {
        assert.equal(h.isSoloCall, false);
        assert.ok(h.partnerId !== null && h.partnerId !== h.callerId);
      }
    }

    // Cumulative player scores match exact sum of hand history deltas
    for (const p of finished.players) {
      const fromHistory = finished.history.reduce(
        (acc, h) => acc + (h.results.find((r) => r.playerId === p.id)?.scoreDelta ?? 0),
        0
      );
      assert.equal(p.score, fromHistory);
    }

    // D1 stats match history totals
    const stats = buildBriscolaMatchPlayerStats(finished);
    assert.equal(stats.length, 5);
    const totalAuctionsWon = stats.reduce((acc, s) => acc + s.briscola.auctionsWon, 0);
    assert.equal(totalAuctionsWon, finished.history.length);
  }
});

test('decision pause helpers allow active-turn premove during 5s pause and extend revealed TRICK_COMPLETE to 5s', () => {
  const base = createBriscolaMatch(makePlayers(5, false), DEFAULT_BRISCOLA_RULES, makeSeededRng(1501));
  const afterAuction = runSimpleAuction(base, 'p1', 70);
  const partner = afterAuction.players.find((p) => p.id !== 'p1')!;
  const playing = callBriscolaCard(afterAuction, 'p1', partner.hand[0].id);
  const activeCardId = playing.players[0].hand[0].id;

  // Without allowActiveTurn -> ignored on active turn
  const blocked = setBriscolaPremove(playing, 'p1', activeCardId);
  assert.equal(blocked.premoves.length, 0);

  // With allowActiveTurn -> allowed during 5s decision pause
  const allowed = setBriscolaPremove(playing, 'p1', activeCardId, { allowActiveTurn: true });
  assert.equal(allowed.premoves[0]?.playerId, 'p1');
  assert.equal(allowed.premoves[0]?.cardId, activeCardId);

  // resolveBriscolaPremoveConfirmationTransition queues premove instead of playing when pause is active
  const resolvedPaused = resolveBriscolaPremoveConfirmationTransition({
    current: playing,
    actorId: 'p1',
    cardId: activeCardId,
    expectedRound: playing.roundIndex,
    playDirectlyIfMyTurn: true,
    isDecisionPauseActive: true,
  });
  assert.equal(resolvedPaused?.mode, 'premoved');
  assert.equal(resolvedPaused?.nextState.tableTrick.length, 0);
  assert.equal(resolvedPaused?.nextState.premoves[0]?.cardId, activeCardId);

  // TRICK_COMPLETE with 5th-card reveal uses 3000ms pause (2350ms collect)
  const revealedTimings = getBriscolaTrickTimings(
    [{ playerId: 'p1', card: c('coppe', 2) }],
    false,
    true
  );
  assert.equal(revealedTimings.advanceDelayMs, 3000);
  assert.equal(revealedTimings.collectDelayMs, 2350);
});

test('computeBriscolaStandings and buildBriscolaMatchPlayerStats mark sole last and tied last only at GAME_OVER', () => {
  const base = createBriscolaMatch(makePlayers(5), { targetScore: 4 }, makeSeededRng(1601));

  // Before GAME_OVER: isLast is always false even if one player trails
  const midGame: BriscolaMatchState = {
    ...base,
    phase: 'ROUND_SUMMARY',
    players: base.players.map((p, i) => ({ ...p, score: i === 4 ? -3 : i === 0 ? 2 : 0 })),
  };
  for (const row of computeBriscolaStandings(midGame)) {
    assert.equal(row.isLast, false);
  }

  // Sole last at GAME_OVER
  const soleLast: BriscolaMatchState = {
    ...midGame,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: base.players.map((p, i) => ({ ...p, score: i === 0 ? 4 : i === 4 ? -4 : 0 })),
  };
  const soleStats = buildBriscolaMatchPlayerStats(soleLast);
  assert.equal(soleStats.find((s) => s.playerId === 'p5')?.briscola.isLast, true);
  assert.equal(soleStats.filter((s) => s.briscola.isLast).length, 1);

  // Tied last at GAME_OVER
  const tiedLast: BriscolaMatchState = {
    ...midGame,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: base.players.map((p, i) => ({ ...p, score: i === 0 ? 4 : i >= 3 ? -2 : 0 })),
  };
  const tiedStats = buildBriscolaMatchPlayerStats(tiedLast);
  assert.equal(tiedStats.find((s) => s.playerId === 'p4')?.briscola.isLast, true);
  assert.equal(tiedStats.find((s) => s.playerId === 'p5')?.briscola.isLast, true);
  assert.equal(tiedStats.find((s) => s.playerId === 'p1')?.briscola.isLast, false);
  assert.equal(tiedStats.filter((s) => s.briscola.isLast).length, 2);
});

test('BRISCOLA_MAX_REACTIONS_PER_TRICK and getBriscolaTrickReactionKey scope reactions per trick', () => {
  assert.equal(BRISCOLA_MAX_REACTIONS_PER_TRICK, 2);
  const base = createBriscolaMatch(makePlayers(5), { targetScore: 4 }, makeSeededRng(1707));
  assert.equal(getBriscolaTrickReactionKey(base), '0:auction');

  const callPhase: BriscolaMatchState = { ...base, phase: 'CALL_CARD', trickIndex: 0 };
  assert.equal(getBriscolaTrickReactionKey(callPhase), '0:auction');

  const trick0: BriscolaMatchState = { ...base, phase: 'PLAYING', trickIndex: 0 };
  assert.equal(getBriscolaTrickReactionKey(trick0), '0:t0');

  const trick0Done: BriscolaMatchState = { ...base, phase: 'TRICK_COMPLETE', trickIndex: 0 };
  assert.equal(getBriscolaTrickReactionKey(trick0Done), '0:t0');

  const trick1: BriscolaMatchState = { ...base, phase: 'PLAYING', trickIndex: 1 };
  assert.equal(getBriscolaTrickReactionKey(trick1), '0:t1');

  const summary: BriscolaMatchState = { ...base, phase: 'ROUND_SUMMARY', roundIndex: 2, trickIndex: 7 };
  assert.equal(getBriscolaTrickReactionKey(summary), '2:summary');
});
