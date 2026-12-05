CREATE OR REPLACE FUNCTION public.uhm_register_game_group_guide_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.chat_id < 0 AND NEW.chat_id <> -999999999999 THEN
    INSERT INTO public.uhm_group_guides (chat_id, guide_version, is_pinned)
    VALUES (NEW.chat_id, 0, false)
    ON CONFLICT (chat_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_register_guide_fun ON public.uhm_fun_rounds;
CREATE TRIGGER trg_register_guide_fun
  AFTER INSERT ON public.uhm_fun_rounds
  FOR EACH ROW EXECUTE FUNCTION public.uhm_register_game_group_guide_trg();

DROP TRIGGER IF EXISTS trg_register_guide_dooz ON public.uhm_dooz_games;
CREATE TRIGGER trg_register_guide_dooz
  AFTER INSERT ON public.uhm_dooz_games
  FOR EACH ROW EXECUTE FUNCTION public.uhm_register_game_group_guide_trg();

DROP TRIGGER IF EXISTS trg_register_guide_race ON public.uhm_race_matches;
CREATE TRIGGER trg_register_guide_race
  AFTER INSERT ON public.uhm_race_matches
  FOR EACH ROW EXECUTE FUNCTION public.uhm_register_game_group_guide_trg();

DROP TRIGGER IF EXISTS trg_register_guide_duels ON public.uhm_duels;
CREATE TRIGGER trg_register_guide_duels
  AFTER INSERT ON public.uhm_duels
  FOR EACH ROW EXECUTE FUNCTION public.uhm_register_game_group_guide_trg();
