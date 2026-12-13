-- BiscaHub: Per-game ELO history for collapsible profile chart
-- plus one-time cleanup of the single most recently added non-seed creator_beer_ledger row.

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

-- One-time removal of the last entry added after the 4 initial seeded records
DELETE FROM creator_beer_ledger
WHERE id = (
  SELECT id FROM creator_beer_ledger
  WHERE id NOT IN ('seed_beer_1', 'seed_beer_2', 'seed_beer_3', 'seed_beer_4')
  ORDER BY first_at DESC, id DESC
  LIMIT 1
);
