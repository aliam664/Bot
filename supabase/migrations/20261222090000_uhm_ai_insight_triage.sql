-- uhm-ai-assistant: member insight («سیستم من» + how each member chats), a smarter problem
-- triage, the unanswered questions redesigned, health checks, the weekly admin report and the
-- small group helpers (welcome, «خلاصه بگو», /faq).
--
--   * insight      uhm_ai_member_insight: one row per member, built in the background (cron,
--                  bg tier) from EVERY text message they sent in the groups
--                  (uhm_group_activity_messages), oldest first, a chunk of ~6000 characters per
--                  AI call, merged with what was known: their setup (GPU, CPU, RAM, wheel, game
--                  version, CSP, pack…), how they chat (tone, humour, expertise, role in the
--                  group, how they like help), their problems (solved / open) and a short
--                  summary. Never secrets, contact details, health, religion, politics or sex.
--                  /mysetup shows / sets / clears the setup; «فراموشم کن» clears everything and
--                  stops the scanner for that member (opt_out). The chat prompt and the
--                  automatic answers get it through uhm_ai_memory_get → 'insight'.
--   * triage       uhm_ai_triage_examples: the admins' «🚫 این مشکل نبود» / «✅ مشکل بود»
--                  examples, given to the AI that decides whether a group message is a real
--                  problem / how-to question before any card search or answer.
--   * unanswered   + who asked, the message, the photo, a one-line clean question, a draft
--                  answer; the old rows are cleaned once by the AI (cleaned = false).
--   * health       uhm_ai_health: the bot's rights in each active group (checked every 15
--                  minutes; the admins are told when it changes); queued deletions older than
--                  47 hours are dropped (Telegram refuses them).
--   * weekly       Friday from 21:30 (Tehran): one report to the bot admins.
--   * helpers      welcome once per member, rate limits, the recent group messages for a
--                  summary, the most used cards for /faq.

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column if not exists insight_on boolean not null default true,
  add column if not exists triage_on boolean not null default true,
  add column if not exists welcome_on boolean not null default true;

alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_state_check;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_state_check check (state in (
  'await_key', 'kb_add_q', 'kb_add_a', 'kb_edit_q', 'kb_edit_a', 'kb_answer', 'kb_search', 'kb_import', 'kb_photo',
  'au_test', 'au_text', 'au_words', 'au_excl', 'au_new_t', 'au_new_w', 'au_new_a', 'ch_photo', 'st_note',
  'un_reply', 'my_setup'));

create index if not exists uhm_group_activity_messages_user_at_idx
  on public.uhm_group_activity_messages (user_id, received_at);
create index if not exists uhm_group_activity_messages_chat_at_idx
  on public.uhm_group_activity_messages (chat_id, received_at);

