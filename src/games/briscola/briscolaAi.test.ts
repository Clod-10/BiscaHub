import test from 'node:test';
import assert from 'node:assert/strict';
import type { BotDifficulty, CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterBriscolaTrick,
  callBriscolaCard,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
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
  getBriscolaPersonalityTraits,
  getBriscolaTimeoutDifficultyForElo,
  inferBriscolaPartnerProbabilities,
  shouldBriscolaBotRevealPartner,
} from './briscolaAi';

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

function makePlayers(names?: string[]) {
  return Array.from({ length: 5 }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: names?.[idx] ?? `Bot${idx + 1}`,
    isBot: true,
  }));
}

test('getBriscolaTimeoutDifficultyForElo picks closest tier (1000/1500/2000/2400) and defaults anonymous to principiante', () => {
  assert.equal(getBriscolaTimeoutDifficultyForElo(null), 'principiante');
  assert.equal(getBriscolaTimeoutDifficultyForElo(undefined), 'principiante');
  assert.equal(getBriscolaTimeoutDifficultyForElo(Number.NaN), 'principiante');
  assert.equal(getBriscolaTimeoutDifficultyForElo(950), 'principiante');
  assert.equal(getBriscolaTimeoutDifficultyForElo(1249), 'principiante');
  assert.equal(getBriscolaTimeoutDifficultyForElo(1260), 'intermedio');
  assert.equal(getBriscolaTimeoutDifficultyForElo(1740), 'intermedio');
  assert.equal(getBriscolaTimeoutDifficultyForElo(1760), 'difficile');
  assert.equal(getBriscolaTimeoutDifficultyForElo(2199), 'difficile');
  assert.equal(getBriscolaTimeoutDifficultyForElo(2210), 'maestro');
  assert.equal(getBriscolaTimeoutDifficultyForElo(2600), 'maestro');
});

test('Bayesian partner inference identifies partner from carico feeding and defender from cutting caller without reading hidden hands', () => {
  const base = createBriscolaMatch(makePlayers(), { allowSelfCall: false }, makeSeededRng(10));
  // Trick 0 completed: p1 (caller) led bastoni-1 (trump Ace), p5 threw coppe-1 (11pt carico -> huge partner signal!),
  // p4, p3, p2 threw lisci.
  // Trick 1 completed: p1 led coppe-3, p5 played coppe-2 (ducked), p4 cut with bastoni-7 (strong defender signal!),
  // p3 threw spade-2, p2 threw denari-2.
  const state: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 2,
    callerId: 'p1',
    partnerId: 'p5', // secret!
    isSoloCall: false,
    partnerRevealed: false,
    auctionBid: 72,
    calledCard: c('bastoni', 3),
    briscolaSuit: 'bastoni',
    playedInRound: [
      c('bastoni', 1), c('coppe', 1), c('coppe', 4), c('spade', 4), c('denari', 4),
      c('coppe', 3), c('coppe', 2), c('bastoni', 7), c('spade', 2), c('denari', 2),
    ],
    trickHistory: [
      [
        { playerId: 'p1', card: c('bastoni', 1) },
        { playerId: 'p5', card: c('coppe', 1) },
        { playerId: 'p4', card: c('coppe', 4) },
        { playerId: 'p3', card: c('spade', 4) },
        { playerId: 'p2', card: c('denari', 4) },
      ],
      [
        { playerId: 'p1', card: c('coppe', 3) },
        { playerId: 'p5', card: c('coppe', 2) },
        { playerId: 'p4', card: c('bastoni', 7) },
        { playerId: 'p3', card: c('spade', 2) },
        { playerId: 'p2', card: c('denari', 2) },
      ],
    ],
    tableTrick: [],
    players: [
      { ...base.players[0], hand: [c('bastoni', 10), c('spade', 1), c('denari', 3), c('coppe', 7), c('spade', 5), c('denari', 5)] },
      { ...base.players[1], hand: [c('coppe', 5), c('coppe', 6), c('spade', 6), c('spade', 7), c('denari', 6), c('denari', 7)] },
      { ...base.players[2], hand: [c('coppe', 8), c('coppe', 9), c('spade', 8), c('spade', 9), c('denari', 8), c('denari', 9)] },
      { ...base.players[3], hand: [c('coppe', 10), c('spade', 10), c('denari', 10), c('denari', 1), c('spade', 10), c('bastoni', 4)] },
      { ...base.players[4], hand: [c('bastoni', 3), c('bastoni', 9), c('bastoni', 8), c('bastoni', 6), c('bastoni', 5), c('bastoni', 2)] },
    ],
  };

  // Caller (p1) infers p5 is by far the most likely partner and p4 is least likely!
  const callerBelief = inferBriscolaPartnerProbabilities(state, 'p1');
  assert.equal(callerBelief.selfRole, 'caller');
  assert.ok(callerBelief.partnerProbByPlayerId.p5 > 0.55, `Expected p5 prob > 0.55, got ${callerBelief.partnerProbByPlayerId.p5}`);
  assert.ok(callerBelief.partnerProbByPlayerId.p4 < 0.15, `Expected p4 prob < 0.15, got ${callerBelief.partnerProbByPlayerId.p4}`);

  // Defender (p2) also infers p5 is the likely partner and p4 is a trusted defender!
  const defBelief = inferBriscolaPartnerProbabilities(state, 'p2');
  assert.equal(defBelief.selfRole, 'defender');
  assert.ok(defBelief.partnerProbByPlayerId.p5 > defBelief.partnerProbByPlayerId.p4 * 3);
  assert.ok(defBelief.teammateProbByPlayerId.p4 > 0.85);
  assert.ok(defBelief.teammateProbByPlayerId.p5 < 0.45);
  assert.equal(defBelief.teammateProbByPlayerId.p1, 0);

  // Secret partner (p5) knows 100% from own hand that p1 is teammate
  const partnerBelief = inferBriscolaPartnerProbabilities(state, 'p5');
  assert.equal(partnerBelief.selfRole, 'partner');
  assert.equal(partnerBelief.teammateProbByPlayerId.p1, 1);
  assert.equal(partnerBelief.teammateProbByPlayerId.p2, 0);
});

