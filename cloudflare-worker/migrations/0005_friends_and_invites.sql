-- BiscaHub Migration 0005: Lightweight Friends List & Direct Table Invites
-- Stores canonical undirected friendship pairs (user_low_id < user_high_id) with requester tracking.

CREATE TABLE IF NOT EXISTS user_friendships (
  user_low_id TEXT NOT NULL,
  user_high_id TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  status TEXT NOT NULL, -- 'pending' | 'accepted'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_low_id, user_high_id),
  FOREIGN KEY (user_low_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_high_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_friendships_low
  ON user_friendships(user_low_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_friendships_high
  ON user_friendships(user_high_id, status, updated_at DESC);
