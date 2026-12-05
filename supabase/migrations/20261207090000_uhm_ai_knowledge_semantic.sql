-- Group knowledge base v2 ("📚 دانشنامه‌ی گروه"):
--   * semantic search  every card gets an embedding (Gemini, from the key pool) of its
--                      problem + keywords; a question is embedded once and the nearest
--                      cards (cosine, pgvector) are handed to the AI, which decides whether
--                      one of them really answers it and replies in its own words.
--                      Full-text search stays as the second source and the fallback.
--   * history          one-off analysis of the group messages the admin dashboard already
--                      keeps (uhm_group_activity_messages, 90 days) from before the capture
--                      started — text only (that table has no reply links or file ids).
--   * backlog          a large queue of settled messages is drained every few minutes
--                      (still only while the assistant is idle, within kb_daily_calls).
-- Privacy is unchanged: the copied messages live in uhm_ai_kb_inbox with its 48-hour
-- retention; nothing here is exported to GitHub.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;

-- ─── columns ─────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_kb_cards
  add column emb extensions.vector,
  add column emb_model text check (length(emb_model) <= 80),
  add column emb_at timestamptz;

alter table public.uhm_ai_settings
  add column kb_emb_retry_at timestamptz,
  add column kb_history_before timestamptz,
  add column kb_history_at timestamptz;

-- Messages of kb_chat sent before the capture started are "history" (the first captured
-- message marks the start; without any, the capture starts now).
update public.uhm_ai_settings s set kb_history_before = coalesce(
  (select min(i.sent_at) from public.uhm_ai_kb_inbox i where i.chat_id = s.kb_chat), now())
where s.id;

-- A changed problem / keywords needs a new embedding.
create or replace function public.uhm_ai_kb_cards_emb_reset() returns trigger
  language plpgsql set search_path = public, pg_temp
  as $$
begin
  if new.problem is distinct from old.problem or new.keywords is distinct from old.keywords then
    new.emb := null;
    new.emb_model := null;
    new.emb_at := null;
  end if;
  return new;
end $$;

create trigger uhm_ai_kb_cards_emb_reset before update of problem, keywords on public.uhm_ai_kb_cards
  for each row execute function public.uhm_ai_kb_cards_emb_reset();

-- ─── embeddings ──────────────────────────────────────────────────────────────────────
-- A Gemini key of the pool for embeddings (a separate quota from chat; rotates randomly).
create or replace function public.uhm_ai_kb_emb_key() returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('key_id', k.id, 'secret', s.decrypted_secret)
  from uhm_ai_keys k join vault.decrypted_secrets s on s.id = k.secret_id
  where k.provider = 'gemini' and k.status = 'active'
  order by random() limit 1 $$;

-- Cards that need an embedding (approved first).
create or replace function public.uhm_ai_kb_emb_todo(p_limit integer default 50) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'problem', problem, 'keywords', keywords)
                            order by (status = 'approved') desc, id), '[]'::jsonb)
  from (select id, problem, keywords, status from uhm_ai_kb_cards
        where emb is null and status <> 'rejected'
        order by (status = 'approved') desc, id limit least(greatest(coalesce(p_limit, 50), 1), 100)) c $$;

-- [{id, v: [floats]}] of one model → stored; returns how many cards were updated.
create or replace function public.uhm_ai_kb_emb_set(p_model text, p_items jsonb) returns integer
  language plpgsql security definer set search_path = public, extensions, pg_temp
  as $$
declare
  n integer;
begin
  if p_model is null or jsonb_typeof(p_items) <> 'array' then return 0; end if;
  update uhm_ai_kb_cards c set
    emb = x.v::real[]::vector, emb_model = left(p_model, 80), emb_at = now()
  from (
    select (it->>'id')::bigint id,
           (select array_agg(e::real order by o) from jsonb_array_elements_text(it->'v') with ordinality q(e, o)) v
    from jsonb_array_elements(p_items) it
    where (it->>'id') ~ '^[0-9]{1,18}$' and jsonb_typeof(it->'v') = 'array' and jsonb_array_length(it->'v') between 8 and 4096
  ) x
  where c.id = x.id;
  get diagnostics n = row_count;
  update uhm_ai_settings set kb_emb_retry_at = null where id and kb_emb_retry_at is not null;
  return n;
end $$;

-- Embedding failed (no Gemini key / quota): the cron stops trying for a while.
create or replace function public.uhm_ai_kb_emb_fail(p_minutes integer default 30) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set kb_emb_retry_at = now() + make_interval(mins => least(greatest(coalesce(p_minutes, 30), 1), 1440))
  where id $$;

