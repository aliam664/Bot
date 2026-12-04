-- ============================================================================
-- UHM Telegram Bot — Natural Gamification & Retention Engine v1 (Part 1: Core, Content, Leaderboard & Fun Games)
-- ============================================================================

-- 1. Expand uhm_score_events check constraints safely
ALTER TABLE public.uhm_score_events
  DROP CONSTRAINT IF EXISTS uhm_score_events_game_kind_check,
  DROP CONSTRAINT IF EXISTS uhm_score_events_points_check;

ALTER TABLE public.uhm_score_events
  ADD CONSTRAINT uhm_score_events_game_kind_check
    CHECK (game_kind = ANY (ARRAY['dooz'::text, 'word'::text, 'number'::text, 'either'::text, 'chain'::text, 'quiz'::text, 'bonus'::text, 'medal'::text])),
  ADD CONSTRAINT uhm_score_events_points_check
    CHECK (points <> 0 AND points >= -20 AND points <= 100);

-- 2. Extend existing round/match tables with non-breaking columns
ALTER TABLE public.uhm_fun_rounds
  ADD COLUMN IF NOT EXISTS is_golden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reveal_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS summary_note text NULL;

CREATE INDEX IF NOT EXISTS uhm_fun_rounds_reveal_idx
  ON public.uhm_fun_rounds (reveal_at)
  WHERE state = 'open' AND reveal_at IS NOT NULL;

ALTER TABLE public.uhm_dooz_games
  ADD COLUMN IF NOT EXISTS is_golden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS stake integer NOT NULL DEFAULT 0 CHECK (stake >= 0 AND stake <= 10),
  ADD COLUMN IF NOT EXISTS target_user_id bigint NULL,
  ADD COLUMN IF NOT EXISTS target_name text NULL,
  ADD COLUMN IF NOT EXISTS target_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS summary_note text NULL;

ALTER TABLE public.uhm_race_matches
  ADD COLUMN IF NOT EXISTS is_golden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_start_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS summary_note text NULL;

