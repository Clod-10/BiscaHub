import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEloChartModel,
  findNearestEloChartNodeIndex,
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


