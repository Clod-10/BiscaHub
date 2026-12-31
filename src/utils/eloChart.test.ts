import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEloChartModel,
  ELO_CHART_RANGES,
  findNearestEloChartNodeIndex,
  formatEloChartReadoutDate,
  getEloChartNodeTag,
} from './eloChart';

test('buildEloChartModel returns null when history is empty and no games played', () => {
  assert.equal(buildEloChartModel({ history: [], currentElo: 1000, peakElo: 1000, gamesPlayed: 0 }), null);
  assert.equal(buildEloChartModel({ history: undefined, currentElo: 1000, peakElo: 1000 }), null);
});

test('buildEloChartModel prepends 1000 baseline point for new accounts so a single match forms a clean 2-point line', () => {
  const model = buildEloChartModel({
    history: [{ elo: 1024, delta: 24, recordedAt: 1_750_000_000_000 }],
    currentElo: 1024,
    peakElo: 1024,
    gamesPlayed: 1,
  });
  assert.ok(model);
  assert.equal(model.matchCount, 1);
  assert.equal(model.realMatchCount, 1);
  assert.equal(model.hasEstimatedHistory, false);
  assert.equal(model.nodes.length, 2);
  assert.equal(model.nodes[0].isBaseline, true);
  assert.equal(model.nodes[0].isEstimated, false);
  assert.equal(model.nodes[0].elo, 1000);
  assert.equal(model.nodes[1].isBaseline, false);
  assert.equal(model.nodes[1].isEstimated, false);
  assert.equal(model.nodes[1].elo, 1024);
  assert.equal(model.nodes[1].delta, 24);
  assert.ok(model.nodes[1].y < model.nodes[0].y);
  assert.ok(model.realLinePath.startsWith('M '));
  assert.equal(model.estimatedLinePath, '');
  assert.ok(model.areaPath.endsWith(' Z'));
  assert.ok(typeof model.peakLineY === 'number');
});

test('buildEloChartModel reconstructs legacy 1200-start full-history profiles backward to 1000 while keeping real matches intact', () => {
  const input = {
    seedKey: 'user_legacy_1200:bisca',
    history: [
      { elo: 1228, delta: 28, recordedAt: 1_750_000_001_000 },
      { elo: 1212, delta: -16, recordedAt: 1_750_000_002_000 },
      { elo: 1245, delta: 33, recordedAt: 1_750_000_003_000 },
    ],
    currentElo: 1245,
    peakElo: 1245,
    gamesPlayed: 3,
    wins: 2,
  };
  const modelA = buildEloChartModel(input);
  const modelB = buildEloChartModel(input);
  assert.ok(modelA && modelB);
  assert.deepEqual(modelA.nodes, modelB.nodes);
  assert.equal(modelA.matchCount, 3);
  assert.equal(modelA.realMatchCount, 3);
  assert.equal(modelA.hasEstimatedHistory, true);
  assert.equal(modelA.nodes[0].elo, 1000);
  assert.equal(modelA.nodes[0].isBaseline, true);
  assert.equal(modelA.nodes[0].isEstimated, true);
  const estNodes = modelA.nodes.filter((n) => n.isEstimated);
  const realNodes = modelA.nodes.filter((n) => !n.isEstimated);
  assert.equal(estNodes[estNodes.length - 1].elo, 1200);
  assert.equal(realNodes.length, 3);
  assert.equal(realNodes[0].elo, 1228);
  assert.equal(realNodes[0].delta, 28);
  assert.equal(realNodes[2].elo, 1245);
  assert.ok(modelA.estimatedLinePath.startsWith('M '));
  assert.ok(modelA.realLinePath.startsWith('M '));
});

