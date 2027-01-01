import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { BotDifficulty } from '../src/games/bisca/biscaEngine';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_PLAYER_COUNT,
  callBriscolaCard,
  computeBriscolaStandings,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
} from '../src/games/briscola/briscolaEngine';
import {
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  shouldBriscolaBotRevealPartner,
} from '../src/games/briscola/briscolaAi';
import {
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  shouldBriscolaMaestroRevealPartner,
  type BriscolaMaestroNets,
  type BriscolaMaestroTuneParams,
} from '../src/games/briscola/briscolaMaestroAi';
import {
  decodeQuantizedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';
import {
  atomicWriteFile,
  defaultWorkers,
  loadJson,
  parseArgs,
  runPool,
  saveJsonAtomic,
} from './lib/trainRuntime';

const SCRIPT_REL = 'scripts/benchBriscolaMaestro.ts';

type OpponentKind = 'installed' | 'baseline' | 'avanzato' | 'intermedio' | 'principiante';

interface BriscolaCandidateJson {
  game: 'briscola';
  version?: number;
  gen?: number;
  swa?: boolean;
  auction?: QuantizedMlpWeights | null;
  play?: QuantizedMlpWeights | null;
}

interface PersonalitySpec {
  id: string;
  name: string;
}

const PERSONALITIES: readonly PersonalitySpec[] = [
  { id: 'imprevedibile', name: 'Jack Sparrow' },
  { id: 'aggressivo', name: 'Davy Jones' },
  { id: 'spietato', name: 'Barbossa' },
  { id: 'impulsivo', name: 'Will Turner' },
  { id: 'guardingo', name: 'Pintel' },
  { id: 'opportunista', name: 'Cotton' },
];

const WORKER_TUNE_PRESET: BriscolaMaestroTuneParams = {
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

interface BriscolaMatchMetrics {
  hands: number;
  auctionsWon: number;
  auctionsSucceeded: number;
  auctionBidSum: number;
  soloCalls: number;
  manualReveals: number;
}

interface ShardResult {
  boardScores: number[];
  games: number;
  firstSum: number;
  latencies: number[];
  metrics: BriscolaMatchMetrics;
}

interface EvalStats {
  label: string;
  boards: number;
  games: number;
  pw: number;
  ci95: number;
  firstPct: number;
  deltaElo: number;
  latency: { avg: number; p95: number; max: number };
  metrics: {
    auctSharePct: number;
    auctWinPct: number;
    avgBid: number;
    soloPct: number;
    revealPct: number;
  };
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pwToDeltaElo(pw: number): number {
  const clamped = Math.max(0.125, Math.min(0.875, pw));
  const pAdj = (clamped - 0.12) / 0.76;
  return 800 * Math.log10(pAdj / (1 - pAdj));
}

function computeCi95(boardScores: number[]): number {
  const n = boardScores.length;
  if (n <= 1) return 0;
  const mean = boardScores.reduce((a, b) => a + b, 0) / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = boardScores[i] - mean;
    sq += d * d;
  }
  return 1.96 * Math.sqrt(sq / (n - 1) / n);
}

function loadBriscolaCandidateNets(candidatePath: string | undefined): BriscolaMaestroNets | undefined {
  if (candidatePath === 'none' || candidatePath === 'baseline') {
    return { auction: null, play: null };
  }
  // undefined causes chooseBriscolaMaestro* to use installed production r1 SWA weights
  if (!candidatePath || candidatePath === 'installed') {
    return undefined;
  }
  const raw = loadJson<BriscolaCandidateJson>(candidatePath);
  if (!raw) throw new Error(`Candidate file not found: ${candidatePath}`);
  return {
    auction: raw.auction ? decodeQuantizedMlp(raw.auction) : null,
    play: raw.play ? decodeQuantizedMlp(raw.play) : null,
  };
}

function opponentToDifficulty(opp: OpponentKind): BotDifficulty {
  if (opp === 'avanzato') return 'difficile';
  if (opp === 'intermedio') return 'intermedio';
  if (opp === 'principiante') return 'principiante';
  return 'maestro';
}

function playSingleBriscolaMatch(params: {
  heroSeat: number;
  heroTier: BotDifficulty;
  oppTier: BotDifficulty;
  heroNets: BriscolaMaestroNets | undefined;
  oppNets: BriscolaMaestroNets | undefined;
  heroTune?: BriscolaMaestroTuneParams;
  oppTune?: BriscolaMaestroTuneParams;
  heroName: string;
  botPersonalities: boolean;
  allowSelfCall: boolean;
  seed: number;
}): {
  pw: number;
  first: number;
  latencies: number[];
  metrics: BriscolaMatchMetrics;
} {
  const {
    heroSeat,
    heroTier,
    oppTier,
    heroNets,
    oppNets,
    heroTune,
    oppTune,
    heroName,
    botPersonalities,
    allowSelfCall,
    seed,
  } = params;

  const rng = createRng(seed);
  const players = Array.from({ length: BRISCOLA_PLAYER_COUNT }, (_, i) => ({
    id: `p${i}`,
    name: i === heroSeat ? heroName : `Bot${i}`,
    isBot: true,
  }));

  let st: BriscolaMatchState = createBriscolaMatch(
    players,
    {
      ...DEFAULT_BRISCOLA_RULES,
      targetScore: 4,
      allowSelfCall,
      botDifficulty: oppTier,
      botPersonalities,
    },
    rng,
    { randomizeDealer: false, randomizeSeating: false }
  );

  const latencies: number[] = [];
  let manualReveals = 0;
  let guard = 0;

  while (st.phase !== 'GAME_OVER' && guard < 1600) {
    guard++;
    if (st.phase === 'AUCTION') {
      const idx = st.turnIndex;
      const isHero = idx === heroSeat;
      const tier = isHero ? heroTier : oppTier;
      const actorId = st.players[idx].id;
      const viewState =
        botPersonalities && !isHero
          ? { ...st, rules: { ...st.rules, botPersonalities: false } }
          : st;
      const act =
        tier === 'maestro'
          ? chooseBriscolaMaestroAuctionAction(
              viewState,
              actorId,
              rng,
              isHero ? heroNets : oppNets,
              isHero ? heroTune : oppTune
            )
          : chooseBriscolaBotAuctionAction(viewState, actorId, tier, rng);
      st =
        act.type === 'bid'
          ? submitBriscolaBid(st, actorId, act.amount)
          : passBriscolaAuction(st, actorId);
    } else if (st.phase === 'CALL_CARD') {
      const idx = st.turnIndex;
      const isHero = idx === heroSeat;
      const tier = isHero ? heroTier : oppTier;
      const actorId = st.players[idx].id;
      const viewState =
        botPersonalities && !isHero
          ? { ...st, rules: { ...st.rules, botPersonalities: false } }
          : st;
      const cid =
        tier === 'maestro'
          ? chooseBriscolaMaestroCalledCard(
              viewState,
              actorId,
              rng,
              isHero ? heroNets : oppNets,
              isHero ? heroTune : oppTune
            )
          : chooseBriscolaBotCalledCard(viewState, actorId, tier, rng);
      st = callBriscolaCard(st, actorId, cid);
    } else if (st.phase === 'PLAYING') {
      for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
        const isHero = i === heroSeat;
        const tier = isHero ? heroTier : oppTier;
        const pid = st.players[i].id;
        const viewState =
          botPersonalities && !isHero
            ? { ...st, rules: { ...st.rules, botPersonalities: false } }
            : st;
        const doRev =
          tier === 'maestro'
            ? shouldBriscolaMaestroRevealPartner(viewState, pid, rng)
            : shouldBriscolaBotRevealPartner(viewState, pid, tier, rng);
        if (doRev) {
          if (isHero) manualReveals += 1;
          st = revealBriscolaPartner(st, pid);
          break;
        }
      }

      const idx = st.turnIndex;
      const isHero = idx === heroSeat;
      const tier = isHero ? heroTier : oppTier;
      const actorId = st.players[idx].id;
      const viewState =
        botPersonalities && !isHero
          ? { ...st, rules: { ...st.rules, botPersonalities: false } }
          : st;
      const t0 = performance.now();
      const card =
        tier === 'maestro'
          ? chooseBriscolaMaestroPlay(
              viewState,
              actorId,
              rng,
              isHero ? heroNets : oppNets,
              isHero ? heroTune : oppTune
            )
          : chooseBriscolaBotPlay(viewState, actorId, tier, rng);
      if (isHero) latencies.push(performance.now() - t0);
      st = playBriscolaCard(st, actorId, card.id);
    } else if (st.phase === 'TRICK_COMPLETE') {
      st = advanceAfterBriscolaTrick(st);
    } else if (st.phase === 'ROUND_SUMMARY') {
      st = startNextBriscolaHand(st, rng);
    }
  }

  const standings = computeBriscolaStandings(st);
  const heroId = `p${heroSeat}`;
  const heroRow = standings.find((r) => r.playerId === heroId)!;

  let beats = 0;
  for (const r of standings) {
    if (r.playerId === heroId) continue;
    if (heroRow.score > r.score) beats += 1;
    else if (heroRow.score === r.score) beats += 0.5;
  }

  return {
    pw: beats / (BRISCOLA_PLAYER_COUNT - 1),
    first: heroRow.isWinner ? 1 / Math.max(1, st.winnerIds.length) : 0,
    latencies,
    metrics: {
      hands: heroRow.handsPlayed,
      auctionsWon: heroRow.auctionsWon,
      auctionsSucceeded: heroRow.auctionsSucceeded,
      auctionBidSum: heroRow.auctionBidSum,
      soloCalls: st.history.filter((h) => h.callerId === heroId && h.isSoloCall).length,
      manualReveals,
    },
  };
}

function runShardWorker(args: Record<string, string>): void {
  const heroTier = (args.heroTier ?? 'maestro') as BotDifficulty;
  const opponent = (args.opponent ?? 'baseline') as OpponentKind;
  const oppTier = opponentToDifficulty(opponent);
  const candidate = args.candidate;
  const oppCandidate = args.oppCandidate;
  const boardStart = Number(args.boardStart ?? 0);
  const boardCount = Number(args.boardCount ?? 10);
  const seats = Number(args.seats ?? 5);
  const seedBase = Number(args.seedBase ?? 50000);
  const env = args.env ?? 'client';
  const heroName = args.heroName ?? 'BotHero';
  const botPersonalities = args.botPersonalities === 'true';
  const allowSelfCall = args.allowSelfCall === 'true';

  const heroNets = loadBriscolaCandidateNets(candidate);
  const oppNets = loadBriscolaCandidateNets(oppCandidate);
  const customTune = args.tuneJson
    ? (JSON.parse(args.tuneJson) as BriscolaMaestroTuneParams)
    : undefined;
  const customOppTune = args.oppTuneJson
    ? (JSON.parse(args.oppTuneJson) as BriscolaMaestroTuneParams)
    : undefined;
  const envBase = env === 'worker' ? WORKER_TUNE_PRESET : undefined;
  const heroTune = envBase || customTune ? { ...envBase, ...customTune } : undefined;
  const oppTune = envBase || customOppTune ? { ...envBase, ...customOppTune } : undefined;

  const seatList = seats === 5 ? [0, 1, 2, 3, 4] : [0, 2];
  const boardScores: number[] = [];
  const allLats: number[] = [];
  let games = 0;
  let firstSum = 0;
  const metrics: BriscolaMatchMetrics = {
    hands: 0,
    auctionsWon: 0,
    auctionsSucceeded: 0,
    auctionBidSum: 0,
    soloCalls: 0,
    manualReveals: 0,
  };

  for (let b = 0; b < boardCount; b++) {
    const boardId = boardStart + b;
    let sumPw = 0;
    for (const seat of seatList) {
      // Same boardSeed across seats -> identical deck deal per hand!
      const res = playSingleBriscolaMatch({
        heroSeat: seat,
        heroTier,
        oppTier,
        heroNets,
        oppNets,
        heroTune,
        oppTune,
        heroName,
        botPersonalities,
        allowSelfCall,
        seed: seedBase + boardId * 97,
      });
      sumPw += res.pw;
      firstSum += res.first;
      games += 1;
      for (const l of res.latencies) allLats.push(l);
      metrics.hands += res.metrics.hands;
      metrics.auctionsWon += res.metrics.auctionsWon;
      metrics.auctionsSucceeded += res.metrics.auctionsSucceeded;
      metrics.auctionBidSum += res.metrics.auctionBidSum;
      metrics.soloCalls += res.metrics.soloCalls;
      metrics.manualReveals += res.metrics.manualReveals;
    }
    boardScores.push(sumPw / seatList.length);
  }

  const payload: ShardResult = {
    boardScores,
    games,
    firstSum,
    latencies: allLats,
    metrics,
  };
  if (args.outFile) {
    saveJsonAtomic(args.outFile, payload);
  } else {
    process.stdout.write(JSON.stringify(payload));
  }
}

function spawnBenchShard(workerArgs: string[], outFile: string): Promise<ShardResult> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve(SCRIPT_REL);
    const child = spawn(
      process.execPath,
      [tsxCli, scriptPath, '--worker', `--outFile=${outFile}`, ...workerArgs],
      { stdio: ['ignore', 'ignore', 'inherit'] }
    );
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`Bench shard exited with code ${code}`));
        return;
      }
      try {
        const res = loadJson<ShardResult>(outFile);
        if (!res) throw new Error(`Missing shard output ${outFile}`);
        fs.rmSync(outFile, { force: true });
        resolve(res);
      } catch (e) {
        reject(e);
      }
    });
    child.on('error', reject);
  });
}

