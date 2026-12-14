-- uhm-ai-assistant: a chat partner that knows itself, remembers every member and does things
-- («💬 گپ، رفتار و عکس» in /ai).
--
--   * memory      one row per member (uhm_ai_user_memory, across groups): durable facts the
--                 member shared (car, wheel, favourite game, a problem they had…), the nickname
--                 they like, a short note on how they chat, and counters of their messages
--                 (words / emoji / Finglish) so the bot can mirror the style. Every few chat turns
--                 the function rewrites the profile with one AI call (uhm_ai_memory_turn says when
--                 and gives the recent turns). «چی ازم یادته؟» shows it, «فراموشم کن» deletes it.
--                 memory_mode off: nothing is stored or used.
--   * reminders   «ساعت ۱۰ یادم بنداز …» → uhm_ai_reminders; the cron tick (every minute) tags the
--                 member in the group when it is due. At most 5 waiting per member, 31 days ahead.
--                 remind_mode off: no new reminders (waiting ones still go out).
--   * photos      members in photo_exclude (the test account) stay out of the rankings and the
--                 Friday league points; their photos are still scored.
--   * claim       uhm_ai_chat_claim also gives the member's profile and the live settings the
--                 assistant describes about itself (photo_daily, modes).

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column memory_mode boolean not null default true,
  add column remind_mode boolean not null default true,
  add column photo_exclude bigint[] not null default '{7999822666}';

