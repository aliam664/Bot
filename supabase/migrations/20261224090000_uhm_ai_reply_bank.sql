-- Chat on a reply to ANY bot message + the reply bank («🗂 حافظه‌ی جواب‌ها»).
--
--   chat_push      p_any_bot: a reply to any message of the bot is a chat turn (the score table,
--                  a game board, the welcome, the guide …), not only to the assistant's own
--                  messages. The moves of the games never get here: uhm-wordle, the number games
--                  and the word chain take them earlier in the chain.
--   reply bank     every good, general chat reply is kept with the sentence it answered
--                  (uhm-ai-assistant/bank.ts decides what is general: no personal facts, no
--                  time, no context-only «آره»/«اینو», no actions). When no AI model can answer
--                  (limits / tokens used up, every model failing, an unusable answer) the bot
--                  answers from the bank: the same sentence (normalised: Arabic letters, ZWNJ,
--                  repeated letters, punctuation and emoji ignored), a nearly identical one, or
--                  one with the same meaning (Gemini embedding, its own free quota).
--                  At most 6 answers per sentence (variety), 5000 rows overall; «فراموشم کن»
--                  removes the member's sentences; the admins see / delete / switch it off.

alter table public.uhm_ai_settings add column if not exists bank_mode boolean not null default true;

create table if not exists public.uhm_ai_reply_bank (
  id bigint generated always as identity primary key,
  norm text not null check (length(norm) between 1 and 300),
  words text[] not null default '{}',
  prompt text not null check (length(prompt) between 1 and 300),
  answer text not null check (length(answer) between 1 and 1000),
  akey text not null check (length(akey) = 32),
  route text not null default 'chat' check (route in ('chat', 'bot')),
  finglish boolean not null default false,
  chat_id bigint,
  user_id bigint,
  saved integer not null default 1,
  used integer not null default 0,
  used_at timestamptz,
  emb extensions.vector,
  emb_model text check (length(emb_model) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (norm, akey)
);
create index if not exists uhm_ai_reply_bank_words on public.uhm_ai_reply_bank using gin (words);
create index if not exists uhm_ai_reply_bank_user on public.uhm_ai_reply_bank (user_id);
create index if not exists uhm_ai_reply_bank_noemb on public.uhm_ai_reply_bank (id) where emb is null;
alter table public.uhm_ai_reply_bank enable row level security;

-- ─── chat: a reply to any bot message ───────────────────────────────────────────────
drop function if exists public.uhm_ai_chat_push(bigint, bigint, bigint, text, bigint, boolean);
create or replace function public.uhm_ai_chat_push(p_chat bigint, p_user bigint, p_message bigint, p_text text,
  p_reply_to bigint default null, p_mentioned boolean default false, p_any_bot boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_id bigint;
begin
  select enabled and chat_mode = 'on' into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, false) or p_chat >= 0 or p_user is null then return null; end if;
  if not coalesce(p_mentioned, false) and (p_reply_to is null or (not coalesce(p_any_bot, false) and not exists (
    select 1 from uhm_ai_bot_messages where chat_id = p_chat and message_id = p_reply_to))) then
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

-- ─── the bank ────────────────────────────────────────────────────────────────────────
-- A reply the AI gave to a sentence. The same answer again only counts (saved + 1).
create or replace function public.uhm_ai_bank_add(p_norm text, p_words text[], p_prompt text, p_answer text,
  p_route text default 'chat', p_finglish boolean default false, p_chat bigint default null,
  p_user bigint default null) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_norm text := left(btrim(coalesce(p_norm, '')), 300);
  v_answer text := left(btrim(coalesce(p_answer, '')), 1000);
  v_id bigint;
  v_new boolean;
begin
  select bank_mode into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, true) then return jsonb_build_object('ok', false, 'off', true); end if;
  if v_norm = '' or v_answer = '' or btrim(coalesce(p_prompt, '')) = '' then
    return jsonb_build_object('ok', false);
  end if;
  insert into uhm_ai_reply_bank as b (norm, words, prompt, answer, akey, route, finglish, chat_id, user_id)
  values (v_norm, coalesce(p_words[1:30], '{}'), left(btrim(p_prompt), 300), v_answer,
          md5(lower(regexp_replace(v_answer, '[[:space:]' || chr(8204) || '.!?؟،,«»"]+', '', 'g'))),
          case when p_route = 'bot' then 'bot' else 'chat' end, coalesce(p_finglish, false), p_chat, p_user)
  on conflict (norm, akey) do update set saved = b.saved + 1, updated_at = now()
  returning b.id, (b.saved = 1) into v_id, v_new;
  -- variety, not a pile: the 6 best answers of a sentence
  delete from uhm_ai_reply_bank where id in (
    select id from uhm_ai_reply_bank where norm = v_norm
    order by saved desc, used desc, updated_at desc, id desc offset 6);
  -- the whole bank: the least useful go first
  if v_new and (select count(*) from uhm_ai_reply_bank) > 5000 then
    delete from uhm_ai_reply_bank where id in (
      select id from uhm_ai_reply_bank order by saved + used, coalesce(used_at, updated_at), id limit 100);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'new', v_new);
