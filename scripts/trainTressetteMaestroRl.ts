import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTressetteTrick,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  getNextTressettePlayerIndex,
  getTressetteCardThirds,
  getTressetteRankPower,
  playTressetteCard,
  type TressetteMatchState,
} from '../src/games/tressette/tressetteEngine';
import type { EngineSuit } from '../src/games/bisca/biscaEngine';
import {
  buildPublicKnowledge,
  canonicalizeBotHand,
  chooseTressetteBotPlay,
  getCurrentTrickState,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../src/games/tressette/tressetteAi';
import {
  buildTressetteBayesianProfile,
  sampleGuidedDeterminizedHands,
  scoreMaestroTerminalHand,
  simulateMaestroHandRollout,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  TRESSETTE_Q_TARGET_SCALE,
  TRESSETTE_Q_V4_DIM,
  decodeQuantizedMlp,
  extractAllTressetteQFeatureVectorsV4,
  scoreTressetteCandidatesWithQNet,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/tressette/tressetteRlFeatures';
import { TRESSETTE_Q_WEIGHTS } from '../src/games/tressette/tressetteRlWeights';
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

const SCRIPT_REL = 'scripts/trainTressetteMaestroRl.ts';
const TORCH_TRAINER = 'scripts/train/train_mlp_torch.py';

const Q_H1 = 256;
const Q_H2 = 256;
const Q_H3 = 128;

interface TressetteV4CandidateFile {
  game: 'tressette';
  version: 4;
  gen: number;
  swa?: boolean;
  q: QuantizedMlpWeights;
}

interface TressetteV4TrainState {
  version: 4;
  game: 'tressette';
  completedGen: number;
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

function createRandomTressetteHandState(rng: () => number): TressetteMatchState {
  // Balanced 4p + 6p distribution
  const rCount = rng();
  const playerCount =
    rCount < 0.42 ? 4 : rCount < 0.52 ? 5 : rCount < 0.88 ? 6 : rCount < 0.94 ? 7 : 8;
  const rTarget = rng();
  const targetScore = rTarget < 0.70 ? 71 : rTarget < 0.85 ? 51 : 101;
  const leggeIvanEnabled = rng() < 0.35;

  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Pirata${idx + 1}`,
    isBot: true,
  }));

  const state = createTressetteMatch(
    players,
    {
      targetScore,
      botDifficulty: 'maestro',
      botPersonalities: false,
      leggeIvanEnabled,
    },
    rng
  );

  const addScores = rng() < 0.55;
  const baseLevel = addScores ? Math.floor(rng() * Math.max(10, targetScore - 8)) : 0;
  const ivanUsed = leggeIvanEnabled && rng() < 0.25;

  return {
    ...state,
    leggeIvanUsed: ivanUsed,
    players: state.players.map((p) => ({
      ...p,
      score: addScores
        ? Math.min(targetScore - 2, Math.max(0, baseLevel + Math.floor((rng() - 0.5) * 26)))
        : 0,
    })),
  };
}

interface LoadedTressetteV4 {
  q: DecodedMlp;
}

function loadCandidate(filePath: string | undefined): LoadedTressetteV4 | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<TressetteV4CandidateFile>(filePath);
  if (!raw?.q) return null;
  return {
    q: decodeQuantizedMlp(raw.q),
  };
}

const SUITS_BY_IDX: readonly EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];

function createFastTressetteRolloutState(
  baseState: TressetteMatchState,
  actorIdx: number,
  worldHands: readonly (readonly FastCard[])[]
): TressetteMatchState {
  const players = baseState.players.map((pl, i) => ({
    ...pl,
    hand:
      i === actorIdx
        ? [...pl.hand]
        : worldHands[i].map((fc) => ({
            id: fc.id,
            suit: SUITS_BY_IDX[fc.suitIdx],
            rank: fc.rank,
          })),
  }));
  const knownVoidSuitsByPlayer: Record<string, EngineSuit[]> = {};
  if (baseState.knownVoidSuitsByPlayer) {
    for (const [k, v] of Object.entries(baseState.knownVoidSuitsByPlayer)) {
      knownVoidSuitsByPlayer[k] = v.slice();
    }
  }
  return {
    ...baseState,
    players,
    tableTrick: baseState.tableTrick.slice(),
    playedInRound: baseState.playedInRound.slice(),
    trickHistory: (baseState.trickHistory ?? []).map((t) => t.slice()),
    knownVoidSuitsByPlayer,
    history: [],
    awardEvents: [],
    premoves: [],
  };
}

function stepFastTressetteRollout(sim: TressetteMatchState, cardId: string): void {
  const n = sim.players.length;
  const pIdx = sim.turnIndex;
  const active = sim.players[pIdx];
  const rmIdx = active.hand.findIndex((c) => c.id === cardId);
  if (rmIdx < 0) {
    throw new Error(`Fast Tressette rollout: card ${cardId} not found in seat ${pIdx}`);
  }
  const [card] = active.hand.splice(rmIdx, 1);

  const prevTrickLen = sim.tableTrick.length;
  const leadSuitBefore = prevTrickLen > 0 ? sim.tableTrick[0].card.suit : null;

  sim.tableTrick.push({ playerId: active.id, card });
  sim.playedInRound.push(card);

  // Maintain exact public void deductions identical to playTressetteCard
  if (!sim.knownVoidSuitsByPlayer) sim.knownVoidSuitsByPlayer = {};
  const newlyRevealed: EngineSuit[] = [];
  if (sim.trickIndex === 0 && card.suit === 'bastoni') {
    newlyRevealed.push('denari', 'coppe', 'spade');
  }
  if (prevTrickLen > 0 && leadSuitBefore !== null) {
    if (card.suit !== leadSuitBefore && !(sim.trickIndex === 0 && leadSuitBefore === 'bastoni')) {
      newlyRevealed.push(leadSuitBefore);
    }
  }
  if (newlyRevealed.length > 0) {
    const prev = sim.knownVoidSuitsByPlayer[active.id] ?? [];
    for (let i = 0; i < newlyRevealed.length; i++) {
      if (!prev.includes(newlyRevealed[i])) prev.push(newlyRevealed[i]);
    }
    sim.knownVoidSuitsByPlayer[active.id] = prev;
  }

  if (sim.tableTrick.length < n) {
    sim.turnIndex = getNextTressettePlayerIndex(n, pIdx);
    return;
  }

  const leadSuit = sim.tableTrick[0].card.suit;
  let winPlay = sim.tableTrick[0];
  let winPower = getTressetteRankPower(winPlay.card.rank);
  let trickThirds = getTressetteCardThirds(winPlay.card);
  for (let i = 1; i < n; i++) {
    const tp = sim.tableTrick[i];
    trickThirds += getTressetteCardThirds(tp.card);
    if (tp.card.suit === leadSuit) {
      const pwr = getTressetteRankPower(tp.card.rank);
      if (pwr > winPower) {
        winPower = pwr;
        winPlay = tp;
      }
    }
  }
  const winnerIdx = sim.players.findIndex((p) => p.id === winPlay.playerId);
  sim.players[winnerIdx].tricksWon += 1;
  sim.players[winnerIdx].handThirds += trickThirds;
  if (!sim.trickHistory) sim.trickHistory = [];
  sim.trickHistory.push(sim.tableTrick.slice());
  sim.lastTrick = sim.tableTrick.slice();
  sim.tableTrick = [];
  sim.lastTrickWinnerId = winPlay.playerId;
  sim.trickIndex += 1;
  sim.leadPlayerIndex = winnerIdx;
  sim.turnIndex = winnerIdx;

  let anyLeft = false;
  for (let i = 0; i < n; i++) {
    if (sim.players[i].hand.length > 0) {
      anyLeft = true;
      break;
    }
  }
  if (!anyLeft) {
    sim.phase = 'ROUND_SUMMARY';
  }
}

function chooseFastTressetteQMove(
  sim: TressetteMatchState,
  pIdx: number,
  qNet: DecodedMlp
): string {
  const ordered = canonicalizeBotHand(sim.players[pIdx].hand);
  const legal = getLegalCardsForTressettePlay({
    hand: ordered,
    tableTrick: sim.tableTrick,
    trickIndex: sim.trickIndex,
  });
  if (legal.length <= 1) return legal[0].id;
  const rawInfo = buildPublicKnowledge(sim, pIdx);
  const profile = buildTressetteBayesianProfile(sim, rawInfo);
  const legalFast = legal.map(toFastCard);
  const qs = scoreTressetteCandidatesWithQNet(qNet, {
    state: sim,
    info: profile.enrichedInfo,
    profile,
    myHandFast: ordered.map(toFastCard),
    legalFast,
    trick: getCurrentTrickState(sim),
  });
  let best = 0;
  for (let k = 1; k < qs.length; k++) {
    if (qs[k] < qs[best]) best = k;
  }
  return legalFast[best].id;
}

function evalTressetteCounterfactualWorld(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  worldHands: FastCard[][],
  candidateFast: FastCard,
  activeQNet: DecodedMlp
): number {
  if (info.cardsLeftInHand <= 3) {
    return simulateMaestroHandRollout(state, info, worldHands, candidateFast, true);
  }
  const actorIdx = info.botIdx;
  const sim = createFastTressetteRolloutState(state, actorIdx, worldHands);
  stepFastTressetteRollout(sim, candidateFast.id);

  let guard = 80;
  while (guard-- > 0 && sim.phase === 'PLAYING') {
    const pIdx = sim.turnIndex;
    const pl = sim.players[pIdx];
    if (pIdx === actorIdx && pl.hand.length <= 3) {
      const fHands = sim.players.map((x) => canonicalizeBotHand(x.hand).map(toFastCard));
      const aInfo = buildPublicKnowledge(sim, actorIdx);
      const leg = getLegalCardsForTressettePlay({
        hand: canonicalizeBotHand(pl.hand),
        tableTrick: sim.tableTrick,
        trickIndex: sim.trickIndex,
      });
      let best = Infinity;
      for (let k = 0; k < leg.length; k++) {
        const pen = simulateMaestroHandRollout(sim, aInfo, fHands, toFastCard(leg[k]), true);
        if (pen < best) best = pen;
      }
      return best;
    }
    const cid = chooseFastTressetteQMove(sim, pIdx, activeQNet);
    stepFastTressetteRollout(sim, cid);
  }

  const n = sim.players.length;
  const termThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) termThirds[i] = sim.players[i].handThirds;
  const lastId = sim.lastTrickWinnerId ?? sim.players[0].id;
  const lastIdx = Math.max(
    0,
    sim.players.findIndex((p) => p.id === lastId)
  );
  return scoreMaestroTerminalHand(state, info, termThirds, lastIdx);
}

function runWorkerShard(args: Record<string, string>): void {
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const hands = Number(args.hands ?? '100');
  const worldsK = Math.max(1, Number(args.worlds ?? '2'));
  const outPath = args.out;
  if (!outPath) throw new Error('--out is required for --worker');

  const v3QNet = decodeQuantizedMlp(TRESSETTE_Q_WEIGHTS);
  const curCand = loadCandidate(args.curCandidate);
  const prevNet = curCand?.q ?? null;
  const activeQNet = prevNet ?? v3QNet;

  const leagueList: LoadedTressetteV4[] = [];
  if (args.leagueFiles) {
    for (const fp of args.leagueFiles.split(',')) {
      const c = loadCandidate(fp.trim());
      if (c) leagueList.push(c);
    }
  }

  const eps =
    totalGens <= 1 ? 0.08 : 0.08 - (0.06 * Math.min(gen - 1, totalGens - 1)) / (totalGens - 1);
  const rng = createSeededRng(1000003 * gen + 7919 * (shard + 1));

  const groups: DecisionGroup[] = [];

  for (let h = 0; h < hands; h++) {
    let state = createRandomTressetteHandState(rng);
    const n = state.players.length;
    const modeRoll = rng();
    // 55% self-play, 20% historical league (fallback v3 on Gen 1-2), 15% explicit v3, 10% Avanzato
    const isSelfPlay = modeRoll < 0.55;
    const useLeague = !isSelfPlay && modeRoll < 0.75;
    const useV3Opp = !isSelfPlay && !useLeague && modeRoll < 0.90;
    const vsAvanzato = !isSelfPlay && !useLeague && !useV3Opp;
    const leagueNet =
      useLeague && leagueList.length > 0
        ? leagueList[Math.floor(rng() * leagueList.length)].q
        : v3QNet;
    const heroIdx = Math.floor(rng() * n);
    const sampleModulo = 4;
    const sampleOffset = Math.floor(rng() * sampleModulo);

    let guard = 120;
    while (guard-- > 0 && state.phase === 'PLAYING') {
      const pIdx = state.turnIndex;
      const p = state.players[pIdx];
      if (p.hand.length === 0) break;

      const orderedHand = canonicalizeBotHand(p.hand);
      const legal = getLegalCardsForTressettePlay({
        hand: orderedHand,
        tableTrick: state.tableTrick,
        trickIndex: state.trickIndex,
      });

      if (legal.length <= 1) {
        state = playTressetteCard(state, p.id, legal[0].id);
        if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTressetteTrick(state);
        continue;
      }

      const rawInfo = buildPublicKnowledge(state, pIdx);
      const profile = buildTressetteBayesianProfile(state, rawInfo);
      const info = profile.enrichedInfo;
      const trick = getCurrentTrickState(state);
      const legalFast = legal.map(toFastCard);
      const myHandFast = orderedHand.map(toFastCard);

      const shouldSample =
        (state.trickIndex % sampleModulo === sampleOffset || info.cardsLeftInHand <= 3) &&
        (pIdx === heroIdx || (isSelfPlay && rng() < 0.16));

      let trajectoryChosenId: string | null = null;

      if (shouldSample) {
        const ctx = { state, info, profile, myHandFast, legalFast, trick };
        const featVecs = extractAllTressetteQFeatureVectorsV4(ctx);
        const m = legalFast.length;
        const flatFeats = new Float32Array(m * TRESSETTE_Q_V4_DIM);
        const targets = new Float32Array(m);

        // Sample purely from public Bayesian posterior (zero clairvoyant trueHands bias)
        const detWorlds: { fastHands: FastCard[][]; weight: number }[] = [];
        for (let w = 0; w < worldsK; w++) {
          const guided = sampleGuidedDeterminizedHands(state, info, profile, rng);
          detWorlds.push({ fastHands: guided.hands, weight: guided.weight });
        }

        let bestIdx = 0;
        let bestTarget = Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(featVecs[k], k * TRESSETTE_Q_V4_DIM);
          let wSum = 0;
          let pSum = 0;
          for (let w = 0; w < detWorlds.length; w++) {
            const dw = detWorlds[w];
            const pen = evalTressetteCounterfactualWorld(
              state,
              info,
              dw.fastHands,
              legalFast[k],
              activeQNet
            );
            pSum += pen * dw.weight;
            wSum += dw.weight;
          }
          const scaled = pSum / Math.max(1e-6, wSum) / TRESSETTE_Q_TARGET_SCALE;
          targets[k] = scaled;
          if (scaled < bestTarget) {
            bestTarget = scaled;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if (isSelfPlay || pIdx === heroIdx) {
          trajectoryChosenId =
            rng() < eps ? legalFast[Math.floor(rng() * m)].id : legalFast[bestIdx].id;
        }
      }

      if (!trajectoryChosenId) {
        if (vsAvanzato && pIdx !== heroIdx) {
          trajectoryChosenId = chooseTressetteBotPlay(state, p.id, 'difficile', rng).id;
        } else if (useV3Opp && pIdx !== heroIdx) {
          trajectoryChosenId =
            rng() < 0.02
              ? legalFast[Math.floor(rng() * legalFast.length)].id
              : chooseFastTressetteQMove(state, pIdx, v3QNet);
        } else if (useLeague && pIdx !== heroIdx) {
          trajectoryChosenId =
            rng() < 0.03
              ? legalFast[Math.floor(rng() * legalFast.length)].id
              : chooseFastTressetteQMove(state, pIdx, leagueNet);
        } else if (rng() < eps && pIdx === heroIdx) {
          trajectoryChosenId = legalFast[Math.floor(rng() * legalFast.length)].id;
        } else {
          const qScores = scoreTressetteCandidatesWithQNet(activeQNet, {
            state,
            info,
            profile,
            myHandFast,
            legalFast,
            trick,
          });
          let b = 0;
          for (let k = 1; k < legalFast.length; k++) if (qScores[k] < qScores[b]) b = k;
          trajectoryChosenId = legalFast[b].id;
        }
      }

      state = playTressetteCard(state, p.id, trajectoryChosenId);
      if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTressetteTrick(state);
    }
  }

  writeGroupsBinary(outPath, TRESSETTE_Q_V4_DIM, groups);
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
  const totalHands = args.hands ? Number(args.hands) : isSmoke ? 20 : 22000;
  const warmStartDir = args.warmStartDir ? path.resolve(args.warmStartDir) : '';
  const warmCandPath = warmStartDir ? path.join(warmStartDir, 'cand.json') : '';
  const warmQPt = warmStartDir ? path.join(warmStartDir, 'q.pt') : '';
  const hasWarmCand = Boolean(warmCandPath && fs.existsSync(warmCandPath));
  const hasWarmQPt = Boolean(warmQPt && fs.existsSync(warmQPt));
  const isWarmStart = hasWarmCand || hasWarmQPt;
  const checkpointDir = path.resolve(args.checkpointDir ?? '.train-runs/tressette');

  const weightsDir = path.join(checkpointDir, 'weights');
  const candidatesDir = path.join(checkpointDir, 'candidates');
  const shardsRoot = path.join(checkpointDir, 'shards');
  const statePath = path.join(checkpointDir, 'state.json');
  const donePath = path.join(checkpointDir, 'DONE');
  fs.mkdirSync(weightsDir, { recursive: true });
  fs.mkdirSync(candidatesDir, { recursive: true });
  fs.mkdirSync(shardsRoot, { recursive: true });

  const existing = loadJson<TressetteV4TrainState>(statePath);
  const completedGen = existing?.version === 4 ? existing.completedGen : 0;

  if (completedGen >= totalGens) {
    console.log(`[Tressette v4] Training già completo (${completedGen}/${totalGens} gen).`);
    if (!fs.existsSync(donePath)) fs.writeFileSync(donePath, `${completedGen}\n`, 'utf8');
    return;
  }

  const shardsPerGen = isSmoke ? Math.max(2, workers) : Math.max(1, workers * 2);
  console.log(
    `[Tressette v4] profile=${profile} trainer=${trainer} workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} hands=${totalHands} epochs=${epochs} dir=${checkpointDir}`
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

    const t0 = Date.now();
    console.log(
      `\n=== Tressette v4 Generation ${gen}/${totalGens} (${totalHands} hands, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
    );
    const perShard = Math.ceil(totalHands / shardsPerGen);
    const playShards: string[] = [];
    const tasks: (() => Promise<void>)[] = [];
    for (let s = 0; s < shardsPerGen; s++) {
      const sp = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
      playShards.push(sp);
      if (isShardValid(sp)) continue;
      const wArgs = [
        '--worker',
        `--gen=${gen}`,
        `--totalGens=${totalGens}`,
        `--shard=${s}`,
        `--hands=${perShard}`,
        `--worlds=${worlds}`,
        `--out=${sp}`,
      ];
      if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
      if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
      tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
    }
    if (tasks.length > 0) await runPool(tasks, workers);
    console.log(`  Data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    const qPt = path.join(weightsDir, `q_gen${gen}.pt`);
    const qJson = path.join(weightsDir, `q_gen${gen}.json`);

    const trainT0 = Date.now();
    if (trainer === 'torch') {
      const prevQPt =
        gen > 1
          ? path.join(weightsDir, `q_gen${gen - 1}.pt`)
          : hasWarmQPt
            ? warmQPt
            : '';
      const qReplay = buildReplayArg(shardsRoot, gen, 'play');
      await spawnPython(TORCH_TRAINER, [
        '--mode=groups',
        '--sense=min',
        `--shards=${playShards.join(',')}`,
        ...(qReplay ? [`--replay=${qReplay}`] : []),
        ...(prevQPt && fs.existsSync(prevQPt) ? [`--initPt=${prevQPt}`] : []),
        `--outPt=${qPt}`,
        `--outJson=${qJson}`,
        `--inputDim=${TRESSETTE_Q_V4_DIM}`,
        `--h1=${Q_H1}`, `--h2=${Q_H2}`, `--h3=${Q_H3}`,
        `--targetScale=${TRESSETTE_Q_TARGET_SCALE}`,
        `--epochs=${epochs}`,
        `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
        `--seed=${9100 + gen}`,
        `--threads=${workers}`,
      ]);
    } else {
      saveJsonAtomic(qJson, createSmokeQuantizedResMlp(TRESSETTE_Q_V4_DIM, 32, 32, 16, 9100 + gen));
    }
    console.log(`  Training Gen ${gen} completed in ${((Date.now() - trainT0) / 1000).toFixed(1)}s`);

    const cand: TressetteV4CandidateFile = {
      game: 'tressette',
      version: 4,
      gen,
      q: loadJson<QuantizedMlpWeights>(qJson)!,
    };
    saveJsonAtomic(path.join(candidatesDir, `gen${gen}.json`), cand);

    saveJsonAtomic(statePath, {
      version: 4,
      game: 'tressette',
      completedGen: gen,
    } satisfies TressetteV4TrainState);

    if (gen >= 7) {
      try {
        fs.rmSync(path.join(shardsRoot, `g${gen - 6}`), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  let finalGenCount = totalGens;
  if (trainer === 'torch' && totalGens >= 2) {
    const swaStart = Math.max(1, totalGens - 4);
    const swaGen = totalGens + 1;
    const qPts: string[] = [];
    for (let g = swaStart; g <= totalGens; g++) {
      qPts.push(path.join(weightsDir, `q_gen${g}.pt`));
    }
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${qPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `q_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `q_gen${swaGen}.json`)}`,
    ]);
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'tressette',
      version: 4,
      gen: swaGen,
      swa: true,
      q: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `q_gen${swaGen}.json`))!,
    } satisfies TressetteV4CandidateFile);
    finalGenCount = swaGen;
    console.log(`[Tressette v4] Saved SWA candidate gen${swaGen}`);
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Tressette v4] Completed ${totalGens}/${totalGens} generations -> ${candidatesDir}`);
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
