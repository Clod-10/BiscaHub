-- BiscaHub Phase 2: Accounts (Google OIDC sub only), Profiles, Leaderboards (ELO),
-- Online & Offline Stats, Pirate Badges, and Special Per-Profile Rules.
-- Privacy-first: Google name, email, and avatar are NEVER requested or stored.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  nickname TEXT,
  nickname_key TEXT UNIQUE,
  nickname_changed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_exchange_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_auth_exchange_codes_expires_at ON auth_exchange_codes(expires_at);

-- Generic per-profile rules tied to the user's fixed Google OIDC subject ID (`google_sub`).
-- Managed directly via Cloudflare D1 commands without releasing a new app build.
CREATE TABLE IF NOT EXISTS profile_special_rules (
  google_sub TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (google_sub, rule_id)
);

-- Ranked online stats & ELO per (user, game_type).
-- Leaderboard eligibility requires games_played >= 10 (enforced in API queries).
CREATE TABLE IF NOT EXISTS user_game_stats (
  user_id TEXT NOT NULL,
  game_type TEXT NOT NULL,
  elo REAL NOT NULL DEFAULT 1000,
  games_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  current_win_streak INTEGER NOT NULL DEFAULT 0,
  best_win_streak INTEGER NOT NULL DEFAULT 0,
  -- Bisca columns
  bisca_rounds_played INTEGER NOT NULL DEFAULT 0,
  bisca_exact_bids INTEGER NOT NULL DEFAULT 0,
  bisca_lives_lost INTEGER NOT NULL DEFAULT 0,
  -- Tressette a perdere columns (Phase 3)
  tressette_hands_played INTEGER NOT NULL DEFAULT 0,
  tressette_points_total INTEGER NOT NULL DEFAULT 0,
  tressette_cappotti_made INTEGER NOT NULL DEFAULT 0,
  tressette_cappotti_suffered INTEGER NOT NULL DEFAULT 0,
  tressette_times_last INTEGER NOT NULL DEFAULT 0,
  -- Briscola a chiamata a 5 columns (Phase 4)
  briscola_auctions_won INTEGER NOT NULL DEFAULT 0,
  briscola_auctions_succeeded INTEGER NOT NULL DEFAULT 0,
  briscola_auction_bid_sum INTEGER NOT NULL DEFAULT 0,
  briscola_times_partner INTEGER NOT NULL DEFAULT 0,
  briscola_solo_wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_type),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_game_stats_leaderboard
  ON user_game_stats(game_type, games_played, elo DESC);

-- Offline stats vs bots, split by bot difficulty ('principiante' | 'intermedio' | 'difficile').
-- Visible in private and public profiles; never enters the ranked leaderboard.
CREATE TABLE IF NOT EXISTS user_offline_stats (
  user_id TEXT NOT NULL,
  game_type TEXT NOT NULL,
  bot_difficulty TEXT NOT NULL,
  games_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  current_win_streak INTEGER NOT NULL DEFAULT 0,
  best_win_streak INTEGER NOT NULL DEFAULT 0,
  -- Bisca columns
  bisca_rounds_played INTEGER NOT NULL DEFAULT 0,
  bisca_exact_bids INTEGER NOT NULL DEFAULT 0,
  bisca_lives_lost INTEGER NOT NULL DEFAULT 0,
  -- Tressette a perdere columns (Phase 3)
  tressette_hands_played INTEGER NOT NULL DEFAULT 0,
  tressette_points_total INTEGER NOT NULL DEFAULT 0,
  tressette_cappotti_made INTEGER NOT NULL DEFAULT 0,
  tressette_cappotti_suffered INTEGER NOT NULL DEFAULT 0,
  tressette_times_last INTEGER NOT NULL DEFAULT 0,
  -- Briscola a chiamata a 5 columns (Phase 4)
  briscola_auctions_won INTEGER NOT NULL DEFAULT 0,
  briscola_auctions_succeeded INTEGER NOT NULL DEFAULT 0,
  briscola_auction_bid_sum INTEGER NOT NULL DEFAULT 0,
  briscola_times_partner INTEGER NOT NULL DEFAULT 0,
  briscola_solo_wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_type, bot_difficulty),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Accumulated badge counts per (user, game_type, mode: 'online' | 'offline', badge_id).
CREATE TABLE IF NOT EXISTS user_badges (
  user_id TEXT NOT NULL,
  game_type TEXT NOT NULL,
  mode TEXT NOT NULL,
  badge_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, game_type, mode, badge_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_badges_lookup
  ON user_badges(game_type, mode, user_id);

-- Idempotency table so a completed online match can never be scored twice.
CREATE TABLE IF NOT EXISTS recorded_matches (
  match_key TEXT PRIMARY KEY,
  game_type TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
