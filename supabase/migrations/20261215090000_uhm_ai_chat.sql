-- uhm-ai-assistant: chat without gaps, behaviour (moderation), photo scoring + ranking, and
-- the automatic-answer improvements («💬 گپ، رفتار و عکس» in /ai).
--
--   * chat        a tag of @UHM009_BOT or a reply to ANY message the assistant sent
--                 (uhm_ai_bot_messages) is a chat turn: no question words needed, no gap, not
--                 cached, not counted against the 5 questions a day. Hidden caps a day per user /
--                 group (chat_user_daily / chat_group_daily). One user's messages within 1.5 s are
--                 merged (uhm_ai_chat_push → wait → uhm_ai_chat_claim). Memory: the last 10 turns
--                 of the user in that group within 45 minutes (uhm_ai_chat_log, kept 2 days).
--   * behaviour   offences against the bot (only when the member talks to the bot) are logged in
--                 uhm_ai_offenses; the function warns once, then mutes for 32 s (verified).
--                 mod_mode: off / warn (never mute) / on.
--   * photos      a photo + tag / reply + «نمره بده» is scored out of 100 (10 criteria × 10,
--                 0.1 precision) by 2–3 AI judges. One scored photo per member per day
--                 (Tehran). Weekly top 10, all-time top 10 (best photo per member counts), and
--                 on Friday night the top 3 of the league week get +10 / +6 / +3 league points
--                 (uhm_score_events game_kind 'photo').
--   * auto        photos are queued for the automatic answers too (photo_file); the context
--                 gives the replies of others (the function ignores useless ones) and the recent
--                 conversation; four more ready answers built from approved cards.

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column chat_mode text not null default 'on' check (chat_mode in ('off', 'on')),
  add column chat_user_daily integer not null default 200 check (chat_user_daily between 0 and 5000),
  add column chat_group_daily integer not null default 2000 check (chat_group_daily between 0 and 50000),
  add column chat_keep_min integer not null default 15 check (chat_keep_min between 1 and 1440),
  add column mod_mode text not null default 'on' check (mod_mode in ('off', 'warn', 'on')),
  add column photo_mode boolean not null default true;

-- ─── tables ──────────────────────────────────────────────────────────────────────────
-- Messages the assistant sent in groups: a reply to one of them is a chat turn.
create table public.uhm_ai_bot_messages (
  chat_id bigint not null,
  message_id bigint not null,
  kind text not null default 'chat' check (length(kind) <= 20),
  user_id bigint,
  created_at timestamptz not null default now(),
  primary key (chat_id, message_id)
);
create index uhm_ai_bot_messages_age on public.uhm_ai_bot_messages (created_at);

-- Chat turns: the member's messages (pending until merged) and the bot's replies.
create table public.uhm_ai_chat_log (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  user_id bigint not null,
  role text not null check (role in ('user', 'bot')),
  message_id bigint,
  body text not null default '' check (length(body) <= 1200),
  state text not null default 'done' check (state in ('pending', 'done')),
  created_at timestamptz not null default now()
);
create index uhm_ai_chat_log_user on public.uhm_ai_chat_log (chat_id, user_id, id desc);
create index uhm_ai_chat_log_day on public.uhm_ai_chat_log (chat_id, role, created_at);
create index uhm_ai_chat_log_age on public.uhm_ai_chat_log (created_at);

-- Offences against the bot (and what the bot did).
create table public.uhm_ai_offenses (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  user_id bigint not null,
  name text not null default '' check (length(name) <= 80),
  level text not null check (level in ('mild', 'medium', 'severe')),
  reason text not null default '' check (length(reason) <= 200),
  body text not null default '' check (length(body) <= 500),
  action text not null default 'warn' check (action in ('warn', 'mute', 'ignore', 'admin', 'failed', 'none')),
  ignore_until timestamptz,
  created_at timestamptz not null default now()
);
create index uhm_ai_offenses_user on public.uhm_ai_offenses (chat_id, user_id, created_at desc);
create index uhm_ai_offenses_age on public.uhm_ai_offenses (created_at);

