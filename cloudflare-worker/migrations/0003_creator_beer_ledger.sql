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

-- Pre-seed historical entries in exact arrival order (oldest -> newest):
-- MissFortune (2), Tortyuga (1), Maurisio (2), Balu (1).
-- If a matching registered account exists in users, link actor_key/user_id so future visits increment in place.
INSERT OR IGNORE INTO creator_beer_ledger (id, actor_key, user_id, display_name, beer_count, first_at, last_at)
VALUES (
  'seed_beer_1',
  COALESCE((SELECT 'user:' || id FROM users WHERE nickname_key = 'missfortune' LIMIT 1), 'guest:missfortune'),
  (SELECT id FROM users WHERE nickname_key = 'missfortune' LIMIT 1),
  COALESCE((SELECT nickname FROM users WHERE nickname_key = 'missfortune' LIMIT 1), 'MissFortune'),
  2,
  1700000001000,
  1700000001000
);

INSERT OR IGNORE INTO creator_beer_ledger (id, actor_key, user_id, display_name, beer_count, first_at, last_at)
VALUES (
  'seed_beer_2',
  COALESCE((SELECT 'user:' || id FROM users WHERE nickname_key = 'tortyuga' LIMIT 1), 'guest:tortyuga'),
  (SELECT id FROM users WHERE nickname_key = 'tortyuga' LIMIT 1),
  COALESCE((SELECT nickname FROM users WHERE nickname_key = 'tortyuga' LIMIT 1), 'Tortyuga'),
  1,
  1700000002000,
  1700000002000
);

INSERT OR IGNORE INTO creator_beer_ledger (id, actor_key, user_id, display_name, beer_count, first_at, last_at)
VALUES (
  'seed_beer_3',
  COALESCE((SELECT 'user:' || id FROM users WHERE nickname_key = 'maurisio' LIMIT 1), 'guest:maurisio'),
  (SELECT id FROM users WHERE nickname_key = 'maurisio' LIMIT 1),
  COALESCE((SELECT nickname FROM users WHERE nickname_key = 'maurisio' LIMIT 1), 'Maurisio'),
  2,
  1700000003000,
  1700000003000
);

INSERT OR IGNORE INTO creator_beer_ledger (id, actor_key, user_id, display_name, beer_count, first_at, last_at)
VALUES (
  'seed_beer_4',
  COALESCE((SELECT 'user:' || id FROM users WHERE nickname_key = 'balu' LIMIT 1), 'guest:balu'),
  (SELECT id FROM users WHERE nickname_key = 'balu' LIMIT 1),
  COALESCE((SELECT nickname FROM users WHERE nickname_key = 'balu' LIMIT 1), 'Balu'),
  1,
  1700000004000,
  1700000004000
);
