import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTrick,
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  submitDeclaration,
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
  computeWorldLikelihood,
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
  sampleOpponentHandsAvanzato,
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
import { forwardLeakyMlpScalar, type DecodedMlp } from '../src/games/rlMlp';
import {
  MAESTRO_BID_WEIGHTS,
  MAESTRO_PLAY_Q_WEIGHTS,
} from '../src/games/bisca/biscaMaestroRlWeights';
import {
  assertMlpFinite,
  averageFloatMlps,
  defaultWorkers,
  deserializeFloatMlp,
  floatMlpFromQuantized,
  isShardValid,
  loadJson,
  loadTrainState,
  parseArgs,
  quantizeMlp,
  readGroupsBinaryFast,
  runPool,
  sampleReplayGroups,
  saveJsonAtomic,
  saveTrainState,
  serializeFloatMlp,
  spawnTsxWorker,
  toDecodedMlp,
  writeGroupsBinary,
  type DecisionGroup,
  type FloatMlp,
  type SerializedFloatMlp,
} from './lib/trainRuntime';

const OUTPUT_DIM = 1;
const LEAKY_ALPHA = 0.05;
const SCRIPT_REL = 'scripts/trainBiscaMaestroRl.ts';

interface BiscaWeightBundleJson {
  bid: SerializedFloatMlp;
  play: SerializedFloatMlp;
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
    rP < 0.44 ? 4 : rP < 0.56 ? 3 : rP < 0.70 ? 5 : rP < 0.90 ? 6 : rP < 0.94 ? 2 : rP < 0.97 ? 7 : 8;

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

  const seq: number[] = [];
  for (let c = Math.max(cardsCount, 3); c >= 1; c--) seq.push(c);
  const roundIdx = Math.max(0, seq.indexOf(cardsCount));
  const ivanUsed = initialLives <= 1 || rng() < 0.30;

  const adjustedPlayers = state.players.map((pl) => {
    const rL = rng();
    const lives = rL < 0.22 ? 1 : rL < 0.50 ? Math.min(2, initialLives) : Math.max(1, Math.ceil(rng() * initialLives));
    return { ...pl, lives };
  });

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
  const dealtPlayers = adjustedPlayers.map((pl) => {
    const h = deck.slice(ptr, ptr + cardsCount);
    ptr += cardsCount;
    sortHandAscInPlace(h);
    return { ...pl, hand: h, declaration: null, tricksWon: 0 };
  });

  return {
    ...state,
    roundSequence: seq,
    roundIndex: roundIdx,
    leggeIvanUsed: ivanUsed,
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

interface LeagueBundle {
  bid: DecodedMlp;
  play: DecodedMlp;
}

function loadLeagueBundles(csv: string | undefined): LeagueBundle[] {
  if (!csv) return [];
  const out: LeagueBundle[] = [];
  for (const p of csv.split(',')) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    const bundle = loadJson<BiscaWeightBundleJson>(trimmed);
    if (bundle?.bid && bundle?.play) {
      out.push({
        bid: toDecodedMlp(deserializeFloatMlp(bundle.bid)),
        play: toDecodedMlp(deserializeFloatMlp(bundle.play)),
      });
    }
  }
  return out;
}

function loadSingleFloatMlp(filePath: string | undefined): DecodedMlp | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<SerializedFloatMlp>(filePath);
  if (!raw) return null;
  return toDecodedMlp(deserializeFloatMlp(raw));
}

interface WeightedBiscaWorld {
  state: BiscaMatchState;
  weight: number;
}

function buildDeterminizedBiscaWorlds(
  state: BiscaMatchState,
  botIdx: number,
  unseenSorted: CardInstance[],
  winProbTable: Float64Array,
  upperBounds: Map<number, number> | undefined,
  worldsK: number,
  rng: () => number
): WeightedBiscaWorld[] {
  if (worldsK <= 1) return [];
  const out: WeightedBiscaWorld[] = [];
  for (let w = 0; w < worldsK - 1; w++) {
    const sampled = sampleOpponentHandsAvanzato(state, botIdx, unseenSorted, rng, upperBounds);
    const weight = computeWorldLikelihood(
      state,
      botIdx,
      sampled.hands,
      unseenSorted,
      winProbTable,
      sampled.usedPureUniform
    );
    out.push({
      state: {
        ...state,
        players: state.players.map((pl, i) =>
          i === botIdx || pl.eliminated ? pl : { ...pl, hand: sampled.hands[i] }
        ),
      },
      weight,
    });
  }
  return out;
}

