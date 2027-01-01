import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTrick,
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  submitDeclaration,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
} from '../src/games/bisca/biscaEngine';
import {
  buildSimBaseContext,
  buildUnseenWinProbTable,
  cardScore,
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  inferTableTrickUpperBounds,
  isAceDenari,
  listCandidateActions,
  sampleOpponentHandsAvanzato,
  scoreMatchAwareOutcome,
  sortHandAscInPlace,
  type SimCandidate,
} from '../src/games/bisca/biscaAi';
import {
  buildBiscaBayesianProfile,
  computeBiscaBayesianWorldWeight,
  solveBiscaExact2Card,
  type BiscaMaestroNets,
} from '../src/games/bisca/biscaMaestroAi';
import {
  MAESTRO_BID_V4_DIM,
  MAESTRO_BISCA_TARGET_SCALE,
  MAESTRO_PLAY_Q_V4_DIM,
  extractAllMaestroPlayQFeatureVectorsV4,
  extractMaestroBidFeaturesV4,
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNet,
  scoreMaestroPlayCandidatesWithQNetV4,
} from '../src/games/bisca/biscaMaestroRlFeatures';
import {
  MAESTRO_BID_WEIGHTS,
  MAESTRO_PLAY_Q_WEIGHTS,
} from '../src/games/bisca/biscaMaestroRlWeights';
import {
  decodeQuantizedMlp,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';
import {
  createSmokeQuantizedResMlp,
  defaultWorkers,
  isShardValid,
  loadJson,
  parseArgs,
  runPool,
  saveJsonAtomic,
  spawnPython,
  spawnTsxWorker,
  writeGroupsBinary,
  type DecisionGroup,
} from './lib/trainRuntime';

const SCRIPT_REL = 'scripts/trainBiscaMaestroRl.ts';
const TORCH_TRAINER = 'scripts/train/train_mlp_torch.py';

const BID_H1 = 256;
const BID_H2 = 256;
const BID_H3 = 128;
const PLAY_H1 = 256;
const PLAY_H2 = 256;
const PLAY_H3 = 128;

interface BiscaV4CandidateFile {
  game: 'bisca';
  version: 4;
  gen: number;
  swa?: boolean;
  bid: QuantizedMlpWeights;
  play: QuantizedMlpWeights;
}

interface BiscaV4TrainState {
  version: 4;
  game: 'bisca';
  completedGen: number;
  partial?: { gen: number; playDone?: boolean };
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
    rP < 0.42 ? 4 : rP < 0.54 ? 3 : rP < 0.66 ? 5 : rP < 0.88 ? 6 : rP < 0.93 ? 2 : rP < 0.97 ? 7 : 8;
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
      botDifficulty: 'maestro',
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

  const suits = ['denari', 'coppe', 'spade', 'bastoni'] as const;
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
  const deck: CardInstance[] = [];
  for (const s of suits) {
    for (const r of ranks) deck.push({ id: `${s}-${r}`, suit: s, rank: r });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  let ptr = 0;
  const dealtPlayers = state.players.map((pl) => {
    const rL = rng();
    const lives = rL < 0.22 ? 1 : rL < 0.50 ? Math.min(2, initialLives) : Math.max(1, Math.ceil(rng() * initialLives));
    const h = deck.slice(ptr, ptr + cardsCount);
    ptr += cardsCount;
    sortHandAscInPlace(h);
    return { ...pl, lives, hand: h, declaration: null, tricksWon: 0 };
  });

  return {
    ...state,
    roundSequence: seq,
    roundIndex: roundIdx,
    leggeIvanUsed: ivanUsed,
    players: dealtPlayers,
    phase: 'BIDDING',
    playedInRound: [],
    roundTrickHistory: [],
    tableTrick: [],
  };
}

function loadCandidateNets(filePath: string | undefined): BiscaMaestroNets | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<BiscaV4CandidateFile>(filePath);
  if (!raw?.bid || !raw?.play) return null;
  return {
    bid: decodeQuantizedMlp(raw.bid),
    play: decodeQuantizedMlp(raw.play),
  };
}

function createFastBiscaRolloutState(
  baseState: BiscaMatchState,
  botIdx: number,
  worldHands: readonly (readonly CardInstance[])[],
  overrideDecls?: readonly (number | null)[]
): BiscaMatchState {
  const players = baseState.players.map((pl, i) => ({
    ...pl,
    hand: i === botIdx ? [...pl.hand] : [...(worldHands[i] ?? pl.hand)],
    declaration: overrideDecls ? overrideDecls[i] : pl.declaration,
  }));
  return {
    ...baseState,
    players,
    tableTrick: baseState.tableTrick.slice(),
    playedInRound: (baseState.playedInRound ?? []).slice(),
    roundTrickHistory: (baseState.roundTrickHistory ?? []).map((t) => t.slice()),
    history: [],
    awardEvents: [],
    premoves: [],
  };
}

function stepFastBiscaRollout(
  sim: BiscaMatchState,
  card: CardInstance,
  aceChoice?: AceDenariChoice
): void {
  const n = sim.players.length;
  const pIdx = sim.turnIndex;
  const pl = sim.players[pIdx];
  const rmIdx = pl.hand.findIndex((c) => c.id === card.id);
  if (rmIdx < 0) {
    throw new Error(`Fast Bisca rollout: card ${card.id} not found in seat ${pIdx}`);
  }
  const [removed] = pl.hand.splice(rmIdx, 1);
  const played = {
    playerId: pl.id,
    card: removed,
    ...(aceChoice ? { aceChoice } : {}),
  };
  sim.tableTrick.push(played);
  if (!sim.playedInRound) sim.playedInRound = [];
  sim.playedInRound.push(removed);

  let activeTotal = 0;
  const eliminated: boolean[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const el = sim.players[i].eliminated;
    eliminated[i] = el;
    if (!el) activeTotal++;
  }

  if (sim.tableTrick.length < activeTotal) {
    sim.turnIndex = getNextAliveIdx(eliminated, pIdx);
    return;
  }

  let best = sim.tableTrick[0];
  let bestScore = cardScore(best.card, best.aceChoice ?? 'max');
  for (let i = 1; i < sim.tableTrick.length; i++) {
    const cand = sim.tableTrick[i];
    const sc = cardScore(cand.card, cand.aceChoice ?? 'max');
    if (sc > bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  const winnerIdx = sim.players.findIndex((p) => p.id === best.playerId);
  sim.players[winnerIdx].tricksWon += 1;
  if (!sim.roundTrickHistory) sim.roundTrickHistory = [];
  sim.roundTrickHistory.push(sim.tableTrick.slice());
  sim.tableTrick = [];
  sim.turnIndex = winnerIdx;
  sim.lastTrickWinnerId = best.playerId;

  let anyLeft = false;
  for (let i = 0; i < n; i++) {
    if (!eliminated[i] && sim.players[i].hand.length > 0) {
      anyLeft = true;
      break;
    }
  }
  if (!anyLeft) {
    sim.phase = 'ROUND_SUMMARY';
  }
}

function allAliveHandsAtMost2(sim: BiscaMatchState): boolean {
  for (let i = 0; i < sim.players.length; i++) {
    if (!sim.players[i].eliminated && sim.players[i].hand.length > 2) return false;
  }
  return true;
}

function chooseFastPlayMoveWithNet(
  sim: BiscaMatchState,
  pIdx: number,
  playNet: DecodedMlp
): SimCandidate {
  const bot = sim.players[pIdx];
  const candidates = listCandidateActions(bot.hand);
  if (candidates.length <= 1) return candidates[0];
  const unseenSorted = getUnseenCards(sim, bot.hand);
  const activeCount = Math.max(2, sim.players.filter((p) => !p.eliminated).length);
  const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
  let qVals: Float64Array;
  if (playNet.inputDim === MAESTRO_PLAY_Q_V4_DIM) {
    const profile = buildBiscaBayesianProfile(sim, pIdx);
    qVals = scoreMaestroPlayCandidatesWithQNetV4(
      playNet,
      sim,
      pIdx,
      candidates,
      unseenSorted,
      winProbTable,
      profile.upperBounds,
      profile
    );
  } else {
    const upperBounds = inferTableTrickUpperBounds(sim, pIdx);
    qVals = scoreMaestroPlayCandidatesWithQNet(
      playNet,
      sim,
      pIdx,
      candidates,
      unseenSorted,
      winProbTable,
      upperBounds
    );
  }
  let bestIdx = 0;
  for (let k = 1; k < qVals.length; k++) {
    if (qVals[k] > qVals[bestIdx]) bestIdx = k;
  }
  return candidates[bestIdx];
}

function scoreFastBiscaTerminal(
  sim: BiscaMatchState,
  evalBotIdx: number,
  decls: readonly number[],
  isBidding: boolean
): number {
  const ivanUnavailable = sim.leggeIvanUsed || sim.rules.initialLives <= 1;
  let oppLossSum = 0;
  let oppEliminations = 0;
  let oppDroppedToOne = 0;
  for (let i = 0; i < sim.players.length; i++) {
    const pl = sim.players[i];
    if (pl.eliminated || i === evalBotIdx) continue;
    const loss = Math.abs((decls[i] ?? 0) - pl.tricksWon);
    oppLossSum += loss;
    if (loss > 0) {
      const livesAfter = pl.lives - loss;
      if (livesAfter <= 0) {
        if (ivanUnavailable) oppEliminations += 1;
        else oppDroppedToOne += 1;
      } else if (livesAfter === 1 && pl.lives > 1) {
        oppDroppedToOne += 1;
      }
    }
  }
  return scoreMatchAwareOutcome(
    sim.players[evalBotIdx].tricksWon,
    decls[evalBotIdx] ?? 0,
    sim.players[evalBotIdx].lives,
    ivanUnavailable,
    oppLossSum,
    oppEliminations,
    oppDroppedToOne,
    isBidding
  );
}

function rolloutBiscaFromPlaying(
  sim: BiscaMatchState,
  evalBotIdx: number,
  decls: readonly number[],
  activeCount: number,
  activePlayNet: DecodedMlp,
  isBidding: boolean
): number {
  let guard = 80;
  while (guard-- > 0 && sim.phase === 'PLAYING') {
    if (activeCount <= 6 && allAliveHandsAtMost2(sim)) {
      const tScores = sim.tableTrick.map((t) => ({
        playerIdx: sim.players.findIndex((p) => p.id === t.playerId),
        score: cardScore(t.card, t.aceChoice ?? 'max'),
      }));
      return solveBiscaExact2Card(
        sim,
        evalBotIdx,
        sim.players.map((p) => p.hand),
        decls,
        sim.players.map((p) => p.tricksWon),
        tScores,
        sim.turnIndex,
        isBidding
      );
    }
    const mv = chooseFastPlayMoveWithNet(sim, sim.turnIndex, activePlayNet);
    stepFastBiscaRollout(sim, mv.card, mv.aceChoice);
  }
  return scoreFastBiscaTerminal(sim, evalBotIdx, decls, isBidding);
}

function chooseRolloutPlayMove(
  state: BiscaMatchState,
  pIdx: number,
  playNet: DecodedMlp,
  rng: () => number,
  eps: number
): SimCandidate {
  const candidates = listCandidateActions(state.players[pIdx].hand);
  if (candidates.length <= 1) return candidates[0];
  if (rng() < eps) return candidates[Math.floor(rng() * candidates.length)];
  return chooseFastPlayMoveWithNet(state, pIdx, playNet);
}

function chooseBidPolicyWithNet(
  state: BiscaMatchState,
  pIdx: number,
  bidNet: DecodedMlp,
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
  if (eps > 0 && rng() < eps) return legalBids[Math.floor(rng() * legalBids.length)];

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
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bestIdx]) bestIdx = i;
  return legalBids[bestIdx];
}

function evalBiscaPlayWorld(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  decls: number[],
  baseWon: number[],
  simBaseCtx: ReturnType<typeof buildSimBaseContext>,
  act: SimCandidate,
  activePlayNet: DecodedMlp
): number {
  const eliminatedFlags = simBaseCtx.eliminated;
  const activeCount = simBaseCtx.activeTotal;
  const cardsLeft = hands[botIdx].length;
  const nextAfterBot = getNextAliveIdx(eliminatedFlags, botIdx);

  if (cardsLeft <= 2 && activeCount <= 6) {
    const cHands = hands.map((h) => [...h]);
    const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
    if (rm >= 0) cHands[botIdx].splice(rm, 1);
    const tScores = simBaseCtx.baseTrickScores.slice();
    tScores.push({ playerIdx: botIdx, score: cardScore(act.card, act.aceChoice ?? 'max') });
    return solveBiscaExact2Card(state, botIdx, cHands, decls, baseWon, tScores, nextAfterBot, false);
  }

  const sim = createFastBiscaRolloutState(state, botIdx, hands, decls);
  stepFastBiscaRollout(sim, act.card, act.aceChoice);
  return rolloutBiscaFromPlaying(sim, botIdx, decls, activeCount, activePlayNet, false);
}

function evalBiscaBidWorld(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  candidateBid: number,
  cardsCount: number,
  activeCount: number,
  activeBidNet: DecodedMlp,
  activePlayNet: DecodedMlp,
  rng: () => number
): number {
  const sim = createFastBiscaRolloutState(state, botIdx, hands);
  const eliminated = sim.players.map((p) => p.eliminated);
  sim.players[botIdx].declaration = candidateBid;
  let allDeclared = sim.players.every((p) => p.eliminated || p.declaration !== null);
  let cursor = getNextAliveIdx(eliminated, botIdx);

  let bidGuard = 16;
  while (bidGuard-- > 0 && !allDeclared) {
    sim.turnIndex = cursor;
    const b = chooseBidPolicyWithNet(sim, cursor, activeBidNet, rng, 0);
    sim.players[cursor].declaration = b;
    allDeclared = sim.players.every((p) => p.eliminated || p.declaration !== null);
    if (!allDeclared) {
      cursor = getNextAliveIdx(eliminated, cursor);
    }
  }

  const decls = sim.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0));
  const firstPlayer = getNextAliveIdx(eliminated, sim.dealerIndex);
  sim.phase = 'PLAYING';
  sim.turnIndex = firstPlayer;

  if (cardsCount === 2 && activeCount <= 6) {
    const zeroWon = new Array<number>(sim.players.length).fill(0);
    return solveBiscaExact2Card(
      sim,
      botIdx,
      sim.players.map((p) => p.hand),
      decls,
      zeroWon,
      [],
      firstPlayer,
      true
    );
  }

  return rolloutBiscaFromPlaying(sim, botIdx, decls, activeCount, activePlayNet, true);
}