test('Briscola AI is strictly 100% non-clairvoyant across auction, call, reveal, and play on all difficulties', () => {
  const base = createBriscolaMatch(makePlayers(), { allowSelfCall: false }, makeSeededRng(77));
  // 1) AUCTION non-clairvoyance: mutating all OTHER players' hands changes nothing for actor
  const auctionActorId = base.players[base.turnIndex].id;
  const scrambledAuction: BriscolaMatchState = {
    ...base,
    players: base.players.map((p) =>
      p.id === auctionActorId ? p : { ...p, hand: [...p.hand].reverse() }
    ),
  };
  for (const diff of ['principiante', 'intermedio', 'difficile', 'maestro'] as BotDifficulty[]) {
    const a1 = chooseBriscolaBotAuctionAction(base, auctionActorId, diff, makeSeededRng(1234));
    const a2 = chooseBriscolaBotAuctionAction(scrambledAuction, auctionActorId, diff, makeSeededRng(1234));
    assert.deepEqual(a1, a2, `Auction non-clairvoyance failed for ${diff}`);
  }

  // 2) CALL_CARD non-clairvoyance: mutating other hands does not alter chosen called card
  let st = base;
  while (st.phase === 'AUCTION') {
    const actor = st.players[st.turnIndex];
    const act = chooseBriscolaBotAuctionAction(st, actor.id, 'difficile', makeSeededRng(200 + st.auction.actions.length));
    st = act.type === 'bid' ? submitBriscolaBid(st, actor.id, act.amount) : passBriscolaAuction(st, actor.id);
  }
  const callerId = st.callerId!;
  const scrambledCall: BriscolaMatchState = {
    ...st,
    players: st.players.map((p) =>
      p.id === callerId ? p : { ...p, hand: [...p.hand].reverse() }
    ),
  };
  for (const diff of ['principiante', 'intermedio', 'difficile', 'maestro'] as BotDifficulty[]) {
    assert.equal(
      chooseBriscolaBotCalledCard(st, callerId, diff, makeSeededRng(555)),
      chooseBriscolaBotCalledCard(scrambledCall, callerId, diff, makeSeededRng(555)),
      `Call non-clairvoyance failed for ${diff}`
    );
  }

  // 3) PLAYING non-clairvoyance: swapping secret partnerId AND swapping all unseen cards among the other 4 players
  //    MUST yield the exact same belief and exact same chosen card with identical RNG!
  const calledId = chooseBriscolaBotCalledCard(st, callerId, 'difficile', makeSeededRng(555));
  const playing = callBriscolaCard(st, callerId, calledId);
  assert.equal(playing.partnerRevealed, false);

  // Pick a player who does NOT hold the called card (e.g. caller in 2v3)
  const viewerId = callerId;
  const otherPlayers = playing.players.filter((p) => p.id !== viewerId);
  const rotatedHands = otherPlayers.map((_, idx) => otherPlayers[(idx + 1) % otherPlayers.length].hand);
  const alternatePartnerId = otherPlayers.find((p) => p.id !== playing.partnerId)!.id;

  const altPlaying: BriscolaMatchState = {
    ...playing,
    partnerId: alternatePartnerId,
    isSoloCall: false,
    players: playing.players.map((p) => {
      if (p.id === viewerId) return p;
      const pos = otherPlayers.findIndex((o) => o.id === p.id);
      return { ...p, hand: [...rotatedHands[pos]] };
    }),
  };

  assert.deepEqual(
    buildBriscolaPublicKnowledge(playing, viewerId).belief,
    buildBriscolaPublicKnowledge(altPlaying, viewerId).belief
  );

  for (const diff of ['principiante', 'intermedio', 'difficile', 'maestro'] as BotDifficulty[]) {
    const move1 = chooseBriscolaBotPlay(playing, viewerId, diff, makeSeededRng(999));
    const move2 = chooseBriscolaBotPlay(altPlaying, viewerId, diff, makeSeededRng(999));
    assert.equal(move1.id, move2.id, `Play non-clairvoyance failed for ${diff}`);
  }
});