async function runParallelEval(params: {
  label: string;
  heroTier: BotDifficulty;
  opponent: OpponentKind;
  candidate?: string;
  oppCandidate?: string;
  tune?: BriscolaMaestroTuneParams;
  oppTune?: BriscolaMaestroTuneParams;
  env?: 'client' | 'worker';
  boards: number;
  seats?: number;
  workers: number;
  seedBase?: number;
  heroName?: string;
  botPersonalities?: boolean;
  allowSelfCall?: boolean;
}): Promise<EvalStats> {
  const {
    label,
    heroTier,
    opponent,
    candidate,
    oppCandidate,
    tune,
    oppTune,
    env = 'client',
    boards,
    seats = 5,
    workers,
    seedBase = 50000,
    heroName = 'BotHero',
    botPersonalities = false,
    allowSelfCall = false,
  } = params;

  const shardCount = Math.min(boards, Math.max(1, workers));
  const baseB = Math.floor(boards / shardCount);
  const remB = boards % shardCount;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'briscola-bench-'));

  let offset = 0;
  const tasks: (() => Promise<ShardResult>)[] = [];
  for (let s = 0; s < shardCount; s++) {
    const cnt = baseB + (s < remB ? 1 : 0);
    const start = offset;
    offset += cnt;
    const outFile = path.join(tmpDir, `s${s}.json`);
    const wArgs = [
      `--heroTier=${heroTier}`,
      `--opponent=${opponent}`,
      `--boardStart=${start}`,
      `--boardCount=${cnt}`,
      `--seats=${seats}`,
      `--seedBase=${seedBase}`,
      `--env=${env}`,
      `--heroName=${heroName}`,
      `--botPersonalities=${botPersonalities ? 'true' : 'false'}`,
      `--allowSelfCall=${allowSelfCall ? 'true' : 'false'}`,
    ];
    if (candidate) wArgs.push(`--candidate=${candidate}`);
    if (oppCandidate) wArgs.push(`--oppCandidate=${oppCandidate}`);
    if (tune) wArgs.push(`--tuneJson=${JSON.stringify(tune)}`);
    if (oppTune) wArgs.push(`--oppTuneJson=${JSON.stringify(oppTune)}`);
    tasks.push(() => spawnBenchShard(wArgs, outFile));
  }

  let shards: ShardResult[];
  try {
    shards = await runPool(tasks, workers);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const boardScores: number[] = [];
  const allLats: number[] = [];
  let games = 0;
  let firstSum = 0;
  const m: BriscolaMatchMetrics = {
    hands: 0,
    auctionsWon: 0,
    auctionsSucceeded: 0,
    auctionBidSum: 0,
    soloCalls: 0,
    manualReveals: 0,
  };

  for (const sh of shards) {
    for (const x of sh.boardScores) boardScores.push(x);
    for (const l of sh.latencies) allLats.push(l);
    games += sh.games;
    firstSum += sh.firstSum;
    m.hands += sh.metrics.hands;
    m.auctionsWon += sh.metrics.auctionsWon;
    m.auctionsSucceeded += sh.metrics.auctionsSucceeded;
    m.auctionBidSum += sh.metrics.auctionBidSum;
    m.soloCalls += sh.metrics.soloCalls;
    m.manualReveals += sh.metrics.manualReveals;
  }

  const pw = boardScores.reduce((a, b) => a + b, 0) / Math.max(1, boardScores.length);
  const ci95 = computeCi95(boardScores);
  allLats.sort((a, b) => a - b);
  const avgLat = allLats.reduce((a, b) => a + b, 0) / Math.max(1, allLats.length);
  const p95Lat = allLats[Math.min(allLats.length - 1, Math.floor(allLats.length * 0.95))] ?? 0;
  const maxLat = allLats[allLats.length - 1] ?? 0;

  return {
    label,
    boards: boardScores.length,
    games,
    pw,
    ci95,
    firstPct: (100 * firstSum) / Math.max(1, games),
    deltaElo: pwToDeltaElo(pw),
    latency: {
      avg: Number(avgLat.toFixed(2)),
      p95: Number(p95Lat.toFixed(2)),
      max: Number(maxLat.toFixed(2)),
    },
    metrics: {
      auctSharePct: m.hands > 0 ? Number(((100 * m.auctionsWon) / m.hands).toFixed(1)) : 0,
      auctWinPct:
        m.auctionsWon > 0 ? Number(((100 * m.auctionsSucceeded) / m.auctionsWon).toFixed(1)) : 0,
      avgBid: m.auctionsWon > 0 ? Number((m.auctionBidSum / m.auctionsWon).toFixed(1)) : 0,
      soloPct: m.auctionsWon > 0 ? Number(((100 * m.soloCalls) / m.auctionsWon).toFixed(1)) : 0,
      revealPct: m.hands > 0 ? Number(((100 * m.manualReveals) / m.hands).toFixed(1)) : 0,
    },
  };
}

