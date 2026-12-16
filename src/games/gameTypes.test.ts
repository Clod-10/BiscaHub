import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_GAME_TYPES,
  DEFAULT_GAME_TYPE,
  GAME_CATALOG,
  getGameSeatEligibility,
  getSavedLastGameType,
  isGameType,
  isPlayableGameType,
  normalizeGameType,
  PLAYABLE_GAME_TYPES,
  shouldShowGameSelector,
} from './gameTypes';

test('gameTypes: Bisca and Tressette a perdere are playable in Phase 3 while Briscola stays queued', () => {
  assert.equal(DEFAULT_GAME_TYPE, 'bisca');
  assert.deepEqual([...PLAYABLE_GAME_TYPES], ['bisca', 'tressette_perdere']);
  assert.equal(ALL_GAME_TYPES.length, 3);
  assert.equal(shouldShowGameSelector(), true);
  assert.equal(shouldShowGameSelector(['bisca']), false);
  assert.equal(shouldShowGameSelector(['bisca', 'tressette_perdere']), true);
  assert.equal(isPlayableGameType('bisca'), true);
  assert.equal(isPlayableGameType('tressette_perdere'), true);
  assert.equal(isPlayableGameType('briscola_chiamata'), false);
  assert.equal(getSavedLastGameType(), 'bisca');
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

test('gameTypes: catalog seat eligibility matches Phase 0 rules for all three games', () => {
  // Bisca: 2..8
  assert.equal(GAME_CATALOG.bisca.minPlayers, 2);
  assert.equal(GAME_CATALOG.bisca.maxPlayers, 8);
  assert.equal(getGameSeatEligibility('bisca', 1).eligible, false);
  assert.equal(getGameSeatEligibility('bisca', 2).eligible, true);
  assert.equal(getGameSeatEligibility('bisca', 8).eligible, true);
  assert.equal(getGameSeatEligibility('bisca', 9).eligible, false);

  // Tressette a perdere: 4..8
  assert.equal(getGameSeatEligibility('tressette_perdere', 3).eligible, false);
  assert.match(getGameSeatEligibility('tressette_perdere', 3).reason ?? '', /almeno 4/);
  assert.equal(getGameSeatEligibility('tressette_perdere', 4).eligible, true);
  assert.equal(getGameSeatEligibility('tressette_perdere', 8).eligible, true);

  // Briscola a chiamata a 5: exactly 5
  assert.equal(getGameSeatEligibility('briscola_chiamata', 4).eligible, false);
  assert.match(getGameSeatEligibility('briscola_chiamata', 4).reason ?? '', /esattamente 5/);
  assert.equal(getGameSeatEligibility('briscola_chiamata', 5).eligible, true);
  assert.equal(getGameSeatEligibility('briscola_chiamata', 7).eligible, false);
  assert.match(
    getGameSeatEligibility('briscola_chiamata', 7).reason ?? '',
    /massimo 5 giocatori \(ora siete 7\)/
  );
});
