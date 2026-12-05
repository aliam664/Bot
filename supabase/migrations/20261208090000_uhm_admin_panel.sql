-- UHM admin panel (Telegram Mini App, Edge Function uhm-panel). See docs/ADMIN_PANEL.md.
--
-- Adds:
--   * game_kind 'admin' in uhm_score_events (silent admin points, voids and their undo)
--   * uhm_panel_bans / settings / audit / notes / alerts / notices
--   * BEFORE INSERT filters on uhm_score_events and uhm_fun_points: a banned player earns no new
--     points, and the point multiplier is applied (both fail open — scoring never breaks)
--   * AFTER INSERT alert triggers for suspiciously fast quiz / number answers
--   * uhm_panel_* functions (service_role only) used by uhm-panel and by the game services' gate
--
-- Panel game keys: wordle quiz number word either dooz duel race chain (+ 'all' for bans).

-- ── 1. admin points ─────────────────────────────────────────────────────────
ALTER TABLE public.uhm_score_events DROP CONSTRAINT IF EXISTS uhm_score_events_game_kind_check;
ALTER TABLE public.uhm_score_events ADD CONSTRAINT uhm_score_events_game_kind_check CHECK (
  game_kind = ANY (ARRAY['dooz', 'word', 'number', 'either', 'chain', 'quiz', 'duel', 'bonus', 'medal', 'wordle', 'admin'])
);

-- ── 2. tables ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.uhm_panel_bans (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  user_id bigint NOT NULL CHECK (user_id > 0),
  user_name text NOT NULL DEFAULT 'بازیکن',
  game text NOT NULL CHECK (game IN ('all', 'wordle', 'quiz', 'number', 'word', 'either', 'dooz', 'duel', 'race', 'chain')),
  reason text,
  until timestamptz,
  created_by bigint NOT NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by bigint
);
CREATE INDEX IF NOT EXISTS uhm_panel_bans_active ON public.uhm_panel_bans (chat_id, user_id) WHERE lifted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.uhm_panel_settings (
  chat_id bigint PRIMARY KEY CHECK (chat_id < 0),
  disabled text[] NOT NULL DEFAULT '{}',
  quiet_until timestamptz,
  multiplier numeric(4, 2) NOT NULL DEFAULT 1 CHECK (multiplier >= 1 AND multiplier <= 5),
  multiplier_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint
);

CREATE TABLE IF NOT EXISTS public.uhm_panel_audit (
  id bigserial PRIMARY KEY,
  chat_id bigint,
  admin_id bigint NOT NULL,
  admin_name text,
  action text NOT NULL,
  target_user bigint,
  target_name text,
  game text,
  ref_id bigint,
  points integer,
  reason text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  undoable boolean NOT NULL DEFAULT false,
  undone_at timestamptz,
  undone_by bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS uhm_panel_audit_chat ON public.uhm_panel_audit (chat_id, id DESC);
CREATE INDEX IF NOT EXISTS uhm_panel_audit_target ON public.uhm_panel_audit (chat_id, target_user, id DESC);
CREATE INDEX IF NOT EXISTS uhm_panel_audit_ref ON public.uhm_panel_audit (action, game, ref_id);

CREATE TABLE IF NOT EXISTS public.uhm_panel_notes (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL,
  user_id bigint NOT NULL,
  admin_id bigint NOT NULL,
  admin_name text,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS uhm_panel_notes_user ON public.uhm_panel_notes (chat_id, user_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.uhm_panel_alerts (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL,
  user_id bigint NOT NULL,
  user_name text,
  game text NOT NULL,
  ref_id bigint,
  kind text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  seen_at timestamptz
);
CREATE INDEX IF NOT EXISTS uhm_panel_alerts_unsent ON public.uhm_panel_alerts (id) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS uhm_panel_alerts_chat ON public.uhm_panel_alerts (chat_id, id DESC);

-- One-shot flags (e.g. "ban notice sent to this user today", "weekly draft announced").
CREATE TABLE IF NOT EXISTS public.uhm_panel_notices (
  key text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
);

-- ── 3. small helpers ────────────────────────────────────────────────────────
-- Panel game key of a score event (NULL = not tied to one game: daily bonus, medals, admin).
CREATE OR REPLACE FUNCTION public.uhm_panel_game_of(p_kind text, p_key text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_kind = 'chain' THEN CASE WHEN p_key = 'race' THEN 'race' ELSE 'chain' END
    WHEN p_kind = 'bonus' THEN CASE
      WHEN p_key LIKE 'bounty:%' AND split_part(p_key, ':', 2) IN ('wordle', 'quiz', 'number', 'word', 'either', 'dooz', 'duel', 'chain')
        THEN split_part(p_key, ':', 2)
      WHEN p_key LIKE 'wdladder%' THEN 'wordle'
      ELSE NULL END
    WHEN p_kind IN ('medal', 'admin') THEN NULL
    ELSE p_kind
  END
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_name(p_chat bigint, p_user bigint)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (SELECT NULLIF(btrim(m.display_name), '') FROM public.uhm_chat_members m WHERE m.chat_id = p_chat AND m.user_id = p_user),
    (SELECT e.user_name FROM public.uhm_score_events e WHERE e.chat_id = p_chat AND e.user_id = p_user ORDER BY e.id DESC LIMIT 1),
    (SELECT a.user_name FROM public.uhm_group_activity_messages a WHERE a.chat_id = p_chat AND a.user_id = p_user
      ORDER BY a.sent_at DESC LIMIT 1),
    'بازیکن'
  )
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_is_banned(p_chat bigint, p_user bigint, p_game text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.uhm_panel_bans b
    WHERE b.chat_id = p_chat AND b.user_id = p_user AND b.lifted_at IS NULL
      AND (b.until IS NULL OR b.until > now())
      AND (b.game = 'all' OR b.game = p_game)
  )
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_multiplier(p_chat bigint)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT s.multiplier FROM public.uhm_panel_settings s
    WHERE s.chat_id = p_chat AND s.multiplier > 1 AND s.multiplier_until > now()
  ), 1)
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_ensure_settings(p_chat bigint)
RETURNS public.uhm_panel_settings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.uhm_panel_settings%ROWTYPE;
BEGIN
  INSERT INTO public.uhm_panel_settings (chat_id) VALUES (p_chat) ON CONFLICT (chat_id) DO NOTHING;
  SELECT * INTO s FROM public.uhm_panel_settings WHERE chat_id = p_chat FOR UPDATE;
  RETURN s;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_settings_json(s public.uhm_panel_settings)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'disabled', to_jsonb(COALESCE(s.disabled, '{}'::text[])),
    'quiet_until', CASE WHEN s.quiet_until > now() THEN s.quiet_until END,
    'multiplier', CASE WHEN s.multiplier > 1 AND s.multiplier_until > now() THEN s.multiplier ELSE 1 END,
    'multiplier_until', CASE WHEN s.multiplier > 1 AND s.multiplier_until > now() THEN s.multiplier_until END
  )
$$;

-- ── 4. scoring filters (ban + multiplier) ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_score_filter()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE g text; m numeric;
BEGIN
  IF NEW.game_kind = 'admin' OR NEW.points <= 0 THEN RETURN NEW; END IF;
  BEGIN
    g := public.uhm_panel_game_of(NEW.game_kind, NEW.event_key);
    IF public.uhm_panel_is_banned(NEW.chat_id, NEW.user_id, g) THEN
      RETURN NULL; -- banned: no new points (the insert is skipped)
    END IF;
    IF NEW.game_kind IN ('dooz', 'word', 'number', 'either', 'chain', 'quiz', 'wordle') THEN
      m := public.uhm_panel_multiplier(NEW.chat_id);
      IF m > 1 THEN NEW.points := LEAST(10000000, ceil(NEW.points * m))::int; END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_fun_filter()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k text; m numeric;
