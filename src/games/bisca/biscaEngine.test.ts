import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceAfterTrick,
  boundMatchAwardEventsForFirestore,
  buildRoundSequence,
  canSimulateBiscaBotsToEnd,
  clearMatchPremove,
  computeBidBalanceInfo,
  computeMatchStandings,
  computeRoundSummaryRows,
  convertPlayerToBot,
  createMatch,
  DEFAULT_BISCA_RULES,
  getBiscaHandReactionKey,
  getEffectiveInitialCards,
  getFinalStandingsAwardSuffix,
  getForbiddenDeclaration,
  getLeggeIvanPlayerIds,
  getLobbyCardOptions,
  getMaxCardsForCrew,
  isPerpetualLeggeIvanActiveForPlayer,
  PIRATE_AWARD_DEFINITIONS,
  playerHasSpecialRule,
  playCard,
  resolveTrickWinner,
  setMatchPremove,
  startNextRound,
  submitDeclaration,
} from './biscaEngine';
import { chooseBotDeclaration, chooseBotPlay } from './biscaAi';
import { simulateBiscaBotsToEnd } from './biscaSimulation';
import { buildBiscaMatchPlayerStats } from '../elo';

test('round sequence descends from initialCards to 1 and restarts immediately from initialCards', () => {
  assert.deepEqual(buildRoundSequence(5, 4), [5, 4, 3, 2, 1]);
  assert.deepEqual(buildRoundSequence(3, 4), [3, 2, 1]);
  assert.deepEqual(buildRoundSequence(8, 4), [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(buildRoundSequence(8, 8), [5, 4, 3, 2, 1]);
});

test('suit hierarchy Denari > Coppe > Spade > Bastoni beats higher rank in weaker suit', () => {
  const winner = resolveTrickWinner([
    { playerId: 'p1', card: { id: 'coppe-10', suit: 'coppe', rank: 10 } },
    { playerId: 'p2', card: { id: 'denari-2', suit: 'denari', rank: 2 } },
    { playerId: 'p3', card: { id: 'spade-10', suit: 'spade', rank: 10 } },
  ]);
  assert.equal(winner.playerId, 'p2');
});

test('Asso di Denari resolves as MAX or MIN according to player choice', () => {
  const maxWin = resolveTrickWinner([
    { playerId: 'p1', card: { id: 'denari-10', suit: 'denari', rank: 10 } },
    { playerId: 'p2', card: { id: 'denari-1', suit: 'denari', rank: 1 }, aceChoice: 'max' },
  ]);
  assert.equal(maxWin.playerId, 'p2');

  const minLoss = resolveTrickWinner([
    { playerId: 'p1', card: { id: 'bastoni-2', suit: 'bastoni', rank: 2 } },
    { playerId: 'p2', card: { id: 'denari-1', suit: 'denari', rank: 1 }, aceChoice: 'min' },
  ]);
  assert.equal(minLoss.playerId, 'p1');
});

test('declarations start from player to the right of dealer and enforce dealer restriction', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 }
  );
  // Dealer is index 0 (p0). Right-hand neighbor (counter-clockwise) is index 2 (p2), then index 1 (p1), then p0.
  assert.equal(state.players[state.turnIndex].id, 'p2');
  state = submitDeclaration(state, 'p2', 1);
  assert.equal(state.players[state.turnIndex].id, 'p1');
  state = submitDeclaration(state, 'p1', 1);
  assert.equal(state.players[state.turnIndex].id, 'p0');
  const forbidden = getForbiddenDeclaration(state, 0);
  assert.equal(forbidden, 1);
  assert.throws(() => submitDeclaration(state, 'p0', 1));
  state = submitDeclaration(state, 'p0', 0);
  assert.equal(state.phase, 'PLAYING');
  // Play also starts from the player to the right of the dealer
  assert.equal(state.players[state.turnIndex].id, 'p2');
});

test('Legge Ivan revives first dying player(s) with 1 life once per match, with no +1 life bonus', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Jack', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
      { id: 'p3', name: 'Barbossa', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 4, initialCards: 3 }
  );

  // Round 1: p0 gets 3/3 exact (must NOT gain +1 life), p1 and p2 both drop to 0 simultaneously -> both revive with 1 life!
  state = {
    ...state,
    phase: 'TRICK_COMPLETE',
    players: state.players.map((p, idx) => {
      if (idx === 0) return { ...p, lives: 2, hand: [], declaration: 3, tricksWon: 3 };
      if (idx === 1 || idx === 2) return { ...p, lives: 1, hand: [], declaration: 2, tricksWon: 0 };
      return { ...p, lives: 3, hand: [], declaration: 0, tricksWon: 0 };
    }),
  };

  const afterFirst = advanceAfterTrick(state);
  assert.equal(afterFirst.phase, 'ROUND_SUMMARY');
  assert.equal(afterFirst.leggeIvanUsed, true);
  assert.equal(afterFirst.history[0].leggeIvanTriggered, true);

  const p0 = afterFirst.players.find((p) => p.id === 'p0');
  const p1 = afterFirst.players.find((p) => p.id === 'p1');
  const p2 = afterFirst.players.find((p) => p.id === 'p2');
  assert.equal(p0?.lives, 2); // no +1 bonus
  assert.equal(p1?.lives, 1);
  assert.equal(p1?.eliminated, false);
  assert.equal(p2?.lives, 1);
  assert.equal(p2?.eliminated, false);

  const p1Res = afterFirst.history[0].results.find((r) => r.playerId === 'p1');
  assert.equal(p1Res?.revivedByLeggeIvan, true);
  assert.equal(p1Res?.eliminatedNow, false);

  // Round 2: Legge Ivan is already used, so next player reaching 0 lives is permanently eliminated
  const round2State = {
    ...afterFirst,
    roundIndex: 1,
    phase: 'TRICK_COMPLETE' as const,
    players: afterFirst.players.map((p) =>
      p.id === 'p1'
        ? { ...p, hand: [], declaration: 2, tricksWon: 0 }
        : { ...p, hand: [], declaration: 0, tricksWon: 0 }
    ),
  };

  const afterSecond = advanceAfterTrick(round2State);
  const p1Second = afterSecond.players.find((p) => p.id === 'p1');
  const p1SecondRes = afterSecond.history[1].results.find((r) => r.playerId === 'p1');
  assert.equal(afterSecond.history[1].leggeIvanTriggered, false);
  assert.equal(p1Second?.lives, 0);
  assert.equal(p1Second?.eliminated, true);
  assert.equal(p1SecondRes?.revivedByLeggeIvan, false);
  assert.equal(p1SecondRes?.eliminatedNow, true);

  const ivanIds = getLeggeIvanPlayerIds(afterSecond.history);
  assert.equal(ivanIds.has('p1'), true);
  assert.equal(ivanIds.has('p2'), true);
  assert.equal(ivanIds.has('p0'), false);
});

test('1-card blind round allows human player to declare and play their blind card cleanly', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Jack', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 1, initialLives: 3 }
  );
  assert.deepEqual(state.roundSequence, [1]);
  assert.equal(state.players[0].hand.length, 1);

  while (state.phase === 'BIDDING') {
    const actor = state.players[state.turnIndex];
    const bid = actor.isBot ? chooseBotDeclaration(state, actor.id) : 1;
    state = submitDeclaration(state, actor.id, bid);
  }
  assert.equal(state.phase, 'PLAYING');

  while (state.phase === 'PLAYING') {
    const actor = state.players[state.turnIndex];
    const cardId = actor.hand[0].id;
    state = playCard(state, actor.id, cardId, 'max');
  }
  assert.equal(state.phase, 'TRICK_COMPLETE');
  const after = advanceAfterTrick(state);
  assert.ok(after.phase === 'ROUND_SUMMARY' || after.phase === 'GAME_OVER');
});

test('full simulated 3-player Bisca round advances cleanly to ROUND_SUMMARY and next round', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Jack', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3, initialLives: 3 }
  );

  while (state.phase === 'BIDDING') {
    const actor = state.players[state.turnIndex];
    const bid = chooseBotDeclaration(state, actor.id);
    state = submitDeclaration(state, actor.id, bid);
  }
  assert.equal(state.phase, 'PLAYING');

  let safety = 0;
  while (state.phase === 'PLAYING' || state.phase === 'TRICK_COMPLETE') {
    safety++;
    assert.ok(safety < 50);
    if (state.phase === 'PLAYING') {
      const actor = state.players[state.turnIndex];
      const move = chooseBotPlay(state, actor.id);
      state = playCard(state, actor.id, move.cardId, move.aceChoice);
    } else {
      state = advanceAfterTrick(state);
    }
  }

  assert.ok(state.phase === 'ROUND_SUMMARY' || state.phase === 'GAME_OVER');
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].cardsCount, 3);

  if (state.phase === 'ROUND_SUMMARY') {
    const next = startNextRound(state);
    assert.equal(next.roundIndex, 1);
    assert.equal(next.phase, 'BIDDING');
    const alive = next.players.filter((p) => !p.eliminated);
    for (const p of alive) {
      assert.equal(p.hand.length, 2);
    }
  }
});

test('Intermedio and Difficile bots save strong cards on lost tricks, win cheaply when last, and shed high losing cards when full', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Bot', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3, botDifficulty: 'difficile' }
  );

  // 1a) Bot needs 2 tricks, is last to play, table has Re di Coppe (310), bot holds Re di Denari (410), 2 di Denari (402), 3 di Bastoni (103)
  // Must win cheaply with 2 di Denari and KEEP Re di Denari for the 2nd trick!
  const cheapWinState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 1,
    tableTrick: [
      { playerId: 'p0', card: { id: 'coppe-10', suit: 'coppe' as const, rank: 10 as const } },
      { playerId: 'p2', card: { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const } },
    ],
    players: base.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            declaration: 2,
            tricksWon: 0,
            hand: [
              { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
              { id: 'denari-2', suit: 'denari' as const, rank: 2 as const },
              { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const },
            ],
          }
        : p
    ),
  };
  assert.equal(chooseBotPlay(cheapWinState, 'p1').cardId, 'denari-2');

  // 1b) If bot only needs 1 trick total, winning with Re di Denari sheds the trap card so 2 di Denari can lose safely later
  const shedTrapWinState = {
    ...cheapWinState,
    players: cheapWinState.players.map((p, idx) =>
      idx === 1 ? { ...p, declaration: 1, tricksWon: 0 } : p
    ),
  };
  assert.equal(chooseBotPlay(shedTrapWinState, 'p1').cardId, 'denari-10');

  // 2) Bot needs tricks, table has Asso di Denari MAX (10000) which cannot be beaten -> must dump weakest card (3 di Bastoni), NOT Re di Denari!
  const lostTrickState = {
    ...cheapWinState,
    tableTrick: [
      {
        playerId: 'p0',
        card: { id: 'denari-1', suit: 'denari' as const, rank: 1 as const },
        aceChoice: 'max' as const,
      },
      { playerId: 'p2', card: { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const } },
    ],
  };
  assert.equal(chooseBotPlay(lostTrickState, 'p1').cardId, 'bastoni-3');

  // 3) Bot is already full (tricksWon == declared == 1) and table has Re di Denari (410) -> sheds its highest dangerous card (7 di Denari) safely underneath!
  const shedDangerState = {
    ...cheapWinState,
    tableTrick: [
      { playerId: 'p0', card: { id: 'denari-10', suit: 'denari' as const, rank: 10 as const } },
      { playerId: 'p2', card: { id: 'spade-4', suit: 'spade' as const, rank: 4 as const } },
    ],
    players: base.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            declaration: 1,
            tricksWon: 1,
            hand: [
              { id: 'denari-7', suit: 'denari' as const, rank: 7 as const },
              { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
            ],
          }
        : p
    ),
  };
  assert.equal(chooseBotPlay(shedDangerState, 'p1').cardId, 'denari-7');

  // 4) Difficile blind 1-card round: opponent has Re di Denari -> bid 0; opponents have 2 and 3 di Bastoni -> bid 1
  const blindLoseState = {
    ...base,
    roundSequence: [1],
    roundIndex: 0,
    phase: 'BIDDING' as const,
    turnIndex: 1,
    players: base.players.map((p, idx) => {
      if (idx === 0) return { ...p, hand: [{ id: 'denari-10', suit: 'denari' as const, rank: 10 as const }] };
      if (idx === 1) return { ...p, hand: [{ id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const }] };
      return { ...p, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] };
    }),
  };
  assert.equal(chooseBotDeclaration(blindLoseState, 'p1'), 0);

  const blindWinState = {
    ...blindLoseState,
    players: base.players.map((p, idx) => {
      if (idx === 0) return { ...p, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }] };
      if (idx === 1) return { ...p, hand: [{ id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const }] };
      return { ...p, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] };
    }),
  };
  assert.equal(chooseBotDeclaration(blindWinState, 'p1'), 1);
});

test('Intermedio and Difficile adapt declarations and plays to opponent bids and needs', () => {
  // 1) In blind 1-card round, if opponent holding Asso di Denari declared 0, Intermedio also recognizes MIN threat
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Bot', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 1, botDifficulty: 'intermedio' }
  );

  const blindAceZeroState = {
    ...base,
    roundSequence: [1],
    roundIndex: 0,
    phase: 'BIDDING' as const,
    turnIndex: 1,
    players: base.players.map((p, idx) => {
      if (idx === 0) {
        return {
          ...p,
          declaration: 0,
          hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }],
        };
      }
      if (idx === 1) {
        return {
          ...p,
          hand: [{ id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const }],
        };
      }
      return {
        ...p,
        declaration: 0,
        hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }],
      };
    }),
  };
  assert.equal(chooseBotDeclaration(blindAceZeroState, 'p1'), 1);

  // 2) Following a trick (counter-clockwise: p2 -> p1 -> p0) when bot needs 2 tricks from [Re di Denari, 6 di Spade] against 4 di Bastoni:
  // Intermedio wins cheaply with 6 di Spade instead of overkilling with Re di Denari!
  const playBase = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Bot', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 2, botDifficulty: 'intermedio' }
  );
  const cheapWhenTrailingFull = {
    ...playBase,
    phase: 'PLAYING' as const,
    turnIndex: 1,
    tableTrick: [
      { playerId: 'p2', card: { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const } },
    ],
    players: playBase.players.map((p, idx) => {
      if (idx === 0) {
        return {
          ...p,
          declaration: 0,
          tricksWon: 0,
          hand: [
            { id: 'coppe-2', suit: 'coppe' as const, rank: 2 as const },
            { id: 'spade-2', suit: 'spade' as const, rank: 2 as const },
          ],
        };
      }
      if (idx === 1) {
        return {
          ...p,
          declaration: 2,
          tricksWon: 0,
          hand: [
            { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
            { id: 'spade-6', suit: 'spade' as const, rank: 6 as const },
          ],
        };
      }
      return {
        ...p,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }],
      };
    }),
  };
  assert.equal(chooseBotPlay(cheapWhenTrailingFull, 'p1').cardId, 'spade-6');
});

