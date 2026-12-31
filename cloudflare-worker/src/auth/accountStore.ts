import type { BotDifficulty } from '../../../src/games/bisca/biscaEngine';
import {
  getHighestPirateTitleCode,
  getLifetimePirateTitle,
  getPirateTitleByCode,
  type PirateTitleCode,
} from '../../../src/games/elo';
import { ALL_GAME_TYPES, isGameType, type GameType } from '../../../src/games/gameTypes';
import {
  AVATAR_CHANGE_MAX_PER_24H,
  AVATAR_CHANGE_WINDOW_MS,
  INITIAL_ELO,
  isSpecialRuleId,
  isValidAvatarId,
  LEADERBOARD_MIN_GAMES,
  LEADERBOARD_SORT_FIELDS,
  NICKNAME_CHANGE_COOLDOWN_DAYS,
  NICKNAME_CHANGE_COOLDOWN_MS,
  normalizeNicknameKey,
  validateNickname,
  type AuthUserSummary,
  type AvatarId,
  type BiscaStatsDetails,
  type BriscolaStatsDetails,
  type CreatorBeerLedgerResponse,
  type CreatorPublicIdentity,
  type EloHistoryPoint,
  type FriendEntry,
  type FriendsListResponse,
  type FriendshipStatus,
  type GameOfflineDifficultyStats,
  type GameOnlineStatsSummary,
  type HomepageCrewCardId,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type PlayerGameProfileSection,
  type PlayerProfileResponse,
  type SpecialRuleId,
  type TressetteStatsDetails,
} from '../../../src/services/accountProtocol';
import { generateSecureAccountToken, sha256Hex } from './googleAuth';

export const CREATOR_RULE_ID = 'creator';
export const HOMEPAGE_CREW_RULE_IDS: Readonly<Record<HomepageCrewCardId, string>> = {
  clod: 'crew_clod',
  maurisio: 'crew_maurisio',
  balu: 'crew_balu',
  tortyuga: 'crew_tortyuga',
  serpippiente: 'crew_serpippiente',
};
export const CREATOR_BEER_MAX_CLICKS_24H = 3;
export const CREATOR_BEER_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PUSH_TOKENS_PER_USER = 5;
const MAX_PROFILE_ELO_HISTORY_PER_GAME = 1000;

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000; // Refresh last_used_at at most hourly
const EXCHANGE_CODE_TTL_MS = 60 * 1000; // 60 seconds single-use
const BOT_DIFFICULTIES: readonly BotDifficulty[] = [
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
];

interface UserRow {
  id: string;
  google_sub: string;
  nickname: string | null;
  nickname_key: string | null;
  nickname_changed_at: number | null;
  avatar_id?: string | null;
  avatar_change_timestamps?: string | null;
  created_at: number;
  updated_at: number;
}

interface GameStatsRow {
  user_id: string;
  game_type: string;
  elo: number;
  peak_elo?: number | null;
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

interface OfflineStatsRow extends Omit<GameStatsRow, 'elo' | 'peak_elo'> {
  bot_difficulty: string;
}

interface BadgeRow {
  user_id: string;
  game_type: string;
  mode: string;
  badge_id: string;
  count: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return round1((numerator / denominator) * 100);
}

function computeNextNicknameChangeAt(row: Pick<UserRow, 'nickname' | 'nickname_changed_at'>): number | null {
  if (!row.nickname || !row.nickname_changed_at) return null;
  return row.nickname_changed_at + NICKNAME_CHANGE_COOLDOWN_MS;
}

function resolveEffectivePeakElo(row?: Pick<GameStatsRow, 'elo' | 'peak_elo'> | null): number {
  const curElo =
    typeof row?.elo === 'number' && Number.isFinite(row.elo) ? Math.round(row.elo) : INITIAL_ELO;
  const storedPeak =
    typeof row?.peak_elo === 'number' && Number.isFinite(row.peak_elo)
      ? Math.round(row.peak_elo)
      : curElo;
  return Math.max(INITIAL_ELO, curElo, storedPeak);
}

function parseAvatarChangeQuota(
  raw: string | null | undefined,
  nowMs: number = Date.now()
): { recent: number[]; remaining24h: number; nextAllowedAt: number | null } {
  const cutoff = nowMs - AVATAR_CHANGE_WINDOW_MS;
  let parsed: number[] = [];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        parsed = arr
          .map((v) => Number(v))
          .filter((v) => Number.isFinite(v) && v > cutoff && v <= nowMs + 60_000)
          .sort((a, b) => a - b);
      }
    } catch {
      parsed = [];
    }
  }
  const remaining24h = Math.max(0, AVATAR_CHANGE_MAX_PER_24H - parsed.length);
  const nextAllowedAt =
    remaining24h === 0 && parsed.length > 0
      ? parsed[0] + AVATAR_CHANGE_WINDOW_MS
      : null;
  return { recent: parsed, remaining24h, nextAllowedAt };
}

function toAuthUserSummary(
  row: UserRow,
  specialRules: SpecialRuleId[],
  isCreator: boolean = false,
  titleCode: PirateTitleCode | null = null,
  titlesByGame?: Partial<Record<GameType, PirateTitleCode>>,
  nowMs: number = Date.now()
): AuthUserSummary {
  const hasPerGameTitles = Boolean(titlesByGame && Object.keys(titlesByGame).length > 0);
  const avatarId = isValidAvatarId(row.avatar_id) ? row.avatar_id : null;
  const avatarQuota = parseAvatarChangeQuota(row.avatar_change_timestamps, nowMs);
  return {
    id: row.id,
    nickname: row.nickname,
    nicknameChangedAt: row.nickname_changed_at,
    nextNicknameChangeAt: computeNextNicknameChangeAt(row),
    needsNickname: !row.nickname,
    specialRules,
    ...(isCreator ? { isCreator: true } : {}),
    ...(titleCode ? { titleCode } : {}),
    ...(hasPerGameTitles ? { titlesByGame } : {}),
    ...(avatarId ? { avatarId } : {}),
    avatarChangesRemaining24h: isCreator ? AVATAR_CHANGE_MAX_PER_24H : avatarQuota.remaining24h,
    nextAvatarChangeAt: isCreator ? null : avatarQuota.nextAllowedAt,
    createdAt: row.created_at,
  };
}

function buildBiscaDetails(row?: Pick<GameStatsRow, 'games_played' | 'bisca_rounds_played' | 'bisca_exact_bids' | 'bisca_lives_lost'>): BiscaStatsDetails {
  const rounds = row?.bisca_rounds_played ?? 0;
  const exact = row?.bisca_exact_bids ?? 0;
  const livesLost = row?.bisca_lives_lost ?? 0;
  const games = row?.games_played ?? 0;
  return {
    roundsPlayed: rounds,
    exactBids: exact,
    exactBidRate: pct(exact, rounds),
    livesLost,
    livesLostPerGame: games > 0 ? round1(livesLost / games) : 0,
  };
}

function buildTressetteDetails(row?: Pick<GameStatsRow, 'tressette_hands_played' | 'tressette_points_total' | 'tressette_cappotti_made' | 'tressette_cappotti_suffered' | 'tressette_times_last'>): TressetteStatsDetails {
  const hands = row?.tressette_hands_played ?? 0;
  const pts = row?.tressette_points_total ?? 0;
  return {
    handsPlayed: hands,
    pointsTotal: pts,
    avgPointsPerHand: hands > 0 ? round1(pts / hands) : 0,
    cappottiMade: row?.tressette_cappotti_made ?? 0,
    cappottiSuffered: row?.tressette_cappotti_suffered ?? 0,
    timesLast: row?.tressette_times_last ?? 0,
  };
}

function buildBriscolaDetails(row?: Pick<GameStatsRow, 'briscola_auctions_won' | 'briscola_auctions_succeeded' | 'briscola_auction_bid_sum' | 'briscola_times_partner' | 'briscola_solo_wins' | 'tressette_times_last'>): BriscolaStatsDetails {
  const won = row?.briscola_auctions_won ?? 0;
  const ok = row?.briscola_auctions_succeeded ?? 0;
  const bidSum = row?.briscola_auction_bid_sum ?? 0;
  return {
    auctionsWon: won,
    auctionsSucceeded: ok,
    auctionSuccessRate: pct(ok, won),
    avgAuctionBid: won > 0 ? round1(bidSum / won) : 0,
    timesPartner: row?.briscola_times_partner ?? 0,
    soloWins: row?.briscola_solo_wins ?? 0,
    timesLast: row?.tressette_times_last ?? 0,
  };
}

export async function getProfileFlagsForGoogleSub(
  db: D1Database,
  googleSub: string
): Promise<{ specialRules: SpecialRuleId[]; isCreator: boolean }> {
  const result = await db
    .prepare('SELECT rule_id FROM profile_special_rules WHERE google_sub = ? AND enabled = 1')
    .bind(googleSub)
    .all<{ rule_id: string }>();
  const specialRules: SpecialRuleId[] = [];
  let isCreator = false;
  for (const row of result.results ?? []) {
    if (row.rule_id === CREATOR_RULE_ID) {
      isCreator = true;
    } else if (isSpecialRuleId(row.rule_id)) {
      specialRules.push(row.rule_id);
    }
  }
  return { specialRules, isCreator };
}

