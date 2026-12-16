-- uhm-ai-assistant: a reserve of every limit for chat, usage counting per slot, faster chat.
--
--   * usage        every provider call is counted per slot and quota day (uhm_ai_slot_usage:
--                  requests + tokens; the Gemini day ends at midnight Pacific, the others at
--                  00:00 UTC). Caps: published ones (Groq free: 1000 requests / 200K tokens a
--                  day per model; OpenRouter free: 50 a day per account …) or LEARNED — when a
--                  slot hits its daily limit, what it used that day becomes its cap
--                  (uhm_ai_models.cap_req); a slot that does more without a limit raises it.
--   * reserve      settings.ai_reserve (default 40 %) of every limit is kept for chat:
--                  uhm_ai_candidates(p_tier) — 'chat' (chat turns, behaviour, a member's
--                  question / photo help) may use 100 %, 'mid' (photo scores, automatic answers,
--                  memory) 100 − reserve/2 % (80 %), 'bg' (sticker analysis, knowledge base
--                  learning, drafts, checks, re-reviews) 100 − reserve % (60 %). /ai shows the
--                  usage and changes the reserve (➖ / ➕).
--   * stickers     at most settings.sticker_daily (60) sticker analyses a day (255 in one day used
--                  up the Gemini quota on 2026-12-15), and only while a 'bg' slot is free.
--   * latency      uhm_ai_latency: first visible text / whole answer of every chat turn (/ai).
--   * Gemini       more models per key (each has its own free quota), the quick ones first (measured
--                  2026-12-15: 3.1 / 3.5 flash-lite, 3.6 / 3.5 / 3 preview flash answer in 1–4 s with
--                  "minimal" thinking; 3.7 / 3.8 flash, Gemma 4 and Gemini 4 Hydrogen are slower);
--                  2.5 flash-lite is gone for new keys.

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column ai_reserve smallint not null default 40 check (ai_reserve between 0 and 80),
  add column sticker_daily smallint not null default 60 check (sticker_daily between 0 and 1000);

-- ─── caps and usage ──────────────────────────────────────────────────────────────────
alter table public.uhm_ai_models
  add column cap_req integer check (cap_req is null or cap_req > 0),
  add column cap_tok bigint check (cap_tok is null or cap_tok > 0),
  add column cap_learned_at timestamptz;

create table public.uhm_ai_slot_usage (
  day date not null,
  key_id bigint not null references public.uhm_ai_keys (id) on delete cascade,
  model text not null,
  req integer not null default 0,
  tok bigint not null default 0,
  -- the first call counted that day (a cap is learned only from a fully counted day)
  since timestamptz not null default now(),
  primary key (day, key_id, model)
);
alter table public.uhm_ai_slot_usage enable row level security;
revoke all on table public.uhm_ai_slot_usage from anon, authenticated;

-- The time zone of a provider's daily quota.
create or replace function public.uhm_ai_quota_tz(p_provider text) returns text
  language sql immutable set search_path = public, pg_temp
  as $$ select case when p_provider = 'gemini' then 'America/Los_Angeles' else 'UTC' end $$;

create or replace function public.uhm_ai_quota_day(p_provider text) returns date
  language sql stable set search_path = public, pg_temp
  as $$ select (now() at time zone uhm_ai_quota_tz(p_provider))::date $$;

-- Published / known free caps: {"req": requests a day, "tok": tokens a day, "scope": model | key}.
-- Unknown values stay out (no limit is assumed); a learned cap (uhm_ai_models.cap_req) wins.
create or replace function public.uhm_ai_cap_default(p_provider text, p_model text) returns jsonb
  language sql immutable set search_path = public, pg_temp
  as $$
  select (case
    when p_provider = 'groq' then '{"req": 1000, "tok": 200000, "scope": "model"}'
    when p_provider = 'gemini' and p_model ~ '^gemma' then '{"req": 1500, "scope": "model"}'
    when p_provider = 'gemini' then '{"req": 250, "scope": "model"}'
    when p_provider = 'openrouter' then '{"req": 50, "scope": "key"}'
    when p_provider = 'orcarouter' then '{"req": 50, "scope": "model"}'
    when p_provider = 'llm7' then '{"tok": 100000, "scope": "key"}'
    when p_provider = 'xkiro' then '{"tok": 5000000, "scope": "key"}'
    when p_provider = 'cloudflare' then '{"scope": "key"}'
    else '{"scope": "model"}' end)::jsonb $$;

