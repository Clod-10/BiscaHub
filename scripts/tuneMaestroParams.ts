import fs from 'node:fs';
import path from 'node:path';
import { runBenchmark, type BenchGame, type BenchResult } from './benchMaestro';
import { atomicWriteFile, defaultWorkers, parseArgs, saveJsonAtomic } from './lib/trainRuntime';

interface TunePreset {
  name: string;
  params: Record<string, number | boolean>;
}

interface PresetEvalRow {
  name: string;
  params: Record<string, number | boolean>;
  res4p: BenchResult;
  res6p: BenchResult;
  combinedScore: number;
  latencyOk: boolean;
}

const BISCA_PRESETS: readonly TunePreset[] = [
  { name: 'default', params: {} },
  {
    name: 'pure_rl_v4',
    params: { bidGapThreshold: 0, playGapThreshold: 0 },
  },
  {
    name: 'bid_only_v4',
    params: { bidGapThreshold: 5.5, bidPimcBlend: 0.50, playGapThreshold: 0, useExact2Card: true },
  },
  {
    name: 'exact2_light',
    params: {
      bidGapThreshold: 5.0,
      bidPimcBlend: 0.48,
      playGapThreshold: 3.2,
      playPimcBlendEnd: 0.45,
      playPimcBlendMid: 0,
      useExact2Card: true,
    },
  },
  {
    name: 'exact2_balanced',
    params: {
      bidGapThreshold: 5.5,
      bidPimcBlend: 0.52,
      playGapThreshold: 4.2,
      playPimcBlendEnd: 0.55,
      playPimcBlendMid: 0.30,
      useExact2Card: true,
      workerBudgetMs: 9,
    },
  },
  {
    name: 'exact2_strong',
    params: {
      bidGapThreshold: 6.0,
      bidPimcBlend: 0.55,
      playGapThreshold: 5.0,
      playPimcBlendEnd: 0.65,
      playPimcBlendMid: 0.35,
      useExact2Card: true,
      bidRolloutScale: 1.4,
      playRolloutScale: 1.4,
      workerBudgetMs: 9,
    },
  },
  {
    name: 'exact2_high_bid',
    params: {
      bidGapThreshold: 7.5,
      bidPimcBlend: 0.65,
      bidRolloutScale: 1.6,
      playGapThreshold: 4.2,
      playPimcBlendEnd: 0.50,
      playPimcBlendMid: 0.25,
      useExact2Card: true,
      workerBudgetMs: 9,
    },
  },
  {
    name: 'exact2_deep_mid',
    params: {
      bidGapThreshold: 5.5,
      bidPimcBlend: 0.50,
      playGapThreshold: 6.0,
      playPimcBlendEnd: 0.55,
      playPimcBlendMid: 0.48,
      playRolloutScale: 1.4,
      useExact2Card: true,
      workerBudgetMs: 10,
    },
  },
  {
    name: 'exact2_max_power',
    params: {
      bidGapThreshold: 7.5,
      bidPimcBlend: 0.60,
      playGapThreshold: 6.0,
      playPimcBlendEnd: 0.65,
      playPimcBlendMid: 0.45,
      bidRolloutScale: 1.6,
      playRolloutScale: 1.6,
      useExact2Card: true,
      workerBudgetMs: 10,
    },
  },
  {
    name: 'sharp_fast',
    params: {
      bidGapThreshold: 4.8,
      bidPimcBlend: 0.45,
      playGapThreshold: 3.5,
      playPimcBlendEnd: 0.45,
      playPimcBlendMid: 0.20,
      useExact2Card: true,
      workerBudgetMs: 7,
    },
  },
];

