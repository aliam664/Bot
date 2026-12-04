CREATE OR REPLACE FUNCTION public.uhm_wd_clean(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog AS $$
  SELECT regexp_replace(regexp_replace(
    translate(normalize(btrim(p), NFC), 'يىكۀةھـ', 'ییکههه'),
    '[\u064B-\u065F\u0670\u06D6-\u06ED\u200B\u200D-\u200F\u2066-\u2069]', '', 'g'),
    '\u200C+', E'\u200C', 'g')
$$;
CREATE OR REPLACE FUNCTION public.uhm_wd_fold(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog, public AS $$
  SELECT translate(replace(public.uhm_wd_clean(p), E'\u200C', ''), 'آأإٱؤ', 'ااااو')
$$;
