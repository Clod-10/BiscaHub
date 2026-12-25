import fs from 'node:fs';
import path from 'node:path';
import { runBenchmark, type BenchGame, type BenchResult } from './benchMaestro';
import { atomicWriteFile, defaultWorkers, parseArgs, saveJsonAtomic } from './lib/trainRuntime';

interface CandidateEntry {
  gen: number;
  file: string;
}

interface FinalistReport {
  gen: number;
  file: string;
  h2h4p: BenchResult;
  h2h6p: BenchResult;
  vsAvanzato4p: BenchResult;
}

function listCandidates(candidatesDir: string): CandidateEntry[] {
  if (!fs.existsSync(candidatesDir)) return [];
  const entries: CandidateEntry[] = [];
  for (const name of fs.readdirSync(candidatesDir)) {
    const m = /^gen(\d+)\.json$/.exec(name);
    if (!m) continue;
    entries.push({ gen: Number(m[1]), file: path.join(candidatesDir, name) });
  }
  return entries.sort((a, b) => a.gen - b.gen);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const game = args.game as BenchGame;
  if (game !== 'bisca' && game !== 'tressette') {
    throw new Error('--game=bisca|tressette is required');
  }
  const checkpointDir = path.resolve(args.checkpointDir ?? `.train-runs/${game}`);
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const profile = args.profile === 'smoke' ? 'smoke' : 'cloud';
  const evalDir = path.join(checkpointDir, 'eval');
  const reportJsonPath = path.join(evalDir, 'report.json');
  const reportMdPath = path.join(evalDir, 'report.md');
  const force = args.force === 'true';

  const candidatesDir = path.join(checkpointDir, 'candidates');
  const allCands = listCandidates(candidatesDir);
  const screenCands = allCands.filter((c) => c.gen >= 2);
  if (screenCands.length === 0) {
    throw new Error(`No candidate gen >= 2 found in ${candidatesDir}`);
  }
  const latestCandidateGen = screenCands[screenCands.length - 1].gen;

  if (!force && fs.existsSync(reportJsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(reportJsonPath, 'utf8')) as {
        maxEvaluatedGen?: number;
      };
      if (typeof existing.maxEvaluatedGen === 'number' && existing.maxEvaluatedGen >= latestCandidateGen) {
        console.log(
          `[eval:${game}] Report già aggiornato (maxEvaluatedGen=${existing.maxEvaluatedGen} >= ${latestCandidateGen}), skip.`
        );
        return;
      }
      console.log(
        `[eval:${game}] Nuovi candidati trovati (maxEvaluatedGen=${existing.maxEvaluatedGen ?? 0} < ${latestCandidateGen}), rieseguo eval.`
      );
    } catch {
      console.log(`[eval:${game}] report.json non leggibile, rieseguo eval.`);
    }
  }

  const isSmoke = profile === 'smoke';
  const quickBoards = isSmoke ? 2 : game === 'tressette' ? 150 : 300;
  const full4pBoards = isSmoke ? 2 : game === 'tressette' ? 600 : 1200;
  const full6pBoards = isSmoke ? 2 : game === 'tressette' ? 200 : 400;
  const adv4pBoards = isSmoke ? 2 : game === 'tressette' ? 250 : 500;
  const seedBase = game === 'tressette' ? 210000 : 310000;

  console.log(
    `[eval:${game}] Screening ${screenCands.length} candidates (${quickBoards} boards 4p h2h, workers=${workers})`
  );
  const screenResults: { gen: number; file: string; res: BenchResult }[] = [];
  for (const c of screenCands) {
    const res = await runBenchmark({
      game,
      mode: 'h2h',
      candidate: c.file,
      players: 4,
      boards: quickBoards,
      seed: seedBase + 1000,
      env: 'worker',
      workers,
    });
    console.log(
      `  [screen gen${c.gen}] h2h4p=${res.score.toFixed(4)} ± ${res.ci95.toFixed(4)} | avg=${res.latency.avg}ms p95=${res.latency.p95}ms`
    );
    screenResults.push({ gen: c.gen, file: c.file, res });
  }

  const byScore = [...screenResults].sort((a, b) => b.res.score - a.res.score);
  const latest = screenResults[screenResults.length - 1];
  const finalistSet = new Map<number, CandidateEntry>();
  for (const s of byScore.slice(0, 2)) {
    finalistSet.set(s.gen, { gen: s.gen, file: s.file });
  }
  finalistSet.set(latest.gen, { gen: latest.gen, file: latest.file });
  const finalists = [...finalistSet.values()].sort((a, b) => a.gen - b.gen);

  console.log(
    `\n[eval:${game}] Production baseline vs Avanzato 4p (${adv4pBoards} boards)`
  );
  const prodVsAdv4p = await runBenchmark({
    game,
    mode: 'vsAvanzato',
    players: 4,
    boards: adv4pBoards,
    seed: seedBase + 9000,
    env: 'worker',
    workers,
  });
  console.log(
    `  [prod] vsAvanzato4p=${prodVsAdv4p.score.toFixed(4)} ± ${prodVsAdv4p.ci95.toFixed(4)} ELO=${prodVsAdv4p.elo} | avg=${prodVsAdv4p.latency.avg}ms p95=${prodVsAdv4p.latency.p95}ms`
  );

  const finalistReports: FinalistReport[] = [];
  for (const f of finalists) {
    console.log(`\n[eval:${game}] Full eval gen${f.gen}`);
    const h2h4p = await runBenchmark({
      game,
      mode: 'h2h',
      candidate: f.file,
      players: 4,
      boards: full4pBoards,
      seed: seedBase + 20000,
      env: 'worker',
      workers,
    });
    const h2h6p = await runBenchmark({
      game,
      mode: 'h2h',
      candidate: f.file,
      players: 6,
      boards: full6pBoards,
      seed: seedBase + 30000,
      env: 'worker',
      workers,
    });
    const vsAvanzato4p = await runBenchmark({
      game,
      mode: 'vsAvanzato',
      candidate: f.file,
      players: 4,
      boards: adv4pBoards,
      seed: seedBase + 9000,
      env: 'worker',
      workers,
    });
    console.log(
      `  [gen${f.gen}] h2h4p=${h2h4p.score.toFixed(4)}±${h2h4p.ci95.toFixed(4)} | h2h6p=${h2h6p.score.toFixed(4)}±${h2h6p.ci95.toFixed(4)} | ELO=${vsAvanzato4p.elo} | avg=${vsAvanzato4p.latency.avg}ms p95=${vsAvanzato4p.latency.p95}ms`
    );
    finalistReports.push({ gen: f.gen, file: f.file, h2h4p, h2h6p, vsAvanzato4p });
  }

  const report = {
    game,
    profile,
    maxEvaluatedGen: latestCandidateGen,
    createdAt: new Date().toISOString(),
    screening: screenResults.map((s) => ({ gen: s.gen, score: s.res.score, ci95: s.res.ci95, latency: s.res.latency })),
    productionVsAvanzato4p: prodVsAdv4p,
    finalists: finalistReports,
  };

  saveJsonAtomic(reportJsonPath, report);

  const lines: string[] = [
    `# Maestro v2 Evaluation — ${game} (${profile})`,
    '',
    `Generato: ${report.createdAt}`,
    '',
    `## Production Baseline vs Avanzato 4p`,
    `- Score: ${prodVsAdv4p.score.toFixed(4)} ± ${prodVsAdv4p.ci95.toFixed(4)} | ELO: ${prodVsAdv4p.elo} | Latency avg/p95/max: ${prodVsAdv4p.latency.avg}/${prodVsAdv4p.latency.p95}/${prodVsAdv4p.latency.max} ms`,
    '',
    '## Screening Rapido (h2h 4p vs Production)',
    '| Gen | h2h 4p | ± ci95 | Latency avg/p95 ms |',
    '| --- | ------ | ------ | ------------------ |',
    ...screenResults.map(
      (s) =>
        `| gen${s.gen} | ${s.res.score.toFixed(4)} | ${s.res.ci95.toFixed(4)} | ${s.res.latency.avg} / ${s.res.latency.p95} |`
    ),
    '',
    '## Finalisti (valutazione completa)',
    '| Gen | h2h 4p (± ci95) | h2h 6p (± ci95) | ELO vs Adv 4p | Latency avg/p95/max ms |',
    '| --- | --------------- | --------------- | ------------- | ---------------------- |',
    ...finalistReports.map(
      (f) =>
        `| gen${f.gen} | ${f.h2h4p.score.toFixed(4)} ± ${f.h2h4p.ci95.toFixed(4)} | ${f.h2h6p.score.toFixed(4)} ± ${f.h2h6p.ci95.toFixed(4)} | ${f.vsAvanzato4p.elo} (${f.vsAvanzato4p.score.toFixed(4)}) | ${f.vsAvanzato4p.latency.avg} / ${f.vsAvanzato4p.latency.p95} / ${f.vsAvanzato4p.latency.max} |`
    ),
    '',
  ];
  atomicWriteFile(reportMdPath, lines.join('\n'));
  console.log(`\n[eval:${game}] Saved report -> ${reportMdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