-- ─── tables ──────────────────────────────────────────────────────────────────────────
create table public.uhm_ai_user_memory (
  user_id bigint primary key,
  name text not null default '' check (length(name) <= 80),
  nick text check (length(nick) <= 30),
  facts jsonb not null default '[]'::jsonb check (jsonb_typeof(facts) = 'array'),
  style text not null default '' check (length(style) <= 300),
  stats jsonb not null default '{}'::jsonb,
  pending integer not null default 0,
  summarized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index uhm_ai_user_memory_age on public.uhm_ai_user_memory (updated_at);

create table public.uhm_ai_reminders (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  thread_id bigint,
  user_id bigint not null,
  name text not null default '' check (length(name) <= 80),
  body text not null check (length(body) between 1 and 300),
  due_at timestamptz not null,
  message_id bigint,
  state text not null default 'pending' check (state in ('pending', 'sent', 'cancelled')),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index uhm_ai_reminders_due on public.uhm_ai_reminders (due_at) where state = 'pending';
create index uhm_ai_reminders_user on public.uhm_ai_reminders (chat_id, user_id, state);

alter table public.uhm_ai_user_memory enable row level security;
alter table public.uhm_ai_reminders enable row level security;
revoke all on table public.uhm_ai_user_memory, public.uhm_ai_reminders from anon, authenticated;

-- ─── memory ──────────────────────────────────────────────────────────────────────────
-- The profile as the chat prompt uses it (null: none, or memory switched off).
create or replace function public.uhm_ai_memory_get(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('nick', m.nick, 'facts', m.facts, 'style', m.style, 'stats', m.stats,
                            'since', m.created_at)
  from uhm_ai_user_memory m, uhm_ai_settings s
  where s.id and s.memory_mode and m.user_id = p_user $$;

-- After every chat reply: counts the member's message (style) and says when the profile should
-- be rewritten (then it also gives the recent turns and claims the rewrite: one at a time).
create or replace function public.uhm_ai_memory_turn(p_chat bigint, p_user bigint, p_name text,
  p_words integer default 0, p_emoji integer default 0, p_latin boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
  v_due boolean;
  v_turns jsonb;
begin
  if not coalesce((select memory_mode from uhm_ai_settings where id), false) or p_user is null then
    return jsonb_build_object('due', false);
  end if;
  insert into uhm_ai_user_memory (user_id, name, stats, pending)
  values (p_user, left(coalesce(p_name, ''), 80),
          jsonb_build_object('msgs', 1, 'words', greatest(coalesce(p_words, 0), 0),
                             'emoji', greatest(coalesce(p_emoji, 0), 0), 'latin', case when p_latin then 1 else 0 end),
          1)
  on conflict (user_id) do update set
    name = case when coalesce(btrim(p_name), '') = '' then uhm_ai_user_memory.name else left(p_name, 80) end,
    stats = (
      with s as (select coalesce((uhm_ai_user_memory.stats->>'msgs')::int, 0) + 1 as msgs,
                        coalesce((uhm_ai_user_memory.stats->>'words')::int, 0) + greatest(coalesce(p_words, 0), 0) as words,
                        coalesce((uhm_ai_user_memory.stats->>'emoji')::int, 0) + greatest(coalesce(p_emoji, 0), 0) as emoji,
                        coalesce((uhm_ai_user_memory.stats->>'latin')::int, 0) + case when p_latin then 1 else 0 end
                          as latin)
      -- the newest ~200 messages count: older habits fade
      select case when s.msgs > 200
                  then jsonb_build_object('msgs', s.msgs / 2, 'words', s.words / 2, 'emoji', s.emoji / 2,
                                          'latin', s.latin / 2)
                  else jsonb_build_object('msgs', s.msgs, 'words', s.words, 'emoji', s.emoji, 'latin', s.latin)
             end from s),
    pending = uhm_ai_user_memory.pending + 1,
    updated_at = now()
  returning * into v;
  v_due := v.pending >= 6 or (v.pending >= 3 and v.summarized_at is null);
  if not v_due then return jsonb_build_object('due', false); end if;
  update uhm_ai_user_memory set pending = 0, summarized_at = now() where user_id = p_user;
  select coalesce(jsonb_agg(jsonb_build_object('role', t.role, 'text', t.body) order by t.id), '[]'::jsonb)
    into v_turns
  from (select id, role, body from uhm_ai_chat_log
        where chat_id = p_chat and user_id = p_user and state = 'done' and body <> ''
        order by id desc limit 16) t;
  return jsonb_build_object('due', true, 'turns', v_turns,
    'profile', jsonb_build_object('nick', v.nick, 'facts', v.facts, 'style', v.style));
end $$;

-- The rewritten profile (null nick = keep it, '' = none).
create or replace function public.uhm_ai_memory_save(p_user bigint, p_facts jsonb, p_style text,
  p_nick text default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_user_memory set
    facts = coalesce((select jsonb_agg(left(btrim(x), 120)) from (
              select x from jsonb_array_elements_text(case when jsonb_typeof(p_facts) = 'array' then p_facts
                                                            else '[]'::jsonb end) x
              where btrim(x) <> '' limit 15) f), '[]'::jsonb),
    style = left(coalesce(btrim(p_style), style), 300),
    nick = case when p_nick is null then nick else nullif(left(btrim(p_nick), 30), '') end,
    updated_at = now()
  where user_id = p_user and (select memory_mode from uhm_ai_settings where id) $$;

-- «یادت باشه …»: one fact at once (the newest 15 stay).
create or replace function public.uhm_ai_memory_add(p_user bigint, p_name text, p_fact text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_fact text := left(btrim(coalesce(p_fact, '')), 120);
begin
  if v_fact = '' or not coalesce((select memory_mode from uhm_ai_settings where id), false) then return false; end if;
  insert into uhm_ai_user_memory (user_id, name, facts) values (p_user, left(coalesce(p_name, ''), 80), '[]'::jsonb)
  on conflict (user_id) do nothing;
  update uhm_ai_user_memory set
    facts = (select coalesce(jsonb_agg(x order by n), '[]'::jsonb) from (
               select x, n from jsonb_array_elements_text(facts || to_jsonb(v_fact)) with ordinality as e(x, n)
               where x <> v_fact or n = jsonb_array_length(facts) + 1
               order by n desc limit 15) k),
    updated_at = now()
  where user_id = p_user;
  return true;
end $$;

-- The nickname the member asked for (null / '' = none).
create or replace function public.uhm_ai_memory_nick(p_user bigint, p_name text, p_nick text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if not coalesce((select memory_mode from uhm_ai_settings where id), false) then return false; end if;
  insert into uhm_ai_user_memory (user_id, name, nick)
  values (p_user, left(coalesce(p_name, ''), 80), nullif(left(btrim(coalesce(p_nick, '')), 30), ''))
  on conflict (user_id) do update set nick = excluded.nick, updated_at = now();
  return true;
end $$;

-- «فراموشم کن»
create or replace function public.uhm_ai_memory_forget(p_user bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  delete from uhm_ai_user_memory where user_id = p_user;
  return found;
end $$;

-- Panel: every profile deleted.
create or replace function public.uhm_ai_memory_wipe() returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n int;
begin
  delete from uhm_ai_user_memory where true;
  get diagnostics n = row_count;
  return n;
end $$;

-- ─── reminders ───────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_remind_add(p_chat bigint, p_thread bigint, p_user bigint, p_name text,
  p_body text, p_due timestamptz, p_message bigint default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_id bigint;
  v_n int;
begin
  if not coalesce((select enabled and remind_mode from uhm_ai_settings where id), false) then
    return jsonb_build_object('ok', false, 'reason', 'off');
  end if;
  if p_chat >= 0 or p_user is null or coalesce(btrim(p_body), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  if p_due is null or p_due < now() + interval '30 seconds' or p_due > now() + interval '31 days' then
    return jsonb_build_object('ok', false, 'reason', 'time');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('uhm_ai_remind:' || p_chat || ':' || p_user, 0));
  select count(*) into v_n from uhm_ai_reminders where chat_id = p_chat and user_id = p_user and state = 'pending';
  if v_n >= 5 then return jsonb_build_object('ok', false, 'reason', 'limit', 'limit', 5); end if;
  insert into uhm_ai_reminders (chat_id, thread_id, user_id, name, body, due_at, message_id)
  values (p_chat, p_thread, p_user, left(coalesce(p_name, ''), 80), left(btrim(p_body), 300), p_due, p_message)
  returning id into v_id;
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'remind_add', 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('ok', true, 'id', v_id, 'due_at', p_due, 'count', v_n + 1);
end $$;

create or replace function public.uhm_ai_remind_list(p_chat bigint, p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'body', body, 'due_at', due_at) order by due_at), '[]'::jsonb)
  from uhm_ai_reminders where chat_id = p_chat and user_id = p_user and state = 'pending' $$;

-- One reminder (p_id) or all of the member's waiting reminders (p_id null).
create or replace function public.uhm_ai_remind_cancel(p_chat bigint, p_user bigint, p_id bigint default null)
  returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n int;
begin
  update uhm_ai_reminders set state = 'cancelled'
  where chat_id = p_chat and user_id = p_user and state = 'pending' and (p_id is null or id = p_id);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.uhm_ai_remind_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (select 1 from uhm_ai_reminders where state = 'pending' and due_at <= now()) $$;

-- The cron tick takes the due reminders (each exactly once).
create or replace function public.uhm_ai_remind_take(p_limit integer default 30) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with t as (
    update uhm_ai_reminders set state = 'sent', sent_at = now()
    where id in (select id from uhm_ai_reminders where state = 'pending' and due_at <= now()
                 order by due_at limit least(greatest(coalesce(p_limit, 30), 1), 100) for update skip locked)
    returning *
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'chat_id', chat_id, 'thread_id', thread_id,
                                               'user_id', user_id, 'name', name, 'body', body, 'due_at', due_at,
                                               'created_at', created_at, 'message_id', message_id)
                            order by due_at), '[]'::jsonb)
  from t $$;

-- ─── chat claim: + the profile and the live settings ─────────────────────────────────
create or replace function public.uhm_ai_chat_claim(p_id bigint, p_unlimited boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  r record;
  s record;
  v_mem jsonb;
  v_texts jsonb;
  v_last bigint;
  v_from timestamptz := (uhm_ai_today()::timestamp at time zone 'Asia/Tehran');
  v_user int;
  v_group int;
  v_reason text;
  v_limit int;
begin
  select * into r from uhm_ai_chat_log where id = p_id and state = 'pending' and role = 'user' for update;
  if not found then return null; end if;
  if exists (select 1 from uhm_ai_chat_log where chat_id = r.chat_id and user_id = r.user_id and role = 'user'
               and state = 'pending' and id > p_id) then
    return null;
  end if;
  select * into s from uhm_ai_settings where id;
  -- memory first (only finished turns of the last 45 minutes)
  select coalesce(jsonb_agg(jsonb_build_object('role', m.role, 'text', m.body) order by m.id), '[]'::jsonb) into v_mem
  from (select id, role, body from uhm_ai_chat_log
        where chat_id = r.chat_id and user_id = r.user_id and state = 'done' and body <> ''
          and created_at > now() - interval '45 minutes'
        order by id desc limit 10) m;
  with p as (
    update uhm_ai_chat_log set state = 'done'
    where chat_id = r.chat_id and user_id = r.user_id and role = 'user' and state = 'pending'
    returning id, body, message_id, created_at
  )
  select coalesce(jsonb_agg(p.body order by p.id) filter (where p.created_at > now() - interval '30 seconds'
                                                            and p.body <> ''), '[]'::jsonb),
         max(p.message_id)
    into v_texts, v_last from p;
  select count(*) into v_user from uhm_ai_chat_log
  where chat_id = r.chat_id and user_id = r.user_id and role = 'bot' and created_at >= v_from;
  select count(*) into v_group from uhm_ai_chat_log
  where chat_id = r.chat_id and role = 'bot' and created_at >= v_from;
  if not coalesce(p_unlimited, false) and v_user >= s.chat_user_daily then
    v_reason := 'user_daily'; v_limit := s.chat_user_daily;
  elsif not coalesce(p_unlimited, false) and v_group >= s.chat_group_daily then
    v_reason := 'group_daily'; v_limit := s.chat_group_daily;
  end if;
  return jsonb_build_object(
    'ok', v_reason is null, 'reason', v_reason, 'limit', v_limit,
    -- the first refused turn of the day gets one friendly notice, later ones silence
    'notice', v_reason is not null and not exists (
      select 1 from uhm_ai_usage where day = uhm_ai_today() and scope = 'chat_cap_' || r.chat_id || '_' ||
        case when v_reason = 'user_daily' then r.user_id::text else 'g' end),
    'chat_id', r.chat_id, 'user_id', r.user_id, 'message_id', coalesce(v_last, r.message_id),
    'texts', v_texts, 'memory', v_mem,
    'mod', s.mod_mode, 'keep', s.chat_keep_min,
    'profile', uhm_ai_memory_get(r.user_id),
    'reminders', (select count(*) from uhm_ai_reminders where chat_id = r.chat_id and user_id = r.user_id
                    and state = 'pending'),
    'live', jsonb_build_object('photo', s.photo_mode, 'photo_daily', s.photo_daily, 'memory', s.memory_mode,
                               'remind', s.remind_mode, 'mod', s.mod_mode, 'keep', s.chat_keep_min));
end $$;

-- ─── photos: the excluded members stay out of the rankings ───────────────────────────
create or replace function public.uhm_ai_photo_ranked(p_chat bigint, p_week date default null)
  returns table (rn bigint, id bigint, user_id bigint, name text, message_id bigint, card_id bigint, file_id text,
                 photo_path text, total numeric, people bigint, photos bigint)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with e as (
    select p.* from uhm_ai_photos p
    where p.chat_id = p_chat and p.status = 'scored' and (p_week is null or p.week_start = p_week)
      and not p.user_id = any(coalesce((select s.photo_exclude from uhm_ai_settings s where s.id), '{}'))
  )
  select row_number() over (order by e.total desc, e.c_art desc, e.c_quality desc, e.c_realism desc, e.c_focus desc,
                                     e.created_at),
         e.id, e.user_id, e.name, e.message_id, e.card_id, e.file_id, e.photo_path, e.total,
         (select count(distinct x.user_id) from e x), count(*) over ()
  from e $$;

create or replace function public.uhm_ai_photo_people(p_chat bigint, p_week date default null)
  returns table (rn bigint, id bigint, user_id bigint, name text, message_id bigint, card_id bigint, file_id text,
                 photo_path text, total numeric, people bigint)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with best as (
    select distinct on (p.user_id) p.*
    from uhm_ai_photos p
    where p.chat_id = p_chat and p.status = 'scored' and (p_week is null or p.week_start = p_week)
      and not p.user_id = any(coalesce((select s.photo_exclude from uhm_ai_settings s where s.id), '{}'))
    order by p.user_id, p.total desc, p.c_art desc, p.c_quality desc, p.c_realism desc, p.c_focus desc, p.created_at
  )
  select row_number() over (order by b.total desc, b.c_art desc, b.c_quality desc, b.c_realism desc, b.c_focus desc,
                                     b.created_at),
         b.id, b.user_id, b.name, b.message_id, b.card_id, b.file_id, b.photo_path, b.total, count(*) over ()
  from best b $$;

-- ─── panel ───────────────────────────────────────────────────────────────────────────
drop function public.uhm_ai_chat_settings_update(text, integer, integer, integer, text, boolean, integer);
create function public.uhm_ai_chat_settings_update(
  p_chat_mode text default null, p_user_daily integer default null, p_group_daily integer default null,
  p_keep integer default null, p_mod text default null, p_photo boolean default null,
  p_photo_daily integer default null, p_memory boolean default null, p_remind boolean default null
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
    memory_mode = coalesce(p_memory, memory_mode),
    remind_mode = coalesce(p_remind, remind_mode),
    updated_at = now()
  where id $$;

create or replace function public.uhm_ai_chat_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'chat', chat_mode, 'user_daily', chat_user_daily,
                   'group_daily', chat_group_daily, 'keep', chat_keep_min, 'mod', mod_mode, 'photo', photo_mode,
                   'photo_daily', photo_daily, 'memory', memory_mode, 'remind', remind_mode)
                 from uhm_ai_settings where id),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and (scope like 'chat\_%' or scope like 'mod\_%'
                                                       or scope like 'photo\_%' or scope like 'remind\_%'
                                                       or scope like 'memory\_%' or scope like 'act\_%')
                         and scope not like 'chat\_cap\_%'), '{}'::jsonb),
    'people', (select count(distinct user_id) from uhm_ai_chat_log
               where role = 'user' and created_at >= (uhm_ai_today()::timestamp at time zone 'Asia/Tehran')),
    'memories', (select count(*) from uhm_ai_user_memory),
    'reminders', (select count(*) from uhm_ai_reminders where state = 'pending'),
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

-- ─── cron hooks / cleanup ────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due()
      or uhm_ai_remind_due() $$;

create or replace function public.uhm_ai_maintain() returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  delete from uhm_ai_cache where created_at < now() - interval '14 days';
  delete from uhm_ai_usage where day < uhm_ai_today() - 35;
  delete from uhm_ai_last_ask where asked_at < now() - interval '1 day';
  delete from uhm_ai_sessions where expires_at < now();
  delete from uhm_ai_waitlist where created_at < now() - interval '24 hours';
  delete from uhm_ai_kb_inbox where processed_at < now() - interval '48 hours'
                                 or received_at < now() - interval '7 days';
  delete from uhm_ai_kb_unanswered where last_at < now() - interval '30 days';
  delete from uhm_ai_kb_cards where status = 'rejected' and updated_at < now() - interval '30 days';
  update uhm_ai_auto_queue set body = '', answer = null where created_at < now() - interval '3 days' and body <> '';
  delete from uhm_ai_auto_queue where created_at < now() - interval '14 days';
  delete from uhm_ai_chat_log where created_at < now() - interval '2 days';
  delete from uhm_ai_bot_messages where created_at < now() - interval '30 days';
  delete from uhm_ai_offenses where created_at < now() - interval '90 days';
  update uhm_ai_offenses set body = '' where created_at < now() - interval '14 days' and body <> '';
  delete from uhm_ai_photos where status = 'pending' and created_at < now() - interval '1 hour';
  delete from uhm_ai_photo_weeks where week_start < uhm_ai_today() - 400;
  delete from uhm_ai_reminders where state <> 'pending' and created_at < now() - interval '7 days';
  delete from uhm_ai_user_memory where updated_at < now() - interval '180 days' $$;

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