BEGIN
  IF NEW.points IS NULL OR NEW.points <= 0 THEN RETURN NEW; END IF;
  BEGIN
    SELECT r.kind INTO k FROM public.uhm_fun_rounds r WHERE r.id = NEW.round_id;
    IF public.uhm_panel_is_banned(NEW.chat_id, NEW.user_id, k) THEN
      NEW.points := 0; -- keep the row (the round's flow relies on it) but give nothing
      RETURN NEW;
    END IF;
    m := public.uhm_panel_multiplier(NEW.chat_id);
    IF m > 1 THEN NEW.points := ceil(NEW.points * m)::int; END IF;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;
  RETURN NEW;
END $$;

-- BEFORE triggers fire in name order: "uhm_zz_*" runs after uhm_score_fun_winner_trigger set the points.
DROP TRIGGER IF EXISTS uhm_zz_panel_score_filter ON public.uhm_score_events;
CREATE TRIGGER uhm_zz_panel_score_filter BEFORE INSERT ON public.uhm_score_events
  FOR EACH ROW EXECUTE FUNCTION public.uhm_panel_score_filter();
DROP TRIGGER IF EXISTS uhm_zz_panel_fun_filter ON public.uhm_fun_points;
CREATE TRIGGER uhm_zz_panel_fun_filter BEFORE INSERT ON public.uhm_fun_points
  FOR EACH ROW EXECUTE FUNCTION public.uhm_panel_fun_filter();

-- ── 5. suspicious-speed alerts ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_vote_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; idx int; secs numeric;
BEGIN
  BEGIN
    SELECT f.id, f.chat_id, f.kind, f.options, f.secret_answer, f.created_at, f.prompt INTO r
    FROM public.uhm_fun_rounds f WHERE f.id = NEW.round_id;
    IF r.kind IS DISTINCT FROM 'quiz' OR jsonb_typeof(r.options) <> 'array' THEN RETURN NEW; END IF;
    SELECT o.ord - 1 INTO idx FROM jsonb_array_elements_text(r.options) WITH ORDINALITY o(v, ord)
    WHERE o.v = r.secret_answer LIMIT 1;
    secs := extract(epoch FROM NEW.created_at - r.created_at);
    IF idx IS NOT NULL AND NEW.choice = idx AND secs < 2.5 THEN
      INSERT INTO public.uhm_panel_alerts (chat_id, user_id, user_name, game, ref_id, kind, detail)
      VALUES (r.chat_id, NEW.user_id, NEW.user_name, 'quiz', r.id, 'fast_quiz',
              jsonb_build_object('secs', round(secs, 1), 'prompt', left(r.prompt, 160), 'answer', r.secret_answer));
    END IF;
  EXCEPTION WHEN others THEN NULL;
  END;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_guess_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; n int; secs numeric;
BEGIN
  BEGIN
    SELECT f.id, f.chat_id, f.kind, f.secret_answer, f.created_at INTO r FROM public.uhm_fun_rounds f WHERE f.id = NEW.round_id;
    IF r.kind IS DISTINCT FROM 'number' OR NEW.guess IS DISTINCT FROM r.secret_answer THEN RETURN NEW; END IF;
    SELECT count(*) INTO n FROM public.uhm_fun_guesses g WHERE g.round_id = NEW.round_id AND g.user_id = NEW.user_id;
    secs := extract(epoch FROM NEW.created_at - r.created_at);
    IF n <= 2 OR secs < 20 THEN
      INSERT INTO public.uhm_panel_alerts (chat_id, user_id, user_name, game, ref_id, kind, detail)
      VALUES (r.chat_id, NEW.user_id, NEW.user_name, 'number', r.id, 'fast_number',
              jsonb_build_object('secs', round(secs, 1), 'guesses', n, 'answer', r.secret_answer));
    END IF;
  EXCEPTION WHEN others THEN NULL;
  END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS uhm_zz_panel_vote_alert ON public.uhm_fun_votes;
CREATE TRIGGER uhm_zz_panel_vote_alert AFTER INSERT ON public.uhm_fun_votes
  FOR EACH ROW EXECUTE FUNCTION public.uhm_panel_vote_alert();
DROP TRIGGER IF EXISTS uhm_zz_panel_guess_alert ON public.uhm_fun_guesses;
CREATE TRIGGER uhm_zz_panel_guess_alert AFTER INSERT ON public.uhm_fun_guesses
  FOR EACH ROW EXECUTE FUNCTION public.uhm_panel_guess_alert();

-- ── 6. gate for the game services ──────────────────────────────────────────
-- p_game 'fun' + p_round resolves the kind of that fun round.
CREATE OR REPLACE FUNCTION public.uhm_panel_gate(p_chat bigint, p_user bigint, p_game text, p_round bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE g text := p_game; b record; s public.uhm_panel_settings%ROWTYPE;
BEGIN
  IF g = 'fun' THEN SELECT r.kind INTO g FROM public.uhm_fun_rounds r WHERE r.id = p_round; END IF;
  SELECT x.game, x.until INTO b FROM public.uhm_panel_bans x
  WHERE x.chat_id = p_chat AND x.user_id = p_user AND x.lifted_at IS NULL AND (x.until IS NULL OR x.until > now())
    AND (x.game = 'all' OR x.game = g)
  ORDER BY x.until DESC NULLS FIRST LIMIT 1;
  SELECT * INTO s FROM public.uhm_panel_settings WHERE chat_id = p_chat;
  RETURN jsonb_build_object(
    'game', g,
    'banned', b.game IS NOT NULL,
    'ban_game', b.game,
    'ban_until', b.until,
    'disabled', COALESCE(g = ANY (s.disabled), false),
    'off', COALESCE(to_jsonb(s.disabled), '[]'::jsonb),
    'quiet_until', CASE WHEN s.quiet_until > now() THEN s.quiet_until END
  );
END $$;

-- true the first time a key is seen (rate-limits the private ban notice etc.).
CREATE OR REPLACE FUNCTION public.uhm_panel_notice_once(p_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.uhm_panel_notices WHERE at < now() - interval '14 days';
  INSERT INTO public.uhm_panel_notices (key) VALUES (left(p_key, 200)) ON CONFLICT (key) DO NOTHING;
  RETURN found;
END $$;

-- ── 7. credits (the exact sources of uhm_window_standings, tagged by game) ─
CREATE OR REPLACE FUNCTION public.uhm_panel_credits(p_chat bigint, p_since timestamptz DEFAULT NULL, p_until timestamptz DEFAULT NULL)
RETURNS TABLE (user_id bigint, name text, at timestamptz, game text, cat text, points integer, kind text, key text, src bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH cutoff AS (SELECT v2_since FROM public.uhm_score_config WHERE id)
  SELECT a.user_id, a.name, g.updated_at, 'dooz'::text, 'dooz'::text,
         CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = a.user_id THEN 3 ELSE 0 END,
         'legacy_dooz'::text, g.status, g.id
  FROM public.uhm_dooz_games g
  CROSS JOIN cutoff c
  CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(user_id, name)
  WHERE g.chat_id = p_chat AND g.created_at < c.v2_since AND g.status IN ('won', 'draw') AND g.o_user_id IS NOT NULL
    AND (p_since IS NULL OR g.updated_at >= p_since) AND (p_until IS NULL OR g.updated_at < p_until)
  UNION ALL
  SELECT p.user_id, p.user_name, p.created_at, COALESCE(r.kind, 'quiz'), 'fun'::text, p.points, 'fun_points'::text, 'win'::text,
         p.round_id
  FROM public.uhm_fun_points p
  LEFT JOIN public.uhm_fun_rounds r ON r.id = p.round_id
  WHERE p.chat_id = p_chat AND (p_since IS NULL OR p.created_at >= p_since) AND (p_until IS NULL OR p.created_at < p_until)
  UNION ALL
  SELECT e.user_id, e.user_name, e.occurred_at, COALESCE(public.uhm_panel_game_of(e.game_kind, e.event_key), e.game_kind),
         CASE WHEN e.game_kind = 'dooz' THEN 'dooz' ELSE 'fun' END, e.points, e.game_kind, e.event_key, e.source_id
  FROM public.uhm_score_events e
  WHERE e.chat_id = p_chat AND (p_since IS NULL OR e.occurred_at >= p_since) AND (p_until IS NULL OR e.occurred_at < p_until)
$$;

-- Same totals and order as uhm_window_standings (no limit), plus the per-game breakdown.
CREATE OR REPLACE FUNCTION public.uhm_panel_board(p_chat bigint, p_since timestamptz DEFAULT NULL, p_until timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH c AS (
    SELECT * FROM public.uhm_panel_credits(p_chat, p_since, p_until) x WHERE x.user_id IS NOT NULL AND x.user_id > 0
  ),
  per_game AS (
    SELECT c.user_id, c.game, SUM(c.points)::int AS pts FROM c GROUP BY c.user_id, c.game
  ),
  totals AS (
    SELECT c.user_id,
           (array_agg(c.name ORDER BY c.at DESC))[1] AS name,
           GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.cat = 'dooz'), 0))::int AS dooz_points,
           GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.cat = 'fun'), 0))::int AS fun_points,
           GREATEST(0, COALESCE(SUM(c.points), 0))::int AS total,
           COUNT(*)::int AS events,
           MAX(c.at) AS last_at
    FROM c GROUP BY c.user_id
    HAVING GREATEST(0, COALESCE(SUM(c.points), 0)) > 0
  ),
  ranked AS (
    SELECT row_number() OVER (ORDER BY t.total DESC, t.dooz_points DESC, t.user_id ASC)::int AS rank, t.* FROM totals t
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'rank', r.rank, 'user_id', r.user_id, 'name', r.name, 'total', r.total, 'dooz', r.dooz_points, 'fun', r.fun_points,
    'events', r.events, 'last_at', r.last_at, 'streak', COALESCE(pr.win_streak, 0),
    'games', COALESCE((SELECT jsonb_object_agg(pg.game, pg.pts) FROM per_game pg WHERE pg.user_id = r.user_id AND pg.pts <> 0),
                      '{}'::jsonb),
    'banned', public.uhm_panel_is_banned(p_chat, r.user_id, '-')
  ) ORDER BY r.rank), '[]'::jsonb)
  FROM ranked r
  LEFT JOIN public.uhm_player_progress pr ON pr.chat_id = p_chat AND pr.user_id = r.user_id
$$;

-- Past weeks (Saturday 00:00 Tehran) with their top three.
CREATE OR REPLACE FUNCTION public.uhm_panel_weeks(p_chat bigint, p_limit integer DEFAULT 26)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH c AS (
    SELECT public.uhm_iran_week_start(x.at) AS w, x.* FROM public.uhm_panel_credits(p_chat) x WHERE x.user_id > 0
  ),
  wk AS (
    SELECT c.w, c.user_id, (array_agg(c.name ORDER BY c.at DESC))[1] AS nm,
           GREATEST(0, SUM(c.points))::int AS t,
           GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.cat = 'dooz'), 0))::int AS dz
    FROM c GROUP BY c.w, c.user_id
  ),
  rk AS (
    SELECT wk.*, row_number() OVER (PARTITION BY wk.w ORDER BY wk.t DESC, wk.dz DESC, wk.user_id) AS rn FROM wk WHERE wk.t > 0
  ),
  weeks AS (
    SELECT rk.w, count(*)::int AS players, SUM(rk.t)::int AS points FROM rk GROUP BY rk.w ORDER BY rk.w DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 26), 1), 104)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'start', x.w, 'players', x.players, 'points', x.points,
    'top', (SELECT jsonb_agg(jsonb_build_object('user_id', rk.user_id, 'name', rk.nm, 'total', rk.t) ORDER BY rk.rn)
            FROM rk WHERE rk.w = x.w AND rk.rn <= 3)
  ) ORDER BY x.w DESC), '[]'::jsonb)
  FROM weeks x
$$;

