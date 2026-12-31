import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  submitDeclaration,
  type BiscaMatchState,
} from './bisca/biscaEngine';
import { chooseBiscaMaestroDeclaration, chooseBiscaMaestroPlay } from './bisca/biscaMaestroAi';
import {
  callBriscolaCard,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  passBriscolaAuction,
  playBriscolaCard,
  submitBriscolaBid,
  type BriscolaMatchState,
} from './briscola/briscolaEngine';
import { chooseBriscolaMaestroPlay } from './briscola/briscolaMaestroAi';
import {
  areBiscaCardsEquivalent,
  areBriscolaCardsEquivalent,
  areTressetteCardsEquivalent,
} from './cardEquivalence';
import { createDeterministicAnalysisRng } from './maestroAnalysis';
import {
  captureBiscaTransitionDecisions,
  captureBriscolaTransitionPlay,
  captureTressetteTransitionDecisions,
  compactBiscaStateForReview,
  compactBriscolaStateForReview,
  compactTressetteStateForReview,
  MOVE_CLASSIFICATION_ORDER,
  type RecordedMatchForReview,
} from './matchReview';
import { evaluateMatchReviewAsync } from './matchReviewEvaluator';
import {
  createTressetteMatch,
  DEFAULT_TRESSETTE_RULES,
  getLegalCardsForTressettePlay,
  playTressetteCard,
  type TressetteMatchState,
} from './tressette/tressetteEngine';
import { chooseTressetteMaestroPlay } from './tressette/tressetteMaestroAi';
import {
  cacheMatchReviewReport,
  deleteSavedMatchReview,
  getSavedMatchReviewById,
  loadSavedMatchReviews,
  MAX_SAVED_MATCH_REVIEWS,
  saveCompletedMatchReview,
  type StorageLike,
} from '../services/matchReviewStorage';

function makePlayers(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: i === 0 ? 'u1' : `b${i}`,
    name: i === 0 ? 'Clod' : `Bot${i}`,
    isBot: i > 0,
  }));
}

function makeMemoryStorage(quotaBytes?: number): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (quotaBytes !== undefined && value.length > quotaBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

test('compact sanitizers strip heavy fields, mask opponents, and mask self in blind Bisca bidding', () => {
  const rng = createDeterministicAnalysisRng(101);
  const bisca = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 4 }, rng);
  const compactBisca = compactBiscaStateForReview(bisca, 'u1');
  assert.equal(compactBisca.history.length, 0);
  assert.equal(compactBisca.awardEvents?.length ?? 0, 0);
  assert.equal(compactBisca.premoves?.length ?? 0, 0);
  for (const p of compactBisca.players) {
    if (p.id === 'u1') {
      assert.ok(!p.hand[0].id.startsWith('h-'));
    } else {
      assert.ok(p.hand.every((c) => c.id.startsWith('h-')));
    }
  }

  // Blind 1-card Bisca bidding: self masked, opponents visible
  const blindBisca: BiscaMatchState = {
    ...bisca,
    roundSequence: [1],
    roundIndex: 0,
    phase: 'BIDDING',
    players: bisca.players.map((p) => ({ ...p, hand: [p.hand[0]] })),
  };
  const compactBlind = compactBiscaStateForReview(blindBisca, 'u1');
  const selfBlind = compactBlind.players.find((p) => p.id === 'u1')!;
  assert.ok(selfBlind.hand[0].id.startsWith('h-self-'));
  for (const p of compactBlind.players) {
    if (p.id !== 'u1') {
      assert.ok(!p.hand[0].id.startsWith('h-'));
    }
  }

  // Tressette sanitizer masks opponents
  const tress = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, rng);
  const compactTress = compactTressetteStateForReview(tress, 'u1');
  assert.equal(compactTress.history.length, 0);
  for (const p of compactTress.players) {
    if (p.id === 'u1') assert.ok(!p.hand[0].id.startsWith('h-'));
    else assert.ok(p.hand.every((c) => c.id.startsWith('h-')));
  }

  // Briscola sanitizer masks secret partnerId & solo flag for defenders before reveal
  let bris = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, rng);
  const openerId = bris.players[bris.turnIndex].id;
  bris = submitBriscolaBid(bris, openerId, 120);
  const partnerPlayer = bris.players.find((p) => p.id !== openerId && p.id !== 'u1')!;
  bris = callBriscolaCard(bris, openerId, partnerPlayer.hand[0].id);
  const defenderId = bris.players.find((p) => p.id !== openerId && p.id !== partnerPlayer.id)!.id;
  const compactDef = compactBriscolaStateForReview(bris, defenderId);
  assert.equal(compactDef.partnerId, null);
  assert.equal(compactDef.isSoloCall, false);
});

