import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  playTressetteCard,
} from './tressetteEngine';
import { chooseTressetteMaestroPlay } from './tressetteMaestroAi';
import { analyzeTressetteHandWithMaestro } from './tressetteMaestroAnalysis';
import { createDeterministicAnalysisRng } from '../maestroAnalysis';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('analyzeTressetteHandWithMaestro scores exact and divergent moves accurately and quickly', () => {
  const players = [
    { id: 'h1', name: 'Capitano', isBot: false },
    { id: 'b1', name: 'Bot1', isBot: true },
    { id: 'b2', name: 'Bot2', isBot: true },
    { id: 'b3', name: 'Bot3', isBot: true },
  ];
  let st = createTressetteMatch(players, { targetScore: 51 }, makeSeededRng(4242));

  // Advance until human turn with >= 2 legal cards
  let guard = 0;
  while (st.phase === 'PLAYING' && guard < 12) {
    const actor = st.players[st.turnIndex];
    const legal = getLegalCardsForTressettePlay({
      hand: actor.hand,
      tableTrick: st.tableTrick,
      trickIndex: st.trickIndex,
    });
    if (actor.id === 'h1' && legal.length >= 2) break;
    const mv = chooseTressetteMaestroPlay(st, actor.id, makeSeededRng(500 + guard));
    st = playTressetteCard(st, actor.id, mv.id);
    guard++;
  }

  const snap = structuredClone(st);
  const human = snap.players.find((p) => p.id === 'h1')!;
  const legal = getLegalCardsForTressettePlay({
    hand: human.hand,
    tableTrick: snap.tableTrick,
    trickIndex: snap.trickIndex,
  });
  assert.ok(legal.length >= 2);

  // Predict Maestro move using the same seed formula as the analyzer
  const probeCard = legal[0];
  let h = (0 + 1) * 2654435761;
  for (let i = 0; i < probeCard.id.length; i++) {
    h = Math.imul(h ^ probeCard.id.charCodeAt(i), 16777619) >>> 0;
  }
  const maestroExact = chooseTressetteMaestroPlay(
    snap,
    'h1',
    createDeterministicAnalysisRng((h >>> 0) ^ 977),
    { forceBudgetMs: 12, maxRollouts: 24 }
  );

  const t0 = performance.now();
  const exactReview = analyzeTressetteHandWithMaestro({
    roundIndex: 0,
    handNumber: 1,
    humanId: 'h1',
    plays: [{ trickNumber: 1, stateBefore: snap, chosenCard: maestroExact }],
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(exactReview.accuracyPct, 100);
  assert.equal(exactReview.estimatedRating, 2400);
  assert.equal(exactReview.keyDivergences.length, 0);
  assert.ok(elapsedMs < 1000, `Analysis took too long: ${elapsedMs.toFixed(1)}ms`);

  const altCard = legal.find((c) => c.id !== maestroExact.id)!;
  const altReview = analyzeTressetteHandWithMaestro({
    roundIndex: 0,
    handNumber: 1,
    humanId: 'h1',
    plays: [{ trickNumber: 1, stateBefore: snap, chosenCard: altCard }],
  });
  assert.ok(altReview.accuracyPct < 100);
  assert.ok(altReview.estimatedRating < 2400);
  assert.equal(altReview.keyDivergences.length, 1);
});