-- ─── tables ──────────────────────────────────────────────────────────────────────────
create table public.uhm_ai_member_insight (
  user_id bigint primary key,
  name text not null default '' check (length(name) <= 80),
  setup jsonb not null default '{}'::jsonb,
  persona jsonb not null default '{}'::jsonb,
  problems jsonb not null default '[]'::jsonb,
  summary text not null default '' check (length(summary) <= 600),
  self_setup text not null default '' check (length(self_setup) <= 400),
  scanned_until timestamptz,
  msgs_used integer not null default 0,
  more boolean not null default false,
  opt_out boolean not null default false,
  fails smallint not null default 0,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.uhm_ai_triage_examples (
  id bigint generated always as identity primary key,
  body text not null unique check (length(body) between 2 and 600),
  label text not null check (label in ('not_problem', 'problem')),
  by_user bigint,
  created_at timestamptz not null default now()
);

create table public.uhm_ai_health (
  chat_id bigint primary key,
  title text not null default '',
  status text not null default '',
  can_delete boolean not null default false,
  can_restrict boolean not null default false,
  can_pin boolean not null default false,
  ok boolean not null default false,
  checked_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);

create table public.uhm_ai_once (key text primary key check (length(key) <= 120), at timestamptz not null default now());
create table public.uhm_ai_rate (key text primary key check (length(key) <= 120), at timestamptz not null default now());
create table public.uhm_ai_welcomed (
  chat_id bigint not null,
  user_id bigint not null,
  at timestamptz not null default now(),
  primary key (chat_id, user_id)
);

alter table public.uhm_ai_kb_unanswered
  add column if not exists message_id bigint,
  add column if not exists user_id bigint,
  add column if not exists user_name text check (user_name is null or length(user_name) <= 80),
  add column if not exists raw text check (raw is null or length(raw) <= 1500),
  add column if not exists photo_file text,
  add column if not exists photo_note text check (photo_note is null or length(photo_note) <= 400),
  add column if not exists cleaned boolean not null default false,
  add column if not exists draft text check (draft is null or length(draft) <= 2000);

alter table public.uhm_ai_member_insight enable row level security;
alter table public.uhm_ai_triage_examples enable row level security;
alter table public.uhm_ai_health enable row level security;
alter table public.uhm_ai_once enable row level security;
alter table public.uhm_ai_rate enable row level security;
alter table public.uhm_ai_welcomed enable row level security;
revoke all on table public.uhm_ai_member_insight, public.uhm_ai_triage_examples, public.uhm_ai_health,
  public.uhm_ai_once, public.uhm_ai_rate, public.uhm_ai_welcomed from public, anon, authenticated;

-- ─── small helpers ───────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_once_claim(p_key text) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  insert into uhm_ai_once (key) values (left(p_key, 120)) on conflict (key) do nothing;
  return found;
end $$;

-- True (and the clock restarts) when `p_key` was not claimed in the last `p_seconds`.
create or replace function public.uhm_ai_rate_claim(p_key text, p_seconds integer) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  insert into uhm_ai_rate as r (key) values (left(p_key, 120))
  on conflict (key) do update set at = now() where r.at < now() - make_interval(secs => greatest(p_seconds, 1));
  return found;
end $$;

create or replace function public.uhm_ai_extra_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select jsonb_build_object('insight', insight_on, 'triage', triage_on, 'welcome', welcome_on)
        from uhm_ai_settings where id $$;

create or replace function public.uhm_ai_extra_set(p_insight boolean default null, p_triage boolean default null,
  p_welcome boolean default null) returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set insight_on = coalesce(p_insight, insight_on), triage_on = coalesce(p_triage, triage_on),
    welcome_on = coalesce(p_welcome, welcome_on) where id
  returning jsonb_build_object('insight', insight_on, 'triage', triage_on, 'welcome', welcome_on) $$;

-- ─── insight: the scanner ────────────────────────────────────────────────────────────
-- A member's text message the scanner reads (no commands, no one-letter messages).
create or replace function public.uhm_ai_insight_text_ok(p_type text, p_text text) returns boolean
  language sql immutable set search_path = public, pg_temp
  as $$ select p_type = 'text' and length(btrim(coalesce(p_text, ''))) >= 2 and coalesce(p_text, '') !~ '^/' $$;

-- Members with messages the scanner has not read yet, and how many.
--   never scanned: 5 messages or more · a chunk is left over (more): at once ·
--   otherwise: 25 new messages, or a few with a hardware word once 3 hours have passed.
create or replace function public.uhm_ai_insight_pending() returns table(user_id bigint, fresh bigint, first_scan boolean)
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select a.user_id, count(*) as fresh, bool_and(i.user_id is null or i.scanned_until is null) as first_scan
  from uhm_group_activity_messages a
  left join uhm_ai_member_insight i on i.user_id = a.user_id
  where a.user_id > 0 and uhm_ai_insight_text_ok(a.message_type, a.message_text)
    and (i.user_id is null or (not i.opt_out and i.fails < 5 and (i.lease_until is null or i.lease_until < now())
         and a.received_at > coalesce(i.scanned_until, '-infinity'::timestamptz)))
  group by a.user_id
  having bool_and(i.user_id is null or i.scanned_until is null) and count(*) >= 5
      or bool_or(coalesce(i.more, false))
      or (bool_and(i.scanned_until is not null) and max(i.updated_at) < now() - interval '3 hours'
          and (count(*) >= 25
               or (count(*) >= 2 and bool_or(a.message_text ~* '(rx ?[0-9]|gtx|rtx|gpu|cpu|ryzen|intel|core ?i[3579]|گرافیک|کارتم|سیستمم|فرمون|فرمان|g29|g920|t300|t150|moza|fanatec|logitech|لپ ?تاپ|laptop|رم ?[0-9]|[0-9]+ ?gb|csp|content ?manager|کانتنت)'))))
$$;

create or replace function public.uhm_ai_insight_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((select enabled and insight_on from uhm_ai_settings where id), false)
     and exists (select 1 from uhm_ai_insight_pending()) $$;

-- Takes up to p_limit members (first scans first): their next chunk of messages (oldest first,
-- ≤ ~6000 characters), what is known so far and whether more is left. Leased for 4 minutes.
create or replace function public.uhm_ai_insight_take(p_limit integer default 2) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  r record;
  prev uhm_ai_member_insight;
  out jsonb := '[]'::jsonb;
  v_msgs jsonb;
  v_until timestamptz;
  v_name text;
  v_more boolean;
begin
  for r in
    select p.user_id from uhm_ai_insight_pending() p
    order by p.first_scan desc, p.fresh desc
    limit least(greatest(coalesce(p_limit, 2), 1), 5)
  loop
    insert into uhm_ai_member_insight (user_id) values (r.user_id) on conflict (user_id) do nothing;
    update uhm_ai_member_insight set lease_until = now() + interval '4 minutes'
    where user_id = r.user_id returning * into prev;

    with m as (
      select a.received_at, left(regexp_replace(a.message_text, '\s+', ' ', 'g'), 400) as t, a.user_name
      from uhm_group_activity_messages a
      where a.user_id = r.user_id and uhm_ai_insight_text_ok(a.message_type, a.message_text)
        and a.received_at > coalesce(prev.scanned_until, '-infinity'::timestamptz)
      order by a.received_at
      limit 400
    ), c as (
      select m.*, sum(length(m.t) + 1) over (order by m.received_at) as run, row_number() over (order by m.received_at) as rn
      from m
    )
    select coalesce(jsonb_agg(jsonb_build_object('t', c.t, 'at', c.received_at) order by c.received_at), '[]'::jsonb),
           max(c.received_at), (array_agg(c.user_name order by c.received_at desc))[1]
      into v_msgs, v_until, v_name
    from c where c.run <= 6000 or c.rn = 1;

    if v_until is null then
      update uhm_ai_member_insight set lease_until = null, more = false where user_id = r.user_id;
      continue;
    end if;
    v_more := exists (select 1 from uhm_group_activity_messages a
                      where a.user_id = r.user_id and uhm_ai_insight_text_ok(a.message_type, a.message_text)
                        and a.received_at > v_until);
    out := out || jsonb_build_array(jsonb_build_object(
      'user_id', r.user_id, 'name', coalesce(nullif(v_name, ''), prev.name, ''),
      'messages', v_msgs, 'until', v_until, 'more', v_more,
      'prev', jsonb_build_object('setup', prev.setup, 'persona', prev.persona, 'problems', prev.problems,
                                 'summary', prev.summary, 'self_setup', prev.self_setup, 'msgs_used', prev.msgs_used)));
  end loop;
  return out;
end $$;

create or replace function public.uhm_ai_insight_save(p_user bigint, p_name text, p_setup jsonb, p_persona jsonb,
  p_problems jsonb, p_summary text, p_until timestamptz, p_used integer, p_more boolean) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_member_insight set
    name = coalesce(nullif(left(btrim(coalesce(p_name, '')), 80), ''), name),
    -- what the member typed in /mysetup always wins over the scanner
    setup = case when jsonb_typeof(p_setup) = 'object' then p_setup else setup end,
    persona = case when jsonb_typeof(p_persona) = 'object' then p_persona else persona end,
    problems = case when jsonb_typeof(p_problems) = 'array' then p_problems else problems end,
    summary = left(coalesce(p_summary, summary), 600),
    scanned_until = greatest(coalesce(scanned_until, p_until), p_until),
    msgs_used = msgs_used + greatest(coalesce(p_used, 0), 0),
    more = coalesce(p_more, false),
    fails = 0, lease_until = null, updated_at = now()
  where user_id = p_user and not opt_out $$;

create or replace function public.uhm_ai_insight_fail(p_user bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_member_insight set fails = fails + 1, lease_until = now() + interval '20 minutes' where user_id = p_user $$;

-- What the chat / the automatic answers / «چی ازم یادته؟» use (null: nothing or opted out).
create or replace function public.uhm_ai_insight_get(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('setup', i.setup, 'persona', i.persona, 'problems', i.problems, 'summary', i.summary,
                            'self_setup', i.self_setup, 'msgs', i.msgs_used, 'updated_at', i.updated_at)
  from uhm_ai_member_insight i
  where i.user_id = p_user and not i.opt_out
    and (i.setup <> '{}'::jsonb or i.persona <> '{}'::jsonb or i.summary <> '' or i.self_setup <> '') $$;

-- /mysetup <text>: the member's own words (parsed by the AI) override the scanner's setup.
create or replace function public.uhm_ai_insight_self(p_user bigint, p_name text, p_text text, p_setup jsonb)
  returns jsonb
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_member_insight as i (user_id, name, self_setup, setup)
  values (p_user, left(coalesce(btrim(p_name), ''), 80), left(coalesce(btrim(p_text), ''), 400),
          case when jsonb_typeof(p_setup) = 'object' then p_setup else '{}'::jsonb end)
  on conflict (user_id) do update set
    name = coalesce(nullif(excluded.name, ''), i.name),
    self_setup = excluded.self_setup,
    setup = i.setup || excluded.setup,
    opt_out = false, fails = 0, updated_at = now()
  returning i.setup $$;

create or replace function public.uhm_ai_insight_clear_setup(p_user bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  update uhm_ai_member_insight set setup = '{}'::jsonb, self_setup = '', updated_at = now()
  where user_id = p_user and (setup <> '{}'::jsonb or self_setup <> '');
  return found;
end $$;

-- How many other members have the same graphics card («👥 هم‌سیستمی‌ها»).
create or replace function public.uhm_ai_insight_same(p_user bigint) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with me as (select lower(regexp_replace(coalesce(setup->>'gpu', ''), '[^a-zA-Z0-9]', '', 'g')) g
              from uhm_ai_member_insight where user_id = p_user)
  select count(*)::int from uhm_ai_member_insight i, me
  where me.g <> '' and length(me.g) >= 4 and i.user_id <> p_user and not i.opt_out
    and lower(regexp_replace(coalesce(i.setup->>'gpu', ''), '[^a-zA-Z0-9]', '', 'g')) = me.g $$;

create or replace function public.uhm_ai_insight_same_list(p_user bigint, p_limit integer default 12) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with me as (select lower(regexp_replace(coalesce(setup->>'gpu', ''), '[^a-zA-Z0-9]', '', 'g')) g, setup->>'gpu' gpu
              from uhm_ai_member_insight where user_id = p_user)
  select jsonb_build_object('gpu', (select gpu from me), 'people', coalesce(jsonb_agg(jsonb_build_object(
           'user_id', x.user_id, 'name', x.name, 'wheel', x.wheel) order by x.msgs_used desc), '[]'::jsonb))
  from (select i.user_id, i.name, i.setup->>'wheel' wheel, i.msgs_used from uhm_ai_member_insight i, me
        where me.g <> '' and length(me.g) >= 4 and i.user_id <> p_user and not i.opt_out
          and lower(regexp_replace(coalesce(i.setup->>'gpu', ''), '[^a-zA-Z0-9]', '', 'g')) = me.g
        order by i.msgs_used desc limit least(greatest(coalesce(p_limit, 12), 1), 30)) x $$;

-- The admins' «👥 پرونده‌ی اعضا»: progress and a page of members.
create or replace function public.uhm_ai_insight_list(p_offset integer default 0, p_limit integer default 8)
  returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'on', (select insight_on from uhm_ai_settings where id),
    'members', (select count(distinct user_id) from uhm_group_activity_messages
                where user_id > 0 and uhm_ai_insight_text_ok(message_type, message_text)),
    'done', (select count(*) from uhm_ai_member_insight where scanned_until is not null and not opt_out),
    'with_setup', (select count(*) from uhm_ai_member_insight where setup <> '{}'::jsonb and not opt_out),
    'msgs', (select coalesce(sum(msgs_used), 0) from uhm_ai_member_insight),
    'all_msgs', (select count(*) from uhm_group_activity_messages
                 where user_id > 0 and uhm_ai_insight_text_ok(message_type, message_text)),
    'pending', (select count(*) from uhm_ai_insight_pending()),
    'total', (select count(*) from uhm_ai_member_insight where scanned_until is not null and not opt_out),
    'items', coalesce((select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', x.name, 'gpu', x.setup->>'gpu',
                                                           'level', x.persona->>'expertise', 'msgs', x.msgs_used)
                                        order by x.msgs_used desc, x.user_id)
                       from (select * from uhm_ai_member_insight where scanned_until is not null and not opt_out
                             order by msgs_used desc, user_id
                             offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 8), 1), 10)) x),
                      '[]'::jsonb)) $$;

