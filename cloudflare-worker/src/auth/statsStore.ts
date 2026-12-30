import type { BotDifficulty } from '../../../src/games/bisca/biscaEngine';
import {
  ADVANCED_BOT_ELO,
  computePairwiseEloUpdates,
  evaluateEloMilestoneCelebration,
  INITIAL_ELO,
  MIN_ELO_FLOOR,
  type EloParticipant,
  type MatchLuckContext,
} from '../../../src/games/elo';
import { isGameType, type GameType } from '../../../src/games/gameTypes';
import type { OfflineMatchStatsRequest } from '../../../src/services/accountProtocol';
import type { RealtimePlayerEloDelta } from '../../../src/services/realtimeProtocol';

const VALID_BOT_DIFFICULTIES = new Set<BotDifficulty>([
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
]);
const VALID_BADGE_ID_RE = /^[a-z0-9_]{2,40}$/;

export interface RankedHumanScoreInput {
  accountUserId: string;
  rank: number;
  isWinner: boolean;
  bisca?: {
    roundsPlayed: number;
    exactBids: number;
    livesLost: number;
  };
  tressette?: {
    handsPlayed: number;
    pointsTotal: number;
    cappottiMade: number;
    cappottiSuffered: number;
    isLast: boolean;
  };
  briscola?: {
    auctionsWon: number;
    auctionsSucceeded: number;
    auctionBidSum: number;
    timesPartner: number;
    soloWins: number;
    isLast?: boolean;
  };
  badges?: Record<string, number>;
}

export interface RankedBotOpponentInput {
  id: string;
  rank: number;
  elo?: number;
}

export interface RankedMatchScoringPayload {
  matchKey: string;
  gameType: GameType;
  humans: RankedHumanScoreInput[];
  bots: RankedBotOpponentInput[];
  luckContext?: MatchLuckContext;
  /** Optional scaling factor in (0, 1) applied to negative ELO deltas (e.g. 0.5 for mid-game solo abandon penalty). */
  eloLossScale?: number;
  /** When true, applies ELO & streak reset without incrementing `games_played` (prevents cheesing leaderboard minimum). */
  skipGamesPlayed?: boolean;
}

function clampNonNegInt(raw: unknown, max: number): number {
  const n = Math.floor(Number(raw ?? 0));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, n);
}

function sanitizeBadges(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  let entries = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (entries >= 24) break;
    if (!VALID_BADGE_ID_RE.test(k)) continue;
    const count = clampNonNegInt(v, 50);
    if (count > 0) {
      out[k] = count;
      entries += 1;
    }
  }
  return out;
}

export function validateOfflineStatsRequest(
  raw: Record<string, unknown>
): { ok: true; payload: OfflineMatchStatsRequest } | { ok: false; message: string } {
  if (!isGameType(raw.gameType)) {
    return { ok: false, message: 'Tipo di gioco non valido.' };
  }
  if (
    typeof raw.botDifficulty !== 'string' ||
    !VALID_BOT_DIFFICULTIES.has(raw.botDifficulty as BotDifficulty)
  ) {
    return { ok: false, message: 'Livello bot non valido.' };
  }
  const won = Boolean(raw.won);
  const badges = sanitizeBadges(raw.badges);

  let bisca: OfflineMatchStatsRequest['bisca'];
  if (raw.gameType === 'bisca' && raw.bisca && typeof raw.bisca === 'object') {
    const b = raw.bisca as Record<string, unknown>;
    const roundsPlayed = clampNonNegInt(b.roundsPlayed, 200);
    const exactBids = Math.min(roundsPlayed, clampNonNegInt(b.exactBids, 200));
    const livesLost = clampNonNegInt(b.livesLost, 500);
    bisca = { roundsPlayed, exactBids, livesLost };
  }

  let tressette: OfflineMatchStatsRequest['tressette'];
  if (raw.gameType === 'tressette_perdere' && raw.tressette && typeof raw.tressette === 'object') {
    const t = raw.tressette as Record<string, unknown>;
    tressette = {
      handsPlayed: clampNonNegInt(t.handsPlayed, 200),
      pointsTotal: clampNonNegInt(t.pointsTotal, 5000),
      cappottiMade: clampNonNegInt(t.cappottiMade, 50),
      cappottiSuffered: clampNonNegInt(t.cappottiSuffered, 50),
      isLast: Boolean(t.isLast),
    };
  }

  let briscola: OfflineMatchStatsRequest['briscola'];
  if (raw.gameType === 'briscola_chiamata' && raw.briscola && typeof raw.briscola === 'object') {
    const br = raw.briscola as Record<string, unknown>;
    const auctionsWon = clampNonNegInt(br.auctionsWon, 200);
    briscola = {
      auctionsWon,
      auctionsSucceeded: Math.min(auctionsWon, clampNonNegInt(br.auctionsSucceeded, 200)),
      auctionBidSum: clampNonNegInt(br.auctionBidSum, 30000),
      timesPartner: clampNonNegInt(br.timesPartner, 200),
      soloWins: clampNonNegInt(br.soloWins, 200),
      isLast: Boolean(br.isLast),
    };
  }

  return {
    ok: true,
    payload: {
      gameType: raw.gameType,
      botDifficulty: raw.botDifficulty as BotDifficulty,
      won,
      bisca,
      tressette,
      briscola,
      badges,
    },
  };
}