-- ── 8. live games ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_participants(p_kind text, p_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH p AS (
    SELECT g.user_id, g.user_name AS name, g.id::numeric AS ord FROM public.uhm_wd_guesses g
    WHERE p_kind = 'wordle' AND g.round_id = p_id
    UNION ALL
    SELECT v.user_id, v.user_name, extract(epoch FROM v.created_at) FROM public.uhm_fun_votes v
    WHERE p_kind IN ('quiz', 'either') AND v.round_id = p_id
    UNION ALL
    SELECT g.user_id, g.user_name, g.id FROM public.uhm_fun_guesses g
    WHERE p_kind IN ('number', 'word') AND g.round_id = p_id
    UNION ALL
    SELECT e.user_id, e.user_name, e.id FROM public.uhm_score_events e
    WHERE p_kind IN ('quiz', 'word', 'either', 'number') AND e.game_kind = p_kind AND e.source_id = p_id
    UNION ALL
    SELECT f.user_id, f.user_name, 0 FROM public.uhm_fun_points f
    WHERE p_kind IN ('quiz', 'word', 'either', 'number') AND f.round_id = p_id
    UNION ALL
    SELECT a.user_id, a.name, a.o FROM public.uhm_dooz_games d
    CROSS JOIN LATERAL (VALUES (d.x_user_id, d.x_name, 1), (d.o_user_id, d.o_name, 2)) a(user_id, name, o)
    WHERE p_kind = 'dooz' AND d.id = p_id
    UNION ALL
    SELECT a.user_id, a.name, a.o FROM public.uhm_duels d
    CROSS JOIN LATERAL (VALUES (d.challenger_id, d.challenger_name, 1), (d.opponent_id, d.opponent_name, 2)) a(user_id, name, o)
    WHERE p_kind = 'duel' AND d.id = p_id
    UNION ALL
    SELECT r.user_id, r.user_name, extract(epoch FROM r.joined_at) FROM public.uhm_race_players r
    WHERE p_kind = 'race' AND r.match_id = p_id
    UNION ALL
    SELECT t.user_id, t.user_name, t.id FROM public.uhm_chain_turns t WHERE p_kind = 'chain' AND t.round_id = p_id
  ),
  u AS (
    SELECT p.user_id, (array_agg(p.name ORDER BY p.ord DESC))[1] AS name, min(p.ord) AS first
    FROM p WHERE p.user_id IS NOT NULL AND p.user_id > 0 GROUP BY p.user_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.user_id, 'name', u.name) ORDER BY u.first), '[]'::jsonb) FROM u
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_live(p_chat bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE games jsonb; settings jsonb; alerts int;
BEGIN
  WITH g AS (
    SELECT r.created_at AS started, jsonb_build_object(
      'kind', 'wordle', 'id', r.id, 'chat_id', r.chat_id, 'started_at', r.created_at, 'deadline', r.deadline_at,
      'golden', r.is_golden, 'state', r.state,
      'owner', jsonb_build_object('id', r.owner_id, 'name', r.owner_name),
      'd', jsonb_build_object(
        'mode', r.mode, 'len', r.len, 'answers', to_jsonb(r.answers), 'hints', to_jsonb(r.hints),
        'guess_count', r.guess_count, 'max', r.max_guesses, 'solved', to_jsonb(r.solved_name), 'stage', r.stage,
        'setter', r.setter_name,
        'guesses', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('u', x.user_id, 'n', x.user_name, 'w', x.word, 'f', to_jsonb(x.feedback)) ORDER BY x.id)
          FROM (SELECT * FROM public.uhm_wd_guesses w WHERE w.round_id = r.id ORDER BY w.id DESC LIMIT 40) x), '[]'::jsonb)),
      'players', public.uhm_panel_participants('wordle', r.id)) AS j
    FROM public.uhm_wd_rounds r
    WHERE r.state = 'open' AND (p_chat IS NULL OR r.chat_id = p_chat)
    UNION ALL
    SELECT f.created_at, jsonb_build_object(
      'kind', f.kind, 'id', f.id, 'chat_id', f.chat_id, 'started_at', f.created_at,
      'deadline', COALESCE(f.reveal_at, f.expires_at), 'golden', f.is_golden, 'state', f.state,
      'owner', CASE WHEN f.owner_id IS NULL THEN NULL
                    ELSE jsonb_build_object('id', f.owner_id, 'name', public.uhm_panel_name(f.chat_id, f.owner_id)) END,
      'd', jsonb_build_object(
        'prompt', f.prompt, 'options', f.options, 'answer', f.secret_answer, 'guessed', f.guessed, 'mistakes', f.mistakes,
        'correct', CASE WHEN jsonb_typeof(f.options) = 'array' THEN (
          SELECT o.ord - 1 FROM jsonb_array_elements_text(f.options) WITH ORDINALITY o(v, ord) WHERE o.v = f.secret_answer LIMIT 1)
        END,
        'votes', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('u', v.user_id, 'n', v.user_name, 'c', v.choice,
                           't', round(extract(epoch FROM v.created_at - f.created_at)::numeric, 1)) ORDER BY v.created_at)
          FROM public.uhm_fun_votes v WHERE v.round_id = f.id), '[]'::jsonb),
        'guesses', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('u', x.user_id, 'n', x.user_name, 'g', x.guess, 'f', x.feedback) ORDER BY x.id)
          FROM (SELECT * FROM public.uhm_fun_guesses q WHERE q.round_id = f.id ORDER BY q.id DESC LIMIT 40) x), '[]'::jsonb),
        'letters', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('u', e.user_id, 'n', e.user_name, 'k', e.event_key, 'p', e.points) ORDER BY e.id)
          FROM public.uhm_score_events e WHERE f.kind = 'word' AND e.game_kind = 'word' AND e.source_id = f.id), '[]'::jsonb)),
      'players', public.uhm_panel_participants(f.kind, f.id))
    FROM public.uhm_fun_rounds f
    WHERE f.state = 'open' AND (f.expires_at IS NULL OR f.expires_at > now() - interval '2 minutes')
      AND (p_chat IS NULL OR f.chat_id = p_chat)
    UNION ALL
    SELECT d.created_at, jsonb_build_object(
      'kind', 'dooz', 'id', d.id, 'chat_id', d.chat_id, 'started_at', d.created_at, 'deadline', d.expires_at,
      'golden', d.is_golden, 'state', d.status,
      'owner', jsonb_build_object('id', d.x_user_id, 'name', d.x_name),
      'd', jsonb_build_object(
        'board', d.board, 'turn', d.turn, 'stake', d.stake, 'target', d.target_name,
        'x', jsonb_build_object('id', d.x_user_id, 'name', d.x_name),
        'o', CASE WHEN d.o_user_id IS NULL THEN NULL ELSE jsonb_build_object('id', d.o_user_id, 'name', d.o_name) END),
      'players', public.uhm_panel_participants('dooz', d.id))
    FROM public.uhm_dooz_games d
    WHERE d.status IN ('waiting', 'playing') AND (d.expires_at IS NULL OR d.expires_at > now() - interval '2 minutes')
      AND (p_chat IS NULL OR d.chat_id = p_chat)
    UNION ALL
    SELECT u.created_at, jsonb_build_object(
      'kind', 'duel', 'id', u.id, 'chat_id', u.chat_id, 'started_at', u.created_at, 'deadline', u.expires_at,
      'golden', false, 'state', u.status,
      'owner', jsonb_build_object('id', u.challenger_id, 'name', u.challenger_name),
      'd', jsonb_build_object(
        'room', u.room, 'stake', u.stake, 's', u.state_json,
        'c', jsonb_build_object('id', u.challenger_id, 'name', u.challenger_name),
        'o', CASE WHEN u.opponent_id IS NULL THEN NULL ELSE jsonb_build_object('id', u.opponent_id, 'name', u.opponent_name) END),
      'players', public.uhm_panel_participants('duel', u.id))
    FROM public.uhm_duels u
    WHERE u.status IN ('setup', 'waiting', 'playing') AND (u.expires_at IS NULL OR u.expires_at > now() - interval '2 minutes')
      AND (p_chat IS NULL OR u.chat_id = p_chat)
    UNION ALL
    SELECT m.created_at, jsonb_build_object(
      'kind', 'race', 'id', m.id, 'chat_id', m.chat_id, 'started_at', m.created_at,
      'deadline', CASE WHEN m.state = 'lobby' THEN m.lobby_deadline ELSE m.deadline END,
      'golden', m.is_golden, 'state', m.state,
      'owner', jsonb_build_object('id', m.owner_id, 'name', public.uhm_panel_name(m.chat_id, m.owner_id)),
      'd', jsonb_build_object(
        'stage', m.stage, 'letters', to_jsonb(m.letters),
        'ready', COALESCE((SELECT jsonb_agg(rp.user_id) FROM public.uhm_race_players rp WHERE rp.match_id = m.id AND rp.ready), '[]'),
        'stages', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('s', s.stage, 'l', s.letter, 'w', s.winner_name, 'word', s.word) ORDER BY s.stage)
          FROM public.uhm_race_stages s WHERE s.match_id = m.id), '[]'::jsonb)),
      'players', public.uhm_panel_participants('race', m.id))
    FROM public.uhm_race_matches m
    WHERE m.state IN ('lobby', 'playing') AND (p_chat IS NULL OR m.chat_id = p_chat)
    UNION ALL
    SELECT c.created_at, jsonb_build_object(
      'kind', 'chain', 'id', c.id, 'chat_id', c.chat_id, 'started_at', c.created_at, 'deadline', c.ends_at,
      'golden', false, 'state', c.state,
      'owner', jsonb_build_object('id', c.owner_id, 'name', public.uhm_panel_name(c.chat_id, c.owner_id)),
      'd', jsonb_build_object(
        'last_word', c.last_word, 'turns', c.turn_count,
        'recent', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('u', t.user_id, 'n', t.user_name, 'w', t.word) ORDER BY t.id)
          FROM (SELECT * FROM public.uhm_chain_turns ct WHERE ct.round_id = c.id ORDER BY ct.id DESC LIMIT 12) t), '[]'::jsonb)),
      'players', public.uhm_panel_participants('chain', c.id))
    FROM public.uhm_chain_rounds c
    WHERE c.state = 'open' AND (p_chat IS NULL OR c.chat_id = p_chat)
  )
  SELECT COALESCE(jsonb_agg(g.j ORDER BY g.started DESC), '[]'::jsonb) INTO games FROM g;

  SELECT COALESCE(jsonb_object_agg(s.chat_id::text, public.uhm_panel_settings_json(s)), '{}'::jsonb) INTO settings
  FROM public.uhm_panel_settings s WHERE p_chat IS NULL OR s.chat_id = p_chat;

  SELECT count(*) INTO alerts FROM public.uhm_panel_alerts a WHERE a.seen_at IS NULL AND (p_chat IS NULL OR a.chat_id = p_chat);

  RETURN jsonb_build_object('games', games, 'settings', settings, 'alerts', alerts);
END $$;

