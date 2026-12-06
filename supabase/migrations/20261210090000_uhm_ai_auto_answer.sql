-- Automatic answers of uhm-ai-assistant ("🙋 جواب خودکار") in the knowledge-base group.
--
-- Members rarely tag the bot: they tag / reply to the group admin (@Uhm_009) or just ask.
-- The bot now answers those questions by itself — but only when it is sure — and always
-- answers the frequent "give me the pack / light patch / Pure / traffic" requests.
--
--   * capture   uhm_ai_kb_capture (called for every group message by uhm_dash_record) also
--               stores who a message replies to (reply_user) and queues messages of kb_chat
--               that look like a question / problem / request (uhm_ai_auto_signal — a coarse,
--               cheap superset; the function's exact rules decide) in uhm_ai_auto_queue.
--   * decide    the cron job uhm-ai-auto-tick (every 10 s, only when uhm_ai_auto_due()):
--               ready answers ("quick" topics) are sent at once; questions wait
--               auto_delay_sec seconds so that the admin — or anyone — can answer first.
--   * answer    after the wait: nobody answered → nearest cards above a strict similarity →
--               the AI confirms one card really solves it → reply with 👍 / 👎.
--               Otherwise the bot stays completely silent.
--   * 👎        the bot admins get a private message (once per answer).
--
-- Limits: one automatic answer per member every auto_user_gap_min minutes, auto_hour_cap
-- an hour and auto_daily a day per group; AI calls at most 3 × auto_daily a day.
-- Queue rows keep the message text 3 days (for the 👎 notice) and are deleted after 14.

-- ─── settings ────────────────────────────────────────────────────────────────────────
alter table public.uhm_ai_settings
  add column auto_owner text not null default 'on' check (auto_owner in ('off', 'shadow', 'on')),
  add column auto_plain text not null default 'on' check (auto_plain in ('off', 'shadow', 'on')),
  add column auto_quick boolean not null default true,
  add column auto_delay_sec integer not null default 60 check (auto_delay_sec between 0 and 600),
  add column auto_strict text not null default 'strict' check (auto_strict in ('normal', 'strict', 'max')),
  add column auto_user_gap_min integer not null default 5 check (auto_user_gap_min between 0 and 120),
  add column auto_hour_cap integer not null default 15 check (auto_hour_cap between 0 and 200),
  add column auto_daily integer not null default 60 check (auto_daily between 0 and 1000);

-- Who a captured message replies to (the bot, the admin, another member).
alter table public.uhm_ai_kb_inbox add column reply_user bigint;

-- ─── tables ──────────────────────────────────────────────────────────────────────────
-- Ready answers for frequent requests. words / exclude are phrases (normalised by the
-- function: Persian letters, no half-spaces, lower case; a phrase also matches with a
-- suffix: «گرافیک» ⊂ «گرافیکم»).
create table public.uhm_ai_quick (
  id bigint generated always as identity primary key,
  slug text not null unique check (slug ~ '^[a-z0-9_]{2,32}$'),
  title text not null check (length(title) between 1 and 60),
  words text[] not null default '{}' check (cardinality(words) <= 40),
  exclude text[] not null default '{}' check (cardinality(exclude) <= 40),
  answer text not null check (length(answer) between 1 and 1500),
  card_id bigint references public.uhm_ai_kb_cards (id) on delete set null,
  enabled boolean not null default true,
  prio integer not null default 50 check (prio between 0 and 1000),
  cooldown_min integer not null default 10 check (cooldown_min between 0 and 1440),
  uses integer not null default 0,
  last_chat bigint,
  last_message bigint,
  last_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.uhm_ai_auto_queue (
  id bigint generated always as identity primary key,
  chat_id bigint not null check (chat_id < 0),
  message_id bigint not null check (message_id > 0),
  user_id bigint not null,
  reply_to bigint,
  reply_user bigint,
  thread_id bigint,
  body text not null default '' check (length(body) <= 1200),
  state text not null default 'new' check (state in ('new', 'wait', 'done', 'skip')),
  level text check (level in ('owner', 'plain', 'quick')),
  outcome text check (length(outcome) <= 40),
  topic bigint,
  extended boolean not null default false,
  due_at timestamptz not null default now(),
  lease_until timestamptz,
  answer_id bigint,
  answer text check (length(answer) <= 1600),
  cards bigint[],
  sim real,
  ai_calls smallint not null default 0,
  up integer not null default 0,
  down integer not null default 0,
  voters bigint[] not null default '{}',
  notified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (chat_id, message_id)
);
create index uhm_ai_auto_queue_due on public.uhm_ai_auto_queue (due_at) where state in ('new', 'wait');
create index uhm_ai_auto_queue_user on public.uhm_ai_auto_queue (chat_id, user_id, created_at);
create index uhm_ai_auto_queue_age on public.uhm_ai_auto_queue (created_at);

alter table public.uhm_ai_quick enable row level security;
alter table public.uhm_ai_auto_queue enable row level security;
revoke all on table public.uhm_ai_quick, public.uhm_ai_auto_queue from anon, authenticated;

alter table public.uhm_ai_sessions drop constraint if exists uhm_ai_sessions_state_check;
alter table public.uhm_ai_sessions add constraint uhm_ai_sessions_state_check check (state in (
  'await_key', 'kb_add_q', 'kb_add_a', 'kb_edit_q', 'kb_edit_a', 'kb_answer', 'kb_search', 'kb_import', 'kb_photo',
  'au_test', 'au_text', 'au_words', 'au_excl', 'au_new_t', 'au_new_w', 'au_new_a'));

-- ─── seed: the group's frequent requests (editable in /ai → 🙋 جواب خودکار) ───────────
insert into public.uhm_ai_quick (slug, title, words, exclude, answer, card_id, prio) values
('traffic', 'مود ترافیک',
 array['ترافیک', 'traffic'],
 array['پاک', 'حذف'],
 E'🚗 مود ترافیک:\nhttps://dl.gamenub.ir/Mod/Assetto-Corsa/Traffic/Assetto-Corsa-Traffic-Gamenub.ir.rar\nفایل همراه آموزش داخل گروه: https://t.me/c/5905317184/4134\n\nنصب:\n۱. ماشین‌های traffic رو بریزید داخل پوشه‌ی بازی ← content ← cars\n۲. فایل Shutoko داخلش رو کپی کنید داخل content ← tracks ← shuto-project-revival-beta\n\nترافیک روی همین مپ Shutoko کار می‌کنه. حواستون باشه دو بار نصبش نکنید.',
 (select id from public.uhm_ai_kb_cards where id = 18), 10),
('pack', 'پک گرافیکی',
 array['پک', 'گرافیک', 'مود گرافیکی', 'ماد گرافیکی', 'graphic', 'v8', 'ویژوال', 'visual', 'فیلتر', 'filter'],
 array['پک ماشین', 'پک ترافیک', 'پک پیست', 'پک مپ', 'car pack', 'دیدی', 'دیدم', 'نشون', 'تنظیمات', 'زدی'],
 E'🎨 پک گرافیکی Uhm (ورژن ۸، نسخه‌ی اصلاح‌شده):\nhttps://t.me/UhmChannel009/28\n\nپیش‌نیازها (اول این‌ها رو نصب کنید):\n• لایت‌پچ 0.3.0 preview595: https://t.me/UhmChannel009/27\n• Pure نسخه‌ی 3.21 (نسخه‌ی سبکش برای سیستم ضعیف هم هست): https://t.me/UhmChannel009/26\n\n🎬 ویدیوی آموزش نصب: https://t.me/UhmChannel009/24\n📢 آخرین آپدیت فیلتر و کانفیگ: https://t.me/UhmChannel009/35\n\nاگه بعد از نصب مشکلی بود، همین‌جا با اسکرین‌شات بپرسید 🙌',
 (select id from public.uhm_ai_kb_cards where id = 9), 20),
('lightpatch', 'لایت‌پچ (CSP)',
 array['لایت پچ', 'لایتپچ', 'light patch', 'lights patch', 'lightpatch', 'csp', 'کاستوم شیدر', 'custom shader'],
 array['تنظیمات', 'setting', 'ستینگ', 'ultra'],
 E'💡 لایت‌پچ (CSP) نسخه‌ی 0.3.0 preview595 — پک V8 همین نسخه رو لازم داره:\nhttps://t.me/UhmChannel009/27\n\nاگه الان نسخه‌ی 2.8 (0.2.8) دارید، همین نسخه رو جاش نصب کنید.\n🎬 آموزش نصب کل پک: https://t.me/UhmChannel009/24',
 (select id from public.uhm_ai_kb_cards where id = 12), 30),
('pure', 'Pure',
 array['pure', 'پیور', 'پیوور'],
 array['کانفیگ', 'کانفینگ', 'config', 'confing', 'تاثیر', 'تنظیمات', 'ستینگ', 'setting'],
 E'☀️ Pure نسخه‌ی 3.21 (پیش‌نیاز پک V8): ویدیوی آموزش نصب همراه لینک دانلود، و نسخه‌ی سبک برای سیستم‌های ضعیف:\nhttps://t.me/UhmChannel009/26\n\nاگه نسخه‌ی قدیمی‌تر Pure رو دارید، حتماً 3.21 رو نصب کنید.',
 (select id from public.uhm_ai_kb_cards where id = 11), 40);

-- ─── signal (coarse, cheap) ──────────────────────────────────────────────────────────
-- Does a message possibly ask / report a problem / request something? A superset of the
-- function's rules (auto_signal.ts) — tests/db/ai_auto_db_test.ts checks that.
create or replace function public.uhm_ai_auto_signal(p_text text) returns boolean
  language sql immutable security definer set search_path = public, pg_temp
  as $$
  select coalesce(
    regexp_replace(lower(translate(p_text, 'يكىةأإٱ', 'یکیهااا')), '[\u200c\u200d\u064B-\u065F\u0670\u0640]', '', 'g')
    ~ ('[?؟]|چطور|جوری|چگونه|چرا|کجا|کدو|کدا|چی|چکار|چند|چقدر|آیا|میشه|میتون|یعنی|نمی|ارور|error|خطا|کرش|crash|هنگ|فریز|'
       || 'freeze|لگ|lag|مشکل|باگ|bug|خراب|قطع|برعکس|سیاه|تاریک|پرید|بد|بفرست|بزار|بذار|لینک|link|دانلود|download|میخوا|لازم|دارید|دارین|'
       || 'داری|داره|آموزش|اموزش|نصب|بریز|بزن|کمک|help|how|why|what|where|which|زشت|افتضاح|درست|مید|بگیر|بیار|فعال'),
    false) $$;

-- ─── capture (uhm_ai_kb_capture of 20261206090000 + reply_user + the auto queue) ─────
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
  if v_new and v_auto and length(v_body) between 4 and 1200 and (p_message->'from'->>'id') is not null
     and uhm_ai_auto_signal(v_body) then
    begin
      insert into uhm_ai_auto_queue (chat_id, message_id, user_id, reply_to, reply_user, thread_id, body)
      values (c, m, (p_message->'from'->>'id')::bigint, (p_message->'reply_to_message'->>'message_id')::bigint,
              (p_message->'reply_to_message'->'from'->>'id')::bigint,
              case when coalesce((p_message->>'is_topic_message')::boolean, false)
                   then (p_message->>'message_thread_id')::bigint end,
              left(v_body, 1200))
      on conflict do nothing;
    exception when others then null;
    end;
  end if;
  return v_new;
end $$;

-- ─── queue ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_auto_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select exists (select 1 from uhm_ai_auto_queue
                 where state in ('new', 'wait') and due_at <= now()
                   and (lease_until is null or lease_until < now())) $$;

-- Claims up to p_limit due items (3 minutes lease) + the settings they are decided with.
-- Items older than 15 minutes are dropped: an answer that late would only be noise.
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
    'extended', u.extended, 'created_at', u.created_at) order by u.due_at, u.id), '[]'::jsonb)
  into v_items from u;
  return jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'kb_chat', kb_chat, 'owner', auto_owner,
                   'plain', auto_plain, 'quick', auto_quick, 'delay', auto_delay_sec, 'strict', auto_strict)
                 from uhm_ai_settings where id),
    'items', v_items);