create or replace function public.uhm_ai_insight_admin_get(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select to_jsonb(i) - 'lease_until' from uhm_ai_member_insight i where i.user_id = p_user $$;

-- An admin restarts a member's scan (e.g. after a bad result).
create or replace function public.uhm_ai_insight_rescan(p_user bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_member_insight set scanned_until = null, msgs_used = 0, more = false, fails = 0, lease_until = null,
    persona = '{}'::jsonb, problems = '[]'::jsonb, summary = '',
    setup = case when self_setup <> '' then setup else '{}'::jsonb end
  where user_id = p_user and not opt_out $$;

-- ─── memory: + the insight; «فراموشم کن» also clears it and stops the scanner ──────────
create or replace function public.uhm_ai_memory_get(p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select case when m.user_id is null and p.user_id is null and x.ins is null then null else
    jsonb_build_object('nick', m.nick, 'facts', coalesce(m.facts, '[]'::jsonb), 'style', coalesce(m.style, ''),
                       'stats', coalesce(m.stats, '{}'::jsonb), 'since', m.created_at,
                       'manual', case when p.user_id is null then null
                                      else jsonb_build_object('about', p.about, 'tone', p.tone, 'mock', p.mock) end,
                       'insight', x.ins)
  end
  from uhm_ai_settings s
  left join uhm_ai_user_memory m on m.user_id = p_user
  left join uhm_ai_profiles p on p.user_id = p_user
  cross join lateral (select case when s.insight_on then uhm_ai_insight_get(p_user) end as ins) x
  where s.id and s.memory_mode $$;

create or replace function public.uhm_ai_memory_forget(p_user bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  a boolean;
  b boolean;
  c boolean;
begin
  delete from uhm_ai_user_memory where user_id = p_user;
  a := found;
  delete from uhm_ai_profiles where user_id = p_user;
  b := found;
  insert into uhm_ai_member_insight (user_id, opt_out) values (p_user, true)
  on conflict (user_id) do update set setup = '{}'::jsonb, persona = '{}'::jsonb, problems = '[]'::jsonb,
    summary = '', self_setup = '', opt_out = true, more = false, updated_at = now()
  where uhm_ai_member_insight.setup <> '{}'::jsonb or uhm_ai_member_insight.persona <> '{}'::jsonb
     or uhm_ai_member_insight.summary <> '' or uhm_ai_member_insight.self_setup <> ''
     or not uhm_ai_member_insight.opt_out;
  c := found;
  return a or b or c;
end $$;

-- ─── triage examples ─────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_triage_example_add(p_body text, p_label text, p_by bigint default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_triage_examples (body, label, by_user)
  select left(btrim(p_body), 600), p_label, p_by
  where length(btrim(coalesce(p_body, ''))) >= 2 and p_label in ('not_problem', 'problem')
  on conflict (body) do update set label = excluded.label, by_user = excluded.by_user, created_at = now() $$;

create or replace function public.uhm_ai_triage_examples(p_limit integer default 14) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('body', body, 'label', label) order by created_at desc), '[]'::jsonb)
  from (select * from uhm_ai_triage_examples order by created_at desc limit least(greatest(coalesce(p_limit, 14), 1), 40)) e $$;

-- A queued group message (the admins' «🚫 این مشکل نبود» under an automatic answer / a shadow note).
create or replace function public.uhm_ai_auto_item(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', q.id, 'chat_id', q.chat_id, 'message_id', q.message_id, 'user_id', q.user_id,
                            'body', q.body, 'answer_id', q.answer_id, 'answer', q.answer, 'outcome', q.outcome,
                            'cards', q.cards)
  from uhm_ai_auto_queue q where q.id = p_id $$;

create or replace function public.uhm_ai_auto_retract(p_id bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_auto_queue set outcome = 'triage_admin', updated_at = now() where id = p_id $$;

-- The member's latest display name in a group.
create or replace function public.uhm_ai_member_name(p_chat bigint, p_user bigint) returns text
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select nullif(user_name, '') from uhm_group_activity_messages
  where user_id = p_user and (p_chat is null or chat_id = p_chat) order by received_at desc limit 1 $$;

-- ─── unanswered questions: who, where, the photo, a clean question, a draft ───────────
drop function if exists public.uhm_ai_kb_unanswered_add(text, text, bigint);
create or replace function public.uhm_ai_kb_unanswered_add(p_hash text, p_question text, p_chat bigint,
  p_message bigint default null, p_user bigint default null, p_name text default null, p_raw text default null,
  p_photo text default null, p_photo_note text default null, p_clean boolean default false) returns bigint
  language sql security definer set search_path = public, pg_temp
  as $$
  insert into uhm_ai_kb_unanswered as u (qhash, question, chat_id, message_id, user_id, user_name, raw, photo_file,
                                         photo_note, cleaned)
  values (p_hash, left(p_question, 600), p_chat, p_message, p_user, left(p_name, 80), left(p_raw, 1500), p_photo,
          left(p_photo_note, 400), coalesce(p_clean, false))
  on conflict (qhash) do update set asks = u.asks + 1, last_at = now(),
    message_id = coalesce(excluded.message_id, u.message_id),
    chat_id = case when excluded.message_id is not null then excluded.chat_id else u.chat_id end,
    user_id = case when excluded.message_id is not null then excluded.user_id else u.user_id end,
    user_name = case when excluded.message_id is not null then excluded.user_name else u.user_name end,
    raw = coalesce(excluded.raw, u.raw), photo_file = coalesce(excluded.photo_file, u.photo_file),
    photo_note = coalesce(excluded.photo_note, u.photo_note)
  returning u.id $$;

-- The same question asked again (found by the words, see unanswered.ts).
create or replace function public.uhm_ai_kb_unanswered_bump(p_id bigint, p_chat bigint default null,
  p_message bigint default null, p_user bigint default null, p_name text default null) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_kb_unanswered set asks = asks + 1, last_at = now(),
    chat_id = coalesce(p_chat, chat_id), message_id = coalesce(p_message, message_id),
    user_id = case when p_message is not null then p_user else user_id end,
    user_name = case when p_message is not null then left(p_name, 80) else user_name end
  where id = p_id $$;

create or replace function public.uhm_ai_kb_unanswered_recent(p_limit integer default 60) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'question', question) order by last_at desc), '[]'::jsonb)
  from (select id, question, last_at from uhm_ai_kb_unanswered order by last_at desc
        limit least(greatest(coalesce(p_limit, 60), 1), 200)) u $$;

drop function if exists public.uhm_ai_kb_unanswered_list(integer, integer);
create or replace function public.uhm_ai_kb_unanswered_list(p_offset integer default 0, p_limit integer default 6)
  returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'total', (select count(*) from uhm_ai_kb_unanswered),
    'dirty', (select count(*) from uhm_ai_kb_unanswered where not cleaned),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'question', u.question, 'asks', u.asks,
                                                           'last_at', u.last_at, 'user_name', u.user_name,
                                                           'photo', u.photo_file is not null, 'draft', u.draft is not null)
                                        order by u.last_at desc)
                       from (select * from uhm_ai_kb_unanswered order by last_at desc
                             offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 6), 1), 10)) u),
                      '[]'::jsonb)) $$;

