-- BiscaHub player avatar selection + 3-changes-per-24h quota (D1-only, zero extra reads)
ALTER TABLE users ADD COLUMN avatar_id TEXT;
ALTER TABLE users ADD COLUMN avatar_change_timestamps TEXT;
