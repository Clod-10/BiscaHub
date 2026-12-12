import {
  computeMatchStandings,
  type BiscaMatchState,
} from './bisca/biscaEngine';
import {
  ADVANCED_BOT_ELO,
  BOT_DIFFICULTY_ELO,
  GOD_BOT_THEORETICAL_ELO,
  INITIAL_ELO,
  LEADERBOARD_MIN_GAMES,
} from '../services/accountProtocol';

export interface EloParticipant {
  id: string;
  elo: number;
  rank: number;
  isBot: boolean;
  /** Prior ranked games played; used for placement K-factor calibration when < ELO_PLACEMENT_GAMES. */
  gamesPlayed?: number;
  /** Optional in-match skill accuracy in [0, 1] (e.g. Bisca exact-bid rate over >= 3 rounds). */
  performanceScore?: number;
}

export interface MatchLuckContext {
  /** Bisca starting lives (1..10, default 3). More lives = less card-deal variance. */
  initialLives?: number;
  /** Bisca starting cards (1..8, default 5). More cards = deeper trick strategy. */
  initialCards?: number;
}

export interface EloUpdateResult {
  oldElo: number;
  newElo: number;
  delta: number;
}

export interface EloTier {
  id: string;
  label: string;
  minElo: number;
}

/**
 * Chess-inspired ELO scale calibrated for stochastic multi-player card games:
 * - Logistic scale 800 (instead of chess's 400) prevents card luck from collapsing
 *   ratings into a narrow band and lets skill stretch naturally from ~800 up to the
 *   3000 theoretical "perfect bot" ceiling.
 * - Dynamic K-factor: 64 during placement (< 10 games), 32 standard, 24 at >=2200, 16 at >=2600.
 * - Luck-adjusted match weight scales K in [0.60, 1.25] based on match depth (lives & cards).
 */
export const ELO_LOGISTIC_SCALE = 800;
export const ELO_PLACEMENT_GAMES = LEADERBOARD_MIN_GAMES;
export const ELO_PLACEMENT_K_FACTOR = 64;
export const DEFAULT_ELO_K_FACTOR = 32;
export const ELO_MASTER_K_FACTOR = 24;
export const ELO_LEGEND_K_FACTOR = 16;
export const ELO_MASTER_THRESHOLD = 2200;
export const ELO_LEGEND_THRESHOLD = 2600;
export const MIN_ELO_FLOOR = 100;
export const MIN_LUCK_WEIGHT = 0.6;
export const MAX_LUCK_WEIGHT = 1.25;
/** Softens expected-score downside when a higher-rated favorite loses to lower-rated opponents. */
export const ELO_FAVORITE_LOSS_BLEND = 0.55;
/** Maximum loss reduction (35%) earned by accurate declarations despite an unlucky placement. */
export const ELO_MAX_SKILL_SHIELD = 0.35;
/** Hard cap on single-match ELO loss so one unlucky game never wipes out many wins. */
export const ELO_MAX_SINGLE_MATCH_LOSS = 18;
export const ELO_PLACEMENT_MAX_LOSS = 28;

export type PirateTitleCode = 'F7' | 'AMM' | 'IMP' | 'GDR';

export interface PirateTitleDef {
  id: string;
  code: PirateTitleCode;
  label: string;
  minElo: number;
}

export const PIRATE_TITLES: readonly PirateTitleDef[] = [
  { id: 're_dei_pirati', code: 'GDR', label: 'Re dei Pirati', minElo: 2700 },
  { id: 'imperatore', code: 'IMP', label: 'Imperatore', minElo: 2400 },
  { id: 'ammiraglio', code: 'AMM', label: 'Ammiraglio', minElo: 2100 },
  { id: 'flotta_dei_7', code: 'F7', label: 'Flotta dei 7', minElo: 1800 },
];

export const ELO_TIERS: readonly EloTier[] = [
  { id: 're_dei_pirati', label: 'Re dei Pirati', minElo: 2700 },
  { id: 'imperatore', label: 'Imperatore', minElo: 2400 },
  { id: 'ammiraglio', label: 'Ammiraglio', minElo: 2100 },
  { id: 'flotta_dei_7', label: 'Flotta dei 7', minElo: 1800 },
  { id: 'supernova', label: 'Supernova', minElo: 1400 },
  { id: 'bucaniere', label: 'Bucaniere', minElo: 1000 },
  { id: 'mozzo', label: 'Mozzo', minElo: 0 },
];

