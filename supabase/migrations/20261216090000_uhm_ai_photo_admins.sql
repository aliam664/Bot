-- Photo contest: the bot admins (TELEGRAM_ADMIN_IDS) are not limited to one photo a day.
--   * uhm_ai_photos.extra: a photo outside the daily limit (it never takes the member's day).
--   * uhm_ai_photo_take(…, p_unlimited): the function passes true for bot admins. Duplicates
--     still get the earlier score; the ranking still counts only each member's best photo.

alter table public.uhm_ai_photos add column extra boolean not null default false;

drop index public.uhm_ai_photos_daily;
create unique index uhm_ai_photos_daily on public.uhm_ai_photos (chat_id, user_id, day)
  where status in ('pending', 'scored') and not extra;

drop function public.uhm_ai_photo_take(bigint, bigint, text, bigint, text, text);

-- Reserves a photo of a member: {ok, id} or {ok:false, reason: off | dup | daily | group}.
create function public.uhm_ai_photo_take(p_chat bigint, p_user bigint, p_name text, p_message bigint,
  p_file text, p_uid text, p_unlimited boolean default false) returns jsonb
  language plpgsql security definer set search_path = public, pg_temp
  as $$
declare
  v_on boolean;
  v_day date := uhm_ai_today();
  v_extra boolean := coalesce(p_unlimited, false);
  d record;
  v_id bigint;
begin
  select enabled and photo_mode into v_on from uhm_ai_settings where id;
  if not coalesce(v_on, false) or p_chat >= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
  if coalesce(p_uid, '') <> '' then
    select id, user_id, name, message_id, total into d from uhm_ai_photos
    where chat_id = p_chat and file_uid = p_uid and status = 'scored' order by id limit 1;
    if found then
      return jsonb_build_object('ok', false, 'reason', 'dup', 'id', d.id, 'user_id', d.user_id, 'name', d.name,
                                'message_id', d.message_id, 'total', d.total);
    end if;
  end if;
  delete from uhm_ai_photos where chat_id = p_chat and user_id = p_user and status = 'pending'
                             and created_at < now() - interval '5 minutes';
  if not v_extra then
    select id, message_id, total, status into d from uhm_ai_photos
    where chat_id = p_chat and user_id = p_user and day = v_day and status in ('pending', 'scored') and not extra
    limit 1;
    if found then
      return jsonb_build_object('ok', false, 'reason', 'daily', 'message_id', d.message_id, 'total', d.total,
                                'pending', d.status = 'pending');
    end if;
    if (select count(*) from uhm_ai_photos where chat_id = p_chat and day = v_day and status in ('pending', 'scored'))
       >= 150 then
      return jsonb_build_object('ok', false, 'reason', 'group');
    end if;
  end if;
  insert into uhm_ai_photos (chat_id, user_id, name, message_id, file_id, file_uid, day, week_start, extra)
  values (p_chat, p_user, left(coalesce(p_name, ''), 80), p_message, left(coalesce(p_file, ''), 300),
          left(coalesce(p_uid, ''), 120), v_day, uhm_ai_week_of(v_day), v_extra)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then return jsonb_build_object('ok', false, 'reason', 'daily'); end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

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
