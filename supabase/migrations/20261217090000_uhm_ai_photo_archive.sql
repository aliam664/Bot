-- Photo contest, round 2 (requested after the first week):
--   * every member may send photo_daily (default 3) photos a day; bot admins stay unlimited
--     (extra = true). The unique one-a-day index is replaced by a locked count in photo_take.
--   * the ranking lists EVERY photo (a member can appear several times); the Friday league
--     points still go to three different members (their best photo of the week).
--   * the bot keeps its own copy: the photo is stored in the private bucket «uhm-ai-photos»
--     (photo_path) and the score card the bot posts (the photo + the score, never deleted) is
--     remembered (card_id) — links in the list point to that card, so the photo stays
--     visible even when the member deletes the original message.

-- ─── storage ─────────────────────────────────────────────────────────────────────────
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('uhm-ai-photos', 'uhm-ai-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
  end if;
end $$;

-- ─── columns ─────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column photo_daily integer not null default 3 check (photo_daily between 1 and 20);

alter table public.uhm_ai_photos
  add column photo_path text check (length(photo_path) <= 300),
  add column card_id bigint;

drop index public.uhm_ai_photos_daily;
create index uhm_ai_photos_daily on public.uhm_ai_photos (chat_id, user_id, day)
  where status in ('pending', 'scored');

-- ─── reserving a photo ───────────────────────────────────────────────────────────────
-- {ok, id, left} or {ok:false, reason: off | dup | daily | group}. 'daily' carries the limit,
-- today's count, whether one is still being judged and the last photo of today.
create or replace function public.uhm_ai_photo_take(p_chat bigint, p_user bigint, p_name text, p_message bigint,
  p_file text, p_uid text, p_unlimited boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_limit int;
  v_day date := uhm_ai_today();
  v_extra boolean := coalesce(p_unlimited, false);
  v_count int := 0;
  d record;
  v_id bigint;
begin
  select enabled and photo_mode, photo_daily into v_on, v_limit from uhm_ai_settings where id;
  if not coalesce(v_on, false) or p_chat >= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
  if coalesce(p_uid, '') <> '' then
    select id, user_id, name, message_id, card_id, total into d from uhm_ai_photos
    where chat_id = p_chat and file_uid = p_uid and status = 'scored' order by id limit 1;
    if found then
      return jsonb_build_object('ok', false, 'reason', 'dup', 'id', d.id, 'user_id', d.user_id, 'name', d.name,
                                'message_id', coalesce(d.card_id, d.message_id), 'total', d.total);
    end if;
  end if;
  -- one member at a time (two photos sent together must not both pass the count)
  perform pg_advisory_xact_lock(hashtextextended('uhm_ai_photo:' || p_chat || ':' || p_user, 0));
  delete from uhm_ai_photos where chat_id = p_chat and user_id = p_user and status = 'pending'
                             and created_at < now() - interval '5 minutes';
  if not v_extra then
    select count(*) into v_count from uhm_ai_photos
    where chat_id = p_chat and user_id = p_user and day = v_day and status in ('pending', 'scored') and not extra;
    if v_count >= v_limit then
      select message_id, card_id, total into d from uhm_ai_photos
      where chat_id = p_chat and user_id = p_user and day = v_day and status in ('pending', 'scored') and not extra
      order by id desc limit 1;
      return jsonb_build_object('ok', false, 'reason', 'daily', 'limit', v_limit, 'count', v_count,
        'message_id', coalesce(d.card_id, d.message_id), 'total', d.total,
        'pending', exists (select 1 from uhm_ai_photos where chat_id = p_chat and user_id = p_user and day = v_day
                                                          and status = 'pending' and not extra));
    end if;
    if (select count(*) from uhm_ai_photos where chat_id = p_chat and day = v_day and status in ('pending', 'scored'))
       >= 150 then
      return jsonb_build_object('ok', false, 'reason', 'group');
    end if;
  end if;
  insert into uhm_ai_photos (chat_id, user_id, name, message_id, file_id, file_uid, day, week_start, extra)
  values (p_chat, p_user, left(coalesce(p_name, ''), 80), p_message, left(coalesce(p_file, ''), 300),
          left(coalesce(p_uid, ''), 120), v_day, uhm_ai_week_of(v_day), v_extra)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id,
                            'left', case when v_extra then null else v_limit - v_count - 1 end);
end $$;

-- The stored copy and the bot's score card of a photo.
create or replace function public.uhm_ai_photo_media(p_id bigint, p_path text default null, p_card bigint default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_photos set photo_path = coalesce(left(p_path, 300), photo_path), card_id = coalesce(p_card, card_id),
                           updated_at = now()
  where id = p_id $$;

-- One photo (panel «🖼»): the file id, the stored copy and where it was posted.
create or replace function public.uhm_ai_photo_get(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', id, 'chat_id', chat_id, 'user_id', user_id, 'name', name, 'message_id', message_id,
                            'card_id', card_id, 'file_id', file_id, 'path', photo_path, 'total', total,
                            'status', status, 'day', day)
  from uhm_ai_photos where id = p_id $$;

-- ─── ranking ─────────────────────────────────────────────────────────────────────────
-- Every scored photo of a group in a week (null = all time), ranked; ties: art → quality →
-- realism → focus → earlier. people = members with a photo, photos = photos in the list.
drop function public.uhm_ai_photo_ranked(bigint, date);
create function public.uhm_ai_photo_ranked(p_chat bigint, p_week date default null)
  returns table (rn bigint, id bigint, user_id bigint, name text, message_id bigint, card_id bigint, file_id text,
                 photo_path text, total numeric, people bigint, photos bigint)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with e as (
    select p.* from uhm_ai_photos p
    where p.chat_id = p_chat and p.status = 'scored' and (p_week is null or p.week_start = p_week)
  )
  select row_number() over (order by e.total desc, e.c_art desc, e.c_quality desc, e.c_realism desc, e.c_focus desc,
                                     e.created_at),
         e.id, e.user_id, e.name, e.message_id, e.card_id, e.file_id, e.photo_path, e.total,
         (select count(distinct x.user_id) from e x), count(*) over ()
  from e $$;

-- The best photo of every member (for the league points: three different members).
create or replace function public.uhm_ai_photo_people(p_chat bigint, p_week date default null)
  returns table (rn bigint, id bigint, user_id bigint, name text, message_id bigint, card_id bigint, file_id text,
                 photo_path text, total numeric, people bigint)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with best as (
    select distinct on (p.user_id) p.*
    from uhm_ai_photos p
    where p.chat_id = p_chat and p.status = 'scored' and (p_week is null or p.week_start = p_week)
    order by p.user_id, p.total desc, p.c_art desc, p.c_quality desc, p.c_realism desc, p.c_focus desc, p.created_at
  )
  select row_number() over (order by b.total desc, b.c_art desc, b.c_quality desc, b.c_realism desc, b.c_focus desc,
                                     b.created_at),
         b.id, b.user_id, b.name, b.message_id, b.card_id, b.file_id, b.photo_path, b.total, count(*) over ()
  from best b $$;

-- Stores the scores; returns the rank of THIS photo (week / all time) and today's room.
create or replace function public.uhm_ai_photo_save(p_id bigint, p_total numeric, p_scores jsonb, p_judges integer,
  p_detail jsonb default '{}'::jsonb) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
  w record;
  a record;
  c numeric := 0;
  v_today int;
  v_limit int;
begin
  update uhm_ai_photos set status = 'scored',
    total = least(greatest(round(p_total, 1), 0), 100),
    c_art = round((p_scores->>'art')::numeric, 1), c_quality = round((p_scores->>'quality')::numeric, 1),
    c_realism = round((p_scores->>'realism')::numeric, 1), c_focus = round((p_scores->>'focus')::numeric, 1),
    c_light = round((p_scores->>'light')::numeric, 1), c_composition = round((p_scores->>'composition')::numeric, 1),
    c_color = round((p_scores->>'color')::numeric, 1), c_angle = round((p_scores->>'angle')::numeric, 1),
    c_detail = round((p_scores->>'detail')::numeric, 1), c_mood = round((p_scores->>'mood')::numeric, 1),
    judges = least(greatest(coalesce(p_judges, 1), 0), 9), detail = coalesce(p_detail, '{}'::jsonb), updated_at = now()
  where id = p_id and status = 'pending'
  returning * into v;
  if not found then return null; end if;
  select r.rn, r.photos, r.people into w from uhm_ai_photo_ranked(v.chat_id, v.week_start) r where r.id = p_id;
  select r.rn, r.photos into a from uhm_ai_photo_ranked(v.chat_id, null) r where r.id = p_id;
  select count(*) into c from uhm_ai_photos where chat_id = v.chat_id and user_id = v.user_id and status = 'scored';
  select count(*) into v_today from uhm_ai_photos
  where chat_id = v.chat_id and user_id = v.user_id and day = v.day and status in ('pending', 'scored') and not extra;
  select photo_daily into v_limit from uhm_ai_settings where id;
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'photo_scored', 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('week_rank', w.rn, 'week_photos', w.photos, 'week_people', w.people,
                            'all_rank', a.rn, 'all_photos', a.photos, 'count', c,
                            'left', case when v.extra then null else greatest(v_limit - v_today, 0) end,
                            'limit', v_limit, 'extra', v.extra);
end $$;

-- The list: weekly top 10 and all-time top 10 photos, and the member's own photos.
create or replace function public.uhm_ai_photo_top(p_chat bigint, p_user bigint default null) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with wk as (select * from uhm_ai_photo_ranked(p_chat, uhm_ai_week_of(uhm_ai_today()))),
  al as (select * from uhm_ai_photo_ranked(p_chat, null)),
  lim as (select photo_daily from uhm_ai_settings where id)
  select jsonb_build_object(
    'week', coalesce((select jsonb_agg(jsonb_build_object('rank', rn, 'id', id, 'user_id', user_id, 'name', name,
                                                          'message_id', message_id, 'card_id', card_id, 'total', total)
                                       order by rn)
                      from wk where rn <= 10), '[]'::jsonb),
    'week_photos', (select max(photos) from wk),
    'week_people', (select max(people) from wk),
    'all', coalesce((select jsonb_agg(jsonb_build_object('rank', rn, 'id', id, 'user_id', user_id, 'name', name,
                                                         'message_id', message_id, 'card_id', card_id, 'total', total)
                                      order by rn)
                     from al where rn <= 10), '[]'::jsonb),
    'limit', (select photo_daily from lim),
    'mine', case when p_user is null then null else jsonb_build_object(
      'count', (select count(*) from uhm_ai_photos where chat_id = p_chat and user_id = p_user and status = 'scored'),
      'week_rank', (select min(rn) from wk where user_id = p_user),
      'week_count', (select count(*) from wk where user_id = p_user),
      'week_photos', (select max(photos) from wk),
      'all_rank', (select min(rn) from al where user_id = p_user),
      'best', (select jsonb_build_object('total', total, 'message_id', message_id, 'card_id', card_id)
               from al where user_id = p_user order by rn limit 1),
      'today', (select count(*) from uhm_ai_photos where chat_id = p_chat and user_id = p_user
                  and day = uhm_ai_today() and status = 'scored' and not extra),
      'limit', (select photo_daily from lim)) end) $$;

-- An admin removes an entry: by id, or by a link to the member's message OR the bot's card.
create or replace function public.uhm_ai_photo_remove(p_id bigint default null, p_chat bigint default null,
  p_message bigint default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
begin
  update uhm_ai_photos set status = 'removed', updated_at = now()
  where id = (select p.id from uhm_ai_photos p
              where p.status = 'scored'
                and ((p_id is not null and p.id = p_id)
                     or (p_id is null and p.chat_id = p_chat and (p.message_id = p_message or p.card_id = p_message)))
              order by p.id limit 1)
  returning * into v;
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'id', v.id, 'chat_id', v.chat_id, 'user_id', v.user_id, 'name', v.name,
                            'total', v.total, 'card_id', v.card_id);
end $$;

-- Friday night: the top 3 members of the league week (+10 / +6 / +3), once.
create or replace function public.uhm_ai_photo_week_claim() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_week date := uhm_ai_week_of(uhm_ai_today());
  c bigint;
  t record;
  v_top jsonb;
  v_out jsonb := '[]'::jsonb;
  v_pts int[] := array[10, 6, 3];
begin
  if not uhm_ai_photo_week_due() then return v_out; end if;
  for c in select distinct p.chat_id from uhm_ai_photos p
           where p.status = 'scored' and p.week_start = v_week
             and not exists (select 1 from uhm_ai_photo_weeks w where w.chat_id = p.chat_id and w.week_start = v_week)
  loop
    insert into uhm_ai_photo_weeks (chat_id, week_start) values (c, v_week) on conflict do nothing;
    if not found then continue; end if;
    v_top := '[]'::jsonb;
    for t in select * from uhm_ai_photo_people(c, v_week) where rn <= 3 order by rn loop
      begin
        insert into uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        values (c, t.user_id, coalesce(nullif(btrim(t.name), ''), 'بازیکن'), 'photo', t.id, 'week:' || v_week,
                v_pts[t.rn])
        on conflict do nothing;
      exception when others then null; -- the announcement still goes out
      end;
      v_top := v_top || jsonb_build_object('rank', t.rn, 'id', t.id, 'user_id', t.user_id, 'name', t.name,
                                           'message_id', t.message_id, 'card_id', t.card_id, 'file_id', t.file_id,
                                           'path', t.photo_path, 'total', t.total, 'points', v_pts[t.rn]);
    end loop;
    update uhm_ai_photo_weeks set winners = v_top where chat_id = c and week_start = v_week;
    v_out := v_out || jsonb_build_object('chat_id', c, 'week', v_week,
      'people', (select max(people) from uhm_ai_photo_people(c, v_week)),
      'photos', (select max(photos) from uhm_ai_photo_ranked(c, v_week)), 'top', v_top);
  end loop;
  return v_out;
end $$;

-- ─── panel ───────────────────────────────────────────────────────────────────────────
drop function public.uhm_ai_chat_settings_update(text, integer, integer, integer, text, boolean);
create function public.uhm_ai_chat_settings_update(
  p_chat_mode text default null, p_user_daily integer default null, p_group_daily integer default null,
  p_keep integer default null, p_mod text default null, p_photo boolean default null,
  p_photo_daily integer default null
) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    chat_mode = case when p_chat_mode in ('off', 'on') then p_chat_mode else chat_mode end,
    chat_user_daily = case when p_user_daily is null then chat_user_daily else least(greatest(p_user_daily, 0), 5000) end,
    chat_group_daily = case when p_group_daily is null then chat_group_daily
                            else least(greatest(p_group_daily, 0), 50000) end,
    chat_keep_min = case when p_keep is null then chat_keep_min else least(greatest(p_keep, 1), 1440) end,
    mod_mode = case when p_mod in ('off', 'warn', 'on') then p_mod else mod_mode end,
    photo_mode = coalesce(p_photo, photo_mode),
    photo_daily = case when p_photo_daily is null then photo_daily else least(greatest(p_photo_daily, 1), 20) end,
    updated_at = now()
  where id $$;

create or replace function public.uhm_ai_chat_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'chat', chat_mode, 'user_daily', chat_user_daily,
                   'group_daily', chat_group_daily, 'keep', chat_keep_min, 'mod', mod_mode, 'photo', photo_mode,
                   'photo_daily', photo_daily)
                 from uhm_ai_settings where id),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and (scope like 'chat\_%' or scope like 'mod\_%'
                                                       or scope like 'photo\_%')
                         and scope not like 'chat\_cap\_%'), '{}'::jsonb),
    'people', (select count(distinct user_id) from uhm_ai_chat_log
               where role = 'user' and created_at >= (uhm_ai_today()::timestamp at time zone 'Asia/Tehran')),
    'offenses', coalesce((select jsonb_agg(jsonb_build_object('at', o.created_at, 'name', o.name, 'level', o.level,
                                                              'reason', o.reason, 'action', o.action)
                                           order by o.created_at desc)
                          from (select * from uhm_ai_offenses order by created_at desc limit 6) o), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'at', p.created_at, 'name', p.name,
                                                            'total', p.total, 'chat_id', p.chat_id,
                                                            'message_id', p.message_id, 'card_id', p.card_id,
                                                            'saved', p.photo_path is not null)
                                         order by p.created_at desc)
                        from (select * from uhm_ai_photos where status = 'scored'
                              order by created_at desc limit 8) p), '[]'::jsonb)
  ) $$;

-- ─── grants: service_role only ───────────────────────────────────────────────────────
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'uhm\_ai\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