test('transition capture records Bisca bid & play, Tressette play, and Briscola play while skipping forced plays', () => {
  const rng = createDeterministicAnalysisRng(202);
  let bisca = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 3 }, rng);
  // Advance bidding until u1's turn
  while (bisca.players[bisca.turnIndex].id !== 'u1') {
    const pid = bisca.players[bisca.turnIndex].id;
    bisca = submitDeclaration(bisca, pid, 0);
  }
  const beforeBid = bisca;
  const afterBid = submitDeclaration(bisca, 'u1', 1);
  const bidDecs = captureBiscaTransitionDecisions(beforeBid, afterBid, 'u1');
  assert.equal(bidDecs.length, 1);
  assert.equal(bidDecs[0].kind, 'bisca_bid');

  // Finish bidding
  let bPlay = afterBid;
  while (bPlay.phase === 'BIDDING') {
    const pid = bPlay.players[bPlay.turnIndex].id;
    bPlay = submitDeclaration(bPlay, pid, 0);
  }
  while (bPlay.players[bPlay.turnIndex].id !== 'u1') {
    const p = bPlay.players[bPlay.turnIndex];
    bPlay = playCard(bPlay, p.id, p.hand[0].id);
  }
  const beforePlay = bPlay;
  const u1Card = beforePlay.players.find((p) => p.id === 'u1')!.hand[0];
  const afterPlay = playCard(beforePlay, 'u1', u1Card.id);
  const playDecs = captureBiscaTransitionDecisions(beforePlay, afterPlay, 'u1');
  assert.equal(playDecs.length, 1);
  assert.equal(playDecs[0].kind, 'bisca_play');

  // Tressette play capture
  let tress = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, rng);
  while (tress.players[tress.turnIndex].id !== 'u1') {
    const p = tress.players[tress.turnIndex];
    const legal = getLegalCardsForTressettePlay({
      hand: p.hand,
      tableTrick: tress.tableTrick,
      trickIndex: tress.trickIndex,
    });
    tress = playTressetteCard(tress, p.id, legal[0].id);
  }
  const tHuman = tress.players.find((p) => p.id === 'u1')!;
  const tLegal = getLegalCardsForTressettePlay({
    hand: tHuman.hand,
    tableTrick: tress.tableTrick,
    trickIndex: tress.trickIndex,
  });
  if (tLegal.length > 1) {
    const tAfter = playTressetteCard(tress, 'u1', tLegal[0].id);
    const tCap = captureTressetteTransitionDecisions(tress, tAfter, 'u1');
    assert.equal(tCap.length, 1);
    assert.equal(tCap[0].kind, 'tressette_play');
  }

  // Briscola play capture
  let bris = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, rng);
  const op = bris.players[bris.turnIndex].id;
  bris = submitBriscolaBid(bris, op, 65);
  while (bris.phase === 'AUCTION') {
    bris = passBriscolaAuction(bris, bris.players[bris.turnIndex].id);
  }
  const callTarget = bris.players.find((p) => p.id !== op)!.hand[0];
  bris = callBriscolaCard(bris, op, callTarget.id);
  while (bris.players[bris.turnIndex].id !== 'u1') {
    const p = bris.players[bris.turnIndex];
    bris = playBriscolaCard(bris, p.id, p.hand[0].id);
  }
  const brAfter = playBriscolaCard(
    bris,
    'u1',
    bris.players.find((p) => p.id === 'u1')!.hand[0].id
  );
  const brCap = captureBriscolaTransitionPlay(bris, brAfter, 'u1');
  assert.ok(brCap && brCap.kind === 'briscola_play');
});

