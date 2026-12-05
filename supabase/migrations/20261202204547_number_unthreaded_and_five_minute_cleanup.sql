create table public.uhm_number_messages (round_id bigint not null references public.uhm_fun_rounds(id) on delete cascade, chat_id bigint not null, message_id bigint not null, sent_at timestamptz not null, primary key(chat_id,message_id));
alter table public.uhm_number_messages enable row level security;
revoke all on public.uhm_number_messages from public, anon, authenticated;
grant all on public.uhm_number_messages to service_role;
create or replace function public.uhm_number_end_cleanup() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if old.kind='number' and old.state='open' and new.state<>'open' then
   insert into public.uhm_group_cleanup(chat_id,message_id,kind,sent_at,due_at,next_at)
     select chat_id,message_id,'command',sent_at,now(),now() from public.uhm_number_messages where round_id=new.id
     on conflict(chat_id,message_id) do update set due_at=now(),next_at=now() where uhm_group_cleanup.state='pending';
   update public.uhm_group_cleanup set due_at=now()+interval '5 minutes',next_at=now()+interval '5 minutes' where chat_id=new.chat_id and message_id=new.message_id and state='pending';
 end if;
 return new;
end $$;
revoke all on function public.uhm_number_end_cleanup() from public,anon,authenticated;
create trigger uhm_number_end_cleanup_trigger after update of state on public.uhm_fun_rounds for each row execute function public.uhm_number_end_cleanup();
create or replace function public.uhm_number_message_guess(p_chat bigint,p_user bigint,p_name text,p_guess text,p_message bigint,p_sent_at timestamptz) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.uhm_fun_rounds%rowtype; result jsonb;
begin
 if p_chat>=0 or p_user<=0 or p_message<=0 or p_guess is null or p_guess !~ '^[0-9]{4}$' or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return jsonb_build_object('error','invalid'); end if;
 select * into r from public.uhm_fun_rounds where chat_id=p_chat and kind='number' and state='open' and message_id is not null for update;
 if not found then return jsonb_build_object('error','not_found'); end if;
 insert into public.uhm_number_messages(round_id,chat_id,message_id,sent_at) values(r.id,p_chat,p_message,p_sent_at) on conflict do nothing;
 if not found then return jsonb_build_object('error','duplicate'); end if;
 result:=public.uhm_fun_guess(r.id,p_chat,r.message_id,p_user,p_name,p_guess);
 return result || jsonb_build_object('message_id',r.message_id,'round_id',r.id);
end $$;
revoke all on function public.uhm_number_message_guess(bigint,bigint,text,text,bigint,timestamptz) from public,anon,authenticated;
grant execute on function public.uhm_number_message_guess(bigint,bigint,text,text,bigint,timestamptz) to service_role;
create or replace function public.uhm_cleanup_enqueue(p_chat bigint,p_message bigint,p_sent_at timestamptz,p_kind text) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$ begin if p_chat>=0 or p_message<=0 or p_kind not in ('bot','command') or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return false; end if; insert into public.uhm_group_cleanup(chat_id,message_id,kind,sent_at,due_at,next_at) values(p_chat,p_message,p_kind,p_sent_at,p_sent_at+interval '5 minutes',p_sent_at+interval '5 minutes') on conflict(chat_id,message_id) do nothing; return true; end $$;
update public.uhm_group_cleanup set due_at=least(due_at,sent_at+interval '5 minutes'),next_at=least(next_at,sent_at+interval '5 minutes') where state='pending' and attempts=0;
create or replace function public.uhm_cleanup_expire_numbers() returns table(chat_id bigint,message_id bigint) language plpgsql security definer set search_path=public,pg_temp as $$ begin return query update public.uhm_fun_rounds r set state='expired' where r.kind='number' and r.state='open' and r.expires_at<=now() returning r.chat_id,r.message_id; end $$;
revoke all on function public.uhm_cleanup_expire_numbers() from public,anon,authenticated;
grant execute on function public.uhm_cleanup_expire_numbers() to service_role;
create or replace function public.uhm_cleanup_take(p_limit integer default 30) returns setof public.uhm_group_cleanup language plpgsql security definer set search_path=public,pg_temp as $$ begin update public.uhm_group_cleanup set state='dead',last_error='message exceeded retry window',lease_id=null,lease_until=null,updated_at=now() where state='pending' and sent_at<=now()-interval '47 hours' and (lease_until is null or lease_until<now()); return query with selected as (select q.chat_id,q.message_id from public.uhm_group_cleanup q where q.state='pending' and q.next_at<=now() and q.due_at<=now() and (q.lease_until is null or q.lease_until<now()) and not exists(select 1 from public.uhm_fun_rounds r where r.chat_id=q.chat_id and r.message_id=q.message_id and r.state='open' and (r.kind='number' or r.expires_at>now())) order by q.next_at,q.chat_id,q.message_id for update of q skip locked limit least(greatest(p_limit,1),30)) update public.uhm_group_cleanup q set lease_id=gen_random_uuid(),lease_until=now()+interval '3 minutes',attempts=q.attempts+1,updated_at=now() from selected s where q.chat_id=s.chat_id and q.message_id=s.message_id returning q.*; end $$;