export const ELO_MILESTONE_STEP = 100;

export function isPirateTitleCode(value: unknown): value is PirateTitleCode {
  return value === 'F7' || value === 'AMM' || value === 'IMP' || value === 'GDR';
}

export function getPirateTitleByCode(code: PirateTitleCode | null | undefined): PirateTitleDef | null {
  if (!code) return null;
  return PIRATE_TITLES.find((t) => t.code === code) ?? null;
}

/**
 * Resolves the highest permanent lifetime title unlocked by a player's peak ELO (1800+).
 * Returns null below 1800 (Mozzo / Bucaniere / Supernova have no title badge or acronym).
 */
export function getLifetimePirateTitle(peakElo: number | null | undefined): PirateTitleDef | null {
  if (typeof peakElo !== 'number' || !Number.isFinite(peakElo)) return null;
  for (const title of PIRATE_TITLES) {
    if (peakElo >= title.minElo) {
      return title;
    }
  }
  return null;
}

/**
 * Resolves the highest permanent title code from a set of peak ELO values across games.
 */
export function getHighestPirateTitleCode(peakElos: readonly (number | null | undefined)[]): PirateTitleCode | null {
  let maxPeak = -Infinity;
  for (const v of peakElos) {
    if (typeof v === 'number' && Number.isFinite(v) && v > maxPeak) {
      maxPeak = v;
    }
  }
  return getLifetimePirateTitle(maxPeak)?.code ?? null;
}

export function getEloTier(elo: number): EloTier {
  const safe = Number.isFinite(elo) ? elo : INITIAL_ELO;
  for (const tier of ELO_TIERS) {
    if (safe >= tier.minElo) {
      return tier;
    }
  }
  return ELO_TIERS[ELO_TIERS.length - 1];
}

export interface EloMilestoneCelebration {
  kind: 'title' | 'milestone';
  reachedElo: number;
  milestoneElo: number;
  title: PirateTitleDef | null;
}

/**
 * Evaluates whether crossing from `previousPeakElo` to `newElo` triggers a first-time
 * Chess.com-style congratulation popup:
 * - Crossing a lifetime title threshold (1800 F7, 2100 AMM, 2400 IMP, 2700 GDR) -> `kind: 'title'`
 * - Otherwise crossing a new 100-ELO step (1300, 1400, 1500, ...) -> `kind: 'milestone'`
 * Never re-triggers if `newElo <= previousPeakElo`.
 */