test('evaluateMatchReviewAsync works deterministically across Bisca, Tressette, Briscola and supports cancellation', async () => {
  // 1) Bisca best move & progress
  const rngB = createDeterministicAnalysisRng(303);
  let bisca = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 3 }, rngB);
  while (bisca.players[bisca.turnIndex].id !== 'u1') {
    bisca = submitDeclaration(bisca, bisca.players[bisca.turnIndex].id, 0);
  }
  const bCompactBid = compactBiscaStateForReview(bisca, 'u1');
  const bestBid = chooseBiscaMaestroDeclaration(
    bCompactBid,
    'u1',
    createDeterministicAnalysisRng(3030)
  );
  bisca = submitDeclaration(bisca, 'u1', bestBid);
  while (bisca.phase === 'BIDDING') {
    bisca = submitDeclaration(bisca, bisca.players[bisca.turnIndex].id, 0);
  }
  while (bisca.players[bisca.turnIndex].id !== 'u1') {
    const p = bisca.players[bisca.turnIndex];
    bisca = playCard(bisca, p.id, p.hand[0].id);
  }
  const bCompactPlay = compactBiscaStateForReview(bisca, 'u1');
  const bestBPlay = chooseBiscaMaestroPlay(
    bCompactPlay,
    'u1',
    undefined,
    createDeterministicAnalysisRng(3031)
  );
  const bPlayCard = bCompactPlay.players
    .find((p) => p.id === 'u1')!
    .hand.find((c) => c.id === bestBPlay.cardId)!;

  const biscaRecord: RecordedMatchForReview = {
    version: 1,
    meta: {
      id: 'bisca-test-1',
      gameType: 'bisca',
      isOnline: false,
      playedAt: 1000,
      humanId: 'u1',
      humanName: 'Clod',
      playerCount: 4,
      playerNames: ['Clod', 'Bot1', 'Bot2', 'Bot3'],
      humanRank: 1,
      humanWon: true,
      humanResultLabel: 'Vittoria · 3 vite',
      totalHands: 1,
      totalDecisions: 2,
      handOutcomes: [{ handNumber: 1, summaryLabel: 'Perfetto' }],
    },
    decisions: [
      {
        kind: 'bisca_bid',
        handNumber: 1,
        roundIndex: 0,
        stateBefore: bCompactBid,
        chosenBid: bestBid,
        cardsInRound: 3,
      },
      {
        kind: 'bisca_play',
        handNumber: 1,
        roundIndex: 0,
        trickNumber: 1,
        stateBefore: bCompactPlay,
        chosenCard: bPlayCard,
        ...(bestBPlay.aceChoice ? { chosenAceChoice: bestBPlay.aceChoice } : {}),
      },
    ],
  };

  let progressCalls = 0;
  const rep1 = await evaluateMatchReviewAsync(biscaRecord, {
    onProgress: () => {
      progressCalls += 1;
    },
  });
  const rep2 = await evaluateMatchReviewAsync(biscaRecord);
  assert.ok(rep1 && rep2);
  assert.equal(progressCalls, 2);
  assert.equal(rep1.accuracyPct, rep2.accuracyPct);
  assert.equal(rep1.estimatedRating, rep2.estimatedRating);
  assert.ok(rep1.estimatedRating >= 800 && rep1.estimatedRating <= 2400);
  assert.ok(rep1.accuracyPct >= 0 && rep1.accuracyPct <= 100);
  for (const m of rep1.moves) {
    assert.ok(m.evalBefore >= -100 && m.evalBefore <= 100);
    assert.ok(m.evalAfter >= -100 && m.evalAfter <= 100);
  }

  // Cancellation stops immediately
  const cancelled = await evaluateMatchReviewAsync(biscaRecord, {
    isCancelled: () => true,
  });
  assert.equal(cancelled, null);

  // 2) Tressette evaluation
  const rngT = createDeterministicAnalysisRng(404);
  let tress = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, rngT);
  while (tress.players[tress.turnIndex].id !== 'u1') {
    const p = tress.players[tress.turnIndex];
    const legal = getLegalCardsForTressettePlay({
      hand: p.hand,
      tableTrick: tress.tableTrick,
      trickIndex: tress.trickIndex,
    });
    tress = playTressetteCard(tress, p.id, legal[0].id);
  }
  const tCompact = compactTressetteStateForReview(tress, 'u1');
  const tBest = chooseTressetteMaestroPlay(tCompact, 'u1', createDeterministicAnalysisRng(405));
  const tRep = await evaluateMatchReviewAsync({
    version: 1,
    meta: { ...biscaRecord.meta, id: 'tress-test-1', gameType: 'tressette_perdere', totalDecisions: 1 },
    decisions: [
      {
        kind: 'tressette_play',
        handNumber: 1,
        roundIndex: 0,
        trickNumber: 1,
        stateBefore: tCompact,
        chosenCard: tBest,
      },
    ],
  });
  assert.ok(tRep && tRep.moves.length === 1);
  assert.ok(tRep.accuracyPct >= 0 && tRep.accuracyPct <= 100);

  // 3) Briscola evaluation
  const rngBr = createDeterministicAnalysisRng(505);
  let bris = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, rngBr);
  const op = bris.players[bris.turnIndex].id;
  bris = submitBriscolaBid(bris, op, 65);
  while (bris.phase === 'AUCTION') {
    bris = passBriscolaAuction(bris, bris.players[bris.turnIndex].id);
  }
  const partnerCard = bris.players.find((p) => p.id !== op)!.hand[0];
  bris = callBriscolaCard(bris, op, partnerCard.id);
  while (bris.players[bris.turnIndex].id !== 'u1') {
    const p = bris.players[bris.turnIndex];
    bris = playBriscolaCard(bris, p.id, p.hand[0].id);
  }
  const brCompact = compactBriscolaStateForReview(bris, 'u1');
  const brBest = chooseBriscolaMaestroPlay(brCompact, 'u1', createDeterministicAnalysisRng(506));
  const brRep = await evaluateMatchReviewAsync({
    version: 1,
    meta: { ...biscaRecord.meta, id: 'bris-test-1', gameType: 'briscola_chiamata', playerCount: 5, totalDecisions: 1 },
    decisions: [
      {
        kind: 'briscola_play',
        handNumber: 1,
        roundIndex: 0,
        trickNumber: 1,
        stateBefore: brCompact,
        chosenCard: brBest,
      },
    ],
  });
  assert.ok(brRep && brRep.moves.length === 1);
  assert.ok(brRep.estimatedRating >= 800 && brRep.estimatedRating <= 2400);
});

