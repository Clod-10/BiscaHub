-- BiscaHub: Permanent Creator Beer Ledger (oldest-to-newest arrival order, per-visitor count).
-- Anonymous visitors store their chosen username at visit time (never raw IP).

CREATE TABLE IF NOT EXISTS creator_beer_ledger (
  id TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL UNIQUE,
  user_id TEXT,
  display_name TEXT NOT NULL,
  beer_count INTEGER NOT NULL DEFAULT 1,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_creator_beer_ledger_first_at
  ON creator_beer_ledger(first_at ASC, id ASC);
