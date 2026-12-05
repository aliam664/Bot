-- AI help assistant (uhm-ai-assistant): a pool of provider API keys managed by the bot
-- admins in the bot's private chat, per-user / per-group daily limits, an answer cache
-- (question hash only — question text is never stored) and a wait list of users to tag
-- when answering is possible again.
--
-- Security
--   * API keys live only in Supabase Vault (encrypted); uhm_ai_keys keeps the vault id,
--     a SHA-256 of the key (duplicate check) and the last 4 characters (display).
--   * Every table has RLS on and no policies; every function is SECURITY DEFINER and
--     executable by service_role only (see the grants at the end).

-- ─── tables ──────────────────────────────────────────────────────────────────────────
create table public.uhm_ai_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  user_daily integer not null default 5 check (user_daily between 0 and 100),
  group_daily integer not null default 40 check (group_daily between 0 and 2000),
  min_gap_seconds integer not null default 20 check (min_gap_seconds between 0 and 600),
  exhausted_since timestamptz,
  admins_notified_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.uhm_ai_settings (id) values (true);

create table public.uhm_ai_keys (
  id bigint generated always as identity primary key,
  provider text not null check (provider in ('gemini', 'groq', 'openrouter', 'cloudflare')),
  secret_id uuid not null,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (length(hint) <= 8),
  status text not null default 'active' check (status in ('active', 'paused', 'invalid')),
  cooldown_until timestamptz,
  cooldown_reason text,
  last_error text,
  added_by bigint,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  ok_total bigint not null default 0,
  fail_total bigint not null default 0
);

-- One row per usable model of a key ("slot"). rank: lower = preferred.
create table public.uhm_ai_models (
  key_id bigint not null references public.uhm_ai_keys (id) on delete cascade,
  model text not null check (length(model) between 1 and 120),
  rank integer not null default 50,
  enabled boolean not null default true,
  cooldown_until timestamptz,
  cooldown_reason text,
  last_used_at timestamptz,
  ok_total bigint not null default 0,
  fail_total bigint not null default 0,
  primary key (key_id, model)
);

-- Daily counters (Tehran day): 'u:<user>', 'g:<chat>', 'answer', 'cache', 'fail', 'busy'.
create table public.uhm_ai_usage (
  day date not null,
  scope text not null,
  n integer not null default 0,
  primary key (day, scope)
);

create table public.uhm_ai_last_ask (
  user_id bigint primary key,
  asked_at timestamptz not null
);

create table public.uhm_ai_cache (
  qhash text primary key check (qhash ~ '^[0-9a-f]{64}$'),
  answer text not null,
  created_at timestamptz not null default now(),
  hits integer not null default 0
);

create table public.uhm_ai_waitlist (
  chat_id bigint not null check (chat_id < 0),
  user_id bigint not null check (user_id > 0),
  name text not null,
  thread_id bigint,
  created_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);

-- Admin private-chat state (waiting for a pasted key).
create table public.uhm_ai_sessions (
  user_id bigint primary key,
  state text not null check (state in ('await_key')),
  provider text check (provider in ('gemini', 'groq', 'openrouter', 'cloudflare')),
  expires_at timestamptz not null
);

alter table public.uhm_ai_settings enable row level security;
alter table public.uhm_ai_keys enable row level security;
alter table public.uhm_ai_models enable row level security;
alter table public.uhm_ai_usage enable row level security;
alter table public.uhm_ai_last_ask enable row level security;
alter table public.uhm_ai_cache enable row level security;
alter table public.uhm_ai_waitlist enable row level security;
alter table public.uhm_ai_sessions enable row level security;
revoke all on table public.uhm_ai_settings, public.uhm_ai_keys, public.uhm_ai_models, public.uhm_ai_usage,
  public.uhm_ai_last_ask, public.uhm_ai_cache, public.uhm_ai_waitlist, public.uhm_ai_sessions
  from anon, authenticated;

-- ─── helpers ─────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_today() returns date
  language sql stable security definer set search_path = public, pg_temp
  as $$ select (now() at time zone 'Asia/Tehran')::date $$;

-- Usable (key, model) slots right now.
create or replace function public.uhm_ai_capacity() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'available', (select count(*) from uhm_ai_keys k join uhm_ai_models m on m.key_id = k.id
                  where k.status = 'active' and m.enabled
                    and (k.cooldown_until is null or k.cooldown_until <= now())
                    and (m.cooldown_until is null or m.cooldown_until <= now())),
    'slots', (select count(*) from uhm_ai_keys k join uhm_ai_models m on m.key_id = k.id
              where k.status = 'active' and m.enabled),
    'keys', (select count(*) from uhm_ai_keys where status = 'active'),
    'next_at', (select min(greatest(coalesce(k.cooldown_until, now()), coalesce(m.cooldown_until, now())))
                from uhm_ai_keys k join uhm_ai_models m on m.key_id = k.id
                where k.status = 'active' and m.enabled)
  ) $$;

