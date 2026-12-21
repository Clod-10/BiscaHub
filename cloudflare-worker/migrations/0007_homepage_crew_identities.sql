-- BiscaHub: Link the 5 homepage crew portrait cards to live D1 user accounts
-- so nickname changes automatically update the homepage cards (no hardcoded google_sub).
INSERT OR IGNORE INTO profile_special_rules (google_sub, rule_id, enabled, note, updated_at)
SELECT u.google_sub, 'crew_clod', 1, 'Homepage crew card: Clod.ai', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
WHERE u.nickname_key = 'clod.ai'
   OR u.google_sub IN (
     SELECT google_sub FROM profile_special_rules WHERE rule_id = 'creator' AND enabled = 1
   );

INSERT OR IGNORE INTO profile_special_rules (google_sub, rule_id, enabled, note, updated_at)
SELECT u.google_sub, 'crew_maurisio', 1, 'Homepage crew card: Maurisio', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
WHERE u.nickname_key = 'maurisio';

INSERT OR IGNORE INTO profile_special_rules (google_sub, rule_id, enabled, note, updated_at)
SELECT u.google_sub, 'crew_balu', 1, 'Homepage crew card: Balù', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
WHERE u.nickname_key IN ('balù', 'balu');

INSERT OR IGNORE INTO profile_special_rules (google_sub, rule_id, enabled, note, updated_at)
SELECT u.google_sub, 'crew_tortyuga', 1, 'Homepage crew card: Tortyuga', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
WHERE u.nickname_key = 'tortyuga';

INSERT OR IGNORE INTO profile_special_rules (google_sub, rule_id, enabled, note, updated_at)
SELECT u.google_sub, 'crew_serpippiente', 1, 'Homepage crew card: El Serpippiente', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM users u
WHERE u.nickname_key = 'el serpippiente';