-- Chats the bot plays in (newest activity first).
CREATE OR REPLACE FUNCTION public.uhm_panel_chats()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH c AS (
    SELECT chat_id, max(created_at) AS at, count(*) AS n FROM public.uhm_fun_rounds GROUP BY chat_id
    UNION ALL SELECT chat_id, max(created_at), count(*) FROM public.uhm_wd_rounds GROUP BY chat_id
    UNION ALL SELECT chat_id, max(created_at), count(*) FROM public.uhm_dooz_games GROUP BY chat_id
    UNION ALL SELECT chat_id, max(occurred_at), 0 FROM public.uhm_score_events GROUP BY chat_id
  ),
  agg AS (SELECT chat_id, max(at) AS at, sum(n)::int AS games FROM c WHERE chat_id < 0 GROUP BY chat_id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', a.chat_id, 'games', a.games, 'last_at', a.at,
    'title', COALESCE((SELECT m.chat_title FROM public.uhm_group_activity_messages m WHERE m.chat_id = a.chat_id
                       AND m.chat_title IS NOT NULL ORDER BY m.sent_at DESC LIMIT 1), a.chat_id::text)
  ) ORDER BY a.at DESC NULLS LAST), '[]'::jsonb)
  FROM agg a
$$;

-- ── 9. points of one game (for void / recent) ──────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_game_credits(p_kind text, p_id bigint)
RETURNS TABLE (chat_id bigint, user_id bigint, user_name text, points integer, at timestamptz, ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.chat_id, e.user_id, e.user_name, e.points, e.occurred_at, 'e' || e.id
  FROM public.uhm_score_events e
  WHERE e.game_kind <> 'admin' AND (
       (p_kind = 'wordle' AND e.game_kind = 'wordle' AND e.source_id = p_id)
    OR (p_kind IN ('quiz', 'word', 'either', 'number') AND e.game_kind = p_kind AND e.source_id = p_id)
    OR (p_kind = 'dooz' AND e.game_kind = 'dooz' AND e.source_id = p_id)
    OR (p_kind = 'duel' AND e.game_kind = 'duel' AND e.source_id = p_id)
    OR (p_kind = 'race' AND e.game_kind = 'chain' AND e.event_key = 'race' AND e.source_id = -p_id)
    OR (p_kind = 'chain' AND e.game_kind = 'chain' AND e.event_key <> 'race' AND e.source_id = p_id))
  UNION ALL
  SELECT f.chat_id, f.user_id, f.user_name, f.points, f.created_at, 'f' || f.round_id
  FROM public.uhm_fun_points f
  WHERE p_kind IN ('quiz', 'word', 'either', 'number') AND f.round_id = p_id AND f.points <> 0
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_voided(p_kind text, p_id bigint)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id FROM public.uhm_panel_audit a
  WHERE a.action = 'void' AND a.game = p_kind AND a.ref_id = p_id AND a.undone_at IS NULL
  ORDER BY a.id DESC LIMIT 1
$$;

-- Finished games of the last days with the points they gave.
CREATE OR REPLACE FUNCTION public.uhm_panel_recent(p_chat bigint, p_limit integer DEFAULT 40)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH g AS (
    SELECT 'wordle'::text AS kind, r.id, r.chat_id, COALESCE(r.finished_at, r.created_at) AS at, r.state,
           array_to_string(r.answers, ' · ') AS label
    FROM public.uhm_wd_rounds r WHERE r.chat_id = p_chat AND r.state IN ('won', 'lost', 'expired')
      AND COALESCE(r.finished_at, r.created_at) > now() - interval '7 days'
    UNION ALL
    SELECT f.kind, f.id, f.chat_id, COALESCE(f.reveal_at, f.expires_at, f.created_at), f.state,
           left(COALESCE(f.secret_answer, f.prompt), 80)
    FROM public.uhm_fun_rounds f WHERE f.chat_id = p_chat AND f.state IN ('done', 'expired')
      AND f.created_at > now() - interval '7 days'
    UNION ALL
    SELECT 'dooz', d.id, d.chat_id, d.updated_at, d.status, concat_ws(' ⚔️ ', d.x_name, d.o_name)
    FROM public.uhm_dooz_games d WHERE d.chat_id = p_chat AND d.status IN ('won', 'draw')
      AND d.updated_at > now() - interval '7 days'
    UNION ALL
    SELECT 'duel', u.id, u.chat_id, u.updated_at, u.status, concat_ws(' ⚔️ ', u.challenger_name, u.opponent_name)
    FROM public.uhm_duels u WHERE u.chat_id = p_chat AND u.status IN ('won', 'draw', 'forfeit')
      AND u.updated_at > now() - interval '7 days'
    UNION ALL
    SELECT 'race', m.id, m.chat_id, COALESCE(m.finished_at, m.created_at), m.state, array_to_string(m.letters, ' ')
    FROM public.uhm_race_matches m WHERE m.chat_id = p_chat AND m.state = 'done'
      AND COALESCE(m.finished_at, m.created_at) > now() - interval '7 days'
    UNION ALL
    SELECT 'chain', c.id, c.chat_id, COALESCE(c.finished_at, c.created_at), c.state, c.last_word
    FROM public.uhm_chain_rounds c WHERE c.chat_id = p_chat AND c.state = 'done'
      AND COALESCE(c.finished_at, c.created_at) > now() - interval '7 days'
  ),
  s AS (
    SELECT g.*,
           (SELECT COALESCE(SUM(x.points), 0)::int FROM public.uhm_panel_game_credits(g.kind, g.id) x) AS points,
           (SELECT jsonb_agg(jsonb_build_object('id', y.user_id, 'name', y.nm, 'points', y.pts) ORDER BY y.pts DESC)
              FROM (SELECT x.user_id, (array_agg(x.user_name))[1] AS nm, SUM(x.points)::int AS pts
                    FROM public.uhm_panel_game_credits(g.kind, g.id) x GROUP BY x.user_id) y) AS winners,
           public.uhm_panel_voided(g.kind, g.id) AS void_audit
    FROM g ORDER BY g.at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 200)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'kind', s.kind, 'id', s.id, 'chat_id', s.chat_id, 'at', s.at, 'state', s.state, 'label', s.label,
    'points', s.points, 'winners', COALESCE(s.winners, '[]'::jsonb), 'voided', s.void_audit IS NOT NULL,
    'void_audit', s.void_audit
  ) ORDER BY s.at DESC), '[]'::jsonb)
  FROM s
$$;