create or replace function public.uhm_ai_note(p_what text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), p_what, 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1 $$;

-- ─── settings ────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_settings_update(
  p_enabled boolean default null,
  p_user_daily integer default null,
  p_group_daily integer default null,
  p_min_gap integer default null
) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    enabled = coalesce(p_enabled, enabled),
    user_daily = least(greatest(coalesce(p_user_daily, user_daily), 0), 100),
    group_daily = least(greatest(coalesce(p_group_daily, group_daily), 0), 2000),
    min_gap_seconds = least(greatest(coalesce(p_min_gap, min_gap_seconds), 0), 600),
    updated_at = now()
  where id
  returning to_jsonb(uhm_ai_settings.*) - 'id' $$;

-- ─── limits ──────────────────────────────────────────────────────────────────────────
-- {ok:true, used, limit} or {ok:false, reason: disabled|gap|user_daily|group_daily, wait?, limit?}
create or replace function public.uhm_ai_quota_take(p_chat bigint, p_user bigint, p_unlimited boolean default false)
  returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s uhm_ai_settings;
  d date := uhm_ai_today();
  v_last timestamptz;
  v_user integer;
  v_group integer;
begin
  select * into s from uhm_ai_settings where id;
  if not found or not s.enabled then
    return jsonb_build_object('ok', false, 'reason', 'disabled');
  end if;
  if not coalesce(p_unlimited, false) then
    perform pg_advisory_xact_lock(hashtext('uhm_ai_quota'), hashtext(p_user::text));
    select asked_at into v_last from uhm_ai_last_ask where user_id = p_user;
    if v_last is not null and v_last > now() - make_interval(secs => s.min_gap_seconds) then
      return jsonb_build_object('ok', false, 'reason', 'gap',
        'wait', greatest(1, ceil(extract(epoch from (v_last + make_interval(secs => s.min_gap_seconds) - now()))))::int);
    end if;
    select n into v_user from uhm_ai_usage where day = d and scope = 'u:' || p_user;
    if coalesce(v_user, 0) >= s.user_daily then
      return jsonb_build_object('ok', false, 'reason', 'user_daily', 'limit', s.user_daily);
    end if;
    select n into v_group from uhm_ai_usage where day = d and scope = 'g:' || p_chat;
    if coalesce(v_group, 0) >= s.group_daily then
      return jsonb_build_object('ok', false, 'reason', 'group_daily', 'limit', s.group_daily);
    end if;
  end if;
  insert into uhm_ai_last_ask (user_id, asked_at) values (p_user, now())
    on conflict (user_id) do update set asked_at = excluded.asked_at;
  insert into uhm_ai_usage (day, scope, n) values (d, 'u:' || p_user, 1), (d, 'g:' || p_chat, 1)
    on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('ok', true, 'used', coalesce(v_user, 0) + 1, 'limit', s.user_daily);
end $$;

