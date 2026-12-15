-- uhm-ai-assistant: healthier model order, a one-time photo re-score, /photos beyond the top 10,
-- and safer / livelier stickers.
--
--   * model health  uhm_ai_models.fail_streak counts failures in a row (any success resets it).
--                   A slot that keeps failing rests longer and longer (3 in a row: 15 minutes,
--                   5: 1 hour, 8: 6 hours) and uhm_ai_candidates lists such "shaky" slots after
--                   the healthy ones (seen live: gemini-3.8-flash 0 ok / 20 failed, OpenRouter's
--                   free gemma 1 ok / 174 failed, the free vision model mostly empty answers — they
--                   used up the 25-second budget of the sticker analysis and the second photo judge).
--   * re-score      every photo scored before this migration is judged once more by two judges
--                   (the first days mostly had ONE judge, scores were generous). One photo at a time
--                   by the cron tick, only while the group chat is quiet; the old score is kept in
--                   detail.prev, the bot's score card / analysis are edited in place. When all are
--                   done: a «before → after» report to the bot admins and one short note in the group
--                   (settings.photo_rescore: running → done, so it happens exactly once).
--   * /photos       uhm_ai_photo_page: any page (10 rows) of the weekly or all-time ranking
--                   (buttons «◀️ قبلی · صفحه‌ی X از Y · بعدی ▶️»); photo_top also gives all_photos.
--   * stickers      failed analyses queued again; stickers of switched-off packs are not analysed;
--                   vulgar emoji / pack titles are never "safe" (the «پک کیری» pack is switched off);
--                   the no-repeat window grows with the number of stickers of the tag (with 2
--                   stickers the last one is skipped, not both); «یه استیکر بفرست» (reason 'ask')
--                   skips the member's 40-second cool-down.

-- ─── model health ────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_models add column fail_streak integer not null default 0;

-- Slots that (almost) never worked start as shaky.
update public.uhm_ai_models set fail_streak = least(fail_total, 8)
where fail_total >= 3 and fail_total > 5 * ok_total;

create or replace function public.uhm_ai_candidates(p_limit integer default 6, p_models text default null) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with c as (
    select k.id as key_id, k.provider, m.model, m.rank, m.last_used_at, s.decrypted_secret as secret,
           m.fail_streak >= 3 as shaky,
           row_number() over (partition by k.provider, m.model
                              order by m.fail_streak >= 3, m.last_used_at nulls first, k.id) as nth
    from uhm_ai_keys k
    join uhm_ai_models m on m.key_id = k.id
    join vault.decrypted_secrets s on s.id = k.secret_id
    where k.status = 'active' and m.enabled
      and (k.cooldown_until is null or k.cooldown_until <= now())
      and (m.cooldown_until is null or m.cooldown_until <= now())
      and (p_models is null or m.model ~ p_models)
  )
  select coalesce(jsonb_agg(jsonb_build_object('key_id', key_id, 'provider', provider, 'model', model,
                                               'secret', secret, 'shaky', shaky)
                            order by shaky, rank, last_used_at nulls first, key_id), '[]'::jsonb)
  from (select * from c where nth <= 2 order by shaky, rank, last_used_at nulls first, key_id
        limit least(greatest(coalesce(p_limit, 6), 1), 12)) x $$;

