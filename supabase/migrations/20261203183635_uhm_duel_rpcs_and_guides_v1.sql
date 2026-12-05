-- 7. Internal helpers for Duel Quiz, Mastermind feedback, View rendering, and Pot settlement
CREATE OR REPLACE FUNCTION public.uhm_duel_pick_quiz(p_exclude integer[] DEFAULT '{}'::integer[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  b record;
  orig_opts jsonb;
  ans_text text;
  shuf jsonb;
  corr_idx int;
BEGIN
  SELECT item_id, payload
  INTO b
  FROM public.uhm_fun_bank
  WHERE kind = 'quiz'
    AND NOT (item_id = ANY(COALESCE(p_exclude, '{}'::integer[])))
  ORDER BY random()
  LIMIT 1;

  IF NOT found THEN
    SELECT item_id, payload INTO b FROM public.uhm_fun_bank WHERE kind = 'quiz' ORDER BY random() LIMIT 1;
  END IF;

  orig_opts := b.payload->'options';
  ans_text := orig_opts->>((b.payload->>'correct_index')::int);

  SELECT jsonb_agg(val ORDER BY r)
  INTO shuf
  FROM (
    SELECT val, random() AS r
    FROM jsonb_array_elements_text(orig_opts) AS val
  ) t;

  SELECT ord - 1 INTO corr_idx
  FROM jsonb_array_elements_text(shuf) WITH ORDINALITY AS t(val, ord)
  WHERE val = ans_text
  LIMIT 1;

  RETURN jsonb_build_object(
    'item_id', b.item_id,
    'question', b.payload->>'question',
    'options', shuf,
    'correct_idx', COALESCE(corr_idx, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_pick_quiz(integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_pick_quiz(integer[]) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_mastermind_squares(p_secret text, p_guess text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  s_used boolean[] := ARRAY[false, false, false, false];
  res text[] := ARRAY['X', 'X', 'X', 'X'];
  i int;
  j int;
BEGIN
  FOR i IN 1..4 LOOP
    IF substr(p_secret, i, 1) = substr(p_guess, i, 1) THEN
      res[i] := 'G';
      s_used[i] := true;
    END IF;
  END LOOP;

  FOR i IN 1..4 LOOP
    IF res[i] <> 'G' THEN
      FOR j IN 1..4 LOOP
        IF NOT s_used[j] AND substr(p_secret, j, 1) = substr(p_guess, i, 1) THEN
          res[i] := 'Y';
          s_used[j] := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  RETURN array_to_string(res, '');
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_mastermind_squares(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_mastermind_squares(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_init_state(p_room text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  q jsonb;
BEGIN
  IF p_room = 'dice' THEN
    RETURN jsonb_build_object(
      'round', 1,
      'c_roll', NULL,
      'o_roll', NULL,
      'c_rolling', false,
      'o_rolling', false,
      'history', '[]'::jsonb
    );
  ELSIF p_room = 'rps' THEN
    RETURN jsonb_build_object(
      'round', 1,
      'c_score', 0,
      'o_score', 0,
      'c_pick', NULL,
      'o_pick', NULL,
      'history', '[]'::jsonb
    );
  ELSIF p_room = 'dooz' THEN
    RETURN jsonb_build_object(
      'board', '.........',
      'x_is_challenger', (random() < 0.5),
      'turn', 'X',
      'moves', 0
    );
  ELSIF p_room = 'quiz' THEN
    q := public.uhm_duel_pick_quiz('{}'::integer[]);
    RETURN jsonb_build_object(
      'q_num', 1,
      'c_score', 0,
      'o_score', 0,
      'used_ids', jsonb_build_array(q->'item_id'),
      'question', q->>'question',
      'options', q->'options',
      'correct_idx', (q->>'correct_idx')::int,
      'c_missed', false,
      'o_missed', false,
      'history', '[]'::jsonb
    );
  ELSE
    RETURN jsonb_build_object(
      'secret', lpad(floor(random() * 10000)::int::text, 4, '0'),
      'guesses', '[]'::jsonb
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_init_state(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_init_state(text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_settle_internal(
  p_duel_id bigint,
  p_final_status text,
  p_winner_id bigint,
  p_new_state jsonb
)
RETURNS public.uhm_duels
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  loser_id bigint;
  w_name text;
  l_name text;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  eng_note text;
  extra_note text := NULL;
BEGIN
  SELECT * INTO d FROM public.uhm_duels WHERE id = p_duel_id FOR UPDATE;
  IF d.status NOT IN ('playing', 'waiting') THEN
    RETURN d;
  END IF;

  prev_weekly := public.uhm_window_standings(d.chat_id, w_start, NULL, 10);

  IF p_winner_id IS NOT NULL AND d.opponent_id IS NOT NULL THEN
    IF p_winner_id = d.challenger_id THEN
      loser_id := d.opponent_id;
      w_name := d.challenger_name;
      l_name := d.opponent_name;
    ELSE
      loser_id := d.challenger_id;
      w_name := d.opponent_name;
      l_name := d.challenger_name;
    END IF;

    IF d.stake > 0 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES
        (d.chat_id, p_winner_id, w_name, 'duel', d.id, 'duel_win', d.stake),
        (d.chat_id, loser_id, l_name, 'duel', d.id, 'duel_loss', -d.stake)
      ON CONFLICT DO NOTHING;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.uhm_score_events
        WHERE chat_id = d.chat_id
          AND user_id = p_winner_id
          AND game_kind = 'duel'
          AND event_key = 'duel_friendly'
          AND occurred_at > now() - interval '20 minutes'
      ) THEN
        INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        VALUES (d.chat_id, p_winner_id, w_name, 'duel', d.id, 'duel_friendly', 2)
        ON CONFLICT DO NOTHING;
        extra_note := format('+۲ امتیاز برد افتخاری برای %s ثبت شد', w_name);
      END IF;
    END IF;

    eng_note := public.uhm_process_engagement(
      d.chat_id,
      'duel',
      d.id,
      p_winner_id,
      w_name,
      ARRAY[loser_id],
      jsonb_build_array(
        jsonb_build_object('user_id', d.challenger_id, 'name', d.challenger_name),
        jsonb_build_object('user_id', d.opponent_id, 'name', d.opponent_name)
      ),
      prev_weekly
    );

    IF extra_note IS NOT NULL AND eng_note IS NOT NULL THEN
      eng_note := extra_note || E'\n' || eng_note;
    ELSIF extra_note IS NOT NULL THEN
      eng_note := extra_note;
    END IF;
  ELSIF p_final_status = 'draw' AND d.opponent_id IS NOT NULL THEN
    eng_note := public.uhm_process_engagement(
      d.chat_id,
      'duel',
      d.id,
      NULL,
      NULL,
      ARRAY[]::bigint[],
      jsonb_build_array(
        jsonb_build_object('user_id', d.challenger_id, 'name', d.challenger_name),
        jsonb_build_object('user_id', d.opponent_id, 'name', d.opponent_name)
      ),
      prev_weekly
    );
  END IF;

  UPDATE public.uhm_duels
  SET status = p_final_status,
      winner_id = p_winner_id,
      state_json = COALESCE(p_new_state, state_json),
      summary_note = eng_note,
      updated_at = now(),
      expires_at = now()
  WHERE id = p_duel_id
  RETURNING * INTO d;

  RETURN d;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_settle_internal(bigint, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_settle_internal(bigint, text, bigint, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_view(d public.uhm_duels)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_avail int := public.uhm_user_available_points(d.chat_id, d.challenger_id, d.id);
  o_avail int := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(d.chat_id, d.opponent_id, d.id) ELSE NULL END;
  max_stake int := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;
  pub_state jsonb := d.state_json;
  c_disp text := public.uhm_decorated_name(d.chat_id, d.challenger_id, d.challenger_name);
  o_disp text := CASE
    WHEN d.opponent_id IS NOT NULL THEN public.uhm_decorated_name(d.chat_id, d.opponent_id, d.opponent_name)
    ELSE d.opponent_name
  END;
BEGIN
  IF d.status = 'playing' THEN
    IF d.room = 'rps' THEN
      pub_state := (pub_state - 'c_pick' - 'o_pick') || jsonb_build_object(
        'c_locked', (d.state_json->'c_pick' IS NOT NULL AND d.state_json->>'c_pick' IS NOT NULL),
        'o_locked', (d.state_json->'o_pick' IS NOT NULL AND d.state_json->>'o_pick' IS NOT NULL)
      );
    ELSIF d.room = 'quiz' THEN
      pub_state := pub_state - 'correct_idx';
    ELSIF d.room = 'number' THEN
      pub_state := pub_state - 'secret';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', d.id,
    'chat_id', d.chat_id,
    'message_id', d.message_id,
    'room', d.room,
    'status', d.status,
    'stake', d.stake,
    'pot', d.stake * 2,
    'challenger_id', d.challenger_id,
    'challenger_name', d.challenger_name,
    'challenger_disp', c_disp,
    'opponent_id', d.opponent_id,
    'opponent_name', d.opponent_name,
    'opponent_disp', o_disp,
    'opponent_username', d.opponent_username,
    'winner_id', d.winner_id,
    'c_avail', c_avail,
    'o_avail', o_avail,
    'max_stake', max_stake,
    'state', pub_state,
    'summary_note', d.summary_note,
    'secs_left', GREATEST(0, CEIL(EXTRACT(EPOCH FROM (d.expires_at - now())))::int)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_view(public.uhm_duels) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_view(public.uhm_duels) TO service_role;

-- 8. Duel Lifecycle RPCs
CREATE OR REPLACE FUNCTION public.uhm_duel_create(
  p_chat bigint,
  p_challenger_id bigint,
  p_challenger_name text,
  p_challenger_username text DEFAULT NULL,
  p_opponent_id bigint DEFAULT NULL,
  p_opponent_name text DEFAULT NULL,
  p_opponent_username text DEFAULT NULL,
  p_room text DEFAULT NULL,
  p_stake integer DEFAULT NULL,
  p_all_in boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_opp_id bigint := p_opponent_id;
  v_opp_user text := NULLIF(lower(regexp_replace(trim(COALESCE(p_opponent_username, '')), '^@+', '')), '');
  v_chal_user text := NULLIF(lower(regexp_replace(trim(COALESCE(p_challenger_username, '')), '^@+', '')), '');
  v_opp_name text := LEFT(COALESCE(NULLIF(trim(p_opponent_name), ''), CASE WHEN v_opp_user IS NOT NULL THEN '@' || v_opp_user ELSE 'حریف' END), 80);
  v_chal_name text := LEFT(COALESCE(NULLIF(trim(p_challenger_name), ''), 'بازیکن'), 80);
  resolved jsonb;
  c_avail int;
  o_avail int;
  max_common int;
  v_room text := CASE WHEN p_room IN ('dice', 'rps', 'dooz', 'quiz', 'number') THEN p_room ELSE 'dice' END;
  v_stake int;
  v_status text;
  d public.uhm_duels%ROWTYPE;
BEGIN
  IF p_chat >= 0 OR p_challenger_id IS NULL OR p_challenger_id <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  PERFORM public.uhm_sync_member(p_chat, p_challenger_id, v_chal_user, v_chal_name);

  IF v_opp_id IS NULL AND v_opp_user IS NOT NULL THEN
    resolved := public.uhm_resolve_username(p_chat, v_opp_user);
    IF resolved IS NOT NULL THEN
      v_opp_id := (resolved->>'user_id')::bigint;
      v_opp_name := COALESCE(NULLIF(resolved->>'name', ''), '@' || v_opp_user);
    END IF;
  END IF;

  IF v_opp_id IS NULL AND v_opp_user IS NULL THEN
    RETURN jsonb_build_object('error', 'missing_target');
  END IF;

  IF (v_opp_id IS NOT NULL AND v_opp_id = p_challenger_id)
     OR (v_opp_user IS NOT NULL AND v_chal_user IS NOT NULL AND v_opp_user = v_chal_user) THEN
    RETURN jsonb_build_object('error', 'self_duel');
  END IF;

  UPDATE public.uhm_duels
  SET status = 'cancelled', updated_at = now(), expires_at = now()
  WHERE chat_id = p_chat
    AND challenger_id = p_challenger_id
    AND status = 'setup';

  IF EXISTS (
    SELECT 1 FROM public.uhm_duels
    WHERE chat_id = p_chat
      AND status = 'playing'
      AND expires_at > now()
      AND (challenger_id = p_challenger_id OR opponent_id = p_challenger_id)
  ) THEN
    RETURN jsonb_build_object('error', 'already_playing');
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, p_challenger_id, NULL);
  o_avail := CASE WHEN v_opp_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, v_opp_id, NULL) ELSE NULL END;
  max_common := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;

  IF p_all_in THEN
    IF max_common <= 0 THEN
      RETURN jsonb_build_object(
        'error', 'zero_balance_allin',
        'c_avail', c_avail,
        'o_avail', o_avail,
        'opp_name', v_opp_name
      );
    END IF;
    v_stake := max_common;
  ELSIF p_stake IS NOT NULL THEN
    IF p_stake < 0 OR p_stake > 10000000 THEN
      RETURN jsonb_build_object('error', 'invalid_stake');
    END IF;
    IF p_stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'requested', p_stake);
    END IF;
    IF o_avail IS NOT NULL AND p_stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', v_opp_name, 'requested', p_stake);
    END IF;
    v_stake := p_stake;
  ELSE
    v_stake := CASE
      WHEN max_common >= 10 THEN 10
      WHEN max_common >= 5 THEN 5
      ELSE max_common
    END;
  END IF;

  IF p_room IS NOT NULL AND (p_stake IS NOT NULL OR p_all_in) THEN
    v_status := 'waiting';
  ELSE
    v_status := 'setup';
  END IF;

  INSERT INTO public.uhm_duels (
    chat_id, room, status, stake,
    challenger_id, challenger_name, challenger_username,
    opponent_id, opponent_name, opponent_username,
    expires_at
  )
  VALUES (
    p_chat, v_room, v_status, v_stake,
    p_challenger_id, v_chal_name, v_chal_user,
    v_opp_id, v_opp_name, v_opp_user,
    now() + interval '3 minutes'
  )
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_create(bigint, bigint, text, text, bigint, text, text, text, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_create(bigint, bigint, text, text, bigint, text, text, text, integer, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_attach(p_id bigint, p_chat bigint, p_msg bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.uhm_duels
  SET message_id = p_msg, updated_at = now()
  WHERE id = p_id AND chat_id = p_chat AND message_id IS NULL;
  RETURN found;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_attach(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_attach(bigint, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_cancel_unattached(p_id bigint, p_chat bigint)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.uhm_duels
  SET status = 'cancelled', updated_at = now(), expires_at = now()
  WHERE id = p_id AND chat_id = p_chat AND message_id IS NULL;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_cancel_unattached(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_cancel_unattached(bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_configure(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint,
  p_action text,
  p_value text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  c_avail int;
  o_avail int;
  max_common int;
  req_stake int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'setup' THEN
    RETURN jsonb_build_object('error', 'not_setup', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_user <> d.challenger_id THEN
    RETURN jsonb_build_object('error', 'challenger_only');
  END IF;

  IF d.expires_at <= now() THEN
    UPDATE public.uhm_duels SET status = 'expired', updated_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'expired', 'duel', public.uhm_duel_view(d));
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, d.opponent_id, d.id) ELSE NULL END;
  max_common := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;

  IF p_action = 'cancel' THEN
    UPDATE public.uhm_duels
    SET status = 'cancelled', updated_at = now(), expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'room' THEN
    IF p_value NOT IN ('dice', 'rps', 'dooz', 'quiz', 'number') THEN
      RETURN jsonb_build_object('error', 'invalid_room');
    END IF;
    UPDATE public.uhm_duels
    SET room = p_value, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'allin' THEN
    IF max_common <= 0 THEN
      RETURN jsonb_build_object('error', 'zero_balance_allin');
    END IF;
    UPDATE public.uhm_duels
    SET stake = max_common, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'stake' THEN
    req_stake := COALESCE(NULLIF(p_value, '')::int, -1);
    IF req_stake < 0 OR req_stake > 10000000 THEN
      RETURN jsonb_build_object('error', 'invalid_stake');
    END IF;
    IF req_stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail);
    END IF;
    IF o_avail IS NOT NULL AND req_stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name);
    END IF;
    UPDATE public.uhm_duels
    SET stake = req_stake, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'send' THEN
    IF d.stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail);
    END IF;
    IF o_avail IS NOT NULL AND d.stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name);
    END IF;
    UPDATE public.uhm_duels
    SET status = 'waiting', updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  RETURN jsonb_build_object('error', 'unknown_action');
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_configure(bigint, bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_configure(bigint, bigint, bigint, bigint, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_set_custom_stake(
  p_chat bigint,
  p_user bigint,
  p_stake integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  c_avail int;
  o_avail int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND challenger_id = p_user
    AND status = 'setup'
    AND expires_at > now()
    AND message_id IS NOT NULL
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT found THEN
    RETURN NULL;
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, d.opponent_id, d.id) ELSE NULL END;

  IF p_stake < 0 OR p_stake > 10000000 THEN
    RETURN jsonb_build_object('error', 'invalid_stake', 'duel', public.uhm_duel_view(d));
  END IF;
  IF p_stake > c_avail THEN
    RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'duel', public.uhm_duel_view(d));
  END IF;
  IF o_avail IS NOT NULL AND p_stake > o_avail THEN
    RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name, 'duel', public.uhm_duel_view(d));
  END IF;

  UPDATE public.uhm_duels
  SET stake = p_stake, updated_at = now(), expires_at = now() + interval '3 minutes'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_set_custom_stake(bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_set_custom_stake(bigint, bigint, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_respond(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint,
  p_name text,
  p_username text DEFAULT NULL,
  p_action text DEFAULT 'accept'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  is_target boolean := false;
  c_avail int;
  o_avail int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  PERFORM public.uhm_sync_member(p_chat, p_user, u_clean, n_clean);

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'waiting' THEN
    RETURN jsonb_build_object('error', 'not_waiting', 'duel', public.uhm_duel_view(d));
  END IF;

  IF d.expires_at <= now() THEN
    UPDATE public.uhm_duels SET status = 'expired', updated_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'expired', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_action = 'cancel' THEN
    IF p_user <> d.challenger_id THEN
      RETURN jsonb_build_object('error', 'challenger_only');
    END IF;
    UPDATE public.uhm_duels
    SET status = 'cancelled', updated_at = now(), expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  IF d.opponent_id IS NOT NULL AND p_user = d.opponent_id THEN
    is_target := true;
  ELSIF d.opponent_id IS NULL AND d.opponent_username IS NOT NULL AND u_clean = d.opponent_username AND p_user <> d.challenger_id THEN
    is_target := true;
  END IF;

  IF NOT is_target THEN
    RETURN jsonb_build_object('error', 'not_target', 'opp_name', d.opponent_name);
  END IF;

  IF p_action = 'decline' THEN
    UPDATE public.uhm_duels
    SET opponent_id = COALESCE(opponent_id, p_user),
        opponent_name = n_clean,
        status = 'declined',
        updated_at = now(),
        expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.uhm_duels
    WHERE chat_id = p_chat
      AND id <> d.id
      AND status = 'playing'
      AND expires_at > now()
      AND (challenger_id IN (d.challenger_id, p_user) OR opponent_id IN (d.challenger_id, p_user))
  ) THEN
    RETURN jsonb_build_object('error', 'already_playing');
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := public.uhm_user_available_points(p_chat, p_user, d.id);

  IF d.stake > c_avail THEN
    UPDATE public.uhm_duels SET status = 'cancelled', updated_at = now(), expires_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'duel', public.uhm_duel_view(d));
  END IF;

  IF d.stake > o_avail THEN
    RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', n_clean);
  END IF;

  UPDATE public.uhm_duels
  SET opponent_id = p_user,
      opponent_name = n_clean,
      opponent_username = COALESCE(u_clean, opponent_username),
      status = 'playing',
      state_json = public.uhm_duel_init_state(d.room),
      updated_at = now(),
      expires_at = now() + interval '150 seconds'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_respond(bigint, bigint, bigint, bigint, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_respond(bigint, bigint, bigint, bigint, text, text, text) TO service_role;

-- 9. Gameplay RPC for RPS, Dooz, Quiz, and Forfeit
CREATE OR REPLACE FUNCTION public.uhm_duel_play(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint,
  p_name text,
  p_action text,
  p_value text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  is_c boolean;
  st jsonb;
  c_pick text;
  o_pick text;
  c_sc int;
  o_sc int;
  rnd int;
  w_side text;
  hist jsonb;
  brd text;
  cell int;
  x_is_c boolean;
  cur_sym text;
  my_sym text;
  lines int[][] := ARRAY[
    ARRAY[1,2,3], ARRAY[4,5,6], ARRAY[7,8,9],
    ARRAY[1,4,7], ARRAY[2,5,8], ARRAY[3,6,9],
    ARRAY[1,5,9], ARRAY[3,5,7]
  ];
  ln int[];
  won_dooz boolean := false;
  q_choice int;
  corr_idx int;
  q_num int;
  used_arr int[];
  next_q jsonb;
  ans_txt text;
  toast text := '';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_user <> d.challenger_id AND p_user <> d.opponent_id THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  is_c := (p_user = d.challenger_id);
  st := d.state_json;

  IF p_action = 'forfeit' THEN
    d := public.uhm_duel_settle_internal(
      d.id,
      'forfeit',
      CASE WHEN is_c THEN d.opponent_id ELSE d.challenger_id END,
      st || jsonb_build_object('forfeit_by', CASE WHEN is_c THEN 'c' ELSE 'o' END)
    );
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'تسلیم شدی و شرط به حریف رسید.');
  END IF;

  IF d.room = 'rps' AND p_action = 'rps' THEN
    IF p_value NOT IN ('r', 'p', 's') THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    IF is_c THEN
      IF st->>'c_pick' IS NOT NULL THEN
        RETURN jsonb_build_object('error', 'already_picked');
      END IF;
      st := jsonb_set(st, '{c_pick}', to_jsonb(p_value));
    ELSE
      IF st->>'o_pick' IS NOT NULL THEN
        RETURN jsonb_build_object('error', 'already_picked');
      END IF;
      st := jsonb_set(st, '{o_pick}', to_jsonb(p_value));
    END IF;

    c_pick := st->>'c_pick';
    o_pick := st->>'o_pick';

    IF c_pick IS NULL OR o_pick IS NULL THEN
      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'انتخابت قفل شد! منتظر حریفت بمون 👀');
    END IF;

    c_sc := COALESCE((st->>'c_score')::int, 0);
    o_sc := COALESCE((st->>'o_score')::int, 0);
    rnd := COALESCE((st->>'round')::int, 1);
    hist := COALESCE(st->'history', '[]'::jsonb);

    IF c_pick = o_pick THEN
      w_side := 't';
      toast := 'مساوی شد! دست بعد رو بزن';
    ELSIF (c_pick = 'r' AND o_pick = 's') OR (c_pick = 's' AND o_pick = 'p') OR (c_pick = 'p' AND o_pick = 'r') THEN
      w_side := 'c';
      c_sc := c_sc + 1;
      toast := CASE WHEN is_c THEN 'ایول! این دست مال تو شد 🔥' ELSE 'این دست رو حریفت زد!' END;
    ELSE
      w_side := 'o';
      o_sc := o_sc + 1;
      toast := CASE WHEN NOT is_c THEN 'ایول! این دست مال تو شد 🔥' ELSE 'این دست رو حریفت زد!' END;
    END IF;

    hist := hist || jsonb_build_array(jsonb_build_object('r', rnd, 'c', c_pick, 'o', o_pick, 'w', w_side));
    st := jsonb_build_object(
      'round', rnd + 1,
      'c_score', c_sc,
      'o_score', o_sc,
      'c_pick', NULL,
      'o_pick', NULL,
      'history', hist
    );

    IF c_sc >= 2 OR o_sc >= 2 THEN
      d := public.uhm_duel_settle_internal(
        d.id,
        'won',
        CASE WHEN c_sc >= 2 THEN d.challenger_id ELSE d.opponent_id END,
        st
      );
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
    END IF;

    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
  END IF;

  IF d.room = 'dooz' AND p_action = 'cell' THEN
    cell := COALESCE(NULLIF(p_value, '')::int, -1);
    IF cell < 0 OR cell > 8 THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    brd := COALESCE(st->>'board', '.........');
    x_is_c := COALESCE((st->>'x_is_challenger')::boolean, true);
    cur_sym := COALESCE(st->>'turn', 'X');
    my_sym := CASE WHEN (is_c AND x_is_c) OR ((NOT is_c) AND (NOT x_is_c)) THEN 'X' ELSE 'O' END;

    IF my_sym <> cur_sym THEN
      RETURN jsonb_build_object('error', 'not_your_turn');
    END IF;

    IF substr(brd, cell + 1, 1) <> '.' THEN
      RETURN jsonb_build_object('error', 'cell_taken');
    END IF;

    brd := overlay(brd PLACING my_sym FROM (cell + 1) FOR 1);
    st := st || jsonb_build_object(
      'board', brd,
      'turn', CASE WHEN cur_sym = 'X' THEN 'O' ELSE 'X' END,
      'moves', COALESCE((st->>'moves')::int, 0) + 1
    );

    FOREACH ln SLICE 1 IN ARRAY lines LOOP
      IF substr(brd, ln[1], 1) = my_sym
         AND substr(brd, ln[2], 1) = my_sym
         AND substr(brd, ln[3], 1) = my_sym THEN
        won_dooz := true;
        EXIT;
      END IF;
    END LOOP;

    IF won_dooz THEN
      d := public.uhm_duel_settle_internal(d.id, 'won', p_user, st);
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'دوز! بازی رو بردی 🏆');
    ELSIF position('.' IN brd) = 0 THEN
      d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'مساوی شد! شرط هر دو برگشت.');
    END IF;

    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', '');
  END IF;

  IF d.room = 'quiz' AND p_action = 'qpick' THEN
    q_choice := COALESCE(NULLIF(p_value, '')::int, -1);
    IF q_choice < 0 OR q_choice > 3 THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    IF (is_c AND COALESCE((st->>'c_missed')::boolean, false))
       OR ((NOT is_c) AND COALESCE((st->>'o_missed')::boolean, false)) THEN
      RETURN jsonb_build_object('error', 'already_missed');
    END IF;

    corr_idx := COALESCE((st->>'correct_idx')::int, 0);
    c_sc := COALESCE((st->>'c_score')::int, 0);
    o_sc := COALESCE((st->>'o_score')::int, 0);
    q_num := COALESCE((st->>'q_num')::int, 1);
    hist := COALESCE(st->'history', '[]'::jsonb);
    ans_txt := st->'options'->>corr_idx;

    IF q_choice = corr_idx THEN
      IF is_c THEN c_sc := c_sc + 1; ELSE o_sc := o_sc + 1; END IF;
      hist := hist || jsonb_build_array(jsonb_build_object('q', q_num, 'ans', ans_txt, 'w', CASE WHEN is_c THEN 'c' ELSE 'o' END));

      IF c_sc >= 2 OR o_sc >= 2 OR (q_num >= 5 AND c_sc <> o_sc) THEN
        st := st || jsonb_build_object('c_score', c_sc, 'o_score', o_sc, 'history', hist);
        d := public.uhm_duel_settle_internal(
          d.id,
          'won',
          CASE WHEN c_sc > o_sc THEN d.challenger_id ELSE d.opponent_id END,
          st
        );
        RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'دقیق و سریع! بردی 🎯');
      END IF;

      SELECT COALESCE(array_agg(x::int), '{}'::int[])
      INTO used_arr
      FROM jsonb_array_elements_text(COALESCE(st->'used_ids', '[]'::jsonb)) x;

      next_q := public.uhm_duel_pick_quiz(used_arr);
      st := jsonb_build_object(
        'q_num', q_num + 1,
        'c_score', c_sc,
        'o_score', o_sc,
        'used_ids', COALESCE(st->'used_ids', '[]'::jsonb) || jsonb_build_array(next_q->'item_id'),
        'question', next_q->>'question',
        'options', next_q->'options',
        'correct_idx', (next_q->>'correct_idx')::int,
        'c_missed', false,
        'o_missed', false,
        'history', hist
      );

      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'درست زدی! امتیاز این سوال مال تو شد 🎯');
    ELSE
      IF is_c THEN
        st := jsonb_set(st, '{c_missed}', 'true'::jsonb);
      ELSE
        st := jsonb_set(st, '{o_missed}', 'true'::jsonb);
      END IF;

      IF COALESCE((st->>'c_missed')::boolean, false) AND COALESCE((st->>'o_missed')::boolean, false) THEN
        hist := hist || jsonb_build_array(jsonb_build_object('q', q_num, 'ans', ans_txt, 'w', 'none'));

        IF q_num >= 5 THEN
          st := st || jsonb_build_object('history', hist);
          IF c_sc <> o_sc THEN
            d := public.uhm_duel_settle_internal(
              d.id,
              'won',
              CASE WHEN c_sc > o_sc THEN d.challenger_id ELSE d.opponent_id END,
              st
            );
          ELSE
            d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
          END IF;
          RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'هیچ‌کدوم درست نزدین!');
        END IF;

        SELECT COALESCE(array_agg(x::int), '{}'::int[])
        INTO used_arr
        FROM jsonb_array_elements_text(COALESCE(st->'used_ids', '[]'::jsonb)) x;

        next_q := public.uhm_duel_pick_quiz(used_arr);
        st := jsonb_build_object(
          'q_num', q_num + 1,
          'c_score', c_sc,
          'o_score', o_sc,
          'used_ids', COALESCE(st->'used_ids', '[]'::jsonb) || jsonb_build_array(next_q->'item_id'),
          'question', next_q->>'question',
          'options', next_q->'options',
          'correct_idx', (next_q->>'correct_idx')::int,
          'c_missed', false,
          'o_missed', false,
          'history', hist
        );
        toast := 'هر دو اشتباه زدین! رفتیم سوال بعد';
      ELSE
        toast := 'اشتباه بود! الان نوبت حریفته که شانسش رو امتحان کنه 😬';
      END IF;

      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
    END IF;
  END IF;

  RETURN jsonb_build_object('error', 'unknown_action');
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_play(bigint, bigint, bigint, bigint, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_play(bigint, bigint, bigint, bigint, text, text, text) TO service_role;

-- 10. Telegram Dice Room RPCs
CREATE OR REPLACE FUNCTION public.uhm_duel_claim_roll(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  is_c boolean;
  st jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF d.status <> 'playing' OR d.room <> 'dice' THEN
    RETURN jsonb_build_object('error', 'not_playing', 'duel', public.uhm_duel_view(d));
  END IF;
  IF p_user <> d.challenger_id AND p_user <> d.opponent_id THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  is_c := (p_user = d.challenger_id);
  st := d.state_json;

  IF is_c THEN
    IF st->>'c_roll' IS NOT NULL OR COALESCE((st->>'c_rolling')::boolean, false) THEN
      RETURN jsonb_build_object('error', 'already_rolled');
    END IF;
    st := jsonb_set(st, '{c_rolling}', 'true'::jsonb);
  ELSE
    IF st->>'o_roll' IS NOT NULL OR COALESCE((st->>'o_rolling')::boolean, false) THEN
      RETURN jsonb_build_object('error', 'already_rolled');
    END IF;
    st := jsonb_set(st, '{o_rolling}', 'true'::jsonb);
  END IF;

  UPDATE public.uhm_duels
  SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
  WHERE id = d.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_claim_roll(bigint, bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_claim_roll(bigint, bigint, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_release_roll(
  p_id bigint,
  p_chat bigint,
  p_user bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  SELECT * INTO d FROM public.uhm_duels WHERE id = p_id AND chat_id = p_chat FOR UPDATE;
  IF NOT found OR d.status <> 'playing' THEN RETURN; END IF;
  IF p_user = d.challenger_id THEN
    UPDATE public.uhm_duels SET state_json = jsonb_set(state_json, '{c_rolling}', 'false'::jsonb) WHERE id = d.id;
  ELSIF p_user = d.opponent_id THEN
    UPDATE public.uhm_duels SET state_json = jsonb_set(state_json, '{o_rolling}', 'false'::jsonb) WHERE id = d.id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_release_roll(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_release_roll(bigint, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_duel_record_roll(
  p_id bigint,
  p_chat bigint,
  p_user bigint,
  p_value integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  st jsonb;
  c_val int;
  o_val int;
  rnd int;
  hist jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat
  FOR UPDATE;

  IF NOT found OR d.status <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing');
  END IF;

  st := d.state_json;
  IF p_user = d.challenger_id THEN
    st := st || jsonb_build_object('c_roll', p_value, 'c_rolling', false);
  ELSIF p_user = d.opponent_id THEN
    st := st || jsonb_build_object('o_roll', p_value, 'o_rolling', false);
  ELSE
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  c_val := NULLIF(st->>'c_roll', '')::int;
  o_val := NULLIF(st->>'o_roll', '')::int;

  IF c_val IS NULL OR o_val IS NULL THEN
    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('phase', 'waiting_other', 'duel', public.uhm_duel_view(d));
  END IF;

  rnd := COALESCE((st->>'round')::int, 1);
  hist := COALESCE(st->'history', '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object('r', rnd, 'c', c_val, 'o', o_val)
  );

  IF c_val = o_val THEN
    st := jsonb_build_object(
      'round', rnd + 1,
      'c_roll', NULL,
      'o_roll', NULL,
      'c_rolling', false,
      'o_rolling', false,
      'history', hist
    );
    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('phase', 'tie_reroll', 'duel', public.uhm_duel_view(d));
  END IF;

  st := st || jsonb_build_object('history', hist);
  d := public.uhm_duel_settle_internal(
    d.id,
    'won',
    CASE WHEN c_val > o_val THEN d.challenger_id ELSE d.opponent_id END,
    st
  );
  RETURN jsonb_build_object('phase', 'finished', 'duel', public.uhm_duel_view(d));
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_record_roll(bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_record_roll(bigint, bigint, bigint, integer) TO service_role;

-- 11. 1v1 Number Duel Guess RPC
CREATE OR REPLACE FUNCTION public.uhm_duel_number_guess(
  p_chat bigint,
  p_user bigint,
  p_name text,
  p_guess text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  st jsonb;
  sec text;
  sq text;
  gs jsonb;
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 60);
BEGIN
  IF p_guess !~ '^[0-9]{4}$' THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND room = 'number'
    AND status = 'playing'
    AND expires_at > now()
    AND message_id IS NOT NULL
    AND (challenger_id = p_user OR opponent_id = p_user)
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT found THEN
    RETURN NULL;
  END IF;

  st := d.state_json;
  sec := st->>'secret';
  sq := public.uhm_mastermind_squares(sec, p_guess);
  gs := COALESCE(st->'guesses', '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object(
      'by', CASE WHEN p_user = d.challenger_id THEN 'c' ELSE 'o' END,
      'name', n_clean,
      'digits', p_guess,
      'squares', sq
    )
  );
  st := jsonb_set(st, '{guesses}', gs);

  IF p_guess = sec THEN
    d := public.uhm_duel_settle_internal(d.id, 'won', p_user, st);
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', true);
  ELSIF jsonb_array_length(gs) >= 16 THEN
    d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', true);
  END IF;

  UPDATE public.uhm_duels
  SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', false);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_number_guess(bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_number_guess(bigint, bigint, text, text) TO service_role;

-- 12. 1-Click Duel Rematch RPC
CREATE OR REPLACE FUNCTION public.uhm_duel_rematch(
  p_prev_id bigint,
  p_chat bigint,
  p_user bigint,
  p_name text,
  p_username text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  prev public.uhm_duels%ROWTYPE;
  other_id bigint;
  other_name text;
  other_user text;
  c_avail int;
  o_avail int;
  new_stake int;
BEGIN
  SELECT * INTO prev FROM public.uhm_duels WHERE id = p_prev_id AND chat_id = p_chat;
  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF p_user <> prev.challenger_id AND (prev.opponent_id IS NULL OR p_user <> prev.opponent_id) THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  IF p_user = prev.challenger_id THEN
    other_id := prev.opponent_id;
    other_name := prev.opponent_name;
    other_user := prev.opponent_username;
  ELSE
    other_id := prev.challenger_id;
    other_name := prev.challenger_name;
    other_user := prev.challenger_username;
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, p_user, NULL);
  o_avail := CASE WHEN other_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, other_id, NULL) ELSE c_avail END;
  new_stake := LEAST(prev.stake, c_avail, o_avail);

  RETURN public.uhm_duel_create(
    p_chat,
    p_user,
    p_name,
    p_username,
    other_id,
    other_name,
    other_user,
    prev.room,
    new_stake,
    false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_rematch(bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_rematch(bigint, bigint, bigint, text, text) TO service_role;

-- 13. Background Timeout Sweeper
CREATE OR REPLACE FUNCTION public.uhm_duel_due_timeouts()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.uhm_duels%ROWTYPE;
  updated_row public.uhm_duels%ROWTYPE;
  out_arr jsonb := '[]'::jsonb;
  st jsonb;
  forfeit_winner bigint;
  x_is_c boolean;
  cur_turn text;
BEGIN
  FOR r IN
    SELECT *
    FROM public.uhm_duels
    WHERE status IN ('setup', 'waiting', 'playing')
      AND expires_at <= now()
    ORDER BY expires_at ASC
    LIMIT 10
    FOR UPDATE SKIP LOCKED
  LOOP
    IF r.status IN ('setup', 'waiting') THEN
      UPDATE public.uhm_duels
      SET status = 'expired', updated_at = now()
      WHERE id = r.id
      RETURNING * INTO updated_row;
    ELSE
      st := r.state_json;
      forfeit_winner := NULL;

      IF r.room = 'dice' THEN
        IF st->>'c_roll' IS NOT NULL AND st->>'o_roll' IS NULL THEN
          forfeit_winner := r.challenger_id;
        ELSIF st->>'o_roll' IS NOT NULL AND st->>'c_roll' IS NULL THEN
          forfeit_winner := r.opponent_id;
        END IF;
      ELSIF r.room = 'rps' THEN
        IF st->>'c_pick' IS NOT NULL AND st->>'o_pick' IS NULL THEN
          forfeit_winner := r.challenger_id;
        ELSIF st->>'o_pick' IS NOT NULL AND st->>'c_pick' IS NULL THEN
          forfeit_winner := r.opponent_id;
        ELSIF COALESCE((st->>'c_score')::int, 0) <> COALESCE((st->>'o_score')::int, 0) THEN
          forfeit_winner := CASE WHEN (st->>'c_score')::int > (st->>'o_score')::int THEN r.challenger_id ELSE r.opponent_id END;
        END IF;
      ELSIF r.room = 'dooz' THEN
        x_is_c := COALESCE((st->>'x_is_challenger')::boolean, true);
        cur_turn := COALESCE(st->>'turn', 'X');
        IF (cur_turn = 'X' AND x_is_c) OR (cur_turn = 'O' AND NOT x_is_c) THEN
          forfeit_winner := r.opponent_id;
        ELSE
          forfeit_winner := r.challenger_id;
        END IF;
      ELSIF r.room = 'quiz' THEN
        IF COALESCE((st->>'c_score')::int, 0) <> COALESCE((st->>'o_score')::int, 0) THEN
          forfeit_winner := CASE WHEN (st->>'c_score')::int > (st->>'o_score')::int THEN r.challenger_id ELSE r.opponent_id END;
        END IF;
      END IF;

      IF forfeit_winner IS NOT NULL THEN
        updated_row := public.uhm_duel_settle_internal(
          r.id,
          'forfeit',
          forfeit_winner,
          st || jsonb_build_object('timeout_forfeit', true)
        );
      ELSE
        UPDATE public.uhm_duels
        SET status = 'expired', updated_at = now()
        WHERE id = r.id
        RETURNING * INTO updated_row;
      END IF;
    END IF;

    IF updated_row.message_id IS NOT NULL THEN
      out_arr := out_arr || jsonb_build_array(public.uhm_duel_view(updated_row));
    END IF;
  END LOOP;

  RETURN out_arr;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_duel_due_timeouts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_duel_due_timeouts() TO service_role;

-- 14. Pinned Game-Group Guide RPCs
CREATE OR REPLACE FUNCTION public.uhm_guide_claim(
  p_chat bigint,
  p_target_version integer DEFAULT 1,
  p_force boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  g public.uhm_group_guides%ROWTYPE;
BEGIN
  IF p_chat >= 0 THEN
    RETURN jsonb_build_object('should_send', false);
  END IF;

  INSERT INTO public.uhm_group_guides (chat_id, guide_version, is_pinned)
  VALUES (p_chat, 0, false)
  ON CONFLICT (chat_id) DO NOTHING;

  SELECT * INTO g FROM public.uhm_group_guides WHERE chat_id = p_chat FOR UPDATE;

  IF NOT p_force THEN
    IF g.guide_version >= p_target_version THEN
      RETURN jsonb_build_object('should_send', false, 'pinned_message_id', g.pinned_message_id);
    END IF;
    IF g.sending_until IS NOT NULL AND g.sending_until > now() THEN
      RETURN jsonb_build_object('should_send', false);
    END IF;
  END IF;

  UPDATE public.uhm_group_guides
  SET sending_until = now() + interval '2 minutes',
      updated_at = now()
  WHERE chat_id = p_chat;

  RETURN jsonb_build_object(
    'should_send', true,
    'chat_id', p_chat,
    'prev_message_id', g.pinned_message_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_guide_claim(bigint, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_guide_claim(bigint, integer, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_guide_complete(
  p_chat bigint,
  p_message_id bigint,
  p_is_pinned boolean,
  p_version integer DEFAULT 1
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.uhm_group_guides
  SET pinned_message_id = p_message_id,
      guide_version = p_version,
      is_pinned = p_is_pinned,
      sending_until = NULL,
      updated_at = now()
  WHERE chat_id = p_chat;

  IF p_message_id IS NOT NULL THEN
    DELETE FROM public.uhm_group_cleanup
    WHERE chat_id = p_chat AND message_id = p_message_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_guide_complete(bigint, bigint, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_guide_complete(bigint, bigint, boolean, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.uhm_guide_pending_auto(p_target_version integer DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  cid bigint;
BEGIN
  SELECT gg.chat_id
  INTO cid
  FROM public.uhm_group_guides gg
  WHERE gg.guide_version < p_target_version
    AND (gg.sending_until IS NULL OR gg.sending_until <= now())
  ORDER BY gg.chat_id
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF cid IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.uhm_group_guides
  SET sending_until = now() + interval '2 minutes',
      updated_at = now()
  WHERE chat_id = cid;

  RETURN jsonb_build_object('chat_id', cid);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_guide_pending_auto(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_guide_pending_auto(integer) TO service_role;
