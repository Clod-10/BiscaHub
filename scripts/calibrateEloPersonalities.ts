import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  advanceAfterTrick,
  computeMatchStandings,
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  startNextRound,
  submitDeclaration,
  type BiscaMatchState,
  type BotDifficulty,
} from '../src/games/bisca/biscaEngine';
import {
  cardScore,
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
} from '../src/games/bisca/biscaAi';
import {
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
  type BiscaMaestroNets,
  type BiscaMaestroTuneParams,
} from '../src/games/bisca/biscaMaestroAi';
import {
  advanceAfterTressetteTrick,
  computeTressetteStandings,
  createTressetteMatch,
  playTressetteCard,
  startNextTressetteHand,
} from '../src/games/tressette/tressetteEngine';
import {
  chooseTressetteBotPlay,
  toFastCard,
} from '../src/games/tressette/tressetteAi';
import {
  chooseTressetteMaestroPlay,
  type TressetteMaestroTuneParams,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  decodeQuantizedMlp,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';
import {
  atomicWriteFile,
  defaultWorkers,
  parseArgs,
  runPool,
  saveJsonAtomic,
} from './lib/trainRuntime';

type GameKind = 'bisca' | 'tressette';
type PersonalitySpec = { id: string; name: string };

const PERSONALITIES: readonly PersonalitySpec[] = [
  { id: 'imprevedibile', name: 'Jack Sparrow' },
  { id: 'aggressivo', name: 'Davy Jones' },
  { id: 'spietato', name: 'Barbossa' },
  { id: 'impulsivo', name: 'Will Turner' },
  { id: 'guardingo', name: 'Pintel' },
  { id: 'opportunista', name: 'Cotton' },
];

interface BiscaMetrics {
  bids: number;
  bidSum: number;
  zeroBids: number;
  exactBids: number;
  rounds: number;
  leads: number;
  leadScoreSum: number;
  trapsInflicted: number;
  trapsSuffered: number;
}

interface TressetteMetrics {
  hands: number;
  handPtsSum: number;
  zeroHands: number;
  leads: number;
  bastoniLeads: number;
  leadPowerSum: number;
}

interface ChildResult {
  boardScores: number[];
  games: number;
  firstCount: number;
  biscaMetrics?: BiscaMetrics;
  tressetteMetrics?: TressetteMetrics;
}

interface EvalSummary {
  label: string;
  heroTier: BotDifficulty;
  oppTier: BotDifficulty;
  players: number;
  boards: number;
  games: number;
  pw: number;
  ci95: number;
  firstPct: number;
  elo?: number;
  candidate?: string;
}

interface PersonalitySummary {
  tier: BotDifficulty;
  personalityId: string;
  botName: string;
  boards: number;
  games: number;
  pw: number;
  ci95: number;
  eloDelta: number;
  behavior: Record<string, number>;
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

function pwToElo(pw: number, oppElo: number): number {
  const clamped = Math.max(0.125, Math.min(0.875, pw));
  const pAdj = (clamped - 0.12) / 0.76;
  return oppElo + 800 * Math.log10(pAdj / (1 - pAdj));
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

function emptyBiscaMetrics(): BiscaMetrics {
  return {
    bids: 0,
    bidSum: 0,
    zeroBids: 0,
    exactBids: 0,
    rounds: 0,
    leads: 0,
    leadScoreSum: 0,
    trapsInflicted: 0,
    trapsSuffered: 0,
  };
}

function emptyTressetteMetrics(): TressetteMetrics {
  return {
    hands: 0,
    handPtsSum: 0,
    zeroHands: 0,
    leads: 0,
    bastoniLeads: 0,
    leadPowerSum: 0,
  };
}

function loadBiscaCand(filePath: string | undefined): BiscaMaestroNets | undefined {
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    game: string;
    bid: QuantizedMlpWeights;
    play: QuantizedMlpWeights;
    worldValue?: QuantizedMlpWeights;
  };
  if (raw.game !== 'bisca') return undefined;
  return {
    bid: decodeQuantizedMlp(raw.bid),
    play: decodeQuantizedMlp(raw.play),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function loadTressetteCand(
  filePath: string | undefined
): { q: DecodedMlp; worldValue?: DecodedMlp } | undefined {
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    game: string;
    q: QuantizedMlpWeights;
    worldValue?: QuantizedMlpWeights;
  };
  if (raw.game !== 'tressette') return undefined;
  return {
    q: decodeQuantizedMlp(raw.q),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function setWorkerNavigator(): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Cloudflare-Workers' },
    configurable: true,
  });
}

function runBiscaChild(params: {
  heroTier: BotDifficulty;
  oppTier: BotDifficulty;
  players: number;
  boardStart: number;
  boardEnd: number;
  seed: number;
  candidate?: string;
  tuneJson?: string;
  heroName?: string;
  heroPersonalities: boolean;
  trackMetrics: boolean;
}): ChildResult {
  setWorkerNavigator();
  const { heroTier, oppTier, players: playerCount, boardStart, boardEnd, seed, heroPersonalities, trackMetrics } = params;
  const baseCandNets = loadBiscaCand(params.candidate);
  const tuneParams = params.tuneJson
    ? (JSON.parse(params.tuneJson) as BiscaMaestroTuneParams)
    : undefined;
  const candNets: BiscaMaestroNets | undefined =
    baseCandNets || tuneParams
      ? { ...(baseCandNets ?? {}), ...(tuneParams ? { tune: tuneParams } : {}) }
      : undefined;
  const heroLabel = params.heroName ?? 'Hero';

  const boardScores: number[] = [];
  let games = 0;
  let firstCount = 0;
  const metrics = emptyBiscaMetrics();

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;
    let boardPwSum = 0;

    for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
      const players = Array.from({ length: playerCount }, (_, idx) => ({
        id: `p${idx + 1}`,
        name: idx === heroSeat ? heroLabel : `Opp${idx + 1}`,
        isBot: true,
      }));
      let state: BiscaMatchState = createMatch(
        players,
        {
          ...DEFAULT_BISCA_RULES,
          initialCards: 5,
          initialLives: 3,
          botDifficulty: oppTier,
          botPersonalities: false,
        },
        createRng(dealSeed)
      );
      let roundIdx = 0;
      const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 29));
      let guard = 600;

      while (guard-- > 0 && state.phase !== 'GAME_OVER') {
        if (state.phase === 'BIDDING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const viewState: BiscaMatchState = {
            ...state,
            rules: {
              ...state.rules,
              botDifficulty: isHero ? heroTier : oppTier,
              botPersonalities: isHero ? heroPersonalities : false,
            },
          };
          const bid =
            isHero && heroTier === 'maestro'
              ? chooseBiscaMaestroDeclaration(viewState, p.id, aiRng, candNets)
              : chooseSmartBotDeclaration(viewState, p.id, aiRng);
          if (trackMetrics && isHero) {
            metrics.bids++;
            metrics.bidSum += bid;
            if (bid === 0) metrics.zeroBids++;
          }
          state = submitDeclaration(state, p.id, bid);
        } else if (state.phase === 'PLAYING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const isLead = state.tableTrick.length === 0;
          const viewState: BiscaMatchState = {
            ...state,
            rules: {
              ...state.rules,
              botDifficulty: isHero ? heroTier : oppTier,
              botPersonalities: isHero ? heroPersonalities : false,
            },
          };
          const play =
            isHero && heroTier === 'maestro'
              ? chooseBiscaMaestroPlay(viewState, p.id, candNets, aiRng)
              : chooseSmartBotPlay(viewState, p.id);
          if (trackMetrics && isHero && isLead) {
            const cardObj = p.hand.find((c) => c.id === play.cardId);
            if (cardObj) {
              metrics.leads++;
              metrics.leadScoreSum += cardScore(cardObj, play.aceChoice ?? 'max');
            }
          }
          state = playCard(state, p.id, play.cardId, play.aceChoice);
          if (state.phase === 'TRICK_COMPLETE') {
            state = advanceAfterTrick(state);
          }
        } else if (state.phase === 'ROUND_SUMMARY') {
          if (trackMetrics) {
            const lastH = state.history[state.history.length - 1];
            const heroId = `p${heroSeat + 1}`;
            const hr = lastH?.results.find((r) => r.playerId === heroId);
            if (hr) {
              metrics.rounds++;
              if (hr.declared === hr.won) metrics.exactBids++;
            }
          }
          roundIdx++;
          state = startNextRound(state, createRng(dealSeed + roundIdx * 1013904223));
        }
      }

      if (trackMetrics) {
        const heroId = `p${heroSeat + 1}`;
        // Count final round if match ended directly in GAME_OVER
        const lastH = state.history[state.history.length - 1];
        if (lastH && lastH.roundNumber === state.roundIndex + 1) {
          const hr = lastH.results.find((r) => r.playerId === heroId);
          if (hr) {
            metrics.rounds++;
            if (hr.declared === hr.won) metrics.exactBids++;
          }
        }
        for (const ev of state.awardEvents ?? []) {
          if (ev.playerId !== heroId) continue;
          if (ev.kind === 'serpente' || ev.kind === 'marraffa') metrics.trapsInflicted++;
          else if (ev.kind === 'attonnato' || ev.kind === 'piccionato') metrics.trapsSuffered++;
        }
      }

      const standings = computeMatchStandings(state);
      const heroId = `p${heroSeat + 1}`;
      const heroRow = standings.find((r) => r.playerId === heroId)!;
      let pts = 0;
      for (const row of standings) {
        if (row.playerId === heroId) continue;
        if (heroRow.rank < row.rank) pts += 1;
        else if (heroRow.rank === row.rank) pts += 0.5;
      }
      boardPwSum += pts / (playerCount - 1);
      games++;
      if (heroRow.rank === 1) firstCount++;
    }

    boardScores.push(boardPwSum / playerCount);
  }

  return {
    boardScores,
    games,
    firstCount,
    ...(trackMetrics ? { biscaMetrics: metrics } : {}),
  };
}