export async function getSpecialRulesForGoogleSub(
  db: D1Database,
  googleSub: string
): Promise<SpecialRuleId[]> {
  const { specialRules } = await getProfileFlagsForGoogleSub(db, googleSub);
  return specialRules;
}

export async function getCreatorUserIds(
  db: D1Database,
  userIds: readonly string[]
): Promise<Set<string>> {
  const allowedSet = new Set(
    userIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
  );
  if (allowedSet.size === 0) return new Set();
  // Query all enabled creator IDs directly (1 bind param) and intersect in JS so
  // large leaderboards/friend lists never hit Cloudflare D1's 100-variable SQL limit.
  const result = await db
    .prepare(
      `SELECT DISTINCT u.id AS user_id
       FROM users u
       JOIN profile_special_rules r ON r.google_sub = u.google_sub
       WHERE r.enabled = 1 AND r.rule_id = ?`
    )
    .bind(CREATOR_RULE_ID)
    .all<{ user_id: string }>();
  const matched = new Set<string>();
  for (const row of result.results ?? []) {
    if (allowedSet.has(row.user_id)) {
      matched.add(row.user_id);
    }
  }
  return matched;
}

async function getPublicIdentityByRuleId(
  db: D1Database,
  ruleId: string
): Promise<CreatorPublicIdentity | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.nickname
       FROM users u
       JOIN profile_special_rules r ON r.google_sub = u.google_sub
       WHERE r.rule_id = ? AND r.enabled = 1 AND u.nickname IS NOT NULL
       ORDER BY u.created_at ASC
       LIMIT 1`
    )
    .bind(ruleId)
    .first<{ id: string; nickname: string }>();
  if (!row || !row.nickname) return null;
  return { userId: row.id, nickname: row.nickname };
}

export async function getPublicCreatorIdentity(
  db: D1Database
): Promise<CreatorPublicIdentity | null> {
  return getPublicIdentityByRuleId(db, CREATOR_RULE_ID);
}

export async function getPublicPerpetualIvanIdentity(
  db: D1Database
): Promise<CreatorPublicIdentity | null> {
  return getPublicIdentityByRuleId(db, 'legge_ivan_perpetua');
}

export async function getPublicHomepageCrewIdentities(
  db: D1Database
): Promise<Partial<Record<HomepageCrewCardId, CreatorPublicIdentity>>> {
  const ruleEntries = Object.entries(HOMEPAGE_CREW_RULE_IDS) as Array<[HomepageCrewCardId, string]>;
  const ruleIdToCardId = new Map<string, HomepageCrewCardId>(
    ruleEntries.map(([cardId, ruleId]) => [ruleId, cardId])
  );
  const allRuleIds = [CREATOR_RULE_ID, ...ruleEntries.map(([, ruleId]) => ruleId)];
  const placeholders = allRuleIds.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `SELECT r.rule_id, u.id, u.nickname
       FROM users u
       JOIN profile_special_rules r ON r.google_sub = u.google_sub
       WHERE r.enabled = 1
         AND r.rule_id IN (${placeholders})
         AND u.nickname IS NOT NULL
       ORDER BY u.created_at ASC`
    )
    .bind(...allRuleIds)
    .all<{ rule_id: string; id: string; nickname: string }>();

  const out: Partial<Record<HomepageCrewCardId, CreatorPublicIdentity>> = {};
  let creatorFallback: CreatorPublicIdentity | null = null;
  for (const row of res.results ?? []) {
    if (!row.nickname) continue;
    if (row.rule_id === CREATOR_RULE_ID) {
      if (!creatorFallback) {
        creatorFallback = { userId: row.id, nickname: row.nickname };
      }
      continue;
    }
    const cardId = ruleIdToCardId.get(row.rule_id);
    if (cardId && !out[cardId]) {
      out[cardId] = { userId: row.id, nickname: row.nickname };
    }
  }
  if (!out.clod && creatorFallback) {
    out.clod = creatorFallback;
  }
  return out;
}

export async function getSpecialRulesForUserIds(
  db: D1Database,
  userIds: readonly string[]
): Promise<Record<string, SpecialRuleId[]>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return {};
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const result = await db
    .prepare(
      `SELECT u.id AS user_id, r.rule_id
       FROM users u
       JOIN profile_special_rules r ON r.google_sub = u.google_sub
       WHERE r.enabled = 1 AND u.id IN (${placeholders})`
    )
    .bind(...uniqueIds)
    .all<{ user_id: string; rule_id: string }>();
  const out: Record<string, SpecialRuleId[]> = {};
  for (const row of result.results ?? []) {
    if (!isSpecialRuleId(row.rule_id)) continue;
    const list = out[row.user_id] ?? [];
    if (!list.includes(row.rule_id)) {
      list.push(row.rule_id);
    }
    out[row.user_id] = list;
  }
  return out;
}

function pickHighestTitleCodeFromMap(
  map: Partial<Record<GameType, PirateTitleCode>> | undefined
): PirateTitleCode | null {
  if (!map) return null;
  let best: PirateTitleCode | null = null;
  let bestMinElo = -1;
  for (const code of Object.values(map)) {
    if (!code) continue;
    const minElo = getPirateTitleByCode(code)?.minElo ?? 0;
    if (minElo > bestMinElo) {
      bestMinElo = minElo;
      best = code;
    }
  }
  return best;
}

/**
 * Resolves independent permanent lifetime pirate titles (F7/AMM/IMP/GDR) per game for a batch of users.
 * Safely falls back to current `elo` if migration 0002 (`peak_elo`) has not been applied yet.
 */
export async function getLifetimeTitlesByGameForUserIds(
  db: D1Database,
  userIds: readonly string[]
): Promise<Record<string, Partial<Record<GameType, PirateTitleCode>>>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return {};
  const placeholders = uniqueIds.map(() => '?').join(', ');
  let rows: Array<{
    user_id: string;
    game_type?: string;
    elo: number;
    peak_elo?: number | null;
  }> = [];
  try {
    const res = await db
      .prepare(
        `SELECT user_id, game_type, elo, peak_elo FROM user_game_stats WHERE user_id IN (${placeholders})`
      )
      .bind(...uniqueIds)
      .all<{ user_id: string; game_type: string; elo: number; peak_elo?: number | null }>();
    rows = res.results ?? [];
  } catch {
    try {
      const fallback = await db
        .prepare(
          `SELECT user_id, game_type, elo FROM user_game_stats WHERE user_id IN (${placeholders})`
        )
        .bind(...uniqueIds)
        .all<{ user_id: string; game_type: string; elo: number }>();
      rows = fallback.results ?? [];
    } catch {
      rows = [];
    }
  }
  const out: Record<string, Partial<Record<GameType, PirateTitleCode>>> = {};
  for (const row of rows) {
    if (!row.game_type || !isGameType(row.game_type)) continue;
    const title = getLifetimePirateTitle(resolveEffectivePeakElo(row));
    if (!title) continue;
    const existing = out[row.user_id] ?? {};
    existing[row.game_type] = title.code;
    out[row.user_id] = existing;
  }
  return out;
}

/**
 * Resolves permanent lifetime pirate titles for a batch of users.
 * When `gameType` is provided, returns ONLY the title earned in that specific game.
 * When omitted, returns the highest title unlocked across all games.
 */
export async function getLifetimeTitlesForUserIds(
  db: D1Database,
  userIds: readonly string[],
  gameType?: GameType
): Promise<Record<string, PirateTitleCode>> {
  const byGame = await getLifetimeTitlesByGameForUserIds(db, userIds);
  const out: Record<string, PirateTitleCode> = {};
  for (const [uid, map] of Object.entries(byGame)) {
    const code = gameType ? (map[gameType] ?? null) : pickHighestTitleCodeFromMap(map);
    if (code) {
      out[uid] = code;
    }
  }
  return out;
}

export async function getLifetimeTitleSummaryForUserId(
  db: D1Database,
  userId: string
): Promise<{
  highestTitleCode: PirateTitleCode | null;
  titlesByGame: Partial<Record<GameType, PirateTitleCode>>;
}> {
  const byGame = await getLifetimeTitlesByGameForUserIds(db, [userId]);
  const titlesByGame = byGame[userId] ?? {};
  return {
    highestTitleCode: pickHighestTitleCodeFromMap(titlesByGame),
    titlesByGame,
  };
}

export async function getLifetimeTitleForUserId(
  db: D1Database,
  userId: string,
  gameType?: GameType
): Promise<PirateTitleCode | null> {
  const map = await getLifetimeTitlesForUserIds(db, [userId], gameType);
  return map[userId] ?? null;
}

/**
 * Fetches current ELO and ranked games_played for a batch of verified account userIds
 * for a specific gameType (used for Briscola CALL_CARD ELO-nearest timeout & exact solo abandon preview).
 */
export async function getPlayerRatingSnapshotsForUserIds(
  db: D1Database,
  userIds: readonly string[],
  gameType: GameType
): Promise<Record<string, { elo: number; gamesPlayed: number }>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return {};
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const out: Record<string, { elo: number; gamesPlayed: number }> = {};
  for (const id of uniqueIds) {
    out[id] = { elo: INITIAL_ELO, gamesPlayed: 0 };
  }
  try {
    const res = await db
      .prepare(
        `SELECT user_id, elo, games_played FROM user_game_stats WHERE game_type = ? AND user_id IN (${placeholders})`
      )
      .bind(gameType, ...uniqueIds)
      .all<{ user_id: string; elo: number; games_played: number }>();
    for (const row of res.results ?? []) {
      const elo =
        typeof row.elo === 'number' && Number.isFinite(row.elo)
          ? Math.round(row.elo)
          : INITIAL_ELO;
      const gamesPlayed =
        typeof row.games_played === 'number' && Number.isFinite(row.games_played)
          ? Math.max(0, Math.floor(row.games_played))
          : 0;
      out[row.user_id] = { elo, gamesPlayed };
    }
  } catch {
    // Fallback safely to default INITIAL_ELO / 0 gamesPlayed
  }
  return out;
}

export async function registerUserPushToken(
  db: D1Database,
  userId: string,
  token: string,
  nowMs: number = Date.now()
): Promise<boolean> {
  try {
    await db.batch([
      db
        .prepare('DELETE FROM user_push_tokens WHERE token = ? AND user_id != ?')
        .bind(token, userId),
      db
        .prepare(
          `INSERT INTO user_push_tokens (user_id, token, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(user_id, token) DO UPDATE SET updated_at = excluded.updated_at`
        )
        .bind(userId, token, nowMs),
    ]);
    // Prune stale devices beyond MAX_PUSH_TOKENS_PER_USER
    const existing = await db
      .prepare('SELECT token FROM user_push_tokens WHERE user_id = ? ORDER BY updated_at DESC')
      .bind(userId)
      .all<{ token: string }>();
    const allTokens = existing.results ?? [];
    if (allTokens.length > MAX_PUSH_TOKENS_PER_USER) {
      const toDelete = allTokens.slice(MAX_PUSH_TOKENS_PER_USER);
      await db.batch(
        toDelete.map((row) =>
          db
            .prepare('DELETE FROM user_push_tokens WHERE user_id = ? AND token = ?')
            .bind(userId, row.token)
        )
      );
    }
    return true;
  } catch {
    return false;
  }
}

export async function unregisterUserPushToken(
  db: D1Database,
  userId: string,
  token?: string | null
): Promise<void> {
  try {
    if (token && token.trim().length > 0) {
      await db
        .prepare('DELETE FROM user_push_tokens WHERE user_id = ? AND token = ?')
        .bind(userId, token.trim())
        .run();
    } else {
      await db.prepare('DELETE FROM user_push_tokens WHERE user_id = ?').bind(userId).run();
    }
  } catch {
    // Ignore when table is not yet migrated
  }
}

export async function getUserPushTokens(
  db: D1Database,
  userId: string
): Promise<string[]> {
  try {
    const res = await db
      .prepare('SELECT token FROM user_push_tokens WHERE user_id = ? ORDER BY updated_at DESC')
      .bind(userId)
      .all<{ token: string }>();
    return (res.results ?? []).map((r) => r.token).filter((t) => typeof t === 'string' && t.length > 0);
  } catch {
    return [];
  }
}

export async function removeInvalidUserPushTokens(
  db: D1Database,
  tokens: readonly string[]
): Promise<void> {
  if (tokens.length === 0) return;
  try {
    await db.batch(
      tokens.map((t) => db.prepare('DELETE FROM user_push_tokens WHERE token = ?').bind(t))
    );
  } catch {
    // Ignore when table is not yet migrated
  }
}

export async function recordCreatorBeerClick(
  db: D1Database,
  params: {
    actorKey: string;
    ledgerActorKey?: string;
    userId?: string | null;
    displayName?: string;
    nowMs?: number;
  }
): Promise<{ allowed: boolean; remainingToday: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const cutoff = nowMs - CREATOR_BEER_WINDOW_MS;
  try {
    const countRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM creator_beer_clicks WHERE actor_key = ? AND created_at > ?')
      .bind(params.actorKey, cutoff)
      .first<{ cnt: number }>();
    const recentCount = Number(countRow?.cnt ?? 0);
    if (recentCount >= CREATOR_BEER_MAX_CLICKS_24H) {
      return { allowed: false, remainingToday: 0 };
    }
    const clickId = `beer_${generateSecureAccountToken(12)}`;
    await db.batch([
      db
        .prepare('DELETE FROM creator_beer_clicks WHERE actor_key = ? AND created_at <= ?')
        .bind(params.actorKey, cutoff),
      db
        .prepare('INSERT INTO creator_beer_clicks (id, actor_key, created_at) VALUES (?, ?, ?)')
        .bind(clickId, params.actorKey, nowMs),
    ]);

    const ledgerActorKey = params.ledgerActorKey ?? params.actorKey;
    const displayName = (params.displayName ?? 'Ospite').trim() || 'Ospite';
    const userId = params.userId ?? null;
    try {
      const ledgerId = `ledger_${generateSecureAccountToken(12)}`;
      await db
        .prepare(
          `INSERT INTO creator_beer_ledger (id, actor_key, user_id, display_name, beer_count, first_at, last_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT(actor_key) DO UPDATE SET
             display_name = excluded.display_name,
             user_id = COALESCE(excluded.user_id, creator_beer_ledger.user_id),
             beer_count = creator_beer_ledger.beer_count + 1,
             last_at = excluded.last_at`
        )
        .bind(ledgerId, ledgerActorKey, userId, displayName, nowMs, nowMs)
        .run();
    } catch {
      // Ignore if migration 0003 has not been applied yet
    }

    return {
      allowed: true,
      remainingToday: Math.max(0, CREATOR_BEER_MAX_CLICKS_24H - (recentCount + 1)),
    };
  } catch {
    // Fail closed against spam if table is not yet migrated
    return { allowed: false, remainingToday: 0 };
  }
}

export async function getCreatorBeerLedger(
  db: D1Database
): Promise<CreatorBeerLedgerResponse> {
  try {
    const res = await db
      .prepare(
        `SELECT
           l.actor_key AS actor_key,
           l.user_id AS user_id,
           u.id AS live_user_id,
           COALESCE(u.nickname, l.display_name) AS display_name,
           l.beer_count AS beer_count,
           l.first_at AS first_at,
           l.last_at AS last_at
         FROM creator_beer_ledger l
         LEFT JOIN users u ON l.user_id = u.id
         WHERE l.beer_count > 0
         ORDER BY l.first_at ASC, l.id ASC`
      )
      .all<{
        actor_key: string;
        user_id: string | null;
        live_user_id?: string | null;
        display_name: string;
        beer_count: number;
        first_at: number;
        last_at: number;
      }>();
    const entries = (res.results ?? []).map((row) => ({
      actorKey: row.actor_key,
      displayName: row.display_name,
      count: Math.max(1, Number(row.beer_count) || 1),
      isRegistered: Boolean(row.live_user_id !== undefined ? row.live_user_id : row.user_id),
      firstAt: Number(row.first_at) || 0,
      lastAt: Number(row.last_at) || 0,
    }));
    const totalBeers = entries.reduce((sum, e) => sum + e.count, 0);
    return { entries, totalBeers };
  } catch {
    return { entries: [], totalBeers: 0 };
  }
}

export async function decrementCreatorBeerLedgerEntry(
  db: D1Database,
  actorKey: string
): Promise<CreatorBeerLedgerResponse> {
  const cleanKey = actorKey.trim();
  if (cleanKey.length > 0 && cleanKey.length <= 128) {
    try {
      await db.batch([
        db
          .prepare(
            'UPDATE creator_beer_ledger SET beer_count = beer_count - 1 WHERE actor_key = ?'
          )
          .bind(cleanKey),
        db
          .prepare(
            'DELETE FROM creator_beer_ledger WHERE actor_key = ? AND beer_count <= 0'
          )
          .bind(cleanKey),
      ]);
    } catch {
      // Ignore if migration 0003 has not been applied yet
    }
  }
  return getCreatorBeerLedger(db);
}

export async function upsertUserByGoogleSub(
  db: D1Database,
  googleSub: string,
  nowMs: number = Date.now()
): Promise<AuthUserSummary> {
  const existing = await db
    .prepare('SELECT * FROM users WHERE google_sub = ?')
    .bind(googleSub)
    .first<UserRow>();

  let userRow: UserRow;
  if (existing) {
    userRow = existing;
  } else {
    const userId = `usr_${generateSecureAccountToken(12)}`;
    await db
      .prepare(
        'INSERT INTO users (id, google_sub, nickname, nickname_key, nickname_changed_at, created_at, updated_at) VALUES (?, ?, NULL, NULL, NULL, ?, ?)'
      )
      .bind(userId, googleSub, nowMs, nowMs)
      .run();
    userRow = {
      id: userId,
      google_sub: googleSub,
      nickname: null,
      nickname_key: null,
      nickname_changed_at: null,
      created_at: nowMs,
      updated_at: nowMs,
    };
  }

  const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
    getProfileFlagsForGoogleSub(db, googleSub),
    getLifetimeTitleSummaryForUserId(db, userRow.id),
  ]);
  return toAuthUserSummary(userRow, specialRules, isCreator, highestTitleCode, titlesByGame);
}

export async function createSession(
  db: D1Database,
  userId: string,
  nowMs: number = Date.now()
): Promise<string> {
  const rawToken = generateSecureAccountToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = nowMs + SESSION_TTL_MS;
  await db
    .prepare(
      'INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(tokenHash, userId, nowMs, expiresAt, nowMs)
    .run();
  return rawToken;
}

export async function resolveSessionUser(
  db: D1Database,
  rawToken: string | null | undefined,
  nowMs: number = Date.now()
): Promise<AuthUserSummary | null> {
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at, s.last_used_at AS session_last_used_at
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first<UserRow & { session_expires_at: number; session_last_used_at: number }>();

  if (!row) return null;
  if (row.session_expires_at <= nowMs) {
    await db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }

  if (nowMs - row.session_last_used_at >= SESSION_TOUCH_INTERVAL_MS) {
    await db
      .prepare('UPDATE auth_sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?')
      .bind(nowMs, nowMs + SESSION_TTL_MS, tokenHash)
      .run();
  }

  const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
    getProfileFlagsForGoogleSub(db, row.google_sub),
    getLifetimeTitleSummaryForUserId(db, row.id),
  ]);
  return toAuthUserSummary(row, specialRules, isCreator, highestTitleCode, titlesByGame);
}

export async function revokeSession(db: D1Database, rawToken: string): Promise<void> {
  const tokenHash = await sha256Hex(rawToken);
  await db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function createExchangeCode(
  db: D1Database,
  userId: string,
  nowMs: number = Date.now()
): Promise<string> {
  const rawCode = generateSecureAccountToken(24);
  const codeHash = await sha256Hex(rawCode);
  await db
    .prepare('INSERT INTO auth_exchange_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(codeHash, userId, nowMs + EXCHANGE_CODE_TTL_MS)
    .run();
  return rawCode;
}

export async function consumeExchangeCode(
  db: D1Database,
  rawCode: string,
  nowMs: number = Date.now()
): Promise<AuthUserSummary | null> {
  if (!rawCode) return null;
  const codeHash = await sha256Hex(rawCode);
  const row = await db
    .prepare(
      `SELECT u.*, c.expires_at AS code_expires_at
       FROM auth_exchange_codes c
       JOIN users u ON u.id = c.user_id
       WHERE c.code_hash = ?`
    )
    .bind(codeHash)
    .first<UserRow & { code_expires_at: number }>();

  await db.prepare('DELETE FROM auth_exchange_codes WHERE code_hash = ?').bind(codeHash).run();
  if (!row || row.code_expires_at <= nowMs) return null;

  const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
    getProfileFlagsForGoogleSub(db, row.google_sub),
    getLifetimeTitleSummaryForUserId(db, row.id),
  ]);
  return toAuthUserSummary(row, specialRules, isCreator, highestTitleCode, titlesByGame);
}

export type SetNicknameResult =
  | { ok: true; user: AuthUserSummary }
  | {
      ok: false;
      code: 'INVALID_NICKNAME' | 'NICKNAME_TAKEN' | 'NICKNAME_COOLDOWN' | 'NOT_FOUND';
      message: string;
      httpStatus: number;
      nextAllowedAt?: number;
    };

export async function setUserNickname(
  db: D1Database,
  userId: string,
  rawNickname: unknown,
  nowMs: number = Date.now()
): Promise<SetNicknameResult> {
  const validation = validateNickname(rawNickname);
  if (!validation.ok) {
    return {
      ok: false,
      code: 'INVALID_NICKNAME',
      message: validation.message,
      httpStatus: 400,
    };
  }

  const current = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', message: 'Account non trovato.', httpStatus: 404 };
  }

  const isFirstChoice = !current.nickname;
  if (!isFirstChoice && current.nickname_key === validation.nicknameKey && current.nickname === validation.nickname) {
    const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
      getProfileFlagsForGoogleSub(db, current.google_sub),
      getLifetimeTitleSummaryForUserId(db, current.id),
    ]);
    return {
      ok: true,
      user: toAuthUserSummary(current, specialRules, isCreator, highestTitleCode, titlesByGame),
    };
  }

  if (!isFirstChoice && current.nickname_changed_at) {
    const nextAllowedAt = current.nickname_changed_at + NICKNAME_CHANGE_COOLDOWN_MS;
    if (nowMs < nextAllowedAt) {
      const daysLeft = Math.max(1, Math.ceil((nextAllowedAt - nowMs) / (24 * 60 * 60 * 1000)));
      return {
        ok: false,
        code: 'NICKNAME_COOLDOWN',
        message: `Puoi cambiare nickname tra ${daysLeft} ${daysLeft === 1 ? 'giorno' : 'giorni'} (massimo una volta ogni ${NICKNAME_CHANGE_COOLDOWN_DAYS} giorni).`,
        httpStatus: 429,
        nextAllowedAt,
      };
    }
  }

  const collision = await db
    .prepare('SELECT id FROM users WHERE nickname_key = ? AND id != ?')
    .bind(validation.nicknameKey, userId)
    .first<{ id: string }>();
  if (collision) {
    return {
      ok: false,
      code: 'NICKNAME_TAKEN',
      message: `Il nickname "${validation.nickname}" è già in uso da un altro pirata. Scegline un altro!`,
      httpStatus: 409,
    };
  }

  const nextChangedAt = isFirstChoice ? null : nowMs;
  try {
    await db
      .prepare(
        'UPDATE users SET nickname = ?, nickname_key = ?, nickname_changed_at = ?, updated_at = ? WHERE id = ?'
      )
      .bind(validation.nickname, validation.nicknameKey, nextChangedAt, nowMs, userId)
      .run();
  } catch {
    return {
      ok: false,
      code: 'NICKNAME_TAKEN',
      message: `Il nickname "${validation.nickname}" è già in uso da un altro pirata. Scegline un altro!`,
      httpStatus: 409,
    };
  }

  const updated: UserRow = {
    ...current,
    nickname: validation.nickname,
    nickname_key: validation.nicknameKey,
    nickname_changed_at: nextChangedAt,
    updated_at: nowMs,
  };
  const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
    getProfileFlagsForGoogleSub(db, current.google_sub),
    getLifetimeTitleSummaryForUserId(db, current.id),
  ]);
  return {
    ok: true,
    user: toAuthUserSummary(updated, specialRules, isCreator, highestTitleCode, titlesByGame),
  };
}

export async function getAvatarsForUserIds(
  db: D1Database,
  userIds: readonly string[]
): Promise<Record<string, AvatarId>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return {};
  const out: Record<string, AvatarId> = {};
  const CHUNK_SIZE = 80;
  try {
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const res = await db
        .prepare(`SELECT id, avatar_id FROM users WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all<{ id: string; avatar_id?: string | null }>();
      for (const row of res.results ?? []) {
        if (isValidAvatarId(row.avatar_id)) {
          out[row.id] = row.avatar_id;
        }
      }
    }
  } catch {
    // Graceful no-op when migration 0009 has not been applied yet
  }
  return out;
}

