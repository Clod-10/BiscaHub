import {
  computeMatchStandings,
  type BiscaMatchState,
} from './bisca/biscaEngine';
import {
  ADVANCED_BOT_ELO,
  INITIAL_ELO,
} from '../services/accountProtocol';

export interface EloParticipant {
  id: string;
  elo: number;
  rank: number;
  isBot: boolean;
}

export interface EloUpdateResult {
  oldElo: number;
  newElo: number;
  delta: number;
}

export const DEFAULT_ELO_K_FACTOR = 32;
export const MIN_ELO_FLOOR = 100;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Multi-player pairwise ELO update based on final match placement (`rank`, lower is better).
 * - Ties (`rank_i === rank_j`) count as draws (`0.5`).
 * - Normalized by `(N - 1)` opponents so gain/loss scale stays consistent from 2 to 8 players
 *   and strictly zero-sum when all rated participants are humans.
 * - Bots (`isBot: true`, e.g. Avanzato at 1200) act as rated opponents without receiving updates.
 */
export function computePairwiseEloUpdates(
  participants: readonly EloParticipant[],
  options?: { kFactor?: number; minElo?: number }
): Record<string, EloUpdateResult> {
  const kFactor = options?.kFactor ?? DEFAULT_ELO_K_FACTOR;
  const minElo = options?.minElo ?? MIN_ELO_FLOOR;
  const n = participants.length;
  const results: Record<string, EloUpdateResult> = {};

  for (let i = 0; i < n; i++) {
    const p = participants[i];
    if (p.isBot) continue;

    if (n <= 1) {
      results[p.id] = { oldElo: p.elo, newElo: p.elo, delta: 0 };
      continue;
    }

    let deltaSum = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const opp = participants[j];
      const actual = p.rank < opp.rank ? 1 : p.rank > opp.rank ? 0 : 0.5;
      const expected = 1 / (1 + Math.pow(10, (opp.elo - p.elo) / 400));
      deltaSum += actual - expected;
    }

    const rawDelta = (kFactor / (n - 1)) * deltaSum;
    const unclamped = p.elo + rawDelta;
    const newElo = round2(Math.max(minElo, unclamped));
    const delta = round2(newElo - p.elo);
    results[p.id] = {
      oldElo: p.elo,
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

export { ADVANCED_BOT_ELO, INITIAL_ELO };
