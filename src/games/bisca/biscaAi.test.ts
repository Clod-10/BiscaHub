import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, DEFAULT_BISCA_RULES, type BiscaMatchState } from './biscaEngine';
import {
  buildUnseenWinProbTable,
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
  evaluateDifficileTrapOpportunity,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  inferTableTrickUpperBounds,
  listCandidateActions,
} from './biscaAi';
import { decodeQuantizedMlp } from '../rlMlp';
import {
  MAESTRO_BID_FEATURE_DIM,
  MAESTRO_BID_V4_DIM,
  MAESTRO_PLAY_Q_FEATURE_DIM,
  MAESTRO_PLAY_Q_V4_DIM,
  MAESTRO_WORLD_VALUE_V4_DIM,
  extractAllMaestroPlayQFeatureVectorsV4,
  extractBiscaWorldValueFeatures,
  extractMaestroBidFeatures,
  extractMaestroBidFeaturesV4,
  extractMaestroPlayQFeatures,
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNet,
} from './biscaMaestroRlFeatures';
import {
  buildBiscaBayesianProfile,
  solveBiscaExact2Card,
} from './biscaMaestroAi';
import {
  MAESTRO_BID_WEIGHTS,
  MAESTRO_PLAY_Q_WEIGHTS,
} from './biscaMaestroRlWeights';

function buildDifficileMatch(overrides: Partial<BiscaMatchState>): BiscaMatchState {
  const base = createMatch(
    [
      { id: 'bot-1', name: 'Bot1', isBot: true },
      { id: 'p2', name: 'Opp2', isBot: false },
      { id: 'p3', name: 'Opp3', isBot: true },
    ],
    {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'difficile',
      initialCards: 3,
      initialLives: 3,
    }
  );
  return {
    ...base,
    phase: 'PLAYING',
    roundSequence: [3, 2, 1],
    roundIndex: 0,
    ...overrides,
  };
}

test('difficile bot executes upward Piccionato with Asso di Denari MAX over needy opponent Re di Denari when safe', () => {
  const match = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'coppe-2', suit: 'coppe', rank: 2 },
      { id: 'coppe-3', suit: 'coppe', rank: 3 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'denari-10', suit: 'denari', rank: 10 } },
      { playerId: 'p3', card: { id: 'bastoni-5', suit: 'bastoni', rank: 5 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'spade-3', suit: 'spade', rank: 3 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'coppe-4', suit: 'coppe', rank: 4 }],
      },
    ],
  });

  const trapMax = evaluateDifficileTrapOpportunity(
    match,
    0,
    { card: { id: 'denari-1', suit: 'denari', rank: 1 }, aceChoice: 'max' },
    [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }, { id: 'coppe-4', suit: 'coppe', rank: 4 }]
  );
  assert.equal(trapMax.causesPiccionato, true);
  assert.ok(trapMax.immediateBonus >= 2.6);

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(play.cardId, 'denari-1');
  assert.equal(play.aceChoice, 'max');
});

test('difficile bot executes downward Piccionato with Asso di Denari MIN under satisfied Asso di Bastoni when safe', () => {
  // 2 active players left (p3 eliminated): p2 has 1/1 tricks and led bastoni-1 (lowest card above Ace MIN).
  // Bot needs 0 tricks with [denari-1, denari-9] -> denari-1 'min' ducks safely AND triggers downward Piccionato!
  const match = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'coppe-2', suit: 'coppe', rank: 2 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
      { id: 'denari-8', suit: 'denari', rank: 8 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'denari-9', suit: 'denari', rank: 9 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 1,
        hand: [{ id: 'coppe-3', suit: 'coppe', rank: 3 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 0,
        eliminated: true,
        declaration: 0,
        tricksWon: 0,
        hand: [],
      },
    ],
  });

  const trapMin = evaluateDifficileTrapOpportunity(
    match,
    0,
    { card: { id: 'denari-1', suit: 'denari', rank: 1 }, aceChoice: 'min' },
    [{ id: 'coppe-3', suit: 'coppe', rank: 3 }]
  );
  assert.equal(trapMin.causesPiccionato, true);
  assert.ok(trapMin.immediateBonus >= 2.6);

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(play.cardId, 'denari-1');
  assert.equal(play.aceChoice, 'min');
});