create or replace function public.uhm_ai_kb_unanswered_get(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', id, 'question', question, 'asks', asks, 'chat_id', chat_id, 'message_id', message_id,
                            'user_id', user_id, 'user_name', user_name, 'raw', raw, 'photo_file', photo_file,
                            'photo_note', photo_note, 'draft', draft, 'first_at', first_at, 'last_at', last_at,
                            'position', (select count(*) from uhm_ai_kb_unanswered x where x.last_at > u.last_at
                                           or (x.last_at = u.last_at and x.id > u.id)),
                            'total', (select count(*) from uhm_ai_kb_unanswered))
  from uhm_ai_kb_unanswered u where id = p_id $$;

-- The id of the question at a position of the newest-first list (the card view's ⏭).
create or replace function public.uhm_ai_kb_unanswered_at(p_offset integer) returns bigint
  language sql stable security definer set search_path = public, pg_temp
  as $$ select id from uhm_ai_kb_unanswered order by last_at desc, id desc offset greatest(coalesce(p_offset, 0), 0) limit 1 $$;

create or replace function public.uhm_ai_kb_unanswered_draft(p_id bigint, p_draft text) returns void
  language sql security definer set search_path = public, pg_temp
  as $$ update uhm_ai_kb_unanswered set draft = nullif(left(btrim(coalesce(p_draft, '')), 2000), '') where id = p_id $$;

create or replace function public.uhm_ai_kb_unanswered_dirty(p_limit integer default 4) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'question', question) order by id), '[]'::jsonb)
  from (select id, question from uhm_ai_kb_unanswered where not cleaned order by id
        limit least(greatest(coalesce(p_limit, 4), 1), 10)) u $$;