end $$;

-- A question that waits (first: auto_delay_sec; once more when the admin is active).
create or replace function public.uhm_ai_auto_wait(p_id bigint, p_level text, p_delay integer,
  p_extended boolean default false) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_auto_queue set state = 'wait', level = coalesce(p_level, level),
    due_at = now() + make_interval(secs => greatest(coalesce(p_delay, 0), 0)),
    extended = extended or coalesce(p_extended, false), lease_until = null, updated_at = now()
  where id = p_id and state in ('new', 'wait') $$;

-- Final state of an item; also counts the outcome in uhm_ai_usage ('auto_<outcome>').
create or replace function public.uhm_ai_auto_finish(
  p_id bigint, p_state text, p_outcome text, p_level text default null, p_topic bigint default null,
  p_answer_id bigint default null, p_answer text default null, p_cards bigint[] default null,
  p_sim real default null, p_ai integer default 0
) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  update uhm_ai_auto_queue set
    state = case when p_state in ('done', 'skip') then p_state else 'skip' end,
    outcome = left(p_outcome, 40), level = coalesce(p_level, level), topic = coalesce(p_topic, topic),
    answer_id = coalesce(p_answer_id, answer_id), answer = coalesce(left(p_answer, 1600), answer),
    cards = coalesce(p_cards, cards), sim = coalesce(p_sim, sim),
    ai_calls = ai_calls + greatest(coalesce(p_ai, 0), 0), lease_until = null, updated_at = now()
  where id = p_id and state in ('new', 'wait');
  if found then
    insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), left('auto_' || p_outcome, 60), 1)
    on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  end if;