test('difficile bot prefers immediate Attonnato (H+1 or H-1) when safe and refuses traps that sabotage its own bid', () => {
  // Bot needs 1 trick, holds [coppe-9, coppe-10] against tableTrick [p2: coppe-8, p3: bastoni-2].
  // Unseen cards are high denari (denari-9, denari-10), so both coppe-9 and coppe-10 lose Trick 2 identically,
  // making immediate H+1 Attonnato (coppe-9 over p2's coppe-8) completely safe and strictly preferred!
  const safeAttonnatoMatch = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'denari-2', suit: 'denari', rank: 2 },
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'denari-4', suit: 'denari', rank: 4 },
      { id: 'denari-5', suit: 'denari', rank: 5 },
      { id: 'denari-6', suit: 'denari', rank: 6 },
      { id: 'denari-7', suit: 'denari', rank: 7 },
      { id: 'denari-8', suit: 'denari', rank: 8 },
      { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
      { id: 'bastoni-4', suit: 'bastoni', rank: 4 },
      { id: 'bastoni-5', suit: 'bastoni', rank: 5 },
      { id: 'bastoni-6', suit: 'bastoni', rank: 6 },
      { id: 'bastoni-7', suit: 'bastoni', rank: 7 },
      { id: 'bastoni-8', suit: 'bastoni', rank: 8 },
      { id: 'bastoni-9', suit: 'bastoni', rank: 9 },
      { id: 'bastoni-10', suit: 'bastoni', rank: 10 },
      { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
      { id: 'spade-1', suit: 'spade', rank: 1 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
      { id: 'spade-3', suit: 'spade', rank: 3 },
      { id: 'spade-4', suit: 'spade', rank: 4 },
      { id: 'spade-5', suit: 'spade', rank: 5 },
      { id: 'spade-6', suit: 'spade', rank: 6 },
      { id: 'spade-7', suit: 'spade', rank: 7 },
      { id: 'spade-8', suit: 'spade', rank: 8 },
      { id: 'spade-9', suit: 'spade', rank: 9 },
      { id: 'spade-10', suit: 'spade', rank: 10 },
      { id: 'coppe-1', suit: 'coppe', rank: 1 },
      { id: 'coppe-2', suit: 'coppe', rank: 2 },
      { id: 'coppe-3', suit: 'coppe', rank: 3 },
      { id: 'coppe-4', suit: 'coppe', rank: 4 },
      { id: 'coppe-5', suit: 'coppe', rank: 5 },
      { id: 'coppe-6', suit: 'coppe', rank: 6 },
      { id: 'coppe-7', suit: 'coppe', rank: 7 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'coppe-8', suit: 'coppe', rank: 8 } },
      { playerId: 'p3', card: { id: 'bastoni-2', suit: 'bastoni', rank: 2 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'coppe-9', suit: 'coppe', rank: 9 },
          { id: 'coppe-10', suit: 'coppe', rank: 10 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'denari-9', suit: 'denari', rank: 9 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'denari-10', suit: 'denari', rank: 10 }],
      },
    ],
  });

  const safeTrap = evaluateDifficileTrapOpportunity(
    safeAttonnatoMatch,
    0,
    { card: { id: 'coppe-9', suit: 'coppe', rank: 9 } },
    [{ id: 'denari-9', suit: 'denari', rank: 9 }, { id: 'denari-10', suit: 'denari', rank: 10 }]
  );
  assert.equal(safeTrap.causesAttonnato, true);
  assert.ok(safeTrap.immediateBonus >= 1.6);

  const safePlay = chooseSmartBotPlay(safeAttonnatoMatch, 'bot-1');
  assert.equal(safePlay.cardId, 'coppe-9');

  // Self-preservation check: bot has already made its bid (0/0) and holds [denari-1, bastoni-2]
  // while needy Opp2 played denari-10. Bot MUST NOT overshoot its own bid just to Piccionato Opp2!
  const selfPreserveMatch = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    tableTrick: [
      { playerId: 'p2', card: { id: 'denari-10', suit: 'denari', rank: 10 } },
      { playerId: 'p3', card: { id: 'bastoni-3', suit: 'bastoni', rank: 3 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'bastoni-4', suit: 'bastoni', rank: 4 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'spade-4', suit: 'spade', rank: 4 }],
      },
    ],
  });

  const preservePlay = chooseSmartBotPlay(selfPreserveMatch, 'bot-1');
  assert.notEqual(
    `${preservePlay.cardId}:${preservePlay.aceChoice ?? ''}`,
    'denari-1:max',
    'difficile bot must not sacrifice its own exact bid just for Piccionato'
  );
});

test('difficile AI detects generalized Piccionato when denari-10 was already played earlier in round', () => {
  const match = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'denari-10', suit: 'denari', rank: 10 },
      { id: 'coppe-2', suit: 'coppe', rank: 2 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'denari-9', suit: 'denari', rank: 9 } },
      { playerId: 'p3', card: { id: 'bastoni-5', suit: 'bastoni', rank: 5 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'spade-3', suit: 'spade', rank: 3 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'coppe-4', suit: 'coppe', rank: 4 }],
      },
    ],
  });

  const evalTrap = evaluateDifficileTrapOpportunity(
    match,
    0,
    { card: { id: 'denari-1', suit: 'denari', rank: 1 }, aceChoice: 'max' },
    [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }, { id: 'coppe-4', suit: 'coppe', rank: 4 }]
  );
  assert.equal(evalTrap.causesPiccionato, true);
  assert.ok(evalTrap.immediateBonus >= 2.6);

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(play.cardId, 'denari-1');
  assert.equal(play.aceChoice, 'max');
});