-- Outcome of one provider call (see 20261205130000): + the failure streak and its longer rest.
create or replace function public.uhm_ai_slot_result(
  p_key bigint,
  p_model text,
  p_outcome text,
  p_until timestamptz default null,
  p_reason text default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_was text;
  v_streak int;
  v_rest interval;
begin
  if p_outcome = 'ok' then
    update uhm_ai_models set last_used_at = now(), ok_total = ok_total + 1, fail_streak = 0,
      cooldown_until = null, cooldown_reason = null
    where key_id = p_key and model = p_model;
    update uhm_ai_keys set last_ok_at = now(), ok_total = ok_total + 1, last_error = null where id = p_key;
    return jsonb_build_object('notify', false);
  end if;

  update uhm_ai_keys set fail_total = fail_total + 1, last_error = left(p_reason, 200) where id = p_key;
  update uhm_ai_models set last_used_at = now(), fail_total = fail_total + 1,
    fail_streak = fail_streak + case when p_outcome in ('model_cooldown', 'error', 'key_cooldown') then 1 else 0 end
  where key_id = p_key and model = p_model
  returning fail_streak into v_streak;
  v_rest := case when coalesce(v_streak, 0) >= 8 then interval '6 hours'
                 when coalesce(v_streak, 0) >= 5 then interval '1 hour'
                 when coalesce(v_streak, 0) >= 3 then interval '15 minutes'
                 else interval '0' end;

  if p_outcome in ('model_cooldown', 'error') then
    update uhm_ai_models set cooldown_until = greatest(coalesce(p_until, now() + interval '2 minutes'), now() + v_rest),
      cooldown_reason = left(p_reason, 200)
    where key_id = p_key and model = p_model;
  elsif p_outcome = 'key_cooldown' then
    update uhm_ai_keys set cooldown_until = coalesce(p_until, now() + interval '1 hour'),
      cooldown_reason = left(p_reason, 200)
    where id = p_key;
  elsif p_outcome = 'model_disabled' then
    update uhm_ai_models set enabled = false, cooldown_reason = left(p_reason, 200)
    where key_id = p_key and model = p_model;
  elsif p_outcome = 'invalid' then
    select status into v_was from uhm_ai_keys where id = p_key for update;
    update uhm_ai_keys set status = 'invalid' where id = p_key;
    return jsonb_build_object('notify', coalesce(v_was, '') = 'active');
  end if;
  return jsonb_build_object('notify', false);
end $$;

-- ─── photos: the one-time re-score ───────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column photo_rescore text not null default 'done' check (photo_rescore in ('running', 'done'));

create table public.uhm_ai_photo_rescore (
  photo_id bigint primary key references public.uhm_ai_photos (id) on delete cascade,
  -- todo → taken → done (new score) | kept (judges said it is no showcase / no picture) | failed
  state text not null default 'todo' check (state in ('todo', 'taken', 'done', 'kept', 'failed')),
  tries smallint not null default 0,
  prev_total numeric(4, 1),
  new_total numeric(4, 1),
  taken_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.uhm_ai_photo_rescore enable row level security;
revoke all on table public.uhm_ai_photo_rescore from anon, authenticated;

insert into public.uhm_ai_photo_rescore (photo_id, prev_total)
select id, total from public.uhm_ai_photos where status = 'scored';
update public.uhm_ai_settings set photo_rescore = 'running'
where exists (select 1 from public.uhm_ai_photo_rescore);

-- Due: re-scoring (or its final report) is waiting and nobody chatted with the bot for 90 s.
create or replace function public.uhm_ai_photo_rescore_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_settings where id and photo_rescore = 'running')
     and not exists (select 1 from uhm_ai_chat_log where created_at > now() - interval '90 seconds') $$;

-- The next photo (claimed for 10 minutes; 3 tries, then it keeps its old score). Members first,
-- the excluded test account last. Null: nothing left.
create or replace function public.uhm_ai_photo_rescore_take() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
  v_excl bigint[] := coalesce((select photo_exclude from uhm_ai_settings where id), '{}');
begin
  update uhm_ai_photo_rescore set state = 'failed', done_at = now()
  where tries >= 3 and (state = 'todo' or (state = 'taken' and taken_at < now() - interval '10 minutes'));
  update uhm_ai_photo_rescore r set state = 'taken', tries = r.tries + 1, taken_at = now()
  where r.photo_id = (
    select x.photo_id from uhm_ai_photo_rescore x join uhm_ai_photos p on p.id = x.photo_id
    where (x.state = 'todo' or (x.state = 'taken' and x.taken_at < now() - interval '10 minutes'))
      and x.tries < 3 and p.status = 'scored'
    order by (p.user_id = any(v_excl)), x.tries, p.id
    limit 1 for update of x skip locked)
  returning r.photo_id, r.tries into v;
  if not found then return null; end if;
  return (
    select jsonb_build_object(
      'id', p.id, 'chat_id', p.chat_id, 'user_id', p.user_id, 'name', p.name, 'message_id', p.message_id,
      'file_id', p.file_id, 'path', p.photo_path, 'card_id', p.card_id, 'total', p.total, 'tries', v.tries,
      'excluded', p.user_id = any(v_excl),
      -- the full analysis the bot sent as a reply to its card (the next photo message of the bot)
      'detail_id', case when p.card_id is null then null else (
        select b.message_id from uhm_ai_bot_messages b
        where b.chat_id = p.chat_id and b.kind = 'photo' and b.message_id > p.card_id
          and b.message_id <= p.card_id + 6 and (b.user_id is null or b.user_id = p.user_id)
        order by b.message_id limit 1) end)
    from uhm_ai_photos p where p.id = v.photo_id);
end $$;

-- The new score of a re-scored photo; the old one goes to detail.prev.
create or replace function public.uhm_ai_photo_rescore_save(p_id bigint, p_total numeric, p_scores jsonb,
  p_judges integer, p_detail jsonb default '{}'::jsonb) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  o record;
  v_new numeric;
begin
  select * into o from uhm_ai_photos where id = p_id and status = 'scored' for update;
  if not found then
    update uhm_ai_photo_rescore set state = 'kept', done_at = now() where photo_id = p_id;
    return null;
  end if;
  v_new := least(greatest(round(p_total, 1), 0), 100);
  update uhm_ai_photos set
    total = v_new,
    c_art = round((p_scores->>'art')::numeric, 1), c_quality = round((p_scores->>'quality')::numeric, 1),
    c_realism = round((p_scores->>'realism')::numeric, 1), c_focus = round((p_scores->>'focus')::numeric, 1),
    c_light = round((p_scores->>'light')::numeric, 1), c_composition = round((p_scores->>'composition')::numeric, 1),
    c_color = round((p_scores->>'color')::numeric, 1), c_angle = round((p_scores->>'angle')::numeric, 1),
    c_detail = round((p_scores->>'detail')::numeric, 1), c_mood = round((p_scores->>'mood')::numeric, 1),
    judges = least(greatest(coalesce(p_judges, 1), 0), 9),
    detail = coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('prev', jsonb_build_object(
      'total', o.total, 'judges', o.judges, 'models', o.detail->'models', 'at', o.updated_at,
      'scores', jsonb_build_object('art', o.c_art, 'quality', o.c_quality, 'realism', o.c_realism,
                                   'focus', o.c_focus, 'light', o.c_light, 'composition', o.c_composition,
                                   'color', o.c_color, 'angle', o.c_angle, 'detail', o.c_detail, 'mood', o.c_mood))),
    updated_at = now()
  where id = p_id;
  update uhm_ai_photo_rescore set state = 'done', new_total = v_new, prev_total = coalesce(prev_total, o.total),
    done_at = now()
  where photo_id = p_id;
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'photo_rescored', 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('prev', o.total, 'total', v_new);
end $$;

-- Not this time: p_final → the photo keeps its old score; else it is tried again later
-- (p_free: the judges were all resting — that try does not count).
create or replace function public.uhm_ai_photo_rescore_skip(p_id bigint, p_final boolean default false,
  p_free boolean default false) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_photo_rescore set
    state = case when p_final then 'kept' else 'todo' end,
    tries = case when p_free and not p_final then greatest(tries - 1, 0) else tries end,
    taken_at = null,
    done_at = case when p_final then now() else null end
  where photo_id = p_id and state = 'taken' $$;

-- All photos handled → done (exactly once) and the report: every photo with its old and new score.
create or replace function public.uhm_ai_photo_rescore_finish() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_excl bigint[] := coalesce((select photo_exclude from uhm_ai_settings where id), '{}');
begin
  if exists (select 1 from uhm_ai_photo_rescore r join uhm_ai_photos p on p.id = r.photo_id
             where r.state in ('todo', 'taken') and p.status = 'scored') then
    return null;
  end if;
  update uhm_ai_settings set photo_rescore = 'done', updated_at = now() where id and photo_rescore = 'running';
  if not found then return null; end if;
  return jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(state, n) from (select state, count(*) n from uhm_ai_photo_rescore
                                                                 group by state) x), '{}'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
                        'id', p.id, 'chat_id', p.chat_id, 'user_id', p.user_id, 'name', p.name,
                        'message_id', p.message_id, 'card_id', p.card_id, 'state', r.state,
                        'prev', r.prev_total, 'total', p.total, 'excluded', p.user_id = any(v_excl))
                      order by p.total desc, p.c_art desc, p.c_quality desc, p.id)
                      from uhm_ai_photo_rescore r join uhm_ai_photos p on p.id = r.photo_id
                      where p.status = 'scored'), '[]'::jsonb));