end $$;

-- What happened around a waiting question (helpers = bot admins + group admins).
create or replace function public.uhm_ai_auto_context(p_id bigint, p_helpers bigint[] default '{}') returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    -- someone else replied to the question, or an admin replied to any of the asker's messages
    'answered', exists (select 1 from uhm_ai_kb_inbox i
                        where i.chat_id = q.chat_id and i.reply_to = q.message_id
                          and i.user_id is distinct from q.user_id)
             or exists (select 1 from uhm_ai_kb_inbox i
                        where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                          and i.sent_at >= q.created_at - interval '5 seconds'
                          and (i.reply_user = q.user_id
                               or i.reply_to in (select o.message_id from uhm_ai_kb_inbox o
                                                 where o.chat_id = q.chat_id and o.user_id = q.user_id
                                                   and o.sent_at > q.created_at - interval '10 minutes'))),
    -- an admin was already talking with the asker (10 minutes before): their conversation
    'talking', exists (select 1 from uhm_ai_kb_inbox i
                       where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                         and i.reply_user = q.user_id
                         and i.sent_at between q.created_at - interval '10 minutes' and q.created_at),
    -- the asker wrote again: the newer item carries this text as context
    'newer', exists (select 1 from uhm_ai_auto_queue n
                     where n.chat_id = q.chat_id and n.user_id = q.user_id and n.id > q.id
                       and n.state in ('new', 'wait') and n.created_at <= q.created_at + interval '3 minutes'),
    -- the asker tagged the bot meanwhile (answered by the normal flow)
    'asked_bot', exists (select 1 from uhm_ai_last_ask a
                         where a.user_id = q.user_id and a.asked_at > q.created_at - interval '30 seconds'),
    -- an admin is writing in the group right now: give them a little more time
    'helper_active', exists (select 1 from uhm_ai_kb_inbox i
                             where i.chat_id = q.chat_id and i.user_id = any(coalesce(p_helpers, '{}'))
                               and i.sent_at > now() - interval '2 minutes'),
    'parent', (select jsonb_build_object('body', p.body, 'user_id', p.user_id) from uhm_ai_kb_inbox p
               where p.chat_id = q.chat_id and p.message_id = q.reply_to),
    -- the asker's messages of the last 3 minutes before the question («یه مشکلی دارم» + the details)
    'earlier', coalesce((select jsonb_agg(e.body order by e.sent_at)
                         from (select o.body, o.sent_at from uhm_ai_kb_inbox o
                               where o.chat_id = q.chat_id and o.user_id = q.user_id
                                 and o.message_id <> q.message_id and o.body <> ''
                                 and o.sent_at between q.created_at - interval '3 minutes' and q.created_at
                               order by o.sent_at desc limit 3) e), '[]'::jsonb))
  from uhm_ai_auto_queue q where q.id = p_id $$;