test('difficile AI detects generalized Attonnato when intermediate cards were already played earlier in round', () => {
  const match = buildDifficileMatch({
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'coppe-8', suit: 'coppe', rank: 8 },
      { id: 'coppe-9', suit: 'coppe', rank: 9 },
      { id: 'denari-2', suit: 'denari', rank: 2 },
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'denari-4', suit: 'denari', rank: 4 },
      { id: 'denari-5', suit: 'denari', rank: 5 },
      { id: 'denari-6', suit: 'denari', rank: 6 },
      { id: 'denari-7', suit: 'denari', rank: 7 },
      { id: 'denari-8', suit: 'denari', rank: 8 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'coppe-7', suit: 'coppe', rank: 7 } },
      { playerId: 'p3', card: { id: 'bastoni-2', suit: 'bastoni', rank: 2 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'coppe-10', suit: 'coppe', rank: 10 },
          { id: 'spade-10', suit: 'spade', rank: 10 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'denari-9', suit: 'denari', rank: 9 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'denari-10', suit: 'denari', rank: 10 }],
      },
    ],
  });

  const evalTrap = evaluateDifficileTrapOpportunity(
    match,
    0,
    { card: { id: 'coppe-10', suit: 'coppe', rank: 10 } },
    [{ id: 'denari-9', suit: 'denari', rank: 9 }, { id: 'denari-10', suit: 'denari', rank: 10 }]
  );
  assert.equal(evalTrap.causesAttonnato, true);
  assert.ok(evalTrap.immediateBonus >= 1.6);

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(play.cardId, 'coppe-10');
});