end $$;

-- Candidates for a sentence: the same one, ones sharing words, the nearest by meaning.
-- bank.ts scores them (similarity thresholds, Finglish, variety).
create or replace function public.uhm_ai_bank_find(p_norm text, p_words text[] default '{}', p_vec real[] default null,
  p_model text default null) returns jsonb
  language plpgsql stable security definer set search_path = public, extensions, pg_temp
  as $$
declare
  v_on boolean;
  q vector;
  v_items jsonb;
begin
  select bank_mode into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, true) then return jsonb_build_object('on', false, 'items', '[]'::jsonb); end if;
  if p_vec is not null and array_length(p_vec, 1) is not null and p_model is not null then
    q := p_vec::vector;
  end if;
  with c as (
    select b.id, null::real as sim from uhm_ai_reply_bank b where b.norm = p_norm
    union all
    (select b.id, null::real from uhm_ai_reply_bank b
      where cardinality(coalesce(p_words, '{}')) > 0 and b.words && p_words
      order by (select count(*) from unnest(b.words) w where w = any (p_words)) desc, b.saved + b.used desc, b.id desc
      limit 40)
    union all
    (select b.id, (1 - (b.emb <=> q))::real from uhm_ai_reply_bank b
      where q is not null and b.emb is not null and b.emb_model = p_model and vector_dims(b.emb) = vector_dims(q)
      order by b.emb <=> q, b.id limit 12)
  ), best as (select id, max(sim) as sim from c group by id)
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'norm', b.norm, 'answer', b.answer, 'route', b.route,
                                               'finglish', b.finglish, 'saved', b.saved, 'used', b.used,
                                               'used_at', b.used_at, 'sim', round(best.sim::numeric, 4))
                            order by b.id), '[]'::jsonb)
    into v_items
  from best join uhm_ai_reply_bank b on b.id = best.id;
  return jsonb_build_object('on', true, 'items', v_items);
end $$;

create or replace function public.uhm_ai_bank_use(p_id bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_reply_bank set used = used + 1, used_at = now() where id = p_id $$;

-- ─── embeddings (the cron, in batches; the same Gemini key / retry as the cards) ─────
create or replace function public.uhm_ai_bank_emb_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_reply_bank where emb is null)
     and exists (select 1 from uhm_ai_keys where provider = 'gemini' and status = 'active')
     and coalesce((select kb_emb_retry_at <= now() or kb_emb_retry_at is null from uhm_ai_settings where id), true) $$;

create or replace function public.uhm_ai_bank_emb_todo(p_limit integer default 100) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'prompt', prompt) order by id), '[]'::jsonb)
  from (select id, prompt from uhm_ai_reply_bank where emb is null order by id
        limit least(greatest(coalesce(p_limit, 100), 1), 200)) x $$;