test('RL bidding accounts for trap vs escape hands, cards in play, and playedInRound card counting', () => {
  const base4p = createMatch(
    [
      { id: 'p0', name: 'A', isBot: true },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
      { id: 'p3', name: 'D', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 5, botDifficulty: 'difficile' }
  );

  // Trap hand with zero low Bastoni/Spade escapes forces a higher bid than an escape-rich hand
  const trapState = {
    ...base4p,
    phase: 'BIDDING' as const,
    turnIndex: 1,
    players: base4p.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            hand: [
              { id: 'denari-9', suit: 'denari' as const, rank: 9 as const },
              { id: 'coppe-10', suit: 'coppe' as const, rank: 10 as const },
              { id: 'spade-9', suit: 'spade' as const, rank: 9 as const },
              { id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const },
              { id: 'denari-3', suit: 'denari' as const, rank: 3 as const },
            ],
          }
        : p
    ),
  };

  const escapeState = {
    ...base4p,
    phase: 'BIDDING' as const,
    turnIndex: 1,
    players: base4p.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            hand: [
              { id: 'denari-9', suit: 'denari' as const, rank: 9 as const },
              { id: 'coppe-10', suit: 'coppe' as const, rank: 10 as const },
              { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
              { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const },
              { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const },
            ],
          }
        : { ...p, declaration: 1 }
    ),
  };

  const trapBid = chooseBotDeclaration(trapState, 'p1');
  const escapeBid = chooseBotDeclaration(escapeState, 'p1');
  assert.ok(trapBid > escapeBid, `Expected trapBid (${trapBid}) > escapeBid (${escapeBid})`);

  // Sparse 2p table vs dense 6p table with identical medium hand
  const medHand = [
    { id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const },
    { id: 'spade-7', suit: 'spade' as const, rank: 7 as const },
    { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const },
    { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
  ];
  const sparse2p = createMatch(
    [
      { id: 'p0', name: 'A', isBot: true },
      { id: 'p1', name: 'B', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 4, botDifficulty: 'intermedio' }
  );
  const dense6p = createMatch(
    [
      { id: 'p0', name: 'A', isBot: true },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
      { id: 'p3', name: 'D', isBot: true },
      { id: 'p4', name: 'E', isBot: true },
      { id: 'p5', name: 'F', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 4, botDifficulty: 'intermedio' }
  );
  const sparseBid = chooseBotDeclaration(
    { ...sparse2p, phase: 'BIDDING', turnIndex: 1, players: sparse2p.players.map((p, i) => (i === 1 ? { ...p, hand: medHand } : p)) },
    'p1'
  );
  const denseBid = chooseBotDeclaration(
    { ...dense6p, phase: 'BIDDING', turnIndex: 1, players: dense6p.players.map((p, i) => (i === 1 ? { ...p, hand: medHand } : p)) },
    'p1'
  );
  assert.ok(sparseBid >= denseBid, `Expected sparseBid (${sparseBid}) >= denseBid (${denseBid})`);

  // Card-counting check: Asso di Denari and Re di Denari already played in round -> Cavallo di Denari (9) is unstoppable master;
  // when bot needs 1 trick out of 2 ([denari-9, spade-8]) against coppe-4 on table, bot sheds spade-8 underneath and guarantees Trick 2 with counted master denari-9
  const countedBase = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Bot', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3, botDifficulty: 'difficile' }
  );
  const countedState = {
    ...countedBase,
    phase: 'PLAYING' as const,
    turnIndex: 1,
    playedInRound: [
      { id: 'denari-1', suit: 'denari' as const, rank: 1 as const },
      { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
    ],
    tableTrick: [
      { playerId: 'p0', card: { id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const } },
      { playerId: 'p2', card: { id: 'spade-3', suit: 'spade' as const, rank: 3 as const } },
    ],
    players: countedBase.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            declaration: 1,
            tricksWon: 0,
            hand: [
              { id: 'denari-9', suit: 'denari' as const, rank: 9 as const },
              { id: 'spade-8', suit: 'spade' as const, rank: 8 as const },
            ],
          }
        : { ...p, declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const }] }
    ),
  };
  assert.equal(chooseBotPlay(countedState, 'p1').cardId, 'spade-8');
});