function listCandidateFiles(checkpointDir: string): { name: string; filePath: string }[] {
  const dir = path.join(checkpointDir, 'candidates');
  if (!fs.existsSync(dir)) return [];
  const entries = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const m = /^gen(\d+)\.json$/.exec(f);
      return {
        name: f.replace(/\.json$/, ''),
        filePath: path.join(dir, f),
        order: m ? Number(m[1]) : f === 'swa.json' ? 9999 : 5000,
      };
    })
    .sort((a, b) => a.order - b.order);
  return entries.map(({ name, filePath }) => ({ name, filePath }));
}

async function runEvalAll(args: Record<string, string>): Promise<void> {
  const checkpointDir = path.resolve(args.checkpointDir ?? '/opt/ck/briscola');
  const profile = args.profile ?? 'cloud';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));

  const baseBoards = isSmoke ? 4 : 120;
  const screenBoards = isSmoke ? 4 : 80;
  const finalBoards = isSmoke ? 4 : 200;
  const finalAvzBoards = isSmoke ? 4 : 120;
  const seats = isSmoke ? 2 : 5;

  console.log(`[Briscola Eval] profile=${profile} workers=${workers} dir=${checkpointDir}`);

  // 1. Anchor baseline (installed production r1 SWA Maestro) vs 4x Avanzato
  const baselineVsAvz = await runParallelEval({
    label: 'Maestro-r1-prod vs 4x Avanzato',
    heroTier: 'maestro',
    opponent: 'avanzato',
    candidate: 'installed',
    boards: baseBoards,
    seats,
    workers,
    seedBase: 100000,
    allowSelfCall: true,
  });
  const baselineElo = Math.round(2000 + baselineVsAvz.deltaElo);
  console.log(
    `  Installed r1 prod vs Avanzato: pw=${(baselineVsAvz.pw * 100).toFixed(1)}% ±${(baselineVsAvz.ci95 * 100).toFixed(1)}% | ELO=${baselineElo} | lat=${baselineVsAvz.latency.avg}/${baselineVsAvz.latency.p95}ms`
  );

  // 2. Screen all trained candidates directly H2H vs 4x Installed r1 Prod Maestro
  const cands = listCandidateFiles(checkpointDir);
  const screening: { name: string; filePath: string; stats: EvalStats }[] = [];

  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    const stats = await runParallelEval({
      label: `${c.name} vs 4x Installed-r1`,
      heroTier: 'maestro',
      opponent: 'installed',
      candidate: c.filePath,
      oppCandidate: 'installed',
      boards: screenBoards,
      seats,
      workers,
      seedBase: 200000,
      allowSelfCall: true,
    });
    screening.push({ ...c, stats });
    console.log(
      `  [Screen] ${c.name}: pw=${(stats.pw * 100).toFixed(1)}% ±${(stats.ci95 * 100).toFixed(1)}% (${stats.deltaElo >= 0 ? '+' : ''}${Math.round(stats.deltaElo)} vs r1) | auct=${stats.metrics.auctWinPct}% (avg ${stats.metrics.avgBid})`
    );
  }

  // 3. Pick top 3 + swa for deep final evaluation
  const rankedScreen = [...screening].sort((a, b) => b.stats.pw - a.stats.pw);
  const finalistsMap = new Map<string, { name: string; filePath: string }>();
  for (const r of rankedScreen.slice(0, 3)) finalistsMap.set(r.name, { name: r.name, filePath: r.filePath });
  const swaEntry = cands.find((c) => c.name === 'swa');
  if (swaEntry) finalistsMap.set(swaEntry.name, swaEntry);

  const finals: {
    name: string;
    filePath: string;
    vsBaseline: EvalStats;
    vsAvanzato: EvalStats;
    workerLat: EvalStats['latency'];
    elo: number;
  }[] = [];

  for (const f of finalistsMap.values()) {
    const vsBaseline = await runParallelEval({
      label: `${f.name} vs 4x Installed-r1 (final)`,
      heroTier: 'maestro',
      opponent: 'installed',
      candidate: f.filePath,
      oppCandidate: 'installed',
      boards: finalBoards,
      seats,
      workers,
      seedBase: 300000,
      allowSelfCall: true,
    });
    const vsAvanzato = await runParallelEval({
      label: `${f.name} vs 4x Avanzato (final)`,
      heroTier: 'maestro',
      opponent: 'avanzato',
      candidate: f.filePath,
      boards: finalAvzBoards,
      seats,
      workers,
      seedBase: 400000,
      allowSelfCall: true,
    });
    const workerCheck = await runParallelEval({
      label: `${f.name} worker latency`,
      heroTier: 'maestro',
      opponent: 'avanzato',
      candidate: f.filePath,
      env: 'worker',
      boards: isSmoke ? 2 : 24,
      seats: 2,
      workers,
      seedBase: 450000,
      allowSelfCall: true,
    });
    const elo = Math.round(2000 + vsAvanzato.deltaElo);
    finals.push({
      ...f,
      vsBaseline,
      vsAvanzato,
      workerLat: workerCheck.latency,
      elo,
    });
    console.log(
      `  [Final] ${f.name}: vsR1=${(vsBaseline.pw * 100).toFixed(1)}% ±${(vsBaseline.ci95 * 100).toFixed(1)}% | vsAvz=${(vsAvanzato.pw * 100).toFixed(1)}% (ELO ${elo}) | workerLat=${workerCheck.latency.avg}/${workerCheck.latency.p95}ms`
    );
  }

  finals.sort((a, b) => b.vsBaseline.pw - a.vsBaseline.pw);
  const champion = finals[0] ?? null;

  const evalDir = path.join(checkpointDir, 'eval');
  fs.mkdirSync(evalDir, { recursive: true });

  const report = {
    game: 'briscola',
    generatedAt: new Date().toISOString(),
    profile,
    baselineVsAvanzato: { ...baselineVsAvz, elo: baselineElo },
    screening: screening.map((s) => ({ name: s.name, ...s.stats })),
    finals: finals.map((f) => ({
      name: f.name,
      filePath: f.filePath,
      elo: f.elo,
      vsBaseline: f.vsBaseline,
      vsAvanzato: f.vsAvanzato,
      workerLatency: f.workerLat,
    })),
    bestCandidate: champion
      ? {
          name: champion.name,
          filePath: champion.filePath,
          elo: champion.elo,
          vsBaselinePw: champion.vsBaseline.pw,
          vsBaselineCi95: champion.vsBaseline.ci95,
          vsBaselineDeltaElo: Math.round(champion.vsBaseline.deltaElo),
          workerLatency: champion.workerLat,
        }
      : null,
  };

  saveJsonAtomic(path.join(evalDir, 'report.json'), report);

  const mdLines: string[] = [
    `# Briscola a 5 Maestro v4 Evaluation (${profile})`,
    '',
    `Generato: ${report.generatedAt}`,
    '',
    `## Installed r1 Prod vs 4× Avanzato`,
    `- pw: ${(baselineVsAvz.pw * 100).toFixed(1)}% ± ${(baselineVsAvz.ci95 * 100).toFixed(1)}% | ELO raw: **${baselineElo}** (Avanzato=2000) | win: ${baselineVsAvz.firstPct.toFixed(1)}% | auctOK: ${baselineVsAvz.metrics.auctWinPct}% (avgBid ${baselineVsAvz.metrics.avgBid})`,
    '',
    `## Screening (vs 4× Installed r1 Prod)`,
    `| Cand | pw | ± ci95 | ΔELO vs r1 | win% | auctOK% | avgBid |`,
    `| --- | --- | --- | --- | --- | --- | --- |`,
    ...screening.map(
      (s) =>
        `| ${s.name} | ${(s.stats.pw * 100).toFixed(1)}% | ±${(s.stats.ci95 * 100).toFixed(1)}% | ${s.stats.deltaElo >= 0 ? '+' : ''}${Math.round(s.stats.deltaElo)} | ${s.stats.firstPct.toFixed(1)}% | ${s.stats.metrics.auctWinPct}% | ${s.stats.metrics.avgBid} |`
    ),
    '',
    `## Finale (Deep Eval)`,
    `| Cand | vs r1 pw | ΔELO vs r1 | vs Avz pw | ELO raw | Worker avg/p95 ms |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...finals.map(
      (f) =>
        `| ${f.name} | ${(f.vsBaseline.pw * 100).toFixed(1)}% ±${(f.vsBaseline.ci95 * 100).toFixed(1)}% | ${f.vsBaseline.deltaElo >= 0 ? '+' : ''}${Math.round(f.vsBaseline.deltaElo)} | ${(f.vsAvanzato.pw * 100).toFixed(1)}% ±${(f.vsAvanzato.ci95 * 100).toFixed(1)}% | **${f.elo}** | ${f.workerLat.avg}/${f.workerLat.p95} ms |`
    ),
    '',
    champion
      ? `**Campione:** \`${champion.name}\` (vs r1 ${(champion.vsBaseline.pw * 100).toFixed(1)}%, ELO raw ${champion.elo}, Worker ${champion.workerLat.avg}/${champion.workerLat.p95} ms)`
      : `**Nessun candidato valutato.**`,
  ];
  atomicWriteFile(path.join(evalDir, 'report.md'), mdLines.join('\n') + '\n');
  console.log(`[Briscola Eval] Saved report -> ${path.join(evalDir, 'report.md')}`);
}