-- How much of its daily limit a slot has used, in percent (0 when no cap is known).
create or replace function public.uhm_ai_slot_load(p_key bigint, p_provider text, p_model text,
  p_cap_req integer, p_cap_tok bigint) returns numeric
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with d as (
    select coalesce(p_cap_req, (c->>'req')::int) as req_cap, coalesce(p_cap_tok, (c->>'tok')::bigint) as tok_cap,
           c->>'scope' = 'key' as per_key
    from uhm_ai_cap_default(p_provider, p_model) c
  ), u as (
    select coalesce(sum(x.req), 0) as req, coalesce(sum(x.tok), 0) as tok
    from uhm_ai_slot_usage x, d
    where x.day = uhm_ai_quota_day(p_provider) and x.key_id = p_key and (d.per_key or x.model = p_model)
  )
  select greatest(case when d.req_cap > 0 then u.req * 100.0 / d.req_cap else 0 end,
                  case when d.tok_cap > 0 then u.tok * 100.0 / d.tok_cap else 0 end)
  from d, u $$;

-- The share of every limit a tier may use (null = all of it).
create or replace function public.uhm_ai_tier_pct(p_tier text) returns numeric
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select case coalesce(p_tier, 'chat') when 'chat' then null
              when 'mid' then 100 - s.ai_reserve / 2.0
              else 100 - s.ai_reserve end
  from uhm_ai_settings s where s.id $$;

-- Free slots (see 20261220090000) for one tier: background work never takes the chat reserve.
drop function if exists public.uhm_ai_candidates(integer, text);
create function public.uhm_ai_candidates(p_limit integer default 6, p_models text default null,
  p_tier text default 'chat') returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  with lim as (select uhm_ai_tier_pct(p_tier) as pct),
  c as (
    select k.id as key_id, k.provider, m.model, m.rank, m.last_used_at, s.decrypted_secret as secret,
           m.fail_streak >= 3 as shaky,
           row_number() over (partition by k.provider, m.model
                              order by m.fail_streak >= 3, m.last_used_at nulls first, k.id) as nth
    from uhm_ai_keys k
    join uhm_ai_models m on m.key_id = k.id
    join vault.decrypted_secrets s on s.id = k.secret_id
    cross join lim
    where k.status = 'active' and m.enabled
      and (k.cooldown_until is null or k.cooldown_until <= now())
      and (m.cooldown_until is null or m.cooldown_until <= now())
      and (p_models is null or m.model ~ p_models)
      and (lim.pct is null or uhm_ai_slot_load(k.id, k.provider, m.model, m.cap_req, m.cap_tok) < lim.pct)
  )
  select coalesce(jsonb_agg(jsonb_build_object('key_id', key_id, 'provider', provider, 'model', model,
                                               'secret', secret, 'shaky', shaky)
                            order by shaky, rank, last_used_at nulls first, key_id), '[]'::jsonb)
  from (select * from c where nth <= 2 order by shaky, rank, last_used_at nulls first, key_id
        limit least(greatest(coalesce(p_limit, 6), 1), 12)) x $$;