end $$;

-- ─── photos: the whole ranking, page by page ─────────────────────────────────────────
create or replace function public.uhm_ai_photo_page(p_chat bigint, p_scope text default 'week',
  p_page integer default 1, p_size integer default 10) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with r as (select * from uhm_ai_photo_ranked(p_chat, case when p_scope = 'all' then null
                                                            else uhm_ai_week_of(uhm_ai_today()) end)),
  n as (select count(*)::int as total, coalesce(max(people), 0)::int as people from r),
  s as (select least(greatest(coalesce(p_size, 10), 5), 20) as size),
  g as (select greatest(1, ceil(n.total / s.size::numeric))::int as pages from n, s),
  pg as (select least(greatest(coalesce(p_page, 1), 1), g.pages) as page from g)
  select jsonb_build_object(
    'scope', case when p_scope = 'all' then 'all' else 'week' end,
    'page', pg.page, 'pages', g.pages, 'size', s.size, 'total', n.total, 'people', n.people,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('rank', r.rn, 'id', r.id, 'user_id', r.user_id,
                                                          'name', r.name, 'message_id', r.message_id,
                                                          'card_id', r.card_id, 'total', r.total) order by r.rn)
                      from r where r.rn > (pg.page - 1) * s.size and r.rn <= pg.page * s.size), '[]'::jsonb))
  from n, s, g, pg $$;

