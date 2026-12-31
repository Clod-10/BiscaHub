import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import { DEFAULT_BRISCOLA_RULES } from './briscolaEngine';
import {
  analyzeBriscolaHandWithMaestro,
  type BriscolaInitialHandSnapshot,
} from './briscolaMaestroAnalysis';

function c(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makeSnapshot(
  hand: CardInstance[],
  overrides?: Partial<BriscolaInitialHandSnapshot>
): BriscolaInitialHandSnapshot {
  return {
    roundIndex: 0,
    handNumber: 1,
    dealerIndex: 1,
    openerIndex: 0,
    humanId: 'p0',
    humanInitialHand: hand,
    playersAtHandStart: [
      { id: 'p0', name: 'Clod', isBot: false, score: 0 },
      { id: 'p1', name: 'Jack', isBot: true, score: 0 },
      { id: 'p2', name: 'Barbossa', isBot: true, score: 0 },
      { id: 'p3', name: 'Gibbs', isBot: true, score: 0 },
      { id: 'p4', name: 'Cotton', isBot: true, score: 0 },
    ],
    rules: { ...DEFAULT_BRISCOLA_RULES },
    humanMaxBid: null,
    humanFolded: true,
    humanWonAuction: false,
    humanCalledCard: null,
    winningAuctionBid: 66,
    winningCallerId: 'p1',
    ...overrides,
  };
}

test('analyzeBriscolaHandWithMaestro returns legal non-self call, deterministic output, and handles weak vs strong hands', () => {
  const weakHand = [
    c('bastoni', 2),
    c('bastoni', 4),
    c('spade', 2),
    c('spade', 5),
    c('coppe', 4),
    c('coppe', 6),
    c('denari', 2),
    c('denari', 7),
  ];
  const weakSnap = makeSnapshot(weakHand, { openerIndex: 2 });
  const weakRes1 = analyzeBriscolaHandWithMaestro(weakSnap);
  const weakRes2 = analyzeBriscolaHandWithMaestro(weakSnap);

  assert.deepEqual(weakRes1, weakRes2);
  assert.equal(weakRes1.maestroMaxBid, null);
  assert.equal(weakRes1.maestroIsSolo, false);
  assert.ok(!weakHand.some((card) => card.id === weakRes1.maestroCalledCard.id));
  assert.ok(weakRes1.verdictSummary.length > 0);

  const strongHand = [
    c('bastoni', 1),
    c('bastoni', 3),
    c('bastoni', 10),
    c('bastoni', 9),
    c('bastoni', 8),
    c('coppe', 1),
    c('spade', 1),
    c('denari', 3),
  ];
  const strongSnap = makeSnapshot(strongHand, {
    humanWonAuction: true,
    humanFolded: false,
    humanMaxBid: 80,
    winningAuctionBid: 80,
    winningCallerId: 'p0',
    humanCalledCard: c('bastoni', 7),
    rules: { ...DEFAULT_BRISCOLA_RULES, allowSelfCall: false },
  });
  const strongRes = analyzeBriscolaHandWithMaestro(strongSnap);
  assert.ok(strongRes.maestroMaxBid !== null && strongRes.maestroMaxBid >= 70);
  assert.equal(strongRes.maestroIsSolo, false);
  assert.ok(!strongHand.some((card) => card.id === strongRes.maestroCalledCard.id));
  assert.equal(strongRes.evaluatedBid, 80);

  // Chess.com-style rating & best-move adherence summary
  assert.ok(weakRes1.review.accuracyPct >= 0 && weakRes1.review.accuracyPct <= 100);
  assert.ok(weakRes1.review.estimatedRating >= 800 && weakRes1.review.estimatedRating <= 2500);
  assert.equal(weakRes1.review.accuracyPct, 100);
  assert.equal(weakRes1.review.estimatedRating, 2500);
  assert.ok(strongRes.review.accuracyPct >= 0 && strongRes.review.accuracyPct <= 100);
  assert.ok(strongRes.review.estimatedRating >= 800 && strongRes.review.estimatedRating <= 2500);
  assert.equal(strongRes.review.totalDecisionsCount, 2); // auction + call
});
