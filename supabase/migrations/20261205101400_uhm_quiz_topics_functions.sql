-- Topic / level quiz: lets /quiz pick questions by category and difficulty.
--
-- * uhm_fun_start gains two optional parameters, p_category and p_level
--   (DEFAULT NULL). Existing calls — the edge function's named 4-argument
--   call and the auto-round cron's positional call — behave exactly as before.
--   The old 4-argument signature is dropped first so calls stay unambiguous.
-- * Filters read payload->>'category' / payload->>'level' of uhm_fun_bank rows
--   (see scripts/build_quiz_bank.py); older rows without them still appear when
--   no filter is given.
-- * uhm_fun_view also returns 'category' and 'level' of a quiz round so the
--   card can show the topic and "play again" can keep it.
-- No table or column changes.

DROP FUNCTION IF EXISTS "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean);

CREATE FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean DEFAULT false, "p_category" "text" DEFAULT NULL, "p_level" "text" DEFAULT NULL) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  chosen_kind text := lower(trim(COALESCE(p_kind, '')));
  b public.uhm_fun_bank%ROWTYPE;
  r public.uhm_fun_rounds%ROWTYPE;
  opts jsonb;
  answer text;
  golden boolean;
  cat text := NULLIF(lower(trim(COALESCE(p_category, ''))), '');
  lvl text := NULLIF(lower(trim(COALESCE(p_level, ''))), '');
BEGIN
  IF cat IS NOT NULL AND cat !~ '^[a-z_]{1,24}$' THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  IF lvl IS NOT NULL AND lvl NOT IN ('easy', 'medium', 'hard') THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  IF (cat IS NOT NULL OR lvl IS NOT NULL) AND lower(trim(COALESCE(p_kind, ''))) <> 'quiz' THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  IF p_chat >= 0 OR (p_user IS NULL OR p_user < 0) THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  UPDATE public.uhm_fun_rounds
  SET state = 'expired', reveal_at = NULL
  WHERE chat_id = p_chat AND state = 'open' AND expires_at <= now();

  IF chosen_kind = 'random' THEN
    SELECT k INTO chosen_kind
    FROM unnest(ARRAY['quiz', 'word', 'number', 'either']) AS k
    WHERE NOT EXISTS (
      SELECT 1 FROM public.uhm_fun_rounds f
      WHERE f.chat_id = p_chat AND f.kind = k AND f.state = 'open'
    )
    ORDER BY random()
    LIMIT 1;

    IF chosen_kind IS NULL THEN
      RETURN jsonb_build_object('error', 'already_open');
    END IF;
  END IF;

  IF chosen_kind NOT IN ('quiz', 'word', 'either', 'number') THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_chat::text || ':' || chosen_kind, 0));

  IF EXISTS (
    SELECT 1 FROM public.uhm_fun_rounds
    WHERE chat_id = p_chat AND kind = chosen_kind AND state = 'open'
  ) THEN
    RETURN jsonb_build_object('error', 'already_open');
  END IF;

  IF p_user > 0 AND EXISTS (
    SELECT 1 FROM public.uhm_fun_rounds
    WHERE chat_id = p_chat AND created_at > now() - interval '4 seconds'
  ) THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  golden := COALESCE(p_force_golden, false) OR (random() < 0.18);

  IF chosen_kind = 'number' THEN
    INSERT INTO public.uhm_fun_rounds (
      chat_id, kind, item_id, owner_id, prompt, secret_answer, is_golden, expires_at
    )
    VALUES (
      p_chat, 'number', 0, GREATEST(p_user, 0),
      'یک عدد ۴ رقمی انتخاب شد.',
      lpad(floor(random() * 10000)::text, 4, '0'),
      golden,
      now() + interval '60 minutes'
    )
    RETURNING * INTO r;

    RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
  END IF;

  SELECT * INTO b
  FROM public.uhm_fun_bank k
  WHERE k.kind = chosen_kind
    AND (cat IS NULL OR k.payload->>'category' = cat)
    AND (lvl IS NULL OR k.payload->>'level' = lvl)
    AND NOT EXISTS (
      SELECT 1 FROM public.uhm_fun_seen s
      WHERE s.chat_id = p_chat AND s.kind = k.kind AND s.item_id = k.item_id
    )
  ORDER BY random()
  LIMIT 1;

  IF NOT found THEN
    DELETE FROM public.uhm_fun_seen s
    WHERE s.chat_id = p_chat
      AND s.kind = chosen_kind
      AND (
        (cat IS NULL AND lvl IS NULL)
        OR s.item_id IN (
          SELECT k2.item_id FROM public.uhm_fun_bank k2
          WHERE k2.kind = chosen_kind
            AND (cat IS NULL OR k2.payload->>'category' = cat)
            AND (lvl IS NULL OR k2.payload->>'level' = lvl)
        )
      )
      AND s.item_id NOT IN (
        SELECT s2.item_id
        FROM public.uhm_fun_seen s2
        WHERE s2.chat_id = p_chat AND s2.kind = chosen_kind
        ORDER BY s2.seen_at DESC
        LIMIT 25
      );

    SELECT * INTO b
    FROM public.uhm_fun_bank k
    WHERE k.kind = chosen_kind
      AND (cat IS NULL OR k.payload->>'category' = cat)
      AND (lvl IS NULL OR k.payload->>'level' = lvl)
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_fun_seen s
        WHERE s.chat_id = p_chat AND s.kind = k.kind AND s.item_id = k.item_id
      )
    ORDER BY random()
    LIMIT 1;

    IF NOT found THEN
      SELECT * INTO b FROM public.uhm_fun_bank k
      WHERE k.kind = chosen_kind
        AND (cat IS NULL OR k.payload->>'category' = cat)
        AND (lvl IS NULL OR k.payload->>'level' = lvl)
      ORDER BY random() LIMIT 1;
    END IF;
  END IF;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'exhausted');
  END IF;

  IF chosen_kind = 'quiz' THEN
    SELECT jsonb_agg(v ORDER BY random()) INTO opts FROM jsonb_array_elements(b.payload->'options') v;
    answer := b.payload->'options'->>0;
  ELSIF chosen_kind = 'either' THEN
    opts := b.payload->'options';
    answer := NULL;
  ELSE
    opts := NULL;
    answer := translate(b.payload->>'word', chr(1610) || chr(1603), chr(1740) || chr(1705));
  END IF;

  INSERT INTO public.uhm_fun_rounds (
    chat_id, kind, item_id, owner_id, prompt, options, secret_answer, is_golden, expires_at
  )
  VALUES (
    p_chat,
    chosen_kind,
    b.item_id,
    GREATEST(p_user, 0),
    CASE
      WHEN chosen_kind = 'quiz' THEN b.payload->>'question'
      WHEN chosen_kind = 'word' THEN b.payload->>'hint'
      ELSE 'کدومش بیشتر با سلیقهٔ گروه جوره؟'
    END,
    opts,
    answer,
    golden,
    now() + interval '12 minutes'
  )
  RETURNING * INTO r;

  INSERT INTO public.uhm_fun_seen (chat_id, kind, item_id, seen_at)
  VALUES (p_chat, chosen_kind, b.item_id, now())
  ON CONFLICT (chat_id, kind, item_id) DO UPDATE SET seen_at = now();

  RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
