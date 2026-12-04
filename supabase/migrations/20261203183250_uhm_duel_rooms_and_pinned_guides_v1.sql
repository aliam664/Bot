-- 1. Expand uhm_score_events constraints for uncapped stakes & 'duel' game_kind
ALTER TABLE public.uhm_score_events
  DROP CONSTRAINT IF EXISTS uhm_score_events_game_kind_check,
  DROP CONSTRAINT IF EXISTS uhm_score_events_points_check;

ALTER TABLE public.uhm_score_events
  ADD CONSTRAINT uhm_score_events_game_kind_check
    CHECK (game_kind = ANY (ARRAY[
      'dooz'::text, 'word'::text, 'number'::text, 'either'::text,
      'chain'::text, 'quiz'::text, 'duel'::text, 'bonus'::text, 'medal'::text
    ])),
  ADD CONSTRAINT uhm_score_events_points_check
    CHECK (points <> 0 AND points >= -10000000 AND points <= 10000000);

-- 2. Group member username directory (enables @username tagging in duels)
CREATE TABLE IF NOT EXISTS public.uhm_chat_members (
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  user_id bigint NOT NULL CHECK (user_id > 0),
  username_lower text NULL,
  display_name text NOT NULL DEFAULT 'بازیکن',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS uhm_chat_members_username_idx
  ON public.uhm_chat_members (chat_id, username_lower)
  WHERE username_lower IS NOT NULL;

CREATE INDEX IF NOT EXISTS uhm_chat_members_global_username_idx
  ON public.uhm_chat_members (username_lower, updated_at DESC)
  WHERE username_lower IS NOT NULL;

ALTER TABLE public.uhm_chat_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.uhm_chat_members FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.uhm_chat_members TO service_role;

INSERT INTO public.uhm_chat_members (chat_id, user_id, username_lower, display_name, updated_at)
SELECT DISTINCT ON (g.chat_id, g.user_id)
  g.chat_id,
  g.user_id,
  NULLIF(lower(regexp_replace(COALESCE(g.username, ''), '^@+', '')), ''),
  LEFT(COALESCE(NULLIF(trim(g.user_name), ''), 'بازیکن'), 80),
  COALESCE(g.received_at, now())
FROM public.uhm_group_activity_messages g
WHERE g.chat_id < 0 AND g.user_id > 0
ORDER BY g.chat_id, g.user_id, g.received_at DESC NULLS LAST
ON CONFLICT (chat_id, user_id) DO UPDATE
  SET username_lower = COALESCE(EXCLUDED.username_lower, public.uhm_chat_members.username_lower),
      display_name = EXCLUDED.display_name,
      updated_at = GREATEST(public.uhm_chat_members.updated_at, EXCLUDED.updated_at);

CREATE OR REPLACE FUNCTION public.uhm_sync_member(
  p_chat bigint,
  p_user bigint,
  p_username text DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
BEGIN
  IF p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN;
  END IF;

  IF u_clean IS NOT NULL THEN
    UPDATE public.uhm_chat_members
    SET username_lower = NULL
    WHERE chat_id = p_chat
      AND username_lower = u_clean
      AND user_id <> p_user;
  END IF;

  INSERT INTO public.uhm_chat_members (chat_id, user_id, username_lower, display_name, updated_at)
  VALUES (p_chat, p_user, u_clean, n_clean, now())
  ON CONFLICT (chat_id, user_id) DO UPDATE
    SET username_lower = u_clean,
        display_name = n_clean,
        updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_sync_member(bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_sync_member(bigint, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_resolve_username(
  p_chat bigint,
  p_username text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  uid bigint;
  dname text;
BEGIN
  IF u_clean IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT user_id, display_name
  INTO uid, dname
  FROM public.uhm_chat_members
  WHERE chat_id = p_chat AND username_lower = u_clean
  ORDER BY updated_at DESC
  LIMIT 1;

  IF uid IS NULL THEN
    SELECT user_id, display_name
    INTO uid, dname
    FROM public.uhm_chat_members
    WHERE username_lower = u_clean
    ORDER BY updated_at DESC
    LIMIT 1;
  END IF;

  IF uid IS NULL THEN
    SELECT user_id, LEFT(COALESCE(NULLIF(trim(display_name), ''), u_clean), 80)
    INTO uid, dname
    FROM public.uhm_analytics_users
    WHERE lower(regexp_replace(COALESCE(username, ''), '^@+', '')) = u_clean
    ORDER BY last_seen DESC NULLS LAST
    LIMIT 1;
  END IF;

  IF uid IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'user_id', uid,
    'name', COALESCE(NULLIF(trim(dname), ''), '@' || u_clean),
    'username', u_clean
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_resolve_username(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_resolve_username(bigint, text) TO service_role;

-- 3. Duel table & Pinned Game-Group Guides table
CREATE TABLE IF NOT EXISTS public.uhm_duels (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  message_id bigint NULL,
  room text NOT NULL DEFAULT 'dice' CHECK (room IN ('dice', 'rps', 'dooz', 'quiz', 'number')),
  status text NOT NULL DEFAULT 'setup' CHECK (status IN ('setup', 'waiting', 'playing', 'won', 'draw', 'declined', 'cancelled', 'expired', 'forfeit')),
  stake integer NOT NULL DEFAULT 0 CHECK (stake >= 0 AND stake <= 10000000),
  challenger_id bigint NOT NULL CHECK (challenger_id > 0),
  challenger_name text NOT NULL DEFAULT 'بازیکن',
  challenger_username text NULL,
  opponent_id bigint NULL CHECK (opponent_id IS NULL OR opponent_id > 0),
  opponent_name text NOT NULL DEFAULT 'حریف',
  opponent_username text NULL,
  winner_id bigint NULL,
  state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary_note text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '3 minutes')
);

CREATE INDEX IF NOT EXISTS uhm_duels_chat_active_idx
  ON public.uhm_duels (chat_id, status, expires_at)
  WHERE status IN ('setup', 'waiting', 'playing');

ALTER TABLE public.uhm_duels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.uhm_duels FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.uhm_duels TO service_role;

CREATE TABLE IF NOT EXISTS public.uhm_group_guides (
  chat_id bigint PRIMARY KEY CHECK (chat_id < 0),
  pinned_message_id bigint NULL,
  guide_version integer NOT NULL DEFAULT 0,
  is_pinned boolean NOT NULL DEFAULT false,
  sending_until timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.uhm_group_guides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.uhm_group_guides FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.uhm_group_guides TO service_role;

INSERT INTO public.uhm_group_guides (chat_id, guide_version, is_pinned)
SELECT DISTINCT r.chat_id, 0, false
FROM public.uhm_fun_rounds r
JOIN public.uhm_group_activity_messages g ON g.chat_id = r.chat_id
WHERE r.chat_id < 0
ON CONFLICT (chat_id) DO NOTHING;

-- 4. Upgrade uhm_cleanup_take so active duels & pinned guide messages are NEVER deleted
CREATE OR REPLACE FUNCTION public.uhm_cleanup_take(p_limit integer DEFAULT 30)
RETURNS SETOF uhm_group_cleanup
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.uhm_group_cleanup
  SET state = 'dead',
      last_error = 'message exceeded retry window',
      lease_id = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE state = 'pending'
    AND sent_at <= now() - interval '47 hours'
    AND (lease_until IS NULL OR lease_until < now());

  RETURN QUERY
  WITH selected AS (
    SELECT q.chat_id, q.message_id
    FROM public.uhm_group_cleanup q
    WHERE q.state = 'pending'
      AND q.next_at <= now()
      AND q.due_at <= now()
      AND (q.lease_until IS NULL OR lease_until < now())
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_fun_rounds r
        WHERE r.chat_id = q.chat_id
          AND r.message_id = q.message_id
          AND r.state = 'open'
          AND (r.kind = 'number' OR r.expires_at > now())
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_dooz_games d
        WHERE d.chat_id = q.chat_id
          AND d.message_id = q.message_id
          AND d.status IN ('waiting', 'playing')
          AND d.expires_at > now()
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_duels dl
        WHERE dl.chat_id = q.chat_id
          AND dl.message_id = q.message_id
          AND dl.status IN ('setup', 'waiting', 'playing')
          AND dl.expires_at > now()
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_group_guides gg
        WHERE gg.chat_id = q.chat_id
          AND gg.pinned_message_id = q.message_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_chain_rounds cg
        WHERE cg.chat_id = q.chat_id
          AND cg.board_id = q.message_id
          AND (cg.state = 'open' OR (cg.state = 'done' AND cg.published_at IS NULL))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_chain_cleanup_messages cm
        JOIN public.uhm_chain_rounds cg ON cg.id = cm.round_id
        WHERE cm.chat_id = q.chat_id
          AND cm.message_id = q.message_id
          AND cg.state = 'open'
      )
    ORDER BY q.next_at, q.chat_id, q.message_id
    FOR UPDATE OF q SKIP LOCKED
    LIMIT LEAST(GREATEST(p_limit, 1), 30)
  )
  UPDATE public.uhm_group_cleanup q
  SET lease_id = gen_random_uuid(),
      lease_until = now() + interval '3 minutes',
      attempts = q.attempts + 1,
      updated_at = now()
  FROM selected s
  WHERE q.chat_id = s.chat_id
    AND q.message_id = s.message_id
  RETURNING q.*;
END;
$function$;

-- 5. Update uhm_user_total_points (includes legacy_dooz) + locked/available balance helpers
CREATE OR REPLACE FUNCTION public.uhm_user_total_points(p_chat bigint, p_user bigint)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  )
  SELECT COALESCE((
    SELECT GREATEST(0, SUM(pts))::int
    FROM (
      SELECT CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = p_user THEN 3 ELSE 0 END AS pts
      FROM public.uhm_dooz_games g
      CROSS JOIN cutoff c
      WHERE g.chat_id = p_chat
        AND g.created_at < c.v2_since
        AND g.status IN ('won', 'draw')
        AND g.o_user_id IS NOT NULL
        AND (g.x_user_id = p_user OR g.o_user_id = p_user)
      UNION ALL
      SELECT points AS pts FROM public.uhm_fun_points WHERE chat_id = p_chat AND user_id = p_user
      UNION ALL
      SELECT points AS pts FROM public.uhm_score_events WHERE chat_id = p_chat AND user_id = p_user
    ) s
  ), 0);
$$;

REVOKE ALL ON FUNCTION public.uhm_user_total_points(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_user_total_points(bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_user_locked_stake(
  p_chat bigint,
  p_user bigint,
  p_exclude_id bigint DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(SUM(stake), 0)::int
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND (p_exclude_id IS NULL OR id <> p_exclude_id)
    AND stake > 0
    AND expires_at > now()
    AND (
      (status = 'waiting' AND challenger_id = p_user)
      OR (status = 'playing' AND (challenger_id = p_user OR opponent_id = p_user))
    );
$$;

REVOKE ALL ON FUNCTION public.uhm_user_locked_stake(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_user_locked_stake(bigint, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_user_available_points(
  p_chat bigint,
  p_user bigint,
  p_exclude_id bigint DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT GREATEST(
    0,
    public.uhm_user_total_points(p_chat, p_user) - public.uhm_user_locked_stake(p_chat, p_user, p_exclude_id)
  );
$$;

REVOKE ALL ON FUNCTION public.uhm_user_available_points(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_user_available_points(bigint, bigint, bigint) TO service_role;

-- 6. Prevent synthetic bounty inflation in pure 1v1 duels while keeping streaks, medals, daily & overtakes
CREATE OR REPLACE FUNCTION public.uhm_process_engagement(
  p_chat bigint,
  p_game_kind text,
  p_source_id bigint,
  p_winner_id bigint,
  p_winner_name text,
  p_loser_ids bigint[],
  p_participants jsonb,
  p_prev_weekly jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  day_now date := (now() AT TIME ZONE 'Asia/Tehran')::date;
  w_start timestamptz := public.uhm_iran_week_start(now());
  notes text[] := ARRAY[]::text[];
  part jsonb;
  uid bigint;
  uname text;
  pr public.uhm_player_progress%ROWTYPE;
  new_kinds text[];
  daily_pts int;
  hot_loser_id bigint;
  hot_loser_name text;
  hot_loser_streak int := 0;
  new_winner_streak int := 0;
  mp jsonb;
  now_unlocked int;
  prev_unlocked int;
  newly_won_titles text[];
  medal_bonus int;
  new_weekly jsonb;
  old_rk int;
  new_rk int;
  passed_name text;
BEGIN
  IF p_chat >= 0 THEN
    RETURN NULL;
  END IF;

  IF p_participants IS NOT NULL AND jsonb_typeof(p_participants) = 'array' THEN
    FOR part IN SELECT * FROM jsonb_array_elements(p_participants) LOOP
      uid := NULLIF(part->>'user_id', '')::bigint;
      uname := LEFT(COALESCE(NULLIF(trim(part->>'name'), ''), 'بازیکن'), 80);
      IF uid IS NULL OR uid <= 0 THEN CONTINUE; END IF;

      PERFORM pg_advisory_xact_lock(hashtextextended('prog:' || p_chat || ':' || uid, 0));

      INSERT INTO public.uhm_player_progress (chat_id, user_id, user_name, unlocked_medals)
      VALUES (p_chat, uid, uname, 0)
      ON CONFLICT (chat_id, user_id) DO UPDATE
        SET user_name = EXCLUDED.user_name,
            updated_at = now();

      SELECT * INTO pr FROM public.uhm_player_progress
      WHERE chat_id = p_chat AND user_id = uid
      FOR UPDATE;

      IF pr.daily_day IS DISTINCT FROM day_now THEN
        new_kinds := ARRAY[p_game_kind];
        UPDATE public.uhm_player_progress
        SET daily_day = day_now,
            daily_kinds = new_kinds,
            daily_claimed = false,
            updated_at = now()
        WHERE chat_id = p_chat AND user_id = uid;
      ELSE
        IF NOT (p_game_kind = ANY(pr.daily_kinds)) THEN
          new_kinds := array_append(pr.daily_kinds, p_game_kind);
        ELSE
          new_kinds := pr.daily_kinds;
        END IF;

        IF cardinality(new_kinds) >= 3 AND NOT pr.daily_claimed THEN
          daily_pts := 6;
          UPDATE public.uhm_player_progress
          SET daily_kinds = new_kinds,
              daily_claimed = true,
              updated_at = now()
          WHERE chat_id = p_chat AND user_id = uid;

          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (
            p_chat,
            uid,
            uname,
            'bonus',
            (extract(epoch FROM day_now::timestamp)::bigint / 86400),
            'daily3:' || day_now::text,
            daily_pts
          )
          ON CONFLICT DO NOTHING;

          IF found THEN
            notes := array_append(notes, format('🎯 ۳ بازیِ امروز %s کامل شد (+%s امتیاز روزانه)', uname, daily_pts));
          END IF;
        ELSE
          UPDATE public.uhm_player_progress
          SET daily_kinds = new_kinds,
              updated_at = now()
          WHERE chat_id = p_chat AND user_id = uid;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF p_winner_id IS NOT NULL AND p_winner_id > 0 THEN
    uname := LEFT(COALESCE(NULLIF(trim(p_winner_name), ''), 'بازیکن'), 80);

    IF p_loser_ids IS NOT NULL AND cardinality(p_loser_ids) > 0 THEN
      SELECT user_id, user_name, win_streak
      INTO hot_loser_id, hot_loser_name, hot_loser_streak
      FROM public.uhm_player_progress
      WHERE chat_id = p_chat
        AND user_id = ANY(p_loser_ids)
        AND user_id <> p_winner_id
        AND win_streak >= 3
      ORDER BY win_streak DESC, updated_at DESC
      LIMIT 1;

      UPDATE public.uhm_player_progress
      SET win_streak = 0,
          updated_at = now()
      WHERE chat_id = p_chat
        AND user_id = ANY(p_loser_ids)
        AND user_id <> p_winner_id
        AND win_streak > 0;

      IF hot_loser_id IS NOT NULL AND hot_loser_streak >= 3 THEN
        IF p_game_kind = 'duel' THEN
          notes := array_append(notes, format('⚡ نوار %s برد پیاپیِ %s تو این دوئل شکسته شد!', hot_loser_streak, hot_loser_name));
        ELSE
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (p_chat, p_winner_id, uname, 'bonus', p_source_id, 'bounty:' || p_game_kind, 4)
          ON CONFLICT DO NOTHING;
          IF found THEN
            notes := array_append(notes, format('⚡ نوار %s بردِ %s قطع شد (+۴ امتیاز شکار رکورد)', hot_loser_streak, hot_loser_name));
          END IF;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.uhm_player_progress (chat_id, user_id, user_name, win_streak, best_streak, last_win_at, unlocked_medals)
    VALUES (p_chat, p_winner_id, uname, 1, 1, now(), 0)
    ON CONFLICT (chat_id, user_id) DO UPDATE
      SET user_name = EXCLUDED.user_name,
          win_streak = public.uhm_player_progress.win_streak + 1,
          best_streak = GREATEST(public.uhm_player_progress.best_streak, public.uhm_player_progress.win_streak + 1),
          last_win_at = now(),
          updated_at = now()
    RETURNING win_streak, unlocked_medals INTO new_winner_streak, prev_unlocked;

    IF new_winner_streak = 2 THEN
      notes := array_append(notes, format('🔥 %s دو دست پشت‌سرهم برد!', uname));
    ELSIF new_winner_streak >= 3 THEN
      notes := array_append(notes, format('🔥 %s رو نوار %s برد پیاپیه!', uname, new_winner_streak));
    END IF;

    mp := public.uhm_medal_profile(p_chat, p_winner_id);
    now_unlocked := COALESCE((mp->>'unlocked')::int, 0);
    IF now_unlocked > COALESCE(prev_unlocked, 0) THEN
      medal_bonus := (now_unlocked - COALESCE(prev_unlocked, 0)) * 5;
      UPDATE public.uhm_player_progress
      SET unlocked_medals = now_unlocked,
          updated_at = now()
      WHERE chat_id = p_chat AND user_id = p_winner_id;

      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_winner_id, uname, 'medal', now_unlocked, 'medal_level:' || now_unlocked::text, medal_bonus)
      ON CONFLICT DO NOTHING;

      SELECT array_agg(x->>'title')
      INTO newly_won_titles
      FROM (
        SELECT x
        FROM jsonb_array_elements(COALESCE(mp->'achievements', '[]'::jsonb)) x
        WHERE (x->>'unlocked')::boolean
        ORDER BY (x->>'threshold')::int DESC, (x->>'sort')::int DESC
        LIMIT GREATEST(1, now_unlocked - COALESCE(prev_unlocked, 0))
      ) sub;

      IF newly_won_titles IS NOT NULL AND cardinality(newly_won_titles) > 0 THEN
        notes := array_append(notes, format('🏅 مدال «%s» برای %s باز شد (+%s امتیاز)', array_to_string(newly_won_titles, '، '), uname, medal_bonus));
      END IF;
    END IF;

    IF p_prev_weekly IS NOT NULL AND jsonb_typeof(p_prev_weekly) = 'array' THEN
      new_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);

      SELECT (x->>'rank')::int INTO old_rk
      FROM jsonb_array_elements(p_prev_weekly) x
      WHERE (x->>'user_id')::bigint = p_winner_id
      LIMIT 1;

      SELECT (x->>'rank')::int INTO new_rk
      FROM jsonb_array_elements(new_weekly) x
      WHERE (x->>'user_id')::bigint = p_winner_id
      LIMIT 1;

      IF new_rk IS NOT NULL AND new_rk <= 5 AND (old_rk IS NULL OR new_rk < old_rk) THEN
        SELECT (x->>'name') INTO passed_name
        FROM jsonb_array_elements(p_prev_weekly) x
        WHERE (x->>'rank')::int = new_rk
          AND (x->>'user_id')::bigint <> p_winner_id
        LIMIT 1;

        IF passed_name IS NOT NULL THEN
          IF new_rk = 1 THEN
            notes := array_append(notes, format('👑 %s زد جلوتر از %s و رفت صدر جدول این هفته!', uname, passed_name));
          ELSE
            notes := array_append(notes, format('↑ %s تو جدول هفته رد شد از %s و رفت رتبهٔ %s', uname, passed_name, new_rk));
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  IF cardinality(notes) = 0 THEN
    RETURN NULL;
  END IF;
  RETURN array_to_string(notes, E'\n');
END;
$$;
