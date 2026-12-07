-- «✍️ پیش‌نویس از جواب ادمین»: KB card drafts from an admin's reply in the group.
--
-- When the automatic answers stayed silent on a question (no sure card, or the admin was
-- faster) and a group admin then answered it by replying, the admin's words are a ready
-- solution. uhm-ai-assistant (auto_learn.ts, on the minute tick) turns them into a PENDING
-- card — the solution kept word for word (no AI, links untouched) — and sends it to the bot
-- admins with ✅ / 🗑. Nothing reaches the group before an admin approves.
--
--   * window   questions 10–120 minutes old (the admin's follow-up lines have arrived; old
--              ones are not dug up); an item without an admin reply is looked at again every
--              15 minutes until the window closes.
--   * limits   learn_daily drafts a day; none while 5 drafts wait for review.
--   * marks    uhm_ai_auto_queue.learn_state: checked (no admin reply yet) / draft / skip.

alter table public.uhm_ai_settings
  add column learn_replies boolean not null default true,
  add column learn_daily integer not null default 10 check (learn_daily between 0 and 50);

alter table public.uhm_ai_kb_cards drop constraint if exists uhm_ai_kb_cards_source_check;
alter table public.uhm_ai_kb_cards add constraint uhm_ai_kb_cards_source_check
  check (source in ('auto', 'admin', 'import', 'reply'));

alter table public.uhm_ai_auto_queue
  add column learn_state text check (learn_state in ('checked', 'draft', 'skip')),
  add column learn_at timestamptz,
  add column learn_note text check (length(learn_note) <= 40),
  add column learn_card bigint;
create index uhm_ai_auto_queue_learn on public.uhm_ai_auto_queue (created_at)
  where state in ('done', 'skip') and (learn_state is null or learn_state = 'checked');

-- Outcomes after which the bot said nothing although the message was a real question.
create or replace function public.uhm_ai_learn_outcomes() returns text[]
  language sql immutable set search_path = public, pg_temp
  as $$ select array['answered', 'talking', 'unsure', 'unsure_ai', 'busy', 'limit_gap', 'limit_hour', 'limit_daily',
                     'limit_ai', 'shadow'] $$;

-- Room for new drafts now (daily cap and the review backlog).
create or replace function public.uhm_ai_learn_room() returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select case when not s.learn_replies or s.kb_chat is null then 0
              else greatest(0, least(
                s.learn_daily - coalesce((select n from uhm_ai_usage where day = uhm_ai_today() and scope = 'learn_draft'), 0),
                5 - (select count(*)::int from uhm_ai_kb_cards where source = 'reply' and status = 'pending')))
         end
  from uhm_ai_settings s where s.id $$;

-- Cheap test for the tick: an unanswered-by-the-bot question that somebody else replied to.
create or replace function public.uhm_ai_learn_due() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select uhm_ai_learn_room() > 0 and exists (
    select 1 from uhm_ai_auto_queue q
    where q.state in ('done', 'skip') and q.level in ('owner', 'plain') and q.outcome = any (uhm_ai_learn_outcomes())
      and q.created_at between now() - interval '120 minutes' and now() - interval '10 minutes'
      and (q.learn_state is null or (q.learn_state = 'checked' and q.learn_at < now() - interval '15 minutes'))
      and q.chat_id = (select kb_chat from uhm_ai_settings where id)
      and exists (select 1 from uhm_ai_kb_inbox r where r.chat_id = q.chat_id and r.reply_to = q.message_id
                    and r.user_id is distinct from q.user_id)) $$;

-- Claims up to p_limit such questions (marks them 'checked' now) with the conversation that
-- followed: every captured message of the next 30 minutes from the asker and from whoever
-- replied to the question (direct replies flagged), oldest first.
create or replace function public.uhm_ai_learn_take(p_limit integer default 5) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_room integer := uhm_ai_learn_room();
  v_items jsonb;
