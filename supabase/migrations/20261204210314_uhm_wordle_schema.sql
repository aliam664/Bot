
-- Allow wordle in the shared score ledger
ALTER TABLE public.uhm_score_events DROP CONSTRAINT IF EXISTS uhm_score_events_game_kind_check;
ALTER TABLE public.uhm_score_events ADD CONSTRAINT uhm_score_events_game_kind_check
  CHECK (game_kind = ANY (ARRAY['dooz','word','number','either','chain','quiz','duel','bonus','medal','wordle']));

-- Display-safe cleanup: unify Arabic/Persian variants, strip diacritics, ZWNJ, bidi marks, tatweel
CREATE OR REPLACE FUNCTION public.uhm_wd_clean(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog AS $$
  SELECT regexp_replace(
    translate(normalize(btrim(p), NFC), 'يىكۀةھـ', 'ییکههه'),
    '[\u064B-\u065F\u0670\u06D6-\u06ED\u200B-\u200F\u2066-\u2069]', '', 'g')
$$;

-- Comparison key: also fold آ/أ/إ/ٱ to ا and ؤ to و
CREATE OR REPLACE FUNCTION public.uhm_wd_fold(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog, public AS $$
  SELECT translate(public.uhm_wd_clean(p), 'آأإٱؤ', 'ااااو')
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_is_word(p_key text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog AS $$
  SELECT p_key ~ '^[ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیئء]{3,9}$'
$$;

-- Wordle feedback with correct duplicate-letter handling (G = right place, Y = wrong place, X = absent)
CREATE OR REPLACE FUNCTION public.uhm_wd_feedback(p_secret text, p_guess text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path TO pg_catalog AS $$
DECLARE
  n int := char_length(p_secret);
  used boolean[];
  res text[];
  i int; j int;
BEGIN
  IF char_length(p_guess) <> n THEN RETURN NULL; END IF;
  used := array_fill(false, ARRAY[n]);
  res := array_fill('X'::text, ARRAY[n]);
  FOR i IN 1..n LOOP
    IF substr(p_secret, i, 1) = substr(p_guess, i, 1) THEN res[i] := 'G'; used[i] := true; END IF;
  END LOOP;
  FOR i IN 1..n LOOP
    IF res[i] <> 'G' THEN
      FOR j IN 1..n LOOP
        IF NOT used[j] AND substr(p_secret, j, 1) = substr(p_guess, i, 1) THEN
          res[i] := 'Y'; used[j] := true; EXIT;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN array_to_string(res, '');
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_max_guesses(p_len int, p_mode text) RETURNS int
LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE p_len WHEN 3 THEN 7 WHEN 4 THEN 8 WHEN 5 THEN 9 WHEN 6 THEN 10 WHEN 7 THEN 10 ELSE 11 END)
       + (CASE WHEN p_mode = 'twin' THEN 3 ELSE 0 END)
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_solve_points(p_len int) RETURNS int
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_len WHEN 3 THEN 3 WHEN 4 THEN 4 WHEN 5 THEN 6 WHEN 6 THEN 7 WHEN 7 THEN 8 WHEN 8 THEN 9 ELSE 10 END
$$;

-- Valid guesses (folded keys) and answer bank
CREATE TABLE IF NOT EXISTS public.uhm_wd_dict (key text PRIMARY KEY, len smallint NOT NULL);
CREATE TABLE IF NOT EXISTS public.uhm_wd_stop (key text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS public.uhm_wd_words (
  id serial PRIMARY KEY,
  word text NOT NULL,
  key text NOT NULL UNIQUE,
  len smallint NOT NULL CHECK (len BETWEEN 3 AND 9),
  hint text,
  source text NOT NULL DEFAULT 'curated',
  active boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS uhm_wd_words_len ON public.uhm_wd_words (len) WHERE active;
CREATE TABLE IF NOT EXISTS public.uhm_wd_seen (
  chat_id bigint NOT NULL, word_id int NOT NULL, seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, word_id)
);

CREATE TABLE IF NOT EXISTS public.uhm_wd_series (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  thread_id bigint,
  owner_id bigint NOT NULL DEFAULT 0,
  owner_name text,
  lengths int[] NOT NULL,
  stage int NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','done','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  result jsonb
);

CREATE TABLE IF NOT EXISTS public.uhm_wd_rounds (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  thread_id bigint,
  board_message_id bigint,
  owner_id bigint NOT NULL DEFAULT 0,
  owner_name text,
  mode text NOT NULL CHECK (mode IN ('classic','twin','blitz','ladder','custom')),
  len smallint NOT NULL CHECK (len BETWEEN 3 AND 9),
  word_ids int[] NOT NULL DEFAULT '{}',
  answers text[] NOT NULL,
  keys text[] NOT NULL,
  hints text[] NOT NULL DEFAULT '{}',
  solved_by bigint[] NOT NULL,
  solved_name text[] NOT NULL,
  solved_at int[] NOT NULL,
  max_guesses int NOT NULL,
  guess_count int NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','won','lost','expired','cancelled')),
  is_golden boolean NOT NULL DEFAULT false,
  series_id bigint REFERENCES public.uhm_wd_series(id) ON DELETE SET NULL,
  stage int,
  setter_id bigint,
  setter_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz,
  finished_at timestamptz,
  last_guess_user bigint,
  last_guess_at timestamptz,
  revision int NOT NULL DEFAULT 0,
  settled_rev int NOT NULL DEFAULT 0,
  timer_render_at timestamptz,
  result jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS uhm_wd_rounds_one_open ON public.uhm_wd_rounds (chat_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS uhm_wd_rounds_open_scan ON public.uhm_wd_rounds (state) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS uhm_wd_rounds_series ON public.uhm_wd_rounds (series_id);

CREATE TABLE IF NOT EXISTS public.uhm_wd_guesses (
  id bigserial PRIMARY KEY,
  round_id bigint NOT NULL REFERENCES public.uhm_wd_rounds(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL,
  user_id bigint NOT NULL,
  user_name text NOT NULL,
  word text NOT NULL,
  key text NOT NULL,
  feedback text[] NOT NULL,
  message_id bigint,
  new_greens int NOT NULL DEFAULT 0,
  msg_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, key)
);
CREATE INDEX IF NOT EXISTS uhm_wd_guesses_round ON public.uhm_wd_guesses (round_id, id);

CREATE TABLE IF NOT EXISTS public.uhm_wd_custom (
  token text PRIMARY KEY,
  chat_id bigint NOT NULL CHECK (chat_id < 0),
  thread_id bigint,
  user_id bigint NOT NULL,
  user_name text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','awaiting','used','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS uhm_wd_custom_user ON public.uhm_wd_custom (user_id, state);

CREATE TABLE IF NOT EXISTS public.uhm_wd_meta (
  key text PRIMARY KEY, value jsonb, updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.uhm_wd_dict ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_stop ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_words ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_guesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_custom ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uhm_wd_meta ENABLE ROW LEVEL SECURITY;

-- Build the guess dictionary from the existing 98k-word Persian lexicon
INSERT INTO public.uhm_wd_dict (key, len)
SELECT DISTINCT k, char_length(k)
FROM (SELECT public.uhm_wd_fold(word) AS k FROM public.uhm_chain_dictionary) s
WHERE public.uhm_wd_is_word(k)
ON CONFLICT DO NOTHING;