test('convertPlayerToBot transfers human seat cleanly and computeMatchStandings assigns new pirate awards', () => {
  let state = createMatch(
    [
      { id: 'u1', name: 'Marco', isBot: false },
      { id: 'u2', name: 'Luca', isBot: false },
      { id: 'b1', name: 'Jack', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3 }
  );

  state = convertPlayerToBot(state, 'u2');
  assert.equal(state.players.find((p) => p.id === 'u2')?.isBot, true);
  assert.equal(state.players.find((p) => p.id === 'u1')?.isBot, false);

  const finished = {
    ...state,
    phase: 'GAME_OVER' as const,
    winnerIds: ['u1'],
    players: [
      { ...state.players[0], lives: 2, eliminated: false },
      { ...state.players[1], lives: 0, eliminated: true },
      { ...state.players[2], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: true,
        results: [
          { playerId: 'u1', name: 'Marco', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'u2', name: 'Luca', declared: 3, won: 1, livesDelta: -2, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: true },
          { playerId: 'b1', name: 'Jack', declared: 0, won: 1, livesDelta: -1, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'u1', name: 'Marco', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'u2', name: 'Luca', declared: 2, won: 0, livesDelta: -2, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
          { playerId: 'b1', name: 'Jack', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
    awardEvents: [
      { kind: 'attonnato' as const, playerId: 'u2', roundNumber: 1 },
      { kind: 'serpente' as const, playerId: 'u1', roundNumber: 1 },
      { kind: 'piccionato' as const, playerId: 'b1', roundNumber: 2 },
      { kind: 'marraffa' as const, playerId: 'u1', roundNumber: 2 },
    ],
  };

  const standings = computeMatchStandings(finished);
  assert.equal(standings[0].playerId, 'u1');
  assert.ok(standings[0].awards.some((a) => a.id === 're_dei_pirati'));
  assert.ok(standings[0].awards.some((a) => a.id === 'divinita'));
  assert.ok(standings[0].awards.some((a) => a.id === 'serpiente'));
  assert.ok(standings[0].awards.some((a) => a.id === 'marraffa'));
  assert.ok(!standings[0].awards.some((a) => a.id === 'miracolato'));

  const luca = standings.find((s) => s.playerId === 'u2');
  assert.ok(luca?.awards.some((a) => a.id === 'kamikaze'));
  assert.ok(luca?.awards.some((a) => a.id === 'attonnato'));
  assert.ok(luca?.awards.some((a) => a.id === 'ivano'));
  assert.ok(luca?.awards.some((a) => a.id === 'termopili'));
  assert.ok(!luca?.awards.some((a) => a.id === 'miracolato'));
  assert.ok(!luca?.awards.some((a) => a.id === 'vile'));

  const jack = standings.find((s) => s.playerId === 'b1');
  assert.ok(jack?.awards.some((a) => a.id === 'piccionato'));
  assert.ok(jack?.awards.some((a) => a.id === 'vile'));
  assert.ok(!jack?.awards.some((a) => a.id === 'ivano'));

  // Winner revived by Legge Ivan earns Miracolato instead of Re dei Pirati (and never Divinità)
  const miracleWin = {
    ...finished,
    winnerIds: ['u2'],
    players: [
      { ...state.players[0], lives: 0, eliminated: true },
      { ...state.players[1], lives: 1, eliminated: false },
      { ...state.players[2], lives: 0, eliminated: true },
    ],
  };
  const miracleStandings = computeMatchStandings(miracleWin);
  const miracleLuca = miracleStandings.find((s) => s.playerId === 'u2');
  assert.ok(miracleLuca?.awards.some((a) => a.id === 'miracolato'));
  assert.ok(!miracleLuca?.awards.some((a) => a.id === 're_dei_pirati'));
  assert.ok(!miracleLuca?.awards.some((a) => a.id === 'divinita'));

  assert.equal(PIRATE_AWARD_DEFINITIONS.length, 12);
  assert.deepEqual(
    PIRATE_AWARD_DEFINITIONS.map((d) => d.id),
    [
      're_dei_pirati',
      'divinita',
      'attonnato',
      'piccionato',
      'serpiente',
      'marraffa',
      'kamikaze',
      'vile',
      'miracolato',
      'ivano',
      'all_in',
      'termopili',
    ]
  );
  for (const def of PIRATE_AWARD_DEFINITIONS) {
    assert.ok(def.label.length > 0 && def.description.length > 0);
    assert.ok(!def.description.toLowerCase().includes('fregat'));
  }
  assert.equal(
    PIRATE_AWARD_DEFINITIONS.find((d) => d.id === 'attonnato')?.description,
    "Beffato dalla carta immediatamente superiore o inferiore oppure da un'altra se tutte le carte intermedie sono già state giocate nel round."
  );
});

test('Divinità, All-In, Termopili, and Marraffa badges enforce their exact conditions', () => {
  // 1) Divinità: requires winning with 0 lives lost AND initialLives >= 2
  const oneLifeBase = createMatch(
    [
      { id: 'p1', name: 'Uno', isBot: false },
      { id: 'p2', name: 'Due', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 1, initialCards: 3 }
  );
  const oneLifeStandings = computeMatchStandings({
    ...oneLifeBase,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: [
      { ...oneLifeBase.players[0], lives: 1, eliminated: false },
      { ...oneLifeBase.players[1], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'p1', name: 'Uno', declared: 3, won: 3, livesDelta: 0, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Due', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
  });
  const p1OneLife = oneLifeStandings.find((s) => s.playerId === 'p1')!;
  assert.ok(p1OneLife.awards.some((a) => a.id === 're_dei_pirati'));
  assert.ok(!p1OneLife.awards.some((a) => a.id === 'divinita'), 'Divinità must not apply in 1-life matches');
  assert.ok(p1OneLife.awards.some((a) => a.id === 'all_in'), '3/3 in a 3-card hand earns All-In');

  // 2) Divinità with 3 initial lives: lost 1 life then healed via Bonus Balù -> NO Divinità!
  const threeLifeBase = createMatch(
    [
      { id: 'p1', name: 'Uno', isBot: false },
      { id: 'p2', name: 'Due', isBot: false },
      { id: 'p3', name: 'Tre', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 3, bonusLifeOnBlindWin: true }
  );
  const healedStandings = computeMatchStandings({
    ...threeLifeBase,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: [
      { ...threeLifeBase.players[0], lives: 3, eliminated: false },
      { ...threeLifeBase.players[1], lives: 0, eliminated: true },
      { ...threeLifeBase.players[2], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'p1', name: 'Uno', declared: 2, won: 1, livesDelta: -1, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Due', declared: 0, won: 2, livesDelta: -2, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p3', name: 'Tre', declared: 0, won: 0, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          // 2/2 in a 2-card hand does NOT earn All-In (requires >= 3 cards)
          { playerId: 'p1', name: 'Uno', declared: 2, won: 2, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Due', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
          { playerId: 'p3', name: 'Tre', declared: 3, won: 0, livesDelta: -3, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 3,
        cardsCount: 1,
        isBlind: true,
        leggeIvanTriggered: false,
        blindBonusTriggered: true,
        results: [
          { playerId: 'p1', name: 'Uno', declared: 1, won: 1, livesDelta: 1, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false, bonusLifeByBlindWin: true },
        ],
      },
    ],
  });
  const p1Healed = healedStandings.find((s) => s.playerId === 'p1')!;
  const p2Term = healedStandings.find((s) => s.playerId === 'p2')!;
  const p3Term = healedStandings.find((s) => s.playerId === 'p3')!;
  assert.ok(!p1Healed.awards.some((a) => a.id === 'divinita'), 'losing a life earlier disqualifies Divinità even after Bonus Balù');
  assert.ok(!p1Healed.awards.some((a) => a.id === 'all_in'), '2/2 in a 2-card hand must NOT award All-In');
  assert.ok(!p1Healed.awards.some((a) => a.id === 'termopili'), 'losing only 1 life in a round must NOT award Termopili');
  assert.equal(p2Term.awards.find((a) => a.id === 'termopili')?.count, 1, 'losing 2 lives in one round awards Termopili');
  assert.equal(p3Term.awards.find((a) => a.id === 'termopili')?.count, 1, 'losing 3 lives in one round awards Termopili');

  // 3) Marraffa requires killer losing 0 lives in the round (same rule as Serpiente)
  const marraffaKillerLost = computeMatchStandings({
    ...threeLifeBase,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'p1', name: 'Uno', declared: 2, won: 1, livesDelta: -1, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Due', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
          { playerId: 'p3', name: 'Tre', declared: 1, won: 2, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
    awardEvents: [
      { kind: 'piccionato', playerId: 'p2', roundNumber: 1, direction: 'up' },
      { kind: 'marraffa', playerId: 'p1', roundNumber: 1, direction: 'up', targetPlayerId: 'p2' },
    ],
  });
  assert.equal(
    marraffaKillerLost.find((s) => s.playerId === 'p1')?.awards.some((a) => a.id === 'marraffa'),
    false,
    'Marraffa must NOT be awarded if killer lost lives in that round'
  );
  assert.equal(
    marraffaKillerLost.find((s) => s.playerId === 'p2')?.awards.some((a) => a.id === 'piccionato'),
    true
  );
});

test('playCard records Attonnato, Piccionato, and Serpiente events for upward and downward traps', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: false },
      { id: 'p2', name: 'C', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 2 }
  );

  // 1) Upward Attonnato: p2 wants tricks, throws 8 di Denari; p1 wins with 9 di Denari
  const upAttonnatoState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-8', suit: 'denari' as const, rank: 8 as const }] },
    ],
  };
  let s1 = playCard(upAttonnatoState, 'p0', 'bastoni-5');
  s1 = playCard(s1, 'p2', 'denari-8');
  s1 = playCard(s1, 'p1', 'denari-9');
  assert.ok(s1.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'));
  assert.ok(s1.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'));

  // 2) Downward Attonnato: p2 does NOT want tricks (0/0), throws 2 di Bastoni; p1 ducks under with Asso di Bastoni, forcing p2 to win
  const downAttonnatoState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[1], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-1', suit: 'bastoni' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] },
    ],
  };
  let s2 = playCard(downAttonnatoState, 'p0', 'denari-1', 'min');
  s2 = playCard(s2, 'p2', 'bastoni-2');
  s2 = playCard(s2, 'p1', 'bastoni-1');
  assert.ok(s2.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'));
  assert.ok(s2.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'));

  // 3) Upward & Downward Piccionato:
  // Upward: p2 wants trick, plays 10 di Denari -> beaten by p1's Asso di Denari (MAX)
  const upPicState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-10', suit: 'denari' as const, rank: 10 as const }] },
    ],
  };
  let s3 = playCard(upPicState, 'p0', 'coppe-4');
  s3 = playCard(s3, 'p2', 'denari-10');
  s3 = playCard(s3, 'p1', 'denari-1', 'max');
  assert.ok(s3.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p2'));
  assert.ok(s3.awardEvents?.some((e) => e.kind === 'marraffa' && e.playerId === 'p1'));
  assert.equal(s3.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'), false);

  // Downward: 2 survivors left (p0 eliminated); p2 does NOT want trick, plays Asso di Bastoni -> forced to win by p1's Asso di Denari (MIN)
  const downPicState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 2,
    players: [
      { ...base.players[0], eliminated: true, hand: [] },
      { ...base.players[1], declaration: 0, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-1', suit: 'bastoni' as const, rank: 1 as const }] },
    ],
  };
  let s4 = playCard(downPicState, 'p2', 'bastoni-1');
  s4 = playCard(s4, 'p1', 'denari-1', 'min');
  assert.ok(s4.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p2'));
  assert.ok(s4.awardEvents?.some((e) => e.kind === 'marraffa' && e.playerId === 'p1'));
  assert.equal(s4.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'), false);

  // 4) Generalized Attonnato across suits (10 di Coppe beaten by 2 di Denari) + requires losing a life in advanceAfterTrick
  const genLostState = {
    ...base,
    roundSequence: [1, 1, 1],
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-2', suit: 'denari' as const, rank: 2 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-10', suit: 'coppe' as const, rank: 10 as const }] },
    ],
  };
  let s5 = playCard(genLostState, 'p0', 'bastoni-4');
  s5 = playCard(s5, 'p2', 'coppe-10');
  s5 = playCard(s5, 'p1', 'denari-2');
  const afterLost = advanceAfterTrick(s5);
  assert.ok(afterLost.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'));

  // If victim was beaten by next card up in trick 1 of 2, but still hit 1/1 (livesDelta === 0) on trick 2, Attonnato is NOT awarded
  const twoCardSalvo = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }, { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const }, { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const }, { id: 'denari-10', suit: 'denari' as const, rank: 10 as const }] },
    ],
  };
  let s6 = playCard(twoCardSalvo, 'p0', 'bastoni-2');
  s6 = playCard(s6, 'p2', 'coppe-5');
  s6 = playCard(s6, 'p1', 'coppe-6');
  s6 = advanceAfterTrick(s6);
  s6 = playCard(s6, 'p1', 'bastoni-4');
  s6 = playCard(s6, 'p0', 'bastoni-3');
  s6 = playCard(s6, 'p2', 'denari-10');
  const afterSalvo = advanceAfterTrick(s6);
  assert.ok(!afterSalvo.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'));
});

test('computeRoundSummaryRows orders players by remaining lives and scales ranks on ties', () => {
  const rows = computeRoundSummaryRows([
    { playerId: 'a', name: 'Davy', declared: 2, won: 0, livesDelta: -2, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
    { playerId: 'b', name: 'Jack', declared: 1, won: 1, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
    { playerId: 'c', name: 'Capitano', declared: 2, won: 1, livesDelta: -1, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
    { playerId: 'd', name: 'Barbossa', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
  ]);
  assert.deepEqual(
    rows.map((r) => ({ name: r.result.name, rank: r.rank, lives: r.result.livesAfter })),
    [
      { name: 'Jack', rank: 1, lives: 3 },
      { name: 'Barbossa', rank: 2, lives: 2 },
      { name: 'Capitano', rank: 2, lives: 2 },
      { name: 'Davy', rank: 4, lives: 1 },
    ]
  );
});

test('Intermedio and Difficile bots do not blindly throw their highest card on leads or partial follows', () => {
  for (const diff of ['intermedio', 'difficile'] as const) {
    const base = createMatch(
      [
        { id: 'p0', name: 'A', isBot: false },
        { id: 'p1', name: 'Bot', isBot: true },
        { id: 'p2', name: 'C', isBot: true },
        { id: 'p3', name: 'D', isBot: true },
      ],
      { ...DEFAULT_BISCA_RULES, initialCards: 4, botDifficulty: diff }
    );

    // Leading Trick 1 of 4 with declaration 1 and holding Re di Denari + weaker cards:
    // smart bots bait/conserve rather than slamming Re di Denari on Trick 1
    const leadState = {
      ...base,
      phase: 'PLAYING' as const,
      turnIndex: 1,
      tableTrick: [],
      players: base.players.map((p, idx) =>
        idx === 1
          ? {
              ...p,
              declaration: 1,
              tricksWon: 0,
              hand: [
                { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
                { id: 'coppe-9', suit: 'coppe' as const, rank: 9 as const },
                { id: 'spade-4', suit: 'spade' as const, rank: 4 as const },
                { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
              ],
            }
          : { ...p, declaration: 1, tricksWon: 0 }
      ),
    };
    const leadMove = chooseBotPlay(leadState, 'p1');
    assert.notEqual(leadMove.cardId, 'denari-10');

    // Following on Trick 1 of 3 with spade-5 on table and needing 2 tricks:
    // smart bots do not blindly burn denari-10 when coppe-9 or bastoni-2 preserves a 2-trick line
    const followState = {
      ...base,
      roundSequence: [3, 2, 1],
      phase: 'PLAYING' as const,
      turnIndex: 1,
      tableTrick: [
        { playerId: 'p2', card: { id: 'spade-5', suit: 'spade' as const, rank: 5 as const } },
      ],
      players: base.players.map((p, idx) =>
        idx === 1
          ? {
              ...p,
              declaration: 2,
              tricksWon: 0,
              hand: [
                { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
                { id: 'coppe-9', suit: 'coppe' as const, rank: 9 as const },
                { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
              ],
            }
          : { ...p, declaration: 1, tricksWon: 0 }
      ),
    };
    const followMove = chooseBotPlay(followState, 'p1');
    assert.notEqual(followMove.cardId, 'denari-10');
  }
});

test('Ivano badge is NOT awarded if another player is eliminated earlier after Legge Ivan', async () => {
  const { pickHomepageShowcaseCards } = await import('../../data/deck');

  const state = createMatch(
    [
      { id: 'u1', name: 'Marco', isBot: false },
      { id: 'u2', name: 'Luca', isBot: false },
      { id: 'b1', name: 'Jack', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3 }
  );

  // Luca uses Legge Ivan in Round 1, Jack dies first in Round 2, Luca dies in Round 3 -> Luca must NOT get Ivano
  const finished = {
    ...state,
    phase: 'GAME_OVER' as const,
    winnerIds: ['u1'],
    players: [
      { ...state.players[0], lives: 2, eliminated: false },
      { ...state.players[1], lives: 0, eliminated: true },
      { ...state.players[2], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: true,
        results: [
          { playerId: 'u1', name: 'Marco', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'u2', name: 'Luca', declared: 3, won: 1, livesDelta: -2, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: true },
          { playerId: 'b1', name: 'Jack', declared: 0, won: 0, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'u1', name: 'Marco', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'u2', name: 'Luca', declared: 1, won: 1, livesDelta: 0, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'b1', name: 'Jack', declared: 2, won: 0, livesDelta: -2, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 3,
        cardsCount: 1,
        isBlind: true,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'u1', name: 'Marco', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'u2', name: 'Luca', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
  };

  const standings = computeMatchStandings(finished);
  const luca = standings.find((s) => s.playerId === 'u2');
  assert.ok(!luca?.awards.some((a) => a.id === 'ivano'));

  // Homepage showcase picks 4 distinct items from card back, aces, and figures
  for (let i = 0; i < 10; i++) {
    const picked = pickHomepageShowcaseCards();
    assert.equal(picked.length, 4);
    const keys = new Set(picked.map((item) => item.key));
    assert.equal(keys.size, 4);
    for (const item of picked) {
      if (item.kind === 'card') {
        assert.ok(item.rank === 1 || item.rank >= 8);
      }
    }
  }
});

test('advanceAfterTrick resolves trick winner from tableTrick even when lastTrickWinnerId is null', () => {
  let match = createMatch(
    [
      { id: 'p0', name: 'Host', isBot: false },
      { id: 'p1', name: 'Mike', isBot: false },
      { id: 'p2', name: 'Clod', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 },
    () => 0.2
  );
  match = submitDeclaration(match, 'p2', 1);
  match = submitDeclaration(match, 'p1', 1);
  match = submitDeclaration(match, 'p0', 0);

  // Give deterministic trick cards so p1 wins with Re di Denari
  match = {
    ...match,
    players: [
      { ...match.players[0], hand: [{ id: 'bastoni-2', suit: 'bastoni', rank: 2 }, ...match.players[0].hand.slice(1)] },
      { ...match.players[1], hand: [{ id: 'denari-10', suit: 'denari', rank: 10 }, ...match.players[1].hand.slice(1)] },
      { ...match.players[2], hand: [{ id: 'coppe-5', suit: 'coppe', rank: 5 }, ...match.players[2].hand.slice(1)] },
    ],
  };

  match = playCard(match, 'p2', 'coppe-5');
  match = playCard(match, 'p1', 'denari-10');
  match = playCard(match, 'p0', 'bastoni-2');
  assert.equal(match.phase, 'TRICK_COMPLETE');

  const cleared = advanceAfterTrick({
    ...match,
    lastTrickWinnerId: null,
    lastTrickMessage: null,
  });
  assert.equal(cleared.phase, 'PLAYING');
  assert.equal(cleared.leadPlayerIndex, 1);
  assert.equal(cleared.turnIndex, 1);
  assert.equal(cleared.lastTrickWinnerId, null);
  assert.equal(cleared.lastTrickMessage, null);
});

test('createMatch randomizes seating order and initial dealer while preserving counterclockwise turn rotation', () => {
  const specs = [
    { id: 'p0', name: 'Zero', isBot: false },
    { id: 'p1', name: 'Uno', isBot: true },
    { id: 'p2', name: 'Due', isBot: true },
    { id: 'p3', name: 'Tre', isBot: true },
  ];

  // Deterministic sequence that produces both a non-identity shuffle and a non-zero dealer
  const vals = [0.1, 0.7, 0.2, 0.65, 0.4, 0.9, 0.15];
  let idx = 0;
  const fakeRng = () => {
    const v = vals[idx % vals.length];
    idx += 1;
    return v;
  };

  const match = createMatch(specs, DEFAULT_BISCA_RULES, fakeRng, {
    randomizeSeating: true,
    randomizeDealer: true,
  });

  assert.equal(match.players.length, 4);
  assert.deepEqual(
    new Set(match.players.map((p) => p.id)),
    new Set(['p0', 'p1', 'p2', 'p3'])
  );
  assert.notDeepEqual(
    match.players.map((p) => p.id),
    ['p0', 'p1', 'p2', 'p3']
  );
  assert.ok(match.dealerIndex > 0 && match.dealerIndex < 4);
  const expectedFirstSpeaker = (match.dealerIndex - 1 + 4) % 4;
  assert.equal(match.turnIndex, expectedFirstSpeaker);
  assert.equal(match.leadPlayerIndex, expectedFirstSpeaker);
});

test('1-life match disables Legge Ivan and eliminates losing players immediately', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Jack', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 1, initialCards: 3 }
  );

  state = {
    ...state,
    phase: 'TRICK_COMPLETE',
    players: state.players.map((p, idx) =>
      idx === 1
        ? { ...p, lives: 1, hand: [], declaration: 2, tricksWon: 0 }
        : { ...p, lives: 1, hand: [], declaration: 0, tricksWon: 0 }
    ),
  };

  const after = advanceAfterTrick(state);
  const p1 = after.players.find((p) => p.id === 'p1');
  const p1Res = after.history[0].results.find((r) => r.playerId === 'p1');
  assert.equal(after.leggeIvanUsed, false);
  assert.equal(after.history[0].leggeIvanTriggered, false);
  assert.equal(p1?.lives, 0);
  assert.equal(p1?.eliminated, true);
  assert.equal(p1Res?.revivedByLeggeIvan, false);
  assert.equal(p1Res?.eliminatedNow, true);
});

test('bidding, play, and next dealer always advance counterclockwise regardless of initial dealerIndex', () => {
  const specs = [
    { id: 'p0', name: 'Seat0', isBot: false },
    { id: 'p1', name: 'Seat1', isBot: true },
    { id: 'p2', name: 'Seat2', isBot: true },
    { id: 'p3', name: 'Seat3', isBot: true },
  ];

  // Test every possible initial dealer seat 0..3
  for (let startDealer = 0; startDealer < 4; startDealer++) {
    let state = createMatch(specs, { ...DEFAULT_BISCA_RULES, initialCards: 3 });
    const firstTurn = (startDealer - 1 + 4) % 4;
    state = {
      ...state,
      dealerIndex: startDealer,
      turnIndex: firstTurn,
      leadPlayerIndex: firstTurn,
    };

    const bidOrder: string[] = [];
    for (let step = 0; step < 4; step++) {
      const actor = state.players[state.turnIndex];
      bidOrder.push(actor.id);
      const forbidden = getForbiddenDeclaration(state, state.turnIndex);
      const bid = forbidden === 0 ? 1 : 0;
      state = submitDeclaration(state, actor.id, bid);
    }

    const expectedOrder = [1, 2, 3, 4].map((offset) => `p${(startDealer - offset + 4) % 4}`);
    assert.deepEqual(bidOrder, expectedOrder);
    assert.equal(state.phase, 'PLAYING');
    assert.equal(state.turnIndex, firstTurn);
    assert.equal(state.leadPlayerIndex, firstTurn);

    const trickPlayOrder: string[] = [];
    for (let step = 0; step < 4; step++) {
      const actor = state.players[state.turnIndex];
      trickPlayOrder.push(actor.id);
      state = playCard(state, actor.id, actor.hand[0].id, 'max');
    }
    assert.deepEqual(trickPlayOrder, expectedOrder);
    assert.equal(state.phase, 'TRICK_COMPLETE');
  }
});

test('lobby card options and max cards clamp cleanly across 3..8 players', () => {
  assert.equal(getMaxCardsForCrew(4), 10);
  assert.equal(getMaxCardsForCrew(5), 8);
  assert.equal(getMaxCardsForCrew(6), 6);
  assert.equal(getMaxCardsForCrew(7), 5);
  assert.equal(getMaxCardsForCrew(8), 5);

  assert.deepEqual(getLobbyCardOptions(5), [3, 4, 5, 8]);
  assert.deepEqual(getLobbyCardOptions(6), [3, 4, 5, 6]);
  assert.deepEqual(getLobbyCardOptions(7), [3, 4, 5, 8]);
  assert.deepEqual(getLobbyCardOptions(8), [3, 4, 5, 8]);

  assert.equal(getEffectiveInitialCards(8, 5), 8);
  assert.equal(getEffectiveInitialCards(8, 6), 6);
  assert.equal(getEffectiveInitialCards(6, 7), 5);
  assert.equal(getEffectiveInitialCards(8, 8), 5);
});

test('computeBidBalanceInfo computes exact +X/-X delta and total cards in play after dealer declares', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Jack', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
      { id: 'p3', name: 'Barbossa', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 5 }
  );

  // Force declarations 1, 2, 2, 1 (sum = 6 on 5-card round -> delta = +1, totalCardsInPlay = 20)
  state = submitDeclaration(state, state.players[state.turnIndex].id, 1);
  state = submitDeclaration(state, state.players[state.turnIndex].id, 2);
  state = submitDeclaration(state, state.players[state.turnIndex].id, 2);
  state = submitDeclaration(state, state.players[state.turnIndex].id, 1);
  assert.equal(state.phase, 'PLAYING');

  const overInfo = computeBidBalanceInfo(state);
  assert.deepEqual(overInfo, {
    cardsCount: 5,
    totalDeclared: 6,
    delta: 1,
    aliveCount: 4,
    totalCardsInPlay: 20,
  });

  // Underbid check: 0, 1, 1, 1 (sum = 3 on 5-card round -> delta = -2)
  const underState = {
    ...state,
    players: state.players.map((p, idx) => ({ ...p, declaration: idx === 0 ? 0 : 1 })),
  };
  const underInfo = computeBidBalanceInfo(underState);
  assert.equal(underInfo.delta, -2);
  assert.equal(underInfo.totalCardsInPlay, 20);
});

test('buildRandomizedBotRoster replaces Tia Dalma/Elizabeth/Barbanera and keeps Pintel & Ragetti adjacent', async () => {
  const { BOT_CREW_ROSTER, buildRandomizedBotRoster } = await import('../../data/deck');
  const names = BOT_CREW_ROSTER.map((b) => b.name);

  assert.equal(BOT_CREW_ROSTER.length, 7);
  assert.ok(names.includes('Cotton'));
  assert.ok(names.includes('Pintel'));
  assert.ok(names.includes('Ragetti'));
  assert.equal(BOT_CREW_ROSTER.find((b) => b.name === 'Pintel')?.avatarTitle, 'Mozzo Panzone');
  assert.equal(BOT_CREW_ROSTER.find((b) => b.name === 'Ragetti')?.avatarTitle, 'Occhio di Falco');
  assert.equal(BOT_CREW_ROSTER.find((b) => b.name === 'Cotton')?.avatarTitle, 'Pappagallo');
  assert.ok(!names.includes('Tia Dalma'));
  assert.ok(!names.includes('Elizabeth Swann'));
  assert.ok(!names.includes('Barbanera'));

  for (let trial = 0; trial < 40; trial++) {
    const roster = buildRandomizedBotRoster();
    assert.equal(roster.length, 7);
    const pintelIdx = roster.findIndex((b) => b.name === 'Pintel');
    const ragettiIdx = roster.findIndex((b) => b.name === 'Ragetti');
    assert.ok(pintelIdx >= 0 && ragettiIdx >= 0);
    assert.equal(Math.abs(pintelIdx - ragettiIdx), 1);
  }
});

test('bonusLifeOnBlindWin grants +1 life capped at initialLives when declaring 1 and winning 1 with 4+ active players, and disables with <= 3 alive players', () => {
  assert.equal(DEFAULT_BISCA_RULES.bonusLifeOnBlindWin, false);

  const mkBlindEndState = (
    rulesOverride: Partial<typeof DEFAULT_BISCA_RULES>,
    p1Lives: number,
    p1Declared: number,
    p1Won: number,
    options?: { playerCount?: 2 | 3 | 4; fourthEliminated?: boolean }
  ) => {
    const count = options?.playerCount ?? 4;
    const fullRoster = [
      { id: 'p1', name: 'Jack', isBot: false },
      { id: 'p2', name: 'Barbossa', isBot: true },
      { id: 'p3', name: 'Gibbs', isBot: true },
      { id: 'p4', name: 'Will', isBot: true },
    ];
    const roster = fullRoster.slice(0, count);
    const base = createMatch(roster, {
      ...DEFAULT_BISCA_RULES,
      initialLives: 3,
      initialCards: 1,
      ...rulesOverride,
    });
    return {
      ...base,
      phase: 'TRICK_COMPLETE' as const,
      players: base.players.map((pl, idx) => {
        if (idx === 0) {
          return { ...pl, lives: p1Lives, hand: [], declaration: p1Declared, tricksWon: p1Won };
        }
        if (idx === 1) {
          return {
            ...pl,
            lives: 3,
            hand: [],
            declaration: p1Won === 1 ? 0 : 1,
            tricksWon: p1Won === 1 ? 0 : 1,
          };
        }
        if (idx === 3 && options?.fourthEliminated) {
          return {
            ...pl,
            lives: 0,
            eliminated: true,
            hand: [],
            declaration: 0,
            tricksWon: 0,
          };
        }
        return {
          ...pl,
          lives: 3,
          eliminated: false,
          hand: [],
          declaration: 0,
          tricksWon: 0,
        };
      }),
    };
  };

  // Enabled with 4 active players, 2/3 lives, declared 1 & won 1 -> gains +1 life (up to 3) and flags history
  const gained = advanceAfterTrick(mkBlindEndState({ bonusLifeOnBlindWin: true }, 2, 1, 1));
  assert.equal(gained.players[0].lives, 3);
  assert.equal(gained.history[0].results[0].livesDelta, 1);
  assert.equal(gained.history[0].blindBonusTriggered, true);
  assert.equal(gained.history[0].results[0].bonusLifeByBlindWin, true);
  assert.equal(gained.history[0].results[1].bonusLifeByBlindWin, false);

  // Enabled, already at max 3/3 lives, declared 1 & won 1 -> capped at 3 (delta 0, no blindBonusTriggered)
  const capped = advanceAfterTrick(mkBlindEndState({ bonusLifeOnBlindWin: true }, 3, 1, 1));
  assert.equal(capped.players[0].lives, 3);
  assert.equal(capped.history[0].results[0].livesDelta, 0);
  assert.equal(capped.history[0].blindBonusTriggered, false);
  assert.equal(capped.history[0].results[0].bonusLifeByBlindWin, false);

  // Enabled, 2/3 lives, declared 0 & won 0 -> no bonus life (delta 0)
  const zeroBid = advanceAfterTrick(mkBlindEndState({ bonusLifeOnBlindWin: true }, 2, 0, 0));
  assert.equal(zeroBid.players[0].lives, 2);
  assert.equal(zeroBid.history[0].results[0].livesDelta, 0);
  assert.equal(zeroBid.history[0].blindBonusTriggered, false);
  assert.equal(zeroBid.history[0].results[0].bonusLifeByBlindWin, false);

  // Disabled by default -> no bonus life when winning 1 at 2/3 lives
  const disabled = advanceAfterTrick(mkBlindEndState({ bonusLifeOnBlindWin: false }, 2, 1, 1));
  assert.equal(disabled.players[0].lives, 2);
  assert.equal(disabled.history[0].results[0].livesDelta, 0);
  assert.equal(disabled.history[0].blindBonusTriggered, false);
  assert.equal(disabled.history[0].results[0].bonusLifeByBlindWin, false);

  // Match starting with 1 life per player -> option is ineligible even if flag were true
  const singleLifeMatch = advanceAfterTrick(
    mkBlindEndState({ initialLives: 1, bonusLifeOnBlindWin: true }, 1, 1, 1)
  );
  assert.equal(singleLifeMatch.players[0].lives, 1);
  assert.equal(singleLifeMatch.history[0].results[0].livesDelta, 0);
  assert.equal(singleLifeMatch.history[0].blindBonusTriggered, false);
  assert.equal(singleLifeMatch.history[0].results[0].bonusLifeByBlindWin, false);

  // 1vs1 (2-player match from start): Bonus Balù is disabled even when option is true
  const oneVsOneMatch = advanceAfterTrick(
    mkBlindEndState({ bonusLifeOnBlindWin: true }, 2, 1, 1, { playerCount: 2 })
  );
  assert.equal(oneVsOneMatch.players[0].lives, 2);
  assert.equal(oneVsOneMatch.history[0].results[0].livesDelta, 0);
  assert.equal(oneVsOneMatch.history[0].blindBonusTriggered, false);
  assert.equal(oneVsOneMatch.history[0].results[0].bonusLifeByBlindWin, false);

  // 3-player match from start: Bonus Balù is disabled (requires 4+ alive players)
  const threePlayerMatch = advanceAfterTrick(
    mkBlindEndState({ bonusLifeOnBlindWin: true }, 2, 1, 1, { playerCount: 3 })
  );
  assert.equal(threePlayerMatch.players[0].lives, 2);
  assert.equal(threePlayerMatch.history[0].results[0].livesDelta, 0);
  assert.equal(threePlayerMatch.history[0].blindBonusTriggered, false);
  assert.equal(threePlayerMatch.history[0].results[0].bonusLifeByBlindWin, false);

  // 3-player endgame (started with 4 players, 1 eliminated before blind round): Bonus Balù is disabled
  const threeAliveEndgame = advanceAfterTrick(
    mkBlindEndState({ bonusLifeOnBlindWin: true }, 2, 1, 1, { playerCount: 4, fourthEliminated: true })
  );
  assert.equal(threeAliveEndgame.players[0].lives, 2);
  assert.equal(threeAliveEndgame.history[0].results[0].livesDelta, 0);
  assert.equal(threeAliveEndgame.history[0].blindBonusTriggered, false);
  assert.equal(threeAliveEndgame.history[0].results[0].bonusLifeByBlindWin, false);
});

test('2-player match plays cleanly through bidding, tricks, and round summary', () => {
  let match = createMatch(
    [
      { id: 'p1', name: 'Jack', isBot: false },
      { id: 'p2', name: 'Barbossa', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3, bonusLifeOnBlindWin: true }
  );
  assert.equal(match.players.length, 2);
  assert.equal(match.players[0].hand.length, 3);
  assert.equal(match.players[1].hand.length, 3);

  // Bid both players
  const firstBidder = match.players[match.turnIndex].id;
  match = submitDeclaration(match, firstBidder, 1);
  const secondBidder = match.players[match.turnIndex].id;
  const forbidden = getForbiddenDeclaration(match, match.turnIndex);
  const validSecondBid = forbidden === 1 ? 0 : 1;
  match = submitDeclaration(match, secondBidder, validSecondBid);
  assert.equal(match.phase, 'PLAYING');

  // Play all 3 tricks
  for (let t = 0; t < 3; t++) {
    for (let turn = 0; turn < 2; turn++) {
      const actor = match.players[match.turnIndex];
      const card = actor.hand[0];
      match = playCard(
        match,
        actor.id,
        card.id,
        card.suit === 'denari' && card.rank === 1 ? 'max' : undefined
      );
    }
    assert.equal(match.phase, 'TRICK_COMPLETE');
    match = advanceAfterTrick(match);
  }

  assert.ok(match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER');
  assert.equal(match.history.length, 1);
});

test('setMatchPremove, clearMatchPremove, and playCard enforce premove rules cleanly', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Uno', isBot: false },
      { id: 'p1', name: 'Due', isBot: false },
      { id: 'p2', name: 'Tre', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 }
  );

  // Cannot premove during BIDDING
  assert.throws(() => setMatchPremove(state, 'p0', state.players[0].hand[0].id));

  for (let i = 0; i < 3; i++) {
    state = submitDeclaration(state, state.players[state.turnIndex].id, 0);
  }
  assert.equal(state.phase, 'PLAYING');

  const activeIdx = state.turnIndex;
  const waitingIdx = (activeIdx + 1) % state.players.length;
  const activePlayer = state.players[activeIdx];
  const waitingPlayer = state.players[waitingIdx];

  // Cannot premove on own turn
  assert.throws(() => setMatchPremove(state, activePlayer.id, activePlayer.hand[0].id));

  // Waiting player sets a premove
  const firstCard = waitingPlayer.hand[0];
  state = setMatchPremove(state, waitingPlayer.id, firstCard.id, 'min');
  assert.equal(state.premoves?.length, 1);
  assert.equal(state.premoves?.[0].playerId, waitingPlayer.id);
  assert.equal(state.premoves?.[0].cardId, firstCard.id);

  // Can cancel premove
  state = clearMatchPremove(state, waitingPlayer.id);
  assert.equal(state.premoves?.length, 0);

  // Set premove again, advance turn until waitingPlayer is next (using counterclockwise step check)
  state = setMatchPremove(state, waitingPlayer.id, firstCard.id);
  while (state.players[state.turnIndex].id !== waitingPlayer.id) {
    const actor = state.players[state.turnIndex];
    state = playCard(state, actor.id, actor.hand[0].id);
  }

  // Playing the locked premove card clears waitingPlayer's premove entry automatically
  const locked = state.premoves?.find((pm) => pm.playerId === waitingPlayer.id);
  assert.ok(locked);
  state = playCard(state, waitingPlayer.id, locked.cardId, locked.aceChoice);
  assert.equal(state.premoves?.some((pm) => pm.playerId === waitingPlayer.id), false);

  // Convert player to bot clears their premove cleanly
  const otherWaiting = state.players.find(
    (p) => !p.eliminated && state.players[state.turnIndex].id !== p.id && !state.tableTrick.some((t) => t.playerId === p.id)
  );
  if (otherWaiting && otherWaiting.hand.length > 0) {
    state = setMatchPremove(state, otherWaiting.id, otherWaiting.hand[0].id);
    assert.equal(state.premoves?.some((pm) => pm.playerId === otherWaiting.id), true);
    state = convertPlayerToBot(state, otherWaiting.id);
    assert.equal(state.premoves?.some((pm) => pm.playerId === otherWaiting.id), false);
  }

  // Cannot premove in 1-card blind round
  let blindState = createMatch(
    [
      { id: 'b0', name: 'Uno', isBot: false },
      { id: 'b1', name: 'Due', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 1 }
  );
  blindState = submitDeclaration(blindState, blindState.players[blindState.turnIndex].id, 0);
  blindState = submitDeclaration(blindState, blindState.players[blindState.turnIndex].id, 1);
  const waitingBlind = blindState.players.find((p) => p.id !== blindState.players[blindState.turnIndex].id)!;
  assert.throws(() => setMatchPremove(blindState, waitingBlind.id, waitingBlind.hand[0].id));
});

test('boundMatchAwardEventsForFirestore preserves real badges over transient pings/emotes within 100-item limit', () => {
  const realBadges = Array.from({ length: 95 }, (_, idx) => ({
    kind: (idx % 2 === 0 ? 'attonnato' : 'serpente') as 'attonnato' | 'serpente',
    playerId: `p-${idx % 4}`,
    roundNumber: idx + 1,
  }));
  const offlines = [
    { kind: 'offline' as const, playerId: 'p-1', roundNumber: 1001 },
    { kind: 'offline' as const, playerId: 'p-2', roundNumber: 1002 },
  ];
  const pings = Array.from({ length: 6 }, (_, idx) => ({
    kind: 'ping' as const,
    playerId: `p-${idx}`,
    roundNumber: 2000 + idx,
  }));
  const emotes = Array.from({ length: 6 }, (_, idx) => ({
    kind: 'emote' as const,
    playerId: `p-${idx}`,
    roundNumber: 3000 + idx,
    emoji: '🍺',
    text: 'Beers?',
  }));

  const bounded = boundMatchAwardEventsForFirestore([
    ...realBadges,
    ...offlines,
    ...pings,
    ...emotes,
  ]);
  assert.equal(bounded.length, 100);
  const keptReal = bounded.filter(
    (ev) => ev.kind === 'attonnato' || ev.kind === 'serpente'
  );
  assert.equal(keptReal.length, 95);
  assert.equal(keptReal[0].roundNumber, 1);
  // Offline markers prioritized in remaining 5 slots
  assert.equal(bounded.filter((ev) => ev.kind === 'offline').length, 2);
  assert.equal(bounded.filter((ev) => ev.kind === 'ping').length, 3);
  assert.equal(bounded.filter((ev) => ev.kind === 'emote').length, 0);
});

test('premoves work after playing in current trick and during TRICK_COMPLETE, allow cancelling, and disable at 1 card remaining', () => {
  let state = createMatch(
    [
      { id: 'p0', name: 'Uno', isBot: false },
      { id: 'p1', name: 'Due', isBot: false },
      { id: 'p2', name: 'Tre', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 }
  );
  for (let i = 0; i < 3; i++) {
    state = submitDeclaration(state, state.players[state.turnIndex].id, 0);
  }
  assert.equal(state.phase, 'PLAYING');

  // First player plays Trick 1 card (2 cards remain -> can immediately premove next trick!)
  const firstActor = state.players[state.turnIndex];
  state = playCard(state, firstActor.id, firstActor.hand[0].id);
  assert.equal(firstActor.hand.length - 1, 2);
  assert.equal(state.tableTrick.some((t) => t.playerId === firstActor.id), true);

  const firstActorAfterPlay = state.players.find((p) => p.id === firstActor.id)!;
  const nextTrickCard = firstActorAfterPlay.hand[0];
  state = setMatchPremove(state, firstActor.id, nextTrickCard.id, 'min');
  assert.equal(state.premoves?.some((pm) => pm.playerId === firstActor.id && pm.cardId === nextTrickCard.id), true);

  // Finish Trick 1 -> TRICK_COMPLETE; premove can be cancelled & reset even during TRICK_COMPLETE
  while (state.phase === 'PLAYING') {
    const actor = state.players[state.turnIndex];
    state = playCard(state, actor.id, actor.hand[0].id);
  }
  assert.equal(state.phase, 'TRICK_COMPLETE');
  state = clearMatchPremove(state, firstActor.id);
  assert.equal(state.premoves?.length, 0);

  const altNextTrickCard = state.players.find((p) => p.id === firstActor.id)!.hand[1];
  state = setMatchPremove(state, firstActor.id, altNextTrickCard.id);
  assert.equal(state.premoves?.length, 1);

  // Advance to Trick 2: locked premove stays intact for 2-card hand
  state = advanceAfterTrick(state);
  assert.equal(state.phase, 'PLAYING');
  assert.equal(state.premoves?.some((pm) => pm.playerId === firstActor.id && pm.cardId === altNextTrickCard.id), true);

  // Play Trick 2 down to 1 card left in hand -> premove is forbidden on 1-card hands
  while (state.phase === 'PLAYING') {
    const actor = state.players[state.turnIndex];
    const locked = state.premoves?.find((pm) => pm.playerId === actor.id);
    const chosenId = locked ? locked.cardId : actor.hand[0].id;
    state = playCard(state, actor.id, chosenId, locked?.aceChoice);
  }
  assert.equal(state.phase, 'TRICK_COMPLETE');
  assert.ok(state.players.every((p) => p.hand.length === 1));
  assert.throws(() => setMatchPremove(state, 'p0', state.players[0].hand[0].id));
  state = advanceAfterTrick(state);
  assert.equal(state.phase, 'PLAYING');
  assert.throws(() => setMatchPremove(state, 'p1', state.players[1].hand[0].id));
});

test('attonnato, piccionato, and serpiente ignore play-order non-traps, doomed/wrong-direction bids, and isolate multi-victim recovery', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: false },
      { id: 'p2', name: 'C', isBot: false },
      { id: 'p3', name: 'D', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 3 }
  );

  // 1) Upward multi-card trick: playing 8 Denari AFTER 9 Denari is already on table while holding other cards is NOT Attonnato/Serpiente
  const upLateState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }, { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const }] },
      { ...base.players[1], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }, { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }, { id: 'bastoni-6', suit: 'bastoni' as const, rank: 6 as const }] },
      { ...base.players[3], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-8', suit: 'denari' as const, rank: 8 as const }, { id: 'bastoni-7', suit: 'bastoni' as const, rank: 7 as const }] },
    ],
  };
  let lateUp = playCard(upLateState, 'p0', 'denari-9');
  lateUp = playCard(lateUp, 'p3', 'denari-8');
  lateUp = playCard(lateUp, 'p2', 'bastoni-3');
  lateUp = playCard(lateUp, 'p1', 'bastoni-2');
  assert.equal((lateUp.awardEvents ?? []).length, 0);

  // 2) Downward multi-card trick: playing 3 Bastoni AFTER 2 Bastoni is already on table while holding other cards is NOT Attonnato/Serpiente
  const downLateWinner = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }, { id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const }] },
      { ...base.players[1], declaration: 0, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }, { id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-1', suit: 'bastoni' as const, rank: 1 as const }, { id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const }] },
      { ...base.players[3], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }, { id: 'coppe-2', suit: 'coppe' as const, rank: 2 as const }] },
    ],
  };
  let lateDownWin = playCard(downLateWinner, 'p0', 'bastoni-2');
  lateDownWin = playCard(lateDownWin, 'p3', 'bastoni-3');
  lateDownWin = playCard(lateDownWin, 'p2', 'bastoni-1'); // 1 Bastoni AFTER 3 Bastoni is -2, not -1
  lateDownWin = playCard(lateDownWin, 'p1', 'denari-1', 'min');
  assert.equal(lateDownWin.lastTrickWinnerId, 'p3');
  assert.equal((lateDownWin.awardEvents ?? []).length, 0);

  // 2b) On a 1-card trick (no other card choice), killer playing first still triggers Piccionato/Attonnato + Serpiente
  const singleCardLeadTrap = {
    ...base,
    roundSequence: [1, 1, 1],
    phase: 'PLAYING' as const,
    turnIndex: 0,
    players: [
      { ...base.players[0], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[1], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }] },
      { ...base.players[3], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-10', suit: 'denari' as const, rank: 10 as const }] },
    ],
  };
  let scTrap = playCard(singleCardLeadTrap, 'p0', 'denari-1', 'max');
  scTrap = playCard(scTrap, 'p3', 'denari-10');
  scTrap = playCard(scTrap, 'p2', 'bastoni-3');
  scTrap = playCard(scTrap, 'p1', 'bastoni-2');
  assert.ok(scTrap.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p3'));
  assert.ok(scTrap.awardEvents?.some((e) => e.kind === 'marraffa' && e.playerId === 'p0'));

  // 3) Upward trap in Trick 1, then victim over-wins (2/1 -> won > declared, livesDelta = -1):
  // neither upward Attonnato nor Serpiente survives round end
  const wrongDirClean = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 3,
    players: [
      {
        ...base.players[0],
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const },
          { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
          { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const },
        ],
      },
      {
        ...base.players[1],
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'spade-2', suit: 'spade' as const, rank: 2 as const },
          { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const },
          { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const },
        ],
      },
      {
        ...base.players[2],
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'spade-3', suit: 'spade' as const, rank: 3 as const },
          { id: 'bastoni-6', suit: 'bastoni' as const, rank: 6 as const },
          { id: 'bastoni-7', suit: 'bastoni' as const, rank: 7 as const },
        ],
      },
      {
        ...base.players[3],
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const },
          { id: 'denari-9', suit: 'denari' as const, rank: 9 as const },
          { id: 'denari-8', suit: 'denari' as const, rank: 8 as const },
        ],
      },
    ],
  };
  let wdc = playCard(wrongDirClean, 'p3', 'coppe-6');
  wdc = playCard(wdc, 'p2', 'spade-3');
  wdc = playCard(wdc, 'p1', 'spade-2');
  wdc = playCard(wdc, 'p0', 'coppe-7'); // +1 above p3's 6 Coppe
  assert.ok(wdc.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p3'));
  wdc = advanceAfterTrick(wdc);
  // Trick 2 & 3: p3 wins BOTH remaining tricks -> finishes 2/1
  wdc = playCard(wdc, 'p0', 'bastoni-2');
  wdc = playCard(wdc, 'p3', 'denari-9');
  wdc = playCard(wdc, 'p2', 'bastoni-6');
  wdc = playCard(wdc, 'p1', 'bastoni-4');
  wdc = advanceAfterTrick(wdc);
  wdc = playCard(wdc, 'p3', 'denari-8');
  wdc = playCard(wdc, 'p2', 'bastoni-7');
  wdc = playCard(wdc, 'p1', 'bastoni-5');
  wdc = playCard(wdc, 'p0', 'bastoni-3');
  wdc = advanceAfterTrick(wdc);
  assert.equal((wdc.awardEvents ?? []).length, 0);

  // 4) Two victims trapped in the same round: p3 recovers (Salvo), p2 loses -> only p0 loses serpente, p1 keeps marraffa!
  const multiVictimEnd = {
    ...base,
    phase: 'TRICK_COMPLETE' as const,
    players: [
      { ...base.players[0], declaration: 1, tricksWon: 1, hand: [] },
      { ...base.players[1], declaration: 1, tricksWon: 1, hand: [] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [] },
      { ...base.players[3], declaration: 1, tricksWon: 1, hand: [] },
    ],
    awardEvents: [
      { kind: 'attonnato' as const, playerId: 'p3', roundNumber: 1, direction: 'up' as const },
      { kind: 'serpente' as const, playerId: 'p0', roundNumber: 1, direction: 'up' as const, targetPlayerId: 'p3' },
      { kind: 'piccionato' as const, playerId: 'p2', roundNumber: 1, direction: 'up' as const },
      { kind: 'marraffa' as const, playerId: 'p1', roundNumber: 1, direction: 'up' as const, targetPlayerId: 'p2' },
    ],
  };
  const multiAfter = advanceAfterTrick(multiVictimEnd);
  assert.equal(multiAfter.awardEvents?.some((e) => e.playerId === 'p0' && e.kind === 'serpente'), false);
  assert.equal(multiAfter.awardEvents?.some((e) => e.playerId === 'p3' && e.kind === 'attonnato'), false);
  assert.equal(multiAfter.awardEvents?.some((e) => e.playerId === 'p1' && e.kind === 'marraffa'), true);
  assert.equal(multiAfter.awardEvents?.some((e) => e.playerId === 'p2' && e.kind === 'piccionato'), true);
});

