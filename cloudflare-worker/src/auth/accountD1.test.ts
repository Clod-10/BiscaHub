import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteUserAccount,
  getLeaderboard,
  getPlayerProfile,
  setUserNickname,
  upsertUserByGoogleSub,
} from './accountStore';
import { recordRankedOnlineMatch } from './statsStore';
import { handleAccountHttpRequest, resetAccountHttpRateLimitsForTest } from './authRouter';
import type { WorkerEnv } from '../BiscaRoomDO';

interface MockUserRow {
  id: string;
  google_sub: string;
  nickname: string | null;
  nickname_key: string | null;
  nickname_changed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface MockStatsRow {
  user_id: string;
  game_type: string;
  elo: number;
  games_played: number;
  wins: number;
  current_win_streak: number;
  best_win_streak: number;
  bisca_rounds_played: number;
  bisca_exact_bids: number;
  bisca_lives_lost: number;
  tressette_hands_played: number;
  tressette_points_total: number;
  tressette_cappotti_made: number;
  tressette_cappotti_suffered: number;
  tressette_times_last: number;
  briscola_auctions_won: number;
  briscola_auctions_succeeded: number;
  briscola_auction_bid_sum: number;
  briscola_times_partner: number;
  briscola_solo_wins: number;
  updated_at: number;
}

interface MockBadgeRow {
  user_id: string;
  game_type: string;
  mode: string;
  badge_id: string;
  count: number;
}

/**
 * Lightweight in-memory D1Database mock enforcing FOREIGN KEY (user_id) -> users(id)
 * and matching SQLite ROUND/tie-breaker behavior for Phase 2 regression tests.
 */
function createMockD1() {
  const users = new Map<string, MockUserRow>();
  const stats = new Map<string, MockStatsRow>();
  const badges = new Map<string, MockBadgeRow>();
  const recordedMatches = new Set<string>();

  function runSingle(sql: string, args: unknown[]): { results: unknown[] } {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q.startsWith('SELECT * FROM users WHERE google_sub = ?')) {
      const sub = String(args[0]);
      const found = Array.from(users.values()).find((u) => u.google_sub === sub);
      return { results: found ? [{ ...found }] : [] };
    }
    if (q.startsWith('SELECT * FROM users WHERE id = ?')) {
      const found = users.get(String(args[0]));
      return { results: found ? [{ ...found }] : [] };
    }
    if (q.startsWith('SELECT id FROM users WHERE nickname_key = ? AND id != ?')) {
      const key = String(args[0]);
      const excl = String(args[1]);
      const found = Array.from(users.values()).find((u) => u.nickname_key === key && u.id !== excl);
      return { results: found ? [{ id: found.id }] : [] };
    }
    if (q.startsWith('SELECT id FROM users WHERE id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(users.values())
        .filter((u) => wanted.has(u.id))
        .map((u) => ({ id: u.id }));
      return { results: matched };
    }
    if (q.startsWith('INSERT INTO users (')) {
      const row: MockUserRow = {
        id: String(args[0]),
        google_sub: String(args[1]),
        nickname: null,
        nickname_key: null,
        nickname_changed_at: null,
        created_at: Number(args[2]),
        updated_at: Number(args[3]),
      };
      users.set(row.id, row);
      return { results: [] };
    }
    if (q.startsWith('UPDATE users SET nickname = ?, nickname_key = ?, nickname_changed_at = ?, updated_at = ? WHERE id = ?')) {
      const id = String(args[4]);
      const existing = users.get(id);
      if (existing) {
        existing.nickname = args[0] === null ? null : String(args[0]);
        existing.nickname_key = args[1] === null ? null : String(args[1]);
        existing.nickname_changed_at = args[2] === null ? null : Number(args[2]);
        existing.updated_at = Number(args[3]);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM users WHERE id = ?')) {
      users.delete(String(args[0]));
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM auth_sessions WHERE user_id = ?') || q.startsWith('DELETE FROM auth_exchange_codes WHERE user_id = ?')) {
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_game_stats WHERE user_id = ?')) {
      const uid = String(args[0]);
      for (const k of Array.from(stats.keys())) {
        if (k.startsWith(`${uid}:`)) stats.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_offline_stats WHERE user_id = ?')) {
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_badges WHERE user_id = ?')) {
      const uid = String(args[0]);
      for (const k of Array.from(badges.keys())) {
        if (k.startsWith(`${uid}:`)) badges.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT rule_id FROM profile_special_rules')) {
      return { results: [] };
    }
    if (q.startsWith('SELECT match_key FROM recorded_matches WHERE match_key = ?')) {
      const mk = String(args[0]);
      return { results: recordedMatches.has(mk) ? [{ match_key: mk }] : [] };
    }
    if (q.startsWith('INSERT INTO recorded_matches')) {
      recordedMatches.add(String(args[0]));
      return { results: [] };
    }
    if (q.startsWith('SELECT elo, current_win_streak, best_win_streak FROM user_game_stats')) {
      const row = stats.get(`${String(args[0])}:${String(args[1])}`);
      return {
        results: row
          ? [
              {
                elo: row.elo,
                current_win_streak: row.current_win_streak,
                best_win_streak: row.best_win_streak,
              },
            ]
          : [],
      };
    }
    if (q.startsWith('INSERT INTO user_game_stats')) {
      const userId = String(args[0]);
      if (!users.has(userId)) {
        throw new Error(`FOREIGN KEY constraint failed: users(${userId})`);
      }
      const gameType = String(args[1]);
      const key = `${userId}:${gameType}`;
      const prev = stats.get(key);
      if (!prev) {
        stats.set(key, {
          user_id: userId,
          game_type: gameType,
          elo: Number(args[2]),
          games_played: 1,
          wins: Number(args[3]),
          current_win_streak: Number(args[4]),
          best_win_streak: Number(args[5]),
          bisca_rounds_played: Number(args[6]),
          bisca_exact_bids: Number(args[7]),
          bisca_lives_lost: Number(args[8]),
          tressette_hands_played: Number(args[9]),
          tressette_points_total: Number(args[10]),
          tressette_cappotti_made: Number(args[11]),
          tressette_cappotti_suffered: Number(args[12]),
          tressette_times_last: Number(args[13]),
          briscola_auctions_won: Number(args[14]),
          briscola_auctions_succeeded: Number(args[15]),
          briscola_auction_bid_sum: Number(args[16]),
          briscola_times_partner: Number(args[17]),
          briscola_solo_wins: Number(args[18]),
          updated_at: Number(args[19]),
        });
      } else {
        prev.elo = Number(args[2]);
        prev.games_played += 1;
        prev.wins += Number(args[3]);
        prev.current_win_streak = Number(args[4]);
        prev.best_win_streak = Math.max(prev.best_win_streak, Number(args[5]));
        prev.bisca_rounds_played += Number(args[6]);
        prev.bisca_exact_bids += Number(args[7]);
        prev.bisca_lives_lost += Number(args[8]);
        prev.updated_at = Number(args[19]);
      }
      return { results: [] };
    }
    if (q.startsWith('INSERT INTO user_badges')) {
      const userId = String(args[0]);
      if (!users.has(userId)) {
        throw new Error(`FOREIGN KEY constraint failed: users(${userId})`);
      }
      const gameType = String(args[1]);
      const badgeId = String(args[2]);
      const qty = Number(args[3]);
      const key = `${userId}:${gameType}:online:${badgeId}`;
      const prev = badges.get(key);
      if (prev) prev.count += qty;
      else badges.set(key, { user_id: userId, game_type: gameType, mode: 'online', badge_id: badgeId, count: qty });
      return { results: [] };
    }
    if (q.startsWith('SELECT * FROM user_game_stats WHERE user_id = ?')) {
      const uid = String(args[0]);
      return { results: Array.from(stats.values()).filter((s) => s.user_id === uid) };
    }
    if (q.startsWith('SELECT * FROM user_offline_stats WHERE user_id = ?')) {
      return { results: [] };
    }
    if (q.startsWith('SELECT * FROM user_badges WHERE user_id = ?')) {
      const uid = String(args[0]);
      return { results: Array.from(badges.values()).filter((b) => b.user_id === uid) };
    }
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM user_game_stats s JOIN users u')) {
      const gameType = String(args[0]);
      const minGames = Number(args[1]);
      const targetElo = Number(args[2]);
      const targetWins = Number(args[4]);
      const targetNickKey = String(args[7]);
      let cnt = 0;
      for (const s of stats.values()) {
        if (s.game_type !== gameType || s.games_played < minGames) continue;
        const u = users.get(s.user_id);
        if (!u || !u.nickname) continue;
        const sRound = Math.round(s.elo);
        const uKey = (u.nickname_key ?? u.nickname).toLowerCase();
        if (
          sRound > targetElo ||
          (sRound === targetElo && s.wins > targetWins) ||
          (sRound === targetElo && s.wins === targetWins && uKey < targetNickKey)
        ) {
          cnt += 1;
        }
      }
      return { results: [{ cnt }] };
    }
    if (q.startsWith('SELECT s.*, u.nickname AS user_nickname FROM user_game_stats s JOIN users u')) {
      const gameType = String(args[0]);
      const minGames = Number(args[1]);
      const out = [];
      for (const s of stats.values()) {
        if (s.game_type !== gameType || s.games_played < minGames) continue;
        const u = users.get(s.user_id);
        if (!u || !u.nickname) continue;
        out.push({ ...s, user_nickname: u.nickname });
      }
      return { results: out };
    }
    if (q.startsWith('SELECT b.user_id, b.badge_id, b.count FROM user_badges b')) {
      const gameType = String(args[0]);
      const minGames = Number(args[1]);
      const out = [];
      for (const b of badges.values()) {
        if (b.game_type !== gameType || b.mode !== 'online') continue;
        const s = stats.get(`${b.user_id}:${gameType}`);
        if (!s || s.games_played < minGames) continue;
        out.push({ user_id: b.user_id, badge_id: b.badge_id, count: b.count });
      }
      return { results: out };
    }
    if (q.includes('FROM auth_exchange_codes')) {
      return { results: [] };
    }

    throw new Error(`Unhandled mock D1 query: ${q}`);
  }

  const db = {
    prepare(sql: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          boundArgs = args;
          return stmt;
        },
        async first<T>() {
          const { results } = runSingle(sql, boundArgs);
          return (results[0] as T | undefined) ?? null;
        },
        async all<T>() {
          const { results } = runSingle(sql, boundArgs);
          return { results: results as T[] };
        },
        async run() {
          runSingle(sql, boundArgs);
          return { success: true };
        },
        _exec() {
          return runSingle(sql, boundArgs);
        },
      };
      return stmt;
    },
    async batch(stmts: { _exec: () => unknown }[]) {
      return stmts.map((s) => s._exec());
    },
  };

  return { db: db as unknown as D1Database, users, stats, badges };
}

describe('D1 account, stats, ranking parity, and HTTP rate-limit regressions', () => {
  it('still records ELO for remaining players when another participant deleted their account mid-match', async () => {
    const { db, stats } = createMockD1();
    const now = 1_750_000_000_000;
    const alice = await upsertUserByGoogleSub(db, 'sub_alice', now);
    const bob = await upsertUserByGoogleSub(db, 'sub_bob', now);
    await setUserNickname(db, alice.id, 'Alice', now);
    await setUserNickname(db, bob.id, 'Bob', now);

    // Bob deletes his account mid-match!
    await deleteUserAccount(db, bob.id);

    const res = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'ROOM99:1:1750000000000',
        gameType: 'bisca',
        humans: [
          {
            accountUserId: alice.id,
            rank: 1,
            isWinner: true,
            bisca: { roundsPlayed: 4, exactBids: 3, livesLost: 1 },
            badges: { re_dei_pirati: 1 },
          },
          {
            accountUserId: bob.id,
            rank: 2,
            isWinner: false,
            bisca: { roundsPlayed: 4, exactBids: 1, livesLost: 3 },
          },
        ],
        bots: [],
      },
      now + 10_000
    );

    assert.equal(res.recorded, true);
    const aliceStats = stats.get(`${alice.id}:bisca`);
    assert.ok(aliceStats);
    assert.equal(aliceStats.games_played, 1);
    assert.equal(aliceStats.wins, 1);
    assert.ok(aliceStats.elo > 1000, 'Alice must gain ELO cleanly without FK rollback');
    assert.equal(stats.get(`${bob.id}:bisca`), undefined);
  });

