-- Group knowledge base of uhm-ai-assistant ("📚 دانشنامه‌ی گروه").
--
-- The bot learns problem → solution cards from the help conversations of one group
-- (settings.kb_chat) and answers later questions from them:
--   * capture   uhm_dash_record (already called for every group message) also copies the
--               messages of kb_chat into uhm_ai_kb_inbox — text/caption, reply link, photo
--               file_id. No extra request per message.
--   * learn     the minute cron job (uhm_ai_has_work → uhm_ai_kb_is_due) runs an analysis
--               every kb_interval_min minutes, only while nobody used the assistant for
--               kb_idle_min minutes and within kb_daily_calls AI calls a day.
--   * teach     group admins: /learn as a reply; bot admins: the private panel.
--   * answer    uhm_ai_kb_search (full text, prefix match) feeds the answer of a question.
--
-- Privacy: raw messages stay at most 48 hours after analysis (7 days if never analysed);
-- cards carry no names or user ids. None of these tables is exported to GitHub
-- (scripts/sync_from_supabase.py exports SEED_TABLES only).

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column kb_enabled boolean not null default true,
  add column kb_chat bigint check (kb_chat is null or kb_chat < 0),
  add column kb_interval_min integer not null default 60 check (kb_interval_min between 15 and 720),
  add column kb_idle_min integer not null default 10 check (kb_idle_min between 0 and 120),
  add column kb_auto_approve boolean not null default true,
  add column kb_daily_calls integer not null default 40 check (kb_daily_calls between 0 and 500),
  add column kb_last_run timestamptz,
  add column kb_rev integer not null default 0,
  add column kb_notified_at timestamptz;

-- Start with the busiest group the bot has seen (an admin can pick another one).
do $$
begin
  if to_regclass('public.uhm_group_activity_messages') is not null then
    execute $q$
      update public.uhm_ai_settings set kb_chat = (
        select chat_id from public.uhm_group_activity_messages
        where sent_at > now() - interval '14 days'
        group by chat_id order by count(*) desc limit 1)
      where id $q$;
  end if;
end $$;

-- ─── tables ──────────────────────────────────────────────────────────────────────────
create table public.uhm_ai_kb_inbox (
  chat_id bigint not null check (chat_id < 0),
  message_id bigint not null check (message_id > 0),
  user_id bigint,
  reply_to bigint,
  kind text not null check (kind in ('text', 'photo')),
  body text not null default '' check (length(body) <= 1200),
  file_id text check (length(file_id) <= 300),
  file_uid text check (length(file_uid) <= 120),
  album text check (length(album) <= 64),
  sent_at timestamptz not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  primary key (chat_id, message_id)
);
create index uhm_ai_kb_inbox_todo on public.uhm_ai_kb_inbox (chat_id, sent_at) where processed_at is null;
create index uhm_ai_kb_inbox_age on public.uhm_ai_kb_inbox (received_at);

create table public.uhm_ai_kb_cards (
  id bigint generated always as identity primary key,
  chat_id bigint,
  problem text not null check (length(problem) between 1 and 400),
  solution text not null check (length(solution) between 1 and 2000),
  category text not null default 'سایر' check (length(category) <= 40),
  keywords text not null default '' check (length(keywords) <= 300),
  -- Normalised words (written by the function): problem + keywords / solution.
  terms_a text not null default '',
  terms_b text not null default '',
  -- [{file_id, uid, path?}] — path = archived copy in the private storage bucket.
  photos jsonb not null default '[]'::jsonb check (jsonb_typeof(photos) = 'array'),
  source text not null check (source in ('auto', 'admin', 'import')),
  status text not null check (status in ('pending', 'approved', 'rejected')),
  confidence integer not null default 0 check (confidence between 0 and 100),
  seen integer not null default 1,
  hits integer not null default 0,
  up integer not null default 0,
  down integer not null default 0,
  created_by bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (
    setweight(to_tsvector('simple', terms_a), 'A') || setweight(to_tsvector('simple', terms_b), 'B')
  ) stored
);
create index uhm_ai_kb_cards_search on public.uhm_ai_kb_cards using gin (search);
create index uhm_ai_kb_cards_status on public.uhm_ai_kb_cards (status, created_at);