test('difficile bots do not declare 0 unforced when holding 9 di Denari or strong multi-trick hands across 4-8 players', async () => {
  const { chooseSmartBotDeclaration } = await import('./biscaAi');

  // 8-player 5-card round with 9 di Denari + 4 medium/weak cards (not dealer-forced)
  const players8 = Array.from({ length: 8 }, (_, idx) => ({
    id: `p${idx}`,
    name: `Bot${idx}`,
    isBot: true,
  }));
  const base8 = createMatch(players8, {
    ...DEFAULT_BISCA_RULES,
    botDifficulty: 'difficile',
    initialCards: 5,
    initialLives: 3,
  });
  const m8CaseA: BiscaMatchState = {
    ...base8,
    phase: 'BIDDING',
    roundSequence: [5, 4, 3, 2, 1],
    roundIndex: 0,
    dealerIndex: 0,
    leadPlayerIndex: 7,
    turnIndex: 3,
    players: base8.players.map((p, idx) => {
      if (idx === 7 || idx === 4) return { ...p, declaration: 0 };
      if (idx === 6 || idx === 5) return { ...p, declaration: 1 };
      if (idx === 3) {
        return {
          ...p,
          hand: [
            { id: 'spade-5', suit: 'spade', rank: 5 },
            { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
            { id: 'spade-4', suit: 'spade', rank: 4 },
            { id: 'denari-9', suit: 'denari', rank: 9 },
            { id: 'bastoni-9', suit: 'bastoni', rank: 9 },
          ],
        };
      }
      return p;
    }),
  };
  assert.ok(
    chooseSmartBotDeclaration(m8CaseA, 'p3', () => 0.5) >= 1,
    '8-player difficile bot holding 9 di Denari should declare at least 1'
  );

  // 8-player 5-card round with 9 di Denari and zero Bastoni escapes
  const m8CaseB: BiscaMatchState = {
    ...base8,
    phase: 'BIDDING',
    roundSequence: [5, 4, 3, 2, 1],
    roundIndex: 0,
    dealerIndex: 0,
    leadPlayerIndex: 7,
    turnIndex: 5,
    players: base8.players.map((p, idx) => {
      if (idx === 7 || idx === 6) return { ...p, declaration: 0 };
      if (idx === 5) {
        return {
          ...p,
          hand: [
            { id: 'denari-9', suit: 'denari', rank: 9 },
            { id: 'coppe-5', suit: 'coppe', rank: 5 },
            { id: 'spade-6', suit: 'spade', rank: 6 },
            { id: 'spade-10', suit: 'spade', rank: 10 },
            { id: 'spade-8', suit: 'spade', rank: 8 },
          ],
        };
      }
      return p;
    }),
  };
  assert.ok(
    chooseSmartBotDeclaration(m8CaseB, 'p5', () => 0.5) >= 1,
    '8-player difficile bot holding 9 di Denari without low escapes should declare >= 1'
  );

  // 4-player 5-card round with Asso di Denari + Re di Coppe + Spade 9
  const players4 = Array.from({ length: 4 }, (_, idx) => ({
    id: `p${idx}`,
    name: `Bot${idx}`,
    isBot: true,
  }));
  const base4 = createMatch(players4, {
    ...DEFAULT_BISCA_RULES,
    botDifficulty: 'difficile',
    initialCards: 5,
    initialLives: 3,
  });
  const m4AceCoppe: BiscaMatchState = {
    ...base4,
    phase: 'BIDDING',
    roundSequence: [5, 4, 3, 2, 1],
    roundIndex: 0,
    dealerIndex: 0,
    leadPlayerIndex: 3,
    turnIndex: 1,
    players: base4.players.map((p, idx) =>
      idx === 1
        ? {
            ...p,
            hand: [
              { id: 'coppe-10', suit: 'coppe', rank: 10 },
              { id: 'coppe-4', suit: 'coppe', rank: 4 },
              { id: 'denari-1', suit: 'denari', rank: 1 },
              { id: 'spade-9', suit: 'spade', rank: 9 },
              { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
            ],
          }
        : p
    ),
  };
  assert.ok(
    chooseSmartBotDeclaration(m4AceCoppe, 'p1', () => 0.5) >= 1,
    '4-player difficile bot holding Asso di Denari + Re di Coppe should declare >= 1'
  );
});

test('new Avanzato uses exact non-clairvoyant Bayesian inference in 1-card blind rounds', async () => {
  const { chooseSmartBotDeclaration } = await import('./biscaAi');

  // 2-player blind round: opponent holds spade-10 (right near the median of the deck).
  // Bot cannot see its own card; it only sees opponent's spade-10 and opponent's public declaration.
  const base = createMatch(
    [
      { id: 'bot-1', name: 'Bot1', isBot: true },
      { id: 'opp-1', name: 'Opp1', isBot: false },
    ],
    {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'difficile',
      initialCards: 1,
      initialLives: 3,
    }
  );

  // Case A: Opponent saw bot's forehead card and declared 0 -> likely bot holds a strong card (> spade-10) -> bot bids 1
  const oppBidZero: BiscaMatchState = {
    ...base,
    phase: 'BIDDING',
    roundSequence: [1],
    roundIndex: 0,
    dealerIndex: 0,
    leadPlayerIndex: 1,
    turnIndex: 0,
    players: [
      {
        ...base.players[0],
        id: 'bot-1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        hand: [{ id: 'bastoni-2', suit: 'bastoni', rank: 2 }], // Hidden to bot! Must NOT be peeked!
      },
      {
        ...base.players[1],
        id: 'opp-1',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 0,
        hand: [{ id: 'spade-10', suit: 'spade', rank: 10 }],
      },
    ],
  };
  assert.equal(
    chooseSmartBotDeclaration(oppBidZero, 'bot-1'),
    1,
    'When opponent with median card declares 0, Avanzato infers its own hidden card is likely strong and bids 1'
  );

  // Case B: Opponent saw bot's forehead card and declared 1 -> likely bot holds a weak card (< spade-10) -> bot bids 0
  const oppBidOne: BiscaMatchState = {
    ...oppBidZero,
    players: [
      {
        ...oppBidZero.players[0],
        hand: [{ id: 'denari-10', suit: 'denari', rank: 10 }], // Hidden to bot! Must NOT be peeked!
      },
      {
        ...oppBidZero.players[1],
        declaration: 1,
      },
    ],
  };
  assert.equal(
    chooseSmartBotDeclaration(oppBidOne, 'bot-1'),
    0,
    'When opponent with median card declares 1, Avanzato infers its own hidden card is likely weak and bids 0 (proving non-clairvoyance)'
  );
});

test('shifted Intermedio tier inherits old Avanzato Piccionato trap awareness', () => {
  const match = buildDifficileMatch({
    rules: {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'intermedio',
      initialCards: 3,
      initialLives: 3,
    },
    turnIndex: 0,
    leadPlayerIndex: 1,
    playedInRound: [
      { id: 'coppe-2', suit: 'coppe', rank: 2 },
      { id: 'coppe-3', suit: 'coppe', rank: 3 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
    ],
    tableTrick: [
      { playerId: 'p2', card: { id: 'denari-10', suit: 'denari', rank: 10 } },
      { playerId: 'p3', card: { id: 'bastoni-5', suit: 'bastoni', rank: 5 } },
    ],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'spade-3', suit: 'spade', rank: 3 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 2,
        tricksWon: 0,
        hand: [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [{ id: 'coppe-4', suit: 'coppe', rank: 4 }],
      },
    ],
  });

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(play.cardId, 'denari-1');
  assert.equal(play.aceChoice, 'max');
});

test('leading with [Asso di Denari, non-Ace] and 1 trick needed saves Asso di Denari for guaranteed final trick', () => {
  const match = buildDifficileMatch({
    rules: {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'difficile',
      initialCards: 2,
      initialLives: 3,
    },
    turnIndex: 0,
    leadPlayerIndex: 0,
    playedInRound: [],
    tableTrick: [],
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'coppe-7', suit: 'coppe', rank: 7 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: 1,
        tricksWon: 0,
        hand: [
          { id: 'denari-9', suit: 'denari', rank: 9 },
          { id: 'spade-4', suit: 'spade', rank: 4 },
        ],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: 0,
        tricksWon: 0,
        hand: [
          { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
          { id: 'spade-2', suit: 'spade', rank: 2 },
        ],
      },
    ],
  });

  const play = chooseSmartBotPlay(match, 'bot-1');
  assert.equal(
    play.cardId,
    'coppe-7',
    'Leading non-Ace guarantees exact 1 trick via Asso di Denari (min if coppe-7 wins, max if coppe-7 loses)'
  );
});

test('Maestro Bisca AI is strictly non-clairvoyant on both blind 1-card bids and multi-card rounds', () => {
  // 1. Blind 1-card bid: mutating bot own hidden card MUST NOT alter declaration!
  const blindBase = buildDifficileMatch({
    rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'maestro', initialCards: 1, initialLives: 3 },
    roundSequence: [1],
    roundIndex: 0,
    phase: 'BIDDING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    dealerIndex: 2,
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [{ id: 'denari-1', suit: 'denari', rank: 1 }],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [{ id: 'coppe-9', suit: 'coppe', rank: 9 }],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [{ id: 'bastoni-2', suit: 'bastoni', rank: 2 }],
      },
    ],
  });
  const blindBidAce = chooseSmartBotDeclaration(blindBase, 'bot-1', () => 0.25);
  const blindMutated: BiscaMatchState = {
    ...blindBase,
    players: blindBase.players.map((p, idx) =>
      idx === 0 ? { ...p, hand: [{ id: 'bastoni-3', suit: 'bastoni', rank: 3 }] } : p
    ),
  };
  const blindBidWeak = chooseSmartBotDeclaration(blindMutated, 'bot-1', () => 0.25);
  assert.equal(blindBidAce, blindBidWeak);

  // 2. Multi-card bid & play: swapping opponent hands MUST NOT change Maestro choice!
  const multiBidBase = buildDifficileMatch({
    rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'maestro', initialCards: 3, initialLives: 3 },
    roundSequence: [3, 2, 1],
    roundIndex: 0,
    phase: 'BIDDING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    dealerIndex: 2,
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'denari-10', suit: 'denari', rank: 10 },
          { id: 'coppe-5', suit: 'coppe', rank: 5 },
          { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'denari-9', suit: 'denari', rank: 9 },
          { id: 'denari-8', suit: 'denari', rank: 8 },
        ],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
          { id: 'spade-4', suit: 'spade', rank: 4 },
          { id: 'coppe-2', suit: 'coppe', rank: 2 },
        ],
      },
    ],
  });
  const bidA = chooseSmartBotDeclaration(multiBidBase, 'bot-1', () => 0.4);
  const multiBidSwapped: BiscaMatchState = {
    ...multiBidBase,
    players: [multiBidBase.players[0], { ...multiBidBase.players[1], hand: multiBidBase.players[2].hand }, { ...multiBidBase.players[2], hand: multiBidBase.players[1].hand }],
  };
  const bidB = chooseSmartBotDeclaration(multiBidSwapped, 'bot-1', () => 0.4);
  assert.equal(bidA, bidB);

  const playBase: BiscaMatchState = {
    ...multiBidBase,
    phase: 'PLAYING',
    players: multiBidBase.players.map((p) => ({ ...p, declaration: 1 })),
  };
  const playSwapped: BiscaMatchState = {
    ...multiBidSwapped,
    phase: 'PLAYING',
    players: multiBidSwapped.players.map((p) => ({ ...p, declaration: 1 })),
  };
  assert.deepEqual(chooseSmartBotPlay(playBase, 'bot-1'), chooseSmartBotPlay(playSwapped, 'bot-1'));
});