export interface RecordRankedOnlineMatchResult {
  recorded: boolean;
  eloUpdatesByAccount?: Record<string, RealtimePlayerEloDelta>;
}

/**
 * Records a completed ranked online match into D1 (idempotent by `matchKey`).
 * Computes pairwise ELO against all participating logged humans + initial Avanzato bots (1800).
 */
export async function recordRankedOnlineMatch(
  db: D1Database,
  payload: RankedMatchScoringPayload,
  nowMs: number = Date.now()
): Promise<RecordRankedOnlineMatchResult> {
  if (payload.humans.length === 0) {
    return { recorded: false };
  }

  // Idempotency guard: if this matchKey was already recorded, do nothing
  const existingMatch = await db
    .prepare('SELECT match_key FROM recorded_matches WHERE match_key = ?')
    .bind(payload.matchKey)
    .first<{ match_key: string }>();
  if (existingMatch) {
    return { recorded: false };
  }

  // Verify which participating accounts still exist in `users` so deleting an account
  // mid-match never triggers a FOREIGN KEY rollback that wipes ELO for everyone else.
  const humanIds = Array.from(new Set(payload.humans.map((h) => h.accountUserId)));
  const idPlaceholders = humanIds.map(() => '?').join(', ');
  const aliveUsersRes = await db
    .prepare(`SELECT id FROM users WHERE id IN (${idPlaceholders})`)
    .bind(...humanIds)
    .all<{ id: string }>();
  const aliveUserIds = new Set((aliveUsersRes.results ?? []).map((r) => r.id));
  if (aliveUserIds.size === 0) {
    return { recorded: false };
  }

  // Load current ELO, peak_elo, games_played, & streak for every participating logged human
  const existingByUser = new Map<
    string,
    {
      elo: number;
      peakElo: number;
      gamesPlayed: number;
      currentWinStreak: number;
      bestWinStreak: number;
    }
  >();
  for (const h of payload.humans) {
    if (!aliveUserIds.has(h.accountUserId)) {
      existingByUser.set(h.accountUserId, {
        elo: INITIAL_ELO,
        peakElo: INITIAL_ELO,
        gamesPlayed: 0,
        currentWinStreak: 0,
        bestWinStreak: 0,
      });
      continue;
    }
    const row = await db
      .prepare('SELECT * FROM user_game_stats WHERE user_id = ? AND game_type = ?')
      .bind(h.accountUserId, payload.gameType)
      .first<{
        elo: number;
        peak_elo?: number | null;
        games_played: number;
        current_win_streak: number;
        best_win_streak: number;
      }>();
    const curElo = row?.elo ?? INITIAL_ELO;
    const storedPeak =
      typeof row?.peak_elo === 'number' && Number.isFinite(row.peak_elo) ? row.peak_elo : curElo;
    existingByUser.set(h.accountUserId, {
      elo: curElo,
      peakElo: Math.max(INITIAL_ELO, curElo, storedPeak),
      gamesPlayed: row?.games_played ?? 0,
      currentWinStreak: row?.current_win_streak ?? 0,
      bestWinStreak: row?.best_win_streak ?? 0,
    });
  }

  const eloParticipants: EloParticipant[] = [
    ...payload.humans.map((h) => {
      const prev = existingByUser.get(h.accountUserId);
      const biscaRounds = h.bisca?.roundsPlayed ?? 0;
      const performanceScore =
        biscaRounds >= 3 && h.bisca
          ? Math.max(0, Math.min(1, h.bisca.exactBids / biscaRounds))
          : undefined;
      return {
        id: h.accountUserId,
        elo: prev?.elo ?? INITIAL_ELO,
        gamesPlayed: prev?.gamesPlayed ?? 0,
        rank: h.rank,
        isBot: false,
        ...(performanceScore !== undefined ? { performanceScore } : {}),
      };
    }),
    ...payload.bots.map((b) => ({
      id: b.id,
      elo: b.elo ?? ADVANCED_BOT_ELO,
      rank: b.rank,
      isBot: true,
    })),
  ];

  const eloUpdates = computePairwiseEloUpdates(eloParticipants, {
    luckContext: payload.luckContext,
  });
  const recordedEloUpdates: Record<string, RealtimePlayerEloDelta> = {};

  const buildCommitStatements = (includePeakElo: boolean): D1PreparedStatement[] => {
    const batch: D1PreparedStatement[] = [
      db
        .prepare('INSERT INTO recorded_matches (match_key, game_type, recorded_at) VALUES (?, ?, ?)')
        .bind(payload.matchKey, payload.gameType, nowMs),
    ];

    for (const h of payload.humans) {
      if (!aliveUserIds.has(h.accountUserId)) {
        continue;
      }
      const prev = existingByUser.get(h.accountUserId) ?? {
        elo: INITIAL_ELO,
        peakElo: INITIAL_ELO,
        gamesPlayed: 0,
        currentWinStreak: 0,
        bestWinStreak: 0,
      };
      const update = eloUpdates[h.accountUserId];
      const oldEloRounded = Math.round(update?.oldElo ?? prev.elo);
      const rawNextElo = Math.round(update?.newElo ?? prev.elo);
      const rawDelta = update?.delta ?? rawNextElo - oldEloRounded;
      let nextElo = rawNextElo;
      let finalDelta = rawDelta;
      if (
        typeof payload.eloLossScale === 'number' &&
        Number.isFinite(payload.eloLossScale) &&
        payload.eloLossScale > 0 &&
        payload.eloLossScale < 1
      ) {
        if (rawDelta < 0) {
          const scaledLoss = Math.max(1, Math.round(Math.abs(rawDelta) * payload.eloLossScale));
          nextElo = Math.max(MIN_ELO_FLOOR, oldEloRounded - scaledLoss);
          finalDelta = nextElo - oldEloRounded;
        } else {
          nextElo = oldEloRounded;
          finalDelta = 0;
        }
      }
      const previousPeakElo = Math.round(Math.max(INITIAL_ELO, prev.peakElo, oldEloRounded));
      const newPeakElo = Math.max(previousPeakElo, nextElo);
      const celebration = evaluateEloMilestoneCelebration({
        oldElo: oldEloRounded,
        newElo: nextElo,
        previousPeakElo,
      });

      recordedEloUpdates[h.accountUserId] = {
        oldElo: oldEloRounded,
        newElo: nextElo,
        delta: finalDelta,
        previousPeakElo,
        newPeakElo,
        ...(celebration?.title ? { unlockedTitleCode: celebration.title.code } : {}),
        ...(celebration ? { reachedMilestoneElo: celebration.milestoneElo } : {}),
      };

      const nextStreak = h.isWinner ? prev.currentWinStreak + 1 : 0;
      const nextBestStreak = Math.max(prev.bestWinStreak, nextStreak);
      const gamesPlayedDelta = payload.skipGamesPlayed ? 0 : 1;
      const winDelta = h.isWinner ? 1 : 0;

      const biscaRounds = clampNonNegInt(h.bisca?.roundsPlayed, 500);
      const biscaExact = Math.min(biscaRounds, clampNonNegInt(h.bisca?.exactBids, 500));
      const biscaLives = clampNonNegInt(h.bisca?.livesLost, 1000);

      const tresHands = clampNonNegInt(h.tressette?.handsPlayed, 500);
      const tresPts = clampNonNegInt(h.tressette?.pointsTotal, 10000);
      const tresCapMade = clampNonNegInt(h.tressette?.cappottiMade, 100);
      const tresCapSuf = clampNonNegInt(h.tressette?.cappottiSuffered, 100);
      // Shared per-(user_id, game_type) `tressette_times_last` column stores "Sconfitte" (last or tied last)
      const tresLast = h.tressette?.isLast || h.briscola?.isLast ? 1 : 0;

      const brisAuctWon = clampNonNegInt(h.briscola?.auctionsWon, 500);
      const brisAuctOk = Math.min(brisAuctWon, clampNonNegInt(h.briscola?.auctionsSucceeded, 500));
      const brisBidSum = clampNonNegInt(h.briscola?.auctionBidSum, 60000);
      const brisPartner = clampNonNegInt(h.briscola?.timesPartner, 500);
      const brisSolo = clampNonNegInt(h.briscola?.soloWins, 500);

      if (includePeakElo) {
        batch.push(
          db
            .prepare(
              `INSERT INTO user_game_stats (
                 user_id, game_type, elo, peak_elo, games_played, wins, current_win_streak, best_win_streak,
                 bisca_rounds_played, bisca_exact_bids, bisca_lives_lost,
                 tressette_hands_played, tressette_points_total, tressette_cappotti_made, tressette_cappotti_suffered, tressette_times_last,
                 briscola_auctions_won, briscola_auctions_succeeded, briscola_auction_bid_sum, briscola_times_partner, briscola_solo_wins,
                 updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, game_type) DO UPDATE SET
                 elo = excluded.elo,
                 peak_elo = MAX(COALESCE(peak_elo, elo, 1000), excluded.peak_elo),
                 games_played = games_played + excluded.games_played,
                 wins = wins + excluded.wins,
                 current_win_streak = excluded.current_win_streak,
                 best_win_streak = MAX(best_win_streak, excluded.best_win_streak),
                 bisca_rounds_played = bisca_rounds_played + excluded.bisca_rounds_played,
                 bisca_exact_bids = bisca_exact_bids + excluded.bisca_exact_bids,
                 bisca_lives_lost = bisca_lives_lost + excluded.bisca_lives_lost,
                 tressette_hands_played = tressette_hands_played + excluded.tressette_hands_played,
                 tressette_points_total = tressette_points_total + excluded.tressette_points_total,
                 tressette_cappotti_made = tressette_cappotti_made + excluded.tressette_cappotti_made,
                 tressette_cappotti_suffered = tressette_cappotti_suffered + excluded.tressette_cappotti_suffered,
                 tressette_times_last = tressette_times_last + excluded.tressette_times_last,
                 briscola_auctions_won = briscola_auctions_won + excluded.briscola_auctions_won,
                 briscola_auctions_succeeded = briscola_auctions_succeeded + excluded.briscola_auctions_succeeded,
                 briscola_auction_bid_sum = briscola_auction_bid_sum + excluded.briscola_auction_bid_sum,
                 briscola_times_partner = briscola_times_partner + excluded.briscola_times_partner,
                 briscola_solo_wins = briscola_solo_wins + excluded.briscola_solo_wins,
                 updated_at = excluded.updated_at`
            )
            .bind(
              h.accountUserId,
              payload.gameType,
              nextElo,
              newPeakElo,
              gamesPlayedDelta,
              winDelta,
              nextStreak,
              nextBestStreak,
              biscaRounds,
              biscaExact,
              biscaLives,
              tresHands,
              tresPts,
              tresCapMade,
              tresCapSuf,
              tresLast,
              brisAuctWon,
              brisAuctOk,
              brisBidSum,
              brisPartner,
              brisSolo,
              nowMs
            )
        );
      } else {
        batch.push(
          db
            .prepare(
              `INSERT INTO user_game_stats (
                 user_id, game_type, elo, games_played, wins, current_win_streak, best_win_streak,
                 bisca_rounds_played, bisca_exact_bids, bisca_lives_lost,
                 tressette_hands_played, tressette_points_total, tressette_cappotti_made, tressette_cappotti_suffered, tressette_times_last,
                 briscola_auctions_won, briscola_auctions_succeeded, briscola_auction_bid_sum, briscola_times_partner, briscola_solo_wins,
                 updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, game_type) DO UPDATE SET
                 elo = excluded.elo,
                 games_played = games_played + excluded.games_played,
                 wins = wins + excluded.wins,
                 current_win_streak = excluded.current_win_streak,
                 best_win_streak = MAX(best_win_streak, excluded.best_win_streak),
                 bisca_rounds_played = bisca_rounds_played + excluded.bisca_rounds_played,
                 bisca_exact_bids = bisca_exact_bids + excluded.bisca_exact_bids,
                 bisca_lives_lost = bisca_lives_lost + excluded.bisca_lives_lost,
                 tressette_hands_played = tressette_hands_played + excluded.tressette_hands_played,
                 tressette_points_total = tressette_points_total + excluded.tressette_points_total,
                 tressette_cappotti_made = tressette_cappotti_made + excluded.tressette_cappotti_made,
                 tressette_cappotti_suffered = tressette_cappotti_suffered + excluded.tressette_cappotti_suffered,
                 tressette_times_last = tressette_times_last + excluded.tressette_times_last,
                 briscola_auctions_won = briscola_auctions_won + excluded.briscola_auctions_won,
                 briscola_auctions_succeeded = briscola_auctions_succeeded + excluded.briscola_auctions_succeeded,
                 briscola_auction_bid_sum = briscola_auction_bid_sum + excluded.briscola_auction_bid_sum,
                 briscola_times_partner = briscola_times_partner + excluded.briscola_times_partner,
                 briscola_solo_wins = briscola_solo_wins + excluded.briscola_solo_wins,
                 updated_at = excluded.updated_at`
            )
            .bind(
              h.accountUserId,
              payload.gameType,
              nextElo,
              gamesPlayedDelta,
              winDelta,
              nextStreak,
              nextBestStreak,
              biscaRounds,
              biscaExact,
              biscaLives,
              tresHands,
              tresPts,
              tresCapMade,
              tresCapSuf,
              tresLast,
              brisAuctWon,
              brisAuctOk,
              brisBidSum,
              brisPartner,
              brisSolo,
              nowMs
            )
        );
      }

      const badges = sanitizeBadges(h.badges);
      for (const [badgeId, qty] of Object.entries(badges)) {
        batch.push(
          db
            .prepare(
              `INSERT INTO user_badges (user_id, game_type, mode, badge_id, count)
               VALUES (?, ?, 'online', ?, ?)
               ON CONFLICT(user_id, game_type, mode, badge_id) DO UPDATE SET
                 count = count + excluded.count`
            )
            .bind(h.accountUserId, payload.gameType, badgeId, qty)
        );
      }
    }

    return batch;
  };

  try {
    await db.batch(buildCommitStatements(true));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('peak_elo')) {
      await db.batch(buildCommitStatements(false));
    } else {
      throw err;
    }
  }

  // Best-effort ELO history recording for collapsible profile chart (migration 0004)
  const historyStmts: D1PreparedStatement[] = [];
  for (const h of payload.humans) {
    if (!aliveUserIds.has(h.accountUserId)) continue;
    const rec = recordedEloUpdates[h.accountUserId];
    if (!rec) continue;
    historyStmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO user_elo_history (id, user_id, game_type, elo, delta, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          `${payload.matchKey}:${h.accountUserId}`,
          h.accountUserId,
          payload.gameType,
          rec.newElo,
          rec.delta,
          nowMs
        )
    );
  }
  if (historyStmts.length > 0) {
    try {
      await db.batch(historyStmts);
    } catch {
      // Ignore if migration 0004 has not been applied yet
    }
  }

  return { recorded: true, eloUpdatesByAccount: recordedEloUpdates };
}