-- Outcome of one provider call (see 20261220090000) + the usage count and the learned cap.
-- 'cancel': the call was stopped because another slot won the race — counted, never a failure.
drop function if exists public.uhm_ai_slot_result(bigint, text, text, timestamptz, text);
create function public.uhm_ai_slot_result(
  p_key bigint,
  p_model text,
  p_outcome text,
  p_until timestamptz default null,
  p_reason text default null,
  p_tokens integer default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_was text;
  v_streak int;
  v_rest interval;
  v_provider text;
  v_use record;
begin
  select provider into v_provider from uhm_ai_keys where id = p_key;
  if v_provider is not null and coalesce(p_model, '') <> '' and p_outcome in ('ok', 'error', 'cancel') then
    insert into uhm_ai_slot_usage as u (day, key_id, model, req, tok)
    values (uhm_ai_quota_day(v_provider), p_key, p_model, 1, greatest(coalesce(p_tokens, 0), 0))
    on conflict (day, key_id, model) do update set req = u.req + 1, tok = u.tok + excluded.tok
    returning u.req, u.since into v_use;
  end if;
  if p_outcome = 'cancel' then
    return jsonb_build_object('notify', false);
  end if;

  if p_outcome = 'ok' then
    update uhm_ai_models set last_used_at = now(), ok_total = ok_total + 1, fail_streak = 0,
      cooldown_until = null, cooldown_reason = null,
      -- more worked than the learned cap: the cap was too low
      cap_req = case when cap_req is not null and v_use.req > cap_req then v_use.req else cap_req end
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

  -- the daily limit of a model: learn the cap from a day that was counted from its start
  if p_outcome = 'model_cooldown' and p_reason like 'daily%' and v_provider is not null then
    select x.req, x.since into v_use from uhm_ai_slot_usage x
    where x.day = uhm_ai_quota_day(v_provider) and x.key_id = p_key and x.model = p_model;
    if coalesce(v_use.req, 0) >= 10
       and v_use.since < (uhm_ai_quota_day(v_provider)::timestamp at time zone uhm_ai_quota_tz(v_provider))
                         + interval '1 hour' then
      update uhm_ai_models set cap_req = v_use.req, cap_learned_at = now() where key_id = p_key and model = p_model;
    end if;
  end if;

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

-- The reserve for chat (➖ / ➕ in /ai), 0–80 %.
create or replace function public.uhm_ai_reserve_set(p_value integer) returns integer
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set ai_reserve = least(greatest(coalesce(p_value, 40), 0), 80), updated_at = now()
  where id returning ai_reserve $$;

-- Today's usage of the active slots: per model (model-scoped limits) or per provider (account limits).
create or replace function public.uhm_ai_usage_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with s as (
    select k.id as key_id, k.provider, m.model, m.cap_req, m.cap_tok, uhm_ai_cap_default(k.provider, m.model) as c,
           coalesce(u.req, 0) as req, coalesce(u.tok, 0) as tok
    from uhm_ai_keys k
    join uhm_ai_models m on m.key_id = k.id
    left join uhm_ai_slot_usage u on u.day = uhm_ai_quota_day(k.provider) and u.key_id = k.id and u.model = m.model
    where k.status = 'active' and m.enabled
  ), rows as (
    select provider, model, count(*) as keys, sum(req) as req, sum(tok) as tok,
           sum(coalesce(cap_req, (c->>'req')::int)) as cap_req, sum(coalesce(cap_tok, (c->>'tok')::bigint)) as cap_tok,
           bool_or(cap_req is not null) as learned
    from s where c->>'scope' = 'model' group by provider, model
    union all
    select provider, '*', count(distinct key_id), sum(req), sum(tok),
           (select sum((uhm_ai_cap_default(x.provider, '')->>'req')::int) from (select distinct key_id, provider from s s2
              where s2.provider = s.provider) x),
           (select sum((uhm_ai_cap_default(x.provider, '')->>'tok')::bigint) from (select distinct key_id, provider from s s2
              where s2.provider = s.provider) x),
           false
    from s where c->>'scope' = 'key' group by provider
  )
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'keys', keys, 'req', req, 'tok', tok,
                                               'cap_req', cap_req, 'cap_tok', cap_tok, 'learned', learned)
                            order by provider, model), '[]'::jsonb)
  from rows $$;

-- ─── latency of the chat turns ───────────────────────────────────────────────────────
create table public.uhm_ai_latency (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind text not null check (length(kind) between 1 and 30),
  first_ms integer,
  total_ms integer,
  provider text,
  model text
);
create index uhm_ai_latency_created on public.uhm_ai_latency (created_at);
alter table public.uhm_ai_latency enable row level security;
revoke all on table public.uhm_ai_latency from anon, authenticated;