test('generalized Piccionato awards badge when Asso di Denari traps another card as sole unplayed card left in round', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: false },
      { id: 'p2', name: 'C', isBot: false },
    ],
    DEFAULT_BISCA_RULES
  );

  // 1) Upward: 9 di Denari beaten by Asso di Denari MAX when 10 di Denari was ALREADY played earlier in the round -> Piccionato!
  // Note: turns advance counterclockwise: p0 -> p2 -> p1
  const upGenWithTenSpent = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [
      { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
      { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const },
      { id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const },
    ],
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }] },
    ],
  };
  let u1 = playCard(upGenWithTenSpent, 'p0', 'bastoni-5');
  u1 = playCard(u1, 'p2', 'denari-9');
  u1 = playCard(u1, 'p1', 'denari-1', 'max');
  assert.ok(u1.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p2' && e.direction === 'up'));
  assert.ok(u1.awardEvents?.some((e) => e.kind === 'marraffa' && e.playerId === 'p1' && e.targetPlayerId === 'p2'));

  // 2) Upward negative: 9 di Denari beaten by Asso di Denari MAX when 10 di Denari was NOT played earlier in the round -> NO Piccionato!
  const upGenTenUnplayed = {
    ...upGenWithTenSpent,
    playedInRound: [
      { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const },
      { id: 'coppe-4', suit: 'coppe' as const, rank: 4 as const },
    ],
  };
  let u2 = playCard(upGenTenUnplayed, 'p0', 'bastoni-5');
  u2 = playCard(u2, 'p2', 'denari-9');
  u2 = playCard(u2, 'p1', 'denari-1', 'max');
  assert.equal((u2.awardEvents ?? []).some((e) => e.kind === 'piccionato'), false);

  // 3) Upward same-trick negative: if p0 plays 9 di Denari, p2 plays 10 di Denari, p1 plays Asso di Denari MAX
  //    in the SAME trick (10 not played earlier), ONLY p2 gets Piccionato, NOT p0!
  const upSameTrick = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [],
    players: [
      { ...base.players[0], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-10', suit: 'denari' as const, rank: 10 as const }] },
    ],
  };
  let u3 = playCard(upSameTrick, 'p0', 'denari-9');
  u3 = playCard(u3, 'p2', 'denari-10');
  u3 = playCard(u3, 'p1', 'denari-1', 'max');
  assert.equal(u3.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p2'), true);
  assert.equal(u3.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p0'), false);

  // 4) Downward generalized: 2 di Bastoni forced to win by Asso di Denari MIN when Asso di Bastoni WAS already played earlier -> Piccionato!
  const downGenWithAceSpent = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 2,
    leadPlayerIndex: 2,
    tableTrick: [],
    playedInRound: [
      { id: 'bastoni-1', suit: 'bastoni' as const, rank: 1 as const },
      { id: 'coppe-2', suit: 'coppe' as const, rank: 2 as const },
    ],
    players: [
      { ...base.players[0], eliminated: true, lives: 0, declaration: 0, tricksWon: 0, hand: [] },
      { ...base.players[1], declaration: 1, tricksWon: 1, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] },
    ],
  };
  let d1 = playCard(downGenWithAceSpent, 'p2', 'bastoni-2');
  d1 = playCard(d1, 'p1', 'denari-1', 'min');
  assert.ok(d1.awardEvents?.some((e) => e.kind === 'piccionato' && e.playerId === 'p2' && e.direction === 'down'));
  assert.ok(d1.awardEvents?.some((e) => e.kind === 'marraffa' && e.playerId === 'p1' && e.targetPlayerId === 'p2'));

  // 5) Downward negative: Asso di Bastoni NOT yet played -> NO Piccionato!
  const downGenUnspent = { ...downGenWithAceSpent, playedInRound: [] };
  let d2 = playCard(downGenUnspent, 'p2', 'bastoni-2');
  d2 = playCard(d2, 'p1', 'denari-1', 'min');
  assert.equal((d2.awardEvents ?? []).some((e) => e.kind === 'piccionato'), false);

  // 6) Rules legend reflects updated Piccionato definition
  const picDef = PIRATE_AWARD_DEFINITIONS.find((d) => d.id === 'piccionato');
  assert.equal(picDef?.description, "Attonnato rigorosamente dall'Asso di Denari.");
});

