import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import { decodeQuantizedMlp, encodeQuantizedTensor, type QuantizedMlpWeights } from '../rlMlp';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_PLAYER_COUNT,
  buildBriscolaFullDeck,
  callBriscolaCard,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
} from './briscolaEngine';
import {
  buildBriscolaPublicKnowledge,
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  shouldBriscolaBotRevealPartner,
} from './briscolaAi';
import {
  buildBriscolaBayesianProfile,
  cardToCode,
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  CODE_IS_CARICO,
  CODE_POINTS,
  CODE_POWER,
  CODE_SUIT,
  shouldBriscolaMaestroRevealPartner,
  solveBriscolaExactEndgame,
} from './briscolaMaestroAi';
import {
  BRISCOLA_AUCTION_FEATURE_DIM,
  BRISCOLA_PLAY_Q_FEATURE_DIM,
  extractBriscolaAuctionFeatures,
  extractBriscolaPlayQFeatures,
} from './briscolaMaestroRlFeatures';

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCard(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makePlayers() {
  return [
    { id: 'p0', name: 'Jack Sparrow', isBot: true },
    { id: 'p1', name: 'Davy Jones', isBot: true },
    { id: 'p2', name: 'Barbossa', isBot: true },
    { id: 'p3', name: 'Will Turner', isBot: true },
    { id: 'p4', name: 'Cotton', isBot: true },
  ];
}

function makeDummyResMlp(inputDim: number, h1: number, h2: number, h3: number): QuantizedMlpWeights {
  const rng = makeRng(inputDim * 997 + h1);
  const randTensor = (len: number, scale: number) => {
    const arr = new Float32Array(len);
    for (let i = 0; i < len; i++) arr[i] = (rng() * 2 - 1) * scale;
    return encodeQuantizedTensor(arr);
  };
  const ones = (len: number) => encodeQuantizedTensor(new Float32Array(len).fill(1));
  const zeros = (len: number) => encodeQuantizedTensor(new Float32Array(len).fill(0));
  return {
    inputDim,
    hidden1: h1,
    hidden2: h2,
    hidden3: h3,
    outputDim: 1,
    residual12: h1 === h2,
    w1: randTensor(h1 * inputDim, 0.15),
    b1: zeros(h1),
    w2: randTensor(h2 * h1, 0.15),
    b2: zeros(h2),
    w3: randTensor(h3 * h2, 0.15),
    b3: zeros(h3),
    w4: randTensor(h3, 0.15),
    b4: zeros(1),
    ln1g: ones(h1),
    ln1b: zeros(h1),
    ln2g: ones(h2),
    ln2b: zeros(h2),
    ln3g: ones(h3),
    ln3b: zeros(h3),
  };
}

function advanceToMidPlaying(seed: number, tricksToPlay: number): BriscolaMatchState {
  const rng = makeRng(seed);
  let state = createBriscolaMatch(
    makePlayers(),
    { ...DEFAULT_BRISCOLA_RULES, botDifficulty: 'maestro', allowSelfCall: true, botPersonalities: true },
    rng,
    { randomizeDealer: false, randomizeSeating: false }
  );

  let guard = 0;
  while (state.phase === 'AUCTION' && guard < 40) {
    guard++;
    const actor = state.players[state.turnIndex];
    const act = chooseBriscolaBotAuctionAction(state, actor.id, 'maestro', rng);
    state =
      act.type === 'bid'
        ? submitBriscolaBid(state, actor.id, act.amount)
        : passBriscolaAuction(state, actor.id);
  }
  if (state.phase === 'CALL_CARD') {
    const caller = state.players[state.turnIndex];
    const callId = chooseBriscolaBotCalledCard(state, caller.id, 'maestro', rng);
    state = callBriscolaCard(state, caller.id, callId);
  }

  let tricksDone = 0;
  while (state.phase === 'PLAYING' && tricksDone < tricksToPlay) {
    const actor = state.players[state.turnIndex];
    const card = chooseBriscolaBotPlay(state, actor.id, 'maestro', rng);
    state = playBriscolaCard(state, actor.id, card.id);
    if (state.phase === 'TRICK_COMPLETE') {
      state = advanceAfterBriscolaTrick(state);
      tricksDone += 1;
    }
  }
  return state;
}

test('Briscola Maestro: encodes all 40 cards into unique codes 0..39 matching engine points and powers', () => {
  const deck = buildBriscolaFullDeck();
  const seen = new Set<number>();
  for (const c of deck) {
    const code = cardToCode(c);
    assert.ok(code >= 0 && code < 40);
    assert.equal(seen.has(code), false);
    seen.add(code);
    assert.equal(CODE_POWER[code], getBriscolaRankPower(c.rank));
    assert.equal(CODE_POINTS[code], getBriscolaCardPoints(c));
    assert.equal(CODE_IS_CARICO[code], c.rank === 1 || c.rank === 3 ? 1 : 0);
    assert.ok(CODE_SUIT[code] >= 0 && CODE_SUIT[code] < 4);
  }
  assert.equal(seen.size, 40);
});

test('Briscola Maestro: solves 2-trick and 3-trick double-dummy endgames accurately and fast', () => {
  const hands = new Int8Array(BRISCOLA_PLAYER_COUNT * 8);
  const handLen = new Int8Array([2, 2, 2, 2, 2]);
  const setHand = (p: number, c0: CardInstance, c1: CardInstance) => {
    hands[p * 8] = cardToCode(c0);
    hands[p * 8 + 1] = cardToCode(c1);
  };
  setHand(0, makeCard('bastoni', 1), makeCard('denari', 2));
  setHand(1, makeCard('bastoni', 3), makeCard('coppe', 5));
  setHand(2, makeCard('denari', 1), makeCard('bastoni', 4));
  setHand(3, makeCard('coppe', 4), makeCard('spade', 4));
  setHand(4, makeCard('spade', 2), makeCard('coppe', 2));

  const exactPts = solveBriscolaExactEndgame({
    hands,
    handLen,
    callerIdx: 0,
    partnerIdx: 2,
    trumpSuit: 0,
    calledCardCode: cardToCode(makeCard('bastoni', 4)),
    turnIdx: 0,
    trickPos: 0,
    leadSuit: -1,
    winSeat: -1,
    winKey: -1,
    trickPts: 0,
    callerPts: 50,
    remDeckPts: 32,
    auctionBid: 61,
    fullWindow: true,
  });
  assert.equal(exactPts, 72);

  // 3-trick endgame bounded alpha-beta check
  const hands3 = new Int8Array(BRISCOLA_PLAYER_COUNT * 8);
  const handLen3 = new Int8Array([3, 3, 3, 3, 3]);
  const setHand3 = (p: number, cards: CardInstance[]) => {
    for (let i = 0; i < 3; i++) hands3[p * 8 + i] = cardToCode(cards[i]);
  };
  setHand3(0, [makeCard('bastoni', 1), makeCard('denari', 2), makeCard('coppe', 6)]);
  setHand3(1, [makeCard('bastoni', 3), makeCard('coppe', 5), makeCard('spade', 5)]);
  setHand3(2, [makeCard('denari', 1), makeCard('bastoni', 4), makeCard('spade', 6)]);
  setHand3(3, [makeCard('coppe', 4), makeCard('spade', 4), makeCard('denari', 4)]);
  setHand3(4, [makeCard('spade', 2), makeCard('coppe', 2), makeCard('denari', 5)]);

  const t0 = performance.now();
  const bounded = solveBriscolaExactEndgame({
    hands: hands3,
    handLen: handLen3,
    callerIdx: 0,
    partnerIdx: 2,
    trumpSuit: 0,
    calledCardCode: cardToCode(makeCard('bastoni', 4)),
    turnIdx: 0,
    trickPos: 0,
    leadSuit: -1,
    winSeat: -1,
    winKey: -1,
    trickPts: 0,
    callerPts: 50,
    remDeckPts: 32,
    auctionBid: 61,
    nodeLimit: 1200,
  });
  const elapsed = performance.now() - t0;
  assert.ok(bounded >= 61, `Expected >= 61, got ${bounded}`);
  assert.ok(elapsed < 15, `3-trick AB took too long: ${elapsed.toFixed(2)}ms`);
});

test('Briscola Maestro: strictly 100% non-clairvoyant across AUCTION, CALL_CARD, REVEAL, PLAYING and RL features', () => {
  const rng0 = makeRng(4242);
  const auctionState = createBriscolaMatch(
    makePlayers(),
    { ...DEFAULT_BRISCOLA_RULES, botDifficulty: 'maestro', allowSelfCall: true, botPersonalities: true },
    rng0,
    { randomizeDealer: false, randomizeSeating: false }
  );
  const openerId = auctionState.players[auctionState.turnIndex].id;

  const otherCards = auctionState.players
    .filter((p) => p.id !== openerId)
    .flatMap((p) => p.hand)
    .reverse();
  let ptr = 0;
  const mutatedAuction: BriscolaMatchState = {
    ...auctionState,
    players: auctionState.players.map((p) => {
      if (p.id === openerId) return p;
      const nextHand = otherCards.slice(ptr, ptr + p.hand.length);
      ptr += p.hand.length;
      return { ...p, hand: nextHand };
    }),
  };

  const a1 = chooseBriscolaMaestroAuctionAction(auctionState, openerId, makeRng(777));
  const a2 = chooseBriscolaMaestroAuctionAction(mutatedAuction, openerId, makeRng(777));
  assert.deepEqual(a1, a2);

  const fA1 = extractBriscolaAuctionFeatures({
    hand: auctionState.players[auctionState.turnIndex].hand,
    suit: 'bastoni',
    callCard: makeCard('bastoni', 1),
    isSolo: false,
    targetScore: 4,
    myScore: 0,
    maxOppScore: 0,
    currentHighestBid: null,
    passedCount: 0,
    isOpener: true,
  });
  assert.equal(fA1.length, BRISCOLA_AUCTION_FEATURE_DIM);
  for (let i = 0; i < fA1.length; i++) assert.ok(Number.isFinite(fA1[i]));

  // Find a mid-hand PLAYING state where partner is still hidden
  let midState: BriscolaMatchState | null = null;
  for (let seed = 100; seed < 140; seed++) {
    const candidate = advanceToMidPlaying(seed, 2);
    if (candidate.phase === 'PLAYING' && !candidate.partnerRevealed) {
      midState = candidate;
      break;
    }
  }
  assert.ok(midState !== null, 'Expected a mid-hand state with hidden partner');
  const state = midState;

  const hiddenViewer = state.players.find(
    (p) => p.hand.length > 1 && !p.hand.some((c) => c.id === state.calledCard!.id)
  )!;
  assert.ok(hiddenViewer);

  const oppCards = state.players
    .filter((p) => p.id !== hiddenViewer.id)
    .flatMap((p) => p.hand)
    .reverse();
  let pCur = 0;
  const fakePartner = state.players.find(
    (p) => p.id !== state.callerId && p.id !== state.partnerId && p.id !== hiddenViewer.id
  )!;
  const mutatedPlay: BriscolaMatchState = {
    ...state,
    partnerId: fakePartner.id,
    isSoloCall: !state.isSoloCall,
    players: state.players.map((p) => {
      if (p.id === hiddenViewer.id) return p;
      const h = oppCards.slice(pCur, pCur + p.hand.length);
      pCur += p.hand.length;
      return { ...p, hand: h };
    }),
  };

  const k1 = buildBriscolaPublicKnowledge(state, hiddenViewer.id, 1.0);
  const k2 = buildBriscolaPublicKnowledge(mutatedPlay, hiddenViewer.id, 1.0);
  assert.deepEqual(k1.belief, k2.belief);

  const bp1 = buildBriscolaBayesianProfile(state, k1);
  const bp2 = buildBriscolaBayesianProfile(mutatedPlay, k2);
  assert.deepEqual(Array.from(bp1.trumpAffinity), Array.from(bp2.trumpAffinity));
  assert.deepEqual(Array.from(bp1.lowTrumpAffinity), Array.from(bp2.lowTrumpAffinity));
  assert.deepEqual(Array.from(bp1.caricoAffinity), Array.from(bp2.caricoAffinity));

  for (const card of hiddenViewer.hand) {
    const fq1 = extractBriscolaPlayQFeatures({
      state,
      knowledge: k1,
      card,
      heuristicScore: 2.5,
    });
    const fq2 = extractBriscolaPlayQFeatures({
      state: mutatedPlay,
      knowledge: k2,
      card,
      heuristicScore: 2.5,
    });
    assert.equal(fq1.length, BRISCOLA_PLAY_Q_FEATURE_DIM);
    assert.deepEqual(Array.from(fq1), Array.from(fq2));
    for (let i = 0; i < fq1.length; i++) assert.ok(Number.isFinite(fq1[i]));
  }

  const card1 = chooseBriscolaMaestroPlay(state, hiddenViewer.id, makeRng(999));
  const card2 = chooseBriscolaMaestroPlay(mutatedPlay, hiddenViewer.id, makeRng(999));
  assert.equal(card1.id, card2.id);

  const rev1 = shouldBriscolaMaestroRevealPartner(state, hiddenViewer.id, makeRng(999));
  const rev2 = shouldBriscolaMaestroRevealPartner(mutatedPlay, hiddenViewer.id, makeRng(999));
  assert.equal(rev1, rev2);
});

test('Briscola Maestro: runs cleanly with ResMLP auction & play Q-networks within latency budget', () => {
  const dummyNets = {
    auction: decodeQuantizedMlp(makeDummyResMlp(BRISCOLA_AUCTION_FEATURE_DIM, 96, 96, 48)),
    play: decodeQuantizedMlp(makeDummyResMlp(BRISCOLA_PLAY_Q_FEATURE_DIM, 128, 128, 64)),
  };

  const rng = makeRng(2026);
  let state = createBriscolaMatch(
    makePlayers(),
    { ...DEFAULT_BRISCOLA_RULES, targetScore: 3, botDifficulty: 'maestro', allowSelfCall: true, botPersonalities: true },
    rng
  );

  let clientPlayMoves = 0;
  let clientTotalPlayMs = 0;
  let workerPlayMoves = 0;
  let workerTotalPlayMs = 0;
  let guard = 0;

  const workerTune = {
    worldsEarly: 24,
    worldsMid: 28,
    worlds3Trick: 22,
    worlds2Trick: 40,
    ab3NodeLimit: 420,
    auctionRollouts: 24,
    callRollouts: 32,
    refineWorlds: 8,
    maxCandidatesEarly: 6,
    maxTimeMs: 10,
  };

  while (state.phase !== 'GAME_OVER' && guard < 1200) {
    guard++;
    if (state.phase === 'AUCTION') {
      const actor = state.players[state.turnIndex];
      const act = chooseBriscolaMaestroAuctionAction(state, actor.id, rng, dummyNets);
      state =
        act.type === 'bid'
          ? submitBriscolaBid(state, actor.id, act.amount)
          : passBriscolaAuction(state, actor.id);
    } else if (state.phase === 'CALL_CARD') {
      const actor = state.players[state.turnIndex];
      const cid = chooseBriscolaMaestroCalledCard(state, actor.id, rng, dummyNets);
      state = callBriscolaCard(state, actor.id, cid);
    } else if (state.phase === 'PLAYING') {
      for (const p of state.players) {
        if (shouldBriscolaBotRevealPartner(state, p.id, 'maestro', rng)) {
          state = revealBriscolaPartner(state, p.id);
          break;
        }
      }
      const actor = state.players[state.turnIndex];
      const useWorker = guard % 2 === 0;
      const t0 = performance.now();
      const card = chooseBriscolaMaestroPlay(
        state,
        actor.id,
        rng,
        dummyNets,
        useWorker ? workerTune : undefined
      );
      const dt = performance.now() - t0;
      if (useWorker) {
        workerTotalPlayMs += dt;
        workerPlayMoves += 1;
      } else {
        clientTotalPlayMs += dt;
        clientPlayMoves += 1;
      }
      state = playBriscolaCard(state, actor.id, card.id);
    } else if (state.phase === 'TRICK_COMPLETE') {
      state = advanceAfterBriscolaTrick(state);
    } else if (state.phase === 'ROUND_SUMMARY') {
      state = startNextBriscolaHand(state, rng);
    }
  }

  assert.equal(state.phase, 'GAME_OVER');
  assert.ok(state.winnerIds.length > 0);
  assert.ok(clientPlayMoves > 10 && workerPlayMoves > 10);
  const clientAvgMs = clientTotalPlayMs / clientPlayMoves;
  const workerAvgMs = workerTotalPlayMs / workerPlayMoves;
  assert.ok(workerAvgMs < 12, `Expected worker avg move latency < 12ms, got ${workerAvgMs.toFixed(2)}ms`);
  assert.ok(clientAvgMs < 45, `Expected client avg move latency < 45ms, got ${clientAvgMs.toFixed(2)}ms`);
});

test('Briscola Maestro: applies non-clairvoyant Bayesian deduction from called trump card', () => {
  const players = makePlayers();
  const base = createBriscolaMatch(
    players,
    { ...DEFAULT_BRISCOLA_RULES, botDifficulty: 'maestro' },
    makeRng(4242)
  );
  const c = (suit: EngineSuit, rank: EngineRank): CardInstance => ({ id: `${suit}-${rank}`, suit, rank });
  const state: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 0,
    turnIndex: 1,
    leadPlayerIndex: 0,
    callerId: 'p0',
    partnerId: 'p2',
    auctionBid: 75,
    briscolaSuit: 'denari',
    calledCard: c('denari', 10), // Re di Denari (non-sneaky high trump call)
    isSoloCall: false,
    partnerRevealed: false,
    tableTrick: [{ playerId: 'p0', card: c('coppe', 4) }],
    playedInRound: [c('coppe', 4)],
    trickHistory: [],
    players: base.players.map((p, i) =>
      i === 1
        ? {
            ...p,
            hand: [
              c('bastoni', 2),
              c('bastoni', 4),
              c('bastoni', 5),
              c('spade', 2),
              c('spade', 4),
              c('coppe', 5),
              c('denari', 4),
              c('denari', 5),
            ],
          }
        : { ...p, hand: p.hand.slice(0, i === 0 ? 7 : 8) }
    ),
  };

  const k = buildBriscolaPublicKnowledge(state, 'p1', 1.0);
  const bp = buildBriscolaBayesianProfile(state, k);
  assert.ok(bp.calledCardPower >= 3, 'Expected called Re di Denari power >= 3');
  assert.ok(
    bp.higherThanCalledAffinity[0] > 1.3,
    `Expected caller affinity > 1.3, got ${bp.higherThanCalledAffinity[0]}`
  );
  assert.ok(
    bp.higherThanCalledAffinity[2] < 1.0,
    `Expected non-caller defender affinity < 1.0, got ${bp.higherThanCalledAffinity[2]}`
  );

  // Also ensure 2-call (sneaky) does NOT trigger higherThanCalledAffinity
  const sneakyState: BriscolaMatchState = { ...state, calledCard: c('denari', 2) };
  const kSneaky = buildBriscolaPublicKnowledge(sneakyState, 'p1', 1.0);
  const bpSneaky = buildBriscolaBayesianProfile(sneakyState, kSneaky);
  assert.equal(bpSneaky.calledCardPower, -1);
  assert.equal(bpSneaky.higherThanCalledAffinity[0], 1.0);
});