-- ── 10. audit + actions ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_log(
  p_chat bigint, p_admin bigint, p_admin_name text, p_action text, p_target bigint DEFAULT NULL,
  p_target_name text DEFAULT NULL, p_game text DEFAULT NULL, p_ref bigint DEFAULT NULL, p_reason text DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb, p_points integer DEFAULT NULL, p_undoable boolean DEFAULT false
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a bigint;
BEGIN
  INSERT INTO public.uhm_panel_audit (chat_id, admin_id, admin_name, action, target_user, target_name, game, ref_id, points,
                                      reason, payload, undoable)
  VALUES (p_chat, p_admin, left(p_admin_name, 120), p_action, p_target, left(p_target_name, 120), p_game, p_ref, p_points,
          left(NULLIF(btrim(p_reason), ''), 500), COALESCE(p_payload, '{}'::jsonb), COALESCE(p_undoable, false))
  RETURNING id INTO a;
  RETURN a;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_points(
  p_chat bigint, p_user bigint, p_name text, p_points integer, p_reason text, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a bigint; nm text;
BEGIN
  IF p_chat IS NULL OR p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN RETURN jsonb_build_object('error', 'bad_target'); END IF;
  IF p_points IS NULL OR p_points = 0 OR abs(p_points) > 100000 THEN RETURN jsonb_build_object('error', 'bad_points'); END IF;
  nm := COALESCE(NULLIF(left(btrim(p_name), 120), ''), public.uhm_panel_name(p_chat, p_user));
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'points', p_user, nm, NULL, NULL, p_reason, '{}'::jsonb, p_points, true);
  INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
  VALUES (p_chat, p_user, nm, 'admin', a, 'adj', p_points);
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'name', nm);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_bulk_points(
  p_kind text, p_id bigint, p_points integer, p_reason text, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a bigint; chat bigint; people jsonb; n int;
BEGIN
  IF p_points IS NULL OR p_points = 0 OR abs(p_points) > 10000 THEN RETURN jsonb_build_object('error', 'bad_points'); END IF;
  chat := CASE p_kind
    WHEN 'wordle' THEN (SELECT chat_id FROM public.uhm_wd_rounds WHERE id = p_id)
    WHEN 'dooz' THEN (SELECT chat_id FROM public.uhm_dooz_games WHERE id = p_id)
    WHEN 'duel' THEN (SELECT chat_id FROM public.uhm_duels WHERE id = p_id)
    WHEN 'race' THEN (SELECT chat_id FROM public.uhm_race_matches WHERE id = p_id)
    WHEN 'chain' THEN (SELECT chat_id FROM public.uhm_chain_rounds WHERE id = p_id)
    ELSE (SELECT chat_id FROM public.uhm_fun_rounds WHERE id = p_id AND kind = p_kind)
  END;
  IF chat IS NULL THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  people := public.uhm_panel_participants(p_kind, p_id);
  n := jsonb_array_length(people);
  IF n = 0 THEN RETURN jsonb_build_object('error', 'no_players'); END IF;
  a := public.uhm_panel_log(chat, p_admin, p_admin_name, 'bulk_points', NULL, NULL, p_kind, p_id, p_reason,
                            jsonb_build_object('users', people), p_points, true);
  INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
  SELECT chat, (x->>'id')::bigint, COALESCE(x->>'name', 'بازیکن'), 'admin', a, 'bulk', p_points
  FROM jsonb_array_elements(people) x
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'count', n, 'chat_id', chat);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_void(
  p_kind text, p_id bigint, p_reason text, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a bigint; chat bigint; total int; people jsonb; still_open boolean;
BEGIN
  IF p_kind NOT IN ('wordle', 'quiz', 'word', 'either', 'number', 'dooz', 'duel', 'race', 'chain') THEN
    RETURN jsonb_build_object('error', 'bad_kind');
  END IF;
  IF public.uhm_panel_voided(p_kind, p_id) IS NOT NULL THEN RETURN jsonb_build_object('error', 'already_void'); END IF;
  still_open := CASE p_kind
    WHEN 'wordle' THEN EXISTS (SELECT 1 FROM public.uhm_wd_rounds WHERE id = p_id AND state = 'open')
    WHEN 'dooz' THEN EXISTS (SELECT 1 FROM public.uhm_dooz_games WHERE id = p_id AND status IN ('waiting', 'playing'))
    WHEN 'duel' THEN EXISTS (SELECT 1 FROM public.uhm_duels WHERE id = p_id AND status IN ('setup', 'waiting', 'playing'))
    WHEN 'race' THEN EXISTS (SELECT 1 FROM public.uhm_race_matches WHERE id = p_id AND state IN ('lobby', 'playing'))
    WHEN 'chain' THEN EXISTS (SELECT 1 FROM public.uhm_chain_rounds WHERE id = p_id AND state = 'open')
    ELSE EXISTS (SELECT 1 FROM public.uhm_fun_rounds WHERE id = p_id AND state = 'open')
  END;
  IF still_open THEN RETURN jsonb_build_object('error', 'still_open'); END IF;

  SELECT min(x.chat_id), COALESCE(SUM(x.points), 0)::int INTO chat, total FROM public.uhm_panel_game_credits(p_kind, p_id) x;
  IF chat IS NULL THEN RETURN jsonb_build_object('error', 'no_points'); END IF;
  SELECT jsonb_agg(jsonb_build_object('id', y.user_id, 'name', y.nm, 'points', y.pts) ORDER BY y.pts DESC) INTO people
  FROM (SELECT x.user_id, (array_agg(x.user_name))[1] AS nm, SUM(x.points)::int AS pts
        FROM public.uhm_panel_game_credits(p_kind, p_id) x GROUP BY x.user_id) y;

  a := public.uhm_panel_log(chat, p_admin, p_admin_name, 'void', NULL, NULL, p_kind, p_id, p_reason,
                            jsonb_build_object('users', people, 'total', total), -total, true);
  -- One compensating event per original credit, dated like the original (so the right week changes).
  INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points, occurred_at)
  SELECT x.chat_id, x.user_id, x.user_name, 'admin', a, 'void:' || x.ref, -x.points, x.at
  FROM public.uhm_panel_game_credits(p_kind, p_id) x
  WHERE x.points <> 0
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'total', total, 'users', people, 'chat_id', chat);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_ban(
  p_chat bigint, p_user bigint, p_name text, p_game text, p_minutes integer, p_reason text, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b bigint; a bigint; nm text; u timestamptz;
BEGIN
  IF p_chat IS NULL OR p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN RETURN jsonb_build_object('error', 'bad_target'); END IF;
  IF p_game NOT IN ('all', 'wordle', 'quiz', 'number', 'word', 'either', 'dooz', 'duel', 'race', 'chain') THEN
    RETURN jsonb_build_object('error', 'bad_game');
  END IF;
  IF p_minutes IS NOT NULL AND (p_minutes < 0 OR p_minutes > 525600) THEN RETURN jsonb_build_object('error', 'bad_time'); END IF;
  nm := COALESCE(NULLIF(left(btrim(p_name), 120), ''), public.uhm_panel_name(p_chat, p_user));
  u := CASE WHEN COALESCE(p_minutes, 0) = 0 THEN NULL ELSE now() + make_interval(mins => p_minutes) END;
  -- A new ban replaces an older one for the same game.
  UPDATE public.uhm_panel_bans SET lifted_at = now(), lifted_by = p_admin
  WHERE chat_id = p_chat AND user_id = p_user AND game = p_game AND lifted_at IS NULL;
  INSERT INTO public.uhm_panel_bans (chat_id, user_id, user_name, game, reason, until, created_by, created_by_name)
  VALUES (p_chat, p_user, nm, p_game, left(NULLIF(btrim(p_reason), ''), 500), u, p_admin, left(p_admin_name, 120))
  RETURNING id INTO b;
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'ban', p_user, nm, p_game, b, p_reason,
                            jsonb_build_object('until', u, 'minutes', p_minutes), NULL, true);
  RETURN jsonb_build_object('ok', true, 'ban_id', b, 'audit_id', a, 'until', u, 'name', nm);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_unban(p_ban bigint, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b public.uhm_panel_bans%ROWTYPE; a bigint;
BEGIN
  UPDATE public.uhm_panel_bans SET lifted_at = now(), lifted_by = p_admin
  WHERE id = p_ban AND lifted_at IS NULL RETURNING * INTO b;
  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  a := public.uhm_panel_log(b.chat_id, p_admin, p_admin_name, 'unban', b.user_id, b.user_name, b.game, b.id, NULL,
                            '{}'::jsonb, NULL, true);
  RETURN jsonb_build_object('ok', true, 'audit_id', a);
END $$;

-- Lift a Wordle anti-cheat ban (the anti-cheat lives in its own uhm_wd_ac_* functions).
CREATE OR REPLACE FUNCTION public.uhm_panel_ac_lift(p_chat bigint, p_user bigint, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  IF to_regprocedure('public.uhm_wd_ac_lift(bigint,bigint,bigint)') IS NULL THEN
    RETURN jsonb_build_object('error', 'unavailable');
  END IF;
  EXECUTE 'SELECT to_jsonb(public.uhm_wd_ac_lift($1, $2, $3))' INTO r USING p_chat, p_user, p_admin;
  PERFORM public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'ac_lift', p_user, public.uhm_panel_name(p_chat, p_user),
                               'wordle', NULL, NULL, COALESCE(r, '{}'::jsonb));
  RETURN jsonb_build_object('ok', true, 'result', r);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_bans_list(p_chat bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE act jsonb; hist jsonb; ac jsonb := '[]'::jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC), '[]'::jsonb) INTO act
  FROM public.uhm_panel_bans b
  WHERE b.chat_id = p_chat AND b.lifted_at IS NULL AND (b.until IS NULL OR b.until > now());
  SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC), '[]'::jsonb) INTO hist
  FROM (SELECT * FROM public.uhm_panel_bans x
        WHERE x.chat_id = p_chat AND (x.lifted_at IS NOT NULL OR x.until <= now())
        ORDER BY x.created_at DESC LIMIT 30) b;
  IF to_regclass('public.uhm_wd_ac_users') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', u.user_name, 'banned_at', u.banned_at,
                                                   'strikes', u.strikes) ORDER BY u.banned_at DESC NULLS LAST), '[]'::jsonb)
      FROM public.uhm_wd_ac_users u WHERE u.chat_id = $1 AND u.banned
    $q$ INTO ac USING p_chat;
  END IF;
  RETURN jsonb_build_object('active', act, 'history', hist, 'wordle_ac', ac);
END $$;

-- ── 11. settings ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_settings_get(p_chat bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT public.uhm_panel_settings_json(s) FROM public.uhm_panel_settings s WHERE s.chat_id = p_chat),
                  jsonb_build_object('disabled', '[]'::jsonb, 'quiet_until', NULL, 'multiplier', 1, 'multiplier_until', NULL))
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_set_game(p_chat bigint, p_game text, p_on boolean, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.uhm_panel_settings%ROWTYPE; nxt text[]; a bigint;
BEGIN
  IF p_game NOT IN ('wordle', 'quiz', 'number', 'word', 'either', 'dooz', 'duel', 'race', 'chain') THEN
    RETURN jsonb_build_object('error', 'bad_game');
  END IF;
  s := public.uhm_panel_ensure_settings(p_chat);
  nxt := array_remove(s.disabled, p_game);
  IF NOT p_on THEN nxt := nxt || p_game; END IF;
  UPDATE public.uhm_panel_settings SET disabled = nxt, updated_at = now(), updated_by = p_admin WHERE chat_id = p_chat;
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'set_game', NULL, NULL, p_game, NULL, NULL,
                            jsonb_build_object('on', p_on, 'prev', to_jsonb(s.disabled)), NULL, true);
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'settings', public.uhm_panel_settings_get(p_chat));
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_set_quiet(p_chat bigint, p_minutes integer, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.uhm_panel_settings%ROWTYPE; u timestamptz; a bigint;
BEGIN
  IF p_minutes IS NULL OR p_minutes < 0 OR p_minutes > 10080 THEN RETURN jsonb_build_object('error', 'bad_time'); END IF;
  s := public.uhm_panel_ensure_settings(p_chat);
  u := CASE WHEN p_minutes = 0 THEN NULL ELSE now() + make_interval(mins => p_minutes) END;
  UPDATE public.uhm_panel_settings SET quiet_until = u, updated_at = now(), updated_by = p_admin WHERE chat_id = p_chat;
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'quiet', NULL, NULL, NULL, NULL, NULL,
                            jsonb_build_object('until', u, 'minutes', p_minutes,
                                               'prev', CASE WHEN s.quiet_until > now() THEN s.quiet_until END), NULL, true);
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'settings', public.uhm_panel_settings_get(p_chat));
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_set_multiplier(
  p_chat bigint, p_factor numeric, p_hours numeric, p_admin bigint, p_admin_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.uhm_panel_settings%ROWTYPE; u timestamptz; a bigint; f numeric := round(COALESCE(p_factor, 1), 2);
BEGIN
  IF f < 1 OR f > 5 THEN RETURN jsonb_build_object('error', 'bad_factor'); END IF;
  IF f > 1 AND (p_hours IS NULL OR p_hours <= 0 OR p_hours > 168) THEN RETURN jsonb_build_object('error', 'bad_time'); END IF;
  s := public.uhm_panel_ensure_settings(p_chat);
  u := CASE WHEN f > 1 THEN now() + make_interval(secs => (p_hours * 3600)::double precision) END;
  UPDATE public.uhm_panel_settings SET multiplier = f, multiplier_until = u, updated_at = now(), updated_by = p_admin
  WHERE chat_id = p_chat;
  a := public.uhm_panel_log(p_chat, p_admin, p_admin_name, 'multiplier', NULL, NULL, NULL, NULL, NULL,
                            jsonb_build_object('factor', f, 'until', u, 'prev_factor', s.multiplier,
                                               'prev_until', s.multiplier_until), NULL, true);
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'settings', public.uhm_panel_settings_get(p_chat));
END $$;

