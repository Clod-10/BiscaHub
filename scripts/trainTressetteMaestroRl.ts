import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTressetteTrick,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  playTressetteCard,
  type TressetteMatchState,
} from '../src/games/tressette/tressetteEngine';
import {
  buildPublicKnowledge,
  canonicalizeBotHand,
  chooseTressetteBotPlay,
  getCurrentTrickState,
  pickExactPenultimateLastOpponentCard,
  pickFastRolloutCard,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../src/games/tressette/tressetteAi';
import {
  advanceMaestroTrick1ToEnd,
  buildTressetteBayesianProfile,
  chooseTressetteMaestroPlay,
  sampleGuidedDeterminizedHands,
  scoreMaestroTerminalHand,
  simulateMaestroHandRollout,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  TRESSETTE_Q_TARGET_SCALE,
  TRESSETTE_Q_V4_DIM,
  TRESSETTE_WORLD_VALUE_V4_DIM,
  decodeQuantizedMlp,
  extractAllTressetteQFeatureVectorsV4,
  extractTressetteWorldValueFeatures,
  scoreTressetteCandidatesWithQNetV4,
  scoreTressetteWorldValue,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/tressette/tressetteRlFeatures';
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
  writeScalarSamplesBinary,
  type DecisionGroup,
} from './lib/trainRuntime';

const SCRIPT_REL = 'scripts/trainTressetteMaestroRl.ts';
const TORCH_TRAINER = 'scripts/train/train_mlp_torch.py';

const Q_H1 = 384;
const Q_H2 = 384;
const Q_H3 = 128;
const WVAL_H1 = 256;
const WVAL_H2 = 256;
const WVAL_H3 = 128;

interface TressetteV4CandidateFile {
  game: 'tressette';
  version: 4;
  gen: number;
  swa?: boolean;
  q: QuantizedMlpWeights;
  worldValue: QuantizedMlpWeights;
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
  worldValue?: DecodedMlp;
}

function loadCandidate(filePath: string | undefined): LoadedTressetteV4 | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<TressetteV4CandidateFile>(filePath);
  if (!raw?.q) return null;
  return {
    q: decodeQuantizedMlp(raw.q),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function rolloutCounterfactualTerminalPenalty(
  startState: TressetteMatchState,
  actorIdx: number,
  actorInfo: PublicTableKnowledge,
  candidateCardId: string,
  qNet: DecodedMlp | null,
  rng: () => number
): number {
  let sim = playTressetteCard(startState, startState.players[actorIdx].id, candidateCardId);
  if (sim.phase === 'TRICK_COMPLETE') sim = advanceAfterTressetteTrick(sim);

  let guard = 100;
  while (guard-- > 0 && sim.phase === 'PLAYING') {
    const pIdx = sim.turnIndex;
    const p = sim.players[pIdx];
    if (p.hand.length === 0) break;

    // Exact endgame solver for actor when <= 3 cards left!
    if (pIdx === actorIdx && p.hand.length <= 3) {
      const pInfo = buildPublicKnowledge(sim, actorIdx);
      const trueHands = sim.players.map((pl) => canonicalizeBotHand(pl.hand).map(toFastCard));
      const legal = getLegalCardsForTressettePlay({
        hand: canonicalizeBotHand(p.hand),
        tableTrick: sim.tableTrick,
        trickIndex: sim.trickIndex,
      }).map(toFastCard);
      let bestPen = Infinity;
      for (const fc of legal) {
        const pen = simulateMaestroHandRollout(sim, pInfo, trueHands, fc, true);
        if (pen < bestPen) bestPen = pen;
      }
      return bestPen;
    }

    const orderedHand = canonicalizeBotHand(p.hand);
    const legal = getLegalCardsForTressettePlay({
      hand: orderedHand,
      tableTrick: sim.tableTrick,
      trickIndex: sim.trickIndex,
    });

    let chosenId = legal[0]?.id ?? p.hand[0].id;
    if (legal.length > 1) {
      if (p.hand.length >= 3 && qNet && qNet.inputDim === TRESSETTE_Q_V4_DIM) {
        const pInfo = buildPublicKnowledge(sim, pIdx);
        const pProfile = buildTressetteBayesianProfile(sim, pInfo);
        const legalFast = legal.map(toFastCard);
        const qVals = scoreTressetteCandidatesWithQNetV4(qNet, {
          state: sim,
          info: pProfile.enrichedInfo,
          profile: pProfile,
          myHandFast: orderedHand.map(toFastCard),
          legalFast,
          trick: getCurrentTrickState(sim),
        });
        let bestIdx = 0;
        for (let k = 1; k < qVals.length; k++) if (qVals[k] < qVals[bestIdx]) bestIdx = k;
        chosenId = legalFast[bestIdx].id;
      } else {
        const pInfo = buildPublicKnowledge(sim, pIdx);
        const fastHands = sim.players.map((pl) => canonicalizeBotHand(pl.hand).map(toFastCard));
        const handThirds = new Int32Array(sim.players.map((pl) => pl.handThirds));
        const trick = getCurrentTrickState(sim);
        const remAfter = sim.players.length - 1 - sim.tableTrick.length;
        const pickPos =
          fastHands[pIdx].length === 2 && remAfter === 0
            ? pickExactPenultimateLastOpponentCard(
                fastHands,
                handThirds,
                pIdx,
                trick ? trick.leadSuitIdx : -1,
                trick ? trick.winningPower : -1,
                trick ? trick.winningPlayerIdx : -1,
                trick ? trick.trickThirds : 0,
                sim.trickIndex,
                sim.players.length
              )
            : pickFastRolloutCard(
                fastHands[pIdx],
                pIdx,
                trick ? trick.leadSuitIdx : -1,
                trick ? trick.winningPower : -1,
                sim.trickIndex,
                remAfter,
                trick ? trick.trickThirds : 0,
                pInfo.assoBastoniUnseen || pInfo.assoBastoniInMyHand,
                handThirds,
                sim.players.length
              );
        chosenId = fastHands[pIdx][pickPos].id;
      }
    }

    sim = playTressetteCard(sim, p.id, chosenId);
    if (sim.phase === 'TRICK_COMPLETE') sim = advanceAfterTressetteTrick(sim);
  }

  void rng;
  const n = sim.players.length;
  const termThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) termThirds[i] = sim.players[i].handThirds;
  const lastWinnerId =
    sim.lastTrickWinnerId ??
    (sim.history.length > 0 ? sim.history[sim.history.length - 1].lastTrickWinnerId : sim.players[0].id);
  const lastWinnerIdx = Math.max(
    0,
    sim.players.findIndex((p) => p.id === lastWinnerId)
  );
  return scoreMaestroTerminalHand(startState, actorInfo, termThirds, lastWinnerIdx);
}

function runWorkerShard(args: Record<string, string>): void {
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const hands = Number(args.hands ?? '100');
  const worldsK = Math.max(1, Number(args.worlds ?? '2'));
  const outPath = args.out;
  const wvalOutPath = args.wvalOut;
  if (!outPath) throw new Error('--out is required for --worker');

  const curCand = loadCandidate(args.curCandidate);
  const prevNet = curCand?.q ?? null;
  const worldValueNet = curCand?.worldValue ?? null;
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
  const wvalFeats: Float32Array[] = [];
  const wvalTargets: number[] = [];

  for (let h = 0; h < hands; h++) {
    let state = createRandomTressetteHandState(rng);
    const baseStateForScoring = state;
    const n = state.players.length;
    const modeRoll = rng();
    const useSearchSelf = modeRoll < 0.45;
    const useLeague = !useSearchSelf && modeRoll < 0.70 && leagueList.length > 0;
    const vsAvanzato = !useSearchSelf && !useLeague;
    const leagueCand = useLeague ? leagueList[Math.floor(rng() * leagueList.length)] : null;
    const heroIdx = Math.floor(rng() * n);
    const sampleModulo = 3;
    const sampleOffset = Math.floor(rng() * sampleModulo);

    const pendingSnapshots: { pIdx: number; info: PublicTableKnowledge; feat: Float32Array }[] = [];
    let lastSnapshotTrick = -1;

    let guard = 120;
    while (guard-- > 0 && state.phase === 'PLAYING') {
      if (
        wvalOutPath &&
        state.tableTrick.length === 0 &&
        state.trickIndex !== lastSnapshotTrick &&
        state.players[state.turnIndex].hand.length >= 2 &&
        state.players[state.turnIndex].hand.length <= 9
      ) {
        lastSnapshotTrick = state.trickIndex;
        const fastHands = state.players.map((pl) => canonicalizeBotHand(pl.hand).map(toFastCard));
        const handThirds = new Int32Array(state.players.map((pl) => pl.handThirds));
        for (let i = 0; i < n; i++) {
          const pInfo = buildPublicKnowledge(state, i);
          const assoOut = pInfo.assoBastoniUnseen || pInfo.assoBastoniInMyHand;
          pendingSnapshots.push({
            pIdx: i,
            info: pInfo,
            feat: extractTressetteWorldValueFeatures(
              state,
              pInfo,
              fastHands,
              handThirds,
              state.turnIndex,
              assoOut
            ),
          });
        }
      }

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
        state.trickIndex % sampleModulo === sampleOffset &&
        (pIdx === heroIdx || (useSearchSelf && rng() < 0.25));

      let trajectoryChosenId: string | null = null;

      if (shouldSample) {
        const ctx = { state, info, profile, myHandFast, legalFast, trick };
        const featVecs = extractAllTressetteQFeatureVectorsV4(ctx);
        const m = legalFast.length;
        const flatFeats = new Float32Array(m * TRESSETTE_Q_V4_DIM);
        const targets = new Float32Array(m);

        const cardById = new Map<string, (typeof p.hand)[number]>();
        for (const pl of state.players) {
          for (const c of pl.hand) cardById.set(c.id, c);
        }

        const detWorlds: { state: TressetteMatchState; fastHands: FastCard[][]; weight: number }[] = [];
        for (let w = 0; w < worldsK - 1; w++) {
          const guided = sampleGuidedDeterminizedHands(state, info, profile, rng);
          const worldState: TressetteMatchState = {
            ...state,
            players: state.players.map((pl, i) =>
              i === pIdx ? pl : { ...pl, hand: guided.hands[i].map((fc) => cardById.get(fc.id)!) }
            ),
          };
          detWorlds.push({ state: worldState, fastHands: guided.hands, weight: guided.weight });
        }

        const useDistillVLeaf =
          worldValueNet !== null &&
          gen >= 2 &&
          info.cardsLeftInHand >= 4 &&
          rng() < 0.20;

        let bestIdx = 0;
        let bestTarget = Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(featVecs[k], k * TRESSETTE_Q_V4_DIM);
          const truePen = rolloutCounterfactualTerminalPenalty(
            state,
            pIdx,
            info,
            legalFast[k].id,
            prevNet,
            rng
          );
          let wSum = 1.0;
          let pSum = truePen;
          for (let w = 0; w < detWorlds.length; w++) {
            const dw = detWorlds[w];
            let pen: number;
            if (useDistillVLeaf && worldValueNet) {
              const afterT1 = advanceMaestroTrick1ToEnd(state, info, dw.fastHands, legalFast[k]);
              const vLeaf = scoreTressetteWorldValue(
                worldValueNet,
                state,
                info,
                afterT1.hands,
                afterT1.handThirds,
                afterT1.winnerIdx,
                afterT1.assoBastoniOut
              );
              const rPen = rolloutCounterfactualTerminalPenalty(
                dw.state,
                pIdx,
                info,
                legalFast[k].id,
                prevNet,
                rng
              );
              pen = 0.5 * vLeaf + 0.5 * rPen;
            } else {
              pen = rolloutCounterfactualTerminalPenalty(
                dw.state,
                pIdx,
                info,
                legalFast[k].id,
                prevNet,
                rng
              );
            }
            pSum += pen * dw.weight;
            wSum += dw.weight;
          }
          const scaled = pSum / wSum / TRESSETTE_Q_TARGET_SCALE;
          targets[k] = scaled;
          if (scaled < bestTarget) {
            bestTarget = scaled;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if (useSearchSelf && pIdx === heroIdx && rng() < 0.40) {
          trajectoryChosenId = chooseTressetteMaestroPlay(
            state,
            p.id,
            rng,
            prevNet
              ? {
                  qNet: prevNet,
                  worldValueNet: worldValueNet ?? undefined,
                  workerBudgetMs: 5,
                  workerStage1Scale: 0.45,
                  workerPly2Target: 16,
                }
              : undefined
          ).id;
        } else if (rng() < eps && pIdx === heroIdx) {
          trajectoryChosenId = legalFast[Math.floor(rng() * m)].id;
        } else if (prevNet) {
          const qScores = scoreTressetteCandidatesWithQNetV4(prevNet, ctx);
          let b = 0;
          for (let k = 1; k < m; k++) if (qScores[k] < qScores[b]) b = k;
          trajectoryChosenId = legalFast[b].id;
        } else {
          trajectoryChosenId = legalFast[bestIdx].id;
        }
      }

      if (!trajectoryChosenId) {
        if (useLeague && leagueCand && pIdx !== heroIdx) {
          trajectoryChosenId = chooseTressetteMaestroPlay(state, p.id, rng, {
            qNet: leagueCand.q,
            worldValueNet: leagueCand.worldValue,
            workerBudgetMs: 4,
            workerStage1Scale: 0.4,
          }).id;
        } else if (vsAvanzato && pIdx !== heroIdx) {
          trajectoryChosenId = chooseTressetteBotPlay(state, p.id, 'difficile', rng).id;
        } else if (useSearchSelf && pIdx === heroIdx && rng() < 0.40) {
          trajectoryChosenId = chooseTressetteMaestroPlay(
            state,
            p.id,
            rng,
            prevNet
              ? {
                  qNet: prevNet,
                  worldValueNet: worldValueNet ?? undefined,
                  workerBudgetMs: 5,
                  workerStage1Scale: 0.45,
                  workerPly2Target: 16,
                }
              : undefined
          ).id;
        } else if (rng() < eps && pIdx === heroIdx) {
          trajectoryChosenId = legalFast[Math.floor(rng() * legalFast.length)].id;
        } else if (prevNet && orderedHand.length >= 3) {
          const qScores = scoreTressetteCandidatesWithQNetV4(prevNet, {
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
        } else {
          trajectoryChosenId = chooseTressetteMaestroPlay(state, p.id, rng).id;
        }
      }

      state = playTressetteCard(state, p.id, trajectoryChosenId);
      if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTressetteTrick(state);
    }

    if (wvalOutPath && pendingSnapshots.length > 0) {
      const termThirds = new Int32Array(state.players.map((pl) => pl.handThirds));
      const lastWinnerId =
        state.lastTrickWinnerId ??
        (state.history.length > 0
          ? state.history[state.history.length - 1].lastTrickWinnerId
          : state.players[0].id);
      const lastWinnerIdx = Math.max(
        0,
        state.players.findIndex((pl) => pl.id === lastWinnerId)
      );
      for (const snap of pendingSnapshots) {
        const pen = scoreMaestroTerminalHand(baseStateForScoring, snap.info, termThirds, lastWinnerIdx);
        wvalFeats.push(snap.feat);
        wvalTargets.push(pen / TRESSETTE_Q_TARGET_SCALE);
      }
    }
  }

  writeGroupsBinary(outPath, TRESSETTE_Q_V4_DIM, groups);
  if (wvalOutPath) {
    const cnt = wvalFeats.length;
    const flatW = new Float32Array(cnt * TRESSETTE_WORLD_VALUE_V4_DIM);
    const flatT = new Float32Array(cnt);
    for (let i = 0; i < cnt; i++) {
      flatW.set(wvalFeats[i], i * TRESSETTE_WORLD_VALUE_V4_DIM);
      flatT[i] = wvalTargets[i];
    }
    writeScalarSamplesBinary(wvalOutPath, TRESSETTE_WORLD_VALUE_V4_DIM, flatW, flatT, cnt);
  }
}

function buildReplayArg(shardsRoot: string, gen: number, prefix: string): string {
  const replayFracs = [0.35, 0.22, 0.14, 0.10];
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
  const totalGens = args.generations ? Number(args.generations) : isSmoke ? 1 : 12;
  const worlds = args.worlds ? Number(args.worlds) : isSmoke ? 2 : 16;
  const epochs = args.epochs ? Number(args.epochs) : isSmoke ? 2 : 12;
  const totalHands = args.hands ? Number(args.hands) : isSmoke ? 32 : 30000;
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
    console.log(`[Tressette v4] Training già completo (${completedGen}/${totalGens}).`);
    if (!fs.existsSync(donePath)) fs.writeFileSync(donePath, `${completedGen}\n`, 'utf8');
    return;
  }

  const shardsPerGen = isSmoke ? Math.max(2, workers) : Math.max(1, workers * 2);
  console.log(
    `[Tressette v4] profile=${profile} trainer=${trainer} workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} hands=${totalHands} epochs=${epochs} dir=${checkpointDir}`
  );

  for (let gen = completedGen + 1; gen <= totalGens; gen++) {
    const frac = totalGens <= 1 ? 0 : Math.min(1, (gen - 1) / Math.max(1, totalGens - 1));
    const lrMax = 1.2e-3 * Math.pow(2.0e-4 / 1.2e-3, frac);
    const lrMin = lrMax / 16;

    const genShardDir = path.join(shardsRoot, `g${gen}`);
    fs.mkdirSync(genShardDir, { recursive: true });
    const prevCand = gen > 1 ? path.join(candidatesDir, `gen${gen - 1}.json`) : undefined;
    const leagueFiles: string[] = [];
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
    const wvalShards: string[] = [];
    const tasks: (() => Promise<void>)[] = [];
    for (let s = 0; s < shardsPerGen; s++) {
      const sp = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
      const wp = path.join(genShardDir, `wval_s${String(s).padStart(3, '0')}.bin`);
      playShards.push(sp);
      wvalShards.push(wp);
      if (isShardValid(sp) && isShardValid(wp)) continue;
      const wArgs = [
        '--worker',
        `--gen=${gen}`,
        `--totalGens=${totalGens}`,
        `--shard=${s}`,
        `--hands=${perShard}`,
        `--worlds=${worlds}`,
        `--out=${sp}`,
        `--wvalOut=${wp}`,
      ];
      if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
      if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
      tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
    }
    if (tasks.length > 0) await runPool(tasks, workers);
    console.log(`  Data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    const wvalPt = path.join(weightsDir, `wval_gen${gen}.pt`);
    const wvalJson = path.join(weightsDir, `wval_gen${gen}.json`);
    const qPt = path.join(weightsDir, `q_gen${gen}.pt`);
    const qJson = path.join(weightsDir, `q_gen${gen}.json`);

    if (trainer === 'torch') {
      const prevWvalPt = gen > 1 ? path.join(weightsDir, `wval_gen${gen - 1}.pt`) : '';
      const prevQPt = gen > 1 ? path.join(weightsDir, `q_gen${gen - 1}.pt`) : '';
      const wReplay = buildReplayArg(shardsRoot, gen, 'wval');
      const qReplay = buildReplayArg(shardsRoot, gen, 'play');
      await spawnPython(TORCH_TRAINER, [
        '--mode=scalar',
        `--shards=${wvalShards.join(',')}`,
        ...(wReplay ? [`--replay=${wReplay}`] : []),
        ...(prevWvalPt && fs.existsSync(prevWvalPt) ? [`--initPt=${prevWvalPt}`] : []),
        `--outPt=${wvalPt}`,
        `--outJson=${wvalJson}`,
        `--inputDim=${TRESSETTE_WORLD_VALUE_V4_DIM}`,
        `--h1=${WVAL_H1}`, `--h2=${WVAL_H2}`, `--h3=${WVAL_H3}`,
        `--targetScale=${TRESSETTE_Q_TARGET_SCALE}`,
        `--epochs=${epochs}`,
        `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
        `--seed=${7100 + gen}`,
        `--threads=${workers}`,
      ]);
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
      saveJsonAtomic(wvalJson, createSmokeQuantizedResMlp(TRESSETTE_WORLD_VALUE_V4_DIM, 32, 32, 16, 7100 + gen));
      saveJsonAtomic(qJson, createSmokeQuantizedResMlp(TRESSETTE_Q_V4_DIM, 32, 32, 16, 9100 + gen));
    }

    const cand: TressetteV4CandidateFile = {
      game: 'tressette',
      version: 4,
      gen,
      q: loadJson<QuantizedMlpWeights>(qJson)!,
      worldValue: loadJson<QuantizedMlpWeights>(wvalJson)!,
    };
    saveJsonAtomic(path.join(candidatesDir, `gen${gen}.json`), cand);

    saveJsonAtomic(statePath, {
      version: 4,
      game: 'tressette',
      completedGen: gen,
    } satisfies TressetteV4TrainState);

    if (gen >= 6) {
      try {
        fs.rmSync(path.join(shardsRoot, `g${gen - 5}`), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  let finalGenCount = totalGens;
  if (trainer === 'torch' && totalGens >= 2) {
    const swaStart = Math.max(1, totalGens - 3);
    const swaGen = totalGens + 1;
    const qPts: string[] = [];
    const wvalPts: string[] = [];
    for (let g = swaStart; g <= totalGens; g++) {
      qPts.push(path.join(weightsDir, `q_gen${g}.pt`));
      wvalPts.push(path.join(weightsDir, `wval_gen${g}.pt`));
    }
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${qPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `q_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `q_gen${swaGen}.json`)}`,
    ]);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${wvalPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `wval_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `wval_gen${swaGen}.json`)}`,
    ]);
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'tressette',
      version: 4,
      gen: swaGen,
      swa: true,
      q: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `q_gen${swaGen}.json`))!,
      worldValue: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `wval_gen${swaGen}.json`))!,
    } satisfies TressetteV4CandidateFile);
    finalGenCount = swaGen;
    console.log(`[Tressette v4] Saved SWA candidate gen${swaGen}`);
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Tressette v4] Completed ${totalGens} generations -> ${candidatesDir}`);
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
