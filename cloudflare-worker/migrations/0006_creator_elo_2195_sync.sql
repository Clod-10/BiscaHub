-- BiscaHub: Sync Creator Bisca ELO to 2195 (5 points below Ammiraglio 2200)
-- adding proportional ranked matches, wins, Bisca round stats, online badges,
-- and matching ELO history points based on the Creator's real live stats in D1.
-- Safe & idempotent: does nothing if Creator has no Bisca stats or is already >= 2195 ELO.

-- 1. Append realistic, proportional ELO history points from current ELO up to 2195
WITH RECURSIVE creator_ctx AS (
  SELECT
    s.user_id,
    CAST(ROUND(s.elo) AS INTEGER) AS start_elo,
    s.games_played,
    s.wins,
    MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) AS added_games,
    CASE
      WHEN MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) >= 4
      THEN MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) / 4
      ELSE 0
    END AS added_losses,
    MAX(
      COALESCE(
        (SELECT MAX(h.recorded_at)
         FROM user_elo_history h
         WHERE h.user_id = s.user_id AND h.game_type = 'bisca'),
        0
      ),
      s.updated_at
    ) AS base_ts
  FROM user_game_stats s
  WHERE s.game_type = 'bisca'
    AND s.elo < 2195
    AND s.games_played > 0
    AND s.user_id = (
      SELECT u.id
      FROM users u
      JOIN profile_special_rules r ON r.google_sub = u.google_sub
      WHERE r.rule_id = 'creator' AND r.enabled = 1
      ORDER BY u.created_at ASC
      LIMIT 1
    )
),
steps(step, user_id, start_elo, added_games, added_losses, added_wins, base_ts, wins_so_far, losses_so_far, prev_elo, cur_elo) AS (
  SELECT
    1,
    c.user_id,
    c.start_elo,
    c.added_games,
    c.added_losses,
    c.added_games - c.added_losses,
    c.base_ts,
    1,
    0,
    c.start_elo,
    CASE
      WHEN c.added_games = 1 THEN 2195
      ELSE c.start_elo + CAST(ROUND(((2195 - c.start_elo) + c.added_losses * 7.0) * 1.0 / (c.added_games - c.added_losses)) AS INTEGER)
    END
  FROM creator_ctx c
  UNION ALL
  SELECT
    st.step + 1,
    st.user_id,
    st.start_elo,
    st.added_games,
    st.added_losses,
    st.added_wins,
    st.base_ts,
    CASE
      WHEN (st.step + 1) < st.added_games
        AND (st.step + 1) % 4 = 2
        AND st.losses_so_far < st.added_losses
      THEN st.wins_so_far
      ELSE st.wins_so_far + 1
    END,
    CASE
      WHEN (st.step + 1) < st.added_games
        AND (st.step + 1) % 4 = 2
        AND st.losses_so_far < st.added_losses
      THEN st.losses_so_far + 1
      ELSE st.losses_so_far
    END,
    st.cur_elo,
    CASE
      WHEN st.step + 1 = st.added_games THEN 2195
      WHEN (st.step + 1) % 4 = 2 AND st.losses_so_far < st.added_losses THEN st.cur_elo - 7
      ELSE
        st.start_elo
        + CAST(ROUND(((2195 - st.start_elo) + st.added_losses * 7.0) * (st.wins_so_far + 1.0) / st.added_wins) AS INTEGER)
        - (st.losses_so_far * 7)
    END
  FROM steps st
  WHERE st.step < st.added_games
)
INSERT OR IGNORE INTO user_elo_history (id, user_id, game_type, elo, delta, recorded_at)
SELECT
  'mig_0006_creator_2195:' || st.step,
  st.user_id,
  'bisca',
  st.cur_elo,
  st.cur_elo - st.prev_elo,
  st.base_ts + st.step * 900000
FROM steps st;

