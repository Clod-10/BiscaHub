-- BiscaHub: Per-game ELO history for collapsible profile chart.

CREATE TABLE IF NOT EXISTS user_elo_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  game_type TEXT NOT NULL,
  elo REAL NOT NULL,
  delta REAL NOT NULL DEFAULT 0,
  recorded_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_elo_history_user_game_time
  ON user_elo_history(user_id, game_type, recorded_at DESC, id DESC);
