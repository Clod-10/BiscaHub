import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTressetteTrick,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  getNextTressettePlayerIndex,
  playTressetteCard,
  type TressetteMatchState,
} from '../src/games/tressette/tressetteEngine';
import {
  buildPublicKnowledge,
  canonicalizeBotHand,
  chooseTressetteBotPlay,
  getCurrentTrickState,
  getTressettePersonalityTraits,
  pickExactPenultimateLastOpponentCard,
  pickFastRolloutCard,
  sampleDeterminizedHands,
  scoreCandidatePenalty,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../src/games/tressette/tressetteAi';
import {
  buildTressetteBayesianProfile,
  chooseTressetteMaestroPlay,
  computeWorldBayesianWeight,
  scoreMaestroTerminalHand,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  TRESSETTE_Q_FEATURE_DIM,
  TRESSETTE_Q_TARGET_SCALE,
  extractAllTressetteQFeatureVectors,
  forwardLeakyMlpScalar,
  scoreTressetteCandidatesWithQNet,
  type DecodedMlp,
} from '../src/games/tressette/tressetteRlFeatures';
import { TRESSETTE_Q_WEIGHTS } from '../src/games/tressette/tressetteRlWeights';
import {
  assertMlpFinite,
  averageFloatMlps,
  defaultWorkers,
  floatMlpFromQuantized,
  isShardValid,
  loadFloatMlpJson,
  parseArgs,
  quantizeMlp,
  readGroupsBinaryFast,
  runPool,
  sampleReplayGroups,
  saveFloatMlpJson,
  saveJsonAtomic,
  saveTrainState,
  loadTrainState,
  spawnTsxWorker,
  toDecodedMlp,
  writeGroupsBinary,
  type DecisionGroup,
  type FloatMlp,
} from './lib/trainRuntime';

const OUTPUT_DIM = 1;
const LEAKY_ALPHA = 0.05;
const SCRIPT_REL = 'scripts/trainTressetteMaestroRl.ts';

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
  const rCount = rng();
  const playerCount =
    rCount < 0.46 ? 4 : rCount < 0.60 ? 5 : rCount < 0.88 ? 6 : rCount < 0.95 ? 7 : 8;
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
      botDifficulty: 'difficile',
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

function rolloutCounterfactualTerminalPenalty(
  startState: TressetteMatchState,
  actorIdx: number,
  actorInfo: PublicTableKnowledge,
  candidateCardId: string,
  qNet: DecodedMlp | null
): number {
  let sim = playTressetteCard(startState, startState.players[actorIdx].id, candidateCardId);
  if (sim.phase === 'TRICK_COMPLETE') {
    sim = advanceAfterTressetteTrick(sim);
  }

  if (sim.phase === 'PLAYING' && qNet) {
    let guard = 100;
    while (guard-- > 0 && sim.phase === 'PLAYING') {
      const pIdx = sim.turnIndex;
      const p = sim.players[pIdx];
      if (p.hand.length === 0) break;

      const orderedHand = canonicalizeBotHand(p.hand);
      const legal = getLegalCardsForTressettePlay({
        hand: orderedHand,
        tableTrick: sim.tableTrick,
        trickIndex: sim.trickIndex,
      });

      let chosenId = legal[0]?.id ?? p.hand[0].id;
      if (legal.length > 1) {
        if (p.hand.length >= 3) {
          const pInfo = buildPublicKnowledge(sim, pIdx);
          const pProfile = buildTressetteBayesianProfile(sim, pInfo);
          const legalFast = legal.map(toFastCard);
          const qVals = scoreTressetteCandidatesWithQNet(qNet, {
            state: sim,
            info: pProfile.enrichedInfo,
            profile: pProfile,
            myHandFast: orderedHand.map(toFastCard),
            legalFast,
            trick: getCurrentTrickState(sim),
          });
          let bestIdx = 0;
          let bestQ = qVals[0];
          for (let k = 1; k < qVals.length; k++) {
            if (qVals[k] < bestQ) {
              bestQ = qVals[k];
              bestIdx = k;
            }
          }
          chosenId = legalFast[bestIdx].id;
        } else {
          const pInfo = buildPublicKnowledge(sim, pIdx);
          const fastHands = sim.players.map((pl) => canonicalizeBotHand(pl.hand).map(toFastCard));
          const handThirds = new Int32Array(sim.players.length);
          for (let i = 0; i < sim.players.length; i++) handThirds[i] = sim.players[i].handThirds;
          const trick = getCurrentTrickState(sim);
          const leadSuitIdx = trick ? trick.leadSuitIdx : -1;
          const winningPower = trick ? trick.winningPower : -1;
          const winningIdx = trick ? trick.winningPlayerIdx : -1;
          const trickThirds = trick ? trick.trickThirds : 0;
          const remAfter = sim.players.length - 1 - sim.tableTrick.length;
          let pickPos: number;
          if (fastHands[pIdx].length === 2 && remAfter === 0) {
            pickPos = pickExactPenultimateLastOpponentCard(
              fastHands,
              handThirds,
              pIdx,
              leadSuitIdx,
              winningPower,
              winningIdx,
              trickThirds,
              sim.trickIndex,
              sim.players.length
            );
          } else {
            pickPos = pickFastRolloutCard(
              fastHands[pIdx],
              pIdx,
              leadSuitIdx,
              winningPower,
              sim.trickIndex,
              remAfter,
              trickThirds,
              pInfo.assoBastoniUnseen || pInfo.assoBastoniInMyHand,
              handThirds,
              sim.players.length
            );
          }
          chosenId = fastHands[pIdx][pickPos].id;
        }
      }

      sim = playTressetteCard(sim, p.id, chosenId);
      if (sim.phase === 'TRICK_COMPLETE') {
        sim = advanceAfterTressetteTrick(sim);
      }
    }
  } else if (sim.phase === 'PLAYING') {
    const n = sim.players.length;
    const hands: FastCard[][] = sim.players.map((pl) => canonicalizeBotHand(pl.hand).map(toFastCard));
    const handThirds = new Int32Array(n);
    for (let i = 0; i < n; i++) handThirds[i] = sim.players[i].handThirds;

    let trickIndex = sim.trickIndex;
    let trickLen = sim.tableTrick.length;
    let leadSuitIdx = -1;
    let winningPower = -1;
    let winningIdx = -1;
    let currentTrickThirds = 0;
    let assoBastoniOut = true;
    for (const c of sim.playedInRound) {
      if (c.suit === 'bastoni' && c.rank === 1) {
        assoBastoniOut = false;
        break;
      }
    }
    if (trickLen > 0) {
      const first = toFastCard(sim.tableTrick[0].card);
      leadSuitIdx = first.suitIdx;
      winningPower = first.power;
      winningIdx = sim.players.findIndex((pl) => pl.id === sim.tableTrick[0].playerId);
      currentTrickThirds = first.thirds;
      for (let k = 1; k < trickLen; k++) {
        const fc = toFastCard(sim.tableTrick[k].card);
        currentTrickThirds += fc.thirds;
        if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
          winningPower = fc.power;
          winningIdx = sim.players.findIndex((pl) => pl.id === sim.tableTrick[k].playerId);
        }
      }
    }

    let turnIdx = sim.turnIndex;
    let lastTrickWinnerIdx = winningIdx;
    while (true) {
      while (trickLen < n) {
        const hand = hands[turnIdx];
        if (hand.length === 0) break;
        const remAfter = n - 1 - trickLen;
        let pickPos = 0;
        if (hand.length > 1) {
          if (hand.length === 2 && remAfter === 0) {
            pickPos = pickExactPenultimateLastOpponentCard(
              hands,
              handThirds,
              turnIdx,
              leadSuitIdx,
              winningPower,
              winningIdx,
              currentTrickThirds,
              trickIndex,
              n
            );
          } else {
            pickPos = pickFastRolloutCard(
              hand,
              turnIdx,
              leadSuitIdx,
              winningPower,
              trickIndex,
              remAfter,
              currentTrickThirds,
              assoBastoniOut,
              handThirds,
              n
            );
          }
        }
        const played = hand[pickPos];
        hand.splice(pickPos, 1);
        if (trickLen === 0) {
          leadSuitIdx = played.suitIdx;
          winningPower = played.power;
          winningIdx = turnIdx;
        } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
          winningPower = played.power;
          winningIdx = turnIdx;
        }
        currentTrickThirds += played.thirds;
        if (played.isAssoBastoni) assoBastoniOut = false;
        trickLen++;
        turnIdx = getNextTressettePlayerIndex(n, turnIdx);
      }

      if (winningIdx >= 0) {
        handThirds[winningIdx] += currentTrickThirds;
        lastTrickWinnerIdx = winningIdx;
      }
      if (hands[actorIdx].length === 0 && hands.every((h) => h.length === 0)) break;

      trickIndex++;
      trickLen = 0;
      leadSuitIdx = -1;
      winningPower = -1;
      currentTrickThirds = 0;
      turnIdx = winningIdx;
    }

    return scoreMaestroTerminalHand(startState, actorInfo, handThirds, lastTrickWinnerIdx);
  }

  const n = sim.players.length;
  const termThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    termThirds[i] = sim.players[i].handThirds;
  }
  const lastTrickWinnerId =
    sim.lastTrickWinnerId ??
    (sim.history.length > 0 ? sim.history[sim.history.length - 1].lastTrickWinnerId : sim.players[0].id);
  const lastTrickWinnerIdx = Math.max(
    0,
    sim.players.findIndex((p) => p.id === lastTrickWinnerId)
  );
  return scoreMaestroTerminalHand(startState, actorInfo, termThirds, lastTrickWinnerIdx);
}