test('difficile bot feeds carichi to revealed teammate, cuts rich enemy tricks cheaply, and sheds lisci on lost tricks', () => {
  const base = createBriscolaMatch(makePlayers(), DEFAULT_BRISCOLA_RULES, makeSeededRng(55));

  // 1) Last to play, revealed partner (p2) already winning with bastoni-1 (Ace of trump):
  //    caller (p1) holds [coppe-1 (11pt), coppe-4 (0pt), bastoni-4] -> MUST feed coppe-1!
  const feedState: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 3,
    callerId: 'p1',
    partnerId: 'p2',
    isSoloCall: false,
    partnerRevealed: true,
    auctionBid: 70,
    calledCard: c('bastoni', 1),
    briscolaSuit: 'bastoni',
    leadPlayerIndex: 1,
    turnIndex: 0,
    tableTrick: [
      { playerId: 'p2', card: c('bastoni', 1) },
      { playerId: 'p5', card: c('spade', 4) },
      { playerId: 'p4', card: c('denari', 2) },
      { playerId: 'p3', card: c('coppe', 2) },
    ],
    playedInRound: [c('bastoni', 1), c('spade', 4), c('denari', 2), c('coppe', 2)],
    players: [
      { ...base.players[0], hand: [c('coppe', 1), c('coppe', 4), c('bastoni', 4), c('spade', 5), c('denari', 5)] },
      { ...base.players[1], hand: [c('spade', 6), c('denari', 6), c('coppe', 6), c('bastoni', 5)] },
      { ...base.players[2], hand: [c('spade', 7), c('denari', 7), c('coppe', 7), c('bastoni', 6)] },
      { ...base.players[3], hand: [c('spade', 8), c('denari', 8), c('coppe', 8), c('bastoni', 7)] },
      { ...base.players[4], hand: [c('spade', 9), c('denari', 9), c('coppe', 9), c('bastoni', 8)] },
    ],
  };
  const feedPick = chooseBriscolaBotPlay(feedState, 'p1', 'difficile', makeSeededRng(70));
  assert.equal(feedPick.id, 'coppe-1');

  // 2) Last to play, defender (p3) winning a 21-pt trick (coppe-1 + coppe-3) without trump:
  //    caller (p1) holds [bastoni-2, bastoni-3, denari-4, spade-5] -> MUST cut with cheapest trump bastoni-2!
  const cutState: BriscolaMatchState = {
    ...feedState,
    tableTrick: [
      { playerId: 'p3', card: c('coppe', 1) },
      { playerId: 'p2', card: c('coppe', 4) },
      { playerId: 'p5', card: c('coppe', 3) },
      { playerId: 'p4', card: c('spade', 2) },
    ],
    playedInRound: [c('coppe', 1), c('coppe', 4), c('coppe', 3), c('spade', 2)],
    players: feedState.players.map((p, idx) =>
      idx === 0
        ? { ...p, hand: [c('bastoni', 2), c('bastoni', 3), c('denari', 4), c('spade', 5)] }
        : p
    ),
  };
  const cutPick = chooseBriscolaBotPlay(cutState, 'p1', 'difficile', makeSeededRng(71));
  assert.equal(cutPick.id, 'bastoni-2');

  // 3) Last to play, enemy defender (p3) winning with bastoni-1 (while calledCard was bastoni-10):
  //    caller holds [denari-1 (11pt), spade-3 (10pt), coppe-2 (0pt)] -> MUST shed coppe-2!
  const duckState: BriscolaMatchState = {
    ...feedState,
    calledCard: c('bastoni', 10),
    tableTrick: [
      { playerId: 'p3', card: c('bastoni', 1) },
      { playerId: 'p2', card: c('spade', 2) },
      { playerId: 'p5', card: c('coppe', 4) },
      { playerId: 'p4', card: c('denari', 2) },
    ],
    playedInRound: [c('bastoni', 10), c('bastoni', 1), c('spade', 2), c('coppe', 4), c('denari', 2)],
    players: feedState.players.map((p, idx) =>
      idx === 0
        ? { ...p, handPoints: 38, hand: [c('denari', 1), c('spade', 3), c('coppe', 2), c('bastoni', 4)] }
        : idx === 1
          ? { ...p, handPoints: 18 }
          : p
    ),
  };
  const duckPick = chooseBriscolaBotPlay(duckState, 'p1', 'difficile', makeSeededRng(72));
  assert.equal(duckPick.id, 'coppe-2');
});

