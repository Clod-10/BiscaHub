import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CREATOR_RULE_ID,
  createSession,
  deleteUserAccount,
  getLeaderboard,
  getLifetimeTitlesByGameForUserIds,
  getLifetimeTitlesForUserIds,
  getPlayerProfile,
  getProfileFlagsForGoogleSub,
  getPublicCreatorIdentity,
  getPublicHomepageCrewIdentities,
  getPublicPerpetualIvanIdentity,
  resolveSessionUser,
  setUserNickname,
  upsertUserByGoogleSub,
} from './accountStore';
import { recordOfflineMatchStats, recordRankedOnlineMatch } from './statsStore';
import { handleAccountHttpRequest, resetAccountHttpRateLimitsForTest } from './authRouter';
import { resolveFcmAndroidTtl } from '../fcm';
import type { WorkerEnv } from '../BiscaRoomDO';

interface MockUserRow {
  id: string;
  google_sub: string;
  nickname: string | null;
  nickname_key: string | null;
  nickname_changed_at: number | null;
  avatar_id?: string | null;
  avatar_change_timestamps?: string | null;
  last_seen_at?: number;
  created_at: number;
  updated_at: number;
}

interface MockStatsRow {
  user_id: string;
  game_type: string;
  elo: number;
  peak_elo?: number;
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
  const offlineStats = new Map<string, MockStatsRow & { bot_difficulty: string }>();
  const badges = new Map<string, MockBadgeRow>();
  const recordedMatches = new Set<string>();
  const profileRules: Array<{ google_sub: string; rule_id: string; enabled: number }> = [];
  const sessions = new Map<
    string,
    { token_hash: string; user_id: string; created_at: number; expires_at: number; last_used_at: number }
  >();
  const pushTokens = new Map<string, { user_id: string; token: string; updated_at: number }>();
  const creatorBeerClicks: Array<{ id: string; actor_key: string; created_at: number }> = [];
  const creatorBeerLedger = new Map<
    string,
    {
      id: string;
      actor_key: string;
      user_id: string | null;
      display_name: string;
      beer_count: number;
      first_at: number;
      last_at: number;
    }
  >();
  const eloHistory = new Map<
    string,
    { id: string; user_id: string; game_type: string; elo: number; delta: number; recorded_at: number }
  >();
  const friendships = new Map<
    string,
    {
      user_low_id: string;
      user_high_id: string;
      requester_id: string;
      status: string;
      created_at: number;
      updated_at: number;
    }
  >();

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
    if (q.startsWith('SELECT id, nickname FROM users WHERE id = ?')) {
      const u = users.get(String(args[0]));
      return { results: u ? [{ id: u.id, nickname: u.nickname }] : [] };
    }
    if (q.startsWith('SELECT id, nickname, last_seen_at, avatar_id FROM users WHERE id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(users.values())
        .filter((u) => wanted.has(u.id) && u.nickname !== null)
        .map((u) => ({
          id: u.id,
          nickname: u.nickname,
          last_seen_at: u.last_seen_at ?? 0,
          avatar_id: u.avatar_id ?? null,
        }));
      return { results: matched };
    }
    if (q.startsWith('SELECT id, nickname, last_seen_at FROM users WHERE id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(users.values())
        .filter((u) => wanted.has(u.id) && u.nickname !== null)
        .map((u) => ({ id: u.id, nickname: u.nickname, last_seen_at: u.last_seen_at ?? 0 }));
      return { results: matched };
    }
    if (q.startsWith('SELECT id, avatar_id FROM users WHERE id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(users.values())
        .filter((u) => wanted.has(u.id))
        .map((u) => ({ id: u.id, avatar_id: u.avatar_id ?? null }));
      return { results: matched };
    }
    if (q.startsWith('SELECT id, nickname FROM users WHERE id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(users.values())
        .filter((u) => wanted.has(u.id) && u.nickname !== null)
        .map((u) => ({ id: u.id, nickname: u.nickname }));
      return { results: matched };
    }
    if (q.startsWith('INSERT INTO users (')) {
      const row: MockUserRow = {
        id: String(args[0]),
        google_sub: String(args[1]),
        nickname: null,
        nickname_key: null,
        nickname_changed_at: null,
        last_seen_at: 0,
        created_at: Number(args[2]),
        updated_at: Number(args[3]),
      };
      users.set(row.id, row);
      return { results: [] };
    }
    if (q.startsWith('UPDATE users SET last_seen_at = ? WHERE id = ?')) {
      const id = String(args[1]);
      const existing = users.get(id);
      if (existing) {
        existing.last_seen_at = Number(args[0]);
      }
      return { results: [] };
    }
    if (q.startsWith('UPDATE users SET avatar_id = ?, avatar_change_timestamps = ?, updated_at = ? WHERE id = ?')) {
      const id = String(args[3]);
      const existing = users.get(id);
      if (existing) {
        existing.avatar_id = args[0] === null ? null : String(args[0]);
        existing.avatar_change_timestamps = args[1] === null ? null : String(args[1]);
        existing.updated_at = Number(args[2]);
      }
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
    if (q.startsWith('DELETE FROM auth_sessions WHERE user_id = ?')) {
      const uid = String(args[0]);
      for (const [k, s] of sessions.entries()) {
        if (s.user_id === uid) sessions.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM auth_exchange_codes WHERE user_id = ?')) {
      return { results: [] };
    }
    if (q.startsWith('INSERT INTO auth_sessions (')) {
      const row = {
        token_hash: String(args[0]),
        user_id: String(args[1]),
        created_at: Number(args[2]),
        expires_at: Number(args[3]),
        last_used_at: Number(args[4]),
      };
      sessions.set(row.token_hash, row);
      return { results: [] };
    }
    if (q.startsWith('SELECT u.*, s.expires_at AS session_expires_at')) {
      const s = sessions.get(String(args[0]));
      if (!s) return { results: [] };
      const u = users.get(s.user_id);
      if (!u) return { results: [] };
      return {
        results: [
          {
            ...u,
            session_expires_at: s.expires_at,
            session_last_used_at: s.last_used_at,
          },
        ],
      };
    }
    if (q.startsWith('UPDATE auth_sessions SET last_used_at = ?')) {
      const s = sessions.get(String(args[2]));
      if (s) {
        s.last_used_at = Number(args[0]);
        s.expires_at = Number(args[1]);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM auth_sessions WHERE token_hash = ?')) {
      sessions.delete(String(args[0]));
      return { results: [] };
    }
    if (q.startsWith('INSERT INTO user_push_tokens')) {
      const userId = String(args[0]);
      const token = String(args[1]);
      const updatedAt = Number(args[2]);
      pushTokens.set(`${userId}:${token}`, { user_id: userId, token, updated_at: updatedAt });
      return { results: [] };
    }
    if (q.startsWith('SELECT token FROM user_push_tokens WHERE user_id = ?')) {
      const uid = String(args[0]);
      const matched = Array.from(pushTokens.values())
        .filter((r) => r.user_id === uid)
        .sort((a, b) => b.updated_at - a.updated_at)
        .map((r) => ({ token: r.token }));
      return { results: matched };
    }
    if (q.startsWith('DELETE FROM user_push_tokens WHERE user_id = ? AND token = ?')) {
      pushTokens.delete(`${String(args[0])}:${String(args[1])}`);
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_push_tokens WHERE user_id = ?')) {
      const uid = String(args[0]);
      for (const k of Array.from(pushTokens.keys())) {
        if (k.startsWith(`${uid}:`)) pushTokens.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_push_tokens WHERE token = ? AND user_id != ?')) {
      const tok = String(args[0]);
      const keepUid = String(args[1]);
      for (const [k, v] of pushTokens.entries()) {
        if (v.token === tok && v.user_id !== keepUid) pushTokens.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_push_tokens WHERE token = ?')) {
      const tok = String(args[0]);
      for (const [k, v] of pushTokens.entries()) {
        if (v.token === tok) pushTokens.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM creator_beer_clicks WHERE actor_key = ? AND created_at > ?')) {
      const actorKey = String(args[0]);
      const cutoff = Number(args[1]);
      const cnt = creatorBeerClicks.filter((c) => c.actor_key === actorKey && c.created_at > cutoff).length;
      return { results: [{ cnt }] };
    }
    if (q.startsWith('DELETE FROM creator_beer_clicks WHERE actor_key = ? AND created_at <= ?')) {
      const actorKey = String(args[0]);
      const cutoff = Number(args[1]);
      for (let i = creatorBeerClicks.length - 1; i >= 0; i--) {
        if (creatorBeerClicks[i].actor_key === actorKey && creatorBeerClicks[i].created_at <= cutoff) {
          creatorBeerClicks.splice(i, 1);
        }
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM creator_beer_clicks WHERE actor_key = ?')) {
      const actorKey = String(args[0]);
      for (let i = creatorBeerClicks.length - 1; i >= 0; i--) {
        if (creatorBeerClicks[i].actor_key === actorKey) {
          creatorBeerClicks.splice(i, 1);
        }
      }
      return { results: [] };
    }
    if (q.startsWith('INSERT INTO creator_beer_clicks')) {
      creatorBeerClicks.push({
        id: String(args[0]),
        actor_key: String(args[1]),
        created_at: Number(args[2]),
      });
      return { results: [] };
    }
    if (q.startsWith('INSERT INTO creator_beer_ledger')) {
      const id = String(args[0]);
      const actorKey = String(args[1]);
      const userId = args[2] === null || args[2] === undefined ? null : String(args[2]);
      const displayName = String(args[3]);
      const firstAt = Number(args[4]);
      const lastAt = Number(args[5]);
      const existing = creatorBeerLedger.get(actorKey);
      if (existing) {
        existing.display_name = displayName;
        existing.user_id = userId ?? existing.user_id;
        existing.beer_count += 1;
        existing.last_at = lastAt;
      } else {
        creatorBeerLedger.set(actorKey, {
          id,
          actor_key: actorKey,
          user_id: userId,
          display_name: displayName,
          beer_count: 1,
          first_at: firstAt,
          last_at: lastAt,
        });
      }
      return { results: [] };
    }
    if (q.includes('FROM creator_beer_ledger l')) {
      const rows = Array.from(creatorBeerLedger.values())
        .filter((row) => row.beer_count > 0)
        .sort((a, b) => (a.first_at !== b.first_at ? a.first_at - b.first_at : a.id.localeCompare(b.id)))
        .map((row) => {
          const u = row.user_id ? users.get(row.user_id) : undefined;
          return {
            actor_key: row.actor_key,
            user_id: row.user_id,
            live_user_id: u?.id ?? null,
            display_name: u?.nickname ?? row.display_name,
            beer_count: row.beer_count,
            first_at: row.first_at,
            last_at: row.last_at,
          };
        });
      return { results: rows };
    }
    if (q.startsWith('SELECT beer_count FROM creator_beer_ledger WHERE actor_key = ?')) {
      const actorKey = String(args[0]);
      const existing = creatorBeerLedger.get(actorKey);
      return { results: existing ? [{ beer_count: existing.beer_count }] : [] };
    }
    if (q.startsWith('UPDATE creator_beer_ledger SET beer_count = beer_count - 1 WHERE actor_key = ?')) {
      const actorKey = String(args[0]);
      const existing = creatorBeerLedger.get(actorKey);
      if (existing) {
        existing.beer_count = Math.max(0, existing.beer_count - 1);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM creator_beer_ledger WHERE user_id = ? OR actor_key = ?')) {
      const uid = String(args[0]);
      const actorKey = String(args[1]);
      for (const [k, v] of creatorBeerLedger.entries()) {
        if (v.user_id === uid || v.actor_key === actorKey) {
          creatorBeerLedger.delete(k);
        }
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM creator_beer_ledger WHERE actor_key = ? AND beer_count <= 0')) {
      const actorKey = String(args[0]);
      const existing = creatorBeerLedger.get(actorKey);
      if (existing && existing.beer_count <= 0) {
        creatorBeerLedger.delete(actorKey);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM creator_beer_ledger WHERE actor_key = ?')) {
      const actorKey = String(args[0]);
      creatorBeerLedger.delete(actorKey);
      return { results: [] };
    }
    if (q.startsWith('INSERT OR IGNORE INTO user_elo_history')) {
      const id = String(args[0]);
      if (!eloHistory.has(id)) {
        eloHistory.set(id, {
          id,
          user_id: String(args[1]),
          game_type: String(args[2]),
          elo: Number(args[3]),
          delta: Number(args[4]),
          recorded_at: Number(args[5]),
        });
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT game_type, elo, delta, recorded_at FROM user_elo_history WHERE user_id = ? AND game_type = ?')) {
      const uid = String(args[0]);
      const gameType = String(args[1]);
      const limitMatch = /LIMIT\s+(\d+)/i.exec(q);
      const limit = limitMatch
        ? Number(limitMatch[1])
        : args.length >= 3 && Number.isFinite(Number(args[2]))
          ? Math.max(0, Math.floor(Number(args[2])))
          : 1000;
      const matched = Array.from(eloHistory.values())
        .filter((r) => r.user_id === uid && r.game_type === gameType)
        .sort((a, b) => (b.recorded_at !== a.recorded_at ? b.recorded_at - a.recorded_at : b.id.localeCompare(a.id)))
        .slice(0, limit);
      return { results: matched };
    }
    if (q.startsWith('SELECT game_type, elo, delta, recorded_at FROM user_elo_history WHERE user_id = ?')) {
      const uid = String(args[0]);
      const matched = Array.from(eloHistory.values())
        .filter((r) => r.user_id === uid)
        .sort((a, b) => (b.recorded_at !== a.recorded_at ? b.recorded_at - a.recorded_at : b.id.localeCompare(a.id)))
        .slice(0, 90);
      return { results: matched };
    }
    if (q.startsWith('DELETE FROM user_elo_history WHERE user_id = ?')) {
      const uid = String(args[0]);
      for (const [k, v] of eloHistory.entries()) {
        if (v.user_id === uid) eloHistory.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT requester_id, status FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?')) {
      const row = friendships.get(`${String(args[0])}:${String(args[1])}`);
      return { results: row ? [{ requester_id: row.requester_id, status: row.status }] : [] };
    }
    if (q.startsWith('SELECT user_low_id, user_high_id, requester_id, status, created_at, updated_at FROM user_friendships')) {
      const uid = String(args[0]);
      const matched = Array.from(friendships.values())
        .filter((r) => r.user_low_id === uid || r.user_high_id === uid)
        .sort((a, b) => b.updated_at - a.updated_at);
      return { results: matched };
    }
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM user_friendships WHERE (user_low_id = ? OR user_high_id = ?) AND status = \'accepted\'')) {
      const uid = String(args[0]);
      const cnt = Array.from(friendships.values()).filter(
        (r) => (r.user_low_id === uid || r.user_high_id === uid) && r.status === 'accepted'
      ).length;
      return { results: [{ cnt }] };
    }
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM user_friendships WHERE requester_id = ? AND status = \'pending\'')) {
      const uid = String(args[0]);
      const cnt = Array.from(friendships.values()).filter(
        (r) => r.requester_id === uid && r.status === 'pending'
      ).length;
      return { results: [{ cnt }] };
    }
    if (q.startsWith('INSERT INTO user_friendships')) {
      const low = String(args[0]);
      const high = String(args[1]);
      friendships.set(`${low}:${high}`, {
        user_low_id: low,
        user_high_id: high,
        requester_id: String(args[2]),
        status: 'pending',
        created_at: Number(args[3]),
        updated_at: Number(args[4]),
      });
      return { results: [] };
    }
    if (q.startsWith('UPDATE user_friendships SET status = ?, updated_at = ? WHERE user_low_id = ? AND user_high_id = ?')) {
      const row = friendships.get(`${String(args[2])}:${String(args[3])}`);
      if (row) {
        row.status = String(args[0]);
        row.updated_at = Number(args[1]);
      }
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?')) {
      friendships.delete(`${String(args[0])}:${String(args[1])}`);
      return { results: [] };
    }
    if (q.startsWith('DELETE FROM user_friendships WHERE user_low_id = ? OR user_high_id = ?')) {
      const uid = String(args[0]);
      for (const [k, v] of friendships.entries()) {
        if (v.user_low_id === uid || v.user_high_id === uid) friendships.delete(k);
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT user_id, game_type, elo, peak_elo FROM user_game_stats WHERE user_id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(stats.values())
        .filter((s) => wanted.has(s.user_id))
        .map((s) => ({
          user_id: s.user_id,
          game_type: s.game_type,
          elo: s.elo,
          peak_elo: s.peak_elo ?? s.elo,
        }));
      return { results: matched };
    }
    if (q.startsWith('SELECT user_id, elo, peak_elo FROM user_game_stats WHERE user_id IN (')) {
      const wanted = new Set(args.map(String));
      const matched = Array.from(stats.values())
        .filter((s) => wanted.has(s.user_id))
        .map((s) => ({ user_id: s.user_id, elo: s.elo, peak_elo: s.peak_elo ?? s.elo }));
      return { results: matched };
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
    if (q.startsWith('SELECT rule_id FROM profile_special_rules WHERE google_sub = ?')) {
      const sub = String(args[0]);
      return {
        results: profileRules
          .filter((r) => r.google_sub === sub && r.enabled === 1)
          .map((r) => ({ rule_id: r.rule_id })),
      };
    }
    if (q.startsWith('SELECT u.id AS user_id, r.rule_id FROM users u JOIN profile_special_rules r')) {
      const wanted = new Set(args.map(String));
      const matched: Array<{ user_id: string; rule_id: string }> = [];
      for (const u of users.values()) {
        if (!wanted.has(u.id)) continue;
        for (const r of profileRules) {
          if (r.google_sub === u.google_sub && r.enabled === 1) {
            matched.push({ user_id: u.id, rule_id: r.rule_id });
          }
        }
      }
      return { results: matched };
    }
    if (q.startsWith('SELECT DISTINCT u.id AS user_id FROM users u JOIN profile_special_rules r')) {
      const ruleId = String(args[0]);
      const wanted = args.length > 1 ? new Set(args.slice(1).map(String)) : null;
      const matched: Array<{ user_id: string }> = [];
      for (const u of users.values()) {
        if (wanted && !wanted.has(u.id)) continue;
        if (profileRules.some((r) => r.google_sub === u.google_sub && r.rule_id === ruleId && r.enabled === 1)) {
          matched.push({ user_id: u.id });
        }
      }
      return { results: matched };
    }
    if (q.startsWith('SELECT r.rule_id, u.id, u.nickname FROM users u JOIN profile_special_rules r')) {
      const wantedRules = new Set(args.map(String));
      const rows: Array<{ rule_id: string; id: string; nickname: string }> = [];
      const sortedUsers = Array.from(users.values()).sort((a, b) => a.created_at - b.created_at);
      for (const u of sortedUsers) {
        if (!u.nickname) continue;
        for (const r of profileRules) {
          if (r.google_sub === u.google_sub && r.enabled === 1 && wantedRules.has(r.rule_id)) {
            rows.push({ rule_id: r.rule_id, id: u.id, nickname: u.nickname });
          }
        }
      }
      return { results: rows };
    }
    if (q.startsWith('SELECT u.id, u.nickname FROM users u JOIN profile_special_rules r')) {
      const ruleId = String(args[0]);
      const found = Array.from(users.values())
        .filter(
          (u) =>
            u.nickname !== null &&
            profileRules.some((r) => r.google_sub === u.google_sub && r.rule_id === ruleId && r.enabled === 1)
        )
        .sort((a, b) => a.created_at - b.created_at)[0];
      return { results: found ? [{ id: found.id, nickname: found.nickname }] : [] };
    }
    if (q.startsWith('SELECT match_key FROM recorded_matches WHERE match_key = ?')) {
      const mk = String(args[0]);
      return { results: recordedMatches.has(mk) ? [{ match_key: mk }] : [] };
    }
    if (q.startsWith('INSERT INTO recorded_matches')) {
      recordedMatches.add(String(args[0]));
      return { results: [] };
    }
    if (q.startsWith('SELECT * FROM user_game_stats WHERE user_id = ? AND game_type = ?')) {
      const row = stats.get(`${String(args[0])}:${String(args[1])}`);
      return { results: row ? [{ ...row }] : [] };
    }
    if (q.startsWith('SELECT user_id, game_type, elo, peak_elo FROM user_game_stats WHERE user_id IN (')) {
      const wanted = new Set(args.map(String));
      return {
        results: Array.from(stats.values())
          .filter((s) => wanted.has(s.user_id))
          .map((s) => ({
            user_id: s.user_id,
            game_type: s.game_type,
            elo: s.elo,
            peak_elo: s.peak_elo ?? s.elo,
          })),
      };
    }
    if (q.startsWith('SELECT user_id, elo, peak_elo FROM user_game_stats WHERE user_id IN (')) {
      const wanted = new Set(args.map(String));
      return {
        results: Array.from(stats.values())
          .filter((s) => wanted.has(s.user_id))
          .map((s) => ({ user_id: s.user_id, elo: s.elo, peak_elo: s.peak_elo ?? s.elo })),
      };
    }
    if (q.startsWith('SELECT elo, games_played, current_win_streak, best_win_streak FROM user_game_stats')) {
      const row = stats.get(`${String(args[0])}:${String(args[1])}`);
      return {
        results: row
          ? [
              {
                elo: row.elo,
                games_played: row.games_played,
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
      const hasPeakCol = q.includes('peak_elo');
      const offset = hasPeakCol ? 1 : 0;
      const nextElo = Number(args[2]);
      const nextPeakElo = hasPeakCol ? Number(args[3]) : nextElo;
      const gamesPlayedDelta = Number(args[3 + offset]);
      const key = `${userId}:${gameType}`;
      const prev = stats.get(key);
      if (!prev) {
        stats.set(key, {
          user_id: userId,
          game_type: gameType,
          elo: nextElo,
          peak_elo: Math.max(1000, nextElo, nextPeakElo),
          games_played: gamesPlayedDelta,
          wins: Number(args[4 + offset]),
          current_win_streak: Number(args[5 + offset]),
          best_win_streak: Number(args[6 + offset]),
          bisca_rounds_played: Number(args[7 + offset]),
          bisca_exact_bids: Number(args[8 + offset]),
          bisca_lives_lost: Number(args[9 + offset]),
          tressette_hands_played: Number(args[10 + offset]),
          tressette_points_total: Number(args[11 + offset]),
          tressette_cappotti_made: Number(args[12 + offset]),
          tressette_cappotti_suffered: Number(args[13 + offset]),
          tressette_times_last: Number(args[14 + offset]),
          briscola_auctions_won: Number(args[15 + offset]),
          briscola_auctions_succeeded: Number(args[16 + offset]),
          briscola_auction_bid_sum: Number(args[17 + offset]),
          briscola_times_partner: Number(args[18 + offset]),
          briscola_solo_wins: Number(args[19 + offset]),
          updated_at: Number(args[20 + offset]),
        });
      } else {
        prev.elo = nextElo;
        prev.peak_elo = Math.max(1000, prev.peak_elo ?? prev.elo, nextElo, nextPeakElo);
        prev.games_played += gamesPlayedDelta;
        prev.wins += Number(args[4 + offset]);
        prev.current_win_streak = Number(args[5 + offset]);
        prev.best_win_streak = Math.max(prev.best_win_streak, Number(args[6 + offset]));
        prev.bisca_rounds_played += Number(args[7 + offset]);
        prev.bisca_exact_bids += Number(args[8 + offset]);
        prev.bisca_lives_lost += Number(args[9 + offset]);
        prev.tressette_hands_played += Number(args[10 + offset]);
        prev.tressette_points_total += Number(args[11 + offset]);
        prev.tressette_cappotti_made += Number(args[12 + offset]);
        prev.tressette_cappotti_suffered += Number(args[13 + offset]);
        prev.tressette_times_last += Number(args[14 + offset]);
        prev.briscola_auctions_won += Number(args[15 + offset]);
        prev.briscola_auctions_succeeded += Number(args[16 + offset]);
        prev.briscola_auction_bid_sum += Number(args[17 + offset]);
        prev.briscola_times_partner += Number(args[18 + offset]);
        prev.briscola_solo_wins += Number(args[19 + offset]);
        prev.updated_at = Number(args[20 + offset]);
      }
      return { results: [] };
    }
    if (q.startsWith('SELECT current_win_streak, best_win_streak FROM user_offline_stats')) {
      const key = `${String(args[0])}:${String(args[1])}:${String(args[2])}`;
      const row = offlineStats.get(key);
      return {
        results: row
          ? [{ current_win_streak: row.current_win_streak, best_win_streak: row.best_win_streak }]
          : [],
      };
    }
    if (q.startsWith('INSERT INTO user_offline_stats')) {
      const userId = String(args[0]);
      if (!users.has(userId)) {
        throw new Error(`FOREIGN KEY constraint failed: users(${userId})`);
      }
      const gameType = String(args[1]);
      const botDifficulty = String(args[2]);
      const key = `${userId}:${gameType}:${botDifficulty}`;
      const prev = offlineStats.get(key);
      if (!prev) {
        offlineStats.set(key, {
          user_id: userId,
          game_type: gameType,
          bot_difficulty: botDifficulty,
          elo: 0,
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
        prev.games_played += 1;
        prev.wins += Number(args[3]);
        prev.current_win_streak = Number(args[4]);
        prev.best_win_streak = Math.max(prev.best_win_streak, Number(args[5]));
        prev.bisca_rounds_played += Number(args[6]);
        prev.bisca_exact_bids += Number(args[7]);
        prev.bisca_lives_lost += Number(args[8]);
        prev.tressette_hands_played += Number(args[9]);
        prev.tressette_points_total += Number(args[10]);
        prev.tressette_cappotti_made += Number(args[11]);
        prev.tressette_cappotti_suffered += Number(args[12]);
        prev.tressette_times_last += Number(args[13]);
        prev.briscola_auctions_won += Number(args[14]);
        prev.briscola_auctions_succeeded += Number(args[15]);
        prev.briscola_auction_bid_sum += Number(args[16]);
        prev.briscola_times_partner += Number(args[17]);
        prev.briscola_solo_wins += Number(args[18]);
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
      const uid = String(args[0]);
      return { results: Array.from(offlineStats.values()).filter((s) => s.user_id === uid) };
    }
    if (q.startsWith('SELECT * FROM user_badges WHERE user_id = ?')) {
      const uid = String(args[0]);
      return { results: Array.from(badges.values()).filter((b) => b.user_id === uid) };
    }
    if (q.startsWith('SELECT badge_id, count FROM user_badges WHERE user_id = ? AND game_type = ? AND mode = ?')) {
      const uid = String(args[0]);
      const gameType = String(args[1]);
      const mode = String(args[2]);
      return {
        results: Array.from(badges.values())
          .filter((b) => b.user_id === uid && b.game_type === gameType && b.mode === mode)
          .map((b) => ({ badge_id: b.badge_id, count: b.count })),
      };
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

  return { db: db as unknown as D1Database, users, stats, badges, profileRules, pushTokens, creatorBeerClicks };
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
    assert.ok(res.eloUpdatesByAccount?.[alice.id], 'Must return ELO delta for surviving Alice');
    assert.equal(res.eloUpdatesByAccount[alice.id].oldElo, 1000);
    assert.equal(res.eloUpdatesByAccount[alice.id].newElo, aliceStats.elo);
    assert.equal(res.eloUpdatesByAccount[alice.id].delta, aliceStats.elo - 1000);
    assert.equal(res.eloUpdatesByAccount[bob.id], undefined, 'Deleted account must not receive ELO delta');

    // Duplicate idempotent matchKey returns recorded=false and no deltas
    const dup = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'ROOM99:1:1750000000000',
        gameType: 'bisca',
        humans: [{ accountUserId: alice.id, rank: 1, isWinner: true }],
        bots: [],
      },
      now + 12_000
    );
    assert.equal(dup.recorded, false);
    assert.equal(dup.eloUpdatesByAccount, undefined);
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

  it('exposes Creator cosmetic identity from profile_special_rules without leaking into gameplay specialRules', async () => {
    const { db, stats, profileRules } = createMockD1();
    const now = 1_750_000_000_000;
    profileRules.push({ google_sub: 'sub_creator_01', rule_id: CREATOR_RULE_ID, enabled: 1 });
    const creator = await upsertUserByGoogleSub(db, 'sub_creator_01', now);
    const nickRes = await setUserNickname(db, creator.id, 'CaptainAI', now);
    assert.equal(nickRes.ok, true);
    if (nickRes.ok) {
      assert.equal(nickRes.user.isCreator, true);
      assert.deepEqual(nickRes.user.specialRules, []);
    }

    // Flags helper isolates cosmetic creator flag from gameplay specialRules
    const flags = await getProfileFlagsForGoogleSub(db, 'sub_creator_01');
    assert.equal(flags.isCreator, true);
    assert.deepEqual(flags.specialRules, []);

    // Profile & public creator identity
    const profile = await getPlayerProfile(db, creator.id, null);
    assert.equal(profile?.user.isCreator, true);
    const publicIdentity = await getPublicCreatorIdentity(db);
    assert.deepEqual(publicIdentity, { userId: creator.id, nickname: 'CaptainAI' });

    // Leaderboard marks Creator entry cleanly
    stats.set(`${creator.id}:bisca`, {
      user_id: creator.id,
      game_type: 'bisca',
      elo: 1120,
      games_played: 12,
      wins: 9,
      current_win_streak: 3,
      best_win_streak: 4,
      bisca_rounds_played: 30,
      bisca_exact_bids: 22,
      bisca_lives_lost: 15,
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
    const board = await getLeaderboard(db, { gameType: 'bisca', viewerUserId: creator.id });
    assert.equal(board.entries[0]?.isCreator, true);
    assert.equal(board.selfEntry?.isCreator, true);

    // GET /api/auth/config returns public creator identity for clickable footer signature
    const env = { DB: db, GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com' } as unknown as WorkerEnv;
    const req = new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/auth/config');
    const res = await handleAccountHttpRequest(req, new URL(req.url), env, {});
    assert.ok(res);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { creator?: { userId: string; nickname: string } | null };
    assert.deepEqual(body.creator, { userId: creator.id, nickname: 'CaptainAI' });
  });

  it('exposes Ivan live nickname for Legge Ivan ∞+ in /api/auth/config and reflects nickname updates', async () => {
    const { db, profileRules } = createMockD1();
    const now = 1_750_000_000_000;
    profileRules.push({
      google_sub: 'sub_ivan_01',
      rule_id: 'legge_ivan_perpetua',
      enabled: 1,
    });
    const ivan = await upsertUserByGoogleSub(db, 'sub_ivan_01', now);
    // Before setting nickname, public identity is null
    assert.equal(await getPublicPerpetualIvanIdentity(db), null);

    const firstNick = await setUserNickname(db, ivan.id, 'IvanoOriginale', now);
    assert.equal(firstNick.ok, true);
    assert.deepEqual(await getPublicPerpetualIvanIdentity(db), {
      userId: ivan.id,
      nickname: 'IvanoOriginale',
    });

    // After nickname change, /api/auth/config returns the updated live username
    const secondNick = await setUserNickname(db, ivan.id, 'CapitanIvano', now + 10_000);
    assert.equal(secondNick.ok, true);

    const env = {
      DB: db,
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
    } as unknown as WorkerEnv;
    const req = new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/auth/config');
    const res = await handleAccountHttpRequest(req, new URL(req.url), env, {});
    assert.ok(res);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      perpetualIvan?: { userId: string; nickname: string } | null;
    };
    assert.deepEqual(body.perpetualIvan, { userId: ivan.id, nickname: 'CapitanIvano' });
  });

  it('exposes live homepage crew card nicknames in /api/auth/config, tracks renames, falls back to creator, and never leaks into specialRules', async () => {
    const { db, profileRules } = createMockD1();
    const now = 1_750_000_000_000;
    profileRules.push(
      { google_sub: 'sub_clod', rule_id: CREATOR_RULE_ID, enabled: 1 },
      { google_sub: 'sub_maurisio', rule_id: 'crew_maurisio', enabled: 1 },
      { google_sub: 'sub_balu', rule_id: 'crew_balu', enabled: 1 },
      { google_sub: 'sub_tortyuga', rule_id: 'crew_tortyuga', enabled: 1 },
      { google_sub: 'sub_pippi', rule_id: 'crew_serpippiente', enabled: 1 }
    );
    const clod = await upsertUserByGoogleSub(db, 'sub_clod', now);
    const maurisio = await upsertUserByGoogleSub(db, 'sub_maurisio', now + 1);
    const balu = await upsertUserByGoogleSub(db, 'sub_balu', now + 2);
    const tortyuga = await upsertUserByGoogleSub(db, 'sub_tortyuga', now + 3);
    const pippi = await upsertUserByGoogleSub(db, 'sub_pippi', now + 4);

    await setUserNickname(db, clod.id, 'Clod.ai', now);
    await setUserNickname(db, maurisio.id, 'Maurisio', now);
    await setUserNickname(db, balu.id, 'Balù', now);
    await setUserNickname(db, tortyuga.id, 'Tortyuga', now);
    await setUserNickname(db, pippi.id, 'El Serpippiente', now);

    // crew_* cosmetic rules must never leak into gameplay specialRules
    const pippiFlags = await getProfileFlagsForGoogleSub(db, 'sub_pippi');
    assert.deepEqual(pippiFlags.specialRules, []);
    assert.equal(pippiFlags.isCreator, false);

    // Rename Balù and verify /api/auth/config immediately reflects the new username
    const renamed = await setUserNickname(db, balu.id, 'CapoBalu', now + 10_000);
    assert.equal(renamed.ok, true);

    const direct = await getPublicHomepageCrewIdentities(db);
    assert.deepEqual(direct.clod, { userId: clod.id, nickname: 'Clod.ai' });
    assert.deepEqual(direct.balu, { userId: balu.id, nickname: 'CapoBalu' });

    const env = {
      DB: db,
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
    } as unknown as WorkerEnv;
    const req = new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/auth/config');
    const res = await handleAccountHttpRequest(req, new URL(req.url), env, {});
    assert.ok(res);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      crewMembers?: Record<string, { userId: string; nickname: string }>;
    };
    assert.deepEqual(body.crewMembers, {
      clod: { userId: clod.id, nickname: 'Clod.ai' },
      maurisio: { userId: maurisio.id, nickname: 'Maurisio' },
      balu: { userId: balu.id, nickname: 'CapoBalu' },
      tortyuga: { userId: tortyuga.id, nickname: 'Tortyuga' },
      serpippiente: { userId: pippi.id, nickname: 'El Serpippiente' },
    });
  });

  it('tracks peak_elo permanently for One Piece lifetime titles and first-time milestone unlocks', async () => {
    const { db, stats } = createMockD1();
    const now = 1_750_000_000_000;
    const zoro = await upsertUserByGoogleSub(db, 'sub_zoro', now);
    const mihawk = await upsertUserByGoogleSub(db, 'sub_mihawk', now);
    await setUserNickname(db, zoro.id, 'Roronoa', now);
    await setUserNickname(db, mihawk.id, 'Mihawk', now);

    stats.set(`${zoro.id}:bisca`, {
      user_id: zoro.id,
      game_type: 'bisca',
      elo: 1790,
      peak_elo: 1790,
      games_played: 25,
      wins: 16,
      current_win_streak: 2,
      best_win_streak: 4,
      bisca_rounds_played: 80,
      bisca_exact_bids: 50,
      bisca_lives_lost: 40,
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
    stats.set(`${mihawk.id}:bisca`, {
      user_id: mihawk.id,
      game_type: 'bisca',
      elo: 1850,
      peak_elo: 1850,
      games_played: 30,
      wins: 20,
      current_win_streak: 1,
      best_win_streak: 5,
      bisca_rounds_played: 90,
      bisca_exact_bids: 60,
      bisca_lives_lost: 45,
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

    // Zoro beats Mihawk -> crosses 1800 for the first time -> unlocks F7 + milestone 1800
    const winRes = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'TITLE1:1:1750000000000',
        gameType: 'bisca',
        humans: [
          { accountUserId: zoro.id, rank: 1, isWinner: true },
          { accountUserId: mihawk.id, rank: 2, isWinner: false },
        ],
        bots: [],
      },
      now + 5_000
    );
    assert.equal(winRes.recorded, true);
    const zoroDelta = winRes.eloUpdatesByAccount?.[zoro.id];
    assert.ok(zoroDelta && zoroDelta.newElo >= 1800);
    assert.equal(zoroDelta.unlockedTitleCode, 'F7');
    assert.equal(zoroDelta.reachedMilestoneElo, 1800);

    // Even if Zoro later drops below 1800, peak_elo preserves F7 permanently
    const zoroRow = stats.get(`${zoro.id}:bisca`)!;
    zoroRow.elo = 1755;
    const profile = await getPlayerProfile(db, zoro.id, zoro.id);
    assert.equal(profile?.user.titleCode, 'F7');
    assert.ok((profile?.games.bisca.online.peakElo ?? 0) >= 1800);
    assert.equal(profile?.games.bisca.online.eloHistory?.length, 1);
    assert.equal(profile?.games.bisca.online.eloHistory?.[0]?.elo, zoroDelta.newElo);
    assert.equal(profile?.games.bisca.online.eloHistory?.[0]?.delta, zoroDelta.delta);

    // Climbing back over 1800 later does NOT re-trigger F7 unlock
    zoroRow.elo = 1795;
    const reClimb = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'TITLE1:2:1750000010000',
        gameType: 'bisca',
        humans: [
          { accountUserId: zoro.id, rank: 1, isWinner: true },
          { accountUserId: mihawk.id, rank: 2, isWinner: false },
        ],
        bots: [],
      },
      now + 15_000
    );
    assert.equal(reClimb.eloUpdatesByAccount?.[zoro.id]?.unlockedTitleCode, undefined);
  });

  it('registers/unregisters account push tokens and enforces 3-per-24h anti-spam on Creator beer button', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db, profileRules, pushTokens } = createMockD1();
    const now = Date.now();
    profileRules.push({ google_sub: 'sub_creator_beer', rule_id: CREATOR_RULE_ID, enabled: 1 });
    const creator = await upsertUserByGoogleSub(db, 'sub_creator_beer', now);
    await setUserNickname(db, creator.id, 'CapitanoCreator', now);
    const guest = await upsertUserByGoogleSub(db, 'sub_guest_beer', now);
    await setUserNickname(db, guest.id, 'OspiteUno', now);

    const creatorSession = await createSession(db, creator.id, now);
    const guestSession = await createSession(db, guest.id, now);
    const env = { DB: db } as unknown as WorkerEnv;
    const fakeFcmToken = 'fcm_token_abcdefghijklmnopqrstuvwxyz_0123456789';

    // Unauthenticated push token registration is rejected
    const unauthPush = await handleAccountHttpRequest(
      new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: fakeFcmToken }),
      }),
      new URL('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token'),
      env,
      {}
    );
    assert.equal(unauthPush?.status, 401);

    // Authenticated Creator registers push token
    const regPush = await handleAccountHttpRequest(
      new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creatorSession}`,
        },
        body: JSON.stringify({ token: fakeFcmToken }),
      }),
      new URL('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token'),
      env,
      {}
    );
    assert.equal(regPush?.status, 200);
    assert.equal(pushTokens.size, 1);

    // Clicking beer button on a non-Creator profile returns 403
    const wrongTarget = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${guest.id}/creator-beer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${guestSession}`,
          'CF-Connecting-IP': '198.51.100.77',
        },
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${guest.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(wrongTarget?.status, 403);

    // First 3 clicks by guest within 24h succeed; 4th click is rate-limited
    for (let i = 1; i <= 4; i++) {
      const res = await handleAccountHttpRequest(
        new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${guestSession}`,
            'CF-Connecting-IP': '198.51.100.77',
          },
        }),
        new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`),
        env,
        {}
      );
      assert.equal(res?.status, 200);
      const data = (await res!.json()) as { ok: boolean; rateLimited: boolean; remainingToday: number };
      assert.equal(data.ok, true);
      if (i <= 3) {
        assert.equal(data.rateLimited, false);
        assert.equal(data.remainingToday, 3 - i);
      } else {
        assert.equal(data.rateLimited, true);
        assert.equal(data.remainingToday, 0);
      }
    }

    // Authenticated Creator unregisters push token on logout
    const delPush = await handleAccountHttpRequest(
      new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creatorSession}`,
        },
        body: JSON.stringify({ token: fakeFcmToken }),
      }),
      new URL('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token'),
      env,
      {}
    );
    assert.equal(delPush?.status, 200);
    assert.equal(pushTokens.size, 0);

    // Switching accounts on the same device reassigns the push token away from the previous account
    const regCreatorAgain = await handleAccountHttpRequest(
      new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creatorSession}`,
        },
        body: JSON.stringify({ token: fakeFcmToken }),
      }),
      new URL('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token'),
      env,
      {}
    );
    assert.equal(regCreatorAgain?.status, 200);
    assert.equal(pushTokens.has(`${creator.id}:${fakeFcmToken}`), true);

    const regGuestSameDevice = await handleAccountHttpRequest(
      new Request('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guestSession}`,
        },
        body: JSON.stringify({ token: fakeFcmToken }),
      }),
      new URL('https://biscahub-realtime.claudiomuzi1999.workers.dev/api/me/push-token'),
      env,
      {}
    );
    assert.equal(regGuestSameDevice?.status, 200);
    assert.equal(pushTokens.size, 1);
    assert.equal(pushTokens.has(`${creator.id}:${fakeFcmToken}`), false);
    assert.equal(pushTokens.has(`${guest.id}:${fakeFcmToken}`), true);

    // Creator opening own profile does NOT increment beer ledger
    const selfVisit = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creatorSession}`,
          'CF-Connecting-IP': '198.51.100.78',
        },
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(selfVisit?.status, 200);

    // Anonymous visitor with chosen username records username (never IP) in beer ledger
    const anonVisit = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: JSON.stringify({ guestName: 'PirataAnon' }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(anonVisit?.status, 200);

    // Anonymous visitor WITHOUT a username is ignored (no push, no ledger entry)
    const unnamedAnonVisit = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.99',
        },
        body: JSON.stringify({}),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(unnamedAnonVisit?.status, 200);

    // Beer ledger endpoint is strictly Creator-only (401 unauth, 403 non-Creator, 200 Creator)
    const unauthLedger = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    assert.equal(unauthLedger?.status, 401);

    const guestLedger = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${guestSession}` },
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    assert.equal(guestLedger?.status, 403);

    const creatorLedgerRes = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creatorSession}` },
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    assert.equal(creatorLedgerRes?.status, 200);
    const ledgerBody = (await creatorLedgerRes!.json()) as {
      entries: Array<{ actorKey: string; displayName: string; count: number; isRegistered: boolean }>;
      totalBeers: number;
    };
    assert.equal(ledgerBody.totalBeers, 4);
    assert.deepEqual(
      ledgerBody.entries.map((e) => ({
        displayName: e.displayName,
        count: e.count,
        isRegistered: e.isRegistered,
      })),
      [
        { displayName: 'OspiteUno', count: 3, isRegistered: true },
        { displayName: 'PirataAnon', count: 1, isRegistered: false },
      ]
    );

    // Decrement endpoint is strictly Creator-only (401 unauth, 403 non-Creator)
    const guestActorKey = ledgerBody.entries[0].actorKey;
    const anonActorKey = ledgerBody.entries[1].actorKey;

    const unauthDec = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actorKey: guestActorKey }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`),
      env,
      {}
    );
    assert.equal(unauthDec?.status, 401);

    const nonCreatorDec = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guestSession}`,
        },
        body: JSON.stringify({ actorKey: guestActorKey }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`),
      env,
      {}
    );
    assert.equal(nonCreatorDec?.status, 403);

    // Creator decrements OspiteUno from 3 -> 2
    const decGuestRes = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creatorSession}`,
        },
        body: JSON.stringify({ actorKey: guestActorKey }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`),
      env,
      {}
    );
    assert.equal(decGuestRes?.status, 200);
    const afterDecGuest = (await decGuestRes!.json()) as {
      entries: Array<{ actorKey: string; displayName: string; count: number }>;
      totalBeers: number;
    };
    assert.equal(afterDecGuest.totalBeers, 3);
    assert.equal(afterDecGuest.entries[0].count, 2);

    // Creator decrements PirataAnon from 1 -> 0 -> removed completely from ledger
    const decAnonRes = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creatorSession}`,
        },
        body: JSON.stringify({ actorKey: anonActorKey }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger/decrement`),
      env,
      {}
    );
    assert.equal(decAnonRes?.status, 200);
    const afterDecAnon = (await decAnonRes!.json()) as {
      entries: Array<{ actorKey: string; displayName: string; count: number }>;
      totalBeers: number;
    };
    assert.equal(afterDecAnon.totalBeers, 2);
    assert.equal(afterDecAnon.entries.length, 1);
    assert.equal(afterDecAnon.entries[0].displayName, 'OspiteUno');

    // New popup triggered later by PirataAnon cleanly re-adds them with count = 1
    const anonRevisit = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: JSON.stringify({ guestName: 'PirataAnon' }),
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(anonRevisit?.status, 200);
    const reloadedLedgerRes = await handleAccountHttpRequest(
      new Request(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creatorSession}` },
      }),
      new URL(`https://biscahub-realtime.claudiomuzi1999.workers.dev/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    const reloadedLedger = (await reloadedLedgerRes!.json()) as {
      entries: Array<{ displayName: string; count: number }>;
      totalBeers: number;
    };
    assert.equal(reloadedLedger.totalBeers, 3);
    assert.deepEqual(
      reloadedLedger.entries.map((e) => ({ displayName: e.displayName, count: e.count })),
      [
        { displayName: 'OspiteUno', count: 2 },
        { displayName: 'PirataAnon', count: 1 },
      ]
    );

    resetAccountHttpRateLimitsForTest();
  });

  it('uses long FCM Android TTL for friend requests and creator beers while keeping short TTL for turn alerts', () => {
    assert.equal(resolveFcmAndroidTtl('friend_request'), '604800s');
    assert.equal(resolveFcmAndroidTtl('creator_beer'), '86400s');
    assert.equal(resolveFcmAndroidTtl('room_invite'), '600s');
    assert.equal(resolveFcmAndroidTtl('turn_play'), '120s');
    assert.equal(resolveFcmAndroidTtl('turn_bid'), '120s');
  });

  it('supports lightweight friends requests, reciprocal auto-accept, profile status, and direct room invites with cooldown', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db } = createMockD1();
    const now = Date.now();
    const luffy = await upsertUserByGoogleSub(db, 'sub_friend_luffy', now);
    const nami = await upsertUserByGoogleSub(db, 'sub_friend_nami', now);
    await setUserNickname(db, luffy.id, 'MonkeyD', now);
    await setUserNickname(db, nami.id, 'NamiSwan', now);

    const luffySession = await createSession(db, luffy.id, now);
    const namiSession = await createSession(db, nami.id, now);
    const env = { DB: db } as unknown as WorkerEnv;
    const base = 'https://biscahub-realtime.claudiomuzi1999.workers.dev';

    // 1. Unauthenticated /api/friends returns 401
    const unauth = await handleAccountHttpRequest(
      new Request(`${base}/api/friends`, { method: 'GET' }),
      new URL(`${base}/api/friends`),
      env,
      {}
    );
    assert.equal(unauth?.status, 401);

    // 2. Luffy sends friend request to Nami
    const reqRes = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${luffySession}`,
        },
        body: JSON.stringify({ targetUserId: nami.id }),
      }),
      new URL(`${base}/api/friends/request`),
      env,
      {}
    );
    assert.equal(reqRes?.status, 200);
    assert.deepEqual(await reqRes!.json(), { ok: true, friendshipStatus: 'pending_outgoing' });

    // 3. Profile reflects directional pending status for both users
    const namiAsLuffy = await getPlayerProfile(db, nami.id, luffy.id);
    const luffyAsNami = await getPlayerProfile(db, luffy.id, nami.id);
    assert.equal(namiAsLuffy?.friendshipStatus, 'pending_outgoing');
    assert.equal(luffyAsNami?.friendshipStatus, 'pending_incoming');

    // 4. Room invite rejected while request is still pending (403 NOT_FRIENDS)
    const pendingInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${luffySession}`,
        },
        body: JSON.stringify({ targetUserId: nami.id, roomCode: 'ABCD' }),
      }),
      new URL(`${base}/api/friends/invite`),
      env,
      {}
    );
    assert.equal(pendingInvite?.status, 403);

    // 5. Nami sends reciprocal friend request -> auto-accepted immediately!
    const recipRes = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${namiSession}`,
        },
        body: JSON.stringify({ targetUserId: luffy.id }),
      }),
      new URL(`${base}/api/friends/request`),
      env,
      {}
    );
    assert.equal(recipRes?.status, 200);
    assert.deepEqual(await recipRes!.json(), { ok: true, friendshipStatus: 'accepted' });

    // 6. GET /api/friends lists accepted friend cleanly
    const luffyListRes = await handleAccountHttpRequest(
      new Request(`${base}/api/friends`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${luffySession}` },
      }),
      new URL(`${base}/api/friends`),
      env,
      {}
    );
    assert.equal(luffyListRes?.status, 200);
    const luffyList = (await luffyListRes!.json()) as {
      friends: Array<{ userId: string; nickname: string }>;
      incomingRequests: unknown[];
      outgoingRequests: unknown[];
    };
    assert.equal(luffyList.friends.length, 1);
    assert.equal(luffyList.friends[0].userId, nami.id);
    assert.equal(luffyList.friends[0].nickname, 'NamiSwan');
    assert.equal(luffyList.incomingRequests.length, 0);
    assert.equal(luffyList.outgoingRequests.length, 0);

    // 7. Room invite succeeds for accepted friend and triggers 60s anti-spam cooldown on immediate retry
    const firstInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${luffySession}`,
        },
        body: JSON.stringify({ targetUserId: nami.id, roomCode: 'ABCD' }),
      }),
      new URL(`${base}/api/friends/invite`),
      env,
      {}
    );
    assert.equal(firstInvite?.status, 200);
    const firstInviteBody = (await firstInvite!.json()) as { ok: boolean; cooldown?: boolean };
    assert.equal(firstInviteBody.ok, true);
    assert.equal(firstInviteBody.cooldown, undefined);

    const secondInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${luffySession}`,
        },
        body: JSON.stringify({ targetUserId: nami.id, roomCode: 'ABCD' }),
      }),
      new URL(`${base}/api/friends/invite`),
      env,
      {}
    );
    assert.equal(secondInvite?.status, 200);
    const secondInviteBody = (await secondInvite!.json()) as { ok: boolean; cooldown?: boolean };
    assert.equal(secondInviteBody.cooldown, true);

    // 8. DELETE /api/friends/:id removes friendship cleanly
    const delRes = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/${nami.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${luffySession}` },
      }),
      new URL(`${base}/api/friends/${nami.id}`),
      env,
      {}
    );
    assert.equal(delRes?.status, 200);
    assert.deepEqual(await delRes!.json(), { ok: true, friendshipStatus: 'none' });

    const afterDelProfile = await getPlayerProfile(db, nami.id, luffy.id);
    assert.equal(afterDelProfile?.friendshipStatus, 'none');

    resetAccountHttpRateLimitsForTest();
  });

  it('hardens multi-game ELO history isolation, onboarding creator-beer null nickname, atomic deletion cleanup, and room-invite anti-spam/verification', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db, profileRules } = createMockD1();
    const now = Date.now() - 10_000;

    const creator = await upsertUserByGoogleSub(db, 'sub_creator_hardened', now);
    await setUserNickname(db, creator.id, 'Clod', now + 1);
    profileRules.push({ google_sub: 'sub_creator_hardened', rule_id: CREATOR_RULE_ID, enabled: 1 });

    // Authenticated user still in onboarding (nickname === null)
    const onboard = await upsertUserByGoogleSub(db, 'sub_onboard_null', now + 2);
    const onboardSession = await createSession(db, onboard.id, now + 3);

    // Regular friend user
    const friend = await upsertUserByGoogleSub(db, 'sub_friend_hardened', now + 4);
    await setUserNickname(db, friend.id, 'Zoro', now + 5);
    const creatorSession = await createSession(db, creator.id, now + 6);
    const friendSession = await createSession(db, friend.id, now + 7);

    // 1. Multi-game ELO history: 1 Tressette match + 40 Bisca matches -> Tressette history is preserved!
    await recordRankedOnlineMatch(db, {
      matchKey: 'm_tres_1',
      gameType: 'tressette_perdere',
      recordedAt: now + 10,
      humans: [
        { accountUserId: creator.id, rank: 1, isWinner: true, badges: {} },
        { accountUserId: friend.id, rank: 2, isWinner: false, badges: {} },
      ],
      bots: [],
    });
    for (let i = 0; i < 40; i++) {
      await recordRankedOnlineMatch(db, {
        matchKey: `m_bisca_${i}`,
        gameType: 'bisca',
        recordedAt: now + 100 + i * 10,
        humans: [
          { accountUserId: creator.id, rank: 1, isWinner: true, badges: {} },
          { accountUserId: friend.id, rank: 2, isWinner: false, badges: {} },
        ],
        bots: [],
      });
    }
    const multiProfile = await getPlayerProfile(db, creator.id, creator.id);
    assert.equal(multiProfile?.games.bisca.online.eloHistory.length, 40);
    assert.equal(multiProfile?.games.tressette_perdere.online.eloHistory.length, 1);

    // 2. Onboarding user with nickname === null hitting /creator-beer returns 200 ignored (no HTTP 500)
    const base = 'https://biscahub-realtime.claudiomuzi1999.workers.dev';
    const env = {
      DB: db,
      AUTH_SESSION_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    } as Parameters<typeof handleAccountHttpRequest>[2];
    const nullNickBeer = await handleAccountHttpRequest(
      new Request(`${base}/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${onboardSession}`,
          'CF-Connecting-IP': '198.51.100.88',
        },
      }),
      new URL(`${base}/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(nullNickBeer?.status, 200);
    const nullNickBeerBody = (await nullNickBeer!.json()) as {
      ok: boolean;
      notified: boolean;
      remainingToday: number;
    };
    assert.equal(nullNickBeerBody.ok, true);
    assert.equal(nullNickBeerBody.notified, false);
    assert.equal(nullNickBeerBody.remainingToday, 3);

    // 3. Account deletion removes creator_beer_ledger & creator_beer_clicks rows atomically
    const friendBeer = await handleAccountHttpRequest(
      new Request(`${base}/api/profile/${creator.id}/creator-beer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${friendSession}`,
          'CF-Connecting-IP': '198.51.100.89',
        },
      }),
      new URL(`${base}/api/profile/${creator.id}/creator-beer`),
      env,
      {}
    );
    assert.equal(friendBeer?.status, 200);
    const ledgerBeforeDelete = await handleAccountHttpRequest(
      new Request(`${base}/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creatorSession}` },
      }),
      new URL(`${base}/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    const ledgerBeforeBody = (await ledgerBeforeDelete!.json()) as { totalBeers: number; entries: unknown[] };
    assert.equal(ledgerBeforeBody.totalBeers, 1);

    // 4. Friend invite enforces per-pair cooldown across DIFFERENT room codes AND rejects unverified rooms when DO binding is present
    await handleAccountHttpRequest(
      new Request(`${base}/api/friends/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorSession}` },
        body: JSON.stringify({ targetUserId: friend.id }),
      }),
      new URL(`${base}/api/friends/request`),
      env,
      {}
    );
    const respondRes = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friendSession}` },
        body: JSON.stringify({ requesterId: creator.id, action: 'accept' }),
      }),
      new URL(`${base}/api/friends/respond`),
      env,
      {}
    );
    assert.equal(respondRes?.status, 200);

    const mockDoNamespace = {
      idFromName: (name: string) => name,
      get: (roomName: string) => ({
        fetch: async (url: string) => {
          const parsed = new URL(url);
          if (parsed.pathname === '/internal/verify-invite' && roomName === 'VALID1') {
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: false, error: 'ROOM_NOT_INVITABLE' }), { status: 404 });
        },
      }),
    };
    const envWithRooms = {
      ...env,
      BISCA_ROOMS: mockDoNamespace as unknown as Parameters<typeof handleAccountHttpRequest>[2]['BISCA_ROOMS'],
    };

    // Fake/non-existent room code rejected with DO status (404)
    const fakeRoomInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorSession}` },
        body: JSON.stringify({ targetUserId: friend.id, roomCode: 'FAKE99' }),
      }),
      new URL(`${base}/api/friends/invite`),
      envWithRooms,
      {}
    );
    assert.equal(fakeRoomInvite?.status, 404);

    // Valid room succeeds, then rotating to ANOTHER room code within 30s still hits per-pair cooldown!
    const validInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorSession}` },
        body: JSON.stringify({ targetUserId: friend.id, roomCode: 'VALID1' }),
      }),
      new URL(`${base}/api/friends/invite`),
      envWithRooms,
      {}
    );
    assert.equal(validInvite?.status, 200);
    const validBody = (await validInvite!.json()) as { ok: boolean; cooldown?: boolean };
    assert.equal(validBody.cooldown, undefined);

    const rotatedInvite = await handleAccountHttpRequest(
      new Request(`${base}/api/friends/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorSession}` },
        body: JSON.stringify({ targetUserId: friend.id, roomCode: 'OTHER2' }),
      }),
      new URL(`${base}/api/friends/invite`),
      env,
      {}
    );
    assert.equal(rotatedInvite?.status, 200);
    const rotatedBody = (await rotatedInvite!.json()) as { ok: boolean; cooldown?: boolean };
    assert.equal(rotatedBody.cooldown, true);

    // Deleting friend account removes their creator_beer_ledger entry cleanly
    const deleteFriendRes = await handleAccountHttpRequest(
      new Request(`${base}/api/me`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${friendSession}` },
      }),
      new URL(`${base}/api/me`),
      env,
      {}
    );
    assert.equal(deleteFriendRes?.status, 200);

    const ledgerAfterDelete = await handleAccountHttpRequest(
      new Request(`${base}/api/profile/${creator.id}/beer-ledger`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creatorSession}` },
      }),
      new URL(`${base}/api/profile/${creator.id}/beer-ledger`),
      env,
      {}
    );
    const ledgerAfterBody = (await ledgerAfterDelete!.json()) as { totalBeers: number; entries: unknown[] };
    assert.equal(ledgerAfterBody.totalBeers, 0);
    assert.equal(ledgerAfterBody.entries.length, 0);

    resetAccountHttpRateLimitsForTest();
  });

  it('persists ranked Tressette online stats, ex aequo ELO updates, and leaderboard entries in D1 without touching Bisca', async () => {
    const { db } = createMockD1();
    const t0 = 1_750_000_000_000;

    const p1 = await upsertUserByGoogleSub(db, 'sub-tres-1', t0);
    const p2 = await upsertUserByGoogleSub(db, 'sub-tres-2', t0);
    const p3 = await upsertUserByGoogleSub(db, 'sub-tres-3', t0);
    await setUserNickname(db, p1.id, 'CapitanoT1', t0);
    await setUserNickname(db, p2.id, 'CapitanoT2', t0);
    await setUserNickname(db, p3.id, 'CapitanoT3', t0);

    const rec = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'TRES01:1:1750000000000',
        gameType: 'tressette_perdere',
        luckContext: { tressetteTargetScore: 71 },
        humans: [
          {
            accountUserId: p1.id,
            rank: 1,
            isWinner: true,
            tressette: {
              handsPlayed: 6,
              pointsTotal: 18,
              cappottiMade: 1,
              cappottiSuffered: 0,
              isLast: false,
            },
            badges: {
              re_dei_pirati: 1,
              sarto: 1,
            },
          },
          {
            accountUserId: p2.id,
            rank: 1,
            isWinner: true,
            tressette: {
              handsPlayed: 6,
              pointsTotal: 18,
              cappottiMade: 0,
              cappottiSuffered: 1,
              isLast: false,
            },
          },
          {
            accountUserId: p3.id,
            rank: 4,
            isWinner: false,
            tressette: {
              handsPlayed: 6,
              pointsTotal: 74,
              cappottiMade: 0,
              cappottiSuffered: 1,
              isLast: true,
            },
          },
        ],
        bots: [{ id: 'bot-adv', rank: 3, elo: 2000 }],
      },
      t0 + 1_000
    );

    assert.equal(rec.recorded, true);
    assert.ok(rec.eloUpdatesByAccount);
    // Ex aequo winners receive identical positive delta; loser drops
    assert.equal(rec.eloUpdatesByAccount![p1.id].delta, rec.eloUpdatesByAccount![p2.id].delta);
    assert.ok(rec.eloUpdatesByAccount![p1.id].delta > 0);
    assert.ok(rec.eloUpdatesByAccount![p3.id].delta < 0);

    // Idempotent replay does not double-count
    const replay = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'TRES01:1:1750000000000',
        gameType: 'tressette_perdere',
        humans: [
          {
            accountUserId: p1.id,
            rank: 1,
            isWinner: true,
            tressette: { handsPlayed: 6, pointsTotal: 18, cappottiMade: 1, cappottiSuffered: 0, isLast: false },
          },
        ],
        bots: [{ id: 'bot-adv', rank: 2, elo: 2000 }],
      },
      t0 + 2_000
    );
    assert.equal(replay.recorded, false);

    // Profile exposes Tressette stats cleanly while Bisca remains at 0 games
    const profile1 = await getPlayerProfile(db, p1.id);
    assert.ok(profile1);
    const tresSec1 = profile1!.games.tressette_perdere;
    const biscaSec1 = profile1!.games.bisca;
    assert.equal(biscaSec1?.online.gamesPlayed, 0);
    assert.equal(tresSec1?.online.gamesPlayed, 1);
    assert.equal(tresSec1?.online.wins, 1);
    assert.equal(tresSec1?.online.tressette?.handsPlayed, 6);
    assert.equal(tresSec1?.online.tressette?.pointsTotal, 18);
    assert.equal(tresSec1?.online.tressette?.avgPointsPerHand, 3);
    assert.equal(tresSec1?.online.tressette?.cappottiMade, 1);
    assert.equal(tresSec1?.online.tressette?.timesLast, 0);

    const profile3 = await getPlayerProfile(db, p3.id);
    const tresSec3 = profile3?.games.tressette_perdere;
    assert.equal(tresSec3?.online.tressette?.cappottiSuffered, 1);
    assert.equal(tresSec3?.online.tressette?.timesLast, 1);
    assert.equal(tresSec1?.online.badges.sarto, 1);
    assert.equal(tresSec1?.online.badges.re_dei_pirati, 1);

    // Self entry in getLeaderboard exposes Tressette online badges & supports sorting by badge:<id>
    const tresBoard = await getLeaderboard(db, {
      gameType: 'tressette_perdere',
      sortBy: 'badge:sarto',
      sortDir: 'desc',
      viewerUserId: p1.id,
    });
    assert.equal(tresBoard.selfEntry?.tressette?.badges?.sarto, 1);
  });

  it('keeps pirate titles independent per game while exposing the highest title on AuthUserSummary for homepage', async () => {
    const { db, stats } = createMockD1();
    const admiral = await upsertUserByGoogleSub(db, 'sub-admiral-split', 1000);
    await setUserNickname(db, admiral.id, 'AmmiraglioBisca', 1001);

    // Admiral in Bisca (peak 2250 -> AMM), but only 1400 peak in Tressette (no title!)
    stats.set(`${admiral.id}:bisca`, {
      user_id: admiral.id,
      game_type: 'bisca',
      elo: 2210,
      peak_elo: 2250,
      games_played: 20,
      wins: 14,
      current_win_streak: 2,
      best_win_streak: 5,
      bisca_rounds_played: 100,
      bisca_exact_bids: 70,
      bisca_lives_lost: 20,
      updated_at: 2000,
    });
    stats.set(`${admiral.id}:tressette_perdere`, {
      user_id: admiral.id,
      game_type: 'tressette_perdere',
      elo: 1380,
      peak_elo: 1400,
      games_played: 5,
      wins: 2,
      current_win_streak: 0,
      best_win_streak: 2,
      bisca_rounds_played: 0,
      bisca_exact_bids: 0,
      bisca_lives_lost: 0,
      updated_at: 2000,
    });

    const token = await createSession(db, admiral.id, 3000);
    const resolved = await resolveSessionUser(db, token, 3001);
    assert.ok(resolved);
    // Homepage summary displays highest title across all games (AMM)
    assert.equal(resolved.titleCode, 'AMM');
    // Per-game titles map is strictly independent: AMM in Bisca, absent in Tressette
    assert.deepEqual(resolved.titlesByGame, { bisca: 'AMM' });
    assert.equal(resolved.titlesByGame?.tressette_perdere, undefined);

    const byGame = await getLifetimeTitlesByGameForUserIds(db, [admiral.id]);
    assert.deepEqual(byGame[admiral.id], { bisca: 'AMM' });

    const biscaTitles = await getLifetimeTitlesForUserIds(db, [admiral.id], 'bisca');
    const tressetteTitles = await getLifetimeTitlesForUserIds(db, [admiral.id], 'tressette_perdere');
    assert.equal(biscaTitles[admiral.id], 'AMM');
    assert.equal(tressetteTitles[admiral.id], undefined);
  });

  it('tracks lightweight D1 online/offline presence for friends via /api/me/presence, 6m window, and logout', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db } = createMockD1();
    const env = { DB: db, GOOGLE_CLIENT_ID: '1234567890-test.apps.googleusercontent.com' } as WorkerEnv;
    const base = 'https://worker.biscahub.test';

    const t0 = 1_750_000_000_000;
    const origNow = Date.now;
    Date.now = () => t0;
    try {
      const alice = await upsertUserByGoogleSub(db, 'sub_pres_alice', t0);
      const bob = await upsertUserByGoogleSub(db, 'sub_pres_bob', t0);
      await setUserNickname(db, alice.id, 'AliceSea', t0);
      await setUserNickname(db, bob.id, 'BobPort', t0);
      const aliceSession = await createSession(db, alice.id, t0);
      const bobSession = await createSession(db, bob.id, t0);

      // Become friends
      await handleAccountHttpRequest(
        new Request(`${base}/api/friends/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceSession}` },
          body: JSON.stringify({ targetUserId: bob.id }),
        }),
        new URL(`${base}/api/friends/request`),
        env,
        {}
      );
      await handleAccountHttpRequest(
        new Request(`${base}/api/friends/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobSession}` },
          body: JSON.stringify({ targetUserId: alice.id }),
        }),
        new URL(`${base}/api/friends/request`),
        env,
        {}
      );

      // 1. Default offline
      const checkFriends = async () => {
        const res = await handleAccountHttpRequest(
          new Request(`${base}/api/friends`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${aliceSession}` },
          }),
          new URL(`${base}/api/friends`),
          env,
          {}
        );
        assert.equal(res?.status, 200);
        return (await res!.json()) as { friends: Array<{ userId: string; isOnline?: boolean }> };
      };
      assert.equal((await checkFriends()).friends[0].isOnline, false);

      // 2. Bob pings online
      const pingOnline = await handleAccountHttpRequest(
        new Request(`${base}/api/me/presence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobSession}` },
          body: JSON.stringify({ status: 'online' }),
        }),
        new URL(`${base}/api/me/presence`),
        env,
        {}
      );
      assert.equal(pingOnline?.status, 200);
      assert.deepEqual(await pingOnline!.json(), { ok: true, isOnline: true });
      assert.equal((await checkFriends()).friends[0].isOnline, true);

      // 3. Within 360s window still online; past 360s expires to offline
      Date.now = () => t0 + 359_000;
      assert.equal((await checkFriends()).friends[0].isOnline, true);
      Date.now = () => t0 + 361_000;
      assert.equal((await checkFriends()).friends[0].isOnline, false);

      // 4. Online again, then explicit offline turns it off immediately
      Date.now = () => t0 + 370_000;
      await handleAccountHttpRequest(
        new Request(`${base}/api/me/presence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobSession}` },
          body: JSON.stringify({ status: 'online' }),
        }),
        new URL(`${base}/api/me/presence`),
        env,
        {}
      );
      assert.equal((await checkFriends()).friends[0].isOnline, true);

      const pingOffline = await handleAccountHttpRequest(
        new Request(`${base}/api/me/presence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobSession}` },
          body: JSON.stringify({ status: 'offline' }),
        }),
        new URL(`${base}/api/me/presence`),
        env,
        {}
      );
      assert.equal(pingOffline?.status, 200);
      assert.deepEqual(await pingOffline!.json(), { ok: true, isOnline: false });
      assert.equal((await checkFriends()).friends[0].isOnline, false);

      // 5. Logout also clears online flag immediately
      await handleAccountHttpRequest(
        new Request(`${base}/api/me/presence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobSession}` },
          body: JSON.stringify({ status: 'online' }),
        }),
        new URL(`${base}/api/me/presence`),
        env,
        {}
      );
      assert.equal((await checkFriends()).friends[0].isOnline, true);

      await handleAccountHttpRequest(
        new Request(`${base}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bobSession}` },
        }),
        new URL(`${base}/api/auth/logout`),
        env,
        {}
      );
      assert.equal((await checkFriends()).friends[0].isOnline, false);
    } finally {
      Date.now = origNow;
    }
  });

  it('recordRankedOnlineMatch applies half last-place ELO loss without incrementing games_played on solo abandon penalty', async () => {
    const { db, stats } = createMockD1();
    const now = 1_750_000_000_000;
    const pirate = await upsertUserByGoogleSub(db, 'sub_solo_abandon_1', now);
    await setUserNickname(db, pirate.id, 'CorsaroFuga', now);
    stats.set(`${pirate.id}:bisca`, {
      user_id: pirate.id,
      game_type: 'bisca',
      elo: 2000,
      peak_elo: 2000,
      games_played: 25,
      wins: 12,
      current_win_streak: 4,
      best_win_streak: 5,
      bisca_rounds_played: 100,
      bisca_exact_bids: 60,
      bisca_lives_lost: 50,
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

    // Reference full last-place loss against 3 Avanzato (2000) bots on a second identical account
    const refPirate = await upsertUserByGoogleSub(db, 'sub_solo_abandon_ref', now);
    await setUserNickname(db, refPirate.id, 'CorsaroRef', now);
    stats.set(`${refPirate.id}:bisca`, {
      ...stats.get(`${pirate.id}:bisca`)!,
      user_id: refPirate.id,
    });

    const fullRes = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'ROOM1:1:1000',
        gameType: 'bisca',
        humans: [{ accountUserId: refPirate.id, rank: 4, isWinner: false }],
        bots: [
          { id: 'b1', rank: 1, elo: 2000 },
          { id: 'b2', rank: 2, elo: 2000 },
          { id: 'b3', rank: 3, elo: 2000 },
        ],
      },
      now + 1000
    );
    assert.equal(fullRes.recorded, true);
    const fullDelta = fullRes.eloUpdatesByAccount![refPirate.id].delta;
    assert.ok(fullDelta < 0, `expected negative full delta, got ${fullDelta}`);

    const halfRes = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'ROOM2:1:1000',
        gameType: 'bisca',
        humans: [{ accountUserId: pirate.id, rank: 4, isWinner: false }],
        bots: [
          { id: 'b1', rank: 1, elo: 2000 },
          { id: 'b2', rank: 2, elo: 2000 },
          { id: 'b3', rank: 3, elo: 2000 },
        ],
        eloLossScale: 0.5,
        skipGamesPlayed: true,
      },
      now + 2000
    );
    assert.equal(halfRes.recorded, true);
    const halfDelta = halfRes.eloUpdatesByAccount![pirate.id].delta;
    assert.equal(halfDelta, -Math.max(1, Math.round(Math.abs(fullDelta) * 0.5)));

    const after = stats.get(`${pirate.id}:bisca`)!;
    assert.equal(after.elo, 2000 + halfDelta);
    assert.equal(after.games_played, 25, 'skipGamesPlayed must not increment games_played');
    assert.equal(after.current_win_streak, 0, 'abandoning must reset current win streak');
    const histRows = await db
      .prepare('SELECT game_type, elo, delta, recorded_at FROM user_elo_history WHERE user_id = ? AND game_type = ?')
      .bind(pirate.id, 'bisca')
      .all<{ delta: number; elo: number }>();
    assert.equal(histRows.results?.[0]?.delta, halfDelta);
    assert.equal(histRows.results?.[0]?.elo, 2000 + halfDelta);

    // Idempotency: recording the same matchKey a second time is ignored
    const dup = await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'ROOM2:1:1000',
        gameType: 'bisca',
        humans: [{ accountUserId: pirate.id, rank: 4, isWinner: false }],
        bots: [
          { id: 'b1', rank: 1, elo: 2000 },
          { id: 'b2', rank: 2, elo: 2000 },
          { id: 'b3', rank: 3, elo: 2000 },
        ],
        eloLossScale: 0.5,
        skipGamesPlayed: true,
      },
      now + 3000
    );
    assert.equal(dup.recorded, false);
  });

  it('tracks Briscola timesLast online and offline using shared per-game column without affecting Tressette', async () => {
    const { db } = createMockD1();
    const now = 1_750_000_000_000;
    const pirate = await upsertUserByGoogleSub(db, 'sub_briscola_last', now);
    await setUserNickname(db, pirate.id, 'CapBriscola', now);

    await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'BRIS:1:1',
        gameType: 'briscola_chiamata',
        humans: [
          {
            accountUserId: pirate.id,
            rank: 5,
            isWinner: false,
            briscola: {
              auctionsWon: 2,
              auctionsSucceeded: 1,
              auctionBidSum: 145,
              timesPartner: 1,
              soloWins: 0,
              isLast: true,
            },
          },
        ],
        bots: [
          { id: 'b1', rank: 1, elo: 2000 },
          { id: 'b2', rank: 2, elo: 2000 },
          { id: 'b3', rank: 3, elo: 2000 },
          { id: 'b4', rank: 4, elo: 2000 },
        ],
      },
      now + 100
    );

    await recordRankedOnlineMatch(
      db,
      {
        matchKey: 'BRIS:2:1',
        gameType: 'briscola_chiamata',
        humans: [
          {
            accountUserId: pirate.id,
            rank: 2,
            isWinner: false,
            briscola: {
              auctionsWon: 1,
              auctionsSucceeded: 0,
              auctionBidSum: 72,
              timesPartner: 0,
              soloWins: 0,
              isLast: false,
            },
          },
        ],
        bots: [
          { id: 'b1', rank: 1, elo: 2000 },
          { id: 'b2', rank: 3, elo: 2000 },
          { id: 'b3', rank: 4, elo: 2000 },
          { id: 'b4', rank: 5, elo: 2000 },
        ],
      },
      now + 200
    );

    await recordOfflineMatchStats(
      db,
      pirate.id,
      {
        gameType: 'briscola_chiamata',
        botDifficulty: 'principiante',
        won: false,
        briscola: {
          auctionsWon: 1,
          auctionsSucceeded: 0,
          auctionBidSum: 75,
          timesPartner: 1,
          soloWins: 0,
          isLast: true,
        },
      },
      now + 300
    );

    await recordOfflineMatchStats(
      db,
      pirate.id,
      {
        gameType: 'briscola_chiamata',
        botDifficulty: 'principiante',
        won: true,
        briscola: {
          auctionsWon: 1,
          auctionsSucceeded: 1,
          auctionBidSum: 65,
          timesPartner: 0,
          soloWins: 0,
          isLast: false,
        },
      },
      now + 400
    );

    const profile = await getPlayerProfile(db, pirate.id, pirate.id);
    assert.ok(profile);
    assert.equal(profile.games.briscola_chiamata.online.briscola?.timesLast, 1);
    assert.equal(profile.games.briscola_chiamata.online.briscola?.auctionsWon, 3);
    assert.equal(
      profile.games.briscola_chiamata.offlineByDifficulty.principiante.briscola?.timesLast,
      1
    );
    assert.equal(
      profile.games.briscola_chiamata.offlineByDifficulty.principiante.briscola?.avgAuctionBid,
      70
    );
    assert.equal(profile.games.tressette_perdere.online.tressette?.timesLast, 0);
    assert.equal(
      profile.games.tressette_perdere.offlineByDifficulty.principiante.tressette?.timesLast,
      0
    );
  });

  it('supports pirate avatar selection, 3/24h quota, no-op repeat, profile/friends exposure, and excludes it from leaderboard', async () => {
    resetAccountHttpRateLimitsForTest();
    const { db, profileRules } = createMockD1();
    const env = { DB: db } as unknown as WorkerEnv;
    const t0 = Date.now();

    const u1 = await upsertUserByGoogleSub(db, 'sub-avatar-1', t0);
    await setUserNickname(db, u1.id, 'CapitanKraken', t0);
    const s1 = await createSession(db, u1.id, t0);

    const u2 = await upsertUserByGoogleSub(db, 'sub-avatar-2', t0);
    await setUserNickname(db, u2.id, 'MozzoPiero', t0);
    const s2 = await createSession(db, u2.id, t0);

    const postAvatar = async (avatarId: unknown) => {
      const req = new Request('https://api.biscahub.test/api/me/avatar', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Account-Token': s1,
          Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ avatarId }),
      });
      return (await handleAccountHttpRequest(req, new URL(req.url), env, {}))!;
    };

    // 1. Invalid avatar ID -> 400
    const invalidRes = await postAvatar('not_a_real_avatar');
    assert.equal(invalidRes.status, 400);

    // 2. First valid avatar succeeds
    const r1 = await postAvatar('kraken');
    assert.equal(r1.status, 200);
    const body1 = (await r1.json()) as { user: { avatarId: string | null; avatarChangesRemaining24h: number } };
    assert.equal(body1.user.avatarId, 'kraken');
    assert.equal(body1.user.avatarChangesRemaining24h, 2);

    // 3. Repeating same avatar is a no-op and does not spend quota
    const rRepeat = await postAvatar('kraken');
    assert.equal(rRepeat.status, 200);
    const bodyRepeat = (await rRepeat.json()) as { user: { avatarId: string | null; avatarChangesRemaining24h: number } };
    assert.equal(bodyRepeat.user.avatarId, 'kraken');
    assert.equal(bodyRepeat.user.avatarChangesRemaining24h, 2);

    // 4. Two more distinct changes hit the 3/24h cap
    const r2 = await postAvatar('cotton_parrot');
    assert.equal(r2.status, 200);
    const r3 = await postAvatar('gatto_barile');
    assert.equal(r3.status, 200);
    const body3 = (await r3.json()) as { user: { avatarId: string | null; avatarChangesRemaining24h: number } };
    assert.equal(body3.user.avatarId, 'gatto_barile');
    assert.equal(body3.user.avatarChangesRemaining24h, 0);

    // 5. Fourth distinct change within 24h -> 429 AVATAR_COOLDOWN with nextAllowedAt
    const r4 = await postAvatar('all_beers');
    assert.equal(r4.status, 429);
    const err4 = (await r4.json()) as { code: string; nextAllowedAt?: number };
    assert.equal(err4.code, 'AVATAR_COOLDOWN');
    assert.equal(typeof err4.nextAllowedAt, 'number');

    // 6. Exposed in /api/me & /api/profile/:id & /api/friends
    const meReq = new Request('https://api.biscahub.test/api/me', {
      method: 'GET',
      headers: { 'X-Account-Token': s1, Origin: 'http://localhost:3000' },
    });
    const meRes = (await handleAccountHttpRequest(meReq, new URL(meReq.url), env, {}))!;
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as { user: { avatarId: string | null } };
    assert.equal(meBody.user.avatarId, 'gatto_barile');

    const profile = await getPlayerProfile(db, u1.id, u2.id);
    assert.ok(profile);
    assert.equal(profile.user.avatarId, 'gatto_barile');

    const frReqObj = new Request('https://api.biscahub.test/api/friends/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Account-Token': s1,
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ targetUserId: u2.id }),
    });
    const frReq = (await handleAccountHttpRequest(frReqObj, new URL(frReqObj.url), env, {}))!;
    assert.equal(frReq.status, 200);
    const frListReq = new Request('https://api.biscahub.test/api/friends', {
      method: 'GET',
      headers: { 'X-Account-Token': s2, Origin: 'http://localhost:3000' },
    });
    const frListRes = (await handleAccountHttpRequest(frListReq, new URL(frListReq.url), env, {}))!;
    assert.equal(frListRes.status, 200);
    const frList = (await frListRes.json()) as { incomingRequests: Array<{ userId: string; avatarId?: string | null }> };
    assert.equal(frList.incomingRequests[0]?.userId, u1.id);
    assert.equal(frList.incomingRequests[0]?.avatarId, 'gatto_barile');

    // 7. Leaderboard entries must NOT include avatarId
    const lb = await getLeaderboard(db, 'bisca', 'elo', 'desc', u1.id);
    assert.ok(!('avatarId' in (lb.selfEntry ?? {})));
    for (const entry of lb.entries) {
      assert.ok(!('avatarId' in entry));
    }

    // 8. After 24h window passes, changing avatar succeeds again
    const { setUserAvatar } = await import('./accountStore');
    const after24h = Date.now() + 24 * 60 * 60 * 1000 + 5_000;
    const unlocked = await setUserAvatar(db, u1.id, 'white_crab', after24h);
    assert.equal(unlocked.ok, true);
    if (unlocked.ok) {
      assert.equal(unlocked.user.avatarId, 'white_crab');
    }

    // 9. Creator account gets unlimited avatar changes with zero 24h cooldown
    profileRules.push({ google_sub: 'sub-avatar-creator', rule_id: CREATOR_RULE_ID, enabled: 1 });
    const creator = await upsertUserByGoogleSub(db, 'sub-avatar-creator', t0);
    await setUserNickname(db, creator.id, 'CreatorClod', t0);
    const creatorSession = await createSession(db, creator.id, t0);
    for (const id of ['kraken', 'cotton_parrot', 'piero_pigeon', 'gatto_barile', 'all_beers'] as const) {
      const req = new Request('https://api.biscahub.test/api/me/avatar', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Account-Token': creatorSession,
          Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ avatarId: id }),
      });
      const res = (await handleAccountHttpRequest(req, new URL(req.url), env, {}))!;
      assert.equal(res.status, 200, `Creator should be allowed to switch to ${id}`);
      const payload = (await res.json()) as {
        user: { avatarId: string | null; avatarChangesRemaining24h: number; nextAvatarChangeAt: number | null };
      };
      assert.equal(payload.user.avatarId, id);
      assert.equal(payload.user.avatarChangesRemaining24h, 3);
      assert.equal(payload.user.nextAvatarChangeAt, null);
    }
  });
});