create table public.uhm_ai_kb_feedback (
  card_id bigint not null references public.uhm_ai_kb_cards (id) on delete cascade,
  user_id bigint not null,
  vote smallint not null check (vote in (-1, 1)),
  created_at timestamptz not null default now(),
  primary key (card_id, user_id)
);

-- Questions the bot could not answer from the cards (for the admins to teach).
create table public.uhm_ai_kb_unanswered (
  id bigint generated always as identity primary key,
  qhash text not null unique check (qhash ~ '^[0-9a-f]{64}$'),
  question text not null check (length(question) <= 600),
  chat_id bigint,
  asks integer not null default 1,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now()
);

-- Admin private-chat states of the knowledge panel (+ their data).
alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_state_check;
alter table public.uhm_ai_sessions add column data jsonb;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_state_check check (state in (
  'await_key', 'kb_add_q', 'kb_add_a', 'kb_edit_q', 'kb_edit_a', 'kb_answer', 'kb_search', 'kb_import', 'kb_photo'));

alter table public.uhm_ai_kb_inbox enable row level security;
alter table public.uhm_ai_kb_cards enable row level security;
alter table public.uhm_ai_kb_feedback enable row level security;
alter table public.uhm_ai_kb_unanswered enable row level security;
revoke all on table public.uhm_ai_kb_inbox, public.uhm_ai_kb_cards, public.uhm_ai_kb_feedback,
  public.uhm_ai_kb_unanswered from public, anon, authenticated;

-- Private bucket for the photos of approved cards (a Telegram file can disappear when the
-- original message is deleted). Not present in local test databases.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('uhm-ai-kb', 'uhm-ai-kb', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
  end if;
end $$;

-- ─── capture ─────────────────────────────────────────────────────────────────────────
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
begin
  select kb_enabled, kb_chat into s from uhm_ai_settings where id;
  c := (p_message->'chat'->>'id')::bigint;
  if not coalesce(s.kb_enabled, false) or s.kb_chat is null or c is distinct from s.kb_chat then return false; end if;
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
  insert into uhm_ai_kb_inbox (chat_id, message_id, user_id, reply_to, kind, body, file_id, file_uid, album, sent_at)
  values (c, m, (p_message->'from'->>'id')::bigint, (p_message->'reply_to_message'->>'message_id')::bigint, v_kind,
          left(v_body, 1200), left(v_file, 300), left(v_uid, 120), left(p_message->>'media_group_id', 64),
          least(v_ts, now()))
  on conflict do nothing;
  return found;
end $$;

-- uhm_dash_record (admin dashboard, 20261202215604) unchanged + the knowledge capture,
-- which can never make the dashboard record fail.
create or replace function public.uhm_dash_record(p_update_id bigint,p_message jsonb) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$ declare c bigint; m bigint; u bigint; nm text; typ text; ts timestamptz; content text; begin
begin perform public.uhm_ai_kb_capture(p_message); exception when others then null; end;
if p_update_id is null or p_message->'chat'->>'type' not in ('group','supergroup') then return false;end if;
c:=(p_message->'chat'->>'id')::bigint;m:=(p_message->>'message_id')::bigint;u:=(p_message->'from'->>'id')::bigint;
if c is null or c>=0 or m is null or m<=0 then return false;end if;
ts:=case when (p_message->>'date')~'^[0-9]{1,12}$' then to_timestamp((p_message->>'date')::bigint) else now() end;
if ts>now()+interval '1 day' or ts<now()-interval '90 days' then ts:=now();end if;
nm:=left(trim(concat_ws(' ',p_message->'from'->>'first_name',p_message->'from'->>'last_name')),120);if nm='' then nm:=left(coalesce(p_message->'sender_chat'->>'title','عضو'),120);end if;
typ:=case when p_message ? 'text' then 'text' when p_message ? 'photo' then 'photo' when p_message ? 'video' then 'video' when p_message ? 'document' then 'document' when p_message ? 'voice' then 'voice' when p_message ? 'sticker' then 'sticker' when p_message ? 'audio' then 'audio' when p_message ? 'animation' then 'animation' when p_message ? 'video_note' then 'video_note' else 'other' end;
content:=left(coalesce(p_message->>'text',p_message->>'caption'),4096);
insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,user_id,user_name,username,message_type,message_text,sent_at) values(p_update_id,c,m,left(coalesce(p_message->'chat'->>'title','گروه'),120),u,nm,left(p_message->'from'->>'username',64),typ,content,ts) on conflict do nothing;return found;
end $$;