-- Scored photos (criteria in tenths precision; ties: art → quality → realism → focus).
create table public.uhm_ai_photos (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  user_id bigint not null,
  name text not null default '' check (length(name) <= 80),
  message_id bigint not null,
  file_id text not null default '' check (length(file_id) <= 300),
  file_uid text not null default '' check (length(file_uid) <= 120),
  day date not null,
  week_start date not null,
  status text not null default 'pending' check (status in ('pending', 'scored', 'removed')),
  total numeric(4, 1) check (total between 0 and 100),
  c_art numeric(3, 1), c_quality numeric(3, 1), c_realism numeric(3, 1), c_focus numeric(3, 1),
  c_light numeric(3, 1), c_composition numeric(3, 1), c_color numeric(3, 1), c_angle numeric(3, 1),
  c_detail numeric(3, 1), c_mood numeric(3, 1),
  judges smallint not null default 0,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One photo per member per day (a removed entry frees the day).
create unique index uhm_ai_photos_daily on public.uhm_ai_photos (chat_id, user_id, day) where status in ('pending', 'scored');
create index uhm_ai_photos_file on public.uhm_ai_photos (chat_id, file_uid) where status = 'scored';
create index uhm_ai_photos_week on public.uhm_ai_photos (week_start, chat_id) where status = 'scored';
create index uhm_ai_photos_chat on public.uhm_ai_photos (chat_id, total desc) where status = 'scored';

-- Weekly announcements (once per group and league week).
create table public.uhm_ai_photo_weeks (
  chat_id bigint not null,
  week_start date not null,
  winners jsonb not null default '[]'::jsonb,
  announced_at timestamptz not null default now(),
  primary key (chat_id, week_start)
);

alter table public.uhm_ai_bot_messages enable row level security;
alter table public.uhm_ai_chat_log enable row level security;
alter table public.uhm_ai_offenses enable row level security;
alter table public.uhm_ai_photos enable row level security;
alter table public.uhm_ai_photo_weeks enable row level security;
revoke all on table public.uhm_ai_bot_messages, public.uhm_ai_chat_log, public.uhm_ai_offenses,
  public.uhm_ai_photos, public.uhm_ai_photo_weeks from anon, authenticated;

-- Photos for the automatic answers.
alter table public.uhm_ai_auto_queue add column photo_file text check (length(photo_file) <= 300);

-- League points for the weekly photo winners (all existing kinds kept).
alter table public.uhm_score_events drop constraint if exists uhm_score_events_game_kind_check;
alter table public.uhm_score_events add constraint uhm_score_events_game_kind_check check (
  game_kind = any (array['dooz', 'word', 'number', 'either', 'chain', 'quiz', 'duel', 'bonus', 'medal', 'wordle',
                         'admin', 'photo'])
);

-- Panel sessions: + «🗑 حذف عکس با لینک».
alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_state_check;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_state_check check (state in (
  'await_key', 'kb_add_q', 'kb_add_a', 'kb_edit_q', 'kb_edit_a', 'kb_answer', 'kb_search', 'kb_import', 'kb_photo',
  'au_test', 'au_text', 'au_words', 'au_excl', 'au_new_t', 'au_new_w', 'au_new_a', 'ch_photo'));

-- ─── assistant messages ──────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_bot_msg_add(p_chat bigint, p_message bigint, p_kind text default 'chat',
  p_user bigint default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_bot_messages (chat_id, message_id, kind, user_id)
  select p_chat, p_message, left(coalesce(p_kind, 'chat'), 20), p_user
  where p_chat < 0 and p_message > 0
  on conflict do nothing $$;

-- ─── chat ────────────────────────────────────────────────────────────────────────────
-- A message for the bot. Null = not a chat turn (chat off, or a reply to a message that is
-- not the assistant's — the caller then falls back to the question flow).
create or replace function public.uhm_ai_chat_push(p_chat bigint, p_user bigint, p_message bigint, p_text text,
  p_reply_to bigint default null, p_mentioned boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_id bigint;
begin
  select enabled and chat_mode = 'on' into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, false) or p_chat >= 0 or p_user is null then return null; end if;
  if not coalesce(p_mentioned, false) and (p_reply_to is null or not exists (
    select 1 from uhm_ai_bot_messages where chat_id = p_chat and message_id = p_reply_to)) then
    return null;
  end if;
  if exists (select 1 from uhm_ai_offenses where chat_id = p_chat and user_id = p_user and ignore_until > now()) then
    return jsonb_build_object('ignored', true);
  end if;
  insert into uhm_ai_chat_log (chat_id, user_id, role, message_id, body, state)
  values (p_chat, p_user, 'user', p_message, left(coalesce(p_text, ''), 1200), 'pending')
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

-- After the debounce: null when a newer message of the same member is waiting (that one
-- answers, with this text merged in). Otherwise the merged texts, the memory, the caps.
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
    'mod', s.mod_mode, 'keep', s.chat_keep_min);
end $$;

-- The bot's reply: memory + "a reply to this message is a chat turn".
create or replace function public.uhm_ai_chat_reply(p_chat bigint, p_user bigint, p_message bigint, p_text text,
  p_kind text default 'chat') returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  insert into uhm_ai_chat_log (chat_id, user_id, role, message_id, body)
  values (p_chat, p_user, 'bot', p_message, left(coalesce(p_text, ''), 1200));
  perform uhm_ai_bot_msg_add(p_chat, p_message, p_kind, p_user);
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), left('chat_' || coalesce(p_kind, 'chat'), 60), 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
end $$;

-- ─── behaviour ───────────────────────────────────────────────────────────────────────
-- Offences of a member in the last 24 hours (the first mild one only gets a warning).
create or replace function public.uhm_ai_offense_prior(p_chat bigint, p_user bigint) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select count(*)::int from uhm_ai_offenses
  where chat_id = p_chat and user_id = p_user and created_at > now() - interval '24 hours'
    and action in ('warn', 'mute', 'ignore', 'failed') $$;

create or replace function public.uhm_ai_offense_add(p_chat bigint, p_user bigint, p_name text, p_level text,
  p_reason text, p_body text, p_action text, p_ignore_sec integer default null) returns bigint
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_id bigint;
begin
  insert into uhm_ai_offenses (chat_id, user_id, name, level, reason, body, action, ignore_until)
  values (p_chat, p_user, left(coalesce(p_name, ''), 80),
          case when p_level in ('mild', 'medium', 'severe') then p_level else 'medium' end,
          left(coalesce(p_reason, ''), 200), left(coalesce(p_body, ''), 500),
          case when p_action in ('warn', 'mute', 'ignore', 'admin', 'failed', 'none') then p_action else 'none' end,
          case when coalesce(p_ignore_sec, 0) > 0 then now() + make_interval(secs => least(p_ignore_sec, 600)) end)
  returning id into v_id;
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), left('mod_' || coalesce(p_action, 'none'), 60), 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return v_id;
end $$;