test('Bisca Maestro RL weights decode cleanly with finite outputs and strictly non-clairvoyant features', () => {
  const bidNet = decodeQuantizedMlp(MAESTRO_BID_WEIGHTS);
  const playNet = decodeQuantizedMlp(MAESTRO_PLAY_Q_WEIGHTS);

  const base = buildDifficileMatch({
    rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'maestro', initialCards: 4, initialLives: 3 },
    roundSequence: [4, 3, 2, 1],
    roundIndex: 0,
    phase: 'BIDDING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    dealerIndex: 2,
    players: [
      {
        id: 'bot-1',
        name: 'Bot1',
        isBot: true,
        lives: 3,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'denari-10', suit: 'denari', rank: 10 },
          { id: 'coppe-7', suit: 'coppe', rank: 7 },
          { id: 'spade-4', suit: 'spade', rank: 4 },
          { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp2',
        isBot: false,
        lives: 2,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'denari-1', suit: 'denari', rank: 1 },
          { id: 'denari-9', suit: 'denari', rank: 9 },
          { id: 'spade-8', suit: 'spade', rank: 8 },
          { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
        ],
      },
      {
        id: 'p3',
        name: 'Opp3',
        isBot: true,
        lives: 1,
        eliminated: false,
        declaration: null,
        tricksWon: 0,
        hand: [
          { id: 'coppe-10', suit: 'coppe', rank: 10 },
          { id: 'coppe-2', suit: 'coppe', rank: 2 },
          { id: 'bastoni-5', suit: 'bastoni', rank: 5 },
          { id: 'spade-6', suit: 'spade', rank: 6 },
        ],
      },
    ],
  });

  const swapped: BiscaMatchState = {
    ...base,
    players: [
      base.players[0],
      { ...base.players[1], hand: base.players[2].hand },
      { ...base.players[2], hand: base.players[1].hand },
    ],
  };

  const cardsCount = getCardsForCurrentRound(base);
  const forbidden = getForbiddenBid(base, 0);
  const unseen = getUnseenCards(base, base.players[0].hand);
  const winProb = buildUnseenWinProbTable(unseen, 2);
  const seatOffset = getSeatOffsetFromLeader(base.players, base.leadPlayerIndex, 0);

  const bidScores = scoreMaestroBidsWithNet(
    bidNet,
    { state: base, botIdx: 0, cardsCount, seatOffsetFromLeader: seatOffset, isDealer: false, forbidden, unseenPool: unseen, winProbTable: winProb },
    [0, 1, 2, 3, 4]
  );
  assert.equal(bidScores.length, 5);
  for (let i = 0; i < bidScores.length; i++) {
    assert.ok(Number.isFinite(bidScores[i]), `Expected finite bid score, got ${bidScores[i]}`);
  }

  const bidVecBase = extractMaestroBidFeatures({
    state: base,
    botIdx: 0,
    cardsCount,
    seatOffsetFromLeader: seatOffset,
    isDealer: false,
    forbidden,
    candidateBid: 1,
    unseenPool: unseen,
    winProbTable: winProb,
  });
  const bidVecSwap = extractMaestroBidFeatures({
    state: swapped,
    botIdx: 0,
    cardsCount,
    seatOffsetFromLeader: seatOffset,
    isDealer: false,
    forbidden,
    candidateBid: 1,
  });
  assert.equal(bidVecBase.length, MAESTRO_BID_FEATURE_DIM);
  assert.deepEqual(Array.from(bidVecSwap), Array.from(bidVecBase));

  const playBase: BiscaMatchState = {
    ...base,
    phase: 'PLAYING',
    players: base.players.map((p) => ({ ...p, declaration: 1 })),
  };
  const playSwapped: BiscaMatchState = {
    ...swapped,
    phase: 'PLAYING',
    players: swapped.players.map((p) => ({ ...p, declaration: 1 })),
  };
  const cands = listCandidateActions(playBase.players[0].hand);
  const playScores = scoreMaestroPlayCandidatesWithQNet(playNet, playBase, 0, cands);
  assert.equal(playScores.length, cands.length);
  for (let i = 0; i < playScores.length; i++) {
    assert.ok(Number.isFinite(playScores[i]), `Expected finite play score, got ${playScores[i]}`);
  }

  const upper = inferTableTrickUpperBounds(playBase, 0);
  const playVecBase = extractMaestroPlayQFeatures(
    {
      state: playBase,
      botIdx: 0,
      unseenSorted: unseen,
      winProbTable: winProb,
      upperBounds: upper,
      currentBestScore: -20000,
      currentBestDeckIdx: -1,
      currentBestIsAceMin: false,
      currentBestIsAceMax: false,
      tableWinnerIdx: -1,
    },
    cands[0],
    new Float32Array(MAESTRO_PLAY_Q_FEATURE_DIM),
    cands
  );
  const playVecSwap = extractMaestroPlayQFeatures(
    {
      state: playSwapped,
      botIdx: 0,
      unseenSorted: getUnseenCards(playSwapped, playSwapped.players[0].hand),
      winProbTable: buildUnseenWinProbTable(getUnseenCards(playSwapped, playSwapped.players[0].hand), 2),
      upperBounds: inferTableTrickUpperBounds(playSwapped, 0),
      currentBestScore: -20000,
      currentBestDeckIdx: -1,
      currentBestIsAceMin: false,
      currentBestIsAceMax: false,
      tableWinnerIdx: -1,
    },
    cands[0],
    new Float32Array(MAESTRO_PLAY_Q_FEATURE_DIM),
    cands
  );
  assert.deepEqual(Array.from(playVecSwap), Array.from(playVecBase));
});