-- May the bot answer automatically now? (No side effects: answers are counted by finish.)
create or replace function public.uhm_ai_auto_quota(p_chat bigint, p_user bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  with s as (select * from uhm_ai_settings where id),
  a as (select * from uhm_ai_auto_queue where chat_id = p_chat and outcome in ('answer', 'direct', 'shadow')
                                          and updated_at > now() - interval '1 day')
  select case
    when (select count(*) from a where updated_at > (uhm_ai_today()::timestamp at time zone 'Asia/Tehran'))
         >= (select auto_daily from s) then jsonb_build_object('ok', false, 'reason', 'daily')
    when (select count(*) from a where updated_at > now() - interval '1 hour') >= (select auto_hour_cap from s)
      then jsonb_build_object('ok', false, 'reason', 'hour')
    when exists (select 1 from a where user_id = p_user
                 and updated_at > now() - make_interval(mins => (select auto_user_gap_min from s)))
      then jsonb_build_object('ok', false, 'reason', 'gap')
    when (select coalesce(sum(ai_calls), 0) from uhm_ai_auto_queue
          where created_at > (uhm_ai_today()::timestamp at time zone 'Asia/Tehran'))
         >= (select auto_daily * 3 from s) then jsonb_build_object('ok', false, 'reason', 'ai')
    else jsonb_build_object('ok', true) end $$;

-- 👍 / 👎 under an automatic answer: one vote per member. notify = the first 👎 (once).
create or replace function public.uhm_ai_auto_vote(p_id bigint, p_user bigint, p_vote integer) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  q uhm_ai_auto_queue;
  v_notify boolean := false;
begin
  select * into q from uhm_ai_auto_queue where id = p_id for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if p_user = any(q.voters) then
    return jsonb_build_object('ok', true, 'again', true, 'asker', p_user = q.user_id);
  end if;
  v_notify := p_vote < 0 and not q.notified;
  update uhm_ai_auto_queue set voters = array_append(voters, p_user),
    up = up + case when p_vote > 0 then 1 else 0 end, down = down + case when p_vote < 0 then 1 else 0 end,
    notified = notified or v_notify, updated_at = updated_at
  where id = p_id;
  insert into uhm_ai_usage (day, scope, n)
  values (uhm_ai_today(), case when p_vote > 0 then 'auto_up' else 'auto_down' end, 1)
  on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  return jsonb_build_object('ok', true, 'again', false, 'asker', p_user = q.user_id, 'notify', v_notify,
    'card', q.cards[1], 'chat_id', q.chat_id, 'message_id', q.message_id, 'body', q.body, 'answer', q.answer);
end $$;

-- ─── quick answers ───────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_quick_json(t public.uhm_ai_quick) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object('id', t.id, 'slug', t.slug, 'title', t.title, 'words', to_jsonb(t.words),
    'exclude', to_jsonb(t.exclude), 'answer', t.answer, 'card_id', t.card_id, 'enabled', t.enabled, 'prio', t.prio,
    'cooldown_min', t.cooldown_min, 'uses', t.uses, 'last_at', t.last_at) $$;

-- The topics + the group and switch they apply to (cached ~30 s by the function).
create or replace function public.uhm_ai_quick_list() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'chat', (select kb_chat from uhm_ai_settings where id),
    'on', (select enabled and auto_quick from uhm_ai_settings where id),
    'items', coalesce((select jsonb_agg(uhm_ai_quick_json(t) order by t.prio, t.id) from uhm_ai_quick t), '[]'::jsonb)) $$;

