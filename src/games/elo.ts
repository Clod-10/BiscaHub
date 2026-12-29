import {
  computeMatchStandings,
  type BiscaMatchState,
} from './bisca/biscaEngine';
import {
  ADVANCED_BOT_ELO,
  BOT_DIFFICULTY_ELO,
  GOD_BOT_THEORETICAL_ELO,
  INITIAL_ELO,
  MAESTRO_BOT_ELO_BY_GAME,
  getBotDifficultyElo,
  isRankedBotDifficulty,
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
  /** Tressette target score (31 | 51 | 71 | 101, default 71). Higher target = more hands & less variance. */
  tressetteTargetScore?: number;
  /** Briscola a 5 target score (3 | 4 | 5 | 6, default 4). Higher target = more hands & less variance. */
  briscolaTargetScore?: number;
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
 * - Dynamic K-factor: 64 during placement (< 20 games), 32 standard, 24 at >=2200, 16 at >=2600.
 * - Luck-adjusted match weight scales K in [0.60, 1.25] based on match depth (lives & cards).
 */
export const ELO_LOGISTIC_SCALE = 800;
/**
 * Natural card-deal variance floor/ceiling for 4-player Bisca pairwise expectations.
 * Keeps equal-ELO tables strictly 50/50 and zero-sum (E(A,B) + E(B,A) === 1), while
 * matching the empirical ~19% pairwise score of a 1200 human vs three 2000 Avanzato bots.
 */
export const ELO_VARIANCE_FLOOR = 0.12;
export const ELO_PLACEMENT_GAMES = 20;
export const ELO_PLACEMENT_K_FACTOR = 64;
export const DEFAULT_ELO_K_FACTOR = 32;
export const ELO_MASTER_K_FACTOR = 24;
export const ELO_LEGEND_K_FACTOR = 16;
export const ELO_MASTER_THRESHOLD = 2200;
export const ELO_LEGEND_THRESHOLD = 2600;
export const MIN_ELO_FLOOR = 100;
export const MIN_LUCK_WEIGHT = 0.6;
export const MAX_LUCK_WEIGHT = 1.25;
/** Softens expected-score downside when a higher-rated favorite loses to lower-rated human opponents. */
export const ELO_FAVORITE_LOSS_BLEND = 0.55;
/** Maximum loss reduction (25%) earned by outperforming the table on exact bids despite losing. */
export const ELO_MAX_SKILL_SHIELD = 0.25;
/** Maximum gain reduction (25%) when winning despite significantly worse exact-bid accuracy than the table. */
export const ELO_MAX_LUCK_BRAKE = 0.25;
/** Exact-bid accuracy gap vs table average (+/-25 percentage points) that triggers full shield or brake. */
export const ELO_PERF_DIFF_FULL_RANGE = 0.25;
/** Neutral fallback baseline exact-bid rate when no other participant reports performanceScore. */
const ELO_DEFAULT_PERF_BASELINE = 0.55;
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
  { id: 're_dei_pirati', code: 'GDR', label: 'Re dei Pirati', minElo: 3000 },
  { id: 'imperatore', code: 'IMP', label: 'Imperatore', minElo: 2600 },
  { id: 'ammiraglio', code: 'AMM', label: 'Ammiraglio', minElo: 2200 },
  { id: 'flotta_dei_7', code: 'F7', label: 'Flotta dei 7', minElo: 1800 },
];