function runWorkerShard(args: Record<string, string>): void {
  const phase = args.phase as 'bid' | 'play';
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const rounds = Number(args.rounds ?? '2000');
  const worldsK = Math.max(1, Number(args.worlds ?? '1'));
  const outPath = args.out;
  if (!outPath) throw new Error('--out is required');

  const bidNet = loadSingleFloatMlp(args.bidWeights);
  const playNet = loadSingleFloatMlp(args.playWeights);
  const league = loadLeagueBundles(args.leagueWeights);

  const eps =
    totalGens <= 1 ? 0.10 : 0.10 - (0.075 * Math.min(gen - 1, totalGens - 1)) / (totalGens - 1);

  const rng = createSeededRng(2000003 * gen + (phase === 'bid' ? 17 : 53) * 997 + 7919 * (shard + 1));
  const groups: DecisionGroup[] = [];

  for (let r = 0; r < rounds; r++) {
    let state = createRandomBiscaRoundState(rng);
    const n = state.players.length;
    const heroIdx = Math.floor(rng() * n);
    const modeRoll = rng();
    const useLeague = league.length > 0 && modeRoll < 0.20;
    const leagueEntry = useLeague ? league[Math.floor(rng() * league.length)] : null;
    const vsAvanzato = !useLeague && gen >= 2 && modeRoll >= 0.82;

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

        const shouldCollect =
          legalBids.length >= 2 && (pIdx === targetSpeaker || (!vsAvanzato && !useLeague && rng() < 0.15));
        if (shouldCollect) {
          const eliminated = state.players.map((p) => p.eliminated);
          const actualLeadIdx = eliminated[state.leadPlayerIndex]
            ? getNextAliveIdx(eliminated, state.dealerIndex)
            : state.leadPlayerIndex;
          const seatOffsetFromLeader = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
          const activeCount = eliminated.filter((e) => !e).length;
          const unseen = getUnseenCards(state, bot.hand);
          const winProbTable = buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));
          const upperBounds = inferTableTrickUpperBounds(state, pIdx);
          const detWorlds = buildDeterminizedBiscaWorlds(
            state,
            pIdx,
            unseen,
            winProbTable,
            upperBounds,
            worldsK,
            rng
          );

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
            const trueVal = evaluateCounterfactualBidOutcome(state, pIdx, legalBids[k], bidNet, playNet, rng);
            let combinedVal = trueVal;
            if (detWorlds.length > 0) {
              let sumWeightedDet = 0;
              let sumWeights = 0;
              for (let w = 0; w < detWorlds.length; w++) {
                const dw = detWorlds[w];
                sumWeightedDet +=
                  dw.weight *
                  evaluateCounterfactualBidOutcome(dw.state, pIdx, legalBids[k], bidNet, playNet, rng);
                sumWeights += dw.weight;
              }
              combinedVal = (trueVal + sumWeightedDet) / (1.0 + sumWeights);
            }
            const y = combinedVal / MAESTRO_BISCA_TARGET_SCALE;
            targets[k] = y;
            if (y > bestY) {
              bestY = y;
              bestIdx = k;
            }
          }
          groups.push({ m, features: flatFeats, targets });

          const chosenBid =
            useLeague && leagueEntry && pIdx !== heroIdx
              ? chooseBidPolicy(state, pIdx, leagueEntry.bid, false, rng, 0.03)
              : vsAvanzato && pIdx !== heroIdx
                ? chooseSmartBotDeclaration(state, bot.id, rng)
                : rng() < eps
                  ? legalBids[Math.floor(rng() * m)]
                  : legalBids[bestIdx];
          state = submitDeclaration(state, bot.id, chosenBid);
        } else if (useLeague && leagueEntry && pIdx !== heroIdx) {
          const b = chooseBidPolicy(state, pIdx, leagueEntry.bid, false, rng, 0.03);
          state = submitDeclaration(state, bot.id, b);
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
      const b =
        useLeague && leagueEntry && pIdx !== heroIdx
          ? chooseBidPolicy(state, pIdx, leagueEntry.bid, false, rng, 0.03)
          : chooseBidPolicy(state, pIdx, bidNet, vsAvanzato && pIdx !== heroIdx, rng, 0.05);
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
        (pIdx === heroIdx || (!vsAvanzato && !useLeague && rng() < 0.16));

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
        const detWorlds = buildDeterminizedBiscaWorlds(
          state,
          pIdx,
          unseenSorted,
          winProbTable,
          upperBounds,
          worldsK,
          rng
        );

        const m = candidates.length;
        const flatFeats = new Float32Array(m * MAESTRO_PLAY_Q_FEATURE_DIM);
        const targets = new Float32Array(m);
        let bestIdx = 0;
        let bestY = -Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(vecs[k], k * MAESTRO_PLAY_Q_FEATURE_DIM);
          const trueVal = evaluateCounterfactualPlayOutcome(state, pIdx, candidates[k], playNet, rng);
          let combinedVal = trueVal;
          if (detWorlds.length > 0) {
            let sumWeightedDet = 0;
            let sumWeights = 0;
            for (let w = 0; w < detWorlds.length; w++) {
              const dw = detWorlds[w];
              sumWeightedDet +=
                dw.weight *
                evaluateCounterfactualPlayOutcome(dw.state, pIdx, candidates[k], playNet, rng);
              sumWeights += dw.weight;
            }
            combinedVal = (trueVal + sumWeightedDet) / (1.0 + sumWeights);
          }
          const y = combinedVal / MAESTRO_BISCA_TARGET_SCALE;
          targets[k] = y;
          if (y > bestY) {
            bestY = y;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if ((!vsAvanzato && !useLeague) || pIdx === heroIdx) {
          chosenCand = rng() < eps ? candidates[Math.floor(rng() * m)] : candidates[bestIdx];
        }
      }

      if (!chosenCand) {
        if (useLeague && leagueEntry && pIdx !== heroIdx) {
          chosenCand = chooseRolloutPlayMove(state, pIdx, leagueEntry.play, rng, 0.03);
        } else if (vsAvanzato && pIdx !== heroIdx) {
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
  const valCap = Math.max(1, Math.floor(groups.length * 0.25));
  const valCount = Math.min(4500, valCap, Math.max(10, Math.floor(groups.length * 0.06)));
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
    if ((epoch + 1) % 2 === 0 || epoch === epochs - 1) {
      console.log(
        `  Epoch ${epoch + 1}/${epochs} (lr=${lr.toExponential(2)}) | valLoss=${val.loss.toFixed(4)} top1=${(val.top1Acc * 100).toFixed(1)}% regret=${val.avgRegret.toFixed(3)}`
      );
    }
  }

  return bestSnapshot;
}

function getGenSchedule(params: {
  profile: 'smoke' | 'cloud';
  generationsOverride?: number;
  epochsOverride?: number;
  worldsOverride?: number;
  scale: number;
}): {
  generations: {
    gen: number;
    bidRounds: number;
    playRounds: number;
    epochs: number;
    lrMax: number;
    lrMin: number;
  }[];
  worlds: number;
  totalGens: number;
} {
  const { profile, generationsOverride, epochsOverride, worldsOverride, scale } = params;
  const isSmoke = profile === 'smoke';
  const totalGens = generationsOverride ?? (isSmoke ? 2 : 10);
  const worlds = worldsOverride ?? (isSmoke ? 2 : 20);

  const generations = [];
  for (let g = 1; g <= totalGens; g++) {
    let basePlay: number;
    let baseBid: number;
    let baseEpochs: number;
    if (isSmoke) {
      basePlay = 120;
      baseBid = 120;
      baseEpochs = 2;
    } else {
      basePlay = 55000;
      baseBid = 55000;
      baseEpochs = 8;
    }
    const lrStart = 9.0e-4;
    const lrEnd = 1.8e-4;
    const frac = totalGens <= 1 ? 0 : Math.min(1, (g - 1) / Math.max(1, totalGens - 1));
    const lrMax = lrStart * Math.pow(lrEnd / lrStart, frac);
    generations.push({
      gen: g,
      playRounds: Math.max(1, Math.round(basePlay * scale)),
      bidRounds: Math.max(1, Math.round(baseBid * scale)),
      epochs: epochsOverride ?? baseEpochs,
      lrMax,
      lrMin: lrMax / 16,
    });
  }
  return { generations, worlds, totalGens };
}

function readShardDir(dir: string, phase: 'play' | 'bid', dim: number): DecisionGroup[] {
  if (!fs.existsSync(dir)) return [];
  const prefix = `${phase}_s`;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.bin'))
    .sort();
  let all: DecisionGroup[] = [];
  for (const f of files) {
    const fp = path.join(dir, f);
    if (isShardValid(fp)) {
      all = all.concat(readGroupsBinaryFast(fp, dim));
    }
  }
  return all;
}

async function runMaster(args: Record<string, string>): Promise<void> {
  const profile = (args.profile === 'smoke' ? 'smoke' : 'cloud') as 'smoke' | 'cloud';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const checkpointDir = path.resolve(args.checkpointDir ?? '.train-runs/bisca');
  const hidden1 = Number(args.hidden1 ?? '256');
  const hidden2 = Number(args.hidden2 ?? '128');
  const scale = Number(args.scale ?? '1');
  const generationsOverride = args.generations ? Number(args.generations) : undefined;
  const epochsOverride = args.epochs ? Number(args.epochs) : undefined;
  const worldsOverride = args.worlds ? Number(args.worlds) : undefined;

  const { generations, worlds, totalGens } = getGenSchedule({
    profile,
    generationsOverride,
    epochsOverride,
    worldsOverride,
    scale,
  });

  const weightsDir = path.join(checkpointDir, 'weights');
  const candidatesDir = path.join(checkpointDir, 'candidates');
  const shardsRoot = path.join(checkpointDir, 'shards');
  const donePath = path.join(checkpointDir, 'DONE');
  const tmpDir = path.join(checkpointDir, 'tmp');
  fs.mkdirSync(weightsDir, { recursive: true });
  fs.mkdirSync(candidatesDir, { recursive: true });
  fs.mkdirSync(shardsRoot, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let bidMlp = initMlp(MAESTRO_BID_FEATURE_DIM, hidden1, hidden2, createSeededRng(1337));
  let playMlp = initMlp(MAESTRO_PLAY_Q_FEATURE_DIM, hidden1, hidden2, createSeededRng(7331));
  let completedGen = 0;
  let resumePlayDone = false;

  const existingState = loadTrainState(checkpointDir);
  const gen0Path = path.join(weightsDir, 'gen0.float.json');
  if (!existingState) {
    if (
      MAESTRO_BID_WEIGHTS.inputDim === MAESTRO_BID_FEATURE_DIM &&
      MAESTRO_BID_WEIGHTS.hidden1 === hidden1 &&
      MAESTRO_BID_WEIGHTS.hidden2 === hidden2 &&
      MAESTRO_PLAY_Q_WEIGHTS.inputDim === MAESTRO_PLAY_Q_FEATURE_DIM &&
      MAESTRO_PLAY_Q_WEIGHTS.hidden1 === hidden1 &&
      MAESTRO_PLAY_Q_WEIGHTS.hidden2 === hidden2
    ) {
      bidMlp = floatMlpFromQuantized(MAESTRO_BID_WEIGHTS);
      playMlp = floatMlpFromQuantized(MAESTRO_PLAY_Q_WEIGHTS);
      saveJsonAtomic(gen0Path, {
        bid: serializeFloatMlp(bidMlp),
        play: serializeFloatMlp(playMlp),
      });
      console.log(`[Bisca v3] Warm-started from installed Round 1 weights -> ${gen0Path}`);
    }
  } else {
    if (existingState.hidden1 !== hidden1 || existingState.hidden2 !== hidden2) {
      throw new Error(
        `Checkpoint architecture mismatch: saved ${existingState.hidden1}->${existingState.hidden2}, requested ${hidden1}->${hidden2}`
      );
    }
    completedGen = existingState.completedGen;
    if (completedGen >= totalGens) {
      console.log(
        `[Bisca] Training già completo (${completedGen}/${totalGens} gen in ${checkpointDir}).`
      );
      if (!fs.existsSync(donePath)) fs.writeFileSync(donePath, `${completedGen}\n`, 'utf8');
      return;
    }
    if (fs.existsSync(donePath)) {
      try {
        fs.unlinkSync(donePath);
      } catch {
        // ignore
      }
    }
    if (completedGen > 0) {
      const prevBundlePath = path.join(weightsDir, `gen${completedGen}.float.json`);
      const prevBundle = loadJson<BiscaWeightBundleJson>(prevBundlePath);
      if (!prevBundle) {
        throw new Error(`Missing checkpoint bundle for resume: ${prevBundlePath}`);
      }
      bidMlp = deserializeFloatMlp(prevBundle.bid);
      playMlp = deserializeFloatMlp(prevBundle.play);
      console.log(
        `[Bisca] Resume from gen ${completedGen + 1}/${totalGens} (loaded ${prevBundlePath}, arch ${hidden1}->${hidden2})`
      );
    }
    if (existingState.partial?.gen === completedGen + 1 && existingState.partial.playDone) {
      const partialPlayPath = path.join(weightsDir, `gen${completedGen + 1}.play.float.json`);
      const partialPlay = loadJson<SerializedFloatMlp>(partialPlayPath);
      if (partialPlay) {
        playMlp = deserializeFloatMlp(partialPlay);
        resumePlayDone = true;
        console.log(`[Bisca] Resuming gen ${completedGen + 1} at BID phase (loaded ${partialPlayPath})`);
      }
    }
  }

  const shardsPerGen = Math.max(1, workers * 2);
  console.log(
    `[Bisca v2] profile=${profile} arch=(${MAESTRO_BID_FEATURE_DIM},${MAESTRO_PLAY_Q_FEATURE_DIM})->${hidden1}->${hidden2}->1 workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} dir=${checkpointDir}`
  );

  const curBidTmp = path.join(tmpDir, 'cur_bid.json');
  const curPlayTmp = path.join(tmpDir, 'cur_play.json');

  for (const cfg of generations) {
    if (cfg.gen <= completedGen) continue;
    const genShardDir = path.join(shardsRoot, `g${cfg.gen}`);
    fs.mkdirSync(genShardDir, { recursive: true });

    const leaguePaths: string[] = [];
    if (cfg.gen >= 2 && fs.existsSync(gen0Path)) {
      leaguePaths.push(gen0Path);
    }
    const maxLeagueGen = cfg.gen - 2; // exclude current net (gen - 1)
    for (let j = Math.max(1, maxLeagueGen - 2); j <= maxLeagueGen; j++) {
      const lp = path.join(weightsDir, `gen${j}.float.json`);
      if (fs.existsSync(lp)) leaguePaths.push(lp);
    }

    const skipPlay = resumePlayDone && cfg.gen === completedGen + 1;
    resumePlayDone = false;

    const hasInitialWeights = cfg.gen > 1 || fs.existsSync(gen0Path);
    if (hasInitialWeights) {
      saveJsonAtomic(curBidTmp, serializeFloatMlp(bidMlp));
      saveJsonAtomic(curPlayTmp, serializeFloatMlp(playMlp));
    }

    // 1. PLAY phase
    if (!skipPlay) {
      const t0 = Date.now();
      console.log(
        `\n=== Bisca PLAY RL Generation ${cfg.gen}/${totalGens} (${cfg.playRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(cfg.playRounds / shardsPerGen);
      const shardPaths: string[] = [];
      const tasks: (() => Promise<void>)[] = [];
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
        shardPaths.push(sp);
        if (isShardValid(sp)) continue;
        const wArgs = [
          '--worker',
          '--phase=play',
          `--gen=${cfg.gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
        ];
        if (hasInitialWeights) {
          wArgs.push(`--bidWeights=${curBidTmp}`, `--playWeights=${curPlayTmp}`);
        }
        if (leaguePaths.length > 0) {
          wArgs.push(`--leagueWeights=${leaguePaths.join(',')}`);
        }
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length < shardsPerGen) {
        console.log(`  Skipping ${shardsPerGen - tasks.length}/${shardsPerGen} already completed PLAY shards`);
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      const dataSec = ((Date.now() - t0) / 1000).toFixed(1);

      let allGroups: DecisionGroup[] = [];
      for (const sp of shardPaths) {
        allGroups = allGroups.concat(readGroupsBinaryFast(sp, MAESTRO_PLAY_Q_FEATURE_DIM));
      }
      const newCount = allGroups.length;
      const newSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
      let replayCount = 0;
      if (cfg.gen > 1) {
        const replayFracs = [0.32, 0.20, 0.14, 0.10];
        for (let off = 1; off <= replayFracs.length; off++) {
          const rg = cfg.gen - off;
          if (rg < 1) break;
          const prevGroups = readShardDir(path.join(shardsRoot, `g${rg}`), 'play', MAESTRO_PLAY_Q_FEATURE_DIM);
          const replay = sampleReplayGroups(prevGroups, replayFracs[off - 1], 61000 + cfg.gen * 17 + off);
          replayCount += replay.length;
          if (replay.length > 0) allGroups = allGroups.concat(replay);
        }
      }
      const totalSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
      console.log(
        `  Play data in ${dataSec}s: ${newCount} new groups (${newSamples} pairs) + ${replayCount} replay = ${allGroups.length} groups (${totalSamples} pairs)`
      );

      const tTrain = Date.now();
      playMlp = trainMlpCounterfactualMax(playMlp, allGroups, cfg.epochs, cfg.lrMax, cfg.lrMin, 3100 + cfg.gen);
      assertMlpFinite(playMlp, `Bisca PLAY gen${cfg.gen}`);
      console.log(`  Play training Gen ${cfg.gen} completed in ${((Date.now() - tTrain) / 1000).toFixed(1)}s`);

      saveJsonAtomic(path.join(weightsDir, `gen${cfg.gen}.play.float.json`), serializeFloatMlp(playMlp));
      saveTrainState(checkpointDir, {
        version: 2,
        game: 'bisca',
        hidden1,
        hidden2,
        completedGen,
        partial: { gen: cfg.gen, playDone: true },
      });
    }

    // 2. BID phase (uses updated playMlp when gen > 1 or warm-started)
    {
      if (hasInitialWeights) {
        saveJsonAtomic(curPlayTmp, serializeFloatMlp(playMlp));
      }
      const t0 = Date.now();
      console.log(
        `\n=== Bisca BID RL Generation ${cfg.gen}/${totalGens} (${cfg.bidRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(cfg.bidRounds / shardsPerGen);
      const shardPaths: string[] = [];
      const tasks: (() => Promise<void>)[] = [];
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `bid_s${String(s).padStart(3, '0')}.bin`);
        shardPaths.push(sp);
        if (isShardValid(sp)) continue;
        const wArgs = [
          '--worker',
          '--phase=bid',
          `--gen=${cfg.gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
        ];
        if (hasInitialWeights) {
          wArgs.push(`--bidWeights=${curBidTmp}`, `--playWeights=${curPlayTmp}`);
        }
        if (leaguePaths.length > 0) {
          wArgs.push(`--leagueWeights=${leaguePaths.join(',')}`);
        }
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length < shardsPerGen) {
        console.log(`  Skipping ${shardsPerGen - tasks.length}/${shardsPerGen} already completed BID shards`);
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      const dataSec = ((Date.now() - t0) / 1000).toFixed(1);

      let allGroups: DecisionGroup[] = [];
      for (const sp of shardPaths) {
        allGroups = allGroups.concat(readGroupsBinaryFast(sp, MAESTRO_BID_FEATURE_DIM));
      }
      const newCount = allGroups.length;
      const newSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
      let replayCount = 0;
      if (cfg.gen > 1) {
        const replayFracs = [0.32, 0.20, 0.14, 0.10];
        for (let off = 1; off <= replayFracs.length; off++) {
          const rg = cfg.gen - off;
          if (rg < 1) break;
          const prevGroups = readShardDir(path.join(shardsRoot, `g${rg}`), 'bid', MAESTRO_BID_FEATURE_DIM);
          const replay = sampleReplayGroups(prevGroups, replayFracs[off - 1], 71000 + cfg.gen * 17 + off);
          replayCount += replay.length;
          if (replay.length > 0) allGroups = allGroups.concat(replay);
        }
      }
      const totalSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
      console.log(
        `  Bid data in ${dataSec}s: ${newCount} new groups (${newSamples} pairs) + ${replayCount} replay = ${allGroups.length} groups (${totalSamples} pairs)`
      );

      const tTrain = Date.now();
      bidMlp = trainMlpCounterfactualMax(bidMlp, allGroups, cfg.epochs, cfg.lrMax, cfg.lrMin, 4100 + cfg.gen);
      assertMlpFinite(bidMlp, `Bisca BID gen${cfg.gen}`);
      console.log(`  Bid training Gen ${cfg.gen} completed in ${((Date.now() - tTrain) / 1000).toFixed(1)}s`);
    }

    // Save completed generation bundle & candidate
    const bundle: BiscaWeightBundleJson = {
      bid: serializeFloatMlp(bidMlp),
      play: serializeFloatMlp(playMlp),
    };
    saveJsonAtomic(path.join(weightsDir, `gen${cfg.gen}.float.json`), bundle);
    saveJsonAtomic(path.join(candidatesDir, `gen${cfg.gen}.json`), {
      game: 'bisca',
      gen: cfg.gen,
      bid: quantizeMlp(bidMlp),
      play: quantizeMlp(playMlp),
    });

    completedGen = cfg.gen;
    saveTrainState(checkpointDir, {
      version: 2,
      game: 'bisca',
      hidden1,
      hidden2,
      completedGen,
    });

    if (cfg.gen >= 6) {
      const oldDir = path.join(shardsRoot, `g${cfg.gen - 5}`);
      try {
        fs.rmSync(oldDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  // SWA checkpoint: average last min(4, totalGens) bundles (bid and play separately)
  const swaBids: FloatMlp[] = [];
  const swaPlays: FloatMlp[] = [];
  const swaStart = Math.max(1, totalGens - 3);
  for (let g = swaStart; g <= totalGens; g++) {
    const b = loadJson<BiscaWeightBundleJson>(path.join(weightsDir, `gen${g}.float.json`));
    if (b?.bid && b?.play) {
      swaBids.push(deserializeFloatMlp(b.bid));
      swaPlays.push(deserializeFloatMlp(b.play));
    }
  }
  let finalGenCount = completedGen;
  if (swaBids.length >= 2) {
    const swaGen = totalGens + 1;
    const swaBid = averageFloatMlps(swaBids);
    const swaPlay = averageFloatMlps(swaPlays);
    assertMlpFinite(swaBid, `Bisca SWA BID gen${swaGen}`);
    assertMlpFinite(swaPlay, `Bisca SWA PLAY gen${swaGen}`);
    saveJsonAtomic(path.join(weightsDir, `gen${swaGen}.float.json`), {
      bid: serializeFloatMlp(swaBid),
      play: serializeFloatMlp(swaPlay),
    });
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'bisca',
      gen: swaGen,
      swa: true,
      bid: quantizeMlp(swaBid),
      play: quantizeMlp(swaPlay),
    });
    finalGenCount = swaGen;
    console.log(
      `[Bisca v3] Saved SWA candidate gen${swaGen} (avg of last ${swaBids.length} gens)`
    );
  }

  for (const tmp of [curBidTmp, curPlayTmp]) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Bisca v2] Completed ${completedGen}/${totalGens} generations -> ${candidatesDir}`);
}

const args = parseArgs(process.argv.slice(2));
if (args.worker === 'true') {
  runWorkerShard(args);
} else {
  runMaster(args).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
