import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  BRISCOLA_TOTAL_HAND_POINTS,
  buildShuffledBriscolaDeck,
  callBriscolaCard,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  submitBriscolaBid,
  type BriscolaMatchState,
} from '../src/games/briscola/briscolaEngine';
import type { CardInstance, EngineRank, EngineSuit } from '../src/games/bisca/biscaEngine';
import {
  buildBriscolaPublicKnowledge,
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  getBriscolaPersonalityTraits,
  rankSuitEvaluations,
  scoreBriscolaCardHeuristic,
  shouldBriscolaBotRevealPartner,
} from '../src/games/briscola/briscolaAi';
import {
  buildBriscolaBayesianProfile,
  cardToCode,
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  computeBriscolaWorldWeight,
  evaluateBriscolaMoveInWorld,
  sampleFastConsistentBriscolaWorld,
  shouldBriscolaMaestroRevealPartner,
  simulateBriscolaFullHandFast,
  type BriscolaMaestroNets,
  type BriscolaMaestroTuneParams,
  type FastBriscolaWorld,
} from '../src/games/briscola/briscolaMaestroAi';
import {
  BRISCOLA_AUCTION_FEATURE_DIM,
  BRISCOLA_AUCTION_TARGET_SCALE,
  BRISCOLA_PLAY_Q_FEATURE_DIM,
  BRISCOLA_PLAY_TARGET_SCALE,
  extractBriscolaAuctionFeatures,
  extractBriscolaPlayQFeatures,
} from '../src/games/briscola/briscolaMaestroRlFeatures';
import {
  decodeQuantizedMlp,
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
  writeScalarSamplesBinary,
  type DecisionGroup,
} from './lib/trainRuntime';

const SCRIPT_REL = 'scripts/trainBriscolaMaestroRl.ts';
const TORCH_TRAINER = 'scripts/train/train_mlp_torch.py';

// Higher-capacity ResMLP architectures for theoretical ceiling (Worker-friendly ~160 KB gzip total)
const PLAY_H1 = 192;
const PLAY_H2 = 192;
const PLAY_H3 = 96;

const AUCTION_H1 = 160;
const AUCTION_H2 = 160;
const AUCTION_H3 = 80;

const SUIT_TO_IDX: Readonly<Record<EngineSuit, number>> = {
  bastoni: 0,
  spade: 1,
  coppe: 2,
  denari: 3,
};

const CALL_RANK_PRIORITY: readonly EngineRank[] = [1, 3, 10, 9, 8, 7, 6, 5, 4, 2];

interface BriscolaV4CandidateFile {
  game: 'briscola';
  version: 4;
  gen: number;
  swa?: boolean;
  auction: QuantizedMlpWeights;
  play: QuantizedMlpWeights;
}

interface BriscolaV4TrainState {
  version: 4;
  game: 'briscola';
  completedGen: number;
  partial?: { gen: number; playDone?: boolean; empiricalBias?: number };
}

interface RealHandAuctionSample {
  features: Float32Array;
  actualPts: number;
  fastRolloutMean: number;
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

function loadCandidateNets(filePath: string | undefined): BriscolaMaestroNets | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<BriscolaV4CandidateFile>(filePath);
  if (!raw?.play) return null;
  return {
    auction: raw.auction ? decodeQuantizedMlp(raw.auction) : null,
    play: decodeQuantizedMlp(raw.play),
  };
}

function createRandomBriscolaHandState(rng: () => number): BriscolaMatchState {
  const targetChoices = [3, 4, 5, 6] as const;
  const targetScore = targetChoices[Math.floor(rng() * targetChoices.length)];
  const allowSelfCall = rng() < 0.85;
  const players = Array.from({ length: BRISCOLA_PLAYER_COUNT }, (_, i) => ({
    id: `p${i}`,
    name: `Bot${i}`,
    isBot: true,
  }));

  const state = createBriscolaMatch(
    players,
    {
      ...DEFAULT_BRISCOLA_RULES,
      targetScore,
      allowSelfCall,
      botDifficulty: 'maestro',
      botPersonalities: false,
    },
    rng,
    { randomizeDealer: true, randomizeSeating: false }
  );

  // Randomize realistic mid-match scoreboard pressures (zero-sum across 5 seats!)
  if (rng() < 0.7) {
    const deltas = [0, 0, 0, 0, 0];
    const handsSimulated = 1 + Math.floor(rng() * 3);
    for (let h = 0; h < handsSimulated; h++) {
      const c = Math.floor(rng() * 5);
      const p = (c + 1 + Math.floor(rng() * 4)) % 5;
      const win = rng() < 0.58;
      const sign = win ? 1 : -1;
      for (let i = 0; i < 5; i++) {
        deltas[i] += i === c ? 2 * sign : i === p ? sign : -sign;
      }
    }
    const clampedPlayers = state.players.map((pl, idx) => ({
      ...pl,
      score: Math.min(targetScore - 1, Math.max(-4, deltas[idx])),
    }));
    return { ...state, players: clampedPlayers };
  }

  return state;
}

/**
 * Worker Phase A (PLAY):
 * Plays real 5-player Maestro self-play hands, sampling diverse PLAYING states across
 * tricks 0..6 and computing exact Common-Random-Numbers counterfactual utilities for EVERY
 * card in hand via Bayesian-weighted PIMC + Exact 2/3-Trick Alpha-Beta.
 * Also records real Maestro-vs-Maestro hand outcomes for unbiased auction calibration!
 */