  it('produces identical rank between Profile and Global Leaderboard on rounded ELO ties', async () => {
    const { db, stats } = createMockD1();
    const now = 1_750_000_000_000;
    const userA = await upsertUserByGoogleSub(db, 'sub_a', now);
    const userB = await upsertUserByGoogleSub(db, 'sub_b', now);
    await setUserNickname(db, userA.id, 'Alpha', now);
    await setUserNickname(db, userB.id, 'Beta', now);

    // Raw ELO 1004.9 (5 wins) vs 1004.6 (20 wins): both round to 1005 -> Beta must be #1 in BOTH views!
    stats.set(`${userA.id}:bisca`, {
      user_id: userA.id,
      game_type: 'bisca',
      elo: 1004.9,
      games_played: 15,
      wins: 5,
      current_win_streak: 0,
      best_win_streak: 2,
      bisca_rounds_played: 40,
      bisca_exact_bids: 20,
      bisca_lives_lost: 30,
      tressette_hands_played: 0,
      tressette_points_total: 0,
      tressette_cappotti_made: 0,
      tressette_cappotti_suffered: 0,
      tressette_times_last: 0,
      briscola_auctions_won: 0,
      briscola_auctions_succeeded: 0,
      briscola_auction_bid_sum: 0,
      briscola_times_partner: 0,
      briscola_solo_wins: 0,
      updated_at: now,
    });
    stats.set(`${userB.id}:bisca`, {
      user_id: userB.id,
      game_type: 'bisca',
      elo: 1004.6,
      games_played: 25,
      wins: 20,
      current_win_streak: 4,
      best_win_streak: 6,
      bisca_rounds_played: 60,
      bisca_exact_bids: 45,
      bisca_lives_lost: 20,
      tressette_hands_played: 0,
      tressette_points_total: 0,
      tressette_cappotti_made: 0,
      tressette_cappotti_suffered: 0,
      tressette_times_last: 0,
      briscola_auctions_won: 0,
      briscola_auctions_succeeded: 0,
      briscola_auction_bid_sum: 0,
      briscola_times_partner: 0,
      briscola_solo_wins: 0,
      updated_at: now,
    });

    const board = await getLeaderboard(db, { gameType: 'bisca' });
    const profA = await getPlayerProfile(db, userA.id, userA.id);
    const profB = await getPlayerProfile(db, userB.id, userB.id);

    assert.equal(board.entries[0].userId, userB.id);
    assert.equal(board.entries[0].rank, 1);
    assert.equal(board.entries[1].userId, userA.id);
    assert.equal(board.entries[1].rank, 2);

    assert.equal(profB?.games.bisca.online.rank, 1);
    assert.equal(profA?.games.bisca.online.rank, 2);
  });

