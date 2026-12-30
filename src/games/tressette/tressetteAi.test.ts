import test from 'node:test';
import assert from 'node:assert/strict';
import type { BotDifficulty, CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterTressetteTrick,
  computeTressetteStandings,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  playTressetteCard,
  startNextTressetteHand,
  type TressetteMatchState,
} from './tressetteEngine';
import {
  buildPublicKnowledge,
  chooseTressetteBotPlay,
  getCurrentTrickState,
  getTressettePersonalityTraits,
  sampleConsistentTressetteHands,
  toFastCard,
} from './tressetteAi';
import {
  buildTressetteBayesianProfile,
  chooseTressetteMaestroPlay,
  sampleGuidedDeterminizedHands,
} from './tressetteMaestroAi';
import {
  TRESSETTE_Q_FEATURE_DIM,
  TRESSETTE_Q_V4_DIM,
  TRESSETTE_WORLD_VALUE_V4_DIM,
  decodeQuantizedMlp,
  extractAllTressetteQFeatureVectorsV4,
  extractTressetteQFeatures,
  extractTressetteWorldValueFeatures,
  scoreTressetteCandidatesWithQNet,
} from './tressetteRlFeatures';
import { TRESSETTE_Q_WEIGHTS } from './tressetteRlWeights';

function c(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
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

function makePlayers(count: number, names?: string[]) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: names?.[idx] ?? `Bot${idx + 1}`,
    isBot: true,
  }));
}

test('difficile dumps Asso di Bastoni on void discard, slips it under 2/3 of Bastoni, and never self-inflicts it when forced to win', () => {
  const base = createTressetteMatch(makePlayers(4), { targetScore: 71, botDifficulty: 'difficile' }, makeSeededRng(10));

  // 1. Discard on Trick 2 (void in Coppe): MUST throw Asso di Bastoni!
  const discardState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 0,
    leadPlayerIndex: 1,
    phase: 'PLAYING',
    tableTrick: [{ playerId: 'p2', card: c('coppe', 3) }],
    playedInRound: [c('coppe', 3)],
    players: [
      { ...base.players[0], hand: [c('bastoni', 1), c('denari', 3), c('spade', 1), c('denari', 4)] },
      { ...base.players[1], hand: [c('coppe', 5), c('denari', 5), c('spade', 5)] },
      { ...base.players[2], hand: [c('coppe', 6), c('denari', 6), c('spade', 6), c('bastoni', 4)] },
      { ...base.players[3], hand: [c('coppe', 7), c('denari', 7), c('spade', 7), c('bastoni', 5)] },
    ],
  };
  const dumpPick = chooseTressetteBotPlay(discardState, 'p1', 'difficile', makeSeededRng(11));
  assert.equal(dumpPick.id, 'bastoni-1');

  // 2. Following Bastoni when 2 di Bastoni is already winning on table -> MUST slip Asso di Bastoni underneath!
  const slipState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 0,
    leadPlayerIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p4', card: c('bastoni', 5) },
      { playerId: 'p3', card: c('bastoni', 2) },
      { playerId: 'p2', card: c('bastoni', 6) },
    ],
    playedInRound: [c('bastoni', 5), c('bastoni', 2), c('bastoni', 6)],
    players: [
      { ...base.players[0], hand: [c('bastoni', 1), c('bastoni', 4), c('denari', 7), c('coppe', 5)] },
      { ...base.players[1], hand: [c('denari', 5), c('coppe', 6), c('spade', 5)] },
      { ...base.players[2], hand: [c('denari', 6), c('coppe', 7), c('spade', 6)] },
      { ...base.players[3], hand: [c('denari', 8), c('coppe', 8), c('spade', 7)] },
    ],
  };
  const slipPick = chooseTressetteBotPlay(slipState, 'p1', 'difficile', makeSeededRng(12));
  assert.equal(slipPick.id, 'bastoni-1');

  // 3. Forced to win Bastoni as last player holding [bastoni-1, bastoni-2, bastoni-3] over bastoni-7:
  //    MUST win with bastoni-3 (or bastoni-2), NEVER self-inflict bastoni-1 (+11)!
  const forcedWinState: TressetteMatchState = {
    ...base,
    trickIndex: 3,
    turnIndex: 0,
    leadPlayerIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p4', card: c('bastoni', 4) },
      { playerId: 'p3', card: c('bastoni', 6) },
      { playerId: 'p2', card: c('bastoni', 7) },
    ],
    playedInRound: [c('bastoni', 4), c('bastoni', 6), c('bastoni', 7)],
    players: [
      { ...base.players[0], hand: [c('bastoni', 1), c('bastoni', 2), c('bastoni', 3), c('denari', 5)] },
      { ...base.players[1], hand: [c('denari', 4), c('coppe', 4), c('spade', 4)] },
      { ...base.players[2], hand: [c('denari', 6), c('coppe', 6), c('spade', 6)] },
      { ...base.players[3], hand: [c('denari', 7), c('coppe', 7), c('spade', 7)] },
    ],
  };
  const forcedPick = chooseTressetteBotPlay(forcedWinState, 'p1', 'difficile', makeSeededRng(13));
  assert.notEqual(forcedPick.id, 'bastoni-1');
  assert.equal(forcedPick.id, 'bastoni-3');
});

