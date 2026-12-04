-- ============================================================================
-- UHM Telegram Bot — Natural Gamification & Retention Engine v1 (Part 2: Dooz, Speed Race & Quiet Spark)
-- ============================================================================

-- 22. Upgraded Dooz RPCs & Scoring Trigger (Direct Challenge, Point Wager, Golden 2x, Rematch, Engagement)
CREATE OR REPLACE FUNCTION public.uhm_dooz_json(g public.uhm_dooz_games)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT to_jsonb(g) || jsonb_build_object(
    'x_display', public.uhm_decorated_name(g.chat_id, g.x_user_id, g.x_name),
    'o_display', CASE WHEN g.o_user_id IS NOT NULL THEN public.uhm_decorated_name(g.chat_id, g.o_user_id, g.o_name) ELSE NULL END
  );
$$;

REVOKE ALL ON FUNCTION public.uhm_dooz_json(public.uhm_dooz_games) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_dooz_json(public.uhm_dooz_games) TO service_role;

DROP FUNCTION IF EXISTS public.uhm_dooz_create(bigint, bigint, text);

CREATE OR REPLACE FUNCTION public.uhm_dooz_create(
  p_chat bigint,
  p_user bigint,
  p_name text,
  p_target_user bigint DEFAULT NULL,
  p_target_name text DEFAULT NULL,
  p_stake integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
  clean_stake int := LEAST(GREATEST(COALESCE(p_stake, 0), 0), 10);
  my_pts int;
  tgt_id bigint := CASE WHEN p_target_user IS NOT NULL AND p_target_user > 0 AND p_target_user <> p_user THEN p_target_user ELSE NULL END;
  tgt_name text := CASE WHEN p_target_user IS NOT NULL AND p_target_user > 0 AND p_target_user <> p_user
                        THEN LEFT(COALESCE(NULLIF(trim(p_target_name), ''), 'حریف'), 80)
                        ELSE NULL END;
BEGIN
  IF p_chat >= 0 OR p_user <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(90028517);

  UPDATE public.uhm_dooz_games
  SET status = 'expired', updated_at = now()
  WHERE chat_id = p_chat
    AND x_user_id = p_user
    AND status IN ('waiting', 'playing')
    AND expires_at <= now();

  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE chat_id = p_chat
    AND x_user_id = p_user
    AND status IN ('waiting', 'playing')
    AND expires_at > now()
  ORDER BY id DESC
  LIMIT 1;

  IF found THEN
    RETURN jsonb_build_object('error', 'already_active', 'game', public.uhm_dooz_json(g));
  END IF;

  IF clean_stake > 0 THEN
    my_pts := public.uhm_user_total_points(p_chat, p_user);
    IF my_pts < clean_stake THEN
      RETURN jsonb_build_object('error', 'insufficient_points', 'have', my_pts, 'stake', clean_stake);
    END IF;
  END IF;

  INSERT INTO public.uhm_dooz_games (
    chat_id, x_user_id, x_name,
    is_golden, stake, target_user_id, target_name, target_until
  )
  VALUES (
    p_chat,
    p_user,
    LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80),
    (random() < 0.18),
    clean_stake,
    tgt_id,
    tgt_name,
    CASE WHEN tgt_id IS NOT NULL THEN now() + interval '90 seconds' ELSE NULL END
  )
  RETURNING * INTO g;

  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_dooz_create(bigint, bigint, text, bigint, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_dooz_create(bigint, bigint, text, bigint, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_dooz_action(
  p_id bigint,
  p_chat bigint,
  p_message bigint,
  p_user bigint,
  p_name text,
  p_action text,
  p_cell integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
  mark text;
  nextboard text;
  is_win boolean;
  opp_pts int;
BEGIN
  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_message
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF g.status IN ('waiting', 'playing') AND g.expires_at <= now() THEN
    UPDATE public.uhm_dooz_games
    SET status = 'expired', updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;
    RETURN jsonb_build_object('error', 'expired', 'game', public.uhm_dooz_json(g));
  END IF;

  IF p_action = 'decline' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF g.target_user_id IS NULL OR p_user <> g.target_user_id THEN
      RETURN jsonb_build_object('error', 'not_target');
    END IF;
    UPDATE public.uhm_dooz_games
    SET target_user_id = NULL,
        target_until = NULL,
        summary_note = format('%s جا خالی داد! هرکی پایه‌ست بزنه رو قبول بازی.', COALESCE(g.target_name, 'حریف')),
        updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;
    RETURN jsonb_build_object('game', public.uhm_dooz_json(g), 'declined', true);

  ELSIF p_action = 'join' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user = g.x_user_id THEN
      RETURN jsonb_build_object('error', 'self_join');
    END IF;
    IF g.target_user_id IS NOT NULL AND g.target_until IS NOT NULL AND g.target_until > now() AND p_user <> g.target_user_id THEN
      RETURN jsonb_build_object(
        'error', 'reserved_target',
        'target_name', COALESCE(g.target_name, 'حریف دعوت‌شده'),
        'secs_left', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (g.target_until - now())))::int)
      );
    END IF;
    IF g.stake > 0 THEN
      opp_pts := public.uhm_user_total_points(p_chat, p_user);
      IF opp_pts < g.stake THEN
        RETURN jsonb_build_object('error', 'insufficient_opponent_points', 'stake', g.stake, 'have', opp_pts);
      END IF;
    END IF;

    UPDATE public.uhm_dooz_games
    SET o_user_id = p_user,
        o_name = LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80),
        status = 'playing',
        turn = 'X',
        summary_note = NULL,
        updated_at = now(),
        expires_at = now() + interval '30 minutes'
    WHERE id = g.id
    RETURNING * INTO g;

  ELSIF p_action = 'cancel' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user <> g.x_user_id THEN
      RETURN jsonb_build_object('error', 'not_owner');
    END IF;
    UPDATE public.uhm_dooz_games
    SET status = 'cancelled', updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;

  ELSIF p_action = 'play' THEN
    IF g.status <> 'playing' THEN
      RETURN jsonb_build_object('error', 'not_playing', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user NOT IN (g.x_user_id, g.o_user_id) THEN
      RETURN jsonb_build_object('error', 'not_player');
    END IF;
    mark := CASE WHEN p_user = g.x_user_id THEN 'X' ELSE 'O' END;
    IF mark <> g.turn THEN
      RETURN jsonb_build_object('error', 'not_turn');
    END IF;
    IF p_cell IS NULL OR p_cell < 0 OR p_cell > 8 THEN
      RETURN jsonb_build_object('error', 'invalid_cell');
    END IF;
    IF substr(g.board, p_cell + 1, 1) <> '.' THEN
      RETURN jsonb_build_object('error', 'occupied');
    END IF;

    nextboard := overlay(g.board PLACING mark FROM p_cell + 1 FOR 1);
    SELECT EXISTS (
      SELECT 1
      FROM (VALUES (1,2,3),(4,5,6),(7,8,9),(1,4,7),(2,5,8),(3,6,9),(1,5,9),(3,5,7)) AS lines(a,b,c)
      WHERE substr(nextboard, a, 1) = mark
        AND substr(nextboard, b, 1) = mark
        AND substr(nextboard, c, 1) = mark
    ) INTO is_win;

    UPDATE public.uhm_dooz_games
    SET board = nextboard,
        turn = CASE mark WHEN 'X' THEN 'O' ELSE 'X' END,
        status = CASE
          WHEN is_win THEN 'won'
          WHEN position('.' IN nextboard) = 0 THEN 'draw'
          ELSE 'playing'
        END,
        winner_id = CASE WHEN is_win THEN p_user ELSE NULL END,
        updated_at = now(),
        expires_at = now() + interval '30 minutes'
    WHERE id = g.id
    RETURNING * INTO g;

  ELSE
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  SELECT * INTO g FROM public.uhm_dooz_games WHERE id = g.id;
  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_dooz_action(bigint, bigint, bigint, bigint, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_dooz_action(bigint, bigint, bigint, bigint, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_score_dooz_finished()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  cutoff timestamptz;
  lo bigint;
  hi bigint;
  day_now date;
  n int;
  eligible boolean;
  why text;
  mult int := CASE WHEN COALESCE(new.is_golden, false) THEN 2 ELSE 1 END;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  w_name text;
  l_id bigint;
  l_name text;
  notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  SELECT v2_since INTO cutoff FROM public.uhm_score_config WHERE id;
  IF old.status <> 'playing' OR new.status NOT IN ('won', 'draw') OR new.created_at < cutoff OR new.o_user_id IS NULL OR new.x_user_id = new.o_user_id THEN
    RETURN new;
  END IF;

  lo := LEAST(new.x_user_id, new.o_user_id);
  hi := GREATEST(new.x_user_id, new.o_user_id);
  day_now := (now() AT TIME ZONE 'Asia/Tehran')::date;

  PERFORM pg_advisory_xact_lock(hashtextextended('score:dooz:' || new.chat_id || ':' || lo || ':' || hi || ':' || day_now, 0));

  SELECT COUNT(*) INTO n
  FROM public.uhm_score_dooz_awards a
  WHERE a.chat_id = new.chat_id AND a.low_user = lo AND a.high_user = hi AND a.score_day = day_now AND a.eligible;

  why := CASE
    WHEN new.finish_reason = 'resigned' AND (position('X' IN new.board) = 0 OR position('O' IN new.board) = 0) THEN 'early_resignation'
    WHEN n >= 5 THEN 'pair_daily_cap'
    ELSE 'awarded'
  END;
  eligible := (why = 'awarded');

  INSERT INTO public.uhm_score_dooz_awards (game_id, chat_id, low_user, high_user, score_day, eligible, reason)
  VALUES (new.id, new.chat_id, lo, hi, day_now, eligible, why)
  ON CONFLICT DO NOTHING;

  IF NOT found THEN
    RETURN new;
  END IF;

  IF new.message_id IS NOT NULL THEN
    PERFORM public.uhm_cleanup_extend(new.chat_id, new.message_id, 15);
  END IF;

  IF NOT eligible THEN
    IF why = 'pair_daily_cap' THEN
      UPDATE public.uhm_dooz_games
      SET summary_note = 'سقف امتیاز روزانهٔ این دو هم‌بازی پر شده (تفریحی ثبت شد).'
      WHERE id = new.id;
    END IF;
    RETURN new;
  END IF;

  prev_weekly := public.uhm_window_standings(new.chat_id, w_start, NULL, 10);

  IF new.status = 'won' THEN
    w_name := CASE WHEN new.winner_id = new.x_user_id THEN new.x_name ELSE new.o_name END;
    l_id   := CASE WHEN new.winner_id = new.x_user_id THEN new.o_user_id ELSE new.x_user_id END;
    l_name := CASE WHEN new.winner_id = new.x_user_id THEN new.o_name ELSE new.x_name END;

    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES (new.chat_id, new.winner_id, w_name, 'dooz', new.id, 'win', 6 * mult)
    ON CONFLICT DO NOTHING;

    IF COALESCE(new.stake, 0) > 0 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES
        (new.chat_id, new.winner_id, w_name, 'dooz', new.id, 'wager_win', new.stake),
        (new.chat_id, l_id, l_name, 'dooz', new.id, 'wager_loss', -new.stake)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('⚔️ دوئل امتیازی: +%s از %s به %s رسید', new.stake, l_name, w_name));
    END IF;

    eng_note := public.uhm_process_engagement(
      new.chat_id, 'dooz', new.id,
      new.winner_id, w_name,
      ARRAY[l_id],
      jsonb_build_array(
        jsonb_build_object('user_id', new.x_user_id, 'name', new.x_name),
        jsonb_build_object('user_id', new.o_user_id, 'name', new.o_name)
      ),
      prev_weekly
    );
  ELSE
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES
      (new.chat_id, new.x_user_id, new.x_name, 'dooz', new.id, 'draw', 2 * mult),
      (new.chat_id, new.o_user_id, new.o_name, 'dooz', new.id, 'draw', 2 * mult)
    ON CONFLICT DO NOTHING;

    eng_note := public.uhm_process_engagement(
      new.chat_id, 'dooz', new.id,
      NULL, NULL,
      ARRAY[]::bigint[],
      jsonb_build_array(
        jsonb_build_object('user_id', new.x_user_id, 'name', new.x_name),
        jsonb_build_object('user_id', new.o_user_id, 'name', new.o_name)
      ),
      prev_weekly
    );
  END IF;

  IF eng_note IS NOT NULL THEN
    notes := array_append(notes, eng_note);
  END IF;

  IF cardinality(notes) > 0 THEN
    UPDATE public.uhm_dooz_games
    SET summary_note = array_to_string(notes, E'\n')
    WHERE id = new.id;
  END IF;

  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.uhm_dooz_resign(
  p_id bigint,
  p_chat bigint,
  p_message bigint,
  p_user bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
BEGIN
  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_message
  FOR UPDATE;

  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF g.status = 'playing' AND g.expires_at <= now() THEN
    UPDATE public.uhm_dooz_games SET status = 'expired', updated_at = now() WHERE id = g.id RETURNING * INTO g;
    RETURN jsonb_build_object('error', 'expired', 'game', public.uhm_dooz_json(g));
  END IF;
  IF g.status <> 'playing' THEN RETURN jsonb_build_object('error', 'not_playing', 'game', public.uhm_dooz_json(g)); END IF;
  IF p_user NOT IN (g.x_user_id, g.o_user_id) THEN RETURN jsonb_build_object('error', 'not_player'); END IF;

  UPDATE public.uhm_dooz_games
  SET status = 'won',
      winner_id = CASE WHEN p_user = g.x_user_id THEN g.o_user_id ELSE g.x_user_id END,
      finish_reason = 'resigned',
      updated_at = now()
  WHERE id = g.id;

  SELECT * INTO g FROM public.uhm_dooz_games WHERE id = p_id;
  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_dooz_resign(bigint, bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_dooz_resign(bigint, bigint, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_dooz_rematch(
  p_prev_id bigint,
  p_chat bigint,
  p_user bigint,
  p_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  prev public.uhm_dooz_games%ROWTYPE;
  rival_id bigint := NULL;
  rival_name text := NULL;
BEGIN
  SELECT * INTO prev FROM public.uhm_dooz_games WHERE id = p_prev_id AND chat_id = p_chat;
  IF found AND prev.o_user_id IS NOT NULL THEN
    IF p_user = prev.x_user_id THEN
      rival_id := prev.o_user_id;
      rival_name := prev.o_name;
    ELSIF p_user = prev.o_user_id THEN
      rival_id := prev.x_user_id;
      rival_name := prev.x_name;
    END IF;
  END IF;
  RETURN public.uhm_dooz_create(p_chat, p_user, p_name, rival_id, rival_name, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_dooz_rematch(bigint, bigint, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_dooz_rematch(bigint, bigint, bigint, text) TO service_role;

-- 23. Upgraded Speed Word Race (/chain) RPCs: 1-Click Auto-Ready, 25s Auto-Start, Golden 2x, Champion Bonus & Engagement
CREATE OR REPLACE FUNCTION public.uhm_race_create(
  p_chat bigint,
  p_user bigint,
  p_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
BEGIN
  IF p_chat IS NULL OR p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('race-create:' || p_chat, 0));

  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds WHERE chat_id = p_chat AND state = 'open') THEN
    RETURN jsonb_build_object('error', 'old_game_open');
  END IF;

  SELECT * INTO g
  FROM public.uhm_race_matches
  WHERE chat_id = p_chat AND state IN ('lobby', 'playing')
  FOR UPDATE;

  IF found THEN
    RETURN jsonb_build_object('error', 'already_open', 'id', g.id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.uhm_race_matches
    WHERE chat_id = p_chat AND created_at > clock_timestamp() - interval '6 seconds'
  ) THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  INSERT INTO public.uhm_race_matches (chat_id, owner_id, is_golden)
  VALUES (p_chat, p_user, (random() < 0.18))
  RETURNING * INTO g;

  INSERT INTO public.uhm_race_players (match_id, user_id, user_name, ready)
  VALUES (g.id, p_user, LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), true);

  RETURN public.uhm_race_view(g.id, p_chat);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_race_create(bigint, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_race_create(bigint, bigint, text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_race_lobby(
  p_id bigint,
  p_chat bigint,
  p_board bigint,
  p_user bigint,
  p_name text,
  p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  n int;
  unready int;
  chosen text[];
  clean_n text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
BEGIN
  SELECT * INTO g
  FROM public.uhm_race_matches
  WHERE id = p_id AND chat_id = p_chat AND board_id = p_board
  FOR UPDATE;

  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF g.state <> 'lobby' THEN RETURN jsonb_build_object('error', 'closed'); END IF;
  IF g.lobby_deadline <= clock_timestamp() THEN
    UPDATE public.uhm_race_matches
    SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'lobby_timeout', revision = revision + 1
    WHERE id = p_id;
    RETURN jsonb_build_object('error', 'expired');
  END IF;
  IF p_user IS NULL OR p_user <= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;

  IF p_action IN ('join', 'ready') THEN
    SELECT COUNT(*) INTO n FROM public.uhm_race_players WHERE match_id = p_id;
    IF n >= 20 AND NOT EXISTS (SELECT 1 FROM public.uhm_race_players WHERE match_id = p_id AND user_id = p_user) THEN
      RETURN jsonb_build_object('error', 'full');
    END IF;

    INSERT INTO public.uhm_race_players (match_id, user_id, user_name, ready)
    VALUES (p_id, p_user, clean_n, true)
    ON CONFLICT (match_id, user_id) DO UPDATE
      SET ready = true,
          user_name = EXCLUDED.user_name;

    SELECT COUNT(*) INTO n FROM public.uhm_race_players WHERE match_id = p_id AND ready;
    IF n >= 2 AND g.auto_start_at IS NULL THEN
      UPDATE public.uhm_race_matches
      SET auto_start_at = LEAST(g.lobby_deadline, clock_timestamp() + interval '25 seconds')
      WHERE id = p_id;
    END IF;

  ELSIF p_action = 'start' THEN
    SELECT COUNT(*), COUNT(*) FILTER (WHERE NOT ready)
    INTO n, unready
    FROM public.uhm_race_players
    WHERE match_id = p_id;

    IF n < 2 THEN RETURN jsonb_build_object('error', 'need_two'); END IF;

    IF p_user <> g.owner_id THEN
      IF NOT EXISTS (SELECT 1 FROM public.uhm_race_players WHERE match_id = p_id AND user_id = p_user)
         OR g.created_at > clock_timestamp() - interval '20 seconds' THEN
        RETURN jsonb_build_object('error', 'owner_only');
      END IF;
    END IF;

    IF unready > 0 THEN
      UPDATE public.uhm_race_players SET ready = true WHERE match_id = p_id;
    END IF;

    SELECT array_agg(letter) INTO chosen
    FROM (
      SELECT unnest(ARRAY['ا','ب','پ','ت','ج','چ','د','ر','س','ش','ف','ک','گ','ل','م','ن','و','ه','ی']) AS letter
      ORDER BY random()
      LIMIT 5
    ) x;

    UPDATE public.uhm_race_matches
    SET state = 'playing',
        started_at = clock_timestamp(),
        stage = 1,
        letters = chosen,
        deadline = NULL,
        stage_prompt_id = NULL,
        auto_start_at = NULL,
        revision = revision + 1
    WHERE id = p_id;

  ELSIF p_action = 'cancel' THEN
    IF p_user <> g.owner_id THEN RETURN jsonb_build_object('error', 'owner_only'); END IF;
    UPDATE public.uhm_race_matches
    SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'cancelled', revision = revision + 1
    WHERE id = p_id;
  ELSE
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  UPDATE public.uhm_race_matches SET revision = revision + 1 WHERE id = p_id;
  RETURN public.uhm_race_view(p_id, p_chat);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_race_lobby(bigint, bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_race_lobby(bigint, bigint, bigint, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_race_expire()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  ended bigint[] := '{}';
  advanced bigint[] := '{}';
  started bigint[] := '{}';
  n_ready int;
  chosen text[];
BEGIN
  FOR g IN
    SELECT *
    FROM public.uhm_race_matches
    WHERE state = 'lobby'
      AND board_id IS NOT NULL
      AND auto_start_at IS NOT NULL
      AND auto_start_at <= clock_timestamp()
      AND lobby_deadline > clock_timestamp()
    ORDER BY auto_start_at
    FOR UPDATE SKIP LOCKED
    LIMIT 50
  LOOP
    SELECT COUNT(*) INTO n_ready FROM public.uhm_race_players WHERE match_id = g.id AND ready;
    IF n_ready >= 2 THEN
      SELECT array_agg(letter) INTO chosen
      FROM (
        SELECT unnest(ARRAY['ا','ب','پ','ت','ج','چ','د','ر','س','ش','ف','ک','گ','ل','م','ن','و','ه','ی']) AS letter
        ORDER BY random()
        LIMIT 5
      ) x;

      UPDATE public.uhm_race_matches
      SET state = 'playing',
          started_at = clock_timestamp(),
          stage = 1,
          letters = chosen,
          deadline = NULL,
          stage_prompt_id = NULL,
          auto_start_at = NULL,
          revision = revision + 1
      WHERE id = g.id;
      started := array_append(started, g.id);
    END IF;
  END LOOP;

  FOR g IN
    SELECT *
    FROM public.uhm_race_matches
    WHERE (state = 'lobby' AND lobby_deadline <= clock_timestamp())
       OR (state = 'playing' AND deadline IS NOT NULL AND deadline <= clock_timestamp())
    ORDER BY COALESCE(deadline, lobby_deadline)
    FOR UPDATE SKIP LOCKED
    LIMIT 100
  LOOP
    IF g.state = 'lobby' THEN
      UPDATE public.uhm_race_matches
      SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'lobby_timeout', revision = revision + 1
      WHERE id = g.id;
      ended := array_append(ended, g.id);
    ELSIF g.deadline <= clock_timestamp() THEN
      PERFORM public.uhm_race_advance(g.id, g.letters[g.stage], NULL, NULL, NULL, NULL);
      advanced := array_append(advanced, g.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'started', to_jsonb(started),
    'cancelled', to_jsonb(ended),
    'advanced', to_jsonb(advanced)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_race_expire() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_race_expire() TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_race_advance(
  p_id bigint,
  p_letter text,
  p_user bigint,
  p_name text,
  p_word text,
  p_msg bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  p record;
  maxwins int;
  ties int;
  used int;
  raw_pts int;
  pts int;
  mult int;
  daily_cap int;
  scores jsonb := '[]'::jsonb;
  winner boolean;
  ts timestamptz;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  sole_winner_id bigint := NULL;
  sole_winner_name text := NULL;
  loser_ids bigint[] := ARRAY[]::bigint[];
  participants jsonb := '[]'::jsonb;
  eng_note text;
BEGIN
  SELECT * INTO g FROM public.uhm_race_matches WHERE id = p_id FOR UPDATE;
  IF NOT found OR g.state <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing');
  END IF;
  IF g.deadline IS NULL OR p_letter <> g.letters[g.stage] THEN
    RETURN jsonb_build_object('error', 'not_started');
  END IF;

  INSERT INTO public.uhm_race_stages (match_id, stage, letter, winner_id, winner_name, word, message_id)
  VALUES (g.id, g.stage, p_letter, p_user, p_name, p_word, p_msg)
  ON CONFLICT DO NOTHING;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'duplicate');
  END IF;

  IF g.stage = 5 THEN
    ts := clock_timestamp();
    mult := CASE WHEN g.is_golden THEN 2 ELSE 1 END;
    daily_cap := CASE WHEN g.is_golden THEN 18 ELSE 12 END;
    prev_weekly := public.uhm_window_standings(g.chat_id, w_start, NULL, 10);

    SELECT COALESCE(MAX(n), 0) INTO maxwins
    FROM (
      SELECT COUNT(*)::int AS n
      FROM public.uhm_race_stages
      WHERE match_id = g.id AND winner_id IS NOT NULL
      GROUP BY winner_id
    ) q;

    SELECT COUNT(*) INTO ties
    FROM (
      SELECT winner_id
      FROM public.uhm_race_stages
      WHERE match_id = g.id AND winner_id IS NOT NULL
      GROUP BY winner_id
      HAVING COUNT(*) = maxwins
    ) q;

    FOR p IN
      SELECT
        pl.user_id,
        pl.user_name,
        (SELECT COUNT(*)::int FROM public.uhm_race_stages s WHERE s.match_id = g.id AND s.winner_id = pl.user_id) AS wins
      FROM public.uhm_race_players pl
      WHERE pl.match_id = g.id
      ORDER BY pl.user_id
    LOOP
      participants := participants || jsonb_build_array(jsonb_build_object('user_id', p.user_id, 'name', p.user_name));

      PERFORM pg_advisory_xact_lock(hashtextextended('chain:' || g.chat_id || ':' || p.user_id || ':' || (ts AT TIME ZONE 'Asia/Tehran')::date::text, 0));

      SELECT COALESCE(SUM(points), 0)::int INTO used
      FROM public.uhm_score_events
      WHERE game_kind = 'chain'
        AND chat_id = g.chat_id
        AND user_id = p.user_id
        AND (occurred_at AT TIME ZONE 'Asia/Tehran')::date = (ts AT TIME ZONE 'Asia/Tehran')::date;

      winner := (p.wins > 0 AND p.wins = maxwins AND ties = 1);
      IF winner THEN
        sole_winner_id := p.user_id;
        sole_winner_name := p.user_name;
      ELSE
        loser_ids := array_append(loser_ids, p.user_id);
      END IF;

      raw_pts := (p.wins + CASE WHEN winner THEN 3 ELSE 0 END) * mult;
      pts := GREATEST(0, LEAST(raw_pts, daily_cap - used));

      IF pts > 0 THEN
        INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points, occurred_at)
        VALUES (g.chat_id, p.user_id, p.user_name, 'chain', -g.id, 'race', pts, ts)
        ON CONFLICT DO NOTHING;
      END IF;

      scores := scores || jsonb_build_array(jsonb_build_object(
        'user_id', p.user_id,
        'name', p.user_name,
        'round_wins', p.wins,
        'points', pts,
        'winner', winner
      ));
    END LOOP;

    UPDATE public.uhm_race_matches
    SET state = 'done',
        deadline = NULL,
        finished_at = ts,
        finish_reason = 'complete',
        result = jsonb_build_object(
          'scores', scores,
          'stages', 5,
          'is_golden', g.is_golden
        ),
        revision = revision + 1
    WHERE id = g.id;

    eng_note := public.uhm_process_engagement(
      g.chat_id, 'chain', -g.id,
      sole_winner_id, sole_winner_name,
      loser_ids, participants, prev_weekly
    );

    IF eng_note IS NOT NULL THEN
      UPDATE public.uhm_race_matches
      SET summary_note = eng_note,
          result = result || jsonb_build_object('summary_note', eng_note)
      WHERE id = g.id;
    END IF;
  ELSE
    UPDATE public.uhm_race_matches
    SET stage = stage + 1,
        deadline = NULL,
        stage_prompt_id = NULL,
        revision = revision + 1
    WHERE id = g.id;
  END IF;

  RETURN public.uhm_race_view(g.id, g.chat_id);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_race_advance(bigint, text, bigint, text, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_race_advance(bigint, text, bigint, text, text, bigint) TO service_role;

-- Extend race result message lifetime to 15 minutes instead of 5 minutes
CREATE OR REPLACE FUNCTION public.uhm_race_result_complete(
  p_id bigint,
  p_lease uuid,
  p_message bigint,
  p_sent_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
BEGIN
  IF p_message <= 0 OR p_sent_at IS NULL OR p_sent_at > clock_timestamp() + interval '2 minutes' OR p_sent_at < clock_timestamp() - interval '47 hours' THEN
    RETURN false;
  END IF;

  UPDATE public.uhm_race_matches
  SET result_message_id = p_message,
      result_published_at = clock_timestamp(),
      result_lease = NULL,
      result_lease_until = NULL
  WHERE id = p_id
    AND state IN ('done', 'cancelled')
    AND result_published_at IS NULL
    AND result_lease = p_lease
  RETURNING * INTO g;

  IF NOT found THEN RETURN false; END IF;

  DELETE FROM public.uhm_race_messages WHERE chat_id = g.chat_id AND message_id = p_message;
  PERFORM public.uhm_cleanup_enqueue(g.chat_id, p_message, p_sent_at, 'bot');
  PERFORM public.uhm_cleanup_extend(g.chat_id, p_message, 15);
  PERFORM public.uhm_race_queue(g.id);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_race_result_complete(bigint, uuid, bigint, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_race_result_complete(bigint, uuid, bigint, timestamptz) TO service_role;

-- 24. Respectful, Anti-Spam Quiet-Group Golden Spark
CREATE OR REPLACE FUNCTION public.uhm_claim_quiet_group_spark()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  tehran_hr int := EXTRACT(HOUR FROM (now() AT TIME ZONE 'Asia/Tehran'))::int;
  cand record;
  chosen_kind text;
  res jsonb;
BEGIN
  IF tehran_hr < 14 OR tehran_hr > 22 THEN
    RETURN NULL;
  END IF;

  IF NOT pg_try_advisory_xact_lock(90028599) THEN
    RETURN NULL;
  END IF;

  SELECT
    ga.chat_id,
    MAX(ga.message_id) AS last_msg_id,
    MAX(ga.sent_at) AS last_msg_at
  INTO cand
  FROM public.uhm_group_activity_messages ga
  LEFT JOIN public.uhm_group_sparks sp ON sp.chat_id = ga.chat_id
  WHERE ga.chat_id < 0
    AND ga.sent_at > now() - interval '7 days'
  GROUP BY ga.chat_id, sp.last_spark_at, sp.last_human_msg_id
  HAVING MAX(ga.sent_at) <= now() - interval '4 hours'
    AND (sp.last_human_msg_id IS NULL OR MAX(ga.message_id) > sp.last_human_msg_id)
    AND (sp.last_spark_at IS NULL OR sp.last_spark_at <= now() - interval '8 hours')
    AND (
      (SELECT COUNT(*) FROM public.uhm_fun_rounds f WHERE f.chat_id = ga.chat_id) +
      (SELECT COUNT(*) FROM public.uhm_dooz_games d WHERE d.chat_id = ga.chat_id)
    ) >= 5
    AND NOT EXISTS (SELECT 1 FROM public.uhm_fun_rounds f WHERE f.chat_id = ga.chat_id AND f.state = 'open')
    AND NOT EXISTS (SELECT 1 FROM public.uhm_dooz_games d WHERE d.chat_id = ga.chat_id AND d.status IN ('waiting', 'playing') AND d.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM public.uhm_race_matches r WHERE r.chat_id = ga.chat_id AND r.state IN ('lobby', 'playing'))
  ORDER BY MAX(ga.sent_at) DESC
  LIMIT 1;

  IF cand IS NULL OR cand.chat_id IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.uhm_group_sparks (chat_id, last_spark_at, last_human_msg_id)
  VALUES (cand.chat_id, now(), cand.last_msg_id)
  ON CONFLICT (chat_id) DO UPDATE
    SET last_spark_at = now(),
        last_human_msg_id = EXCLUDED.last_human_msg_id;

  chosen_kind := CASE WHEN random() < 0.5 THEN 'quiz' ELSE 'word' END;
  res := public.uhm_fun_start(cand.chat_id, 0, chosen_kind, true);
  IF res ? 'error' THEN
    RETURN NULL;
  END IF;

  RETURN res->'round';
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_claim_quiet_group_spark() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_claim_quiet_group_spark() TO service_role;
