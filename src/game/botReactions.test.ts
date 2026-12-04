import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, MatchAwardEvent, PlayerState } from './biscaEngine';
import {
  BOT_ATTONNATO_ATTACKER_PHRASES,
  BOT_ATTONNATO_VICTIM_PHRASES,
  BOT_IMPATIENT_PHRASES,
  chooseImpatientBotReaction,
  collectAutoBidReactions,
  evaluateBotTrickReaction,
  evaluateConfidentBidPhrase,
  getAutoBidReaction,
  getReactionByText,
} from './botReactions';

function card(suit: CardInstance['suit'], rank: CardInstance['rank']): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makePlayers(): PlayerState[] {
  return [
    {
      id: 'human-1',
      name: 'Capitano',
      isBot: false,
      lives: 3,
      eliminated: false,
      hand: [],
      declaration: null,
      tricksWon: 0,
    },
    {
      id: 'bot-1',
      name: 'Jack Sparrow',
      isBot: true,
      lives: 3,
      eliminated: false,
      hand: [],
      declaration: null,
      tricksWon: 0,
    },
    {
      id: 'bot-2',
      name: 'Barbossa',
      isBot: true,
      lives: 3,
      eliminated: false,
      hand: [],
      declaration: null,
      tricksWon: 0,
    },
  ];
}

test('getAutoBidReaction always maps 0..3 to Tarallo, Mezzo Soldato, Soldato Desmond, Famiglia Desmond regardless of hand cards', () => {
  const strongHand = [
    card('denari', 1),
    card('denari', 10),
    card('denari', 9),
    card('denari', 8),
  ];

  const zero = getAutoBidReaction(0);
  assert.deepEqual(zero, { emoji: '👌👀👌', text: 'Tarallo' });
  assert.deepEqual(evaluateConfidentBidPhrase({ hand: strongHand, declaredBid: 0, cardsCount: 4 }), zero);

  const one = getAutoBidReaction(1);
  assert.deepEqual(one, { emoji: '🫥', text: 'Mezzo Soldato' });
  assert.deepEqual(evaluateConfidentBidPhrase({ hand: strongHand, declaredBid: 1, cardsCount: 4 }), one);

  const two = getAutoBidReaction(2);
  assert.deepEqual(two, { emoji: '🫡', text: 'Soldato Desmond' });
  assert.deepEqual(evaluateConfidentBidPhrase({ hand: strongHand, declaredBid: 2, cardsCount: 4 }), two);

  const three = getAutoBidReaction(3);
  assert.deepEqual(three, { emoji: '🫡🫡🫡', text: 'Famiglia Desmond' });
  assert.deepEqual(evaluateConfidentBidPhrase({ hand: strongHand, declaredBid: 3, cardsCount: 4 }), three);

  assert.equal(getAutoBidReaction(4), null);
  assert.equal(getAutoBidReaction(8), null);
  assert.deepEqual(getReactionByText('Mezzo Soldato'), { emoji: '🫥', text: 'Mezzo Soldato' });
});

test('collectAutoBidReactions fires for both bots and humans on null -> 0..3 transitions without replaying on mount', () => {
  const players = makePlayers();
  const spoken = new Set<string>();

  // Initial mount with an already-declared player -> suppressed (no replay on join/refresh)
  const mountStep = collectAutoBidReactions({
    phase: 'BIDDING',
    roundIndex: 0,
    players: players.map((p, idx) => (idx === 0 ? { ...p, declaration: 0 } : p)),
    prevDeclarations: {},
    prevRoundIndex: null,
    spokenBidKeys: spoken,
  });
  assert.equal(mountStep.events.length, 0);
  assert.equal(mountStep.nextRoundIndex, 0);

  // Bot-1 declares 1 -> fires Mezzo Soldato; Bot-2 declares 2 -> fires Soldato Desmond
  const step1 = collectAutoBidReactions({
    phase: 'BIDDING',
    roundIndex: 0,
    players: players.map((p, idx) =>
      idx === 0 ? { ...p, declaration: 0 } : idx === 1 ? { ...p, declaration: 1 } : { ...p, declaration: 2 }
    ),
    prevDeclarations: mountStep.nextDeclarations,
    prevRoundIndex: mountStep.nextRoundIndex,
    spokenBidKeys: spoken,
  });
  assert.deepEqual(
    step1.events.map((e) => [e.playerId, e.reaction.text, e.reaction.emoji]),
    [
      ['bot-1', 'Mezzo Soldato', '🫥'],
      ['bot-2', 'Soldato Desmond', '🫡'],
    ]
  );

  // Next render in same round does NOT re-emit
  const repeatSame = collectAutoBidReactions({
    phase: 'PLAYING',
    roundIndex: 0,
    players: players.map((p, idx) =>
      idx === 0 ? { ...p, declaration: 0 } : idx === 1 ? { ...p, declaration: 1 } : { ...p, declaration: 2 }
    ),
    prevDeclarations: step1.nextDeclarations,
    prevRoundIndex: step1.nextRoundIndex,
    spokenBidKeys: spoken,
  });
  assert.equal(repeatSame.events.length, 0);

  // Round summary clears into Round 1 where human declares 3 and bot-1 declares 0 (even in coalesced snapshot)
  const roundSummary = collectAutoBidReactions({
    phase: 'ROUND_SUMMARY',
    roundIndex: 0,
    players: players.map((p) => ({ ...p, declaration: 2 })),
    prevDeclarations: repeatSame.nextDeclarations,
    prevRoundIndex: repeatSame.nextRoundIndex,
    spokenBidKeys: spoken,
  });
  assert.equal(roundSummary.events.length, 0);

  const nextRound = collectAutoBidReactions({
    phase: 'BIDDING',
    roundIndex: 1,
    players: players.map((p, idx) =>
      idx === 0 ? { ...p, declaration: 3 } : idx === 1 ? { ...p, declaration: 0 } : { ...p, declaration: null }
    ),
    prevDeclarations: roundSummary.nextDeclarations,
    prevRoundIndex: roundSummary.nextRoundIndex,
    spokenBidKeys: spoken,
  });
  assert.deepEqual(
    nextRound.events.map((e) => [e.playerId, e.reaction.text, e.reaction.emoji]),
    [
      ['human-1', 'Famiglia Desmond', '🫡🫡🫡'],
      ['bot-1', 'Tarallo', '👌👀👌'],
    ]
  );
});