test('difficile dumps unprotected 3 di Bastoni while Asso di Bastoni is unseen and breaks opponent Cappotto threat', () => {
  const base = createTressetteMatch(makePlayers(4), { targetScore: 71, botDifficulty: 'difficile' }, makeSeededRng(20));

  // 1. Void in Denari with unprotected 3 di Bastoni while Asso di Bastoni is still unseen -> dumps bastoni-3!
  const toxicKeep = new Set([
    'denari-4',
    'bastoni-3', 'coppe-5', 'spade-6', 'spade-7',
    'denari-5', 'bastoni-1', 'coppe-4',
    'denari-6', 'bastoni-4', 'coppe-6', 'spade-4',
    'denari-7', 'bastoni-5', 'coppe-7', 'spade-5',
  ]);
  const toxicPlayed: CardInstance[] = [];
  for (const s of ['denari', 'coppe', 'spade', 'bastoni'] as EngineSuit[]) {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as EngineRank[]) {
      if (!toxicKeep.has(`${s}-${r}`)) toxicPlayed.push(c(s, r));
    }
  }
  const toxicBastoniState: TressetteMatchState = {
    ...base,
    trickIndex: 6,
    turnIndex: 0,
    leadPlayerIndex: 1,
    phase: 'PLAYING',
    tableTrick: [{ playerId: 'p2', card: c('denari', 4) }],
    playedInRound: [...toxicPlayed, c('denari', 4)],
    players: [
      { ...base.players[0], hand: [c('bastoni', 3), c('coppe', 5), c('spade', 6), c('spade', 7)] },
      { ...base.players[1], hand: [c('denari', 5), c('bastoni', 1), c('coppe', 4)] },
      { ...base.players[2], hand: [c('denari', 6), c('bastoni', 4), c('coppe', 6), c('spade', 4)] },
      { ...base.players[3], hand: [c('denari', 7), c('bastoni', 5), c('coppe', 7), c('spade', 5)] },
    ],
  };
  const toxicPick = chooseTressetteBotPlay(toxicBastoniState, 'p1', 'difficile', makeSeededRng(21));
  assert.equal(toxicPick.id, 'bastoni-3');

  // 2. Cappotto defense: p2 already has 45 thirds (15 pts including Asso di Bastoni), everyone else has 0!
  //    Last to play on a trick holding denari-1 (3 thirds = 1 full point!) with p2 currently winning denari-2:
  //    p1 holds [denari-3, denari-4] -> MUST win with denari-3 (+1 pt) to break p2's +21 Cappotto!
  const cappottoDefenseState: TressetteMatchState = {
    ...base,
    trickIndex: 7,
    turnIndex: 0,
    leadPlayerIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p4', card: c('denari', 6) },
      { playerId: 'p3', card: c('denari', 1) },
      { playerId: 'p2', card: c('denari', 2) },
    ],
    playedInRound: [
      c('bastoni', 1),
      c('bastoni', 3),
      c('bastoni', 2),
      c('coppe', 1),
      c('spade', 1),
      c('denari', 6),
      c('denari', 1),
      c('denari', 2),
    ],
    players: [
      { ...base.players[0], handThirds: 0, tricksWon: 0, hand: [c('denari', 3), c('denari', 4), c('coppe', 4)] },
      { ...base.players[1], handThirds: 45, tricksWon: 7, hand: [c('coppe', 3), c('spade', 3)] },
      { ...base.players[2], handThirds: 0, tricksWon: 0, hand: [c('coppe', 5), c('spade', 5)] },
      { ...base.players[3], handThirds: 0, tricksWon: 0, hand: [c('coppe', 6), c('spade', 6)] },
    ],
  };
  const defensePick = chooseTressetteBotPlay(cappottoDefenseState, 'p1', 'difficile', makeSeededRng(22));
  assert.equal(defensePick.id, 'denari-3');
});

