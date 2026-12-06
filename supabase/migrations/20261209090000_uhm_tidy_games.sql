-- Tidy game chat (docs/TIDY_GAMES.md).
--
-- While a guessing game runs, only a few guess messages stay in the group:
--   best3  the 3 latest guesses + the best guess so far = 4 messages (default)
--   last5  the 5 latest guesses
--   off    nothing is removed early (each game's old behaviour)
-- Per group and per game in uhm_panel_settings.clean; changed in the admin panel or by the group's
-- own admins with /clean. Covers the 4-digit code game (plus reactions, duplicate guesses and
-- moving its card down) and Wordle (which always kept the 5 latest).

-- ── 1. columns ───────────────────────────────────────────────────────────────
ALTER TABLE public.uhm_fun_guesses
  ADD COLUMN IF NOT EXISTS message_id bigint,
  ADD COLUMN IF NOT EXISTS msg_deleted boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS uhm_fun_guesses_live_msgs ON public.uhm_fun_guesses (round_id, id)
  WHERE message_id IS NOT NULL AND NOT msg_deleted;
ALTER TABLE public.uhm_panel_settings ADD COLUMN IF NOT EXISTS clean jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ── 2. modes ─────────────────────────────────────────────────────────────────
-- Every tidy game with its mode (unknown / missing → best3).
CREATE OR REPLACE FUNCTION public.uhm_clean_modes(p_clean jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_object_agg(g, CASE WHEN p_clean->>g IN ('best3', 'last5', 'off') THEN p_clean->>g ELSE 'best3' END)
  FROM unnest(ARRAY['number', 'wordle']) g
$$;

CREATE OR REPLACE FUNCTION public.uhm_clean_mode(p_chat bigint, p_game text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    public.uhm_clean_modes((SELECT s.clean FROM public.uhm_panel_settings s WHERE s.chat_id = p_chat))->>p_game,
    'best3'
  )
$$;

-- How good a clue is: 🟩 = 3, 🟨 = 1 (the order the number card already uses for its "best clue").
CREATE OR REPLACE FUNCTION public.uhm_clean_score(p_fb text)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT (length(COALESCE(p_fb, '')) - length(replace(COALESCE(p_fb, ''), 'G', ''))) * 3
       + (length(COALESCE(p_fb, '')) - length(replace(COALESCE(p_fb, ''), 'Y', '')))
$$;

-- ── 3. number code game ──────────────────────────────────────────────────────
-- Marks the guess messages of a round that should go now; returns their message ids.
-- best3: the best clue (if its message is still there) + the 3 latest others, else the 4 latest.
CREATE OR REPLACE FUNCTION public.uhm_clean_number_prune(p_round bigint, p_mode text)
RETURNS bigint[] LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE best_id bigint; keep int; ids bigint[];
BEGIN
  IF p_mode NOT IN ('best3', 'last5') THEN RETURN '{}'; END IF;
  keep := CASE WHEN p_mode = 'best3' THEN 3 ELSE 5 END;
  IF p_mode = 'best3' THEN
    -- same pick as the card's "📌 best clue": most 🟩/🟨, the latest on a tie, never the winning code
    SELECT g.id INTO best_id FROM public.uhm_fun_guesses g
    WHERE g.round_id = p_round AND g.feedback <> 'GGGG' AND public.uhm_clean_score(g.feedback) > 0
    ORDER BY public.uhm_clean_score(g.feedback) DESC, g.id DESC LIMIT 1;
    IF NOT EXISTS (
      SELECT 1 FROM public.uhm_fun_guesses g WHERE g.id = best_id AND g.message_id IS NOT NULL AND NOT g.msg_deleted
    ) THEN
      best_id := NULL;
      keep := 4;
    END IF;
  END IF;
  WITH c AS (
    SELECT g.id, row_number() OVER (ORDER BY g.id DESC) AS rn FROM public.uhm_fun_guesses g
    WHERE g.round_id = p_round AND g.message_id IS NOT NULL AND NOT g.msg_deleted AND g.id IS DISTINCT FROM best_id
  ), upd AS (
    UPDATE public.uhm_fun_guesses g SET msg_deleted = true FROM c WHERE g.id = c.id AND c.rn > keep
    RETURNING g.message_id
  )
  SELECT COALESCE(array_agg(upd.message_id ORDER BY upd.message_id), '{}') INTO ids FROM upd;
  RETURN ids;
END $$;

-- One typed guess: uhm_fun_guess (scoring unchanged) + reaction, duplicate check, messages to delete,
-- and whether the card should move down. The round row stays locked for the whole call, so two
-- guesses at the same moment never pick the same messages, and a card move waits for it.
CREATE OR REPLACE FUNCTION public.uhm_clean_number_guess(
  p_id bigint, p_chat bigint, p_user bigint, p_name text, p_guess text, p_msg bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  res jsonb;
  mode text;
  gid bigint;
  fb text;
  prev_best int;
  sc int;
  won boolean;
  react text;
  del bigint[] := '{}';
  gap bigint;
  mins int;
BEGIN
  IF p_guess IS NULL OR p_guess !~ '^[0-9]{4}$' THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  SELECT * INTO r FROM public.uhm_fun_rounds WHERE id = p_id AND chat_id = p_chat AND kind = 'number' FOR UPDATE;
  IF NOT found OR r.message_id IS NULL THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  mode := public.uhm_clean_mode(p_chat, 'number');

  -- A code somebody already tried: not counted, 👀, and (tidy modes) the message goes in a few seconds.
  IF r.state = 'open' AND r.expires_at > now()
     AND EXISTS (SELECT 1 FROM public.uhm_fun_guesses g WHERE g.round_id = r.id AND g.guess = p_guess) THEN
    IF COALESCE(p_msg, 0) > 0 AND mode <> 'off' THEN
      PERFORM public.uhm_wd_queue_delete(p_chat, ARRAY[p_msg], 8);
    END IF;
    RETURN jsonb_build_object('error', 'dup', 'reaction', '👀');
  END IF;

  SELECT COALESCE(max(public.uhm_clean_score(g.feedback)), 0) INTO prev_best
  FROM public.uhm_fun_guesses g WHERE g.round_id = r.id;
  res := public.uhm_fun_guess(r.id, p_chat, r.message_id, p_user, p_name, p_guess);
  IF res ? 'error' THEN RETURN res; END IF;

  SELECT g.id, g.feedback INTO gid, fb FROM public.uhm_fun_guesses g
  WHERE g.round_id = r.id AND g.user_id = p_user AND g.guess = p_guess ORDER BY g.id DESC LIMIT 1;
  IF COALESCE(p_msg, 0) > 0 THEN
    UPDATE public.uhm_fun_guesses SET message_id = p_msg WHERE id = gid;
  END IF;

  won := COALESCE((res->>'win')::boolean, false);
  sc := public.uhm_clean_score(fb);
  react := CASE
    WHEN won THEN '🏆'
    WHEN length(fb) - length(replace(fb, 'G', '')) = 3 THEN '🤯'
    WHEN sc > prev_best THEN '🔥'
    WHEN sc > 0 THEN '⚡'
    ELSE '🗿'
  END;

  IF won THEN
    IF mode <> 'off' THEN
      -- the round is over: every guess goes except the winning one
      WITH upd AS (
        UPDATE public.uhm_fun_guesses g SET msg_deleted = true
        WHERE g.round_id = r.id AND g.message_id IS NOT NULL AND NOT g.msg_deleted AND g.id <> gid
        RETURNING g.message_id
      )
      SELECT COALESCE(array_agg(upd.message_id ORDER BY upd.message_id), '{}') INTO del FROM upd;
    END IF;
    -- the winning guess stays 15 minutes
    IF COALESCE(p_msg, 0) > 0 THEN PERFORM public.uhm_cleanup_extend(p_chat, p_msg, 15); END IF;
  ELSIF mode <> 'off' THEN
    del := public.uhm_clean_number_prune(r.id, mode);
    -- a kept guess stays until the round ends (the usual clean-up takes typed numbers after 5 minutes)
    IF COALESCE(p_msg, 0) > 0 AND NOT (p_msg = ANY (del)) THEN
      mins := LEAST(120, GREATEST(1, ceil(extract(epoch FROM r.expires_at - now()) / 60)::int + 1));
      PERFORM public.uhm_cleanup_extend(p_chat, p_msg, mins);
    END IF;
  END IF;

  -- the bot deletes these right away; the clean-up worker retries in a minute if that failed
  IF cardinality(del) > 0 THEN PERFORM public.uhm_wd_queue_delete(p_chat, del, 60); END IF;

  -- messages under the card that are still there (as uhm_wd_guess counts it)
  SELECT p_msg - r.message_id - count(*) INTO gap FROM public.uhm_fun_guesses g
  WHERE g.round_id = r.id AND g.msg_deleted AND g.message_id > r.message_id;

  RETURN res || jsonb_build_object(
    'reaction', react,
    'delete', to_jsonb(COALESCE(del, '{}')),
    'mode', mode,
    'card', r.message_id,
    'relocate', COALESCE(p_msg, 0) > 0 AND COALESCE(gap, 0) > 8
  );
END $$;

-- The card was sent again at the bottom: point the round at the new message (false = someone else
-- already moved it, the caller deletes its copy).
CREATE OR REPLACE FUNCTION public.uhm_clean_number_move(p_id bigint, p_chat bigint, p_old bigint, p_new bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF COALESCE(p_new, 0) <= 0 OR p_new = p_old THEN RETURN false; END IF;
  UPDATE public.uhm_fun_rounds SET message_id = p_new
  WHERE id = p_id AND chat_id = p_chat AND kind = 'number' AND message_id = p_old;
  RETURN found;
END $$;

-- ── 4. Wordle ────────────────────────────────────────────────────────────────
-- Same rule for Wordle (the best guess = most 🟩/🟨 over all boards). Called by uhm_wd_guess.
CREATE OR REPLACE FUNCTION public.uhm_clean_wordle_prune(p_round bigint, p_chat bigint)
RETURNS bigint[] LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE mode text := public.uhm_clean_mode(p_chat, 'wordle'); best_id bigint; keep int; ids bigint[];
BEGIN
  IF mode NOT IN ('best3', 'last5') THEN RETURN '{}'; END IF;
  keep := CASE WHEN mode = 'best3' THEN 3 ELSE 5 END;
  IF mode = 'best3' THEN
    SELECT x.id INTO best_id FROM (
      SELECT g.id, (SELECT COALESCE(sum(public.uhm_clean_score(f)), 0) FROM unnest(g.feedback) f) AS sc
      FROM public.uhm_wd_guesses g WHERE g.round_id = p_round
    ) x WHERE x.sc > 0 ORDER BY x.sc DESC, x.id DESC LIMIT 1;
    IF NOT EXISTS (
      SELECT 1 FROM public.uhm_wd_guesses g WHERE g.id = best_id AND g.message_id IS NOT NULL AND NOT g.msg_deleted
    ) THEN
      best_id := NULL;
      keep := 4;
    END IF;
  END IF;
  WITH c AS (
    SELECT g.id, row_number() OVER (ORDER BY g.id DESC) AS rn FROM public.uhm_wd_guesses g
    WHERE g.round_id = p_round AND g.message_id IS NOT NULL AND NOT g.msg_deleted AND g.id IS DISTINCT FROM best_id
  ), upd AS (
    UPDATE public.uhm_wd_guesses g SET msg_deleted = true FROM c WHERE g.id = c.id AND c.rn > keep
    RETURNING g.message_id
  )
  SELECT COALESCE(array_agg(upd.message_id ORDER BY upd.message_id), '{}') INTO ids FROM upd;
  RETURN ids;
END $$;

-- ── 5. settings (admin panel + /clean in the group) ──────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_settings_json(s public.uhm_panel_settings)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'disabled', to_jsonb(COALESCE(s.disabled, '{}'::text[])),
    'quiet_until', CASE WHEN s.quiet_until > now() THEN s.quiet_until END,
    'multiplier', CASE WHEN s.multiplier > 1 AND s.multiplier_until > now() THEN s.multiplier ELSE 1 END,
    'multiplier_until', CASE WHEN s.multiplier > 1 AND s.multiplier_until > now() THEN s.multiplier_until END,
    'clean', public.uhm_clean_modes(s.clean)
  )
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_settings_get(p_chat bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT public.uhm_panel_settings_json(s) FROM public.uhm_panel_settings s WHERE s.chat_id = p_chat),
                  jsonb_build_object('disabled', '[]'::jsonb, 'quiet_until', NULL, 'multiplier', 1, 'multiplier_until', NULL,
                                     'clean', public.uhm_clean_modes(NULL)))
$$;

-- p_admin = whoever changed it (a bot admin in the panel, or a group admin with /clean).
CREATE OR REPLACE FUNCTION public.uhm_panel_set_clean(
  p_chat bigint, p_game text, p_mode text, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.uhm_panel_settings%ROWTYPE; prev text; a bigint;
BEGIN
  IF p_chat IS NULL OR p_chat >= 0 THEN RETURN jsonb_build_object('error', 'bad_chat'); END IF;
  IF p_game IS NULL OR p_game NOT IN ('number', 'wordle') THEN RETURN jsonb_build_object('error', 'bad_game'); END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('best3', 'last5', 'off') THEN RETURN jsonb_build_object('error', 'bad_mode'); END IF;
  s := public.uhm_panel_ensure_settings(p_chat);
  prev := public.uhm_clean_modes(s.clean)->>p_game;
  IF prev = p_mode THEN
    RETURN jsonb_build_object('ok', true, 'unchanged', true, 'settings', public.uhm_panel_settings_get(p_chat));
  END IF;
  UPDATE public.uhm_panel_settings
  SET clean = COALESCE(clean, '{}'::jsonb) || jsonb_build_object(p_game, p_mode), updated_at = now(), updated_by = p_admin
  WHERE chat_id = p_chat;
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'clean', NULL, NULL, p_game, NULL, NULL,
                            jsonb_build_object('mode', p_mode, 'prev', prev), NULL, true);
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'settings', public.uhm_panel_settings_get(p_chat));
END $$;

-- ── 6a. uhm_wd_guess: unchanged except which guess messages are removed ─────
CREATE OR REPLACE FUNCTION public.uhm_wd_guess(
  p_chat bigint, p_thread bigint, p_user bigint, p_name text, p_text text, p_msg bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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

  -- which guess messages go now: the group's tidy mode (uhm_clean_wordle_prune; it used to always keep 5)
  del_ids := public.uhm_clean_wordle_prune(r.id, p_chat);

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

-- ── 6b. undo also knows the tidy-mode change ────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_undo(p_audit bigint, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.uhm_panel_audit%ROWTYPE; prev text[];
BEGIN
  SELECT * INTO a FROM public.uhm_panel_audit WHERE id = p_audit FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF NOT a.undoable OR a.undone_at IS NOT NULL THEN RETURN jsonb_build_object('error', 'cannot_undo'); END IF;

  IF a.action IN ('points', 'bulk_points', 'void') THEN
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points, occurred_at)
    SELECT e.chat_id, e.user_id, e.user_name, 'admin', e.source_id, 'undo:' || e.event_key, -e.points, e.occurred_at
    FROM public.uhm_score_events e
    WHERE e.game_kind = 'admin' AND e.source_id = a.id AND e.event_key NOT LIKE 'undo:%'
    ON CONFLICT DO NOTHING;
  ELSIF a.action = 'ban' THEN
    UPDATE public.uhm_panel_bans SET lifted_at = now(), lifted_by = p_admin WHERE id = a.ref_id AND lifted_at IS NULL;
  ELSIF a.action = 'unban' THEN
    UPDATE public.uhm_panel_bans SET lifted_at = NULL, lifted_by = NULL
    WHERE id = a.ref_id AND (until IS NULL OR until > now());
  ELSIF a.action = 'set_game' THEN
    SELECT COALESCE(array_agg(x), '{}') INTO prev FROM jsonb_array_elements_text(COALESCE(a.payload->'prev', '[]')) x;
    UPDATE public.uhm_panel_settings SET disabled = prev, updated_at = now(), updated_by = p_admin WHERE chat_id = a.chat_id;
  ELSIF a.action = 'quiet' THEN
    UPDATE public.uhm_panel_settings SET quiet_until = NULLIF(a.payload->>'prev', '')::timestamptz, updated_at = now(),
                                         updated_by = p_admin
    WHERE chat_id = a.chat_id;
  ELSIF a.action = 'multiplier' THEN
    UPDATE public.uhm_panel_settings
    SET multiplier = COALESCE(NULLIF(a.payload->>'prev_factor', '')::numeric, 1),
        multiplier_until = NULLIF(a.payload->>'prev_until', '')::timestamptz, updated_at = now(), updated_by = p_admin
    WHERE chat_id = a.chat_id;
  ELSIF a.action = 'clean' THEN
    UPDATE public.uhm_panel_settings
    SET clean = COALESCE(clean, '{}'::jsonb) || jsonb_build_object(a.game, COALESCE(a.payload->>'prev', 'best3')),
        updated_at = now(), updated_by = p_admin
    WHERE chat_id = a.chat_id;
  ELSE
    RETURN jsonb_build_object('error', 'cannot_undo');
  END IF;

  UPDATE public.uhm_panel_audit SET undone_at = now(), undone_by = p_admin WHERE id = a.id;
  PERFORM public.uhm_panel_log(a.chat_id, p_admin, p_admin_name, 'undo', a.target_user, a.target_name, a.game, a.id, NULL,
                               jsonb_build_object('action', a.action));
  RETURN jsonb_build_object('ok', true, 'action', a.action, 'chat_id', a.chat_id);
END $$;


-- ── 7. privileges: the new functions are service_role only ───────────────────
-- (CREATE OR REPLACE keeps the grants of the functions replaced above.)
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND (p.proname LIKE 'uhm\_clean\_%' OR p.proname = 'uhm_panel_set_clean')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