const TRESSETTE_PRESETS: readonly TunePreset[] = [
  { name: 'default', params: {} },
  {
    name: 'low_heur',
    params: {
      qWeightEarly: 0.38,
      qWeightMid: 0.24,
      qWeight6pEarly: 0.42,
      qWeight6pMid: 0.28,
      heurWeight4p: 0.05,
      heurWeight6p: 0.08,
      useGuidedSampling: true,
    },
  },
  {
    name: 'q_boost',
    params: {
      qWeightEarly: 0.46,
      qWeightMid: 0.32,
      qWeight6pEarly: 0.48,
      qWeight6pMid: 0.34,
      heurWeight4p: 0.04,
      heurWeight6p: 0.06,
      useGuidedSampling: true,
    },
  },
  {
    name: '6p_boost',
    params: {
      qWeightEarly: 0.38,
      qWeightMid: 0.24,
      qWeight6pEarly: 0.52,
      qWeight6pMid: 0.40,
      heurWeight4p: 0.04,
      heurWeight6p: 0.06,
      useGuidedSampling: true,
    },
  },
  {
    name: 'endgame3_2ply',
    params: {
      use3Card2Ply: true,
      heurWeight4p: 0.04,
      heurWeight6p: 0.06,
      useGuidedSampling: true,
    },
  },
  {
    name: 'deep_2ply',
    params: {
      ply2Blend: 0.82,
      workerPly2Target: 96,
      workerBudgetMs: 12,
      workerStage1Scale: 1.15,
      useGuidedSampling: true,
    },
  },
  {
    name: 'wide_2ply',
    params: {
      ply2GapThreshold: 2.2,
      ply2Blend: 0.80,
      workerBudgetMs: 12,
      workerStage1Scale: 1.15,
      useGuidedSampling: true,
    },
  },
  {
    name: 'no_guided',
    params: {
      qWeightEarly: 0.38,
      qWeightMid: 0.24,
      heurWeight4p: 0.05,
      heurWeight6p: 0.08,
      useGuidedSampling: false,
    },
  },
  {
    name: 'max_power',
    params: {
      qWeightEarly: 0.34,
      qWeightMid: 0.20,
      qWeight6pEarly: 0.40,
      qWeight6pMid: 0.26,
      heurWeight4p: 0.03,
      heurWeight6p: 0.05,
      ply2GapThreshold: 2.2,
      ply2Blend: 0.80,
      workerBudgetMs: 13,
      workerStage1Scale: 1.25,
      workerPly2Target: 96,
      useGuidedSampling: true,
    },
  },
  {
    name: 'sharp_fast',
    params: {
      qWeightEarly: 0.40,
      qWeightMid: 0.26,
      heurWeight4p: 0.05,
      heurWeight6p: 0.08,
      workerBudgetMs: 9,
      workerStage1Scale: 0.95,
      useGuidedSampling: true,
    },
  },
];

function findBestCandidate(checkpointDir: string): { file: string; gen: number } | null {
  const reportPath = path.join(checkpointDir, 'eval', 'report.json');
  if (fs.existsSync(reportPath)) {
    try {
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
        finalists?: { gen: number; file: string; h2h4p: { score: number } }[];
      };
      if (report.finalists && report.finalists.length > 0) {
        const best = [...report.finalists].sort((a, b) => b.h2h4p.score - a.h2h4p.score)[0];
        if (best && fs.existsSync(best.file)) {
          return { file: best.file, gen: best.gen };
        }
      }
    } catch {
      // fall through
    }
  }

  const candDir = path.join(checkpointDir, 'candidates');
  if (!fs.existsSync(candDir)) return null;
  const entries = fs
    .readdirSync(candDir)
    .map((name) => {
      const m = /^gen(\d+)\.json$/.exec(name);
      return m ? { gen: Number(m[1]), file: path.join(candDir, name) } : null;
    })
    .filter((x): x is { gen: number; file: string } => x !== null)
    .sort((a, b) => b.gen - a.gen);
  return entries[0] ?? null;
}

function isLatencyOk(res4p: BenchResult, res6p: BenchResult): boolean {
  return (
    res4p.latency.avg <= 11.5 &&
    res4p.latency.p95 <= 24.0 &&
    res6p.latency.avg <= 11.5 &&
    res6p.latency.p95 <= 24.0
  );
}