test('difficile hunts unseen Asso di Bastoni on Trick 2+ lead, creates voids when holding Asso di Bastoni on Trick 1, solves Sciacquone endgames, and shoots Cappotto when dominant', () => {
  const base = createTressetteMatch(makePlayers(4), { targetScore: 71, botDifficulty: 'difficile' }, makeSeededRng(30));

  // 1. Asso di Bastoni hunting on Trick 2 lead:
  //    Holding low safe bastoni-4 (no 2/3 of Bastoni!) plus higher non-Bastoni cards -> leads bastoni-4 to flush out Asso di Bastoni!
  const huntState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 0,
    leadPlayerIndex: 0,
    phase: 'PLAYING',
    tableTrick: [],
    playedInRound: [
      c('denari', 4), c('denari', 5), c('denari', 6), c('denari', 7),
      c('coppe', 4), c('coppe', 5), c('coppe', 6), c('coppe', 7),
    ],
    players: [
      { ...base.players[0], hand: [c('bastoni', 4), c('denari', 10), c('coppe', 10), c('spade', 10), c('spade', 9), c('denari', 9), c('coppe', 9), c('spade', 1)] },
      { ...base.players[1], hand: [c('bastoni', 1), c('bastoni', 5), c('bastoni', 6), c('denari', 8), c('coppe', 8), c('spade', 4), c('spade', 5), c('spade', 6)] },
      { ...base.players[2], hand: [c('bastoni', 2), c('bastoni', 7), c('bastoni', 8), c('denari', 1), c('coppe', 1), c('spade', 7), c('spade', 8), c('denari', 2)] },
      { ...base.players[3], hand: [c('bastoni', 3), c('bastoni', 9), c('bastoni', 10), c('denari', 3), c('coppe', 2), c('coppe', 3), c('spade', 2), c('spade', 3)] },
    ],
  };
  const huntPick = chooseTressetteBotPlay(huntState, 'p1', 'difficile', makeSeededRng(31));
  assert.equal(huntPick.id, 'bastoni-4', 'should lead low safe Bastoni to hunt unseen Asso di Bastoni');

  // 2. Void creation on Trick 1 when holding vulnerable Asso di Bastoni (zero low Bastoni guards!):
  //    Holding singleton denari-5 alongside multi-card coppe/spade -> leads denari-5 to create instant void!
  const voidCreateState: TressetteMatchState = {
    ...base,
    trickIndex: 0,
    turnIndex: 0,
    leadPlayerIndex: 0,
    phase: 'PLAYING',
    tableTrick: [],
    playedInRound: [],
    players: [
      {
        ...base.players[0],
        hand: [
          c('bastoni', 1),
          c('denari', 5),
          c('coppe', 6), c('coppe', 7), c('coppe', 8), c('coppe', 9),
          c('spade', 6), c('spade', 7), c('spade', 8), c('spade', 9),
        ],
      },
      { ...base.players[1], hand: [c('denari', 4), c('denari', 6), c('denari', 7), c('denari', 8), c('coppe', 4), c('coppe', 5), c('spade', 4), c('spade', 5), c('bastoni', 4), c('bastoni', 5)] },
      { ...base.players[2], hand: [c('denari', 9), c('denari', 10), c('denari', 1), c('coppe', 10), c('coppe', 1), c('spade', 10), c('spade', 1), c('bastoni', 6), c('bastoni', 7), c('bastoni', 8)] },
      { ...base.players[3], hand: [c('denari', 2), c('denari', 3), c('coppe', 2), c('coppe', 3), c('spade', 2), c('spade', 3), c('bastoni', 9), c('bastoni', 10), c('bastoni', 2), c('bastoni', 3)] },
    ],
  };
  const voidPick = chooseTressetteBotPlay(voidCreateState, 'p1', 'difficile', makeSeededRng(32));
  assert.equal(voidPick.id, 'denari-5', 'should lead low singleton Denari on Trick 1 to create a void for Asso di Bastoni');

  // 3. Sciacquone exact endgame decision (2 cards left, last to play on Trick 8):
  //    Others already hold partial thirds (5/3, 5/3, 47/3 -> raw ints = 1 + 1 + 15 = 17, so Sciacquone = 4 pts!).
  //    On Trick 8 (0 pts in trick), p1 holds [denari-3, denari-4] against denari-7:
  //    - Winning with denari-3 forces p1 to lead coppe-3 on Trick 9 and eat 4 pts Sciacquone!
  //    - Ducking with denari-4 lets p2 lead Trick 9 (known void in coppe -> p2 leads spade/bastoni so p1 discards coppe-3 and eats 0!).
  const sciacquonePlayed: CardInstance[] = [];
  for (const s of ['denari', 'coppe', 'spade', 'bastoni'] as EngineSuit[]) {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as EngineRank[]) {
      const id = `${s}-${r}`;
      const keepIds = new Set([
        'denari-3', 'denari-4', 'coppe-3', 'denari-7', 'denari-5', 'denari-6',
        'spade-4', 'spade-5', 'spade-6', 'coppe-4',
      ]);
      if (!keepIds.has(id)) sciacquonePlayed.push(c(s, r));
    }
  }
  const sciacquoneState: TressetteMatchState = {
    ...base,
    trickIndex: 8,
    turnIndex: 0,
    leadPlayerIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p4', card: c('denari', 5) },
      { playerId: 'p3', card: c('denari', 6) },
      { playerId: 'p2', card: c('denari', 7) },
    ],
    playedInRound: [...sciacquonePlayed, c('denari', 5), c('denari', 6), c('denari', 7)],
    knownVoidSuitsByPlayer: {
      p2: ['coppe'],
      p3: ['coppe'],
      p4: ['coppe'],
    },
    players: [
      { ...base.players[0], handThirds: 2, tricksWon: 1, hand: [c('denari', 3), c('denari', 4), c('coppe', 3)].slice(0, 2) },
      { ...base.players[1], handThirds: 47, tricksWon: 5, hand: [c('spade', 4)] },
      { ...base.players[2], handThirds: 5, tricksWon: 1, hand: [c('spade', 5)] },
      { ...base.players[3], handThirds: 5, tricksWon: 1, hand: [c('spade', 6)] },
    ],
  };
  // Give p1 2 cards: denari-3 and denari-4? Wait, if p1 has 2 cards left on trick 8, p1 needs 1 card for trick 9 too:
  // p1 has [denari-3, denari-4] only if it's Trick 8 -> hand length 2 BEFORE playing Trick 8, meaning 1 left for Trick 9!
  // Let's make p1 hold [denari-3, denari-4] while opponents each have 1 card left (already played Trick 8)!
  // If p1 wins Trick 8 with denari-3, p1 leads denari-4 on Trick 9 -> everyone else is void in Denari -> p1 wins Trick 9 and eats +4 Sciacquone!
  // If p1 ducks Trick 8 with denari-4, p2 wins Trick 8 and leads spade-4 on Trick 9 -> p1 discards denari-3 and eats 0!
  sciacquoneState.knownVoidSuitsByPlayer = {
    p2: ['denari'],
    p3: ['denari'],
    p4: ['denari'],
  };
  const sciacquonePick = chooseTressetteBotPlay(sciacquoneState, 'p1', 'difficile', makeSeededRng(33));
  assert.equal(sciacquonePick.id, 'denari-4', 'exact endgame solver should duck Trick 8 to avoid leading into +4 Sciacquone on Trick 9');

  // 4. Offensive Cappotto shooting: p1 already holds 48 thirds (16 pts) alone while everyone else has 0!
  //    Holding [denari-3, coppe-3, spade-3] on lead (or following denari-2 with [denari-3, denari-4]):
  //    MUST overtake with denari-3 to sweep Cappotto (0 pts instead of +16)!
  const shootPlayed: CardInstance[] = [];
  for (const s of ['denari', 'coppe', 'spade', 'bastoni'] as EngineSuit[]) {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as EngineRank[]) {
      const id = `${s}-${r}`;
      const keepIds = new Set([
        'denari-3', 'denari-4', 'coppe-3',
        'denari-5', 'denari-6', 'denari-2',
        'coppe-4', 'coppe-5', 'coppe-6', 'spade-4', 'spade-5', 'spade-6',
      ]);
      if (!keepIds.has(id)) shootPlayed.push(c(s, r));
    }
  }
  const shootState: TressetteMatchState = {
    ...base,
    trickIndex: 7,
    turnIndex: 0,
    leadPlayerIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p4', card: c('denari', 5) },
      { playerId: 'p3', card: c('denari', 6) },
      { playerId: 'p2', card: c('denari', 2) },
    ],
    playedInRound: [...shootPlayed, c('denari', 5), c('denari', 6), c('denari', 2)],
    players: [
      { ...base.players[0], handThirds: 48, tricksWon: 7, hand: [c('denari', 3), c('denari', 4), c('coppe', 3)] },
      { ...base.players[1], handThirds: 0, tricksWon: 0, hand: [c('coppe', 4), c('spade', 4)] },
      { ...base.players[2], handThirds: 0, tricksWon: 0, hand: [c('coppe', 5), c('spade', 5)] },
      { ...base.players[3], handThirds: 0, tricksWon: 0, hand: [c('coppe', 6), c('spade', 6)] },
    ],
  };
  const shootPick = chooseTressetteBotPlay(shootState, 'p1', 'difficile', makeSeededRng(34));
  assert.equal(shootPick.id, 'denari-3', 'selfCappottoCandidate with dominant cards should win trick to shoot Cappotto');
});