export type SetAvatarResult =
  | { ok: true; user: AuthUserSummary }
  | {
      ok: false;
      code: 'INVALID_AVATAR' | 'AVATAR_COOLDOWN' | 'NOT_FOUND' | 'MIGRATION_PENDING';
      message: string;
      httpStatus: number;
      nextAllowedAt?: number;
    };

export async function setUserAvatar(
  db: D1Database,
  userId: string,
  rawAvatarId: unknown,
  nowMs: number = Date.now()
): Promise<SetAvatarResult> {
  let targetAvatar: AvatarId | null;
  if (rawAvatarId === null || rawAvatarId === undefined || rawAvatarId === '') {
    targetAvatar = null;
  } else if (isValidAvatarId(rawAvatarId)) {
    targetAvatar = rawAvatarId;
  } else {
    return {
      ok: false,
      code: 'INVALID_AVATAR',
      message: 'Avatar selezionato non valido.',
      httpStatus: 400,
    };
  }

  const current = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', message: 'Account non trovato.', httpStatus: 404 };
  }

  const currentAvatar: AvatarId | null = isValidAvatarId(current.avatar_id)
    ? current.avatar_id
    : null;
  const [{ specialRules, isCreator }, { highestTitleCode, titlesByGame }] = await Promise.all([
    getProfileFlagsForGoogleSub(db, current.google_sub),
    getLifetimeTitleSummaryForUserId(db, current.id),
  ]);
  if (currentAvatar === targetAvatar) {
    return {
      ok: true,
      user: toAuthUserSummary(current, specialRules, isCreator, highestTitleCode, titlesByGame, nowMs),
    };
  }

  let nextTimestampsJson: string | null = current.avatar_change_timestamps ?? null;
  if (!isCreator) {
    const quota = parseAvatarChangeQuota(current.avatar_change_timestamps, nowMs);
    if (quota.remaining24h <= 0) {
      return {
        ok: false,
        code: 'AVATAR_COOLDOWN',
        message: 'Hai già cambiato avatar 3 volte nelle ultime 24 ore. Riprova più tardi.',
        httpStatus: 429,
        ...(quota.nextAllowedAt ? { nextAllowedAt: quota.nextAllowedAt } : {}),
      };
    }
    nextTimestampsJson = JSON.stringify([...quota.recent, nowMs]);
  }
  try {
    await db
      .prepare(
        'UPDATE users SET avatar_id = ?, avatar_change_timestamps = ?, updated_at = ? WHERE id = ?'
      )
      .bind(targetAvatar, nextTimestampsJson, nowMs, userId)
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('avatar_')) {
      return {
        ok: false,
        code: 'MIGRATION_PENDING',
        message: 'Funzione avatar non ancora attiva sul database. Applica la migrazione 0009.',
        httpStatus: 503,
      };
    }
    throw err;
  }

  const updated: UserRow = {
    ...current,
    avatar_id: targetAvatar,
    avatar_change_timestamps: nextTimestampsJson,
    updated_at: nowMs,
  };
  return {
    ok: true,
    user: toAuthUserSummary(updated, specialRules, isCreator, highestTitleCode, titlesByGame, nowMs),
  };
}