create or replace function public.uhm_ai_mod_mode() returns text
  language sql stable security definer set search_path = public, pg_temp
  as $$ select case when enabled then mod_mode else 'off' end from uhm_ai_settings where id $$;

-- ─── photos ──────────────────────────────────────────────────────────────────────────
-- Saturday of the league week (Saturday → Friday) of a Tehran date.
create or replace function public.uhm_ai_week_of(p_day date) returns date
  language sql immutable set search_path = public, pg_temp
  as $$ select p_day - ((extract(dow from p_day)::int + 1) % 7) $$;

-- Best photo per member of a group in a week (null = all time), ranked.
create or replace function public.uhm_ai_photo_ranked(p_chat bigint, p_week date default null)
  returns table (rn bigint, id bigint, user_id bigint, name text, message_id bigint, file_id text, total numeric,
                 people bigint)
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
         b.id, b.user_id, b.name, b.message_id, b.file_id, b.total, count(*) over ()
  from best b $$;

-- Reserves today's photo of a member: {ok, id} or {ok:false, reason: off | dup | daily | group}.
create or replace function public.uhm_ai_photo_take(p_chat bigint, p_user bigint, p_name text, p_message bigint,
  p_file text, p_uid text) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_day date := uhm_ai_today();
  d record;
  v_id bigint;