-- Cards waiting for an embedding and a Gemini key to make it with.
create or replace function public.uhm_ai_kb_emb_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_kb_cards where emb is null and status <> 'rejected')
     and exists (select 1 from uhm_ai_keys where provider = 'gemini' and status = 'active')
     and coalesce((select kb_emb_retry_at <= now() or kb_emb_retry_at is null from uhm_ai_settings where id), true) $$;

-- Nearest cards to a question vector (same model and size only), most similar first.
-- p_status: 'approved' (answers) or 'any' (admin search).
create or replace function public.uhm_ai_kb_semantic(
  p_vec real[], p_model text, p_limit integer default 6, p_min real default 0.5, p_status text default 'approved'
) returns jsonb
  language plpgsql stable security definer set search_path = public, extensions, pg_temp
  as $$
declare
  q vector;
  v_items jsonb;
begin
  if p_vec is null or array_length(p_vec, 1) is null or p_model is null then
    return jsonb_build_object('rev', (select kb_rev from uhm_ai_settings where id), 'items', '[]'::jsonb);
  end if;
  q := p_vec::vector;
  select coalesce(jsonb_agg(uhm_ai_kb_card_json(c) || jsonb_build_object('sim', round(x.sim::numeric, 4))
                            order by x.sim desc, c.id), '[]'::jsonb)
    into v_items
  from (select k.id, 1 - (k.emb <=> q) sim from uhm_ai_kb_cards k
        where k.emb is not null and k.emb_model = p_model and vector_dims(k.emb) = vector_dims(q)
          and (case when p_status = 'any' then k.status <> 'rejected' else k.status = 'approved' end)
        order by k.emb <=> q, k.id limit least(greatest(coalesce(p_limit, 6), 1), 20)) x
  join uhm_ai_kb_cards c on c.id = x.id
  where x.sim >= coalesce(p_min, 0);
  return jsonb_build_object('rev', (select kb_rev from uhm_ai_settings where id), 'items', v_items);
end $$;

-- Several cards by id (a cached answer remembers the cards it used).
create or replace function public.uhm_ai_kb_cards_get(p_ids bigint[]) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(uhm_ai_kb_card_json(c) order by array_position(p_ids, c.id)), '[]'::jsonb)
  from uhm_ai_kb_cards c where c.id = any (p_ids) and c.status = 'approved' $$;

-- ─── history ─────────────────────────────────────────────────────────────────────────
-- History rows of kb_chat that can be copied: text (or a photo caption), not a command,
-- not a bot, before the capture started.
create or replace function public.uhm_ai_kb_history_count() returns integer
  language plpgsql stable security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  n integer;
begin
  select kb_chat, kb_history_before, kb_history_at into s from uhm_ai_settings where id;
  if s.kb_chat is null or s.kb_history_at is not null or s.kb_history_before is null
     or to_regclass('public.uhm_group_activity_messages') is null then
    return 0;
  end if;
  execute $q$
    select count(*)::int from public.uhm_group_activity_messages a
    where a.chat_id = $1 and a.sent_at < $2 and a.message_type in ('text', 'photo')
      and length(btrim(coalesce(a.message_text, ''))) >= 2 and left(btrim(a.message_text), 1) <> '/'
      and coalesce(a.username, '') !~* 'bot$'
      and not exists (select 1 from public.uhm_ai_kb_inbox i where i.chat_id = a.chat_id and i.message_id = a.message_id)
  $q$ into n using s.kb_chat, s.kb_history_before;
  return n;
end $$;

-- Copies the history into the analysis queue (once per group): {ok, added} or {ok:false, reason}.
create or replace function public.uhm_ai_kb_history_import() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
  n integer;