test('generalized Attonnato awards badge when intermediate cards were already played earlier in round', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: false },
      { id: 'p2', name: 'C', isBot: false },
    ],
    DEFAULT_BISCA_RULES
  );

  // 1) Upward generalized: 6 di Coppe beaten by 9 di Coppe when 7 and 8 di Coppe were already played earlier -> Attonnato + Serpiente
  // Turns advance counterclockwise: p0 -> p2 -> p1
  const upGen = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [
      { id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const },
      { id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const },
      { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
    ],
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-9', suit: 'coppe' as const, rank: 9 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-6', suit: 'coppe' as const, rank: 6 as const }] },
    ],
  };
  let u1 = playCard(upGen, 'p0', 'bastoni-3');
  u1 = playCard(u1, 'p2', 'coppe-6');
  u1 = playCard(u1, 'p1', 'coppe-9');
  assert.ok(u1.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2' && e.direction === 'up'));
  assert.ok(u1.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1' && e.targetPlayerId === 'p2'));

  // 2) Upward negative: if 8 di Coppe was NOT played earlier -> NO Attonnato
  const upMissingGap = {
    ...upGen,
    playedInRound: [
      { id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const },
      { id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const },
    ],
  };
  let u2 = playCard(upMissingGap, 'p0', 'bastoni-3');
  u2 = playCard(u2, 'p2', 'coppe-6');
  u2 = playCard(u2, 'p1', 'coppe-9');
  assert.equal((u2.awardEvents ?? []).some((e) => e.kind === 'attonnato'), false);

  // 3) Upward same-trick negative: p0 plays 7 di Coppe, p2 plays 8 di Coppe, p1 plays 9 di Coppe in SAME trick -> ONLY p2 gets Attonnato, NOT p0!
  const upSameTrick = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    tableTrick: [],
    playedInRound: [],
    players: [
      { ...base.players[0], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-7', suit: 'coppe' as const, rank: 7 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-9', suit: 'coppe' as const, rank: 9 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-8', suit: 'coppe' as const, rank: 8 as const }] },
    ],
  };
  let u3 = playCard(upSameTrick, 'p0', 'coppe-7');
  u3 = playCard(u3, 'p2', 'coppe-8');
  u3 = playCard(u3, 'p1', 'coppe-9');
  assert.equal(u3.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'), true);
  assert.equal(u3.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p0'), false);

  // 4) Downward generalized: 5 di Bastoni forced to win by 2 di Bastoni when 3 and 4 di Bastoni were already played earlier -> Attonnato + Serpiente
  const downGen = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 2,
    leadPlayerIndex: 2,
    tableTrick: [],
    playedInRound: [
      { id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const },
      { id: 'bastoni-4', suit: 'bastoni' as const, rank: 4 as const },
    ],
    players: [
      { ...base.players[0], eliminated: true, lives: 0, declaration: 0, tricksWon: 0, hand: [] },
      { ...base.players[1], declaration: 1, tricksWon: 1, hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }] },
      { ...base.players[2], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const }] },
    ],
  };
  let d1 = playCard(downGen, 'p2', 'bastoni-5');
  d1 = playCard(d1, 'p1', 'bastoni-2');
  assert.ok(d1.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2' && e.direction === 'down'));
  assert.ok(d1.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1' && e.targetPlayerId === 'p2'));

  // 5) Downward negative: 4 di Bastoni NOT played earlier -> NO Attonnato
  const downMissingGap = {
    ...downGen,
    playedInRound: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }],
  };
  let d2 = playCard(downMissingGap, 'p2', 'bastoni-5');
  d2 = playCard(d2, 'p1', 'bastoni-2');
  assert.equal((d2.awardEvents ?? []).some((e) => e.kind === 'attonnato'), false);

  // 6) Asso di Denari never triggers Attonnato (even if intermediate cards unplayed or played -> Piccionato or nothing)
  const aceNotAttonnato = {
    ...upGen,
    playedInRound: [],
    players: [
      { ...base.players[0], declaration: 0, tricksWon: 0, hand: [{ id: 'bastoni-3', suit: 'bastoni' as const, rank: 3 as const }] },
      { ...base.players[1], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-1', suit: 'denari' as const, rank: 1 as const }] },
      { ...base.players[2], declaration: 1, tricksWon: 0, hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }] },
    ],
  };
  let a1 = playCard(aceNotAttonnato, 'p0', 'bastoni-3');
  a1 = playCard(a1, 'p2', 'denari-9');
  a1 = playCard(a1, 'p1', 'denari-1', 'max');
  assert.equal((a1.awardEvents ?? []).length, 0);

  // 7) Rules legend reflects generalized Attonnato description
  const attDef = PIRATE_AWARD_DEFINITIONS.find((d) => d.id === 'attonnato');
  assert.equal(
    attDef?.description,
    "Beffato dalla carta immediatamente superiore o inferiore oppure da un'altra se tutte le carte intermedie sono già state giocate nel round."
  );
});

test('Serpiente badge is NOT awarded if the serpiente player loses lives in that round', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Serpiente', isBot: false },
      { id: 'p2', name: 'Vittima', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 2, initialLives: 3 }
  );

  // p1 (Serpiente) declared 2 tricks, p2 (Vittima) declared 1 trick, p0 declared 0.
  // Trick 1: p1 traps p2 (8 di Denari beaten by p1's 9 di Denari -> p1=1/2, p2=0/1 -> Attonnato + Serpiente).
  // Trick 2: p0 wins with denari-10 while p1 finishes 1/2 (loses 1 life!) and p2 finishes 0/1 (loses 1 life!).
  // Because Serpiente lost lives (-1) in the round, Serpiente badge must NOT activate, while Vittima keeps Attonnato.
  const killerLosesLivesState = {
    ...base,
    roundSequence: [2, 1],
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    players: [
      {
        ...base.players[0],
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const },
          { id: 'denari-10', suit: 'denari' as const, rank: 10 as const },
        ],
      },
      {
        ...base.players[1],
        declaration: 2,
        tricksWon: 0,
        hand: [
          { id: 'denari-9', suit: 'denari' as const, rank: 9 as const },
          { id: 'coppe-2', suit: 'coppe' as const, rank: 2 as const },
        ],
      },
      {
        ...base.players[2],
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-8', suit: 'denari' as const, rank: 8 as const },
          { id: 'spade-2', suit: 'spade' as const, rank: 2 as const },
        ],
      },
    ],
  };

  let s = playCard(killerLosesLivesState, 'p0', 'bastoni-5');
  s = playCard(s, 'p2', 'denari-8');
  s = playCard(s, 'p1', 'denari-9');
  assert.ok(s.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'));
  assert.ok(s.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'));

  s = advanceAfterTrick(s);
  s = playCard(s, 'p1', 'coppe-2');
  s = playCard(s, 'p0', 'denari-10');
  s = playCard(s, 'p2', 'spade-2');

  const endRound = advanceAfterTrick(s);
  assert.equal(endRound.phase, 'ROUND_SUMMARY');
  const p1Res = endRound.history[0].results.find((r) => r.playerId === 'p1');
  const p2Res = endRound.history[0].results.find((r) => r.playerId === 'p2');
  assert.equal(p1Res?.livesDelta, -1);
  assert.equal(p2Res?.livesDelta, -1);
  assert.equal(
    endRound.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'),
    true
  );
  assert.equal(
    endRound.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'),
    false
  );

  // Also verify computeMatchStandings blocks legacy/raw serpente awards when killer lost lives in that round
  const standings = computeMatchStandings({
    ...endRound,
    phase: 'GAME_OVER',
    winnerIds: ['p0'],
    awardEvents: [
      ...(endRound.awardEvents ?? []),
      { kind: 'serpente', playerId: 'p1', roundNumber: 1, direction: 'up', targetPlayerId: 'p2' },
    ],
  });
  const p1Standing = standings.find((st) => st.playerId === 'p1');
  const p2Standing = standings.find((st) => st.playerId === 'p2');
  assert.equal(p1Standing?.awards.some((a) => a.id === 'serpiente'), false);
  assert.equal(p2Standing?.awards.some((a) => a.id === 'attonnato'), true);

  // Positive control: when Serpiente finishes with 0 lives lost (1/1), Serpiente badge IS awarded
  const killerSurvivesState = {
    ...killerLosesLivesState,
    players: killerLosesLivesState.players.map((p) =>
      p.id === 'p1' ? { ...p, declaration: 1 } : p
    ),
  };
  let k = playCard(killerSurvivesState, 'p0', 'bastoni-5');
  k = playCard(k, 'p2', 'denari-8');
  k = playCard(k, 'p1', 'denari-9');
  k = advanceAfterTrick(k);
  k = playCard(k, 'p1', 'coppe-2');
  k = playCard(k, 'p0', 'denari-10');
  k = playCard(k, 'p2', 'spade-2');
  const endSafe = advanceAfterTrick(k);
  assert.equal(
    endSafe.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'),
    true
  );
  const safeStandings = computeMatchStandings({ ...endSafe, phase: 'GAME_OVER', winnerIds: ['p1'] });
  assert.equal(
    safeStandings.find((st) => st.playerId === 'p1')?.awards.some((a) => a.id === 'serpiente'),
    true
  );
});

