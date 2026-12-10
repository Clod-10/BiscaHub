import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_GAME_TYPES,
  DEFAULT_GAME_TYPE,
  PLAYABLE_GAME_TYPES,
  isGameType,
  normalizeGameType,
} from './gameTypes';

test('gameTypes: Bisca is the default and the only playable game for now', () => {
  assert.equal(DEFAULT_GAME_TYPE, 'bisca');
  assert.deepEqual([...PLAYABLE_GAME_TYPES], ['bisca']);
  assert.equal(ALL_GAME_TYPES.length, 3);
});

test('gameTypes: normalizeGameType falls back to bisca for legacy/invalid values', () => {
  assert.equal(normalizeGameType(undefined), 'bisca');
  assert.equal(normalizeGameType(null), 'bisca');
  assert.equal(normalizeGameType('poker'), 'bisca');
  assert.equal(normalizeGameType(42), 'bisca');
  assert.equal(normalizeGameType('tressette_perdere'), 'tressette_perdere');
  assert.equal(normalizeGameType('briscola_chiamata'), 'briscola_chiamata');
  assert.equal(isGameType('bisca'), true);
  assert.equal(isGameType('Bisca'), false);
});
