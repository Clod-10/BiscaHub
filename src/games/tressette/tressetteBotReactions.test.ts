import test from 'node:test';
import assert from 'node:assert/strict';
import type { TressetteHandHistoryEntry, TressettePlayerState } from './tressetteEngine';
import {
  chooseTressetteAnytimeBeersBotReaction,
  chooseTressetteImpatientBotReaction,
  collectTressetteAutoBussoReactions,
  evaluateTressetteBotHandSummaryReaction,
  evaluateTressetteBotTrickReaction,
  hasTressetteBussoHand,
  TRESSETTE_ASSO_ATTACKER_PHRASES,
  TRESSETTE_ASSO_TABLE_MOCK_PHRASES,
  TRESSETTE_ASSO_VICTIM_PHRASES,
  TRESSETTE_CAPPOTTO_MAKER_PHRASES,
  TRESSETTE_CAPPOTTO_VICTIM_PHRASES,
  TRESSETTE_IMPATIENT_PHRASES,
  TRESSETTE_TABLE_MOCK_PHRASES,
} from './tressetteBotReactions';

function makePlayer(id: string, name: string, isBot: boolean): TressettePlayerState {
  return {
    id,
    name,
    isBot,
    score: 0,
    hand: [],
    tricksWon: 0,
    handThirds: 0,
  };
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('evaluateTressetteBotTrickReaction reacts to Asso di Bastoni dumped, eaten, self-inflicted, and random Beers', () => {
  const players: TressettePlayerState[] = [
    makePlayer('h1', 'Claudio', false),
    makePlayer('b1', 'Barbossa', true),
    makePlayer('b2', 'Davy Jones', true),
    makePlayer('b3', 'Jack Sparrow', true),
  ];

  // 1. Bot dumps Asso di Bastoni onto human -> dumper bot taunts (includes 'Stecco!')
  const dumpedOnHuman = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'b1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    trickWinnerId: 'h1',
    players,
    rng: () => 0.1,
  });
  assert.ok(dumpedOnHuman);
  assert.equal(dumpedOnHuman.botId, 'b1');
  assert.equal(dumpedOnHuman.reason, 'asso_bastoni_dumped');
  assert.equal(dumpedOnHuman.reaction.text, 'Stecco!');
  assert.ok((TRESSETTE_ASSO_ATTACKER_PHRASES as readonly string[]).includes(dumpedOnHuman.reaction.text));

  // 2. Human dumps Asso di Bastoni onto bot -> victim bot complains (only 'Lo zì...', never 'Stecco!')
  const humanDumpsOnBot = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'b2', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    trickWinnerId: 'b2',
    players,
    rng: () => 0.6,
  });
  assert.ok(humanDumpsOnBot);
  assert.equal(humanDumpsOnBot.botId, 'b2');
  assert.equal(humanDumpsOnBot.reason, 'asso_bastoni_eaten');
  assert.equal(humanDumpsOnBot.reaction.text, 'Lo zì...');
  assert.ok((TRESSETTE_ASSO_VICTIM_PHRASES as readonly string[]).includes(humanDumpsOnBot.reaction.text));

  // Verify exact parity with Bisca phrase pools (and zero Bisca-only leaks)
  assert.deepEqual(TRESSETTE_ASSO_ATTACKER_PHRASES, [
    'Stecco!',
    'Godo!',
    'Stai a fa il bambino',
    'Gni gni gni',
  ]);
  assert.deepEqual(TRESSETTE_ASSO_VICTIM_PHRASES, ['Lo zì...']);
  assert.ok(!TRESSETTE_ASSO_VICTIM_PHRASES.includes('Stecco!' as never));
  assert.deepEqual(TRESSETTE_ASSO_TABLE_MOCK_PHRASES, [
    'Stecco!',
    'Godo!',
    'Stai a fa il bambino',
    'Gni gni gni',
  ]);
  assert.deepEqual(TRESSETTE_CAPPOTTO_MAKER_PHRASES, [
    'Godo!',
    'Stai a fa il bambino',
    'Gni gni gni',
  ]);
  assert.deepEqual(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, ['Lo zì...']);
  assert.deepEqual(TRESSETTE_TABLE_MOCK_PHRASES, [
    'Godo!',
    'Stai a fa il bambino',
    'Gni gni gni',
  ]);

  const allTressettePools = [
    ...TRESSETTE_ASSO_ATTACKER_PHRASES,
    ...TRESSETTE_ASSO_VICTIM_PHRASES,
    ...TRESSETTE_ASSO_TABLE_MOCK_PHRASES,
    ...TRESSETTE_CAPPOTTO_MAKER_PHRASES,
    ...TRESSETTE_CAPPOTTO_VICTIM_PHRASES,
    ...TRESSETTE_TABLE_MOCK_PHRASES,
    ...TRESSETTE_IMPATIENT_PHRASES,
  ];
  assert.ok(!allTressettePools.includes('Attonnato!' as never));
  assert.ok(!allTressettePools.includes('Serpiente!' as never));

  // 3. Human self-inflicts Asso di Bastoni -> table bot reacts (even when rng > 0.55)
  const humanSelf = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      { playerId: 'b1', card: { id: 'bastoni-4', suit: 'bastoni', rank: 4 } },
    ],
    trickWinnerId: 'h1',
    players,
    rng: () => 0.1,
  });
  assert.ok(humanSelf);
  assert.equal(humanSelf.reason, 'asso_bastoni_table');
  assert.equal(humanSelf.reaction.text, 'Stecco!');
  assert.ok((TRESSETTE_ASSO_TABLE_MOCK_PHRASES as readonly string[]).includes(humanSelf.reaction.text));

  // 3b. Bot self-inflicts Asso di Bastoni -> victim only says 'Lo zì...' (never 'Stecco!')
  const botSelf = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'b1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      { playerId: 'h1', card: { id: 'bastoni-4', suit: 'bastoni', rank: 4 } },
    ],
    trickWinnerId: 'b1',
    players: players.slice(0, 2),
    rng: () => 0.75,
  });
  assert.ok(botSelf);
  assert.equal(botSelf.botId, 'b1');
  assert.equal(botSelf.reason, 'asso_bastoni_self');
  assert.equal(botSelf.reaction.text, 'Lo zì...');

  // 3c. Human dumps Asso di Bastoni on another human -> bystander bot always reacts when willing
  const humanOnHuman = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      { playerId: 'h2', card: { id: 'bastoni-3', suit: 'bastoni', rank: 3 } },
    ],
    trickWinnerId: 'h2',
    players: [
      makePlayer('h1', 'Claudio', false),
      makePlayer('h2', 'Marco', false),
      makePlayer('b1', 'Barbossa', true),
    ],
    rng: () => 0.9,
  });
  assert.ok(humanOnHuman);
  assert.equal(humanOnHuman.botId, 'b1');
  assert.equal(humanOnHuman.reason, 'asso_bastoni_table');
  assert.ok((TRESSETTE_ASSO_TABLE_MOCK_PHRASES as readonly string[]).includes(humanOnHuman.reaction.text));

  // 4. Quiet trick with rng < 0.14 (aligned with Bisca) -> ambient "Beers?"
  const beers = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-4', suit: 'denari', rank: 4 } },
      { playerId: 'b1', card: { id: 'denari-5', suit: 'denari', rank: 5 } },
    ],
    trickWinnerId: 'b1',
    players,
    allowRandomBeers: true,
    rng: () => 0.13,
  });
  assert.ok(beers);
  assert.equal(beers.reason, 'random_beers');
  assert.equal(beers.reaction.text, 'Beers?');

  // 5. Human dumps Asso di Bastoni on bot -> bystander bot can taunt with 'Stecco!' when rng < 0.5
  const bystanderTaunt = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'b2', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    trickWinnerId: 'b2',
    players,
    rng: () => 0.1,
  });
  assert.ok(bystanderTaunt);
  assert.equal(bystanderTaunt.reason, 'asso_bastoni_table');
  assert.notEqual(bystanderTaunt.botId, 'b2');
  assert.equal(bystanderTaunt.reaction.text, 'Stecco!');

  // 6. Statistical weight: 'Stecco!' appears ~50% of the time in Asso di Bastoni attacker taunts
  const steccoRng = makeSeededRng(1234);
  let steccoHits = 0;
  for (let i = 0; i < 200; i++) {
    const res = evaluateTressetteBotTrickReaction({
      completedTrick: [
        { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
        { playerId: 'b1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      ],
      trickWinnerId: 'h1',
      players,
      rng: steccoRng,
    });
    if (res?.reaction.text === 'Stecco!') steccoHits++;
  }
  assert.ok(steccoHits >= 75 && steccoHits <= 125, `Expected ~50% Stecco! weight (got ${steccoHits}/200)`);

  // 7. Heavy non-Asso-di-Bastoni trick (>= 6 thirds, e.g. 2 Aces) emits non-Stecco! banter and respects quota
  const heavyDumped = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'b1', card: { id: 'denari-1', suit: 'denari', rank: 1 } },
      { playerId: 'b2', card: { id: 'coppe-1', suit: 'coppe', rank: 1 } },
    ],
    trickWinnerId: 'h1',
    players,
    rng: () => 0.1,
  });
  assert.ok(heavyDumped);
  assert.equal(heavyDumped.reason, 'heavy_trick_dumped');
  assert.ok((TRESSETTE_TABLE_MOCK_PHRASES as readonly string[]).includes(heavyDumped.reaction.text));
  assert.notEqual(heavyDumped.reaction.text, 'Stecco!');

  const heavyEaten = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'b2', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'h1', card: { id: 'denari-1', suit: 'denari', rank: 1 } },
      { playerId: 'h2', card: { id: 'coppe-1', suit: 'coppe', rank: 1 } },
    ],
    trickWinnerId: 'b2',
    players: [makePlayer('h1', 'Claudio', false), makePlayer('h2', 'Marco', false), makePlayer('b2', 'Davy Jones', true)],
    rng: () => 0.1,
  });
  assert.ok(heavyEaten);
  assert.equal(heavyEaten.reason, 'heavy_trick_eaten');
  assert.equal(heavyEaten.botId, 'b2');
  assert.equal(heavyEaten.reaction.text, 'Lo zì...');

  const heavyTable = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'h2', card: { id: 'denari-1', suit: 'denari', rank: 1 } },
      { playerId: 'h3', card: { id: 'coppe-1', suit: 'coppe', rank: 1 } },
    ],
    trickWinnerId: 'h1',
    players: [
      makePlayer('h1', 'Claudio', false),
      makePlayer('h2', 'Marco', false),
      makePlayer('h3', 'Luca', false),
      makePlayer('b1', 'Barbossa', true),
    ],
    rng: () => 0.1,
  });
  assert.ok(heavyTable);
  assert.equal(heavyTable.reason, 'heavy_trick_table');
  assert.equal(heavyTable.botId, 'b1');
  assert.notEqual(heavyTable.reaction.text, 'Stecco!');

  const heavyCapped = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'b1', card: { id: 'denari-1', suit: 'denari', rank: 1 } },
      { playerId: 'b2', card: { id: 'coppe-1', suit: 'coppe', rank: 1 } },
    ],
    trickWinnerId: 'h1',
    players,
    reactionCountsThisRound: { b1: 3, b2: 3, b3: 3 },
    rng: () => 0.1,
  });
  assert.equal(heavyCapped, null);
});