create or replace function public.uhm_ai_kb_unanswered_fix(p_id bigint, p_question text, p_photo_note text default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_kb_unanswered set raw = coalesce(raw, left(question, 1500)), question = left(btrim(p_question), 600),
    photo_note = coalesce(left(nullif(btrim(coalesce(p_photo_note, '')), ''), 400), photo_note), cleaned = true
  where id = p_id and length(btrim(coalesce(p_question, ''))) >= 4 $$;

create or replace function public.uhm_ai_unanswered_dirty_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce((select enabled from uhm_ai_settings where id), false)
     and exists (select 1 from uhm_ai_kb_unanswered where not cleaned) $$;

-- ─── health ──────────────────────────────────────────────────────────────────────────
-- The groups to check: the knowledge-base group and every group active in the last 7 days.
create or replace function public.uhm_ai_health_chats() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(distinct c), '[]'::jsonb) from (
    select kb_chat as c from uhm_ai_settings where id and kb_chat is not null
    union
    select chat_id from (select chat_id, max(received_at) m from uhm_group_activity_messages
                         where chat_id < 0 and received_at > now() - interval '7 days'
                         group by chat_id order by m desc limit 8) a
  ) x where c is not null $$;

create or replace function public.uhm_ai_health_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from jsonb_array_elements_text(uhm_ai_health_chats()) c(id)
                 left join uhm_ai_health h on h.chat_id = c.id::bigint
                 where h.chat_id is null or h.checked_at < now() - interval '15 minutes') $$;