test('buildEloChartModel deterministically reconstructs plausible curve from 1000 for existing ranked players with no recorded history yet', () => {
  const input = {
    seedKey: 'user_ranked_1:bisca',
    history: [] as const,
    currentElo: 1580,
    peakElo: 1690,
    gamesPlayed: 22,
    wins: 14,
  };
  const modelA = buildEloChartModel(input);
  const modelB = buildEloChartModel(input);
  assert.ok(modelA && modelB);
  assert.deepEqual(modelA.nodes, modelB.nodes);
  assert.equal(modelA.hasEstimatedHistory, true);
  assert.equal(modelA.realMatchCount, 0);
  assert.equal(modelA.matchCount, 22);
  assert.equal(modelA.nodes[0].elo, 1000);
  assert.equal(modelA.nodes[0].isBaseline, true);
  assert.equal(modelA.nodes[modelA.nodes.length - 1].elo, 1580);
  assert.ok(modelA.nodes.some((n) => n.elo === 1690), 'reconstructed curve should pass through historical peakElo');
  assert.ok(modelA.nodes.every((n) => n.elo <= 1690), 'reconstructed curve must never exceed peakElo');
  assert.ok(modelA.estimatedLinePath.startsWith('M '));
  assert.equal(modelA.realLinePath, '');
});

test('buildEloChartModel stitches reconstructed prior games from 1000 seamlessly into real recorded matches', () => {
  const model = buildEloChartModel({
    seedKey: 'user_hybrid_2:bisca',
    history: [
      { elo: 1525, delta: 25, recordedAt: 1_750_000_001_000 },
      { elo: 1510, delta: -15, recordedAt: 1_750_000_002_000 },
    ],
    currentElo: 1510,
    peakElo: 1620,
    gamesPlayed: 14,
    wins: 9,
  });
  assert.ok(model);
  assert.equal(model.hasEstimatedHistory, true);
  assert.equal(model.realMatchCount, 2);
  assert.equal(model.matchCount, 14);
  const realNodes = model.nodes.filter((n) => !n.isEstimated);
  assert.equal(realNodes.length, 2);
  assert.equal(realNodes[0].elo, 1525);
  assert.equal(realNodes[1].elo, 1510);
  // Last estimated node must match pre-first-real-match ELO (1525 - 25 = 1500)
  const estNodes = model.nodes.filter((n) => n.isEstimated);
  assert.equal(estNodes[0].elo, 1000);
  assert.equal(estNodes[estNodes.length - 1].elo, 1500);
  assert.ok(model.estimatedLinePath.startsWith('M '));
  assert.ok(model.realLinePath.startsWith('M '));

  // Tag visibility: baseline -> Inizio, estimated -> Stima, real (including default latest node) -> null
  assert.equal(getEloChartNodeTag(model.nodes[0]), 'Inizio');
  assert.equal(getEloChartNodeTag(estNodes[1]), 'Stima');
  assert.equal(getEloChartNodeTag(model.nodes[model.nodes.length - 1]), null);

  // Continuous pointer scrubbing snaps to nearest node across the chart width
  assert.equal(findNearestEloChartNodeIndex(model.nodes, 0), 0);
  assert.equal(findNearestEloChartNodeIndex(model.nodes, 999), model.nodes.length - 1);
  const midIdx = Math.floor(model.nodes.length / 2);
  assert.equal(findNearestEloChartNodeIndex(model.nodes, model.nodes[midIdx].x + 0.2), midIdx);
});

test('buildEloChartModel handles flat series and distant historical peak without NaN', () => {
  const model = buildEloChartModel({
    history: [
      { elo: 1000, delta: 0, recordedAt: 1_750_000_001_000 },
      { elo: 1000, delta: 0, recordedAt: 1_750_000_002_000 },
    ],
    currentElo: 1000,
    peakElo: 1450,
    gamesPlayed: 2,
  });
  assert.ok(model);
  assert.equal(model.nodes.length, 3);
  for (const n of model.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
  }
  assert.equal(model.peakLineY, null);
  assert.equal(model.peakElo, 1450);
});

