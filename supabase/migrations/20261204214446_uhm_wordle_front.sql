CREATE OR REPLACE FUNCTION public.uhm_wd_guides_pending()
RETURNS SETOF public.uhm_group_guides
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  SELECT g.* FROM public.uhm_group_guides g
  WHERE g.guide_version < 2 AND g.guide_version >= 1 AND g.pinned_message_id IS NOT NULL
    AND (g.sending_until IS NULL OR g.sending_until < now())
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_meta m
                    WHERE m.key = 'guide_try:' || g.chat_id AND m.updated_at > now() - interval '10 minutes')
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_has_work() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.uhm_wd_rounds WHERE state = 'open')
      OR EXISTS (SELECT 1 FROM public.uhm_wd_series WHERE state = 'open')
      OR EXISTS (SELECT 1 FROM public.uhm_wd_custom WHERE state IN ('pending','awaiting') AND expires_at < now())
      OR EXISTS (SELECT 1 FROM public.uhm_wd_guides_pending())
$$;

CREATE OR REPLACE FUNCTION public.uhm_wd_tick_work() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE
  v_due jsonb;
  v_lad jsonb;
  v_gd jsonb;
BEGIN
  v_due := public.uhm_wd_due();

  SELECT COALESCE(jsonb_agg(s.id), '[]'::jsonb) INTO v_lad
  FROM public.uhm_wd_series s
  WHERE s.state = 'open'
    AND EXISTS (SELECT 1 FROM public.uhm_wd_rounds r
                WHERE r.series_id = s.id AND r.stage = s.stage AND r.state <> 'open'
                  AND r.finished_at < now() - interval '6 seconds')
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_rounds r WHERE r.series_id = s.id AND r.state = 'open');

  UPDATE public.uhm_wd_series s SET state = 'cancelled', finished_at = now()
  WHERE s.state = 'open' AND s.created_at < now() - interval '2 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_rounds r WHERE r.series_id = s.id AND r.stage = s.stage);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('chat_id', g.chat_id, 'message_id', g.pinned_message_id,
                                               'is_pinned', g.is_pinned)), '[]'::jsonb)
  INTO v_gd FROM (SELECT * FROM public.uhm_wd_guides_pending() LIMIT 5) g;

  INSERT INTO public.uhm_wd_meta (key, value, updated_at)
  SELECT 'guide_try:' || (x->>'chat_id'), '{}'::jsonb, now() FROM jsonb_array_elements(v_gd) x
  ON CONFLICT (key) DO UPDATE SET updated_at = now();

  RETURN jsonb_build_object('due', v_due, 'ladders', v_lad, 'guides', v_gd);
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_flag_once(p_key text, p_value jsonb DEFAULT '{}'::jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
BEGIN
  INSERT INTO public.uhm_wd_meta (key, value, updated_at) VALUES (p_key, p_value, now())
  ON CONFLICT (key) DO NOTHING;
  RETURN found;
END $$;

CREATE OR REPLACE FUNCTION public.uhm_wd_flag_clear(p_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
  DELETE FROM public.uhm_wd_meta WHERE key = p_key;
$$;

DO $$
DECLARE f text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN ('uhm_wd_guides_pending','uhm_wd_has_work','uhm_wd_tick_work','uhm_wd_flag_once','uhm_wd_flag_clear')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f); END IF;
  END LOOP;
END $$;