test('victim receives attonnato when trapped by a killer who already exceeded bid (e.g. 2/1 -> 3/1), while killer gets NO serpiente', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'Killer', isBot: false },
      { id: 'p2', name: 'Victim', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3, initialLives: 3 }
  );

  // p1 declared 1, already won 2 tricks, and traps p2 (declared 1, won 0) to take 3rd trick
  const overBidTrapState = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 0,
    leadPlayerIndex: 0,
    playedInRound: [],
    players: [
      {
        ...base.players[0],
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'bastoni-5', suit: 'bastoni' as const, rank: 5 as const }],
      },
      {
        ...base.players[1],
        declaration: 1,
        tricksWon: 2,
        hand: [{ id: 'denari-9', suit: 'denari' as const, rank: 9 as const }],
      },
      {
        ...base.players[2],
        declaration: 1,
        tricksWon: 0,
        hand: [{ id: 'denari-8', suit: 'denari' as const, rank: 8 as const }],
      },
    ],
  };

  let s = playCard(overBidTrapState, 'p0', 'bastoni-5');
  s = playCard(s, 'p2', 'denari-8');
  s = playCard(s, 'p1', 'denari-9');

  // Even live during TRICK_COMPLETE, Victim gets attonnato and Killer does NOT get serpiente
  assert.equal(
    s.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'),
    true
  );
  assert.equal(
    s.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'),
    false
  );

  const endRound = advanceAfterTrick(s);
  assert.equal(
    endRound.awardEvents?.some((e) => e.kind === 'attonnato' && e.playerId === 'p2'),
    true
  );
  assert.equal(
    endRound.awardEvents?.some((e) => e.kind === 'serpente' && e.playerId === 'p1'),
    false
  );

  const standings = computeMatchStandings({
    ...endRound,
    phase: 'GAME_OVER',
    winnerIds: ['p0'],
  });
  assert.equal(
    standings.find((st) => st.playerId === 'p2')?.awards.some((a) => a.id === 'attonnato'),
    true
  );
  assert.equal(
    standings.find((st) => st.playerId === 'p1')?.awards.some((a) => a.id === 'serpiente'),
    false
  );
});

test('computeMatchStandings exposes count and getFinalStandingsAwardSuffix renders x2/x3 for repeated trap/countable badges', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'Jack', isBot: false },
      { id: 'p1', name: 'Barbossa', isBot: true },
      { id: 'p2', name: 'Davy', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3, initialLives: 3 }
  );

  const standings = computeMatchStandings({
    ...base,
    phase: 'GAME_OVER',
    winnerIds: ['p0'],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        blindBonusTriggered: false,
        results: [
          { playerId: 'p0', name: 'Jack', declared: 1, won: 1, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p1', name: 'Barbossa', declared: 1, won: 0, livesDelta: -1, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Davy', declared: 1, won: 1, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        blindBonusTriggered: false,
        results: [
          { playerId: 'p0', name: 'Jack', declared: 1, won: 1, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p1', name: 'Barbossa', declared: 1, won: 0, livesDelta: -1, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Davy', declared: 1, won: 1, livesDelta: 0, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
    ],
    awardEvents: [
      { kind: 'attonnato', playerId: 'p1', roundNumber: 1, direction: 'up' },
      { kind: 'serpente', playerId: 'p0', roundNumber: 1, direction: 'up', targetPlayerId: 'p1' },
      { kind: 'attonnato', playerId: 'p1', roundNumber: 2, direction: 'up' },
      { kind: 'serpente', playerId: 'p0', roundNumber: 2, direction: 'up', targetPlayerId: 'p1' },
      { kind: 'serpente', playerId: 'p0', roundNumber: 2, direction: 'up', targetPlayerId: 'p1' },
      { kind: 'piccionato', playerId: 'p1', roundNumber: 1, direction: 'up' },
      { kind: 'piccionato', playerId: 'p1', roundNumber: 2, direction: 'up' },
      { kind: 'attonnato', playerId: 'p2', roundNumber: 1, direction: 'down' },
    ],
  });

  const jackSerpente = standings.find((s) => s.playerId === 'p0')?.awards.find((a) => a.id === 'serpiente');
  const barbossaAttonnato = standings.find((s) => s.playerId === 'p1')?.awards.find((a) => a.id === 'attonnato');
  const barbossaPiccionato = standings.find((s) => s.playerId === 'p1')?.awards.find((a) => a.id === 'piccionato');

  assert.equal(jackSerpente?.count, 3);
  assert.equal(getFinalStandingsAwardSuffix(jackSerpente!), 'x3');
  assert.equal(barbossaAttonnato?.count, 2);
  assert.equal(getFinalStandingsAwardSuffix(barbossaAttonnato!), 'x2');
  assert.equal(barbossaPiccionato?.count, 2);
  assert.equal(getFinalStandingsAwardSuffix(barbossaPiccionato!), 'x2');
  // Other badges (e.g. kamikaze) do not render xN suffix
  assert.equal(
    getFinalStandingsAwardSuffix({
      id: 'kamikaze',
      label: 'Kamikaze',
      description: 'Media dichiarazioni più alta (2x)',
      count: 2,
    }),
    null
  );
  // Single occurrence stays without x1
  assert.equal(
    getFinalStandingsAwardSuffix({
      id: 'piccionato',
      label: 'Piccionato',
      description: 'Beffato dall’Asso di Denari (1x)',
      count: 1,
    }),
    null
  );
});

test('ghostViewOnEliminated defaults to true and persists when disabled', () => {
  assert.equal(DEFAULT_BISCA_RULES.ghostViewOnEliminated, true);
  const matchDefault = createMatch(
    [
      { id: 'p0', name: 'Jack', isBot: false },
      { id: 'p1', name: 'Barbossa', isBot: true },
    ],
    DEFAULT_BISCA_RULES
  );
  assert.equal(matchDefault.rules.ghostViewOnEliminated, true);

  const matchDisabled = createMatch(
    [
      { id: 'p0', name: 'Jack', isBot: false },
      { id: 'p1', name: 'Barbossa', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, ghostViewOnEliminated: false }
  );
  assert.equal(matchDisabled.rules.ghostViewOnEliminated, false);
});

test('boundMatchAwardEventsForFirestore preserves all real awards across long matches and computeMatchStandings assigns shared ranks on ties', () => {
  const manyReal = Array.from({ length: 130 }, (_, idx) => ({
    kind: 'attonnato' as const,
    playerId: 'p0',
    roundNumber: idx + 1,
    direction: 'up' as const,
  }));
  const bounded = boundMatchAwardEventsForFirestore(manyReal, 100);
  assert.equal(bounded.length, 130);

  const match = createMatch(
    [
      { id: 'p0', name: 'Jack', isBot: false },
      { id: 'p1', name: 'Will', isBot: true },
      { id: 'p2', name: 'Gibbs', isBot: true },
    ],
    DEFAULT_BISCA_RULES
  );
  // Simulate co-winners (p0 and p1 survive round 1 and both finish with 1 life; p2 eliminated in round 1)
  const standings = computeMatchStandings({
    ...match,
    phase: 'GAME_OVER',
    winnerIds: ['p0', 'p1'],
    players: [
      { ...match.players[0], lives: 1, eliminated: false },
      { ...match.players[1], lives: 1, eliminated: false },
      { ...match.players[2], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'p0', name: 'Jack', declared: 1, won: 1, livesDelta: 0, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p1', name: 'Will', declared: 1, won: 1, livesDelta: 0, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p2', name: 'Gibbs', declared: 1, won: 0, livesDelta: -1, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
  });
  assert.equal(standings[0].rank, 1);
  assert.equal(standings[1].rank, 1);
  assert.equal(standings[2].rank, 3);
});

test('Kamikaze and Vile are proportional to declared ratio per cards dealt across played rounds (fair for early eliminations)', () => {
  const match = createMatch(
    [
      { id: 'early', name: 'EliminatoPresto', isBot: false },
      { id: 'bold', name: 'Audace', isBot: true },
      { id: 'timid', name: 'Prudente', isBot: true },
    ],
    DEFAULT_BISCA_RULES
  );

  // 'early' plays only Round 1 (5 cards) declaring 2 (40%) and is eliminated immediately.
  // 'bold' plays all 5 rounds (5+4+3+2+1 = 15 cards) declaring 3,2,2,1,1 = 9 (60%) -> Kamikaze!
  // 'timid' plays all 5 rounds (15 cards) declaring 1,1,0,0,0 = 2 (13%) -> Vile!
  // Under old totalDeclared, 'early' (2) would have tied 'timid' (2) for Vile despite declaring 40%!
  // Under unweighted avg/round, 'early' (2.0/round) would have beaten 'bold' (1.8/round) for Kamikaze!
  const standings = computeMatchStandings({
    ...match,
    phase: 'GAME_OVER',
    winnerIds: ['bold'],
    players: [
      { ...match.players[0], lives: 0, eliminated: true },
      { ...match.players[1], lives: 2, eliminated: false },
      { ...match.players[2], lives: 0, eliminated: true },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 5,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'early', name: 'EliminatoPresto', declared: 2, won: 0, livesDelta: -2, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
          { playerId: 'bold', name: 'Audace', declared: 3, won: 3, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'timid', name: 'Prudente', declared: 1, won: 1, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 4,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'bold', name: 'Audace', declared: 2, won: 2, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'timid', name: 'Prudente', declared: 1, won: 1, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 3,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'bold', name: 'Audace', declared: 2, won: 2, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'timid', name: 'Prudente', declared: 0, won: 1, livesDelta: -1, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 4,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'bold', name: 'Audace', declared: 1, won: 1, livesDelta: 0, livesAfter: 5, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'timid', name: 'Prudente', declared: 0, won: 1, livesDelta: -1, livesAfter: 3, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 5,
        cardsCount: 1,
        isBlind: true,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'bold', name: 'Audace', declared: 1, won: 1, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'timid', name: 'Prudente', declared: 0, won: 1, livesDelta: -3, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
        ],
      },
    ],
  });

  const early = standings.find((s) => s.playerId === 'early');
  const bold = standings.find((s) => s.playerId === 'bold');
  const timid = standings.find((s) => s.playerId === 'timid');

  assert.ok(bold?.awards.some((a) => a.id === 'kamikaze'));
  assert.ok(!bold?.awards.some((a) => a.id === 'vile'));

  assert.ok(timid?.awards.some((a) => a.id === 'vile'));
  assert.ok(!timid?.awards.some((a) => a.id === 'kamikaze'));

  assert.ok(!early?.awards.some((a) => a.id === 'kamikaze'));
  assert.ok(!early?.awards.some((a) => a.id === 'vile'));
});

test('Legge Ivan perpetua: solo death revives Ivan indefinitely without consuming the law, until another player dies', () => {
  let state = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'mario', name: 'Mario', isBot: false },
      { id: 'luigi', name: 'Luigi', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3 },
    () => 0.1,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );

  assert.equal(playerHasSpecialRule(state, 'ivan', 'legge_ivan_perpetua'), true);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(state, 'ivan'), true);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(state, 'mario'), false);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(state, 'luigi'), false);

  // Simulate 5 consecutive solo deaths by Ivan: must resurrect with 1 life and keep Legge Ivan active every time
  for (let r = 0; r < 5; r++) {
    const endOfTrickState = {
      ...state,
      phase: 'TRICK_COMPLETE' as const,
      players: state.players.map((p) =>
        p.id === 'ivan'
          ? { ...p, hand: [], lives: 1, declaration: 2, tricksWon: 0 }
          : { ...p, hand: [], lives: 2, declaration: 0, tricksWon: 0 }
      ),
    };
    const afterRound = advanceAfterTrick(endOfTrickState);
    assert.equal(afterRound.phase, 'ROUND_SUMMARY');
    assert.equal(afterRound.leggeIvanUsed, false, `round ${r + 1} must NOT consume Legge Ivan`);
    const latest = afterRound.history[afterRound.history.length - 1];
    assert.equal(latest.leggeIvanTriggered, true);
    assert.equal(latest.leggeIvanPerpetualTriggered, true);
    const ivanRes = latest.results.find((res) => res.playerId === 'ivan')!;
    assert.equal(ivanRes.revivedByLeggeIvan, true);
    assert.equal(ivanRes.livesAfter, 1);
    assert.equal(ivanRes.eliminatedNow, false);
    assert.equal(isPerpetualLeggeIvanActiveForPlayer(afterRound, 'ivan'), true);

    state = startNextRound(afterRound, () => 0.1);
  }

  // Now Mario dies alone: Mario revives with 1 life and Legge Ivan IS CONSUMED
  const marioDiesState = {
    ...state,
    phase: 'TRICK_COMPLETE' as const,
    players: state.players.map((p) =>
      p.id === 'mario'
        ? { ...p, hand: [], lives: 1, declaration: 1, tricksWon: 0 }
        : { ...p, hand: [], lives: p.id === 'ivan' ? 1 : 2, declaration: 0, tricksWon: 0 }
    ),
  };
  const afterMario = advanceAfterTrick(marioDiesState);
  assert.equal(afterMario.phase, 'ROUND_SUMMARY');
  assert.equal(afterMario.leggeIvanUsed, true);
  const marioRound = afterMario.history[afterMario.history.length - 1];
  assert.equal(marioRound.leggeIvanTriggered, true);
  assert.equal(marioRound.leggeIvanPerpetualTriggered, undefined);
  assert.equal(afterMario.players.find((p) => p.id === 'mario')?.lives, 1);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(afterMario, 'ivan'), false);

  // Next round Ivan dies alone AFTER law was consumed -> Ivan is eliminated normally!
  const nextRound = startNextRound(afterMario, () => 0.1);
  const ivanDiesForReal = {
    ...nextRound,
    phase: 'TRICK_COMPLETE' as const,
    players: nextRound.players.map((p) =>
      p.id === 'ivan'
        ? { ...p, hand: [], lives: 1, declaration: 1, tricksWon: 0 }
        : { ...p, hand: [], lives: 2, declaration: 0, tricksWon: 0 }
    ),
  };
  const afterFinal = advanceAfterTrick(ivanDiesForReal);
  const ivanFinal = afterFinal.players.find((p) => p.id === 'ivan')!;
  assert.equal(ivanFinal.eliminated, true);
  assert.equal(ivanFinal.lives, 0);
  const lastEntry = afterFinal.history[afterFinal.history.length - 1];
  assert.equal(lastEntry.leggeIvanTriggered, false);
  assert.equal(lastEntry.leggeIvanPerpetualTriggered, undefined);

  // Existing badge rule check: revived earlier + first eliminated => Ivano badge
  const gameOverState = {
    ...afterFinal,
    phase: 'GAME_OVER' as const,
    winnerIds: ['luigi'],
  };
  const standings = computeMatchStandings(gameOverState);
  const ivanStanding = standings.find((s) => s.playerId === 'ivan')!;
  assert.ok(ivanStanding.awards.some((a) => a.id === 'ivano'));
});

