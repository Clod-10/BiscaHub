import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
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
  scoreCandidatePenalty,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../src/games/tressette/tressetteAi';
import {
  buildTressetteBayesianProfile,
  scoreMaestroTerminalHand,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  TRESSETTE_Q_FEATURE_DIM,
  TRESSETTE_Q_TARGET_SCALE,
  decodeQuantizedMlp,
  encodeQuantizedTensor,
  extractAllTressetteQFeatureVectors,
  forwardLeakyMlpScalar,
  scoreTressetteCandidatesWithQNet,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/tressette/tressetteRlFeatures';

const HIDDEN1 = 128;
const HIDDEN2 = 64;
const OUTPUT_DIM = 1;
const LEAKY_ALPHA = 0.05;

const SCRATCH_DIR =
  'C:\\Users\\claud\\.gemini\\antigravity\\brain\\b56b1555-0154-40ef-b4bd-c002359ed27c\\scratch';
const WEIGHTS_OUT_PATH = path.resolve('src/games/tressette/tressetteRlWeights.ts');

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
    rCount < 0.60 ? 4 : rCount < 0.74 ? 5 : rCount < 0.88 ? 6 : rCount < 0.96 ? 7 : 8;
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

  // Inject diverse realistic match standings (~55% mid/late match scores, ~45% early match)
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

/**
 * Simulates counterfactual completion from a real TressetteMatchState after `actorIdx` plays `candidateCardId`.
 * Supports either fast heuristic rollouts (Gen 1) or self-play Q-Net rollouts (Gen 2 / Gen 3)
 * with exact penultimate/endgame handling.
 */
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
          // <= 2 cards: fast heuristic + exact penultimate card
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
    // Ultra-fast Gen 1 rollout using FastCard arrays directly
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

  // Extract terminal handThirds & lastTrickWinnerIdx from `sim`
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
  // IMPORTANT: scoreMaestroTerminalHand expects state BEFORE hand delta (`startState.players[i].score`) + termThirds!
  return scoreMaestroTerminalHand(startState, actorInfo, termThirds, lastTrickWinnerIdx);
}

interface DecisionGroup {
  m: number;
  features: Float32Array; // m * TRESSETTE_Q_FEATURE_DIM
  targets: Float32Array; // m
}