begin
  select enabled and photo_mode into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, false) or p_chat >= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
  if coalesce(p_uid, '') <> '' then
    select id, user_id, name, message_id, total into d from uhm_ai_photos
    where chat_id = p_chat and file_uid = p_uid and status = 'scored' order by id limit 1;
    if found then
      return jsonb_build_object('ok', false, 'reason', 'dup', 'id', d.id, 'user_id', d.user_id, 'name', d.name,
                                'message_id', d.message_id, 'total', d.total);
    end if;
  end if;
  delete from uhm_ai_photos where chat_id = p_chat and user_id = p_user and status = 'pending'
                             and created_at < now() - interval '5 minutes';
  select id, message_id, total, status into d from uhm_ai_photos
  where chat_id = p_chat and user_id = p_user and day = v_day and status in ('pending', 'scored') limit 1;
  if found then
    return jsonb_build_object('ok', false, 'reason', 'daily', 'message_id', d.message_id, 'total', d.total,
                              'pending', d.status = 'pending');
  end if;
  if (select count(*) from uhm_ai_photos where chat_id = p_chat and day = v_day and status in ('pending', 'scored'))
     >= 150 then
    return jsonb_build_object('ok', false, 'reason', 'group');
  end if;
  insert into uhm_ai_photos (chat_id, user_id, name, message_id, file_id, file_uid, day, week_start)
  values (p_chat, p_user, left(coalesce(p_name, ''), 80), p_message, left(coalesce(p_file, ''), 300),
          left(coalesce(p_uid, ''), 120), v_day, uhm_ai_week_of(v_day))
  on conflict do nothing
  returning id into v_id;
  if v_id is null then return jsonb_build_object('ok', false, 'reason', 'daily'); end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Scoring failed / the picture was not a showcase: the day is free again.