test('Legge Ivan perpetua: Ivan dying together with another player consumes the law, and Miracolato badge works as usual', () => {
  let state = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'mario', name: 'Mario', isBot: false },
      { id: 'luigi', name: 'Luigi', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3 },
    () => 0.2,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );

  // Round 1: Ivan and Mario BOTH die simultaneously
  const bothDieState = {
    ...state,
    phase: 'TRICK_COMPLETE' as const,
    players: state.players.map((p) =>
      p.id === 'luigi'
        ? { ...p, hand: [], lives: 2, declaration: 0, tricksWon: 0 }
        : { ...p, hand: [], lives: 1, declaration: 2, tricksWon: 0 }
    ),
  };
  const afterBoth = advanceAfterTrick(bothDieState);
  assert.equal(afterBoth.phase, 'ROUND_SUMMARY');
  assert.equal(afterBoth.leggeIvanUsed, true, 'simultaneous death with another player must consume law');
  const entry = afterBoth.history[afterBoth.history.length - 1];
  assert.equal(entry.leggeIvanTriggered, true);
  assert.equal(entry.leggeIvanPerpetualTriggered, undefined);
  assert.equal(afterBoth.players.find((p) => p.id === 'ivan')?.lives, 1);
  assert.equal(afterBoth.players.find((p) => p.id === 'mario')?.lives, 1);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(afterBoth, 'ivan'), false);

  // Round 2: Mario and Luigi die, Ivan survives and wins -> Ivan gets Miracolato (not Re dei Pirati)
  state = startNextRound(afterBoth, () => 0.2);
  const ivanWinsState = {
    ...state,
    phase: 'TRICK_COMPLETE' as const,
    players: state.players.map((p) =>
      p.id === 'ivan'
        ? { ...p, hand: [], lives: 1, declaration: 0, tricksWon: 0 }
        : { ...p, hand: [], lives: 1, declaration: 2, tricksWon: 0 }
    ),
  };
  const gameOver = advanceAfterTrick(ivanWinsState);
  assert.equal(gameOver.phase, 'GAME_OVER');
  assert.deepEqual(gameOver.winnerIds, ['ivan']);
  const standings = computeMatchStandings(gameOver);
  const ivanStanding = standings.find((s) => s.playerId === 'ivan')!;
  assert.ok(ivanStanding.awards.some((a) => a.id === 'miracolato'));
  assert.ok(!ivanStanding.awards.some((a) => a.id === 're_dei_pirati'));
});

test('Legge Ivan perpetua: disabled in 1-life matches, ignored for bots, and stripped when converted to bot', () => {
  // 1-life match: no Legge Ivan and no perpetual bonus for anyone
  const oneLife = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'bot1', name: 'Bot', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 1, initialCards: 3 },
    () => 0.3,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'], bot1: ['legge_ivan_perpetua'] } }
  );
  assert.equal(playerHasSpecialRule(oneLife, 'bot1', 'legge_ivan_perpetua'), false);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(oneLife, 'ivan'), false);

  const oneLifeEnd = advanceAfterTrick({
    ...oneLife,
    phase: 'TRICK_COMPLETE',
    players: oneLife.players.map((p) =>
      p.id === 'ivan'
        ? { ...p, hand: [], lives: 1, declaration: 1, tricksWon: 0 }
        : { ...p, hand: [], lives: 1, declaration: 0, tricksWon: 0 }
    ),
  });
  assert.equal(oneLifeEnd.phase, 'GAME_OVER');
  assert.equal(oneLifeEnd.players.find((p) => p.id === 'ivan')?.eliminated, true);
  assert.equal(oneLifeEnd.history[0].leggeIvanTriggered, false);

  // Converting Ivan to bot strips his special rule so replacement bot does not get infinite revives
  const multiLife = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'mario', name: 'Mario', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 3 },
    () => 0.3,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(multiLife, 'ivan'), true);
  const converted = convertPlayerToBot(multiLife, 'ivan');
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(converted, 'ivan'), false);
  assert.equal(converted.specialRulesByPlayer, undefined);

  const afterBotIvanDeath = advanceAfterTrick({
    ...converted,
    phase: 'TRICK_COMPLETE',
    players: converted.players.map((p) =>
      p.id === 'ivan'
        ? { ...p, hand: [], lives: 1, declaration: 1, tricksWon: 0 }
        : { ...p, hand: [], lives: 2, declaration: 0, tricksWon: 0 }
    ),
  });
  assert.equal(afterBotIvanDeath.leggeIvanUsed, true);
  assert.equal(afterBotIvanDeath.history[0].leggeIvanPerpetualTriggered, undefined);
});

test('simultaneous all-eliminated final round: 0, -1, -1 ends immediately with 0 winning and two -1 tied for 2nd', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'Zero', isBot: false },
      { id: 'p1', name: 'MenoUnoA', isBot: true },
      { id: 'p2', name: 'MenoUnoB', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5 },
    () => 0.4
  );

  // Give p1 and p2 different prior totalErrors to prove tie at -1 is NOT broken by old errors
  const priorHistory = [
    {
      roundNumber: 1,
      cardsCount: 5,
      isBlind: false,
      leggeIvanTriggered: true,
      results: [
        { playerId: 'p0', name: 'Zero', declared: 2, won: 0, livesDelta: -2, livesAfter: 1, signedLivesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
        { playerId: 'p1', name: 'MenoUnoA', declared: 2, won: 0, livesDelta: -2, livesAfter: 1, signedLivesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
        { playerId: 'p2', name: 'MenoUnoB', declared: 4, won: 0, livesDelta: -4, livesAfter: 1, signedLivesAfter: -1, eliminatedNow: false, revivedByLeggeIvan: true },
      ],
    },
  ];

  const after = advanceAfterTrick({
    ...base,
    roundIndex: 1,
    leggeIvanUsed: true,
    history: priorHistory,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...base.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 1 - 1 = 0
      { ...base.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // 1 - 2 = -1
      { ...base.players[2], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // 1 - 2 = -1
    ],
  });

  assert.equal(after.phase, 'GAME_OVER');
  assert.deepEqual(after.winnerIds, ['p0']);
  assert.equal(after.players[0].eliminated, false);
  assert.equal(after.players[1].eliminated, true);
  assert.equal(after.players[2].eliminated, true);

  const lastEntry = after.history[after.history.length - 1];
  assert.equal(lastEntry.tiebreakReplayTriggered, undefined);
  assert.equal(lastEntry.results.find((r) => r.playerId === 'p0')?.signedLivesAfter, 0);
  assert.equal(lastEntry.results.find((r) => r.playerId === 'p1')?.signedLivesAfter, -1);
  assert.equal(lastEntry.results.find((r) => r.playerId === 'p2')?.signedLivesAfter, -1);

  const standings = computeMatchStandings(after);
  assert.equal(standings[0].playerId, 'p0');
  assert.equal(standings[0].rank, 1);
  assert.equal(standings[0].isWinner, true);
  assert.equal(standings[0].finalSignedLives, 0);
  assert.equal(standings[1].rank, 2);
  assert.equal(standings[2].rank, 2);
  assert.deepEqual(
    standings.slice(1).map((s) => s.playerId).sort(),
    ['p1', 'p2']
  );
});

test('simultaneous all-eliminated round: 0, -1, 0 eliminates -1 (3rd) and replays next round between the two 0 players at 1 life', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'ZeroA', isBot: false },
      { id: 'p1', name: 'MenoUno', isBot: true },
      { id: 'p2', name: 'ZeroB', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 4 },
    () => 0.4
  );

  const afterTiebreak = advanceAfterTrick({
    ...base,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...base.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 0
      { ...base.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...base.players[2], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 0
    ],
  });

  assert.equal(afterTiebreak.phase, 'ROUND_SUMMARY');
  assert.deepEqual(afterTiebreak.winnerIds, []);
  assert.equal(afterTiebreak.players[0].eliminated, false);
  assert.equal(afterTiebreak.players[0].lives, 1);
  assert.equal(afterTiebreak.players[1].eliminated, true);
  assert.equal(afterTiebreak.players[1].lives, 0);
  assert.equal(afterTiebreak.players[2].eliminated, false);
  assert.equal(afterTiebreak.players[2].lives, 1);

  const entry = afterTiebreak.history[0];
  assert.equal(entry.tiebreakReplayTriggered, true);
  assert.equal(entry.tiebreakSignedLives, 0);
  assert.equal(entry.leggeIvanTriggered, false);
  assert.equal(entry.results.find((r) => r.playerId === 'p0')?.survivedByTiebreak, true);
  assert.equal(entry.results.find((r) => r.playerId === 'p0')?.revivedByLeggeIvan, false);
  assert.equal(entry.results.find((r) => r.playerId === 'p1')?.eliminatedNow, true);
  assert.equal(entry.results.find((r) => r.playerId === 'p2')?.survivedByTiebreak, true);

  // Next round plays only between p0 and p2; p0 wins, p2 finishes 2nd, p1 finishes 3rd
  const nextRound = startNextRound(afterTiebreak, () => 0.5);
  assert.equal(nextRound.phase, 'BIDDING');
  assert.equal(nextRound.players.find((p) => p.id === 'p1')?.eliminated, true);
  assert.equal(nextRound.players.find((p) => p.id === 'p1')?.hand.length, 0);
  assert.ok((nextRound.players.find((p) => p.id === 'p0')?.hand.length ?? 0) > 0);
  assert.ok((nextRound.players.find((p) => p.id === 'p2')?.hand.length ?? 0) > 0);

  const finished = advanceAfterTrick({
    ...nextRound,
    phase: 'TRICK_COMPLETE',
    players: nextRound.players.map((p) => {
      if (p.id === 'p0') return { ...p, hand: [], declaration: 1, tricksWon: 1 };
      if (p.id === 'p2') return { ...p, hand: [], declaration: 1, tricksWon: 0 };
      return p;
    }),
  });
  assert.equal(finished.phase, 'GAME_OVER');
  assert.deepEqual(finished.winnerIds, ['p0']);
  const standings = computeMatchStandings(finished);
  assert.deepEqual(
    standings.map((s) => ({ id: s.playerId, rank: s.rank })),
    [
      { id: 'p0', rank: 1 },
      { id: 'p2', rank: 2 },
      { id: 'p1', rank: 3 },
    ]
  );
  // Tiebreak replay must NOT falsely grant Miracolato or strip Re dei Pirati
  assert.ok(standings[0].awards.some((a) => a.id === 're_dei_pirati'));
  assert.ok(!standings[0].awards.some((a) => a.id === 'miracolato'));
});

test('simultaneous all-eliminated round: all at 0 or all at -2 triggers replay for everyone at 1 life', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 1, initialCards: 5 },
    () => 0.4
  );

  // All three drop from 1 to 0
  const allZero = advanceAfterTrick({
    ...base,
    phase: 'TRICK_COMPLETE',
    players: base.players.map((p) => ({ ...p, hand: [], lives: 1, declaration: 1, tricksWon: 0 })),
  });
  assert.equal(allZero.phase, 'ROUND_SUMMARY');
  assert.equal(allZero.history[0].tiebreakReplayTriggered, true);
  assert.equal(allZero.history[0].tiebreakSignedLives, 0);
  assert.ok(allZero.players.every((p) => !p.eliminated && p.lives === 1));

  // All three drop from 1 to -2 (missed by 3)
  const allMinusTwo = advanceAfterTrick({
    ...base,
    phase: 'TRICK_COMPLETE',
    players: base.players.map((p) => ({ ...p, hand: [], lives: 1, declaration: 3, tricksWon: 0 })),
  });
  assert.equal(allMinusTwo.phase, 'ROUND_SUMMARY');
  assert.equal(allMinusTwo.history[0].tiebreakReplayTriggered, true);
  assert.equal(allMinusTwo.history[0].tiebreakSignedLives, -2);
  assert.ok(allMinusTwo.players.every((p) => !p.eliminated && p.lives === 1));
});

test('simultaneous all-eliminated round: 0, -1, -2 ranks strictly 1st, 2nd, 3rd and handles asymmetric starting lives', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'Zero', isBot: false },
      { id: 'p1', name: 'MenoUno', isBot: true },
      { id: 'p2', name: 'MenoDue', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5 },
    () => 0.4
  );

  // 0, -1, -2 -> strict 1st, 2nd, 3rd
  const after012 = advanceAfterTrick({
    ...base,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...base.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 0
      { ...base.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...base.players[2], hand: [], lives: 1, declaration: 3, tricksWon: 0 }, // -2
    ],
  });
  assert.equal(after012.phase, 'GAME_OVER');
  assert.deepEqual(after012.winnerIds, ['p0']);
  const standings012 = computeMatchStandings(after012);
  assert.deepEqual(
    standings012.map((s) => ({ id: s.playerId, rank: s.rank, signed: s.finalSignedLives })),
    [
      { id: 'p0', rank: 1, signed: 0 },
      { id: 'p1', rank: 2, signed: -1 },
      { id: 'p2', rank: 3, signed: -2 },
    ]
  );

  // Asymmetric starting lives: p0 has 2 lives and misses by 2 (-> 0), p1 has 1 life and misses by 2 (-> -1), p2 already eliminated
  const asym = advanceAfterTrick({
    ...base,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...base.players[0], hand: [], lives: 2, declaration: 2, tricksWon: 0 }, // 0
      { ...base.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...base.players[2], hand: [], lives: 0, eliminated: true, declaration: null, tricksWon: 0 },
    ],
  });
  assert.equal(asym.phase, 'GAME_OVER');
  assert.deepEqual(asym.winnerIds, ['p0']);
  const standingsAsym = computeMatchStandings(asym);
  assert.equal(standingsAsym[0].playerId, 'p0');
  assert.equal(standingsAsym[0].rank, 1);
  assert.equal(standingsAsym[1].playerId, 'p1');
  assert.equal(standingsAsym[1].rank, 2);
});

test('end-of-game edge cases: all strictly negative (-1, -2, -3), 4-player tiebreak (-1, -1, -2, -3) + subsequent negative finish, and 0/-1/-1/-2 ranks', () => {
  // 1) All strictly negative: -1, -2, -3 -> sole leader at -1 wins immediately
  const threeBase = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5 },
    () => 0.4
  );
  const allNeg = advanceAfterTrick({
    ...threeBase,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...threeBase.players[0], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...threeBase.players[1], hand: [], lives: 1, declaration: 3, tricksWon: 0 }, // -2
      { ...threeBase.players[2], hand: [], lives: 1, declaration: 4, tricksWon: 0 }, // -3
    ],
  });
  assert.equal(allNeg.phase, 'GAME_OVER');
  assert.deepEqual(allNeg.winnerIds, ['p0']);
  assert.deepEqual(
    computeMatchStandings(allNeg).map((s) => ({
      id: s.playerId,
      rank: s.rank,
      signed: s.finalSignedLives,
      winner: s.isWinner,
    })),
    [
      { id: 'p0', rank: 1, signed: -1, winner: true },
      { id: 'p1', rank: 2, signed: -2, winner: false },
      { id: 'p2', rank: 3, signed: -3, winner: false },
    ]
  );

  // 2) 4 players: 0, -1, -1, -2 -> #1, #2, #2, #4
  const fourBase = createMatch(
    [
      { id: 'p0', name: 'A', isBot: false },
      { id: 'p1', name: 'B', isBot: true },
      { id: 'p2', name: 'C', isBot: true },
      { id: 'p3', name: 'D', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5 },
    () => 0.4
  );
  const four0112 = advanceAfterTrick({
    ...fourBase,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...fourBase.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 0
      { ...fourBase.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...fourBase.players[2], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...fourBase.players[3], hand: [], lives: 1, declaration: 3, tricksWon: 0 }, // -2
    ],
  });
  assert.equal(four0112.phase, 'GAME_OVER');
  assert.deepEqual(four0112.winnerIds, ['p0']);
  assert.deepEqual(
    computeMatchStandings(four0112).map((s) => ({ id: s.playerId, rank: s.rank })),
    [
      { id: 'p0', rank: 1 },
      { id: 'p1', rank: 2 },
      { id: 'p2', rank: 2 },
      { id: 'p3', rank: 4 },
    ]
  );

  // 3) 4 players: -1, -1, -2, -3 -> p0 & p1 replay with 1 life; p2 (-2) & p3 (-3) eliminated immediately
  //    and on final standings after p0 beats p1 (-1 vs -2), ranks are strictly 1, 2, 3, 4
  const fourTiebreak = advanceAfterTrick({
    ...fourBase,
    leggeIvanUsed: true,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...fourBase.players[0], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...fourBase.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...fourBase.players[2], hand: [], lives: 1, declaration: 3, tricksWon: 0 }, // -2
      { ...fourBase.players[3], hand: [], lives: 1, declaration: 4, tricksWon: 0 }, // -3
    ],
  });
  assert.equal(fourTiebreak.phase, 'ROUND_SUMMARY');
  assert.equal(fourTiebreak.history[0].tiebreakReplayTriggered, true);
  assert.equal(fourTiebreak.history[0].tiebreakSignedLives, -1);
  assert.deepEqual(
    fourTiebreak.players.map((p) => ({ id: p.id, lives: p.lives, elim: p.eliminated })),
    [
      { id: 'p0', lives: 1, elim: false },
      { id: 'p1', lives: 1, elim: false },
      { id: 'p2', lives: 0, elim: true },
      { id: 'p3', lives: 0, elim: true },
    ]
  );
  const nextR = startNextRound(fourTiebreak, () => 0.4);
  const finalNeg = advanceAfterTrick({
    ...nextR,
    phase: 'TRICK_COMPLETE',
    players: nextR.players.map((p) => {
      if (p.id === 'p0') return { ...p, hand: [], declaration: 2, tricksWon: 0 }; // -1
      if (p.id === 'p1') return { ...p, hand: [], declaration: 3, tricksWon: 0 }; // -2
      return p;
    }),
  });
  assert.equal(finalNeg.phase, 'GAME_OVER');
  assert.deepEqual(finalNeg.winnerIds, ['p0']);
  assert.deepEqual(
    computeMatchStandings(finalNeg).map((s) => ({
      id: s.playerId,
      rank: s.rank,
      signed: s.finalSignedLives,
    })),
    [
      { id: 'p0', rank: 1, signed: -1 },
      { id: 'p1', rank: 2, signed: -2 },
      { id: 'p2', rank: 3, signed: -2 },
      { id: 'p3', rank: 4, signed: -3 },
    ]
  );
});