-- One message of the inbox (to find the question a /learn reply points at).
create or replace function public.uhm_ai_kb_inbox_get(p_chat bigint, p_message bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('message_id', i.message_id, 'reply_to', i.reply_to, 'kind', i.kind, 'body', i.body,
    'file_id', i.file_id, 'file_uid', i.file_uid,
    'parent', (select jsonb_build_object('message_id', p.message_id, 'body', p.body, 'kind', p.kind)
               from uhm_ai_kb_inbox p where p.chat_id = i.chat_id and p.message_id = i.reply_to))
  from uhm_ai_kb_inbox i where i.chat_id = p_chat and i.message_id = p_message $$;

-- Telegram Desktop export rows (admin import): [{message_id, user_id, reply_to, body, sent_at, photo}].
create or replace function public.uhm_ai_kb_import(p_chat bigint, p_rows jsonb) returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n integer;
begin
  if p_chat is null or p_chat >= 0 or jsonb_typeof(p_rows) <> 'array' then return 0; end if;
  insert into uhm_ai_kb_inbox (chat_id, message_id, user_id, reply_to, kind, body, sent_at)
  select p_chat, (r->>'message_id')::bigint, (r->>'user_id')::bigint, (r->>'reply_to')::bigint,
         case when (r->>'photo')::boolean then 'photo' else 'text' end, left(coalesce(r->>'body', ''), 1200),
         least(coalesce((r->>'sent_at')::timestamptz, now()), now())
  from jsonb_array_elements(p_rows) r
  where (r->>'message_id') ~ '^[0-9]{1,15}$' and (r->>'message_id')::bigint > 0
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ─── analysis scheduling ─────────────────────────────────────────────────────────────
-- Messages younger than 10 minutes wait: their conversation may still be going on.
create or replace function public.uhm_ai_kb_is_due(p_force boolean default false) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((
    select s.kb_enabled and s.kb_chat is not null and s.kb_daily_calls > 0
       and (p_force or s.kb_last_run is null or s.kb_last_run <= now() - make_interval(mins => s.kb_interval_min))
       and (p_force or s.kb_last_run is null
            or s.kb_last_run <= now() - make_interval(mins => s.kb_interval_min * 3)
            or not exists (select 1 from uhm_ai_last_ask a where a.asked_at > now() - make_interval(mins => s.kb_idle_min)))
       and exists (select 1 from uhm_ai_kb_inbox i where i.chat_id = s.kb_chat and i.processed_at is null
                   and i.sent_at <= now() - interval '10 minutes')
       and coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'kb_calls'), 0) < s.kb_daily_calls
       and (uhm_ai_capacity()->>'available')::int > 0
    from uhm_ai_settings s where s.id), false) $$;

-- Starts one analysis run (or not): {ok, chat_id, calls_left, auto_approve}.
create or replace function public.uhm_ai_kb_claim(p_force boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  s record;
begin
  select * into s from uhm_ai_settings where id for update;
  if not uhm_ai_kb_is_due(p_force) then return jsonb_build_object('ok', false); end if;
  update uhm_ai_settings set kb_last_run = now() where id;
  return jsonb_build_object('ok', true, 'chat_id', s.kb_chat, 'auto_approve', s.kb_auto_approve,
    'calls_left', s.kb_daily_calls - coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'kb_calls'), 0));
end $$;