create or replace function public.uhm_ai_photo_drop(p_id bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ delete from uhm_ai_photos where id = p_id and status = 'pending' $$;

-- Stores the scores (p_scores: {"art": 7.1, …} — the function already rounded and summed).
create or replace function public.uhm_ai_photo_save(p_id bigint, p_total numeric, p_scores jsonb, p_judges integer,
  p_detail jsonb default '{}'::jsonb) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
  w record;
  a record;
  c numeric := 0;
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
  select r.rn, r.people, r.id = p_id as best into w from uhm_ai_photo_ranked(v.chat_id, v.week_start) r
  where r.user_id = v.user_id;
  select r.rn, r.people into a from uhm_ai_photo_ranked(v.chat_id, null) r where r.user_id = v.user_id;
  select count(*) into c from uhm_ai_photos where chat_id = v.chat_id and user_id = v.user_id and status = 'scored';
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'photo_scored', 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('week_rank', w.rn, 'week_people', w.people, 'best', coalesce(w.best, false),
                            'all_rank', a.rn, 'all_people', a.people, 'count', c);
end $$;

-- The ranking: weekly top 10, all-time top 10, and the member's own photos.
create or replace function public.uhm_ai_photo_top(p_chat bigint, p_user bigint default null) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with wk as (select * from uhm_ai_photo_ranked(p_chat, uhm_ai_week_of(uhm_ai_today()))),
  al as (select * from uhm_ai_photo_ranked(p_chat, null))
  select jsonb_build_object(
    'week', coalesce((select jsonb_agg(jsonb_build_object('rank', rn, 'id', id, 'user_id', user_id, 'name', name,
                                                          'message_id', message_id, 'total', total) order by rn)
                      from wk where rn <= 10), '[]'::jsonb),
    'all', coalesce((select jsonb_agg(jsonb_build_object('rank', rn, 'id', id, 'user_id', user_id, 'name', name,
                                                         'message_id', message_id, 'total', total) order by rn)
                     from al where rn <= 10), '[]'::jsonb),
    'mine', case when p_user is null then null else jsonb_build_object(
      'count', (select count(*) from uhm_ai_photos where chat_id = p_chat and user_id = p_user and status = 'scored'),
      'week_rank', (select rn from wk where user_id = p_user),
      'week_people', (select max(people) from wk),
      'all_rank', (select rn from al where user_id = p_user),
      'best', (select jsonb_build_object('total', total, 'message_id', message_id) from al where user_id = p_user),
      'today', exists (select 1 from uhm_ai_photos where chat_id = p_chat and user_id = p_user
                         and day = uhm_ai_today() and status = 'scored')) end) $$;

-- An admin removes an entry (by id, or by the group message it was posted with).
create or replace function public.uhm_ai_photo_remove(p_id bigint default null, p_chat bigint default null,
  p_message bigint default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v record;
begin
  update uhm_ai_photos set status = 'removed', updated_at = now()
  where status = 'scored' and ((p_id is not null and id = p_id)
                               or (p_id is null and chat_id = p_chat and message_id = p_message))
  returning * into v;
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'id', v.id, 'chat_id', v.chat_id, 'user_id', v.user_id, 'name', v.name,
                            'total', v.total);
end $$;

-- Friday from 21:00 (Tehran): a group with scored photos this league week not announced yet.
create or replace function public.uhm_ai_photo_week_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select extract(dow from now() at time zone 'Asia/Tehran') = 5
     and (now() at time zone 'Asia/Tehran')::time >= time '21:00'
     and exists (select 1 from uhm_ai_photos p
                 where p.status = 'scored' and p.week_start = uhm_ai_week_of(uhm_ai_today())
                   and not exists (select 1 from uhm_ai_photo_weeks w
                                   where w.chat_id = p.chat_id and w.week_start = p.week_start)) $$;

-- Claims the due announcements and gives the league points (+10 / +6 / +3) at once.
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
    for t in select * from uhm_ai_photo_ranked(c, v_week) where rn <= 3 order by rn loop
      begin
        insert into uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        values (c, t.user_id, coalesce(nullif(btrim(t.name), ''), 'بازیکن'), 'photo', t.id, 'week:' || v_week,
                v_pts[t.rn])
        on conflict do nothing;
      exception when others then null; -- the announcement still goes out
      end;
      v_top := v_top || jsonb_build_object('rank', t.rn, 'id', t.id, 'user_id', t.user_id, 'name', t.name,
                                           'message_id', t.message_id, 'file_id', t.file_id, 'total', t.total,
                                           'points', v_pts[t.rn]);
    end loop;
    update uhm_ai_photo_weeks set winners = v_top where chat_id = c and week_start = v_week;
    v_out := v_out || jsonb_build_object('chat_id', c, 'week', v_week, 'people',
                                         (select max(people) from uhm_ai_photo_ranked(c, v_week)), 'top', v_top);
  end loop;
  return v_out;
end $$;

-- ─── panel ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_chat_settings_update(
  p_chat_mode text default null, p_user_daily integer default null, p_group_daily integer default null,
  p_keep integer default null, p_mod text default null, p_photo boolean default null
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
    updated_at = now()
  where id $$;

create or replace function public.uhm_ai_chat_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'chat', chat_mode, 'user_daily', chat_user_daily,
                   'group_daily', chat_group_daily, 'keep', chat_keep_min, 'mod', mod_mode, 'photo', photo_mode)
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
                                                            'message_id', p.message_id)
                                         order by p.created_at desc)
                        from (select * from uhm_ai_photos where status = 'scored'
                              order by created_at desc limit 8) p), '[]'::jsonb)
  ) $$;

