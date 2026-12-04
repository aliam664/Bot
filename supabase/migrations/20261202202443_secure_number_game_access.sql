revoke all on table public.uhm_fun_guesses from public, anon, authenticated;
revoke all on function public.uhm_fun_guess(bigint,bigint,bigint,bigint,text,text) from public, anon, authenticated;
grant execute on function public.uhm_fun_guess(bigint,bigint,bigint,bigint,text,text) to service_role;
do $m$ declare s text; old_part text := $old$  if p_kind='number' then
    if exists$old$; new_part text := $new$  if p_kind='number' then
    perform pg_advisory_xact_lock(hashtextextended(p_chat::text||':'||p_kind,0));
    if exists$new$; begin select pg_get_functiondef('public.uhm_fun_start(bigint,bigint,text)'::regprocedure) into s; if position(old_part in s)=0 then raise exception 'start function structure changed'; end if; execute replace(s,old_part,new_part); end $m$;
