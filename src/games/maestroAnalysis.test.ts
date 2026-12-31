import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMaestroVerdictSummary,
  computeMaestroRatingFromAccuracy,
  createDeterministicAnalysisRng,
  formatItalianCardLabel,
} from './maestroAnalysis';

test('computeMaestroRatingFromAccuracy matches anchors, clamps bounds, and stays monotonic', () => {
  assert.deepEqual(computeMaestroRatingFromAccuracy(-20), {
    accuracyPct: 0,
    estimatedRating: 800,
    tierLabel: 'Mozzo',
    accentTone: 'rose',
  });
  assert.equal(computeMaestroRatingFromAccuracy(0).estimatedRating, 800);
  assert.equal(computeMaestroRatingFromAccuracy(55).estimatedRating, 1400);
  assert.equal(computeMaestroRatingFromAccuracy(55).tierLabel, 'Intermedio');
  assert.equal(computeMaestroRatingFromAccuracy(75).estimatedRating, 1850);
  assert.equal(computeMaestroRatingFromAccuracy(75).tierLabel, 'Avanzato');
  assert.equal(computeMaestroRatingFromAccuracy(90).estimatedRating, 2200);
  assert.equal(computeMaestroRatingFromAccuracy(90).tierLabel, 'Livello Maestro');
  assert.deepEqual(computeMaestroRatingFromAccuracy(112), {
    accuracyPct: 100,
    estimatedRating: 2500,
    tierLabel: 'Maestro Perfetto',
    accentTone: 'emerald',
  });

  let prev = 0;
  for (let a = 0; a <= 100; a++) {
    const r = computeMaestroRatingFromAccuracy(a).estimatedRating;
    assert.ok(r >= prev, `Rating decreased from ${prev} to ${r} at accuracy ${a}`);
    assert.equal(r % 10, 0);
    prev = r;
  }
});

test('formatItalianCardLabel formats ranks, suits, and Asso di Denari choice cleanly', () => {
  assert.equal(formatItalianCardLabel({ suit: 'denari', rank: 1 }, 'max'), 'Asso di Denari (MAX)');
  assert.equal(formatItalianCardLabel({ suit: 'denari', rank: 1 }, 'min'), 'Asso di Denari (MIN)');
  assert.equal(formatItalianCardLabel({ suit: 'bastoni', rank: 8 }), 'Fante di Bastoni');
  assert.equal(formatItalianCardLabel({ suit: 'coppe', rank: 9 }), 'Cavallo di Coppe');
  assert.equal(formatItalianCardLabel({ suit: 'spade', rank: 10 }), 'Re di Spade');
  assert.equal(formatItalianCardLabel({ suit: 'spade', rank: 7 }), '7 di Spade');
});

test('createDeterministicAnalysisRng is repeatable and stays in [0, 1)', () => {
  const r1 = createDeterministicAnalysisRng(42);
  const r2 = createDeterministicAnalysisRng(42);
  for (let i = 0; i < 10; i++) {
    const a = r1();
    const b = r2();
    assert.equal(a, b);
    assert.ok(a >= 0 && a < 1);
  }
  assert.match(buildMaestroVerdictSummary(92, 5, 6), /best moves/i);
});