-- 3. Player streak, daily quest, and medal-celebration state
CREATE TABLE IF NOT EXISTS public.uhm_player_progress (
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  user_id bigint NOT NULL CHECK (user_id > 0),
  user_name text NOT NULL DEFAULT 'بازیکن',
  win_streak integer NOT NULL DEFAULT 0 CHECK (win_streak >= 0),
  best_streak integer NOT NULL DEFAULT 0 CHECK (best_streak >= 0),
  last_win_at timestamptz NULL,
  daily_day date NULL,
  daily_kinds text[] NOT NULL DEFAULT '{}'::text[],
  daily_claimed boolean NOT NULL DEFAULT false,
  unlocked_medals integer NOT NULL DEFAULT 0 CHECK (unlocked_medals >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);

ALTER TABLE public.uhm_player_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.uhm_player_progress FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.uhm_player_progress TO service_role;

-- 4. Quiet-group anti-spam spark state
CREATE TABLE IF NOT EXISTS public.uhm_group_sparks (
  chat_id bigint PRIMARY KEY CHECK (chat_id < 0),
  last_spark_at timestamptz NOT NULL DEFAULT now(),
  last_human_msg_id bigint NULL
);

ALTER TABLE public.uhm_group_sparks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.uhm_group_sparks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.uhm_group_sparks TO service_role;

-- 5. Seed baseline unlocked_medals for existing players so historical medals aren't re-awarded
INSERT INTO public.uhm_player_progress (chat_id, user_id, user_name, unlocked_medals)
SELECT
  sub.chat_id,
  sub.user_id,
  COALESCE(NULLIF(trim(sub.user_name), ''), 'بازیکن'),
  COALESCE((public.uhm_medal_profile(sub.chat_id, sub.user_id)->>'unlocked')::int, 0)
FROM (
  SELECT DISTINCT ON (chat_id, user_id) chat_id, user_id, user_name
  FROM (
    SELECT chat_id, user_id, user_name, occurred_at AS ts FROM public.uhm_score_events WHERE chat_id < 0 AND user_id > 0
    UNION ALL
    SELECT chat_id, user_id, user_name, created_at AS ts FROM public.uhm_fun_points WHERE chat_id < 0 AND user_id > 0
    UNION ALL
    SELECT chat_id, x_user_id AS user_id, x_name AS user_name, updated_at AS ts FROM public.uhm_dooz_games WHERE chat_id < 0 AND x_user_id > 0
    UNION ALL
    SELECT chat_id, o_user_id AS user_id, o_name AS user_name, updated_at AS ts FROM public.uhm_dooz_games WHERE chat_id < 0 AND o_user_id IS NOT NULL AND o_user_id > 0
  ) raw_p
  ORDER BY chat_id, user_id, ts DESC
) sub
ON CONFLICT (chat_id, user_id) DO UPDATE
  SET unlocked_medals = GREATEST(public.uhm_player_progress.unlocked_medals, EXCLUDED.unlocked_medals);

-- 6. Seed fresh, natural Iranian content into uhm_fun_bank
DO $$
DECLARE
  q_base int;
  w_base int;
  e_base int;
BEGIN
  SELECT COALESCE(MAX(item_id), 0) INTO q_base FROM public.uhm_fun_bank WHERE kind = 'quiz';
  SELECT COALESCE(MAX(item_id), 0) INTO w_base FROM public.uhm_fun_bank WHERE kind = 'word';
  SELECT COALESCE(MAX(item_id), 0) INTO e_base FROM public.uhm_fun_bank WHERE kind = 'either';

  INSERT INTO public.uhm_fun_bank (kind, item_id, payload) VALUES
    ('quiz', q_base + 1,  '{"question":"کدام شهر ایران به «نصف جهان» معروف است؟","options":["اصفهان","شیراز","تبریز","یزد"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 2,  '{"question":"بلندترین قلهٔ ایران کدام است؟","options":["دماوند","علم‌کوه","سبلان","دنا"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 3,  '{"question":"در صفحهٔ شطرنج در شروع بازی هر بازیکن چند مهره دارد؟","options":["۱۶ مهره","۱۲ مهره","۱۸ مهره","۱۴ مهره"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 4,  '{"question":"کدام عنصر شیمیایی در دمای اتاق به حالت مایع است و فلز محسوب می‌شود؟","options":["جیوه","آهن","سرب","روی"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 5,  '{"question":"کدام سیاره بیشترین تعداد قمر را در منظومهٔ شمسی دارد؟","options":["زحل","مشتری","اورانوس","مریخ"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 6,  '{"question":"نویسندهٔ رمان معروف «بوف کور» کیست؟","options":["صادق هدایت","بزرگ علوی","جلال آل‌احمد","محمود دولت‌آبادی"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 7,  '{"question":"سریع‌ترین جانور خشکی کدام است؟","options":["یوزپلنگ","شیر","غزال","اسب مسابقه"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 8,  '{"question":"کدام ادویه گران‌ترین ادویهٔ جهان بر اساس وزن است؟","options":["زعفران","وانیل","هل","دارچین"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 9,  '{"question":"در فوتبال، اگر یک تیم ۵ اخراجی بدهد داور چه تصمیمی می‌گیرد؟","options":["بازی نیمه‌تمام و ۳-۰ می‌شود","ادامه با ۶ بازیکن","وقت استراحت اجباری","پنالتی مستقیم"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 10, '{"question":"کدام شهر ایران به شهر بادگیرها شهرت دارد؟","options":["یزد","کرمان","کاشان","بوشهر"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 11, '{"question":"مغز انسان حدوداً چند درصد از انرژی کل بدن را مصرف می‌کند؟","options":["حدود ۲۰ درصد","حدود ۵ درصد","حدود ۴۵ درصد","حدود ۲ درصد"],"correct_index":0}'::jsonb),
    ('quiz', q_base + 12, '{"question":"کدام دریاچه بزرگ‌ترین پهنهٔ آبی محصور در خشکی جهان است؟","options":["دریای خزر","دریاچه سوپریور","دریاچه ویکتوریا","دریاچه بایکال"],"correct_index":0}'::jsonb),

    ('word', w_base + 1,  '{"hint":"پای ثابت دورهمی‌های شب یلدا","word":"هندوانه"}'::jsonb),
    ('word', w_base + 2,  '{"hint":"ته‌دیگِ محبوب و طلایی سفره ایرانی","word":"زعفرانی"}'::jsonb),
    ('word', w_base + 3,  '{"hint":"جایی که صدای موج میاد و بوی شمال می‌ده","word":"ساحل"}'::jsonb),
    ('word', w_base + 4,  '{"hint":"وقتی برق می‌ره سراغش می‌ریم","word":"شمع"}'::jsonb),
    ('word', w_base + 5,  '{"hint":"نوشیدنی خنک تابستونی با نعناع و سکنجبین","word":"خیار"}'::jsonb),
    ('word', w_base + 6,  '{"hint":"بازی فکری قدیمی با مهره‌های سیاه و سفید روی تخته","word":"تخته نرد"}'::jsonb),
    ('word', w_base + 7,  '{"hint":"ساز اصیل ایرانی که با مضراب نواخته می‌شه","word":"سنتور"}'::jsonb),
    ('word', w_base + 8,  '{"hint":"شیرینی معروف یزدی که با چای می‌چسبه","word":"باقلوا"}'::jsonb),
    ('word', w_base + 9,  '{"hint":"وقتی وسط فیلم هیجان به اوج می‌رسه","word":"سکانس"}'::jsonb),
    ('word', w_base + 10, '{"hint":"رفیقِ روزهای بارونی تو خیابون","word":"چتر"}'::jsonb),
    ('word', w_base + 11, '{"hint":"غذای اصیل ایرانی با گردو و رب انار","word":"فسنجان"}'::jsonb),
    ('word', w_base + 12, '{"hint":"حس خوبِ برگشتن به خاطرات قدیم","word":"نوستالژی"}'::jsonb),

    ('either', e_base + 1,  '{"options":["ته‌دیگ سیب‌زمینی","ته‌دیگ نونی"]}'::jsonb),
    ('either', e_base + 2,  '{"options":["چای ذغالی لب رودخونه","اسپرسوی داغ تو کافه"]}'::jsonb),
    ('either', e_base + 3,  '{"options":["بیدار موندن تا ۴ صبح","سحرخیزِ ۶ صبح"]}'::jsonb),
    ('either', e_base + 4,  '{"options":["سفر جاده‌ای با رفقا","پرواز مستقیم و هتل راحت"]}'::jsonb),
    ('either', e_base + 5,  '{"options":["قرمه‌سبزی جاافتاده","کباب کوبیده داغ"]}'::jsonb),
    ('either', e_base + 6,  '{"options":["فیلم ترسناک نصفه‌شب","کمدی با جمع شلوغ"]}'::jsonb),
    ('either', e_base + 7,  '{"options":["زندگی تو کلبه جنگلی شمال","پنت‌هاوس وسط شهر"]}'::jsonb),
    ('either', e_base + 8,  '{"options":["پیتزا ایتالیایی نازک","پیتزا آمریکایی پرپنیر"]}'::jsonb),
    ('either', e_base + 9,  '{"options":["زمستون برفی","بهار بارونی"]}'::jsonb),
    ('either', e_base + 10, '{"options":["ویس دادن تو تلگرام","فقط تایپ کردن"]}'::jsonb)
  ON CONFLICT DO NOTHING;
END $$;

-- 7. Helper: Extend cleanup timer so result boards & leaderboards breathe (15 mins) while commands vanish in 5m
CREATE OR REPLACE FUNCTION public.uhm_cleanup_extend(
  p_chat bigint,
  p_message bigint,
  p_minutes integer DEFAULT 15
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target_ts timestamptz := now() + make_interval(mins => LEAST(GREATEST(COALESCE(p_minutes, 15), 1), 120));
BEGIN
  IF p_chat >= 0 OR p_message <= 0 THEN
    RETURN false;
  END IF;
  UPDATE public.uhm_group_cleanup
  SET due_at = GREATEST(due_at, target_ts),
      next_at = GREATEST(next_at, target_ts),
      updated_at = now()
  WHERE chat_id = p_chat
    AND message_id = p_message
    AND state = 'pending';
  RETURN found;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_cleanup_extend(bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_cleanup_extend(bigint, bigint, integer) TO service_role;

-- 8. Helper: Iranian week bounds (Saturday 00:00 Asia/Tehran -> next Saturday 00:00 Asia/Tehran)
CREATE OR REPLACE FUNCTION public.uhm_iran_week_start(p_ref timestamptz DEFAULT now())
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT ((date_trunc('week', (((p_ref AT TIME ZONE 'Asia/Tehran')::date + 2))::timestamp)::date - 2)::timestamp AT TIME ZONE 'Asia/Tehran');
$$;

REVOKE ALL ON FUNCTION public.uhm_iran_week_start(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_iran_week_start(timestamptz) TO service_role;

-- 9. Preserve exact return contract of uhm_fun_standings(p_chat) for uhm-rank-tags & uhm-admin-dashboard
CREATE OR REPLACE FUNCTION public.uhm_fun_standings(p_chat bigint)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  ),
  legacy_dooz AS (
    SELECT a.user_id, a.name, g.updated_at AS at, 'dooz'::text AS category,
           CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = a.user_id THEN 3 ELSE 0 END AS points
    FROM public.uhm_dooz_games g
    CROSS JOIN cutoff c
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(user_id, name)
    WHERE g.chat_id = p_chat
      AND g.created_at < c.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
  ),
  credits AS (
    SELECT user_id, name, at, category, points FROM legacy_dooz
    UNION ALL
    SELECT user_id, user_name, created_at, 'fun'::text, points
    FROM public.uhm_fun_points
    WHERE chat_id = p_chat
    UNION ALL
    SELECT user_id, user_name, occurred_at,
           CASE WHEN game_kind = 'dooz' THEN 'dooz' ELSE 'fun' END,
           points
    FROM public.uhm_score_events
    WHERE chat_id = p_chat
    UNION ALL
    SELECT a.uid, a.n, g.updated_at, 'dooz'::text, 0
    FROM public.uhm_dooz_games g
    CROSS JOIN public.uhm_score_config cfg
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(uid, n)
    WHERE g.chat_id = p_chat
      AND g.created_at >= cfg.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
  ),
  totals AS (
    SELECT
      user_id,
      (array_agg(name ORDER BY at DESC))[1] AS name,
      GREATEST(0, COALESCE(SUM(points) FILTER (WHERE category = 'dooz'), 0))::bigint AS dooz_points,
      GREATEST(0, COALESCE(SUM(points) FILTER (WHERE category = 'fun'), 0))::bigint AS fun_points,
      GREATEST(0, COALESCE(SUM(points), 0))::bigint AS total
    FROM credits
    WHERE user_id IS NOT NULL AND user_id > 0
    GROUP BY user_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY total DESC, user_id), '[]'::jsonb)
  FROM (
    SELECT * FROM totals ORDER BY total DESC, user_id LIMIT 10
  ) p;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_standings(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_standings(bigint) TO service_role;

-- 10. Windowed standings helper (used for Weekly League & Overtake detection)
CREATE OR REPLACE FUNCTION public.uhm_window_standings(
  p_chat bigint,
  p_since timestamptz DEFAULT NULL,
  p_until timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  ),
  legacy_dooz AS (
    SELECT a.user_id, a.name, g.updated_at AS at, 'dooz'::text AS category,
           CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = a.user_id THEN 3 ELSE 0 END AS points
    FROM public.uhm_dooz_games g
    CROSS JOIN cutoff c
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(user_id, name)
    WHERE g.chat_id = p_chat
      AND g.created_at < c.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
      AND (p_since IS NULL OR g.updated_at >= p_since)
      AND (p_until IS NULL OR g.updated_at < p_until)
  ),
  credits AS (
    SELECT user_id, name, at, category, points FROM legacy_dooz
    UNION ALL
    SELECT user_id, user_name, created_at, 'fun'::text, points
    FROM public.uhm_fun_points
    WHERE chat_id = p_chat
      AND (p_since IS NULL OR created_at >= p_since)
      AND (p_until IS NULL OR created_at < p_until)
    UNION ALL
    SELECT user_id, user_name, occurred_at,
           CASE WHEN game_kind = 'dooz' THEN 'dooz' ELSE 'fun' END,
           points
    FROM public.uhm_score_events
    WHERE chat_id = p_chat
      AND (p_since IS NULL OR occurred_at >= p_since)
      AND (p_until IS NULL OR occurred_at < p_until)
  ),
  totals AS (
    SELECT
      c.user_id,
      (array_agg(c.name ORDER BY c.at DESC))[1] AS name,
      GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.category = 'dooz'), 0))::int AS dooz_points,
      GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.category = 'fun'), 0))::int AS fun_points,
      GREATEST(0, COALESCE(SUM(c.points), 0))::int AS total,
      COALESCE(pr.win_streak, 0) AS streak
    FROM credits c
    LEFT JOIN public.uhm_player_progress pr
      ON pr.chat_id = p_chat AND pr.user_id = c.user_id
    WHERE c.user_id IS NOT NULL AND c.user_id > 0
    GROUP BY c.user_id, pr.win_streak
    HAVING GREATEST(0, COALESCE(SUM(c.points), 0)) > 0
  ),
  ranked AS (
    SELECT
      row_number() OVER (ORDER BY total DESC, dooz_points DESC, user_id ASC)::int AS rank,
      user_id, name, dooz_points, fun_points, total, streak
    FROM totals
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.rank), '[]'::jsonb)
  FROM (
    SELECT * FROM ranked ORDER BY rank LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
  ) r;
$$;

REVOKE ALL ON FUNCTION public.uhm_window_standings(bigint, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_window_standings(bigint, timestamptz, timestamptz, integer) TO service_role;

-- 11. Helper: Player total points in group (for wager eligibility)
CREATE OR REPLACE FUNCTION public.uhm_user_total_points(p_chat bigint, p_user bigint)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((
    SELECT GREATEST(0, SUM(pts))::int
    FROM (
      SELECT points AS pts FROM public.uhm_fun_points WHERE chat_id = p_chat AND user_id = p_user
      UNION ALL
      SELECT points AS pts FROM public.uhm_score_events WHERE chat_id = p_chat AND user_id = p_user
    ) s
  ), 0);
$$;

REVOKE ALL ON FUNCTION public.uhm_user_total_points(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_user_total_points(bigint, bigint) TO service_role;

-- 12. Helper: Decorate player display name naturally with weekly rank badge / hot streak
CREATE OR REPLACE FUNCTION public.uhm_decorated_name(
  p_chat bigint,
  p_user bigint,
  p_name text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  clean_n text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 70);
  w_start timestamptz := public.uhm_iran_week_start(now());
  leaders jsonb;
  rk int;
  st int := 0;
  prefix text := '';
  suffix text := '';
BEGIN
  IF p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN clean_n;
  END IF;
  leaders := public.uhm_window_standings(p_chat, w_start, NULL, 3);
  SELECT (x->>'rank')::int INTO rk
  FROM jsonb_array_elements(leaders) x
  WHERE (x->>'user_id')::bigint = p_user
  LIMIT 1;

  IF rk = 1 THEN prefix := '👑 ';
  ELSIF rk = 2 THEN prefix := '⚡ ';
  ELSIF rk = 3 THEN prefix := '✦ ';
  END IF;

  SELECT win_streak INTO st
  FROM public.uhm_player_progress
  WHERE chat_id = p_chat AND user_id = p_user;

  IF COALESCE(st, 0) >= 2 THEN
    suffix := ' 🔥' || st::text;
  END IF;

  RETURN prefix || clean_n || suffix;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_decorated_name(bigint, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_decorated_name(bigint, bigint, text) TO service_role;

-- 13. Central Post-Round Engagement Engine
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

  -- A. Daily Trio Quest for every participant ({user_id, name})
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

  -- B. Win Streak & Hero Bounty (only when there is a single winner)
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
        INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        VALUES (p_chat, p_winner_id, uname, 'bonus', p_source_id, 'bounty:' || p_game_kind, 4)
        ON CONFLICT DO NOTHING;
        IF found THEN
          notes := array_append(notes, format('⚡ نوار %s بردِ %s قطع شد (+۴ امتیاز شکار رکورد)', hot_loser_streak, hot_loser_name));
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
      notes := array_append(notes, format('🔥 %s رو نوار %s برد پیاپیه! (توقفش +۴ جایزه داره)', uname, new_winner_streak));
    END IF;

    -- C. Medal Unlock Check (+5 pts per newly unlocked medal)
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

    -- D. Weekly Leaderboard Overtake Check (Top 5)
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

REVOKE ALL ON FUNCTION public.uhm_process_engagement(bigint, text, bigint, bigint, text, bigint[], jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_process_engagement(bigint, text, bigint, bigint, text, bigint[], jsonb, jsonb) TO service_role;

-- 14. Rich Leaderboard & Daily Quest RPCs for /score and /daily
CREATE OR REPLACE FUNCTION public.uhm_leaderboard_view(
  p_chat bigint,
  p_mode text DEFAULT 'week',
  p_user bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w_start timestamptz := public.uhm_iran_week_start(now());
  w_end timestamptz := w_start + interval '7 days';
  prev_start timestamptz := w_start - interval '7 days';
  leaders jsonb;
  prev_leaders jsonb;
  last_champ jsonb := NULL;
  all_rows jsonb;
  me_row jsonb := NULL;
  above_row jsonb := NULL;
  pr public.uhm_player_progress%ROWTYPE;
  day_now date := (now() AT TIME ZONE 'Asia/Tehran')::date;
  hrs_left int;
BEGIN
  IF p_mode = 'all' THEN
    all_rows := public.uhm_window_standings(p_chat, NULL, NULL, 50);
  ELSE
    all_rows := public.uhm_window_standings(p_chat, w_start, NULL, 50);
  END IF;

  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
  INTO leaders
  FROM (
    SELECT x FROM jsonb_array_elements(all_rows) x LIMIT 10
  ) sub;

  prev_leaders := public.uhm_window_standings(p_chat, prev_start, w_start, 1);
  IF jsonb_array_length(prev_leaders) > 0 THEN
    last_champ := prev_leaders->0;
  END IF;

  IF p_user IS NOT NULL AND p_user > 0 THEN
    SELECT x INTO me_row
    FROM jsonb_array_elements(all_rows) x
    WHERE (x->>'user_id')::bigint = p_user
    LIMIT 1;

    IF me_row IS NOT NULL AND (me_row->>'rank')::int > 1 THEN
      SELECT x INTO above_row
      FROM jsonb_array_elements(all_rows) x
      WHERE (x->>'rank')::int = ((me_row->>'rank')::int - 1)
      LIMIT 1;
    END IF;

    SELECT * INTO pr
    FROM public.uhm_player_progress
    WHERE chat_id = p_chat AND user_id = p_user;
  END IF;

  hrs_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (w_end - now())) / 3600.0)::int);

  RETURN jsonb_build_object(
    'mode', CASE WHEN p_mode = 'all' THEN 'all' ELSE 'week' END,
    'leaders', leaders,
    'last_champion', last_champ,
    'hours_left', hrs_left,
    'me', CASE WHEN p_user IS NOT NULL AND p_user > 0 THEN jsonb_build_object(
      'rank', CASE WHEN me_row IS NOT NULL THEN (me_row->>'rank')::int ELSE NULL END,
      'total', CASE WHEN me_row IS NOT NULL THEN (me_row->>'total')::int ELSE 0 END,
      'above_name', CASE WHEN above_row IS NOT NULL THEN above_row->>'name' ELSE NULL END,
      'gap_to_above', CASE WHEN above_row IS NOT NULL AND me_row IS NOT NULL
                           THEN GREATEST(1, (above_row->>'total')::int - (me_row->>'total')::int + 1)
                           ELSE NULL END,
      'streak', COALESCE(pr.win_streak, 0),
      'best_streak', COALESCE(pr.best_streak, 0),
      'daily_kinds', CASE WHEN pr.daily_day = day_now THEN to_jsonb(pr.daily_kinds) ELSE '[]'::jsonb END,
      'daily_claimed', CASE WHEN pr.daily_day = day_now THEN pr.daily_claimed ELSE false END
    ) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_leaderboard_view(bigint, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_leaderboard_view(bigint, text, bigint) TO service_role;

-- 15. Update uhm_score_fun_winner trigger so Golden rounds multiply primary winner points by 2x
CREATE OR REPLACE FUNCTION public.uhm_score_fun_winner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  k text;
  started timestamptz;
  golden boolean := false;
  cutoff timestamptz;
  base_pts int;
BEGIN
  SELECT kind, created_at, COALESCE(is_golden, false)
  INTO k, started, golden
  FROM public.uhm_fun_rounds
  WHERE id = new.round_id;

  SELECT v2_since INTO cutoff FROM public.uhm_score_config WHERE id;
  IF started >= cutoff THEN
    base_pts := CASE k
      WHEN 'quiz' THEN 5
      WHEN 'word' THEN 5
      WHEN 'number' THEN 6
      ELSE new.points
    END;
    new.points := base_pts * CASE WHEN golden THEN 2 ELSE 1 END;
  END IF;
  RETURN new;
END;
$$;

-- 16. Upgraded uhm_fun_view
CREATE OR REPLACE FUNCTION public.uhm_fun_view(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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
    'expires_at', r.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_view(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_view(bigint) TO service_role;

-- 17. Finalize multiplayer Quiz or Competitive Either round atomically
CREATE OR REPLACE FUNCTION public.uhm_fun_finalize_round(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  mult int;
  rec record;
  first_winner_id bigint := NULL;
  first_winner_name text := NULL;
  loser_ids bigint[] := ARRAY[]::bigint[];
  participants jsonb := '[]'::jsonb;
  c0 int := 0;
  c1 int := 0;
  win_choice int := NULL;
  note text;
BEGIN
  SELECT * INTO r FROM public.uhm_fun_rounds WHERE id = p_id FOR UPDATE;
  IF NOT found THEN RETURN NULL; END IF;
  IF r.state <> 'open' THEN RETURN public.uhm_fun_view(r.id); END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;
  prev_weekly := public.uhm_window_standings(r.chat_id, w_start, NULL, 10);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', user_id, 'name', user_name)), '[]'::jsonb)
  INTO participants
  FROM public.uhm_fun_votes
  WHERE round_id = r.id;

  IF r.kind = 'quiz' THEN
    FOR rec IN
      SELECT
        v.user_id,
        LEFT(COALESCE(NULLIF(trim(v.user_name), ''), 'بازیکن'), 80) AS uname,
        ((r.options ->> v.choice) = r.secret_answer) AS ok,
        row_number() OVER (
          PARTITION BY ((r.options ->> v.choice) = r.secret_answer)
          ORDER BY v.created_at, v.user_id
        )::int AS rk
      FROM public.uhm_fun_votes v
      WHERE v.round_id = r.id
      ORDER BY v.created_at, v.user_id
    LOOP
      IF rec.ok THEN
        IF rec.rk = 1 THEN
          first_winner_id := rec.user_id;
          first_winner_name := rec.uname;
          INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
          VALUES (r.id, r.chat_id, rec.user_id, rec.uname, 5 * mult)
          ON CONFLICT DO NOTHING;
        ELSIF rec.rk = 2 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'quiz', r.id, 'place:2', 3 * mult)
          ON CONFLICT DO NOTHING;
        ELSE
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'quiz', r.id, 'place:3+', 2 * mult)
          ON CONFLICT DO NOTHING;
        END IF;
      ELSE
        loser_ids := array_append(loser_ids, rec.user_id);
      END IF;
    END LOOP;

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        winner_id = first_winner_id,
        winner_name = first_winner_name,
        reveal_at = NULL
    WHERE id = r.id;

    note := public.uhm_process_engagement(
      r.chat_id, 'quiz', r.id,
      first_winner_id, first_winner_name,
      loser_ids, participants, prev_weekly
    );

    IF note IS NOT NULL THEN
      UPDATE public.uhm_fun_rounds SET summary_note = note WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(r.chat_id, r.message_id, 15);
    END IF;

  ELSIF r.kind = 'either' THEN
    SELECT
      COUNT(*) FILTER (WHERE choice = 0)::int,
      COUNT(*) FILTER (WHERE choice = 1)::int
    INTO c0, c1
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;

    IF (c0 + c1) >= 2 THEN
      IF c0 > c1 THEN win_choice := 0;
      ELSIF c1 > c0 THEN win_choice := 1;
      ELSE win_choice := -1;
      END IF;

      FOR rec IN
        SELECT user_id, LEFT(COALESCE(NULLIF(trim(user_name), ''), 'بازیکن'), 80) AS uname, choice
        FROM public.uhm_fun_votes
        WHERE round_id = r.id
      LOOP
        IF win_choice = -1 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'either', r.id, 'tie_bonus', 1 * mult)
          ON CONFLICT DO NOTHING;
        ELSIF rec.choice = win_choice THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'either', r.id, 'majority', 2 * mult)
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
    END IF;

    note := public.uhm_process_engagement(
      r.chat_id, 'either', r.id,
      NULL, NULL,
      ARRAY[]::bigint[], participants, prev_weekly
    );

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        reveal_at = NULL,
        summary_note = note
    WHERE id = r.id;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(r.chat_id, r.message_id, 15);
    END IF;
  END IF;

  RETURN public.uhm_fun_view(r.id);
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_finalize_round(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_finalize_round(bigint) TO service_role;

-- 18. Worker RPC: finalize due Quiz / Either countdowns and return views to edit on Telegram
CREATE OR REPLACE FUNCTION public.uhm_fun_due_reveals()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  out_list jsonb := '[]'::jsonb;
  v jsonb;
BEGIN
  FOR r IN
    SELECT id
    FROM public.uhm_fun_rounds
    WHERE state = 'open'
      AND kind IN ('quiz', 'either')
      AND reveal_at IS NOT NULL
      AND reveal_at <= clock_timestamp()
    ORDER BY reveal_at
    FOR UPDATE SKIP LOCKED
    LIMIT 20
  LOOP
    v := public.uhm_fun_finalize_round(r.id);
    IF v IS NOT NULL AND (v->>'message_id') IS NOT NULL THEN
      out_list := out_list || jsonb_build_array(v);
    END IF;
  END LOOP;
  RETURN out_list;
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_due_reveals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_due_reveals() TO service_role;

-- 19. Upgraded uhm_fun_start: supports 'random', auto-rotates exhausted bank, rolls Golden Rounds, 4s snappy cooldown
DROP FUNCTION IF EXISTS public.uhm_fun_start(bigint, bigint, text);

CREATE OR REPLACE FUNCTION public.uhm_fun_start(
  p_chat bigint,
  p_user bigint,
  p_kind text,
  p_force_golden boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  chosen_kind text := lower(trim(COALESCE(p_kind, '')));
  b public.uhm_fun_bank%ROWTYPE;
  r public.uhm_fun_rounds%ROWTYPE;
  opts jsonb;
  answer text;
  golden boolean;
BEGIN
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
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_fun_seen s
        WHERE s.chat_id = p_chat AND s.kind = k.kind AND s.item_id = k.item_id
      )
    ORDER BY random()
    LIMIT 1;

    IF NOT found THEN
      SELECT * INTO b FROM public.uhm_fun_bank k WHERE k.kind = chosen_kind ORDER BY random() LIMIT 1;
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

REVOKE ALL ON FUNCTION public.uhm_fun_start(bigint, bigint, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_start(bigint, bigint, text, boolean) TO service_role;

-- 20. Upgraded uhm_fun_action: Multiplayer 16s Quiz, Majority-Wins Either, Clutch-Save Word + Full Engagement
CREATE OR REPLACE FUNCTION public.uhm_fun_action(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
  p_user bigint,
  p_name text,
  p_value text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  choice int;
  letter text;
  solved boolean := false;
  mult int;
  vote_cnt int;
  correct_cnt int;
  is_correct boolean := false;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  participants jsonb;
  extra_notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  SELECT * INTO r
  FROM public.uhm_fun_rounds
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF r.state = 'open' AND r.expires_at <= now() THEN
    IF r.kind IN ('quiz', 'either') AND EXISTS (SELECT 1 FROM public.uhm_fun_votes WHERE round_id = r.id) THEN
      RETURN jsonb_build_object('round', public.uhm_fun_finalize_round(r.id));
    END IF;
    UPDATE public.uhm_fun_rounds SET state = 'expired', reveal_at = NULL WHERE id = r.id;
    RETURN jsonb_build_object('error', 'expired', 'round', public.uhm_fun_view(r.id));
  END IF;

  IF r.state = 'open' AND r.reveal_at IS NOT NULL AND r.reveal_at <= clock_timestamp() AND r.kind IN ('quiz', 'either') THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_finalize_round(r.id));
  END IF;

  IF r.state <> 'open' THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_view(r.id));
  END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;

  IF p_value = 'close' THEN
    IF r.owner_id > 0 AND p_user <> r.owner_id THEN
      RETURN jsonb_build_object('error', 'not_owner');
    END IF;
    IF r.kind IN ('quiz', 'either') THEN
      RETURN jsonb_build_object('round', public.uhm_fun_finalize_round(r.id));
    END IF;
    UPDATE public.uhm_fun_rounds SET state = 'done', reveal_at = NULL WHERE id = r.id;
    RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
  END IF;

  IF r.kind IN ('quiz', 'either') THEN
    IF p_value !~ '^[0-3]$' THEN
      RETURN jsonb_build_object('error', 'invalid');
    END IF;
    choice := p_value::int;
    IF choice >= jsonb_array_length(r.options) THEN
      RETURN jsonb_build_object('error', 'invalid');
    END IF;

    INSERT INTO public.uhm_fun_votes (round_id, user_id, user_name, choice, created_at)
    VALUES (r.id, p_user, clean_name, choice, clock_timestamp())
    ON CONFLICT DO NOTHING;

    IF NOT found THEN
      RETURN jsonb_build_object('error', 'already_voted');
    END IF;

    SELECT COUNT(*)::int INTO vote_cnt FROM public.uhm_fun_votes WHERE round_id = r.id;

    IF r.kind = 'quiz' THEN
      is_correct := ((r.options ->> choice) = r.secret_answer);
      SELECT COUNT(*)::int INTO correct_cnt
      FROM public.uhm_fun_votes v
      WHERE v.round_id = r.id AND (r.options ->> v.choice) = r.secret_answer;

      IF is_correct THEN
        IF r.reveal_at IS NULL OR r.reveal_at > clock_timestamp() + interval '16 seconds' THEN
          UPDATE public.uhm_fun_rounds
          SET reveal_at = clock_timestamp() + interval '16 seconds'
          WHERE id = r.id;
        END IF;
      ELSIF vote_cnt >= 2 AND r.reveal_at IS NULL THEN
        UPDATE public.uhm_fun_rounds
        SET reveal_at = clock_timestamp() + interval '22 seconds'
        WHERE id = r.id;
      END IF;

      IF correct_cnt >= 3 OR vote_cnt >= 6 THEN
        RETURN jsonb_build_object(
          'round', public.uhm_fun_finalize_round(r.id),
          'my_result', CASE WHEN is_correct THEN 'correct' ELSE 'wrong' END,
          'my_rank', CASE WHEN is_correct THEN correct_cnt ELSE NULL END
        );
      END IF;

      RETURN jsonb_build_object(
        'round', public.uhm_fun_view(r.id),
        'my_result', CASE WHEN is_correct THEN 'correct' ELSE 'wrong' END,
        'my_rank', CASE WHEN is_correct THEN correct_cnt ELSE NULL END
      );
    ELSE
      IF vote_cnt >= 2 AND r.reveal_at IS NULL THEN
        UPDATE public.uhm_fun_rounds
        SET reveal_at = clock_timestamp() + interval '45 seconds'
        WHERE id = r.id;
      END IF;

      IF vote_cnt >= 5 THEN
        RETURN jsonb_build_object(
          'round', public.uhm_fun_finalize_round(r.id),
          'my_result', 'voted'
        );
      END IF;

      RETURN jsonb_build_object(
        'round', public.uhm_fun_view(r.id),
        'my_result', 'voted'
      );
    END IF;
  END IF;

  -- Word Guess (Hangman)
  letter := translate(p_value, chr(1610) || chr(1603), chr(1740) || chr(1705));
  IF char_length(letter) <> 1 OR position(letter IN 'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآائ') = 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  IF position(letter IN r.guessed) > 0 THEN
    RETURN jsonb_build_object('error', 'already_guessed');
  END IF;

  IF position(letter IN r.secret_answer) > 0 THEN
    IF (
      SELECT COUNT(*) FROM public.uhm_score_events
      WHERE game_kind = 'word' AND source_id = r.id AND user_id = p_user AND event_key LIKE 'letter:%'
    ) < 3 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'word', r.id, 'letter:' || letter, 1 * mult)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  r.guessed := r.guessed || letter;
  IF position(letter IN r.secret_answer) = 0 THEN
    r.mistakes := r.mistakes + 1;
  END IF;

  SELECT NOT EXISTS (
    SELECT 1
    FROM generate_series(1, char_length(r.secret_answer)) i
    WHERE substr(r.secret_answer, i, 1) NOT IN (' ', chr(8204), '-')
      AND position(substr(r.secret_answer, i, 1) IN r.guessed) = 0
  ) INTO solved;

  IF solved THEN
    prev_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);

    UPDATE public.uhm_fun_rounds
    SET guessed = r.guessed,
        mistakes = r.mistakes,
        state = 'done',
        winner_id = p_user,
        winner_name = clean_name
    WHERE id = r.id;

    INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
    VALUES (r.id, r.chat_id, p_user, clean_name, 5 * mult)
    ON CONFLICT DO NOTHING;

    IF r.mistakes = 7 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'word', r.id, 'clutch_save', 2 * mult)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('❤️ نجات لحظه آخری با آخرین قلب! (+%s امتیاز)', 2 * mult));
      END IF;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', sub.uid, 'name', sub.uname)), '[]'::jsonb)
    INTO participants
    FROM (
      SELECT p_user AS uid, clean_name AS uname
      UNION
      SELECT user_id AS uid, (array_agg(user_name ORDER BY id DESC))[1] AS uname
      FROM public.uhm_score_events
      WHERE game_kind = 'word' AND source_id = r.id
      GROUP BY user_id
    ) sub;

    eng_note := public.uhm_process_engagement(
      p_chat, 'word', r.id,
      p_user, clean_name,
      ARRAY[]::bigint[], participants, prev_weekly
    );
    IF eng_note IS NOT NULL THEN
      extra_notes := array_append(extra_notes, eng_note);
    END IF;

    IF cardinality(extra_notes) > 0 THEN
      UPDATE public.uhm_fun_rounds
      SET summary_note = array_to_string(extra_notes, E'\n')
      WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  ELSE
    UPDATE public.uhm_fun_rounds
    SET guessed = r.guessed,
        mistakes = r.mistakes,
        state = CASE WHEN r.mistakes >= 8 THEN 'done' ELSE 'open' END
    WHERE id = r.id;

    IF r.mistakes >= 8 AND r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'round', public.uhm_fun_view(r.id),
    'hit', position(letter IN r.secret_answer) > 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_action(bigint, bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_action(bigint, bigint, bigint, bigint, text, text) TO service_role;

-- 21. Upgraded uhm_fun_guess (Number 4-digit Mastermind) with Sharp-Shooter Bonus & Full Engagement
CREATE OR REPLACE FUNCTION public.uhm_fun_guess(
  p_id bigint,
  p_chat bigint,
  p_msg bigint,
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
  r public.uhm_fun_rounds%ROWTYPE;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  t text;
  gg text;
  fb text := '';
  used boolean[];
  i int;
  j int;
  d char;
  win boolean := false;
  mult int;
  g_cnt int;
  skill_pts int := 0;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  participants jsonb;
  loser_ids bigint[];
  extra_notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  IF p_guess !~ '^[0-9]{4}$' THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  SELECT * INTO r
  FROM public.uhm_fun_rounds
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg AND kind = 'number'
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF r.state <> 'open' THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_view(r.id));
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE public.uhm_fun_rounds SET state = 'expired' WHERE id = r.id;
    RETURN jsonb_build_object('error', 'expired', 'round', public.uhm_fun_view(r.id));
  END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;
  t := r.secret_answer;
  gg := p_guess;
  used := ARRAY[false, false, false, false];

  FOR i IN 1..4 LOOP
    IF substr(gg, i, 1) = substr(t, i, 1) THEN
      fb := fb || 'G';
      used[i] := true;
    ELSE
      fb := fb || '.';
    END IF;
  END LOOP;

  FOR i IN 1..4 LOOP
    IF substr(fb, i, 1) = 'G' THEN CONTINUE; END IF;
    d := substr(gg, i, 1);
    FOR j IN 1..4 LOOP
      IF NOT used[j] AND substr(t, j, 1) = d THEN
        used[j] := true;
        fb := overlay(fb PLACING 'Y' FROM i);
        EXIT;
      END IF;
    END LOOP;
    IF substr(fb, i, 1) <> 'Y' THEN
      fb := overlay(fb PLACING 'X' FROM i);
    END IF;
  END LOOP;

  win := (fb = 'GGGG');
  IF win THEN
    prev_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);
  END IF;

  INSERT INTO public.uhm_fun_guesses (round_id, chat_id, user_id, user_name, guess, feedback)
  VALUES (r.id, r.chat_id, p_user, clean_name, gg, fb);

  IF win THEN
    SELECT COUNT(*)::int INTO g_cnt FROM public.uhm_fun_guesses WHERE round_id = r.id;

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        winner_id = p_user,
        winner_name = clean_name
    WHERE id = r.id;

    INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
    VALUES (r.id, r.chat_id, p_user, clean_name, 6 * mult)
    ON CONFLICT DO NOTHING;

    IF g_cnt <= 3 THEN
      skill_pts := 4 * mult;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'number', r.id, 'sharpshooter', skill_pts)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('🎯 ذهن‌خوانی! پیدا شدن عدد فقط با %s حدس (+%s جایزه مهارت)', g_cnt, skill_pts));
      END IF;
    ELSIF g_cnt <= 6 THEN
      skill_pts := 2 * mult;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'number', r.id, 'fast_solve', skill_pts)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('⚡ حل سریع فقط با %s حدس (+%s امتیاز)', g_cnt, skill_pts));
      END IF;
    END IF;

    SELECT
      COALESCE(jsonb_agg(jsonb_build_object('user_id', sub.user_id, 'name', sub.uname)), '[]'::jsonb),
      COALESCE(array_agg(sub.user_id) FILTER (WHERE sub.user_id <> p_user), ARRAY[]::bigint[])
    INTO participants, loser_ids
    FROM (
      SELECT user_id, (array_agg(user_name ORDER BY id DESC))[1] AS uname
      FROM public.uhm_fun_guesses
      WHERE round_id = r.id
      GROUP BY user_id
    ) sub;

    eng_note := public.uhm_process_engagement(
      p_chat, 'number', r.id,
      p_user, clean_name,
      loser_ids, participants, prev_weekly
    );
    IF eng_note IS NOT NULL THEN
      extra_notes := array_append(extra_notes, eng_note);
    END IF;

    IF cardinality(extra_notes) > 0 THEN
      UPDATE public.uhm_fun_rounds
      SET summary_note = array_to_string(extra_notes, E'\n')
      WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'round', public.uhm_fun_view(r.id),
    'feedback', fb,
    'guess', gg,
    'win', win
  );
END;
$$;

REVOKE ALL ON FUNCTION public.uhm_fun_guess(bigint, bigint, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uhm_fun_guess(bigint, bigint, bigint, bigint, text, text) TO service_role;
