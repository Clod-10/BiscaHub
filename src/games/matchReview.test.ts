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
import { createDeterministicAnalysisRng } from './maestroAnalysis';
import {
  captureBiscaTransitionDecisions,
  captureBriscolaTransitionPlay,
  captureTressetteTransitionDecisions,
  compactBiscaStateForReview,
  compactBriscolaStateForReview,
  compactTressetteStateForReview,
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
  assert.ok(rep1.estimatedRating >= 800 && rep1.estimatedRating <= 2500);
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
  assert.ok(brRep.estimatedRating >= 800 && brRep.estimatedRating <= 2500);
});

test('matchReviewStorage caps at 5 entries, caches report while dropping rawMatch, deletes cleanly, and survives QuotaExceededError', () => {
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

  for (let i = 1; i <= 7; i++) {
    saveCompletedMatchReview(makeRec(i), storage);
  }
  const all = loadSavedMatchReviews(storage);
  assert.equal(all.length, MAX_SAVED_MATCH_REVIEWS);
  assert.deepEqual(
    all.map((e) => e.id),
    ['m-7', 'm-6', 'm-5', 'm-4', 'm-3']
  );

  // Caching report frees rawMatch
  cacheMatchReviewReport(
    'm-7',
    {
      version: 1,
      analyzedAt: 2000,
      accuracyPct: 92,
      estimatedRating: 2260,
      tierLabel: 'Livello Maestro',
      accentTone: 'emerald',
      counts: { best: 1, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
      hands: [],
      moves: [],
    },
    storage
  );
  const cached = getSavedMatchReviewById('m-7', storage);
  assert.ok(cached?.report);
  assert.equal(cached?.rawMatch, undefined);

  // Delete single entry
  const afterDelete = deleteSavedMatchReview('m-6', storage);
  assert.equal(afterDelete.some((e) => e.id === 'm-6'), false);

  // Tiny quota gracefully drops oldest entries without throwing
  const tight = makeMemoryStorage(1200);
  saveCompletedMatchReview(makeRec(10), tight);
  saveCompletedMatchReview(makeRec(11), tight);
  assert.ok(loadSavedMatchReviews(tight).length <= 2);
});