function runWorkerShard(args: Record<string, string>): void {
  const phase = args.phase as 'play' | 'bid';
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const rounds = Number(args.rounds ?? '100');
  const worldsK = Math.max(1, Number(args.worlds ?? '2'));
  const outPath = args.out;
  if (!outPath) throw new Error('--out is required for --worker');

  const v3BidNet = decodeQuantizedMlp(MAESTRO_BID_WEIGHTS);
  const v3PlayNet = decodeQuantizedMlp(MAESTRO_PLAY_Q_WEIGHTS);

  const curNets: BiscaMaestroNets | null = loadCandidateNets(args.curCandidate) ?? (
    args.playJson ? {} : null
  );
  if (curNets && args.playJson && fs.existsSync(args.playJson)) {
    const pRaw = loadJson<QuantizedMlpWeights>(args.playJson);
    if (pRaw) curNets.play = decodeQuantizedMlp(pRaw);
  }
  const activeBidNet = curNets?.bid ?? v3BidNet;
  const activePlayNet = curNets?.play ?? v3PlayNet;

  const leagueList: BiscaMaestroNets[] = [];
  if (args.leagueFiles) {
    for (const fp of args.leagueFiles.split(',')) {
      const n = loadCandidateNets(fp.trim());
      if (n) leagueList.push(n);
    }
  }

  const eps =
    totalGens <= 1 ? 0.08 : 0.08 - (0.06 * Math.min(gen - 1, totalGens - 1)) / (totalGens - 1);
  const rng = createSeededRng((phase === 'play' ? 2000003 : 3000017) * gen + 9973 * (shard + 1));

  const groups: DecisionGroup[] = [];

  for (let r = 0; r < rounds; r++) {
    let state = createRandomBiscaRoundState(rng);
    const n = state.players.length;
    const modeRoll = rng();
    // 55% self-play, 20% historical league (fallback v3 on Gen 1-2), 15% explicit v3, 10% Avanzato
    const isSelfPlay = modeRoll < 0.55;
    const useLeague = !isSelfPlay && modeRoll < 0.75;
    const useV3Opp = !isSelfPlay && !useLeague && modeRoll < 0.90;
    const vsAvanzato = !isSelfPlay && !useLeague && !useV3Opp;
    const leagueNets =
      useLeague && leagueList.length > 0
        ? leagueList[Math.floor(rng() * leagueList.length)]
        : { bid: v3BidNet, play: v3PlayNet };
    const heroIdx = Math.floor(rng() * n);
    const cardsCount = getCardsForCurrentRound(state);
    const sampleOffset = Math.floor(rng() * 2);

    // 1. BIDDING phase
    let bidGuard = 24;
    while (bidGuard-- > 0 && state.phase === 'BIDDING') {
      const pIdx = state.turnIndex;
      const bot = state.players[pIdx];
      const forbidden = getForbiddenBid(state, pIdx);
      const disallowZero = bot.hand.some(isAceDenari) && forbidden !== 1;
      const legalBids: number[] = [];
      for (let b = 0; b <= cardsCount; b++) {
        if (forbidden !== null && b === forbidden) continue;
        if (disallowZero && b === 0) continue;
        legalBids.push(b);
      }

      const shouldSampleBid =
        phase === 'bid' &&
        legalBids.length >= 2 &&
        (pIdx === heroIdx || (isSelfPlay && rng() < 0.15));

      let chosenBid: number | null = null;
      if (shouldSampleBid) {
        const eliminated = state.players.map((p) => p.eliminated);
        const actualLeadIdx = eliminated[state.leadPlayerIndex]
          ? getNextAliveIdx(eliminated, state.dealerIndex)
          : state.leadPlayerIndex;
        const seatOffset = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
        const unseenSorted = getUnseenCards(state, bot.hand);
        const activeCount = eliminated.filter((e) => !e).length;
        const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
        const profile = buildBiscaBayesianProfile(state, pIdx);

        const flatFeats = new Float32Array(legalBids.length * MAESTRO_BID_V4_DIM);
        const targets = new Float32Array(legalBids.length);
        // Sample purely from public Bayesian posterior (zero clairvoyant trueHands bias)
        const worlds: { hands: CardInstance[][]; weight: number }[] = [];
        for (let w = 0; w < worldsK; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, pIdx, unseenSorted, rng, profile.upperBounds);
          const ww = computeBiscaBayesianWorldWeight(
            state,
            pIdx,
            sampled.hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform,
            profile
          );
          worlds.push({ hands: sampled.hands, weight: ww });
        }

        let bestIdx = 0;
        let bestY = -Infinity;
        for (let k = 0; k < legalBids.length; k++) {
          const b = legalBids[k];
          const fVec = extractMaestroBidFeaturesV4({
            state,
            botIdx: pIdx,
            cardsCount,
            seatOffsetFromLeader: seatOffset,
            isDealer: pIdx === state.dealerIndex,
            forbidden,
            candidateBid: b,
            unseenPool: unseenSorted,
            winProbTable,
          });
          flatFeats.set(fVec, k * MAESTRO_BID_V4_DIM);

          let wSum = 0;
          let vSum = 0;
          for (const dw of worlds) {
            vSum +=
              evalBiscaBidWorld(
                state,
                pIdx,
                dw.hands,
                b,
                cardsCount,
                activeCount,
                activeBidNet,
                activePlayNet,
                rng
              ) * dw.weight;
            wSum += dw.weight;
          }
          const y = vSum / Math.max(1e-6, wSum) / MAESTRO_BISCA_TARGET_SCALE;
          targets[k] = y;
          if (y > bestY) {
            bestY = y;
            bestIdx = k;
          }
        }
        groups.push({ m: legalBids.length, features: flatFeats, targets });

        if (isSelfPlay || pIdx === heroIdx) {
          chosenBid = rng() < eps ? legalBids[Math.floor(rng() * legalBids.length)] : legalBids[bestIdx];
        }
      }

      if (chosenBid === null) {
        if (vsAvanzato && pIdx !== heroIdx) {
          chosenBid = chooseSmartBotDeclaration(state, bot.id, rng);
        } else if (useV3Opp && pIdx !== heroIdx) {
          chosenBid = chooseBidPolicyWithNet(state, pIdx, v3BidNet, rng, 0.02);
        } else if (useLeague && pIdx !== heroIdx) {
          chosenBid = chooseBidPolicyWithNet(state, pIdx, leagueNets.bid ?? v3BidNet, rng, 0.03);
        } else {
          chosenBid = chooseBidPolicyWithNet(state, pIdx, activeBidNet, rng, pIdx === heroIdx ? eps : 0);
        }
      }
      state = submitDeclaration(state, bot.id, chosenBid);
    }

    // 2. PLAYING phase
    let playGuard = 80;
    while (playGuard-- > 0 && state.phase === 'PLAYING') {
      const pIdx = state.turnIndex;
      const bot = state.players[pIdx];
      const candidates = listCandidateActions(bot.hand);
      if (candidates.length <= 1) {
        const only = candidates[0];
        state = playCard(state, bot.id, only.card.id, only.aceChoice);
        if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
        continue;
      }

      const cardsLeft = bot.hand.length;
      const shouldSamplePlay =
        phase === 'play' &&
        (cardsLeft % 2 === sampleOffset || cardsLeft <= 2) &&
        (pIdx === heroIdx || (isSelfPlay && rng() < 0.16));

      let chosen: { cardId: string; aceChoice?: 'max' | 'min' } | null = null;
      if (shouldSamplePlay) {
        const unseenSorted = getUnseenCards(state, bot.hand);
        const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
        const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
        const profile = buildBiscaBayesianProfile(state, pIdx);
        const featVecs = extractAllMaestroPlayQFeatureVectorsV4(
          state,
          pIdx,
          candidates,
          unseenSorted,
          winProbTable,
          profile.upperBounds,
          profile
        );

        const simBaseCtx = buildSimBaseContext(state);
        const baseWon = state.players.map((pl) => pl.tricksWon);
        const knownDecls = state.players.map((pl) => (pl.eliminated ? 0 : pl.declaration ?? 0));

        const flatFeats = new Float32Array(candidates.length * MAESTRO_PLAY_Q_V4_DIM);
        const targets = new Float32Array(candidates.length);
        // Sample purely from public Bayesian posterior (zero clairvoyant trueHands bias)
        const worlds: { hands: CardInstance[][]; weight: number }[] = [];
        for (let w = 0; w < worldsK; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, pIdx, unseenSorted, rng, profile.upperBounds);
          const ww = computeBiscaBayesianWorldWeight(
            state,
            pIdx,
            sampled.hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform,
            profile
          );
          worlds.push({ hands: sampled.hands, weight: ww });
        }

        let bestIdx = 0;
        let bestY = -Infinity;
        for (let k = 0; k < candidates.length; k++) {
          flatFeats.set(featVecs[k], k * MAESTRO_PLAY_Q_V4_DIM);
          const cand = candidates[k];
          let wSum = 0;
          let vSum = 0;
          for (const dw of worlds) {
            vSum +=
              evalBiscaPlayWorld(
                state,
                pIdx,
                dw.hands,
                knownDecls,
                baseWon,
                simBaseCtx,
                cand,
                activePlayNet
              ) * dw.weight;
            wSum += dw.weight;
          }
          const y = vSum / Math.max(1e-6, wSum) / MAESTRO_BISCA_TARGET_SCALE;
          targets[k] = y;
          if (y > bestY) {
            bestY = y;
            bestIdx = k;
          }
        }
        groups.push({ m: candidates.length, features: flatFeats, targets });

        if (isSelfPlay || pIdx === heroIdx) {
          const pick = rng() < eps ? candidates[Math.floor(rng() * candidates.length)] : candidates[bestIdx];
          chosen = { cardId: pick.card.id, aceChoice: pick.aceChoice };
        }
      }

      if (!chosen) {
        if (vsAvanzato && pIdx !== heroIdx) {
          chosen = chooseSmartBotPlay(state, bot.id);
        } else if (useV3Opp && pIdx !== heroIdx) {
          const mv = chooseRolloutPlayMove(state, pIdx, v3PlayNet, rng, 0.02);
          chosen = { cardId: mv.card.id, aceChoice: mv.aceChoice };
        } else if (useLeague && pIdx !== heroIdx) {
          const mv = chooseRolloutPlayMove(state, pIdx, leagueNets.play ?? v3PlayNet, rng, 0.03);
          chosen = { cardId: mv.card.id, aceChoice: mv.aceChoice };
        } else {
          const mv = chooseRolloutPlayMove(state, pIdx, activePlayNet, rng, pIdx === heroIdx ? eps : 0);
          chosen = { cardId: mv.card.id, aceChoice: mv.aceChoice };
        }
      }
      state = playCard(state, bot.id, chosen.cardId, chosen.aceChoice);
      if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
    }
  }

  writeGroupsBinary(outPath, phase === 'play' ? MAESTRO_PLAY_Q_V4_DIM : MAESTRO_BID_V4_DIM, groups);
}