export const ELO_TIERS: readonly EloTier[] = [
  { id: 're_dei_pirati', label: 'Re dei Pirati', minElo: 3000 },
  { id: 'imperatore', label: 'Imperatore', minElo: 2600 },
  { id: 'ammiraglio', label: 'Ammiraglio', minElo: 2200 },
  { id: 'flotta_dei_7', label: 'Flotta dei 7', minElo: 1800 },
  { id: 'supernova', label: 'Supernova', minElo: 1500 },
  { id: 'bucaniere', label: 'Bucaniere', minElo: 1200 },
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

const TITLE_UNLOCK_PHRASES: Readonly<Record<PirateTitleCode, string>> = {
  F7: 'membro della Flotta dei 7',
  AMM: 'Ammiraglio',
  IMP: 'Imperatore',
  GDR: 'Re dei Pirati',
};

const TIER_BECOME_PHRASES: Readonly<Record<string, string>> = {
  mozzo: 'un Mozzo',
  bucaniere: 'un Bucaniere',
  supernova: 'una Supernova',
  flotta_dei_7: 'un membro della Flotta dei 7',
  ammiraglio: 'un Ammiraglio',
  imperatore: 'un Imperatore',
  re_dei_pirati: 'il Re dei Pirati',
};

/**
 * Formats the Italian congratulation body copy for an ELO milestone or pirate title unlock popup,
 * adapting articles and prepositions to each pirate rank.
 */
export function formatEloMilestoneMessage(params: {
  title?: PirateTitleDef | null;
  reachedMilestoneElo?: number | null;
  newElo: number;
}): string {
  if (params.title) {
    const rolePhrase = TITLE_UNLOCK_PHRASES[params.title.code] ?? params.title.label;
    return `Congratulazioni! Hai raggiunto quota ${params.title.minElo} ELO per la prima volta, hai sbloccato il titolo di ${rolePhrase}!`;
  }
  const targetElo =
    typeof params.reachedMilestoneElo === 'number' && Number.isFinite(params.reachedMilestoneElo)
      ? Math.round(params.reachedMilestoneElo)
      : Math.round(params.newElo);
  const tier = getEloTier(targetElo);
  if (tier.minElo > 0 && targetElo === tier.minElo) {
    const becomePhrase = TIER_BECOME_PHRASES[tier.id] ?? `un ${tier.label}`;
    return `Congratulazioni! Hai raggiunto quota ${targetElo} ELO per la prima volta, sei diventato ${becomePhrase}!`;
  }
  return `Congratulazioni! Hai raggiunto quota ${targetElo} ELO per la prima volta!`;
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
 * - Crossing a lifetime title threshold (1800 F7, 2200 AMM, 2600 IMP, 3000 GDR) -> `kind: 'title'`
 * - Crossing a base pirate rank threshold (1200 Bucaniere, 1500 Supernova) -> `kind: 'milestone'`
 * - Otherwise crossing a new 100-ELO step (1100, 1300, 1400, 1600, 1700, 1900, ..., 3100, ...) -> `kind: 'milestone'`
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

  const prevTier = getEloTier(prevPeak);
  const nextTier = getEloTier(safeNew);
  if (nextTier.minElo > prevTier.minElo) {
    return {
      kind: 'milestone',
      reachedElo: safeNew,
      milestoneElo: nextTier.minElo,
      title: null,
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

  let tressetteTargetFactor = 1;
  if (
    typeof context.tressetteTargetScore === 'number' &&
    Number.isFinite(context.tressetteTargetScore)
  ) {
    const target = Math.max(31, Math.min(101, Math.round(context.tressetteTargetScore)));
    tressetteTargetFactor =
      target <= 71
        ? 0.72 + ((target - 31) / 40) * 0.28
        : Math.min(1.15, 1 + ((target - 71) / 30) * 0.15);
  }

  let briscolaTargetFactor = 1;
  if (
    typeof context.briscolaTargetScore === 'number' &&
    Number.isFinite(context.briscolaTargetScore)
  ) {
    const target = Math.max(3, Math.min(6, Math.round(context.briscolaTargetScore)));
    briscolaTargetFactor =
      target <= 4
        ? 0.85 + (target - 3) * 0.15
        : Math.min(1.2, 1 + (target - 4) * 0.1);
  }

  const raw = livesFactor * cardsFactor * tressetteTargetFactor * briscolaTargetFactor;
  return round2(Math.max(MIN_LUCK_WEIGHT, Math.min(MAX_LUCK_WEIGHT, raw)));
}

function resolveEstablishedKFactor(elo: number): number {
  if (elo >= ELO_LEGEND_THRESHOLD) {
    return ELO_LEGEND_K_FACTOR;
  }
  if (elo >= ELO_MASTER_THRESHOLD) {
    return ELO_MASTER_K_FACTOR;
  }
  return DEFAULT_ELO_K_FACTOR;
}

/**
 * Resolves a player's base K-factor based on placement progress and rating bracket.
 * - Calibration (games 1..20, i.e. prior gamesPlayed 0..19): starts at K = 64 on game 1
 *   and smoothly tapers linearly down to the normal established K at game 20 (gamesPlayed >= 19).
 * - Standard (< 2200): K = 32.
 * - Master (2200..2599): K = 24.
 * - Legend (2600+): K = 16.
 */
export function resolvePlayerBaseKFactor(elo: number, gamesPlayed?: number): number {
  const establishedK = resolveEstablishedKFactor(elo);
  if (
    typeof gamesPlayed === 'number' &&
    Number.isFinite(gamesPlayed) &&
    gamesPlayed >= 0 &&
    gamesPlayed < ELO_PLACEMENT_GAMES
  ) {
    const progress = Math.min(1, gamesPlayed / Math.max(1, ELO_PLACEMENT_GAMES - 1));
    const startK = Math.max(establishedK, ELO_PLACEMENT_K_FACTOR);
    return round2(startK + (establishedK - startK) * progress);
  }
  return establishedK;
}

/**
 * Resolves the single-match anti-bad-luck loss cap, tapering smoothly from
 * ELO_PLACEMENT_MAX_LOSS (28) on game 1 down to ELO_MAX_SINGLE_MATCH_LOSS (18) by game 20.
 */
export function resolvePlayerMaxSingleMatchLoss(gamesPlayed?: number): number {
  if (
    typeof gamesPlayed === 'number' &&
    Number.isFinite(gamesPlayed) &&
    gamesPlayed >= 0 &&
    gamesPlayed < ELO_PLACEMENT_GAMES
  ) {
    const progress = Math.min(1, gamesPlayed / Math.max(1, ELO_PLACEMENT_GAMES - 1));
    return round2(
      ELO_PLACEMENT_MAX_LOSS + (ELO_MAX_SINGLE_MATCH_LOSS - ELO_PLACEMENT_MAX_LOSS) * progress
    );
  }
  return ELO_MAX_SINGLE_MATCH_LOSS;
}

/**
 * Computes the Bisca-calibrated expected pairwise score in `[varianceFloor, 1 - varianceFloor]`.
 * Strictly symmetric (`E(A, B) + E(B, A) === 1`) and exact `0.5` at equal ratings.
 */
export function computeExpectedPairwiseScore(
  playerElo: number,
  opponentElo: number,
  logisticScale: number = ELO_LOGISTIC_SCALE,
  varianceFloor: number = ELO_VARIANCE_FLOOR
): number {
  const floor = Math.max(0, Math.min(0.45, varianceFloor));
  const logistic = 1 / (1 + Math.pow(10, (opponentElo - playerElo) / logisticScale));
  return floor + (1 - 2 * floor) * logistic;
}

/**
 * Multi-player pairwise ELO update based on final match placement (`rank`, lower is better).
 * - Uses logistic scale 800 + natural card-deal variance floor (12%) calibrated for 4-player Bisca
 *   up to a ~3000 theoretical ceiling.
 * - Ties (`rank_i === rank_j`) count as draws (`0.5`).
 * - Normalized by `(N - 1)` opponents so gain/loss scale stays consistent from 2 to 8 players
 *   and strictly zero-sum among equal-K human tables.
 * - Scales K by luck-adjusted match weight (`luckContext`) and per-player dynamic K-factor.
 * - Bots (`isBot: true`, e.g. Avanzato at 2000) act as rated anchors without receiving updates.
 * - Asymmetric loss shields (favorite softening & exact-bid shield) scale by human opponent share
 *   so solo bot tables cannot inflate ratings upward over time.
 */
export function computePairwiseEloUpdates(
  participants: readonly EloParticipant[],
  options?: {
    kFactor?: number;
    minElo?: number;
    logisticScale?: number;
    varianceFloor?: number;
    luckContext?: MatchLuckContext | null;
  }
): Record<string, EloUpdateResult> {
  const explicitK = options?.kFactor;
  const minElo = options?.minElo ?? MIN_ELO_FLOOR;
  const logisticScale = options?.logisticScale ?? ELO_LOGISTIC_SCALE;
  const varianceFloor = options?.varianceFloor ?? ELO_VARIANCE_FLOOR;
  const luckWeight = computeMatchLuckWeight(options?.luckContext);
  const n = participants.length;
  const results: Record<string, EloUpdateResult> = {};

  for (let i = 0; i < n; i++) {
    const p = participants[i];
    if (p.isBot) continue;

    const oldElo = Number.isFinite(p.elo) ? Math.round(p.elo) : INITIAL_ELO;
    if (n <= 1) {
      results[p.id] = { oldElo, newElo: oldElo, delta: 0 };
      continue;
    }

    let actualSum = 0;
    let expectedSum = 0;
    let humanOpponents = 0;
    let otherPerfSum = 0;
    let otherPerfCount = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const opp = participants[j];
      const oppElo = Number.isFinite(opp.elo) ? opp.elo : INITIAL_ELO;
      if (!opp.isBot) humanOpponents++;
      if (typeof opp.performanceScore === 'number' && Number.isFinite(opp.performanceScore)) {
        otherPerfSum += Math.max(0, Math.min(1, opp.performanceScore));
        otherPerfCount++;
      }
      actualSum += p.rank < opp.rank ? 1 : p.rank > opp.rank ? 0 : 0.5;
      expectedSum += computeExpectedPairwiseScore(oldElo, oppElo, logisticScale, varianceFloor);
    }

    const avgActual = actualSum / (n - 1);
    const avgExpected = expectedSum / (n - 1);
    const humanShare = humanOpponents / (n - 1);
    const isLossOutcome = avgActual < avgExpected;

    // 1. Soften favorite downside on human tables: blend expected score toward neutral placement (0.5)
    //    only when a higher-rated favorite finishes below expectation. Scaled by humanShare so
    //    solo bot tables remain strictly unbiased without upward ELO drift.
    const blendedFavoriteExpected = 0.5 + ELO_FAVORITE_LOSS_BLEND * (avgExpected - 0.5);
    const effectiveExpected =
      isLossOutcome && avgExpected > 0.5 && humanShare > 0
        ? avgExpected + humanShare * (blendedFavoriteExpected - avgExpected)
        : avgExpected;

    const baseK = explicitK ?? resolvePlayerBaseKFactor(oldElo, p.gamesPlayed);
    const effectiveK = baseK * luckWeight;
    let rawDelta = effectiveK * (avgActual - effectiveExpected);
    if (isLossOutcome) {
      rawDelta = Math.min(0, rawDelta);
    }

    const hasPerf =
      humanShare > 0 &&
      typeof p.performanceScore === 'number' &&
      Number.isFinite(p.performanceScore);
    const clampedPerf = hasPerf ? Math.max(0, Math.min(1, p.performanceScore!)) : 0;
    const tablePerfBaseline =
      otherPerfCount > 0 ? otherPerfSum / otherPerfCount : ELO_DEFAULT_PERF_BASELINE;
    const perfDiff = hasPerf ? clampedPerf - tablePerfBaseline : 0;

    if (rawDelta < 0) {
      // 2a. Table-relative Bisca skill shield on human tables: outperforming the table on exact bids
      //     (up to +25pp above table average) reduces ELO loss by up to 25%.
      if (hasPerf && perfDiff > 0) {
        const shieldRatio = Math.min(1, perfDiff / ELO_PERF_DIFF_FULL_RANGE);
        rawDelta *= 1 - shieldRatio * ELO_MAX_SKILL_SHIELD * humanShare;
      }

      // 3. Anti-bad-luck single-match loss cap on human tables only (scaled by luckWeight when > 1
      //    so deep matches stay symmetric, and disabled on pure-bot tables to prevent upward ELO drift).
      if (humanShare > 0) {
        const maxLoss =
          resolvePlayerMaxSingleMatchLoss(p.gamesPlayed) * Math.max(1, luckWeight);
        rawDelta = Math.max(-maxLoss, rawDelta);
      }
    } else if (rawDelta > 0) {
      // 2b. Symmetric table-relative luck brake on human tables (only when opponents reported accuracy
      //     so winners in short/abandoned rooms are never penalized against a synthetic fallback):
      //     winning/gaining ELO despite much lower exact-bid accuracy trims the gain by up to 25%.
      if (hasPerf && otherPerfCount > 0 && perfDiff < 0) {
        const luckRatio = Math.min(1, -perfDiff / ELO_PERF_DIFF_FULL_RANGE);
        rawDelta *= 1 - luckRatio * ELO_MAX_LUCK_BRAKE * humanShare;
      }
      if (avgActual === 1 && rawDelta < 1) {
        // Sole 1st place always earns at least +1 (no upper ELO ceiling).
        rawDelta = 1;
      }
    } else if (avgActual === 1) {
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
  MAESTRO_BOT_ELO_BY_GAME,
  getBotDifficultyElo,
  isRankedBotDifficulty,
};