-- The hidden cap notice is sent once a day (per member / group).
create or replace function public.uhm_ai_chat_cap_noted(p_chat bigint, p_user bigint, p_reason text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_usage (day, scope, n)
  values (uhm_ai_today(), left('chat_cap_' || p_chat || '_' ||
                               case when p_reason = 'user_daily' then p_user::text else 'g' end, 60), 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1 $$;

-- ─── automatic answers ───────────────────────────────────────────────────────────────
-- Capture (20261210090000) + photos (with or without a caption) are queued with their file.
create or replace function public.uhm_ai_kb_capture(p_message jsonb) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  c bigint;
  m bigint;
  v_body text;
  v_kind text;
  v_file text;
  v_uid text;
  v_ts timestamptz;
  v_auto boolean;
  v_new boolean;
begin
  select kb_enabled, kb_chat, enabled, (auto_owner <> 'off' or auto_plain <> 'off' or auto_quick) as auto_on
    into s from uhm_ai_settings where id;
  c := (p_message->'chat'->>'id')::bigint;
  if s.kb_chat is null or c is distinct from s.kb_chat then return false; end if;
  v_auto := coalesce(s.enabled and s.auto_on, false);
  if not coalesce(s.kb_enabled, false) and not v_auto then return false; end if;
  m := (p_message->>'message_id')::bigint;
  if m is null or m <= 0 or coalesce((p_message->'from'->>'is_bot')::boolean, false) or p_message ? 'via_bot' then
    return false;
  end if;
  v_body := btrim(coalesce(p_message->>'text', p_message->>'caption', ''));
  if left(v_body, 1) = '/' then return false; end if;
  if jsonb_typeof(p_message->'photo') = 'array' and jsonb_array_length(p_message->'photo') > 0 then
    v_kind := 'photo';
    v_file := p_message->'photo'->-1->>'file_id';
    v_uid := p_message->'photo'->-1->>'file_unique_id';
  elsif p_message->'document'->>'mime_type' like 'image/%' then
    v_kind := 'photo';
    v_file := p_message->'document'->>'file_id';
    v_uid := p_message->'document'->>'file_unique_id';
  elsif p_message ? 'text' then
    v_kind := 'text';
  else
    return false;
  end if;
  if v_kind = 'text' and length(v_body) < 2 then return false; end if;
  v_ts := case when (p_message->>'date') ~ '^[0-9]{1,12}$' then to_timestamp((p_message->>'date')::bigint) else now() end;
  insert into uhm_ai_kb_inbox (chat_id, message_id, user_id, reply_to, reply_user, kind, body, file_id, file_uid, album,
                               sent_at)
  values (c, m, (p_message->'from'->>'id')::bigint, (p_message->'reply_to_message'->>'message_id')::bigint,
          (p_message->'reply_to_message'->'from'->>'id')::bigint, v_kind, left(v_body, 1200), left(v_file, 300),
          left(v_uid, 120), left(p_message->>'media_group_id', 64), least(v_ts, now()))
  on conflict do nothing;
  v_new := found;
  -- Automatic answers: never let the queue make the capture (or the dashboard record) fail.
  if v_new and v_auto and (p_message->'from'->>'id') is not null
     and ((v_kind = 'text' and length(v_body) between 4 and 1200 and uhm_ai_auto_signal(v_body))
          or (v_kind = 'photo' and v_file is not null)) then
    begin
      insert into uhm_ai_auto_queue (chat_id, message_id, user_id, reply_to, reply_user, thread_id, body, photo_file)
      values (c, m, (p_message->'from'->>'id')::bigint, (p_message->'reply_to_message'->>'message_id')::bigint,
              (p_message->'reply_to_message'->'from'->>'id')::bigint,
              case when coalesce((p_message->>'is_topic_message')::boolean, false)
                   then (p_message->>'message_thread_id')::bigint end,
              left(v_body, 1200), case when v_kind = 'photo' then left(v_file, 300) end)
      on conflict do nothing;
    exception when others then null;
    end;
  end if;
  return v_new;
end $$;

-- Same as 20261210090000 + the photo of an item.
create or replace function public.uhm_ai_auto_take(p_limit integer default 6) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_items jsonb;
begin
  update uhm_ai_auto_queue set state = 'skip', outcome = 'stale', lease_until = null, updated_at = now()
  where state in ('new', 'wait') and created_at < now() - interval '15 minutes';
  with c as (
    select id from uhm_ai_auto_queue
    where state in ('new', 'wait') and due_at <= now() and (lease_until is null or lease_until < now())
    order by due_at, id limit greatest(least(coalesce(p_limit, 6), 50), 1)
    for update skip locked
  ), u as (
    update uhm_ai_auto_queue q set lease_until = now() + interval '3 minutes', updated_at = now()
    from c where q.id = c.id
    returning q.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', u.id, 'chat_id', u.chat_id, 'message_id', u.message_id, 'user_id', u.user_id, 'reply_to', u.reply_to,
    'reply_user', u.reply_user, 'thread_id', u.thread_id, 'body', u.body, 'state', u.state, 'level', u.level,
    'extended', u.extended, 'created_at', u.created_at, 'photo', u.photo_file) order by u.due_at, u.id), '[]'::jsonb)
  into v_items from u;
  return jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'kb_chat', kb_chat, 'owner', auto_owner,
                   'plain', auto_plain, 'quick', auto_quick, 'delay', auto_delay_sec, 'strict', auto_strict)
                 from uhm_ai_settings where id),
    'items', v_items);
