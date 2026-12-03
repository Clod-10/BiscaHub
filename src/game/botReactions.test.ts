import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, MatchAwardEvent, PlayerState } from './biscaEngine';
import {
  BOT_ATTONNATO_ATTACKER_PHRASES,
  BOT_ATTONNATO_VICTIM_PHRASES,
  BOT_IMPATIENT_PHRASES,
  chooseImpatientBotReaction,
  evaluateBotTrickReaction,
  evaluateConfidentBidPhrase,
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

test('evaluateConfidentBidPhrase triggers Tarallo only when declaring 0 with an optimal zero hand', () => {
  const optimalZero = [
    card('bastoni', 1),
    card('bastoni', 2),
    card('spade', 3),
    card('coppe', 2),
  ];
  const phrase = evaluateConfidentBidPhrase({
    hand: optimalZero,
    declaredBid: 0,
    cardsCount: 4,
  });
  assert.equal(phrase?.text, 'Tarallo');
  assert.equal(phrase?.emoji, '🥯');

  // Same optimal zero hand declaring 1 does NOT say Tarallo
  assert.equal(
    evaluateConfidentBidPhrase({ hand: optimalZero, declaredBid: 1, cardsCount: 4 }),
    null
  );

  // Declaring 0 with a risky Denari 8 does NOT say Tarallo
  assert.equal(
    evaluateConfidentBidPhrase({
      hand: [card('bastoni', 2), card('spade', 3), card('denari', 8)],
      declaredBid: 0,
      cardsCount: 3,
    }),
    null
  );

  // Blind 1-card round: declaring 0 when an opponent visibly holds Denari 9 -> Tarallo
  const blindPhrase = evaluateConfidentBidPhrase({
    hand: [card('bastoni', 1)],
    declaredBid: 0,
    cardsCount: 1,
    opponentsVisibleCards: [card('denari', 9), card('spade', 4)],
  });
  assert.equal(blindPhrase?.text, 'Tarallo');
});

test('evaluateConfidentBidPhrase triggers Soldato Desmond on optimal 2 and Famiglia Desmond on optimal 3', () => {
  const optimalTwo = [
    card('denari', 1),
    card('denari', 9),
    card('bastoni', 2),
    card('spade', 1),
  ];
  const soldato = evaluateConfidentBidPhrase({
    hand: optimalTwo,
    declaredBid: 2,
    cardsCount: 4,
  });
  assert.equal(soldato?.text, 'Soldato Desmond');

  // Not Soldato Desmond if third card is strong enough to ruin exact 2
  assert.equal(
    evaluateConfidentBidPhrase({
      hand: [card('denari', 1), card('denari', 9), card('denari', 7), card('bastoni', 2)],
      declaredBid: 2,
      cardsCount: 4,
    }),
    null
  );

  const optimalThree = [
    card('denari', 1),
    card('denari', 10),
    card('denari', 8),
    card('bastoni', 1),
    card('spade', 2),
  ];
  const famiglia = evaluateConfidentBidPhrase({
    hand: optimalThree,
    declaredBid: 3,
    cardsCount: 5,
  });
  assert.equal(famiglia?.text, 'Famiglia Desmond');
  assert.equal(famiglia?.emoji, '🫡🫡🫡');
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