test('tactical Rivelati triggers when partner is winning before caller acts, and solo caller stays hidden until clinched', () => {
  const base = createBriscolaMatch(makePlayers(), { allowSelfCall: true }, makeSeededRng(88));
  // Partner (p2) currently winning Trick 3 with bastoni-9 on a 10pt trick, and caller (p1) hasn't played yet -> reveal!
  const partnerRevealState: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 3,
    callerId: 'p1',
    partnerId: 'p2',
    isSoloCall: false,
    partnerRevealed: false,
    auctionBid: 70,
    calledCard: c('bastoni', 3),
    briscolaSuit: 'bastoni',
    tableTrick: [
      { playerId: 'p4', card: c('coppe', 3) },
      { playerId: 'p3', card: c('coppe', 2) },
      { playerId: 'p2', card: c('bastoni', 9) },
    ],
    players: base.players.map((p, idx) =>
      idx === 1 ? { ...p, hand: [c('bastoni', 3), c('denari', 4), c('spade', 5), c('coppe', 5)] } : p
    ),
  };
  assert.equal(shouldBriscolaBotRevealPartner(partnerRevealState, 'p2', 'difficile', () => 0.1), true);
  assert.equal(shouldBriscolaBotRevealPartner(partnerRevealState, 'p3', 'difficile', () => 0.1), false);

  // Solo caller stays hidden early when far from bid, reveals once bid is clinched!
  const soloEarly: BriscolaMatchState = {
    ...partnerRevealState,
    partnerId: null,
    isSoloCall: true,
    players: base.players.map((p, idx) =>
      idx === 0 ? { ...p, handPoints: 25, hand: [c('bastoni', 3), c('bastoni', 1), c('denari', 4), c('spade', 5)] } : p
    ),
  };
  assert.equal(shouldBriscolaBotRevealPartner(soloEarly, 'p1', 'difficile', () => 0.1), false);

  const soloClinched: BriscolaMatchState = {
    ...soloEarly,
    players: soloEarly.players.map((p, idx) => (idx === 0 ? { ...p, handPoints: 74 } : p)),
  };
  assert.equal(shouldBriscolaBotRevealPartner(soloClinched, 'p1', 'difficile', () => 0.1), true);
});