export async function deleteUserAccount(db: D1Database, userId: string): Promise<boolean> {
  const userActorKey = `user:${userId}`;
  // Atomic single-batch removal across all tables (migrations 0001..0005), including
  // creator beer ledger/clicks so zero residual nickname or user_id PII remains after deletion.
  try {
    await db.batch([
      db.prepare('DELETE FROM user_push_tokens WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_elo_history WHERE user_id = ?').bind(userId),
      db
        .prepare('DELETE FROM user_friendships WHERE user_low_id = ? OR user_high_id = ?')
        .bind(userId, userId),
      db.prepare('DELETE FROM creator_beer_clicks WHERE actor_key = ?').bind(userActorKey),
      db
        .prepare('DELETE FROM creator_beer_ledger WHERE user_id = ? OR actor_key = ?')
        .bind(userId, userActorKey),
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM auth_exchange_codes WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_game_stats WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_offline_stats WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_badges WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
    ]);
  } catch {
    // Fallback for test/legacy databases missing newer optional tables
    await db.batch([
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM auth_exchange_codes WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_game_stats WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_offline_stats WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM user_badges WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
    ]);
  }
  return true;
}

export async function isNicknameReservedByAccount(
  db: D1Database,
  rawName: string,
  excludeUserId?: string
): Promise<boolean> {
  const key = normalizeNicknameKey(rawName);
  if (!key) return false;
  const row = excludeUserId
    ? await db
        .prepare('SELECT id FROM users WHERE nickname_key = ? AND id != ?')
        .bind(key, excludeUserId)
        .first<{ id: string }>()
    : await db
        .prepare('SELECT id FROM users WHERE nickname_key = ?')
        .bind(key)
        .first<{ id: string }>();
  return Boolean(row);
}