-- Settled, not yet analysed messages (oldest first) + the messages they reply to.
create or replace function public.uhm_ai_kb_inbox_take(p_chat bigint, p_limit integer default 900) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with todo as (
    select * from uhm_ai_kb_inbox
    where chat_id = p_chat and processed_at is null and sent_at <= now() - interval '10 minutes'
    order by sent_at, message_id limit least(greatest(coalesce(p_limit, 900), 1), 3000)
  ), parents as (
    select p.* from uhm_ai_kb_inbox p
    where p.chat_id = p_chat and p.processed_at is not null
      and p.message_id in (select reply_to from todo where reply_to is not null)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.message_id, 'user', x.user_id, 'reply', x.reply_to, 'kind', x.kind, 'body', x.body,
    'file', x.file_id, 'uid', x.file_uid, 'album', x.album, 'at', x.sent_at, 'old', x.processed_at is not null)
    order by x.sent_at, x.message_id), '[]'::jsonb)
  from (select * from todo union all select * from parents) x $$;

create or replace function public.uhm_ai_kb_inbox_done(p_chat bigint, p_ids bigint[]) returns integer
  language sql security definer set search_path = public, pg_temp
  as $$
  with d as (
    update uhm_ai_kb_inbox set processed_at = now()
    where chat_id = p_chat and message_id = any (p_ids) and processed_at is null returning 1)
  select count(*)::int from d $$;

-- Daily counters of the knowledge base (kb_calls, kb_tokens, kb_cards, kb_direct, ...).
create or replace function public.uhm_ai_kb_note(p_scope text, p_n integer default 1) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), p_scope, greatest(coalesce(p_n, 0), 0))
  on conflict (day, scope) do update set n = uhm_ai_usage.n + excluded.n $$;

-- ─── cards ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_kb_card_json(c public.uhm_ai_kb_cards) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', c.id, 'problem', c.problem, 'solution', c.solution, 'category', c.category,
    'keywords', c.keywords, 'terms_a', c.terms_a, 'photos', c.photos, 'source', c.source, 'status', c.status,
    'confidence', c.confidence, 'seen', c.seen, 'hits', c.hits, 'up', c.up, 'down', c.down,
    'created_at', c.created_at) $$;