test('all 6 crew personalities produce distinct Briscola traits when enabled and neutral traits when disabled', () => {
  assert.equal(getBriscolaPersonalityTraits('Davy Jones', false).personalityId, 'neutral');
  assert.equal(getBriscolaPersonalityTraits('Jack Sparrow', true).personalityId, 'imprevedibile');
  assert.equal(getBriscolaPersonalityTraits('Davy Jones', true).personalityId, 'aggressivo');
  assert.equal(getBriscolaPersonalityTraits('Barbossa', true).personalityId, 'spietato');
  assert.equal(getBriscolaPersonalityTraits('Will Turner', true).personalityId, 'impulsivo');
  assert.equal(getBriscolaPersonalityTraits('Pintel', true).personalityId, 'guardingo');
  assert.equal(getBriscolaPersonalityTraits('Cotton', true).personalityId, 'opportunista');

  // Davy Jones bids higher than Pintel on the exact same strong hand
  assert.ok(
    getBriscolaPersonalityTraits('Davy Jones', true).auctionBidBias >
      getBriscolaPersonalityTraits('Pintel', true).auctionBidBias
  );
  // Cotton has highest scoreboard sensitivity
  assert.ok(
    getBriscolaPersonalityTraits('Cotton', true).scoreboardAdaptWeight >
      getBriscolaPersonalityTraits('Will Turner', true).scoreboardAdaptWeight
  );
});

test('empirical 5-player strength & latency: difficile outperforms principiante cleanly and stays well within Worker CPU budget', () => {
  // Run 30 hands with 1 difficile bot vs 4 principiante bots (rotating seats) and measure score & decision latency
  const rng = makeSeededRng(2026);
  let strongTotalDelta = 0;
  let weakAvgTotalDelta = 0;
  const latenciesMs: number[] = [];

  for (let h = 0; h < 30; h++) {
    const strongIdx = h % 5;
    let st = createBriscolaMatch(
      makePlayers(['Jack Sparrow', 'Davy Jones', 'Barbossa', 'Will Turner', 'Cotton']),
      { targetScore: 6, allowSelfCall: false, botPersonalities: true },
      rng
    );
    const strongId = st.players[strongIdx].id;

    let guard = 0;
    while (st.phase !== 'ROUND_SUMMARY' && st.phase !== 'GAME_OVER' && guard < 120) {
      guard++;
      if (st.phase === 'AUCTION') {
        const actor = st.players[st.turnIndex];
        const diff: BotDifficulty = actor.id === strongId ? 'difficile' : 'principiante';
        const act = chooseBriscolaBotAuctionAction(st, actor.id, diff, rng);
        st = act.type === 'bid' ? submitBriscolaBid(st, actor.id, act.amount) : passBriscolaAuction(st, actor.id);
      } else if (st.phase === 'CALL_CARD') {
        const callerId = st.callerId!;
        const diff: BotDifficulty = callerId === strongId ? 'difficile' : 'principiante';
        const cid = chooseBriscolaBotCalledCard(st, callerId, diff, rng);
        st = callBriscolaCard(st, callerId, cid);
      } else if (st.phase === 'PLAYING') {
        if (!st.partnerRevealed) {
          const revId = st.isSoloCall ? st.callerId : st.partnerId;
          if (revId) {
            const diff: BotDifficulty = revId === strongId ? 'difficile' : 'principiante';
            if (shouldBriscolaBotRevealPartner(st, revId, diff, rng)) {
              st = revealBriscolaPartner(st, revId);
            }
          }
        }
        const actor = st.players[st.turnIndex];
        const diff: BotDifficulty = actor.id === strongId ? 'difficile' : 'principiante';
        const t0 = performance.now();
        const card = chooseBriscolaBotPlay(st, actor.id, diff, rng);
        if (diff === 'difficile') {
          latenciesMs.push(performance.now() - t0);
        }
        st = playBriscolaCard(st, actor.id, card.id);
      } else if (st.phase === 'TRICK_COMPLETE') {
        st = advanceAfterBriscolaTrick(st);
      }
    }

    assert.equal(st.history.length, 1);
    const strongScore = st.players[strongIdx].score;
    const weakAvg =
      st.players.filter((_, i) => i !== strongIdx).reduce((a, p) => a + p.score, 0) / 4;
    strongTotalDelta += strongScore;
    weakAvgTotalDelta += weakAvg;

    // Also test transitioning to a second hand works seamlessly
    if (h === 0 && st.phase === 'ROUND_SUMMARY') {
      const next = startNextBriscolaHand(st, rng);
      assert.equal(next.phase, 'AUCTION');
      assert.equal(next.roundIndex, 1);
    }
  }

  latenciesMs.sort((a, b) => a - b);
  const avgMs = latenciesMs.reduce((a, v) => a + v, 0) / Math.max(1, latenciesMs.length);
  const p95Ms = latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))] ?? 0;

  assert.ok(
    strongTotalDelta > weakAvgTotalDelta,
    `Expected difficile (${strongTotalDelta}) > principiante avg (${weakAvgTotalDelta.toFixed(1)})`
  );
  assert.ok(avgMs < 8, `Expected difficile avg latency < 8ms, got ${avgMs.toFixed(2)}ms (p95=${p95Ms.toFixed(2)}ms)`);
});