export async function getPlayerProfile(
  db: D1Database,
  targetUserId: string,
  viewerUserId: string | null
): Promise<PlayerProfileResponse | null> {
  const userRow = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(targetUserId)
    .first<UserRow>();
  if (!userRow || !userRow.nickname) return null;

  const isSelf = viewerUserId === userRow.id;
  const [onlineRes, offlineRes, badgesRes, eloHistoryRows] = await Promise.all([
    db
      .prepare('SELECT * FROM user_game_stats WHERE user_id = ?')
      .bind(targetUserId)
      .all<GameStatsRow>(),
    db
      .prepare('SELECT * FROM user_offline_stats WHERE user_id = ?')
      .bind(targetUserId)
      .all<OfflineStatsRow>(),
    db
      .prepare('SELECT * FROM user_badges WHERE user_id = ?')
      .bind(targetUserId)
      .all<BadgeRow>(),
    Promise.all(
      ALL_GAME_TYPES.map(async (gt) => {
        try {
          const res = await db
            .prepare(
              `SELECT game_type, elo, delta, recorded_at
               FROM user_elo_history
               WHERE user_id = ? AND game_type = ?
               ORDER BY recorded_at DESC, id DESC
               LIMIT ?`
            )
            .bind(targetUserId, gt, MAX_PROFILE_ELO_HISTORY_PER_GAME)
            .all<{ game_type: string; elo: number; delta: number; recorded_at: number }>();
          return res.results ?? [];
        } catch {
          return [] as Array<{ game_type: string; elo: number; delta: number; recorded_at: number }>;
        }
      })
    ).then((perGameLists) => perGameLists.flat()),
  ]);

  const eloHistoryByGame = new Map<string, EloHistoryPoint[]>();
  for (const row of eloHistoryRows) {
    const arr = eloHistoryByGame.get(row.game_type) ?? [];
    if (arr.length < MAX_PROFILE_ELO_HISTORY_PER_GAME) {
      arr.push({
        elo: Math.round(Number(row.elo) || INITIAL_ELO),
        delta: Math.round(Number(row.delta) || 0),
        recordedAt: Number(row.recorded_at) || 0,
      });
      eloHistoryByGame.set(row.game_type, arr);
    }
  }
  for (const [gt, arr] of eloHistoryByGame.entries()) {
    eloHistoryByGame.set(gt, arr.reverse());
  }

  const onlineByGame = new Map<string, GameStatsRow>();
  for (const row of onlineRes.results ?? []) {
    onlineByGame.set(row.game_type, row);
  }

  const offlineByKey = new Map<string, OfflineStatsRow>();
  for (const row of offlineRes.results ?? []) {
    offlineByKey.set(`${row.game_type}:${row.bot_difficulty}`, row);
  }

  const badgesByGameMode = new Map<string, Record<string, number>>();
  for (const row of badgesRes.results ?? []) {
    const k = `${row.game_type}:${row.mode}`;
    const map = badgesByGameMode.get(k) ?? {};
    map[row.badge_id] = row.count;
    badgesByGameMode.set(k, map);
  }

  const games = {} as Record<GameType, PlayerGameProfileSection>;
  for (const gameType of ALL_GAME_TYPES) {
    const onlineRow = onlineByGame.get(gameType);
    const gamesPlayed = onlineRow?.games_played ?? 0;
    const elo = Math.round(onlineRow?.elo ?? INITIAL_ELO);
    const eligible = gamesPlayed >= LEADERBOARD_MIN_GAMES;

    let rank: number | null = null;
    if (eligible && onlineRow) {
      const targetKey = userRow.nickname_key ?? userRow.nickname.toLowerCase();
      const ahead = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM user_game_stats s
           JOIN users u ON u.id = s.user_id
           WHERE s.game_type = ?
             AND s.games_played >= ?
             AND u.nickname IS NOT NULL
             AND (
               ROUND(s.elo) > ?
               OR (ROUND(s.elo) = ? AND s.wins > ?)
               OR (ROUND(s.elo) = ? AND s.wins = ? AND LOWER(COALESCE(u.nickname_key, u.nickname)) < ?)
             )`
        )
        .bind(
          gameType,
          LEADERBOARD_MIN_GAMES,
          elo,
          elo,
          onlineRow.wins,
          elo,
          onlineRow.wins,
          targetKey
        )
        .first<{ cnt: number }>();
      rank = Number(ahead?.cnt ?? 0) + 1;
    }

    const peakElo = resolveEffectivePeakElo(onlineRow);
    const gameTitle = getLifetimePirateTitle(peakElo);

    const gameHistory = eloHistoryByGame.get(gameType) ?? [];
    const online: GameOnlineStatsSummary = {
      gameType,
      elo,
      peakElo,
      ...(gameHistory.length > 0 ? { eloHistory: gameHistory } : {}),
      ...(gameTitle ? { titleCode: gameTitle.code } : {}),
      rank,
      leaderboardEligible: eligible,
      gamesPlayed,
      wins: onlineRow?.wins ?? 0,
      winRate: pct(onlineRow?.wins ?? 0, gamesPlayed),
      currentWinStreak: onlineRow?.current_win_streak ?? 0,
      bestWinStreak: onlineRow?.best_win_streak ?? 0,
      ...(gameType === 'bisca' ? { bisca: buildBiscaDetails(onlineRow) } : {}),
      ...(gameType === 'tressette_perdere' ? { tressette: buildTressetteDetails(onlineRow) } : {}),
      ...(gameType === 'briscola_chiamata' ? { briscola: buildBriscolaDetails(onlineRow) } : {}),
      badges: badgesByGameMode.get(`${gameType}:online`) ?? {},
    };

    const offlineByDifficulty = {} as Record<BotDifficulty, GameOfflineDifficultyStats>;
    for (const diff of BOT_DIFFICULTIES) {
      const offRow = offlineByKey.get(`${gameType}:${diff}`);
      const offGames = offRow?.games_played ?? 0;
      const offWins = offRow?.wins ?? 0;
      offlineByDifficulty[diff] = {
        botDifficulty: diff,
        gamesPlayed: offGames,
        wins: offWins,
        winRate: pct(offWins, offGames),
        currentWinStreak: offRow?.current_win_streak ?? 0,
        bestWinStreak: offRow?.best_win_streak ?? 0,
        ...(gameType === 'bisca' ? { bisca: buildBiscaDetails(offRow) } : {}),
        ...(gameType === 'tressette_perdere' ? { tressette: buildTressetteDetails(offRow) } : {}),
        ...(gameType === 'briscola_chiamata' ? { briscola: buildBriscolaDetails(offRow) } : {}),
      };
    }

    games[gameType] = {
      online,
      offlineByDifficulty,
      offlineBadges: badgesByGameMode.get(`${gameType}:offline`) ?? {},
    };
  }

  const highestTitleCode = getHighestPirateTitleCode(
    ALL_GAME_TYPES.map((gt) => games[gt]?.online.peakElo)
  );

  const [{ specialRules: fetchedRules, isCreator }, friendshipStatus] = await Promise.all([
    getProfileFlagsForGoogleSub(db, userRow.google_sub),
    viewerUserId && !isSelf
      ? getFriendshipStatus(db, viewerUserId, userRow.id)
      : Promise.resolve<FriendshipStatus | undefined>(undefined),
  ]);
  const specialRules = isSelf ? fetchedRules : undefined;
  const selfAvatarQuota = isSelf
    ? parseAvatarChangeQuota(userRow.avatar_change_timestamps)
    : null;
  const profileAvatarId = isValidAvatarId(userRow.avatar_id) ? userRow.avatar_id : null;

  return {
    user: {
      id: userRow.id,
      nickname: userRow.nickname,
      createdAt: userRow.created_at,
      ...(isCreator ? { isCreator: true } : {}),
      ...(highestTitleCode ? { titleCode: highestTitleCode } : {}),
      ...(profileAvatarId ? { avatarId: profileAvatarId } : {}),
    },
    isSelf,
    ...(friendshipStatus ? { friendshipStatus } : {}),
    ...(isSelf
      ? {
          nicknameChangedAt: userRow.nickname_changed_at,
          nextNicknameChangeAt: computeNextNicknameChangeAt(userRow),
          avatarChangesRemaining24h: isCreator
            ? AVATAR_CHANGE_MAX_PER_24H
            : (selfAvatarQuota?.remaining24h ?? AVATAR_CHANGE_MAX_PER_24H),
          nextAvatarChangeAt: isCreator ? null : (selfAvatarQuota?.nextAllowedAt ?? null),
          specialRules,
        }
      : {}),
    games,
  };
}

function getEntrySortValue(entry: LeaderboardEntry, sortBy: string): number {
  if (sortBy.startsWith('badge:')) {
    const badgeId = sortBy.slice('badge:'.length);
    return (
      entry.bisca?.badges[badgeId] ??
      entry.tressette?.badges?.[badgeId] ??
      entry.briscola?.badges?.[badgeId] ??
      0
    );
  }
  switch (sortBy) {
    case 'elo':
      return entry.elo;
    case 'gamesPlayed':
      return entry.gamesPlayed;
    case 'wins':
      return entry.wins;
    case 'winRate':
      return entry.winRate;
    case 'bestWinStreak':
      return entry.bestWinStreak;
    case 'exactBidRate':
      return entry.bisca?.exactBidRate ?? 0;
    case 'avgPointsPerHand':
      return entry.tressette?.avgPointsPerHand ?? 0;
    case 'cappottiMade':
      return entry.tressette?.cappottiMade ?? 0;
    case 'cappottiSuffered':
      return entry.tressette?.cappottiSuffered ?? 0;
    case 'timesLast':
      return entry.tressette?.timesLast ?? entry.briscola?.timesLast ?? 0;
    case 'auctionsWon':
      return entry.briscola?.auctionsWon ?? 0;
    case 'auctionSuccessRate':
      return entry.briscola?.auctionSuccessRate ?? 0;
    case 'avgAuctionBid':
      return entry.briscola?.avgAuctionBid ?? 0;
    case 'timesPartner':
      return entry.briscola?.timesPartner ?? 0;
    case 'soloWins':
      return entry.briscola?.soloWins ?? 0;
    default:
      return entry.elo;
  }
}

export function normalizeLeaderboardSortBy(raw: string | null | undefined): string {
  if (!raw) return 'elo';
  const trimmed = raw.trim();
  if (LEADERBOARD_SORT_FIELDS.has(trimmed)) return trimmed;
  if (/^badge:[a-z0-9_]{1,40}$/.test(trimmed)) return trimmed;
  return 'elo';
}

export async function getLeaderboard(
  db: D1Database,
  params: {
    gameType: GameType;
    sortBy?: string | null;
    sortDir?: string | null;
    limit?: number;
    viewerUserId?: string | null;
  }
): Promise<LeaderboardResponse> {
  const { gameType, viewerUserId } = params;
  const sortBy = normalizeLeaderboardSortBy(params.sortBy);
  const sortDir: 'asc' | 'desc' = params.sortDir === 'asc' ? 'asc' : 'desc';
  const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 100)));

  const [statsRes, badgesRes] = await Promise.all([
    db
      .prepare(
        `SELECT s.*, u.nickname AS user_nickname
         FROM user_game_stats s
         JOIN users u ON u.id = s.user_id
         WHERE s.game_type = ?
           AND s.games_played >= ?
           AND u.nickname IS NOT NULL`
      )
      .bind(gameType, LEADERBOARD_MIN_GAMES)
      .all<GameStatsRow & { user_nickname: string }>(),
    db
      .prepare(
        `SELECT b.user_id, b.badge_id, b.count
         FROM user_badges b
         JOIN user_game_stats s ON s.user_id = b.user_id AND s.game_type = b.game_type
         WHERE b.game_type = ?
           AND b.mode = 'online'
           AND s.games_played >= ?`
      )
      .bind(gameType, LEADERBOARD_MIN_GAMES)
      .all<{ user_id: string; badge_id: string; count: number }>(),
  ]);

  const badgesByUser = new Map<string, Record<string, number>>();
  for (const row of badgesRes.results ?? []) {
    const map = badgesByUser.get(row.user_id) ?? {};
    map[row.badge_id] = row.count;
    badgesByUser.set(row.user_id, map);
  }

  const eligibleUserIds = (statsRes.results ?? []).map((row) => row.user_id);
  const creatorUserIds = await getCreatorUserIds(
    db,
    viewerUserId ? [...eligibleUserIds, viewerUserId] : eligibleUserIds
  );

  const rawEntries: LeaderboardEntry[] = (statsRes.results ?? []).map((row) => {
    const peakElo = resolveEffectivePeakElo(row);
    const title = getLifetimePirateTitle(peakElo);
    return {
      rank: 0,
      userId: row.user_id,
      nickname: row.user_nickname,
      ...(creatorUserIds.has(row.user_id) ? { isCreator: true } : {}),
      ...(title ? { titleCode: title.code } : {}),
      elo: Math.round(row.elo),
      peakElo,
      gamesPlayed: row.games_played,
      wins: row.wins,
      winRate: pct(row.wins, row.games_played),
      bestWinStreak: row.best_win_streak,
      ...(gameType === 'bisca'
        ? {
            bisca: {
              ...buildBiscaDetails(row),
              badges: badgesByUser.get(row.user_id) ?? {},
            },
          }
        : {}),
      ...(gameType === 'tressette_perdere'
        ? {
            tressette: {
              ...buildTressetteDetails(row),
              badges: badgesByUser.get(row.user_id) ?? {},
            },
          }
        : {}),
      ...(gameType === 'briscola_chiamata'
        ? {
            briscola: {
              ...buildBriscolaDetails(row),
              badges: badgesByUser.get(row.user_id) ?? {},
            },
          }
        : {}),
    };
  });

  const dirMul = sortDir === 'asc' ? 1 : -1;
  rawEntries.sort((a, b) => {
    const diff = getEntrySortValue(a, sortBy) - getEntrySortValue(b, sortBy);
    if (diff !== 0) return diff * dirMul;
    if (b.elo !== a.elo) return b.elo - a.elo;
    if (b.wins !== a.wins) return b.wins - a.wins;
    const ak = a.nickname.toLowerCase();
    const bk = b.nickname.toLowerCase();
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });

  rawEntries.forEach((entry, idx) => {
    entry.rank = idx + 1;
  });

  let selfEntry: (LeaderboardEntry & { leaderboardEligible: boolean }) | null = null;
  if (viewerUserId) {
    const found = rawEntries.find((e) => e.userId === viewerUserId);
    if (found) {
      selfEntry = { ...found, leaderboardEligible: true };
    } else {
      const selfUser = await db
        .prepare('SELECT id, nickname FROM users WHERE id = ?')
        .bind(viewerUserId)
        .first<{ id: string; nickname: string | null }>();
      if (selfUser?.nickname) {
        const selfRow = await db
          .prepare('SELECT * FROM user_game_stats WHERE user_id = ? AND game_type = ?')
          .bind(viewerUserId, gameType)
          .first<GameStatsRow>();
        const selfBadgesRes = await db
          .prepare('SELECT badge_id, count FROM user_badges WHERE user_id = ? AND game_type = ? AND mode = ?')
          .bind(viewerUserId, gameType, 'online')
          .all<{ badge_id: string; count: number }>();
        const selfBadges: Record<string, number> = {};
        for (const br of selfBadgesRes.results ?? []) {
          selfBadges[br.badge_id] = br.count;
        }
        const gp = selfRow?.games_played ?? 0;
        const w = selfRow?.wins ?? 0;
        const selfPeakElo = resolveEffectivePeakElo(selfRow);
        const selfTitle = getLifetimePirateTitle(selfPeakElo);
        selfEntry = {
          rank: 0,
          userId: selfUser.id,
          nickname: selfUser.nickname,
          ...(creatorUserIds.has(selfUser.id) ? { isCreator: true } : {}),
          ...(selfTitle ? { titleCode: selfTitle.code } : {}),
          elo: Math.round(selfRow?.elo ?? INITIAL_ELO),
          peakElo: selfPeakElo,
          gamesPlayed: gp,
          wins: w,
          winRate: pct(w, gp),
          bestWinStreak: selfRow?.best_win_streak ?? 0,
          ...(gameType === 'bisca'
            ? { bisca: { ...buildBiscaDetails(selfRow ?? undefined), badges: selfBadges } }
            : {}),
          ...(gameType === 'tressette_perdere'
            ? { tressette: { ...buildTressetteDetails(selfRow ?? undefined), badges: selfBadges } }
            : {}),
          ...(gameType === 'briscola_chiamata'
            ? { briscola: { ...buildBriscolaDetails(selfRow ?? undefined), badges: selfBadges } }
            : {}),
          leaderboardEligible: false,
        };
      }
    }
  }

  return {
    gameType,
    minGamesRequired: LEADERBOARD_MIN_GAMES,
    sortBy,
    sortDir,
    entries: rawEntries.slice(0, limit),
    totalEligible: rawEntries.length,
    selfEntry,
  };
}

interface FriendshipRow {
  user_low_id: string;
  user_high_id: string;
  requester_id: string;
  status: string;
  created_at: number;
  updated_at: number;
}

const MAX_FRIENDS_PER_USER = 100;
const MAX_PENDING_OUTGOING_REQUESTS = 30;

function canonicalFriendPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export async function getFriendshipStatus(
  db: D1Database,
  viewerUserId: string,
  targetUserId: string
): Promise<FriendshipStatus> {
  if (!viewerUserId || !targetUserId || viewerUserId === targetUserId) return 'none';
  const [lowId, highId] = canonicalFriendPair(viewerUserId, targetUserId);
  try {
    const row = await db
      .prepare(
        'SELECT requester_id, status FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?'
      )
      .bind(lowId, highId)
      .first<{ requester_id: string; status: string }>();
    if (!row) return 'none';
    if (row.status === 'accepted') return 'accepted';
    if (row.status === 'pending') {
      return row.requester_id === viewerUserId ? 'pending_outgoing' : 'pending_incoming';
    }
    return 'none';
  } catch {
    return 'none';
  }
}

export async function areUsersFriends(
  db: D1Database,
  userIdA: string,
  userIdB: string
): Promise<boolean> {
  return (await getFriendshipStatus(db, userIdA, userIdB)) === 'accepted';
}

export const FRIEND_ONLINE_WINDOW_MS = 360_000;

export async function updateUserPresence(
  db: D1Database,
  userId: string,
  lastSeenAt: number
): Promise<void> {
  try {
    await db
      .prepare('UPDATE users SET last_seen_at = ? WHERE id = ?')
      .bind(Math.max(0, Math.floor(lastSeenAt)), userId)
      .run();
  } catch {
    // Graceful no-op if migration 0008 has not been applied yet
  }
}

export async function getUserFriendsList(
  db: D1Database,
  userId: string,
  nowMs: number = Date.now()
): Promise<FriendsListResponse> {
  let rows: FriendshipRow[] = [];
  try {
    const res = await db
      .prepare(
        `SELECT user_low_id, user_high_id, requester_id, status, created_at, updated_at
         FROM user_friendships
         WHERE user_low_id = ? OR user_high_id = ?
         ORDER BY updated_at DESC`
      )
      .bind(userId, userId)
      .all<FriendshipRow>();
    rows = res.results ?? [];
  } catch {
    return { friends: [], incomingRequests: [], outgoingRequests: [] };
  }

  if (rows.length === 0) {
    return { friends: [], incomingRequests: [], outgoingRequests: [] };
  }

  const peerIds = Array.from(
    new Set(rows.map((r) => (r.user_low_id === userId ? r.user_high_id : r.user_low_id)))
  );

  // Chunk IN(...) lookups to stay safely below Cloudflare D1's 100-variable SQL limit
  const CHUNK_SIZE = 80;
  const peerChunks: string[][] = [];
  for (let i = 0; i < peerIds.length; i += CHUNK_SIZE) {
    peerChunks.push(peerIds.slice(i, i + CHUNK_SIZE));
  }

  const [userRowsNested, creatorIds, statsRowsNested] = await Promise.all([
    Promise.all(
      peerChunks.map(async (chunk) => {
        const placeholders = chunk.map(() => '?').join(', ');
        try {
          const res = await db
            .prepare(
              `SELECT id, nickname, last_seen_at, avatar_id FROM users WHERE id IN (${placeholders}) AND nickname IS NOT NULL`
            )
            .bind(...chunk)
            .all<{
              id: string;
              nickname: string;
              last_seen_at?: number | null;
              avatar_id?: string | null;
            }>();
          return res.results ?? [];
        } catch {
          try {
            const res = await db
              .prepare(
                `SELECT id, nickname, last_seen_at FROM users WHERE id IN (${placeholders}) AND nickname IS NOT NULL`
              )
              .bind(...chunk)
              .all<{
                id: string;
                nickname: string;
                last_seen_at?: number | null;
                avatar_id?: string | null;
              }>();
            return res.results ?? [];
          } catch {
            const res = await db
              .prepare(
                `SELECT id, nickname FROM users WHERE id IN (${placeholders}) AND nickname IS NOT NULL`
              )
              .bind(...chunk)
              .all<{
                id: string;
                nickname: string;
                last_seen_at?: number | null;
                avatar_id?: string | null;
              }>();
            return res.results ?? [];
          }
        }
      })
    ),
    getCreatorUserIds(db, peerIds),
    Promise.all(
      peerChunks.map(async (chunk) => {
        const placeholders = chunk.map(() => '?').join(', ');
        const res = await db
          .prepare(
            `SELECT user_id, elo, peak_elo FROM user_game_stats WHERE user_id IN (${placeholders})`
          )
          .bind(...chunk)
          .all<{ user_id: string; elo: number; peak_elo?: number | null }>();
        return res.results ?? [];
      })
    ),
  ]);

  const nicknameById = new Map<string, string>();
  const lastSeenById = new Map<string, number>();
  const avatarById = new Map<string, AvatarId>();
  for (const u of userRowsNested.flat()) {
    if (u.nickname) nicknameById.set(u.id, u.nickname);
    lastSeenById.set(u.id, Number(u.last_seen_at) || 0);
    if (isValidAvatarId(u.avatar_id)) avatarById.set(u.id, u.avatar_id);
  }

  const peaksByUser = new Map<string, number[]>();
  for (const s of statsRowsNested.flat()) {
    const list = peaksByUser.get(s.user_id) ?? [];
    list.push(resolveEffectivePeakElo({ elo: s.elo, peak_elo: s.peak_elo }));
    peaksByUser.set(s.user_id, list);
  }

  const friends: FriendEntry[] = [];
  const incomingRequests: FriendEntry[] = [];
  const outgoingRequests: FriendEntry[] = [];

  for (const row of rows) {
    const peerId = row.user_low_id === userId ? row.user_high_id : row.user_low_id;
    const nickname = nicknameById.get(peerId);
    if (!nickname) continue;
    const titleCode = getHighestPirateTitleCode(peaksByUser.get(peerId) ?? []);
    const lastSeenAt = lastSeenById.get(peerId) ?? 0;
    const isOnline =
      row.status === 'accepted' &&
      lastSeenAt > 0 &&
      nowMs - lastSeenAt <= FRIEND_ONLINE_WINDOW_MS;
    const avatarId = avatarById.get(peerId) ?? null;
    const entry: FriendEntry = {
      userId: peerId,
      nickname,
      ...(creatorIds.has(peerId) ? { isCreator: true } : {}),
      ...(titleCode ? { titleCode } : {}),
      ...(avatarId ? { avatarId } : {}),
      sinceAt: Number(row.updated_at) || Number(row.created_at) || 0,
      ...(row.status === 'accepted' ? { isOnline } : {}),
    };
    if (row.status === 'accepted') {
      friends.push(entry);
    } else if (row.status === 'pending') {
      if (row.requester_id === userId) {
        outgoingRequests.push(entry);
      } else {
        incomingRequests.push(entry);
      }
    }
  }

  friends.sort((a, b) => a.nickname.localeCompare(b.nickname, 'it', { sensitivity: 'base' }));

  return { friends, incomingRequests, outgoingRequests };
}

export type SendFriendRequestResult =
  | {
      ok: true;
      friendshipStatus: FriendshipStatus;
      createdNewPending: boolean;
      autoAccepted: boolean;
    }
  | {
      ok: false;
      code: 'SELF_REQUEST' | 'NOT_FOUND' | 'LIMIT_REACHED';
      message: string;
      httpStatus: number;
    };

export async function sendFriendRequest(
  db: D1Database,
  requesterId: string,
  targetUserId: string,
  nowMs: number = Date.now()
): Promise<SendFriendRequestResult> {
  if (!requesterId || !targetUserId || requesterId === targetUserId) {
    return {
      ok: false,
      code: 'SELF_REQUEST',
      message: 'Non puoi inviare una richiesta di amicizia a te stesso.',
      httpStatus: 400,
    };
  }

  const targetUser = await db
    .prepare('SELECT id, nickname FROM users WHERE id = ?')
    .bind(targetUserId)
    .first<{ id: string; nickname: string | null }>();
  if (!targetUser || !targetUser.nickname) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: 'Giocatore non trovato.',
      httpStatus: 404,
    };
  }

  const [lowId, highId] = canonicalFriendPair(requesterId, targetUserId);
  const existing = await db
    .prepare(
      'SELECT requester_id, status FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?'
    )
    .bind(lowId, highId)
    .first<{ requester_id: string; status: string }>();

  if (existing) {
    if (existing.status === 'accepted') {
      return {
        ok: true,
        friendshipStatus: 'accepted',
        createdNewPending: false,
        autoAccepted: false,
      };
    }
    if (existing.status === 'pending') {
      if (existing.requester_id === requesterId) {
        return {
          ok: true,
          friendshipStatus: 'pending_outgoing',
          createdNewPending: false,
          autoAccepted: false,
        };
      }
      // Reciprocal pending request -> enforce MAX_FRIENDS_PER_USER before accepting
      const [requesterCountRow, targetCountRow] = await Promise.all([
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM user_friendships
             WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'`
          )
          .bind(requesterId, requesterId)
          .first<{ cnt: number }>(),
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM user_friendships
             WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'`
          )
          .bind(targetUserId, targetUserId)
          .first<{ cnt: number }>(),
      ]);
      if (Number(requesterCountRow?.cnt ?? 0) >= MAX_FRIENDS_PER_USER) {
        return {
          ok: false,
          code: 'LIMIT_REACHED',
          message: `Hai raggiunto il limite massimo di ${MAX_FRIENDS_PER_USER} amici.`,
          httpStatus: 409,
        };
      }
      if (Number(targetCountRow?.cnt ?? 0) >= MAX_FRIENDS_PER_USER) {
        return {
          ok: false,
          code: 'LIMIT_REACHED',
          message: `Questo giocatore ha già raggiunto il limite massimo di ${MAX_FRIENDS_PER_USER} amici.`,
          httpStatus: 409,
        };
      }
      // Reciprocal pending request -> accept immediately!
      await db
        .prepare(
          'UPDATE user_friendships SET status = ?, updated_at = ? WHERE user_low_id = ? AND user_high_id = ?'
        )
        .bind('accepted', nowMs, lowId, highId)
        .run();
      return {
        ok: true,
        friendshipStatus: 'accepted',
        createdNewPending: false,
        autoAccepted: true,
      };
    }
  }

  const [acceptedCountRow, outgoingCountRow] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM user_friendships
         WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'`
      )
      .bind(requesterId, requesterId)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM user_friendships
         WHERE requester_id = ? AND status = 'pending'`
      )
      .bind(requesterId)
      .first<{ cnt: number }>(),
  ]);

  if (Number(acceptedCountRow?.cnt ?? 0) >= MAX_FRIENDS_PER_USER) {
    return {
      ok: false,
      code: 'LIMIT_REACHED',
      message: `Hai raggiunto il limite massimo di ${MAX_FRIENDS_PER_USER} amici.`,
      httpStatus: 409,
    };
  }
  if (Number(outgoingCountRow?.cnt ?? 0) >= MAX_PENDING_OUTGOING_REQUESTS) {
    return {
      ok: false,
      code: 'LIMIT_REACHED',
      message: 'Hai troppe richieste di amicizia in sospeso.',
      httpStatus: 429,
    };
  }

  await db
    .prepare(
      `INSERT INTO user_friendships (user_low_id, user_high_id, requester_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    )
    .bind(lowId, highId, requesterId, nowMs, nowMs)
    .run();

  return {
    ok: true,
    friendshipStatus: 'pending_outgoing',
    createdNewPending: true,
    autoAccepted: false,
  };
}