test('evaluateTressetteBotHandSummaryReaction reacts to Cappotto and heavy Sciacquone (>= 3 extra pts)', () => {
  const players: TressettePlayerState[] = [
    makePlayer('h1', 'Claudio', false),
    makePlayer('b1', 'Barbossa', true),
    makePlayer('b2', 'Davy Jones', true),
    makePlayer('b3', 'Pintel', true),
  ];

  const cappottoEntry: TressetteHandHistoryEntry = {
    handNumber: 1,
    cardsPerPlayer: 10,
    exposedRemovedCard: null,
    lastTrickWinnerId: 'b1',
    sciacquonePoints: 21,
    cappottoPlayerId: 'b1',
    tiebreakOvertimeTriggered: false,
    results: [
      { playerId: 'h1', name: 'Claudio', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
      { playerId: 'b1', name: 'Barbossa', tricksWon: 10, cardThirds: 62, rawCardPoints: 20, wonLastTrick: true, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: true, sufferedCappotto: false },
      { playerId: 'b2', name: 'Davy Jones', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
      { playerId: 'b3', name: 'Pintel', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
    ],
  };

  const makerWin = evaluateTressetteBotHandSummaryReaction({
    handEntry: cappottoEntry,
    players,
    rng: () => 0.2,
  });
  assert.ok(makerWin);
  assert.equal(makerWin.botId, 'b1');
  assert.equal(makerWin.reason, 'cappotto_maker');
  assert.ok((TRESSETTE_CAPPOTTO_MAKER_PHRASES as readonly string[]).includes(makerWin.reaction.text));

  const victimSalt = evaluateTressetteBotHandSummaryReaction({
    handEntry: cappottoEntry,
    players,
    rng: () => 0.85,
  });
  assert.ok(victimSalt);
  assert.equal(victimSalt.reason, 'cappotto_victim');
  assert.ok((TRESSETTE_CAPPOTTO_VICTIM_PHRASES as readonly string[]).includes(victimSalt.reaction.text));

  // Heavy Sciacquone (+5 extra pts beyond rawCardPoints on b2)
  const heavySciacquone: TressetteHandHistoryEntry = {
    handNumber: 2,
    cardsPerPlayer: 10,
    exposedRemovedCard: null,
    lastTrickWinnerId: 'b2',
    sciacquonePoints: 7,
    cappottoPlayerId: null,
    tiebreakOvertimeTriggered: false,
    results: [
      { playerId: 'h1', name: 'Claudio', tricksWon: 3, cardThirds: 35, rawCardPoints: 11, wonLastTrick: false, pointsDelta: 11, totalScoreAfter: 11, isCappottoMaker: false, sufferedCappotto: false },
      { playerId: 'b1', name: 'Barbossa', tricksWon: 3, cardThirds: 11, rawCardPoints: 3, wonLastTrick: false, pointsDelta: 3, totalScoreAfter: 3, isCappottoMaker: false, sufferedCappotto: false },
      { playerId: 'b2', name: 'Davy Jones', tricksWon: 2, cardThirds: 8, rawCardPoints: 2, wonLastTrick: true, pointsDelta: 7, totalScoreAfter: 7, isCappottoMaker: false, sufferedCappotto: false },
      { playerId: 'b3', name: 'Pintel', tricksWon: 2, cardThirds: 2, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: false, sufferedCappotto: false },
    ],
  };
  const sciacReaction = evaluateTressetteBotHandSummaryReaction({
    handEntry: heavySciacquone,
    players,
    rng: () => 0.9,
  });
  assert.ok(sciacReaction);
  assert.equal(sciacReaction.botId, 'b2');
  assert.equal(sciacReaction.reason, 'heavy_sciacquone_victim');
  assert.equal(sciacReaction.reaction.text, 'Lo zì...');

  // Light Sciacquone (+1 extra pt -> no reaction)
  const lightSciacquone: TressetteHandHistoryEntry = {
    ...heavySciacquone,
    sciacquonePoints: 3,
  };
  assert.equal(
    evaluateTressetteBotHandSummaryReaction({
      handEntry: lightSciacquone,
      players,
      rng: () => 0.1,
    }),
    null
  );
});

test('impatient prompts, alternating Beers quota, and Cotton quiet chatter rate when botPersonalities is ON', () => {
  const players: TressettePlayerState[] = [
    makePlayer('h1', 'Claudio', false),
    makePlayer('c1', 'Cotton', true),
  ];

  // Impatient never picks activePlayerId
  const imp = chooseTressetteImpatientBotReaction({
    players,
    activePlayerId: 'h1',
    botPersonalities: false,
    rng: () => 0.5,
  });
  assert.ok(imp);
  assert.equal(imp.botId, 'c1');
  assert.ok((TRESSETTE_IMPATIENT_PHRASES as readonly string[]).includes(imp.reaction.text));
  assert.equal(
    chooseTressetteImpatientBotReaction({
      players,
      activePlayerId: 'c1',
      botPersonalities: false,
      rng: () => 0.5,
    }),
    null
  );

  // Anytime Beers alternating-hand rest rule
  assert.equal(
    chooseTressetteAnytimeBeersBotReaction({
      players,
      roundIndex: 3,
      lastManualRoundByBot: { c1: 2 }, // spoke last hand -> rests this hand
      botPersonalities: false,
      rng: () => 0.1,
    }),
    null
  );
  const restedBeers = chooseTressetteAnytimeBeersBotReaction({
    players,
    roundIndex: 3,
    lastManualRoundByBot: { c1: 1 }, // rested on hand 2 -> allowed on hand 3
    botPersonalities: false,
    rng: () => 0.1,
  });
  assert.ok(restedBeers);
  assert.equal(restedBeers.reaction.text, 'Beers?');

  // Cotton chatter rate (~20%) when botPersonalities is ON vs 100% when OFF
  const rngOff = makeSeededRng(42);
  const rngOn = makeSeededRng(42);
  let spokeOff = 0;
  let spokeOn = 0;
  for (let i = 0; i < 200; i++) {
    if (
      chooseTressetteImpatientBotReaction({
        players,
        activePlayerId: 'h1',
        botPersonalities: false,
        rng: rngOff,
      })
    ) {
      spokeOff++;
    }
    if (
      chooseTressetteImpatientBotReaction({
        players,
        activePlayerId: 'h1',
        botPersonalities: true,
        rng: rngOn,
      })
    ) {
      spokeOn++;
    }
  }
  assert.equal(spokeOff, 200);
  assert.ok(spokeOn >= 20 && spokeOn <= 65, `Cotton should speak ~20% of the time (got ${spokeOn}/200)`);
});

test('hasTressetteBussoHand detects 3-2-A same suit and >= 3 of rank 3, 2, or 1', () => {
  // Napoli (3, 2, A of same suit)
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'denari-2', suit: 'denari', rank: 2 },
      { id: 'denari-1', suit: 'denari', rank: 1 },
    ]),
    true
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
      { id: 'coppe-5', suit: 'coppe', rank: 5 },
      { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
      { id: 'spade-7', suit: 'spade', rank: 7 },
      { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
    ]),
    true
  );

  // Bongiochi: three 3s, three 2s, three 1s, four 1s
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'coppe-3', suit: 'coppe', rank: 3 },
      { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
    ]),
    true
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-2', suit: 'denari', rank: 2 },
      { id: 'spade-2', suit: 'spade', rank: 2 },
      { id: 'bastoni-2', suit: 'bastoni', rank: 2 },
    ]),
    true
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-1', suit: 'denari', rank: 1 },
      { id: 'coppe-1', suit: 'coppe', rank: 1 },
      { id: 'spade-1', suit: 'spade', rank: 1 },
    ]),
    true
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-1', suit: 'denari', rank: 1 },
      { id: 'coppe-1', suit: 'coppe', rank: 1 },
      { id: 'spade-1', suit: 'spade', rank: 1 },
      { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
    ]),
    true
  );

  // Negative cases
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'denari-2', suit: 'denari', rank: 2 },
      { id: 'coppe-1', suit: 'coppe', rank: 1 },
    ]),
    false
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'spade-10', suit: 'spade', rank: 10 },
      { id: 'spade-9', suit: 'spade', rank: 9 },
      { id: 'spade-8', suit: 'spade', rank: 8 },
    ]),
    false
  );
  assert.equal(
    hasTressetteBussoHand([
      { id: 'denari-3', suit: 'denari', rank: 3 },
      { id: 'denari-2', suit: 'denari', rank: 2 },
    ]),
    false
  );
});

