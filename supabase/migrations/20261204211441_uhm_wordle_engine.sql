CREATE OR REPLACE FUNCTION public.uhm_wd_view(p_id bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', r.id, 'chat_id', r.chat_id, 'thread_id', r.thread_id, 'board', r.board_message_id,
    'mode', r.mode, 'len', r.len, 'state', r.state, 'max', r.max_guesses, 'count', r.guess_count,
    'golden', r.is_golden, 'boards', cardinality(r.keys),
    'solved_name', to_jsonb(r.solved_name), 'solved_at', to_jsonb(r.solved_at),
    'answers', CASE WHEN r.state <> 'open' THEN to_jsonb(r.answers) END,
    'has_hint', EXISTS (SELECT 1 FROM unnest(r.hints) h WHERE h IS NOT NULL AND h <> ''),
    'hint_from', ceil(r.max_guesses / 2.0)::int,
    'hints', CASE WHEN r.state <> 'open' OR r.guess_count >= ceil(r.max_guesses / 2.0) THEN to_jsonb(r.hints) END,
    'deadline_left', CASE WHEN r.deadline_at IS NOT NULL AND r.state = 'open'
                          THEN GREATEST(0, extract(epoch FROM r.deadline_at - now()))::int END,
    'series_id', r.series_id, 'stage', r.stage,
    'stages', (SELECT cardinality(s.lengths) FROM public.uhm_wd_series s WHERE s.id = r.series_id),
    'setter_name', r.setter_name, 'owner_name', r.owner_name, 'result', r.result, 'revision', r.revision,
    'guesses', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('n', g.user_name, 'w', g.word, 'k', g.key, 'f', to_jsonb(g.feedback)) ORDER BY g.id)
      FROM public.uhm_wd_guesses g WHERE g.round_id = r.id), '[]'::jsonb)
  )
  FROM public.uhm_wd_rounds r WHERE r.id = p_id
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_start(
  p_chat bigint, p_thread bigint, p_user bigint, p_name text, p_mode text, p_len int,
  p_series bigint DEFAULT NULL, p_stage int DEFAULT NULL,
  p_custom_word text DEFAULT NULL, p_custom_hint text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  n int;
  nb int := CASE WHEN p_mode = 'twin' THEN 2 ELSE 1 END;
  w record;
  ids int[] := '{}';
  ans text[] := '{}';
  ks text[] := '{}';
  hs text[] := '{}';
  rid bigint;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  attempt int;
BEGIN
  IF p_chat >= 0 OR p_mode NOT IN ('classic','twin','blitz','ladder','custom') THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wd:' || p_chat, 0));

  SELECT id INTO rid FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open';
  IF rid IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_open', 'round', public.uhm_wd_view(rid));
  END IF;

  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds WHERE chat_id = p_chat AND state = 'open')
     OR EXISTS (SELECT 1 FROM public.uhm_race_matches WHERE chat_id = p_chat AND state IN ('lobby','playing')) THEN
    RETURN jsonb_build_object('error', 'busy_other');
  END IF;

  IF p_series IS NULL AND p_mode <> 'custom' AND EXISTS (
    SELECT 1 FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND created_at > now() - interval '4 seconds') THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  IF p_mode = 'custom' THEN
    ks := ARRAY[public.uhm_wd_fold(p_custom_word)];
    ans := ARRAY[public.uhm_wd_clean(p_custom_word)];
    hs := ARRAY[NULLIF(LEFT(trim(COALESCE(p_custom_hint, '')), 120), '')];
    n := char_length(ks[1]);
    IF NOT public.uhm_wd_is_word(ks[1]) THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  ELSE
    n := COALESCE(p_len, 5);
    IF n < 3 OR n > 9 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
    FOR attempt IN 1..2 LOOP
      ids := '{}'; ans := '{}'; ks := '{}'; hs := '{}';
      FOR w IN
        SELECT k.id, k.word, k.key, k.hint FROM public.uhm_wd_words k
        WHERE k.len = n AND k.active
          AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_seen s WHERE s.chat_id = p_chat AND s.word_id = k.id)
        ORDER BY random() LIMIT nb
      LOOP
        ids := array_append(ids, w.id);
        ans := array_append(ans, w.word);
        ks := array_append(ks, w.key);
        hs := array_append(hs, w.hint);
      END LOOP;
      EXIT WHEN cardinality(ids) = nb;
      DELETE FROM public.uhm_wd_seen s
      WHERE s.chat_id = p_chat
        AND s.word_id IN (SELECT id FROM public.uhm_wd_words WHERE len = n)
        AND s.word_id NOT IN (
          SELECT s2.word_id FROM public.uhm_wd_seen s2 JOIN public.uhm_wd_words k2 ON k2.id = s2.word_id
          WHERE s2.chat_id = p_chat AND k2.len = n ORDER BY s2.seen_at DESC
          LIMIT LEAST(4, GREATEST((SELECT COUNT(*) FROM public.uhm_wd_words WHERE len = n AND active) - nb, 0) / 2));
    END LOOP;
    IF cardinality(ids) < nb THEN RETURN jsonb_build_object('error', 'no_words'); END IF;
    INSERT INTO public.uhm_wd_seen (chat_id, word_id, seen_at)
    SELECT p_chat, x, now() FROM unnest(ids) AS x
    ON CONFLICT (chat_id, word_id) DO UPDATE SET seen_at = now();
  END IF;

  INSERT INTO public.uhm_wd_rounds (
    chat_id, thread_id, owner_id, owner_name, mode, len, word_ids, answers, keys, hints,
    solved_by, solved_name, solved_at, max_guesses, is_golden, series_id, stage,
    setter_id, setter_name, deadline_at)
  VALUES (
    p_chat, NULLIF(p_thread, 0), GREATEST(COALESCE(p_user, 0), 0), clean_name, p_mode, n, ids, ans, ks, hs,
    array_fill(0::bigint, ARRAY[nb]), array_fill(NULL::text, ARRAY[nb]), array_fill(0, ARRAY[nb]),
    public.uhm_wd_max_guesses(n, p_mode), random() < 0.15, p_series, p_stage,
    CASE WHEN p_mode = 'custom' THEN p_user END, CASE WHEN p_mode = 'custom' THEN clean_name END,
    CASE WHEN p_mode = 'blitz' THEN now() + make_interval(secs => 90 + 15 * GREATEST(n - 5, 0)) END)
  RETURNING id INTO rid;

  RETURN jsonb_build_object('round', public.uhm_wd_view(rid));
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_attach(p_id bigint, p_msg bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
BEGIN
  UPDATE public.uhm_wd_rounds SET board_message_id = p_msg, last_activity_at = now() WHERE id = p_id AND state = 'open';
  RETURN found;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_cancel(p_id bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  UPDATE public.uhm_wd_rounds SET state = 'cancelled', finished_at = now() WHERE id = p_id AND state = 'open';
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_rendered(p_id bigint, p_rev int) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  UPDATE public.uhm_wd_rounds SET settled_rev = GREATEST(settled_rev, p_rev) WHERE id = p_id AND revision = p_rev;
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_queue_delete(p_chat bigint, p_ids bigint[], p_seconds int, p_kind text DEFAULT 'command')
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
  SELECT p_chat, x, CASE WHEN p_kind = 'bot' THEN 'bot' ELSE 'command' END, now(),
         now() + make_interval(secs => GREATEST(p_seconds, 0)), now() + make_interval(secs => GREATEST(p_seconds, 0))
  FROM unnest(p_ids) AS x WHERE p_chat < 0 AND x > 0
  ON CONFLICT (chat_id, message_id) DO UPDATE
    SET due_at = LEAST(uhm_group_cleanup.due_at, EXCLUDED.due_at),
        next_at = LEAST(uhm_group_cleanup.next_at, EXCLUDED.next_at)
    WHERE uhm_group_cleanup.state = 'pending';
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_finalize(p_id bigint, p_state text, p_prev_weekly jsonb, p_winner bigint, p_winner_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  r public.uhm_wd_rounds%ROWTYPE;
  parts jsonb;
  n_parts int;
  notes text[] := ARRAY[]::text[];
  eng text;
  aw jsonb;
  team_pts int;
  board_due interval;
BEGIN
  SELECT * INTO r FROM public.uhm_wd_rounds WHERE id = p_id FOR UPDATE;
  IF NOT found OR r.state <> 'open' THEN RETURN; END IF;

  UPDATE public.uhm_wd_rounds SET state = p_state, finished_at = now(), revision = revision + 1 WHERE id = p_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', s.uid, 'name', s.uname)), '[]'::jsonb), COUNT(*)
  INTO parts, n_parts
  FROM (SELECT g.user_id AS uid, (array_agg(g.user_name ORDER BY g.id DESC))[1] AS uname
        FROM public.uhm_wd_guesses g WHERE g.round_id = p_id GROUP BY g.user_id) s;

  IF p_state = 'won' AND r.guess_count <= ceil(r.max_guesses / 2.0) THEN
    team_pts := CASE WHEN r.is_golden THEN 4 ELSE 2 END;
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    SELECT r.chat_id, (p->>'user_id')::bigint, p->>'name', 'wordle', r.id, 'team', team_pts
    FROM jsonb_array_elements(parts) AS p
    ON CONFLICT DO NOTHING;
    IF n_parts >= 2 THEN
      notes := array_append(notes, format('🤝 حل سریع تیمی! +%s برای همهٔ %s نفری که حدس زدن', team_pts, n_parts));
    ELSE
      notes := array_append(notes, format('⚡ حل سریع! +%s امتیاز اضافه', team_pts));
    END IF;
  END IF;

  IF r.mode = 'custom' AND COALESCE(r.setter_id, 0) > 0 THEN
    IF p_state = 'lost' THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (r.chat_id, r.setter_id, COALESCE(r.setter_name, 'بازیکن'), 'wordle', r.id, 'setter', 5)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('👑 %s کل گروه رو برد! (+۵)', r.setter_name));
    ELSIF p_state = 'won' AND r.guess_count >= r.max_guesses - 1 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (r.chat_id, r.setter_id, COALESCE(r.setter_name, 'بازیکن'), 'wordle', r.id, 'setter', 2)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('👑 کلمهٔ سختی بود! +۲ برای %s', r.setter_name));
    END IF;
  END IF;

  IF p_state IN ('won','lost') AND n_parts > 0 THEN
    BEGIN
      eng := public.uhm_process_engagement(
        r.chat_id, 'wordle', r.id,
        CASE WHEN p_state = 'won' THEN p_winner END, p_winner_name,
        ARRAY[]::bigint[], parts, CASE WHEN p_state = 'won' THEN p_prev_weekly END);
      IF eng IS NOT NULL AND eng <> '' THEN notes := array_append(notes, eng); END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'wordle engagement failed: %', SQLERRM;
    END;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', a.n, 'pts', a.p) ORDER BY a.p DESC), '[]'::jsonb) INTO aw
  FROM (SELECT (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, SUM(e.points)::int AS p
        FROM public.uhm_score_events e WHERE e.game_kind = 'wordle' AND e.source_id = p_id
        GROUP BY e.user_id HAVING SUM(e.points) > 0) a;

  UPDATE public.uhm_wd_rounds
  SET result = jsonb_build_object('notes', NULLIF(array_to_string(notes, E'\n'), ''), 'awards', aw)
  WHERE id = p_id;

  INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
  SELECT g.chat_id, g.message_id, 'command', g.created_at, now() + interval '45 seconds', now() + interval '45 seconds'
  FROM public.uhm_wd_guesses g WHERE g.round_id = p_id AND NOT g.msg_deleted AND g.message_id IS NOT NULL
  ON CONFLICT (chat_id, message_id) DO NOTHING;
  UPDATE public.uhm_wd_guesses SET msg_deleted = true WHERE round_id = p_id AND NOT msg_deleted;

  IF r.board_message_id IS NOT NULL THEN
    board_due := CASE WHEN p_state IN ('expired','cancelled') THEN interval '3 minutes' ELSE interval '10 minutes' END;
    INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
    VALUES (r.chat_id, r.board_message_id, 'bot', r.created_at, now() + board_due, now() + board_due)
    ON CONFLICT (chat_id, message_id) DO UPDATE SET due_at = EXCLUDED.due_at, next_at = EXCLUDED.next_at
    WHERE uhm_group_cleanup.state = 'pending';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_guess(p_chat bigint, p_thread bigint, p_user bigint, p_name text, p_text text, p_msg bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  r public.uhm_wd_rounds%ROWTYPE;
  v_disp text;
  v_key text;
  v_name text;
  nb int;
  b int;
  i int;
  fb text;
  fbs text[] := ARRAY[]::text[];
  any_gy boolean := false;
  new_g int := 0;
  my_g int;
  solved_now int[] := ARRAY[]::int[];
  sb bigint[];
  sn text[];
  sa int[];
  mult numeric;
  prev_weekly jsonb;
  is_won boolean;
  is_finished boolean;
  del_ids bigint[];
  msg_gap bigint;
  is_concurrent boolean;
  v_react text;
  v_cool interval;
BEGIN
  v_disp := public.uhm_wd_clean(p_text);
  v_key := public.uhm_wd_fold(p_text);
  v_name := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  IF v_key IS NULL OR NOT public.uhm_wd_is_word(v_key) OR p_chat >= 0 OR COALESCE(p_user, 0) <= 0 THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;

  SELECT * INTO r FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open' FOR UPDATE;
  IF NOT found OR r.board_message_id IS NULL THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF COALESCE(r.thread_id, 0) <> COALESCE(p_thread, 0) THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF char_length(v_key) <> r.len THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF r.deadline_at IS NOT NULL AND r.deadline_at <= now() THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds c WHERE c.chat_id = p_chat AND c.state = 'open') THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_stop s WHERE s.key = v_key) AND NOT (v_key = ANY (r.keys)) THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.uhm_wd_dict d WHERE d.key = v_key) AND NOT (v_key = ANY (r.keys)) THEN
    IF EXISTS (SELECT 1 FROM public.uhm_wd_guesses g WHERE g.round_id = r.id AND g.user_id = p_user) THEN
      RETURN jsonb_build_object('status', 'unknown');
    END IF;
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF r.setter_id IS NOT NULL AND p_user = r.setter_id THEN RETURN jsonb_build_object('status', 'setter'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_guesses g WHERE g.round_id = r.id AND g.key = v_key) THEN
    RETURN jsonb_build_object('status', 'dup');
  END IF;
  v_cool := (CASE WHEN r.mode = 'blitz' THEN interval '5 seconds' ELSE interval '15 seconds' END);
  IF r.last_guess_user = p_user AND r.last_guess_at > now() - v_cool THEN
    RETURN jsonb_build_object('status', 'cooldown',
      'wait', ceil(extract(epoch FROM r.last_guess_at + v_cool - now()))::int);
  END IF;

  is_concurrent := r.last_guess_at IS NOT NULL AND r.last_guess_at > now() - interval '2 seconds';
  nb := cardinality(r.keys);
  sb := r.solved_by; sn := r.solved_name; sa := r.solved_at;
  mult := (CASE WHEN r.is_golden THEN 2 ELSE 1 END) * (CASE WHEN r.mode = 'blitz' THEN 2 ELSE 1 END);
  SELECT COUNT(*) INTO my_g FROM public.uhm_score_events e
  WHERE e.game_kind = 'wordle' AND e.source_id = r.id AND e.user_id = p_user AND e.event_key LIKE 'g:%';

  FOR b IN 1..nb LOOP
    IF sb[b] <> 0 THEN
      fbs := array_append(fbs, ''::text);
      CONTINUE;
    END IF;
    fb := public.uhm_wd_feedback(r.keys[b], v_key);
    fbs := array_append(fbs, fb);
    IF fb ~ '[GY]' THEN any_gy := true; END IF;
    FOR i IN 1..r.len LOOP
      IF substr(fb, i, 1) = 'G' AND NOT EXISTS (
        SELECT 1 FROM public.uhm_wd_guesses g
        WHERE g.round_id = r.id AND substr(COALESCE(g.feedback[b], ''), i, 1) = 'G') THEN
        new_g := new_g + 1;
        IF my_g < 3 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (p_chat, p_user, v_name, 'wordle', r.id, 'g:' || b || ':' || i, 1)
          ON CONFLICT DO NOTHING;
          IF found THEN my_g := my_g + 1; END IF;
        END IF;
      END IF;
    END LOOP;
    IF fb = repeat('G', r.len) THEN solved_now := array_append(solved_now, b); END IF;
  END LOOP;

  INSERT INTO public.uhm_wd_guesses (round_id, chat_id, user_id, user_name, word, key, feedback, message_id, new_greens)
  VALUES (r.id, p_chat, p_user, v_name, v_disp, v_key, fbs, p_msg, new_g);

  IF cardinality(solved_now) > 0 THEN
    BEGIN
      prev_weekly := public.uhm_window_standings(p_chat, public.uhm_iran_week_start(now()), NULL, 10);
    EXCEPTION WHEN OTHERS THEN prev_weekly := NULL;
    END;
    FOREACH b IN ARRAY solved_now LOOP
      sb[b] := p_user;
      sn[b] := v_name;
      sa[b] := r.guess_count + 1;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, v_name, 'wordle', r.id, 'solve:' || b, ceil(public.uhm_wd_solve_points(r.len) * mult)::int)
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  is_won := NOT (0::bigint = ANY (sb));
  is_finished := is_won OR r.guess_count + 1 >= r.max_guesses;

  UPDATE public.uhm_wd_rounds
  SET guess_count = guess_count + 1, solved_by = sb, solved_name = sn, solved_at = sa,
      last_guess_user = p_user, last_guess_at = now(), last_activity_at = now(), revision = revision + 1
  WHERE id = r.id;

  WITH old AS (
    SELECT g.id FROM public.uhm_wd_guesses g
    WHERE g.round_id = r.id AND NOT g.msg_deleted AND g.message_id IS NOT NULL
    ORDER BY g.id DESC OFFSET 5
  ), upd AS (
    UPDATE public.uhm_wd_guesses g2 SET msg_deleted = true FROM old WHERE g2.id = old.id RETURNING g2.message_id
  )
  SELECT array_agg(upd.message_id) INTO del_ids FROM upd;

  SELECT p_msg - r.board_message_id - COUNT(*) INTO msg_gap
  FROM public.uhm_wd_guesses g
  WHERE g.round_id = r.id AND g.msg_deleted AND g.message_id > r.board_message_id;

  IF is_finished THEN
    PERFORM public.uhm_wd_finalize(r.id, CASE WHEN is_won THEN 'won' ELSE 'lost' END, prev_weekly, p_user, v_name);
  END IF;

  v_react := CASE
    WHEN is_won THEN '🏆'
    WHEN cardinality(solved_now) > 0 THEN '🎉'
    WHEN new_g > 0 THEN '🔥'
    WHEN any_gy THEN '⚡'
    ELSE '🗿' END;

  RETURN jsonb_build_object(
    'status', 'ok', 'reaction', v_react, 'finished', is_finished, 'won', is_won,
    'solved_now', to_jsonb(solved_now), 'new_greens', new_g,
    'delete', COALESCE(to_jsonb(del_ids), '[]'::jsonb),
    'relocate', (NOT is_finished AND msg_gap > 8), 'concurrent', is_concurrent,
    'round', public.uhm_wd_view(r.id));
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  rec record;
  v_out jsonb := '[]'::jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(90028611) THEN RETURN v_out; END IF;

  FOR rec IN
    SELECT id, deadline_at FROM public.uhm_wd_rounds
    WHERE state = 'open' AND board_message_id IS NOT NULL
      AND ((deadline_at IS NOT NULL AND deadline_at <= now())
           OR last_activity_at < now() - interval '5 minutes'
           OR created_at < now() - interval '40 minutes')
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.uhm_wd_finalize(rec.id,
      CASE WHEN rec.deadline_at IS NOT NULL AND rec.deadline_at <= now() THEN 'lost' ELSE 'expired' END, NULL, NULL, NULL);
    v_out := v_out || jsonb_build_array(jsonb_build_object('type', 'finished', 'round', public.uhm_wd_view(rec.id)));
  END LOOP;

  UPDATE public.uhm_wd_rounds SET state = 'cancelled', finished_at = now()
  WHERE state = 'open' AND board_message_id IS NULL AND created_at < now() - interval '1 minute';

  FOR rec IN
    UPDATE public.uhm_wd_rounds SET settled_rev = revision, timer_render_at = now()
    WHERE state = 'open' AND board_message_id IS NOT NULL
      AND ((settled_rev < revision AND (last_guess_at IS NULL OR last_guess_at < now() - interval '2 seconds'))
           OR (mode = 'blitz' AND (timer_render_at IS NULL OR timer_render_at < now() - interval '14 seconds')))
    RETURNING id
  LOOP
    v_out := v_out || jsonb_build_array(jsonb_build_object('type', 'render', 'round', public.uhm_wd_view(rec.id)));
  END LOOP;

  UPDATE public.uhm_wd_custom SET state = 'expired'
  WHERE state IN ('pending','awaiting') AND expires_at < now();

  RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_stop(p_chat bigint, p_user bigint, p_is_admin boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE r public.uhm_wd_rounds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open' FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('error', 'none'); END IF;
  IF NOT COALESCE(p_is_admin, false) AND r.owner_id <> p_user AND COALESCE(r.setter_id, 0) <> p_user
     AND r.last_activity_at > now() - interval '90 seconds' THEN
    RETURN jsonb_build_object('error', 'not_owner');
  END IF;
  PERFORM public.uhm_wd_finalize(r.id, 'cancelled', NULL, NULL, NULL);
  IF r.series_id IS NOT NULL THEN
    UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = r.series_id AND state = 'open';
  END IF;
  RETURN jsonb_build_object('round', public.uhm_wd_view(r.id));
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_ladder_start(p_chat bigint, p_thread bigint, p_user bigint, p_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE sid bigint; res jsonb; oid bigint;
BEGIN
  IF p_chat >= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wd:' || p_chat, 0));
  SELECT id INTO oid FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open';
  IF oid IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_open', 'round', public.uhm_wd_view(oid));
  END IF;
  UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE chat_id = p_chat AND state = 'open';
  INSERT INTO public.uhm_wd_series (chat_id, thread_id, owner_id, owner_name, lengths)
  VALUES (p_chat, NULLIF(p_thread, 0), GREATEST(p_user, 0), LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), ARRAY[3,4,5,6])
  RETURNING id INTO sid;
  res := public.uhm_wd_start(p_chat, p_thread, p_user, p_name, 'ladder', 3, sid, 1);
  IF res ? 'error' THEN DELETE FROM public.uhm_wd_series WHERE id = sid; END IF;
  RETURN res;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_ladder_next(p_series bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  s public.uhm_wd_series%ROWTYPE;
  lr public.uhm_wd_rounds%ROWTYPE;
  res jsonb;
  st jsonb;
  champ jsonb;
BEGIN
  SELECT * INTO s FROM public.uhm_wd_series WHERE id = p_series FOR UPDATE;
  IF NOT found OR s.state <> 'open' THEN RETURN NULL; END IF;
  SELECT * INTO lr FROM public.uhm_wd_rounds WHERE series_id = s.id ORDER BY stage DESC, id DESC LIMIT 1;
  IF NOT found OR lr.state = 'open' OR lr.stage <> s.stage THEN RETURN NULL; END IF;

  IF lr.state IN ('expired','cancelled') THEN
    UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('type', 'abandoned');
  END IF;

  IF s.stage < cardinality(s.lengths) THEN
    res := public.uhm_wd_start(s.chat_id, s.thread_id, s.owner_id, s.owner_name, 'ladder', s.lengths[s.stage + 1], s.id, s.stage + 1);
    IF res ? 'error' THEN
      UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = s.id;
      RETURN jsonb_build_object('type', 'abandoned', 'error', res->>'error');
    END IF;
    UPDATE public.uhm_wd_series SET stage = stage + 1 WHERE id = s.id;
    RETURN jsonb_build_object('type', 'next', 'round', res->'round');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', x.uid, 'name', x.n, 'pts', x.p, 'solves', x.sv) ORDER BY x.p DESC, x.sv DESC), '[]'::jsonb)
  INTO st
  FROM (SELECT e.user_id AS uid, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n,
               SUM(e.points)::int AS p, (COUNT(*) FILTER (WHERE e.event_key LIKE 'solve:%'))::int AS sv
        FROM public.uhm_score_events e
        JOIN public.uhm_wd_rounds rr ON rr.id = e.source_id
        WHERE e.game_kind = 'wordle' AND rr.series_id = s.id
        GROUP BY e.user_id) x;

  champ := st->0;
  IF champ IS NOT NULL AND (champ->>'pts')::int > 0 THEN
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES (s.chat_id, (champ->>'user_id')::bigint, champ->>'name', 'bonus', s.id, 'wdladder:' || s.id, 5)
    ON CONFLICT DO NOTHING;
  ELSE
    champ := NULL;
  END IF;

  UPDATE public.uhm_wd_series SET state = 'done', finished_at = now(),
    result = jsonb_build_object('standings', st, 'champion', champ) WHERE id = s.id;
  RETURN jsonb_build_object('type', 'summary', 'chat_id', s.chat_id, 'thread_id', s.thread_id,
                            'standings', st, 'champion', champ, 'bonus', 5);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_custom_create(p_chat bigint, p_thread bigint, p_user bigint, p_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE tok text;
BEGIN
  IF p_chat >= 0 OR COALESCE(p_user, 0) <= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open') THEN
    RETURN jsonb_build_object('error', 'busy');
  END IF;
  UPDATE public.uhm_wd_custom SET state = 'expired' WHERE user_id = p_user AND state IN ('pending','awaiting');
  tok := substr(md5(random()::text || clock_timestamp()::text || p_user::text), 1, 12);
  INSERT INTO public.uhm_wd_custom (token, chat_id, thread_id, user_id, user_name, expires_at)
  VALUES (tok, p_chat, NULLIF(p_thread, 0), p_user, LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), now() + interval '6 minutes');
  RETURN jsonb_build_object('token', tok);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_custom_claim(p_token text, p_user bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE c public.uhm_wd_custom%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.uhm_wd_custom
  WHERE token = p_token AND state IN ('pending','awaiting') AND expires_at > now() FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('error', 'expired'); END IF;
  IF c.user_id <> p_user THEN RETURN jsonb_build_object('error', 'not_yours'); END IF;
  UPDATE public.uhm_wd_custom SET state = 'awaiting', expires_at = GREATEST(expires_at, now() + interval '5 minutes')
  WHERE token = p_token;
  RETURN jsonb_build_object('ok', true, 'chat_id', c.chat_id);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_custom_submit(p_user bigint, p_name text, p_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  c public.uhm_wd_custom%ROWTYPE;
  parts text[];
  w text;
  h text;
  k text;
  res jsonb;
BEGIN
  SELECT * INTO c FROM public.uhm_wd_custom
  WHERE user_id = p_user AND state = 'awaiting' AND expires_at > now()
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('status', 'none'); END IF;

  parts := regexp_match(trim(COALESCE(p_text, '')), '^(\S+?)\s*(?:[-:،,\n]\s*(.*))?$');
  IF parts IS NULL THEN RETURN jsonb_build_object('status', 'bad_format'); END IF;
  w := parts[1];
  h := NULLIF(trim(COALESCE(parts[2], '')), '');
  k := public.uhm_wd_fold(w);
  IF NOT public.uhm_wd_is_word(k) THEN RETURN jsonb_build_object('status', 'bad_format'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_stop WHERE key = k) THEN RETURN jsonb_build_object('status', 'stop'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.uhm_wd_dict WHERE key = k) THEN RETURN jsonb_build_object('status', 'not_in_dict'); END IF;

  res := public.uhm_wd_start(c.chat_id, c.thread_id, p_user, COALESCE(c.user_name, p_name), 'custom', NULL, NULL, NULL, w, h);
  IF res ? 'error' THEN RETURN jsonb_build_object('status', 'busy', 'error', res->>'error'); END IF;
  UPDATE public.uhm_wd_custom SET state = 'used' WHERE token = c.token;
  RETURN jsonb_build_object('status', 'started', 'round', res->'round', 'chat_id', c.chat_id);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_top(p_chat bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  WITH wk AS (
    SELECT e.user_id, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, SUM(e.points)::int AS p,
           (COUNT(*) FILTER (WHERE e.event_key LIKE 'solve:%'))::int AS s
    FROM public.uhm_score_events e
    WHERE e.chat_id = p_chat AND e.game_kind = 'wordle' AND e.occurred_at >= public.uhm_iran_week_start(now())
    GROUP BY e.user_id
  ), al AS (
    SELECT e.user_id, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, COUNT(*)::int AS s
    FROM public.uhm_score_events e
    WHERE e.chat_id = p_chat AND e.game_kind = 'wordle' AND e.event_key LIKE 'solve:%'
    GROUP BY e.user_id
  )
  SELECT jsonb_build_object(
    'week', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', x.n, 'pts', x.p, 'solves', x.s) ORDER BY x.p DESC, x.s DESC)
                      FROM (SELECT * FROM wk ORDER BY p DESC, s DESC LIMIT 10) x), '[]'::jsonb),
    'all', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', y.n, 'solves', y.s) ORDER BY y.s DESC)
                     FROM (SELECT * FROM al ORDER BY s DESC LIMIT 5) y), '[]'::jsonb),
    'rounds', (SELECT COUNT(*) FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state IN ('won','lost')),
    'wins', (SELECT COUNT(*) FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'won'))
$$;

DO $$
DECLARE f text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'uhm\_wd\_%' AND p.prosecdef
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f); END IF;
  END LOOP;
END $$;