create or replace function public.uhm_ai_quick_get(p_id bigint) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$ select uhm_ai_quick_json(t) from uhm_ai_quick t where t.id = p_id $$;

-- Before sending a ready answer: fresh = not sent in this group within cooldown_min (the
-- claim marks it sent right away, so two requests a second apart do not both get it);
-- user_recent = this member already got this answer in the last 30 minutes.
create or replace function public.uhm_ai_quick_claim(p_id bigint, p_chat bigint, p_user bigint) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  t uhm_ai_quick;
  v_recent boolean;
begin
  select * into t from uhm_ai_quick where id = p_id for update;
  if not found then return null; end if;
  v_recent := exists (select 1 from uhm_ai_auto_queue q
                      where q.chat_id = p_chat and q.user_id = p_user and q.topic = p_id and q.state = 'done'
                        and q.updated_at > now() - interval '30 minutes');
  if v_recent then return jsonb_build_object('fresh', false, 'user_recent', true); end if;
  if t.last_chat = p_chat and t.last_at > now() - make_interval(mins => t.cooldown_min) then
    return jsonb_build_object('fresh', false, 'user_recent', false, 'last_message', t.last_message);
  end if;
  update uhm_ai_quick set last_chat = p_chat, last_message = null, last_at = now() where id = p_id;
  return jsonb_build_object('fresh', true, 'user_recent', false);