test('principiante and intermedio defenders never gift carichi to a winning caller when holding non-carichi, while partner can still feed', () => {
  const base = createBriscolaMatch(makePlayers(), { allowSelfCall: false }, makeSeededRng(303));
  const callerTrumpTrick: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 2,
    callerId: 'p1',
    partnerId: 'p5',
    isSoloCall: false,
    partnerRevealed: false,
    auctionBid: 70,
    calledCard: c('bastoni', 3),
    briscolaSuit: 'bastoni',
    tableTrick: [
      { playerId: 'p1', card: c('bastoni', 1) },
      { playerId: 'p2', card: c('coppe', 4) },
    ],
    playedInRound: [c('bastoni', 1), c('coppe', 4)],
    players: [
      { ...base.players[0], hand: [c('bastoni', 10), c('coppe', 2), c('spade', 2), c('denari', 2), c('spade', 5), c('denari', 5)] },
      { ...base.players[1], hand: [c('coppe', 6), c('coppe', 7), c('spade', 6), c('spade', 7), c('denari', 6), c('denari', 7)] },
      { ...base.players[2], hand: [c('coppe', 1), c('spade', 3), c('denari', 4), c('coppe', 5), c('spade', 4), c('denari', 7)] },
      { ...base.players[3], hand: [c('coppe', 8), c('coppe', 9), c('spade', 8), c('spade', 9), c('denari', 8), c('denari', 9)] },
      { ...base.players[4], hand: [c('bastoni', 3), c('coppe', 1), c('denari', 5), c('spade', 5), c('coppe', 9), c('denari', 9)] },
    ],
  };

  const callerNonTrumpTrick: BriscolaMatchState = {
    ...callerTrumpTrick,
    tableTrick: [
      { playerId: 'p1', card: c('spade', 1) },
      { playerId: 'p2', card: c('spade', 4) },
    ],
    playedInRound: [c('spade', 1), c('spade', 4)],
  };

  for (const diff of ['principiante', 'intermedio'] as BotDifficulty[]) {
    for (let i = 0; i < 200; i++) {
      const rng1 = makeSeededRng(1000 + i * 17);
      const pick1 = chooseBriscolaBotPlay(callerTrumpTrick, 'p3', diff, rng1);
      assert.ok(
        pick1.id !== 'coppe-1' && pick1.id !== 'spade-3',
        `${diff} defender gifted carico ${pick1.id} onto caller trump trick on trial ${i}`
      );

      const rng2 = makeSeededRng(5000 + i * 19);
      const pick2 = chooseBriscolaBotPlay(callerNonTrumpTrick, 'p3', diff, rng2);
      assert.ok(
        pick2.id !== 'coppe-1' && pick2.id !== 'spade-3',
        `${diff} defender gifted carico ${pick2.id} onto caller non-trump trick on trial ${i}`
      );
    }
  }

  // Secret partner (p5) holding bastoni-3 (called card) and coppe-1 CAN still feed coppe-1 when caller leads bastoni-1
  let partnerFed = false;
  for (let i = 0; i < 60; i++) {
    const pick = chooseBriscolaBotPlay(callerTrumpTrick, 'p5', 'principiante', makeSeededRng(9000 + i * 7));
    if (pick.id === 'coppe-1') {
      partnerFed = true;
      break;
    }
  }
  assert.equal(partnerFed, true, 'Secret partner should still be allowed to feed a carico onto caller trump Ace');
});