test('Briscola Maestro: avoids gifting carichi early onto caller lead or blindly leading carichi with lisci and trumps out', () => {
  const players = makePlayers();
  const base = createBriscolaMatch(
    players,
    { ...DEFAULT_BRISCOLA_RULES, botDifficulty: 'maestro' },
    makeRng(31415)
  );
  const c = (suit: EngineSuit, rank: EngineRank): CardInstance => ({ id: `${suit}-${rank}`, suit, rank });

  // Case 1: Defender facing caller's early off-suit lead (coppe-4) with Asso di spade & lisci
  const defState: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 0,
    turnIndex: 1,
    leadPlayerIndex: 0,
    callerId: 'p0',
    partnerId: 'p2',
    auctionBid: 82,
    briscolaSuit: 'denari',
    calledCard: c('denari', 1),
    isSoloCall: false,
    partnerRevealed: false,
    tableTrick: [{ playerId: 'p0', card: c('coppe', 4) }],
    playedInRound: [c('coppe', 4)],
    trickHistory: [],
    players: base.players.map((p, i) =>
      i === 1
        ? {
            ...p,
            hand: [
              c('spade', 1),
              c('spade', 3),
              c('bastoni', 5),
              c('bastoni', 7),
              c('spade', 4),
              c('spade', 6),
              c('bastoni', 8),
              c('denari', 5),
            ],
          }
        : {
            ...p,
            hand: p.hand.slice(0, i === 0 ? 7 : 8),
          }
    ),
  };
  const defChoice = chooseBriscolaMaestroPlay(defState, 'p1', makeRng(77));
  assert.notEqual(defChoice.id, 'spade-1', 'Defender should not feed Asso di Spade onto caller lead');
  assert.notEqual(defChoice.id, 'spade-3', 'Defender should not feed 3 di Spade onto caller lead');

  // Case 2: Leading trick 0 with non-trump Asso di Denari and lisci while trumps are out
  const leadState: BriscolaMatchState = {
    ...defState,
    turnIndex: 0,
    leadPlayerIndex: 0,
    briscolaSuit: 'spade',
    calledCard: c('spade', 7),
    tableTrick: [],
    playedInRound: [],
    players: base.players.map((p, i) =>
      i === 0
        ? {
            ...p,
            hand: [
              c('coppe', 4),
              c('denari', 1),
              c('spade', 3),
              c('spade', 1),
              c('bastoni', 7),
              c('spade', 5),
              c('coppe', 1),
              c('spade', 6),
            ],
          }
        : { ...p, hand: p.hand.slice(0, 8) }
    ),
  };
  const leadChoice = chooseBriscolaMaestroPlay(leadState, 'p0', makeRng(88));
  assert.notEqual(leadChoice.id, 'denari-1', 'Should not blindly lead Asso di Denari at trick 0');
  assert.notEqual(leadChoice.id, 'coppe-1', 'Should not blindly lead Asso di Coppe at trick 0');
});