create or replace function public.uhm_ai_bank_emb_set(p_model text, p_items jsonb) returns integer
  language plpgsql security definer set search_path = public, extensions, pg_temp
  as $$
declare
  n integer;
begin
  if p_model is null or jsonb_typeof(p_items) <> 'array' then return 0; end if;
  update uhm_ai_reply_bank b set emb = x.v::real[]::vector, emb_model = left(p_model, 80)
  from (
    select (it->>'id')::bigint id,
           (select array_agg(e::real order by o) from jsonb_array_elements_text(it->'v') with ordinality q(e, o)) v
    from jsonb_array_elements(p_items) it
    where (it->>'id') ~ '^[0-9]{1,18}$' and jsonb_typeof(it->'v') = 'array' and jsonb_array_length(it->'v') between 8 and 4096
  ) x
  where b.id = x.id;
  get diagnostics n = row_count;
  return n;
end $$;

-- ─── admins and members ──────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_bank_view(p_offset integer default 0, p_limit integer default 6)
  returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'on', coalesce((select bank_mode from uhm_ai_settings where id), true),
    'total', (select count(*) from uhm_ai_reply_bank),
    'sentences', (select count(distinct norm) from uhm_ai_reply_bank),
    'served', (select coalesce(sum(used), 0) from uhm_ai_reply_bank),
    'embedded', (select count(*) from uhm_ai_reply_bank where emb is not null),
    'today_bank', coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'chat_bank'), 0),
    'today_canned', coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'chat_canned'), 0),
    'offset', greatest(coalesce(p_offset, 0), 0),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'prompt', prompt, 'answer', answer, 'saved', saved, 'used', used,
                                          'at', created_at) order by created_at desc, id desc)
      from (select * from uhm_ai_reply_bank order by created_at desc, id desc
            offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 6), 1), 20)) x), '[]'::jsonb)
  ) $$;

create or replace function public.uhm_ai_bank_set(p_on boolean) returns boolean
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_settings set bank_mode = coalesce(p_on, true) where id returning bank_mode $$;

create or replace function public.uhm_ai_bank_delete(p_id bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  delete from uhm_ai_reply_bank where id = p_id;
  return found;
end $$;

create or replace function public.uhm_ai_bank_clear() returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n integer;
begin
  delete from uhm_ai_reply_bank where true;
  get diagnostics n = row_count;
  return n;
end $$;

-- «فراموشم کن»: the member's sentences go too.
create or replace function public.uhm_ai_bank_forget(p_user bigint) returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n integer;
begin
  delete from uhm_ai_reply_bank where user_id = p_user;
  get diagnostics n = row_count;
  return n;
end $$;

-- ─── the cron's work list: + the bank's embeddings ──────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due()
      or uhm_ai_remind_due() or uhm_ai_sticker_due() or uhm_ai_photo_rescore_due()
      or uhm_ai_insight_due() or uhm_ai_unanswered_dirty_due() or uhm_ai_health_due() or uhm_ai_weekly_due()
      or uhm_ai_bank_emb_due() $$;

-- ─── grants: service_role only ───────────────────────────────────────────────────────
revoke all on table public.uhm_ai_reply_bank from public, anon, authenticated;
grant all on table public.uhm_ai_reply_bank to service_role;
do $$
declare
  f text;
begin
  foreach f in array array[
    'uhm_ai_chat_push(bigint,bigint,bigint,text,bigint,boolean,boolean)',
    'uhm_ai_bank_add(text,text[],text,text,text,boolean,bigint,bigint)',
    'uhm_ai_bank_find(text,text[],real[],text)',
    'uhm_ai_bank_use(bigint)',
    'uhm_ai_bank_emb_due()',
    'uhm_ai_bank_emb_todo(integer)',
    'uhm_ai_bank_emb_set(text,jsonb)',
    'uhm_ai_bank_view(integer,integer)',
    'uhm_ai_bank_set(boolean)',
    'uhm_ai_bank_delete(bigint)',
    'uhm_ai_bank_clear()',
    'uhm_ai_bank_forget(bigint)',
    'uhm_ai_has_work()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
