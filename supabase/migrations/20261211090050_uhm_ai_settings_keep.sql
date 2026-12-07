-- Fix: changing ONE setting in the /ai panel reset the others to their minimum.
--
-- uhm_ai_kb_settings_update / uhm_ai_auto_settings_update clamped every number with
-- coalesce(least(greatest(p_x, lo), hi), current) — but greatest() / least() IGNORE nulls, so
-- an omitted p_x became `lo`, not null, and coalesce never kept the current value. Every
-- toggle (KB on/off, a level, ready answers, strictness, …) therefore set the learning interval
-- to 15 min, idle to 0, AI calls a day to 0, the wait to 0 s and the auto-answer caps to 0
-- (= no automatic answers at all). Same functions, the null test done first.
-- The live values have to be set again once in the panel after this migration.

create or replace function public.uhm_ai_kb_settings_update(
  p_enabled boolean default null, p_chat bigint default null, p_interval integer default null,
  p_idle integer default null, p_auto boolean default null, p_calls integer default null
) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    kb_history_before = case when p_chat is not null and p_chat is distinct from kb_chat then now() else kb_history_before end,
    kb_history_at = case when p_chat is not null and p_chat is distinct from kb_chat then null else kb_history_at end,
    kb_enabled = coalesce(p_enabled, kb_enabled),
    kb_chat = coalesce(p_chat, kb_chat),
    kb_interval_min = case when p_interval is null then kb_interval_min else least(greatest(p_interval, 15), 720) end,
    kb_idle_min = case when p_idle is null then kb_idle_min else least(greatest(p_idle, 0), 120) end,
    kb_auto_approve = coalesce(p_auto, kb_auto_approve),
    kb_daily_calls = case when p_calls is null then kb_daily_calls else least(greatest(p_calls, 0), 500) end,
    updated_at = now()
  where id $$;

create or replace function public.uhm_ai_auto_settings_update(
  p_owner text default null, p_plain text default null, p_quick boolean default null, p_delay integer default null,
  p_strict text default null, p_gap integer default null, p_hour integer default null, p_daily integer default null
) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    auto_owner = case when p_owner in ('off', 'shadow', 'on') then p_owner else auto_owner end,
    auto_plain = case when p_plain in ('off', 'shadow', 'on') then p_plain else auto_plain end,
    auto_quick = coalesce(p_quick, auto_quick),
    auto_delay_sec = case when p_delay is null then auto_delay_sec else least(greatest(p_delay, 0), 600) end,
    auto_strict = case when p_strict in ('normal', 'strict', 'max') then p_strict else auto_strict end,
    auto_user_gap_min = case when p_gap is null then auto_user_gap_min else least(greatest(p_gap, 0), 120) end,
    auto_hour_cap = case when p_hour is null then auto_hour_cap else least(greatest(p_hour, 0), 200) end,
    auto_daily = case when p_daily is null then auto_daily else least(greatest(p_daily, 0), 1000) end,
    updated_at = now()
  where id $$;