test('end-of-game edge cases: unused normal Legge Ivan saves all dying players even on simultaneous 0/-1/-2, and 2-player Legge Ivan ∞+ vs normal Legge Ivan behaves cleanly', () => {
  // 1) Unused Legge Ivan with 3 players dropping simultaneously to 0, -1, -2 -> ALL 3 revive with 1 life and Legge Ivan is consumed
  const threeBase = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'p1', name: 'Mario', isBot: true },
      { id: 'p2', name: 'Luigi', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5 },
    () => 0.4,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );
  const allRevived = advanceAfterTrick({
    ...threeBase,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...threeBase.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // 0
      { ...threeBase.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // -1
      { ...threeBase.players[2], hand: [], lives: 1, declaration: 3, tricksWon: 0 }, // -2
    ],
  });
  assert.equal(allRevived.phase, 'ROUND_SUMMARY');
  assert.equal(allRevived.leggeIvanUsed, true);
  assert.equal(allRevived.history[0].leggeIvanTriggered, true);
  assert.equal(allRevived.history[0].leggeIvanPerpetualTriggered, undefined);
  assert.equal(allRevived.history[0].tiebreakReplayTriggered, undefined);
  assert.ok(allRevived.players.every((p) => !p.eliminated && p.lives === 1));
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(allRevived, 'ivan'), false);

  // 2) 2 players left (Ivan with ∞+ vs Mario): Ivan dies alone -> Legge Ivan ∞+ triggers (not consumed);
  //    then Mario dies alone -> normal Legge Ivan triggers (consumed);
  //    then both die simultaneously (0 vs -1) -> Ivan wins via negative tiebreak and earns Miracolato
  const duel = createMatch(
    [
      { id: 'ivan', name: 'Ivan', isBot: false },
      { id: 'mario', name: 'Mario', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 2, initialCards: 5 },
    () => 0.4,
    { specialRulesByPlayer: { ivan: ['legge_ivan_perpetua'] } }
  );
  const r1 = advanceAfterTrick({
    ...duel,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...duel.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // Ivan 0
      { ...duel.players[1], hand: [], lives: 2, declaration: 0, tricksWon: 0 }, // Mario 2
    ],
  });
  assert.equal(r1.phase, 'ROUND_SUMMARY');
  assert.equal(r1.leggeIvanUsed, false);
  assert.equal(r1.history[0].leggeIvanPerpetualTriggered, true);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(r1, 'ivan'), true);

  const r2Start = startNextRound(r1, () => 0.4);
  const r2 = advanceAfterTrick({
    ...r2Start,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...r2Start.players[0], hand: [], lives: 1, declaration: 0, tricksWon: 0 }, // Ivan 1
      { ...r2Start.players[1], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // Mario 0
    ],
  });
  assert.equal(r2.phase, 'ROUND_SUMMARY');
  assert.equal(r2.leggeIvanUsed, true);
  assert.equal(r2.history[1].leggeIvanTriggered, true);
  assert.equal(r2.history[1].leggeIvanPerpetualTriggered, undefined);
  assert.equal(isPerpetualLeggeIvanActiveForPlayer(r2, 'ivan'), false);

  const r3Start = startNextRound(r2, () => 0.4);
  const r3 = advanceAfterTrick({
    ...r3Start,
    phase: 'TRICK_COMPLETE',
    players: [
      { ...r3Start.players[0], hand: [], lives: 1, declaration: 1, tricksWon: 0 }, // Ivan 0
      { ...r3Start.players[1], hand: [], lives: 1, declaration: 2, tricksWon: 0 }, // Mario -1
    ],
  });
  assert.equal(r3.phase, 'GAME_OVER');
  assert.deepEqual(r3.winnerIds, ['ivan']);
  const duelStandings = computeMatchStandings(r3);
  assert.deepEqual(
    duelStandings.map((s) => ({ id: s.playerId, rank: s.rank, signed: s.finalSignedLives })),
    [
      { id: 'ivan', rank: 1, signed: 0 },
      { id: 'mario', rank: 2, signed: -1 },
    ]
  );
  assert.ok(duelStandings[0].awards.some((a) => a.id === 'miracolato'));
  assert.ok(!duelStandings[0].awards.some((a) => a.id === 're_dei_pirati'));
});

test('getBiscaHandReactionKey stays constant across BIDDING, every trick, TRICK_COMPLETE, and ROUND_SUMMARY of a round and advances only on next round', () => {
  const base = createMatch(
    [
      { id: 'p1', name: 'Capitano', isBot: false },
      { id: 'p2', name: 'Ciurma', isBot: false },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 },
    () => 0.25
  );
  assert.equal(getBiscaHandReactionKey(base), '0');

  const b1 = submitDeclaration(base, base.players[base.turnIndex].id, 1);
  const playing1 = submitDeclaration(b1, b1.players[b1.turnIndex].id, 0);
  assert.equal(playing1.phase, 'PLAYING');
  assert.equal(getBiscaHandReactionKey(playing1), '0');

  const p1Actor = playing1.players[playing1.turnIndex];
  const afterFirstCard = playCard(playing1, p1Actor.id, p1Actor.hand[0].id);
  assert.equal(getBiscaHandReactionKey(afterFirstCard), '0');

  const p2Actor = afterFirstCard.players[afterFirstCard.turnIndex];
  const trick1Done = playCard(afterFirstCard, p2Actor.id, p2Actor.hand[0].id);
  assert.equal(trick1Done.phase, 'TRICK_COMPLETE');
  assert.equal(getBiscaHandReactionKey(trick1Done), '0');

  const playing2 = advanceAfterTrick(trick1Done);
  assert.equal(playing2.phase, 'PLAYING');
  assert.equal(playing2.roundIndex, 0);
  assert.equal(getBiscaHandReactionKey(playing2), '0');

  const round2 = startNextRound({ ...playing2, phase: 'ROUND_SUMMARY' }, () => 0.4);
  assert.equal(round2.roundIndex, 1);
  assert.equal(getBiscaHandReactionKey(round2), '1');
});

test('setMatchPremove with allowActiveTurn allows first-to-act premove during pause while preserving blind/1-card guards', () => {
  const base = createMatch(
    [
      { id: 'p0', name: 'Capitano', isBot: false },
      { id: 'p1', name: 'Bot1', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 },
    () => 0.3
  );
  const b1 = submitDeclaration(base, base.players[base.turnIndex].id, 1);
  const playing = submitDeclaration(b1, b1.players[b1.turnIndex].id, 0);
  assert.equal(playing.phase, 'PLAYING');

  const active = playing.players[playing.turnIndex];
  const card = active.hand[0];

  // Still forbidden without allowActiveTurn
  assert.throws(() => setMatchPremove(playing, active.id, card.id));

  // Allowed with allowActiveTurn: true (2+ cards, non-blind)
  const locked = setMatchPremove(playing, active.id, card.id, undefined, {
    allowActiveTurn: true,
  });
  assert.equal(locked.premoves?.length, 1);
  assert.equal(locked.premoves?.[0].playerId, active.id);
  assert.equal(locked.premoves?.[0].cardId, card.id);

  // Guard for 1-card hand still holds even with allowActiveTurn
  const oneCardState = {
    ...playing,
    players: playing.players.map((p) =>
      p.id === active.id ? { ...p, hand: [card] } : p
    ),
  };
  assert.throws(() =>
    setMatchPremove(oneCardState, active.id, card.id, undefined, { allowActiveTurn: true })
  );
});

test('canSimulateBiscaBotsToEnd and simulateBiscaBotsToEnd finish bot-only matches rapidly preserving original rules', () => {
  const base = createMatch(
    [
      { id: 'h1', name: 'Umano', isBot: false },
      { id: 'b1', name: 'Barbanera', isBot: true },
      { id: 'b2', name: 'Sparrow', isBot: true },
      { id: 'b3', name: 'Morgan', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5, botDifficulty: 'difficile' },
    () => 0.42
  );

  // Not ROUND_SUMMARY -> false
  assert.equal(canSimulateBiscaBotsToEnd(base), false);

  // Human still alive in ROUND_SUMMARY -> false
  const summaryWithHuman = { ...base, phase: 'ROUND_SUMMARY' as const };
  assert.equal(canSimulateBiscaBotsToEnd(summaryWithHuman), false);

  // Human eliminated, 3 bots alive -> true and simulates to GAME_OVER quickly
  const summaryBotsOnly = {
    ...summaryWithHuman,
    players: summaryWithHuman.players.map((p) =>
      p.id === 'h1' ? { ...p, eliminated: true, lives: 0 } : p
    ),
  };
  assert.equal(canSimulateBiscaBotsToEnd(summaryBotsOnly), true);

  const startedAt = Date.now();
  const finished = simulateBiscaBotsToEnd(summaryBotsOnly, { rng: () => 0.37 });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(finished.phase, 'GAME_OVER');
  assert.ok(finished.winnerIds.length >= 1);
  assert.ok(finished.winnerIds.every((id) => id !== 'h1'));
  assert.equal(finished.rules.botDifficulty, 'difficile');
  assert.ok(finished.history.length >= 1);
  assert.ok(elapsedMs < 300, `Expected fast bot simulation (<300ms), took ${elapsedMs}ms`);
});

test('Bisca counter badges are awarded only to the match leader(s), sharing ties and mirroring stats', () => {
  const base = createMatch(
    [
      { id: 'p1', name: 'Uno', isBot: false },
      { id: 'p2', name: 'Due', isBot: true },
      { id: 'p3', name: 'Tre', isBot: true },
      { id: 'p4', name: 'Quattro', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 4, initialCards: 5 },
    () => 0.25
  );

  const finished = {
    ...base,
    phase: 'GAME_OVER' as const,
    winnerIds: ['p1'],
    players: [
      { ...base.players[0], lives: 2, eliminated: false },
      { ...base.players[1], lives: 0, eliminated: true },
      { ...base.players[2], lives: 0, eliminated: true },
      { ...base.players[3], lives: 0, eliminated: true },
    ],
    awardEvents: [
      // attonnato: p2 (2) > p3 (1) -> only p2
      { kind: 'attonnato' as const, playerId: 'p2', roundNumber: 1 },
      { kind: 'attonnato' as const, playerId: 'p2', roundNumber: 3 },
      { kind: 'attonnato' as const, playerId: 'p3', roundNumber: 1 },
      // piccionato: p3 (1) == p4 (1) -> tie, both get it
      { kind: 'piccionato' as const, playerId: 'p3', roundNumber: 1 },
      { kind: 'piccionato' as const, playerId: 'p2', roundNumber: 3 },
      // serpiente: p1 (2) > p2 (1) -> only p1
      { kind: 'serpente' as const, playerId: 'p1', roundNumber: 1 },
      { kind: 'serpente' as const, playerId: 'p1', roundNumber: 3 },
      { kind: 'serpente' as const, playerId: 'p4', roundNumber: 3 },
      // marraffa: p1 (2) == p4 (2) -> tie, both get it (both lose 0 lives in rounds 1 & 2)
      { kind: 'marraffa' as const, playerId: 'p1', roundNumber: 1 },
      { kind: 'marraffa' as const, playerId: 'p1', roundNumber: 3 },
      { kind: 'marraffa' as const, playerId: 'p4', roundNumber: 1 },
      { kind: 'marraffa' as const, playerId: 'p4', roundNumber: 3 },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 4,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          // p1: All-In #1, 0 lives lost
          { playerId: 'p1', name: 'Uno', declared: 4, won: 4, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
          // p2: Termopili #1 (-2), 0 All-In
          { playerId: 'p2', name: 'Due', declared: 0, won: 2, livesDelta: -2, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          // p3: Termopili #1 (-2), 0 All-In
          { playerId: 'p3', name: 'Tre', declared: 2, won: 0, livesDelta: -2, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          // p4: 0 lives lost
          { playerId: 'p4', name: 'Quattro', declared: 0, won: 0, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          // p1: All-In #2
          { playerId: 'p1', name: 'Uno', declared: 3, won: 3, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
          // p2: All-In #1 (lower than p1's 2!), Termopili #2 (-2 -> elim)
          { playerId: 'p2', name: 'Due', declared: 3, won: 3, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          // p3: 0 lives lost
          { playerId: 'p3', name: 'Tre', declared: 0, won: 0, livesDelta: 0, livesAfter: 2, eliminatedNow: false, revivedByLeggeIvan: false },
          // p4: 0 lives lost
          { playerId: 'p4', name: 'Quattro', declared: 0, won: 0, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
      {
        roundNumber: 3,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          { playerId: 'p1', name: 'Uno', declared: 0, won: 0, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
          // p2: Termopili #2 (-2)
          { playerId: 'p2', name: 'Due', declared: 3, won: 1, livesDelta: -2, livesAfter: 0, eliminatedNow: true, revivedByLeggeIvan: false },
          // p3: -1 life (stays at 1 termopili)
          { playerId: 'p3', name: 'Tre', declared: 0, won: 1, livesDelta: -1, livesAfter: 1, eliminatedNow: false, revivedByLeggeIvan: false },
          { playerId: 'p4', name: 'Quattro', declared: 0, won: 0, livesDelta: 0, livesAfter: 4, eliminatedNow: false, revivedByLeggeIvan: false },
        ],
      },
    ],
  };

  const standings = computeMatchStandings(finished);
  const byId = new Map(standings.map((s) => [s.playerId, s]));
  const idsOf = (pid: string) => new Set(byId.get(pid)!.awards.map((a) => a.id));

  // attonnato: p2 has 2, p3 has 1 -> only p2
  assert.equal(byId.get('p2')!.awards.find((a) => a.id === 'attonnato')?.count, 2);
  assert.equal(idsOf('p3').has('attonnato'), false);

  // piccionato: p3 and p2 tied at 1 -> both get it
  assert.equal(byId.get('p3')!.awards.find((a) => a.id === 'piccionato')?.count, 1);
  assert.equal(byId.get('p2')!.awards.find((a) => a.id === 'piccionato')?.count, 1);

  // serpiente: p1 has 2, p4 has 1 -> only p1
  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'serpiente')?.count, 2);
  assert.equal(idsOf('p4').has('serpiente'), false);

  // marraffa: p1 and p4 tied at 2 -> both get it
  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'marraffa')?.count, 2);
  assert.equal(byId.get('p4')!.awards.find((a) => a.id === 'marraffa')?.count, 2);

  // all_in: p1 has 2, p2 has 1 -> only p1
  assert.equal(byId.get('p1')!.awards.find((a) => a.id === 'all_in')?.count, 2);
  assert.equal(idsOf('p2').has('all_in'), false);

  // termopili: p2 has 2, p3 has 1 -> only p2
  assert.equal(byId.get('p2')!.awards.find((a) => a.id === 'termopili')?.count, 2);
  assert.equal(idsOf('p3').has('termopili'), false);

  // buildBiscaMatchPlayerStats mirrors exact leader-only awards
  const statsById = new Map(buildBiscaMatchPlayerStats(finished).map((r) => [r.playerId, r.badges]));
  assert.equal(statsById.get('p1')?.serpiente, 2);
  assert.equal(statsById.get('p2')?.serpiente, undefined);
  assert.equal(statsById.get('p1')?.all_in, 2);
  assert.equal(statsById.get('p2')?.all_in, undefined);
  assert.equal(statsById.get('p2')?.attonnato, 2);
  assert.equal(statsById.get('p3')?.attonnato, undefined);
  assert.equal(statsById.get('p2')?.termopili, 2);
  assert.equal(statsById.get('p3')?.termopili, undefined);
});