-- Stores one check; answers whether "ok" changed (the admins are told then; a new group that
-- is not ok counts as a change).
create or replace function public.uhm_ai_health_put(p_chat bigint, p_title text, p_status text, p_delete boolean,
  p_restrict boolean, p_pin boolean) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_ok boolean := p_status in ('administrator', 'creator') and coalesce(p_delete, false) and coalesce(p_restrict, false);
  v_old boolean;
begin
  select ok into v_old from uhm_ai_health where chat_id = p_chat;
  insert into uhm_ai_health as h (chat_id, title, status, can_delete, can_restrict, can_pin, ok, checked_at, changed_at)
  values (p_chat, left(coalesce(p_title, ''), 120), left(coalesce(p_status, ''), 30), coalesce(p_delete, false),
          coalesce(p_restrict, false), coalesce(p_pin, false), v_ok, now(), now())
  on conflict (chat_id) do update set title = coalesce(nullif(excluded.title, ''), h.title), status = excluded.status,
    can_delete = excluded.can_delete, can_restrict = excluded.can_restrict, can_pin = excluded.can_pin,
    ok = excluded.ok, checked_at = now(), changed_at = case when h.ok <> excluded.ok then now() else h.changed_at end;
  return jsonb_build_object('ok', v_ok, 'changed', (v_old is null and not v_ok) or (v_old is not null and v_old <> v_ok),
                            'was', v_old);