end $$;

-- Context of a waiting question. 'answered' now only means a helper (admin) answered; replies
-- of other members come as 'replies' and the function ignores useless ones («منم همین مشکلو
-- دارم», «😂»). 'around' = the recent conversation of the group (for understanding the topic).
create or replace function public.uhm_ai_auto_context(p_id bigint, p_helpers bigint[] default '{}') returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'answered', exists (select 1 from uhm_ai_kb_inbox i
                        where i.chat_id = q.chat_id and i.reply_to = q.message_id
                          and i.user_id = any(coalesce(p_helpers, '{}')) and i.user_id is distinct from q.user_id)
             or exists (select 1 from uhm_ai_kb_inbox i
                        where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                          and i.sent_at >= q.created_at - interval '5 seconds'
                          and (i.reply_user = q.user_id
                               or i.reply_to in (select o.message_id from uhm_ai_kb_inbox o
                                                 where o.chat_id = q.chat_id and o.user_id = q.user_id
                                                   and o.sent_at > q.created_at - interval '10 minutes'))),
    'replies', coalesce((select jsonb_agg(jsonb_build_object('kind', i.kind, 'body', left(i.body, 300))
                                          order by i.sent_at)
                         from uhm_ai_kb_inbox i
                         where i.chat_id = q.chat_id and i.reply_to = q.message_id
                           and i.user_id is distinct from q.user_id), '[]'::jsonb),
    'talking', exists (select 1 from uhm_ai_kb_inbox i
                       where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                         and i.reply_user = q.user_id
                         and i.sent_at between q.created_at - interval '10 minutes' and q.created_at),
    'newer', exists (select 1 from uhm_ai_auto_queue n
                     where n.chat_id = q.chat_id and n.user_id = q.user_id and n.id > q.id
                       and n.state in ('new', 'wait') and n.created_at <= q.created_at + interval '3 minutes'),
    'asked_bot', exists (select 1 from uhm_ai_last_ask a
                         where a.user_id = q.user_id and a.asked_at > q.created_at - interval '30 seconds'),
    'helper_active', exists (select 1 from uhm_ai_kb_inbox i
                             where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                               and i.sent_at > now() - interval '2 minutes'),
    'parent', (select jsonb_build_object('body', p.body, 'user_id', p.user_id) from uhm_ai_kb_inbox p
               where p.chat_id = q.chat_id and p.message_id = q.reply_to),
    'earlier', coalesce((select jsonb_agg(e.body order by e.sent_at)
                         from (select o.body, o.sent_at from uhm_ai_kb_inbox o
                               where o.chat_id = q.chat_id and o.user_id = q.user_id
                                 and o.message_id <> q.message_id and o.body <> ''
                                 and o.sent_at between q.created_at - interval '3 minutes' and q.created_at
                               order by o.sent_at desc limit 3) e), '[]'::jsonb),
    'around', coalesce((select jsonb_agg(e.body order by e.sent_at)
                        from (select o.body, o.sent_at from uhm_ai_kb_inbox o
                              where o.chat_id = q.chat_id and o.user_id is distinct from q.user_id
                                and o.body <> '' and o.kind = 'text' and o.reply_to is distinct from q.message_id
                                and o.sent_at between q.created_at - interval '3 minutes' and q.created_at
                              order by o.sent_at desc limit 4) e), '[]'::jsonb))
  from uhm_ai_auto_queue q where q.id = p_id $$;