test('matchReviewStorage caps at 10 entries, caches report while dropping rawMatch, deletes cleanly, and survives QuotaExceededError', () => {
  const storage = makeMemoryStorage();
  const makeRec = (idx: number): RecordedMatchForReview => ({
    version: 1,
    meta: {
      id: `m-${idx}`,
      gameType: 'bisca',
      isOnline: idx % 2 === 0,
      playedAt: 1000 + idx,
      humanId: 'u1',
      humanName: 'Clod',
      playerCount: 4,
      playerNames: ['Clod', 'B1', 'B2', 'B3'],
      humanRank: 1,
      humanWon: true,
      humanResultLabel: 'Vittoria · 3 vite',
      totalHands: 1,
      totalDecisions: 1,
      handOutcomes: [],
    },
    decisions: [
      {
        kind: 'bisca_bid',
        handNumber: 1,
        roundIndex: 0,
        stateBefore: {} as BiscaMatchState,
        chosenBid: 1,
        cardsInRound: 3,
      },
    ],
  });

  for (let i = 1; i <= 12; i++) {
    saveCompletedMatchReview(makeRec(i), storage);
  }
  const all = loadSavedMatchReviews(storage);
  assert.equal(all.length, MAX_SAVED_MATCH_REVIEWS);
  assert.equal(MAX_SAVED_MATCH_REVIEWS, 10);
  assert.deepEqual(
    all.map((e) => e.id),
    ['m-12', 'm-11', 'm-10', 'm-9', 'm-8', 'm-7', 'm-6', 'm-5', 'm-4', 'm-3']
  );

  // Caching report frees rawMatch
  cacheMatchReviewReport(
    'm-12',
    {
      version: 1,
      analyzedAt: 2000,
      accuracyPct: 92,
      estimatedRating: 2260,
      tierLabel: 'Livello Maestro',
      accentTone: 'emerald',
      counts: { best: 1, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
      hands: [],
      moves: [],
    },
    storage
  );
  const cached = getSavedMatchReviewById('m-12', storage);
  assert.ok(cached?.report);
  assert.equal(cached?.rawMatch, undefined);

  // Delete single entry
  const afterDelete = deleteSavedMatchReview('m-11', storage);
  assert.equal(afterDelete.some((e) => e.id === 'm-11'), false);

  // Tiny quota gracefully drops oldest entries without throwing
  const tight = makeMemoryStorage(1200);
  saveCompletedMatchReview(makeRec(20), tight);
  saveCompletedMatchReview(makeRec(21), tight);
  assert.ok(loadSavedMatchReviews(tight).length <= 2);
});

test('cardEquivalence recognizes adjacent cards, gap-bridged cards via played/removed/owned, and blocks live table cards & special cards', () => {
  const rng = createDeterministicAnalysisRng(707);

  // 1) BISCA
  const bBase = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 4 }, rng);
  const c6 = { id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const };
  const c7 = { id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const };
  const c5 = { id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const };
  const bState: BiscaMatchState = {
    ...bBase,
    phase: 'PLAYING',
    tableTrick: [],
    playedInRound: [],
    players: bBase.players.map((p, i) =>
      i === 0 ? { ...p, hand: [c5, c7, { id: 'spade-1', suit: 'spade', rank: 1 }] } : p
    ),
  };
  assert.equal(areBiscaCardsEquivalent(bState, 'u1', c6, c7), true);
  assert.equal(areBiscaCardsEquivalent(bState, 'u1', c5, c7), false); // 6 still unseen
  assert.equal(
    areBiscaCardsEquivalent({ ...bState, playedInRound: [c6] }, 'u1', c5, c7),
    true
  ); // 6 played in previous trick
  assert.equal(
    areBiscaCardsEquivalent(
      { ...bState, playedInRound: [c6], tableTrick: [{ playerId: 'b1', card: c6 }] },
      'u1',
      c5,
      c7
    ),
    false
  ); // 6 sitting on live trick!
  assert.equal(
    areBiscaCardsEquivalent(
      bState,
      'u1',
      { id: 'bastoni-10', suit: 'bastoni', rank: 10 },
      { id: 'spade-1', suit: 'spade', rank: 1 }
    ),
    true
  ); // Adjacent cross-suit in Bisca hierarchy
  assert.equal(
    areBiscaCardsEquivalent(
      bState,
      'u1',
      { id: 'denari-1', suit: 'denari', rank: 1 },
      { id: 'denari-10', suit: 'denari', rank: 10 },
      'max',
      undefined
    ),
    false
  ); // Asso di Denari never equivalent

  // 2) TRESSETTE
  const tBase = createTressetteMatch(makePlayers(4), DEFAULT_TRESSETTE_RULES, rng);
  const c4 = { id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const };
  const c8 = { id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const };
  const tState: TressetteMatchState = {
    ...tBase,
    phase: 'PLAYING',
    trickIndex: 1,
    tableTrick: [],
    playedInRound: [],
    removedCards: [],
    players: tBase.players.map((p, i) => (i === 0 ? { ...p, hand: [c4, c6, c7] } : p)),
  };
  assert.equal(areTressetteCardsEquivalent(tState, 'u1', c6, c7), true);
  assert.equal(areTressetteCardsEquivalent(tState, 'u1', c7, c8), false); // 0pt vs 1/3pt
  assert.equal(areTressetteCardsEquivalent(tState, 'u1', c5, c7), true); // 6 in hand bridges 5 and 7!
  assert.equal(
    areTressetteCardsEquivalent(
      { ...tState, players: tState.players.map((p, i) => (i === 0 ? { ...p, hand: [c5, c7] } : p)) },
      'u1',
      c5,
      c7
    ),
    false
  ); // 6 truly unseen
  assert.equal(
    areTressetteCardsEquivalent(
      {
        ...tState,
        players: tState.players.map((p, i) => (i === 0 ? { ...p, hand: [c5, c7] } : p)),
        playedInRound: [c6],
      },
      'u1',
      c5,
      c7
    ),
    true
  ); // 6 already played
  assert.equal(
    areTressetteCardsEquivalent(
      {
        ...tState,
        players: tState.players.map((p, i) => (i === 0 ? { ...p, hand: [c4, c6] } : p)),
        removedCards: [c5],
      },
      'u1',
      c4,
      c6
    ),
    true
  ); // 5 removed in 7p
  assert.equal(
    areTressetteCardsEquivalent(
      {
        ...tState,
        players: tState.players.map((p, i) => (i === 0 ? { ...p, hand: [c5, c7] } : p)),
        playedInRound: [c6],
        tableTrick: [{ playerId: 'b1', card: c6 }],
      },
      'u1',
      c5,
      c7
    ),
    false
  ); // 6 live on lead suit trick
  assert.equal(
    areTressetteCardsEquivalent(
      {
        ...tState,
        players: tState.players.map((p, i) => (i === 0 ? { ...p, hand: [c5, c7] } : p)),
        playedInRound: [{ id: 'denari-4', suit: 'denari', rank: 4 }, c6],
        tableTrick: [
          { playerId: 'b1', card: { id: 'denari-4', suit: 'denari', rank: 4 } },
          { playerId: 'b2', card: c6 },
        ],
      },
      'u1',
      c5,
      c7
    ),
    true
  ); // 6 discarded off-suit -> gone!
  assert.equal(
    areTressetteCardsEquivalent(
      tState,
      'u1',
      { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
      { id: 'bastoni-2', suit: 'bastoni', rank: 2 }
    ),
    false
  ); // Asso di Bastoni special penalty

  // 3) BRISCOLA A 5
  const brBase = createBriscolaMatch(makePlayers(5), DEFAULT_BRISCOLA_RULES, rng);
  const brState: BriscolaMatchState = {
    ...brBase,
    phase: 'PLAYING',
    briscolaSuit: 'denari',
    calledCard: { id: 'denari-6', suit: 'denari', rank: 6 },
    partnerRevealed: false,
    tableTrick: [],
    playedInRound: [],
    players: brBase.players.map((p, i) => (i === 0 ? { ...p, hand: [c4, c5, c6, c7] } : p)),
  };
  assert.equal(areBriscolaCardsEquivalent(brState, 'u1', c6, c7), true);
  assert.equal(areBriscolaCardsEquivalent(brState, 'u1', c4, c7), true); // 5 & 6 owned
  assert.equal(areBriscolaCardsEquivalent(brState, 'u1', c7, c8), false); // 0pt vs 2pt
  assert.equal(
    areBriscolaCardsEquivalent(
      brState,
      'u1',
      { id: 'denari-6', suit: 'denari', rank: 6 },
      { id: 'denari-7', suit: 'denari', rank: 7 }
    ),
    false
  ); // unrevealed calledCard!
  assert.equal(
    areBriscolaCardsEquivalent(
      { ...brState, partnerRevealed: true },
      'u1',
      { id: 'denari-6', suit: 'denari', rank: 6 },
      { id: 'denari-7', suit: 'denari', rank: 7 }
    ),
    true
  ); // safe once partnerRevealed
  assert.equal(
    areBriscolaCardsEquivalent(
      {
        ...brState,
        players: brState.players.map((p, i) => (i === 0 ? { ...p, hand: [c5, c7] } : p)),
        playedInRound: [c6],
        tableTrick: [{ playerId: 'b1', card: c6 }],
      },
      'u1',
      c5,
      c7
    ),
    false
  ); // 6 live on lead suit trick
});

