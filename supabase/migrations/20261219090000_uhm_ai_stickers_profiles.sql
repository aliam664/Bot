-- uhm-ai-assistant: stickers, hand-written member profiles, and a calmer, more grounded chat.
--
--   * profiles    uhm_ai_profiles: one hand-written profile per member (what they play / own,
--                 how they chat, how the bot should talk with them, how much teasing is fine).
--                 Written by the admins (not by refreshMemory, so it is never overwritten). The
--                 chat prompt gets it only when that same member talks (uhm_ai_memory_get →
--                 "manual"); «چی ازم یادته؟» shows it, «فراموشم کن» deletes it with the memory.
--   * stickers    uhm_ai_stickers: the bot's repertoire. Sources: a sticker / a whole pack an
--                 admin sends in the bot's private chat («🎭 استیکرها» in /ai), and the stickers
--                 members send in the groups (learned with the context they were used in).
--                 Every sticker is analysed once in the background (cron tick, free vision
--                 models): what it shows, an emotion tag, when to use it and when not, how
--                 strong the teasing is (1–3), and whether it is clean enough to use. An admin's
--                 own description / tag / strength always wins over the AI.
--                 Tags: laugh خنده · mock مسخره · wow تعجب · ok تأیید · win پیروزی · lose باخت ·
--                       sulk قهر شوخی · bye خداحافظی
--   * sending     the chat model may ask for a tag; uhm_ai_sticker_pick decides (settings, the
--                 member's teasing level from the profile, newcomers only friendly ones,
--                 cool-downs per member / group, no recent repeats) and logs it.
--   * game losses finished dooz / duel / friendly dooz games of the last minutes: the loser may
--                 get a teasing sticker under the game message (uhm_ai_sticker_losses, once per
--                 game, at most once per member every 10 minutes and per group every 3).
--   * settings    sticker_mode off / mild / medium / spicy (strongest teasing allowed),
--                 sticker_learn (learn from the groups), sticker_loss (tease game losses).

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column sticker_mode text not null default 'medium' check (sticker_mode in ('off', 'mild', 'medium', 'spicy')),
  add column sticker_learn boolean not null default true,
  add column sticker_loss boolean not null default true;

alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_state_check;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_state_check check (state in (
  'await_key', 'kb_add_q', 'kb_add_a', 'kb_edit_q', 'kb_edit_a', 'kb_answer', 'kb_search', 'kb_import', 'kb_photo',
  'au_test', 'au_text', 'au_words', 'au_excl', 'au_new_t', 'au_new_w', 'au_new_a', 'ch_photo', 'st_note'));