-- The list (see 20261217090000) + the number of photos of all time (for the «more» button).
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
    'all_photos', (select max(photos) from al),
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

-- ─── stickers ────────────────────────────────────────────────────────────────────────
-- Vulgar by its emoji or its pack title (never sent, whatever the AI says — unless an admin
-- described the sticker himself).
create or replace function public.uhm_ai_sticker_vulgar(p_emoji text, p_title text) returns boolean
  language sql immutable set search_path = public, pg_temp
  as $$
  select coalesce(p_emoji, '') ~ '(🍆|🍑|💦|🖕|👅|🏳.{0,2}🌈)'
      or coalesce(p_title, '') ~* '((^|[^آ-ی])(کیر|کص|جنده|حشری|سکس|پورن|سکسی))|((^|[^آ-ی])کون($|[^آ-ی]))|18\+|🔞|nsfw|porn|\msex|\mdick'
  $$;

update public.uhm_ai_sticker_packs set state = 'disabled'
where name = 'w8d4cdf94331f8b_by_NewPackBot' or uhm_ai_sticker_vulgar(null, title);

update public.uhm_ai_stickers s set state = 'disabled', safe = false, updated_at = now()
where s.note is null and s.state in ('ready', 'new')
  and uhm_ai_sticker_vulgar(s.emoji, (select p.title from public.uhm_ai_sticker_packs p where p.name = s.set_name));

-- the analyses that failed (mostly slow / failing models) get a fresh start
update public.uhm_ai_stickers set state = 'new', tries = 0, next_try_at = now(), updated_at = now()
where state = 'failed' and tag is null;

-- Stickers of a switched-off pack are not analysed (they would never be sent).
create or replace function public.uhm_ai_sticker_learn_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_stickers s where s.state = 'new' and s.next_try_at <= now()
                   and not exists (select 1 from uhm_ai_sticker_packs p where p.name = s.set_name
                                     and p.state = 'disabled')) $$;

create or replace function public.uhm_ai_sticker_take(p_limit integer default 3) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with t as (
    update uhm_ai_stickers s set tries = s.tries + 1, next_try_at = now() + (s.tries + 1) * interval '10 minutes'
    where s.uid in (select x.uid from uhm_ai_stickers x
                    where x.state = 'new' and x.next_try_at <= now()
                      and not exists (select 1 from uhm_ai_sticker_packs p where p.name = x.set_name
                                        and p.state = 'disabled')
                    order by (x.note is not null) desc, (x.source = 'admin') desc, (x.source = 'pack') desc,
                             x.seen desc, x.created_at
                    limit least(greatest(coalesce(p_limit, 3), 1), 10) for update skip locked)
    returning s.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'uid', t.uid, 'file_id', t.file_id, 'thumb_id', t.thumb_id, 'kind', t.kind, 'emoji', t.emoji,
    'set_name', t.set_name, 'pack', (select p.title from uhm_ai_sticker_packs p where p.name = t.set_name),
    'note', t.note, 'contexts', t.contexts, 'locked', t.locked, 'tag', t.tag, 'intensity', t.intensity,
    'tries', t.tries, 'seen', t.seen)), '[]'::jsonb)
  from t $$;

create or replace function public.uhm_ai_sticker_save(p_uid text, p_tag text, p_meaning text, p_use_when text,
  p_avoid text, p_intensity integer, p_safe boolean) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  v_tag text;
  v_safe boolean;