end $$;

-- Telegram refuses to delete messages older than 48 hours: such queued deletions are dropped.
create or replace function public.uhm_ai_cleanup_expire() returns integer
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  n integer;
begin
  update uhm_group_cleanup set state = 'dead', last_error = 'expired (older than 48 hours)', lease_id = null, lease_until = null, updated_at = now()
  where state = 'pending' and sent_at < now() - interval '47 hours';
  get diagnostics n = row_count;
  return n;
end $$;

-- «🩺 وضعیت»: everything an admin needs at a glance.
create or replace function public.uhm_ai_health_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'chats', coalesce((select jsonb_agg(to_jsonb(h) order by h.ok, h.chat_id) from uhm_ai_health h
                       where h.checked_at > now() - interval '2 days'), '[]'::jsonb),
    'keys', (select jsonb_build_object('active', count(*) filter (where status = 'active'),
                                       'invalid', count(*) filter (where status = 'invalid'),
                                       'paused', count(*) filter (where status = 'paused')) from uhm_ai_keys),
    'models', (select jsonb_build_object('enabled', count(*) filter (where enabled),
                                         'resting', count(*) filter (where enabled and cooldown_until > now()),
                                         'failing', count(*) filter (where enabled and fail_streak >= 5)) from uhm_ai_models),
    'latency', (select jsonb_build_object('n', count(*), 'first', round(avg(first_ms)), 'total', round(avg(total_ms)),
                                          'p90', round(percentile_cont(0.9) within group (order by total_ms)::numeric))
                from uhm_ai_latency where kind = 'chat' and created_at > now() - interval '24 hours'),
    'auto', (select jsonb_build_object('answers', count(*) filter (where outcome in ('answer', 'direct', 'quick')),
                                       'up', coalesce(sum(up), 0), 'down', coalesce(sum(down), 0),
                                       'unsure', count(*) filter (where outcome like 'unsure%'),
                                       'not_problem', count(*) filter (where outcome like 'triage%'),
                                       'clarify', count(*) filter (where outcome = 'clarify'))
             from uhm_ai_auto_queue where created_at > now() - interval '24 hours'),
    'unanswered', (select count(*) from uhm_ai_kb_unanswered),
    'insight', (select jsonb_build_object('done', count(*) filter (where scanned_until is not null and not opt_out),
                                          'setup', count(*) filter (where setup <> '{}'::jsonb and not opt_out))
                from uhm_ai_member_insight),
    'stuck_cleanup', (select count(*) from uhm_group_cleanup where state = 'pending' and sent_at < now() - interval '47 hours'),
    'msgs24', (select count(*) from uhm_group_activity_messages where received_at > now() - interval '24 hours')) $$;

-- ─── weekly report (Friday from 21:30 Tehran, once a week) ───────────────────────────
create or replace function public.uhm_ai_week_key() returns text
  language sql stable set search_path = public, pg_temp
  as $$ select 'weekly:' || to_char((now() at time zone 'Asia/Tehran')::date, 'IYYY-IW') $$;

create or replace function public.uhm_ai_weekly_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select extract(isodow from now() at time zone 'Asia/Tehran') = 5
     and (now() at time zone 'Asia/Tehran')::time >= time '21:30'
     and not exists (select 1 from uhm_ai_once where key = uhm_ai_week_key())
     and coalesce((select enabled from uhm_ai_settings where id), false) $$;