-- 2. Scale existing online Bisca badges proportionally to the added matches & wins
UPDATE user_badges
SET count = count + (
  SELECT
    CASE
      WHEN user_badges.badge_id = 're_dei_pirati' THEN
        MIN(
          MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) - (
            CASE
              WHEN MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) >= 4
              THEN MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER)) / 4
              ELSE 0
            END
          ),
          MAX(
            1,
            CAST(ROUND(
              MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER))
              * (1.0 * user_badges.count / MAX(1, s.games_played))
            ) AS INTEGER)
          )
        )
      ELSE
        MAX(
          0,
          CAST(ROUND(
            MAX(1, CAST(ROUND((2195.0 - s.elo) / 10.0) AS INTEGER))
            * (1.0 * user_badges.count / MAX(1, s.games_played))
          ) AS INTEGER)
        )
    END
  FROM user_game_stats s
  WHERE s.user_id = user_badges.user_id
    AND s.game_type = 'bisca'
)
WHERE game_type = 'bisca'
  AND mode = 'online'
  AND user_id = (
    SELECT s.user_id
    FROM user_game_stats s
    WHERE s.game_type = 'bisca'
      AND s.elo < 2195
      AND s.games_played > 0
      AND s.user_id = (
        SELECT u.id
        FROM users u
        JOIN profile_special_rules r ON r.google_sub = u.google_sub
        WHERE r.rule_id = 'creator' AND r.enabled = 1
        ORDER BY u.created_at ASC
        LIMIT 1
      )
  );

-- 3. Update Creator's Bisca stats row to 2195 ELO with proportional games, wins, rounds, exact bids, and lives lost
UPDATE user_game_stats
SET
  elo = 2195,
  peak_elo = MAX(COALESCE(peak_elo, elo, 1000), 2195),
  games_played = games_played + MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)),
  wins = wins + (
    MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) - (
      CASE
        WHEN MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) >= 4
        THEN MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) / 4
        ELSE 0
      END
    )
  ),
  current_win_streak = CASE
    WHEN MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) >= 4 THEN
      MAX(1, MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) - ((MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) / 4) * 4 - 2))
    ELSE
      current_win_streak + MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
  END,
  best_win_streak = MAX(
    best_win_streak,
    CASE
      WHEN MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) >= 4 THEN
        MAX(1, MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) - ((MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) / 4) * 4 - 2))
      ELSE
        current_win_streak + MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
    END
  ),
  bisca_rounds_played = bisca_rounds_played + MAX(
    MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) * 5,
    CAST(ROUND(
      MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
      * (1.0 * bisca_rounds_played / MAX(1, games_played))
    ) AS INTEGER)
  ),
  bisca_exact_bids = bisca_exact_bids + MIN(
    MAX(
      MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) * 5,
      CAST(ROUND(
        MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
        * (1.0 * bisca_rounds_played / MAX(1, games_played))
      ) AS INTEGER)
    ),
    MAX(
      0,
      CAST(ROUND(
        MAX(
          MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER)) * 5,
          CAST(ROUND(
            MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
            * (1.0 * bisca_rounds_played / MAX(1, games_played))
          ) AS INTEGER)
        ) * (1.0 * bisca_exact_bids / MAX(1, bisca_rounds_played))
      ) AS INTEGER)
    )
  ),
  bisca_lives_lost = bisca_lives_lost + MAX(
    0,
    CAST(ROUND(
      MAX(1, CAST(ROUND((2195.0 - elo) / 10.0) AS INTEGER))
      * (1.0 * bisca_lives_lost / MAX(1, games_played))
    ) AS INTEGER)
  ),
  updated_at = MAX(
    updated_at,
    COALESCE(
      (SELECT MAX(h.recorded_at)
       FROM user_elo_history h
       WHERE h.user_id = user_game_stats.user_id AND h.game_type = 'bisca'),
      updated_at
    )
  )
WHERE game_type = 'bisca'
  AND elo < 2195
  AND games_played > 0
  AND user_id = (
    SELECT u.id
    FROM users u
    JOIN profile_special_rules r ON r.google_sub = u.google_sub
    WHERE r.rule_id = 'creator' AND r.enabled = 1
    ORDER BY u.created_at ASC
    LIMIT 1
  );