test('evaluateBotTrickReaction maps serpente to attacker phrases, attonnato/piccionato to victim phrases, and non-trap only to Beers?', () => {
  const players = makePlayers();

  // Bot-1 is serpente -> only ['Attonnato!', 'Stai a fa il bambino', 'Gni gni gni']
  const attackerAwards: MatchAwardEvent[] = [
    { kind: 'attonnato', playerId: 'human-1', roundNumber: 1 },
    { kind: 'serpente', playerId: 'bot-1', roundNumber: 1 },
  ];
  for (const r of [0.0, 0.35, 0.7, 0.99]) {
    const decision = evaluateBotTrickReaction({
      trickAwards: attackerAwards,
      players,
      rng: () => r,
    });
    assert.ok(decision);
    assert.equal(decision.botId, 'bot-1');
    assert.equal(decision.reason, 'attonnato_attacker');
    assert.ok(
      (BOT_ATTONNATO_ATTACKER_PHRASES as readonly string[]).includes(decision.reaction.text)
    );
  }

  // Bot-2 is attonnato/piccionato victim -> only ['Lo zì...', 'Serpiente!']
  const victimAwards: MatchAwardEvent[] = [
    { kind: 'piccionato', playerId: 'bot-2', roundNumber: 2 },
    { kind: 'serpente', playerId: 'human-1', roundNumber: 2 },
  ];
  for (const r of [0.0, 0.51, 0.99]) {
    const decision = evaluateBotTrickReaction({
      trickAwards: victimAwards,
      players,
      rng: () => r,
    });
    assert.ok(decision);
    assert.equal(decision.botId, 'bot-2');
    assert.equal(decision.reason, 'attonnato_victim');
    assert.ok(
      (BOT_ATTONNATO_VICTIM_PHRASES as readonly string[]).includes(decision.reaction.text)
    );
  }

  // Regular trick with no trap awards -> ONLY 'Beers?' when rng < 0.14, else null
  const beersDecision = evaluateBotTrickReaction({
    trickAwards: [],
    players,
    allowRandomBeers: true,
    rng: () => 0.05,
  });
  assert.ok(beersDecision);
  assert.equal(beersDecision.reason, 'random_beers');
  assert.equal(beersDecision.reaction.text, 'Beers?');

  assert.equal(
    evaluateBotTrickReaction({
      trickAwards: [],
      players,
      allowRandomBeers: true,
      rng: () => 0.5,
    }),
    null
  );
  assert.equal(
    evaluateBotTrickReaction({
      trickAwards: [],
      players,
      allowRandomBeers: false,
      rng: () => 0.01,
    }),
    null
  );
});

test('chooseImpatientBotReaction picks JAMOOOO or Lo zì... from a non-eliminated bot other than active player', () => {
  const players = makePlayers();
  for (const r of [0.0, 0.6]) {
    const pick = chooseImpatientBotReaction({
      players,
      activePlayerId: 'human-1',
      rng: () => r,
    });
    assert.ok(pick);
    assert.notEqual(pick.botId, 'human-1');
    assert.ok((BOT_IMPATIENT_PHRASES as readonly string[]).includes(pick.reaction.text));
  }

  // If the active player is a bot and the only other bot is eliminated, returns null
  const restricted: PlayerState[] = [
    players[0],
    players[1],
    { ...players[2], eliminated: true },
  ];
  assert.equal(
    chooseImpatientBotReaction({
      players: restricted,
      activePlayerId: 'bot-1',
    }),
    null
  );
});
