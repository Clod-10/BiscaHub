import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADVANCED_BOT_ELO,
  buildBiscaMatchPlayerStats,
  computePairwiseEloUpdates,
  INITIAL_ELO,
} from './elo';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type BiscaMatchState,
} from './bisca/biscaEngine';

test('computePairwiseEloUpdates: 2-player equal ELO win/loss is zero-sum (+16 / -16) and ties are 0', () => {
  const winLoss = computePairwiseEloUpdates([
    { id: 'u1', elo: INITIAL_ELO, rank: 1, isBot: false },
    { id: 'u2', elo: INITIAL_ELO, rank: 2, isBot: false },
  ]);
  assert.equal(winLoss.u1.delta, 16);
  assert.equal(winLoss.u2.delta, -16);
  assert.equal(winLoss.u1.newElo, 1016);
  assert.equal(winLoss.u2.newElo, 984);

  const tie = computePairwiseEloUpdates([
    { id: 'u1', elo: INITIAL_ELO, rank: 1, isBot: false },
    { id: 'u2', elo: INITIAL_ELO, rank: 1, isBot: false },
  ]);
  assert.equal(tie.u1.delta, 0);
  assert.equal(tie.u2.delta, 0);
});

test('computePairwiseEloUpdates: multi-player with Avanzato bots (1200) rewards beating stronger bots', () => {
  const res = computePairwiseEloUpdates([
    { id: 'u1', elo: 1000, rank: 1, isBot: false },
    { id: 'u2', elo: 1000, rank: 3, isBot: false },
    { id: 'bot1', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'bot2', elo: ADVANCED_BOT_ELO, rank: 4, isBot: true },
  ]);
  assert.equal('bot1' in res, false);
  assert.equal('bot2' in res, false);
  // u1 beat u2 (1000) and 2 bots (1200) -> stronger than +16
  assert.ok(res.u1.delta > 18 && res.u1.delta < 25, `unexpected u1 delta: ${res.u1.delta}`);
  // u2 (1000) beat a stronger 1200 bot (expected 0.98 total vs 1.0 actual -> tiny positive gain)
  assert.ok(res.u2.delta > 0 && res.u2.delta < 1, `unexpected u2 delta: ${res.u2.delta}`);

  // Finishing last behind 1000 human and two 1200 bots loses ELO
  const lastPlace = computePairwiseEloUpdates([
    { id: 'u1', elo: 1000, rank: 1, isBot: false },
    { id: 'u2', elo: 1000, rank: 4, isBot: false },
    { id: 'bot1', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'bot2', elo: ADVANCED_BOT_ELO, rank: 3, isBot: true },
  ]);
  assert.ok(lastPlace.u2.delta < -8 && lastPlace.u2.delta > -14);
});

test('computePairwiseEloUpdates: single remaining human with 0 opponents yields delta 0 and respects floor', () => {
  const solo = computePairwiseEloUpdates([
    { id: 'u1', elo: 1050, rank: 1, isBot: false },
  ]);
  assert.equal(solo.u1.delta, 0);
  assert.equal(solo.u1.newElo, 1050);

  const floored = computePairwiseEloUpdates([
    { id: 'u1', elo: 105, rank: 2, isBot: false },
    { id: 'u2', elo: 105, rank: 1, isBot: false },
  ]);
  assert.equal(floored.u1.newElo, 100);
});

test('buildBiscaMatchPlayerStats extracts exact bids, lives lost, ranks, and badge counts', () => {
  const base = createMatch(
    [
      { id: 'p1', name: 'Alice', isBot: false },
      { id: 'p2', name: 'Bob', isBot: false },
    ],
    DEFAULT_BISCA_RULES,
    () => 0.5
  );
  const finished: BiscaMatchState = {
    ...base,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: [
      { ...base.players[0], id: 'p1', name: 'Alice', lives: 2, eliminated: false },
      { ...base.players[1], id: 'p2', name: 'Bob', lives: 0, eliminated: true },
    ],
    awardEvents: [
      { kind: 'attonnato', playerId: 'p2', roundNumber: 1 },
      { kind: 'attonnato', playerId: 'p2', roundNumber: 2 },
      { kind: 'serpente', playerId: 'p1', roundNumber: 1 },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          {
            playerId: 'p1',
            name: 'Alice',
            declared: 2,
            won: 2,
            livesDelta: 0,
            livesAfter: 3,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
          {
            playerId: 'p2',
            name: 'Bob',
            declared: 0,
            won: 2,
            livesDelta: -2,
            livesAfter: 1,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          {
            playerId: 'p1',
            name: 'Alice',
            declared: 1,
            won: 2,
            livesDelta: -1,
            livesAfter: 2,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
          {
            playerId: 'p2',
            name: 'Bob',
            declared: 1,
            won: 0,
            livesDelta: -1,
            livesAfter: 0,
            eliminatedNow: true,
            revivedByLeggeIvan: false,
          },
        ],
      },
    ],
  };

  const rows = buildBiscaMatchPlayerStats(finished);
  const p1 = rows.find((r) => r.playerId === 'p1')!;
  const p2 = rows.find((r) => r.playerId === 'p2')!;

  assert.equal(p1.rank, 1);
  assert.equal(p1.isWinner, true);
  assert.equal(p1.roundsPlayed, 2);
  assert.equal(p1.exactBids, 1);
  assert.equal(p1.livesLost, 1);
  assert.equal(p1.badges.re_dei_pirati, 1);
  assert.equal(p1.badges.serpiente, 1);

  assert.equal(p2.rank, 2);
  assert.equal(p2.isWinner, false);
  assert.equal(p2.roundsPlayed, 2);
  assert.equal(p2.exactBids, 0);
  assert.equal(p2.livesLost, 3);
  assert.equal(p2.badges.attonnato, 2);
});