-- Gives the question back when no answer could be produced.
create or replace function public.uhm_ai_quota_refund(p_chat bigint, p_user bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_usage set n = greatest(n - 1, 0)
    where day = uhm_ai_today() and scope in ('u:' || p_user, 'g:' || p_chat);
  delete from uhm_ai_last_ask where user_id = p_user $$;

-- ─── cache ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_cache_get(p_hash text) returns text
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_cache set hits = hits + 1
    where qhash = p_hash and created_at > now() - interval '14 days'
  returning answer $$;

create or replace function public.uhm_ai_cache_put(p_hash text, p_answer text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_cache (qhash, answer) values (p_hash, left(p_answer, 4000))
  on conflict (qhash) do update set answer = excluded.answer, created_at = now(), hits = 0 $$;

-- ─── provider keys ───────────────────────────────────────────────────────────────────
-- p_models: [{model, rank, cooldown_until?, cooldown_reason?}]
create or replace function public.uhm_ai_key_add(
  p_provider text,
  p_secret text,
  p_hash text,
  p_hint text,
  p_models jsonb,
  p_added_by bigint,
  p_cooldown_until timestamptz default null,
  p_cooldown_reason text default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_secret uuid;
  v_id bigint;
begin
  if exists (select 1 from uhm_ai_keys where key_hash = p_hash) then
    return jsonb_build_object('error', 'duplicate');
  end if;
  if jsonb_typeof(p_models) <> 'array' or jsonb_array_length(p_models) = 0 then
    return jsonb_build_object('error', 'no_models');
  end if;
  v_secret := vault.create_secret(p_secret, 'uhm_ai_key_' || left(p_hash, 24), 'UHM AI assistant provider key');
  insert into uhm_ai_keys (provider, secret_id, key_hash, hint, added_by, cooldown_until, cooldown_reason)
    values (p_provider, v_secret, p_hash, right(p_hint, 4), p_added_by, p_cooldown_until, p_cooldown_reason)
    returning id into v_id;
  insert into uhm_ai_models (key_id, model, rank, cooldown_until, cooldown_reason)
    select v_id, x->>'model', coalesce((x->>'rank')::int, 50),
           nullif(x->>'cooldown_until', '')::timestamptz, x->>'cooldown_reason'
    from jsonb_array_elements(p_models) x
    where coalesce(x->>'model', '') <> ''
    on conflict do nothing;
  return jsonb_build_object('id', v_id);
end $$;

-- Re-classification after "test": replaces the model list and clears the cooldowns.
create or replace function public.uhm_ai_key_refresh(
  p_id bigint,
  p_models jsonb,
  p_cooldown_until timestamptz default null,
  p_cooldown_reason text default null
) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  update uhm_ai_keys set status = case when status = 'invalid' then 'active' else status end,
    cooldown_until = p_cooldown_until, cooldown_reason = p_cooldown_reason, last_error = null
  where id = p_id;
  if not found then return false; end if;
  delete from uhm_ai_models where key_id = p_id;
  insert into uhm_ai_models (key_id, model, rank, cooldown_until, cooldown_reason)
    select p_id, x->>'model', coalesce((x->>'rank')::int, 50),
           nullif(x->>'cooldown_until', '')::timestamptz, x->>'cooldown_reason'
    from jsonb_array_elements(coalesce(p_models, '[]'::jsonb)) x
    where coalesce(x->>'model', '') <> ''
    on conflict do nothing;
  return true;
end $$;

create or replace function public.uhm_ai_key_set_status(p_id bigint, p_status text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if p_status not in ('active', 'paused') then return false; end if;
  update uhm_ai_keys set status = p_status where id = p_id and status <> 'invalid';
  return found;
end $$;

create or replace function public.uhm_ai_key_delete(p_id bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_secret uuid;
begin
  delete from uhm_ai_keys where id = p_id returning secret_id into v_secret;
  if v_secret is null then return false; end if;
  delete from vault.secrets where id = v_secret;
  return true;
end $$;

create or replace function public.uhm_ai_key_secret(p_id bigint) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', k.id, 'provider', k.provider, 'secret', s.decrypted_secret)
  from uhm_ai_keys k join vault.decrypted_secrets s on s.id = k.secret_id
  where k.id = p_id $$;

-- Ordered candidates for one question: best rank first, least recently used first, at
-- most 2 keys per (provider, model) so one broken model cannot eat the time budget.
create or replace function public.uhm_ai_candidates(p_limit integer default 6) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with c as (
    select k.id as key_id, k.provider, m.model, m.rank, m.last_used_at, s.decrypted_secret as secret,
           row_number() over (partition by k.provider, m.model
                              order by m.last_used_at nulls first, k.id) as nth
    from uhm_ai_keys k
    join uhm_ai_models m on m.key_id = k.id
    join vault.decrypted_secrets s on s.id = k.secret_id
    where k.status = 'active' and m.enabled
      and (k.cooldown_until is null or k.cooldown_until <= now())
      and (m.cooldown_until is null or m.cooldown_until <= now())
  )
  select coalesce(jsonb_agg(jsonb_build_object('key_id', key_id, 'provider', provider, 'model', model,
                                               'secret', secret)
                            order by rank, last_used_at nulls first, key_id), '[]'::jsonb)
  from (select * from c where nth <= 2 order by rank, last_used_at nulls first, key_id
        limit least(greatest(coalesce(p_limit, 6), 1), 12)) x $$;

-- Outcome of one provider call.
--   ok | model_cooldown | key_cooldown | model_disabled | invalid | error
-- Returns {notify:true} when a key has just become invalid (tell the admins once).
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
begin
  if p_outcome = 'ok' then
    update uhm_ai_models set last_used_at = now(), ok_total = ok_total + 1,
      cooldown_until = null, cooldown_reason = null
    where key_id = p_key and model = p_model;
    update uhm_ai_keys set last_ok_at = now(), ok_total = ok_total + 1, last_error = null where id = p_key;
    return jsonb_build_object('notify', false);
  end if;

  update uhm_ai_keys set fail_total = fail_total + 1, last_error = left(p_reason, 200) where id = p_key;
  update uhm_ai_models set last_used_at = now(), fail_total = fail_total + 1 where key_id = p_key and model = p_model;

  if p_outcome in ('model_cooldown', 'error') then
    update uhm_ai_models set cooldown_until = coalesce(p_until, now() + interval '2 minutes'),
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

-- All slots are resting: remember since when; true once per 6 hours (notify the admins).
create or replace function public.uhm_ai_mark_exhausted() returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_notify boolean;
begin
  update uhm_ai_settings set
    exhausted_since = coalesce(exhausted_since, now()),
    admins_notified_at = case when admins_notified_at is null or admins_notified_at < now() - interval '6 hours'
                              then now() else admins_notified_at end
  where id
  returning admins_notified_at = now() into v_notify;
  return coalesce(v_notify, false);
end $$;

-- ─── wait list ───────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_wait_add(p_chat bigint, p_user bigint, p_name text, p_thread bigint default null)
  returns integer
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_waitlist (chat_id, user_id, name, thread_id)
    values (p_chat, p_user, left(coalesce(nullif(p_name, ''), 'کاربر'), 80), p_thread)
  on conflict (chat_id, user_id) do update set name = excluded.name, thread_id = excluded.thread_id, created_at = now();
  select count(*)::int from uhm_ai_waitlist where chat_id = p_chat $$;

-- Cheap check for the cron job: someone is waiting and a slot is free again.
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_waitlist)
     and (uhm_ai_capacity()->>'available')::int > 0 $$;

-- When a slot is free: removes and returns up to p_max waiting users (oldest first).
-- Entries older than 24 hours are dropped without a notification.
create or replace function public.uhm_ai_wait_take(p_max integer default 200) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_items jsonb;
begin
  delete from uhm_ai_waitlist where created_at < now() - interval '24 hours';
  if (uhm_ai_capacity()->>'available')::int = 0 then
    return jsonb_build_object('available', false, 'items', '[]'::jsonb);
  end if;
  update uhm_ai_settings set exhausted_since = null, admins_notified_at = null where id;
  with picked as (
    select chat_id, user_id from uhm_ai_waitlist order by created_at
    limit least(greatest(coalesce(p_max, 200), 1), 500)
  ), gone as (
    delete from uhm_ai_waitlist w using picked p
    where w.chat_id = p.chat_id and w.user_id = p.user_id
    returning w.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('chat_id', chat_id, 'user_id', user_id, 'name', name,
                                               'thread_id', thread_id) order by chat_id, created_at), '[]'::jsonb)
    into v_items from gone;
  return jsonb_build_object('available', true, 'items', v_items);
end $$;

-- ─── admin sessions ──────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_session_get(p_user bigint) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('state', state, 'provider', provider)
  from uhm_ai_sessions where user_id = p_user and expires_at > now() $$;

create or replace function public.uhm_ai_session_set(p_user bigint, p_state text, p_provider text default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_sessions (user_id, state, provider, expires_at)
    values (p_user, p_state, p_provider, now() + interval '10 minutes')
  on conflict (user_id) do update set state = excluded.state, provider = excluded.provider,
    expires_at = excluded.expires_at $$;

create or replace function public.uhm_ai_session_clear(p_user bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ delete from uhm_ai_sessions where user_id = p_user $$;

-- ─── admin panel data (no secrets) ───────────────────────────────────────────────────
create or replace function public.uhm_ai_admin_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select to_jsonb(s.*) - 'id' from uhm_ai_settings s where s.id),
    'capacity', uhm_ai_capacity(),
    'waiting', (select count(*) from uhm_ai_waitlist),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope in ('answer', 'cache', 'fail', 'busy')), '{}'::jsonb),
    'keys', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'provider', k.provider, 'hint', k.hint, 'status', k.status,
        'cooldown_until', k.cooldown_until, 'cooldown_reason', k.cooldown_reason, 'last_error', k.last_error,
        'created_at', k.created_at, 'last_ok_at', k.last_ok_at, 'ok_total', k.ok_total, 'fail_total', k.fail_total,
        'models', coalesce((select jsonb_agg(jsonb_build_object(
                     'model', m.model, 'rank', m.rank, 'enabled', m.enabled, 'cooldown_until', m.cooldown_until,
                     'cooldown_reason', m.cooldown_reason, 'ok_total', m.ok_total) order by m.rank, m.model)
                   from uhm_ai_models m where m.key_id = k.id), '[]'::jsonb)
      ) order by k.id) from uhm_ai_keys k), '[]'::jsonb)
  ) $$;

-- ─── housekeeping (daily cron) ───────────────────────────────────────────────────────
create or replace function public.uhm_ai_maintain() returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  delete from uhm_ai_cache where created_at < now() - interval '14 days';
  delete from uhm_ai_usage where day < uhm_ai_today() - 35;
  delete from uhm_ai_last_ask where asked_at < now() - interval '1 day';
  delete from uhm_ai_sessions where expires_at < now();
  delete from uhm_ai_waitlist where created_at < now() - interval '24 hours' $$;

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