test('sampleConsistentTressetteHands strictly obeys multi-player known voids with zero violations', () => {
  const base = createTressetteMatch(makePlayers(4), { targetScore: 71, botDifficulty: 'difficile' }, makeSeededRng(40));

  // Unseen cards = 12 cards (4 per opponent):
  // - 4 Denari (ONLY p2 can hold Denari -> p3 & p4 are void in Denari!)
  // - 4 Coppe  (ONLY p3 can hold Coppe  -> p2 & p4 are void in Coppe!)
  // - 4 Spade  (ONLY p4 can hold Spade  -> p2 & p3 are void in Spade!)
  const keepSet = new Set([
    // p1 (observer)
    'bastoni-4', 'bastoni-5', 'bastoni-6', 'bastoni-7',
    // unseen (12 cards across p2, p3, p4)
    'denari-4', 'denari-5', 'denari-6', 'denari-7',
    'coppe-4', 'coppe-5', 'coppe-6', 'coppe-7',
    'spade-4', 'spade-5', 'spade-6', 'spade-7',
  ]);
  const playedInRound: CardInstance[] = [];
  for (const s of ['denari', 'coppe', 'spade', 'bastoni'] as EngineSuit[]) {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as EngineRank[]) {
      if (!keepSet.has(`${s}-${r}`)) playedInRound.push(c(s, r));
    }
  }

  const constrainedState: TressetteMatchState = {
    ...base,
    trickIndex: 6,
    turnIndex: 0,
    phase: 'PLAYING',
    tableTrick: [],
    playedInRound,
    knownVoidSuitsByPlayer: {
      p2: ['coppe', 'spade'],
      p3: ['denari', 'spade'],
      p4: ['denari', 'coppe'],
    },
    players: [
      { ...base.players[0], hand: [c('bastoni', 4), c('bastoni', 5), c('bastoni', 6), c('bastoni', 7)] },
      { ...base.players[1], hand: [c('denari', 4), c('denari', 5), c('denari', 6), c('denari', 7)] },
      { ...base.players[2], hand: [c('coppe', 4), c('coppe', 5), c('coppe', 6), c('coppe', 7)] },
      { ...base.players[3], hand: [c('spade', 4), c('spade', 5), c('spade', 6), c('spade', 7)] },
    ],
  };

  for (let sample = 0; sample < 50; sample++) {
    const detHands = sampleConsistentTressetteHands(constrainedState, 'p1', makeSeededRng(500 + sample));
    assert.equal(detHands[0].length, 4);
    assert.equal(detHands[1].length, 4);
    assert.equal(detHands[2].length, 4);
    assert.equal(detHands[3].length, 4);

    assert.ok(detHands[1].every((card) => card.suit === 'denari'), 'p2 must receive only Denari');
    assert.ok(detHands[2].every((card) => card.suit === 'coppe'), 'p3 must receive only Coppe');
    assert.ok(detHands[3].every((card) => card.suit === 'spade'), 'p4 must receive only Spade');
  }
});

test('all 6 pirate crew personalities map to distinct Tressette trait profiles and respect botPersonalities toggle', () => {
  const neutral = getTressettePersonalityTraits('Barbossa', false);
  assert.equal(neutral.personalityId, 'neutral');
  assert.equal(neutral.bastoniHuntBonus, 1);
  assert.equal(neutral.worstOpponentTargetWeight, 1);
  assert.equal(neutral.closeCallVariance, 0);

  const jack = getTressettePersonalityTraits('Jack Sparrow', true);
  const davy = getTressettePersonalityTraits('Davy Jones', true);
  const barbossa = getTressettePersonalityTraits('Barbossa', true);
  const will = getTressettePersonalityTraits('Will Turner', true);
  const pintel = getTressettePersonalityTraits('Pintel', true);
  const ragetti = getTressettePersonalityTraits('Ragetti', true);
  const cotton = getTressettePersonalityTraits('Cotton', true);

  assert.equal(jack.personalityId, 'imprevedibile');
  assert.equal(davy.personalityId, 'aggressivo');
  assert.equal(barbossa.personalityId, 'spietato');
  assert.equal(will.personalityId, 'impulsivo');
  assert.equal(pintel.personalityId, 'guardingo');
  assert.equal(ragetti.personalityId, 'guardingo');
  assert.equal(cotton.personalityId, 'opportunista');

  // Verify distinct behavioral parameter specializations
  assert.ok(davy.bastoniHuntBonus > pintel.bastoniHuntBonus, 'Davy Jones hunts Bastoni harder than Pintel');
  assert.ok(barbossa.worstOpponentTargetWeight > will.worstOpponentTargetWeight, 'Barbossa targets worst opponent hardest');
  assert.ok(will.proactiveShedBias > pintel.proactiveShedBias, 'Will Turner sheds proactively vs Guardingo Pintel');
  assert.ok(pintel.defensiveGuardBias > davy.defensiveGuardBias, 'Pintel guards defensively vs Davy Jones');
  assert.ok(cotton.endgameOpportunismWeight > davy.endgameOpportunismWeight, 'Cotton has highest endgame sensitivity');
  assert.ok(jack.closeCallVariance > 0 && jack.cappottoThresholdShift < 0, 'Jack Sparrow has close-call variance & bolder Cappotto');

  // Verify real AI calls with all 6 crew names run cleanly & legally with botPersonalities ON
  const crewMatch = createTressetteMatch(
    makePlayers(6, ['Jack Sparrow', 'Davy Jones', 'Barbossa', 'Will Turner', 'Pintel', 'Cotton']),
    { targetScore: 51, botDifficulty: 'difficile', botPersonalities: true },
    makeSeededRng(777)
  );
  let st = crewMatch;
  for (let ply = 0; ply < 18 && st.phase !== 'GAME_OVER'; ply++) {
    if (st.phase === 'PLAYING') {
      const active = st.players[st.turnIndex];
      const chosen = chooseTressetteBotPlay(st, active.id, 'difficile', makeSeededRng(800 + ply));
      const legal = getLegalCardsForTressettePlay({
        hand: active.hand,
        tableTrick: st.tableTrick,
        trickIndex: st.trickIndex,
      });
      assert.ok(legal.some((l) => l.id === chosen.id));
      st = playTressetteCard(st, active.id, chosen.id);
    } else if (st.phase === 'TRICK_COMPLETE') {
      st = advanceAfterTressetteTrick(st);
    }
  }
});