test('collectTressetteAutoBussoReactions fires once per hand, avoids masked online hands, and respects Cotton chatter rate', () => {
  const players: TressettePlayerState[] = [
    {
      ...makePlayer('h1', 'Claudio', false),
      hand: [
        { id: 'denari-3', suit: 'denari', rank: 3 },
        { id: 'denari-2', suit: 'denari', rank: 2 },
        { id: 'denari-1', suit: 'denari', rank: 1 },
      ],
    },
    {
      ...makePlayer('b1', 'Barbossa', true),
      hand: [
        { id: 'bastoni-1', suit: 'bastoni', rank: 1 },
        { id: 'bastoni-1-dup', suit: 'bastoni', rank: 1 },
        { id: 'bastoni-1-dup2', suit: 'bastoni', rank: 1 },
      ],
    },
    {
      ...makePlayer('c1', 'Cotton', true),
      hand: [
        { id: 'coppe-3', suit: 'coppe', rank: 3 },
        { id: 'spade-3', suit: 'spade', rank: 3 },
        { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
      ],
    },
  ];

  // Fresh Hand 0 mount with server bussoPlayerIds fires for h1 and b1 (once)
  const spoken = new Set<string>();
  const step0 = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 0,
    trickIndex: 0,
    tableTrickLength: 0,
    players,
    bussoPlayerIds: ['h1', 'b1'],
    allowHandFallback: false,
    prevRoundIndex: null,
    spokenBussoKeys: spoken,
  });
  assert.deepEqual(
    step0.events.map((e) => [e.playerId, e.reaction.emoji, e.reaction.text]),
    [
      ['h1', '🚪', 'Busso'],
      ['b1', '🚪', 'Busso'],
    ]
  );

  // Re-render on same hand does NOT re-emit
  const repeat0 = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 0,
    trickIndex: 0,
    tableTrickLength: 0,
    players,
    bussoPlayerIds: ['h1', 'b1'],
    allowHandFallback: false,
    prevRoundIndex: step0.nextRoundIndex,
    spokenBussoKeys: spoken,
  });
  assert.equal(repeat0.events.length, 0);

  // Mid-hand rejoin (trickIndex >= 1) suppresses stale replay
  const midSpoken = new Set<string>();
  const midMount = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 1,
    trickIndex: 2,
    tableTrickLength: 1,
    players,
    bussoPlayerIds: ['h1', 'b1'],
    allowHandFallback: false,
    prevRoundIndex: null,
    spokenBussoKeys: midSpoken,
  });
  assert.equal(midMount.events.length, 0);

  // Delayed initial mount during Trick 1 (online lazy-load after first bot played) still emits Busso
  const delayedTrick1Mount = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 0,
    trickIndex: 0,
    tableTrickLength: 1,
    players,
    bussoPlayerIds: ['h1', 'b1'],
    allowHandFallback: false,
    prevRoundIndex: null,
    spokenBussoKeys: new Set<string>(),
  });
  assert.deepEqual(
    delayedTrick1Mount.events.map((e) => [e.playerId, e.reaction.text]),
    [
      ['h1', 'Busso'],
      ['b1', 'Busso'],
    ]
  );

  // Transition to Hand 1 fires again for server-flagged busso players
  const nextHand = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 1,
    trickIndex: 0,
    tableTrickLength: 0,
    players,
    bussoPlayerIds: ['h1'],
    allowHandFallback: false,
    prevRoundIndex: step0.nextRoundIndex,
    spokenBussoKeys: spoken,
  });
  assert.deepEqual(
    nextHand.events.map((e) => [e.playerId, e.reaction.text]),
    [['h1', 'Busso']]
  );

  // Online mode with allowHandFallback: false and bussoPlayerIds: [] never triggers on masked bastoni-1 cards
  const onlineMasked = collectTressetteAutoBussoReactions({
    phase: 'PLAYING',
    roundIndex: 0,
    trickIndex: 0,
    tableTrickLength: 0,
    players,
    bussoPlayerIds: [],
    allowHandFallback: false,
    prevRoundIndex: null,
    spokenBussoKeys: new Set<string>(),
  });
  assert.equal(onlineMasked.events.length, 0);

  // Cotton chatter rate (~20%) applies when botPersonalities is ON, while human always speaks
  const rng = makeSeededRng(77);
  let humanSpoke = 0;
  let cottonSpoke = 0;
  for (let i = 0; i < 200; i++) {
    const res = collectTressetteAutoBussoReactions({
      phase: 'PLAYING',
      roundIndex: i,
      trickIndex: 0,
      tableTrickLength: 0,
      players,
      bussoPlayerIds: ['h1', 'c1'],
      allowHandFallback: false,
      prevRoundIndex: null,
      spokenBussoKeys: new Set<string>(),
      botPersonalities: true,
      rng,
    });
    if (res.events.some((e) => e.playerId === 'h1')) humanSpoke++;
    if (res.events.some((e) => e.playerId === 'c1')) cottonSpoke++;
  }
  assert.equal(humanSpoke, 200);
  assert.ok(cottonSpoke >= 20 && cottonSpoke <= 65, `Cotton Busso chatter rate ~20% (got ${cottonSpoke}/200)`);
});

