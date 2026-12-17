import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  advanceAfterTrick,
  createMatch,
  submitDeclaration,
  DEFAULT_BISCA_RULES,
  playCard,
  type BiscaMatchState,
  type CardInstance,
} from '../src/games/bisca/biscaEngine';
import {
  CARD_ID_TO_DECK_IDX,
  buildSimBaseContext,
  buildUnseenWinProbTable,
  cardScore,
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
  estimateImplicitDeclarationsFast,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  inferTableTrickUpperBounds,
  isAceDenari,
  listCandidateActions,
  maxUnseenOpponentScore,
  pickNearestValidBid,
  pickPlayoutMoveAvanzato,
  scoreMatchAwareOutcome,
  simulateRestOfRound,
  sortHandAscInPlace,
  type SimCandidate,
} from '../src/games/bisca/biscaAi';
import {
  MAESTRO_BID_FEATURE_DIM,
  MAESTRO_BISCA_TARGET_SCALE,
  MAESTRO_PLAY_Q_FEATURE_DIM,
  extractAllMaestroPlayQFeatureVectors,
  extractMaestroBidFeatures,
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNet,
} from '../src/games/bisca/biscaMaestroRlFeatures';
import {
  decodeQuantizedMlp,
  encodeQuantizedTensor,
  forwardLeakyMlpScalar,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';

const HIDDEN1 = 128;
const HIDDEN2 = 64;
const OUTPUT_DIM = 1;
const LEAKY_ALPHA = 0.05;

const SCRATCH_DIR =
  'C:\\Users\\claud\\.gemini\\antigravity\\brain\\b56b1555-0154-40ef-b4bd-c002359ed27c\\scratch';
const WEIGHTS_OUT_PATH = path.resolve('src/games/bisca/biscaMaestroRlWeights.ts');

interface FloatMlp {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  outputDim: number;
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
}

function toDecodedMlp(m: FloatMlp): DecodedMlp {
  return {
    ...m,
    h1: new Float32Array(m.hidden1),
    h2: new Float32Array(m.hidden2),
  };
}

function loadFloatMlp(filePath: string | undefined): DecodedMlp | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    inputDim: number;
    hidden1: number;
    hidden2: number;
    outputDim: number;
    w1: number[];
    b1: number[];
    w2: number[];
    b2: number[];
    w3: number[];
    b3: number[];
  };
  return toDecodedMlp({
    inputDim: raw.inputDim,
    hidden1: raw.hidden1,
    hidden2: raw.hidden2,
    outputDim: raw.outputDim,
    w1: Float32Array.from(raw.w1),
    b1: Float32Array.from(raw.b1),
    w2: Float32Array.from(raw.w2),
    b2: Float32Array.from(raw.b2),
    w3: Float32Array.from(raw.w3),
    b3: Float32Array.from(raw.b3),
  });
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRandomBiscaRoundState(rng: () => number): BiscaMatchState {
  const rP = rng();
  const playerCount =
    rP < 0.55 ? 4 : rP < 0.70 ? 3 : rP < 0.82 ? 5 : rP < 0.92 ? 6 : rP < 0.96 ? 2 : rP < 0.98 ? 7 : 8;

  const maxCards = Math.min(8, Math.floor(40 / playerCount));
  const rC = rng();
  let cardsCount =
    rC < 0.20 ? 2 : rC < 0.44 ? 3 : rC < 0.66 ? 4 : rC < 0.86 ? 5 : rC < 0.93 ? 6 : rC < 0.97 ? 7 : 8;
  cardsCount = Math.max(2, Math.min(maxCards, cardsCount));

  const rLives = rng();
  const initialLives = rLives < 0.55 ? 3 : rLives < 0.80 ? 5 : 2;
  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Bot${idx + 1}`,
    isBot: true,
  }));

  const state = createMatch(
    players,
    {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'difficile',
      initialCards: Math.max(cardsCount, 3),
      initialLives,
      bonusLifeOnBlindWin: rng() < 0.25,
      botPersonalities: false,
    },
    rng,
    { randomizeDealer: true }
  );

  // Override roundSequence so current round has exact target `cardsCount`
  const seq: number[] = [];
  for (let c = Math.max(cardsCount, 3); c >= 1; c--) seq.push(c);
  const roundIdx = Math.max(0, seq.indexOf(cardsCount));
  const ivanUsed = initialLives <= 1 || rng() < 0.30;

  // Give realistic survival distribution across players (some at 1 life, some at 2..initialLives)
  const adjustedPlayers = state.players.map((pl) => {
    const rL = rng();
    const lives = rL < 0.22 ? 1 : rL < 0.50 ? Math.min(2, initialLives) : Math.max(1, Math.ceil(rng() * initialLives));
    return { ...pl, lives };
  });

  // Re-deal cards cleanly for `cardsCount`
  const fullState: BiscaMatchState = {
    ...state,
    roundSequence: seq,
    roundIndex: roundIdx,
    leggeIvanUsed: ivanUsed,
    players: adjustedPlayers,
  };

  // Deal `cardsCount` cards cleanly using shuffled deck
  const suits = ['denari', 'coppe', 'spade', 'bastoni'] as const;
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
  const deck: CardInstance[] = [];
  for (const s of suits) {
    for (const r of ranks) {
      deck.push({ id: `${s}-${r}`, suit: s, rank: r });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  let ptr = 0;
  const dealtPlayers = fullState.players.map((pl) => {
    const h = deck.slice(ptr, ptr + cardsCount);
    ptr += cardsCount;
    sortHandAscInPlace(h);
    return { ...pl, hand: h, declaration: null, tricksWon: 0 };
  });

  return {
    ...fullState,
    players: dealtPlayers,
    phase: 'BIDDING',
    playedInRound: [],
    tableTrick: [],
  };
}

function chooseRolloutPlayMove(
  state: BiscaMatchState,
  pIdx: number,
  playNet: DecodedMlp | null,
  rng: () => number,
  eps: number
): SimCandidate {
  const bot = state.players[pIdx];
  const candidates = listCandidateActions(bot.hand);
  if (candidates.length <= 1) return candidates[0];
  if (rng() < eps) {
    return candidates[Math.floor(rng() * candidates.length)];
  }
  if (playNet) {
    const unseenSorted = getUnseenCards(state, bot.hand);
    const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
    const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
    const upperBounds = inferTableTrickUpperBounds(state, pIdx);
    const qVals = scoreMaestroPlayCandidatesWithQNet(
      playNet,
      state,
      pIdx,
      candidates,
      unseenSorted,
      winProbTable,
      upperBounds
    );
    let bestIdx = 0;
    for (let k = 1; k < qVals.length; k++) {
      if (qVals[k] > qVals[bestIdx]) bestIdx = k;
    }
    return candidates[bestIdx];
  }

  // Fast heuristic playout move
  const eliminated = state.players.map((p) => p.eliminated);
  const activeTotal = eliminated.filter((e) => !e).length;
  const seenMask = new Uint8Array(40);
  for (const c of state.playedInRound ?? []) {
    const idx = CARD_ID_TO_DECK_IDX.get(c.id);
    if (idx !== undefined) seenMask[idx] = 1;
  }
  const trickScores: { playerIdx: number; score: number }[] = [];
  for (const t of state.tableTrick) {
    const idx = CARD_ID_TO_DECK_IDX.get(t.card.id);
    if (idx !== undefined) seenMask[idx] = 1;
    trickScores.push({
      playerIdx: state.players.findIndex((p) => p.id === t.playerId),
      score: cardScore(t.card, t.aceChoice ?? 'max'),
    });
  }
  const remOpps = activeTotal - trickScores.length - 1;
  let behindNeeds = false;
  let cursor = pIdx;
  for (let step = 0; step < remOpps; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (state.players[cursor].tricksWon < (state.players[cursor].declaration ?? 0)) {
      behindNeeds = true;
    }
  }
  let totalRemNeed = 0;
  let anyOppNeeds = false;
  for (let i = 0; i < state.players.length; i++) {
    if (!eliminated[i]) {
      const need = Math.max(0, (state.players[i].declaration ?? 0) - state.players[i].tricksWon);
      totalRemNeed += need;
      if (i !== pIdx && need > 0) anyOppNeeds = true;
    }
  }
  const maxUnseen = maxUnseenOpponentScore(seenMask, bot.hand);
  return pickPlayoutMoveAvanzato(
    bot.hand,
    bot.declaration ?? 0,
    bot.tricksWon,
    trickScores,
    maxUnseen,
    behindNeeds,
    anyOppNeeds,
    remOpps,
    Math.max(1, activeTotal - 1),
    totalRemNeed
  );
}

function chooseBidPolicy(
  state: BiscaMatchState,
  pIdx: number,
  bidNet: DecodedMlp | null,
  vsAvanzatoOpp: boolean,
  rng: () => number,
  eps: number
): number {
  const bot = state.players[pIdx];
  const cardsCount = getCardsForCurrentRound(state);
  const forbidden = getForbiddenBid(state, pIdx);
  const disallowZeroForAce = bot.hand.some(isAceDenari) && forbidden !== 1;

  const legalBids: number[] = [];
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
    if (disallowZeroForAce && b === 0) continue;
    legalBids.push(b);
  }
  if (legalBids.length <= 1) return legalBids[0] ?? 0;

  if (vsAvanzatoOpp) {
    return chooseSmartBotDeclaration(state, bot.id, rng);
  }
  if (rng() < eps) {
    return legalBids[Math.floor(rng() * legalBids.length)];
  }
  if (bidNet) {
    const eliminated = state.players.map((p) => p.eliminated);
    const actualLeadIdx = eliminated[state.leadPlayerIndex]
      ? getNextAliveIdx(eliminated, state.dealerIndex)
      : state.leadPlayerIndex;
    const seatOffsetFromLeader = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
    const activeCount = eliminated.filter((e) => !e).length;
    const unseen = getUnseenCards(state, bot.hand);
    const winProbTable = buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));
    const scores = scoreMaestroBidsWithNet(
      bidNet,
      {
        state,
        botIdx: pIdx,
        cardsCount,
        seatOffsetFromLeader,
        isDealer: pIdx === state.dealerIndex,
        forbidden,
        unseenPool: unseen,
        winProbTable,
      },
      legalBids
    );
    let bestIdx = 0;
    for (let i = 1; i < scores.length; i++) {
      if (scores[i] > scores[bestIdx]) bestIdx = i;
    }
    return legalBids[bestIdx];
  }

  // Fast Gen 1 non-PIMC fallback via estimateImplicitDeclarationsFast (respecting forbidden & disallowZeroForAce)
  const hands = state.players.map((p) => p.hand);
  const unseen = getUnseenCards(state, bot.hand);
  const activeCount = state.players.filter((p) => !p.eliminated).length;
  const winProbTable = buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));
  const est = estimateImplicitDeclarationsFast(state, hands, unseen, winProbTable);
  const candidate = pickNearestValidBid(est[pIdx] ?? 0, cardsCount, forbidden);
  if (disallowZeroForAce && candidate === 0) {
    return legalBids.includes(1) ? 1 : legalBids[0];
  }
  return legalBids.includes(candidate) ? candidate : legalBids[0];
}

function evaluateCounterfactualBidOutcome(
  bidState: BiscaMatchState,
  botIdx: number,
  candidateBid: number,
  bidNet: DecodedMlp | null,
  playNet: DecodedMlp | null,
  rng: () => number
): number {
  let sim = submitDeclaration(bidState, bidState.players[botIdx].id, candidateBid);
  let guard = 16;
  while (guard-- > 0 && sim.phase === 'BIDDING') {
    const pIdx = sim.turnIndex;
    const b = chooseBidPolicy(sim, pIdx, bidNet, false, rng, 0);
    sim = submitDeclaration(sim, sim.players[pIdx].id, b);
  }

  const bot = sim.players[botIdx];
  const ivanUnavailable = sim.leggeIvanUsed || sim.rules.initialLives <= 1;

  if (!playNet) {
    // Ultra-fast Gen 1 simulation via simulateRestOfRound
    const baseCtx = buildSimBaseContext(sim);
    const hands = sim.players.map((p) => [...p.hand]);
    const decls = sim.players.map((p) => p.declaration ?? 0);
    const leadIdx = sim.turnIndex;
    const leadCand = chooseRolloutPlayMove(sim, leadIdx, null, rng, 0);
    const outcome = simulateRestOfRound(sim, leadIdx, botIdx, hands, decls, leadCand, false, true, baseCtx);
    return scoreMatchAwareOutcome(
      outcome.botWon,
      candidateBid,
      bot.lives,
      ivanUnavailable,
      outcome.oppLossSum,
      outcome.oppEliminations,
      outcome.oppDroppedToOne,
      true
    );
  }

  let playGuard = 80;
  while (playGuard-- > 0 && sim.phase === 'PLAYING') {
    const pIdx = sim.turnIndex;
    const mv = chooseRolloutPlayMove(sim, pIdx, playNet, rng, 0);
    sim = playCard(sim, sim.players[pIdx].id, mv.card.id, mv.aceChoice);
    if (sim.phase === 'TRICK_COMPLETE') sim = advanceAfterTrick(sim);
  }

  // Note: advanceAfterTrick at final trick updates `lives` on ROUND_SUMMARY/GAME_OVER; read `tricksWon` before or from last round history!
  const lastHist = sim.history[sim.history.length - 1];
  let botWon = bot.tricksWon;
  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;

  if (lastHist) {
    for (const r of lastHist.results) {
      if (r.playerId === bot.id) {
        botWon = r.won;
      } else {
        const loss = Math.abs(r.declared - r.won);
        oppLossSum += loss;
        if (r.eliminatedNow) oppEliminations++;
        else if (r.livesAfter === 1 && r.livesDelta < 0) oppDroppedToOne++;
      }
    }
  }

  return scoreMatchAwareOutcome(
    botWon,
    candidateBid,
    bot.lives,
    ivanUnavailable,
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    true
  );
}

function evaluateCounterfactualPlayOutcome(
  playState: BiscaMatchState,
  botIdx: number,
  cand: SimCandidate,
  playNet: DecodedMlp | null,
  rng: () => number
): number {
  const bot = playState.players[botIdx];
  const ivanUnavailable = playState.leggeIvanUsed || playState.rules.initialLives <= 1;

  if (!playNet) {
    const baseCtx = buildSimBaseContext(playState);
    const hands = playState.players.map((p) => [...p.hand]);
    const decls = playState.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0));
    const outcome = simulateRestOfRound(playState, botIdx, botIdx, hands, decls, cand, false, true, baseCtx);
    return scoreMatchAwareOutcome(
      outcome.botWon,
      outcome.botDecl,
      bot.lives,
      ivanUnavailable,
      outcome.oppLossSum,
      outcome.oppEliminations,
      outcome.oppDroppedToOne,
      false
    );
  }

  let sim = playCard(playState, bot.id, cand.card.id, cand.aceChoice);
  if (sim.phase === 'TRICK_COMPLETE') sim = advanceAfterTrick(sim);

  let playGuard = 80;
  while (playGuard-- > 0 && sim.phase === 'PLAYING') {
    const pIdx = sim.turnIndex;
    const mv = chooseRolloutPlayMove(sim, pIdx, playNet, rng, 0);
    sim = playCard(sim, sim.players[pIdx].id, mv.card.id, mv.aceChoice);
    if (sim.phase === 'TRICK_COMPLETE') sim = advanceAfterTrick(sim);
  }

  const lastHist = sim.history[sim.history.length - 1];
  let botWon = bot.tricksWon;
  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;
  if (lastHist) {
    for (const r of lastHist.results) {
      if (r.playerId === bot.id) {
        botWon = r.won;
      } else {
        const loss = Math.abs(r.declared - r.won);
        oppLossSum += loss;
        if (r.eliminatedNow) oppEliminations++;
        else if (r.livesAfter === 1 && r.livesDelta < 0) oppDroppedToOne++;
      }
    }
  }

  return scoreMatchAwareOutcome(
    botWon,
    bot.declaration ?? 0,
    bot.lives,
    ivanUnavailable,
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    false
  );
}

interface DecisionGroup {
  m: number;
  features: Float32Array;
  targets: Float32Array;
}

function writeGroupsBinary(filePath: string, dim: number, groups: readonly DecisionGroup[]): void {
  let totalInts = 1;
  let totalFloats = 0;
  for (const g of groups) {
    totalInts += 1;
    totalFloats += g.m * dim + g.m;
  }
  const buf = Buffer.allocUnsafe(totalInts * 4 + totalFloats * 4);
  let off = 0;
  buf.writeInt32LE(groups.length, off);
  off += 4;
  for (const g of groups) {
    buf.writeInt32LE(g.m, off);
    off += 4;
    const fBytes = new Uint8Array(g.features.buffer, g.features.byteOffset, g.features.byteLength);
    buf.set(fBytes, off);
    off += fBytes.byteLength;
    const tBytes = new Uint8Array(g.targets.buffer, g.targets.byteOffset, g.targets.byteLength);
    buf.set(tBytes, off);
    off += tBytes.byteLength;
  }
  fs.writeFileSync(filePath, buf);
}

function readGroupsBinary(filePath: string, dim: number): DecisionGroup[] {
  const buf = fs.readFileSync(filePath);
  let off = 0;
  const count = buf.readInt32LE(off);
  off += 4;
  const groups: DecisionGroup[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const m = buf.readInt32LE(off);
    off += 4;
    const featCount = m * dim;
    const features = new Float32Array(featCount);
    for (let j = 0; j < featCount; j++) {
      features[j] = buf.readFloatLE(off);
      off += 4;
    }
    const targets = new Float32Array(m);
    for (let j = 0; j < m; j++) {
      targets[j] = buf.readFloatLE(off);
      off += 4;
    }
    groups[i] = { m, features, targets };
  }
  return groups;
}

function runWorkerShard(args: Record<string, string>): void {
  const phase = args.phase as 'bid' | 'play';
  const gen = Number(args.gen ?? '1');
  const shard = Number(args.shard ?? '0');
  const rounds = Number(args.rounds ?? '2000');
  const outPath = args.out;
  if (!outPath) throw new Error('--out is required');

  const bidNet = loadFloatMlp(args.bidWeights);
  const playNet = loadFloatMlp(args.playWeights);
  const rng = createSeededRng(2000003 * gen + (phase === 'bid' ? 17 : 53) * 997 + 7919 * (shard + 1));
  const groups: DecisionGroup[] = [];

  for (let r = 0; r < rounds; r++) {
    let state = createRandomBiscaRoundState(rng);
    const n = state.players.length;
    const heroIdx = Math.floor(rng() * n);
    const vsAvanzato = gen >= 2 && rng() >= 0.82;
    const eps = gen === 1 ? 0.12 : gen === 2 ? 0.06 : 0.04;

    if (phase === 'bid') {
      const targetSpeaker = Math.floor(rng() * n);
      let guard = 16;
      while (guard-- > 0 && state.phase === 'BIDDING') {
        const pIdx = state.turnIndex;
        const bot = state.players[pIdx];
        const cardsCount = getCardsForCurrentRound(state);
        const forbidden = getForbiddenBid(state, pIdx);
        const disallowZeroForAce = bot.hand.some(isAceDenari) && forbidden !== 1;
        const legalBids: number[] = [];
        for (let b = 0; b <= cardsCount; b++) {
          if (forbidden !== null && b === forbidden) continue;
          if (disallowZeroForAce && b === 0) continue;
          legalBids.push(b);
        }

        const shouldCollect = legalBids.length >= 2 && (pIdx === targetSpeaker || rng() < 0.15);
        if (shouldCollect) {
          const eliminated = state.players.map((p) => p.eliminated);
          const actualLeadIdx = eliminated[state.leadPlayerIndex]
            ? getNextAliveIdx(eliminated, state.dealerIndex)
            : state.leadPlayerIndex;
          const seatOffsetFromLeader = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
          const activeCount = eliminated.filter((e) => !e).length;
          const unseen = getUnseenCards(state, bot.hand);
          const winProbTable = buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));

          const m = legalBids.length;
          const flatFeats = new Float32Array(m * MAESTRO_BID_FEATURE_DIM);
          const targets = new Float32Array(m);
          let bestIdx = 0;
          let bestY = -Infinity;
          for (let k = 0; k < m; k++) {
            const vec = extractMaestroBidFeatures({
              state,
              botIdx: pIdx,
              cardsCount,
              seatOffsetFromLeader,
              isDealer: pIdx === state.dealerIndex,
              forbidden,
              candidateBid: legalBids[k],
              unseenPool: unseen,
              winProbTable,
            });
            flatFeats.set(vec, k * MAESTRO_BID_FEATURE_DIM);
            const val = evaluateCounterfactualBidOutcome(state, pIdx, legalBids[k], bidNet, playNet, rng);
            const y = val / MAESTRO_BISCA_TARGET_SCALE;
            targets[k] = y;
            if (y > bestY) {
              bestY = y;
              bestIdx = k;
            }
          }
          groups.push({ m, features: flatFeats, targets });

          const chosenBid =
            vsAvanzato && pIdx !== heroIdx
              ? chooseSmartBotDeclaration(state, bot.id, rng)
              : rng() < eps
                ? legalBids[Math.floor(rng() * m)]
                : legalBids[bestIdx];
          state = submitDeclaration(state, bot.id, chosenBid);
        } else {
          const b = chooseBidPolicy(state, pIdx, bidNet, vsAvanzato && pIdx !== heroIdx, rng, eps);
          state = submitDeclaration(state, bot.id, b);
        }
      }
      continue;
    }

    // phase === 'play'
    let bidGuard = 16;
    while (bidGuard-- > 0 && state.phase === 'BIDDING') {
      const pIdx = state.turnIndex;
      const b = chooseBidPolicy(state, pIdx, bidNet, vsAvanzato && pIdx !== heroIdx, rng, 0.05);
      state = submitDeclaration(state, state.players[pIdx].id, b);
    }

    const sampleOffset = Math.floor(rng() * 2);
    let playGuard = 80;
    while (playGuard-- > 0 && state.phase === 'PLAYING') {
      const pIdx = state.turnIndex;
      const bot = state.players[pIdx];
      const candidates = listCandidateActions(bot.hand);
      if (candidates.length <= 1) {
        state = playCard(state, bot.id, candidates[0].card.id, candidates[0].aceChoice);
        if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
        continue;
      }

      const cardsLeft = bot.hand.length;
      const shouldCollect =
        (cardsLeft % 2 === sampleOffset || cardsLeft <= 2) &&
        (pIdx === heroIdx || (!vsAvanzato && rng() < 0.16));

      let chosenCand: SimCandidate | null = null;
      if (shouldCollect) {
        const unseenSorted = getUnseenCards(state, bot.hand);
        const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
        const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
        const upperBounds = inferTableTrickUpperBounds(state, pIdx);
        const vecs = extractAllMaestroPlayQFeatureVectors(
          state,
          pIdx,
          candidates,
          unseenSorted,
          winProbTable,
          upperBounds
        );

        const m = candidates.length;
        const flatFeats = new Float32Array(m * MAESTRO_PLAY_Q_FEATURE_DIM);
        const targets = new Float32Array(m);
        let bestIdx = 0;
        let bestY = -Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(vecs[k], k * MAESTRO_PLAY_Q_FEATURE_DIM);
          const val = evaluateCounterfactualPlayOutcome(state, pIdx, candidates[k], playNet, rng);
          const y = val / MAESTRO_BISCA_TARGET_SCALE;
          targets[k] = y;
          if (y > bestY) {
            bestY = y;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if (!vsAvanzato || pIdx === heroIdx) {
          chosenCand = rng() < eps ? candidates[Math.floor(rng() * m)] : candidates[bestIdx];
        }
      }

      if (!chosenCand) {
        if (vsAvanzato && pIdx !== heroIdx) {
          const play = chooseSmartBotPlay(state, bot.id);
          chosenCand =
            candidates.find((c) => c.card.id === play.cardId && c.aceChoice === play.aceChoice) ??
            candidates[0];
        } else {
          chosenCand = chooseRolloutPlayMove(state, pIdx, playNet, rng, eps);
        }
      }

      state = playCard(state, bot.id, chosenCand.card.id, chosenCand.aceChoice);
      if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
    }
  }

  writeGroupsBinary(outPath, phase === 'bid' ? MAESTRO_BID_FEATURE_DIM : MAESTRO_PLAY_Q_FEATURE_DIM, groups);
}

function initMlp(inputDim: number, hidden1: number, hidden2: number, rng: () => number): FloatMlp {
  const randn = () => {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const make = (len: number, fanIn: number) => {
    const arr = new Float32Array(len);
    const std = Math.sqrt(2 / ((1 + LEAKY_ALPHA * LEAKY_ALPHA) * fanIn));
    for (let i = 0; i < len; i++) arr[i] = randn() * std;
    return arr;
  };
  return {
    inputDim,
    hidden1,
    hidden2,
    outputDim: OUTPUT_DIM,
    w1: make(hidden1 * inputDim, inputDim),
    b1: new Float32Array(hidden1),
    w2: make(hidden2 * hidden1, hidden1),
    b2: new Float32Array(hidden2),
    w3: make(OUTPUT_DIM * hidden2, hidden2),
    b3: new Float32Array(OUTPUT_DIM),
  };
}

function cloneMlp(m: FloatMlp): FloatMlp {
  return {
    ...m,
    w1: new Float32Array(m.w1),
    b1: new Float32Array(m.b1),
    w2: new Float32Array(m.w2),
    b2: new Float32Array(m.b2),
    w3: new Float32Array(m.w3),
    b3: new Float32Array(m.b3),
  };
}

function huber(diff: number, delta: number): { loss: number; grad: number } {
  const abs = Math.abs(diff);
  if (abs <= delta) return { loss: 0.5 * diff * diff, grad: diff };
  return { loss: delta * (abs - 0.5 * delta), grad: diff > 0 ? delta : -delta };
}

function evaluateValidationMax(
  net: DecodedMlp,
  groups: readonly DecisionGroup[]
): { loss: number; top1Acc: number; avgRegret: number } {
  let lossSum = 0;
  let hits = 0;
  let regretSum = 0;
  const x = new Float32Array(net.inputDim);
  const q = new Float32Array(16);

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const m = g.m;
    let meanQ = 0;
    let meanY = 0;
    let bestQIdx = 0;
    let bestYIdx = 0;
    for (let k = 0; k < m; k++) {
      x.set(g.features.subarray(k * net.inputDim, (k + 1) * net.inputDim));
      q[k] = forwardLeakyMlpScalar(net, x);
      meanQ += q[k];
      meanY += g.targets[k];
      if (q[k] > q[bestQIdx]) bestQIdx = k;
      if (g.targets[k] > g.targets[bestYIdx]) bestYIdx = k;
    }
    meanQ /= m;
    meanY /= m;
    if (bestQIdx === bestYIdx) hits++;
    regretSum += (g.targets[bestYIdx] - g.targets[bestQIdx]) * MAESTRO_BISCA_TARGET_SCALE;

    for (let k = 0; k < m; k++) {
      const lv = huber(q[k] - g.targets[k], 1.5).loss;
      const la = huber(q[k] - meanQ - (g.targets[k] - meanY), 1.0).loss;
      lossSum += (0.35 * lv + 1.0 * la) / m;
    }
  }

  return {
    loss: lossSum / Math.max(1, groups.length),
    top1Acc: hits / Math.max(1, groups.length),
    avgRegret: regretSum / Math.max(1, groups.length),
  };
}

function trainMlpCounterfactualMax(
  initial: FloatMlp,
  groups: DecisionGroup[],
  epochs: number,
  lrMax: number,
  lrMin: number,
  seed: number
): FloatMlp {
  const rng = createSeededRng(seed);
  const net = cloneMlp(initial);

  const order = new Int32Array(groups.length);
  for (let i = 0; i < groups.length; i++) order[i] = i;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = order[i];
    order[i] = order[j];
    order[j] = t;
  }
  const valCount = Math.min(4500, Math.max(500, Math.floor(groups.length * 0.06)));
  const valGroups = Array.from({ length: valCount }, (_, i) => groups[order[i]]);
  const trainCount = groups.length - valCount;
  const trainOrder = order.subarray(valCount);

  const paramArrays = [net.w1, net.b1, net.w2, net.b2, net.w3, net.b3];
  const grads = paramArrays.map((a) => new Float32Array(a.length));
  const m1 = paramArrays.map((a) => new Float32Array(a.length));
  const m2 = paramArrays.map((a) => new Float32Array(a.length));
  const [gw1, gb1, gw2, gb2, gw3, gb3] = grads;

  const maxM = 16;
  const h1Pre = new Float32Array(maxM * net.hidden1);
  const h1Act = new Float32Array(maxM * net.hidden1);
  const h2Pre = new Float32Array(maxM * net.hidden2);
  const h2Act = new Float32Array(maxM * net.hidden2);
  const qArr = new Float32Array(maxM);
  const dqArr = new Float32Array(maxM);
  const gaArr = new Float32Array(maxM);
  const dh2 = new Float32Array(net.hidden2);
  const dh1 = new Float32Array(net.hidden1);

  const batchGroups = 256;
  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;
  const weightDecay = 1e-4;
  let stepCount = 0;

  let bestValLoss = Infinity;
  let bestSnapshot = cloneMlp(net);
  const decoded = toDecodedMlp(net);
  const initVal = evaluateValidationMax(decoded, valGroups);
  console.log(
    `  [Init] groups=${trainCount} train / ${valCount} val | valLoss=${initVal.loss.toFixed(4)} top1=${(initVal.top1Acc * 100).toFixed(1)}% regret=${initVal.avgRegret.toFixed(3)}`
  );

  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = trainOrder.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = trainOrder[i];
      trainOrder[i] = trainOrder[j];
      trainOrder[j] = t;
    }

    const cos = 0.5 * (1 + Math.cos((Math.PI * epoch) / Math.max(1, epochs - 1)));
    const lr = lrMin + (lrMax - lrMin) * cos;

    for (let start = 0; start < trainCount; start += batchGroups) {
      const end = Math.min(trainCount, start + batchGroups);
      const bLen = end - start;
      for (const g of grads) g.fill(0);

      for (let bi = start; bi < end; bi++) {
        const g = groups[trainOrder[bi]];
        const m = g.m;
        const feats = g.features;
        const targets = g.targets;

        let meanQ = 0;
        let meanY = 0;
        for (let k = 0; k < m; k++) {
          const xOff = k * net.inputDim;
          const h1Off = k * net.hidden1;
          const h2Off = k * net.hidden2;

          for (let j = 0; j < net.hidden1; j++) {
            let sum = net.b1[j];
            const wOff = j * net.inputDim;
            for (let i = 0; i < net.inputDim; i++) {
              sum += net.w1[wOff + i] * feats[xOff + i];
            }
            h1Pre[h1Off + j] = sum;
            h1Act[h1Off + j] = sum > 0 ? sum : LEAKY_ALPHA * sum;
          }
          for (let j = 0; j < net.hidden2; j++) {
            let sum = net.b2[j];
            const wOff = j * net.hidden1;
            for (let i = 0; i < net.hidden1; i++) {
              sum += net.w2[wOff + i] * h1Act[h1Off + i];
            }
            h2Pre[h2Off + j] = sum;
            h2Act[h2Off + j] = sum > 0 ? sum : LEAKY_ALPHA * sum;
          }
          let out = net.b3[0];
          for (let i = 0; i < net.hidden2; i++) {
            out += net.w3[i] * h2Act[h2Off + i];
          }
          qArr[k] = out;
          meanQ += out;
          meanY += targets[k];
        }
        meanQ /= m;
        meanY /= m;

        let meanGa = 0;
        for (let k = 0; k < m; k++) {
          const hv = huber(qArr[k] - targets[k], 1.5);
          const ha = huber(qArr[k] - meanQ - (targets[k] - meanY), 1.0);
          dqArr[k] = (0.35 / m) * hv.grad;
          const ga = (1.0 / m) * ha.grad;
          gaArr[k] = ga;
          meanGa += ga;
        }
        meanGa /= m;

        const invBatch = 1 / bLen;
        for (let k = 0; k < m; k++) {
          const dOut = (dqArr[k] + (gaArr[k] - meanGa)) * invBatch;
          const xOff = k * net.inputDim;
          const h1Off = k * net.hidden1;
          const h2Off = k * net.hidden2;

          gb3[0] += dOut;
          for (let i = 0; i < net.hidden2; i++) {
            gw3[i] += dOut * h2Act[h2Off + i];
            const rawD = dOut * net.w3[i];
            dh2[i] = h2Pre[h2Off + i] > 0 ? rawD : LEAKY_ALPHA * rawD;
          }
          dh1.fill(0);
          for (let j = 0; j < net.hidden2; j++) {
            const d2 = dh2[j];
            gb2[j] += d2;
            const wOff = j * net.hidden1;
            for (let i = 0; i < net.hidden1; i++) {
              gw2[wOff + i] += d2 * h1Act[h1Off + i];
              dh1[i] += d2 * net.w2[wOff + i];
            }
          }
          for (let j = 0; j < net.hidden1; j++) {
            const d1 = h1Pre[h1Off + j] > 0 ? dh1[j] : LEAKY_ALPHA * dh1[j];
            gb1[j] += d1;
            const wOff = j * net.inputDim;
            for (let i = 0; i < net.inputDim; i++) {
              gw1[wOff + i] += d1 * feats[xOff + i];
            }
          }
        }
      }

      let normSq = 0;
      for (const g of grads) {
        for (let i = 0; i < g.length; i++) normSq += g[i] * g[i];
      }
      const norm = Math.sqrt(normSq);
      const clipScale = norm > 2.0 ? 2.0 / norm : 1.0;

      stepCount++;
      const b1Corr = 1 - Math.pow(beta1, stepCount);
      const b2Corr = 1 - Math.pow(beta2, stepCount);
      for (let p = 0; p < paramArrays.length; p++) {
        const w = paramArrays[p];
        const g = grads[p];
        const v1 = m1[p];
        const v2 = m2[p];
        const isBias = p % 2 === 1;
        for (let i = 0; i < w.length; i++) {
          const gi = g[i] * clipScale;
          const n1 = beta1 * v1[i] + (1 - beta1) * gi;
          const n2 = beta2 * v2[i] + (1 - beta2) * gi * gi;
          v1[i] = n1;
          v2[i] = n2;
          const mHat = n1 / b1Corr;
          const vHat = n2 / b2Corr;
          const decay = isBias ? 0 : lr * weightDecay * w[i];
          w[i] -= lr * (mHat / (Math.sqrt(vHat) + eps)) + decay;
        }
      }
    }

    const decodedNow: DecodedMlp = { ...net, h1: decoded.h1, h2: decoded.h2 };
    const val = evaluateValidationMax(decodedNow, valGroups);
    if (val.loss < bestValLoss) {
      bestValLoss = val.loss;
      bestSnapshot = cloneMlp(net);
    }
    if ((epoch + 1) % 3 === 0 || epoch === epochs - 1) {
      console.log(
        `  Epoch ${epoch + 1}/${epochs} (lr=${lr.toExponential(2)}) | valLoss=${val.loss.toFixed(4)} top1=${(val.top1Acc * 100).toFixed(1)}% regret=${val.avgRegret.toFixed(3)}`
      );
    }
  }

  return bestSnapshot;
}

function quantizeMlp(mlp: FloatMlp): QuantizedMlpWeights {
  const quantized: QuantizedMlpWeights = {
    inputDim: mlp.inputDim,
    hidden1: mlp.hidden1,
    hidden2: mlp.hidden2,
    outputDim: mlp.outputDim,
    w1: encodeQuantizedTensor(mlp.w1),
    b1: encodeQuantizedTensor(mlp.b1),
    w2: encodeQuantizedTensor(mlp.w2),
    b2: encodeQuantizedTensor(mlp.b2),
    w3: encodeQuantizedTensor(mlp.w3),
    b3: encodeQuantizedTensor(mlp.b3),
  };
  const dec = decodeQuantizedMlp(quantized);
  const testOut = forwardLeakyMlpScalar(dec, new Float32Array(mlp.inputDim).fill(0.25));
  if (!Number.isFinite(testOut)) throw new Error('Quantized Bisca MLP non-finite output');
  return quantized;
}

function runWorkerScript(workerArgs: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve('scripts/trainBiscaMaestroRl.ts');
    const child = spawn(process.execPath, [tsxCli, scriptPath, ...workerArgs], { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function saveTempFloatMlp(filePath: string, mlp: FloatMlp): void {
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      inputDim: mlp.inputDim,
      hidden1: mlp.hidden1,
      hidden2: mlp.hidden2,
      outputDim: mlp.outputDim,
      w1: Array.from(mlp.w1),
      b1: Array.from(mlp.b1),
      w2: Array.from(mlp.w2),
      b2: Array.from(mlp.b2),
      w3: Array.from(mlp.w3),
      b3: Array.from(mlp.b3),
    })
  );
}

async function runMaster(startGen: number = 1): Promise<void> {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const totalWorkers = 10;

  let bidMlp = initMlp(MAESTRO_BID_FEATURE_DIM, HIDDEN1, HIDDEN2, createSeededRng(1337));
  let playMlp = initMlp(MAESTRO_PLAY_Q_FEATURE_DIM, HIDDEN1, HIDDEN2, createSeededRng(7331));
  const bidTmp = path.join(SCRATCH_DIR, 'bisca_bid_tmp.json');
  const playTmp = path.join(SCRATCH_DIR, 'bisca_play_tmp.json');

  if (startGen > 1) {
    const loadedBid = loadFloatMlp(bidTmp);
    const loadedPlay = loadFloatMlp(playTmp);
    if (!loadedBid || !loadedPlay) {
      throw new Error(`--startGen=${startGen} requires ${bidTmp} and ${playTmp}`);
    }
    bidMlp = loadedBid;
    playMlp = loadedPlay;
    console.log(`Loaded warm-start weights for Gen ${startGen} from ${bidTmp} & ${playTmp}`);
  }

  const generations = [
    { gen: 1, bidRounds: 24000, playRounds: 22000, epochs: 10, lrMax: 2.6e-3, lrMin: 1.5e-4 },
    { gen: 2, bidRounds: 22000, playRounds: 20000, epochs: 10, lrMax: 1.4e-3, lrMin: 1.0e-4 },
    { gen: 3, bidRounds: 16000, playRounds: 8500, epochs: 8, lrMax: 9.0e-4, lrMin: 6.0e-5 },
  ];

  for (const cfg of generations) {
    if (cfg.gen < startGen) continue;
    if (cfg.gen > 1) {
      saveTempFloatMlp(bidTmp, bidMlp);
      saveTempFloatMlp(playTmp, playMlp);
    }

    // 1. Train Play Q-Net
    {
      const t0 = Date.now();
      console.log(`\n=== Bisca PLAY RL Generation ${cfg.gen} (${cfg.playRounds} rounds across ${totalWorkers} workers) ===`);
      const perWorker = Math.ceil(cfg.playRounds / totalWorkers);
      const shardPaths: string[] = [];
      const promises: Promise<void>[] = [];
      for (let s = 0; s < totalWorkers; s++) {
        const sp = path.join(SCRATCH_DIR, `bisca_play_g${cfg.gen}_s${s}.bin`);
        shardPaths.push(sp);
        const wArgs = ['--worker', '--phase=play', `--gen=${cfg.gen}`, `--shard=${s}`, `--rounds=${perWorker}`, `--out=${sp}`];
        if (cfg.gen > 1) {
          wArgs.push(`--bidWeights=${bidTmp}`, `--playWeights=${playTmp}`);
        }
        promises.push(runWorkerScript(wArgs));
      }
      await Promise.all(promises);
      let allGroups: DecisionGroup[] = [];
      for (const sp of shardPaths) {
        allGroups = allGroups.concat(readGroupsBinary(sp, MAESTRO_PLAY_Q_FEATURE_DIM));
        try { fs.unlinkSync(sp); } catch { /* ignore */ }
      }
      const samples = allGroups.reduce((acc, g) => acc + g.m, 0);
      console.log(`Play data in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${allGroups.length} groups (${samples} pairs)`);
      playMlp = trainMlpCounterfactualMax(playMlp, allGroups, cfg.epochs, cfg.lrMax, cfg.lrMin, 3100 + cfg.gen);
    }

    // 2. Train Bid Net using updated Play Q-Net when gen >= 2!
    if (cfg.gen >= 1) {
      if (cfg.gen > 1) saveTempFloatMlp(playTmp, playMlp);
      const t0 = Date.now();
      console.log(`\n=== Bisca BID RL Generation ${cfg.gen} (${cfg.bidRounds} rounds across ${totalWorkers} workers) ===`);
      const perWorker = Math.ceil(cfg.bidRounds / totalWorkers);
      const shardPaths: string[] = [];
      const promises: Promise<void>[] = [];
      for (let s = 0; s < totalWorkers; s++) {
        const sp = path.join(SCRATCH_DIR, `bisca_bid_g${cfg.gen}_s${s}.bin`);
        shardPaths.push(sp);
        const wArgs = ['--worker', '--phase=bid', `--gen=${cfg.gen}`, `--shard=${s}`, `--rounds=${perWorker}`, `--out=${sp}`];
        if (cfg.gen > 1) {
          wArgs.push(`--bidWeights=${bidTmp}`, `--playWeights=${playTmp}`);
        }
        promises.push(runWorkerScript(wArgs));
      }
      await Promise.all(promises);
      let allGroups: DecisionGroup[] = [];
      for (const sp of shardPaths) {
        allGroups = allGroups.concat(readGroupsBinary(sp, MAESTRO_BID_FEATURE_DIM));
        try { fs.unlinkSync(sp); } catch { /* ignore */ }
      }
      const samples = allGroups.reduce((acc, g) => acc + g.m, 0);
      console.log(`Bid data in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${allGroups.length} groups (${samples} pairs)`);
      bidMlp = trainMlpCounterfactualMax(bidMlp, allGroups, cfg.epochs, cfg.lrMax, cfg.lrMin, 4100 + cfg.gen);
    }
  }

  for (const tmp of [bidTmp, playTmp]) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }

  const content = `import type { QuantizedMlpWeights } from '../rlMlp';

/**
 * Counterfactual Deep Monte Carlo Self-Play Networks for Bisca Maestro.
 * Architectures (LeakyReLU, Int16-Base64 quantized):
 * - MAESTRO_BID_WEIGHTS: ${bidMlp.inputDim} -> ${bidMlp.hidden1} -> ${bidMlp.hidden2} -> ${bidMlp.outputDim}
 * - MAESTRO_PLAY_Q_WEIGHTS: ${playMlp.inputDim} -> ${playMlp.hidden1} -> ${playMlp.hidden2} -> ${playMlp.outputDim}
 * Auto-generated by scripts/trainBiscaMaestroRl.ts.
 */
export const MAESTRO_BID_WEIGHTS: QuantizedMlpWeights = ${JSON.stringify(quantizeMlp(bidMlp), null, 2)};

export const MAESTRO_PLAY_Q_WEIGHTS: QuantizedMlpWeights = ${JSON.stringify(quantizeMlp(playMlp), null, 2)};
`;
  fs.writeFileSync(WEIGHTS_OUT_PATH, content, 'utf8');
  const sizeKb = (fs.statSync(WEIGHTS_OUT_PATH).size / 1024).toFixed(1);
  console.log(`Saved quantized Bisca Maestro weights to ${WEIGHTS_OUT_PATH} (${sizeKb} KB)`);
}

const argv = process.argv.slice(2);
if (argv.includes('--worker')) {
  const argMap: Record<string, string> = {};
  for (const a of argv) {
    if (a.startsWith('--') && a.includes('=')) {
      const idx = a.indexOf('=');
      argMap[a.slice(2, idx)] = a.slice(idx + 1);
    }
  }
  runWorkerShard(argMap);
} else {
  const startGenArg = argv.find((a) => a.startsWith('--startGen='));
  const startGen = startGenArg ? Number(startGenArg.slice('--startGen='.length)) : 1;
  runMaster(startGen).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