async function runTune(args: Record<string, string>): Promise<void> {
  const checkpointDir = path.resolve(args.checkpointDir ?? '/opt/ck/briscola');
  const outDir = path.resolve(args.outDir ?? path.join(checkpointDir, 'tuning'));
  const profile = args.profile ?? 'cloud';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));

  const report = loadJson<{ bestCandidate?: { name: string; filePath: string } }>(
    path.join(checkpointDir, 'eval', 'report.json')
  );
  const bestPath = args.candidate ?? report?.bestCandidate?.filePath ?? 'baseline';
  const bestName = report?.bestCandidate?.name ?? 'baseline';

  const presets: { name: string; tune: BriscolaMaestroTuneParams }[] = [
    { name: 'default', tune: {} },
    { name: 'q_016', tune: { qPriorBlend: 0.16 } },
    { name: 'q_024', tune: { qPriorBlend: 0.24 } },
    { name: 'q_034', tune: { qPriorBlend: 0.34 } },
    { name: 'auct_055', tune: { auctionNetBlend: 0.55 } },
    { name: 'auct_068', tune: { auctionNetBlend: 0.68 } },
    { name: 'auct_078', tune: { auctionNetBlend: 0.78 } },
    { name: 'bid_bold_026', tune: { auctionEvBuffer: 0.26 } },
    { name: 'bid_mid_036', tune: { auctionEvBuffer: 0.36 } },
    { name: 'bid_tight_046', tune: { auctionEvBuffer: 0.46 } },
    {
      name: 'max_search',
      tune: {
        worldsEarly: 72,
        worldsMid: 84,
        worlds3Trick: 64,
        worlds2Trick: 96,
        ab3NodeLimit: 1800,
        refineWorlds: 28,
        maxCandidatesEarly: 8,
        maxTimeMs: 0,
      },
    },
    {
      name: 'worker_fast',
      tune: { ...WORKER_TUNE_PRESET, qPriorBlend: 0.24, auctionNetBlend: 0.68 },
    },
  ];

  const activePresets = isSmoke ? presets.slice(0, 3) : presets;
  const boards = isSmoke ? 4 : 120;
  const seats = isSmoke ? 2 : 5;

  console.log(`[Briscola Tune] candidate=${bestName} (${bestPath}) presets=${activePresets.length} boards=${boards}`);

  const results: { name: string; tune: BriscolaMaestroTuneParams; stats: EvalStats; workerLat: EvalStats['latency'] }[] = [];
  for (const p of activePresets) {
    const stats = await runParallelEval({
      label: `tune:${p.name}`,
      heroTier: 'maestro',
      opponent: 'installed',
      candidate: bestPath,
      oppCandidate: 'installed',
      tune: p.tune,
      boards,
      seats,
      workers,
      seedBase: 500000,
      allowSelfCall: true,
    });
    const wCheck = await runParallelEval({
      label: `tune-w:${p.name}`,
      heroTier: 'maestro',
      opponent: 'avanzato',
      candidate: bestPath,
      tune: p.tune,
      env: 'worker',
      boards: isSmoke ? 2 : 20,
      seats: 2,
      workers,
      seedBase: 550000,
      allowSelfCall: true,
    });
    results.push({ name: p.name, tune: p.tune, stats, workerLat: wCheck.latency });
    console.log(
      `  [Tune] ${p.name}: pw=${(stats.pw * 100).toFixed(1)}% ±${(stats.ci95 * 100).toFixed(1)}% (${stats.deltaElo >= 0 ? '+' : ''}${Math.round(stats.deltaElo)} vs r1) | auct=${stats.metrics.auctWinPct}% (${stats.metrics.avgBid}) | workerLat=${wCheck.latency.avg}/${wCheck.latency.p95}ms`
    );
  }

  // Prefer presets within Worker latency budget (avg <= 11ms, p95 <= 25ms)
  const valid = results.filter((r) => r.workerLat.avg <= 11 && r.workerLat.p95 <= 25);
  const pool = valid.length > 0 ? valid : results;
  pool.sort((a, b) => b.stats.pw - a.stats.pw);
  const winner = pool[0];

  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    game: 'briscola',
    generatedAt: new Date().toISOString(),
    profile,
    candidateName: bestName,
    candidatePath: bestPath,
    bestPreset: {
      name: winner.name,
      tune: winner.tune,
      pw: winner.stats.pw,
      ci95: winner.stats.ci95,
      deltaElo: Math.round(winner.stats.deltaElo),
      workerLatency: winner.workerLat,
    },
    presets: results.map((r) => ({
      name: r.name,
      tune: r.tune,
      pw: r.stats.pw,
      ci95: r.stats.ci95,
      deltaElo: Math.round(r.stats.deltaElo),
      auctWinPct: r.stats.metrics.auctWinPct,
      avgBid: r.stats.metrics.avgBid,
      workerLatency: r.workerLat,
    })),
  };

  saveJsonAtomic(path.join(outDir, 'briscola_tune.json'), payload);

  const md = [
    `# Briscola a 5 Maestro Tuning (${profile})`,
    '',
    `Candidato: \`${bestName}\` | Generato: ${payload.generatedAt}`,
    '',
    `| Preset | vs Base pw | ± ci95 | ΔELO vs Base | auctOK% | avgBid | Worker avg/p95 |`,
    `| --- | --- | --- | --- | --- | --- | --- |`,
    ...results.map(
      (r) =>
        `| ${r.name} | ${(r.stats.pw * 100).toFixed(1)}% | ±${(r.stats.ci95 * 100).toFixed(1)}% | ${r.stats.deltaElo >= 0 ? '+' : ''}${Math.round(r.stats.deltaElo)} | ${r.stats.metrics.auctWinPct}% | ${r.stats.metrics.avgBid} | ${r.workerLat.avg}/${r.workerLat.p95} ms |`
    ),
    '',
    `**Miglior preset:** \`${winner.name}\` (\`${JSON.stringify(winner.tune)}\`)`,
  ];
  atomicWriteFile(path.join(outDir, 'briscola_tune.md'), md.join('\n') + '\n');
  console.log(`[Briscola Tune] Saved -> ${path.join(outDir, 'briscola_tune.md')}`);
}

