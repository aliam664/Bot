-- Pinned guide v4 (uhm-wordle/guide.ts GUIDE_VERSION = 4): the pinned guides of v1–v3 are
-- edited in place by the wordle tick (uhm_wd_tick_work → upgradeGuide).
create or replace function public.uhm_wd_guides_pending() returns setof public.uhm_group_guides
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select g.* from public.uhm_group_guides g
  where g.guide_version < 4 and g.guide_version >= 1 and g.pinned_message_id is not null
    and (g.sending_until is null or g.sending_until < now())
    and not exists (select 1 from public.uhm_wd_meta m
                    where m.key = 'guide_try:' || g.chat_id and m.updated_at > now() - interval '10 minutes')
$$;
revoke all on function public.uhm_wd_guides_pending() from public, anon, authenticated;
grant execute on function public.uhm_wd_guides_pending() to service_role;