create or replace function public.uhm_ai_kb_card_add(
  p_chat bigint, p_problem text, p_solution text, p_category text, p_keywords text, p_terms_a text,
  p_terms_b text, p_photos jsonb, p_source text, p_status text, p_confidence integer, p_by bigint default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_id bigint;
begin
  insert into uhm_ai_kb_cards (chat_id, problem, solution, category, keywords, terms_a, terms_b, photos, source,
                               status, confidence, created_by)
  values (p_chat, left(btrim(p_problem), 400), left(btrim(p_solution), 2000), left(coalesce(nullif(p_category, ''), 'سایر'), 40),
          left(coalesce(p_keywords, ''), 300), left(coalesce(p_terms_a, ''), 2000), left(coalesce(p_terms_b, ''), 4000),
          coalesce(p_photos, '[]'::jsonb), p_source, p_status, least(greatest(coalesce(p_confidence, 0), 0), 100), p_by)
  returning id into v_id;
  if p_status = 'approved' then update uhm_ai_settings set kb_rev = kb_rev + 1 where id; end if;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.uhm_ai_kb_card_get(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select uhm_ai_kb_card_json(c) from uhm_ai_kb_cards c where c.id = p_id $$;

-- Partial update (null = keep). Any change of an approved card invalidates cached answers.
create or replace function public.uhm_ai_kb_card_update(
  p_id bigint, p_problem text default null, p_solution text default null, p_terms_a text default null,
  p_terms_b text default null, p_status text default null, p_photos jsonb default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  c uhm_ai_kb_cards;
begin
  update uhm_ai_kb_cards set
    problem = coalesce(left(btrim(p_problem), 400), problem),
    solution = coalesce(left(btrim(p_solution), 2000), solution),
    terms_a = coalesce(left(p_terms_a, 2000), terms_a),
    terms_b = coalesce(left(p_terms_b, 4000), terms_b),
    status = coalesce(p_status, status),
    photos = coalesce(p_photos, photos),
    up = case when p_status = 'approved' and status <> 'approved' then 0 else up end,
    down = case when p_status = 'approved' and status <> 'approved' then 0 else down end,
    updated_at = now()
  where id = p_id returning * into c;
  if c.id is null then return null; end if;
  update uhm_ai_settings set kb_rev = kb_rev + 1 where id;
  return uhm_ai_kb_card_json(c);
end $$;

create or replace function public.uhm_ai_kb_card_delete(p_id bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  delete from uhm_ai_kb_cards where id = p_id;
  if not found then return false; end if;
  update uhm_ai_settings set kb_rev = kb_rev + 1 where id;
  return true;
end $$;

-- The same problem seen again: count it, keep the photos it may add.
create or replace function public.uhm_ai_kb_card_seen(p_id bigint, p_photos jsonb default null, p_confidence integer default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_kb_cards set seen = seen + 1,
    photos = case when jsonb_array_length(photos) = 0 and p_photos is not null then p_photos else photos end,
    confidence = greatest(confidence, coalesce(p_confidence, 0)), updated_at = now()
  where id = p_id $$;

-- Full-text search over the normalised words (prefix match), best first.
-- p_status: 'approved' (answers) or 'any' (admin search, duplicate check).
create or replace function public.uhm_ai_kb_search(p_words text[], p_limit integer default 3, p_status text default 'approved')
  returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp
  as $$
declare
  q tsquery;
  v_items jsonb;
begin
  select string_agg(quote_literal(w) || case when length(w) >= 3 then ':*' else '' end, ' | ')::tsquery into q
  from (select distinct w from unnest(p_words) w where w ~ '^[^\s''"\\:&|!()<>*]{2,40}$' limit 16) x;
  if q is null then
    return jsonb_build_object('rev', (select kb_rev from uhm_ai_settings where id), 'items', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(uhm_ai_kb_card_json(c) || jsonb_build_object('rank', x.r) order by x.r desc, c.id), '[]'::jsonb)
    into v_items
  from (select k.id, ts_rank(k.search, q) r from uhm_ai_kb_cards k
        where k.search @@ q
          and (case when p_status = 'any' then k.status <> 'rejected' else k.status = 'approved' end)
        order by r desc, k.id limit least(greatest(coalesce(p_limit, 3), 1), 10)) x
  join uhm_ai_kb_cards c on c.id = x.id;
  return jsonb_build_object('rev', (select kb_rev from uhm_ai_settings where id), 'items', v_items);
end $$;

create or replace function public.uhm_ai_kb_hit(p_ids bigint[]) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_kb_cards set hits = hits + 1 where id = any (p_ids) $$;

-- Pending card number p_offset (0-based) + how many are pending.
create or replace function public.uhm_ai_kb_pending(p_offset integer default 0) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'total', (select count(*) from uhm_ai_kb_cards where status = 'pending'),
    'card', (select uhm_ai_kb_card_json(c) from uhm_ai_kb_cards c where c.status = 'pending'
             order by c.confidence desc, c.id offset greatest(coalesce(p_offset, 0), 0) limit 1)) $$;

-- 👍 / 👎 under an answer; a card with clearly more 👎 goes back to the review queue.
create or replace function public.uhm_ai_kb_vote(p_card bigint, p_user bigint, p_vote integer) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_old smallint;
  c uhm_ai_kb_cards;
begin
  if p_vote not in (-1, 1) then return null; end if;
  select vote into v_old from uhm_ai_kb_feedback where card_id = p_card and user_id = p_user;
  if v_old = p_vote then return jsonb_build_object('changed', false); end if;
  insert into uhm_ai_kb_feedback (card_id, user_id, vote) values (p_card, p_user, p_vote)
  on conflict (card_id, user_id) do update set vote = excluded.vote, created_at = now();
  update uhm_ai_kb_cards set
    up = up + (case when p_vote = 1 then 1 else 0 end) - (case when v_old = 1 then 1 else 0 end),
    down = down + (case when p_vote = -1 then 1 else 0 end) - (case when v_old = -1 then 1 else 0 end)
  where id = p_card returning * into c;
  if c.id is null then return null; end if;
  if c.status = 'approved' and c.down >= 3 and c.down > c.up * 2 then
    update uhm_ai_kb_cards set status = 'pending', updated_at = now() where id = p_card;
    update uhm_ai_settings set kb_rev = kb_rev + 1 where id;
    return jsonb_build_object('changed', true, 'flagged', true);
  end if;
  return jsonb_build_object('changed', true, 'flagged', false);
end $$;

-- ─── unanswered questions ────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_kb_unanswered_add(p_hash text, p_question text, p_chat bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_kb_unanswered (qhash, question, chat_id) values (p_hash, left(p_question, 600), p_chat)
  on conflict (qhash) do update set asks = uhm_ai_kb_unanswered.asks + 1, last_at = now() $$;

create or replace function public.uhm_ai_kb_unanswered_list(p_offset integer default 0, p_limit integer default 5)
  returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'total', (select count(*) from uhm_ai_kb_unanswered),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'question', u.question, 'asks', u.asks,
                                                           'last_at', u.last_at) order by u.asks desc, u.last_at desc)
                       from (select * from uhm_ai_kb_unanswered order by asks desc, last_at desc
                             offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 5), 1), 10)) u),
                      '[]'::jsonb)) $$;

