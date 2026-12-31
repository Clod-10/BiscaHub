import { MIN_ELO_FLOOR } from '../games/elo';
import { INITIAL_ELO, type EloHistoryPoint } from '../services/accountProtocol';

export type EloChartRange = '7d' | '30d' | '90d' | '1y' | 'all';

export const ELO_CHART_RANGES: ReadonlyArray<{ value: EloChartRange; label: string }> = [
  { value: '7d', label: '7g' },
  { value: '30d', label: '30g' },
  { value: '90d', label: '90g' },
  { value: '1y', label: '1a' },
  { value: 'all', label: 'All time' },
];

const RANGE_DURATION_MS: Readonly<Record<Exclude<EloChartRange, 'all'>, number>> = {
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
  '1y': 365 * 86_400_000,
};

export interface EloChartXTick {
  x: number;
  label: string;
  anchor: 'start' | 'middle' | 'end';
}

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
  midY: number;
  maxY: number;
  midLineY: number;
  peakLineY: number | null;
  peakElo: number;
  matchCount: number;
  realMatchCount: number;
  hasEstimatedHistory: boolean;
  minObservedElo: number;
  maxObservedElo: number;
  xTicks: EloChartXTick[];
  range: EloChartRange;
  periodDelta: number;
  isSubDaySpan: boolean;
  isEmptyForRange: boolean;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
}

const PAD_LEFT = 36;
const PAD_RIGHT = 10;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;
const MAX_SYNTHETIC_STEPS = 32;
const SUB_DAY_MS = 24 * 3_600_000;
const LONG_RANGE_MS = 180 * 86_400_000;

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

function formatAxisTickDate(tsMs: number, spanMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  const d = new Date(tsMs);
  try {
    if (spanMs > 0 && spanMs < SUB_DAY_MS) {
      return new Intl.DateTimeFormat('it-IT', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);
    }
    if (spanMs > LONG_RANGE_MS) {
      return new Intl.DateTimeFormat('it-IT', {
        month: 'short',
        year: '2-digit',
      })
        .format(d)
        .replace(/\./g, '');
    }
    return new Intl.DateTimeFormat('it-IT', {
      day: 'numeric',
      month: 'short',
    })
      .format(d)
      .replace(/\./g, '');
  } catch {
    return d.toLocaleDateString();
  }
}

/**
 * Formats the date/time label shown in the active-node readout above the ELO chart.
 */
export function formatEloChartReadoutDate(tsMs: number, isSubDaySpan: boolean): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  const d = new Date(tsMs);
  try {
    if (isSubDaySpan) {
      const dayPart = new Intl.DateTimeFormat('it-IT', {
        day: '2-digit',
        month: 'short',
      })
        .format(d)
        .replace(/\./g, '');
      const timePart = new Intl.DateTimeFormat('it-IT', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);
      return `${dayPart}, ${timePart}`;
    }
    return new Intl.DateTimeFormat('it-IT', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
      .format(d)
      .replace(/\./g, '');
  } catch {
    return d.toLocaleDateString();
  }
}

function mapTimestampToX(
  ts: number,
  minTs: number,
  maxTs: number,
  startX: number,
  endX: number
): number {
  if (maxTs <= minTs) return Number(((startX + endX) / 2).toFixed(2));
  const ratio = Math.max(0, Math.min(1, (ts - minTs) / (maxTs - minTs)));
  return Number((startX + (endX - startX) * ratio).toFixed(2));
}