test('Bisca Maestro v4 features are strictly non-clairvoyant, exact-sized, and finite on 4p and 6p', () => {
  for (const playerCount of [4, 6]) {
    const players = Array.from({ length: playerCount }, (_, idx) => ({
      id: `p${idx + 1}`,
      name: `Bot${idx + 1}`,
      isBot: true,
    }));
    let rngState = playerCount * 9973;
    const rng = () => {
      rngState = (rngState * 1664525 + 1013904223) >>> 0;
      return rngState / 4294967296;
    };
    const base = createMatch(
      players,
      { ...DEFAULT_BISCA_RULES, botDifficulty: 'maestro', initialCards: 5, initialLives: 3 },
      rng,
      { randomizeDealer: true }
    );
    const unseen = getUnseenCards(base, base.players[0].hand);
    const winProbTable = buildUnseenWinProbTable(unseen, playerCount - 1);
    const bidV4 = extractMaestroBidFeaturesV4({
      state: base,
      botIdx: 0,
      cardsCount: getCardsForCurrentRound(base),
      seatOffsetFromLeader: getSeatOffsetFromLeader(base.players, base.leadPlayerIndex, 0),
      isDealer: base.dealerIndex === 0,
      forbidden: getForbiddenBid(base, 0),
      candidateBid: 1,
      unseenPool: unseen,
      winProbTable,
    });
    assert.equal(bidV4.length, MAESTRO_BID_V4_DIM);
    for (let i = 0; i < bidV4.length; i++) assert.ok(Number.isFinite(bidV4[i]));

    // Permute opponent hands: Bid v4 & Play Q v4 & Bayesian profile must be bit-identical
    const swappedPlayers = base.players.map((p) => ({ ...p, hand: [...p.hand] }));
    const tmp = swappedPlayers[1].hand;
    swappedPlayers[1].hand = swappedPlayers[2].hand;
    swappedPlayers[2].hand = tmp;
    const swappedState: BiscaMatchState = {
      ...base,
      players: swappedPlayers,
    };
    const bidV4Swap = extractMaestroBidFeaturesV4({
      state: swappedState,
      botIdx: 0,
      cardsCount: getCardsForCurrentRound(swappedState),
      seatOffsetFromLeader: getSeatOffsetFromLeader(swappedState.players, swappedState.leadPlayerIndex, 0),
      isDealer: swappedState.dealerIndex === 0,
      forbidden: getForbiddenBid(swappedState, 0),
      candidateBid: 1,
      unseenPool: getUnseenCards(swappedState, swappedState.players[0].hand),
      winProbTable,
    });
    assert.deepEqual(Array.from(bidV4Swap), Array.from(bidV4));

    const playState: BiscaMatchState = {
      ...base,
      phase: 'PLAYING',
      players: base.players.map((p, i) => ({ ...p, declaration: i % 2 === 0 ? 1 : 0, tricksWon: 0 })),
    };
    const playSwapped: BiscaMatchState = {
      ...swappedState,
      phase: 'PLAYING',
      players: swappedState.players.map((p, i) => ({ ...p, declaration: i % 2 === 0 ? 1 : 0, tricksWon: 0 })),
    };
    const profBase = buildBiscaBayesianProfile(playState, 0);
    const profSwap = buildBiscaBayesianProfile(playSwapped, 0);
    assert.deepEqual(profSwap.noAceDenariLikely, profBase.noAceDenariLikely);
    assert.deepEqual(Array.from(profSwap.upperBounds.entries()), Array.from(profBase.upperBounds.entries()));

    const cands = listCandidateActions(playState.players[0].hand);
    const qV4Base = extractAllMaestroPlayQFeatureVectorsV4(playState, 0, cands, unseen, winProbTable, profBase.upperBounds, profBase);
    const qV4Swap = extractAllMaestroPlayQFeatureVectorsV4(playSwapped, 0, cands, unseen, winProbTable, profSwap.upperBounds, profSwap);
    assert.equal(qV4Base.length, cands.length);
    for (let k = 0; k < cands.length; k++) {
      assert.equal(qV4Base[k].length, MAESTRO_PLAY_Q_V4_DIM);
      assert.deepEqual(Array.from(qV4Swap[k]), Array.from(qV4Base[k]));
      for (let i = 0; i < qV4Base[k].length; i++) assert.ok(Number.isFinite(qV4Base[k][i]));
      // Explicit myNeed <= 0 flag (prefix index 56) must match declaration - tricksWon
      const myNeed = (playState.players[0].declaration ?? 0) - playState.players[0].tricksWon;
      assert.equal(qV4Base[k][56], myNeed <= 0 ? 1 : 0);
    }

    const wv = extractBiscaWorldValueFeatures(
      playState,
      0,
      playState.players.map((p) => p.hand),
      playState.players.map((p) => p.declaration ?? 0),
      playState.players.map((p) => p.tricksWon),
      0
    );
    assert.equal(wv.length, MAESTRO_WORLD_VALUE_V4_DIM);
    for (let i = 0; i < wv.length; i++) assert.ok(Number.isFinite(wv[i]));
  }
});