function runPlayWorkerShard(args: Record<string, string>): void {
  const gen = Number(args.gen ?? 1);
  const shard = Number(args.shard ?? 0);
  const handsCount = Number(args.hands ?? 120);
  const worlds = Number(args.worlds ?? 20);
  const isSmoke = args.smoke === 'true';
  const outPath = args.out;
  const realOutPath = args.realOut;
  if (!outPath) throw new Error('--out is required for play worker');

  // Installed prod r1 anchor (undefined falls back to getDefaultBriscolaMaestroNets())
  const r1Nets = args.r1Candidate ? (loadCandidateNets(args.r1Candidate) ?? undefined) : undefined;
  const curNets = args.candidate ? (loadCandidateNets(args.candidate) ?? r1Nets) : r1Nets;
  const leagueList: (BriscolaMaestroNets | undefined)[] = [];
  if (args.leagueFiles) {
    for (const fp of args.leagueFiles.split(',')) {
      const trimmed = fp.trim();
      if (!trimmed) continue;
      const n = loadCandidateNets(trimmed);
      if (n) leagueList.push(n);
    }
  }

  const rng = createSeededRng(730000 + gen * 10007 + shard * 7919);
  const neutralTraits = getBriscolaPersonalityTraits('Bot0', false);

  // Stronger self-play tune so training trajectories mirror high-level Maestro play
  const selfPlayTune: BriscolaMaestroTuneParams = isSmoke
    ? {
        worldsEarly: 8,
        worldsMid: 10,
        worlds3Trick: 8,
        worlds2Trick: 14,
        ab3NodeLimit: 240,
        auctionRollouts: 8,
        callRollouts: 10,
        refineWorlds: 0,
        maxCandidatesEarly: 6,
        maxTimeMs: 0,
      }
    : {
        worldsEarly: 24,
        worldsMid: 30,
        worlds3Trick: 24,
        worlds2Trick: 40,
        ab3NodeLimit: 650,
        auctionRollouts: 24,
        callRollouts: 32,
        refineWorlds: 0,
        maxCandidatesEarly: 8,
        maxTimeMs: 0,
      };

  const groups: DecisionGroup[] = [];
  const realSamples: RealHandAuctionSample[] = [];
  const featBuf = new Float32Array(BRISCOLA_PLAY_Q_FEATURE_DIM);

  for (let h = 0; h < handsCount; h++) {
    let state = createRandomBriscolaHandState(rng);

    // Opponent league mix: 55% self-play, 20% historical league, 15% vs r1 anchor, 10% vs Avanzato
    const modeRoll = rng();
    const isSelfPlay = modeRoll < 0.55;
    const useLeague = !isSelfPlay && modeRoll < 0.75;
    const useR1Opp = !isSelfPlay && !useLeague && modeRoll < 0.90;
    const vsAvanzato = !isSelfPlay && !useLeague && !useR1Opp;
    const heroIdx = Math.floor(rng() * BRISCOLA_PLAYER_COUNT);
    const leagueNets =
      useLeague && leagueList.length > 0
        ? leagueList[Math.floor(rng() * leagueList.length)]
        : r1Nets;

    // 1. AUCTION
    let guard = 0;
    while (state.phase === 'AUCTION' && guard < 40) {
      guard++;
      const actorIdx = state.turnIndex;
      const actor = state.players[actorIdx];
      const isHero = isSelfPlay || actorIdx === heroIdx;
      const act =
        vsAvanzato && !isHero
          ? chooseBriscolaBotAuctionAction(state, actor.id, 'difficile', rng)
          : chooseBriscolaMaestroAuctionAction(
              state,
              actor.id,
              rng,
              isHero ? curNets : useR1Opp ? r1Nets : leagueNets,
              selfPlayTune
            );
      state =
        act.type === 'bid'
          ? submitBriscolaBid(state, actor.id, act.amount)
          : passBriscolaAuction(state, actor.id);
    }

    if (state.phase !== 'CALL_CARD') continue;
    const callerIdx = state.turnIndex;
    const caller = state.players[callerIdx];
    const callerHandStart = [...caller.hand];
    const maxOppScore = Math.max(
      ...state.players.filter((_, i) => i !== callerIdx).map((p) => p.score)
    );
    const isOpener = state.auction.openerIndex === callerIdx;
    const highestBidBeforeCall = state.auctionBid;
    const passedCount = state.auction.passedPlayerIds.length;

    const callerIsHero = isSelfPlay || callerIdx === heroIdx;
    const callId =
      vsAvanzato && !callerIsHero
        ? chooseBriscolaBotCalledCard(state, caller.id, 'difficile', rng)
        : chooseBriscolaMaestroCalledCard(
            state,
            caller.id,
            rng,
            callerIsHero ? curNets : useR1Opp ? r1Nets : leagueNets,
            selfPlayTune
          );
    state = callBriscolaCard(state, caller.id, callId);
    const calledCardSnapshot = state.calledCard!;
    const isSoloSnapshot = state.isSoloCall;
    const auctionBidSnapshot = state.auctionBid ?? BRISCOLA_MIN_BID;

    // Sample up to 10 diverse steps per hand across tricks 0..6 (trick 7 has only 1 legal card).
    const labelMask = new Uint8Array(40);
    const picks = isSmoke ? 4 : 10;
    for (let k = 0; k < picks; k++) {
      const stepPick = Math.min(34, Math.floor((k + rng()) * (35 / picks)));
      labelMask[stepPick] = 1;
    }

    let step = 0;
    while (state.phase === 'PLAYING' && step < 45) {
      // Optional tactical reveal
      for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
        const isRevHero = isSelfPlay || i === heroIdx;
        const doRev =
          vsAvanzato && !isRevHero
            ? shouldBriscolaBotRevealPartner(state, state.players[i].id, 'difficile', rng)
            : shouldBriscolaMaestroRevealPartner(state, state.players[i].id, rng);
        if (doRev) {
          state = revealBriscolaPartner(state, state.players[i].id);
          break;
        }
      }

      const actorIdx = state.turnIndex;
      const actor = state.players[actorIdx];
      const actorIsHero = isSelfPlay || actorIdx === heroIdx;
      const shouldLabel =
        actorIsHero &&
        actor.hand.length >= 2 &&
        (labelMask[step] === 1 || (!isSelfPlay && actor.hand.length <= 3));

      if (shouldLabel) {
        const knowledge = buildBriscolaPublicKnowledge(state, actor.id, 1.0);
        const bayesianProfile = buildBriscolaBayesianProfile(state, knowledge);
        const trumpSuitIdx = SUIT_TO_IDX[knowledge.briscolaSuit];
        const calledCardCode = cardToCode(knowledge.calledCard);
        const unseenCodes = new Int8Array(knowledge.unseenCards.length);
        for (let i = 0; i < knowledge.unseenCards.length; i++) {
          unseenCodes[i] = cardToCode(knowledge.unseenCards[i]);
        }

        // Common Random Numbers: share identical Bayesian-weighted worlds across all cards in hand!
        const evalWorlds = actor.hand.length <= 2 ? Math.max(worlds, isSmoke ? 8 : 56) : worlds;
        const sampledWorlds: FastBriscolaWorld[] = new Array(evalWorlds);
        const worldWeights = new Float64Array(evalWorlds);
        let weightSum = 0;
        for (let w = 0; w < evalWorlds; w++) {
          const sw = sampleFastConsistentBriscolaWorld(
            state,
            knowledge,
            unseenCodes,
            calledCardCode,
            rng
          );
          const wt = computeBriscolaWorldWeight(sw, bayesianProfile, knowledge.viewerIdx, trumpSuitIdx);
          sampledWorlds[w] = sw;
          worldWeights[w] = wt;
          weightSum += wt;
        }
        const invW = weightSum > 1e-9 ? 1 / weightSum : 1 / evalWorlds;

        const m = actor.hand.length;
        const groupFeats = new Float32Array(m * BRISCOLA_PLAY_Q_FEATURE_DIM);
        const groupTargs = new Float32Array(m);

        let bestIdx = 0;
        let bestTarget = -Infinity;
        for (let ci = 0; ci < m; ci++) {
          const card = actor.hand[ci];
          const code = cardToCode(card);
          const hScore = scoreBriscolaCardHeuristic({
            state,
            knowledge,
            card,
            traits: neutralTraits,
          });
          extractBriscolaPlayQFeatures({
            state,
            knowledge,
            card,
            heuristicScore: hScore,
            out: featBuf,
          });
          groupFeats.set(featBuf, ci * BRISCOLA_PLAY_Q_FEATURE_DIM);

          let utilSum = 0;
          for (let w = 0; w < evalWorlds; w++) {
            const u = evaluateBriscolaMoveInWorld({
              state,
              world: sampledWorlds[w],
              viewerIdx: knowledge.viewerIdx,
              callerIdx: knowledge.callerIdx,
              trumpSuit: trumpSuitIdx,
              calledCardCode,
              auctionBid: knowledge.auctionBid,
              firstCardCode: code,
              ab3NodeLimit: actor.hand.length === 3 ? 1400 : 1100,
              solve4TrickEndgame: actor.hand.length === 4,
            });
            utilSum += u * worldWeights[w];
          }
          const meanUtil = utilSum * invW;
          groupTargs[ci] = meanUtil / BRISCOLA_PLAY_TARGET_SCALE;
          if (meanUtil > bestTarget) {
            bestTarget = meanUtil;
            bestIdx = ci;
          }
        }

        groups.push({ m, features: groupFeats, targets: groupTargs });

        // Mild exploration (10% -> 5%) on self-play generations for richer state coverage
        const exploreProb = gen <= 2 ? 0.10 : 0.05;
        const chosenCard =
          rng() < exploreProb
            ? actor.hand[Math.floor(rng() * m)]
            : actor.hand[bestIdx];
        state = playBriscolaCard(state, actor.id, chosenCard.id);
      } else {
        const chosenCard =
          vsAvanzato && !actorIsHero
            ? chooseBriscolaBotPlay(state, actor.id, 'difficile', rng)
            : chooseBriscolaMaestroPlay(
                state,
                actor.id,
                rng,
                actorIsHero ? curNets : useR1Opp ? r1Nets : leagueNets,
                selfPlayTune
              );
        state = playBriscolaCard(state, actor.id, chosenCard.id);
      }

      if (state.phase === 'TRICK_COMPLETE') {
        state = advanceAfterBriscolaTrick(state);
      }
      step += 1;
    }

    // Record TRUE Maestro-vs-Maestro hand outcome ONLY on non-Avanzato hands!
    if (!vsAvanzato && state.history.length > 0) {
      const lastEntry = state.history[state.history.length - 1];
      const actualPts = lastEntry.callerTeamPoints;
      // Compare against 8 fast rollouts on the same caller hand to measure exact rollout optimism bias
      let fastSum = 0;
      const probeRollouts = 8;
      for (let r = 0; r < probeRollouts; r++) {
        fastSum += simulateBriscolaFullHandFast(
          callerHandStart,
          calledCardSnapshot,
          isSoloSnapshot,
          auctionBidSnapshot,
          rng
        );
      }
      const aFeats = extractBriscolaAuctionFeatures({
        hand: callerHandStart,
        suit: calledCardSnapshot.suit,
        callCard: calledCardSnapshot,
        isSolo: isSoloSnapshot,
        targetScore: state.rules.targetScore,
        myScore: caller.score,
        maxOppScore,
        currentHighestBid: highestBidBeforeCall,
        passedCount,
        isOpener,
      });
      realSamples.push({
        features: aFeats,
        actualPts,
        fastRolloutMean: fastSum / probeRollouts,
      });
    }
  }

  writeGroupsBinary(outPath, BRISCOLA_PLAY_Q_FEATURE_DIM, groups);

  if (realOutPath) {
    const count = realSamples.length;
    const featsFlat = new Float32Array(count * BRISCOLA_AUCTION_FEATURE_DIM);
    const targsFlat = new Float32Array(count);
    let biasSum = 0;
    for (let i = 0; i < count; i++) {
      featsFlat.set(realSamples[i].features, i * BRISCOLA_AUCTION_FEATURE_DIM);
      targsFlat[i] = realSamples[i].actualPts / BRISCOLA_AUCTION_TARGET_SCALE;
      biasSum += realSamples[i].fastRolloutMean - realSamples[i].actualPts;
    }
    writeScalarSamplesBinary(realOutPath, BRISCOLA_AUCTION_FEATURE_DIM, featsFlat, targsFlat, count);
    saveJsonAtomic(`${realOutPath}.meta.json`, {
      count,
      biasSum,
    });
  }
}