function runTressetteChild(params: {
  heroTier: BotDifficulty;
  oppTier: BotDifficulty;
  players: number;
  boardStart: number;
  boardEnd: number;
  seed: number;
  candidate?: string;
  tuneJson?: string;
  heroName?: string;
  heroPersonalities: boolean;
  trackMetrics: boolean;
}): ChildResult {
  setWorkerNavigator();
  const { heroTier, oppTier, players: playerCount, boardStart, boardEnd, seed, heroPersonalities, trackMetrics } = params;
  const cand = loadTressetteCand(params.candidate);
  const tuneParams = params.tuneJson
    ? (JSON.parse(params.tuneJson) as TressetteMaestroTuneParams)
    : undefined;
  const maestroTune =
    cand || tuneParams
      ? {
          ...(tuneParams ?? {}),
          ...(cand ? { qNet: cand.q } : {}),
          ...(cand?.worldValue ? { worldValueNet: cand.worldValue } : {}),
        }
      : undefined;
  const heroLabel = params.heroName ?? 'Hero';

  const boardScores: number[] = [];
  let games = 0;
  let firstCount = 0;
  const metrics = emptyTressetteMetrics();

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;
    let boardPwSum = 0;

    for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
      const heroId = `p${heroSeat + 1}`;
      const players = Array.from({ length: playerCount }, (_, idx) => ({
        id: `p${idx + 1}`,
        name: idx === heroSeat ? heroLabel : `Opp${idx + 1}`,
        isBot: true,
      }));
      let state = createTressetteMatch(
        players,
        { targetScore: 71, botDifficulty: oppTier, botPersonalities: false },
        createRng(dealSeed)
      );
      let handIdx = 0;
      const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 41));
      let guard = 2500;
      let countedHands = 0;

      while (guard-- > 0 && state.phase !== 'GAME_OVER') {
        if (state.phase === 'PLAYING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const isLead = state.tableTrick.length === 0;
          const viewState = {
            ...state,
            rules: {
              ...state.rules,
              botDifficulty: isHero ? heroTier : oppTier,
              botPersonalities: isHero ? heroPersonalities : false,
            },
          };
          const chosen =
            isHero && heroTier === 'maestro'
              ? chooseTressetteMaestroPlay(viewState, p.id, aiRng, maestroTune)
              : chooseTressetteBotPlay(viewState, p.id, isHero ? heroTier : oppTier, aiRng);
          if (trackMetrics && isHero && isLead) {
            const fc = toFastCard(chosen);
            metrics.leads++;
            if (fc.suitIdx === 3) metrics.bastoniLeads++;
            metrics.leadPowerSum += fc.power;
          }
          state = playTressetteCard(state, p.id, chosen.id);
          if (state.phase === 'TRICK_COMPLETE') {
            state = advanceAfterTressetteTrick(state);
          }
        } else if (state.phase === 'ROUND_SUMMARY') {
          if (trackMetrics && state.history.length > countedHands) {
            for (let hi = countedHands; hi < state.history.length; hi++) {
              const hr = state.history[hi].results.find((r) => r.playerId === heroId);
              if (hr) {
                metrics.hands++;
                metrics.handPtsSum += hr.pointsDelta;
                if (hr.pointsDelta === 0) metrics.zeroHands++;
              }
            }
            countedHands = state.history.length;
          }
          handIdx++;
          state = startNextTressetteHand(state, createRng(dealSeed + handIdx * 1013904223));
        }
      }

      if (trackMetrics && state.history.length > countedHands) {
        for (let hi = countedHands; hi < state.history.length; hi++) {
          const hr = state.history[hi].results.find((r) => r.playerId === heroId);
          if (hr) {
            metrics.hands++;
            metrics.handPtsSum += hr.pointsDelta;
            if (hr.pointsDelta === 0) metrics.zeroHands++;
          }
        }
      }

      const standings = computeTressetteStandings(state);
      const heroRow = standings.find((r) => r.playerId === heroId)!;
      let pts = 0;
      for (const row of standings) {
        if (row.playerId === heroId) continue;
        if (heroRow.rank < row.rank) pts += 1;
        else if (heroRow.rank === row.rank) pts += 0.5;
      }
      boardPwSum += pts / (playerCount - 1);
      games++;
      if (heroRow.isWinner) firstCount++;
    }

    boardScores.push(boardPwSum / playerCount);
  }

  return {
    boardScores,
    games,
    firstCount,
    ...(trackMetrics ? { tressetteMetrics: metrics } : {}),
  };
}