function loadLeagueNets(csv: string | undefined): DecodedMlp[] {
  if (!csv) return [];
  const nets: DecodedMlp[] = [];
  for (const p of csv.split(',')) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    const mlp = loadFloatMlpJson(trimmed);
    if (mlp) nets.push(toDecodedMlp(mlp));
  }
  return nets;
}

function runWorkerShard(args: Record<string, string>): void {
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const hands = Number(args.hands ?? '2000');
  const worldsK = Math.max(1, Number(args.worlds ?? '1'));
  const outPath = args.out;
  const weightsFile = args.weightsFile;
  if (!outPath) throw new Error('--out is required for --worker');

  const prevFloat = loadFloatMlpJson(weightsFile);
  const prevNet: DecodedMlp | null = prevFloat ? toDecodedMlp(prevFloat) : null;
  const leagueNets = loadLeagueNets(args.leagueWeights);

  const eps =
    totalGens <= 1 ? 0.10 : 0.10 - (0.075 * Math.min(gen - 1, totalGens - 1)) / (totalGens - 1);

  const rng = createSeededRng(1000003 * gen + 7919 * (shard + 1));
  const groups: DecisionGroup[] = [];
  const neutralTraits = getTressettePersonalityTraits('', false);

  for (let h = 0; h < hands; h++) {
    let state = createRandomTressetteHandState(rng);
    const n = state.players.length;
    const modeRoll = rng();
    const useLeague = leagueNets.length > 0 && modeRoll < 0.20;
    const leagueNet = useLeague ? leagueNets[Math.floor(rng() * leagueNets.length)] : null;
    const useMaestroSearch = !useLeague && prevNet !== null && modeRoll >= 0.69 && modeRoll < 0.84;
    const vsAvanzato = !useLeague && !useMaestroSearch && prevNet !== null && modeRoll >= 0.84;
    const heroIdx = Math.floor(rng() * n);
    const sampleModulo = 4;
    const sampleOffset = Math.floor(rng() * sampleModulo);

    let guard = 100;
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
        state.trickIndex % sampleModulo === sampleOffset &&
        (pIdx === heroIdx || (!vsAvanzato && !useLeague && rng() < 0.22));

      let trajectoryChosenId: string | null = null;

      if (shouldSample) {
        const ctx = { state, info, profile, myHandFast, legalFast, trick };
        const featVecs = extractAllTressetteQFeatureVectors(ctx);
        const m = legalFast.length;
        const flatFeats = new Float32Array(m * TRESSETTE_Q_FEATURE_DIM);
        const targets = new Float32Array(m);

        // Build common random determinized worlds once per decision
        const detWorlds: { state: TressetteMatchState; weight: number }[] = [];
        if (worldsK > 1) {
          const cardById = new Map<string, typeof p.hand[number]>();
          for (const pl of state.players) {
            for (const c of pl.hand) cardById.set(c.id, c);
          }
          for (let w = 0; w < worldsK - 1; w++) {
            const det = sampleDeterminizedHands(state, info, rng);
            const weight = computeWorldBayesianWeight(det, profile);
            const worldState: TressetteMatchState = {
              ...state,
              players: state.players.map((pl, i) =>
                i === pIdx ? pl : { ...pl, hand: det[i].map((fc) => cardById.get(fc.id)!) }
              ),
            };
            detWorlds.push({ state: worldState, weight });
          }
        }

        let bestIdx = 0;
        let bestTarget = Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(featVecs[k], k * TRESSETTE_Q_FEATURE_DIM);
          const truePen = rolloutCounterfactualTerminalPenalty(
            state,
            pIdx,
            info,
            legalFast[k].id,
            prevNet
          );
          let combinedPen = truePen;
          if (detWorlds.length > 0) {
            let wSum = 0;
            let pSum = 0;
            for (let w = 0; w < detWorlds.length; w++) {
              const dw = detWorlds[w];
              const pen = rolloutCounterfactualTerminalPenalty(
                dw.state,
                pIdx,
                info,
                legalFast[k].id,
                prevNet
              );
              pSum += pen * dw.weight;
              wSum += dw.weight;
            }
            const detMean = pSum / Math.max(1e-6, wSum);
            void detMean;
            combinedPen = (truePen + pSum) / (1.0 + wSum);
          }
          const scaled = combinedPen / TRESSETTE_Q_TARGET_SCALE;
          targets[k] = scaled;
          if (scaled < bestTarget) {
            bestTarget = scaled;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if (!prevNet || (!vsAvanzato && !useLeague) || pIdx === heroIdx) {
          if (useMaestroSearch && pIdx === heroIdx && prevNet) {
            trajectoryChosenId = chooseTressetteMaestroPlay(state, p.id, rng, {
              qNet: prevNet,
              workerBudgetMs: 6,
              workerStage1Scale: 0.55,
              workerPly2Target: 20,
            }).id;
          } else if (rng() < eps) {
            trajectoryChosenId = legalFast[Math.floor(rng() * m)].id;
          } else if (prevNet) {
            const qScores = scoreTressetteCandidatesWithQNet(prevNet, ctx);
            let b = 0;
            for (let k = 1; k < m; k++) if (qScores[k] < qScores[b]) b = k;
            trajectoryChosenId = legalFast[b].id;
          } else {
            trajectoryChosenId = legalFast[bestIdx].id;
          }
        }
      }

      if (!trajectoryChosenId) {
        if (useLeague && leagueNet && pIdx !== heroIdx) {
          if (rng() < 0.03) {
            trajectoryChosenId = legalFast[Math.floor(rng() * legalFast.length)].id;
          } else {
            const qScores = scoreTressetteCandidatesWithQNet(leagueNet, {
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
        } else if (vsAvanzato && pIdx !== heroIdx) {
          trajectoryChosenId = chooseTressetteBotPlay(state, p.id, 'difficile', rng).id;
        } else if (rng() < eps) {
          trajectoryChosenId = legalFast[Math.floor(rng() * legalFast.length)].id;
        } else if (prevNet && orderedHand.length >= 3) {
          const qScores = scoreTressetteCandidatesWithQNet(prevNet, {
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
          let bestId = legalFast[0].id;
          let bestH = Infinity;
          for (const fc of legalFast) {
            const sc = scoreCandidatePenalty({
              card: fc,
              legalFast,
              myHandFast,
              state,
              info,
              trick,
              tier: 'difficile',
              traits: neutralTraits,
            });
            if (sc < bestH) {
              bestH = sc;
              bestId = fc.id;
            }
          }
          trajectoryChosenId = bestId;
        }
      }

      state = playTressetteCard(state, p.id, trajectoryChosenId);
      if (state.phase === 'TRICK_COMPLETE') {
        state = advanceAfterTressetteTrick(state);
      }
    }
  }

  writeGroupsBinary(outPath, TRESSETTE_Q_FEATURE_DIM, groups);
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
  if (abs <= delta) {
    return { loss: 0.5 * diff * diff, grad: diff };
  }
  return { loss: delta * (abs - 0.5 * delta), grad: diff > 0 ? delta : -delta };
}

function evaluateValidation(
  net: DecodedMlp,
  groups: readonly DecisionGroup[]
): { loss: number; top1Acc: number; avgRegretPts: number } {
  let lossSum = 0;
  let hits = 0;
  let regretSum = 0;
  const x = new Float32Array(net.inputDim);
  const q = new Float32Array(12);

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
      if (q[k] < q[bestQIdx]) bestQIdx = k;
      if (g.targets[k] < g.targets[bestYIdx]) bestYIdx = k;
    }
    meanQ /= m;
    meanY /= m;
    if (bestQIdx === bestYIdx) hits++;
    regretSum += (g.targets[bestQIdx] - g.targets[bestYIdx]) * TRESSETTE_Q_TARGET_SCALE;

    for (let k = 0; k < m; k++) {
      const lv = huber(q[k] - g.targets[k], 1.5).loss;
      const la = huber(q[k] - meanQ - (g.targets[k] - meanY), 1.0).loss;
      lossSum += (0.35 * lv + 1.0 * la) / m;
    }
  }

  return {
    loss: lossSum / Math.max(1, groups.length),
    top1Acc: hits / Math.max(1, groups.length),
    avgRegretPts: regretSum / Math.max(1, groups.length),
  };
}

function trainMlpCounterfactual(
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
  const h1Pre = new Float32Array(12 * net.hidden1);
  const h1Act = new Float32Array(12 * net.hidden1);
  const h2Pre = new Float32Array(12 * net.hidden2);
  const h2Act = new Float32Array(12 * net.hidden2);
  const qArr = new Float32Array(12);
  const dqArr = new Float32Array(12);
  const gaArr = new Float32Array(12);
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

  const initVal = evaluateValidation(decoded, valGroups);
  console.log(
    `  [Init] groups=${trainCount} train / ${valCount} val | valLoss=${initVal.loss.toFixed(4)} top1=${(initVal.top1Acc * 100).toFixed(1)}% regret=${initVal.avgRegretPts.toFixed(3)}`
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
    const val = evaluateValidation(decodedNow, valGroups);
    if (val.loss < bestValLoss) {
      bestValLoss = val.loss;
      bestSnapshot = cloneMlp(net);
    }
    if ((epoch + 1) % 2 === 0 || epoch === epochs - 1) {
      console.log(
        `  Epoch ${epoch + 1}/${epochs} (lr=${lr.toExponential(2)}) | valLoss=${val.loss.toFixed(4)} top1=${(val.top1Acc * 100).toFixed(1)}% regret=${val.avgRegretPts.toFixed(3)}`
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
  generations: { gen: number; totalHands: number; epochs: number; lrMax: number; lrMin: number }[];
  worlds: number;
  totalGens: number;
} {
  const { profile, generationsOverride, epochsOverride, worldsOverride, scale } = params;
  const isSmoke = profile === 'smoke';
  const totalGens = generationsOverride ?? (isSmoke ? 2 : 10);
  const worlds = worldsOverride ?? (isSmoke ? 2 : 20);

  const generations = [];
  for (let g = 1; g <= totalGens; g++) {
    let baseHands: number;
    let baseEpochs: number;
    if (isSmoke) {
      baseHands = 120;
      baseEpochs = 2;
    } else {
      baseHands = 55000;
      baseEpochs = 8;
    }
    const lrStart = 9.0e-4;
    const lrEnd = 1.8e-4;
    const frac = totalGens <= 1 ? 0 : Math.min(1, (g - 1) / Math.max(1, totalGens - 1));
    const lrMax = lrStart * Math.pow(lrEnd / lrStart, frac);
    generations.push({
      gen: g,
      totalHands: Math.max(1, Math.round(baseHands * scale)),
      epochs: epochsOverride ?? baseEpochs,
      lrMax,
      lrMin: lrMax / 16,
    });
  }
  return { generations, worlds, totalGens };
}

function readShardDir(dir: string, dim: number): DecisionGroup[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('play_s') && f.endsWith('.bin'))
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
  const checkpointDir = path.resolve(args.checkpointDir ?? '.train-runs/tressette');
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
  fs.mkdirSync(weightsDir, { recursive: true });
  fs.mkdirSync(candidatesDir, { recursive: true });
  fs.mkdirSync(shardsRoot, { recursive: true });

  const existingState = loadTrainState(checkpointDir);
  let completedGen = 0;
  let currentMlp = initMlp(TRESSETTE_Q_FEATURE_DIM, hidden1, hidden2, createSeededRng(4242));
  const gen0Path = path.join(weightsDir, 'gen0.float.json');

  if (!existingState) {
    if (
      TRESSETTE_Q_WEIGHTS.inputDim === TRESSETTE_Q_FEATURE_DIM &&
      TRESSETTE_Q_WEIGHTS.hidden1 === hidden1 &&
      TRESSETTE_Q_WEIGHTS.hidden2 === hidden2
    ) {
      currentMlp = floatMlpFromQuantized(TRESSETTE_Q_WEIGHTS);
      saveFloatMlpJson(gen0Path, currentMlp);
      console.log(
        `[Tressette v3] Warm-started from installed Round 1 weights -> ${gen0Path}`
      );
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
        `[Tressette] Training già completo (${completedGen}/${totalGens} gen in ${checkpointDir}).`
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
      const prevPath = path.join(weightsDir, `gen${completedGen}.float.json`);
      const loaded = loadFloatMlpJson(prevPath);
      if (!loaded) {
        throw new Error(`Missing checkpoint weights file for resume: ${prevPath}`);
      }
      currentMlp = loaded;
      console.log(
        `[Tressette] Resume from gen ${completedGen + 1}/${totalGens} (loaded ${prevPath}, arch ${hidden1}->${hidden2})`
      );
    }
  }

  const shardsPerGen = Math.max(1, workers * 2);
  console.log(
    `[Tressette v2] profile=${profile} arch=${TRESSETTE_Q_FEATURE_DIM}->${hidden1}->${hidden2}->1 workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} dir=${checkpointDir}`
  );

  for (const cfg of generations) {
    if (cfg.gen <= completedGen) continue;
    const t0 = Date.now();
    console.log(
      `\n=== Tressette RL Generation ${cfg.gen}/${totalGens} (${cfg.totalHands} hands, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
    );

    const genShardDir = path.join(shardsRoot, `g${cfg.gen}`);
    fs.mkdirSync(genShardDir, { recursive: true });

    const prevWeightPath =
      cfg.gen > 1
        ? path.join(weightsDir, `gen${cfg.gen - 1}.float.json`)
        : fs.existsSync(gen0Path)
          ? gen0Path
          : undefined;
    const leaguePaths: string[] = [];
    if (cfg.gen >= 2 && fs.existsSync(gen0Path)) {
      leaguePaths.push(gen0Path);
    }
    const maxLeagueGen = cfg.gen - 2; // exclude current net (gen - 1)
    for (let j = Math.max(1, maxLeagueGen - 2); j <= maxLeagueGen; j++) {
      const lp = path.join(weightsDir, `gen${j}.float.json`);
      if (fs.existsSync(lp)) leaguePaths.push(lp);
    }

    const perShard = Math.ceil(cfg.totalHands / shardsPerGen);
    const shardPaths: string[] = [];
    const tasks: (() => Promise<void>)[] = [];

    for (let s = 0; s < shardsPerGen; s++) {
      const shardPath = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
      shardPaths.push(shardPath);
      if (isShardValid(shardPath)) {
        continue;
      }
      const wArgs = [
        '--worker',
        `--gen=${cfg.gen}`,
        `--totalGens=${totalGens}`,
        `--shard=${s}`,
        `--hands=${perShard}`,
        `--worlds=${worlds}`,
        `--out=${shardPath}`,
      ];
      if (prevWeightPath && fs.existsSync(prevWeightPath)) {
        wArgs.push(`--weightsFile=${prevWeightPath}`);
      }
      if (leaguePaths.length > 0) {
        wArgs.push(`--leagueWeights=${leaguePaths.join(',')}`);
      }
      tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
    }

    if (tasks.length < shardsPerGen) {
      console.log(`  Skipping ${shardsPerGen - tasks.length}/${shardsPerGen} already completed shards`);
    }
    if (tasks.length > 0) {
      await runPool(tasks, workers);
    }
    const genDataSec = ((Date.now() - t0) / 1000).toFixed(1);

    let allGroups: DecisionGroup[] = [];
    for (const sp of shardPaths) {
      allGroups = allGroups.concat(readGroupsBinaryFast(sp, TRESSETTE_Q_FEATURE_DIM));
    }
    const currentSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
    const currentGroupCount = allGroups.length;

    let replayGroupCount = 0;
    if (cfg.gen > 1) {
      const replayFracs = [0.32, 0.20, 0.14, 0.10];
      for (let off = 1; off <= replayFracs.length; off++) {
        const rg = cfg.gen - off;
        if (rg < 1) break;
        const prevShardDir = path.join(shardsRoot, `g${rg}`);
        const prevGroups = readShardDir(prevShardDir, TRESSETTE_Q_FEATURE_DIM);
        const replay = sampleReplayGroups(prevGroups, replayFracs[off - 1], 50000 + cfg.gen * 17 + off);
        replayGroupCount += replay.length;
        if (replay.length > 0) {
          allGroups = allGroups.concat(replay);
        }
      }
    }

    const totalSamples = allGroups.reduce((acc, g) => acc + g.m, 0);
    console.log(
      `  Data generated in ${genDataSec}s: ${currentGroupCount} new groups (${currentSamples} pairs) + ${replayGroupCount} replay = ${allGroups.length} groups (${totalSamples} pairs)`
    );

    const tTrain = Date.now();
    currentMlp = trainMlpCounterfactual(
      currentMlp,
      allGroups,
      cfg.epochs,
      cfg.lrMax,
      cfg.lrMin,
      9000 + cfg.gen
    );
    assertMlpFinite(currentMlp, `Tressette gen${cfg.gen}`);
    const trainSec = ((Date.now() - tTrain) / 1000).toFixed(1);
    console.log(`  Training Gen ${cfg.gen} completed in ${trainSec}s`);

    saveFloatMlpJson(path.join(weightsDir, `gen${cfg.gen}.float.json`), currentMlp);
    const quantized = quantizeMlp(currentMlp);
    saveJsonAtomic(path.join(candidatesDir, `gen${cfg.gen}.json`), {
      game: 'tressette',
      gen: cfg.gen,
      q: quantized,
    });

    completedGen = cfg.gen;
    saveTrainState(checkpointDir, {
      version: 2,
      game: 'tressette',
      hidden1,
      hidden2,
      completedGen,
    });

    // Clean shards from g-5, keep last 4 gens for multi-gen replay
    if (cfg.gen >= 6) {
      const oldDir = path.join(shardsRoot, `g${cfg.gen - 5}`);
      try {
        fs.rmSync(oldDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  // SWA checkpoint: average last min(4, totalGens) generations
  const swaSources: FloatMlp[] = [];
  const swaStart = Math.max(1, totalGens - 3);
  for (let g = swaStart; g <= totalGens; g++) {
    const wp = loadFloatMlpJson(path.join(weightsDir, `gen${g}.float.json`));
    if (wp) swaSources.push(wp);
  }
  let finalGenCount = completedGen;
  if (swaSources.length >= 2) {
    const swaGen = totalGens + 1;
    const swaMlp = averageFloatMlps(swaSources);
    assertMlpFinite(swaMlp, `Tressette SWA gen${swaGen}`);
    saveFloatMlpJson(path.join(weightsDir, `gen${swaGen}.float.json`), swaMlp);
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'tressette',
      gen: swaGen,
      swa: true,
      q: quantizeMlp(swaMlp),
    });
    finalGenCount = swaGen;
    console.log(
      `[Tressette v3] Saved SWA candidate gen${swaGen} (avg of last ${swaSources.length} gens)`
    );
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Tressette v2] Completed ${completedGen}/${totalGens} generations -> ${candidatesDir}`);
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
