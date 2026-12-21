-- Admin alerts: when a part of the bot fails (a crash in any function, the AI pool that cannot
-- answer, the Telegram webhook that cannot deliver, a function that timed out / ran out of
-- memory), the bot admins get a private message (supabase/functions/_shared/alert.ts).
--
--   uhm_alerts          one row per kind of failure (function + part + normalised error):
--                       how often, when first / last, when last told, how many since then
--   uhm_alert_state     one row: the admins' «🔕 mute» and the last pg_net answer looked at
--   uhm_alert_take      a failure happened → {send: true, repeats, …} when the admins should be
--                       told now; at most once per kind per cooldown (10 min by default) and at
--                       most 8 messages in 10 minutes overall — the rest is counted (pending)
--   uhm_alert_digest    (cron, every minute) kinds that kept failing silently after the last
--                       message, once their cooldown is over → one summary message
--   uhm_alert_mute      «🔕 1 ساعت» / «🔕 24 ساعت» / «🔔 روشن» buttons under an alert
--   uhm_alert_http_failures   pg_net answers since the last look where a function crashed
--                       before it could report it itself (timeout, boot error, worker limit)
--   uhm_alert_ai_health the AI pool: slots that really answer, keys dead for two days

create table if not exists public.uhm_alerts (
  key text primary key,
  fn text not null,
  part text not null,
  error text not null,
  place text,
  total integer not null default 0,
  pending integer not null default 0,
  cooldown_s integer not null default 600,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists uhm_alerts_sent_idx on public.uhm_alerts (sent_at);
alter table public.uhm_alerts enable row level security;

create table if not exists public.uhm_alert_state (
  id boolean primary key default true check (id),
  muted_until timestamptz,
  http_seen bigint not null default 0
);
insert into public.uhm_alert_state (id) values (true) on conflict (id) do nothing;
alter table public.uhm_alert_state enable row level security;

create or replace function public.uhm_alert_take(
  p_key text,
  p_fn text,
  p_part text,
  p_error text,
  p_place text default null,
  p_cooldown integer default 600
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.uhm_alerts;
  muted timestamptz;
  recent integer;
  cd integer := least(greatest(coalesce(p_cooldown, 600), 30), 86400);
begin
  insert into uhm_alerts as a (key, fn, part, error, place, total, pending, cooldown_s)
  values (left(p_key, 300), left(coalesce(p_fn, '?'), 60), left(coalesce(p_part, '?'), 120),
          left(coalesce(p_error, '?'), 600), left(p_place, 200), 1, 1, cd)
  on conflict (key) do update
    set total = a.total + 1,
        pending = a.pending + 1,
        last_at = now(),
        error = excluded.error,
        place = coalesce(excluded.place, a.place),
        cooldown_s = excluded.cooldown_s
  returning * into r;

  select s.muted_until into muted from uhm_alert_state s where s.id;
  if muted is not null and muted > now() then
    return jsonb_build_object('send', false, 'muted', true, 'muted_until', muted);
  end if;
  if r.sent_at is not null and r.sent_at > now() - make_interval(secs => r.cooldown_s) then
    return jsonb_build_object('send', false, 'pending', r.pending);
  end if;
  select count(*) into recent from uhm_alerts where sent_at > now() - interval '10 minutes';
  if recent >= 8 then
    return jsonb_build_object('send', false, 'flood', true);
  end if;
  update uhm_alerts set sent_at = now(), pending = 0 where key = r.key;
  return jsonb_build_object(
    'send', true,
    'repeats', greatest(r.pending - 1, 0),
    'total', r.total,
    'first_at', r.first_at,
    'last_sent', r.sent_at
  );
end $$;

create or replace function public.uhm_alert_digest() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  muted timestamptz;
  out jsonb;
begin
  delete from uhm_alerts where last_at < now() - interval '30 days';
  select s.muted_until into muted from uhm_alert_state s where s.id;
  if muted is not null and muted > now() then
    return '[]'::jsonb;
  end if;
  with due as (
    select a.key, a.pending
    from uhm_alerts a
    where a.pending > 0
      and a.last_at > now() - interval '1 day'
      and (a.sent_at is null or a.sent_at <= now() - make_interval(secs => a.cooldown_s))
    order by a.last_at desc
    limit 10
    for update skip locked
  ), upd as (
    update uhm_alerts a set pending = 0, sent_at = now()
    from due
    where a.key = due.key
    returning a.fn, a.part, a.error, a.place, a.total, a.last_at, due.pending
  )
  select coalesce(jsonb_agg(jsonb_build_object('fn', fn, 'part', part, 'error', error, 'place', place,
                                               'count', pending, 'total', total, 'last_at', last_at)
                            order by last_at desc), '[]'::jsonb)
    into out
  from upd;
  return out;
end $$;

create or replace function public.uhm_alert_mute(p_minutes integer) returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  update uhm_alert_state
     set muted_until = case when coalesce(p_minutes, 0) > 0
                            then now() + make_interval(mins => least(p_minutes, 10080)) end
   where id
  returning jsonb_build_object('muted_until', muted_until) $$;

-- pg_net keeps the answers of the cron calls (net.http_post) for a few hours. A function that
-- answered with its own error already told the admins; this finds the ones that could not:
-- timeouts, boot errors, worker limits (CPU / memory), the gateway giving up.
create or replace function public.uhm_alert_http_failures() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  seen bigint;
  top bigint;
  out jsonb := '[]'::jsonb;
begin
  select s.http_seen into seen from uhm_alert_state s where s.id for update;
  execute 'select max(id) from net._http_response' into top;
  if top is null then
    return out;
  end if;
  if seen is null or seen = 0 or top < seen then
    update uhm_alert_state set http_seen = top where id; -- first look (or the ids started over)
    return out;
  end if;
  if top = seen then
    return out;
  end if;
  execute $q$
    select coalesce(jsonb_agg(jsonb_build_object('status', status_code, 'timed_out', timed_out,
                                                 'error', error_msg, 'body', body, 'count', n, 'at', at)), '[]'::jsonb)
    from (
      select status_code, coalesce(timed_out, false) as timed_out, left(error_msg, 200) as error_msg,
             left(content, 200) as body, count(*) as n, max(created) as at
      from net._http_response
      where id > $1 and id <= $2
        and (coalesce(timed_out, false)
             or error_msg is not null
             or status_code in (502, 503, 504, 546)
             or status_code >= 520
             or (status_code = 500 and (content ilike '%WORKER%' or content ilike '%BOOT_ERROR%')))
      group by 1, 2, 3, 4
      order by max(created) desc
      limit 10
    ) f $q$
    into out
    using seen, top;
  update uhm_alert_state set http_seen = top where id;
  return out;
end $$;

-- The AI pool as the admins should see it: slots that really answer (not resting, not failing
-- again and again) and the keys that have not worked for two days although they are still on.
create or replace function public.uhm_alert_ai_health() returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'keys', (select count(*) from uhm_ai_keys where status = 'active'),
    'healthy', (select count(*) from uhm_ai_keys k join uhm_ai_models m on m.key_id = k.id
                where k.status = 'active' and m.enabled and m.fail_streak < 3
                  and (k.cooldown_until is null or k.cooldown_until <= now())
                  and (m.cooldown_until is null or m.cooldown_until <= now())),
    'working', (select count(*) from uhm_ai_keys
                where status = 'active' and last_ok_at > now() - interval '2 days'),
    'dead', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'provider', provider, 'last_ok', last_ok_at,
                                                          'error', left(last_error, 120)) order by id)
                      from uhm_ai_keys
                      where status = 'active' and fail_total >= 3
                        and (last_ok_at is null or last_ok_at < now() - interval '2 days')), '[]'::jsonb)
  ) $$;

revoke all on table public.uhm_alerts from public, anon, authenticated;
revoke all on table public.uhm_alert_state from public, anon, authenticated;
grant all on table public.uhm_alerts to service_role;
grant all on table public.uhm_alert_state to service_role;
revoke all on function public.uhm_alert_take(text, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.uhm_alert_digest() from public, anon, authenticated;
revoke all on function public.uhm_alert_mute(integer) from public, anon, authenticated;
revoke all on function public.uhm_alert_http_failures() from public, anon, authenticated;
grant execute on function public.uhm_alert_take(text, text, text, text, text, integer) to service_role;
grant execute on function public.uhm_alert_digest() to service_role;
grant execute on function public.uhm_alert_mute(integer) to service_role;
grant execute on function public.uhm_alert_http_failures() to service_role;
revoke all on function public.uhm_alert_ai_health() from public, anon, authenticated;
grant execute on function public.uhm_alert_ai_health() to service_role;