test('evaluateMatchReviewAsync grades equivalent adjacent card as best (100%) with zero divergence', async () => {
  const rng = createDeterministicAnalysisRng(808);
  const bBase = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 3 }, rng);
  const c6 = { id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const };
  const c7 = { id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const };
  const c2 = { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const };
  const stateBefore: BiscaMatchState = {
    ...bBase,
    phase: 'PLAYING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [],
    roundTrickHistory: [],
    players: bBase.players.map((p, i) =>
      i === 0
        ? { ...p, hand: [c6, c7], declaration: 0, tricksWon: 0 }
        : { ...p, hand: [c2, { id: `bastoni-${i + 3}`, suit: 'bastoni', rank: (i + 3) as 4 }], declaration: 1, tricksWon: 0 }
    ),
  };
  const compact = compactBiscaStateForReview(stateBefore, 'u1');
  const maestroMove = chooseBiscaMaestroPlay(
    compact,
    'u1',
    undefined,
    createDeterministicAnalysisRng(8080)
  );
  const otherCard = maestroMove.cardId === c6.id ? c7 : c6;

  const rep = await evaluateMatchReviewAsync({
    version: 1,
    meta: {
      id: 'equiv-bisca-1',
      gameType: 'bisca',
      isOnline: false,
      playedAt: 5000,
      humanId: 'u1',
      humanName: 'Clod',
      playerCount: 4,
      playerNames: ['Clod', 'Bot1', 'Bot2', 'Bot3'],
      humanRank: 1,
      humanWon: true,
      humanResultLabel: 'Vittoria · 3 vite',
      totalHands: 1,
      totalDecisions: 1,
      handOutcomes: [],
    },
    decisions: [
      {
        kind: 'bisca_play',
        handNumber: 1,
        roundIndex: 0,
        trickNumber: 1,
        stateBefore: compact,
        chosenCard: otherCard,
      },
    ],
  });

  assert.ok(rep && rep.moves.length === 1);
  assert.equal(rep.moves[0].classification, 'best');
  assert.equal(rep.moves[0].accuracyScore, 100);
  assert.equal(rep.moves[0].userActionLabel, rep.moves[0].bestActionLabel);
  assert.equal(rep.moves[0].bestCard?.id, otherCard.id);
});

