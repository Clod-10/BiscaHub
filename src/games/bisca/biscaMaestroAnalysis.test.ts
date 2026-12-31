import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  isAceOfDenari,
  playCard,
  submitDeclaration,
  type BiscaMatchState,
} from './biscaEngine';
import { chooseBiscaMaestroDeclaration, chooseBiscaMaestroPlay } from './biscaMaestroAi';
import {
  analyzeBiscaRoundWithMaestro,
  type BiscaRecordedPlay,
  type BiscaRoundDecisionsRecord,
} from './biscaMaestroAnalysis';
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

function advanceToHumanBid(initial: BiscaMatchState, humanId: string): BiscaMatchState {
  let st = initial;
  let guard = 0;
  while (st.phase === 'BIDDING' && st.players[st.turnIndex].id !== humanId && guard < 10) {
    const actor = st.players[st.turnIndex];
    const bid = chooseBiscaMaestroDeclaration(st, actor.id, makeSeededRng(100 + guard));
    st = submitDeclaration(st, actor.id, bid);
    guard++;
  }
  return st;
}

test('analyzeBiscaRoundWithMaestro returns 100% / 2500 when matching Maestro and runs fast', () => {
  const players = [
    { id: 'h1', name: 'Capitano', isBot: false },
    { id: 'b1', name: 'Bot1', isBot: true },
    { id: 'b2', name: 'Bot2', isBot: true },
    { id: 'b3', name: 'Bot3', isBot: true },
  ];
  let st = createMatch(
    players,
    { ...DEFAULT_BISCA_RULES, initialCards: 4, initialLives: 4 },
    makeSeededRng(777)
  );
  st = advanceToHumanBid(st, 'h1');
  assert.equal(st.phase, 'BIDDING');
  const bidState = structuredClone(st);
  const maestroBid = chooseBiscaMaestroDeclaration(
    bidState,
    'h1',
    createDeterministicAnalysisRng((0 + 1) * 2654435761 ^ 0x13579bdf)
  );
  st = submitDeclaration(st, 'h1', maestroBid);

  while (st.phase === 'BIDDING') {
    const actor = st.players[st.turnIndex];
    st = submitDeclaration(st, actor.id, chooseBiscaMaestroDeclaration(st, actor.id, makeSeededRng(200)));
  }

  // Play trick 1 for human matching Maestro
  let guard = 0;
  while (st.phase === 'PLAYING' && st.players[st.turnIndex].id !== 'h1' && guard < 10) {
    const actor = st.players[st.turnIndex];
    const mv = chooseBiscaMaestroPlay(st, actor.id, undefined, makeSeededRng(300 + guard));
    st = playCard(st, actor.id, mv.cardId, mv.aceChoice);
    guard++;
  }
  const playState = structuredClone(st);
  const human = playState.players.find((p) => p.id === 'h1')!;
  const chosenCard = human.hand[0];

  const baseSeed = (() => {
    let h = (0 + 1) * 2654435761;
    for (let i = 0; i < chosenCard.id.length; i++) {
      h = Math.imul(h ^ chosenCard.id.charCodeAt(i), 16777619) >>> 0;
    }
    return h >>> 0;
  })();
  const exactBid = chooseBiscaMaestroDeclaration(
    bidState,
    'h1',
    createDeterministicAnalysisRng(baseSeed ^ 0x13579bdf)
  );
  const exactPlay = chooseBiscaMaestroPlay(
    playState,
    'h1',
    undefined,
    createDeterministicAnalysisRng(baseSeed ^ 977)
  );
  const exactCard = human.hand.find((c) => c.id === exactPlay.cardId)!;

  const exactRecord: BiscaRoundDecisionsRecord = {
    roundIndex: 0,
    roundNumber: 1,
    humanId: 'h1',
    declaration: { stateBefore: bidState, chosenBid: exactBid },
    plays: [
      {
        trickNumber: 1,
        stateBefore: playState,
        chosenCard: exactCard,
        chosenAceChoice: isAceOfDenari(exactCard) ? (exactPlay.aceChoice ?? 'max') : undefined,
      },
    ],
  };

  const tStart = performance.now();
  const review = analyzeBiscaRoundWithMaestro(exactRecord);
  const elapsedMs = performance.now() - tStart;

  assert.equal(review.accuracyPct, 100);
  assert.equal(review.estimatedRating, 2500);
  assert.equal(review.tierLabel, 'Maestro Perfetto');
  assert.equal(review.bestMovesCount, 2);
  assert.equal(review.totalDecisionsCount, 2);
  assert.equal(review.keyDivergences.length, 0);
  assert.ok(elapsedMs < 1000, `Analysis took too long: ${elapsedMs.toFixed(1)}ms`);

  // Divergent declaration + wrong card -> lower accuracy & populated keyDivergences
  const wrongBid = exactBid === 0 ? 3 : 0;
  const wrongCard = human.hand.find((c) => c.id !== exactPlay.cardId) ?? exactCard;
  const badPlays: BiscaRecordedPlay[] = [
    { trickNumber: 1, stateBefore: playState, chosenCard: wrongCard },
  ];
  const badReview = analyzeBiscaRoundWithMaestro({
    roundIndex: 0,
    roundNumber: 1,
    humanId: 'h1',
    declaration: { stateBefore: bidState, chosenBid: wrongBid },
    plays: badPlays,
  });
  assert.ok(badReview.accuracyPct < 100);
  assert.ok(badReview.estimatedRating < 2500);
  assert.ok(badReview.keyDivergences.length >= 1);
});

test('analyzeBiscaRoundWithMaestro handles 1-card blind declaration cleanly', () => {
  const players = [
    { id: 'h1', name: 'Capitano', isBot: false },
    { id: 'b1', name: 'Bot1', isBot: true },
    { id: 'b2', name: 'Bot2', isBot: true },
    { id: 'b3', name: 'Bot3', isBot: true },
  ];
  let st = createMatch(
    players,
    { ...DEFAULT_BISCA_RULES, initialCards: 1, initialLives: 4 },
    makeSeededRng(909)
  );
  st = advanceToHumanBid(st, 'h1');
  const review = analyzeBiscaRoundWithMaestro({
    roundIndex: 0,
    roundNumber: 1,
    humanId: 'h1',
    declaration: { stateBefore: st, chosenBid: 0 },
    plays: [],
  });
  assert.ok(review.accuracyPct >= 0 && review.accuracyPct <= 100);
  assert.ok(review.estimatedRating >= 800 && review.estimatedRating <= 2500);
  assert.equal(review.totalDecisionsCount, 1);
});