/**
 * Worker Phase B (AUCTION):
 * Generates low-variance expected team-points samples for diverse 8-card hands and
 * `(suit, callCard, isSolo)` candidates, shifted by the exact empirically measured
 * `empiricalBias` from real Maestro-vs-Maestro self-play hands!
 */
function runAuctionWorkerShard(args: Record<string, string>): void {
  const gen = Number(args.gen ?? 1);
  const shard = Number(args.shard ?? 0);
  const handsCount = Number(args.hands ?? 500);
  const rollouts = Number(args.rollouts ?? 24);
  const empiricalBias = Number(args.bias ?? 4.5);
  const outPath = args.out;
  if (!outPath) throw new Error('--out is required for auction worker');

  const rng = createSeededRng(910000 + gen * 13001 + shard * 6271);
  const neutralTraits = getBriscolaPersonalityTraits('Bot0', false);
  const targetChoices = [3, 4, 5, 6] as const;

  const featsList: Float32Array[] = [];
  const targsList: number[] = [];

  for (let h = 0; h < handsCount; h++) {
    const deck = buildShuffledBriscolaDeck(rng);
    const hand = deck.slice(0, 8);
    const allowSelfCall = rng() < 0.85;
    const ranked = rankSuitEvaluations(hand, allowSelfCall, neutralTraits);

    // Evaluate top 2 suits + 2nd missing card of best suit + solo if eligible (~3 candidates/hand)
    const cands: { suit: EngineSuit; callCard: CardInstance; isSolo: boolean }[] = [];
    const seen = new Set<string>();
    const push = (suit: EngineSuit, callCard: CardInstance, isSolo: boolean) => {
      const k = `${callCard.id}:${isSolo ? '1' : '0'}`;
      if (!seen.has(k)) {
        seen.add(k);
        cands.push({ suit, callCard, isSolo });
      }
    };

    for (const ev of ranked.slice(0, 2)) {
      push(ev.suit, ev.callCard, ev.isSolo);
    }
    const top = ranked[0];
    const ownSuitRanks = new Set(hand.filter((c) => c.suit === top.suit).map((c) => c.rank));
    const missing = CALL_RANK_PRIORITY.filter((r) => !ownSuitRanks.has(r));
    if (missing.length >= 2) {
      push(top.suit, { id: `${top.suit}-${missing[1]}`, suit: top.suit, rank: missing[1] }, false);
    }
    if (allowSelfCall && !top.isSolo) {
      const trumps = hand.filter((c) => c.suit === top.suit);
      if (trumps.length >= 5 && ownSuitRanks.has(1)) {
        push(top.suit, trumps[0], true);
      }
    }

    const targetScore = targetChoices[Math.floor(rng() * targetChoices.length)];
    const myScore = Math.floor(rng() * (targetScore + 2)) - 2;
    const maxOppScore = Math.floor(rng() * (targetScore + 2)) - 2;
    const currentHighestBid =
      rng() < 0.35 ? null : BRISCOLA_MIN_BID + Math.floor(rng() * (BRISCOLA_MAX_BID - BRISCOLA_MIN_BID) * 0.45);
    const passedCount = Math.floor(rng() * 4);
    const isOpener = currentHighestBid === null && rng() < 0.5;

    for (const cand of cands) {
      let sumPts = 0;
      for (let r = 0; r < rollouts; r++) {
        sumPts += simulateBriscolaFullHandFast(
          hand,
          cand.callCard,
          cand.isSolo,
          currentHighestBid ?? 68,
          rng
        );
      }
      const calibratedMean = Math.max(
        0,
        Math.min(BRISCOLA_TOTAL_HAND_POINTS, sumPts / rollouts - empiricalBias)
      );
      const f = extractBriscolaAuctionFeatures({
        hand,
        suit: cand.suit,
        callCard: cand.callCard,
        isSolo: cand.isSolo,
        targetScore,
        myScore,
        maxOppScore,
        currentHighestBid,
        passedCount,
        isOpener,
      });
      featsList.push(f);
      targsList.push(calibratedMean / BRISCOLA_AUCTION_TARGET_SCALE);
    }
  }

  const count = featsList.length;
  const featsFlat = new Float32Array(count * BRISCOLA_AUCTION_FEATURE_DIM);
  const targsFlat = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    featsFlat.set(featsList[i], i * BRISCOLA_AUCTION_FEATURE_DIM);
    targsFlat[i] = targsList[i];
  }
  writeScalarSamplesBinary(outPath, BRISCOLA_AUCTION_FEATURE_DIM, featsFlat, targsFlat, count);
}

