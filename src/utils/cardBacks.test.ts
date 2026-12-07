import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_BACK_OPTIONS, getCardBackConfig } from './cardBacks';

test('CARD_BACK_OPTIONS preserves exact requested menu labels and order', () => {
  assert.deepEqual(
    CARD_BACK_OPTIONS.map((c) => c.label),
    ['BiscaHub', 'Perla Nera', 'Kraken', 'Un Pezzo', 'Poseidon', 'Eight Pieces']
  );
  assert.deepEqual(
    CARD_BACK_OPTIONS.map((c) => c.id),
    ['biscahub', 'perla_nera', 'kraken', 'un_pezzo', 'poseidon', 'eight_pieces']
  );
});

test('all card back assets live inside /src/assets/images/ and resolve fallback cleanly', () => {
  for (const option of CARD_BACK_OPTIONS) {
    const assetPath = option.svgPath ?? option.emblemPath;
    assert.ok(assetPath && assetPath.startsWith('/src/assets/images/'));
  }
  assert.equal(getCardBackConfig('kraken').label, 'Kraken');
  assert.equal(getCardBackConfig('eight_pieces').label, 'Eight Pieces');
  assert.equal(getCardBackConfig('maps' as never).id, 'biscahub');
  assert.equal(getCardBackConfig('unknown' as never).id, 'biscahub');
});
