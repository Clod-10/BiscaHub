import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMatchEloDelta } from './eloDisplay';

test('formatMatchEloDelta formats positive, negative, and zero deltas without old/new ELO', () => {
  const pos = formatMatchEloDelta({ oldElo: 1200, newElo: 1218, delta: 18 });
  assert.deepEqual(pos, {
    delta: 18,
    deltaText: '+18',
    ariaLabel: 'Variazione ELO +18',
    tone: 'positive',
  });

  const neg = formatMatchEloDelta({ oldElo: 1450, newElo: 1437, delta: -13 });
  assert.equal(neg?.deltaText, '-13');
  assert.equal(neg?.tone, 'negative');
  assert.equal(neg?.ariaLabel, 'Variazione ELO -13');

  const zero = formatMatchEloDelta({ oldElo: 1300, newElo: 1300, delta: 0 });
  assert.equal(zero?.deltaText, '0');
  assert.equal(zero?.tone, 'neutral');
  assert.equal(zero?.ariaLabel, 'Variazione ELO 0');

  assert.equal(formatMatchEloDelta(undefined), null);
  assert.equal(formatMatchEloDelta(null), null);
});