function buildDateTicks(params: {
  minTs: number;
  maxTs: number;
  startX: number;
  endX: number;
  minLeftBoundary: number;
}): EloChartXTick[] {
  const { minTs, maxTs, startX, endX, minLeftBoundary } = params;
  const spanMs = Math.max(0, maxTs - minTs);
  if (spanMs === 0) {
    const label = formatAxisTickDate(maxTs, SUB_DAY_MS);
    return label ? [{ x: Number(endX.toFixed(2)), label, anchor: 'end' }] : [];
  }

  const width = endX - startX;
  const startLabel = formatAxisTickDate(minTs, spanMs);
  const endLabel = formatAxisTickDate(maxTs, spanMs);
  const startAnchor: EloChartXTick['anchor'] =
    startX <= minLeftBoundary + 28 ? 'start' : 'middle';

  if (!startLabel && !endLabel) return [];
  if (startLabel === endLabel || width < 44) {
    return [{ x: Number(endX.toFixed(2)), label: endLabel || startLabel, anchor: 'end' }];
  }

  const startTick: EloChartXTick = {
    x: Number(startX.toFixed(2)),
    label: startLabel,
    anchor: startAnchor,
  };
  const endTick: EloChartXTick = {
    x: Number(endX.toFixed(2)),
    label: endLabel,
    anchor: 'end',
  };

  if (width >= 140) {
    const midTs = Math.round((minTs + maxTs) / 2);
    const midLabel = formatAxisTickDate(midTs, spanMs);
    const midX = Number(((startX + endX) / 2).toFixed(2));
    if (
      midLabel &&
      midLabel !== startLabel &&
      midLabel !== endLabel &&
      midX - startX >= 52 &&
      endX - midX >= 52
    ) {
      return [startTick, { x: midX, label: midLabel, anchor: 'middle' }, endTick];
    }
  }

  return [startTick, endTick];
}

function mapRawPointsToSeries(history: readonly EloHistoryPoint[]): RawPoint[] {
  return history.map((pt) => ({
    elo: Math.round(pt.elo),
    delta: Math.round(pt.delta),
    recordedAt: pt.recordedAt,
    isBaseline: false,
    isEstimated: false,
  }));
}

/**
 * Builds deterministic SVG chart geometry for a player's ELO progression with
 * a Chess.com-style proportional time axis and period filtering (`7d`, `30d`, `90d`, `1y`, `all`).
 * - When `allowEstimatedHistory` is true (e.g. Bisca in `'all'` range), deterministically
 *   reconstructs pre-history matches from INITIAL_ELO (1000) before real recorded matches.
 * - When `allowEstimatedHistory` is false (e.g. Tressette) or when a bounded range is active,
 *   renders exclusively real timestamped match points.
 * - Returns `null` only when no ranked matches exist (or no recorded history when estimates are off).
 */