begin
  if v_room <= 0 then
    return jsonb_build_object('room', 0, 'items', '[]'::jsonb);
  end if;
  with picked as (
    select q.id from uhm_ai_auto_queue q
    where q.state in ('done', 'skip') and q.level in ('owner', 'plain') and q.outcome = any (uhm_ai_learn_outcomes())
      and q.created_at between now() - interval '120 minutes' and now() - interval '10 minutes'
      and (q.learn_state is null or (q.learn_state = 'checked' and q.learn_at < now() - interval '15 minutes'))
      and q.chat_id = (select kb_chat from uhm_ai_settings where id)
      and exists (select 1 from uhm_ai_kb_inbox r where r.chat_id = q.chat_id and r.reply_to = q.message_id
                    and r.user_id is distinct from q.user_id)
    order by q.created_at
    limit least(greatest(coalesce(p_limit, 5), 1), 20)
    for update skip locked
  ), marked as (
    update uhm_ai_auto_queue q set learn_state = 'checked', learn_at = now()
    from picked where q.id = picked.id
    returning q.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'chat_id', m.chat_id, 'message_id', m.message_id, 'user_id', m.user_id, 'body', m.body,
    'thread_id', m.thread_id, 'outcome', m.outcome, 'created_at', m.created_at,
    'thread', coalesce((
      select jsonb_agg(jsonb_build_object(
        'message_id', i.message_id, 'user_id', i.user_id, 'reply_to', i.reply_to, 'kind', i.kind, 'body', i.body,
        'file_id', i.file_id, 'file_uid', i.file_uid, 'sent_at', i.sent_at,
        'direct', coalesce(i.reply_to = m.message_id, false)) order by i.sent_at, i.message_id)
      from uhm_ai_kb_inbox i
      where i.chat_id = m.chat_id and i.message_id <> m.message_id
        and i.sent_at between m.created_at - interval '1 minute' and m.created_at + interval '30 minutes'
        and (i.user_id = m.user_id or i.user_id in (select r.user_id from uhm_ai_kb_inbox r
                                                   where r.chat_id = m.chat_id and r.reply_to = m.message_id))
    ), '[]'::jsonb)) order by m.created_at), '[]'::jsonb)
  into v_items from marked m;
  return jsonb_build_object('room', v_room, 'items', v_items);
end $$;

-- Final mark of a question; a draft also counts towards today's learn_daily.
create or replace function public.uhm_ai_learn_done(p_id bigint, p_state text, p_note text default null,
  p_card bigint default null) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
begin
  if p_state not in ('draft', 'skip') then
    raise exception 'bad learn state %', p_state;
  end if;
  update uhm_ai_auto_queue set learn_state = p_state, learn_at = now(), learn_note = left(p_note, 40),
                               learn_card = p_card
  where id = p_id;
  if p_state = 'draft' then
    insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'learn_draft', 1)
    on conflict (day, scope) do update set n = uhm_ai_usage.n + 1;
  end if;
end $$;

create or replace function public.uhm_ai_learn_settings_update(p_on boolean default null, p_daily integer default null)
  returns void
  language sql security definer set search_path = public, pg_temp
  as $$
  update uhm_ai_settings set
    learn_replies = coalesce(p_on, learn_replies),
    learn_daily = case when p_daily is null then learn_daily else least(greatest(p_daily, 0), 50) end,
    updated_at = now()
  where id $$;

-- The minute tick (uhm-ai-assistant-tick) also wakes up for drafts.
create or replace function public.uhm_ai_has_work() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select (exists (select 1 from uhm_ai_waitlist) and (uhm_ai_capacity()->>'available')::int > 0)
      or uhm_ai_kb_is_due() or uhm_ai_kb_emb_due() or uhm_ai_learn_due() $$;

-- ─── panel: + learn settings and the drafts waiting for review ───────────────────────
create or replace function public.uhm_ai_auto_view() returns jsonb
  language sql stable security definer set search_path = public, pg_temp
  as $$
  select jsonb_build_object(
    'now', now(),
    'settings', (select jsonb_build_object('enabled', enabled, 'chat', kb_chat, 'kb', kb_enabled, 'owner', auto_owner,
                   'plain', auto_plain, 'quick', auto_quick, 'delay', auto_delay_sec, 'strict', auto_strict,
                   'gap', auto_user_gap_min, 'hour', auto_hour_cap, 'daily', auto_daily,
                   'learn', learn_replies, 'learn_daily', learn_daily)
                 from uhm_ai_settings where id),
    'chat_title', (select chat_title from uhm_group_activity_messages g
                   where g.chat_id = (select kb_chat from uhm_ai_settings where id)
                   order by sent_at desc limit 1),
    'today', coalesce((select jsonb_object_agg(scope, n) from uhm_ai_usage
                       where day = uhm_ai_today() and scope like 'auto\_%'), '{}'::jsonb),
    'waiting', (select count(*) from uhm_ai_auto_queue where state in ('new', 'wait')),
    'drafts', (select count(*) from uhm_ai_kb_cards where source = 'reply' and status = 'pending'),
    'topics', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'enabled', enabled, 'uses', uses)
                                         order by prio, id) from uhm_ai_quick), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('at', r.updated_at, 'level', r.level, 'outcome', r.outcome,
                                           'body', left(r.body, 90), 'sim', r.sim, 'up', r.up, 'down', r.down)
                                         order by r.updated_at desc)
                        from (select * from uhm_ai_auto_queue where state in ('done', 'skip')
                                and outcome not in ('chatter', 'helper', 'bot', 'to_other', 'mode_off', 'stale', 'chat')
                              order by updated_at desc limit 10) r), '[]'::jsonb)
  ) $$;

-- ─── grants: service_role only ───────────────────────────────────────────────────────
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname like 'uhm\_ai\_learn%' or p.proname in ('uhm_ai_has_work', 'uhm_ai_auto_view'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