test('principiante and intermedio never overcut own safe ally, always capture 15+pt pots on last seat, and intermedio feeds ally', () => {
  const base = createBriscolaMatch(makePlayers(), { allowSelfCall: false }, makeSeededRng(404));

  // Last seat, revealed partner p2 already winning with bastoni-9 (trump): p1 holds bastoni-1, coppe-1, coppe-4
  const allyWinningLast: BriscolaMatchState = {
    ...base,
    phase: 'PLAYING',
    trickIndex: 3,
    callerId: 'p1',
    partnerId: 'p2',
    isSoloCall: false,
    partnerRevealed: true,
    auctionBid: 70,
    calledCard: c('bastoni', 9),
    briscolaSuit: 'bastoni',
    tableTrick: [
      { playerId: 'p2', card: c('bastoni', 9) },
      { playerId: 'p3', card: c('coppe', 2) },
      { playerId: 'p4', card: c('spade', 4) },
      { playerId: 'p5', card: c('denari', 2) },
    ],
    playedInRound: [c('bastoni', 9), c('coppe', 2), c('spade', 4), c('denari', 2)],
    players: base.players.map((p, i) =>
      i === 0 ? { ...p, hand: [c('bastoni', 1), c('coppe', 1), c('coppe', 4), c('spade', 5)] } : p
    ),
  };

  for (const diff of ['principiante', 'intermedio'] as BotDifficulty[]) {
    for (let i = 0; i < 40; i++) {
      const pick = chooseBriscolaBotPlay(allyWinningLast, 'p1', diff, makeSeededRng(6000 + i));
      assert.notEqual(pick.id, 'bastoni-1', `${diff} must never overcut safe ally with trump`);
      if (diff === 'intermedio') {
        assert.equal(pick.id, 'coppe-1', 'intermedio must feed non-trump carico to safe winning ally on last seat');
      }
    }
  }

  // Last seat, enemy p3 winning a 21pt trick (coppe-1 + coppe-3): p1 holds bastoni-2, spade-4, denari-5
  const enemyBigPotLast: BriscolaMatchState = {
    ...allyWinningLast,
    tableTrick: [
      { playerId: 'p3', card: c('coppe', 1) },
      { playerId: 'p2', card: c('coppe', 4) },
      { playerId: 'p4', card: c('coppe', 3) },
      { playerId: 'p5', card: c('spade', 2) },
    ],
    playedInRound: [c('coppe', 1), c('coppe', 4), c('coppe', 3), c('spade', 2)],
    players: base.players.map((p, i) =>
      i === 0 ? { ...p, hand: [c('bastoni', 2), c('spade', 4), c('denari', 5)] } : p
    ),
  };
  for (const diff of ['principiante', 'intermedio'] as BotDifficulty[]) {
    for (let i = 0; i < 40; i++) {
      const pick = chooseBriscolaBotPlay(enemyBigPotLast, 'p1', diff, makeSeededRng(7000 + i));
      assert.equal(pick.id, 'bastoni-2', `${diff} must cut 21pt enemy pot on last seat`);
    }
  }
});

test('principiante never accidentally self-calls with allowSelfCall=true and maintains realistic winning auction bids', () => {
  const deals = 150;
  let bidSum = 0;

  for (let d = 0; d < deals; d++) {
    const rng = makeSeededRng(12000 + d * 131);
    let st = createBriscolaMatch(
      makePlayers(),
      { ...DEFAULT_BRISCOLA_RULES, allowSelfCall: true, botDifficulty: 'principiante' },
      rng
    );

    let guard = 0;
    while (st.phase === 'AUCTION' && guard < 40) {
      guard++;
      const actor = st.players[st.turnIndex];
      const act = chooseBriscolaBotAuctionAction(st, actor.id, 'principiante', rng);
      st =
        act.type === 'bid'
          ? submitBriscolaBid(st, actor.id, act.amount)
          : passBriscolaAuction(st, actor.id);
    }

    assert.equal(st.phase, 'CALL_CARD', `Expected CALL_CARD on deal ${d}`);
    assert.ok(st.callerId && st.auctionBid !== null);
    bidSum += st.auctionBid;

    const caller = st.players.find((p) => p.id === st.callerId)!;
    const calledId = chooseBriscolaBotCalledCard(st, caller.id, 'principiante', rng);
    assert.equal(
      caller.hand.some((card) => card.id === calledId),
      false,
      `Principiante accidentally self-called ${calledId} on deal ${d}`
    );
  }

  const avgBid = bidSum / deals;
  assert.ok(avgBid <= 84, `Expected realistic avg principiante bid <= 84, got ${avgBid.toFixed(2)}`);
});