create or replace function public.uhm_ai_weekly_stats() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with w as (select now() - interval '7 days' as since)
  select jsonb_build_object(
    'msgs', (select count(*) from uhm_group_activity_messages, w where received_at > w.since),
    'people', (select count(distinct user_id) from uhm_group_activity_messages, w where received_at > w.since),
    'chat', (select count(*) from uhm_ai_chat_log, w where role = 'user' and created_at > w.since),
    'auto', (select jsonb_build_object('answers', count(*) filter (where outcome in ('answer', 'direct')),
                                       'quick', count(*) filter (where outcome = 'quick'),
                                       'up', coalesce(sum(up), 0), 'down', coalesce(sum(down), 0),
                                       'unsure', count(*) filter (where outcome like 'unsure%'),
                                       'clarify', count(*) filter (where outcome = 'clarify'))
             from uhm_ai_auto_queue, w where created_at > w.since),
    'cards_new', (select count(*) from uhm_ai_kb_cards, w where status = 'approved' and created_at > w.since),
    'cards_flagged', (select count(*) from uhm_ai_kb_cards, w
                      where status = 'pending' and updated_at > w.since and down >= 3),
    'top_cards', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'problem', problem, 'hits', hits) order by hits desc)
                           from (select id, problem, hits from uhm_ai_kb_cards where status = 'approved' and hits > 0
                                 order by hits desc limit 3) c), '[]'::jsonb),
    'unanswered_new', (select count(*) from uhm_ai_kb_unanswered, w where first_at > w.since),
    'unanswered_open', (select count(*) from uhm_ai_kb_unanswered),
    'top_unanswered', coalesce((select jsonb_agg(jsonb_build_object('question', question, 'asks', asks) order by asks desc)
                                from (select question, asks from uhm_ai_kb_unanswered, w where last_at > w.since
                                      order by asks desc, last_at desc limit 5) u), '[]'::jsonb),
    'photos', (select count(*) from uhm_ai_photos, w where created_at > w.since),
    'insight', (select count(*) from uhm_ai_member_insight where scanned_until is not null and not opt_out),
    'latency', (select jsonb_build_object('n', count(*), 'first', round(avg(first_ms)),
                                          'p90', round(percentile_cont(0.9) within group (order by total_ms)::numeric))
                from uhm_ai_latency, w where kind = 'chat' and created_at > w.since)) $$;

-- ─── group helpers ───────────────────────────────────────────────────────────────────
-- A new member is welcomed once per group (not during a join wave: > 3 in 2 minutes).
create or replace function public.uhm_ai_welcome_claim(p_chat bigint, p_user bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if not coalesce((select enabled and welcome_on from uhm_ai_settings where id), false) then return false; end if;
  if (select count(*) from uhm_ai_welcomed where chat_id = p_chat and at > now() - interval '2 minutes') >= 3 then
    return false;
  end if;
  insert into uhm_ai_welcomed (chat_id, user_id) values (p_chat, p_user) on conflict do nothing;
  return found;
end $$;

-- The group's recent text messages, oldest first (the «خلاصه بگو» summary).
create or replace function public.uhm_ai_group_recent(p_chat bigint, p_minutes integer default 120,
  p_limit integer default 150) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', x.user_name, 't', x.t, 'at', x.received_at) order by x.received_at),
                  '[]'::jsonb)
  from (select a.user_name, left(regexp_replace(a.message_text, '\s+', ' ', 'g'), 300) t, a.received_at
        from uhm_group_activity_messages a
        where a.chat_id = p_chat and uhm_ai_insight_text_ok(a.message_type, a.message_text)
          and a.received_at > now() - make_interval(mins => least(greatest(coalesce(p_minutes, 120), 10), 24 * 60))
        order by a.received_at desc limit least(greatest(coalesce(p_limit, 150), 10), 300)) x $$;

-- /faq: the most used approved cards.
create or replace function public.uhm_ai_faq_list(p_limit integer default 10) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'problem', problem, 'hits', hits) order by hits desc, id),
                  '[]'::jsonb)
  from (select id, problem, hits from uhm_ai_kb_cards where status = 'approved'
        order by hits desc, id limit least(greatest(coalesce(p_limit, 10), 1), 12)) c $$;

create or replace function public.uhm_ai_faq_card(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select jsonb_build_object('id', id, 'problem', problem, 'solution', solution, 'photos', photos)
        from uhm_ai_kb_cards where id = p_id and status = 'approved' $$;

-- ─── the cron's work list ────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() or uhm_ai_photo_week_due()
      or uhm_ai_remind_due() or uhm_ai_sticker_due() or uhm_ai_photo_rescore_due()
      or uhm_ai_insight_due() or uhm_ai_unanswered_dirty_due() or uhm_ai_health_due() or uhm_ai_weekly_due() $$;

-- Telegram already refuses the old ones: drop them now.
select public.uhm_ai_cleanup_expire();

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