test('chooseTressetteBotPlay is strictly 100% non-clairvoyant across all tiers including exact endgame', () => {
  const stateA = createTressetteMatch(
    makePlayers(4, ['Jack Sparrow', 'Davy Jones', 'Barbossa', 'Cotton']),
    { targetScore: 71, botDifficulty: 'difficile', botPersonalities: true },
    makeSeededRng(99)
  );

  const checkStateNonClairvoyant = (st: TressetteMatchState) => {
    const activeId = st.players[st.turnIndex].id;
    const oppCards: CardInstance[] = [];
    for (const p of st.players) {
      if (p.id !== activeId) oppCards.push(...p.hand);
    }
    oppCards.reverse();
    let cursor = 0;
    const scrambled: TressetteMatchState = {
      ...st,
      players: st.players.map((p) => {
        if (p.id === activeId) return p;
        const slice = oppCards.slice(cursor, cursor + p.hand.length);
        cursor += p.hand.length;
        return { ...p, hand: slice };
      }),
    };
    for (const diff of ['principiante', 'intermedio', 'difficile'] as BotDifficulty[]) {
      const pickA = chooseTressetteBotPlay(st, activeId, diff, makeSeededRng(1234));
      const pickB = chooseTressetteBotPlay(scrambled, activeId, diff, makeSeededRng(1234));
      assert.equal(pickA.id, pickB.id, `${diff} must not depend on hidden opponent cards (trick ${st.trickIndex})`);
    }
  };

  // Check opening trick (10 cards)
  checkStateNonClairvoyant(stateA);

  // Advance to trick 7 (3 cards left -> triggers exactEndgame solver!) and re-check non-clairvoyance
  let cur = stateA;
  const rng = makeSeededRng(100);
  while (cur.phase !== 'ROUND_SUMMARY' && cur.trickIndex < 7) {
    if (cur.phase === 'PLAYING') {
      const active = cur.players[cur.turnIndex];
      const pick = chooseTressetteBotPlay(cur, active.id, 'intermedio', rng);
      cur = playTressetteCard(cur, active.id, pick.id);
    } else if (cur.phase === 'TRICK_COMPLETE') {
      cur = advanceAfterTressetteTrick(cur);
    }
  }
  assert.equal(cur.phase, 'PLAYING');
  assert.equal(cur.players[cur.turnIndex].hand.length, 3);
  checkStateNonClairvoyant(cur);
});

function runTierMatchSeries(params: {
  heroDifficulty: BotDifficulty;
  oppDifficulty: BotDifficulty;
  playerCount: number;
  matches: number;
  seedBase: number;
}): { avgPairwiseScore: number; avgHeroPoints: number; avgOppPoints: number; msPerHeroMove: number } {
  const { heroDifficulty, oppDifficulty, playerCount, matches, seedBase } = params;
  let pairwiseSum = 0;
  let heroPtsSum = 0;
  let oppPtsSum = 0;
  let heroMoveCount = 0;
  let heroMoveMs = 0;

  for (let m = 0; m < matches; m++) {
    const rng = makeSeededRng(seedBase + m * 97);
    const specs = makePlayers(playerCount);
    let state = createTressetteMatch(
      specs,
      { targetScore: 51, botDifficulty: heroDifficulty },
      rng,
      { randomizeSeating: true, randomizeDealer: true }
    );

    let steps = 0;
    while (state.phase !== 'GAME_OVER' && steps < 2500) {
      steps++;
      if (state.phase === 'PLAYING') {
        const active = state.players[state.turnIndex];
        const diff = active.id === 'p1' ? heroDifficulty : oppDifficulty;
        const t0 = active.id === 'p1' ? performance.now() : 0;
        const card = chooseTressetteBotPlay(state, active.id, diff, rng);
        if (active.id === 'p1') {
          heroMoveMs += performance.now() - t0;
          heroMoveCount++;
        }
        const legal = getLegalCardsForTressettePlay({
          hand: active.hand,
          tableTrick: state.tableTrick,
          trickIndex: state.trickIndex,
        });
        assert.ok(legal.some((l) => l.id === card.id));
        state = playTressetteCard(state, active.id, card.id);
      } else if (state.phase === 'TRICK_COMPLETE') {
        state = advanceAfterTressetteTrick(state);
      } else if (state.phase === 'ROUND_SUMMARY') {
        state = startNextTressetteHand(state, rng);
      }
    }

    assert.equal(state.phase, 'GAME_OVER');
    const standings = computeTressetteStandings(state);
    const heroRow = standings.find((s) => s.playerId === 'p1')!;
    let pw = 0;
    let oppScoreSum = 0;
    for (const s of standings) {
      if (s.playerId === 'p1') continue;
      oppScoreSum += s.score;
      pw += heroRow.rank < s.rank ? 1 : heroRow.rank > s.rank ? 0 : 0.5;
    }
    pairwiseSum += pw / (playerCount - 1);
    heroPtsSum += heroRow.score;
    oppPtsSum += oppScoreSum / (playerCount - 1);
  }

  return {
    avgPairwiseScore: pairwiseSum / matches,
    avgHeroPoints: heroPtsSum / matches,
    avgOppPoints: oppPtsSum / matches,
    msPerHeroMove: heroMoveCount > 0 ? heroMoveMs / heroMoveCount : 0,
  };
}