export function buildEloChartModel(params: {
  history?: readonly EloHistoryPoint[] | null;
  currentElo: number;
  peakElo?: number;
  gamesPlayed?: number;
  wins?: number;
  seedKey?: string;
  range?: EloChartRange;
  nowMs?: number;
  allowEstimatedHistory?: boolean;
  width?: number;
  height?: number;
}): EloChartModel | null {
  const history = params.history ?? [];
  const gamesPlayed = Math.max(history.length, Math.round(params.gamesPlayed ?? 0));
  const allowEstimatedHistory = params.allowEstimatedHistory ?? true;
  if (history.length === 0 && (gamesPlayed === 0 || !allowEstimatedHistory)) {
    return null;
  }

  const width = params.width ?? 320;
  const height = params.height ?? 128;
  const plotLeft = PAD_LEFT;
  const plotRight = width - PAD_RIGHT;
  const plotTop = PAD_TOP;
  const plotBottom = height - PAD_BOTTOM;
  const plotW = Math.max(40, plotRight - plotLeft);
  const plotH = Math.max(30, plotBottom - plotTop);

  const range: EloChartRange = params.range ?? 'all';
  const nowMs = params.nowMs ?? Date.now();
  const currentElo = Math.round(params.currentElo);
  const maxRealAllTimeElo = history.reduce((acc, pt) => Math.max(acc, Math.round(pt.elo)), -Infinity);
  const allTimePeakElo = Math.round(
    Math.max(
      params.peakElo ?? currentElo,
      currentElo,
      history.length > 0 ? maxRealAllTimeElo : INITIAL_ELO
    )
  );

  let rawSeries: RawPoint[];
  let matchCount = 0;
  let realMatchCount = 0;

  if (range !== 'all') {
    const cutoffMs = nowMs - RANGE_DURATION_MS[range];
    const inRange = history.filter((pt) => pt.recordedAt >= cutoffMs);
    if (inRange.length === 0) {
      return {
        nodes: [],
        linePath: '',
        estimatedLinePath: '',
        realLinePath: '',
        areaPath: '',
        minY: currentElo - 10,
        midY: currentElo,
        maxY: currentElo + 10,
        midLineY: Number(((plotTop + plotBottom) / 2).toFixed(2)),
        peakLineY: null,
        peakElo: allTimePeakElo,
        matchCount: 0,
        realMatchCount: 0,
        hasEstimatedHistory: false,
        minObservedElo: currentElo,
        maxObservedElo: currentElo,
        xTicks: [],
        range,
        periodDelta: 0,
        isSubDaySpan: false,
        isEmptyForRange: true,
        plotLeft,
        plotRight,
        plotTop,
        plotBottom,
      };
    }
    const openingElo = Math.round(inRange[0].elo - inRange[0].delta);
    rawSeries = [
      {
        elo: openingElo,
        delta: 0,
        recordedAt: inRange[0].recordedAt,
        isBaseline: true,
        isEstimated: false,
      },
      ...mapRawPointsToSeries(inRange),
    ];
    matchCount = inRange.length;
    realMatchCount = inRange.length;
  } else if (!allowEstimatedHistory) {
    const baselineElo = Math.round(history[0].elo - history[0].delta);
    rawSeries = [
      {
        elo: baselineElo,
        delta: 0,
        recordedAt: history[0].recordedAt,
        isBaseline: true,
        isEstimated: false,
      },
      ...mapRawPointsToSeries(history),
    ];
    matchCount = history.length;
    realMatchCount = history.length;
  } else {
    const priorGames = Math.max(0, gamesPlayed - history.length);
    matchCount = gamesPlayed;
    realMatchCount = history.length;

    if (priorGames > 0) {
      const anchorEndElo =
        history.length > 0
          ? Math.round(history[0].elo - history[0].delta)
          : currentElo;
      const peakReachedInRealHistory =
        history.length > 0 && maxRealAllTimeElo >= allTimePeakElo;
      const seedKey =
        params.seedKey ||
        `elo:${gamesPlayed}:${params.wins ?? 0}:${currentElo}:${allTimePeakElo}`;
      const priorSeries = buildReconstructedPriorSeries({
        seedKey,
        priorGames,
        wins: Math.max(0, Math.round(params.wins ?? Math.round(gamesPlayed * 0.5))),
        totalGames: gamesPlayed,
        anchorEndElo,
        peakElo: allTimePeakElo,
        peakReachedInRealHistory,
      });
      rawSeries = [...priorSeries, ...mapRawPointsToSeries(history)];
    } else {
      const first = history[0];
      const baselineElo = Math.round(first.elo - first.delta);
      if (baselineElo !== INITIAL_ELO) {
        const leadSteps = Math.max(
          3,
          Math.min(10, Math.round(Math.abs(baselineElo - INITIAL_ELO) / 28))
        );
        const seedKey = `${
          params.seedKey || `elo:${gamesPlayed}:${params.wins ?? 0}:${currentElo}:${allTimePeakElo}`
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
        rawSeries = [...leadSeries, ...mapRawPointsToSeries(history)];
      } else {
        rawSeries = [
          {
            elo: baselineElo,
            delta: 0,
            recordedAt: first.recordedAt,
            isBaseline: true,
            isEstimated: false,
          },
          ...mapRawPointsToSeries(history),
        ];
      }
    }
  }

  let minObservedElo = rawSeries[0].elo;
  let maxObservedElo = rawSeries[0].elo;
  for (const pt of rawSeries) {
    if (pt.elo < minObservedElo) minObservedElo = pt.elo;
    if (pt.elo > maxObservedElo) maxObservedElo = pt.elo;
  }

  const effectivePeakElo =
    range === 'all' ? Math.max(allTimePeakElo, maxObservedElo) : maxObservedElo;
  const includePeakInBounds = effectivePeakElo - maxObservedElo <= 120;
  const rawMin = minObservedElo;
  const rawMax = includePeakInBounds ? Math.max(maxObservedElo, effectivePeakElo) : maxObservedElo;

  const span = Math.max(20, rawMax - rawMin);
  const padVal = Math.max(6, Math.round(span * 0.14));
  const minY = Math.floor((rawMin - padVal) / 5) * 5;
  const maxY = Math.ceil((rawMax + padVal) / 5) * 5;
  const midY = Math.round((minY + maxY) / 2);
  const ySpan = Math.max(10, maxY - minY);

  const mapY = (elo: number): number => {
    const ratio = (elo - minY) / ySpan;
    return Number((plotTop + plotH * (1 - ratio)).toFixed(2));
  };

  const count = rawSeries.length;
  const firstRealIdx = rawSeries.findIndex((pt) => !pt.isEstimated);
  const hasEstimatedHistory = rawSeries.some((pt) => pt.isEstimated);

  const xCoords = new Array<number>(count);
  let xTicks: EloChartXTick[] = [];
  let isSubDaySpan = false;

  if (!hasEstimatedHistory) {
    const realSlice = rawSeries.slice(1);
    const hasAllTimestamps =
      realSlice.length >= 2 && realSlice.every((pt) => Number.isFinite(pt.recordedAt) && pt.recordedAt > 0);
    const minTs = hasAllTimestamps ? Math.min(...realSlice.map((pt) => pt.recordedAt)) : 0;
    const maxTs = hasAllTimestamps ? Math.max(...realSlice.map((pt) => pt.recordedAt)) : 0;
    const realSpanMs = maxTs - minTs;
    isSubDaySpan = realSpanMs > 0 && realSpanMs < SUB_DAY_MS;

    if (hasAllTimestamps && realSpanMs > 0) {
      const baselineGapMs = Math.max(
        1,
        Math.round(realSpanMs * Math.min(0.1, 1 / Math.max(6, realSlice.length)))
      );
      const baselineTs = minTs - baselineGapMs;
      xCoords[0] = plotLeft;
      for (let i = 1; i < count; i++) {
        xCoords[i] = mapTimestampToX(rawSeries[i].recordedAt, baselineTs, maxTs, plotLeft, plotRight);
      }
      const firstRealX = mapTimestampToX(minTs, baselineTs, maxTs, plotLeft, plotRight);
      xTicks = buildDateTicks({
        minTs,
        maxTs,
        startX: firstRealX,
        endX: plotRight,
        minLeftBoundary: plotLeft,
      });
    } else {
      for (let i = 0; i < count; i++) {
        xCoords[i] =
          count === 1
            ? Number((plotLeft + plotW / 2).toFixed(2))
            : Number((plotLeft + (plotW * i) / (count - 1)).toFixed(2));
      }
      const lastTs = realSlice[realSlice.length - 1]?.recordedAt ?? 0;
      const singleLabel = formatAxisTickDate(lastTs, SUB_DAY_MS);
      xTicks = [
        { x: plotLeft, label: 'Inizio', anchor: 'start' },
        ...(singleLabel ? [{ x: plotRight, label: singleLabel, anchor: 'end' as const }] : []),
      ];
    }
  } else if (firstRealIdx === -1) {
    for (let i = 0; i < count; i++) {
      xCoords[i] =
        count === 1
          ? Number((plotLeft + plotW / 2).toFixed(2))
          : Number((plotLeft + (plotW * i) / (count - 1)).toFixed(2));
    }
    xTicks = [
      { x: plotLeft, label: 'Inizio', anchor: 'start' },
      { x: plotRight, label: 'Oggi', anchor: 'end' },
    ];
  } else {
    const estCount = firstRealIdx;
    const realCount = count - firstRealIdx;
    const estShare = Math.max(0.24, Math.min(0.55, estCount / count));
    const splitX = plotLeft + plotW * estShare;
    for (let i = 0; i < firstRealIdx; i++) {
      xCoords[i] =
        firstRealIdx === 1
          ? plotLeft
          : Number((plotLeft + ((splitX - plotLeft) * i) / (firstRealIdx - 1)).toFixed(2));
    }

    const realSlice = rawSeries.slice(firstRealIdx);
    const gapW = Math.min(18, Math.max(8, (plotRight - splitX) / Math.max(4, realCount)));
    const realStartX = realCount === 1 ? plotRight : Number((splitX + gapW).toFixed(2));
    const hasAllTimestamps =
      realCount >= 2 && realSlice.every((pt) => Number.isFinite(pt.recordedAt) && pt.recordedAt > 0);
    const minTs = hasAllTimestamps ? Math.min(...realSlice.map((pt) => pt.recordedAt)) : 0;
    const maxTs = hasAllTimestamps ? Math.max(...realSlice.map((pt) => pt.recordedAt)) : 0;
    const realSpanMs = maxTs - minTs;
    isSubDaySpan = realSpanMs > 0 && realSpanMs < SUB_DAY_MS;

    if (hasAllTimestamps && realSpanMs > 0) {
      for (let i = firstRealIdx; i < count; i++) {
        xCoords[i] = mapTimestampToX(rawSeries[i].recordedAt, minTs, maxTs, realStartX, plotRight);
      }
      const dateTicks = buildDateTicks({
        minTs,
        maxTs,
        startX: realStartX,
        endX: plotRight,
        minLeftBoundary: plotLeft,
      });
      const includeStart = dateTicks.length === 0 || dateTicks[0].x - plotLeft >= 52;
      xTicks = includeStart
        ? [{ x: plotLeft, label: 'Inizio', anchor: 'start' }, ...dateTicks]
        : dateTicks;
    } else {
      for (let i = firstRealIdx; i < count; i++) {
        const localIdx = i - firstRealIdx;
        xCoords[i] =
          realCount === 1
            ? plotRight
            : Number((realStartX + ((plotRight - realStartX) * localIdx) / (realCount - 1)).toFixed(2));
      }
      const lastTs = realSlice[realSlice.length - 1]?.recordedAt ?? 0;
      const singleLabel = formatAxisTickDate(lastTs, SUB_DAY_MS);
      xTicks = [
        { x: plotLeft, label: 'Inizio', anchor: 'start' },
        ...(singleLabel ? [{ x: plotRight, label: singleLabel, anchor: 'end' as const }] : []),
      ];
    }
  }

  const nodes: EloChartNode[] = rawSeries.map((pt, idx) => ({
    x: xCoords[idx],
    y: mapY(pt.elo),
    elo: pt.elo,
    delta: pt.delta,
    recordedAt: pt.recordedAt,
    isBaseline: pt.isBaseline,
    isEstimated: pt.isEstimated,
  }));

  const buildPath = (slice: EloChartNode[]): string =>
    slice.length >= 2
      ? slice.map((n, i) => `${i === 0 ? 'M' : 'L'} ${n.x} ${n.y}`).join(' ')
      : '';

  const linePath = buildPath(nodes);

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

  const bottomY = Number(plotBottom.toFixed(2));
  const areaPath =
    nodes.length >= 2
      ? `${linePath} L ${nodes[nodes.length - 1].x} ${bottomY} L ${nodes[0].x} ${bottomY} Z`
      : '';

  const peakLineY =
    effectivePeakElo >= minY && effectivePeakElo <= maxY && effectivePeakElo > minObservedElo
      ? mapY(effectivePeakElo)
      : null;
  const periodDelta = nodes.length >= 2 ? nodes[nodes.length - 1].elo - nodes[0].elo : 0;

  return {
    nodes,
    linePath,
    estimatedLinePath,
    realLinePath,
    areaPath,
    minY,
    midY,
    maxY,
    midLineY: mapY(midY),
    peakLineY,
    peakElo: effectivePeakElo,
    matchCount,
    realMatchCount,
    hasEstimatedHistory,
    minObservedElo,
    maxObservedElo,
    xTicks,
    range,
    periodDelta,
    isSubDaySpan,
    isEmptyForRange: false,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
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


