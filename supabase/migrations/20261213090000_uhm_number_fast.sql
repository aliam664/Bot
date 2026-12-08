-- One round trip for a number typed in a group (the reaction of the 4-digit code game used to wait for 6).
--
-- uhm-group-fun used to call, one after another: uhm_sync_member → uhm_duel_set_custom_stake →
-- uhm_duel_number_guess → the open number round → uhm_cleanup_enqueue → uhm_panel_gate →
-- uhm_clean_number_guess. Each call is a ~150 ms trip from the Edge Function to the database while the
-- work itself takes a few milliseconds, so a guess waited about a second before its reaction.
-- uhm_fun_number_input does the same steps, in the same order and with the same rules, in one call:
--
--   kind 'none'   — not a stake, duel guess or round guess (the member is still synced)
--   kind 'stake'  — custom stake of a duel being set up        → { custom }  (= uhm_duel_set_custom_stake)
--   kind 'duel'   — guess in a running 1v1 number duel          → { duel }    (= uhm_duel_number_guess)
--   kind 'banned' — the player is banned from the number game   → { gate }    (= uhm_panel_gate)
--   kind 'round'  — guess in the group round                    → { id, message_id, r } (r = uhm_clean_number_guess)
--
-- The best-effort steps (member sync, clean-up queue, panel rules) run in their own sub-transactions and
-- never stop the guess, exactly like the old calls whose errors the function ignored.

create or replace function public.uhm_fun_number_input(
  p_chat bigint,
  p_user bigint,
  p_username text,
  p_name text,
  p_guess text,
  p_msg bigint,
  p_sent_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  custom jsonb;
  dg jsonb;
  rid bigint;
  card bigint;
  g jsonb;
  r jsonb;
begin
  if p_chat >= 0 or p_user is null or p_user <= 0 or p_guess is null or p_guess !~ '^[0-9]{1,7}$' then
    return jsonb_build_object('kind', 'none');
  end if;

  begin
    perform public.uhm_sync_member(p_chat, p_user, p_username, p_name);
  exception when others then
    raise warning 'uhm_fun_number_input sync: %', sqlerrm;
  end;

  custom := public.uhm_duel_set_custom_stake(p_chat, p_user, p_guess::int);
  if custom is not null then
    perform public.uhm_fun_number_enqueue(p_chat, p_msg, p_sent_at);
    return jsonb_build_object('kind', 'stake', 'custom', custom);
  end if;

  if p_guess !~ '^[0-9]{4}$' then
    return jsonb_build_object('kind', 'none');
  end if;

  dg := public.uhm_duel_number_guess(p_chat, p_user, p_name, p_guess);
  if dg ? 'duel' and dg->'duel' <> 'null'::jsonb then
    perform public.uhm_fun_number_enqueue(p_chat, p_msg, p_sent_at);
    return jsonb_build_object('kind', 'duel', 'duel', dg);
  end if;

  select x.id, x.message_id into rid, card
  from public.uhm_fun_rounds x
  where x.chat_id = p_chat and x.kind = 'number' and x.state = 'open'
  order by x.id desc
  limit 1;
  if rid is null or card is null then
    return jsonb_build_object('kind', 'none');
  end if;

  perform public.uhm_fun_number_enqueue(p_chat, p_msg, p_sent_at);

  begin
    g := public.uhm_panel_gate(p_chat, p_user, 'number', null);
  exception when others then
    g := null; -- the panel fails open, as in _shared/gate.ts
  end;
  if coalesce((g->>'banned')::boolean, false) then
    return jsonb_build_object('kind', 'banned', 'gate', g);
  end if;

  r := public.uhm_clean_number_guess(rid, p_chat, p_user, p_name, p_guess, p_msg);
  return jsonb_build_object('kind', 'round', 'id', rid, 'message_id', card, 'r', r);
end
$function$;

-- The typed number goes after 5 minutes like other bot commands (best effort, as enqueueCleanup()).
create or replace function public.uhm_fun_number_enqueue(p_chat bigint, p_msg bigint, p_sent_at timestamptz)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if coalesce(p_msg, 0) <= 0 then return; end if;
  begin
    perform public.uhm_cleanup_enqueue(p_chat, p_msg, coalesce(p_sent_at, now()), 'command');
  exception when others then
    raise warning 'uhm_fun_number_input enqueue: %', sqlerrm;
  end;
end
$function$;

revoke all on function public.uhm_fun_number_input(bigint, bigint, text, text, text, bigint, timestamptz)
  from public, anon, authenticated;
revoke all on function public.uhm_fun_number_enqueue(bigint, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.uhm_fun_number_input(bigint, bigint, text, text, text, bigint, timestamptz)
  to service_role;
grant execute on function public.uhm_fun_number_enqueue(bigint, bigint, timestamptz) to service_role;
