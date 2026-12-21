-- BiscaHub lightweight user presence timestamp (D1-only, zero Durable Objects overhead)
ALTER TABLE users ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