test('3-tier strength ladder holds cleanly (Avanzato > Intermedio > Principiante) within Cloudflare Worker CPU budget', () => {
  const intVsPri = runTierMatchSeries({
    heroDifficulty: 'intermedio',
    oppDifficulty: 'principiante',
    playerCount: 4,
    matches: 24,
    seedBase: 10000,
  });
  const advVsInt = runTierMatchSeries({
    heroDifficulty: 'difficile',
    oppDifficulty: 'intermedio',
    playerCount: 4,
    matches: 48,
    seedBase: 20000,
  });
  const advVsPri = runTierMatchSeries({
    heroDifficulty: 'difficile',
    oppDifficulty: 'principiante',
    playerCount: 4,
    matches: 20,
    seedBase: 30000,
  });
  // Smoke-test 7-player table (with exposed random 5!)
  const adv7p = runTierMatchSeries({
    heroDifficulty: 'difficile',
    oppDifficulty: 'principiante',
    playerCount: 7,
    matches: 20,
    seedBase: 40000,
  });

  assert.ok(
    intVsPri.avgPairwiseScore > 0.70,
    `Intermedio vs Principiante pairwise should exceed 0.70 (got ${intVsPri.avgPairwiseScore.toFixed(3)})`
  );
  assert.ok(
    advVsInt.avgPairwiseScore > 0.62,
    `Avanzato vs Intermedio pairwise should exceed 0.62 (got ${advVsInt.avgPairwiseScore.toFixed(3)})`
  );
  assert.ok(
    advVsPri.avgPairwiseScore > 0.82,
    `Avanzato vs Principiante pairwise should exceed 0.82 (got ${advVsPri.avgPairwiseScore.toFixed(3)})`
  );
  assert.ok(
    adv7p.avgPairwiseScore > 0.68,
    `Avanzato vs Principiante (7p) pairwise should exceed 0.68 (got ${adv7p.avgPairwiseScore.toFixed(3)})`
  );
  assert.ok(
    advVsInt.msPerHeroMove < 10,
    `Avanzato decision time must stay fast for Workers (got ${advVsInt.msPerHeroMove.toFixed(2)} ms/move)`
  );
});

test('Tressette bot personalities diverge cleanly across Principiante, Intermedio, and Difficile when enabled', () => {
  for (const diff of ['principiante', 'intermedio', 'difficile'] as BotDifficulty[]) {
    let anyDiff = false;
    for (let s = 0; s < 20 && !anyDiff; s++) {
      let setupState = createTressetteMatch(
        makePlayers(4, ['Will Turner', 'Davy Jones', 'Barbossa', 'Pintel']),
        { targetScore: 71, botDifficulty: diff, botPersonalities: true },
        makeSeededRng(1200 + s * 37)
      );
      const advanceRng = makeSeededRng(2200 + s * 19);
      let tricks = 0;
      while (tricks < 2 && setupState.phase === 'PLAYING') {
        const actor = setupState.players[setupState.turnIndex];
        const chosen = chooseTressetteBotPlay(setupState, actor.id, 'difficile', advanceRng);
        setupState = playTressetteCard(setupState, actor.id, chosen.id);
        if (setupState.phase === 'TRICK_COMPLETE') {
          setupState = advanceAfterTressetteTrick(setupState);
          tricks++;
        }
      }
      if (setupState.phase !== 'PLAYING') continue;

      const activeIdx = setupState.turnIndex;
      const activeId = setupState.players[activeIdx].id;
      const willState: TressetteMatchState = {
        ...setupState,
        rules: { ...setupState.rules, botDifficulty: diff, botPersonalities: true },
        players: setupState.players.map((p, idx) =>
          idx === activeIdx ? { ...p, name: 'Will Turner' } : p
        ),
      };
      const pintelState: TressetteMatchState = {
        ...willState,
        players: willState.players.map((p, idx) =>
          idx === activeIdx ? { ...p, name: 'Pintel' } : p
        ),
      };
      const willCard = chooseTressetteBotPlay(willState, activeId, diff, makeSeededRng(100 + s));
      const pintelCard = chooseTressetteBotPlay(pintelState, activeId, diff, makeSeededRng(100 + s));
      if (willCard.id !== pintelCard.id) {
        anyDiff = true;
      }
    }
    assert.ok(anyDiff, `Expected Will Turner vs Pintel personality divergence at ${diff}`);
  }
});

test('Maestro Tressette AI is strictly non-clairvoyant (ignores hidden opponent hands and hidden 7p removed 5)', () => {
  const rng = makeSeededRng(777);
  const match7 = createTressetteMatch(
    makePlayers(7),
    { targetScore: 71, botDifficulty: 'maestro', botPersonalities: false },
    rng
  );
  // Advance a couple cards legally so tableTrick & trickHistory have state
  let cur = match7;
  for (let i = 0; i < 3; i++) {
    const p = cur.players[cur.turnIndex];
    const legal = getLegalCardsForTressettePlay({
      hand: p.hand,
      tableTrick: cur.tableTrick,
      trickIndex: cur.trickIndex,
    });
    cur = playTressetteCard(cur, p.id, legal[0].id);
  }
  const actor = cur.players[cur.turnIndex];
  const baseChoice = chooseTressetteBotPlay(cur, actor.id, 'maestro', makeSeededRng(1234));

  // Mutate opponents' hands (permuting hidden cards across opponents) AND swap hidden removed 5!
  const opponents = cur.players
    .map((p, idx) => ({ p, idx }))
    .filter(({ idx }) => idx !== cur.turnIndex);
  const oppHandsSwapped = cur.players.map((p) => ({ ...p, hand: [...p.hand] }));
  const opp0Cards = oppHandsSwapped[opponents[0].idx].hand;
  const opp1Cards = oppHandsSwapped[opponents[1].idx].hand;
  if (opp0Cards.length > 0 && opp1Cards.length > 0) {
    const tmp = opp0Cards[0];
    opp0Cards[0] = opp1Cards[0];
    opp1Cards[0] = tmp;
  }
  // Also tamper unexposed removedCards (if exposed is e.g. coppe-5, swap unexposed in removedCards!)
  const tamperedRemoved = cur.removedCards.map((rc) =>
    rc.id !== cur.exposedRemovedCard?.id && rc.rank === 5
      ? { ...rc, suit: 'bastoni' as const, id: 'bastoni-5' }
      : rc
  );

  const mutated: TressetteMatchState = {
    ...cur,
    players: oppHandsSwapped,
    removedCards: tamperedRemoved,
  };
  const mutatedChoice = chooseTressetteBotPlay(mutated, actor.id, 'maestro', makeSeededRng(1234));
  assert.equal(mutatedChoice.id, baseChoice.id);
});