export function evaluateEloMilestoneCelebration(params: {
  oldElo: number;
  newElo: number;
  previousPeakElo?: number | null;
}): EloMilestoneCelebration | null {
  const safeOld = Number.isFinite(params.oldElo) ? Math.round(params.oldElo) : INITIAL_ELO;
  const safeNew = Number.isFinite(params.newElo) ? Math.round(params.newElo) : safeOld;
  const prevPeakRaw =
    typeof params.previousPeakElo === 'number' && Number.isFinite(params.previousPeakElo)
      ? Math.round(params.previousPeakElo)
      : safeOld;
  const prevPeak = Math.max(safeOld, prevPeakRaw, INITIAL_ELO);

  if (safeNew <= prevPeak) {
    return null;
  }

  const prevTitle = getLifetimePirateTitle(prevPeak);
  const nextTitle = getLifetimePirateTitle(safeNew);
  if (nextTitle && (!prevTitle || nextTitle.minElo > prevTitle.minElo)) {
    return {
      kind: 'title',
      reachedElo: safeNew,
      milestoneElo: nextTitle.minElo,
      title: nextTitle,
    };
  }

  const prevHundred = Math.floor(prevPeak / ELO_MILESTONE_STEP) * ELO_MILESTONE_STEP;
  const nextHundred = Math.floor(safeNew / ELO_MILESTONE_STEP) * ELO_MILESTONE_STEP;
  if (nextHundred > prevHundred) {
    return {
      kind: 'milestone',
      reachedElo: safeNew,
      milestoneElo: nextHundred,
      title: null,
    };
  }

  return null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes a luck-adjusted skill weight in [0.60, 1.25] for a match.
 * - Standard default Bisca (3 lives, 5 cards) evaluates to exactly 1.00.
 * - Short/high-variance matches (e.g. 1 life, 3 cards) dampen ELO swings down to 0.60x.
 * - Deep endurance matches (e.g. 5 lives, 8 cards) reward skill up to 1.25x.
 */
export function computeMatchLuckWeight(context?: MatchLuckContext | null): number {
  if (!context) return 1;

  let livesFactor = 1;
  if (typeof context.initialLives === 'number' && Number.isFinite(context.initialLives)) {
    const lives = Math.max(1, Math.min(10, Math.round(context.initialLives)));
    livesFactor =
      lives <= 3
        ? 0.65 + ((lives - 1) / 2) * 0.35
        : Math.min(1.18, 1 + (lives - 3) * 0.06);
  }

  let cardsFactor = 1;
  if (typeof context.initialCards === 'number' && Number.isFinite(context.initialCards)) {
    const cards = Math.max(1, Math.min(8, Math.round(context.initialCards)));
    cardsFactor =
      cards <= 5
        ? 0.72 + ((cards - 1) / 4) * 0.28
        : Math.min(1.12, 1 + (cards - 5) * 0.035);
  }

  const raw = livesFactor * cardsFactor;
  return round2(Math.max(MIN_LUCK_WEIGHT, Math.min(MAX_LUCK_WEIGHT, raw)));
}

/**
 * Resolves a player's base K-factor based on placement status and rating bracket.
 * - Calibration (< 10 ranked games): K = 64 so skilled players reach their true tier quickly.
 * - Standard (< 2200): K = 32.
 * - Master (2200..2599): K = 24.
 * - Legend (2600+): K = 16.
 */
export function resolvePlayerBaseKFactor(elo: number, gamesPlayed?: number): number {
  if (
    typeof gamesPlayed === 'number' &&
    Number.isFinite(gamesPlayed) &&
    gamesPlayed >= 0 &&
    gamesPlayed < ELO_PLACEMENT_GAMES
  ) {
    return ELO_PLACEMENT_K_FACTOR;
  }
  if (elo >= ELO_LEGEND_THRESHOLD) {
    return ELO_LEGEND_K_FACTOR;
  }
  if (elo >= ELO_MASTER_THRESHOLD) {
    return ELO_MASTER_K_FACTOR;
  }
  return DEFAULT_ELO_K_FACTOR;
}

/**
 * Multi-player pairwise ELO update based on final match placement (`rank`, lower is better).
 * - Uses logistic scale 800 calibrated for card-game variance up to a ~3000 theoretical ceiling.
 * - Ties (`rank_i === rank_j`) count as draws (`0.5`).
 * - Normalized by `(N - 1)` opponents so gain/loss scale stays consistent from 2 to 8 players
 *   and zero-sum among equal-K human tables.
 * - Scales K by luck-adjusted match weight (`luckContext`) and per-player dynamic K-factor.
 * - Bots (`isBot: true`, e.g. Avanzato at 1800) act as rated anchors without receiving updates.
 */
export function computePairwiseEloUpdates(
  participants: readonly EloParticipant[],
  options?: {
    kFactor?: number;
    minElo?: number;
    logisticScale?: number;
    luckContext?: MatchLuckContext | null;
  }
): Record<string, EloUpdateResult> {
  const explicitK = options?.kFactor;
  const minElo = options?.minElo ?? MIN_ELO_FLOOR;
  const logisticScale = options?.logisticScale ?? ELO_LOGISTIC_SCALE;
  const luckWeight = computeMatchLuckWeight(options?.luckContext);
  const n = participants.length;
  const results: Record<string, EloUpdateResult> = {};

  for (let i = 0; i < n; i++) {
    const p = participants[i];
    if (p.isBot) continue;

    const oldElo = Math.round(p.elo);
    if (n <= 1) {
      results[p.id] = { oldElo, newElo: oldElo, delta: 0 };
      continue;
    }

    let actualSum = 0;
    let expectedSum = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const opp = participants[j];
      actualSum += p.rank < opp.rank ? 1 : p.rank > opp.rank ? 0 : 0.5;
      expectedSum += 1 / (1 + Math.pow(10, (opp.elo - oldElo) / logisticScale));
    }

    const avgActual = actualSum / (n - 1);
    const avgExpected = expectedSum / (n - 1);
    const isLossOutcome = avgActual < avgExpected;

    // 1. Soften favorite downside: blend expected score toward neutral placement (0.5)
    //    only when a higher-rated favorite finishes below expectation, so bad luck vs
    //    lower-rated tables never causes brutal -30 drops while keeping upward progression honest.
    const effectiveExpected =
      isLossOutcome && avgExpected > 0.5
        ? 0.5 + ELO_FAVORITE_LOSS_BLEND * (avgExpected - 0.5)
        : avgExpected;

    const baseK = explicitK ?? resolvePlayerBaseKFactor(oldElo, p.gamesPlayed);
    const effectiveK = baseK * luckWeight;
    let rawDelta = effectiveK * (avgActual - effectiveExpected);
    if (isLossOutcome) {
      rawDelta = Math.min(0, rawDelta);
    }

    if (rawDelta < 0) {
      // 2. Bisca exact-bid skill shield: accurate reading of bad hands (40%..85% exact bids)
      //    reduces ELO loss by up to 35%.
      if (typeof p.performanceScore === 'number' && Number.isFinite(p.performanceScore)) {
        const clampedPerf = Math.max(0, Math.min(1, p.performanceScore));
        const shieldRatio = Math.max(0, Math.min(1, (clampedPerf - 0.4) / 0.45));
        rawDelta *= 1 - shieldRatio * ELO_MAX_SKILL_SHIELD;
      }

      // 3. Anti-bad-luck single-match loss cap.
      const isPlacement =
        typeof p.gamesPlayed === 'number' &&
        Number.isFinite(p.gamesPlayed) &&
        p.gamesPlayed >= 0 &&
        p.gamesPlayed < ELO_PLACEMENT_GAMES;
      const maxLoss = isPlacement ? ELO_PLACEMENT_MAX_LOSS : ELO_MAX_SINGLE_MATCH_LOSS;
      rawDelta = Math.max(-maxLoss, rawDelta);
    } else if (avgActual === 1 && oldElo < GOD_BOT_THEORETICAL_ELO && rawDelta < 1) {
      // Sole 1st place always earns at least +1 below the 3000 theoretical ceiling.
      rawDelta = 1;
    }

    const newElo = Math.max(minElo, Math.round(oldElo + rawDelta));
    const delta = newElo - oldElo;
    results[p.id] = {
      oldElo,
      newElo,
      delta,
    };
  }

  return results;
}