END;
$$;


ALTER FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean, "p_category" "text", "p_level" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean, "p_category" "text", "p_level" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean, "p_category" "text", "p_level" "text") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_view"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  mask text := '';
  ch text;
  i int;
  counts jsonb;
  g jsonb;
  best_g jsonb := NULL;
  vote_cnt int := 0;
  correct_cnt int := 0;
  voters jsonb := '[]'::jsonb;
  quiz_winners jsonb := '[]'::jsonb;
  either_winners jsonb := '[]'::jsonb;
  word_helpers jsonb := '[]'::jsonb;
  secs_left int := NULL;
BEGIN
  SELECT * INTO r FROM public.uhm_fun_rounds WHERE id = p_id;
  IF NOT found THEN RETURN NULL; END IF;

  IF r.reveal_at IS NOT NULL AND r.state = 'open' THEN
    secs_left := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (r.reveal_at - clock_timestamp())))::int);
  END IF;

  IF r.kind = 'word' THEN
    FOR i IN 1..char_length(r.secret_answer) LOOP
      ch := substr(r.secret_answer, i, 1);
      mask := mask || CASE
        WHEN ch IN (' ', chr(8204), '-') THEN ch
        WHEN position(ch IN r.guessed) > 0 OR r.state <> 'open' THEN ch
        ELSE chr(65343)
      END;
    END LOOP;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('name', sub.uname, 'pts', sub.pts) ORDER BY sub.pts DESC), '[]'::jsonb)
      INTO word_helpers
      FROM (
        SELECT (array_agg(user_name ORDER BY id DESC))[1] AS uname, SUM(points)::int AS pts
        FROM public.uhm_score_events
        WHERE game_kind = 'word' AND source_id = r.id AND event_key LIKE 'letter:%'
        GROUP BY user_id
      ) sub;
    END IF;
  END IF;

  IF r.kind IN ('quiz', 'either') THEN
    SELECT COUNT(*)::int INTO vote_cnt FROM public.uhm_fun_votes WHERE round_id = r.id;

    SELECT COALESCE(jsonb_agg(COALESCE(user_name, 'بازیکن') ORDER BY created_at), '[]'::jsonb)
    INTO voters
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;
  END IF;

  IF r.kind = 'quiz' THEN
    SELECT COUNT(*)::int INTO correct_cnt
    FROM public.uhm_fun_votes v
    WHERE v.round_id = r.id
      AND (r.options ->> v.choice) = r.secret_answer;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'name', sub.uname,
        'rank', sub.rk,
        'pts', sub.pts
      ) ORDER BY sub.rk), '[]'::jsonb)
      INTO quiz_winners
      FROM (
        SELECT
          COALESCE(v.user_name, 'بازیکن') AS uname,
          row_number() OVER (ORDER BY v.created_at, v.user_id)::int AS rk,
          (CASE row_number() OVER (ORDER BY v.created_at, v.user_id)
             WHEN 1 THEN 5
             WHEN 2 THEN 3
             ELSE 2
           END) * (CASE WHEN r.is_golden THEN 2 ELSE 1 END) AS pts
        FROM public.uhm_fun_votes v
        WHERE v.round_id = r.id
          AND (r.options ->> v.choice) = r.secret_answer
      ) sub;
    END IF;
  END IF;

  IF r.kind = 'either' THEN
    SELECT jsonb_build_array(
      COUNT(*) FILTER (WHERE choice = 0),
      COUNT(*) FILTER (WHERE choice = 1)
    )
    INTO counts
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(COALESCE(e.user_name, 'بازیکن') ORDER BY e.id), '[]'::jsonb)
      INTO either_winners
      FROM public.uhm_score_events e
      WHERE e.game_kind = 'either'
        AND e.source_id = r.id
        AND e.event_key IN ('majority', 'tie_bonus');
    END IF;
  END IF;

  g := NULL;
  IF r.kind = 'number' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'squares', feedback,
      'digits', guess,
      'name', COALESCE(user_name, 'بازیکن')
    ) ORDER BY created_at, id)
    INTO g
    FROM public.uhm_fun_guesses
    WHERE round_id = r.id;

    SELECT jsonb_build_object(
      'squares', feedback,
      'digits', guess,
      'name', COALESCE(user_name, 'بازیکن')
    )
    INTO best_g
    FROM public.uhm_fun_guesses
    WHERE round_id = r.id
      AND feedback <> 'GGGG'
      AND (feedback LIKE '%G%' OR feedback LIKE '%Y%')
    ORDER BY
      (4 - length(replace(feedback, 'G', ''))) * 3 + (4 - length(replace(feedback, 'Y', ''))) DESC,
      id DESC
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'score_version', CASE WHEN r.created_at >= (SELECT v2_since FROM public.uhm_score_config WHERE id) THEN 2 ELSE 1 END,
    'id', r.id,
    'chat_id', r.chat_id,
    'message_id', r.message_id,
    'kind', r.kind,
    'state', r.state,
    'is_golden', r.is_golden,
    'reveal_secs', secs_left,
    'summary_note', r.summary_note,
    'prompt', r.prompt,
    'options', r.options,
    'mask', mask,
    'guessed', r.guessed,
    'mistakes', r.mistakes,
    'winner_id', r.winner_id,
    'winner_name', CASE WHEN r.winner_id IS NOT NULL THEN public.uhm_decorated_name(r.chat_id, r.winner_id, r.winner_name) ELSE r.winner_name END,
    'counts', counts,
    'vote_count', vote_cnt,
    'correct_count', correct_cnt,
    'voters', voters,
    'quiz_winners', quiz_winners,
    'either_winners', either_winners,
    'word_helpers', word_helpers,
    'guesses', g,
    'best_guess', best_g,
    'answer', CASE WHEN r.state IN ('done', 'expired') AND r.kind IN ('quiz', 'number', 'word') THEN r.secret_answer ELSE NULL END,
    'expires_at', r.expires_at,
    'category', CASE WHEN r.kind = 'quiz' THEN (SELECT b.payload->>'category' FROM public.uhm_fun_bank b WHERE b.kind = r.kind AND b.item_id = r.item_id) END,
    'level', CASE WHEN r.kind = 'quiz' THEN (SELECT b.payload->>'level' FROM public.uhm_fun_bank b WHERE b.kind = r.kind AND b.item_id = r.item_id) END
  );
END;
$$;