begin
  select * into s from uhm_ai_stickers where uid = p_uid and state = 'new' for update;
  if not found then return false; end if;
  v_tag := coalesce(case when s.locked and s.tag is not null then s.tag end,
                    case when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') then p_tag end,
                    s.tag);
  -- an admin's description vouches for the sticker; vulgar emoji / pack titles never pass otherwise
  v_safe := s.note is not null or (coalesce(p_safe, true) and not uhm_ai_sticker_vulgar(s.emoji,
              (select p.title from uhm_ai_sticker_packs p where p.name = s.set_name)));
  update uhm_ai_stickers set
    tag = v_tag,
    intensity = case when s.locked then s.intensity else least(greatest(coalesce(p_intensity, 1), 1), 3) end,
    meaning = left(coalesce(btrim(p_meaning), ''), 300),
    use_when = left(coalesce(btrim(p_use_when), ''), 300),
    avoid = left(coalesce(btrim(p_avoid), ''), 200),
    safe = v_safe,
    state = case when not v_safe then 'disabled' when v_tag is null then 'failed' else 'ready' end,
    analyzed_seen = seen, tries = 0, updated_at = now()
  where uid = p_uid;
  return true;
end $$;

-- One sticker of the tag for this member (see 20261219090000) — the no-repeat window now grows
-- with the stickers of the tag (60 %, at most 15), and reason 'ask' (the member asked for one)
-- skips the member's 40-second cool-down (the group's is 5 s then).
create or replace function public.uhm_ai_sticker_pick(p_chat bigint, p_user bigint, p_tag text,
  p_reason text default 'chat') returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  v_cap int;
  v_level int;
  v_mocking boolean := p_tag in ('mock', 'lose');
  v_ask boolean := p_reason = 'ask';
  v_n int;
  v_win int;
  v record;
begin
  select * into s from uhm_ai_settings where id;
  if not found or not s.enabled or s.sticker_mode = 'off' or p_chat >= 0
     or p_tag not in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') then
    return null;
  end if;
  v_cap := case s.sticker_mode when 'mild' then 1 when 'medium' then 2 else 3 end;
  v_level := uhm_ai_sticker_mock_level(p_chat, p_user);
  if v_mocking and v_level = 0 then return null; end if;
  if v_level = 0 then v_cap := 1; elsif v_level = 2 then v_cap := least(v_cap + 1, 3); end if;
  -- cool-downs
  if exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat
               and created_at > now() - case when v_ask then interval '5 seconds' else interval '12 seconds' end)
  then
    return null;
  end if;
  if not v_ask and p_user is not null and exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat
                                                    and user_id = p_user
                                                    and created_at > now() - interval '40 seconds') then
    return null;
  end if;
  if p_reason = 'loss' and (
       exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat and reason = 'loss'
                 and created_at > now() - interval '3 minutes')
       or exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat and user_id = p_user and reason = 'loss'
                    and created_at > now() - interval '10 minutes')) then
    return null;
  end if;
  select count(*) into v_n from uhm_ai_stickers st
  left join uhm_ai_sticker_packs pk on pk.name = st.set_name
  where st.state = 'ready' and st.safe and st.tag = p_tag and st.intensity <= v_cap
    and coalesce(pk.state, 'active') = 'active';
  v_win := least(15, floor(v_n * 0.6))::int;
  select st.* into v from uhm_ai_stickers st
  left join uhm_ai_sticker_packs pk on pk.name = st.set_name
  where st.state = 'ready' and st.safe and st.tag = p_tag and st.intensity <= v_cap
    and coalesce(pk.state, 'active') = 'active'
    and st.uid not in (select l.uid from uhm_ai_sticker_log l join uhm_ai_stickers x on x.uid = l.uid
                       where l.chat_id = p_chat and x.tag = p_tag
                       order by l.created_at desc limit v_win)
  order by random() * (1 + least(st.seen, 20) / 5.0 + case when st.note is not null or st.source = 'admin'
                                                            then 2 else 0 end) desc
  limit 1;
  if not found then return null; end if;
  insert into uhm_ai_sticker_log (chat_id, user_id, uid, reason)
  values (p_chat, p_user, v.uid, case when p_reason = 'loss' then 'loss' else 'chat' end);
  update uhm_ai_stickers set uses = uses + 1, last_used_at = now() where uid = v.uid;
  insert into uhm_ai_usage (day, scope, n)
  values (uhm_ai_today(), 'sticker_' || case when p_reason = 'loss' then 'loss' else 'chat' end, 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('uid', v.uid, 'file_id', v.file_id, 'tag', v.tag, 'intensity', v.intensity);
end $$;

-- ─── cron hook: + the re-score ───────────────────────────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due()
      or uhm_ai_remind_due() or uhm_ai_sticker_due() or uhm_ai_photo_rescore_due() $$;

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