function spawnCalibChild(args: string[]): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve('scripts/calibrateEloPersonalities.ts');
    const child = spawn(process.execPath, [tsxCli, scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`calibrateEloPersonalities child exited with code ${code}`));
        return;
      }
      const lines = stdout.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('@@RESULT ')) {
          resolve(JSON.parse(lines[i].slice('@@RESULT '.length)) as ChildResult);
          return;
        }
      }
      reject(new Error('Child did not emit @@RESULT line'));
    });
    child.on('error', reject);
  });
}

async function runSeries(params: {
  game: GameKind;
  heroTier: BotDifficulty;
  oppTier: BotDifficulty;
  players: number;
  boards: number;
  seed: number;
  workers: number;
  candidate?: string;
  tuneJson?: string;
  heroName?: string;
  heroPersonalities?: boolean;
  trackMetrics?: boolean;
}): Promise<{
  pw: number;
  ci95: number;
  games: number;
  firstPct: number;
  biscaMetrics?: BiscaMetrics;
  tressetteMetrics?: TressetteMetrics;
}> {
  const numChunks = Math.max(1, Math.min(params.boards, Math.max(1, params.workers)));
  const chunkSize = Math.ceil(params.boards / numChunks);
  const tasks: (() => Promise<ChildResult>)[] = [];

  for (let start = 0; start < params.boards; start += chunkSize) {
    const end = Math.min(params.boards, start + chunkSize);
    const childArgs = [
      '--child',
      `--game=${params.game}`,
      `--heroTier=${params.heroTier}`,
      `--oppTier=${params.oppTier}`,
      `--players=${params.players}`,
      `--boardStart=${start}`,
      `--boardEnd=${end}`,
      `--seed=${params.seed}`,
      `--heroPersonalities=${params.heroPersonalities ? 'true' : 'false'}`,
      `--trackMetrics=${params.trackMetrics ? 'true' : 'false'}`,
    ];
    if (params.candidate) childArgs.push(`--candidate=${params.candidate}`);
    if (params.tuneJson) childArgs.push(`--tuneJson=${params.tuneJson}`);
    if (params.heroName) childArgs.push(`--heroName=${params.heroName}`);
    tasks.push(() => spawnCalibChild(childArgs));
  }

  const results = await runPool(tasks, params.workers);
  const allScores: number[] = [];
  let games = 0;
  let firstCount = 0;
  const bm = emptyBiscaMetrics();
  const tm = emptyTressetteMetrics();

  for (const r of results) {
    for (const s of r.boardScores) allScores.push(s);
    games += r.games;
    firstCount += r.firstCount;
    if (r.biscaMetrics) {
      bm.bids += r.biscaMetrics.bids;
      bm.bidSum += r.biscaMetrics.bidSum;
      bm.zeroBids += r.biscaMetrics.zeroBids;
      bm.exactBids += r.biscaMetrics.exactBids;
      bm.rounds += r.biscaMetrics.rounds;
      bm.leads += r.biscaMetrics.leads;
      bm.leadScoreSum += r.biscaMetrics.leadScoreSum;
      bm.trapsInflicted += r.biscaMetrics.trapsInflicted;
      bm.trapsSuffered += r.biscaMetrics.trapsSuffered;
    }
    if (r.tressetteMetrics) {
      tm.hands += r.tressetteMetrics.hands;
      tm.handPtsSum += r.tressetteMetrics.handPtsSum;
      tm.zeroHands += r.tressetteMetrics.zeroHands;
      tm.leads += r.tressetteMetrics.leads;
      tm.bastoniLeads += r.tressetteMetrics.bastoniLeads;
      tm.leadPowerSum += r.tressetteMetrics.leadPowerSum;
    }
  }

  const pw = allScores.reduce((a, b) => a + b, 0) / Math.max(1, allScores.length);
  const ci95 = computeCi95(allScores);
  return {
    pw,
    ci95,
    games,
    firstPct: (firstCount / Math.max(1, games)) * 100,
    ...(params.trackMetrics && params.game === 'bisca' ? { biscaMetrics: bm } : {}),
    ...(params.trackMetrics && params.game === 'tressette' ? { tressetteMetrics: tm } : {}),
  };
}