test('solveBiscaExact2Card finds exact Asso di Denari outcome on a 2-card 4p endgame', () => {
  const st = buildDifficileMatch({
    roundSequence: [2, 1],
    roundIndex: 0,
    phase: 'PLAYING',
    turnIndex: 0,
    leadPlayerIndex: 0,
    players: [
      {
        id: 'p1', name: 'P1', isBot: true, lives: 3, eliminated: false, declaration: 1, tricksWon: 0,
        hand: [{ id: 'denari-1', suit: 'denari', rank: 1 }, { id: 'bastoni-2', suit: 'bastoni', rank: 2 }],
      },
      {
        id: 'p2', name: 'P2', isBot: true, lives: 3, eliminated: false, declaration: 1, tricksWon: 0,
        hand: [{ id: 'coppe-9', suit: 'coppe', rank: 9 }, { id: 'bastoni-3', suit: 'bastoni', rank: 3 }],
      },
      {
        id: 'p3', name: 'P3', isBot: true, lives: 3, eliminated: false, declaration: 0, tricksWon: 0,
        hand: [{ id: 'spade-4', suit: 'spade', rank: 4 }, { id: 'bastoni-4', suit: 'bastoni', rank: 4 }],
      },
      {
        id: 'p4', name: 'P4', isBot: true, lives: 3, eliminated: false, declaration: 0, tricksWon: 0,
        hand: [{ id: 'spade-5', suit: 'spade', rank: 5 }, { id: 'bastoni-5', suit: 'bastoni', rank: 5 }],
      },
    ],
  });
  const val = solveBiscaExact2Card(
    st,
    0,
    st.players.map((p) => p.hand),
    [1, 1, 0, 0],
    [0, 0, 0, 0],
    [],
    0,
    false
  );
  // With Asso di Denari + 2 di Bastoni and decl=1, P1 ALWAYS makes exact bid (>= 15)
  assert.ok(Number.isFinite(val) && val >= 14, `Expected exact-bid positive score, got ${val}`);
});

