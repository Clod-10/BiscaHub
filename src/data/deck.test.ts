import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOMEPAGE_CREW_CREATOR,
  HOMEPAGE_CREW_FRIENDS,
  HOMEPAGE_SHOWCASE_POOL,
  HOMEPAGE_SHOWCASE_SLOT_SUITS,
  pickAceHomepageShowcaseCard,
  pickAllAcesHomepageShowcaseCards,
  pickHomepageShowcaseCards,
  pickNextHomepageShowcaseCard,
  pickShuffledHomepageCrewFriends,
  type HomepageShowcaseItem,
} from './deck';

test('HOMEPAGE_SHOWCASE_POOL contains exactly 12 figures and 4 aces with no card back', () => {
  assert.equal(HOMEPAGE_SHOWCASE_POOL.length, 16);
  const backs = HOMEPAGE_SHOWCASE_POOL.filter((item) => item.kind === 'back');
  const aces = HOMEPAGE_SHOWCASE_POOL.filter((item) => item.kind === 'card' && item.rank === 1);
  const figures = HOMEPAGE_SHOWCASE_POOL.filter(
    (item) => item.kind === 'card' && (item.rank === 8 || item.rank === 9 || item.rank === 10)
  );
  assert.equal(backs.length, 0);
  assert.equal(aces.length, 4);
  assert.equal(figures.length, 12);
});

test('pickHomepageShowcaseCards assigns fixed suit per slot (denari, coppe, spade, bastoni) with only face-up figures and aces', () => {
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

    picked.forEach((item, idx) => {
      assert.equal(item.kind, 'card');
      assert.equal(item.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[idx]);
      assert.ok([1, 8, 9, 10].includes(item.rank));
    });
  }
});

test('pickNextHomepageShowcaseCard stays strictly within the slot suit figures/aces and never returns back', () => {
  const initial: HomepageShowcaseItem[] = [
    { kind: 'card', key: 'denari-1', suit: 'denari', rank: 1 },
    { kind: 'card', key: 'coppe-10', suit: 'coppe', rank: 10 },
    { kind: 'card', key: 'spade-9', suit: 'spade', rank: 9 },
    { kind: 'card', key: 'bastoni-8', suit: 'bastoni', rank: 8 },
  ];

  for (let slot = 0; slot < 4; slot++) {
    const seen = new Set<string>();
    for (let sample = 0; sample < 24; sample++) {
      const next = pickNextHomepageShowcaseCard(initial, slot, () => sample / 24);
      assert.equal(next.kind, 'card');
      assert.notEqual(next.key, initial[slot].key);
      assert.equal(next.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[slot]);
      assert.ok([1, 8, 9, 10].includes(next.rank));
      seen.add(next.key);
    }
    assert.equal(seen.size, 3, `Slot ${slot} should cycle across the other 3 ace/figure cards of its suit`);
    assert.equal(seen.has('back'), false);
  }
});

test('pickAceHomepageShowcaseCard returns the ace (rank 1) for each slot fixed suit', () => {
  const expectedKeys = ['denari-1', 'coppe-1', 'spade-1', 'bastoni-1'] as const;
  expectedKeys.forEach((expectedKey, slot) => {
    const ace = pickAceHomepageShowcaseCard(slot);
    assert.equal(ace.kind, 'card');
    assert.equal(ace.key, expectedKey);
    assert.equal(ace.suit, HOMEPAGE_SHOWCASE_SLOT_SUITS[slot]);
    assert.equal(ace.rank, 1);
  });
});

test('HOMEPAGE_CREW_FRIENDS, HOMEPAGE_CREW_CREATOR, and crew helpers stay consistent', () => {
  assert.equal(HOMEPAGE_CREW_FRIENDS.length, 4);
  assert.deepEqual(
    HOMEPAGE_CREW_FRIENDS.map((c) => c.name),
    ['Maurisio', 'Balù', 'Tortyuga', 'El Serpippiente']
  );
  assert.deepEqual(
    HOMEPAGE_CREW_FRIENDS.map((c) => c.roleTitle),
    ['Personal Trainer', 'Capopagliaccio', 'Commercialista', 'Direttore']
  );
  assert.equal(HOMEPAGE_CREW_CREATOR.name, 'Clod.ai');
  assert.equal(HOMEPAGE_CREW_CREATOR.roleTitle, 'CEO');
  assert.equal(HOMEPAGE_CREW_CREATOR.isCreator, true);
  for (const c of [...HOMEPAGE_CREW_FRIENDS, HOMEPAGE_CREW_CREATOR]) {
    const expectedSuffix = c.id === 'serpippiente' ? '_v4.webp' : '_v3.webp';
    assert.ok(
      c.imagePath.endsWith(expectedSuffix),
      `expected ${expectedSuffix} asset path for ${c.id}, got ${c.imagePath}`
    );
  }

  const seenOrders = new Set<string>();
  for (let run = 0; run < 20; run++) {
    let seed = run * 37 + 11;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const shuffled = pickShuffledHomepageCrewFriends(rng);
    assert.equal(shuffled.length, 4);
    assert.equal(new Set(shuffled.map((c) => c.id)).size, 4);
    seenOrders.add(shuffled.map((c) => c.id).join(','));
  }
  assert.ok(seenOrders.size > 1, 'expected shuffle to produce multiple permutations');

  const allAces = pickAllAcesHomepageShowcaseCards();
  assert.deepEqual(
    allAces.map((c) => c.key),
    ['denari-1', 'coppe-1', 'spade-1', 'bastoni-1']
  );
  for (const ace of allAces) {
    assert.equal(ace.kind, 'card');
    assert.equal(ace.rank, 1);
  }
});