function findBestCandidateFromEval(checkpointDir: string | undefined): { file: string; gen: number } | null {
  if (!checkpointDir) return null;
  const reportPath = path.join(checkpointDir, 'eval', 'report.json');
  if (!fs.existsSync(reportPath)) return null;
  try {
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
      finalists?: { gen: number; file: string; h2h4p: { score: number } }[];
    };
    if (!report.finalists || report.finalists.length === 0) return null;
    const best = [...report.finalists].sort((a, b) => b.h2h4p.score - a.h2h4p.score)[0];
    if (best && fs.existsSync(best.file)) {
      return { file: best.file, gen: best.gen };
    }
  } catch {
    return null;
  }
  return null;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const game = args.game as GameKind;
  if (game !== 'bisca' && game !== 'tressette') {
    throw new Error('--game=bisca|tressette is required');
  }
  const profile = args.profile === 'smoke' ? 'smoke' : 'cloud';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const checkpointDir = args.checkpointDir ? path.resolve(args.checkpointDir) : undefined;
  const outDir = path.resolve(args.outDir ?? '.train-runs/calibration');
  const force = args.force === 'true';

  let tuneJson: string | undefined;
  if (args.tuneFile) {
    const tunePath = path.resolve(args.tuneFile);
    if (fs.existsSync(tunePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(tunePath, 'utf8')) as {
          bestParams?: Record<string, unknown>;
        };
        if (parsed.bestParams && Object.keys(parsed.bestParams).length > 0) {
          tuneJson = JSON.stringify(parsed.bestParams);
          console.log(`[calib:${game}] Loaded tuned params from ${tunePath}: ${tuneJson}`);
        }
      } catch {
        console.warn(`[calib:${game}] Could not parse tuneFile ${tunePath}, using defaults.`);
      }
    }
  }

  const bestCand = findBestCandidateFromEval(checkpointDir);
  const candTag = bestCand ? `gen${bestCand.gen}` : 'none';
  const reportJsonPath = path.join(outDir, `${game}_report.json`);
  const reportMdPath = path.join(outDir, `${game}_report.md`);

  if (!force && fs.existsSync(reportJsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(reportJsonPath, 'utf8')) as {
        candidateTag?: string;
        profile?: string;
      };
      if (existing.candidateTag === candTag && existing.profile === profile) {
        console.log(`[calib:${game}] Report già aggiornato (candidate=${candTag}), skip.`);
        return;
      }
    } catch {
      // re-run
    }
  }

  const isSmoke = profile === 'smoke';
  const ladderBoards4p = isSmoke ? 2 : game === 'bisca' ? 400 : 200;
  const ladderBoards6p = isSmoke ? 0 : game === 'bisca' ? 150 : 80;
  const personalityBoards = isSmoke ? 2 : game === 'bisca' ? 200 : 100;
  const personalityTiers: BotDifficulty[] = isSmoke
    ? ['difficile']
    : ['principiante', 'intermedio', 'difficile'];
  const baseSeed = game === 'bisca' ? 510000 : 610000;

  console.log(
    `[calib:${game}] profile=${profile} workers=${workers} candidate=${candTag} ladder4p=${ladderBoards4p} ladder6p=${ladderBoards6p} persBoards=${personalityBoards}`
  );

  // Part A: Chained ELO Ladder
  const ladder: EvalSummary[] = [];

  const intVsDiff = await runSeries({
    game,
    heroTier: 'intermedio',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    seed: baseSeed + 100,
    workers,
  });
  const eloIntermedio = Math.round(pwToElo(intVsDiff.pw, 2000));
  ladder.push({
    label: 'intermedio_vs_difficile_4p',
    heroTier: 'intermedio',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    games: intVsDiff.games,
    pw: Number(intVsDiff.pw.toFixed(5)),
    ci95: Number(intVsDiff.ci95.toFixed(5)),
    firstPct: Number(intVsDiff.firstPct.toFixed(2)),
    elo: eloIntermedio,
  });
  console.log(`  [ladder] intermedio vs difficile 4p: pw=${intVsDiff.pw.toFixed(4)}±${intVsDiff.ci95.toFixed(4)} -> ELO=${eloIntermedio}`);

  const priVsInt = await runSeries({
    game,
    heroTier: 'principiante',
    oppTier: 'intermedio',
    players: 4,
    boards: ladderBoards4p,
    seed: baseSeed + 200,
    workers,
  });
  const eloPrincipiante = Math.round(pwToElo(priVsInt.pw, eloIntermedio));
  ladder.push({
    label: 'principiante_vs_intermedio_4p',
    heroTier: 'principiante',
    oppTier: 'intermedio',
    players: 4,
    boards: ladderBoards4p,
    games: priVsInt.games,
    pw: Number(priVsInt.pw.toFixed(5)),
    ci95: Number(priVsInt.ci95.toFixed(5)),
    firstPct: Number(priVsInt.firstPct.toFixed(2)),
    elo: eloPrincipiante,
  });
  console.log(`  [ladder] principiante vs intermedio 4p: pw=${priVsInt.pw.toFixed(4)}±${priVsInt.ci95.toFixed(4)} -> ELO=${eloPrincipiante} (chained from ${eloIntermedio})`);

  const priVsDiff = await runSeries({
    game,
    heroTier: 'principiante',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    seed: baseSeed + 300,
    workers,
  });
  ladder.push({
    label: 'principiante_vs_difficile_4p',
    heroTier: 'principiante',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    games: priVsDiff.games,
    pw: Number(priVsDiff.pw.toFixed(5)),
    ci95: Number(priVsDiff.ci95.toFixed(5)),
    firstPct: Number(priVsDiff.firstPct.toFixed(2)),
    elo: Math.round(pwToElo(priVsDiff.pw, 2000)),
  });
  console.log(`  [ladder] principiante vs difficile 4p (cross-check): pw=${priVsDiff.pw.toFixed(4)}±${priVsDiff.ci95.toFixed(4)}`);

  const mProd4p = await runSeries({
    game,
    heroTier: 'maestro',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    seed: baseSeed + 400,
    workers,
  });
  ladder.push({
    label: 'maestro_prod_vs_difficile_4p',
    heroTier: 'maestro',
    oppTier: 'difficile',
    players: 4,
    boards: ladderBoards4p,
    games: mProd4p.games,
    pw: Number(mProd4p.pw.toFixed(5)),
    ci95: Number(mProd4p.ci95.toFixed(5)),
    firstPct: Number(mProd4p.firstPct.toFixed(2)),
    elo: Math.round(pwToElo(mProd4p.pw, 2000)),
  });
  console.log(`  [ladder] maestro_prod vs difficile 4p: pw=${mProd4p.pw.toFixed(4)}±${mProd4p.ci95.toFixed(4)} -> ELO=${Math.round(pwToElo(mProd4p.pw, 2000))}`);

  if (ladderBoards6p > 0) {
    const mProd6p = await runSeries({
      game,
      heroTier: 'maestro',
      oppTier: 'difficile',
      players: 6,
      boards: ladderBoards6p,
      seed: baseSeed + 500,
      workers,
    });
    ladder.push({
      label: 'maestro_prod_vs_difficile_6p',
      heroTier: 'maestro',
      oppTier: 'difficile',
      players: 6,
      boards: ladderBoards6p,
      games: mProd6p.games,
      pw: Number(mProd6p.pw.toFixed(5)),
      ci95: Number(mProd6p.ci95.toFixed(5)),
      firstPct: Number(mProd6p.firstPct.toFixed(2)),
      elo: Math.round(pwToElo(mProd6p.pw, 2000)),
    });
    console.log(`  [ladder] maestro_prod vs difficile 6p: pw=${mProd6p.pw.toFixed(4)}±${mProd6p.ci95.toFixed(4)} -> ELO=${Math.round(pwToElo(mProd6p.pw, 2000))}`);
  }

  if (bestCand) {
    const mV2_4p = await runSeries({
      game,
      heroTier: 'maestro',
      oppTier: 'difficile',
      players: 4,
      boards: ladderBoards4p,
      seed: baseSeed + 400,
      workers,
      candidate: bestCand.file,
      tuneJson,
    });
    ladder.push({
      label: `maestro_v2_${candTag}_vs_difficile_4p`,
      heroTier: 'maestro',
      oppTier: 'difficile',
      players: 4,
      boards: ladderBoards4p,
      games: mV2_4p.games,
      pw: Number(mV2_4p.pw.toFixed(5)),
      ci95: Number(mV2_4p.ci95.toFixed(5)),
      firstPct: Number(mV2_4p.firstPct.toFixed(2)),
      elo: Math.round(pwToElo(mV2_4p.pw, 2000)),
      candidate: bestCand.file,
    });
    console.log(`  [ladder] maestro_v2(${candTag}) vs difficile 4p: pw=${mV2_4p.pw.toFixed(4)}±${mV2_4p.ci95.toFixed(4)} -> ELO=${Math.round(pwToElo(mV2_4p.pw, 2000))}`);

    if (ladderBoards6p > 0) {
      const mV2_6p = await runSeries({
        game,
        heroTier: 'maestro',
        oppTier: 'difficile',
        players: 6,
        boards: ladderBoards6p,
        seed: baseSeed + 500,
        workers,
        candidate: bestCand.file,
        tuneJson,
      });
      ladder.push({
        label: `maestro_v2_${candTag}_vs_difficile_6p`,
        heroTier: 'maestro',
        oppTier: 'difficile',
        players: 6,
        boards: ladderBoards6p,
        games: mV2_6p.games,
        pw: Number(mV2_6p.pw.toFixed(5)),
        ci95: Number(mV2_6p.ci95.toFixed(5)),
        firstPct: Number(mV2_6p.firstPct.toFixed(2)),
        elo: Math.round(pwToElo(mV2_6p.pw, 2000)),
        candidate: bestCand.file,
      });
      console.log(`  [ladder] maestro_v2(${candTag}) vs difficile 6p: pw=${mV2_6p.pw.toFixed(4)}±${mV2_6p.ci95.toFixed(4)} -> ELO=${Math.round(pwToElo(mV2_6p.pw, 2000))}`);
    }
  }

  // Part B: 6 Pirate Personalities Audit
  const personalityResults: PersonalitySummary[] = [];
  for (const tier of personalityTiers) {
    console.log(`\n[calib:${game}] Personality audit tier=${tier} (${personalityBoards} boards each)`);
    for (let pi = 0; pi < PERSONALITIES.length; pi++) {
      const p = PERSONALITIES[pi];
      const res = await runSeries({
        game,
        heroTier: tier,
        oppTier: tier,
        players: 4,
        boards: personalityBoards,
        seed: baseSeed + 10000 + personalityTiers.indexOf(tier) * 1000,
        workers,
        heroName: p.name,
        heroPersonalities: true,
        trackMetrics: true,
      });

      const behavior: Record<string, number> = {};
      if (res.biscaMetrics) {
        const bm = res.biscaMetrics;
        behavior.avgBid = Number((bm.bidSum / Math.max(1, bm.bids)).toFixed(3));
        behavior.zeroBidPct = Number(((bm.zeroBids / Math.max(1, bm.bids)) * 100).toFixed(1));
        behavior.exactBidPct = Number(((bm.exactBids / Math.max(1, bm.rounds)) * 100).toFixed(1));
        behavior.leadCardAvgScore = Number((bm.leadScoreSum / Math.max(1, bm.leads)).toFixed(1));
        behavior.trapsPerMatch = Number((bm.trapsInflicted / Math.max(1, res.games)).toFixed(3));
        behavior.trapsSufferedPerMatch = Number((bm.trapsSuffered / Math.max(1, res.games)).toFixed(3));
      } else if (res.tressetteMetrics) {
        const tm = res.tressetteMetrics;
        behavior.avgHandPts = Number((tm.handPtsSum / Math.max(1, tm.hands)).toFixed(3));
        behavior.zeroHandPct = Number(((tm.zeroHands / Math.max(1, tm.hands)) * 100).toFixed(1));
        behavior.bastoniLeadPct = Number(((tm.bastoniLeads / Math.max(1, tm.leads)) * 100).toFixed(1));
        behavior.avgLeadPower = Number((tm.leadPowerSum / Math.max(1, tm.leads)).toFixed(2));
      }

      const eloDelta = Math.round(pwToElo(res.pw, 0));
      personalityResults.push({
        tier,
        personalityId: p.id,
        botName: p.name,
        boards: personalityBoards,
        games: res.games,
        pw: Number(res.pw.toFixed(5)),
        ci95: Number(res.ci95.toFixed(5)),
        eloDelta,
        behavior,
      });
      console.log(`  [${tier}] ${p.id} (${p.name}): pw=${res.pw.toFixed(4)}±${res.ci95.toFixed(4)} ΔELO=${eloDelta >= 0 ? '+' : ''}${eloDelta} | ${JSON.stringify(behavior)}`);
    }
  }

  const report = {
    game,
    profile,
    candidateTag: candTag,
    createdAt: new Date().toISOString(),
    chainedEloEstimate: {
      principiante: eloPrincipiante,
      intermedio: eloIntermedio,
      difficile: 2000,
    },
    ladder,
    personalities: personalityResults,
  };

  saveJsonAtomic(reportJsonPath, report);

  const md: string[] = [
    `# Calibrazione ELO & Personalità — ${game} (${profile})`,
    '',
    `Generato: ${report.createdAt} | Miglior candidato eval: ${candTag}`,
    '',
    '## Scala ELO (ancorata a Avanzato = 2000)',
    `- Target: Principiante **1000** | Intermedio **1500** | Avanzato **2000**`,
    `- Misurato (a catena): Principiante **${eloPrincipiante}** | Intermedio **${eloIntermedio}** | Avanzato **2000**`,
    '',
    '| Confronto | Giocatori | Board | pw | ± ci95 | 1° posto % | ELO |',
    '| --------- | --------- | ----- | -- | ------ | ---------- | --- |',
    ...ladder.map(
      (r) =>
        `| ${r.label} | ${r.players} | ${r.boards} | ${r.pw.toFixed(4)} | ${r.ci95.toFixed(4)} | ${r.firstPct}% | ${r.elo ?? '-'} |`
    ),
    '',
    '## Audit Personalità Pirata (1 personalità ON vs 3 neutri OFF)',
  ];

  if (game === 'bisca') {
    md.push(
      '| Livello | Personalità | Bot | pw (± ci95) | ΔELO | avgBid | zeroBid% | exactBid% | leadAvgScore | traps/match |',
      '| ------- | ----------- | --- | ----------- | ---- | ------ | -------- | --------- | ------------ | ----------- |',
      ...personalityResults.map((p) => {
        const b = p.behavior;
        return `| ${p.tier} | ${p.personalityId} | ${p.botName} | ${p.pw.toFixed(4)} ± ${p.ci95.toFixed(4)} | ${p.eloDelta >= 0 ? '+' : ''}${p.eloDelta} | ${b.avgBid} | ${b.zeroBidPct}% | ${b.exactBidPct}% | ${b.leadCardAvgScore} | ${b.trapsPerMatch} |`;
      })
    );
  } else {
    md.push(
      '| Livello | Personalità | Bot | pw (± ci95) | ΔELO | avgHandPts | zeroHand% | bastoniLead% | avgLeadPower |',
      '| ------- | ----------- | --- | ----------- | ---- | ---------- | --------- | ------------ | ------------ |',
      ...personalityResults.map((p) => {
        const b = p.behavior;
        return `| ${p.tier} | ${p.personalityId} | ${p.botName} | ${p.pw.toFixed(4)} ± ${p.ci95.toFixed(4)} | ${p.eloDelta >= 0 ? '+' : ''}${p.eloDelta} | ${b.avgHandPts} | ${b.zeroHandPct}% | ${b.bastoniLeadPct}% | ${b.avgLeadPower} |`;
      })
    );
  }
  md.push('');
  atomicWriteFile(reportMdPath, md.join('\n'));
  console.log(`\n[calib:${game}] Saved report -> ${reportMdPath}`);
}

function isMainModule(): boolean {
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invoked.endsWith('calibrateEloPersonalities.ts') || invoked.endsWith('calibrateEloPersonalities.js');
}

if (isMainModule()) {
  const args = parseArgs(process.argv.slice(2));
  if (args.child === 'true') {
    const game = args.game as GameKind;
    const params = {
      heroTier: args.heroTier as BotDifficulty,
      oppTier: args.oppTier as BotDifficulty,
      players: Number(args.players ?? '4'),
      boardStart: Number(args.boardStart ?? '0'),
      boardEnd: Number(args.boardEnd ?? '1'),
      seed: Number(args.seed ?? '510000'),
      candidate: args.candidate,
      tuneJson: args.tuneJson,
      heroName: args.heroName,
      heroPersonalities: args.heroPersonalities === 'true',
      trackMetrics: args.trackMetrics === 'true',
    };
    const res = game === 'bisca' ? runBiscaChild(params) : runTressetteChild(params);
    process.stdout.write(`@@RESULT ${JSON.stringify(res)}\n`);
  } else {
    main().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
}
