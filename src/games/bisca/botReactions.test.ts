import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, MatchAwardEvent, PlayerState } from './biscaEngine';
import {
  BOT_ATTONNATO_ATTACKER_PHRASES,
  BOT_ATTONNATO_VICTIM_PHRASES,
  BOT_IMPATIENT_PHRASES,
  chooseAnytimeBeersBotReaction,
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
  assert.deepEqual(zero, { emoji: '🧐', text: 'Tarallo' });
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
      ['bot-1', 'Tarallo', '🧐'],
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

  // Bot-1 is marraffa (Asso di Denari trap killer) -> also fires attacker phrases
  const marraffaAwards: MatchAwardEvent[] = [
    { kind: 'piccionato', playerId: 'human-1', roundNumber: 1 },
    { kind: 'marraffa', playerId: 'bot-1', roundNumber: 1 },
  ];
  const marraffaDecision = evaluateBotTrickReaction({
    trickAwards: marraffaAwards,
    players,
    rng: () => 0.2,
  });
  assert.ok(marraffaDecision);
  assert.equal(marraffaDecision.botId, 'bot-1');
  assert.equal(marraffaDecision.reason, 'attonnato_attacker');
  assert.ok(
    (BOT_ATTONNATO_ATTACKER_PHRASES as readonly string[]).includes(marraffaDecision.reaction.text)
  );

  // Bot-2 is attonnato/piccionato victim -> only ['Lo zì...', 'Serpiente!']
  const victimAwards: MatchAwardEvent[] = [
    { kind: 'piccionato', playerId: 'bot-2', roundNumber: 2 },
    { kind: 'marraffa', playerId: 'human-1', roundNumber: 2 },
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

test('chooseAnytimeBeersBotReaction alternates hands (~1 every 2 hands per bot) and keeps at least one bot talking across hands', () => {
  const players = makePlayers();
  const lastManualRoundByBot: Record<string, number> = {};

  // Round 0: first bot speaks Beers?, second bot rests after cap(ceil(2/2) = 1)
  const round0First = chooseAnytimeBeersBotReaction({
    players,
    roundIndex: 0,
    lastManualRoundByBot,
    rng: () => 0.1, // picks bot-1
  });
  assert.ok(round0First);
  assert.equal(round0First.reaction.text, 'Beers?');
  assert.equal(round0First.botId, 'bot-1');
  lastManualRoundByBot[round0First.botId] = 0;

  assert.equal(
    chooseAnytimeBeersBotReaction({
      players,
      roundIndex: 0,
      lastManualRoundByBot,
      rng: () => 0.9,
    }),
    null
  );

  // Round 1: bot-1 spoke in Round 0 so it rests; bot-2 speaks in Round 1!
  const round1 = chooseAnytimeBeersBotReaction({
    players,
    roundIndex: 1,
    lastManualRoundByBot,
    rng: () => 0.0,
  });
  assert.ok(round1);
  assert.equal(round1.botId, 'bot-2');
  assert.equal(round1.reaction.text, 'Beers?');
  lastManualRoundByBot[round1.botId] = 1;

  // Round 2: bot-2 spoke in Round 1 so it rests; bot-1 is rested again and speaks!
  const round2 = chooseAnytimeBeersBotReaction({
    players,
    roundIndex: 2,
    lastManualRoundByBot,
    rng: () => 0.9,
  });
  assert.ok(round2);
  assert.equal(round2.botId, 'bot-1');
});

test('Bisca bots enforce the 3 non-automatic phrases per round cap per bot without counting auto-bid reactions', () => {
  const players = makePlayers();
  const counts: Record<string, number> = { 'bot-1': 3 };

  // bot-1 already hit 3 phrases this round -> impatient skips bot-1 and selects bot-2
  const impatientPick = chooseImpatientBotReaction({
    players,
    activePlayerId: 'human-1',
    reactionCountsThisRound: counts,
    rng: () => 0.0,
  });
  assert.ok(impatientPick);
  assert.equal(impatientPick.botId, 'bot-2');

  // bot-1 at cap is skipped for trick reaction; bot-2 at cap too -> null
  const attackerAwards: MatchAwardEvent[] = [
    { kind: 'serpente', playerId: 'bot-1', roundNumber: 1 },
    { kind: 'attonnato', playerId: 'bot-2', roundNumber: 1 },
  ];
  const fallbackVictim = evaluateBotTrickReaction({
    trickAwards: attackerAwards,
    players,
    reactionCountsThisRound: counts,
    rng: () => 0.0,
  });
  assert.ok(fallbackVictim);
  assert.equal(fallbackVictim.botId, 'bot-2');

  const allCapped = { 'bot-1': 3, 'bot-2': 3 };
  assert.equal(
    evaluateBotTrickReaction({
      trickAwards: attackerAwards,
      players,
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
  assert.equal(
    chooseImpatientBotReaction({
      players,
      activePlayerId: 'human-1',
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
  assert.equal(
    chooseAnytimeBeersBotReaction({
      players,
      roundIndex: 0,
      lastManualRoundByBot: {},
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
});