end $$;

create or replace function public.uhm_ai_quick_sent(p_id bigint, p_chat bigint, p_message bigint) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_quick set uses = uses + 1,
    last_chat = coalesce(p_chat, last_chat), last_message = coalesce(p_message, last_message),
    last_at = case when p_chat is null then last_at else now() end
  where id = p_id $$;

-- New topic (p_id null) or edit (null keeps the old value).
create or replace function public.uhm_ai_quick_save(
  p_id bigint default null, p_title text default null, p_words text[] default null, p_exclude text[] default null,
  p_answer text default null, p_enabled boolean default null, p_prio integer default null,
  p_cooldown integer default null, p_card bigint default null, p_slug text default null
) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  t uhm_ai_quick;
begin
  if p_id is null then
    insert into uhm_ai_quick (slug, title, words, exclude, answer, enabled, prio, cooldown_min, card_id)
    values (coalesce(p_slug, 'topic_' || (select coalesce(max(id), 0) + 1 from uhm_ai_quick)),
            left(btrim(p_title), 60), coalesce(p_words, '{}'), coalesce(p_exclude, '{}'), left(p_answer, 1500),
            coalesce(p_enabled, true), coalesce(p_prio, 50), coalesce(p_cooldown, 10), p_card)
    returning * into t;
  else
    update uhm_ai_quick set title = coalesce(left(btrim(p_title), 60), title), words = coalesce(p_words, words),
      exclude = coalesce(p_exclude, exclude), answer = coalesce(left(p_answer, 1500), answer),
      enabled = coalesce(p_enabled, enabled), prio = coalesce(p_prio, prio),
      cooldown_min = coalesce(p_cooldown, cooldown_min), card_id = coalesce(p_card, card_id), updated_at = now()
    where id = p_id returning * into t;
    if not found then return null; end if;
  end if;
  return uhm_ai_quick_json(t);
end $$;

create or replace function public.uhm_ai_quick_delete(p_id bigint) returns boolean
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  delete from uhm_ai_quick where id = p_id;
  return found;
end $$;

