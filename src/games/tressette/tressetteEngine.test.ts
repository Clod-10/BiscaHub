import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterTressetteTrick,
  buildTressetteHandDeck,
  buildTressetteMatchPlayerStats,
  clearTressettePremove,
  compareTressetteSameSuitRank,
  computeTressetteStandings,
  convertTressettePlayerToBot,
  createTressetteMatch,
  DEFAULT_TRESSETTE_RULES,
  detectTressetteHandArmadioKinds,
  getExecutableTressettePremove,
  getLegalCardsForTressettePlay,
  getNextTressettePlayerIndex,
  getTressetteCardThirds,
  getTressetteDeckPlan,
  getTressetteFinalStandingsAwardSuffix,
  getTressetteIntegerPoints,
  getTressetteLeggeIvanReviveScore,
  getTressetteRankPower,
  isAssoDiBastoni,
  isFirstTrickBastoniRestricted,
  isPerpetualLeggeIvanActiveForTressettePlayer,
  normalizeTressetteRules,
  playerHasTressetteSpecialRule,
  playTressetteCard,
  resolveTressetteTrickWinner,
  scoreTressetteHand,
  setTressettePremove,
  sortTressetteHand,
  startNextTressetteHand,
  TRESSETTE_AWARD_DEFINITIONS,
  TRESSETTE_HAND_TOTAL_POINTS,
  TRESSETTE_TOTAL_DECK_THIRDS,
  type TressetteMatchState,
} from './tressetteEngine';