async function evalPreset(params: {
  game: BenchGame;
  candidateFile: string;
  preset: TunePreset;
  boards4p: number;
  boards6p: number;
  seed4p: number;
  seed6p: number;
  workers: number;
}): Promise<PresetEvalRow> {
  const res4p = await runBenchmark({
    game: params.game,
    mode: 'vsAvanzato',
    candidate: params.candidateFile,
    players: 4,
    boards: params.boards4p,
    seed: params.seed4p,
    env: 'worker',
    workers: params.workers,
    tune: params.preset.params,
  });
  const res6p = await runBenchmark({
    game: params.game,
    mode: 'vsAvanzato',
    candidate: params.candidateFile,
    players: 6,
    boards: params.boards6p,
    seed: params.seed6p,
    env: 'worker',
    workers: params.workers,
    tune: params.preset.params,
  });
  return {
    name: params.preset.name,
    params: params.preset.params,
    res4p,
    res6p,
    combinedScore: Number((0.65 * res4p.score + 0.35 * res6p.score).toFixed(5)),
    latencyOk: isLatencyOk(res4p, res6p),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const game = args.game as BenchGame;
  if (game !== 'bisca' && game !== 'tressette') {
    throw new Error('--game=bisca|tressette is required');
  }
  const profile = args.profile === 'smoke' ? 'smoke' : 'cloud';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const checkpointDir = path.resolve(args.checkpointDir ?? `.train-runs/${game}`);
  const outDir = path.resolve(args.outDir ?? path.join(checkpointDir, 'tuning'));
  fs.mkdirSync(outDir, { recursive: true });

  const bestCand = findBestCandidate(checkpointDir);
  if (!bestCand) {
    throw new Error(`No candidate found in ${checkpointDir}`);
  }

  const presets = game === 'bisca' ? BISCA_PRESETS : TRESSETTE_PRESETS;
  const activePresets = isSmoke ? presets.slice(0, 2) : presets;

  const s1Boards4p = isSmoke ? 2 : game === 'bisca' ? 160 : 80;
  const s1Boards6p = isSmoke ? 2 : game === 'bisca' ? 80 : 48;
  const s2Boards4p = isSmoke ? 2 : game === 'bisca' ? 400 : 200;
  const s2Boards6p = isSmoke ? 2 : game === 'bisca' ? 160 : 100;
  const seedBase = game === 'bisca' ? 710000 : 810000;

  console.log(
    `[tune:${game}] profile=${profile} workers=${workers} candidate=gen${bestCand.gen} presets=${activePresets.length}`
  );

  // Stage 1: screening
  const screening: PresetEvalRow[] = [];
  for (const preset of activePresets) {
    const row = await evalPreset({
      game,
      candidateFile: bestCand.file,
      preset,
      boards4p: s1Boards4p,
      boards6p: s1Boards6p,
      seed4p: seedBase + 100,
      seed6p: seedBase + 200,
      workers,
    });
    console.log(
      `  [screen] ${preset.name}: 4p=${row.res4p.score.toFixed(4)} (${row.res4p.elo}) | 6p=${row.res6p.score.toFixed(4)} (${row.res6p.elo}) | comb=${row.combinedScore.toFixed(4)} | lat4=${row.res4p.latency.avg}/${row.res4p.latency.p95}ms lat6=${row.res6p.latency.avg}/${row.res6p.latency.p95}ms | ok=${row.latencyOk}`
    );
    screening.push(row);
  }

  const passing = screening
    .filter((r) => r.latencyOk)
    .sort((a, b) => b.combinedScore - a.combinedScore);
  const finalistNames = new Set<string>();
  const finalistsInput: TunePreset[] = [];
  if (passing.length > 0) {
    for (const r of passing.slice(0, 3)) {
      if (!finalistNames.has(r.name)) {
        finalistNames.add(r.name);
        finalistsInput.push({ name: r.name, params: r.params });
      }
    }
  }
  if (!finalistNames.has('default')) {
    finalistNames.add('default');
    finalistsInput.push({ name: 'default', params: {} });
  }

  // Stage 2: verification
  console.log(`\n[tune:${game}] Verifying ${finalistsInput.length} finalists (${s2Boards4p}b 4p / ${s2Boards6p}b 6p)`);
  const finalists: PresetEvalRow[] = [];
  for (const preset of finalistsInput) {
    const row = await evalPreset({
      game,
      candidateFile: bestCand.file,
      preset,
      boards4p: s2Boards4p,
      boards6p: s2Boards6p,
      seed4p: seedBase + 5000,
      seed6p: seedBase + 6000,
      workers,
    });
    console.log(
      `  [final] ${preset.name}: 4p=${row.res4p.score.toFixed(4)} (${row.res4p.elo}) | 6p=${row.res6p.score.toFixed(4)} (${row.res6p.elo}) | comb=${row.combinedScore.toFixed(4)} | lat4=${row.res4p.latency.avg}/${row.res4p.latency.p95}ms lat6=${row.res6p.latency.avg}/${row.res6p.latency.p95}ms | ok=${row.latencyOk}`
    );
    finalists.push(row);
  }

  const validFinalists = finalists.filter((r) => r.latencyOk);
  const winnerPool = validFinalists.length > 0 ? validFinalists : finalists;
  const winner = [...winnerPool].sort((a, b) => b.combinedScore - a.combinedScore)[0];

  // Informative offline browser/Android benchmark of winner (4p)
  const browserRes4p = await runBenchmark({
    game,
    mode: 'vsAvanzato',
    candidate: bestCand.file,
    players: 4,
    boards: isSmoke ? 2 : game === 'bisca' ? 200 : 120,
    seed: seedBase + 12000,
    env: 'browser',
    workers,
    tune: winner.params,
  });
  console.log(
    `  [browser winner] ${winner.name}: 4p=${browserRes4p.score.toFixed(4)} (${browserRes4p.elo}) | lat=${browserRes4p.latency.avg}/${browserRes4p.latency.p95}ms`
  );

  const report = {
    game,
    profile,
    createdAt: new Date().toISOString(),
    candidateFile: bestCand.file,
    candidateGen: bestCand.gen,
    bestPreset: winner.name,
    bestParams: winner.params,
    bestResult4p: winner.res4p,
    bestResult6p: winner.res6p,
    browserResult4p: browserRes4p,
    screening,
    finalists,
  };

  const jsonPath = path.join(outDir, `${game}_tune.json`);
  const mdPath = path.join(outDir, `${game}_tune.md`);
  saveJsonAtomic(jsonPath, report);

  const md: string[] = [
    `# Auto-Tuning Maestro v4 — ${game} (${profile})`,
    '',
    `Generato: ${report.createdAt} | Candidato: gen${bestCand.gen}`,
    '',
    `## Vincitore: \`${winner.name}\``,
    `- **4p vs Avanzato (worker)**: ${winner.res4p.score.toFixed(4)} ± ${winner.res4p.ci95.toFixed(4)} | **ELO ${winner.res4p.elo}** | lat ${winner.res4p.latency.avg}/${winner.res4p.latency.p95} ms`,
    `- **6p vs Avanzato (worker)**: ${winner.res6p.score.toFixed(4)} ± ${winner.res6p.ci95.toFixed(4)} | **ELO ${winner.res6p.elo}** | lat ${winner.res6p.latency.avg}/${winner.res6p.latency.p95} ms`,
    `- **4p vs Avanzato (browser/app)**: ${browserRes4p.score.toFixed(4)} ± ${browserRes4p.ci95.toFixed(4)} | **ELO ${browserRes4p.elo}** | lat ${browserRes4p.latency.avg}/${browserRes4p.latency.p95} ms`,
    `- **Parametri**: \`${JSON.stringify(winner.params)}\``,
    '',
    '## Screening',
    '| Preset | 4p ELO | 6p ELO | Combined | Lat 4p avg/p95 | Lat 6p avg/p95 | OK |',
    '| ------ | ------ | ------ | -------- | -------------- | -------------- | -- |',
    ...screening.map(
      (r) =>
        `| ${r.name} | ${r.res4p.elo} (${r.res4p.score.toFixed(4)}) | ${r.res6p.elo} (${r.res6p.score.toFixed(4)}) | ${r.combinedScore.toFixed(4)} | ${r.res4p.latency.avg}/${r.res4p.latency.p95} | ${r.res6p.latency.avg}/${r.res6p.latency.p95} | ${r.latencyOk ? 'OK' : 'NO'} |`
    ),
    '',
    '## Finalisti',
    '| Preset | 4p ELO | 6p ELO | Combined | Lat 4p avg/p95 | Lat 6p avg/p95 | OK |',
    '| ------ | ------ | ------ | -------- | -------------- | -------------- | -- |',
    ...finalists.map(
      (r) =>
        `| ${r.name} | ${r.res4p.elo} (${r.res4p.score.toFixed(4)}) | ${r.res6p.elo} (${r.res6p.score.toFixed(4)}) | ${r.combinedScore.toFixed(4)} | ${r.res4p.latency.avg}/${r.res4p.latency.p95} | ${r.res6p.latency.avg}/${r.res6p.latency.p95} | ${r.latencyOk ? 'OK' : 'NO'} |`
    ),
    '',
  ];

  // Offline diagnostic clairvoyant oracle ceiling benchmark for Tressette
  if (game === 'tressette') {
    const oracleBoards = isSmoke ? 2 : 120;
    console.log(`\n[tune:tressette] Running offline oracle ceiling benchmark (${oracleBoards} boards 4p)...`);
    const oracleRes = await runBenchmark({
      game: 'tressette',
      mode: 'oracle',
      players: 4,
      boards: oracleBoards,
      seed: 890000,
      env: 'worker',
      workers,
    });
    const oraclePath = path.join(outDir, 'tressette_oracle.json');
    saveJsonAtomic(oraclePath, {
      ...oracleRes,
      profile,
      createdAt: new Date().toISOString(),
      note: 'Diagnostic clairvoyant upper-bound benchmark ONLY (never used in gameplay)',
    });
    console.log(
      `  [oracle] 4p vs Avanzato: score=${oracleRes.score.toFixed(4)} ± ${oracleRes.ci95.toFixed(4)} -> ELO=${oracleRes.elo}`
    );
    md.push(
      '## Oracolo Diagnostico Offline (tetto teorico, MAI usato in partita)',
      `- **4p vs Avanzato (${oracleBoards}b)**: ${oracleRes.score.toFixed(4)} ± ${oracleRes.ci95.toFixed(4)} | **ELO ${oracleRes.elo}**`,
      ''
    );
  }

  atomicWriteFile(mdPath, md.join('\n'));
  console.log(`\n[tune:${game}] Saved report -> ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