create or replace function public.uhm_ai_kb_unanswered_get(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select jsonb_build_object('id', id, 'question', question, 'asks', asks) from uhm_ai_kb_unanswered where id = p_id $$;

create or replace function public.uhm_ai_kb_unanswered_drop(p_id bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$ begin delete from uhm_ai_kb_unanswered where id = p_id; return found; end $$;

-- ─── admin panel ─────────────────────────────────────────────────────────────────────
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
                           order by hits desc, id limit 3) t), '[]'::jsonb)
  ) $$;

-- Groups to choose from (busiest of the last 14 days).
create or replace function public.uhm_ai_kb_groups() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('chat_id', chat_id, 'title', title, 'messages', n) order by n desc), '[]'::jsonb)
  from (select chat_id, (array_agg(chat_title order by sent_at desc))[1] title, count(*) n
        from uhm_group_activity_messages where sent_at > now() - interval '14 days'
        group by chat_id order by count(*) desc limit 6) g $$;

create or replace function public.uhm_ai_kb_settings_update(
  p_enabled boolean default null, p_chat bigint default null, p_interval integer default null,
  p_idle integer default null, p_auto boolean default null, p_calls integer default null
) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    kb_enabled = coalesce(p_enabled, kb_enabled),
    kb_chat = coalesce(p_chat, kb_chat),
    kb_interval_min = coalesce(least(greatest(p_interval, 15), 720), kb_interval_min),
    kb_idle_min = coalesce(least(greatest(p_idle, 0), 120), kb_idle_min),
    kb_auto_approve = coalesce(p_auto, kb_auto_approve),
    kb_daily_calls = coalesce(least(greatest(p_calls, 0), 500), kb_daily_calls),
    updated_at = now()
  where id $$;

-- "New cards wait for review" message to the admins: at most once every 3 hours.
create or replace function public.uhm_ai_kb_notify_claim() returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v boolean;
begin
  update uhm_ai_settings set kb_notified_at = now()
  where id and (kb_notified_at is null or kb_notified_at < now() - interval '3 hours')
    and exists (select 1 from uhm_ai_kb_cards where status = 'pending')
  returning true into v;
  return coalesce(v, false);
end $$;

-- Session with data (the knowledge panel's multi-step inputs).
create or replace function public.uhm_ai_session_put(p_user bigint, p_state text, p_data jsonb default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_sessions (user_id, state, provider, data, expires_at)
    values (p_user, p_state, null, p_data, now() + interval '15 minutes')
  on conflict (user_id) do update set state = excluded.state, provider = null, data = excluded.data,
    expires_at = excluded.expires_at $$;

create or replace function public.uhm_ai_session_get(p_user bigint) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('state', state, 'provider', provider, 'data', data)
  from uhm_ai_sessions where user_id = p_user and expires_at > now() $$;

-- ─── cron hooks ──────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() $$;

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
  delete from uhm_ai_kb_cards where status = 'rejected' and updated_at < now() - interval '30 days' $$;

-- Raw messages are short-lived: also drop analysed ones hourly (not only in the daily job).
create or replace function public.uhm_ai_kb_trim() returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  delete from uhm_ai_kb_inbox where processed_at < now() - interval '48 hours'
                                 or received_at < now() - interval '7 days' $$;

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