export async function respondToFriendRequest(
  db: D1Database,
  responderId: string,
  requesterId: string,
  action: 'accept' | 'decline',
  nowMs: number = Date.now()
): Promise<
  | { ok: true; friendshipStatus: FriendshipStatus }
  | { ok: false; code: 'NOT_FOUND' | 'LIMIT_REACHED'; message: string; httpStatus: number }
> {
  if (!responderId || !requesterId || responderId === requesterId) {
    return { ok: false, code: 'NOT_FOUND', message: 'Richiesta non trovata.', httpStatus: 404 };
  }
  const [lowId, highId] = canonicalFriendPair(responderId, requesterId);
  const existing = await db
    .prepare(
      'SELECT requester_id, status FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?'
    )
    .bind(lowId, highId)
    .first<{ requester_id: string; status: string }>();

  if (!existing || existing.status !== 'pending' || existing.requester_id !== requesterId) {
    if (existing?.status === 'accepted' && action === 'accept') {
      return { ok: true, friendshipStatus: 'accepted' };
    }
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: 'Richiesta di amicizia non più disponibile.',
      httpStatus: 404,
    };
  }

  if (action === 'accept') {
    const [responderCountRow, requesterCountRow] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM user_friendships
           WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'`
        )
        .bind(responderId, responderId)
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM user_friendships
           WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'`
        )
        .bind(requesterId, requesterId)
        .first<{ cnt: number }>(),
    ]);
    if (Number(responderCountRow?.cnt ?? 0) >= MAX_FRIENDS_PER_USER) {
      return {
        ok: false,
        code: 'LIMIT_REACHED',
        message: `Hai raggiunto il limite massimo di ${MAX_FRIENDS_PER_USER} amici.`,
        httpStatus: 409,
      };
    }
    if (Number(requesterCountRow?.cnt ?? 0) >= MAX_FRIENDS_PER_USER) {
      return {
        ok: false,
        code: 'LIMIT_REACHED',
        message: `Questo giocatore ha già raggiunto il limite massimo di ${MAX_FRIENDS_PER_USER} amici.`,
        httpStatus: 409,
      };
    }
    await db
      .prepare(
        'UPDATE user_friendships SET status = ?, updated_at = ? WHERE user_low_id = ? AND user_high_id = ?'
      )
      .bind('accepted', nowMs, lowId, highId)
      .run();
    return { ok: true, friendshipStatus: 'accepted' };
  }

  await db
    .prepare('DELETE FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?')
    .bind(lowId, highId)
    .run();
  return { ok: true, friendshipStatus: 'none' };
}

export async function removeFriendship(
  db: D1Database,
  userId: string,
  targetUserId: string
): Promise<FriendshipStatus> {
  if (!userId || !targetUserId || userId === targetUserId) return 'none';
  const [lowId, highId] = canonicalFriendPair(userId, targetUserId);
  await db
    .prepare('DELETE FROM user_friendships WHERE user_low_id = ? AND user_high_id = ?')
    .bind(lowId, highId)
    .run();
  return 'none';
}