function writeGroupsBinary(filePath: string, groups: readonly DecisionGroup[]): void {
  let totalInts = 1; // numGroups
  let totalFloats = 0;
  for (const g of groups) {
    totalInts += 1; // m
    totalFloats += g.m * TRESSETTE_Q_FEATURE_DIM + g.m;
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

function readGroupsBinary(filePath: string): DecisionGroup[] {
  const buf = fs.readFileSync(filePath);
  let off = 0;
  const count = buf.readInt32LE(off);
  off += 4;
  const groups: DecisionGroup[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const m = buf.readInt32LE(off);
    off += 4;
    const featCount = m * TRESSETTE_Q_FEATURE_DIM;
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
  const gen = Number(args.gen ?? '1');
  const shard = Number(args.shard ?? '0');
  const hands = Number(args.hands ?? '2000');
  const outPath = args.out;
  const weightsFile = args.weightsFile;
  if (!outPath) throw new Error('--out is required for --worker');

  let prevNet: DecodedMlp | null = null;
  if (weightsFile && fs.existsSync(weightsFile)) {
    const raw = JSON.parse(fs.readFileSync(weightsFile, 'utf8')) as FloatMlp;
    prevNet = toDecodedMlp({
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

  const rng = createSeededRng(1000003 * gen + 7919 * (shard + 1));
  const groups: DecisionGroup[] = [];
  const neutralTraits = getTressettePersonalityTraits('', false);

  for (let h = 0; h < hands; h++) {
    let state = createRandomTressetteHandState(rng);
    const n = state.players.length;
    const modeRoll = rng();
    const vsAvanzato = prevNet !== null && modeRoll >= 0.84;
    const heroIdx = Math.floor(rng() * n);
    const sampleModulo = 4;
    const sampleOffset = Math.floor(rng() * sampleModulo);
    const eps = gen === 1 ? 0.10 : gen === 2 ? 0.06 : 0.04;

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
        (pIdx === heroIdx || (!vsAvanzato && rng() < 0.22));

      let trajectoryChosenId: string | null = null;

      if (shouldSample) {
        const ctx = { state, info, profile, myHandFast, legalFast, trick };
        const featVecs = extractAllTressetteQFeatureVectors(ctx);
        const m = legalFast.length;
        const flatFeats = new Float32Array(m * TRESSETTE_Q_FEATURE_DIM);
        const targets = new Float32Array(m);

        let bestIdx = 0;
        let bestTarget = Infinity;
        for (let k = 0; k < m; k++) {
          flatFeats.set(featVecs[k], k * TRESSETTE_Q_FEATURE_DIM);
          const pen = rolloutCounterfactualTerminalPenalty(
            state,
            pIdx,
            info,
            legalFast[k].id,
            prevNet
          );
          const scaled = pen / TRESSETTE_Q_TARGET_SCALE;
          targets[k] = scaled;
          if (scaled < bestTarget) {
            bestTarget = scaled;
            bestIdx = k;
          }
        }
        groups.push({ m, features: flatFeats, targets });

        if (!prevNet || !vsAvanzato || pIdx === heroIdx) {
          if (rng() < eps) {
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
        if (vsAvanzato && pIdx !== heroIdx) {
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

  writeGroupsBinary(outPath, groups);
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

  // Shuffle deterministically once and take 6% validation split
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

      // Global norm clip (maxNorm = 2.0) + AdamW update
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
    if ((epoch + 1) % 3 === 0 || epoch === epochs - 1) {
      console.log(
        `  Epoch ${epoch + 1}/${epochs} (lr=${lr.toExponential(2)}) | valLoss=${val.loss.toFixed(4)} top1=${(val.top1Acc * 100).toFixed(1)}% regret=${val.avgRegretPts.toFixed(3)}`
      );
    }
  }

  return bestSnapshot;
}

function runWorkerScript(workerArgs: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve('scripts/trainTressetteMaestroRl.ts');
    const child = spawn(process.execPath, [tsxCli, scriptPath, ...workerArgs], {
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function writeQuantizedWeightsFile(mlp: FloatMlp): void {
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

  // Sanity check quantized decoding round-trip
  const dec = decodeQuantizedMlp(quantized);
  const testVec = new Float32Array(mlp.inputDim).fill(0.25);
  const qOut = forwardLeakyMlpScalar(dec, testVec);
  if (!Number.isFinite(qOut)) {
    throw new Error('Quantized MLP produced non-finite output!');
  }

  const content = `import type { QuantizedMlpWeights } from './tressetteRlFeatures';

/**
 * Counterfactual Deep Monte Carlo Self-Play Q-Network for Tressette Maestro.
 * Architecture: ${mlp.inputDim} -> ${mlp.hidden1} -> ${mlp.hidden2} -> ${mlp.outputDim} (LeakyReLU, Int16-Base64 quantized).
 * Auto-generated by scripts/trainTressetteMaestroRl.ts.
 */
export const TRESSETTE_Q_WEIGHTS: QuantizedMlpWeights = ${JSON.stringify(quantized, null, 2)};
`;
  fs.writeFileSync(WEIGHTS_OUT_PATH, content, 'utf8');
  const sizeKb = (fs.statSync(WEIGHTS_OUT_PATH).size / 1024).toFixed(1);
  console.log(`Saved quantized weights to ${WEIGHTS_OUT_PATH} (${sizeKb} KB)`);
}

async function runMaster(): Promise<void> {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const totalWorkers = 10;

  const generations = [
    { gen: 1, totalHands: 22000, epochs: 10, lrMax: 2.6e-3, lrMin: 1.5e-4 },
    { gen: 2, totalHands: 18000, epochs: 10, lrMax: 1.5e-3, lrMin: 1.0e-4 },
    { gen: 3, totalHands: 18000, epochs: 10, lrMax: 9.5e-4, lrMin: 6.0e-5 },
  ];

  let currentMlp = initMlp(TRESSETTE_Q_FEATURE_DIM, HIDDEN1, HIDDEN2, createSeededRng(4242));
  const tempWeightsPath = path.join(SCRATCH_DIR, 'tressette_rl_tmp.json');

  for (const cfg of generations) {
    const t0 = Date.now();
    console.log(`\n=== Tressette RL Generation ${cfg.gen} (${cfg.totalHands} hands across ${totalWorkers} workers) ===`);

    if (cfg.gen > 1) {
      fs.writeFileSync(
        tempWeightsPath,
        JSON.stringify({
          inputDim: currentMlp.inputDim,
          hidden1: currentMlp.hidden1,
          hidden2: currentMlp.hidden2,
          outputDim: currentMlp.outputDim,
          w1: Array.from(currentMlp.w1),
          b1: Array.from(currentMlp.b1),
          w2: Array.from(currentMlp.w2),
          b2: Array.from(currentMlp.b2),
          w3: Array.from(currentMlp.w3),
          b3: Array.from(currentMlp.b3),
        })
      );
    }

    const perWorker = Math.ceil(cfg.totalHands / totalWorkers);
    const shardPaths: string[] = [];
    const promises: Promise<void>[] = [];

    for (let s = 0; s < totalWorkers; s++) {
      const shardPath = path.join(SCRATCH_DIR, `tressette_g${cfg.gen}_s${s}.bin`);
      shardPaths.push(shardPath);
      const wArgs = [
        '--worker',
        `--gen=${cfg.gen}`,
        `--shard=${s}`,
        `--hands=${perWorker}`,
        `--out=${shardPath}`,
      ];
      if (cfg.gen > 1) {
        wArgs.push(`--weightsFile=${tempWeightsPath}`);
      }
      promises.push(runWorkerScript(wArgs));
    }

    await Promise.all(promises);
    const genDataSec = ((Date.now() - t0) / 1000).toFixed(1);

    let allGroups: DecisionGroup[] = [];
    for (const sp of shardPaths) {
      allGroups = allGroups.concat(readGroupsBinary(sp));
      try {
        fs.unlinkSync(sp);
      } catch {
        // ignore cleanup error
      }
    }
    const sampleCount = allGroups.reduce((acc, g) => acc + g.m, 0);
    console.log(
      `Data generated in ${genDataSec}s: ${allGroups.length} decision groups (${sampleCount} state-action pairs)`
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
    console.log(`Training Gen ${cfg.gen} completed in ${((Date.now() - tTrain) / 1000).toFixed(1)}s`);
  }

  try {
    fs.unlinkSync(tempWeightsPath);
  } catch {
    // ignore
  }

  writeQuantizedWeightsFile(currentMlp);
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
  runMaster().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