function buildReplayList(
  shardsRoot: string,
  gen: number,
  prefixes: readonly string[],
  fracs: readonly number[]
): string[] {
  const entries: string[] = [];
  for (let off = 1; off <= fracs.length; off++) {
    const rg = gen - off;
    if (rg < 1) break;
    const prevDir = path.join(shardsRoot, `g${rg}`);
    if (!fs.existsSync(prevDir)) continue;
    for (const fname of fs.readdirSync(prevDir)) {
      if (!fname.endsWith('.bin')) continue;
      if (prefixes.some((pfx) => fname.startsWith(pfx))) {
        const full = path.join(prevDir, fname);
        if (isShardValid(full)) {
          entries.push(`${full}:${fracs[off - 1]}`);
        }
      }
    }
  }
  return entries;
}

function doesWarmJsonMatchArch(
  candPath: string,
  netKey: 'play' | 'auction',
  h1: number,
  h2: number,
  h3: number
): boolean {
  if (!candPath || !fs.existsSync(candPath)) return false;
  const raw = loadJson<BriscolaV4CandidateFile>(candPath);
  const net = raw?.[netKey];
  if (!net) return false;
  return (
    net.hidden1 === h1 &&
    net.hidden2 === h2 &&
    (net.hidden3 ?? 0) === h3
  );
}