-- ── 12. close a running game ────────────────────────────────────────────────
-- Marks it cancelled (no points). Returns the board message(s) for uhm-panel to edit.
CREATE OR REPLACE FUNCTION public.uhm_panel_close(p_kind text, p_id bigint, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE chat bigint; msgs bigint[] := '{}'; w public.uhm_wd_rounds%ROWTYPE; m1 bigint; m2 bigint; a bigint; players jsonb;
BEGIN
  players := public.uhm_panel_participants(p_kind, p_id);
  IF p_kind = 'wordle' THEN
    SELECT * INTO w FROM public.uhm_wd_rounds WHERE id = p_id FOR UPDATE;
    IF NOT found OR w.state <> 'open' THEN RETURN jsonb_build_object('error', 'not_open'); END IF;
    PERFORM public.uhm_wd_finalize(w.id, 'cancelled', NULL, NULL, NULL);
    IF w.series_id IS NOT NULL THEN
      UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = w.series_id AND state = 'open';
    END IF;
    chat := w.chat_id; m1 := w.board_message_id;
  ELSIF p_kind IN ('quiz', 'word', 'either', 'number') THEN
    UPDATE public.uhm_fun_rounds SET state = 'cancelled', reveal_at = NULL
    WHERE id = p_id AND kind = p_kind AND state = 'open' RETURNING chat_id, message_id INTO chat, m1;
  ELSIF p_kind = 'dooz' THEN
    UPDATE public.uhm_dooz_games SET status = 'cancelled', updated_at = now()
    WHERE id = p_id AND status IN ('waiting', 'playing') RETURNING chat_id, message_id INTO chat, m1;
  ELSIF p_kind = 'duel' THEN
    UPDATE public.uhm_duels SET status = 'cancelled', updated_at = now()
    WHERE id = p_id AND status IN ('setup', 'waiting', 'playing') RETURNING chat_id, message_id INTO chat, m1;
  ELSIF p_kind = 'race' THEN
    UPDATE public.uhm_race_matches
    SET state = 'cancelled', finished_at = now(), result_published_at = now(), deadline = NULL, auto_start_at = NULL,
        revision = revision + 1
    WHERE id = p_id AND state IN ('lobby', 'playing') RETURNING chat_id, board_id, stage_prompt_id INTO chat, m1, m2;
  ELSIF p_kind = 'chain' THEN
    UPDATE public.uhm_chain_rounds SET state = 'cancelled', finished_at = now()
    WHERE id = p_id AND state = 'open' RETURNING chat_id, board_id INTO chat, m1;
  ELSE
    RETURN jsonb_build_object('error', 'bad_kind');
  END IF;
  IF chat IS NULL THEN RETURN jsonb_build_object('error', 'not_open'); END IF;
  IF m1 IS NOT NULL THEN msgs := msgs || m1; END IF;
  IF m2 IS NOT NULL AND m2 IS DISTINCT FROM m1 THEN msgs := msgs || m2; END IF;
  a := public.uhm_panel_log(chat, p_admin, p_admin_name, 'close', NULL, NULL, p_kind, p_id, NULL,
                            jsonb_build_object('players', players));
  RETURN jsonb_build_object('ok', true, 'audit_id', a, 'chat_id', chat, 'messages', to_jsonb(msgs), 'players', players);
END $$;

-- ── 13. undo ────────────────────────────────────────────────────────────────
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
  ELSE
    RETURN jsonb_build_object('error', 'cannot_undo');
  END IF;

  UPDATE public.uhm_panel_audit SET undone_at = now(), undone_by = p_admin WHERE id = a.id;
  PERFORM public.uhm_panel_log(a.chat_id, p_admin, p_admin_name, 'undo', a.target_user, a.target_name, a.game, a.id, NULL,
                               jsonb_build_object('action', a.action));
  RETURN jsonb_build_object('ok', true, 'action', a.action, 'chat_id', a.chat_id);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_audit_list(p_chat bigint, p_before bigint DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', a.id, 'at', a.created_at, 'admin_id', a.admin_id, 'admin', a.admin_name, 'action', a.action,
    'target', a.target_user, 'target_name', a.target_name, 'game', a.game, 'ref', a.ref_id, 'points', a.points,
    'reason', a.reason, 'payload', a.payload, 'can_undo', a.undoable AND a.undone_at IS NULL, 'undone_at', a.undone_at
  ) ORDER BY a.id DESC), '[]'::jsonb)
  FROM (SELECT * FROM public.uhm_panel_audit x
        WHERE (p_chat IS NULL OR x.chat_id = p_chat) AND (p_before IS NULL OR x.id < p_before)
        ORDER BY x.id DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)) a
$$;

-- ── 14. notes + alerts ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_note_add(p_chat bigint, p_user bigint, p_body text, p_admin bigint, p_admin_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint; b text := left(btrim(COALESCE(p_body, '')), 2000);
BEGIN
  IF b = '' THEN RETURN jsonb_build_object('error', 'empty'); END IF;
  INSERT INTO public.uhm_panel_notes (chat_id, user_id, admin_id, admin_name, body)
  VALUES (p_chat, p_user, p_admin, left(p_admin_name, 120), b) RETURNING id INTO n;
  RETURN jsonb_build_object('ok', true, 'id', n);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_note_delete(p_id bigint, p_admin bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.uhm_panel_notes SET deleted_at = now() WHERE id = p_id AND deleted_at IS NULL;
  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_alerts_list(p_chat bigint, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.id DESC), '[]'::jsonb)
  FROM (SELECT * FROM public.uhm_panel_alerts x WHERE p_chat IS NULL OR x.chat_id = p_chat
        ORDER BY x.id DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)) a
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_alerts_seen(p_chat bigint)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  UPDATE public.uhm_panel_alerts SET seen_at = now() WHERE seen_at IS NULL AND (p_chat IS NULL OR chat_id = p_chat);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Claims unsent alerts for the cron tick (private message to every admin).
CREATE OR REPLACE FUNCTION public.uhm_panel_alerts_take(p_limit integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  WITH t AS (
    SELECT id FROM public.uhm_panel_alerts WHERE sent_at IS NULL ORDER BY id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50) FOR UPDATE SKIP LOCKED
  ), u AS (
    UPDATE public.uhm_panel_alerts a SET sent_at = now() FROM t WHERE a.id = t.id RETURNING a.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(u) ORDER BY u.id), '[]'::jsonb) INTO r FROM u;
  RETURN r;
END $$;

-- Cheap check for the cron job: unsent alerts, or the first 15 minutes of a new week (winners draft).
-- Admins are never suspects: uhm-panel drops their alerts (it knows TELEGRAM_ADMIN_IDS, the database does not).
CREATE OR REPLACE FUNCTION public.uhm_panel_alerts_ignore(p_users bigint[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  DELETE FROM public.uhm_panel_alerts WHERE user_id = ANY (COALESCE(p_users, '{}'::bigint[]));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_has_work()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.uhm_panel_alerts WHERE sent_at IS NULL)
      OR (now() < public.uhm_iran_week_start(now()) + interval '15 minutes'
          AND NOT EXISTS (SELECT 1 FROM public.uhm_panel_notices
                          WHERE key = 'winners:' || to_char(public.uhm_iran_week_start(now()) AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')))
$$;

-- ── 15. people, profile, stats ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.uhm_panel_people(p_chat bigint, p_q text DEFAULT NULL, p_limit integer DEFAULT 300)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH w AS (SELECT public.uhm_iran_week_start(now()) AS s),
  c AS (SELECT * FROM public.uhm_panel_credits(p_chat) x WHERE x.user_id > 0),
  agg AS (
    SELECT c.user_id, (array_agg(c.name ORDER BY c.at DESC))[1] AS nm, GREATEST(0, SUM(c.points))::int AS total,
           GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.at >= (SELECT s FROM w)), 0))::int AS week,
           MAX(c.at) AS last_play, COUNT(*)::int AS n
    FROM c GROUP BY c.user_id
  ),
  mem AS (SELECT m.user_id, m.display_name, m.username_lower, m.updated_at FROM public.uhm_chat_members m WHERE m.chat_id = p_chat),
  act AS (
    SELECT a.user_id, max(a.sent_at) AS last_msg, count(*)::int AS msgs,
           (array_agg(a.user_name ORDER BY a.sent_at DESC))[1] AS an, (array_agg(a.username ORDER BY a.sent_at DESC))[1] AS un
    FROM public.uhm_group_activity_messages a WHERE a.chat_id = p_chat AND a.user_id > 0 GROUP BY a.user_id
  ),
  ids AS (SELECT user_id FROM agg UNION SELECT user_id FROM mem UNION SELECT user_id FROM act),
  rows AS (
    SELECT i.user_id,
           COALESCE(NULLIF(btrim(m.display_name), ''), g.nm, t.an, 'بازیکن') AS name,
           COALESCE(m.username_lower, t.un) AS username,
           COALESCE(g.total, 0) AS total, COALESCE(g.week, 0) AS week, COALESCE(g.n, 0) AS events,
           COALESCE(t.msgs, 0) AS msgs, GREATEST(g.last_play, t.last_msg) AS last_seen,
           public.uhm_panel_is_banned(p_chat, i.user_id, '-') AS banned,
           (SELECT count(*)::int FROM public.uhm_panel_notes n WHERE n.chat_id = p_chat AND n.user_id = i.user_id
              AND n.deleted_at IS NULL) AS notes
    FROM ids i LEFT JOIN agg g ON g.user_id = i.user_id LEFT JOIN mem m ON m.user_id = i.user_id
    LEFT JOIN act t ON t.user_id = i.user_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.total DESC, r.last_seen DESC NULLS LAST), '[]'::jsonb)
  FROM (
    SELECT * FROM rows
    WHERE NULLIF(btrim(p_q), '') IS NULL
       OR rows.name ILIKE '%' || btrim(p_q) || '%'
       OR rows.username ILIKE '%' || ltrim(btrim(p_q), '@') || '%'
       OR rows.user_id::text = btrim(p_q)
    ORDER BY rows.total DESC, rows.last_seen DESC NULLS LAST
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 300), 1), 1000)
  ) r
$$;