test('principiante never self-sabotages on last seat when already full or forced to win all remaining tricks', () => {
  // Already full (decl=0, won=0), last to play on a 4p trick: must ALWAYS play a losing card!
  for (let roundIdx = 0; roundIdx < 40; roundIdx++) {
    const fullMatch = buildDifficileMatch({
      rules: { ...DEFAULT_BISCA_RULES, botDifficulty: 'principiante', initialCards: 3, initialLives: 3, botPersonalities: false },
      roundIndex: roundIdx,
      turnIndex: 3,
      leadPlayerIndex: 0,
      playedInRound: [
        { id: 'coppe-7', suit: 'coppe', rank: 7 },
        { id: 'spade-8', suit: 'spade', rank: 8 },
        { id: 'bastoni-9', suit: 'bastoni', rank: 9 },
      ],
      tableTrick: [
        { playerId: 'p1', card: { id: 'coppe-7', suit: 'coppe', rank: 7 } },
        { playerId: 'p2', card: { id: 'spade-8', suit: 'spade', rank: 8 } },
        { playerId: 'p3', card: { id: 'bastoni-9', suit: 'bastoni', rank: 9 } },
      ],
      players: [
        { id: 'p1', name: 'P1', isBot: true, lives: 3, eliminated: false, declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-2', suit: 'coppe', rank: 2 }, { id: 'spade-2', suit: 'spade', rank: 2 }] },
        { id: 'p2', name: 'P2', isBot: true, lives: 3, eliminated: false, declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-3', suit: 'coppe', rank: 3 }, { id: 'spade-3', suit: 'spade', rank: 3 }] },
        { id: 'p3', name: 'P3', isBot: true, lives: 3, eliminated: false, declaration: 1, tricksWon: 0, hand: [{ id: 'coppe-4', suit: 'coppe', rank: 4 }, { id: 'spade-4', suit: 'spade', rank: 4 }] },
        {
          id: 'bot-4', name: 'Bot4', isBot: true, lives: 3, eliminated: false, declaration: 0, tricksWon: 0,
          hand: [
            { id: 'denari-10', suit: 'denari', rank: 10 },
            { id: 'denari-9', suit: 'denari', rank: 9 },
            { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
          ],
        },
      ],
    });
    const pickFull = chooseSmartBotPlay(fullMatch, 'bot-4');
    assert.equal(pickFull.cardId, 'bastoni-2', `Round ${roundIdx}: full beginner must duck with bastoni-2`);

    // Must win all remaining (decl=3, won=0, handLen=3): must ALWAYS beat coppe-7!
    const needAllMatch: BiscaMatchState = {
      ...fullMatch,
      players: fullMatch.players.map((p) => (p.id === 'bot-4' ? { ...p, declaration: 3, tricksWon: 0 } : p)),
    };
    const pickNeed = chooseSmartBotPlay(needAllMatch, 'bot-4');
    assert.ok(
      pickNeed.cardId === 'denari-9' || pickNeed.cardId === 'denari-10',
      `Round ${roundIdx}: must-win-all beginner must win, got ${pickNeed.cardId}`
    );
  }
});



