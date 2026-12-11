import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCheerReactionText,
  getAliveCheerTargets,
  MAX_CHEER_REACTION_CHARS,
  resolveCheerTargetId,
} from './cheerHelpers';

test('getAliveCheerTargets returns only non-eliminated other players', () => {
  const players = [
    { id: 'me', name: 'Claudio', eliminated: true },
    { id: 'p1', name: 'Barbossa', eliminated: false },
    { id: 'p2', name: 'Gibbs', eliminated: true },
    { id: 'p3', name: 'Will', eliminated: false },
  ];
  const targets = getAliveCheerTargets(players, 'me');
  assert.deepEqual(
    targets.map((p) => p.id),
    ['p1', 'p3']
  );
});

test('resolveCheerTargetId keeps valid selection and falls back when target is eliminated', () => {
  const alive = [
    { id: 'p1', name: 'Barbossa', eliminated: false },
    { id: 'p3', name: 'Will', eliminated: false },
  ];
  assert.equal(resolveCheerTargetId(alive, null), 'p1');
  assert.equal(resolveCheerTargetId(alive, 'p3'), 'p3');
  assert.equal(resolveCheerTargetId(alive, 'p2'), 'p1');
  assert.equal(resolveCheerTargetId([], 'p1'), null);
});

test('buildCheerReactionText formats "Tifo per te, X!" and clamps very long names within server limit', () => {
  assert.equal(buildCheerReactionText('Barbossa'), 'Tifo per te, Barbossa!');
  assert.equal(buildCheerReactionText('  Capitan   Jack  '), 'Tifo per te, Capitan Jack!');
  assert.equal(buildCheerReactionText(''), 'Tifo per te, Pirata!');

  const longText = buildCheerReactionText('Capitanissimo Barbossa Dei Sette Mari Infinito');
  assert.ok(Array.from(longText).length <= MAX_CHEER_REACTION_CHARS);
  assert.ok(longText.startsWith('Tifo per te, '));
  assert.ok(longText.endsWith('…!'));
});