function buildReplayArg(shardsRoot: string, gen: number, prefix: string): string {
  const replayFracs = [0.40, 0.25, 0.16, 0.11, 0.08];
  const parts: string[] = [];
  for (let off = 1; off <= replayFracs.length; off++) {
    const rg = gen - off;
    if (rg < 1) break;
    const dir = path.join(shardsRoot, `g${rg}`);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`${prefix}_s`) && f.endsWith('.bin') && isShardValid(path.join(dir, f))) {
        parts.push(`${path.join(dir, f)}:${replayFracs[off - 1]}`);
      }
    }
  }
  return parts.join(',');
}

async function runMaster(args: Record<string, string>): Promise<void> {
  const profile = (args.profile === 'smoke' ? 'smoke' : 'cloud') as 'smoke' | 'cloud';
  const trainer = (args.trainer === 'ts' ? 'ts' : 'torch') as 'torch' | 'ts';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const totalGens = args.generations ? Number(args.generations) : isSmoke ? 1 : 14;
  const worlds = args.worlds ? Number(args.worlds) : isSmoke ? 2 : 28;
  const epochs = args.epochs ? Number(args.epochs) : isSmoke ? 2 : 16;
  const playRounds = args.rounds ? Number(args.rounds) : isSmoke ? 24 : 24000;
  const bidRounds = args.rounds ? Number(args.rounds) : isSmoke ? 24 : 24000;
  const warmStartDir = args.warmStartDir ? path.resolve(args.warmStartDir) : '';
  const warmCandPath = warmStartDir ? path.join(warmStartDir, 'cand.json') : '';
  const warmPlayPt = warmStartDir ? path.join(warmStartDir, 'play.pt') : '';
  const warmBidPt = warmStartDir ? path.join(warmStartDir, 'bid.pt') : '';
  const hasWarmCand = Boolean(warmCandPath && fs.existsSync(warmCandPath));
  const hasWarmPlayPt = Boolean(warmPlayPt && fs.existsSync(warmPlayPt));
  const hasWarmBidPt = Boolean(warmBidPt && fs.existsSync(warmBidPt));
  const isWarmStart = hasWarmCand || hasWarmPlayPt || hasWarmBidPt;
  const checkpointDir = path.resolve(args.checkpointDir ?? '.train-runs/bisca');

  const weightsDir = path.join(checkpointDir, 'weights');
  const candidatesDir = path.join(checkpointDir, 'candidates');
  const shardsRoot = path.join(checkpointDir, 'shards');
  const statePath = path.join(checkpointDir, 'state.json');
  const donePath = path.join(checkpointDir, 'DONE');
  fs.mkdirSync(weightsDir, { recursive: true });
  fs.mkdirSync(candidatesDir, { recursive: true });
  fs.mkdirSync(shardsRoot, { recursive: true });

  const existing = loadJson<BiscaV4TrainState>(statePath);
  let completedGen = existing?.version === 4 ? existing.completedGen : 0;
  let resumePartial = existing?.version === 4 ? existing.partial : undefined;

  if (completedGen >= totalGens) {
    console.log(`[Bisca v4] Training già completo (${completedGen}/${totalGens} gen).`);
    if (!fs.existsSync(donePath)) fs.writeFileSync(donePath, `${completedGen}\n`, 'utf8');
    return;
  }

  const shardsPerGen = isSmoke ? Math.max(2, workers) : Math.max(1, workers * 2);
  console.log(
    `[Bisca v4] profile=${profile} trainer=${trainer} workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} rounds=${playRounds}/${bidRounds} epochs=${epochs} dir=${checkpointDir}`
  );

  for (let gen = completedGen + 1; gen <= totalGens; gen++) {
    const frac = totalGens <= 1 ? 0 : Math.min(1, (gen - 1) / Math.max(1, totalGens - 1));
    const lrScale = isWarmStart ? 0.65 : 1.0;
    const lrMax = 1.2e-3 * lrScale * Math.pow(2.0e-4 / 1.2e-3, frac);
    const lrMin = lrMax / 16;

    const genShardDir = path.join(shardsRoot, `g${gen}`);
    fs.mkdirSync(genShardDir, { recursive: true });
    const prevCand =
      gen > 1
        ? path.join(candidatesDir, `gen${gen - 1}.json`)
        : hasWarmCand
          ? warmCandPath
          : undefined;
    const leagueFiles: string[] = [];
    if (hasWarmCand) leagueFiles.push(warmCandPath);
    for (let j = Math.max(1, gen - 5); j <= gen - 2; j++) {
      const fp = path.join(candidatesDir, `gen${j}.json`);
      if (fs.existsSync(fp)) leagueFiles.push(fp);
    }

    const skipPlay = resumePartial?.gen === gen && resumePartial?.playDone;
    resumePartial = undefined;

    const playShards: string[] = [];
    const bidShards: string[] = [];

    if (!skipPlay) {
      const t0 = Date.now();
      console.log(
        `\n=== Bisca v4 PLAY Generation ${gen}/${totalGens} (${playRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(playRounds / shardsPerGen);
      const tasks: (() => Promise<void>)[] = [];
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
        playShards.push(sp);
        if (isShardValid(sp)) continue;
        const wArgs = [
          '--worker',
          '--phase=play',
          `--gen=${gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
        ];
        if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
        if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      console.log(`  Play data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

      const playPt = path.join(weightsDir, `play_gen${gen}.pt`);
      const playJson = path.join(weightsDir, `play_gen${gen}.json`);

      const playTrainT0 = Date.now();
      if (trainer === 'torch') {
        const prevPlayPt =
          gen > 1
            ? path.join(weightsDir, `play_gen${gen - 1}.pt`)
            : hasWarmPlayPt
              ? warmPlayPt
              : '';
        const pReplay = buildReplayArg(shardsRoot, gen, 'play');
        await spawnPython(TORCH_TRAINER, [
          '--mode=groups',
          '--sense=max',
          `--shards=${playShards.join(',')}`,
          ...(pReplay ? [`--replay=${pReplay}`] : []),
          ...(prevPlayPt && fs.existsSync(prevPlayPt) ? [`--initPt=${prevPlayPt}`] : []),
          `--outPt=${playPt}`,
          `--outJson=${playJson}`,
          `--inputDim=${MAESTRO_PLAY_Q_V4_DIM}`,
          `--h1=${PLAY_H1}`, `--h2=${PLAY_H2}`, `--h3=${PLAY_H3}`,
          `--targetScale=${MAESTRO_BISCA_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
          `--seed=${3100 + gen}`,
          `--threads=${workers}`,
        ]);
      } else {
        saveJsonAtomic(playJson, createSmokeQuantizedResMlp(MAESTRO_PLAY_Q_V4_DIM, 32, 32, 16, 3100 + gen));
      }
      console.log(`  Play training Gen ${gen} completed in ${((Date.now() - playTrainT0) / 1000).toFixed(1)}s`);

      saveJsonAtomic(statePath, {
        version: 4,
        game: 'bisca',
        completedGen,
        partial: { gen, playDone: true },
      } satisfies BiscaV4TrainState);
    }

    // BID phase
    {
      const t0 = Date.now();
      console.log(
        `\n=== Bisca v4 BID Generation ${gen}/${totalGens} (${bidRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(bidRounds / shardsPerGen);
      const tasks: (() => Promise<void>)[] = [];
      const genPlayJson = path.join(weightsDir, `play_gen${gen}.json`);
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `bid_s${String(s).padStart(3, '0')}.bin`);
        bidShards.push(sp);
        if (isShardValid(sp)) continue;
        const wArgs = [
          '--worker',
          '--phase=bid',
          `--gen=${gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
        ];
        if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
        if (fs.existsSync(genPlayJson)) wArgs.push(`--playJson=${genPlayJson}`);
        if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      console.log(`  Bid data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

      const bidPt = path.join(weightsDir, `bid_gen${gen}.pt`);
      const bidJson = path.join(weightsDir, `bid_gen${gen}.json`);
      const bidTrainT0 = Date.now();
      if (trainer === 'torch') {
        const prevBidPt =
          gen > 1
            ? path.join(weightsDir, `bid_gen${gen - 1}.pt`)
            : hasWarmBidPt
              ? warmBidPt
              : '';
        const bReplay = buildReplayArg(shardsRoot, gen, 'bid');
        await spawnPython(TORCH_TRAINER, [
          '--mode=groups',
          '--sense=max',
          `--shards=${bidShards.join(',')}`,
          ...(bReplay ? [`--replay=${bReplay}`] : []),
          ...(prevBidPt && fs.existsSync(prevBidPt) ? [`--initPt=${prevBidPt}`] : []),
          `--outPt=${bidPt}`,
          `--outJson=${bidJson}`,
          `--inputDim=${MAESTRO_BID_V4_DIM}`,
          `--h1=${BID_H1}`, `--h2=${BID_H2}`, `--h3=${BID_H3}`,
          `--targetScale=${MAESTRO_BISCA_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
          `--seed=${4100 + gen}`,
          `--threads=${workers}`,
        ]);
      } else {
        saveJsonAtomic(bidJson, createSmokeQuantizedResMlp(MAESTRO_BID_V4_DIM, 32, 32, 16, 4100 + gen));
      }
      console.log(`  Bid training Gen ${gen} completed in ${((Date.now() - bidTrainT0) / 1000).toFixed(1)}s`);
    }

    const cand: BiscaV4CandidateFile = {
      game: 'bisca',
      version: 4,
      gen,
      bid: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `bid_gen${gen}.json`))!,
      play: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `play_gen${gen}.json`))!,
    };
    saveJsonAtomic(path.join(candidatesDir, `gen${gen}.json`), cand);

    completedGen = gen;
    saveJsonAtomic(statePath, {
      version: 4,
      game: 'bisca',
      completedGen,
    } satisfies BiscaV4TrainState);

    if (gen >= 7) {
      try {
        fs.rmSync(path.join(shardsRoot, `g${gen - 6}`), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // SWA over last min(5, totalGens)
  let finalGenCount = completedGen;
  if (trainer === 'torch' && totalGens >= 2) {
    const swaStart = Math.max(1, totalGens - 4);
    const swaGen = totalGens + 1;
    const bidPts: string[] = [];
    const playPts: string[] = [];
    for (let g = swaStart; g <= totalGens; g++) {
      bidPts.push(path.join(weightsDir, `bid_gen${g}.pt`));
      playPts.push(path.join(weightsDir, `play_gen${g}.pt`));
    }
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${bidPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `bid_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `bid_gen${swaGen}.json`)}`,
    ]);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${playPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `play_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `play_gen${swaGen}.json`)}`,
    ]);
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'bisca',
      version: 4,
      gen: swaGen,
      swa: true,
      bid: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `bid_gen${swaGen}.json`))!,
      play: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `play_gen${swaGen}.json`))!,
    } satisfies BiscaV4CandidateFile);
    finalGenCount = swaGen;
    console.log(`[Bisca v4] Saved SWA candidate gen${swaGen}`);
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Bisca v4] Completed ${completedGen}/${totalGens} generations -> ${candidatesDir}`);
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