test('buildEloChartModel spaces real matches proportionally to recordedAt timestamps and emits date ticks', () => {
  const day = 86_400_000;
  const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  const model = buildEloChartModel({
    history: [
      { elo: 1020, delta: 20, recordedAt: t0 },
      { elo: 1045, delta: 25, recordedAt: t0 + 1 * day },
      { elo: 1090, delta: 45, recordedAt: t0 + 11 * day },
    ],
    currentElo: 1090,
    peakElo: 1090,
    gamesPlayed: 3,
    allowEstimatedHistory: false,
  });
  assert.ok(model);
  assert.equal(model.hasEstimatedHistory, false);
  assert.equal(model.isSubDaySpan, false);
  assert.equal(model.periodDelta, 90);
  assert.equal(model.nodes.length, 4);

  const gap12 = model.nodes[2].x - model.nodes[1].x;
  const gap23 = model.nodes[3].x - model.nodes[2].x;
  assert.ok(gap23 > gap12 * 7, `expected 10-day gap (${gap23}) >> 1-day gap (${gap12})`);

  assert.ok(model.xTicks.length >= 2);
  for (let i = 1; i < model.xTicks.length; i++) {
    assert.ok(model.xTicks[i].x > model.xTicks[i - 1].x);
    assert.notEqual(model.xTicks[i].label, model.xTicks[i - 1].label);
  }
});

test('buildEloChartModel applies Chess.com period filters (7d/30d/90d/1y/all) and handles empty windows', () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const history = [
    { elo: 1030, delta: 30, recordedAt: now - 120 * day },
    { elo: 1080, delta: 50, recordedAt: now - 45 * day },
    { elo: 1120, delta: 40, recordedAt: now - 12 * day },
    { elo: 1145, delta: 25, recordedAt: now - 2 * day },
  ];

  assert.equal(ELO_CHART_RANGES.map((r) => r.label).join(','), '7g,30g,90g,1a,All time');

  const m7d = buildEloChartModel({
    history,
    currentElo: 1145,
    peakElo: 1145,
    gamesPlayed: 4,
    range: '7d',
    nowMs: now,
    allowEstimatedHistory: false,
  });
  assert.ok(m7d);
  assert.equal(m7d.isEmptyForRange, false);
  assert.equal(m7d.matchCount, 1);
  assert.equal(m7d.periodDelta, 25);
  assert.equal(m7d.nodes[0].elo, 1120);

  const m30d = buildEloChartModel({
    history,
    currentElo: 1145,
    peakElo: 1145,
    gamesPlayed: 4,
    range: '30d',
    nowMs: now,
    allowEstimatedHistory: false,
  });
  assert.ok(m30d);
  assert.equal(m30d.matchCount, 2);
  assert.equal(m30d.periodDelta, 65);
  assert.equal(m30d.nodes[0].elo, 1080);

  const mEmpty7d = buildEloChartModel({
    history: [{ elo: 1030, delta: 30, recordedAt: now - 20 * day }],
    currentElo: 1030,
    peakElo: 1030,
    gamesPlayed: 1,
    range: '7d',
    nowMs: now,
    allowEstimatedHistory: false,
  });
  assert.ok(mEmpty7d);
  assert.equal(mEmpty7d.isEmptyForRange, true);
  assert.equal(mEmpty7d.nodes.length, 0);
  assert.equal(mEmpty7d.matchCount, 0);
});

test('buildEloChartModel never emits estimated nodes when allowEstimatedHistory is false (Tressette)', () => {
  const t0 = Date.UTC(2026, 11, 18, 9, 0, 0);
  const noHistory = buildEloChartModel({
    history: [],
    currentElo: 1650,
    peakElo: 1700,
    gamesPlayed: 35,
    allowEstimatedHistory: false,
  });
  assert.equal(noHistory, null);

  const subDay = buildEloChartModel({
    history: [
      { elo: 1620, delta: 20, recordedAt: t0 },
      { elo: 1650, delta: 30, recordedAt: t0 + 3_600_000 },
    ],
    currentElo: 1650,
    peakElo: 1650,
    gamesPlayed: 40, // even if gamesPlayed > history.length, no synthetic bridge!
    allowEstimatedHistory: false,
  });
  assert.ok(subDay);
  assert.equal(subDay.hasEstimatedHistory, false);
  assert.equal(subDay.isSubDaySpan, true);
  assert.equal(subDay.matchCount, 2);
  assert.equal(subDay.nodes[0].elo, 1600);
  assert.ok(subDay.nodes.every((n) => !n.isEstimated));
  assert.ok(subDay.xTicks.every((t) => /\d{2}:\d{2}/.test(t.label)));
  assert.ok(formatEloChartReadoutDate(t0, true).includes(':'));
});