test('Bisca snapshots use prettier ♥ and Prese X/Y labels and optimal negative-bar moves explain why', async () => {
  const rng = createDeterministicAnalysisRng(909);
  const bBase = createMatch(makePlayers(4), { ...DEFAULT_BISCA_RULES, initialCards: 3 }, rng);
  const c2 = { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const };
  const c3 = { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const };
  const c4 = { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const };
  const stateBefore: BiscaMatchState = {
    ...bBase,
    phase: 'PLAYING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [],
    roundTrickHistory: [],
    players: bBase.players.map((p, i) =>
      i === 0
        ? { ...p, lives: 1, hand: [c2, c3], declaration: 2, tricksWon: 0 }
        : {
            ...p,
            lives: 5,
            hand: [c4, { id: `denari-${i + 5}`, suit: 'denari', rank: (i + 5) as 6 }],
            declaration: 1,
            tricksWon: 0,
          }
    ),
  };
  const compact = compactBiscaStateForReview(stateBefore, 'u1');
  const maestroMove = chooseBiscaMaestroPlay(
    compact,
    'u1',
    undefined,
    createDeterministicAnalysisRng(9090)
  );
  const bestCard = compact.players[0].hand.find((c) => c.id === maestroMove.cardId)!;

  const rep = await evaluateMatchReviewAsync({
    version: 1,
    meta: {
      id: 'bisca-labels-neg-1',
      gameType: 'bisca',
      isOnline: false,
      playedAt: 6000,
      humanId: 'u1',
      humanName: 'Clod',
      playerCount: 4,
      playerNames: ['Clod', 'Bot1', 'Bot2', 'Bot3'],
      humanRank: 4,
      humanWon: false,
      humanResultLabel: '#4 posto',
      totalHands: 1,
      totalDecisions: 1,
      handOutcomes: [],
    },
    decisions: [
      {
        kind: 'bisca_play',
        handNumber: 1,
        roundIndex: 0,
        trickNumber: 1,
        stateBefore: compact,
        chosenCard: bestCard,
      },
    ],
  });

  assert.ok(rep && rep.moves.length === 1);
  const mv = rep.moves[0];
  assert.ok(mv.snapshot.players.every((p) => p.scoreLabel.includes('♥')));
  assert.ok(mv.snapshot.players.every((p) => p.subLabel?.startsWith('Prese ') ?? false));
  assert.ok(mv.snapshot.players.every((p) => !p.subLabel?.includes('D:') && !p.subLabel?.includes('P:')));
  assert.deepEqual(MOVE_CLASSIFICATION_ORDER, [
    'best',
    'excellent',
    'good',
    'inaccuracy',
    'mistake',
    'blunder',
  ]);
  assert.equal(mv.classification, 'best');
  assert.ok(mv.evalAfter <= -12, `Expected negative evalAfter, got ${mv.evalAfter}`);
  assert.ok(
    !/distribuzione delle carte avversarie/i.test(mv.shortReason),
    `Reason should be concrete, got: ${mv.shortReason}`
  );
  assert.match(mv.shortReason, /barra|prese|carte|♥|vite/i);
});
