import { MIN_ELO_FLOOR } from '../games/elo';
import { INITIAL_ELO, type EloHistoryPoint } from '../services/accountProtocol';

export interface EloChartNode {
  x: number;
  y: number;
  elo: number;
  delta: number;
  recordedAt: number;
  isBaseline: boolean;
  isEstimated: boolean;
}

export interface EloChartModel {
  nodes: EloChartNode[];
  linePath: string;
  estimatedLinePath: string;
  realLinePath: string;
  areaPath: string;
  minY: number;
  maxY: number;
  peakLineY: number | null;
  peakElo: number;
  matchCount: number;
  realMatchCount: number;
  hasEstimatedHistory: boolean;
  minObservedElo: number;
  maxObservedElo: number;
}

const PAD_LEFT = 34;
const PAD_RIGHT = 10;
const PAD_TOP = 12;
const PAD_BOTTOM = 12;
const MAX_SYNTHETIC_STEPS = 32;

function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x9e3779b9;
}

function createSeededRng(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a realistic, deterministic ELO bridge from startElo to endElo over `steps` matches.
 * Uses a bounded random walk with mean-reverting drift toward the target so every intermediate
 * step stays within realistic Bisca match swings and never exceeds `ceilingElo`.
 */
function generateEloBridge(params: {
  startElo: number;
  endElo: number;
  steps: number;
  floorElo: number;
  ceilingElo: number;
  winRate: number;
  rng: () => number;
}): number[] {
  const { startElo, endElo, steps, floorElo, ceilingElo, winRate, rng } = params;
  if (steps <= 0) return [];
  if (steps === 1) return [Math.round(endElo)];

  const values: number[] = [];
  let cur = startElo;
  const clampedWinRate = Math.max(0.15, Math.min(0.85, winRate));
  const avgNeeded = Math.abs(endElo - startElo) / Math.max(1, steps);
  const maxStepCap = Math.max(34, Math.ceil(avgNeeded * 1.45) + 12);

  for (let i = 1; i < steps; i++) {
    const remaining = steps - i + 1;
    const neededPerStep = (endElo - cur) / remaining;
    // Blend realistic match outcome (+16..-16) with smooth drift toward destination
    const winRoll = rng() < clampedWinRate ? 1 : -1;
    const volatility = 10 + rng() * 14;
    const progress = i / steps;
    const envelope = Math.sin(Math.PI * progress); // widest variance mid-journey, converges at ends
    const noise = winRoll * volatility * (0.45 + 0.55 * envelope);
    let next = Math.round(cur + neededPerStep + noise * 0.65);

    // Ensure target remains comfortably reachable in the remaining steps
    const maxReachable = endElo + (remaining - 1) * maxStepCap;
    const minReachable = endElo - (remaining - 1) * maxStepCap;
    next = Math.max(floorElo, Math.min(ceilingElo, next));
    next = Math.max(minReachable, Math.min(maxReachable, next));
    if (next === cur && Math.abs(endElo - cur) > 3) {
      next += endElo > cur ? 1 : -1;
    }
    values.push(next);
    cur = next;
  }

  values.push(Math.round(endElo));
  return values;
}

interface RawPoint {
  elo: number;
  delta: number;
  recordedAt: number;
  isBaseline: boolean;
  isEstimated: boolean;
}

function buildReconstructedPriorSeries(params: {
  seedKey: string;
  priorGames: number;
  wins: number;
  totalGames: number;
  anchorEndElo: number;
  peakElo: number;
  peakReachedInRealHistory: boolean;
}): RawPoint[] {
  const {
    seedKey,
    priorGames,
    wins,
    totalGames,
    anchorEndElo,
    peakElo,
    peakReachedInRealHistory,
  } = params;

  const minStepsForGap =
    Math.abs(anchorEndElo - INITIAL_ELO) > Math.max(1, priorGames) * 60
      ? Math.max(2, Math.min(8, Math.round(Math.abs(anchorEndElo - INITIAL_ELO) / 34)))
      : 1;
  const steps = Math.max(
    minStepsForGap,
    Math.min(MAX_SYNTHETIC_STEPS, Math.round(priorGames))
  );
  const rng = createSeededRng(seedKey);
  const winRate = totalGames > 0 ? wins / totalGames : 0.5;
  const floorElo = Math.max(MIN_ELO_FLOOR, Math.min(INITIAL_ELO, anchorEndElo) - 55);
  const ceilingElo = Math.max(INITIAL_ELO, anchorEndElo, peakElo);

  let eloValues: number[];
  const needsHistoricalPeak =
    !peakReachedInRealHistory && peakElo > Math.max(INITIAL_ELO, anchorEndElo) && steps >= 2;

  if (needsHistoricalPeak) {
    const minPeakIdx = Math.max(1, Math.floor(steps * 0.45));
    const maxPeakIdx = Math.min(steps - 1, Math.max(minPeakIdx, Math.floor(steps * 0.82)));
    const peakIdx =
      minPeakIdx + Math.floor(rng() * (maxPeakIdx - minPeakIdx + 1));
    const leg1 = generateEloBridge({
      startElo: INITIAL_ELO,
      endElo: peakElo,
      steps: peakIdx,
      floorElo,
      ceilingElo: peakElo,
      winRate: Math.max(0.55, winRate),
      rng,
    });
    const leg2 = generateEloBridge({
      startElo: peakElo,
      endElo: anchorEndElo,
      steps: steps - peakIdx,
      floorElo,
      ceilingElo: peakElo,
      winRate: Math.min(0.45, winRate),
      rng,
    });
    eloValues = [...leg1, ...leg2];
  } else {
    eloValues = generateEloBridge({
      startElo: INITIAL_ELO,
      endElo: anchorEndElo,
      steps,
      floorElo,
      ceilingElo,
      winRate,
      rng,
    });
  }

  const points: RawPoint[] = [
    {
      elo: INITIAL_ELO,
      delta: 0,
      recordedAt: 0,
      isBaseline: true,
      isEstimated: true,
    },
  ];
  let prev = INITIAL_ELO;
  for (const elo of eloValues) {
    points.push({
      elo,
      delta: elo - prev,
      recordedAt: 0,
      isBaseline: false,
      isEstimated: true,
    });
    prev = elo;
  }
  return points;
}

/**
 * Builds deterministic SVG chart geometry for a player's ELO progression.
 * - For players with pre-existing ranked games before history tracking began, deterministically
 *   reconstructs a plausible historical trajectory from INITIAL_ELO (1000, hitting Peak ELO when
 *   applicable) up to the start of real recorded matches, then continues seamlessly with real match points.
 * - For existing profiles whose recorded history started under the legacy 1200 baseline,
 *   reconstructs a smooth estimated backward lead-in from INITIAL_ELO (1000) into their recorded matches.
 * - Returns null only when no ranked matches have been played yet.
 */
export function buildEloChartModel(params: {
  history?: readonly EloHistoryPoint[] | null;
  currentElo: number;
  peakElo?: number;
  gamesPlayed?: number;
  wins?: number;
  seedKey?: string;
  width?: number;
  height?: number;
}): EloChartModel | null {
  const history = params.history ?? [];
  const gamesPlayed = Math.max(history.length, Math.round(params.gamesPlayed ?? 0));
  if (history.length === 0 && gamesPlayed === 0) {
    return null;
  }

  const width = params.width ?? 320;
  const height = params.height ?? 112;
  const plotW = Math.max(40, width - PAD_LEFT - PAD_RIGHT);
  const plotH = Math.max(30, height - PAD_TOP - PAD_BOTTOM);

  const currentElo = Math.round(params.currentElo);
  const maxRealElo = history.reduce((acc, pt) => Math.max(acc, Math.round(pt.elo)), -Infinity);
  const peakElo = Math.round(
    Math.max(
      params.peakElo ?? currentElo,
      currentElo,
      history.length > 0 ? maxRealElo : INITIAL_ELO
    )
  );

  const priorGames = Math.max(0, gamesPlayed - history.length);
  let rawSeries: RawPoint[];

  if (priorGames > 0) {
    const anchorEndElo =
      history.length > 0
        ? Math.round(history[0].elo - history[0].delta)
        : currentElo;
    const peakReachedInRealHistory =
      history.length > 0 && maxRealElo >= peakElo;
    const seedKey =
      params.seedKey ||
      `elo:${gamesPlayed}:${params.wins ?? 0}:${currentElo}:${peakElo}`;
    const priorSeries = buildReconstructedPriorSeries({
      seedKey,
      priorGames,
      wins: Math.max(0, Math.round(params.wins ?? Math.round(gamesPlayed * 0.5))),
      totalGames: gamesPlayed,
      anchorEndElo,
      peakElo,
      peakReachedInRealHistory,
    });
    rawSeries = [
      ...priorSeries,
      ...history.map((pt) => ({
        elo: Math.round(pt.elo),
        delta: Math.round(pt.delta),
        recordedAt: pt.recordedAt,
        isBaseline: false,
        isEstimated: false,
      })),
    ];
  } else {
    const first = history[0];
    const baselineElo = Math.round(first.elo - first.delta);
    if (baselineElo !== INITIAL_ELO) {
      const leadSteps = Math.max(
        3,
        Math.min(10, Math.round(Math.abs(baselineElo - INITIAL_ELO) / 28))
      );
      const seedKey = `${
        params.seedKey || `elo:${gamesPlayed}:${params.wins ?? 0}:${currentElo}:${peakElo}`
      }:legacy_start`;
      const leadSeries = buildReconstructedPriorSeries({
        seedKey,
        priorGames: leadSteps,
        wins: Math.max(0, Math.round(params.wins ?? Math.round(gamesPlayed * 0.5))),
        totalGames: Math.max(1, gamesPlayed),
        anchorEndElo: baselineElo,
        peakElo: Math.max(INITIAL_ELO, baselineElo),
        peakReachedInRealHistory: true,
      });
      rawSeries = [
        ...leadSeries,
        ...history.map((pt) => ({
          elo: Math.round(pt.elo),
          delta: Math.round(pt.delta),
          recordedAt: pt.recordedAt,
          isBaseline: false,
          isEstimated: false,
        })),
      ];
    } else {
      rawSeries = [
        {
          elo: baselineElo,
          delta: 0,
          recordedAt: first.recordedAt,
          isBaseline: true,
          isEstimated: false,
        },
        ...history.map((pt) => ({
          elo: Math.round(pt.elo),
          delta: Math.round(pt.delta),
          recordedAt: pt.recordedAt,
          isBaseline: false,
          isEstimated: false,
        })),
      ];
    }
  }

  let minObservedElo = rawSeries[0].elo;
  let maxObservedElo = rawSeries[0].elo;
  for (const pt of rawSeries) {
    if (pt.elo < minObservedElo) minObservedElo = pt.elo;
    if (pt.elo > maxObservedElo) maxObservedElo = pt.elo;
  }

  const effectivePeakElo = Math.max(peakElo, maxObservedElo);
  const includePeakInBounds = effectivePeakElo - maxObservedElo <= 120;
  const rawMin = minObservedElo;
  const rawMax = includePeakInBounds ? Math.max(maxObservedElo, effectivePeakElo) : maxObservedElo;

  const span = Math.max(20, rawMax - rawMin);
  const padVal = Math.max(6, Math.round(span * 0.14));
  const minY = Math.floor((rawMin - padVal) / 5) * 5;
  const maxY = Math.ceil((rawMax + padVal) / 5) * 5;
  const ySpan = Math.max(10, maxY - minY);

  const mapY = (elo: number): number => {
    const ratio = (elo - minY) / ySpan;
    return Number((PAD_TOP + plotH * (1 - ratio)).toFixed(2));
  };

  const count = rawSeries.length;
  const nodes: EloChartNode[] = rawSeries.map((pt, idx) => {
    const x =
      count === 1
        ? PAD_LEFT + plotW / 2
        : Number((PAD_LEFT + (plotW * idx) / (count - 1)).toFixed(2));
    return {
      x,
      y: mapY(pt.elo),
      elo: pt.elo,
      delta: pt.delta,
      recordedAt: pt.recordedAt,
      isBaseline: pt.isBaseline,
      isEstimated: pt.isEstimated,
    };
  });

  const buildPath = (slice: EloChartNode[]): string =>
    slice.length >= 2
      ? slice.map((n, i) => `${i === 0 ? 'M' : 'L'} ${n.x} ${n.y}`).join(' ')
      : '';

  const linePath = buildPath(nodes);
  const firstRealIdx = nodes.findIndex((n) => !n.isEstimated);
  const hasEstimatedHistory = nodes.some((n) => n.isEstimated);

  let estimatedLinePath = '';
  let realLinePath = '';
  if (!hasEstimatedHistory) {
    realLinePath = linePath;
  } else if (firstRealIdx === -1) {
    estimatedLinePath = linePath;
  } else {
    estimatedLinePath = buildPath(nodes.slice(0, firstRealIdx));
    // Connect real path smoothly starting from the last estimated anchor point
    const realStart = Math.max(0, firstRealIdx - 1);
    realLinePath = buildPath(nodes.slice(realStart));
  }

  const bottomY = Number((PAD_TOP + plotH).toFixed(2));
  const areaPath =
    nodes.length >= 2
      ? `${linePath} L ${nodes[nodes.length - 1].x} ${bottomY} L ${nodes[0].x} ${bottomY} Z`
      : '';

  const peakLineY =
    effectivePeakElo >= minY && effectivePeakElo <= maxY && effectivePeakElo > minObservedElo
      ? mapY(effectivePeakElo)
      : null;

  return {
    nodes,
    linePath,
    estimatedLinePath,
    realLinePath,
    areaPath,
    minY,
    maxY,
    peakLineY,
    peakElo: effectivePeakElo,
    matchCount: gamesPlayed,
    realMatchCount: history.length,
    hasEstimatedHistory,
    minObservedElo,
    maxObservedElo,
  };
}

/**
 * Returns the concise suffix tag for the currently selected ELO chart node:
 * - 'Inizio' for the 1000 starting baseline node
 * - 'Stima' only when an estimated historical node is selected
 * - null for real recorded match nodes (so no estimate label is shown)
 */
export function getEloChartNodeTag(
  node: Pick<EloChartNode, 'isBaseline' | 'isEstimated'>
): 'Inizio' | 'Stima' | null {
  if (node.isBaseline) return 'Inizio';
  if (node.isEstimated) return 'Stima';
  return null;
}

/**
 * Finds the index of the ELO chart node closest horizontally to an SVG X coordinate,
 * enabling Chess.com-style continuous hover/touch scrubbing without static dot clutter.
 */
export function findNearestEloChartNodeIndex(
  nodes: readonly Pick<EloChartNode, 'x'>[],
  svgX: number
): number {
  if (nodes.length <= 1) return 0;
  let bestIdx = 0;
  let bestDist = Math.abs(nodes[0].x - svgX);
  for (let i = 1; i < nodes.length; i++) {
    const dist = Math.abs(nodes[i].x - svgX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}