test('TRESSETTE_Q_WEIGHTS decodes cleanly with finite outputs and strictly non-clairvoyant features', () => {
  const net = decodeQuantizedMlp(TRESSETTE_Q_WEIGHTS);
  const rng = makeSeededRng(888);
  const match = createTressetteMatch(
    makePlayers(4),
    { targetScore: 71, botDifficulty: 'maestro', botPersonalities: false },
    rng
  );
  let cur = match;
  for (let i = 0; i < 2; i++) {
    const p = cur.players[cur.turnIndex];
    const legal = getLegalCardsForTressettePlay({
      hand: p.hand,
      tableTrick: cur.tableTrick,
      trickIndex: cur.trickIndex,
    });
    cur = playTressetteCard(cur, p.id, legal[0].id);
  }
  const actorIdx = cur.turnIndex;
  const actor = cur.players[actorIdx];
  const legal = getLegalCardsForTressettePlay({
    hand: actor.hand,
    tableTrick: cur.tableTrick,
    trickIndex: cur.trickIndex,
  });
  const legalFast = legal.map(toFastCard);
  const myHandFast = actor.hand.map(toFastCard);
  const trick = getCurrentTrickState(cur);
  const rawInfo = buildPublicKnowledge(cur, actorIdx);
  const profile = buildTressetteBayesianProfile(cur, rawInfo);

  const qScores = scoreTressetteCandidatesWithQNet(net, {
    state: cur,
    info: profile.enrichedInfo,
    profile,
    myHandFast,
    legalFast,
    trick,
  });
  assert.equal(qScores.length, legalFast.length);
  for (let i = 0; i < qScores.length; i++) {
    assert.ok(Number.isFinite(qScores[i]), `Expected finite Q-score, got ${qScores[i]}`);
  }

  const baseFeats = extractTressetteQFeatures(
    {
      state: cur,
      info: profile.enrichedInfo,
      profile,
      myHandFast,
      legalFast,
      trick,
    },
    legalFast[0]
  );
  assert.equal(baseFeats.length, TRESSETTE_Q_FEATURE_DIM);

  // Swap hidden opponent hands -> extracted Q features MUST stay bit-for-bit identical
  const oppIndices = [0, 1, 2, 3].filter((idx) => idx !== actorIdx);
  const swappedHands = cur.players.map((p) => ({ ...p, hand: [...p.hand] }));
  const tmp = swappedHands[oppIndices[0]].hand;
  swappedHands[oppIndices[0]].hand = swappedHands[oppIndices[1]].hand;
  swappedHands[oppIndices[1]].hand = tmp;
  const mutated: TressetteMatchState = { ...cur, players: swappedHands };
  const rawInfoMut = buildPublicKnowledge(mutated, actorIdx);
  const profileMut = buildTressetteBayesianProfile(mutated, rawInfoMut);
  const mutFeats = extractTressetteQFeatures(
    {
      state: mutated,
      info: profileMut.enrichedInfo,
      profile: profileMut,
      myHandFast,
      legalFast,
      trick: getCurrentTrickState(mutated),
    },
    legalFast[0]
  );
  assert.deepEqual(Array.from(mutFeats), Array.from(baseFeats));
});

test('Tressette Maestro decisively dominates Intermedio within fast move latency budget', () => {
  const maeVsInt = runTierMatchSeries({
    heroDifficulty: 'maestro',
    oppDifficulty: 'intermedio',
    playerCount: 4,
    matches: 24,
    seedBase: 55000,
  });
  assert.ok(
    maeVsInt.avgPairwiseScore > 0.64,
    `Maestro vs Intermedio pairwise should exceed 0.64 (got ${maeVsInt.avgPairwiseScore.toFixed(3)})`
  );
  assert.ok(
    maeVsInt.msPerHeroMove < 12,
    `Maestro move latency must stay fast (got ${maeVsInt.msPerHeroMove.toFixed(2)} ms/move)`
  );
});

test('Tressette Maestro v4 features are strictly non-clairvoyant, exact-sized, and finite on 4p and 6p', () => {
  for (const playerCount of [4, 6]) {
    const rng = makeSeededRng(77000 + playerCount * 97);
    let cur = createTressetteMatch(
      makePlayers(playerCount),
      { targetScore: 71, botDifficulty: 'maestro', botPersonalities: false },
      rng
    );
    // Play 1 full trick so trickHistory & voids are populated
    for (let s = 0; s < playerCount; s++) {
      const actor = cur.players[cur.turnIndex];
      const pick = chooseTressetteBotPlay(cur, actor.id, 'difficile', rng);
      cur = playTressetteCard(cur, actor.id, pick.id);
      if (cur.phase === 'TRICK_COMPLETE') cur = advanceAfterTressetteTrick(cur);
    }

    const actorIdx = cur.turnIndex;
    const myHandFast = cur.players[actorIdx].hand.map(toFastCard);
    const legalFast = getLegalCardsForTressettePlay({
      hand: cur.players[actorIdx].hand,
      tableTrick: cur.tableTrick,
      trickIndex: cur.trickIndex,
    }).map(toFastCard);
    const rawInfo = buildPublicKnowledge(cur, actorIdx);
    const profile = buildTressetteBayesianProfile(cur, rawInfo);
    const trick = getCurrentTrickState(cur);

    const vecsBase = extractAllTressetteQFeatureVectorsV4({
      state: cur,
      info: profile.enrichedInfo,
      profile,
      myHandFast,
      legalFast,
      trick,
    });
    assert.equal(vecsBase.length, legalFast.length);
    for (const v of vecsBase) {
      assert.equal(v.length, TRESSETTE_Q_V4_DIM);
      for (let i = 0; i < v.length; i++) assert.ok(Number.isFinite(v[i]));
    }

    // Swap hidden opponent hands -> v4 Q features must be bit-identical
    const oppIndices = cur.players.map((_, i) => i).filter((i) => i !== actorIdx);
    const swappedHands = cur.players.map((p) => ({ ...p, hand: [...p.hand] }));
    const tmp = swappedHands[oppIndices[0]].hand;
    swappedHands[oppIndices[0]].hand = swappedHands[oppIndices[1]].hand;
    swappedHands[oppIndices[1]].hand = tmp;
    const mutated: TressetteMatchState = { ...cur, players: swappedHands };
    const rawInfoMut = buildPublicKnowledge(mutated, actorIdx);
    const profileMut = buildTressetteBayesianProfile(mutated, rawInfoMut);
    const vecsMut = extractAllTressetteQFeatureVectorsV4({
      state: mutated,
      info: profileMut.enrichedInfo,
      profile: profileMut,
      myHandFast,
      legalFast,
      trick: getCurrentTrickState(mutated),
    });
    for (let k = 0; k < vecsBase.length; k++) {
      assert.deepEqual(Array.from(vecsMut[k]), Array.from(vecsBase[k]));
    }

    // Guided determinization preserves voids & produces finite positive weights
    const guided = sampleGuidedDeterminizedHands(cur, profile.enrichedInfo, profile, rng);
    assert.ok(Number.isFinite(guided.weight) && guided.weight > 0);
    for (let i = 0; i < playerCount; i++) {
      if (i === actorIdx) continue;
      assert.equal(guided.hands[i].length, cur.players[i].hand.length);
      for (const fc of guided.hands[i]) {
        assert.equal(profile.enrichedInfo.knownVoidMask[i] & (1 << fc.suitIdx), 0);
      }
    }

    const handThirds = new Int32Array(cur.players.map((p) => p.handThirds));
    const wv = extractTressetteWorldValueFeatures(
      cur,
      profile.enrichedInfo,
      guided.hands,
      handThirds,
      cur.turnIndex,
      profile.enrichedInfo.assoBastoniUnseen || profile.enrichedInfo.assoBastoniInMyHand
    );
    assert.equal(wv.length, TRESSETTE_WORLD_VALUE_V4_DIM);
    for (let i = 0; i < wv.length; i++) assert.ok(Number.isFinite(wv[i]));
  }
});