export interface BiscaPlayerMatchStats {
  playerId: string;
  rank: number;
  isWinner: boolean;
  roundsPlayed: number;
  exactBids: number;
  livesLost: number;
  badges: Record<string, number>;
}

/**
 * Extracts per-player placement, round accuracy, lives lost, and pirate badge counts
 * from a completed Bisca match. Used identically on server (ranked online) and client (offline).
 */
export function buildBiscaMatchPlayerStats(match: BiscaMatchState): BiscaPlayerMatchStats[] {
  const standings = computeMatchStandings(match);
  const perPlayerRounds = new Map<
    string,
    { roundsPlayed: number; exactBids: number; livesLost: number }
  >();

  for (const p of match.players) {
    perPlayerRounds.set(p.id, { roundsPlayed: 0, exactBids: 0, livesLost: 0 });
  }

  for (const round of match.history) {
    for (const r of round.results) {
      const entry = perPlayerRounds.get(r.playerId);
      if (!entry) continue;
      entry.roundsPlayed += 1;
      if (r.won === r.declared) {
        entry.exactBids += 1;
      }
      if (r.livesDelta < 0) {
        entry.livesLost += Math.abs(r.livesDelta);
      }
    }
  }

  return standings.map((s) => {
    const agg = perPlayerRounds.get(s.playerId) ?? {
      roundsPlayed: 0,
      exactBids: 0,
      livesLost: 0,
    };
    const badges: Record<string, number> = {};
    for (const award of s.awards) {
      const qty = Math.max(1, Math.floor(award.count ?? 1));
      badges[award.id] = (badges[award.id] ?? 0) + qty;
    }
    return {
      playerId: s.playerId,
      rank: s.rank,
      isWinner: s.isWinner,
      roundsPlayed: agg.roundsPlayed,
      exactBids: agg.exactBids,
      livesLost: agg.livesLost,
      badges,
    };
  });
}

export {
  ADVANCED_BOT_ELO,
  BOT_DIFFICULTY_ELO,
  GOD_BOT_THEORETICAL_ELO,
  INITIAL_ELO,
};
