import test from 'node:test';
import assert from 'node:assert/strict';
import type { TressetteHandHistoryEntry, TressettePlayerState } from './tressetteEngine';
import {
  chooseTressetteAnytimeBeersBotReaction,
  chooseTressetteImpatientBotReaction,
  evaluateTressetteBotHandSummaryReaction,
  evaluateTressetteBotTrickReaction,
  TRESSETTE_ASSO_ATTACKER_PHRASES,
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

  // 1. Bot dumps Asso di Bastoni onto human -> dumper bot taunts!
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
  assert.ok((TRESSETTE_ASSO_ATTACKER_PHRASES as readonly string[]).includes(dumpedOnHuman.reaction.text));

  // 2. Human dumps Asso di Bastoni onto bot -> victim bot complains!
  const humanDumpsOnBot = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'b2', card: { id: 'denari-3', suit: 'denari', rank: 3 } },
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
    ],
    trickWinnerId: 'b2',
    players,
    rng: () => 0.2,
  });
  assert.ok(humanDumpsOnBot);
  assert.equal(humanDumpsOnBot.botId, 'b2');
  assert.equal(humanDumpsOnBot.reason, 'asso_bastoni_eaten');
  assert.ok((TRESSETTE_ASSO_VICTIM_PHRASES as readonly string[]).includes(humanDumpsOnBot.reaction.text));

  // No Tressette bot pool ever contains Attonnato! or Serpiente!
  const allTressettePools = [
    ...TRESSETTE_ASSO_ATTACKER_PHRASES,
    ...TRESSETTE_ASSO_VICTIM_PHRASES,
    ...TRESSETTE_CAPPOTTO_MAKER_PHRASES,
    ...TRESSETTE_CAPPOTTO_VICTIM_PHRASES,
    ...TRESSETTE_TABLE_MOCK_PHRASES,
    ...TRESSETTE_IMPATIENT_PHRASES,
  ];
  assert.ok(!allTressettePools.includes('Attonnato!' as never));
  assert.ok(!allTressettePools.includes('Serpiente!' as never));

  // 3. Human self-inflicts Asso di Bastoni -> table bot laughs!
  const humanSelf = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'bastoni-1', suit: 'bastoni', rank: 1 } },
      { playerId: 'b1', card: { id: 'bastoni-4', suit: 'bastoni', rank: 4 } },
    ],
    trickWinnerId: 'h1',
    players,
    rng: () => 0.3,
  });
  assert.ok(humanSelf);
  assert.equal(humanSelf.reason, 'asso_bastoni_table');
  assert.ok((TRESSETTE_TABLE_MOCK_PHRASES as readonly string[]).includes(humanSelf.reaction.text));

  // 4. Quiet trick with low rng -> ambient "Beers?"
  const beers = evaluateTressetteBotTrickReaction({
    completedTrick: [
      { playerId: 'h1', card: { id: 'denari-4', suit: 'denari', rank: 4 } },
      { playerId: 'b1', card: { id: 'denari-5', suit: 'denari', rank: 5 } },
    ],
    trickWinnerId: 'b1',
    players,
    allowRandomBeers: true,
    rng: () => 0.05,
  });
  assert.ok(beers);
  assert.equal(beers.reason, 'random_beers');
  assert.equal(beers.reaction.text, 'Beers?');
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
    rng: () => 0.1,
  });
  assert.ok(sciacReaction);
  assert.equal(sciacReaction.botId, 'b2');
  assert.equal(sciacReaction.reason, 'heavy_sciacquone_victim');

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