test('Tressette bots enforce the 3 non-automatic phrases per round cap per bot across trick, summary, impatient, and Beers', () => {
  const players: TressettePlayerState[] = [
    makePlayer('h1', 'Claudio', false),
    makePlayer('b1', 'Barbossa', true),
    makePlayer('b2', 'Davy Jones', true),
  ];

  // b1 is capped at 3 -> impatient skips b1 and picks b2
  const imp = chooseTressetteImpatientBotReaction({
    players,
    activePlayerId: 'h1',
    reactionCountsThisRound: { b1: 3 },
    rng: () => 0.0,
  });
  assert.ok(imp);
  assert.equal(imp.botId, 'b2');

  // b1 dumped Asso di Bastoni onto h1, but b1 is at 3/3 -> bystander b2 reacts instead
  const trickFallback = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'b1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    trickWinnerId: 'h1',
    players,
    reactionCountsThisRound: { b1: 3 },
    rng: () => 0.0,
  });
  assert.ok(trickFallback);
  assert.equal(trickFallback.botId, 'b2');
  assert.equal(trickFallback.reason, 'asso_bastoni_table');

  // Both bots capped at 3 -> trick, summary, impatient, and anytime Beers all return null
  const allCapped = { b1: 3, b2: 3 };
  assert.equal(
    evaluateTressetteBotTrickReaction({
      completedTrick: [
        { playerId: 'h1', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
        { playerId: 'b1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      ],
      trickWinnerId: 'h1',
      players,
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
  assert.equal(
    evaluateTressetteBotHandSummaryReaction({
      handEntry: {
        handNumber: 1,
        cardsPerPlayer: 10,
        exposedRemovedCard: null,
        lastTrickWinnerId: 'b1',
        sciacquonePoints: 21,
        cappottoPlayerId: 'b1',
        tiebreakOvertimeTriggered: false,
        results: [
          { playerId: 'h1', name: 'Claudio', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
          { playerId: 'b1', name: 'Barbossa', tricksWon: 10, cardThirds: 62, rawCardPoints: 20, wonLastTrick: true, pointsDelta: 0, totalScoreAfter: 0, isCappottoMaker: true, sufferedCappotto: false },
          { playerId: 'b2', name: 'Davy Jones', tricksWon: 0, cardThirds: 0, rawCardPoints: 0, wonLastTrick: false, pointsDelta: 21, totalScoreAfter: 21, isCappottoMaker: false, sufferedCappotto: true },
        ],
      },
      players,
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
  assert.equal(
    chooseTressetteImpatientBotReaction({
      players,
      activePlayerId: 'h1',
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
  assert.equal(
    chooseTressetteAnytimeBeersBotReaction({
      players,
      roundIndex: 0,
      lastManualRoundByBot: {},
      reactionCountsThisRound: allCapped,
      rng: () => 0.0,
    }),
    null
  );
});