create or replace function public.uhm_ai_latency_add(p_kind text, p_first integer, p_total integer,
  p_provider text default null, p_model text default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  delete from uhm_ai_latency where created_at < now() - interval '30 days';
  insert into uhm_ai_latency (kind, first_ms, total_ms, provider, model)
  values (left(coalesce(p_kind, 'chat'), 30), greatest(p_first, 0), greatest(p_total, 0), left(p_provider, 30),
          left(p_model, 120)) $$;

-- ─── stickers: a daily cap, and only from the background share ───────────────────────
create or replace function public.uhm_ai_sticker_learn_left() returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select greatest(s.sticker_daily - coalesce((select n from uhm_ai_usage where day = uhm_ai_today()
                                                and scope = 'sticker_tried'), 0), 0)
  from uhm_ai_settings s where s.id $$;

create or replace function public.uhm_ai_sticker_learn_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select uhm_ai_sticker_learn_left() > 0
     and exists (select 1 from uhm_ai_stickers s where s.state = 'new' and s.next_try_at <= now()
                   and not exists (select 1 from uhm_ai_sticker_packs p where p.name = s.set_name
                                     and p.state = 'disabled'))
     and jsonb_array_length(uhm_ai_candidates(1, null, 'bg')) > 0 $$;

create or replace function public.uhm_ai_sticker_take(p_limit integer default 3) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_n int := least(greatest(coalesce(p_limit, 3), 1), 10, uhm_ai_sticker_learn_left());
  v jsonb;
begin
  if v_n <= 0 then return '[]'::jsonb; end if;
  with t as (
    update uhm_ai_stickers s set tries = s.tries + 1, next_try_at = now() + (s.tries + 1) * interval '10 minutes'
    where s.uid in (select x.uid from uhm_ai_stickers x
                    where x.state = 'new' and x.next_try_at <= now()
                      and not exists (select 1 from uhm_ai_sticker_packs p where p.name = x.set_name
                                        and p.state = 'disabled')
                    order by (x.note is not null) desc, (x.source = 'admin') desc, (x.source = 'pack') desc,
                             x.seen desc, x.created_at
                    limit v_n for update skip locked)
    returning s.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'uid', t.uid, 'file_id', t.file_id, 'thumb_id', t.thumb_id, 'kind', t.kind, 'emoji', t.emoji,
    'set_name', t.set_name, 'pack', (select p.title from uhm_ai_sticker_packs p where p.name = t.set_name),
    'note', t.note, 'contexts', t.contexts, 'locked', t.locked, 'tag', t.tag, 'intensity', t.intensity,
    'tries', t.tries, 'seen', t.seen)), '[]'::jsonb)
  into v from t;
  if jsonb_array_length(v) > 0 then
    insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'sticker_tried', jsonb_array_length(v))
    on conflict (day, scope) do update set n = uhm_ai_usage.n + excluded.n;
  end if;
  return v;
end $$;

-- ─── admin panel: + usage, reserve and latency ───────────────────────────────────────
create or replace function public.uhm_ai_admin_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select to_jsonb(s.*) - 'id' from uhm_ai_settings s where s.id),
    'capacity', uhm_ai_capacity(),
    'waiting', (select count(*) from uhm_ai_waitlist),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope in ('answer', 'cache', 'fail', 'busy', 'chat_chat',
                         'chat_fail', 'chat_busy', 'photo_scored', 'sticker_tried', 'sticker_learned')), '{}'::jsonb),
    'usage', uhm_ai_usage_view(),
    'sticker_left', uhm_ai_sticker_learn_left(),
    'latency', (select jsonb_build_object(
                  'n', count(*),
                  'first', round(avg(first_ms)), 'total', round(avg(total_ms)),
                  'p90', round((percentile_cont(0.9) within group (order by first_ms))::numeric))
                from uhm_ai_latency where kind = 'chat' and created_at > now() - interval '24 hours'),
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

-- ─── Gemini: more models per key (each has its own free quota) ───────────────────────
-- Measured 2026-12-15 on the keys' model lists; a key test (/ai → کلیدها → تست) ranks them again.
insert into public.uhm_ai_models (key_id, model, rank)
select k.id, v.model, v.rank
from public.uhm_ai_keys k
cross join (values ('gemini-3.5-flash-lite', 10), ('gemini-3.1-flash-lite', 11), ('gemini-3.6-flash', 14),
                   ('gemini-3.5-flash', 15), ('gemini-3-flash-preview', 16), ('gemini-3.8-flash', 19),
                   ('gemini-3.7-flash', 20), ('gemma-4-31b-it', 22), ('gemma-4-26b-a4b-it', 23),
                   ('gemini-4-hydrogen', 25)) as v(model, rank)
where k.provider = 'gemini'
on conflict (key_id, model) do update set rank = excluded.rank;

update public.uhm_ai_models m set enabled = false, cooldown_reason = 'model · 404 no longer available to new users'
from public.uhm_ai_keys k
where k.id = m.key_id and k.provider = 'gemini' and m.model = 'gemini-2.5-flash-lite';

-- the flash models failed with the old (slower) thinking setting: a fresh start
update public.uhm_ai_models m set fail_streak = 0, cooldown_until = null, cooldown_reason = null
from public.uhm_ai_keys k
where k.id = m.key_id and k.provider = 'gemini' and m.model ~ '^gemini-3\.[0-9]+-flash$' and m.ok_total = 0
  and coalesce(m.cooldown_reason, '') not like 'daily%';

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