-- ─── tables ──────────────────────────────────────────────────────────────────────────
create table public.uhm_ai_profiles (
  user_id bigint primary key,
  name text not null default '' check (length(name) <= 80),
  about text not null default '' check (length(about) <= 1200),
  tone text not null default '' check (length(tone) <= 800),
  -- 0: only friendly stickers / no teasing, 1: normal, 2: likes rough banter
  mock smallint not null default 1 check (mock between 0 and 2),
  updated_by bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.uhm_ai_sticker_packs (
  name text primary key check (length(name) between 1 and 64),
  title text not null default '' check (length(title) <= 128),
  state text not null default 'active' check (state in ('active', 'disabled')),
  source text not null default 'admin' check (source in ('admin', 'group')),
  added_by bigint,
  created_at timestamptz not null default now()
);

create table public.uhm_ai_stickers (
  uid text primary key check (length(uid) between 1 and 64),
  file_id text not null check (length(file_id) between 1 and 256),
  set_name text check (length(set_name) <= 64),
  emoji text not null default '' check (length(emoji) <= 16),
  kind text not null default 'static' check (kind in ('static', 'animated', 'video')),
  thumb_id text check (length(thumb_id) <= 256),
  source text not null default 'group' check (source in ('admin', 'pack', 'group')),
  state text not null default 'new' check (state in ('new', 'ready', 'disabled', 'failed')),
  tag text check (tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye')),
  meaning text not null default '' check (length(meaning) <= 300),
  use_when text not null default '' check (length(use_when) <= 300),
  avoid text not null default '' check (length(avoid) <= 200),
  intensity smallint not null default 1 check (intensity between 1 and 3),
  safe boolean not null default true,
  -- the admin's own description (always wins; the analysis then only fills in the rest)
  note text check (length(note) <= 300),
  -- tag / strength set by an admin: the analysis keeps them
  locked boolean not null default false,
  seen integer not null default 0,
  contexts jsonb not null default '[]'::jsonb check (jsonb_typeof(contexts) = 'array'),
  analyzed_seen integer not null default 0,
  tries smallint not null default 0,
  next_try_at timestamptz not null default now(),
  uses integer not null default 0,
  last_used_at timestamptz,
  added_by bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index uhm_ai_stickers_queue on public.uhm_ai_stickers (next_try_at) where state = 'new';
create index uhm_ai_stickers_tag on public.uhm_ai_stickers (tag, intensity) where state = 'ready';
create index uhm_ai_stickers_set on public.uhm_ai_stickers (set_name);

create table public.uhm_ai_sticker_log (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  user_id bigint,
  uid text not null,
  reason text not null default 'chat' check (reason in ('chat', 'loss')),
  created_at timestamptz not null default now()
);
create index uhm_ai_sticker_log_chat on public.uhm_ai_sticker_log (chat_id, created_at desc);

create table public.uhm_ai_sticker_games (
  kind text not null check (kind in ('dooz', 'duel', 'casual')),
  game_id bigint not null,
  chat_id bigint not null,
  loser bigint,
  mocked boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (kind, game_id)
);

alter table public.uhm_ai_profiles enable row level security;
alter table public.uhm_ai_sticker_packs enable row level security;
alter table public.uhm_ai_stickers enable row level security;
alter table public.uhm_ai_sticker_log enable row level security;
alter table public.uhm_ai_sticker_games enable row level security;
revoke all on table public.uhm_ai_profiles, public.uhm_ai_sticker_packs, public.uhm_ai_stickers,
  public.uhm_ai_sticker_log, public.uhm_ai_sticker_games from anon, authenticated;

-- ─── profiles ────────────────────────────────────────────────────────────────────────
-- The member's memory + hand-written profile, as the chat prompt uses it (null: nothing,
-- or memory switched off).
create or replace function public.uhm_ai_memory_get(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select case when m.user_id is null and p.user_id is null then null else
    jsonb_build_object('nick', m.nick, 'facts', coalesce(m.facts, '[]'::jsonb), 'style', coalesce(m.style, ''),
                       'stats', coalesce(m.stats, '{}'::jsonb), 'since', m.created_at,
                       'manual', case when p.user_id is null then null
                                      else jsonb_build_object('about', p.about, 'tone', p.tone, 'mock', p.mock) end)
  end
  from uhm_ai_settings s
  left join uhm_ai_user_memory m on m.user_id = p_user
  left join uhm_ai_profiles p on p.user_id = p_user
  where s.id and s.memory_mode $$;

create or replace function public.uhm_ai_profile_set(p_user bigint, p_name text, p_about text, p_tone text,
  p_mock integer default 1, p_by bigint default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_profiles (user_id, name, about, tone, mock, updated_by)
  values (p_user, left(coalesce(btrim(p_name), ''), 80), left(coalesce(btrim(p_about), ''), 1200),
          left(coalesce(btrim(p_tone), ''), 800), least(greatest(coalesce(p_mock, 1), 0), 2), p_by)
  on conflict (user_id) do update set name = excluded.name, about = excluded.about, tone = excluded.tone,
    mock = excluded.mock, updated_by = excluded.updated_by, updated_at = now() $$;

-- «فراموشم کن»: the memory and the hand-written profile.
create or replace function public.uhm_ai_memory_forget(p_user bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  a boolean;
  b boolean;
begin
  delete from uhm_ai_user_memory where user_id = p_user;
  a := found;
  delete from uhm_ai_profiles where user_id = p_user;
  b := found;
  return a or b;
end $$;

-- ─── stickers: learning ──────────────────────────────────────────────────────────────
-- A sticker a member sent in a group: counted, its context kept (the replied text, else the
-- last messages before it), queued for the analysis when new (and again once it has been used
-- in a few more situations). Answers what the bot knows about it.
create or replace function public.uhm_ai_sticker_seen(p_chat bigint, p_user bigint, p_message bigint, p_uid text,
  p_file_id text, p_set text default null, p_emoji text default '', p_kind text default 'static',
  p_thumb text default null, p_reply_text text default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  v record;
  v_ctx text;
  v_off boolean;
begin
  select * into s from uhm_ai_settings where id;
  if p_uid is null or btrim(p_uid) = '' or p_file_id is null or p_chat >= 0 then return null; end if;
  if not coalesce(s.sticker_learn, false) then
    select * into v from uhm_ai_stickers where uid = p_uid;
    if not found then return null; end if;
    return jsonb_build_object('known', v.state = 'ready', 'tag', v.tag, 'meaning', coalesce(v.note, v.meaning),
                              'emoji', v.emoji);
  end if;
  v_ctx := nullif(left(btrim(coalesce(p_reply_text, '')), 200), '');
  if v_ctx is null then
    select string_agg(x.line, ' ⏎ ' order by x.sent_at) into v_ctx
    from (select left(coalesce(nullif(btrim(a.user_name), ''), '?'), 20) || ': ' || left(a.message_text, 120) as line,
                 a.sent_at
          from uhm_group_activity_messages a
          where a.chat_id = p_chat and a.message_id < coalesce(p_message, 9223372036854775807)
            and a.sent_at > now() - interval '3 minutes' and coalesce(btrim(a.message_text), '') <> ''
          order by a.sent_at desc limit 3) x;
  end if;
  v_off := exists (select 1 from uhm_ai_sticker_packs where name = p_set and state = 'disabled');
  if not exists (select 1 from uhm_ai_stickers where uid = p_uid)
     and (select count(*) from uhm_ai_stickers where source = 'group'
            and created_at >= (uhm_ai_today()::timestamp at time zone 'Asia/Tehran')) >= 300 then
    return null; -- enough new ones for today
  end if;
  insert into uhm_ai_stickers (uid, file_id, set_name, emoji, kind, thumb_id, source, state, seen, contexts)
  values (p_uid, p_file_id, nullif(left(p_set, 64), ''), left(coalesce(p_emoji, ''), 16),
          case when p_kind in ('static', 'animated', 'video') then p_kind else 'static' end,
          nullif(left(p_thumb, 256), ''), 'group', case when v_off then 'disabled' else 'new' end, 1,
          case when v_ctx is null then '[]'::jsonb else jsonb_build_array(v_ctx) end)
  on conflict (uid) do update set
    file_id = excluded.file_id,
    set_name = coalesce(uhm_ai_stickers.set_name, excluded.set_name),
    thumb_id = coalesce(excluded.thumb_id, uhm_ai_stickers.thumb_id),
    seen = uhm_ai_stickers.seen + 1,
    contexts = case when v_ctx is null then uhm_ai_stickers.contexts
                    else (select coalesce(jsonb_agg(c order by n), '[]'::jsonb) from (
                            select c, n from jsonb_array_elements(uhm_ai_stickers.contexts || to_jsonb(v_ctx))
                              with ordinality as e(c, n)
                            order by n desc limit 6) k) end,
    -- used in a few more situations: a second look with the richer context
    state = case when uhm_ai_stickers.state = 'ready' and uhm_ai_stickers.note is null
                      and uhm_ai_stickers.seen + 1 >= greatest(uhm_ai_stickers.analyzed_seen * 3, 4)
                      and uhm_ai_stickers.seen + 1 <= 40
                 then 'new' else uhm_ai_stickers.state end,
    next_try_at = case when uhm_ai_stickers.state = 'ready' then now() else uhm_ai_stickers.next_try_at end,
    updated_at = now()
  returning * into v;
  return jsonb_build_object('known', v.tag is not null and v.state in ('ready', 'new'), 'tag', v.tag,
                            'meaning', coalesce(v.note, nullif(v.meaning, '')), 'emoji', v.emoji);
end $$;

-- A sticker an admin sent in private (source admin; a disabled one stays disabled).
create or replace function public.uhm_ai_sticker_add(p_uid text, p_file_id text, p_set text default null,
  p_emoji text default '', p_kind text default 'static', p_thumb text default null, p_by bigint default null)
  returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if p_uid is null or btrim(p_uid) = '' or p_file_id is null then return null; end if;
  insert into uhm_ai_stickers (uid, file_id, set_name, emoji, kind, thumb_id, source, added_by)
  values (p_uid, p_file_id, nullif(left(p_set, 64), ''), left(coalesce(p_emoji, ''), 16),
          case when p_kind in ('static', 'animated', 'video') then p_kind else 'static' end,
          nullif(left(p_thumb, 256), ''), 'admin', p_by)
  on conflict (uid) do update set
    file_id = excluded.file_id,
    set_name = coalesce(uhm_ai_stickers.set_name, excluded.set_name),
    thumb_id = coalesce(excluded.thumb_id, uhm_ai_stickers.thumb_id),
    source = case when uhm_ai_stickers.source = 'group' then 'admin' else uhm_ai_stickers.source end,
    state = case when uhm_ai_stickers.state = 'failed' then 'new' else uhm_ai_stickers.state end,
    tries = case when uhm_ai_stickers.state = 'failed' then 0 else uhm_ai_stickers.tries end,
    next_try_at = case when uhm_ai_stickers.state = 'failed' then now() else uhm_ai_stickers.next_try_at end,
    updated_at = now();
  return uhm_ai_sticker_get(p_uid);
end $$;

-- One sticker for the admin card (+ its pack).
create or replace function public.uhm_ai_sticker_get(p_uid text) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select to_jsonb(s) - 'contexts' || jsonb_build_object(
    'contexts', s.contexts,
    'pack', (select jsonb_build_object('name', p.name, 'title', p.title, 'state', p.state,
                                       'known', (select count(*) from uhm_ai_stickers x where x.set_name = p.name))
             from uhm_ai_sticker_packs p where p.name = s.set_name),
    'set_known', (select count(*) from uhm_ai_stickers x where x.set_name = s.set_name))
  from uhm_ai_stickers s where s.uid = p_uid $$;

-- A whole pack (getStickerSet): every sticker queued for the analysis.
create or replace function public.uhm_ai_sticker_pack_add(p_name text, p_title text, p_by bigint, p_items jsonb)
  returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_before int;
  v_total int;
begin
  if p_name is null or btrim(p_name) = '' or jsonb_typeof(p_items) <> 'array' then return null; end if;
  insert into uhm_ai_sticker_packs (name, title, state, source, added_by)
  values (left(p_name, 64), left(coalesce(p_title, ''), 128), 'active', 'admin', p_by)
  on conflict (name) do update set title = excluded.title, state = 'active', source = 'admin',
    added_by = coalesce(uhm_ai_sticker_packs.added_by, excluded.added_by);
  select count(*) into v_before from uhm_ai_stickers where set_name = left(p_name, 64);
  insert into uhm_ai_stickers (uid, file_id, set_name, emoji, kind, thumb_id, source, added_by)
  select left(i->>'uid', 64), left(i->>'file_id', 256), left(p_name, 64), left(coalesce(i->>'emoji', ''), 16),
         case when i->>'kind' in ('static', 'animated', 'video') then i->>'kind' else 'static' end,
         nullif(left(i->>'thumb', 256), ''), 'pack', p_by
  from jsonb_array_elements(p_items) i
  where coalesce(i->>'uid', '') <> '' and coalesce(i->>'file_id', '') <> ''
  limit 200
  on conflict (uid) do update set file_id = excluded.file_id, set_name = excluded.set_name,
    thumb_id = coalesce(excluded.thumb_id, uhm_ai_stickers.thumb_id),
    source = case when uhm_ai_stickers.source = 'group' then 'pack' else uhm_ai_stickers.source end,
    updated_at = now();
  select count(*) into v_total from uhm_ai_stickers where set_name = left(p_name, 64);
  return jsonb_build_object('added', v_total - v_before, 'total', v_total,
    'queued', (select count(*) from uhm_ai_stickers where set_name = left(p_name, 64) and state = 'new'));
end $$;

-- Admin edits: tag / strength (locked from then on), on / off, the admin's own description
-- ('' removes it; a new one sends the sticker through the analysis again).
create or replace function public.uhm_ai_sticker_set(p_uid text, p_tag text default null,
  p_intensity integer default null, p_state text default null, p_note text default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  update uhm_ai_stickers set
    tag = case when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') then p_tag else tag end,
    intensity = case when p_intensity between 1 and 3 then p_intensity else intensity end,
    locked = locked or coalesce(p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye'), false)
             or coalesce(p_intensity between 1 and 3, false),
    note = case when p_note is null then note else nullif(left(btrim(p_note), 300), '') end,
    safe = case when p_state = 'ready' or (p_note is not null and btrim(p_note) <> '') then true else safe end,
    state = case
      when p_state = 'disabled' then 'disabled'
      when p_note is not null and btrim(p_note) <> '' then 'new'
      when p_state = 'ready' then case when coalesce(
             case when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') then p_tag end, tag)
             is null then 'new' else 'ready' end
      when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') and state in ('new', 'failed')
        then 'ready'
      else state end,
    tries = case when p_note is not null and btrim(p_note) <> '' then 0 else tries end,
    next_try_at = case when p_note is not null and btrim(p_note) <> '' then now() else next_try_at end,
    updated_at = now()
  where uid = p_uid;
  return uhm_ai_sticker_get(p_uid);
end $$;

create or replace function public.uhm_ai_sticker_pack_set(p_name text, p_state text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if p_state not in ('active', 'disabled') then return false; end if;
  insert into uhm_ai_sticker_packs (name, state, source) values (left(p_name, 64), p_state, 'group')
  on conflict (name) do update set state = excluded.state;
  return true;
end $$;

create or replace function public.uhm_ai_sticker_pack_delete(p_name text) returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n int;
begin
  delete from uhm_ai_stickers where set_name = p_name;
  get diagnostics n = row_count;
  delete from uhm_ai_sticker_packs where name = p_name;
  return n;
end $$;

-- ─── stickers: the background analysis ───────────────────────────────────────────────
create or replace function public.uhm_ai_sticker_learn_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_stickers where state = 'new' and next_try_at <= now()) $$;

-- The next stickers to analyse (claimed for 10 minutes × tries): the admins' first.
create or replace function public.uhm_ai_sticker_take(p_limit integer default 3) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with t as (
    update uhm_ai_stickers s set tries = s.tries + 1, next_try_at = now() + (s.tries + 1) * interval '10 minutes'
    where s.uid in (select uid from uhm_ai_stickers where state = 'new' and next_try_at <= now()
                    order by (note is not null) desc, (source = 'admin') desc, (source = 'pack') desc, seen desc,
                             created_at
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
begin
  update uhm_ai_stickers set
    tag = case when locked and tag is not null then tag
               when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye') then p_tag else tag end,
    intensity = case when locked then intensity else least(greatest(coalesce(p_intensity, 1), 1), 3) end,
    meaning = left(coalesce(btrim(p_meaning), ''), 300),
    use_when = left(coalesce(btrim(p_use_when), ''), 300),
    avoid = left(coalesce(btrim(p_avoid), ''), 200),
    -- an admin's description vouches for the sticker
    safe = coalesce(p_safe, true) or note is not null,
    state = case when not (coalesce(p_safe, true) or note is not null) then 'disabled'
                 when coalesce(case when locked and tag is not null then tag end,
                               case when p_tag in ('laugh', 'mock', 'wow', 'ok', 'win', 'lose', 'sulk', 'bye')
                                    then p_tag end, tag) is null then 'failed'
                 else 'ready' end,
    analyzed_seen = seen, tries = 0, updated_at = now()
  where uid = p_uid and state = 'new';
  return found;
end $$;

create or replace function public.uhm_ai_sticker_fail(p_uid text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_stickers set state = case when tries >= 4 then
                                          case when tag is not null then 'ready' else 'failed' end
                                        else state end, updated_at = now()
  where uid = p_uid and state = 'new' $$;

-- ─── stickers: sending ───────────────────────────────────────────────────────────────
-- How much teasing a member gets: 0 none (hand-written profile says so, or a newcomer),
-- 1 normal, 2 more.
create or replace function public.uhm_ai_sticker_mock_level(p_chat bigint, p_user bigint) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(
    (select p.mock::int from uhm_ai_profiles p where p.user_id = p_user),
    case when coalesce((select (m.stats->>'msgs')::int from uhm_ai_user_memory m where m.user_id = p_user), 0) >= 3
              or (select count(*) from (select 1 from uhm_group_activity_messages a
                                         where a.chat_id = p_chat and a.user_id = p_user
                                           and a.sent_at > now() - interval '30 days' limit 15) x) >= 15
         then 1 else 0 end) $$;

-- One sticker of the tag for this member, or null (switched off, too soon, nothing fitting).
create or replace function public.uhm_ai_sticker_pick(p_chat bigint, p_user bigint, p_tag text,
  p_reason text default 'chat') returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  v_cap int;
  v_level int;
  v_mocking boolean := p_tag in ('mock', 'lose');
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
  if exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat and created_at > now() - interval '12 seconds')
  then
    return null;
  end if;
  if p_user is not null and exists (select 1 from uhm_ai_sticker_log where chat_id = p_chat and user_id = p_user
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
  select st.* into v from uhm_ai_stickers st
  left join uhm_ai_sticker_packs pk on pk.name = st.set_name
  where st.state = 'ready' and st.safe and st.tag = p_tag and st.intensity <= v_cap
    and coalesce(pk.state, 'active') = 'active'
    and st.uid not in (select l.uid from uhm_ai_sticker_log l where l.chat_id = p_chat
                       order by l.created_at desc limit 15)
  order by random() * (1 + least(st.seen, 20) / 5.0 + case when st.note is not null or st.source = 'admin'
                                                            then 2 else 0 end) desc
  limit 1;
  if not found then return null; end if;
  insert into uhm_ai_sticker_log (chat_id, user_id, uid, reason)
  values (p_chat, p_user, v.uid, case when p_reason = 'loss' then 'loss' else 'chat' end);
  update uhm_ai_stickers set uses = uses + 1, last_used_at = now() where uid = v.uid;
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'sticker_' || coalesce(p_reason, 'chat'), 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('uid', v.uid, 'file_id', v.file_id, 'tag', v.tag, 'intensity', v.intensity);
end $$;

-- Telegram refused the file (deleted pack…): never again.
create or replace function public.uhm_ai_sticker_broken(p_uid text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_stickers set state = 'failed', updated_at = now() where uid = p_uid $$;

-- The tags the chat model may ask for (ready stickers exist), or [] when switched off.
create or replace function public.uhm_ai_sticker_tags() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((select jsonb_agg(distinct st.tag) from uhm_ai_stickers st
                   left join uhm_ai_sticker_packs pk on pk.name = st.set_name
                   where st.state = 'ready' and st.safe and st.tag is not null
                     and coalesce(pk.state, 'active') = 'active'
                     and exists (select 1 from uhm_ai_settings s where s.id and s.sticker_mode <> 'off')),
                  '[]'::jsonb) $$;

-- ─── stickers: game losses ───────────────────────────────────────────────────────────
-- Finished games of the last 10 minutes not looked at yet (each once): who lost, where.
create or replace function public.uhm_ai_sticker_loss_due() returns boolean
  language plpgsql stable security definer set search_path = public, pg_temp
  as $$
begin
  if not exists (select 1 from uhm_ai_settings where id and enabled and sticker_loss and sticker_mode <> 'off') then
    return false;
  end if;
  begin
    if exists (select 1 from uhm_dooz_games g where g.status = 'won' and g.updated_at > now() - interval '10 minutes'
                 and g.message_id is not null and g.o_user_id is not null
                 and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'dooz' and x.game_id = g.id)) then
      return true;
    end if;
  exception when undefined_table or undefined_column then null;
  end;
  begin
    if exists (select 1 from uhm_duels d where d.status = 'won' and d.updated_at > now() - interval '10 minutes'
                 and d.message_id is not null and d.winner_id is not null and d.opponent_id is not null
                 and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'duel' and x.game_id = d.id)) then
      return true;
    end if;
  exception when undefined_table or undefined_column then null;
  end;
  begin
    if exists (select 1 from uhm_dooz_casual_games c where c.status = 'won' and c.chat_id is not null
                 and c.message_id is not null and c.updated_at > now() - interval '10 minutes'
                 and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'casual' and x.game_id = c.id)) then
      return true;
    end if;
  exception when undefined_table or undefined_column then null;
  end;
  return false;
end $$;

create or replace function public.uhm_ai_sticker_losses(p_limit integer default 10) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_rows jsonb;
begin
  if not exists (select 1 from uhm_ai_settings where id and enabled and sticker_loss and sticker_mode <> 'off') then
    return v_out;
  end if;
  begin
    with g as (
      select 'dooz'::text as kind, d.id, d.chat_id, d.message_id,
             case when d.winner_id = d.x_user_id then d.o_user_id else d.x_user_id end as loser
      from uhm_dooz_games d
      where d.status = 'won' and d.updated_at > now() - interval '10 minutes' and d.message_id is not null
        and d.o_user_id is not null and d.winner_id is not null
        and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'dooz' and x.game_id = d.id)
      order by d.updated_at limit p_limit
    ), ins as (
      insert into uhm_ai_sticker_games (kind, game_id, chat_id, loser)
      select kind, id, chat_id, loser from g on conflict do nothing returning kind, game_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('kind', g.kind, 'game_id', g.id, 'chat_id', g.chat_id,
                                                 'message_id', g.message_id, 'loser', g.loser)), '[]'::jsonb)
      into v_rows from g join ins on ins.game_id = g.id;
    v_out := v_out || v_rows;
  exception when undefined_table or undefined_column then null;
  end;
  begin
    with g as (
      select 'duel'::text as kind, d.id, d.chat_id, d.message_id,
             case when d.winner_id = d.challenger_id then d.opponent_id else d.challenger_id end as loser
      from uhm_duels d
      where d.status = 'won' and d.updated_at > now() - interval '10 minutes' and d.message_id is not null
        and d.winner_id is not null and d.opponent_id is not null
        and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'duel' and x.game_id = d.id)
      order by d.updated_at limit p_limit
    ), ins as (
      insert into uhm_ai_sticker_games (kind, game_id, chat_id, loser)
      select kind, id, chat_id, loser from g on conflict do nothing returning kind, game_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('kind', g.kind, 'game_id', g.id, 'chat_id', g.chat_id,
                                                 'message_id', g.message_id, 'loser', g.loser)), '[]'::jsonb)
      into v_rows from g join ins on ins.game_id = g.id;
    v_out := v_out || v_rows;
  exception when undefined_table or undefined_column then null;
  end;
  begin
    -- friendly dooz in a group; against the bot only when the bot won
    with g as (
      select 'casual'::text as kind, c.id, c.chat_id, c.message_id,
             case when c.winner = 'X' then c.o_user else c.x_user end as loser
      from uhm_dooz_casual_games c
      where c.status = 'won' and c.chat_id is not null and c.message_id is not null
        and c.updated_at > now() - interval '10 minutes'
        and not exists (select 1 from uhm_ai_sticker_games x where x.kind = 'casual' and x.game_id = c.id)
      order by c.updated_at limit p_limit
    ), ins as (
      insert into uhm_ai_sticker_games (kind, game_id, chat_id, loser)
      select kind, id, chat_id, loser from g on conflict do nothing returning kind, game_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('kind', g.kind, 'game_id', g.id, 'chat_id', g.chat_id,
                                                 'message_id', g.message_id, 'loser', g.loser)), '[]'::jsonb)
      into v_rows from g join ins on ins.game_id = g.id where g.loser is not null;
    v_out := v_out || v_rows;
  exception when undefined_table or undefined_column then null;
  end;
  return v_out;
end $$;

create or replace function public.uhm_ai_sticker_mocked(p_kind text, p_game bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_sticker_games set mocked = true where kind = p_kind and game_id = p_game $$;

create or replace function public.uhm_ai_sticker_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select uhm_ai_sticker_learn_due() or uhm_ai_sticker_loss_due() $$;

-- ─── stickers: the panel ─────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_sticker_settings(p_mode text default null, p_learn boolean default null,
  p_loss boolean default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    sticker_mode = case when p_mode in ('off', 'mild', 'medium', 'spicy') then p_mode else sticker_mode end,
    sticker_learn = coalesce(p_learn, sticker_learn),
    sticker_loss = coalesce(p_loss, sticker_loss),
    updated_at = now()
  where id $$;

create or replace function public.uhm_ai_sticker_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'mode', sticker_mode, 'learn', sticker_learn,
                                           'loss', sticker_loss)
                 from uhm_ai_settings where id),
    'states', coalesce((select jsonb_object_agg(state, n) from (select state, count(*) n from uhm_ai_stickers
                                                                 group by state) x), '{}'::jsonb),
    'tags', coalesce((select jsonb_object_agg(tag, n) from (select tag, count(*) n from uhm_ai_stickers
                                                             where state = 'ready' and tag is not null
                                                             group by tag) x), '{}'::jsonb),
    'sources', coalesce((select jsonb_object_agg(source, n) from (select source, count(*) n from uhm_ai_stickers
                                                                   group by source) x), '{}'::jsonb),
    'packs', coalesce((select jsonb_agg(jsonb_build_object('name', p.name, 'title', p.title, 'state', p.state,
                                                           'total', p.total, 'ready', p.ready)
                                        order by p.total desc)
                       from (select pk.name, pk.title, pk.state,
                                    (select count(*) from uhm_ai_stickers s where s.set_name = pk.name) total,
                                    (select count(*) from uhm_ai_stickers s where s.set_name = pk.name
                                       and s.state = 'ready') ready
                             from uhm_ai_sticker_packs pk where pk.source = 'admin' or pk.state = 'disabled'
                             order by pk.created_at desc limit 12) p), '[]'::jsonb),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope like 'sticker\_%'), '{}'::jsonb),
    'top', coalesce((select jsonb_agg(jsonb_build_object('uid', t.uid, 'emoji', t.emoji, 'tag', t.tag,
                                                         'seen', t.seen, 'uses', t.uses) order by t.seen desc)
                     from (select * from uhm_ai_stickers where source = 'group' and state = 'ready'
                           order by seen desc limit 5) t), '[]'::jsonb)
  ) $$;

-- ─── chat claim: + the sticker tags the model may ask for ───────────────────────────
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
    'stickers', uhm_ai_sticker_tags(),
    'live', jsonb_build_object('photo', s.photo_mode, 'photo_daily', s.photo_daily, 'memory', s.memory_mode,
                               'remind', s.remind_mode, 'mod', s.mod_mode, 'keep', s.chat_keep_min,
                               'sticker', s.sticker_mode));
end $$;

-- ─── panel: + the number of hand-written profiles, sticker counters ─────────────────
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
                                                       or scope like 'memory\_%' or scope like 'act\_%'
                                                       or scope like 'sticker\_%')
                         and scope not like 'chat\_cap\_%'), '{}'::jsonb),
    'people', (select count(distinct user_id) from uhm_ai_chat_log
               where role = 'user' and created_at >= (uhm_ai_today()::timestamp at time zone 'Asia/Tehran')),
    'memories', (select count(*) from uhm_ai_user_memory),
    'profiles', (select count(*) from uhm_ai_profiles),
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

-- ─── cron hooks / cleanup: + sticker analysis and game losses ───────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due()
      or uhm_ai_remind_due() or uhm_ai_sticker_due() $$;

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
  delete from uhm_ai_user_memory where updated_at < now() - interval '180 days';
  delete from uhm_ai_sticker_log where created_at < now() - interval '14 days';
  delete from uhm_ai_sticker_games where created_at < now() - interval '3 days';
  delete from uhm_ai_stickers where state = 'failed' and source = 'group' and updated_at < now() - interval '30 days';
  delete from uhm_ai_stickers where source = 'group' and state = 'new' and seen <= 1 and tries >= 4
    and updated_at < now() - interval '7 days' $$;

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
