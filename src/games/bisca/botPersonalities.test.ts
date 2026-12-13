import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type BiscaMatchState,
  type BotDifficulty,
} from './biscaEngine';
import { chooseSmartBotDeclaration, chooseSmartBotPlay } from './biscaAi';
import {
  getBotLobbyRoleLabel,
  getBotPersonalityForName,
  getBotReactionChatterRate,
} from './botPersonalities';
import {
  BOT_ATTONNATO_ATTACKER_PHRASES,
  chooseAnytimeBeersBotReaction,
  chooseImpatientBotReaction,
  collectAutoBidReactions,
  evaluateBotTrickReaction,
} from './botReactions';
import { PIRATE_QUICK_REACTIONS } from '../../utils/handHelpers';

test('botPersonalities maps all 7 pirates with exact requested traits and swaps', () => {
  assert.equal(getBotPersonalityForName('Jack Sparrow').label, 'Imprevedibile');
  assert.equal(getBotPersonalityForName('Davy Jones').label, 'Aggressivo');
  assert.equal(getBotPersonalityForName('Barbossa').label, 'Spietato');
  assert.equal(getBotPersonalityForName('Will Turner').label, 'Impulsivo');
  assert.equal(getBotPersonalityForName('Pintel').label, 'Guardingo');
  assert.equal(getBotPersonalityForName('Ragetti').label, 'Guardingo');
  assert.equal(getBotPersonalityForName('Cotton').label, 'Opportunista');
});

test('getBotLobbyRoleLabel returns crew title when OFF and personality label when ON', () => {
  assert.equal(getBotLobbyRoleLabel('Jack Sparrow', false), 'Capitano');
  assert.equal(getBotLobbyRoleLabel('Jack Sparrow', true), 'Imprevedibile');
  assert.equal(getBotLobbyRoleLabel('Cotton', false), 'Pappagallo');
  assert.equal(getBotLobbyRoleLabel('Cotton', true), 'Opportunista');
  assert.equal(getBotLobbyRoleLabel('Davy Jones', true), 'Aggressivo');
  assert.equal(getBotLobbyRoleLabel('Barbossa', true), 'Spietato');
});

test('only Cotton has reduced reaction chatter rate when botPersonalities is ON', () => {
  assert.equal(getBotReactionChatterRate('Cotton', false), 1);
  assert.ok(getBotReactionChatterRate('Cotton', true) < 0.35);
  for (const name of ['Jack Sparrow', 'Davy Jones', 'Barbossa', 'Will Turner', 'Pintel', 'Ragetti']) {
    assert.equal(getBotReactionChatterRate(name, true), 1);
  }
});

test('PIRATE_QUICK_REACTIONS and BOT_ATTONNATO_ATTACKER_PHRASES include Godo!', () => {
  const godo = PIRATE_QUICK_REACTIONS.find((r) => r.text === 'Godo!');
  assert.ok(godo, 'Godo! must exist in PIRATE_QUICK_REACTIONS');
  assert.equal(godo.emoji, '😊');
  assert.ok(
    (BOT_ATTONNATO_ATTACKER_PHRASES as readonly string[]).includes('Godo!'),
    'Godo! must be available to bots on attonnato attacker reactions'
  );
});