  it('allows 1 free rename after onboarding and then enforces a 7-day cooldown', async () => {
    const { db } = createMockD1();
    const t0 = 1_750_000_000_000;
    const u = await upsertUserByGoogleSub(db, 'sub_nick_test', t0);

    // 1. Initial onboarding choice -> nickname_changed_at stays null (1 free rename left)
    const first = await setUserNickname(db, u.id, 'CorsaroUno', t0);
    assert.equal(first.ok, true);
    if (first.ok) {
      assert.equal(first.user.nextNicknameChangeAt, null);
    }

    // 2. First rename right away succeeds and starts 7-day cooldown
    const freeRename = await setUserNickname(db, u.id, 'CorsaroDue', t0 + 1_000);
    assert.equal(freeRename.ok, true);
    if (freeRename.ok) {
      assert.ok(freeRename.user.nextNicknameChangeAt !== null);
    }

    // 3. Another rename 3 days later is blocked by 7-day cooldown
    const blocked = await setUserNickname(db, u.id, 'CorsaroTre', t0 + 3 * 24 * 60 * 60 * 1000);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.code, 'NICKNAME_COOLDOWN');
      assert.match(blocked.message, /7 giorni/);
    }

    // 4. Rename after 7 days succeeds
    const after7Days = await setUserNickname(db, u.id, 'CorsaroTre', t0 + 8 * 24 * 60 * 60 * 1000);
    assert.equal(after7Days.ok, true);
  });

  it('rate-limits bursts on HTTP account endpoints with 429 RATE_LIMITED', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db } = createMockD1();
    const env = { DB: db } as unknown as WorkerEnv;
    let lastStatus = 0;

    for (let i = 0; i < 21; i++) {
      const req = new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/auth/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.42',
        },
        body: JSON.stringify({ code: 'invalid-code' }),
      });
      const res = await handleAccountHttpRequest(req, new URL(req.url), env, {});
      assert.ok(res);
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
    resetAccountHttpRateLimitsForTest();
  });
});
