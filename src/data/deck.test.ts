import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOMEPAGE_SHOWCASE_POOL,
  HOMEPAGE_SHOWCASE_SLOT_SUITS,
  pickHomepageShowcaseCards,
  pickNextHomepageShowcaseCard,
  type HomepageShowcaseItem,
} from './deck';

test('HOMEPAGE_SHOWCASE_POOL contains exactly 12 figures, 4 aces, and 1 card back', () => {
  assert.equal(HOMEPAGE_SHOWCASE_POOL.length, 17);
  const backs = HOMEPAGE_SHOWCASE_POOL.filter((item) => item.kind === 'back');
  const aces = HOMEPAGE_SHOWCASE_POOL.filter((item) => item.kind === 'card' && item.rank === 1);
  const figures = HOMEPAGE_SHOWCASE_POOL.filter(
    (item) => item.kind === 'card' && (item.rank === 8 || item.rank === 9 || item.rank === 10)
  );
  assert.equal(backs.length, 1);
  assert.equal(aces.length, 4);
  assert.equal(figures.length, 12);
});

test('pickHomepageShowcaseCards assigns fixed suit per slot (denari, coppe, spade, bastoni) with at most one back', () => {
  assert.deepEqual(HOMEPAGE_SHOWCASE_SLOT_SUITS, ['denari', 'coppe', 'spade', 'bastoni']);

  for (let run = 0; run < 40; run++) {
    let seed = run + 1;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const picked = pickHomepageShowcaseCards(rng);
    assert.equal(picked.length, 4);
    assert.equal(new Set(picked.map((c) => c.key)).size, 4);

    let backCount = 0;
    picked.forEach((item, idx) => {
      if (item.kind === 'back') {
        backCount += 1;
      } else {
        assert.equal(item.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[idx]);
        assert.ok([1, 8, 9, 10].includes(item.rank));
      }
    });
    assert.ok(backCount <= 1);
  }
});

test('pickNextHomepageShowcaseCard stays within the slot suit (plus back if unused elsewhere) with zero duplicates', () => {
  const noBack: HomepageShowcaseItem[] = [
    { kind: 'card', key: 'denari-1', suit: 'denari', rank: 1 },
    { kind: 'card', key: 'coppe-10', suit: 'coppe', rank: 10 },
    { kind: 'card', key: 'spade-9', suit: 'spade', rank: 9 },
    { kind: 'card', key: 'bastoni-8', suit: 'bastoni', rank: 8 },
  ];

  // Without back visible, any slot can draw either another ace/figure of its own suit or the card back
  for (let slot = 0; slot < 4; slot++) {
    const seen = new Set<string>();
    for (let sample = 0; sample < 20; sample++) {
      const next = pickNextHomepageShowcaseCard(noBack, slot, () => sample / 20);
      assert.notEqual(next.key, noBack[slot].key);
      if (next.kind === 'card') {
        assert.equal(next.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[slot]);
        assert.ok([1, 8, 9, 10].includes(next.rank));
      }
      seen.add(next.key);
    }
    assert.ok(seen.has('back'), `Slot ${slot} should be able to draw card back when not shown elsewhere`);
  }

  // When back is already shown in slot 2, other slots must NEVER draw a duplicate back
  const withBackInSlot2: HomepageShowcaseItem[] = [
    { kind: 'card', key: 'denari-1', suit: 'denari', rank: 1 },
    { kind: 'card', key: 'coppe-10', suit: 'coppe', rank: 10 },
    { kind: 'back', key: 'back' },
    { kind: 'card', key: 'bastoni-8', suit: 'bastoni', rank: 8 },
  ];

  for (const slot of [0, 1, 3]) {
    for (let sample = 0; sample < 12; sample++) {
      const next = pickNextHomepageShowcaseCard(withBackInSlot2, slot, () => sample / 12);
      assert.equal(next.kind, 'card');
      assert.equal(next.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[slot]);
      assert.notEqual(next.key, withBackInSlot2[slot].key);
    }
  }

  // Flipping the back card in slot 2 strictly reveals a spade ace/figure
  for (let sample = 0; sample < 12; sample++) {
    const next = pickNextHomepageShowcaseCard(withBackInSlot2, 2, () => sample / 12);
    assert.equal(next.kind, 'card');
    assert.equal(next.suit, 'spade');
    assert.ok([1, 8, 9, 10].includes(next.rank));
  }
});