/**
 * Records a completed offline match vs bots for an authenticated user (never enters ELO/leaderboard).
 */
export async function recordOfflineMatchStats(
  db: D1Database,
  userId: string,
  payload: OfflineMatchStatsRequest,
  nowMs: number = Date.now()
): Promise<void> {
  const prev = await db
    .prepare(
      'SELECT current_win_streak, best_win_streak FROM user_offline_stats WHERE user_id = ? AND game_type = ? AND bot_difficulty = ?'
    )
    .bind(userId, payload.gameType, payload.botDifficulty)
    .first<{ current_win_streak: number; best_win_streak: number }>();

  const nextStreak = payload.won ? (prev?.current_win_streak ?? 0) + 1 : 0;
  const nextBest = Math.max(prev?.best_win_streak ?? 0, nextStreak);
  const winDelta = payload.won ? 1 : 0;

  const biscaRounds = clampNonNegInt(payload.bisca?.roundsPlayed, 200);
  const biscaExact = Math.min(biscaRounds, clampNonNegInt(payload.bisca?.exactBids, 200));
  const biscaLives = clampNonNegInt(payload.bisca?.livesLost, 500);

  const tresHands = clampNonNegInt(payload.tressette?.handsPlayed, 200);
  const tresPts = clampNonNegInt(payload.tressette?.pointsTotal, 5000);
  const tresCapMade = clampNonNegInt(payload.tressette?.cappottiMade, 50);
  const tresCapSuf = clampNonNegInt(payload.tressette?.cappottiSuffered, 50);
  // Shared per-(user_id, game_type, bot_difficulty) `tressette_times_last` column stores "Sconfitte" (last or tied last)
  const tresLast = payload.tressette?.isLast || payload.briscola?.isLast ? 1 : 0;

  const brisAuctWon = clampNonNegInt(payload.briscola?.auctionsWon, 200);
  const brisAuctOk = Math.min(brisAuctWon, clampNonNegInt(payload.briscola?.auctionsSucceeded, 200));
  const brisBidSum = clampNonNegInt(payload.briscola?.auctionBidSum, 30000);
  const brisPartner = clampNonNegInt(payload.briscola?.timesPartner, 200);
  const brisSolo = clampNonNegInt(payload.briscola?.soloWins, 200);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO user_offline_stats (
           user_id, game_type, bot_difficulty, games_played, wins, current_win_streak, best_win_streak,
           bisca_rounds_played, bisca_exact_bids, bisca_lives_lost,
           tressette_hands_played, tressette_points_total, tressette_cappotti_made, tressette_cappotti_suffered, tressette_times_last,
           briscola_auctions_won, briscola_auctions_succeeded, briscola_auction_bid_sum, briscola_times_partner, briscola_solo_wins,
           updated_at
         ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, game_type, bot_difficulty) DO UPDATE SET
           games_played = games_played + 1,
           wins = wins + excluded.wins,
           current_win_streak = excluded.current_win_streak,
           best_win_streak = MAX(best_win_streak, excluded.best_win_streak),
           bisca_rounds_played = bisca_rounds_played + excluded.bisca_rounds_played,
           bisca_exact_bids = bisca_exact_bids + excluded.bisca_exact_bids,
           bisca_lives_lost = bisca_lives_lost + excluded.bisca_lives_lost,
           tressette_hands_played = tressette_hands_played + excluded.tressette_hands_played,
           tressette_points_total = tressette_points_total + excluded.tressette_points_total,
           tressette_cappotti_made = tressette_cappotti_made + excluded.tressette_cappotti_made,
           tressette_cappotti_suffered = tressette_cappotti_suffered + excluded.tressette_cappotti_suffered,
           tressette_times_last = tressette_times_last + excluded.tressette_times_last,
           briscola_auctions_won = briscola_auctions_won + excluded.briscola_auctions_won,
           briscola_auctions_succeeded = briscola_auctions_succeeded + excluded.briscola_auctions_succeeded,
           briscola_auction_bid_sum = briscola_auction_bid_sum + excluded.briscola_auction_bid_sum,
           briscola_times_partner = briscola_times_partner + excluded.briscola_times_partner,
           briscola_solo_wins = briscola_solo_wins + excluded.briscola_solo_wins,
           updated_at = excluded.updated_at`
      )
      .bind(
        userId,
        payload.gameType,
        payload.botDifficulty,
        winDelta,
        nextStreak,
        nextBest,
        biscaRounds,
        biscaExact,
        biscaLives,
        tresHands,
        tresPts,
        tresCapMade,
        tresCapSuf,
        tresLast,
        brisAuctWon,
        brisAuctOk,
        brisBidSum,
        brisPartner,
        brisSolo,
        nowMs
      ),
  ];

  const badges = sanitizeBadges(payload.badges);
  for (const [badgeId, qty] of Object.entries(badges)) {
    statements.push(
      db
        .prepare(
          `INSERT INTO user_badges (user_id, game_type, mode, badge_id, count)
           VALUES (?, ?, 'offline', ?, ?)
           ON CONFLICT(user_id, game_type, mode, badge_id) DO UPDATE SET
             count = count + excluded.count`
        )
        .bind(userId, payload.gameType, badgeId, qty)
    );
  }

  await db.batch(statements);
}

export interface UnrankedOnlineOfflineEntry {
  accountUserId: string;
  request: OfflineMatchStatsRequest;
}

export interface UnrankedOnlineOfflinePayload {
  matchKey: string;
  gameType: GameType;
  entries: UnrankedOnlineOfflineEntry[];
}

/**
 * Records an unranked online match that included bots (e.g. non-Avanzato bots or solo human
 * vs fewer than RANKED_SOLO_MIN_BOTS Avanzato bots) strictly into offline stats & offline badges,
 * guarded by `recorded_matches` for idempotency and never touching ELO or online stats.
 */
export async function recordUnrankedOnlineBotMatchAsOffline(
  db: D1Database,
  payload: UnrankedOnlineOfflinePayload,
  nowMs: number = Date.now()
): Promise<{ recorded: boolean }> {
  if (!payload.matchKey || payload.entries.length === 0) {
    return { recorded: false };
  }

  const already = await db
    .prepare('SELECT match_key FROM recorded_matches WHERE match_key = ?')
    .bind(payload.matchKey)
    .first<{ match_key: string }>();
  if (already) {
    return { recorded: false };
  }

  const humanIds = Array.from(new Set(payload.entries.map((e) => e.accountUserId)));
  const idPlaceholders = humanIds.map(() => '?').join(', ');
  const aliveUsersRes = await db
    .prepare(`SELECT id FROM users WHERE id IN (${idPlaceholders})`)
    .bind(...humanIds)
    .all<{ id: string }>();
  const aliveUserIds = new Set((aliveUsersRes.results ?? []).map((r) => r.id));
  if (aliveUserIds.size === 0) {
    return { recorded: false };
  }

  const statements: D1PreparedStatement[] = [
    db
      .prepare('INSERT INTO recorded_matches (match_key, game_type, recorded_at) VALUES (?, ?, ?)')
      .bind(payload.matchKey, payload.gameType, nowMs),
  ];

  for (const entry of payload.entries) {
    if (!aliveUserIds.has(entry.accountUserId)) {
      continue;
    }
    const req = entry.request;
    const prev = await db
      .prepare(
        'SELECT current_win_streak, best_win_streak FROM user_offline_stats WHERE user_id = ? AND game_type = ? AND bot_difficulty = ?'
      )
      .bind(entry.accountUserId, req.gameType, req.botDifficulty)
      .first<{ current_win_streak: number; best_win_streak: number }>();

    const nextStreak = req.won ? (prev?.current_win_streak ?? 0) + 1 : 0;
    const nextBest = Math.max(prev?.best_win_streak ?? 0, nextStreak);
    const winDelta = req.won ? 1 : 0;

    const biscaRounds = clampNonNegInt(req.bisca?.roundsPlayed, 200);
    const biscaExact = Math.min(biscaRounds, clampNonNegInt(req.bisca?.exactBids, 200));
    const biscaLives = clampNonNegInt(req.bisca?.livesLost, 500);

    const tresHands = clampNonNegInt(req.tressette?.handsPlayed, 200);
    const tresPts = clampNonNegInt(req.tressette?.pointsTotal, 5000);
    const tresCapMade = clampNonNegInt(req.tressette?.cappottiMade, 50);
    const tresCapSuf = clampNonNegInt(req.tressette?.cappottiSuffered, 50);
    // Shared per-(user_id, game_type, bot_difficulty) `tressette_times_last` column stores "Sconfitte" (last or tied last)
    const tresLast = req.tressette?.isLast || req.briscola?.isLast ? 1 : 0;

    const brisAuctWon = clampNonNegInt(req.briscola?.auctionsWon, 200);
    const brisAuctOk = Math.min(brisAuctWon, clampNonNegInt(req.briscola?.auctionsSucceeded, 200));
    const brisBidSum = clampNonNegInt(req.briscola?.auctionBidSum, 30000);
    const brisPartner = clampNonNegInt(req.briscola?.timesPartner, 200);
    const brisSolo = clampNonNegInt(req.briscola?.soloWins, 200);

    statements.push(
      db
        .prepare(
          `INSERT INTO user_offline_stats (
             user_id, game_type, bot_difficulty, games_played, wins, current_win_streak, best_win_streak,
             bisca_rounds_played, bisca_exact_bids, bisca_lives_lost,
             tressette_hands_played, tressette_points_total, tressette_cappotti_made, tressette_cappotti_suffered, tressette_times_last,
             briscola_auctions_won, briscola_auctions_succeeded, briscola_auction_bid_sum, briscola_times_partner, briscola_solo_wins,
             updated_at
           ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, game_type, bot_difficulty) DO UPDATE SET
             games_played = games_played + 1,
             wins = wins + excluded.wins,
             current_win_streak = excluded.current_win_streak,
             best_win_streak = MAX(best_win_streak, excluded.best_win_streak),
             bisca_rounds_played = bisca_rounds_played + excluded.bisca_rounds_played,
             bisca_exact_bids = bisca_exact_bids + excluded.bisca_exact_bids,
             bisca_lives_lost = bisca_lives_lost + excluded.bisca_lives_lost,
             tressette_hands_played = tressette_hands_played + excluded.tressette_hands_played,
             tressette_points_total = tressette_points_total + excluded.tressette_points_total,
             tressette_cappotti_made = tressette_cappotti_made + excluded.tressette_cappotti_made,
             tressette_cappotti_suffered = tressette_cappotti_suffered + excluded.tressette_cappotti_suffered,
             tressette_times_last = tressette_times_last + excluded.tressette_times_last,
             briscola_auctions_won = briscola_auctions_won + excluded.briscola_auctions_won,
             briscola_auctions_succeeded = briscola_auctions_succeeded + excluded.briscola_auctions_succeeded,
             briscola_auction_bid_sum = briscola_auction_bid_sum + excluded.briscola_auction_bid_sum,
             briscola_times_partner = briscola_times_partner + excluded.briscola_times_partner,
             briscola_solo_wins = briscola_solo_wins + excluded.briscola_solo_wins,
             updated_at = excluded.updated_at`
        )
        .bind(
          entry.accountUserId,
          req.gameType,
          req.botDifficulty,
          winDelta,
          nextStreak,
          nextBest,
          biscaRounds,
          biscaExact,
          biscaLives,
          tresHands,
          tresPts,
          tresCapMade,
          tresCapSuf,
          tresLast,
          brisAuctWon,
          brisAuctOk,
          brisBidSum,
          brisPartner,
          brisSolo,
          nowMs
        )
    );

    const badges = sanitizeBadges(req.badges);
    for (const [badgeId, qty] of Object.entries(badges)) {
      statements.push(
        db
          .prepare(
            `INSERT INTO user_badges (user_id, game_type, mode, badge_id, count)
             VALUES (?, ?, 'offline', ?, ?)
             ON CONFLICT(user_id, game_type, mode, badge_id) DO UPDATE SET
               count = count + excluded.count`
          )
          .bind(entry.accountUserId, req.gameType, badgeId, qty)
      );
    }
  }

  await db.batch(statements);
  return { recorded: true };
}