test('chooseTressetteMaestroPlay obeys Trick-0 Bastoni ban when leader held only Bastoni', () => {
  const base = createTressetteMatch(
    makePlayers(8, ['Leader', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'Follower']),
    { targetScore: 71, botDifficulty: 'maestro', botPersonalities: false },
    makeSeededRng(2026)
  );
  // Tressette turns proceed counterclockwise: after p1 (idx 0) leads, p8 (idx 7) acts next
  const p1Hand = [c('bastoni', 1), c('bastoni', 2), c('bastoni', 4), c('bastoni', 5)];
  const p8Hand = [c('bastoni', 3), c('denari', 1), c('denari', 2), c('denari', 3), c('denari', 4)];
  const used = new Set(['bastoni-10', ...p1Hand.map((x) => x.id), ...p8Hand.map((x) => x.id)]);
  const rest: CardInstance[] = [];
  for (const s of ['denari', 'coppe', 'spade', 'bastoni'] as EngineSuit[]) {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as EngineRank[]) {
      const id = `${s}-${r}`;
      if (!used.has(id)) rest.push(c(s, r));
    }
  }
  assert.equal(rest.length, 30);

  const trick0BastoniLead: TressetteMatchState = {
    ...base,
    trickIndex: 0,
    turnIndex: 7,
    phase: 'PLAYING',
    tableTrick: [{ playerId: 'p1', card: c('bastoni', 10) }],
    playedInRound: [c('bastoni', 10)],
    players: base.players.map((pl, idx) => {
      if (idx === 0) return { ...pl, hand: p1Hand };
      if (idx === 7) return { ...pl, hand: p8Hand };
      const start = (idx - 1) * 5;
      return { ...pl, hand: rest.slice(start, start + 5) };
    }),
  };

  const chosen = chooseTressetteMaestroPlay(trick0BastoniLead, 'p8', makeSeededRng(99));
  assert.notEqual(chosen.suit, 'bastoni');
  assert.doesNotThrow(() => playTressetteCard(trick0BastoniLead, 'p8', chosen.id));
});

test('principiante Tressette always dumps Asso di Bastoni when void and ducks Asso di Bastoni or >=1pt last-seat tricks', () => {
  const base = createTressetteMatch(
    makePlayers(4),
    { targetScore: 71, botDifficulty: 'principiante', botPersonalities: false },
    makeSeededRng(912)
  );

  // Void in coppe, holding bastoni-1 -> MUST ALWAYS dump bastoni-1
  const voidState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 1,
    phase: 'PLAYING',
    tableTrick: [{ playerId: 'p1', card: c('coppe', 7) }],
    playedInRound: [c('coppe', 7)],
    players: base.players.map((p, i) =>
      i === 1
        ? { ...p, hand: [c('bastoni', 1), c('spade', 4), c('denari', 5), c('denari', 6)] }
        : p
    ),
  };
  for (let i = 0; i < 60; i++) {
    assert.equal(
      chooseTressetteBotPlay(voidState, 'p2', 'principiante', makeSeededRng(3000 + i)).id,
      'bastoni-1'
    );
  }

  // Last seat following bastoni with bastoni-1 on table -> MUST duck with bastoni-4, never take with bastoni-3!
  const duckAssoState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p1', card: c('bastoni', 7) },
      { playerId: 'p2', card: c('bastoni', 1) },
      { playerId: 'p3', card: c('bastoni', 6) },
    ],
    playedInRound: [c('bastoni', 7), c('bastoni', 1), c('bastoni', 6)],
    players: base.players.map((p, i) =>
      i === 3
        ? { ...p, hand: [c('bastoni', 3), c('bastoni', 4), c('coppe', 5)] }
        : p
    ),
  };
  for (let i = 0; i < 60; i++) {
    assert.equal(
      chooseTressetteBotPlay(duckAssoState, 'p4', 'principiante', makeSeededRng(4000 + i)).id,
      'bastoni-4'
    );
  }

  // Last seat following coppe on a >=1pt trick (coppe-1 on table) -> MUST duck with coppe-4, never take with coppe-3!
  const duckPtState: TressetteMatchState = {
    ...base,
    trickIndex: 2,
    turnIndex: 3,
    phase: 'PLAYING',
    tableTrick: [
      { playerId: 'p1', card: c('coppe', 7) },
      { playerId: 'p2', card: c('coppe', 1) },
      { playerId: 'p3', card: c('coppe', 6) },
    ],
    playedInRound: [c('coppe', 7), c('coppe', 1), c('coppe', 6)],
    players: base.players.map((p, i) =>
      i === 3
        ? { ...p, hand: [c('coppe', 3), c('coppe', 4), c('spade', 5)] }
        : p
    ),
  };
  for (let i = 0; i < 60; i++) {
    assert.equal(
      chooseTressetteBotPlay(duckPtState, 'p4', 'principiante', makeSeededRng(5000 + i)).id,
      'coppe-4'
    );
  }
});