begin
  select kb_chat, kb_history_before, kb_history_at into s from uhm_ai_settings where id for update;
  if s.kb_chat is null then return jsonb_build_object('ok', false, 'reason', 'no_chat'); end if;
  if s.kb_history_at is not null then return jsonb_build_object('ok', false, 'reason', 'done', 'at', s.kb_history_at); end if;
  if to_regclass('public.uhm_group_activity_messages') is null then
    return jsonb_build_object('ok', false, 'reason', 'no_history');
  end if;
  execute $q$
    insert into public.uhm_ai_kb_inbox (chat_id, message_id, user_id, reply_to, kind, body, sent_at)
    select a.chat_id, a.message_id, a.user_id, null, case when a.message_type = 'photo' then 'photo' else 'text' end,
           left(btrim(a.message_text), 1200), least(a.sent_at, now())
    from public.uhm_group_activity_messages a
    where a.chat_id = $1 and a.sent_at < $2 and a.message_type in ('text', 'photo')
      and length(btrim(coalesce(a.message_text, ''))) >= 2 and left(btrim(a.message_text), 1) <> '/'
      and coalesce(a.username, '') !~* 'bot$' and a.message_id > 0
    on conflict do nothing
  $q$ using s.kb_chat, coalesce(s.kb_history_before, now());
  get diagnostics n = row_count;
  update uhm_ai_settings set kb_history_at = now() where id;
  return jsonb_build_object('ok', true, 'added', n);
end $$;

-- ─── scheduling ──────────────────────────────────────────────────────────────────────
-- As before + a big queue (≥ 200 settled messages, e.g. after a history import) is drained
-- every 4 minutes instead of every kb_interval_min.
create or replace function public.uhm_ai_kb_is_due(p_force boolean default false) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((
    select s.kb_enabled and s.kb_chat is not null and s.kb_daily_calls > 0
       and (p_force or s.kb_last_run is null or s.kb_last_run <= now() - make_interval(mins => s.kb_interval_min)
            or (s.kb_last_run <= now() - interval '4 minutes'
                and (select count(*) from (select 1 from uhm_ai_kb_inbox i
                                           where i.chat_id = s.kb_chat and i.processed_at is null
                                             and i.sent_at <= now() - interval '10 minutes' limit 200) b) >= 200))
       and (p_force or s.kb_last_run is null
            or s.kb_last_run <= now() - make_interval(mins => s.kb_interval_min * 3)
            or not exists (select 1 from uhm_ai_last_ask a where a.asked_at > now() - make_interval(mins => s.kb_idle_min)))
       and exists (select 1 from uhm_ai_kb_inbox i where i.chat_id = s.kb_chat and i.processed_at is null
                   and i.sent_at <= now() - interval '10 minutes')
       and coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'kb_calls'), 0) < s.kb_daily_calls
       and (uhm_ai_capacity()->>'available')::int > 0
    from uhm_ai_settings s where s.id), false) $$;

create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() $$;

-- Choosing another group starts its capture now (its history can be imported once).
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
    kb_interval_min = coalesce(least(greatest(p_interval, 15), 720), kb_interval_min),
    kb_idle_min = coalesce(least(greatest(p_idle, 0), 120), kb_idle_min),
    kb_auto_approve = coalesce(p_auto, kb_auto_approve),
    kb_daily_calls = coalesce(least(greatest(p_calls, 0), 500), kb_daily_calls),
    updated_at = now()
  where id $$;

-- ─── panel ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_kb_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select jsonb_build_object('enabled', kb_enabled, 'chat', kb_chat, 'interval', kb_interval_min,
                   'idle', kb_idle_min, 'auto', kb_auto_approve, 'calls', kb_daily_calls, 'last_run', kb_last_run)
                 from uhm_ai_settings where id),
    'chat_title', (select chat_title from uhm_group_activity_messages g
                   where g.chat_id = (select kb_chat from uhm_ai_settings where id)
                   order by sent_at desc limit 1),
    'approved', (select count(*) from uhm_ai_kb_cards where status = 'approved'),
    'pending', (select count(*) from uhm_ai_kb_cards where status = 'pending'),
    'unanswered', (select count(*) from uhm_ai_kb_unanswered),
    'inbox', (select count(*) from uhm_ai_kb_inbox i where i.processed_at is null
              and i.chat_id = (select kb_chat from uhm_ai_settings where id)),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope like 'kb\_%'), '{}'::jsonb),
    'top', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'problem', problem, 'hits', hits) order by hits desc, id)
                     from (select * from uhm_ai_kb_cards where status = 'approved' and hits > 0
                           order by hits desc, id limit 3) t), '[]'::jsonb),
    'semantic', jsonb_build_object(
      'key', exists (select 1 from uhm_ai_keys where provider = 'gemini' and status = 'active'),
      'ready', (select count(*) from uhm_ai_kb_cards where status = 'approved' and emb is not null),
      'retry_at', (select kb_emb_retry_at from uhm_ai_settings where id)),
    'history', jsonb_build_object(
      'available', uhm_ai_kb_history_count(),
      'done_at', (select kb_history_at from uhm_ai_settings where id))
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