-- ─── panel ───────────────────────────────────────────────────────────────────────────
create or replace function public.uhm_ai_auto_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select jsonb_build_object('enabled', enabled, 'chat', kb_chat, 'kb', kb_enabled, 'owner', auto_owner,
                   'plain', auto_plain, 'quick', auto_quick, 'delay', auto_delay_sec, 'strict', auto_strict,
                   'gap', auto_user_gap_min, 'hour', auto_hour_cap, 'daily', auto_daily)
                 from uhm_ai_settings where id),
    'chat_title', (select chat_title from uhm_group_activity_messages g
                   where g.chat_id = (select kb_chat from uhm_ai_settings where id)
                   order by sent_at desc limit 1),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope like 'auto\_%'), '{}'::jsonb),
    'waiting', (select count(*) from uhm_ai_auto_queue where state in ('new', 'wait')),
    'topics', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'enabled', enabled, 'uses', uses)
                                         order by prio, id) from uhm_ai_quick), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('at', r.updated_at, 'level', r.level, 'outcome', r.outcome,
                                           'body', left(r.body, 90), 'sim', r.sim, 'up', r.up, 'down', r.down)
                                         order by r.updated_at desc)
                        from (select * from uhm_ai_auto_queue where state in ('done', 'skip')
                                and outcome not in ('chatter', 'helper', 'bot', 'to_other', 'mode_off', 'stale', 'chat')
                              order by updated_at desc limit 10) r), '[]'::jsonb)
  ) $$;

create or replace function public.uhm_ai_auto_settings_update(
  p_owner text default null, p_plain text default null, p_quick boolean default null, p_delay integer default null,
  p_strict text default null, p_gap integer default null, p_hour integer default null, p_daily integer default null
) returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    auto_owner = case when p_owner in ('off', 'shadow', 'on') then p_owner else auto_owner end,
    auto_plain = case when p_plain in ('off', 'shadow', 'on') then p_plain else auto_plain end,
    auto_quick = coalesce(p_quick, auto_quick),
    auto_delay_sec = coalesce(least(greatest(p_delay, 0), 600), auto_delay_sec),
    auto_strict = case when p_strict in ('normal', 'strict', 'max') then p_strict else auto_strict end,
    auto_user_gap_min = coalesce(least(greatest(p_gap, 0), 120), auto_user_gap_min),
    auto_hour_cap = coalesce(least(greatest(p_hour, 0), 200), auto_hour_cap),
    auto_daily = coalesce(least(greatest(p_daily, 0), 1000), auto_daily),
    updated_at = now()
  where id $$;

-- ─── trial on the group's recent history (job secret only, see auto_trial.ts) ────────
-- Messages of the last p_hours with who they replied to and how fast someone else replied.
create or replace function public.uhm_ai_auto_history(p_chat bigint, p_hours integer default 96,
  p_limit integer default 5000) returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'message_id', i.message_id, 'user_id', i.user_id, 'body', i.body, 'sent_at', i.sent_at, 'reply_to', i.reply_to,
    'reply_user', coalesce(i.reply_user, p.user_id), 'parent', p.body, 'signal', uhm_ai_auto_signal(i.body),
    'other_reply_sec', (select extract(epoch from min(r.sent_at) - i.sent_at)::int from uhm_ai_kb_inbox r
                        where r.chat_id = i.chat_id and r.reply_to = i.message_id
                          and r.user_id is distinct from i.user_id)
  ) order by i.sent_at), '[]'::jsonb)
  from (select * from uhm_ai_kb_inbox where chat_id = p_chat and body <> ''
          and sent_at > now() - make_interval(hours => least(greatest(coalesce(p_hours, 96), 1), 24 * 14))
        order by sent_at desc limit least(greatest(coalesce(p_limit, 5000), 1), 20000)) i
  left join uhm_ai_kb_inbox p on p.chat_id = i.chat_id and p.message_id = i.reply_to $$;

-- ─── housekeeping ────────────────────────────────────────────────────────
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
  delete from uhm_ai_auto_queue where created_at < now() - interval '14 days' $$;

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