async function runCoordinator(args: Record<string, string>): Promise<void> {
  const profile = args.profile ?? 'cloud';
  const isSmoke = profile === 'smoke';
  const trainer = args.trainer ?? (isSmoke ? 'smoke-local' : 'torch');
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const gens = Number(args.gens ?? (isSmoke ? 2 : 16));
  const playHandsPerGen = Number(args.playHands ?? (isSmoke ? 20 : 7200));
  const playWorlds = Number(args.worlds ?? (isSmoke ? 6 : 38));
  const auctionHandsPerGen = Number(args.auctionHands ?? (isSmoke ? 30 : 18000));
  const auctionRollouts = Number(args.auctionRollouts ?? (isSmoke ? 6 : 36));
  const epochs = Number(args.epochs ?? (isSmoke ? 4 : 16));
  const warmStartDir = args.warmStartDir ? path.resolve(args.warmStartDir) : '';
  const warmCandPath = warmStartDir ? path.join(warmStartDir, 'swa.json') : '';
  const warmPlayPt = warmStartDir ? path.join(warmStartDir, 'play_swa.pt') : '';
  const warmAuctionPt = warmStartDir ? path.join(warmStartDir, 'auction_swa.pt') : '';
  const hasWarmCand = Boolean(warmCandPath && fs.existsSync(warmCandPath));
  const canInitPlayPt = Boolean(
    warmPlayPt &&
      fs.existsSync(warmPlayPt) &&
      doesWarmJsonMatchArch(warmCandPath, 'play', PLAY_H1, PLAY_H2, PLAY_H3)
  );
  const canInitAuctionPt = Boolean(
    warmAuctionPt &&
      fs.existsSync(warmAuctionPt) &&
      doesWarmJsonMatchArch(warmCandPath, 'auction', AUCTION_H1, AUCTION_H2, AUCTION_H3)
  );
  const checkpointDir = path.resolve(
    args.checkpointDir ?? (isSmoke ? '/tmp/biscahub_briscola_smoke' : '/opt/ck/briscola')
  );

  if (hasWarmCand && (!canInitPlayPt || !canInitAuctionPt)) {
    console.log(
      `[Briscola v4] Warm-start arch mismatch (upgraded to play ${PLAY_H1}/${PLAY_H2}/${PLAY_H3}, auction ${AUCTION_H1}/${AUCTION_H2}/${AUCTION_H3}): ` +
        `using r1 swa.json for gen1 self-play & league while training larger ResMLPs from scratch.`
    );
  }

  fs.mkdirSync(path.join(checkpointDir, 'candidates'), { recursive: true });
  fs.mkdirSync(path.join(checkpointDir, 'pt'), { recursive: true });
  fs.mkdirSync(path.join(checkpointDir, 'shards'), { recursive: true });

  const shardCount = isSmoke ? Math.min(4, workers) : Math.max(workers * 2, 30);
  const statePath = path.join(checkpointDir, 'state.json');
  const savedState = loadJson<BriscolaV4TrainState>(statePath) ?? {
    version: 4,
    game: 'briscola',
    completedGen: 0,
  };

  console.log(
    `[Briscola v4] profile=${profile} trainer=${trainer} workers=${workers} shards=${shardCount} ` +
      `gens=${gens} playHands=${playHandsPerGen} (worlds=${playWorlds}) ` +
      `auctionHands=${auctionHandsPerGen} (rollouts=${auctionRollouts}) epochs=${epochs} dir=${checkpointDir}`
  );

  const playPtHistory: string[] = [];
  const auctionPtHistory: string[] = [];
  for (let g = 1; g <= savedState.completedGen; g++) {
    const pp = path.join(checkpointDir, 'pt', `play_g${g}.pt`);
    const ap = path.join(checkpointDir, 'pt', `auction_g${g}.pt`);
    if (fs.existsSync(pp)) playPtHistory.push(pp);
    if (fs.existsSync(ap)) auctionPtHistory.push(ap);
  }

  for (let gen = savedState.completedGen + 1; gen <= gens; gen++) {
    const genDir = path.join(checkpointDir, 'shards', `g${gen}`);
    fs.mkdirSync(genDir, { recursive: true });
    const prevCandPath =
      gen > 1
        ? path.join(checkpointDir, 'candidates', `gen${gen - 1}.json`)
        : hasWarmCand
          ? warmCandPath
          : '';

    const leaguePaths: string[] = [];
    if (hasWarmCand) leaguePaths.push(warmCandPath);
    for (let lg = Math.max(1, gen - 5); lg <= gen - 2; lg++) {
      const lp = path.join(checkpointDir, 'candidates', `gen${lg}.json`);
      if (fs.existsSync(lp)) leaguePaths.push(lp);
    }

    const playOutPt = path.join(checkpointDir, 'pt', `play_g${gen}.pt`);
    const playOutJson = path.join(checkpointDir, 'pt', `play_g${gen}.json`);
    const prevPlayPt =
      gen > 1
        ? path.join(checkpointDir, 'pt', `play_g${gen - 1}.pt`)
        : canInitPlayPt
          ? warmPlayPt
          : '';

    const auctionOutPt = path.join(checkpointDir, 'pt', `auction_g${gen}.pt`);
    const auctionOutJson = path.join(checkpointDir, 'pt', `auction_g${gen}.json`);
    const prevAuctionPt =
      gen > 1
        ? path.join(checkpointDir, 'pt', `auction_g${gen - 1}.pt`)
        : canInitAuctionPt
          ? warmAuctionPt
          : '';

    // ------------------------------------------------------------------
    // PHASE A: PLAY Q-NETWORK SELF-PLAY + COUNTERFACTUAL PIMC+AB LABELS
    // ------------------------------------------------------------------
    let empiricalBias = savedState.partial?.gen === gen ? savedState.partial.empiricalBias ?? 4.5 : 4.5;
    const playAlreadyDone =
      savedState.partial?.gen === gen && savedState.partial.playDone && fs.existsSync(playOutJson);

    const playShardPaths: string[] = [];
    const realAuctionShardPaths: string[] = [];
    for (let s = 0; s < shardCount; s++) {
      const tag = String(s).padStart(3, '0');
      playShardPaths.push(path.join(genDir, `play_s${tag}.bin`));
      realAuctionShardPaths.push(path.join(genDir, `real_auct_s${tag}.bin`));
    }

    if (!playAlreadyDone) {
      console.log(
        `\n=== Briscola v4 PLAY Generation ${gen}/${gens} ` +
          `(${playHandsPerGen} hands, worlds=${playWorlds}, ${shardCount} shards @ ${workers} workers) ===`
      );
      const tPlayData0 = Date.now();
      const baseHands = Math.floor(playHandsPerGen / shardCount);
      const remHands = playHandsPerGen % shardCount;

      const tasks = playShardPaths.map((sp, idx) => async () => {
        const rp = realAuctionShardPaths[idx];
        if (isShardValid(sp) && isShardValid(rp)) return;
        const hCount = baseHands + (idx < remHands ? 1 : 0);
        const wArgs = [
          '--worker',
          '--phase=play',
          `--gen=${gen}`,
          `--shard=${idx}`,
          `--hands=${hCount}`,
          `--worlds=${playWorlds}`,
          `--out=${sp}`,
          `--realOut=${rp}`,
        ];
        if (isSmoke) wArgs.push('--smoke=true');
        if (prevCandPath && fs.existsSync(prevCandPath)) {
          wArgs.push(`--candidate=${prevCandPath}`);
        }
        if (hasWarmCand) {
          wArgs.push(`--r1Candidate=${warmCandPath}`);
        }
        if (leaguePaths.length > 0) {
          wArgs.push(`--leagueFiles=${leaguePaths.join(',')}`);
        }
        await spawnTsxWorker(SCRIPT_REL, wArgs);
      });
      await runPool(tasks, workers);
      console.log(`  Play data ready in ${((Date.now() - tPlayData0) / 1000).toFixed(1)}s`);

      // Compute empirically measured rollout bias from real Maestro-vs-Maestro hands!
      let totalRealCount = 0;
      let totalBiasSum = 0;
      for (const rp of realAuctionShardPaths) {
        const meta = loadJson<{ count: number; biasSum: number }>(`${rp}.meta.json`);
        if (meta && meta.count > 0) {
          totalRealCount += meta.count;
          totalBiasSum += meta.biasSum;
        }
      }
      if (totalRealCount >= 20) {
        empiricalBias = Math.max(0, Math.min(8.5, totalBiasSum / totalRealCount));
        console.log(
          `  [Calibration] Empirical rollout-vs-Maestro bias across ${totalRealCount} real hands: ${empiricalBias >= 0 ? '+' : ''}${empiricalBias.toFixed(2)} pts`
        );
      }

      // 5-generation decaying replay buffer for play Q-network
      const replayEntries = buildReplayList(
        path.join(checkpointDir, 'shards'),
        gen,
        ['play_s'],
        [0.40, 0.25, 0.16, 0.11, 0.08]
      );

      const tTrain0 = Date.now();
      if (trainer === 'torch') {
        const lrDecay = Math.pow(0.88, gen - 1) * (canInitPlayPt ? 0.65 : 1);
        const pyArgs = [
          '--mode=groups',
          `--shards=${playShardPaths.join(',')}`,
          `--replay=${replayEntries.join(',')}`,
          `--outPt=${playOutPt}`,
          `--outJson=${playOutJson}`,
          `--inputDim=${BRISCOLA_PLAY_Q_FEATURE_DIM}`,
          `--h1=${PLAY_H1}`,
          `--h2=${PLAY_H2}`,
          `--h3=${PLAY_H3}`,
          '--sense=max',
          `--targetScale=${BRISCOLA_PLAY_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          '--batchSize=512',
          `--lrMax=${(1.2e-3 * lrDecay).toExponential(3)}`,
          `--lrMin=${(8.0e-5 * lrDecay).toExponential(3)}`,
          `--seed=${2026 + gen * 37}`,
          `--threads=${workers}`,
        ];
        if (prevPlayPt && fs.existsSync(prevPlayPt)) {
          pyArgs.push(`--initPt=${prevPlayPt}`);
        }
        await spawnPython(TORCH_TRAINER, pyArgs);
      } else {
        // Offline smoke-local mode (no PyTorch needed on Windows dev machine)
        const smokePlay = createSmokeQuantizedResMlp(
          BRISCOLA_PLAY_Q_FEATURE_DIM,
          PLAY_H1,
          PLAY_H2,
          PLAY_H3,
          1000 + gen
        );
        saveJsonAtomic(playOutJson, smokePlay);
      }
      console.log(`  Play training Gen ${gen} completed in ${((Date.now() - tTrain0) / 1000).toFixed(1)}s`);

      saveJsonAtomic(statePath, {
        version: 4,
        game: 'briscola',
        completedGen: gen - 1,
        partial: { gen, playDone: true, empiricalBias },
      } satisfies BriscolaV4TrainState);
    }

    // ------------------------------------------------------------------
    // PHASE B: AUCTION VALUE RESMLP (UNBIASED MULTI-ROLLOUT + REAL HANDS)
    // ------------------------------------------------------------------
    console.log(
      `\n=== Briscola v4 AUCTION Generation ${gen}/${gens} ` +
        `(${auctionHandsPerGen} hands, rollouts=${auctionRollouts}, bias=${empiricalBias.toFixed(2)}, ${shardCount} shards @ ${workers} workers) ===`
    );
    const tAuctData0 = Date.now();
    const auctionShardPaths: string[] = [];
    for (let s = 0; s < shardCount; s++) {
      const tag = String(s).padStart(3, '0');
      auctionShardPaths.push(path.join(genDir, `auct_s${tag}.bin`));
    }

    const baseAuct = Math.floor(auctionHandsPerGen / shardCount);
    const remAuct = auctionHandsPerGen % shardCount;
    const auctTasks = auctionShardPaths.map((ap, idx) => async () => {
      if (isShardValid(ap)) return;
      const hCount = baseAuct + (idx < remAuct ? 1 : 0);
      await spawnTsxWorker(SCRIPT_REL, [
        '--worker',
        '--phase=auction',
        `--gen=${gen}`,
        `--shard=${idx}`,
        `--hands=${hCount}`,
        `--rollouts=${auctionRollouts}`,
        `--bias=${empiricalBias.toFixed(4)}`,
        `--out=${ap}`,
      ]);
    });
    await runPool(auctTasks, workers);
    console.log(`  Auction data ready in ${((Date.now() - tAuctData0) / 1000).toFixed(1)}s`);

    // Combine calibrated multi-rollout shards + 2x-weighted real Maestro-vs-Maestro hand outcomes + 5-gen replay
    const validRealAuctionShards = realAuctionShardPaths.filter((p) => isShardValid(p));
    const mainAuctionShards = [
      ...auctionShardPaths,
      ...validRealAuctionShards,
      ...validRealAuctionShards,
    ];
    const auctionReplay = buildReplayList(
      path.join(checkpointDir, 'shards'),
      gen,
      ['auct_s', 'real_auct_s'],
      [0.45, 0.28, 0.18, 0.12, 0.08]
    );

    const tAuctTrain0 = Date.now();
    if (trainer === 'torch') {
      const lrDecay = Math.pow(0.88, gen - 1) * (canInitAuctionPt ? 0.65 : 1);
      const pyArgs = [
        '--mode=scalar',
        `--shards=${mainAuctionShards.join(',')}`,
        `--replay=${auctionReplay.join(',')}`,
        `--outPt=${auctionOutPt}`,
        `--outJson=${auctionOutJson}`,
        `--inputDim=${BRISCOLA_AUCTION_FEATURE_DIM}`,
        `--h1=${AUCTION_H1}`,
        `--h2=${AUCTION_H2}`,
        `--h3=${AUCTION_H3}`,
        `--targetScale=${BRISCOLA_AUCTION_TARGET_SCALE}`,
        `--epochs=${epochs}`,
        '--batchSize=512',
        `--lrMax=${(1.2e-3 * lrDecay).toExponential(3)}`,
        `--lrMin=${(8.0e-5 * lrDecay).toExponential(3)}`,
        `--seed=${3026 + gen * 41}`,
        `--threads=${workers}`,
      ];
      if (prevAuctionPt && fs.existsSync(prevAuctionPt)) {
        pyArgs.push(`--initPt=${prevAuctionPt}`);
      }
      await spawnPython(TORCH_TRAINER, pyArgs);
    } else {
      const smokeAuct = createSmokeQuantizedResMlp(
        BRISCOLA_AUCTION_FEATURE_DIM,
        AUCTION_H1,
        AUCTION_H2,
        AUCTION_H3,
        2000 + gen
      );
      saveJsonAtomic(auctionOutJson, smokeAuct);
    }
    console.log(`  Auction training Gen ${gen} completed in ${((Date.now() - tAuctTrain0) / 1000).toFixed(1)}s`);

    // Export candidate gen{g}.json
    const playW = loadJson<QuantizedMlpWeights>(playOutJson);
    const auctW = loadJson<QuantizedMlpWeights>(auctionOutJson);
    if (!playW || !auctW) {
      throw new Error(`Missing trained weights JSON for Briscola gen ${gen}`);
    }
    const candPath = path.join(checkpointDir, 'candidates', `gen${gen}.json`);
    saveJsonAtomic(candPath, {
      game: 'briscola',
      version: 4,
      gen,
      auction: auctW,
      play: playW,
    } satisfies BriscolaV4CandidateFile);
    console.log(`  Saved candidate -> ${candPath}`);

    if (fs.existsSync(playOutPt)) playPtHistory.push(playOutPt);
    if (fs.existsSync(auctionOutPt)) auctionPtHistory.push(auctionOutPt);

    saveJsonAtomic(statePath, {
      version: 4,
      game: 'briscola',
      completedGen: gen,
    } satisfies BriscolaV4TrainState);

    // Prune shard directories older than gen - 5 to keep 5-gen replay buffer intact while staying lean
    if (gen >= 7) {
      const oldDir = path.join(checkpointDir, 'shards', `g${gen - 6}`);
      if (fs.existsSync(oldDir)) {
        fs.rmSync(oldDir, { recursive: true, force: true });
      }
    }
  }

  // Produce SWA average over the last 5 generations (when using PyTorch)
  if (trainer === 'torch' && playPtHistory.length >= 2 && auctionPtHistory.length >= 2) {
    const swaCount = Math.min(5, playPtHistory.length, auctionPtHistory.length);
    const lastPlayPts = playPtHistory.slice(-swaCount);
    const lastAuctPts = auctionPtHistory.slice(-swaCount);
    const swaPlayPt = path.join(checkpointDir, 'pt', 'play_swa.pt');
    const swaPlayJson = path.join(checkpointDir, 'pt', 'play_swa.json');
    const swaAuctPt = path.join(checkpointDir, 'pt', 'auction_swa.pt');
    const swaAuctJson = path.join(checkpointDir, 'pt', 'auction_swa.json');

    console.log(`\n=== Briscola v4 SWA averaging last ${swaCount} generations ===`);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${lastPlayPts.join(',')}`,
      `--outPt=${swaPlayPt}`,
      `--outJson=${swaPlayJson}`,
    ]);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${lastAuctPts.join(',')}`,
      `--outPt=${swaAuctPt}`,
      `--outJson=${swaAuctJson}`,
    ]);

    const swaPlayW = loadJson<QuantizedMlpWeights>(swaPlayJson);
    const swaAuctW = loadJson<QuantizedMlpWeights>(swaAuctJson);
    if (swaPlayW && swaAuctW) {
      const swaCandPath = path.join(checkpointDir, 'candidates', 'swa.json');
      saveJsonAtomic(swaCandPath, {
        game: 'briscola',
        version: 4,
        gen: gens + 1,
        swa: true,
        auction: swaAuctW,
        play: swaPlayW,
      } satisfies BriscolaV4CandidateFile);
      console.log(`  Saved SWA candidate -> ${swaCandPath}`);
    }
  }

  console.log('\n[Briscola v4] Training pipeline complete!');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.worker === 'true') {
    if (args.phase === 'auction') {
      runAuctionWorkerShard(args);
    } else {
      runPlayWorkerShard(args);
    }
    return;
  }
  await runCoordinator(args);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