test('Cotton talks rarely across reaction triggers only when botPersonalities is ON', () => {
  const match = createMatch(
    [
      { id: 'human', name: 'Claudio', isBot: false },
      { id: 'cotton', name: 'Cotton', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, botPersonalities: true }
  );

  // With rng = 0.5 (>= 0.2), Cotton stays silent when personalities are ON, but speaks when OFF
  const trickAwards = [
    {
      roundIndex: 0,
      roundNumber: 1,
      kind: 'serpente' as const,
      playerId: 'cotton',
      playerName: 'Cotton',
    },
  ];
  assert.equal(
    evaluateBotTrickReaction({
      trickAwards,
      players: match.players,
      botPersonalities: true,
      rng: () => 0.5,
    }),
    null
  );
  assert.ok(
    evaluateBotTrickReaction({
      trickAwards,
      players: match.players,
      botPersonalities: false,
      rng: () => 0.5,
    })
  );
  assert.ok(
    evaluateBotTrickReaction({
      trickAwards,
      players: match.players,
      botPersonalities: true,
      rng: () => 0.05,
    })
  );

  assert.equal(
    chooseImpatientBotReaction({
      players: match.players,
      activePlayerId: 'human',
      botPersonalities: true,
      rng: () => 0.5,
    }),
    null
  );
  assert.equal(
    chooseAnytimeBeersBotReaction({
      players: match.players,
      roundIndex: 2,
      lastManualRoundByBot: {},
      botPersonalities: true,
      rng: () => 0.5,
    }),
    null
  );

  const declaredPlayers = match.players.map((p) =>
    p.id === 'cotton' ? { ...p, declaration: 1 } : p
  );
  const autoRes = collectAutoBidReactions({
    phase: 'BIDDING',
    roundIndex: 0,
    players: declaredPlayers,
    prevDeclarations: { human: null, cotton: null },
    prevRoundIndex: 0,
    spokenBidKeys: new Set<string>(),
    botPersonalities: true,
    rng: () => 0.5,
  });
  assert.equal(autoRes.events.length, 0);
});

for (const difficulty of ['principiante', 'intermedio', 'difficile'] as BotDifficulty[]) {
  test(`universal Asso di Denari rule (${difficulty}): never declares 0 unless dealer forbidden===1`, () => {
    const base = createMatch(
      [
        { id: 'bot-1', name: 'Pintel', isBot: true },
        { id: 'p2', name: 'Jack Sparrow', isBot: true },
        { id: 'p3', name: 'Barbossa', isBot: true },
        { id: 'p4', name: 'Cotton', isBot: true },
      ],
      {
        ...DEFAULT_BISCA_RULES,
        botDifficulty: difficulty,
        botPersonalities: true,
        initialCards: 2,
      }
    );

    // Non-dealer holding [Asso di Denari, 2 Bastoni]: must NOT bid 0
    const nonDealerState: BiscaMatchState = {
      ...base,
      phase: 'BIDDING',
      roundSequence: [2, 1],
      roundIndex: 0,
      dealerIndex: 3,
      turnIndex: 0,
      players: base.players.map((p, i) =>
        i === 0
          ? {
              ...p,
              declaration: null,
              hand: [
                { id: 'denari-1', suit: 'denari', rank: 1 },
                { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
              ],
            }
          : { ...p, declaration: null }
      ),
    };
    const bidNonDealer = chooseSmartBotDeclaration(nonDealerState, 'bot-1');
    assert.ok(bidNonDealer >= 1, `Expected bid >= 1 with Asso di Denari (${difficulty}), got ${bidNonDealer}`);

    // Dealer forced by forbidden === 1 (sum of others = 1, cards = 2 -> forbidden = 1)
    // Holding [Asso di Denari, 2 Bastoni]: cannot bid 1, so MUST bid 0 rather than reckless 2
    const forcedDealerState: BiscaMatchState = {
      ...base,
      phase: 'BIDDING',
      roundSequence: [2, 1],
      roundIndex: 0,
      dealerIndex: 0,
      turnIndex: 0,
      players: [
        {
          ...base.players[0],
          declaration: null,
          hand: [
            { id: 'denari-1', suit: 'denari', rank: 1 },
            { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
          ],
        },
        { ...base.players[1], declaration: 1 },
        { ...base.players[2], declaration: 0 },
        { ...base.players[3], declaration: 0 },
      ],
    };
    const bidForcedDealer = chooseSmartBotDeclaration(forcedDealerState, 'bot-1');
    assert.equal(
      bidForcedDealer,
      0,
      `Expected dealer with [Asso di Denari, 2 Bastoni] and forbidden===1 to bid 0 (${difficulty}), got ${bidForcedDealer}`
    );
  });

  test(`universal Asso di Denari rule (${difficulty}): holds Ace early and sabotages opponents in endgame`, () => {
    const base = createMatch(
      [
        { id: 'bot-1', name: 'Jack Sparrow', isBot: true },
        { id: 'p2', name: 'Davy Jones', isBot: true },
        { id: 'p3', name: 'Barbossa', isBot: true },
        { id: 'p4', name: 'Cotton', isBot: true },
      ],
      {
        ...DEFAULT_BISCA_RULES,
        botDifficulty: difficulty,
        botPersonalities: false,
        initialCards: 3,
      }
    );

    // 1. Early trick (3 cards left, leading): holds Asso di Denari instead of wasting it on trick 1
    const earlyLeadState: BiscaMatchState = {
      ...base,
      phase: 'PLAYING',
      roundSequence: [3, 2, 1],
      roundIndex: 0,
      turnIndex: 0,
      leadPlayerIndex: 0,
      tableTrick: [],
      players: [
        {
          ...base.players[0],
          declaration: 1,
          tricksWon: 0,
          hand: [
            { id: 'denari-1', suit: 'denari', rank: 1 },
            { id: 'bastoni-4', suit: 'bastoni', rank: 4 },
            { id: 'spade-3', suit: 'spade', rank: 3 },
          ],
        },
        { ...base.players[1], declaration: 1, tricksWon: 0 },
        { ...base.players[2], declaration: 1, tricksWon: 0 },
        { ...base.players[3], declaration: 0, tricksWon: 0 },
      ],
    };
    const earlyPlay = chooseSmartBotPlay(earlyLeadState, 'bot-1');
    assert.notEqual(
      earlyPlay.cardId,
      'denari-1',
      `Expected ${difficulty} bot to keep Asso di Denari for endgame on trick 1`
    );

    // 2. Final trick (last to act, already busted so own outcome is fixed):
    // p2 is currently winning with Re di Denari and needs 0 more tricks (already exact: decl=1, won=1),
    // p3 needs 1 more trick (decl=1, won=0).
    // Playing Asso MIN lets p2 win -> sabotages BOTH p2 (overbid) AND p3 (underbid) = 2 victims!
    // Playing Asso MAX lets bot win -> p2 stays safe, only p3 misses = 1 victim.
    const endgameSabotageState: BiscaMatchState = {
      ...base,
      phase: 'PLAYING',
      roundSequence: [3, 2, 1],
      roundIndex: 0,
      turnIndex: 0,
      leadPlayerIndex: 1,
      tableTrick: [
        { playerId: 'p2', card: { id: 'denari-10', suit: 'denari', rank: 10 } },
        { playerId: 'p3', card: { id: 'coppe-9', suit: 'coppe', rank: 9 } },
        { playerId: 'p4', card: { id: 'bastoni-2', suit: 'bastoni', rank: 2 } },
      ],
      players: [
        {
          ...base.players[0],
          declaration: 0,
          tricksWon: 2, // Already busted regardless of last trick
          hand: [{ id: 'denari-1', suit: 'denari', rank: 1 }],
        },
        { ...base.players[1], declaration: 1, tricksWon: 1, hand: [] }, // Would get attonnato if it wins!
        { ...base.players[2], declaration: 1, tricksWon: 0, hand: [] }, // Already misses either way
        { ...base.players[3], declaration: 0, tricksWon: 0, hand: [] }, // Safe either way
      ],
    };
    const endgamePlay = chooseSmartBotPlay(endgameSabotageState, 'bot-1');
    assert.equal(endgamePlay.cardId, 'denari-1');
    assert.equal(
      endgamePlay.aceChoice,
      'min',
      `Expected ${difficulty} bot to choose Asso MIN to sabotage opponent p2 in endgame`
    );
  });
}