function c(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makePlayers(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Pirata${idx + 1}`,
    isBot: idx > 0,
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

test('deck plan and dealing enforce exact 4-8 player counts, removed 4s, exposed random 5 for 7p, and 62 total thirds', () => {
  // Invalid counts throw
  assert.throws(() => getTressetteDeckPlan(3));
  assert.throws(() => getTressetteDeckPlan(9));
  assert.throws(() => createTressetteMatch(makePlayers(3)));
  assert.throws(() => createTressetteMatch(makePlayers(9)));

  const expectedCards: Record<number, number> = { 4: 10, 5: 8, 6: 6, 7: 5, 8: 5 };
  const expectedRemoved: Record<number, number> = { 4: 0, 5: 0, 6: 4, 7: 5, 8: 0 };

  for (const count of [4, 5, 6, 7, 8]) {
    const rng = makeSeededRng(1000 + count);
    const dealt = buildTressetteHandDeck(count, rng);
    assert.equal(dealt.cardsPerPlayer, expectedCards[count]);
    assert.equal(dealt.deck.length, count * expectedCards[count]);
    assert.equal(dealt.removedCards.length, expectedRemoved[count]);

    // Total thirds in dealt deck is ALWAYS 62 (only 0-point 4s and 5s are ever removed)
    const dealtThirds = dealt.deck.reduce((acc, card) => acc + getTressetteCardThirds(card), 0);
    assert.equal(dealtThirds, TRESSETTE_TOTAL_DECK_THIRDS);

    // Every dealt card is unique and disjoint from removedCards
    const dealtIds = new Set(dealt.deck.map((card) => card.id));
    assert.equal(dealtIds.size, dealt.deck.length);
    for (const rem of dealt.removedCards) {
      assert.equal(dealtIds.has(rem.id), false);
    }

    if (count === 6) {
      assert.equal(dealt.exposedRemovedCard, null);
      assert.equal(dealt.removedCards.every((card) => card.rank === 4), true);
    } else if (count === 7) {
      assert.ok(dealt.exposedRemovedCard, '7-player hand must expose one random removed 5');
      assert.equal(dealt.exposedRemovedCard.rank, 5);
      assert.equal(
        dealt.removedCards.some((card) => card.id === dealt.exposedRemovedCard!.id),
        true
      );
      assert.equal(dealt.removedCards.filter((card) => card.rank === 4).length, 4);
      assert.equal(dealt.removedCards.filter((card) => card.rank === 5).length, 1);
    } else {
      assert.equal(dealt.exposedRemovedCard, null);
    }
  }
});

test('card values (thirds), rank hierarchy 3 > 2 > A > Re > Cavallo > Fante > 7..4, and trick winner follow lead suit only', () => {
  assert.equal(isAssoDiBastoni(c('bastoni', 1)), true);
  assert.equal(isAssoDiBastoni(c('denari', 1)), false);

  assert.equal(getTressetteCardThirds(c('bastoni', 1)), 33);
  assert.equal(getTressetteCardThirds(c('denari', 1)), 3);
  assert.equal(getTressetteCardThirds(c('coppe', 1)), 3);
  assert.equal(getTressetteCardThirds(c('spade', 1)), 3);

  for (const rank of [3, 2, 10, 9, 8] as EngineRank[]) {
    assert.equal(getTressetteCardThirds(c('coppe', rank)), 1);
    assert.equal(getTressetteCardThirds(c('bastoni', rank)), 1);
  }
  for (const rank of [7, 6, 5, 4] as EngineRank[]) {
    assert.equal(getTressetteCardThirds(c('spade', rank)), 0);
  }

  // Exact full rank chain: 3 > 2 > A > 10 > 9 > 8 > 7 > 6 > 5 > 4
  const orderedDesc: EngineRank[] = [3, 2, 1, 10, 9, 8, 7, 6, 5, 4];
  for (let i = 0; i < orderedDesc.length - 1; i++) {
    assert.ok(getTressetteRankPower(orderedDesc[i]) > getTressetteRankPower(orderedDesc[i + 1]));
    assert.ok(compareTressetteSameSuitRank(orderedDesc[i], orderedDesc[i + 1]) > 0);
  }

  // No trump: off-suit 3 or Asso di Bastoni NEVER beats a 4 of the lead suit
  const winnerOffSuit = resolveTressetteTrickWinner([
    { playerId: 'p1', card: c('coppe', 4) },
    { playerId: 'p2', card: c('denari', 3) },
    { playerId: 'p3', card: c('bastoni', 1) },
    { playerId: 'p4', card: c('spade', 2) },
  ]);
  assert.equal(winnerOffSuit.playerId, 'p1');

  // Within lead suit: 3 beats 2 beats A beats Re
  const winnerSameSuit = resolveTressetteTrickWinner([
    { playerId: 'p1', card: c('spade', 10) },
    { playerId: 'p2', card: c('spade', 1) },
    { playerId: 'p3', card: c('spade', 3) },
    { playerId: 'p4', card: c('spade', 2) },
  ]);
  assert.equal(winnerSameSuit.playerId, 'p3');

  // Hand sort orders suits bastoni..denari and rank weakest-to-strongest (4 < ... < Re < A < 2 < 3)
  const sorted = sortTressetteHand([c('bastoni', 3), c('denari', 2), c('denari', 10), c('denari', 1), c('denari', 4)]);
  assert.deepEqual(
    sorted.map((card) => card.id),
    ['bastoni-3', 'denari-4', 'denari-10', 'denari-1', 'denari-2']
  );
});

test('first trick forbids Bastoni for leading, discarding, and answering unless player holds ONLY Bastoni; trick 2+ allows Bastoni freely', () => {
  // 1. Leading Trick 1 with mixed hand -> Bastoni blocked
  const leadMixed = [c('bastoni', 1), c('bastoni', 7), c('coppe', 4), c('denari', 3)];
  assert.deepEqual(
    getLegalCardsForTressettePlay({ hand: leadMixed, tableTrick: [], trickIndex: 0 }).map((x) => x.id),
    ['coppe-4', 'denari-3']
  );
  assert.equal(
    isFirstTrickBastoniRestricted({ hand: leadMixed, tableTrick: [], trickIndex: 0 }),
    true
  );

  // 2. Leading Trick 1 with ALL Bastoni -> forced to play Bastoni
  const allBastoni = [c('bastoni', 1), c('bastoni', 6), c('bastoni', 3)];
  assert.deepEqual(
    getLegalCardsForTressettePlay({ hand: allBastoni, tableTrick: [], trickIndex: 0 }).map((x) => x.id),
    ['bastoni-1', 'bastoni-6', 'bastoni-3']
  );
  assert.equal(
    isFirstTrickBastoniRestricted({ hand: allBastoni, tableTrick: [], trickIndex: 0 }),
    false
  );

  // 3. Following Trick 1 on Coppe when holding Coppe -> must follow Coppe
  const followCoppe = [c('coppe', 5), c('bastoni', 1), c('denari', 3)];
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: followCoppe,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 0,
    }).map((x) => x.id),
    ['coppe-5']
  );
  assert.equal(
    isFirstTrickBastoniRestricted({
      hand: followCoppe,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 0,
    }),
    false
  );

  // 4. Discarding Trick 1 (void in Coppe) with Denari + Bastoni -> cannot dump Asso di Bastoni!
  const voidCoppeMixed = [c('bastoni', 1), c('denari', 3), c('spade', 6)];
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: voidCoppeMixed,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 0,
    }).map((x) => x.id),
    ['denari-3', 'spade-6']
  );
  assert.equal(
    isFirstTrickBastoniRestricted({
      hand: voidCoppeMixed,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 0,
    }),
    true
  );

  // 5. Discarding Trick 1 (void in Coppe) with ONLY Bastoni -> forced to play Bastoni
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: allBastoni,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 0,
    }).map((x) => x.id),
    ['bastoni-1', 'bastoni-6', 'bastoni-3']
  );

  // 6. Answering Trick 1 when leader was forced to lead Bastoni -> players with non-Bastoni still cannot play Bastoni!
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: [c('bastoni', 7), c('coppe', 5), c('denari', 9)],
      tableTrick: [{ playerId: 'p1', card: c('bastoni', 4) }],
      trickIndex: 0,
    }).map((x) => x.id),
    ['coppe-5', 'denari-9']
  );

  // 7. Trick 2+ (`trickIndex >= 1`): Bastoni fully allowed in lead, follow, and discard
  assert.deepEqual(
    getLegalCardsForTressettePlay({ hand: leadMixed, tableTrick: [], trickIndex: 1 }).map((x) => x.id),
    ['bastoni-1', 'bastoni-7', 'coppe-4', 'denari-3']
  );
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: voidCoppeMixed,
      tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
      trickIndex: 1,
    }).map((x) => x.id),
    ['bastoni-1', 'denari-3', 'spade-6']
  );
  assert.deepEqual(
    getLegalCardsForTressettePlay({
      hand: [c('bastoni', 7), c('coppe', 5)],
      tableTrick: [{ playerId: 'p1', card: c('bastoni', 4) }],
      trickIndex: 1,
    }).map((x) => x.id),
    ['bastoni-7']
  );
});

test('scoring truncates leftover thirds, applies Sciacquone (21 - othersSum), and flips Cappotto (0 to maker, +21 to all others)', () => {
  // 1. Normal hand with truncated thirds across players:
  //    p1: 35 thirds (11 pt, 2/3 discarded)
  //    p2: 14 thirds (4 pt, 2/3 discarded)
  //    p3: 13 thirds (4 pt, 1/3 discarded)
  //    p4: 0 thirds (0 pt), WON LAST TRICK -> Sciacquone = 21 - (11+4+4) = 2!
  const normal = scoreTressetteHand({
    players: [
      { id: 'p1', name: 'A', score: 10, tricksWon: 4, handThirds: 35 },
      { id: 'p2', name: 'B', score: 5, tricksWon: 3, handThirds: 14 },
      { id: 'p3', name: 'C', score: 0, tricksWon: 2, handThirds: 13 },
      { id: 'p4', name: 'D', score: 12, tricksWon: 1, handThirds: 0 },
    ],
    lastTrickWinnerId: 'p4',
  });
  assert.equal(normal.cappottoPlayerId, null);
  assert.equal(normal.sciacquonePoints, 2);
  assert.deepEqual(
    normal.results.map((r) => ({ id: r.playerId, delta: r.pointsDelta, total: r.totalScoreAfter })),
    [
      { id: 'p1', delta: 11, total: 21 },
      { id: 'p2', delta: 4, total: 9 },
      { id: 'p3', delta: 4, total: 4 },
      { id: 'p4', delta: 2, total: 14 },
    ]
  );
  assert.equal(
    normal.results.reduce((acc, r) => acc + r.pointsDelta, 0),
    TRESSETTE_HAND_TOTAL_POINTS
  );

  // 2. Classic Cappotto: p2 takes all 62 thirds and last trick -> p2 gets 0, all others get +21
  const classicCappotto = scoreTressetteHand({
    players: [
      { id: 'p1', name: 'A', score: 10, tricksWon: 0, handThirds: 0 },
      { id: 'p2', name: 'B', score: 15, tricksWon: 10, handThirds: 62 },
      { id: 'p3', name: 'C', score: 8, tricksWon: 0, handThirds: 0 },
      { id: 'p4', name: 'D', score: 0, tricksWon: 0, handThirds: 0 },
    ],
    lastTrickWinnerId: 'p2',
  });
  assert.equal(classicCappotto.cappottoPlayerId, 'p2');
  assert.equal(classicCappotto.sciacquonePoints, 21);
  assert.deepEqual(
    classicCappotto.results.map((r) => ({
      id: r.playerId,
      delta: r.pointsDelta,
      maker: r.isCappottoMaker,
      suffered: r.sufferedCappotto,
    })),
    [
      { id: 'p1', delta: 21, maker: false, suffered: true },
      { id: 'p2', delta: 0, maker: true, suffered: false },
      { id: 'p3', delta: 21, maker: false, suffered: true },
      { id: 'p4', delta: 21, maker: false, suffered: true },
    ]
  );

  // 3. Subtle Sciacquone Cappotto: another player took 2 thirds (0 integer pts after truncation),
  //    so othersSum === 0 -> last trick winner hits 21 -> Cappotto triggers!
  const truncatedCappotto = scoreTressetteHand({
    players: [
      { id: 'p1', name: 'A', score: 0, tricksWon: 1, handThirds: 2 },
      { id: 'p2', name: 'B', score: 0, tricksWon: 1, handThirds: 2 },
      { id: 'p3', name: 'C', score: 0, tricksWon: 8, handThirds: 58 },
      { id: 'p4', name: 'D', score: 0, tricksWon: 0, handThirds: 0 },
    ],
    lastTrickWinnerId: 'p3',
  });
  assert.equal(truncatedCappotto.cappottoPlayerId, 'p3');
  assert.equal(truncatedCappotto.results.find((r) => r.playerId === 'p3')?.pointsDelta, 0);
  assert.equal(truncatedCappotto.results.find((r) => r.playerId === 'p1')?.pointsDelta, 21);

  // 4. Near-Cappotto: another player took 3 thirds (1 integer pt) -> NO Cappotto (20 vs 1)
  const nearCappotto = scoreTressetteHand({
    players: [
      { id: 'p1', name: 'A', score: 0, tricksWon: 1, handThirds: 3 },
      { id: 'p2', name: 'B', score: 0, tricksWon: 0, handThirds: 0 },
      { id: 'p3', name: 'C', score: 0, tricksWon: 9, handThirds: 59 },
      { id: 'p4', name: 'D', score: 0, tricksWon: 0, handThirds: 0 },
    ],
    lastTrickWinnerId: 'p3',
  });
  assert.equal(nearCappotto.cappottoPlayerId, null);
  assert.equal(nearCappotto.results.find((r) => r.playerId === 'p3')?.pointsDelta, 20);
  assert.equal(nearCappotto.results.find((r) => r.playerId === 'p1')?.pointsDelta, 1);

  assert.equal(getTressetteIntegerPoints(5), 1);
  assert.equal(getTressetteIntegerPoints(6), 2);
});

test('end-of-match forces overtime hand on tied worst score >= threshold and supports ex aequo winners once a unique loser emerges', () => {
  // Craft a 4-player final trick of a hand where p3 and p4 end tied at 32 (>= target 31)
  const base = createTressetteMatch(makePlayers(4), { targetScore: 31 }, makeSeededRng(7));
  const tiedTopState: TressetteMatchState = {
    ...base,
    trickIndex: 9,
    phase: 'TRICK_COMPLETE',
    players: [
      { id: 'p1', name: 'Pirata1', isBot: false, score: 10, hand: [], tricksWon: 2, handThirds: 3 }, // +1 -> 11
      { id: 'p2', name: 'Pirata2', isBot: true, score: 10, hand: [], tricksWon: 2, handThirds: 3 }, // +1 -> 11
      { id: 'p3', name: 'Pirata3', isBot: true, score: 21, hand: [], tricksWon: 3, handThirds: 33 }, // +11 -> 32
      { id: 'p4', name: 'Pirata4', isBot: true, score: 24, hand: [], tricksWon: 2, handThirds: 23 }, // wins last trick: 21-(1+1+11)=8 -> 32!
    ],
    tableTrick: [
      { playerId: 'p4', card: c('denari', 7) },
      { playerId: 'p3', card: c('denari', 6) },
      { playerId: 'p2', card: c('denari', 5) },
      { playerId: 'p1', card: c('denari', 4) },
    ],
    lastTrickWinnerId: 'p4',
  };

  const afterTiedHand = advanceAfterTressetteTrick(tiedTopState);
  // Both p3 and p4 are at 32 >= 31 -> match MUST continue with tiebreak overtime!
  assert.equal(afterTiedHand.phase, 'ROUND_SUMMARY');
  assert.equal(afterTiedHand.loserId, null);
  assert.deepEqual(afterTiedHand.winnerIds, []);
  assert.equal(afterTiedHand.history.length, 1);
  assert.equal(afterTiedHand.history[0].tiebreakOvertimeTriggered, true);
  assert.deepEqual(afterTiedHand.history[0].tiedWorstPlayerIds, ['p3', 'p4']);
  assert.deepEqual(
    afterTiedHand.players.map((p) => p.score),
    [11, 11, 32, 32]
  );

  // Next hand starts with counterclockwise rotated dealer (0 -> 3) and first leader right of dealer (3 -> 2)
  const overtimeHand = startNextTressetteHand(afterTiedHand, makeSeededRng(8));
  assert.equal(overtimeHand.roundIndex, 1);
  assert.equal(overtimeHand.dealerIndex, getNextTressettePlayerIndex(4, afterTiedHand.dealerIndex));
  assert.equal(overtimeHand.turnIndex, getNextTressettePlayerIndex(4, overtimeHand.dealerIndex));
  assert.equal(overtimeHand.phase, 'PLAYING');
  assert.equal(overtimeHand.players.every((p) => p.hand.length === 10), true);

  // Now finish overtime hand with unique worst loser p4 (score 52) while p1 & p2 tie for 1st at 11 (ex aequo!)
  const finishingOvertime: TressetteMatchState = {
    ...overtimeHand,
    trickIndex: 9,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...overtimeHand.players[0], score: 11, hand: [], tricksWon: 0, handThirds: 0 }, // +0 -> 11
      { ...overtimeHand.players[1], score: 11, hand: [], tricksWon: 0, handThirds: 0 }, // +0 -> 11
      { ...overtimeHand.players[2], score: 32, hand: [], tricksWon: 1, handThirds: 3 }, // +1 -> 33
      { ...overtimeHand.players[3], score: 32, hand: [], tricksWon: 8, handThirds: 59 }, // wins last trick: +20 -> 52!
    ],
    tableTrick: [
      { playerId: 'p4', card: c('coppe', 7) },
      { playerId: 'p3', card: c('coppe', 6) },
      { playerId: 'p2', card: c('coppe', 5) },
      { playerId: 'p1', card: c('coppe', 4) },
    ],
    lastTrickWinnerId: 'p4',
  };

  const gameOver = advanceAfterTressetteTrick(finishingOvertime);
  assert.equal(gameOver.phase, 'GAME_OVER');
  assert.equal(gameOver.loserId, 'p4');
  assert.deepEqual(gameOver.winnerIds, ['p1', 'p2']);

  const standings = computeTressetteStandings(gameOver);
  assert.deepEqual(
    standings.map((s) => ({ id: s.playerId, rank: s.rank, score: s.score, win: s.isWinner, last: s.isLast })),
    [
      { id: 'p1', rank: 1, score: 11, win: true, last: false },
      { id: 'p2', rank: 1, score: 11, win: true, last: false },
      { id: 'p3', rank: 3, score: 33, win: false, last: false },
      { id: 'p4', rank: 4, score: 52, win: false, last: true },
    ]
  );

  const stats = buildTressetteMatchPlayerStats(gameOver);
  const p4Stats = stats.find((s) => s.playerId === 'p4')!;
  const p1Stats = stats.find((s) => s.playerId === 'p1')!;
  assert.equal(p4Stats.rank, 4);
  assert.equal(p4Stats.isWinner, false);
  assert.equal(p4Stats.tressette.isLast, true);
  assert.equal(p4Stats.tressette.handsPlayed, 2);
  assert.equal(p4Stats.tressette.pointsTotal, 52);
  assert.equal(p1Stats.rank, 1);
  assert.equal(p1Stats.isWinner, true);
  assert.equal(p1Stats.tressette.isLast, false);
  assert.equal(p1Stats.tressette.pointsTotal, 11);
});

test('premove locks/clears cleanly, auto-rejects illegal premoves under follow-suit/Bastoni rules, and convertToBot strips premove', () => {
  const base = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, makeSeededRng(42));
  // Make p2 active leader, p1 waiting with Coppe + Bastoni
  const state: TressetteMatchState = {
    ...base,
    turnIndex: 1,
    leadPlayerIndex: 1,
    trickIndex: 0,
    tableTrick: [],
    players: [
      { ...base.players[0], id: 'p1', isBot: false, hand: [c('coppe', 5), c('bastoni', 1), c('denari', 7)] },
      { ...base.players[1], id: 'p2', isBot: true, hand: [c('coppe', 7), c('spade', 4)] },
      { ...base.players[2], id: 'p3', isBot: true, hand: [c('coppe', 6), c('spade', 5)] },
      { ...base.players[3], id: 'p4', isBot: true, hand: [c('coppe', 4), c('spade', 6)] },
    ],
  };

  // p1 premoves denari-7 while waiting
  let next = setTressettePremove(state, 'p1', 'denari-7');
  assert.equal(next.premoves.length, 1);

  // p2 leads coppe-7 -> now it is p1's turn (counterclockwise: 1 -> 0)
  next = playTressetteCard(next, 'p2', 'coppe-7');
  assert.equal(next.turnIndex, 0);
  // denari-7 is ILLEGAL because p1 holds coppe-5 -> getExecutableTressettePremove returns null!
  assert.equal(getExecutableTressettePremove(next, 'p1'), null);

  // Clear premove and test legal premove on next turn setup
  next = clearTressettePremove(next, 'p1');
  assert.equal(next.premoves.length, 0);

  const legalPremoveState: TressetteMatchState = {
    ...next,
    premoves: [{ playerId: 'p1', cardId: 'coppe-5' }],
  };
  assert.deepEqual(getExecutableTressettePremove(legalPremoveState, 'p1'), {
    playerId: 'p1',
    cardId: 'coppe-5',
  });

  // Playing an illegal card directly throws
  assert.throws(() => playTressetteCard(next, 'p1', 'bastoni-1'));

  // Converting p1 to bot clears premoves and marks seat as bot
  const converted = convertTressettePlayerToBot(legalPremoveState, 'p1');
  assert.equal(converted.players[0].isBot, true);
  assert.equal(converted.premoves.length, 0);
});

test('full simulated matches from 4 to 8 players reach GAME_OVER cleanly with strict invariants on every hand', () => {
  for (const playerCount of [4, 5, 6, 7, 8]) {
    const rng = makeSeededRng(5000 + playerCount * 31);
    let state = createTressetteMatch(
      makePlayers(playerCount),
      { targetScore: 31 },
      rng,
      { randomizeSeating: true, randomizeDealer: true }
    );

    let safetySteps = 0;
    while (state.phase !== 'GAME_OVER' && safetySteps < 2000) {
      safetySteps++;
      if (state.phase === 'PLAYING') {
        const active = state.players[state.turnIndex];
        const legal = getLegalCardsForTressettePlay({
          hand: active.hand,
          tableTrick: state.tableTrick,
          trickIndex: state.trickIndex,
        });
        assert.ok(legal.length > 0, 'Active player must always have at least one legal card');
        const chosen = legal[Math.floor(rng() * legal.length)];
        state = playTressetteCard(state, active.id, chosen.id);
      } else if (state.phase === 'TRICK_COMPLETE') {
        state = advanceAfterTressetteTrick(state);
      } else if (state.phase === 'ROUND_SUMMARY') {
        state = startNextTressetteHand(state, rng);
      }
    }

    assert.equal(state.phase, 'GAME_OVER', `Match with ${playerCount} players must terminate`);
    assert.ok(state.loserId, 'GAME_OVER must have a unique loser');
    assert.ok(state.winnerIds.length >= 1, 'GAME_OVER must have at least one winner');

    // Verify every hand distributed 21 points (normal) or 21*(N-1) points (Cappotto)
    for (const h of state.history) {
      const totalDelta = h.results.reduce((acc, r) => acc + r.pointsDelta, 0);
      if (h.cappottoPlayerId) {
        assert.equal(totalDelta, TRESSETTE_HAND_TOTAL_POINTS * (playerCount - 1));
      } else {
        assert.equal(totalDelta, TRESSETTE_HAND_TOTAL_POINTS);
      }
      if (playerCount === 7) {
        assert.ok(h.exposedRemovedCard && h.exposedRemovedCard.rank === 5);
      } else {
        assert.equal(h.exposedRemovedCard, null);
      }
    }

    // Unique loser strictly has max score >= targetScore
    const loser = state.players.find((p) => p.id === state.loserId)!;
    assert.ok(loser.score >= 31);
    for (const p of state.players) {
      if (p.id !== loser.id) {
        assert.ok(p.score < loser.score);
      }
    }

    // Cumulative player scores match exact sum of hand history deltas
    for (const p of state.players) {
      const sumFromHistory = state.history.reduce(
        (acc, h) => acc + (h.results.find((r) => r.playerId === p.id)?.pointsDelta ?? 0),
        0
      );
      assert.equal(p.score, sumFromHistory);
    }
  }
});

test('normalizeTressetteRules clamps invalid targetScore, timer, and botDifficulty to valid defaults', () => {
  assert.deepEqual(normalizeTressetteRules(), DEFAULT_TRESSETTE_RULES);
  assert.deepEqual(
    normalizeTressetteRules({
      targetScore: 99 as unknown as 71,
      turnTimerSeconds: 45,
      botDifficulty: 'invalid' as unknown as 'difficile',
      botPersonalities: true,
      leggeIvanEnabled: true,
    }),
    {
      targetScore: 71,
      turnTimerSeconds: 0,
      botDifficulty: 'intermedio',
      botPersonalities: true,
      leggeIvanEnabled: true,
    }
  );
  assert.deepEqual(
    normalizeTressetteRules({
      targetScore: 101,
      turnTimerSeconds: 20,
      botDifficulty: 'difficile',
    }),
    {
      targetScore: 101,
      turnTimerSeconds: 20,
      botDifficulty: 'difficile',
      botPersonalities: false,
      leggeIvanEnabled: false,
    }
  );
  assert.equal(normalizeTressetteRules({ botPersonalities: false }).botPersonalities, false);
});

test('dealTressetteHand preserves deal order so Pescata stays distinct from Per seme sort mode', () => {
  const match = createTressetteMatch(makePlayers(4), { targetScore: 71 }, () => 0.37);
  const dealtIds = match.players[0].hand.map((card) => card.id);
  const suitSortedIds = sortTressetteHand(match.players[0].hand, 'suit').map((card) => card.id);
  assert.notDeepEqual(dealtIds, suitSortedIds);
});

test('Tressette Legge Ivan revives first threshold-breaching player(s) to 25/45/65/95 once per match', () => {
  assert.equal(getTressetteLeggeIvanReviveScore(31), 25);
  assert.equal(getTressetteLeggeIvanReviveScore(51), 45);
  assert.equal(getTressetteLeggeIvanReviveScore(71), 65);
  assert.equal(getTressetteLeggeIvanReviveScore(101), 95);

  const base = createTressetteMatch(
    makePlayers(4),
    { targetScore: 31, leggeIvanEnabled: true },
    () => 0.21
  );

  // Set up final 1-card trick where p0 starts at 28 pts and takes +11 -> 39 (>= 31) -> Legge Ivan brings p0 to 25!
  const nearThreshold: TressetteMatchState = {
    ...base,
    trickIndex: 9,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: [
      { ...base.players[0], score: 28, tricksWon: 0, handThirds: 0, hand: [c('bastoni', 3)] },
      { ...base.players[1], score: 5, tricksWon: 0, handThirds: 6, hand: [c('bastoni', 1)] },
      { ...base.players[2], score: 4, tricksWon: 0, handThirds: 6, hand: [c('denari', 4)] },
      { ...base.players[3], score: 10, tricksWon: 0, handThirds: 12, hand: [c('coppe', 5)] },
    ],
  };

  let afterPlays = playTressetteCard(nearThreshold, 'p1', 'bastoni-3');
  afterPlays = playTressetteCard(afterPlays, 'p4', 'coppe-5');
  afterPlays = playTressetteCard(afterPlays, 'p3', 'denari-4');
  afterPlays = playTressetteCard(afterPlays, 'p2', 'bastoni-1');
  const afterHand = advanceAfterTressetteTrick(afterPlays);

  assert.equal(afterHand.phase, 'ROUND_SUMMARY');
  assert.equal(afterHand.leggeIvanUsed, true);
  assert.equal(afterHand.players[0].score, 25);
  assert.equal(afterHand.history[0].leggeIvanTriggered, true);
  assert.equal(afterHand.history[0].leggeIvanReviveScore, 25);
  assert.equal(afterHand.history[0].results[0].revivedByLeggeIvan, true);
  assert.equal(afterHand.history[0].results[0].totalScoreAfter, 25);

  // Second time reaching >= 31 in the same match: Legge Ivan is already consumed -> GAME_OVER
  const nextHandSetup: TressetteMatchState = {
    ...afterHand,
    roundIndex: 1,
    trickIndex: 9,
    phase: 'PLAYING',
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: [
      { ...afterHand.players[0], score: 25, tricksWon: 0, handThirds: 0, hand: [c('bastoni', 3)] },
      { ...afterHand.players[1], score: 5, tricksWon: 0, handThirds: 6, hand: [c('bastoni', 1)] },
      { ...afterHand.players[2], score: 4, tricksWon: 0, handThirds: 6, hand: [c('denari', 4)] },
      { ...afterHand.players[3], score: 10, tricksWon: 0, handThirds: 12, hand: [c('coppe', 5)] },
    ],
  };

  let p2 = playTressetteCard(nextHandSetup, 'p1', 'bastoni-3');
  p2 = playTressetteCard(p2, 'p4', 'coppe-5');
  p2 = playTressetteCard(p2, 'p3', 'denari-4');
  p2 = playTressetteCard(p2, 'p2', 'bastoni-1');
  const ended = advanceAfterTressetteTrick(p2);

  assert.equal(ended.phase, 'GAME_OVER');
  assert.equal(ended.loserId, 'p1');

  // Simultaneous multi-player threshold breach (e.g. via Cappotto): all breaching players revive together
  const base71 = createTressetteMatch(
    makePlayers(4),
    { targetScore: 71, leggeIvanEnabled: true },
    () => 0.15
  );
  const multiBreach: TressetteMatchState = {
    ...base71,
    trickIndex: 9,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: [
      { ...base71.players[0], score: 40, tricksWon: 5, handThirds: 63, hand: [c('denari', 3)] },
      { ...base71.players[1], score: 55, tricksWon: 0, handThirds: 0, hand: [c('denari', 4)] },
      { ...base71.players[2], score: 52, tricksWon: 0, handThirds: 0, hand: [c('coppe', 4)] },
      { ...base71.players[3], score: 12, tricksWon: 0, handThirds: 0, hand: [c('spade', 4)] },
    ],
  };
  let mp = playTressetteCard(multiBreach, 'p1', 'denari-3');
  mp = playTressetteCard(mp, 'p4', 'spade-4');
  mp = playTressetteCard(mp, 'p3', 'coppe-4');
  mp = playTressetteCard(mp, 'p2', 'denari-4');
  const revivedBoth = advanceAfterTressetteTrick(mp);

  assert.equal(revivedBoth.phase, 'ROUND_SUMMARY');
  assert.equal(revivedBoth.leggeIvanUsed, true);
  assert.equal(revivedBoth.players[0].score, 40);
  assert.equal(revivedBoth.players[1].score, 65);
  assert.equal(revivedBoth.players[2].score, 65);
  assert.equal(revivedBoth.players[3].score, 33);
  assert.equal(revivedBoth.history[0].results[1].revivedByLeggeIvan, true);
  assert.equal(revivedBoth.history[0].results[2].revivedByLeggeIvan, true);
  assert.equal(revivedBoth.history[0].results[3].revivedByLeggeIvan, undefined);
});

test('detectTressetteHandArmadioKinds distinguishes Armadio vs upward and downward concatenated ARMADIO', () => {
  assert.deepEqual(
    detectTressetteHandArmadioKinds([c('denari', 8), c('denari', 9), c('denari', 10)]),
    ['armadio']
  );
  // Downward concatenation via 7
  assert.deepEqual(
    detectTressetteHandArmadioKinds([c('coppe', 7), c('coppe', 8), c('coppe', 9), c('coppe', 10)]),
    ['armadio_a_parete']
  );
  // Upward concatenation via Asso (and further Asso-Due-Tre)
  assert.deepEqual(
    detectTressetteHandArmadioKinds([c('spade', 8), c('spade', 9), c('spade', 10), c('spade', 1)]),
    ['armadio_a_parete']
  );
  assert.deepEqual(
    detectTressetteHandArmadioKinds([
      c('spade', 8),
      c('spade', 9),
      c('spade', 10),
      c('spade', 1),
      c('spade', 2),
      c('spade', 3),
    ]),
    ['armadio_a_parete']
  );
  // Gap at 7 or Asso remains plain Armadio (non-contiguous)
  assert.deepEqual(
    detectTressetteHandArmadioKinds([c('bastoni', 6), c('bastoni', 8), c('bastoni', 9), c('bastoni', 10)]),
    ['armadio']
  );
  assert.deepEqual(
    detectTressetteHandArmadioKinds([c('denari', 2), c('denari', 8), c('denari', 9), c('denari', 10)]),
    ['armadio']
  );
});

test('all 12 Tressette official badges calculate accurately across tricks, hands, and standings', () => {
  assert.equal(TRESSETTE_AWARD_DEFINITIONS.length, 12);
  assert.equal(new Set(TRESSETTE_AWARD_DEFINITIONS.map((d) => d.id)).size, 12);

  // 1. Trick-level: Bastonato (win Asso di Bastoni with 4..7, NOT with 8/9/10/1/2/3) & Serpiente (off-suit dump)
  const base = createTressetteMatch(makePlayers(4), { targetScore: 31 }, () => 0.11);
  const bastonatoTrickState: TressetteMatchState = {
    ...base,
    trickIndex: 1,
    leadPlayerIndex: 0,
    turnIndex: 0,
    awardEvents: [],
    players: [
      { ...base.players[0], hand: [c('coppe', 7), c('denari', 4)] }, // p1 leads Coppe 7 (rank < Fante!)
      { ...base.players[1], hand: [c('spade', 6), c('spade', 5)] },
      { ...base.players[2], hand: [c('denari', 5), c('denari', 6)] },
      { ...base.players[3], hand: [c('bastoni', 1), c('spade', 4)] }, // void in Coppe -> dumps Asso di Bastoni!
    ],
  };

  // Counter-clockwise from index 0: 0 -> 3 -> 2 -> 1
  let s1 = playTressetteCard(bastonatoTrickState, 'p1', 'coppe-7');
  s1 = playTressetteCard(s1, 'p4', 'bastoni-1');
  s1 = playTressetteCard(s1, 'p3', 'denari-5');
  s1 = playTressetteCard(s1, 'p2', 'spade-6');
  assert.equal(s1.phase, 'TRICK_COMPLETE');
  assert.equal(s1.lastTrickWinnerId, 'p1');
  assert.ok(s1.awardEvents?.some((e) => e.kind === 'bastonato' && e.playerId === 'p1'));
  assert.ok(s1.awardEvents?.some((e) => e.kind === 'serpiente' && e.playerId === 'p4'));
  assert.ok(s1.awardEvents?.some((e) => e.kind === 'asso_bastoni_taken' && e.playerId === 'p1'));

  // Winning Asso di Bastoni ON Bastoni lead with Re (10) -> NO bastonato and NO serpiente, YES asso_bastoni_taken
  const nonBastonatoState: TressetteMatchState = {
    ...base,
    trickIndex: 1,
    leadPlayerIndex: 0,
    turnIndex: 0,
    awardEvents: [],
    players: [
      { ...base.players[0], hand: [c('bastoni', 3), c('denari', 4)] },
      { ...base.players[1], hand: [c('bastoni', 10), c('spade', 5)] },
      { ...base.players[2], hand: [c('bastoni', 5), c('denari', 6)] },
      { ...base.players[3], hand: [c('bastoni', 1), c('coppe', 4)] },
    ],
  };
  let s2 = playTressetteCard(nonBastonatoState, 'p1', 'bastoni-3');
  s2 = playTressetteCard(s2, 'p4', 'bastoni-1');
  s2 = playTressetteCard(s2, 'p3', 'bastoni-5');
  s2 = playTressetteCard(s2, 'p2', 'bastoni-10');
  assert.equal(s2.awardEvents?.some((e) => e.kind === 'bastonato'), false);
  assert.equal(s2.awardEvents?.some((e) => e.kind === 'serpiente'), false);
  assert.equal(s2.awardEvents?.some((e) => e.kind === 'asso_bastoni_taken' && e.playerId === 'p1'), true);

  // 2. End-of-match: Re dei Pirati, Divinità (< 2 pt/hand strictly), Miracolato, Ivano, Sarto (NO xN even on 2 Cappotti!),
  // Re dei Boschi (ties shared), Spazzino (>= 3 extra), Intoccabile (0 pt non-Cappotto), Armadio & ARMADIO.
  const fullBadgeMatch: TressetteMatchState = {
    ...base,
    phase: 'GAME_OVER',
    roundIndex: 1,
    winnerIds: ['p1'],
    loserId: 'p4',
    awardEvents: [
      { kind: 'armadio', playerId: 'p1', roundNumber: 1 },
      { kind: 'armadio', playerId: 'p1', roundNumber: 2 },
      { kind: 'armadio_a_parete', playerId: 'p2', roundNumber: 2 },
      { kind: 'bastonato', playerId: 'p2', roundNumber: 1, trickIndex: 2 },
      { kind: 'bastonato', playerId: 'p2', roundNumber: 2, trickIndex: 3 },
      { kind: 'serpiente', playerId: 'p3', roundNumber: 1, trickIndex: 2 },
      { kind: 'serpiente', playerId: 'p3', roundNumber: 2, trickIndex: 3 },
      { kind: 'asso_bastoni_taken', playerId: 'p2', roundNumber: 1, trickIndex: 2 },
      { kind: 'asso_bastoni_taken', playerId: 'p3', roundNumber: 2, trickIndex: 3 },
    ],
    players: [
      { ...base.players[0], score: 3, isBot: false }, // 2 hands -> 1.5 pt/hand (< 2) -> Divinità + Re dei Pirati
      { ...base.players[1], score: 25, isBot: true },
      { ...base.players[2], score: 21, isBot: true },
      { ...base.players[3], score: 42, isBot: true }, // Ivano (revived & loserId) + 2 Cappotti -> Sarto WITHOUT xN!
    ],
    history: [
      {
        handNumber: 1,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p4',
        sciacquonePoints: 21,
        cappottoPlayerId: 'p4',
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'p1', name: 'Pirata 1', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p2', name: 'Bot 2', tricksWon: 2, cardThirds: 9, rawCardPoints: 3, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
          { playerId: 'p3', name: 'Bot 3', tricksWon: 2, cardThirds: 9, rawCardPoints: 3, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
          { playerId: 'p4', name: 'Bot 4', tricksWon: 6, cardThirds: 62, rawCardPoints: 20, wonLastTrick: true, pointsDelta: 0, totalScoreAfter: 35, isCappottoMaker: true, sufferedCappotto: false, revivedByLeggeIvan: true },
        ],
      },
      {
        handNumber: 2,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p2',
        sciacquonePoints: 5,
        cappottoPlayerId: null,
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'p1', name: 'Pirata 1', tricksWon: 1, cardThirds: 2, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 3, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p2', name: 'Bot 2', tricksWon: 3, cardThirds: 3, rawCardPoints: 1, wonLastTrick: true, pointsDelta: 5, totalScoreAfter: 25, isCappottoMaker: false, sufferedCappotto: false }, // 5 - 1 = 4 extra -> Spazzino!
          { playerId: 'p3', name: 'Bot 3', tricksWon: 1, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: false }, // 0 pt no Cappotto -> Intoccabile!
          { playerId: 'p4', name: 'Bot 4', tricksWon: 5, cardThirds: 62, rawCardPoints: 20, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 42, isCappottoMaker: true, sufferedCappotto: false }, // 2nd Cappotto -> still Sarto without xN!
        ],
      },
    ],
  };

  const standings = computeTressetteStandings(fullBadgeMatch);
  const rowP1 = standings.find((r) => r.playerId === 'p1')!;
  const rowP2 = standings.find((r) => r.playerId === 'p2')!;
  const rowP3 = standings.find((r) => r.playerId === 'p3')!;
  const rowP4 = standings.find((r) => r.playerId === 'p4')!;

  assert.deepEqual(
    rowP1.awards.map((a) => a.id),
    ['re_dei_pirati', 'divinita', 'armadio', 'intoccabile']
  );
  assert.equal(getTressetteFinalStandingsAwardSuffix(rowP1.awards.find((a) => a.id === 'armadio')!), 'x2');
  assert.equal(getTressetteFinalStandingsAwardSuffix(rowP1.awards.find((a) => a.id === 'intoccabile')!), 'x2');

  assert.ok(rowP2.awards.some((a) => a.id === 'armadio_a_parete'));
  assert.ok(rowP2.awards.some((a) => a.id === 'bastonato'));
  assert.ok(rowP2.awards.some((a) => a.id === 're_dei_boschi'));
  assert.ok(rowP2.awards.some((a) => a.id === 'spazzino'));
  assert.equal(getTressetteFinalStandingsAwardSuffix(rowP2.awards.find((a) => a.id === 'bastonato')!), 'x2');

  assert.ok(rowP3.awards.some((a) => a.id === 're_dei_boschi'), 'Re dei Boschi shares ties');
  assert.ok(rowP3.awards.some((a) => a.id === 'serpiente'));
  assert.equal(getTressetteFinalStandingsAwardSuffix(rowP3.awards.find((a) => a.id === 'serpiente')!), 'x2');
  assert.equal(
    rowP3.awards.some((a) => a.id === 'intoccabile'),
    false,
    'Intoccabile is awarded only to the leader (p1 has 2 vs p3 has 1)'
  );

  const sartoAward = rowP4.awards.find((a) => a.id === 'sarto')!;
  assert.ok(sartoAward);
  assert.equal(getTressetteFinalStandingsAwardSuffix(sartoAward), null, 'Sarto must NEVER have xN suffix');
  assert.ok(rowP4.awards.some((a) => a.id === 'ivano'));

  // Miracolato check: winner who revived by Legge Ivan gets Miracolato instead of Re dei Pirati
  const miracolatoState: TressetteMatchState = {
    ...fullBadgeMatch,
    winnerIds: ['p4'],
    loserId: 'p2',
    players: fullBadgeMatch.players.map((p) => (p.id === 'p4' ? { ...p, score: 25 } : p)),
  };
  const mirRow = computeTressetteStandings(miracolatoState).find((r) => r.playerId === 'p4')!;
  assert.ok(mirRow.awards.some((a) => a.id === 'miracolato'));
  assert.ok(!mirRow.awards.some((a) => a.id === 're_dei_pirati'));

  // Stats builder populates badges counts
  const statsRows = buildTressetteMatchPlayerStats(fullBadgeMatch);
  const statsP1 = statsRows.find((r) => r.playerId === 'p1')!;
  assert.equal(statsP1.badges.re_dei_pirati, 1);
  assert.equal(statsP1.badges.divinita, 1);
  assert.equal(statsP1.badges.armadio, 2);
  assert.equal(statsP1.badges.intoccabile, 2);
});

test('playTressetteCard formats trick winner message as "Prende <name>!" with optional point suffix', () => {
  const base = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, makeSeededRng(7), {
    randomizeSeating: false,
    randomizeDealer: false,
  });

  // Low-point trick (0..1 integer pts) -> "Prende <name>!"
  let lowTrickState: TressetteMatchState = {
    ...base,
    trickIndex: 1,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: base.players.map((p, idx) => ({
      ...p,
      hand: [
        idx === 0
          ? c('denari', 7)
          : idx === 1
            ? c('denari', 5)
            : idx === 2
              ? c('denari', 4)
              : c('denari', 6),
      ],
    })),
  };
  for (let i = 0; i < 4; i++) {
    const active = lowTrickState.players[lowTrickState.turnIndex];
    lowTrickState = playTressetteCard(lowTrickState, active.id, active.hand[0].id);
  }
  assert.equal(lowTrickState.phase, 'TRICK_COMPLETE');
  assert.equal(lowTrickState.lastTrickMessage, 'Prende Pirata1!');

  // Multi-point trick (>= 2 integer pts, no Asso di Bastoni) -> "Prende <name>! (+X pt)"
  let pointsTrickState: TressetteMatchState = {
    ...base,
    trickIndex: 1,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: base.players.map((p, idx) => ({
      ...p,
      hand: [
        idx === 0
          ? c('coppe', 1) // 3 thirds
          : idx === 1
            ? c('coppe', 3) // 1 third (winner)
            : idx === 2
              ? c('spade', 1) // 3 thirds
              : c('coppe', 4),
      ],
    })),
  };
  for (let i = 0; i < 4; i++) {
    const active = pointsTrickState.players[pointsTrickState.turnIndex];
    pointsTrickState = playTressetteCard(pointsTrickState, active.id, active.hand[0].id);
  }
  assert.equal(pointsTrickState.phase, 'TRICK_COMPLETE');
  assert.equal(pointsTrickState.lastTrickMessage, 'Prende Pirata2! (+2 pt)');
});

test('TRESSETTE_AWARD_DEFINITIONS has updated Sarto, Intoccabile, and ARMADIO copy and Sarto triggers when opponents stay <= 2/3 pt', () => {
  const sartoDef = TRESSETTE_AWARD_DEFINITIONS.find((d) => d.id === 'sarto');
  const intoccabileDef = TRESSETTE_AWARD_DEFINITIONS.find((d) => d.id === 'intoccabile');
  const armadioDef = TRESSETTE_AWARD_DEFINITIONS.find((d) => d.id === 'armadio_a_parete');

  assert.equal(
    sartoDef?.description,
    'Realizza un Cappotto (nessun altro giocatore supera i ⅔ di punto nella mano).'
  );
  assert.equal(
    intoccabileDef?.description,
    'Chiude un’intera mano a 0 punti (no Cappotto).'
  );
  assert.equal(
    armadioDef?.description,
    'Tutte e tre le figure concatenate con almeno il 7 o l’Asso dello stesso seme in una mano.'
  );

  // Cappotto where maker has only 56 thirds (18 + 2/3 raw card pts) and wins last trick,
  // while all 3 other players stay at 2/3 pt (<= 2 thirds each) -> Cappotto & Sarto!
  const hand = scoreTressetteHand({
    players: [
      { id: 'p1', name: 'Pirata1', score: 0, tricksWon: 1, handThirds: 2 },
      { id: 'p2', name: 'Pirata2', score: 0, tricksWon: 1, handThirds: 2 },
      { id: 'p3', name: 'Pirata3', score: 0, tricksWon: 1, handThirds: 2 },
      { id: 'p4', name: 'Pirata4', score: 0, tricksWon: 7, handThirds: 56 },
    ],
    lastTrickWinnerId: 'p4',
  });
  assert.equal(hand.cappottoPlayerId, 'p4');
  assert.equal(hand.results.find((r) => r.playerId === 'p4')?.isCappottoMaker, true);

  const base = createTressetteMatch(makePlayers(4), { targetScore: 31 }, makeSeededRng(11), {
    randomizeSeating: false,
    randomizeDealer: false,
  });
  const match: TressetteMatchState = {
    ...base,
    phase: 'GAME_OVER',
    winnerIds: ['p4'],
    loserId: 'p1',
    players: [
      { ...base.players[0], score: 31 },
      { ...base.players[1], score: 21 },
      { ...base.players[2], score: 21 },
      { ...base.players[3], score: 0 },
    ],
    history: [
      {
        handNumber: 1,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p4',
        sciacquonePoints: hand.sciacquonePoints,
        cappottoPlayerId: hand.cappottoPlayerId,
        tiebreakOvertimeTriggered: false,
        results: hand.results,
      },
    ],
  };
  const standings = computeTressetteStandings(match);
  const p4Awards = standings.find((r) => r.playerId === 'p4')?.awards ?? [];
  assert.ok(p4Awards.some((a) => a.id === 'sarto'));
});

test('Legge Ivan ∞+ on Tressette revives solo Ivan to 25 on target 31 repeatedly until another player triggers it', () => {
  const players = [
    { id: 'ivan', name: 'Ivan', isBot: false },
    { id: 'mario', name: 'Mario', isBot: false },
    { id: 'bot1', name: 'Barbossa', isBot: true },
    { id: 'bot2', name: 'Jack', isBot: true },
  ];

  // Disabled when leggeIvanEnabled is false
  const disabledMatch = createTressetteMatch(
    players,
    { targetScore: 31, leggeIvanEnabled: false },
    () => 0.1,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'], bot1: ['legge_ivan_perpetua'] } }
  );
  assert.equal(playerHasTressetteSpecialRule(disabledMatch, 'bot1', 'legge_ivan_perpetua'), false);
  assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(disabledMatch, 'ivan'), false);

  // Enabled when leggeIvanEnabled is true
  let state = createTressetteMatch(
    players,
    { targetScore: 31, leggeIvanEnabled: true },
    () => 0.1,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );
  assert.equal(playerHasTressetteSpecialRule(state, 'ivan', 'legge_ivan_perpetua'), true);
  assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(state, 'ivan'), true);
  assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(state, 'mario'), false);

  // 3 consecutive solo breaches by Ivan -> always returns to 25 without consuming Legge Ivan
  for (let h = 0; h < 3; h++) {
    const endOfHand: TressetteMatchState = {
      ...state,
      trickIndex: 9,
      leadPlayerIndex: 0,
      turnIndex: 0,
      tableTrick: [],
      players: [
        { ...state.players[0], score: 25, tricksWon: 5, handThirds: 36, hand: [c('denari', 3)] },
        { ...state.players[1], score: 10, tricksWon: 0, handThirds: 6, hand: [c('denari', 4)] },
        { ...state.players[2], score: 8, tricksWon: 0, handThirds: 6, hand: [c('coppe', 4)] },
        { ...state.players[3], score: 6, tricksWon: 0, handThirds: 14, hand: [c('spade', 4)] },
      ],
    };
    let step = playTressetteCard(endOfHand, 'ivan', 'denari-3');
    step = playTressetteCard(step, 'bot2', 'spade-4');
    step = playTressetteCard(step, 'bot1', 'coppe-4');
    step = playTressetteCard(step, 'mario', 'denari-4');
    const afterHand = advanceAfterTressetteTrick(step);

    assert.equal(afterHand.phase, 'ROUND_SUMMARY');
    assert.equal(afterHand.leggeIvanUsed, false);
    const latest = afterHand.history[afterHand.history.length - 1];
    assert.equal(latest.leggeIvanTriggered, true);
    assert.equal(latest.leggeIvanPerpetualTriggered, true);
    assert.equal(latest.leggeIvanReviveScore, 25);
    assert.equal(afterHand.players[0].score, 25);
    assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(afterHand, 'ivan'), true);

    state = startNextTressetteHand(afterHand, () => 0.1);
  }

  // Another player breaches 31 alone -> Legge Ivan is consumed for everyone!
  const marioBreach: TressetteMatchState = {
    ...state,
    trickIndex: 9,
    leadPlayerIndex: 1,
    turnIndex: 1,
    tableTrick: [],
    players: [
      { ...state.players[0], score: 25, tricksWon: 0, handThirds: 6, hand: [c('denari', 4)] },
      { ...state.players[1], score: 28, tricksWon: 5, handThirds: 36, hand: [c('denari', 3)] },
      { ...state.players[2], score: 8, tricksWon: 0, handThirds: 6, hand: [c('coppe', 4)] },
      { ...state.players[3], score: 6, tricksWon: 0, handThirds: 14, hand: [c('spade', 4)] },
    ],
  };
  let mp = playTressetteCard(marioBreach, 'mario', 'denari-3');
  mp = playTressetteCard(mp, 'ivan', 'denari-4');
  mp = playTressetteCard(mp, 'bot2', 'spade-4');
  mp = playTressetteCard(mp, 'bot1', 'coppe-4');
  const afterMario = advanceAfterTressetteTrick(mp);
  assert.equal(afterMario.leggeIvanUsed, true);
  assert.equal(afterMario.history[afterMario.history.length - 1].leggeIvanPerpetualTriggered, undefined);
  assert.equal(afterMario.players[1].score, 25);
  assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(afterMario, 'ivan'), false);

  // Now Ivan breaches 31 alone -> match ends (GAME_OVER) and Ivan gets 'ivano' badge
  const nextHand = startNextTressetteHand(afterMario, () => 0.1);
  const ivanFinal: TressetteMatchState = {
    ...nextHand,
    trickIndex: 9,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: [
      { ...nextHand.players[0], score: 25, tricksWon: 5, handThirds: 36, hand: [c('denari', 3)] },
      { ...nextHand.players[1], score: 25, tricksWon: 0, handThirds: 6, hand: [c('denari', 4)] },
      { ...nextHand.players[2], score: 8, tricksWon: 0, handThirds: 6, hand: [c('coppe', 4)] },
      { ...nextHand.players[3], score: 6, tricksWon: 0, handThirds: 14, hand: [c('spade', 4)] },
    ],
  };
  let fp = playTressetteCard(ivanFinal, 'ivan', 'denari-3');
  fp = playTressetteCard(fp, 'bot2', 'spade-4');
  fp = playTressetteCard(fp, 'bot1', 'coppe-4');
  fp = playTressetteCard(fp, 'mario', 'denari-4');
  const finished = advanceAfterTressetteTrick(fp);
  assert.equal(finished.phase, 'GAME_OVER');
  assert.equal(finished.loserId, 'ivan');
  const ivanAwards = computeTressetteStandings(finished).find((r) => r.playerId === 'ivan')?.awards ?? [];
  assert.ok(ivanAwards.some((a) => a.id === 'ivano'));

  // Simultaneous breach consumes Legge Ivan ∞+ immediately
  const simMatch = createTressetteMatch(
    players,
    { targetScore: 31, leggeIvanEnabled: true },
    () => 0.2,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );
  const simEnd: TressetteMatchState = {
    ...simMatch,
    trickIndex: 9,
    leadPlayerIndex: 0,
    turnIndex: 0,
    tableTrick: [],
    players: [
      { ...simMatch.players[0], score: 29, tricksWon: 3, handThirds: 30, hand: [c('denari', 3)] },
      { ...simMatch.players[1], score: 29, tricksWon: 2, handThirds: 18, hand: [c('denari', 4)] },
      { ...simMatch.players[2], score: 10, tricksWon: 0, handThirds: 6, hand: [c('coppe', 4)] },
      { ...simMatch.players[3], score: 10, tricksWon: 0, handThirds: 8, hand: [c('spade', 4)] },
    ],
  };
  let sp = playTressetteCard(simEnd, 'ivan', 'denari-3');
  sp = playTressetteCard(sp, 'bot2', 'spade-4');
  sp = playTressetteCard(sp, 'bot1', 'coppe-4');
  sp = playTressetteCard(sp, 'mario', 'denari-4');
  const afterSim = advanceAfterTressetteTrick(sp);
  assert.equal(afterSim.leggeIvanUsed, true);
  assert.equal(afterSim.history[0].leggeIvanTriggered, true);
  assert.equal(afterSim.history[0].leggeIvanPerpetualTriggered, undefined);
  assert.equal(afterSim.players[0].score, 25);
  assert.equal(afterSim.players[1].score, 25);

  // Bot takeover strips perpetual special rule
  const converted = convertTressettePlayerToBot(simMatch, 'ivan');
  assert.equal(converted.specialRulesByPlayer, undefined);
  assert.equal(isPerpetualLeggeIvanActiveForTressettePlayer(converted, 'ivan'), false);
});

test('Tressette counter badges are awarded only to the match leader(s), sharing ties and mirroring stats', () => {
  const base = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, makeSeededRng(19), {
    randomizeSeating: false,
    randomizeDealer: false,
  });

  const finished: TressetteMatchState = {
    ...base,
    phase: 'GAME_OVER',
    roundIndex: 2,
    winnerIds: ['p1'],
    loserId: 'p4',
    awardEvents: [
      // armadio: p1 (2) > p2 (1) -> only p1
      { kind: 'armadio', playerId: 'p1', roundNumber: 1 },
      { kind: 'armadio', playerId: 'p1', roundNumber: 2 },
      { kind: 'armadio', playerId: 'p2', roundNumber: 1 },
      // armadio_a_parete: p2 (1) == p3 (1) -> tie, both get it
      { kind: 'armadio_a_parete', playerId: 'p2', roundNumber: 2 },
      { kind: 'armadio_a_parete', playerId: 'p3', roundNumber: 3 },
      // bastonato: p3 (2) > p4 (1) -> only p3
      { kind: 'bastonato', playerId: 'p3', roundNumber: 1, trickIndex: 2 },
      { kind: 'bastonato', playerId: 'p3', roundNumber: 2, trickIndex: 3 },
      { kind: 'bastonato', playerId: 'p4', roundNumber: 3, trickIndex: 2 },
      // serpiente: p1 (2) == p4 (2) -> tie, both get it
      { kind: 'serpiente', playerId: 'p1', roundNumber: 1, trickIndex: 2 },
      { kind: 'serpiente', playerId: 'p1', roundNumber: 3, trickIndex: 2 },
      { kind: 'serpiente', playerId: 'p4', roundNumber: 2, trickIndex: 3 },
      { kind: 'serpiente', playerId: 'p4', roundNumber: 3, trickIndex: 4 },
    ],
    players: [
      { ...base.players[0], score: 10 },
      { ...base.players[1], score: 18 },
      { ...base.players[2], score: 24 },
      { ...base.players[3], score: 72 },
    ],
    history: [
      {
        handNumber: 1,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p4',
        sciacquonePoints: 6, // 6 - 2 = 4 extra -> p4 spazzino #1
        cappottoPlayerId: null,
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'p1', name: 'Pirata 1', tricksWon: 1, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: false, sufferedCappotto: false }, // p1 intoccabile #1
          { playerId: 'p2', name: 'Bot 2', tricksWon: 2, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: false, sufferedCappotto: false }, // p2 intoccabile #1
          { playerId: 'p3', name: 'Bot 3', tricksWon: 3, cardThirds: 45, rawCardPoints: 15, wonLastTrick: false, pointsDelta: 15, totalScoreAfter: 15, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p4', name: 'Bot 4', tricksWon: 4, cardThirds: 8, rawCardPoints: 2, wonLastTrick: true, pointsDelta: 6, totalScoreAfter: 6, isCappottoMaker: false, sufferedCappotto: false },
        ],
      },
      {
        handNumber: 2,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p4',
        sciacquonePoints: 5, // 5 - 1 = 4 extra -> p4 spazzino #2
        cappottoPlayerId: null,
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'p1', name: 'Pirata 1', tricksWon: 1, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: false, sufferedCappotto: false }, // p1 intoccabile #2
          { playerId: 'p2', name: 'Bot 2', tricksWon: 3, cardThirds: 24, rawCardPoints: 8, wonLastTrick: false, pointsDelta: 8, totalScoreAfter: 8, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p3', name: 'Bot 3', tricksWon: 2, cardThirds: 24, rawCardPoints: 8, wonLastTrick: false, pointsDelta: 8, totalScoreAfter: 23, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p4', name: 'Bot 4', tricksWon: 4, cardThirds: 3, rawCardPoints: 1, wonLastTrick: true, pointsDelta: 5, totalScoreAfter: 11, isCappottoMaker: false, sufferedCappotto: false },
        ],
      },
      {
        handNumber: 3,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'p2',
        sciacquonePoints: 5, // 5 - 1 = 4 extra -> p2 spazzino #1 (lower than p4's 2!)
        cappottoPlayerId: null,
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'p1', name: 'Pirata 1', tricksWon: 2, cardThirds: 30, rawCardPoints: 10, wonLastTrick: false, pointsDelta: 10, totalScoreAfter: 10, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p2', name: 'Bot 2', tricksWon: 2, cardThirds: 3, rawCardPoints: 1, wonLastTrick: true, pointsDelta: 5, totalScoreAfter: 13, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p3', name: 'Bot 3', tricksWon: 2, cardThirds: 3, rawCardPoints: 1, wonLastTrick: false, pointsDelta: 1, totalScoreAfter: 24, isCappottoMaker: false, sufferedCappotto: false },
          { playerId: 'p4', name: 'Bot 4', tricksWon: 4, cardThirds: 15, rawCardPoints: 5, wonLastTrick: false, pointsDelta: 5, totalScoreAfter: 16, isCappottoMaker: false, sufferedCappotto: false },
        ],
      },
    ],
  };

  const standings = computeTressetteStandings(finished);
  const byId = new Map(standings.map((r) => [r.playerId, r]));
  const idsOf = (pid: string) => new Set(byId.get(pid)!.awards.map((a) => a.id));

  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'armadio')?.count, 2);
  assert.equal(idsOf('p2').has('armadio'), false);

  assert.equal(byId.get('p2')!.awards.find((a) => a.id === 'armadio_a_parete')?.count, 1);
  assert.equal(byId.get('p3')!.awards.find((a) => a.id === 'armadio_a_parete')?.count, 1);

  assert.equal(byId.get('p3')!.awards.find((a) => a.id === 'bastonato')?.count, 2);
  assert.equal(idsOf('p4').has('bastonato'), false);

  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'serpiente')?.count, 2);
  assert.equal(byId.get('p4')!.awards.find((a) => a.id === 'serpiente')?.count, 2);

  assert.equal(byId.get('p4')!.awards.find((a) => a.id === 'spazzino')?.count, 2);
  assert.equal(idsOf('p2').has('spazzino'), false);

  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'intoccabile')?.count, 2);
  assert.equal(idsOf('p2').has('intoccabile'), false);

  const statsById = new Map(buildTressetteMatchPlayerStats(finished).map((r) => [r.playerId, r.badges]));
  assert.equal(statsById.get('p1')?.armadio, 2);
  assert.equal(statsById.get('p2')?.armadio, undefined);
  assert.equal(statsById.get('p4')?.spazzino, 2);
  assert.equal(statsById.get('p2')?.spazzino, undefined);
  assert.equal(statsById.get('p1')?.intoccabile, 2);
  assert.equal(statsById.get('p2')?.intoccabile, undefined);
});


