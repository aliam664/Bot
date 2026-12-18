-- The weekly report lists only unanswered questions already written as one clean line
-- (cleaned = true): the old raw rows are being tidied by the AI and would read as junk.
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
                                from (select question, asks from uhm_ai_kb_unanswered, w where last_at > w.since and cleaned
                                      order by asks desc, last_at desc limit 5) u), '[]'::jsonb),
    'photos', (select count(*) from uhm_ai_photos, w where created_at > w.since),
    'insight', (select count(*) from uhm_ai_member_insight where scanned_until is not null and not opt_out),
    'latency', (select jsonb_build_object('n', count(*), 'first', round(avg(first_ms)),
                                          'p90', round(percentile_cont(0.9) within group (order by total_ms)::numeric))
                from uhm_ai_latency, w where kind = 'chat' and created_at > w.since)) $$;

revoke all on function public.uhm_ai_weekly_stats() from public, anon, authenticated;
grant execute on function public.uhm_ai_weekly_stats() to service_role;
