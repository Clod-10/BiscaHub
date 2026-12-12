-- BiscaHub Phase 3: Permanent Peak ELO (lifetime pirate titles),
-- Account-level FCM Push Tokens (WhatsApp-style push even when app is closed),
-- and Creator Secret Beer Click anti-spam log (3 per 24h per user).

ALTER TABLE user_game_stats ADD COLUMN peak_elo REAL;

UPDATE user_game_stats
SET peak_elo = CASE WHEN elo > 1200 THEN elo ELSE 1200 END
WHERE peak_elo IS NULL;

CREATE TABLE IF NOT EXISTS user_push_tokens (
  user_id TEXT NOT NULL,
  token TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, token),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_push_tokens_user_id
  ON user_push_tokens(user_id);

CREATE TABLE IF NOT EXISTS creator_beer_clicks (
  id TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_creator_beer_clicks_actor_time
  ON creator_beer_clicks(actor_key, created_at);