CREATE OR REPLACE FUNCTION public.uhm_panel_profile(p_chat bigint, p_user bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w timestamptz := public.uhm_iran_week_start(now());
  stats jsonb := '[]'::jsonb;
  pts jsonb;
  n1 int; n2 int; n3 int; n4 numeric;
  rival jsonb; hours jsonb; history jsonb; weeks jsonb; notes jsonb; bans jsonb; actions jsonb; ac jsonb;
  rank_week int; rank_all int; tot_week int; tot_all int; board jsonb;
  uname text; first_seen timestamptz; last_seen timestamptz; msgs int; msgs7 int;
BEGIN
  SELECT COALESCE(jsonb_object_agg(x.game, x.p), '{}'::jsonb) INTO pts
  FROM (SELECT c.game, SUM(c.points)::int AS p FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id = p_user GROUP BY c.game) x;

  -- wordle: rounds played, rounds solved, guesses
  SELECT count(DISTINCT g.round_id), count(DISTINCT g.round_id) FILTER (WHERE p_user = ANY (r.solved_by)), count(*)
  INTO n1, n2, n3 FROM public.uhm_wd_guesses g JOIN public.uhm_wd_rounds r ON r.id = g.round_id
  WHERE r.chat_id = p_chat AND g.user_id = p_user;
  stats := stats || jsonb_build_object('game', 'wordle', 'plays', n1, 'wins', n2, 'extra', jsonb_build_object('guesses', n3));

  -- quiz: answers, correct answers, average seconds of a correct answer
  SELECT count(*), count(*) FILTER (WHERE q.ok), avg(q.secs) FILTER (WHERE q.ok)
  INTO n1, n2, n4
  FROM (SELECT v.choice = (SELECT o.ord - 1 FROM jsonb_array_elements_text(r.options) WITH ORDINALITY o(v, ord)
                           WHERE o.v = r.secret_answer LIMIT 1) AS ok,
               extract(epoch FROM v.created_at - r.created_at) AS secs
        FROM public.uhm_fun_votes v JOIN public.uhm_fun_rounds r ON r.id = v.round_id
        WHERE r.chat_id = p_chat AND r.kind = 'quiz' AND v.user_id = p_user AND jsonb_typeof(r.options) = 'array') q;
  stats := stats || jsonb_build_object('game', 'quiz', 'plays', n1, 'wins', n2,
                                       'extra', jsonb_build_object('avg_secs', round(COALESCE(n4, 0), 1)));

  -- number: rounds guessed in, rounds won, guesses
  SELECT count(DISTINCT g.round_id), count(*) INTO n1, n3
  FROM public.uhm_fun_guesses g JOIN public.uhm_fun_rounds r ON r.id = g.round_id
  WHERE r.chat_id = p_chat AND r.kind = 'number' AND g.user_id = p_user;
  SELECT count(*) INTO n2 FROM public.uhm_fun_rounds r WHERE r.chat_id = p_chat AND r.kind = 'number' AND r.winner_id = p_user;
  stats := stats || jsonb_build_object('game', 'number', 'plays', GREATEST(n1, n2), 'wins', n2,
                                       'extra', jsonb_build_object('guesses', n3));

  -- word: rounds with a letter, rounds won, letters found
  SELECT count(DISTINCT e.source_id), count(*) FILTER (WHERE e.event_key LIKE 'letter:%') INTO n1, n3
  FROM public.uhm_score_events e WHERE e.chat_id = p_chat AND e.user_id = p_user AND e.game_kind = 'word';
  SELECT count(*) INTO n2 FROM public.uhm_fun_rounds r WHERE r.chat_id = p_chat AND r.kind = 'word' AND r.winner_id = p_user;
  stats := stats || jsonb_build_object('game', 'word', 'plays', GREATEST(n1, n2), 'wins', n2,
                                       'extra', jsonb_build_object('letters', n3));

  -- either: votes, votes with the majority
  SELECT count(*) INTO n1 FROM public.uhm_fun_votes v JOIN public.uhm_fun_rounds r ON r.id = v.round_id
  WHERE r.chat_id = p_chat AND r.kind = 'either' AND v.user_id = p_user;
  SELECT count(*) INTO n2 FROM public.uhm_score_events e
  WHERE e.chat_id = p_chat AND e.user_id = p_user AND e.game_kind = 'either' AND e.event_key = 'majority';
  stats := stats || jsonb_build_object('game', 'either', 'plays', n1, 'wins', n2, 'extra', '{}'::jsonb);

  -- dooz: games, wins, draws (+ ELO)
  SELECT count(*), count(*) FILTER (WHERE d.winner_id = p_user), count(*) FILTER (WHERE d.status = 'draw')
  INTO n1, n2, n3 FROM public.uhm_dooz_games d
  WHERE d.chat_id = p_chat AND p_user IN (d.x_user_id, d.o_user_id) AND d.o_user_id IS NOT NULL AND d.status IN ('won', 'draw');
  stats := stats || jsonb_build_object('game', 'dooz', 'plays', n1, 'wins', n2, 'draws', n3,
    'extra', jsonb_build_object('elo', (SELECT x.rating FROM public.uhm_dooz_ratings x WHERE x.chat_id = p_chat AND x.user_id = p_user)));

  -- duel: duels, wins, draws, net stake points
  SELECT count(*), count(*) FILTER (WHERE u.winner_id = p_user), count(*) FILTER (WHERE u.status = 'draw')
  INTO n1, n2, n3 FROM public.uhm_duels u
  WHERE u.chat_id = p_chat AND p_user IN (u.challenger_id, u.opponent_id) AND u.status IN ('won', 'draw', 'forfeit');
  stats := stats || jsonb_build_object('game', 'duel', 'plays', n1, 'wins', n2, 'draws', n3,
    'extra', jsonb_build_object('net', (SELECT COALESCE(SUM(e.points), 0) FROM public.uhm_score_events e
                                        WHERE e.chat_id = p_chat AND e.user_id = p_user AND e.game_kind = 'duel')));

  -- race: matches, match wins, stage wins
  SELECT count(*), count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(m.result->'scores', '[]')) s
           WHERE (s->>'user_id')::bigint = p_user AND (s->>'winner')::boolean))
  INTO n1, n2
  FROM public.uhm_race_players p JOIN public.uhm_race_matches m ON m.id = p.match_id
  WHERE m.chat_id = p_chat AND p.user_id = p_user AND m.state = 'done';
  SELECT count(*) INTO n3 FROM public.uhm_race_stages s JOIN public.uhm_race_matches m ON m.id = s.match_id
  WHERE m.chat_id = p_chat AND s.winner_id = p_user;
  stats := stats || jsonb_build_object('game', 'race', 'plays', n1, 'wins', n2, 'extra', jsonb_build_object('stages', n3));

  -- chain: rounds, rounds won, words
  SELECT count(DISTINCT t.round_id), count(*) INTO n1, n3 FROM public.uhm_chain_turns t
  WHERE t.chat_id = p_chat AND t.user_id = p_user;
  SELECT count(*) INTO n2 FROM public.uhm_chain_rounds c
  WHERE c.chat_id = p_chat AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.result->'scores', '[]')) s
                                       WHERE (s->>'user_id')::bigint = p_user AND (s->>'winner')::boolean);
  stats := stats || jsonb_build_object('game', 'chain', 'plays', n1, 'wins', n2, 'extra', jsonb_build_object('words', n3));

  -- skill 0..100 = smoothed success rate (draw = half a win); points per game
  SELECT jsonb_agg(s || jsonb_build_object(
           'points', COALESCE((pts->>(s->>'game'))::int, 0),
           'skill', CASE WHEN (s->>'plays')::int > 0 THEN
             round(100.0 * ((s->>'wins')::numeric + 0.5 * COALESCE((s->>'draws')::numeric, 0) + 1) / ((s->>'plays')::numeric + 2))
           END) ORDER BY (s->>'plays')::int DESC)
  INTO stats FROM jsonb_array_elements(stats) s;

  -- head-to-head rivals (dooz + duels)
  WITH h AS (
    SELECT CASE WHEN d.x_user_id = p_user THEN d.o_user_id ELSE d.x_user_id END AS opp,
           CASE WHEN d.x_user_id = p_user THEN d.o_name ELSE d.x_name END AS nm,
           (d.winner_id = p_user)::int AS w, (d.winner_id IS NOT NULL AND d.winner_id <> p_user)::int AS l, d.updated_at AS at
    FROM public.uhm_dooz_games d
    WHERE d.chat_id = p_chat AND p_user IN (d.x_user_id, d.o_user_id) AND d.o_user_id IS NOT NULL AND d.status IN ('won', 'draw')
    UNION ALL
    SELECT CASE WHEN u.challenger_id = p_user THEN u.opponent_id ELSE u.challenger_id END,
           CASE WHEN u.challenger_id = p_user THEN u.opponent_name ELSE u.challenger_name END,
           (u.winner_id = p_user)::int, (u.winner_id IS NOT NULL AND u.winner_id <> p_user)::int, u.updated_at
    FROM public.uhm_duels u
    WHERE u.chat_id = p_chat AND p_user IN (u.challenger_id, u.opponent_id) AND u.opponent_id IS NOT NULL
      AND u.status IN ('won', 'draw', 'forfeit')
  )
  SELECT jsonb_agg(x ORDER BY (x->>'games')::int DESC) INTO rival FROM (
    SELECT jsonb_build_object('id', h.opp, 'name', (array_agg(h.nm ORDER BY h.at DESC))[1], 'games', count(*),
                              'wins', COALESCE(sum(h.w), 0), 'losses', COALESCE(sum(h.l), 0)) AS x
    FROM h WHERE h.opp IS NOT NULL AND h.opp <> p_user GROUP BY h.opp ORDER BY count(*) DESC LIMIT 3
  ) y;

  -- activity by Tehran hour: messages (last 90 days) + scored game moments
  WITH t AS (
    SELECT extract(hour FROM a.sent_at AT TIME ZONE 'Asia/Tehran')::int AS h FROM public.uhm_group_activity_messages a
    WHERE a.chat_id = p_chat AND a.user_id = p_user
    UNION ALL
    SELECT extract(hour FROM c.at AT TIME ZONE 'Asia/Tehran')::int FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id = p_user
  )
  SELECT jsonb_agg(COALESCE((SELECT count(*) FROM t WHERE t.h = s.h), 0) ORDER BY s.h) INTO hours FROM generate_series(0, 23) s(h);

  SELECT jsonb_agg(jsonb_build_object('at', h.at, 'game', h.game, 'kind', h.kind, 'key', h.key, 'points', h.points,
                                      'reason', h.reason) ORDER BY h.at DESC)
  INTO history FROM (
    SELECT c.*, CASE WHEN c.kind = 'admin' THEN (SELECT a.reason FROM public.uhm_panel_audit a WHERE a.id = c.src) END AS reason
    FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id = p_user AND c.points <> 0 ORDER BY c.at DESC LIMIT 60
  ) h;

  WITH x AS (
    SELECT public.uhm_iran_week_start(c.at) AS ws, c.points FROM public.uhm_panel_credits(p_chat, w - interval '77 days') c
    WHERE c.user_id = p_user
  )
  SELECT jsonb_agg(jsonb_build_object('start', s.ws, 'points', COALESCE((SELECT GREATEST(0, SUM(x.points)) FROM x WHERE x.ws = s.ws), 0))
                   ORDER BY s.ws)
  INTO weeks FROM (SELECT public.uhm_iran_week_start(w - make_interval(days => 7 * g)) AS ws FROM generate_series(0, 11) g) s;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'admin', n.admin_name, 'at', n.created_at)
                            ORDER BY n.id DESC), '[]'::jsonb)
  INTO notes FROM public.uhm_panel_notes n WHERE n.chat_id = p_chat AND n.user_id = p_user AND n.deleted_at IS NULL;

  SELECT COALESCE(jsonb_agg(to_jsonb(b) || jsonb_build_object(
                    'active', b.lifted_at IS NULL AND (b.until IS NULL OR b.until > now())) ORDER BY b.id DESC), '[]'::jsonb)
  INTO bans FROM (SELECT * FROM public.uhm_panel_bans x WHERE x.chat_id = p_chat AND x.user_id = p_user
                  ORDER BY x.id DESC LIMIT 15) b;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'at', a.created_at, 'admin', a.admin_name, 'action', a.action,
                                               'game', a.game, 'points', a.points, 'reason', a.reason,
                                               'can_undo', a.undoable AND a.undone_at IS NULL, 'undone_at', a.undone_at)
                            ORDER BY a.id DESC), '[]'::jsonb)
  INTO actions FROM (SELECT * FROM public.uhm_panel_audit x WHERE x.chat_id = p_chat AND x.target_user = p_user
                     ORDER BY x.id DESC LIMIT 20) a;

  IF to_regclass('public.uhm_wd_ac_users') IS NOT NULL THEN
    EXECUTE 'SELECT to_jsonb(u) - ''chat_id'' FROM public.uhm_wd_ac_users u WHERE u.chat_id = $1 AND u.user_id = $2'
    INTO ac USING p_chat, p_user;
  END IF;

  board := public.uhm_panel_board(p_chat, w, NULL);
  SELECT (x->>'rank')::int, (x->>'total')::int INTO rank_week, tot_week FROM jsonb_array_elements(board) x
  WHERE (x->>'user_id')::bigint = p_user;
  board := public.uhm_panel_board(p_chat, NULL, NULL);
  SELECT (x->>'rank')::int, (x->>'total')::int INTO rank_all, tot_all FROM jsonb_array_elements(board) x
  WHERE (x->>'user_id')::bigint = p_user;

  SELECT COALESCE(m.username_lower, (SELECT a.username FROM public.uhm_group_activity_messages a
                                     WHERE a.chat_id = p_chat AND a.user_id = p_user AND a.username IS NOT NULL
                                     ORDER BY a.sent_at DESC LIMIT 1))
  INTO uname FROM (SELECT 1) one LEFT JOIN public.uhm_chat_members m ON m.chat_id = p_chat AND m.user_id = p_user;
  SELECT LEAST((SELECT min(c.at) FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id = p_user),
               (SELECT min(a.sent_at) FROM public.uhm_group_activity_messages a WHERE a.chat_id = p_chat AND a.user_id = p_user)),
         GREATEST((SELECT max(c.at) FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id = p_user),
                  (SELECT max(a.sent_at) FROM public.uhm_group_activity_messages a WHERE a.chat_id = p_chat AND a.user_id = p_user))
  INTO first_seen, last_seen;
  SELECT count(*), count(*) FILTER (WHERE a.sent_at > now() - interval '7 days') INTO msgs, msgs7
  FROM public.uhm_group_activity_messages a WHERE a.chat_id = p_chat AND a.user_id = p_user;

  RETURN jsonb_build_object(
    'user_id', p_user, 'name', public.uhm_panel_name(p_chat, p_user), 'username', uname,
    'first_seen', first_seen, 'last_seen', last_seen, 'msgs', msgs, 'msgs_7d', msgs7,
    'week', jsonb_build_object('rank', rank_week, 'total', COALESCE(tot_week, 0)),
    'all', jsonb_build_object('rank', rank_all, 'total', COALESCE(tot_all, 0)),
    'points_by_game', pts, 'games', COALESCE(stats, '[]'::jsonb), 'rivals', COALESCE(rival, '[]'::jsonb),
    'hours', hours, 'history', COALESCE(history, '[]'::jsonb), 'weeks', weeks, 'notes', notes, 'bans', bans,
    'actions', actions, 'wordle_ac', ac,
    'banned_now', public.uhm_panel_is_banned(p_chat, p_user, '-'),
    'streak', (SELECT jsonb_build_object('now', pr.win_streak, 'best', pr.best_streak) FROM public.uhm_player_progress pr
               WHERE pr.chat_id = p_chat AND pr.user_id = p_user)
  );