-- ─── ready answers built from approved cards (skipped when the card is missing) ───────
insert into public.uhm_ai_quick (slug, title, words, exclude, answer, card_id, prio)
select 'dlss', 'DLSS 5',
       array['dlss', 'دی ال اس اس', 'دی‌ال‌اس‌اس'],
       array['خط خطی', 'بهم ریخته', 'به هم ریخته', 'کشیده', 'ghost'],
       left(E'⚡️ DLSS 5:\n' || c.solution, 1500), c.id, 50
from public.uhm_ai_kb_cards c where c.id = 75 and c.status = 'approved'
on conflict (slug) do nothing;

insert into public.uhm_ai_quick (slug, title, words, exclude, answer, card_id, prio)
select 'cam_chase', 'دوربین سوم‌شخص',
       array['مود دوربین', 'دوربین سوم شخص', 'دوربین پشت', 'chase cam', 'chase camera', 'دید پشت ماشین'],
       array['اول شخص', 'کابین', 'تکون', 'لرزش', 'داخل ماشین'],
       left(E'🎥 مود دوربین سوم‌شخص:\n' || c.solution, 1500), c.id, 60
from public.uhm_ai_kb_cards c where c.id = 73 and c.status = 'approved'
on conflict (slug) do nothing;

insert into public.uhm_ai_quick (slug, title, words, exclude, answer, card_id, prio)
select 'cam_cockpit', 'دوربین اول‌شخص (لرزش)',
       array['دوربین اول شخص', 'دوربین کابین', 'تکون دوربین', 'لرزش دوربین', 'camera shake', 'دوربین داخل'],
       array[]::text[],
       left(E'🎥 مود دوربین اول‌شخص (لرزش و تکون):\n' || c.solution, 1500), c.id, 70
from public.uhm_ai_kb_cards c where c.id = 61 and c.status = 'approved'
on conflict (slug) do nothing;

insert into public.uhm_ai_quick (slug, title, words, exclude, answer, card_id, prio)
select 'carmod', 'مود ماشین',
       array['مود ماشین', 'ماد ماشین', 'ماشین مود', 'سایت ماشین', 'دانلود ماشین', 'car mod'],
       array['پک گرافیک', 'ترافیک', 'صدا', 'صدای', 'اسپویلر', 'رینگ'],
       left(E'🚗 مود ماشین:\n' || c.solution, 1500), c.id, 80
from public.uhm_ai_kb_cards c where c.id = 22 and c.status = 'approved'
on conflict (slug) do nothing;

-- «LP» = light patch.
update public.uhm_ai_quick set words = words || array['lp', 'ال پی'], updated_at = now()
where slug = 'lightpatch' and not ('lp' = any(words)) and cardinality(words) <= 38;

-- ─── cron hooks / cleanup ────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due() $$;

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
  delete from uhm_ai_photo_weeks where week_start < uhm_ai_today() - 400 $$;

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