async function runCalibrate(args: Record<string, string>): Promise<void> {
  const checkpointDir = path.resolve(args.checkpointDir ?? '/opt/ck/briscola');
  const outDir = path.resolve(args.outDir ?? path.join(checkpointDir, 'calibration'));
  const profile = args.profile ?? 'cloud';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));

  const report = loadJson<{ bestCandidate?: { name: string; filePath: string } }>(
    path.join(checkpointDir, 'eval', 'report.json')
  );
  const tuneFile = args.tuneFile
    ? loadJson<{ bestPreset?: { name: string; tune: BriscolaMaestroTuneParams } }>(path.resolve(args.tuneFile))
    : null;

  const bestPath = args.candidate ?? report?.bestCandidate?.filePath ?? 'baseline';
  const bestName = report?.bestCandidate?.name ?? 'baseline';
  const bestTune = tuneFile?.bestPreset?.tune;

  const ladderBoards = isSmoke ? 4 : 120;
  const persBoards = isSmoke ? 2 : 60;
  const seats = isSmoke ? 2 : 5;

  console.log(`[Briscola Calibrate] profile=${profile} workers=${workers} champion=${bestName}`);

  // 1. 4-Tier ELO Ladder anchored at Maestro = 2400 AND Avanzato = 2000 reference!
  const pVsI = await runParallelEval({
    label: 'Principiante vs 4x Intermedio',
    heroTier: 'principiante',
    opponent: 'intermedio',
    boards: ladderBoards,
    seats,
    workers,
    seedBase: 610000,
  });
  const iVsA = await runParallelEval({
    label: 'Intermedio vs 4x Avanzato',
    heroTier: 'intermedio',
    opponent: 'avanzato',
    boards: ladderBoards,
    seats,
    workers,
    seedBase: 620000,
  });
  const mBaseVsA = await runParallelEval({
    label: 'Maestro-baseline vs 4x Avanzato',
    heroTier: 'maestro',
    opponent: 'avanzato',
    candidate: 'baseline',
    boards: ladderBoards,
    seats,
    workers,
    seedBase: 630000,
  });
  const mChampVsA = await runParallelEval({
    label: `Maestro-${bestName} vs 4x Avanzato`,
    heroTier: 'maestro',
    opponent: 'avanzato',
    candidate: bestPath,
    tune: bestTune,
    boards: ladderBoards,
    seats,
    workers,
    seedBase: 640000,
  });
  const mChampVsBase = await runParallelEval({
    label: `Maestro-${bestName} vs 4x Maestro-baseline`,
    heroTier: 'maestro',
    opponent: 'baseline',
    candidate: bestPath,
    tune: bestTune,
    boards: ladderBoards,
    seats,
    workers,
    seedBase: 650000,
  });

  // Compute ELO ladder anchored at Avanzato = 2000 (raw) AND anchored at Maestro-champ = 2400!
  const rawAvz = 2000;
  const rawInt = Math.round(rawAvz + iVsA.deltaElo);
  const rawPri = Math.round(rawInt + pVsI.deltaElo);
  const rawMBase = Math.round(rawAvz + mBaseVsA.deltaElo);
  const rawMChamp = Math.round(rawAvz + mChampVsA.deltaElo);

  const shiftTo2400 = 2400 - rawMChamp;
  const anchored2400 = {
    maestro: 2400,
    avanzato: rawAvz + shiftTo2400,
    intermedio: rawInt + shiftTo2400,
    principiante: rawPri + shiftTo2400,
  };

  console.log(
    `  [Ladder Raw Avz=2000] P=${rawPri} | I=${rawInt} | A=${rawAvz} | M-base=${rawMBase} | M-${bestName}=${rawMChamp}`
  );
  console.log(
    `  [Ladder Anchored M=2400] P=${anchored2400.principiante} | I=${anchored2400.intermedio} | A=${anchored2400.avanzato} | M=2400`
  );

  // 2. All 6 pirate personalities across tiers (Maestro + Avanzato + Intermedio + Principiante)
  const tiersToCheck: { tier: BotDifficulty; opp: OpponentKind; label: string }[] = [
    { tier: 'maestro', opp: 'baseline', label: 'maestro' },
    { tier: 'difficile', opp: 'avanzato', label: 'avanzato' },
    { tier: 'intermedio', opp: 'intermedio', label: 'intermedio' },
    { tier: 'principiante', opp: 'principiante', label: 'principiante' },
  ];
  const activeTiers = isSmoke ? tiersToCheck.slice(0, 2) : tiersToCheck;

  const personalitiesReport: {
    tier: string;
    personalityId: string;
    botName: string;
    pw: number;
    ci95: number;
    eloDelta: number;
    metrics: EvalStats['metrics'];
  }[] = [];

  for (const t of activeTiers) {
    for (let pi = 0; pi < PERSONALITIES.length; pi++) {
      const p = PERSONALITIES[pi];
      const st = await runParallelEval({
        label: `${t.label}:${p.name}`,
        heroTier: t.tier,
        opponent: t.opp,
        candidate: t.tier === 'maestro' ? bestPath : undefined,
        oppCandidate: t.tier === 'maestro' ? bestPath : undefined,
        tune: t.tier === 'maestro' ? bestTune : undefined,
        oppTune: t.tier === 'maestro' ? bestTune : undefined,
        boards: persBoards,
        seats,
        workers,
        seedBase: 700000 + pi * 1000,
        heroName: p.name,
        botPersonalities: true,
        allowSelfCall: true,
      });
      personalitiesReport.push({
        tier: t.label,
        personalityId: p.id,
        botName: p.name,
        pw: st.pw,
        ci95: st.ci95,
        eloDelta: Math.round(st.deltaElo),
        metrics: st.metrics,
      });
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    game: 'briscola',
    generatedAt: new Date().toISOString(),
    profile,
    champion: { name: bestName, path: bestPath, tune: bestTune ?? {} },
    ladderRawAvz2000: {
      principiante: rawPri,
      intermedio: rawInt,
      avanzato: rawAvz,
      maestroBaseline: rawMBase,
      maestroChampion: rawMChamp,
    },
    ladderAnchoredMaestro2400: anchored2400,
    matches: {
      principianteVsIntermedio: pVsI,
      intermedioVsAvanzato: iVsA,
      maestroBaselineVsAvanzato: mBaseVsA,
      maestroChampionVsAvanzato: mChampVsA,
      maestroChampionVsBaseline: mChampVsBase,
    },
    personalities: personalitiesReport,
  };

  saveJsonAtomic(path.join(outDir, 'briscola_calibration.json'), payload);

  const md = [
    `# Briscola a 5 Calibrazione ELO & Personalità (${profile})`,
    '',
    `Campione Maestro: \`${bestName}\` | Generato: ${payload.generatedAt}`,
    '',
    `## Scala ELO Empirica (5 giocatori duplicate-seat)`,
    `- **Scala grezza (Avanzato = 2000)**: Principiante **${rawPri}** | Intermedio **${rawInt}** | Avanzato **2000** | Maestro-base **${rawMBase}** | Maestro-${bestName} **${rawMChamp}**`,
    `- **Scala ancorata (Maestro = 2400)**: Principiante **${anchored2400.principiante}** (target 1000) | Intermedio **${anchored2400.intermedio}** (target 1500) | Avanzato **${anchored2400.avanzato}** (target 2000) | Maestro **2400**`,
    '',
    `| Sfida | pw | ± ci95 | ΔELO | win% | auctOK% | avgBid | lat avg/p95 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...[pVsI, iVsA, mBaseVsA, mChampVsA, mChampVsBase].map(
      (x) =>
        `| ${x.label} | ${(x.pw * 100).toFixed(1)}% | ±${(x.ci95 * 100).toFixed(1)}% | ${x.deltaElo >= 0 ? '+' : ''}${Math.round(x.deltaElo)} | ${x.firstPct.toFixed(1)}% | ${x.metrics.auctWinPct}% | ${x.metrics.avgBid} | ${x.latency.avg}/${x.latency.p95}ms |`
    ),
    '',
    `## Personalità Pirata (1 personalità vs 4 neutri pari livello)`,
    `| Livello | Pirata | ΔELO | pw | auctShare% | auctOK% | avgBid | solo% | reveal% |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...personalitiesReport.map(
      (p) =>
        `| ${p.tier} | ${p.botName} (${p.personalityId}) | ${p.eloDelta >= 0 ? '+' : ''}${p.eloDelta} | ${(p.pw * 100).toFixed(1)}% | ${p.metrics.auctSharePct}% | ${p.metrics.auctWinPct}% | ${p.metrics.avgBid} | ${p.metrics.soloPct}% | ${p.metrics.revealPct}% |`
    ),
  ];
  atomicWriteFile(path.join(outDir, 'briscola_calibration.md'), md.join('\n') + '\n');
  console.log(`[Briscola Calibrate] Saved -> ${path.join(outDir, 'briscola_calibration.md')}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.worker === 'true') {
    runShardWorker(args);
    return;
  }

  const mode = args.mode ?? 'h2h';
  if (mode === 'evalAll') {
    await runEvalAll(args);
    return;
  }
  if (mode === 'tune') {
    await runTune(args);
    return;
  }
  if (mode === 'calibrate') {
    await runCalibrate(args);
    return;
  }

  // Default: single h2h run
  const heroTier = (args.heroTier ?? 'maestro') as BotDifficulty;
  const opponent = (args.opponent ?? 'baseline') as OpponentKind;
  const boards = Number(args.boards ?? 40);
  const seats = Number(args.seats ?? 5);
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const env = (args.env ?? 'client') as 'client' | 'worker';
  const tune = args.tuneJson
    ? (JSON.parse(args.tuneJson) as BriscolaMaestroTuneParams)
    : undefined;

  const stats = await runParallelEval({
    label: `${heroTier}(${args.candidate ?? 'default'}) vs 4x ${opponent}`,
    heroTier,
    opponent,
    candidate: args.candidate,
    oppCandidate: args.oppCandidate,
    tune,
    env,
    boards,
    seats,
    workers,
    seedBase: Number(args.seedBase ?? 50000),
    heroName: args.heroName ?? 'BotHero',
    botPersonalities: args.botPersonalities === 'true',
    allowSelfCall: args.allowSelfCall === 'true',
  });
  console.log(JSON.stringify(stats, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