END $$;

CREATE OR REPLACE FUNCTION public.uhm_panel_stats(p_chat bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w timestamptz := public.uhm_iran_week_start(now()); kpi jsonb; daily jsonb; by_week jsonb; by_all jsonb; hours jsonb;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS uhm_panel_tmp_games (kind text, at timestamptz) ON COMMIT DROP;
  TRUNCATE uhm_panel_tmp_games;
  INSERT INTO uhm_panel_tmp_games
    SELECT 'wordle', created_at FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state <> 'cancelled'
    UNION ALL SELECT kind, created_at FROM public.uhm_fun_rounds WHERE chat_id = p_chat AND state <> 'cancelled'
    UNION ALL SELECT 'dooz', created_at FROM public.uhm_dooz_games WHERE chat_id = p_chat AND status IN ('playing', 'won', 'draw')
    UNION ALL SELECT 'duel', created_at FROM public.uhm_duels WHERE chat_id = p_chat AND status IN ('playing', 'won', 'draw', 'forfeit')
    UNION ALL SELECT 'race', created_at FROM public.uhm_race_matches WHERE chat_id = p_chat AND state IN ('playing', 'done')
    UNION ALL SELECT 'chain', created_at FROM public.uhm_chain_rounds WHERE chat_id = p_chat AND state <> 'cancelled';

  SELECT jsonb_build_object(
    'players_week', (SELECT count(DISTINCT c.user_id) FROM public.uhm_panel_credits(p_chat, w) c WHERE c.user_id > 0 AND c.points <> 0),
    'points_week', (SELECT COALESCE(SUM(c.points) FILTER (WHERE c.points > 0), 0) FROM public.uhm_panel_credits(p_chat, w) c),
    'games_week', (SELECT count(*) FROM uhm_panel_tmp_games WHERE at >= w),
    'games_today', (SELECT count(*) FROM uhm_panel_tmp_games
                    WHERE (at AT TIME ZONE 'Asia/Tehran')::date = (now() AT TIME ZONE 'Asia/Tehran')::date),
    'games_all', (SELECT count(*) FROM uhm_panel_tmp_games),
    'msgs_24h', (SELECT count(*) FROM public.uhm_group_activity_messages WHERE chat_id = p_chat AND sent_at > now() - interval '24 hours'),
    'active_7d', (SELECT count(DISTINCT user_id) FROM public.uhm_group_activity_messages
                  WHERE chat_id = p_chat AND sent_at > now() - interval '7 days'),
    'members', (SELECT count(*) FROM public.uhm_chat_members WHERE chat_id = p_chat),
    'players_all', (SELECT count(DISTINCT c.user_id) FROM public.uhm_panel_credits(p_chat) c WHERE c.user_id > 0 AND c.points <> 0),
    'admin_actions_7d', (SELECT count(*) FROM public.uhm_panel_audit WHERE chat_id = p_chat AND created_at > now() - interval '7 days'),
    'alerts_7d', (SELECT count(*) FROM public.uhm_panel_alerts WHERE chat_id = p_chat AND created_at > now() - interval '7 days'),
    'bans_active', (SELECT count(*) FROM public.uhm_panel_bans WHERE chat_id = p_chat AND lifted_at IS NULL
                    AND (until IS NULL OR until > now()))
  ) INTO kpi;

  WITH d AS (SELECT ((now() AT TIME ZONE 'Asia/Tehran')::date - g) AS day FROM generate_series(0, 13) g)
  SELECT jsonb_agg(jsonb_build_object(
    'day', d.day,
    'games', (SELECT count(*) FROM uhm_panel_tmp_games t WHERE (t.at AT TIME ZONE 'Asia/Tehran')::date = d.day),
    'msgs', (SELECT count(*) FROM public.uhm_group_activity_messages a
             WHERE a.chat_id = p_chat AND (a.sent_at AT TIME ZONE 'Asia/Tehran')::date = d.day)
  ) ORDER BY d.day) INTO daily FROM d;

  SELECT COALESCE(jsonb_object_agg(kind, n), '{}'::jsonb) INTO by_week
  FROM (SELECT kind, count(*) AS n FROM uhm_panel_tmp_games WHERE at >= w GROUP BY kind) x;
  SELECT COALESCE(jsonb_object_agg(kind, n), '{}'::jsonb) INTO by_all
  FROM (SELECT kind, count(*) AS n FROM uhm_panel_tmp_games GROUP BY kind) x;

  SELECT jsonb_agg(COALESCE(x.n, 0) ORDER BY s.h) INTO hours
  FROM generate_series(0, 23) s(h)
  LEFT JOIN (SELECT extract(hour FROM sent_at AT TIME ZONE 'Asia/Tehran')::int AS h, count(*) AS n
             FROM public.uhm_group_activity_messages WHERE chat_id = p_chat AND sent_at > now() - interval '30 days'
             GROUP BY 1) x ON x.h = s.h;

  RETURN jsonb_build_object('kpi', kpi, 'daily', daily, 'games_week', by_week, 'games_all', by_all, 'hours', hours,
                            'week_start', w);
END $$;

-- ── 16. privileges: tables + functions are service_role only ───────────────
DO $$
DECLARE t text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY['uhm_panel_bans', 'uhm_panel_settings', 'uhm_panel_audit', 'uhm_panel_notes', 'uhm_panel_alerts',
                           'uhm_panel_notices'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE 'uhm\_panel\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE public.uhm_panel_bans_id_seq, public.uhm_panel_audit_id_seq, public.uhm_panel_notes_id_seq,
  public.uhm_panel_alerts_id_seq TO service_role;

-- ── 99. job: suspicious-answer alerts + Saturday winners reminder (only when there is work) ─
DO $$
BEGIN
  IF to_regnamespace('cron') IS NOT NULL AND to_regnamespace('net') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'uhm-panel-alerts';
    PERFORM cron.schedule('uhm-panel-alerts', '30 seconds', $cron$select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-panel', headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)), body:='{}'::jsonb, timeout_milliseconds:=30000) where public.uhm_panel_has_work();$cron$);
  END IF;
END $$;
