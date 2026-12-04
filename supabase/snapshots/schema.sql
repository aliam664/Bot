


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE OR REPLACE FUNCTION "public"."uhm_analytics_overview"("p_admin_ids" bigint[] DEFAULT '{}'::bigint[]) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select jsonb_build_object('activated_at',(select activated_at from public.uhm_analytics_meta where id),'users',count(*) filter(where not (user_id=any(p_admin_ids))),'new_24h',count(*) filter(where not (user_id=any(p_admin_ids)) and first_seen>=now()-interval '24 hours'),'active_24h',count(*) filter(where not (user_id=any(p_admin_ids)) and last_seen>=now()-interval '24 hours'),'active_7d',count(*) filter(where not (user_id=any(p_admin_ids)) and last_seen>=now()-interval '7 days'),'starts',coalesce(sum(start_count) filter(where not (user_id=any(p_admin_ids))),0),'unique_start_users',count(*) filter(where not (user_id=any(p_admin_ids)) and start_count>0),'messages',coalesce(sum(message_count) filter(where not (user_id=any(p_admin_ids))),0),'retained_messages',(select count(*) from public.uhm_analytics_messages m where not (m.user_id=any(p_admin_ids))),'bookings_total',(select count(*) from public.uhm_bookings),'bookings_pending',(select count(*) from public.uhm_bookings where status='pending' and expires_at>now()),'bookings_confirmed',(select count(*) from public.uhm_bookings where status='confirmed')) from public.uhm_analytics_users; $$;


ALTER FUNCTION "public"."uhm_analytics_overview"("p_admin_ids" bigint[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_analytics_record"("p_update_id" bigint, "p_message" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$ declare uid bigint; mid bigint; uname text; dname text; text_value text; is_start boolean; begin if p_message->'chat'->>'type' <> 'private' or coalesce((p_message->'from'->>'is_bot')::boolean,false) then return false; end if; uid := (p_message->'from'->>'id')::bigint; mid := (p_message->>'message_id')::bigint; if uid is null or mid is null or (p_message->'chat'->>'id')::bigint <> uid then return false; end if; insert into public.uhm_analytics_seen(update_id) values(p_update_id) on conflict do nothing; if not found then return false; end if; uname:=left(p_message->'from'->>'username',100); dname:=left(trim(concat_ws(' ',p_message->'from'->>'first_name',p_message->'from'->>'last_name')),200); text_value:=coalesce(p_message->>'text',''); is_start:=text_value ~* '^/start(@[A-Za-z0-9_]+)?([[:space:]]|$)'; insert into public.uhm_analytics_users(user_id,username,display_name,message_count,start_count,last_start) values(uid,uname,dname,1,case when is_start then 1 else 0 end,case when is_start then now() else null end) on conflict(user_id) do update set username=excluded.username,display_name=excluded.display_name,last_seen=now(),message_count=public.uhm_analytics_users.message_count+1,start_count=public.uhm_analytics_users.start_count+excluded.start_count,last_start=case when excluded.start_count=1 then now() else public.uhm_analytics_users.last_start end; insert into public.uhm_analytics_messages(update_id,user_id,message_id,content) values(p_update_id,uid,mid,p_message); return true; end $_$;


ALTER FUNCTION "public"."uhm_analytics_record"("p_update_id" bigint, "p_message" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_available_slots"() RETURNS TABLE("starts_at" timestamp with time zone, "ends_at" timestamp with time zone)
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
with cfg as (select * from public.uhm_config where id), days as (select generate_series((now() at time zone c.timezone)::date, (now() at time zone c.timezone)::date + c.horizon_days, interval '1 day')::date d from cfg c), windows as (select (d.d+w.start_time) at time zone c.timezone as s, (d.d+w.end_time) at time zone c.timezone as e, c.duration_minutes n from days d cross join cfg c join public.uhm_weekly w on w.weekday=extract(isodow from d.d) union all select x.starts_at,x.ends_at,c.duration_minutes from public.uhm_exceptions x cross join cfg c where x.kind='open' and x.ends_at>now() and x.starts_at<now()+(c.horizon_days+1)*interval '1 day'), slots as (select distinct g.s as starts_at,g.s+w.n*interval '1 minute' as ends_at from windows w cross join lateral generate_series(w.s,w.e-w.n*interval '1 minute',w.n*interval '1 minute') g(s)) select s.starts_at,s.ends_at from slots s cross join cfg c where s.starts_at>now()+greatest(c.lead_minutes,c.cutoff_minutes)*interval '1 minute' and not exists (select 1 from public.uhm_exceptions x where x.kind='block' and tstzrange(x.starts_at,x.ends_at,'[)') && tstzrange(s.starts_at,s.ends_at,'[)')) and not exists (select 1 from public.uhm_bookings b where (b.status='confirmed' or (b.status='pending' and b.expires_at>now())) and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(s.starts_at,s.ends_at,'[)')) order by s.starts_at limit 600; $$;


ALTER FUNCTION "public"."uhm_available_slots"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_chain_rounds set board_id=p_board where id=p_id and chat_id=p_chat and state='open' and board_id is null and p_board>0;return found;end $$;


ALTER FUNCTION "public"."uhm_chain_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_cancel_unattached"("p_id" bigint, "p_chat" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_chain_rounds set state='cancelled',finished_at=now() where id=p_id and chat_id=p_chat and board_id is null and state='open';return found;end $$;


ALTER FUNCTION "public"."uhm_chain_cancel_unattached"("p_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_cleanup_on_finish"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if new.state in ('done','cancelled') and old.state='open' then perform public.uhm_chain_queue_cleanup(new.id);end if;return new;end $$;


ALTER FUNCTION "public"."uhm_chain_cleanup_on_finish"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_expire"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare r record;n int:=0;begin for r in select id from public.uhm_chain_rounds where state='open' and ends_at<=now() order by ends_at for update skip locked loop perform public.uhm_chain_finish(r.id);n:=n+1;end loop;return n;end $$;


ALTER FUNCTION "public"."uhm_chain_expire"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_finish"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype; p record; players int; best int; ties int; used int; pts int; awarded jsonb:='[]'; begin
select * into g from public.uhm_chain_rounds where id=p_id for update;if not found then return jsonb_build_object('error','not_found');end if;if g.state<>'open' then return coalesce(g.result,jsonb_build_object('state',g.state));end if;
select count(*),coalesce(max(c),0) into players,best from (select count(*) c from public.uhm_chain_turns where round_id=p_id group by user_id) q;
select count(*) into ties from (select user_id from public.uhm_chain_turns where round_id=p_id group by user_id having count(*)=best) q;
if players>=2 and g.turn_count>=4 then
 for p in select user_id,(array_agg(user_name order by id desc))[1] user_name,count(*)::int turns from public.uhm_chain_turns where round_id=p_id group by user_id order by user_id loop
 perform pg_advisory_xact_lock(hashtextextended('chain:'||g.chat_id||':'||p.user_id||':'||(now() at time zone 'Asia/Tehran')::date::text,0));
 select coalesce(sum(points),0) into used from public.uhm_score_events where game_kind='chain' and chat_id=g.chat_id and user_id=p.user_id and (occurred_at at time zone 'Asia/Tehran')::date=(now() at time zone 'Asia/Tehran')::date;
 pts:=greatest(0,least(12-used,least(p.turns,3)+case when p.turns=best and ties=1 then 3 else 0 end));
 if pts>0 then insert into public.uhm_score_events(chat_id,user_id,user_name,game_kind,source_id,event_key,points) values(g.chat_id,p.user_id,p.user_name,'chain',g.id,'round',pts) on conflict do nothing;end if;
 awarded:=awarded||jsonb_build_array(jsonb_build_object('user_id',p.user_id,'name',p.user_name,'turns',p.turns,'points',pts,'winner',(p.turns=best and ties=1)));
 end loop;
end if;
if players<2 or g.turn_count<4 then select coalesce(jsonb_agg(jsonb_build_object('user_id',z.user_id,'name',z.user_name,'turns',z.turns,'points',0,'winner',false) order by z.user_id),'[]'::jsonb) into awarded from (select user_id,(array_agg(user_name order by id desc))[1] user_name,count(*)::int turns from public.uhm_chain_turns where round_id=p_id group by user_id) z; end if;g.result:=jsonb_build_object('id',g.id,'state','done','chat_id',g.chat_id,'board_id',g.board_id,'turn_count',g.turn_count,'players',players,'scores',awarded,'reason',case when players<2 or g.turn_count<4 then 'not_enough_players_or_turns' else 'complete' end);
update public.uhm_chain_rounds set state='done',finished_at=now(),result=g.result where id=p_id;
if g.board_id is not null then update public.uhm_group_cleanup set due_at=now()+interval '5 minutes',next_at=now()+interval '5 minutes' where chat_id=g.chat_id and message_id=g.board_id;end if;return g.result;end $$;


ALTER FUNCTION "public"."uhm_chain_finish"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_normalize"("p_text" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$ select regexp_replace(translate(normalize(btrim(p_text),NFC),'يىكۀـ','ییکه'), '[\u064b-\u065f\u0670\u06d6-\u06ed]', '', 'g') $$;


ALTER FUNCTION "public"."uhm_chain_normalize"("p_text" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_pending"() RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce(jsonb_agg(result order by finished_at),'[]'::jsonb) from (select result,finished_at from public.uhm_chain_rounds where state='done' and board_id is not null and published_at is null and finished_at>now()-interval '47 hours' order by finished_at limit 25) x $$;


ALTER FUNCTION "public"."uhm_chain_pending"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_play"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare rid bigint;res jsonb;begin
select id into rid from public.uhm_chain_rounds where chat_id=p_chat and board_id=p_board and state='open' for update;
if rid is null then return jsonb_build_object('error','not_found');end if;
if p_chat<0 and p_user>0 and p_msg>0 then perform public.uhm_chain_track_message(rid,p_chat,p_msg,'command',now());end if;
res:=public.uhm_chain_play_core(p_chat,p_board,p_user,p_name,p_msg,p_word);return res||jsonb_build_object('round_id',rid);end $$;


ALTER FUNCTION "public"."uhm_chain_play"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_play_active"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare board bigint; begin if p_chat is null or p_chat>=0 then return jsonb_build_object('error','not_found');end if;select board_id into board from public.uhm_chain_rounds where chat_id=p_chat and state='open' and board_id is not null for update; if board is null then return jsonb_build_object('error','not_found');end if;return public.uhm_chain_play(p_chat,board,p_user,p_name,p_msg,p_word);end $$;


ALTER FUNCTION "public"."uhm_chain_play_active"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_play_core"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$ declare g public.uhm_chain_rounds%rowtype; w text; recent jsonb; begin select * into g from public.uhm_chain_rounds where chat_id=p_chat and board_id=p_board and state='open' for update;if not found then return jsonb_build_object('error','not_found');end if;
if g.ends_at<=now() then return jsonb_build_object('error','expired','result',public.uhm_chain_finish(g.id));end if;
if exists(select 1 from public.uhm_chain_turns where chat_id=p_chat and message_id=p_msg) then return jsonb_build_object('error','duplicate');end if;
if p_user is null or p_user<=0 or p_msg is null or p_msg<=0 then return jsonb_build_object('error','invalid');end if;
if g.last_user=p_user then return jsonb_build_object('error','same_player');end if;
w:=public.uhm_chain_normalize(p_word);if w is null or char_length(w)>40 or char_length(replace(w,'‌',''))<2 or w !~ '^[ء-غف-يپچژکگی‌]+$' or not exists(select 1 from public.uhm_chain_dictionary where word=w) then return jsonb_build_object('error','not_in_dictionary');end if;
if g.last_word is not null and translate(left(w,1),'آأإءئؤ','اااایو')<>translate(right(g.last_word,1),'آأإءئؤ','اااایو') then return jsonb_build_object('error','wrong_letter','letter',right(g.last_word,1));end if;
if exists(select 1 from public.uhm_chain_turns where round_id=g.id and word=w) then return jsonb_build_object('error','repeated');end if;
insert into public.uhm_chain_turns(round_id,chat_id,user_id,user_name,message_id,word) values(g.id,p_chat,p_user,left(coalesce(nullif(trim(p_name),''),'بازیکن'),80),p_msg,w);
update public.uhm_chain_rounds set last_user=p_user,last_word=w,turn_count=turn_count+1 where id=g.id returning * into g;
if g.turn_count>=12 then return jsonb_build_object('state','done','result',public.uhm_chain_finish(g.id));end if;
select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') into recent from (select id,word,user_name from public.uhm_chain_turns where round_id=g.id order by id desc limit 5) t;
return jsonb_build_object('state','open','id',g.id,'word',w,'next_letter',right(w,1),'turn_count',g.turn_count,'ends_at',g.ends_at,'recent',recent);end $_$;


ALTER FUNCTION "public"."uhm_chain_play_core"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_published"("p_id" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype;begin select * into g from public.uhm_chain_rounds where id=p_id and state='done' for update;if not found then return false;end if;if g.published_at is null then update public.uhm_chain_rounds set published_at=now() where id=p_id;update public.uhm_group_cleanup set due_at=now()+interval '5 minutes',next_at=now()+interval '5 minutes',updated_at=now() where chat_id=g.chat_id and message_id=g.board_id and state='pending';end if;return true;end $$;


ALTER FUNCTION "public"."uhm_chain_published"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_queue_cleanup"("p_round" bigint) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare n integer;begin
insert into public.uhm_group_cleanup as q(chat_id,message_id,kind,sent_at,due_at,next_at) select m.chat_id,m.message_id,m.kind,m.sent_at,now(),now() from public.uhm_chain_cleanup_messages m join public.uhm_chain_rounds g on g.id=m.round_id and g.chat_id=m.chat_id where m.round_id=p_round and g.state in ('done','cancelled') and m.message_id is distinct from g.board_id and m.sent_at>now()-interval '47 hours' on conflict(chat_id,message_id) do update set due_at=least(q.due_at,now()),next_at=case when q.lease_until>now() then q.next_at else least(q.next_at,now()) end,updated_at=now() where q.state='pending';get diagnostics n=row_count;return n;end $$;


ALTER FUNCTION "public"."uhm_chain_queue_cleanup"("p_round" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_result_claim"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype;begin update public.uhm_chain_rounds set result_lease_id=gen_random_uuid(),result_lease_until=now()+interval '2 minutes' where id=p_id and state='done' and board_id is not null and published_at is null and (result_lease_until is null or result_lease_until<now()) returning * into g;if not found then return null;end if;return g.result||jsonb_build_object('lease_id',g.result_lease_id);end $$;


ALTER FUNCTION "public"."uhm_chain_result_claim"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype;begin
select * into g from public.uhm_chain_rounds where id=p_id and state='done' and published_at is null and result_lease_id=p_lease for update;
if not found or p_message is null or p_message<=0 or p_message=g.board_id or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return false;end if;
insert into public.uhm_group_cleanup as q(chat_id,message_id,kind,sent_at,due_at,next_at) values(g.chat_id,p_message,'bot',p_sent_at,p_sent_at+interval '5 minutes',p_sent_at+interval '5 minutes') on conflict(chat_id,message_id) do update set due_at=excluded.due_at,next_at=excluded.next_at,updated_at=now() where q.state='pending';
insert into public.uhm_group_cleanup as q(chat_id,message_id,kind,sent_at,due_at,next_at) values(g.chat_id,g.board_id,'bot',g.created_at,now(),now()) on conflict(chat_id,message_id) do update set due_at=least(q.due_at,now()),next_at=least(q.next_at,now()),updated_at=now() where q.state='pending';
update public.uhm_chain_rounds set published_at=now(),result_message_id=p_message,result_lease_id=null,result_lease_until=null where id=p_id;return true;end $$;


ALTER FUNCTION "public"."uhm_chain_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_result_release"("p_id" bigint, "p_lease" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_chain_rounds set result_lease_id=null,result_lease_until=null where id=p_id and published_at is null and result_lease_id=p_lease;return found;end $$;


ALTER FUNCTION "public"."uhm_chain_result_release"("p_id" bigint, "p_lease" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_start"("p_chat" bigint, "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype; begin if p_chat>=0 or p_user<=0 then return jsonb_build_object('error','invalid');end if;perform pg_advisory_xact_lock(hashtextextended('chain-start:'||p_chat,0));select * into g from public.uhm_chain_rounds where chat_id=p_chat and state='open' for update;if found then if g.ends_at<=now() then perform public.uhm_chain_finish(g.id);else return jsonb_build_object('error','already_open','id',g.id,'board_id',g.board_id);end if;end if;
if exists(select 1 from public.uhm_chain_rounds where chat_id=p_chat and created_at>now()-interval '20 seconds') then return jsonb_build_object('error','cooldown');end if;
insert into public.uhm_chain_rounds(chat_id,owner_id) values(p_chat,p_user) returning * into g;return to_jsonb(g);end $$;


ALTER FUNCTION "public"."uhm_chain_start"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_chain_track_message"("p_round" bigint, "p_chat" bigint, "p_message" bigint, "p_kind" "text", "p_sent_at" timestamp with time zone DEFAULT "now"()) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_chain_rounds%rowtype;begin
if p_chat>=0 or p_message<=0 or p_kind not in ('bot','command') or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return false;end if;
select * into g from public.uhm_chain_rounds where id=p_round and chat_id=p_chat for update;if not found or g.board_id=p_message then return false;end if;
insert into public.uhm_chain_cleanup_messages(round_id,chat_id,message_id,kind,sent_at) values(p_round,p_chat,p_message,p_kind,p_sent_at) on conflict(chat_id,message_id) do nothing;
if g.state in ('done','cancelled') then perform public.uhm_chain_queue_cleanup(p_round);end if;return true;end $$;


ALTER FUNCTION "public"."uhm_chain_track_message"("p_round" bigint, "p_chat" bigint, "p_message" bigint, "p_kind" "text", "p_sent_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_claim"("p_user_id" bigint, "p_name" "text", "p_username" "text", "p_start" timestamp with time zone, "p_answers" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare slot record; c public.uhm_config%rowtype; result public.uhm_bookings%rowtype; deadline timestamptz; begin perform pg_advisory_xact_lock(880054321); update public.uhm_bookings set status='expired' where status='pending' and expires_at<=now(); select * into c from public.uhm_config where id; select * into slot from public.uhm_available_slots() where starts_at=p_start; if not found then return jsonb_build_object('error','unavailable'); end if; deadline:=least(now()+c.pending_hours*interval '1 hour',p_start-c.cutoff_minutes*interval '1 minute'); if deadline<=now() then return jsonb_build_object('error','unavailable'); end if; insert into public.uhm_bookings(user_id,display_name,username,starts_at,ends_at,answers,expires_at) values(p_user_id,left(coalesce(p_name,''),200),left(p_username,100),slot.starts_at,slot.ends_at,p_answers,deadline) returning * into result; return to_jsonb(result); end $$;


ALTER FUNCTION "public"."uhm_claim"("p_user_id" bigint, "p_name" "text", "p_username" "text", "p_start" timestamp with time zone, "p_answers" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_claim_quiet_group_spark"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  tehran_hr int := EXTRACT(HOUR FROM (now() AT TIME ZONE 'Asia/Tehran'))::int;
  cand record;
  chosen_kind text;
  res jsonb;
BEGIN
  IF tehran_hr < 14 OR tehran_hr > 22 THEN
    RETURN NULL;
  END IF;

  IF NOT pg_try_advisory_xact_lock(90028599) THEN
    RETURN NULL;
  END IF;

  SELECT
    ga.chat_id,
    MAX(ga.message_id) AS last_msg_id,
    MAX(ga.sent_at) AS last_msg_at
  INTO cand
  FROM public.uhm_group_activity_messages ga
  LEFT JOIN public.uhm_group_sparks sp ON sp.chat_id = ga.chat_id
  WHERE ga.chat_id < 0
    AND ga.sent_at > now() - interval '7 days'
  GROUP BY ga.chat_id, sp.last_spark_at, sp.last_human_msg_id
  HAVING MAX(ga.sent_at) <= now() - interval '4 hours'
    AND (sp.last_human_msg_id IS NULL OR MAX(ga.message_id) > sp.last_human_msg_id)
    AND (sp.last_spark_at IS NULL OR sp.last_spark_at <= now() - interval '8 hours')
    AND (
      (SELECT COUNT(*) FROM public.uhm_fun_rounds f WHERE f.chat_id = ga.chat_id) +
      (SELECT COUNT(*) FROM public.uhm_dooz_games d WHERE d.chat_id = ga.chat_id)
    ) >= 5
    AND NOT EXISTS (SELECT 1 FROM public.uhm_fun_rounds f WHERE f.chat_id = ga.chat_id AND f.state = 'open')
    AND NOT EXISTS (SELECT 1 FROM public.uhm_dooz_games d WHERE d.chat_id = ga.chat_id AND d.status IN ('waiting', 'playing') AND d.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM public.uhm_race_matches r WHERE r.chat_id = ga.chat_id AND r.state IN ('lobby', 'playing'))
  ORDER BY MAX(ga.sent_at) DESC
  LIMIT 1;

  IF cand IS NULL OR cand.chat_id IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.uhm_group_sparks (chat_id, last_spark_at, last_human_msg_id)
  VALUES (cand.chat_id, now(), cand.last_msg_id)
  ON CONFLICT (chat_id) DO UPDATE
    SET last_spark_at = now(),
        last_human_msg_id = EXCLUDED.last_human_msg_id;

  chosen_kind := CASE WHEN random() < 0.5 THEN 'quiz' ELSE 'word' END;
  res := public.uhm_fun_start(cand.chat_id, 0, chosen_kind, true);
  IF res ? 'error' THEN
    RETURN NULL;
  END IF;

  RETURN res->'round';
END;
$$;


ALTER FUNCTION "public"."uhm_claim_quiet_group_spark"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_cleanup_enqueue"("p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if p_chat>=0 or p_message<=0 or p_kind not in ('bot','command') or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return false; end if; insert into public.uhm_group_cleanup(chat_id,message_id,kind,sent_at,due_at,next_at) values(p_chat,p_message,p_kind,p_sent_at,p_sent_at+interval '5 minutes',p_sent_at+interval '5 minutes') on conflict(chat_id,message_id) do nothing; return true; end $$;


ALTER FUNCTION "public"."uhm_cleanup_enqueue"("p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_cleanup_expire_numbers"() RETURNS TABLE("chat_id" bigint, "message_id" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin return query update public.uhm_fun_rounds r set state='expired' where r.kind='number' and r.state='open' and r.expires_at<=now() returning r.chat_id,r.message_id; end $$;


ALTER FUNCTION "public"."uhm_cleanup_expire_numbers"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_cleanup_extend"("p_chat" bigint, "p_message" bigint, "p_minutes" integer DEFAULT 15) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  target_ts timestamptz := now() + make_interval(mins => LEAST(GREATEST(COALESCE(p_minutes, 15), 1), 120));
BEGIN
  IF p_chat >= 0 OR p_message <= 0 THEN
    RETURN false;
  END IF;
  UPDATE public.uhm_group_cleanup
  SET due_at = GREATEST(due_at, target_ts),
      next_at = GREATEST(next_at, target_ts),
      updated_at = now()
  WHERE chat_id = p_chat
    AND message_id = p_message
    AND state = 'pending';
  RETURN found;
END;
$$;


ALTER FUNCTION "public"."uhm_cleanup_extend"("p_chat" bigint, "p_message" bigint, "p_minutes" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_cleanup_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text" DEFAULT NULL::"text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare q public.uhm_group_cleanup%rowtype; begin select * into q from public.uhm_group_cleanup where chat_id=p_chat and message_id=p_message and state='pending' and lease_id=p_lease for update; if not found then return false;end if; if p_deleted then update public.uhm_group_cleanup set state='done',lease_id=null,lease_until=null,last_error=null,updated_at=now() where chat_id=p_chat and message_id=p_message; if q.kind='bot' then update public.uhm_dooz_games set status='expired',updated_at=now() where chat_id=p_chat and message_id=p_message and status in ('waiting','playing'); update public.uhm_fun_rounds set state='expired' where chat_id=p_chat and message_id=p_message and state='open'; end if; else update public.uhm_group_cleanup set next_at=now()+least(60,power(2,least(q.attempts,6))::int)*interval '1 minute',last_error=left(coalesce(p_error,'delete failed'),120),lease_id=null,lease_until=null,updated_at=now() where chat_id=p_chat and message_id=p_message; end if; return true; end $$;


ALTER FUNCTION "public"."uhm_cleanup_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."uhm_group_cleanup" (
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "sent_at" timestamp with time zone NOT NULL,
    "due_at" timestamp with time zone NOT NULL,
    "state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "next_at" timestamp with time zone NOT NULL,
    "lease_id" "uuid",
    "lease_until" timestamp with time zone,
    "last_error" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_group_cleanup_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_group_cleanup_kind_check" CHECK (("kind" = ANY (ARRAY['bot'::"text", 'command'::"text"]))),
    CONSTRAINT "uhm_group_cleanup_message_id_check" CHECK (("message_id" > 0)),
    CONSTRAINT "uhm_group_cleanup_state_check" CHECK (("state" = ANY (ARRAY['pending'::"text", 'done'::"text", 'dead'::"text"])))
);


ALTER TABLE "public"."uhm_group_cleanup" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_cleanup_take"("p_limit" integer DEFAULT 30) RETURNS SETOF "public"."uhm_group_cleanup"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE public.uhm_group_cleanup
  SET state = 'dead',
      last_error = 'message exceeded retry window',
      lease_id = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE state = 'pending'
    AND sent_at <= now() - interval '47 hours'
    AND (lease_until IS NULL OR lease_until < now());

  RETURN QUERY
  WITH selected AS (
    SELECT q.chat_id, q.message_id
    FROM public.uhm_group_cleanup q
    WHERE q.state = 'pending'
      AND q.next_at <= now()
      AND q.due_at <= now()
      AND (q.lease_until IS NULL OR lease_until < now())
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_fun_rounds r
        WHERE r.chat_id = q.chat_id
          AND r.message_id = q.message_id
          AND r.state = 'open'
          AND (r.kind = 'number' OR r.expires_at > now())
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_dooz_games d
        WHERE d.chat_id = q.chat_id
          AND d.message_id = q.message_id
          AND d.status IN ('waiting', 'playing')
          AND d.expires_at > now()
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_duels dl
        WHERE dl.chat_id = q.chat_id
          AND dl.message_id = q.message_id
          AND dl.status IN ('setup', 'waiting', 'playing')
          AND dl.expires_at > now()
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_group_guides gg
        WHERE gg.chat_id = q.chat_id
          AND gg.pinned_message_id = q.message_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_chain_rounds cg
        WHERE cg.chat_id = q.chat_id
          AND cg.board_id = q.message_id
          AND (cg.state = 'open' OR (cg.state = 'done' AND cg.published_at IS NULL))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_chain_cleanup_messages cm
        JOIN public.uhm_chain_rounds cg ON cg.id = cm.round_id
        WHERE cm.chat_id = q.chat_id
          AND cm.message_id = q.message_id
          AND cg.state = 'open'
      )
    ORDER BY q.next_at, q.chat_id, q.message_id
    FOR UPDATE OF q SKIP LOCKED
    LIMIT LEAST(GREATEST(p_limit, 1), 30)
  )
  UPDATE public.uhm_group_cleanup q
  SET lease_id = gen_random_uuid(),
      lease_until = now() + interval '3 minutes',
      attempts = q.attempts + 1,
      updated_at = now()
  FROM selected s
  WHERE q.chat_id = s.chat_id
    AND q.message_id = s.message_id
  RETURNING q.*;
END;
$$;


ALTER FUNCTION "public"."uhm_cleanup_take"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_group"("p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select jsonb_build_object('title',coalesce((array_agg(chat_title order by sent_at desc,update_id desc))[1],'گروه'),'total',count(*),'messages_24h',count(*) filter(where sent_at>=now()-interval '24 hours'),'messages_7d',count(*) filter(where sent_at>=now()-interval '7 days'),'active_24h',count(distinct user_id) filter(where sent_at>=now()-interval '24 hours'),'active_7d',count(distinct user_id) filter(where sent_at>=now()-interval '7 days'),'participants',count(distinct user_id),'leaderboard',public.uhm_fun_standings(p_chat),'top_users',coalesce((select jsonb_agg(to_jsonb(a) order by a.messages desc,a.user_id) from (select user_id,(array_agg(user_name order by sent_at desc,update_id desc))[1] name,count(*) messages from public.uhm_group_activity_messages where chat_id=p_chat and user_id is not null group by user_id order by count(*) desc,user_id limit 5) a),'[]'::jsonb)) from public.uhm_group_activity_messages where chat_id=p_chat $$;


ALTER FUNCTION "public"."uhm_dash_group"("p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_groups"() RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce(jsonb_agg(to_jsonb(x) order by x.last_at desc),'[]'::jsonb) from (select chat_id,(array_agg(chat_title order by sent_at desc,update_id desc))[1] title,count(*) messages,count(distinct user_id) participants,max(sent_at) last_at from public.uhm_group_activity_messages group by chat_id order by max(sent_at) desc limit 100) x $$;


ALTER FUNCTION "public"."uhm_dash_groups"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_message"("p_chat" bigint, "p_update" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select to_jsonb(a) from (select update_id,user_id,user_name,username,message_type,message_text,sent_at from public.uhm_group_activity_messages where chat_id=p_chat and update_id=p_update) a $$;


ALTER FUNCTION "public"."uhm_dash_message"("p_chat" bigint, "p_update" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_messages"("p_chat" bigint, "p_user" bigint DEFAULT NULL::bigint, "p_offset" integer DEFAULT 0, "p_limit" integer DEFAULT 6) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce(jsonb_agg(to_jsonb(a) order by a.sent_at desc,a.update_id desc),'[]'::jsonb) from (select update_id,user_id,user_name,username,message_type,left(message_text,4096) message_text,sent_at from public.uhm_group_activity_messages where chat_id=p_chat and (p_user is null or user_id=p_user) order by sent_at desc,update_id desc offset greatest(0,least(coalesce(p_offset,0),50000)) limit greatest(1,least(coalesce(p_limit,6),6))) a $$;


ALTER FUNCTION "public"."uhm_dash_messages"("p_chat" bigint, "p_user" bigint, "p_offset" integer, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_record"("p_update_id" bigint, "p_message" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$ declare c bigint; m bigint; u bigint; nm text; typ text; ts timestamptz; content text; begin
if p_update_id is null or p_message->'chat'->>'type' not in ('group','supergroup') then return false;end if;
c:=(p_message->'chat'->>'id')::bigint;m:=(p_message->>'message_id')::bigint;u:=(p_message->'from'->>'id')::bigint;
if c is null or c>=0 or m is null or m<=0 then return false;end if;
ts:=case when (p_message->>'date')~'^[0-9]{1,12}$' then to_timestamp((p_message->>'date')::bigint) else now() end;
if ts>now()+interval '1 day' or ts<now()-interval '90 days' then ts:=now();end if;
nm:=left(trim(concat_ws(' ',p_message->'from'->>'first_name',p_message->'from'->>'last_name')),120);if nm='' then nm:=left(coalesce(p_message->'sender_chat'->>'title','عضو'),120);end if;
typ:=case when p_message ? 'text' then 'text' when p_message ? 'photo' then 'photo' when p_message ? 'video' then 'video' when p_message ? 'document' then 'document' when p_message ? 'voice' then 'voice' when p_message ? 'sticker' then 'sticker' when p_message ? 'audio' then 'audio' when p_message ? 'animation' then 'animation' when p_message ? 'video_note' then 'video_note' else 'other' end;
content:=left(coalesce(p_message->>'text',p_message->>'caption'),4096);
insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,user_id,user_name,username,message_type,message_text,sent_at) values(p_update_id,c,m,left(coalesce(p_message->'chat'->>'title','گروه'),120),u,nm,left(p_message->'from'->>'username',64),typ,content,ts) on conflict do nothing;return found;
end $_$;


ALTER FUNCTION "public"."uhm_dash_record"("p_update_id" bigint, "p_message" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dash_user"("p_chat" bigint, "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select jsonb_build_object('name',coalesce((array_agg(user_name order by sent_at desc,update_id desc))[1],'کاربر'),'username',(array_agg(username order by sent_at desc,update_id desc))[1],'messages',count(*),'messages_24h',count(*) filter(where sent_at>=now()-interval '24 hours'),'messages_7d',count(*) filter(where sent_at>=now()-interval '7 days'),'first_seen',min(sent_at),'last_seen',max(sent_at),'bot_user',exists(select 1 from public.uhm_analytics_users u where u.user_id=p_user),'bot_messages',(select message_count from public.uhm_analytics_users u where u.user_id=p_user),'bot_last_seen',(select last_seen from public.uhm_analytics_users u where u.user_id=p_user)) from public.uhm_group_activity_messages where chat_id=p_chat and user_id=p_user $$;


ALTER FUNCTION "public"."uhm_dash_user"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_decide"("p_id" bigint, "p_action" "text", "p_user_id" bigint DEFAULT NULL::bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare b public.uhm_bookings%rowtype; begin perform pg_advisory_xact_lock(880054321); select * into b from public.uhm_bookings where id=p_id for update; if not found then return jsonb_build_object('error','not_found'); end if; if b.status='pending' and b.expires_at<=now() then update public.uhm_bookings set status='expired' where id=p_id; return jsonb_build_object('error','expired'); end if; if p_action in ('confirmed','rejected') and b.status='pending' then update public.uhm_bookings set status=p_action where id=p_id returning * into b; elsif (p_action='admin_cancelled' or (p_action='cancelled' and p_user_id=b.user_id)) and b.status in ('pending','confirmed') and b.starts_at>now() then update public.uhm_bookings set status='cancelled' where id=p_id returning * into b; else return jsonb_build_object('error','invalid_state'); end if; return to_jsonb(b); end $$;


ALTER FUNCTION "public"."uhm_decide"("p_id" bigint, "p_action" "text", "p_user_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_decorated_name"("p_chat" bigint, "p_user" bigint, "p_name" "text") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  clean_n text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 70);
  w_start timestamptz := public.uhm_iran_week_start(now());
  leaders jsonb;
  rk int;
  st int := 0;
  prefix text := '';
  suffix text := '';
BEGIN
  IF p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN clean_n;
  END IF;
  leaders := public.uhm_window_standings(p_chat, w_start, NULL, 3);
  SELECT (x->>'rank')::int INTO rk
  FROM jsonb_array_elements(leaders) x
  WHERE (x->>'user_id')::bigint = p_user
  LIMIT 1;

  IF rk = 1 THEN prefix := '👑 ';
  ELSIF rk = 2 THEN prefix := '⚡ ';
  ELSIF rk = 3 THEN prefix := '✦ ';
  END IF;

  SELECT win_streak INTO st
  FROM public.uhm_player_progress
  WHERE chat_id = p_chat AND user_id = p_user;

  IF COALESCE(st, 0) >= 2 THEN
    suffix := ' 🔥' || st::text;
  END IF;

  RETURN prefix || clean_n || suffix;
END;
$$;


ALTER FUNCTION "public"."uhm_decorated_name"("p_chat" bigint, "p_user" bigint, "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_action"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_cell" integer DEFAULT NULL::integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
  mark text;
  nextboard text;
  is_win boolean;
  opp_pts int;
BEGIN
  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_message
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF g.status IN ('waiting', 'playing') AND g.expires_at <= now() THEN
    UPDATE public.uhm_dooz_games
    SET status = 'expired', updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;
    RETURN jsonb_build_object('error', 'expired', 'game', public.uhm_dooz_json(g));
  END IF;

  IF p_action = 'decline' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF g.target_user_id IS NULL OR p_user <> g.target_user_id THEN
      RETURN jsonb_build_object('error', 'not_target');
    END IF;
    UPDATE public.uhm_dooz_games
    SET target_user_id = NULL,
        target_until = NULL,
        summary_note = format('%s جا خالی داد! هرکی پایه‌ست بزنه رو قبول بازی.', COALESCE(g.target_name, 'حریف')),
        updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;
    RETURN jsonb_build_object('game', public.uhm_dooz_json(g), 'declined', true);

  ELSIF p_action = 'join' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user = g.x_user_id THEN
      RETURN jsonb_build_object('error', 'self_join');
    END IF;
    IF g.target_user_id IS NOT NULL AND g.target_until IS NOT NULL AND g.target_until > now() AND p_user <> g.target_user_id THEN
      RETURN jsonb_build_object(
        'error', 'reserved_target',
        'target_name', COALESCE(g.target_name, 'حریف دعوت‌شده'),
        'secs_left', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (g.target_until - now())))::int)
      );
    END IF;
    IF g.stake > 0 THEN
      opp_pts := public.uhm_user_total_points(p_chat, p_user);
      IF opp_pts < g.stake THEN
        RETURN jsonb_build_object('error', 'insufficient_opponent_points', 'stake', g.stake, 'have', opp_pts);
      END IF;
    END IF;

    UPDATE public.uhm_dooz_games
    SET o_user_id = p_user,
        o_name = LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80),
        status = 'playing',
        turn = 'X',
        summary_note = NULL,
        updated_at = now(),
        expires_at = now() + interval '30 minutes'
    WHERE id = g.id
    RETURNING * INTO g;

  ELSIF p_action = 'cancel' THEN
    IF g.status <> 'waiting' THEN
      RETURN jsonb_build_object('error', 'not_waiting', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user <> g.x_user_id THEN
      RETURN jsonb_build_object('error', 'not_owner');
    END IF;
    UPDATE public.uhm_dooz_games
    SET status = 'cancelled', updated_at = now()
    WHERE id = g.id
    RETURNING * INTO g;

  ELSIF p_action = 'play' THEN
    IF g.status <> 'playing' THEN
      RETURN jsonb_build_object('error', 'not_playing', 'game', public.uhm_dooz_json(g));
    END IF;
    IF p_user NOT IN (g.x_user_id, g.o_user_id) THEN
      RETURN jsonb_build_object('error', 'not_player');
    END IF;
    mark := CASE WHEN p_user = g.x_user_id THEN 'X' ELSE 'O' END;
    IF mark <> g.turn THEN
      RETURN jsonb_build_object('error', 'not_turn');
    END IF;
    IF p_cell IS NULL OR p_cell < 0 OR p_cell > 8 THEN
      RETURN jsonb_build_object('error', 'invalid_cell');
    END IF;
    IF substr(g.board, p_cell + 1, 1) <> '.' THEN
      RETURN jsonb_build_object('error', 'occupied');
    END IF;

    nextboard := overlay(g.board PLACING mark FROM p_cell + 1 FOR 1);
    SELECT EXISTS (
      SELECT 1
      FROM (VALUES (1,2,3),(4,5,6),(7,8,9),(1,4,7),(2,5,8),(3,6,9),(1,5,9),(3,5,7)) AS lines(a,b,c)
      WHERE substr(nextboard, a, 1) = mark
        AND substr(nextboard, b, 1) = mark
        AND substr(nextboard, c, 1) = mark
    ) INTO is_win;

    UPDATE public.uhm_dooz_games
    SET board = nextboard,
        turn = CASE mark WHEN 'X' THEN 'O' ELSE 'X' END,
        status = CASE
          WHEN is_win THEN 'won'
          WHEN position('.' IN nextboard) = 0 THEN 'draw'
          ELSE 'playing'
        END,
        winner_id = CASE WHEN is_win THEN p_user ELSE NULL END,
        updated_at = now(),
        expires_at = now() + interval '30 minutes'
    WHERE id = g.id
    RETURNING * INTO g;

  ELSE
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  SELECT * INTO g FROM public.uhm_dooz_games WHERE id = g.id;
  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;


ALTER FUNCTION "public"."uhm_dooz_action"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_cell" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_attach"("p_id" bigint, "p_chat" bigint, "p_message" bigint) RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ with changed as (update public.uhm_dooz_games set message_id=p_message where id=p_id and chat_id=p_chat and message_id is null and status='waiting' returning id) select exists(select 1 from changed) $$;


ALTER FUNCTION "public"."uhm_dooz_attach"("p_id" bigint, "p_chat" bigint, "p_message" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_create"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_target_user" bigint DEFAULT NULL::bigint, "p_target_name" "text" DEFAULT NULL::"text", "p_stake" integer DEFAULT 0) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
  clean_stake int := LEAST(GREATEST(COALESCE(p_stake, 0), 0), 10);
  my_pts int;
  tgt_id bigint := CASE WHEN p_target_user IS NOT NULL AND p_target_user > 0 AND p_target_user <> p_user THEN p_target_user ELSE NULL END;
  tgt_name text := CASE WHEN p_target_user IS NOT NULL AND p_target_user > 0 AND p_target_user <> p_user
                        THEN LEFT(COALESCE(NULLIF(trim(p_target_name), ''), 'حریف'), 80)
                        ELSE NULL END;
BEGIN
  IF p_chat >= 0 OR p_user <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(90028517);

  UPDATE public.uhm_dooz_games
  SET status = 'expired', updated_at = now()
  WHERE chat_id = p_chat
    AND x_user_id = p_user
    AND status IN ('waiting', 'playing')
    AND expires_at <= now();

  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE chat_id = p_chat
    AND x_user_id = p_user
    AND status IN ('waiting', 'playing')
    AND expires_at > now()
  ORDER BY id DESC
  LIMIT 1;

  IF found THEN
    RETURN jsonb_build_object('error', 'already_active', 'game', public.uhm_dooz_json(g));
  END IF;

  IF clean_stake > 0 THEN
    my_pts := public.uhm_user_total_points(p_chat, p_user);
    IF my_pts < clean_stake THEN
      RETURN jsonb_build_object('error', 'insufficient_points', 'have', my_pts, 'stake', clean_stake);
    END IF;
  END IF;

  INSERT INTO public.uhm_dooz_games (
    chat_id, x_user_id, x_name,
    is_golden, stake, target_user_id, target_name, target_until
  )
  VALUES (
    p_chat,
    p_user,
    LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80),
    (random() < 0.18),
    clean_stake,
    tgt_id,
    tgt_name,
    CASE WHEN tgt_id IS NOT NULL THEN now() + interval '90 seconds' ELSE NULL END
  )
  RETURNING * INTO g;

  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;


ALTER FUNCTION "public"."uhm_dooz_create"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_target_user" bigint, "p_target_name" "text", "p_stake" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_elo_apply"("p_game_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_dooz_games%rowtype; rx numeric; ro numeric; expected numeric; actual numeric; delta numeric; repeated int; begin perform pg_advisory_xact_lock(90028518); select * into g from public.uhm_dooz_games where id=p_game_id; if not found or g.status not in ('won','draw') or g.o_user_id is null or g.x_user_id=g.o_user_id then return; end if; if g.status='won' and (g.winner_id is null or g.winner_id not in (g.x_user_id,g.o_user_id)) then raise exception 'invalid game winner'; end if; if exists(select 1 from public.uhm_dooz_rating_matches where game_id=g.id) then return; end if; select count(*) into repeated from public.uhm_dooz_rating_matches m where m.chat_id=g.chat_id and m.finished_at>g.updated_at-interval '24 hours' and m.finished_at<=g.updated_at and ((m.x_user_id=g.x_user_id and m.o_user_id=g.o_user_id) or (m.x_user_id=g.o_user_id and m.o_user_id=g.x_user_id)); if g.finish_reason='resigned' and (position('X' in g.board)=0 or position('O' in g.board)=0) then insert into public.uhm_dooz_rating_matches(game_id,chat_id,x_user_id,o_user_id,finished_at,rated,reason,repeat_flag) values(g.id,g.chat_id,g.x_user_id,g.o_user_id,g.updated_at,false,'early_resignation',repeated>=5); return; end if; insert into public.uhm_dooz_ratings(chat_id,user_id) values(g.chat_id,g.x_user_id),(g.chat_id,g.o_user_id) on conflict do nothing; select rating into rx from public.uhm_dooz_ratings where chat_id=g.chat_id and user_id=g.x_user_id for update; select rating into ro from public.uhm_dooz_ratings where chat_id=g.chat_id and user_id=g.o_user_id for update; expected:=1/(1+power(10::numeric,(ro-rx)/400)); actual:=case when g.status='draw' then 0.5 when g.winner_id=g.x_user_id then 1 else 0 end; delta:=round(32*(actual-expected),4); update public.uhm_dooz_ratings set rating=rx+delta,rated_games=rated_games+1,updated_at=g.updated_at where chat_id=g.chat_id and user_id=g.x_user_id; update public.uhm_dooz_ratings set rating=ro-delta,rated_games=rated_games+1,updated_at=g.updated_at where chat_id=g.chat_id and user_id=g.o_user_id; insert into public.uhm_dooz_rating_matches(game_id,chat_id,x_user_id,o_user_id,finished_at,rated,repeat_flag,x_before,x_after,o_before,o_after,x_delta) values(g.id,g.chat_id,g.x_user_id,g.o_user_id,g.updated_at,true,repeated>=5,rx,rx+delta,ro,ro-delta,delta); end $$;


ALTER FUNCTION "public"."uhm_dooz_elo_apply"("p_game_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_elo_trigger"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if old.status='playing' and new.status in ('won','draw') then perform public.uhm_dooz_elo_apply(new.id); end if; return new; end $$;


ALTER FUNCTION "public"."uhm_dooz_elo_trigger"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_dooz_games" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint,
    "x_user_id" bigint NOT NULL,
    "x_name" "text" NOT NULL,
    "o_user_id" bigint,
    "o_name" "text",
    "board" "text" DEFAULT '.........'::"text" NOT NULL,
    "turn" "text" DEFAULT 'X'::"text" NOT NULL,
    "status" "text" DEFAULT 'waiting'::"text" NOT NULL,
    "winner_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '00:10:00'::interval) NOT NULL,
    "finish_reason" "text",
    "is_golden" boolean DEFAULT false NOT NULL,
    "stake" integer DEFAULT 0 NOT NULL,
    "target_user_id" bigint,
    "target_name" "text",
    "target_until" timestamp with time zone,
    "summary_note" "text",
    CONSTRAINT "uhm_dooz_games_board_check" CHECK (("board" ~ '^[XO.]{9}$'::"text")),
    CONSTRAINT "uhm_dooz_games_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_dooz_games_finish_reason_check" CHECK ((("finish_reason" IS NULL) OR ("finish_reason" = 'resigned'::"text"))),
    CONSTRAINT "uhm_dooz_games_stake_check" CHECK ((("stake" >= 0) AND ("stake" <= 10))),
    CONSTRAINT "uhm_dooz_games_status_check" CHECK (("status" = ANY (ARRAY['waiting'::"text", 'playing'::"text", 'won'::"text", 'draw'::"text", 'cancelled'::"text", 'expired'::"text"]))),
    CONSTRAINT "uhm_dooz_games_turn_check" CHECK (("turn" = ANY (ARRAY['X'::"text", 'O'::"text"])))
);


ALTER TABLE "public"."uhm_dooz_games" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_json"("g" "public"."uhm_dooz_games") RETURNS "jsonb"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT to_jsonb(g) || jsonb_build_object(
    'x_display', public.uhm_decorated_name(g.chat_id, g.x_user_id, g.x_name),
    'o_display', CASE WHEN g.o_user_id IS NOT NULL THEN public.uhm_decorated_name(g.chat_id, g.o_user_id, g.o_name) ELSE NULL END
  );
$$;


ALTER FUNCTION "public"."uhm_dooz_json"("g" "public"."uhm_dooz_games") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_rating_result"("p_game_id" bigint, "p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce((select to_jsonb(m)-'created_at' from public.uhm_dooz_rating_matches m where m.game_id=p_game_id and m.chat_id=p_chat),'{}'::jsonb) $$;


ALTER FUNCTION "public"."uhm_dooz_rating_result"("p_game_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  prev public.uhm_dooz_games%ROWTYPE;
  rival_id bigint := NULL;
  rival_name text := NULL;
BEGIN
  SELECT * INTO prev FROM public.uhm_dooz_games WHERE id = p_prev_id AND chat_id = p_chat;
  IF found AND prev.o_user_id IS NOT NULL THEN
    IF p_user = prev.x_user_id THEN
      rival_id := prev.o_user_id;
      rival_name := prev.o_name;
    ELSIF p_user = prev.o_user_id THEN
      rival_id := prev.x_user_id;
      rival_name := prev.x_name;
    END IF;
  END IF;
  RETURN public.uhm_dooz_create(p_chat, p_user, p_name, rival_id, rival_name, 0);
END;
$$;


ALTER FUNCTION "public"."uhm_dooz_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_resign"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_dooz_games%ROWTYPE;
BEGIN
  SELECT * INTO g
  FROM public.uhm_dooz_games
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_message
  FOR UPDATE;

  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF g.status = 'playing' AND g.expires_at <= now() THEN
    UPDATE public.uhm_dooz_games SET status = 'expired', updated_at = now() WHERE id = g.id RETURNING * INTO g;
    RETURN jsonb_build_object('error', 'expired', 'game', public.uhm_dooz_json(g));
  END IF;
  IF g.status <> 'playing' THEN RETURN jsonb_build_object('error', 'not_playing', 'game', public.uhm_dooz_json(g)); END IF;
  IF p_user NOT IN (g.x_user_id, g.o_user_id) THEN RETURN jsonb_build_object('error', 'not_player'); END IF;

  UPDATE public.uhm_dooz_games
  SET status = 'won',
      winner_id = CASE WHEN p_user = g.x_user_id THEN g.o_user_id ELSE g.x_user_id END,
      finish_reason = 'resigned',
      updated_at = now()
  WHERE id = g.id;

  SELECT * INTO g FROM public.uhm_dooz_games WHERE id = p_id;
  RETURN jsonb_build_object('game', public.uhm_dooz_json(g));
END;
$$;


ALTER FUNCTION "public"."uhm_dooz_resign"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_dooz_standings"("p_chat" bigint, "p_user" bigint DEFAULT NULL::bigint, "p_limit" integer DEFAULT 10) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ with appearances as (select x_user_id as user_id,x_name as name,status,winner_id,updated_at,id from public.uhm_dooz_games where chat_id=p_chat and status in ('won','draw') and o_user_id is not null union all select o_user_id,o_name,status,winner_id,updated_at,id from public.uhm_dooz_games where chat_id=p_chat and status in ('won','draw') and o_user_id is not null),totals as (select a.user_id,(array_agg(a.name order by a.updated_at desc,a.id desc))[1] as name,count(*) as played,count(*) filter(where a.status='won' and a.winner_id=a.user_id) as wins,count(*) filter(where a.status='draw') as draws,count(*) filter(where a.status='won' and a.winner_id<>a.user_id) as losses,3*count(*) filter(where a.status='won' and a.winner_id=a.user_id)+count(*) filter(where a.status='draw') as points,coalesce(r.rating,1000::numeric) as rating,coalesce(r.rated_games,0) as rated_games from appearances a left join public.uhm_dooz_ratings r on r.chat_id=p_chat and r.user_id=a.user_id group by a.user_id,r.rating,r.rated_games),ranked as (select *,row_number() over(order by (rated_games=0) asc,rating desc,rated_games desc,points desc,user_id asc) as rank from totals),chosen as (select * from ranked where p_user is null or user_id=p_user order by rank limit least(greatest(p_limit,1),50)) select jsonb_build_object('finished_games',(select count(*) from public.uhm_dooz_games where chat_id=p_chat and status in ('won','draw') and o_user_id is not null),'players',coalesce((select jsonb_agg(to_jsonb(chosen) order by rank) from chosen),'[]'::jsonb)); $$;


ALTER FUNCTION "public"."uhm_dooz_standings"("p_chat" bigint, "p_user" bigint, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE public.uhm_duels
  SET message_id = p_msg, updated_at = now()
  WHERE id = p_id AND chat_id = p_chat AND message_id IS NULL;
  RETURN found;
END;
$$;


ALTER FUNCTION "public"."uhm_duel_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_cancel_unattached"("p_id" bigint, "p_chat" bigint) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  UPDATE public.uhm_duels
  SET status = 'cancelled', updated_at = now(), expires_at = now()
  WHERE id = p_id AND chat_id = p_chat AND message_id IS NULL;
$$;


ALTER FUNCTION "public"."uhm_duel_cancel_unattached"("p_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_claim_roll"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  is_c boolean;
  st jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF d.status <> 'playing' OR d.room <> 'dice' THEN
    RETURN jsonb_build_object('error', 'not_playing', 'duel', public.uhm_duel_view(d));
  END IF;
  IF p_user <> d.challenger_id AND p_user <> d.opponent_id THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  is_c := (p_user = d.challenger_id);
  st := d.state_json;

  IF is_c THEN
    IF st->>'c_roll' IS NOT NULL OR COALESCE((st->>'c_rolling')::boolean, false) THEN
      RETURN jsonb_build_object('error', 'already_rolled');
    END IF;
    st := jsonb_set(st, '{c_rolling}', 'true'::jsonb);
  ELSE
    IF st->>'o_roll' IS NOT NULL OR COALESCE((st->>'o_rolling')::boolean, false) THEN
      RETURN jsonb_build_object('error', 'already_rolled');
    END IF;
    st := jsonb_set(st, '{o_rolling}', 'true'::jsonb);
  END IF;

  UPDATE public.uhm_duels
  SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
  WHERE id = d.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;


ALTER FUNCTION "public"."uhm_duel_claim_roll"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_configure"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_action" "text", "p_value" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  c_avail int;
  o_avail int;
  max_common int;
  req_stake int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'setup' THEN
    RETURN jsonb_build_object('error', 'not_setup', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_user <> d.challenger_id THEN
    RETURN jsonb_build_object('error', 'challenger_only');
  END IF;

  IF d.expires_at <= now() THEN
    UPDATE public.uhm_duels SET status = 'expired', updated_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'expired', 'duel', public.uhm_duel_view(d));
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, d.opponent_id, d.id) ELSE NULL END;
  max_common := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;

  IF p_action = 'cancel' THEN
    UPDATE public.uhm_duels
    SET status = 'cancelled', updated_at = now(), expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'room' THEN
    IF p_value NOT IN ('dice', 'rps', 'dooz', 'quiz', 'number') THEN
      RETURN jsonb_build_object('error', 'invalid_room');
    END IF;
    UPDATE public.uhm_duels
    SET room = p_value, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'allin' THEN
    IF max_common <= 0 THEN
      RETURN jsonb_build_object('error', 'zero_balance_allin');
    END IF;
    UPDATE public.uhm_duels
    SET stake = max_common, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'stake' THEN
    req_stake := COALESCE(NULLIF(p_value, '')::int, -1);
    IF req_stake < 0 OR req_stake > 10000000 THEN
      RETURN jsonb_build_object('error', 'invalid_stake');
    END IF;
    IF req_stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail);
    END IF;
    IF o_avail IS NOT NULL AND req_stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name);
    END IF;
    UPDATE public.uhm_duels
    SET stake = req_stake, updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  ELSIF p_action = 'send' THEN
    IF d.stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail);
    END IF;
    IF o_avail IS NOT NULL AND d.stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name);
    END IF;
    UPDATE public.uhm_duels
    SET status = 'waiting', updated_at = now(), expires_at = now() + interval '3 minutes'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  RETURN jsonb_build_object('error', 'unknown_action');
END;
$$;


ALTER FUNCTION "public"."uhm_duel_configure"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_action" "text", "p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_create"("p_chat" bigint, "p_challenger_id" bigint, "p_challenger_name" "text", "p_challenger_username" "text" DEFAULT NULL::"text", "p_opponent_id" bigint DEFAULT NULL::bigint, "p_opponent_name" "text" DEFAULT NULL::"text", "p_opponent_username" "text" DEFAULT NULL::"text", "p_room" "text" DEFAULT NULL::"text", "p_stake" integer DEFAULT NULL::integer, "p_all_in" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_opp_id bigint := p_opponent_id;
  v_opp_user text := NULLIF(lower(regexp_replace(trim(COALESCE(p_opponent_username, '')), '^@+', '')), '');
  v_chal_user text := NULLIF(lower(regexp_replace(trim(COALESCE(p_challenger_username, '')), '^@+', '')), '');
  v_opp_name text := LEFT(COALESCE(NULLIF(trim(p_opponent_name), ''), CASE WHEN v_opp_user IS NOT NULL THEN '@' || v_opp_user ELSE 'حریف' END), 80);
  v_chal_name text := LEFT(COALESCE(NULLIF(trim(p_challenger_name), ''), 'بازیکن'), 80);
  resolved jsonb;
  c_avail int;
  o_avail int;
  max_common int;
  v_room text := CASE WHEN p_room IN ('dice', 'rps', 'dooz', 'quiz', 'number') THEN p_room ELSE 'dice' END;
  v_stake int;
  v_status text;
  d public.uhm_duels%ROWTYPE;
BEGIN
  IF p_chat >= 0 OR p_challenger_id IS NULL OR p_challenger_id <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  PERFORM public.uhm_sync_member(p_chat, p_challenger_id, v_chal_user, v_chal_name);

  IF v_opp_id IS NULL AND v_opp_user IS NOT NULL THEN
    resolved := public.uhm_resolve_username(p_chat, v_opp_user);
    IF resolved IS NOT NULL THEN
      v_opp_id := (resolved->>'user_id')::bigint;
      v_opp_name := COALESCE(NULLIF(resolved->>'name', ''), '@' || v_opp_user);
    END IF;
  END IF;

  IF v_opp_id IS NULL AND v_opp_user IS NULL THEN
    RETURN jsonb_build_object('error', 'missing_target');
  END IF;

  IF (v_opp_id IS NOT NULL AND v_opp_id = p_challenger_id)
     OR (v_opp_user IS NOT NULL AND v_chal_user IS NOT NULL AND v_opp_user = v_chal_user) THEN
    RETURN jsonb_build_object('error', 'self_duel');
  END IF;

  UPDATE public.uhm_duels
  SET status = 'cancelled', updated_at = now(), expires_at = now()
  WHERE chat_id = p_chat
    AND challenger_id = p_challenger_id
    AND status = 'setup';

  IF EXISTS (
    SELECT 1 FROM public.uhm_duels
    WHERE chat_id = p_chat
      AND status = 'playing'
      AND expires_at > now()
      AND (challenger_id = p_challenger_id OR opponent_id = p_challenger_id)
  ) THEN
    RETURN jsonb_build_object('error', 'already_playing');
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, p_challenger_id, NULL);
  o_avail := CASE WHEN v_opp_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, v_opp_id, NULL) ELSE NULL END;
  max_common := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;

  IF p_all_in THEN
    IF max_common <= 0 THEN
      RETURN jsonb_build_object(
        'error', 'zero_balance_allin',
        'c_avail', c_avail,
        'o_avail', o_avail,
        'opp_name', v_opp_name
      );
    END IF;
    v_stake := max_common;
  ELSIF p_stake IS NOT NULL THEN
    IF p_stake < 0 OR p_stake > 10000000 THEN
      RETURN jsonb_build_object('error', 'invalid_stake');
    END IF;
    IF p_stake > c_avail THEN
      RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'requested', p_stake);
    END IF;
    IF o_avail IS NOT NULL AND p_stake > o_avail THEN
      RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', v_opp_name, 'requested', p_stake);
    END IF;
    v_stake := p_stake;
  ELSE
    v_stake := CASE
      WHEN max_common >= 10 THEN 10
      WHEN max_common >= 5 THEN 5
      ELSE max_common
    END;
  END IF;

  IF p_room IS NOT NULL AND (p_stake IS NOT NULL OR p_all_in) THEN
    v_status := 'waiting';
  ELSE
    v_status := 'setup';
  END IF;

  INSERT INTO public.uhm_duels (
    chat_id, room, status, stake,
    challenger_id, challenger_name, challenger_username,
    opponent_id, opponent_name, opponent_username,
    expires_at
  )
  VALUES (
    p_chat, v_room, v_status, v_stake,
    p_challenger_id, v_chal_name, v_chal_user,
    v_opp_id, v_opp_name, v_opp_user,
    now() + interval '3 minutes'
  )
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;


ALTER FUNCTION "public"."uhm_duel_create"("p_chat" bigint, "p_challenger_id" bigint, "p_challenger_name" "text", "p_challenger_username" "text", "p_opponent_id" bigint, "p_opponent_name" "text", "p_opponent_username" "text", "p_room" "text", "p_stake" integer, "p_all_in" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_due_timeouts"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_duels%ROWTYPE;
  updated_row public.uhm_duels%ROWTYPE;
  out_arr jsonb := '[]'::jsonb;
  st jsonb;
  forfeit_winner bigint;
  x_is_c boolean;
  cur_turn text;
BEGIN
  FOR r IN
    SELECT *
    FROM public.uhm_duels
    WHERE status IN ('setup', 'waiting', 'playing')
      AND expires_at <= now()
    ORDER BY expires_at ASC
    LIMIT 10
    FOR UPDATE SKIP LOCKED
  LOOP
    IF r.status IN ('setup', 'waiting') THEN
      UPDATE public.uhm_duels
      SET status = 'expired', updated_at = now()
      WHERE id = r.id
      RETURNING * INTO updated_row;
    ELSE
      st := r.state_json;
      forfeit_winner := NULL;

      IF r.room = 'dice' THEN
        IF st->>'c_roll' IS NOT NULL AND st->>'o_roll' IS NULL THEN
          forfeit_winner := r.challenger_id;
        ELSIF st->>'o_roll' IS NOT NULL AND st->>'c_roll' IS NULL THEN
          forfeit_winner := r.opponent_id;
        END IF;
      ELSIF r.room = 'rps' THEN
        IF st->>'c_pick' IS NOT NULL AND st->>'o_pick' IS NULL THEN
          forfeit_winner := r.challenger_id;
        ELSIF st->>'o_pick' IS NOT NULL AND st->>'c_pick' IS NULL THEN
          forfeit_winner := r.opponent_id;
        ELSIF COALESCE((st->>'c_score')::int, 0) <> COALESCE((st->>'o_score')::int, 0) THEN
          forfeit_winner := CASE WHEN (st->>'c_score')::int > (st->>'o_score')::int THEN r.challenger_id ELSE r.opponent_id END;
        END IF;
      ELSIF r.room = 'dooz' THEN
        x_is_c := COALESCE((st->>'x_is_challenger')::boolean, true);
        cur_turn := COALESCE(st->>'turn', 'X');
        IF (cur_turn = 'X' AND x_is_c) OR (cur_turn = 'O' AND NOT x_is_c) THEN
          forfeit_winner := r.opponent_id;
        ELSE
          forfeit_winner := r.challenger_id;
        END IF;
      ELSIF r.room = 'quiz' THEN
        IF COALESCE((st->>'c_score')::int, 0) <> COALESCE((st->>'o_score')::int, 0) THEN
          forfeit_winner := CASE WHEN (st->>'c_score')::int > (st->>'o_score')::int THEN r.challenger_id ELSE r.opponent_id END;
        END IF;
      END IF;

      IF forfeit_winner IS NOT NULL THEN
        updated_row := public.uhm_duel_settle_internal(
          r.id,
          'forfeit',
          forfeit_winner,
          st || jsonb_build_object('timeout_forfeit', true)
        );
      ELSE
        UPDATE public.uhm_duels
        SET status = 'expired', updated_at = now()
        WHERE id = r.id
        RETURNING * INTO updated_row;
      END IF;
    END IF;

    IF updated_row.message_id IS NOT NULL THEN
      out_arr := out_arr || jsonb_build_array(public.uhm_duel_view(updated_row));
    END IF;
  END LOOP;

  RETURN out_arr;
END;
$$;


ALTER FUNCTION "public"."uhm_duel_due_timeouts"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_init_state"("p_room" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  q jsonb;
BEGIN
  IF p_room = 'dice' THEN
    RETURN jsonb_build_object(
      'round', 1,
      'c_roll', NULL,
      'o_roll', NULL,
      'c_rolling', false,
      'o_rolling', false,
      'history', '[]'::jsonb
    );
  ELSIF p_room = 'rps' THEN
    RETURN jsonb_build_object(
      'round', 1,
      'c_score', 0,
      'o_score', 0,
      'c_pick', NULL,
      'o_pick', NULL,
      'history', '[]'::jsonb
    );
  ELSIF p_room = 'dooz' THEN
    RETURN jsonb_build_object(
      'board', '.........',
      'x_is_challenger', (random() < 0.5),
      'turn', 'X',
      'moves', 0
    );
  ELSIF p_room = 'quiz' THEN
    q := public.uhm_duel_pick_quiz('{}'::integer[]);
    RETURN jsonb_build_object(
      'q_num', 1,
      'c_score', 0,
      'o_score', 0,
      'used_ids', jsonb_build_array(q->'item_id'),
      'question', q->>'question',
      'options', q->'options',
      'correct_idx', (q->>'correct_idx')::int,
      'c_missed', false,
      'o_missed', false,
      'history', '[]'::jsonb
    );
  ELSE
    RETURN jsonb_build_object(
      'secret', lpad(floor(random() * 10000)::int::text, 4, '0'),
      'guesses', '[]'::jsonb
    );
  END IF;
END;
$$;


ALTER FUNCTION "public"."uhm_duel_init_state"("p_room" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_number_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$
DECLARE
  d public.uhm_duels%ROWTYPE;
  st jsonb;
  sec text;
  sq text;
  gs jsonb;
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 60);
BEGIN
  IF p_guess !~ '^[0-9]{4}$' THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND room = 'number'
    AND status = 'playing'
    AND expires_at > now()
    AND message_id IS NOT NULL
    AND (challenger_id = p_user OR opponent_id = p_user)
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT found THEN
    RETURN NULL;
  END IF;

  st := d.state_json;
  sec := st->>'secret';
  sq := public.uhm_mastermind_squares(sec, p_guess);
  gs := COALESCE(st->'guesses', '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object(
      'by', CASE WHEN p_user = d.challenger_id THEN 'c' ELSE 'o' END,
      'name', n_clean,
      'digits', p_guess,
      'squares', sq
    )
  );
  st := jsonb_set(st, '{guesses}', gs);

  IF p_guess = sec THEN
    d := public.uhm_duel_settle_internal(d.id, 'won', p_user, st);
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', true);
  ELSIF jsonb_array_length(gs) >= 16 THEN
    d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', true);
  END IF;

  UPDATE public.uhm_duels
  SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'finished', false);
END;
$_$;


ALTER FUNCTION "public"."uhm_duel_number_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_pick_quiz"("p_exclude" integer[] DEFAULT '{}'::integer[]) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  b record;
  orig_opts jsonb;
  ans_text text;
  shuf jsonb;
  corr_idx int;
BEGIN
  SELECT item_id, payload
  INTO b
  FROM public.uhm_fun_bank
  WHERE kind = 'quiz'
    AND NOT (item_id = ANY(COALESCE(p_exclude, '{}'::integer[])))
  ORDER BY random()
  LIMIT 1;

  IF NOT found THEN
    SELECT item_id, payload INTO b FROM public.uhm_fun_bank WHERE kind = 'quiz' ORDER BY random() LIMIT 1;
  END IF;

  orig_opts := b.payload->'options';
  ans_text := orig_opts->>((b.payload->>'correct_index')::int);

  SELECT jsonb_agg(val ORDER BY r)
  INTO shuf
  FROM (
    SELECT val, random() AS r
    FROM jsonb_array_elements_text(orig_opts) AS val
  ) t;

  SELECT ord - 1 INTO corr_idx
  FROM jsonb_array_elements_text(shuf) WITH ORDINALITY AS t(val, ord)
  WHERE val = ans_text
  LIMIT 1;

  RETURN jsonb_build_object(
    'item_id', b.item_id,
    'question', b.payload->>'question',
    'options', shuf,
    'correct_idx', COALESCE(corr_idx, 0)
  );
END;
$$;


ALTER FUNCTION "public"."uhm_duel_pick_quiz"("p_exclude" integer[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_play"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_value" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  is_c boolean;
  st jsonb;
  c_pick text;
  o_pick text;
  c_sc int;
  o_sc int;
  rnd int;
  w_side text;
  hist jsonb;
  brd text;
  cell int;
  x_is_c boolean;
  cur_sym text;
  my_sym text;
  lines int[][] := ARRAY[
    ARRAY[1,2,3], ARRAY[4,5,6], ARRAY[7,8,9],
    ARRAY[1,4,7], ARRAY[2,5,8], ARRAY[3,6,9],
    ARRAY[1,5,9], ARRAY[3,5,7]
  ];
  ln int[];
  won_dooz boolean := false;
  q_choice int;
  corr_idx int;
  q_num int;
  used_arr int[];
  next_q jsonb;
  ans_txt text;
  toast text := '';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_user <> d.challenger_id AND p_user <> d.opponent_id THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  is_c := (p_user = d.challenger_id);
  st := d.state_json;

  IF p_action = 'forfeit' THEN
    d := public.uhm_duel_settle_internal(
      d.id,
      'forfeit',
      CASE WHEN is_c THEN d.opponent_id ELSE d.challenger_id END,
      st || jsonb_build_object('forfeit_by', CASE WHEN is_c THEN 'c' ELSE 'o' END)
    );
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'تسلیم شدی و شرط به حریف رسید.');
  END IF;

  IF d.room = 'rps' AND p_action = 'rps' THEN
    IF p_value NOT IN ('r', 'p', 's') THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    IF is_c THEN
      IF st->>'c_pick' IS NOT NULL THEN
        RETURN jsonb_build_object('error', 'already_picked');
      END IF;
      st := jsonb_set(st, '{c_pick}', to_jsonb(p_value));
    ELSE
      IF st->>'o_pick' IS NOT NULL THEN
        RETURN jsonb_build_object('error', 'already_picked');
      END IF;
      st := jsonb_set(st, '{o_pick}', to_jsonb(p_value));
    END IF;

    c_pick := st->>'c_pick';
    o_pick := st->>'o_pick';

    IF c_pick IS NULL OR o_pick IS NULL THEN
      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'انتخابت قفل شد! منتظر حریفت بمون 👀');
    END IF;

    c_sc := COALESCE((st->>'c_score')::int, 0);
    o_sc := COALESCE((st->>'o_score')::int, 0);
    rnd := COALESCE((st->>'round')::int, 1);
    hist := COALESCE(st->'history', '[]'::jsonb);

    IF c_pick = o_pick THEN
      w_side := 't';
      toast := 'مساوی شد! دست بعد رو بزن';
    ELSIF (c_pick = 'r' AND o_pick = 's') OR (c_pick = 's' AND o_pick = 'p') OR (c_pick = 'p' AND o_pick = 'r') THEN
      w_side := 'c';
      c_sc := c_sc + 1;
      toast := CASE WHEN is_c THEN 'ایول! این دست مال تو شد 🔥' ELSE 'این دست رو حریفت زد!' END;
    ELSE
      w_side := 'o';
      o_sc := o_sc + 1;
      toast := CASE WHEN NOT is_c THEN 'ایول! این دست مال تو شد 🔥' ELSE 'این دست رو حریفت زد!' END;
    END IF;

    hist := hist || jsonb_build_array(jsonb_build_object('r', rnd, 'c', c_pick, 'o', o_pick, 'w', w_side));
    st := jsonb_build_object(
      'round', rnd + 1,
      'c_score', c_sc,
      'o_score', o_sc,
      'c_pick', NULL,
      'o_pick', NULL,
      'history', hist
    );

    IF c_sc >= 2 OR o_sc >= 2 THEN
      d := public.uhm_duel_settle_internal(
        d.id,
        'won',
        CASE WHEN c_sc >= 2 THEN d.challenger_id ELSE d.opponent_id END,
        st
      );
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
    END IF;

    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
  END IF;

  IF d.room = 'dooz' AND p_action = 'cell' THEN
    cell := COALESCE(NULLIF(p_value, '')::int, -1);
    IF cell < 0 OR cell > 8 THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    brd := COALESCE(st->>'board', '.........');
    x_is_c := COALESCE((st->>'x_is_challenger')::boolean, true);
    cur_sym := COALESCE(st->>'turn', 'X');
    my_sym := CASE WHEN (is_c AND x_is_c) OR ((NOT is_c) AND (NOT x_is_c)) THEN 'X' ELSE 'O' END;

    IF my_sym <> cur_sym THEN
      RETURN jsonb_build_object('error', 'not_your_turn');
    END IF;

    IF substr(brd, cell + 1, 1) <> '.' THEN
      RETURN jsonb_build_object('error', 'cell_taken');
    END IF;

    brd := overlay(brd PLACING my_sym FROM (cell + 1) FOR 1);
    st := st || jsonb_build_object(
      'board', brd,
      'turn', CASE WHEN cur_sym = 'X' THEN 'O' ELSE 'X' END,
      'moves', COALESCE((st->>'moves')::int, 0) + 1
    );

    FOREACH ln SLICE 1 IN ARRAY lines LOOP
      IF substr(brd, ln[1], 1) = my_sym
         AND substr(brd, ln[2], 1) = my_sym
         AND substr(brd, ln[3], 1) = my_sym THEN
        won_dooz := true;
        EXIT;
      END IF;
    END LOOP;

    IF won_dooz THEN
      d := public.uhm_duel_settle_internal(d.id, 'won', p_user, st);
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'دوز! بازی رو بردی 🏆');
    ELSIF position('.' IN brd) = 0 THEN
      d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'مساوی شد! شرط هر دو برگشت.');
    END IF;

    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', '');
  END IF;

  IF d.room = 'quiz' AND p_action = 'qpick' THEN
    q_choice := COALESCE(NULLIF(p_value, '')::int, -1);
    IF q_choice < 0 OR q_choice > 3 THEN
      RETURN jsonb_build_object('error', 'invalid_move');
    END IF;

    IF (is_c AND COALESCE((st->>'c_missed')::boolean, false))
       OR ((NOT is_c) AND COALESCE((st->>'o_missed')::boolean, false)) THEN
      RETURN jsonb_build_object('error', 'already_missed');
    END IF;

    corr_idx := COALESCE((st->>'correct_idx')::int, 0);
    c_sc := COALESCE((st->>'c_score')::int, 0);
    o_sc := COALESCE((st->>'o_score')::int, 0);
    q_num := COALESCE((st->>'q_num')::int, 1);
    hist := COALESCE(st->'history', '[]'::jsonb);
    ans_txt := st->'options'->>corr_idx;

    IF q_choice = corr_idx THEN
      IF is_c THEN c_sc := c_sc + 1; ELSE o_sc := o_sc + 1; END IF;
      hist := hist || jsonb_build_array(jsonb_build_object('q', q_num, 'ans', ans_txt, 'w', CASE WHEN is_c THEN 'c' ELSE 'o' END));

      IF c_sc >= 2 OR o_sc >= 2 OR (q_num >= 5 AND c_sc <> o_sc) THEN
        st := st || jsonb_build_object('c_score', c_sc, 'o_score', o_sc, 'history', hist);
        d := public.uhm_duel_settle_internal(
          d.id,
          'won',
          CASE WHEN c_sc > o_sc THEN d.challenger_id ELSE d.opponent_id END,
          st
        );
        RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'دقیق و سریع! بردی 🎯');
      END IF;

      SELECT COALESCE(array_agg(x::int), '{}'::int[])
      INTO used_arr
      FROM jsonb_array_elements_text(COALESCE(st->'used_ids', '[]'::jsonb)) x;

      next_q := public.uhm_duel_pick_quiz(used_arr);
      st := jsonb_build_object(
        'q_num', q_num + 1,
        'c_score', c_sc,
        'o_score', o_sc,
        'used_ids', COALESCE(st->'used_ids', '[]'::jsonb) || jsonb_build_array(next_q->'item_id'),
        'question', next_q->>'question',
        'options', next_q->'options',
        'correct_idx', (next_q->>'correct_idx')::int,
        'c_missed', false,
        'o_missed', false,
        'history', hist
      );

      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'درست زدی! امتیاز این سوال مال تو شد 🎯');
    ELSE
      IF is_c THEN
        st := jsonb_set(st, '{c_missed}', 'true'::jsonb);
      ELSE
        st := jsonb_set(st, '{o_missed}', 'true'::jsonb);
      END IF;

      IF COALESCE((st->>'c_missed')::boolean, false) AND COALESCE((st->>'o_missed')::boolean, false) THEN
        hist := hist || jsonb_build_array(jsonb_build_object('q', q_num, 'ans', ans_txt, 'w', 'none'));

        IF q_num >= 5 THEN
          st := st || jsonb_build_object('history', hist);
          IF c_sc <> o_sc THEN
            d := public.uhm_duel_settle_internal(
              d.id,
              'won',
              CASE WHEN c_sc > o_sc THEN d.challenger_id ELSE d.opponent_id END,
              st
            );
          ELSE
            d := public.uhm_duel_settle_internal(d.id, 'draw', NULL, st);
          END IF;
          RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', 'هیچ‌کدوم درست نزدین!');
        END IF;

        SELECT COALESCE(array_agg(x::int), '{}'::int[])
        INTO used_arr
        FROM jsonb_array_elements_text(COALESCE(st->'used_ids', '[]'::jsonb)) x;

        next_q := public.uhm_duel_pick_quiz(used_arr);
        st := jsonb_build_object(
          'q_num', q_num + 1,
          'c_score', c_sc,
          'o_score', o_sc,
          'used_ids', COALESCE(st->'used_ids', '[]'::jsonb) || jsonb_build_array(next_q->'item_id'),
          'question', next_q->>'question',
          'options', next_q->'options',
          'correct_idx', (next_q->>'correct_idx')::int,
          'c_missed', false,
          'o_missed', false,
          'history', hist
        );
        toast := 'هر دو اشتباه زدین! رفتیم سوال بعد';
      ELSE
        toast := 'اشتباه بود! الان نوبت حریفته که شانسش رو امتحان کنه 😬';
      END IF;

      UPDATE public.uhm_duels
      SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
      WHERE id = d.id
      RETURNING * INTO d;
      RETURN jsonb_build_object('duel', public.uhm_duel_view(d), 'toast', toast);
    END IF;
  END IF;

  RETURN jsonb_build_object('error', 'unknown_action');
END;
$$;


ALTER FUNCTION "public"."uhm_duel_play"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_record_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint, "p_value" integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  st jsonb;
  c_val int;
  o_val int;
  rnd int;
  hist jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat
  FOR UPDATE;

  IF NOT found OR d.status <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing');
  END IF;

  st := d.state_json;
  IF p_user = d.challenger_id THEN
    st := st || jsonb_build_object('c_roll', p_value, 'c_rolling', false);
  ELSIF p_user = d.opponent_id THEN
    st := st || jsonb_build_object('o_roll', p_value, 'o_rolling', false);
  ELSE
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  c_val := NULLIF(st->>'c_roll', '')::int;
  o_val := NULLIF(st->>'o_roll', '')::int;

  IF c_val IS NULL OR o_val IS NULL THEN
    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('phase', 'waiting_other', 'duel', public.uhm_duel_view(d));
  END IF;

  rnd := COALESCE((st->>'round')::int, 1);
  hist := COALESCE(st->'history', '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object('r', rnd, 'c', c_val, 'o', o_val)
  );

  IF c_val = o_val THEN
    st := jsonb_build_object(
      'round', rnd + 1,
      'c_roll', NULL,
      'o_roll', NULL,
      'c_rolling', false,
      'o_rolling', false,
      'history', hist
    );
    UPDATE public.uhm_duels
    SET state_json = st, updated_at = now(), expires_at = now() + interval '150 seconds'
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('phase', 'tie_reroll', 'duel', public.uhm_duel_view(d));
  END IF;

  st := st || jsonb_build_object('history', hist);
  d := public.uhm_duel_settle_internal(
    d.id,
    'won',
    CASE WHEN c_val > o_val THEN d.challenger_id ELSE d.opponent_id END,
    st
  );
  RETURN jsonb_build_object('phase', 'finished', 'duel', public.uhm_duel_view(d));
END;
$$;


ALTER FUNCTION "public"."uhm_duel_record_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint, "p_value" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_release_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  SELECT * INTO d FROM public.uhm_duels WHERE id = p_id AND chat_id = p_chat FOR UPDATE;
  IF NOT found OR d.status <> 'playing' THEN RETURN; END IF;
  IF p_user = d.challenger_id THEN
    UPDATE public.uhm_duels SET state_json = jsonb_set(state_json, '{c_rolling}', 'false'::jsonb) WHERE id = d.id;
  ELSIF p_user = d.opponent_id THEN
    UPDATE public.uhm_duels SET state_json = jsonb_set(state_json, '{o_rolling}', 'false'::jsonb) WHERE id = d.id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."uhm_duel_release_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text", "p_username" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  prev public.uhm_duels%ROWTYPE;
  other_id bigint;
  other_name text;
  other_user text;
  c_avail int;
  o_avail int;
  new_stake int;
BEGIN
  SELECT * INTO prev FROM public.uhm_duels WHERE id = p_prev_id AND chat_id = p_chat;
  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF p_user <> prev.challenger_id AND (prev.opponent_id IS NULL OR p_user <> prev.opponent_id) THEN
    RETURN jsonb_build_object('error', 'not_participant');
  END IF;

  IF p_user = prev.challenger_id THEN
    other_id := prev.opponent_id;
    other_name := prev.opponent_name;
    other_user := prev.opponent_username;
  ELSE
    other_id := prev.challenger_id;
    other_name := prev.challenger_name;
    other_user := prev.challenger_username;
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, p_user, NULL);
  o_avail := CASE WHEN other_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, other_id, NULL) ELSE c_avail END;
  new_stake := LEAST(prev.stake, c_avail, o_avail);

  RETURN public.uhm_duel_create(
    p_chat,
    p_user,
    p_name,
    p_username,
    other_id,
    other_name,
    other_user,
    prev.room,
    new_stake,
    false
  );
END;
$$;


ALTER FUNCTION "public"."uhm_duel_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text", "p_username" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_respond"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_username" "text" DEFAULT NULL::"text", "p_action" "text" DEFAULT 'accept'::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  is_target boolean := false;
  c_avail int;
  o_avail int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));
  PERFORM public.uhm_sync_member(p_chat, p_user, u_clean, n_clean);

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF d.status <> 'waiting' THEN
    RETURN jsonb_build_object('error', 'not_waiting', 'duel', public.uhm_duel_view(d));
  END IF;

  IF d.expires_at <= now() THEN
    UPDATE public.uhm_duels SET status = 'expired', updated_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'expired', 'duel', public.uhm_duel_view(d));
  END IF;

  IF p_action = 'cancel' THEN
    IF p_user <> d.challenger_id THEN
      RETURN jsonb_build_object('error', 'challenger_only');
    END IF;
    UPDATE public.uhm_duels
    SET status = 'cancelled', updated_at = now(), expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  IF d.opponent_id IS NOT NULL AND p_user = d.opponent_id THEN
    is_target := true;
  ELSIF d.opponent_id IS NULL AND d.opponent_username IS NOT NULL AND u_clean = d.opponent_username AND p_user <> d.challenger_id THEN
    is_target := true;
  END IF;

  IF NOT is_target THEN
    RETURN jsonb_build_object('error', 'not_target', 'opp_name', d.opponent_name);
  END IF;

  IF p_action = 'decline' THEN
    UPDATE public.uhm_duels
    SET opponent_id = COALESCE(opponent_id, p_user),
        opponent_name = n_clean,
        status = 'declined',
        updated_at = now(),
        expires_at = now()
    WHERE id = d.id
    RETURNING * INTO d;
    RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.uhm_duels
    WHERE chat_id = p_chat
      AND id <> d.id
      AND status = 'playing'
      AND expires_at > now()
      AND (challenger_id IN (d.challenger_id, p_user) OR opponent_id IN (d.challenger_id, p_user))
  ) THEN
    RETURN jsonb_build_object('error', 'already_playing');
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := public.uhm_user_available_points(p_chat, p_user, d.id);

  IF d.stake > c_avail THEN
    UPDATE public.uhm_duels SET status = 'cancelled', updated_at = now(), expires_at = now() WHERE id = d.id RETURNING * INTO d;
    RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'duel', public.uhm_duel_view(d));
  END IF;

  IF d.stake > o_avail THEN
    RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', n_clean);
  END IF;

  UPDATE public.uhm_duels
  SET opponent_id = p_user,
      opponent_name = n_clean,
      opponent_username = COALESCE(u_clean, opponent_username),
      status = 'playing',
      state_json = public.uhm_duel_init_state(d.room),
      updated_at = now(),
      expires_at = now() + interval '150 seconds'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;


ALTER FUNCTION "public"."uhm_duel_respond"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_username" "text", "p_action" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_set_custom_stake"("p_chat" bigint, "p_user" bigint, "p_stake" integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  c_avail int;
  o_avail int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('duel:' || p_chat, 0));

  SELECT * INTO d
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND challenger_id = p_user
    AND status = 'setup'
    AND expires_at > now()
    AND message_id IS NOT NULL
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT found THEN
    RETURN NULL;
  END IF;

  c_avail := public.uhm_user_available_points(p_chat, d.challenger_id, d.id);
  o_avail := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(p_chat, d.opponent_id, d.id) ELSE NULL END;

  IF p_stake < 0 OR p_stake > 10000000 THEN
    RETURN jsonb_build_object('error', 'invalid_stake', 'duel', public.uhm_duel_view(d));
  END IF;
  IF p_stake > c_avail THEN
    RETURN jsonb_build_object('error', 'challenger_insufficient', 'c_avail', c_avail, 'duel', public.uhm_duel_view(d));
  END IF;
  IF o_avail IS NOT NULL AND p_stake > o_avail THEN
    RETURN jsonb_build_object('error', 'opponent_insufficient', 'o_avail', o_avail, 'opp_name', d.opponent_name, 'duel', public.uhm_duel_view(d));
  END IF;

  UPDATE public.uhm_duels
  SET stake = p_stake, updated_at = now(), expires_at = now() + interval '3 minutes'
  WHERE id = d.id
  RETURNING * INTO d;

  RETURN jsonb_build_object('duel', public.uhm_duel_view(d));
END;
$$;


ALTER FUNCTION "public"."uhm_duel_set_custom_stake"("p_chat" bigint, "p_user" bigint, "p_stake" integer) OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_duels" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint,
    "room" "text" DEFAULT 'dice'::"text" NOT NULL,
    "status" "text" DEFAULT 'setup'::"text" NOT NULL,
    "stake" integer DEFAULT 0 NOT NULL,
    "challenger_id" bigint NOT NULL,
    "challenger_name" "text" DEFAULT 'بازیکن'::"text" NOT NULL,
    "challenger_username" "text",
    "opponent_id" bigint,
    "opponent_name" "text" DEFAULT 'حریف'::"text" NOT NULL,
    "opponent_username" "text",
    "winner_id" bigint,
    "state_json" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "summary_note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '00:03:00'::interval) NOT NULL,
    CONSTRAINT "uhm_duels_challenger_id_check" CHECK (("challenger_id" > 0)),
    CONSTRAINT "uhm_duels_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_duels_opponent_id_check" CHECK ((("opponent_id" IS NULL) OR ("opponent_id" > 0))),
    CONSTRAINT "uhm_duels_room_check" CHECK (("room" = ANY (ARRAY['dice'::"text", 'rps'::"text", 'dooz'::"text", 'quiz'::"text", 'number'::"text"]))),
    CONSTRAINT "uhm_duels_stake_check" CHECK ((("stake" >= 0) AND ("stake" <= 10000000))),
    CONSTRAINT "uhm_duels_status_check" CHECK (("status" = ANY (ARRAY['setup'::"text", 'waiting'::"text", 'playing'::"text", 'won'::"text", 'draw'::"text", 'declined'::"text", 'cancelled'::"text", 'expired'::"text", 'forfeit'::"text"])))
);


ALTER TABLE "public"."uhm_duels" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_settle_internal"("p_duel_id" bigint, "p_final_status" "text", "p_winner_id" bigint, "p_new_state" "jsonb") RETURNS "public"."uhm_duels"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  d public.uhm_duels%ROWTYPE;
  loser_id bigint;
  w_name text;
  l_name text;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  eng_note text;
  extra_note text := NULL;
BEGIN
  SELECT * INTO d FROM public.uhm_duels WHERE id = p_duel_id FOR UPDATE;
  IF d.status NOT IN ('playing', 'waiting') THEN
    RETURN d;
  END IF;

  prev_weekly := public.uhm_window_standings(d.chat_id, w_start, NULL, 10);

  IF p_winner_id IS NOT NULL AND d.opponent_id IS NOT NULL THEN
    IF p_winner_id = d.challenger_id THEN
      loser_id := d.opponent_id;
      w_name := d.challenger_name;
      l_name := d.opponent_name;
    ELSE
      loser_id := d.challenger_id;
      w_name := d.opponent_name;
      l_name := d.challenger_name;
    END IF;

    IF d.stake > 0 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES
        (d.chat_id, p_winner_id, w_name, 'duel', d.id, 'duel_win', d.stake),
        (d.chat_id, loser_id, l_name, 'duel', d.id, 'duel_loss', -d.stake)
      ON CONFLICT DO NOTHING;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.uhm_score_events
        WHERE chat_id = d.chat_id
          AND user_id = p_winner_id
          AND game_kind = 'duel'
          AND event_key = 'duel_friendly'
          AND occurred_at > now() - interval '20 minutes'
      ) THEN
        INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
        VALUES (d.chat_id, p_winner_id, w_name, 'duel', d.id, 'duel_friendly', 2)
        ON CONFLICT DO NOTHING;
        extra_note := format('+۲ امتیاز برد افتخاری برای %s ثبت شد', w_name);
      END IF;
    END IF;

    eng_note := public.uhm_process_engagement(
      d.chat_id,
      'duel',
      d.id,
      p_winner_id,
      w_name,
      ARRAY[loser_id],
      jsonb_build_array(
        jsonb_build_object('user_id', d.challenger_id, 'name', d.challenger_name),
        jsonb_build_object('user_id', d.opponent_id, 'name', d.opponent_name)
      ),
      prev_weekly
    );

    IF extra_note IS NOT NULL AND eng_note IS NOT NULL THEN
      eng_note := extra_note || E'\n' || eng_note;
    ELSIF extra_note IS NOT NULL THEN
      eng_note := extra_note;
    END IF;
  ELSIF p_final_status = 'draw' AND d.opponent_id IS NOT NULL THEN
    eng_note := public.uhm_process_engagement(
      d.chat_id,
      'duel',
      d.id,
      NULL,
      NULL,
      ARRAY[]::bigint[],
      jsonb_build_array(
        jsonb_build_object('user_id', d.challenger_id, 'name', d.challenger_name),
        jsonb_build_object('user_id', d.opponent_id, 'name', d.opponent_name)
      ),
      prev_weekly
    );
  END IF;

  UPDATE public.uhm_duels
  SET status = p_final_status,
      winner_id = p_winner_id,
      state_json = COALESCE(p_new_state, state_json),
      summary_note = eng_note,
      updated_at = now(),
      expires_at = now()
  WHERE id = p_duel_id
  RETURNING * INTO d;

  RETURN d;
END;
$$;


ALTER FUNCTION "public"."uhm_duel_settle_internal"("p_duel_id" bigint, "p_final_status" "text", "p_winner_id" bigint, "p_new_state" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_duel_view"("d" "public"."uhm_duels") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  c_avail int := public.uhm_user_available_points(d.chat_id, d.challenger_id, d.id);
  o_avail int := CASE WHEN d.opponent_id IS NOT NULL THEN public.uhm_user_available_points(d.chat_id, d.opponent_id, d.id) ELSE NULL END;
  max_stake int := CASE WHEN o_avail IS NOT NULL THEN LEAST(c_avail, o_avail) ELSE c_avail END;
  pub_state jsonb := d.state_json;
  c_disp text := public.uhm_decorated_name(d.chat_id, d.challenger_id, d.challenger_name);
  o_disp text := CASE
    WHEN d.opponent_id IS NOT NULL THEN public.uhm_decorated_name(d.chat_id, d.opponent_id, d.opponent_name)
    ELSE d.opponent_name
  END;
BEGIN
  IF d.status = 'playing' THEN
    IF d.room = 'rps' THEN
      pub_state := (pub_state - 'c_pick' - 'o_pick') || jsonb_build_object(
        'c_locked', (d.state_json->'c_pick' IS NOT NULL AND d.state_json->>'c_pick' IS NOT NULL),
        'o_locked', (d.state_json->'o_pick' IS NOT NULL AND d.state_json->>'o_pick' IS NOT NULL)
      );
    ELSIF d.room = 'quiz' THEN
      pub_state := pub_state - 'correct_idx';
    ELSIF d.room = 'number' THEN
      pub_state := pub_state - 'secret';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', d.id,
    'chat_id', d.chat_id,
    'message_id', d.message_id,
    'room', d.room,
    'status', d.status,
    'stake', d.stake,
    'pot', d.stake * 2,
    'challenger_id', d.challenger_id,
    'challenger_name', d.challenger_name,
    'challenger_disp', c_disp,
    'opponent_id', d.opponent_id,
    'opponent_name', d.opponent_name,
    'opponent_disp', o_disp,
    'opponent_username', d.opponent_username,
    'winner_id', d.winner_id,
    'c_avail', c_avail,
    'o_avail', o_avail,
    'max_stake', max_stake,
    'state', pub_state,
    'summary_note', d.summary_note,
    'secs_left', GREATEST(0, CEIL(EXTRACT(EPOCH FROM (d.expires_at - now())))::int)
  );
END;
$$;


ALTER FUNCTION "public"."uhm_duel_view"("d" "public"."uhm_duels") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_enqueue_notifications"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare n_expired int; n_customers int; n_admins int; begin update public.uhm_bookings set status='expired' where status='pending' and expires_at<=now(); get diagnostics n_expired=row_count; insert into public.uhm_notification_outbox(booking_id,event,recipient_id,recipient_type) select b.id,'reminder',b.user_id,'customer' from public.uhm_bookings b cross join public.uhm_config c where c.id and b.status='confirmed' and b.starts_at>now() and b.starts_at<=now()+c.reminder_minutes*interval '1 minute' and b.reminder_sent_at is null on conflict do nothing; get diagnostics n_customers=row_count; insert into public.uhm_notification_outbox(booking_id,event,recipient_id,recipient_type) select b.id,'reminder',a.user_id,'admin' from public.uhm_bookings b cross join public.uhm_config c cross join public.uhm_notification_admins a where c.id and b.status='confirmed' and b.starts_at>now() and b.starts_at<=now()+c.reminder_minutes*interval '1 minute' and b.reminder_sent_at is null on conflict do nothing; get diagnostics n_admins=row_count; return jsonb_build_object('expired',n_expired,'customer_reminders',n_customers,'admin_reminders',n_admins); end $$;


ALTER FUNCTION "public"."uhm_enqueue_notifications"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_finish_notification"("p_id" bigint, "p_lease" "uuid", "p_sent" boolean, "p_permanent" boolean, "p_error" "text" DEFAULT NULL::"text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare n public.uhm_notification_outbox%rowtype; begin select * into n from public.uhm_notification_outbox where id=p_id and lease_id=p_lease and state='pending' for update; if not found then return false; end if; if p_sent then update public.uhm_notification_outbox set state='sent',sent_at=now(),lease_id=null,lease_until=null,last_error=null where id=p_id; if n.event='reminder' and n.recipient_type='customer' then update public.uhm_bookings set reminder_sent_at=now() where id=n.booking_id; end if; elsif p_permanent or n.attempts>=8 then update public.uhm_notification_outbox set state='dead',last_error=left(coalesce(p_error,'send failure'),200),lease_id=null,lease_until=null where id=p_id; else update public.uhm_notification_outbox set available_at=now()+least(60,power(2,n.attempts)::int)*interval '1 minute',last_error=left(coalesce(p_error,'send failure'),200),lease_id=null,lease_until=null where id=p_id; end if; return true; end $$;


ALTER FUNCTION "public"."uhm_finish_notification"("p_id" bigint, "p_lease" "uuid", "p_sent" boolean, "p_permanent" boolean, "p_error" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_action"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  choice int;
  letter text;
  solved boolean := false;
  mult int;
  vote_cnt int;
  correct_cnt int;
  is_correct boolean := false;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  participants jsonb;
  extra_notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  SELECT * INTO r
  FROM public.uhm_fun_rounds
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF r.state = 'open' AND r.expires_at <= now() THEN
    IF r.kind IN ('quiz', 'either') AND EXISTS (SELECT 1 FROM public.uhm_fun_votes WHERE round_id = r.id) THEN
      RETURN jsonb_build_object('round', public.uhm_fun_finalize_round(r.id));
    END IF;
    UPDATE public.uhm_fun_rounds SET state = 'expired', reveal_at = NULL WHERE id = r.id;
    RETURN jsonb_build_object('error', 'expired', 'round', public.uhm_fun_view(r.id));
  END IF;

  IF r.state = 'open' AND r.reveal_at IS NOT NULL AND r.reveal_at <= clock_timestamp() AND r.kind IN ('quiz', 'either') THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_finalize_round(r.id));
  END IF;

  IF r.state <> 'open' THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_view(r.id));
  END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;

  IF p_value = 'close' THEN
    IF r.owner_id > 0 AND p_user <> r.owner_id THEN
      RETURN jsonb_build_object('error', 'not_owner');
    END IF;
    IF r.kind IN ('quiz', 'either') THEN
      RETURN jsonb_build_object('round', public.uhm_fun_finalize_round(r.id));
    END IF;
    UPDATE public.uhm_fun_rounds SET state = 'done', reveal_at = NULL WHERE id = r.id;
    RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
  END IF;

  IF r.kind IN ('quiz', 'either') THEN
    IF p_value !~ '^[0-3]$' THEN
      RETURN jsonb_build_object('error', 'invalid');
    END IF;
    choice := p_value::int;
    IF choice >= jsonb_array_length(r.options) THEN
      RETURN jsonb_build_object('error', 'invalid');
    END IF;

    INSERT INTO public.uhm_fun_votes (round_id, user_id, user_name, choice, created_at)
    VALUES (r.id, p_user, clean_name, choice, clock_timestamp())
    ON CONFLICT DO NOTHING;

    IF NOT found THEN
      RETURN jsonb_build_object('error', 'already_voted');
    END IF;

    SELECT COUNT(*)::int INTO vote_cnt FROM public.uhm_fun_votes WHERE round_id = r.id;

    IF r.kind = 'quiz' THEN
      is_correct := ((r.options ->> choice) = r.secret_answer);
      SELECT COUNT(*)::int INTO correct_cnt
      FROM public.uhm_fun_votes v
      WHERE v.round_id = r.id AND (r.options ->> v.choice) = r.secret_answer;

      IF is_correct THEN
        IF r.reveal_at IS NULL OR r.reveal_at > clock_timestamp() + interval '16 seconds' THEN
          UPDATE public.uhm_fun_rounds
          SET reveal_at = clock_timestamp() + interval '16 seconds'
          WHERE id = r.id;
        END IF;
      ELSIF vote_cnt >= 2 AND r.reveal_at IS NULL THEN
        UPDATE public.uhm_fun_rounds
        SET reveal_at = clock_timestamp() + interval '22 seconds'
        WHERE id = r.id;
      END IF;

      IF correct_cnt >= 3 OR vote_cnt >= 6 THEN
        RETURN jsonb_build_object(
          'round', public.uhm_fun_finalize_round(r.id),
          'my_result', CASE WHEN is_correct THEN 'correct' ELSE 'wrong' END,
          'my_rank', CASE WHEN is_correct THEN correct_cnt ELSE NULL END
        );
      END IF;

      RETURN jsonb_build_object(
        'round', public.uhm_fun_view(r.id),
        'my_result', CASE WHEN is_correct THEN 'correct' ELSE 'wrong' END,
        'my_rank', CASE WHEN is_correct THEN correct_cnt ELSE NULL END
      );
    ELSE
      IF vote_cnt >= 2 AND r.reveal_at IS NULL THEN
        UPDATE public.uhm_fun_rounds
        SET reveal_at = clock_timestamp() + interval '45 seconds'
        WHERE id = r.id;
      END IF;

      IF vote_cnt >= 5 THEN
        RETURN jsonb_build_object(
          'round', public.uhm_fun_finalize_round(r.id),
          'my_result', 'voted'
        );
      END IF;

      RETURN jsonb_build_object(
        'round', public.uhm_fun_view(r.id),
        'my_result', 'voted'
      );
    END IF;
  END IF;

  -- Word Guess (Hangman)
  letter := translate(p_value, chr(1610) || chr(1603), chr(1740) || chr(1705));
  IF char_length(letter) <> 1 OR position(letter IN 'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآائ') = 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  IF position(letter IN r.guessed) > 0 THEN
    RETURN jsonb_build_object('error', 'already_guessed');
  END IF;

  IF position(letter IN r.secret_answer) > 0 THEN
    IF (
      SELECT COUNT(*) FROM public.uhm_score_events
      WHERE game_kind = 'word' AND source_id = r.id AND user_id = p_user AND event_key LIKE 'letter:%'
    ) < 3 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'word', r.id, 'letter:' || letter, 1 * mult)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  r.guessed := r.guessed || letter;
  IF position(letter IN r.secret_answer) = 0 THEN
    r.mistakes := r.mistakes + 1;
  END IF;

  SELECT NOT EXISTS (
    SELECT 1
    FROM generate_series(1, char_length(r.secret_answer)) i
    WHERE substr(r.secret_answer, i, 1) NOT IN (' ', chr(8204), '-')
      AND position(substr(r.secret_answer, i, 1) IN r.guessed) = 0
  ) INTO solved;

  IF solved THEN
    prev_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);

    UPDATE public.uhm_fun_rounds
    SET guessed = r.guessed,
        mistakes = r.mistakes,
        state = 'done',
        winner_id = p_user,
        winner_name = clean_name
    WHERE id = r.id;

    INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
    VALUES (r.id, r.chat_id, p_user, clean_name, 5 * mult)
    ON CONFLICT DO NOTHING;

    IF r.mistakes = 7 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'word', r.id, 'clutch_save', 2 * mult)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('❤️ نجات لحظه آخری با آخرین قلب! (+%s امتیاز)', 2 * mult));
      END IF;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', sub.uid, 'name', sub.uname)), '[]'::jsonb)
    INTO participants
    FROM (
      SELECT p_user AS uid, clean_name AS uname
      UNION
      SELECT user_id AS uid, (array_agg(user_name ORDER BY id DESC))[1] AS uname
      FROM public.uhm_score_events
      WHERE game_kind = 'word' AND source_id = r.id
      GROUP BY user_id
    ) sub;

    eng_note := public.uhm_process_engagement(
      p_chat, 'word', r.id,
      p_user, clean_name,
      ARRAY[]::bigint[], participants, prev_weekly
    );
    IF eng_note IS NOT NULL THEN
      extra_notes := array_append(extra_notes, eng_note);
    END IF;

    IF cardinality(extra_notes) > 0 THEN
      UPDATE public.uhm_fun_rounds
      SET summary_note = array_to_string(extra_notes, E'\n')
      WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  ELSE
    UPDATE public.uhm_fun_rounds
    SET guessed = r.guessed,
        mistakes = r.mistakes,
        state = CASE WHEN r.mistakes >= 8 THEN 'done' ELSE 'open' END
    WHERE id = r.id;

    IF r.mistakes >= 8 AND r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'round', public.uhm_fun_view(r.id),
    'hit', position(letter IN r.secret_answer) > 0
  );
END;
$_$;


ALTER FUNCTION "public"."uhm_fun_action"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_action_v1_core"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$ declare r public.uhm_fun_rounds%rowtype;choice int;letter text;solved boolean;clean_name text:=left(coalesce(nullif(trim(p_name),''),'بازیکن'),80);begin select * into r from public.uhm_fun_rounds where id=p_id and chat_id=p_chat and message_id=p_msg for update;if not found then return jsonb_build_object('error','not_found');end if;if r.state='open' and r.expires_at<=now() then update public.uhm_fun_rounds set state='expired' where id=r.id returning * into r;return jsonb_build_object('error','expired','round',public.uhm_fun_view(r.id));end if;if r.state<>'open' then return jsonb_build_object('error','closed','round',public.uhm_fun_view(r.id));end if;if p_value='close' then if p_user<>r.owner_id then return jsonb_build_object('error','not_owner');end if;update public.uhm_fun_rounds set state='done' where id=r.id;return jsonb_build_object('round',public.uhm_fun_view(r.id));end if;if r.kind in ('quiz','either') then if p_value !~ '^[0-3]$' then return jsonb_build_object('error','invalid');end if;choice:=p_value::int;if choice >= jsonb_array_length(r.options) then return jsonb_build_object('error','invalid');end if;insert into public.uhm_fun_votes(round_id,user_id,user_name,choice) values(r.id,p_user,clean_name,choice) on conflict do nothing;if not found then return jsonb_build_object('error','already_voted');end if;if r.kind='quiz' and r.options->>choice=r.secret_answer then update public.uhm_fun_rounds set state='done',winner_id=p_user,winner_name=clean_name where id=r.id;insert into public.uhm_fun_points(round_id,chat_id,user_id,user_name,points) values(r.id,r.chat_id,p_user,clean_name,3) on conflict do nothing;end if;else letter:=translate(p_value,'يك','یک');if char_length(letter)<>1 or position(letter in 'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآئ')=0 then return jsonb_build_object('error','invalid');end if;if position(letter in r.guessed)>0 then return jsonb_build_object('error','already_guessed');end if;r.guessed:=r.guessed||letter;if position(letter in r.secret_answer)=0 then r.mistakes:=r.mistakes+1;end if;select not exists(select 1 from generate_series(1,char_length(r.secret_answer)) i where substr(r.secret_answer,i,1) not in (' ','‌','-') and position(substr(r.secret_answer,i,1) in r.guessed)=0) into solved;update public.uhm_fun_rounds set guessed=r.guessed,mistakes=r.mistakes,state=case when solved then 'done' when r.mistakes>=8 then 'done' else 'open' end,winner_id=case when solved then p_user else null end,winner_name=case when solved then clean_name else null end where id=r.id;if solved then insert into public.uhm_fun_points(round_id,chat_id,user_id,user_name,points) values(r.id,r.chat_id,p_user,clean_name,3) on conflict do nothing;end if;end if;return jsonb_build_object('round',public.uhm_fun_view(r.id));end $_$;


ALTER FUNCTION "public"."uhm_fun_action_v1_core"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ with r as (update public.uhm_fun_rounds set message_id=p_msg where id=p_id and chat_id=p_chat and state='open' and message_id is null returning id) select exists(select 1 from r) $$;


ALTER FUNCTION "public"."uhm_fun_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_cancel_unattached"("p_id" bigint, "p_chat" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare r public.uhm_fun_rounds%rowtype;begin update public.uhm_fun_rounds set state='cancelled' where id=p_id and chat_id=p_chat and state='open' and message_id is null returning * into r;if found then delete from public.uhm_fun_seen where chat_id=r.chat_id and kind=r.kind and item_id=r.item_id;end if;end $$;


ALTER FUNCTION "public"."uhm_fun_cancel_unattached"("p_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_due_reveals"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r record;
  out_list jsonb := '[]'::jsonb;
  v jsonb;
BEGIN
  FOR r IN
    SELECT id
    FROM public.uhm_fun_rounds
    WHERE state = 'open'
      AND kind IN ('quiz', 'either')
      AND reveal_at IS NOT NULL
      AND reveal_at <= clock_timestamp()
    ORDER BY reveal_at
    FOR UPDATE SKIP LOCKED
    LIMIT 20
  LOOP
    v := public.uhm_fun_finalize_round(r.id);
    IF v IS NOT NULL AND (v->>'message_id') IS NOT NULL THEN
      out_list := out_list || jsonb_build_array(v);
    END IF;
  END LOOP;
  RETURN out_list;
END;
$$;


ALTER FUNCTION "public"."uhm_fun_due_reveals"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_finalize_round"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  mult int;
  rec record;
  first_winner_id bigint := NULL;
  first_winner_name text := NULL;
  loser_ids bigint[] := ARRAY[]::bigint[];
  participants jsonb := '[]'::jsonb;
  c0 int := 0;
  c1 int := 0;
  win_choice int := NULL;
  note text;
BEGIN
  SELECT * INTO r FROM public.uhm_fun_rounds WHERE id = p_id FOR UPDATE;
  IF NOT found THEN RETURN NULL; END IF;
  IF r.state <> 'open' THEN RETURN public.uhm_fun_view(r.id); END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;
  prev_weekly := public.uhm_window_standings(r.chat_id, w_start, NULL, 10);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', user_id, 'name', user_name)), '[]'::jsonb)
  INTO participants
  FROM public.uhm_fun_votes
  WHERE round_id = r.id;

  IF r.kind = 'quiz' THEN
    FOR rec IN
      SELECT
        v.user_id,
        LEFT(COALESCE(NULLIF(trim(v.user_name), ''), 'بازیکن'), 80) AS uname,
        ((r.options ->> v.choice) = r.secret_answer) AS ok,
        row_number() OVER (
          PARTITION BY ((r.options ->> v.choice) = r.secret_answer)
          ORDER BY v.created_at, v.user_id
        )::int AS rk
      FROM public.uhm_fun_votes v
      WHERE v.round_id = r.id
      ORDER BY v.created_at, v.user_id
    LOOP
      IF rec.ok THEN
        IF rec.rk = 1 THEN
          first_winner_id := rec.user_id;
          first_winner_name := rec.uname;
          INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
          VALUES (r.id, r.chat_id, rec.user_id, rec.uname, 5 * mult)
          ON CONFLICT DO NOTHING;
        ELSIF rec.rk = 2 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'quiz', r.id, 'place:2', 3 * mult)
          ON CONFLICT DO NOTHING;
        ELSE
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'quiz', r.id, 'place:3+', 2 * mult)
          ON CONFLICT DO NOTHING;
        END IF;
      ELSE
        loser_ids := array_append(loser_ids, rec.user_id);
      END IF;
    END LOOP;

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        winner_id = first_winner_id,
        winner_name = first_winner_name,
        reveal_at = NULL
    WHERE id = r.id;

    note := public.uhm_process_engagement(
      r.chat_id, 'quiz', r.id,
      first_winner_id, first_winner_name,
      loser_ids, participants, prev_weekly
    );

    IF note IS NOT NULL THEN
      UPDATE public.uhm_fun_rounds SET summary_note = note WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(r.chat_id, r.message_id, 15);
    END IF;

  ELSIF r.kind = 'either' THEN
    SELECT
      COUNT(*) FILTER (WHERE choice = 0)::int,
      COUNT(*) FILTER (WHERE choice = 1)::int
    INTO c0, c1
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;

    IF (c0 + c1) >= 2 THEN
      IF c0 > c1 THEN win_choice := 0;
      ELSIF c1 > c0 THEN win_choice := 1;
      ELSE win_choice := -1;
      END IF;

      FOR rec IN
        SELECT user_id, LEFT(COALESCE(NULLIF(trim(user_name), ''), 'بازیکن'), 80) AS uname, choice
        FROM public.uhm_fun_votes
        WHERE round_id = r.id
      LOOP
        IF win_choice = -1 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'either', r.id, 'tie_bonus', 1 * mult)
          ON CONFLICT DO NOTHING;
        ELSIF rec.choice = win_choice THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (r.chat_id, rec.user_id, rec.uname, 'either', r.id, 'majority', 2 * mult)
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
    END IF;

    note := public.uhm_process_engagement(
      r.chat_id, 'either', r.id,
      NULL, NULL,
      ARRAY[]::bigint[], participants, prev_weekly
    );

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        reveal_at = NULL,
        summary_note = note
    WHERE id = r.id;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(r.chat_id, r.message_id, 15);
    END IF;
  END IF;

  RETURN public.uhm_fun_view(r.id);
END;
$$;


ALTER FUNCTION "public"."uhm_fun_finalize_round"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_guess"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  t text;
  gg text;
  fb text := '';
  used boolean[];
  i int;
  j int;
  d char;
  win boolean := false;
  mult int;
  g_cnt int;
  skill_pts int := 0;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  participants jsonb;
  loser_ids bigint[];
  extra_notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  IF p_guess !~ '^[0-9]{4}$' THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  SELECT * INTO r
  FROM public.uhm_fun_rounds
  WHERE id = p_id AND chat_id = p_chat AND message_id = p_msg AND kind = 'number'
  FOR UPDATE;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF r.state <> 'open' THEN
    RETURN jsonb_build_object('error', 'closed', 'round', public.uhm_fun_view(r.id));
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE public.uhm_fun_rounds SET state = 'expired' WHERE id = r.id;
    RETURN jsonb_build_object('error', 'expired', 'round', public.uhm_fun_view(r.id));
  END IF;

  mult := CASE WHEN r.is_golden THEN 2 ELSE 1 END;
  t := r.secret_answer;
  gg := p_guess;
  used := ARRAY[false, false, false, false];

  FOR i IN 1..4 LOOP
    IF substr(gg, i, 1) = substr(t, i, 1) THEN
      fb := fb || 'G';
      used[i] := true;
    ELSE
      fb := fb || '.';
    END IF;
  END LOOP;

  FOR i IN 1..4 LOOP
    IF substr(fb, i, 1) = 'G' THEN CONTINUE; END IF;
    d := substr(gg, i, 1);
    FOR j IN 1..4 LOOP
      IF NOT used[j] AND substr(t, j, 1) = d THEN
        used[j] := true;
        fb := overlay(fb PLACING 'Y' FROM i);
        EXIT;
      END IF;
    END LOOP;
    IF substr(fb, i, 1) <> 'Y' THEN
      fb := overlay(fb PLACING 'X' FROM i);
    END IF;
  END LOOP;

  win := (fb = 'GGGG');
  IF win THEN
    prev_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);
  END IF;

  INSERT INTO public.uhm_fun_guesses (round_id, chat_id, user_id, user_name, guess, feedback)
  VALUES (r.id, r.chat_id, p_user, clean_name, gg, fb);

  IF win THEN
    SELECT COUNT(*)::int INTO g_cnt FROM public.uhm_fun_guesses WHERE round_id = r.id;

    UPDATE public.uhm_fun_rounds
    SET state = 'done',
        winner_id = p_user,
        winner_name = clean_name
    WHERE id = r.id;

    INSERT INTO public.uhm_fun_points (round_id, chat_id, user_id, user_name, points)
    VALUES (r.id, r.chat_id, p_user, clean_name, 6 * mult)
    ON CONFLICT DO NOTHING;

    IF g_cnt <= 3 THEN
      skill_pts := 4 * mult;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'number', r.id, 'sharpshooter', skill_pts)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('🎯 ذهن‌خوانی! پیدا شدن عدد فقط با %s حدس (+%s جایزه مهارت)', g_cnt, skill_pts));
      END IF;
    ELSIF g_cnt <= 6 THEN
      skill_pts := 2 * mult;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, clean_name, 'number', r.id, 'fast_solve', skill_pts)
      ON CONFLICT DO NOTHING;
      IF found THEN
        extra_notes := array_append(extra_notes, format('⚡ حل سریع فقط با %s حدس (+%s امتیاز)', g_cnt, skill_pts));
      END IF;
    END IF;

    SELECT
      COALESCE(jsonb_agg(jsonb_build_object('user_id', sub.user_id, 'name', sub.uname)), '[]'::jsonb),
      COALESCE(array_agg(sub.user_id) FILTER (WHERE sub.user_id <> p_user), ARRAY[]::bigint[])
    INTO participants, loser_ids
    FROM (
      SELECT user_id, (array_agg(user_name ORDER BY id DESC))[1] AS uname
      FROM public.uhm_fun_guesses
      WHERE round_id = r.id
      GROUP BY user_id
    ) sub;

    eng_note := public.uhm_process_engagement(
      p_chat, 'number', r.id,
      p_user, clean_name,
      loser_ids, participants, prev_weekly
    );
    IF eng_note IS NOT NULL THEN
      extra_notes := array_append(extra_notes, eng_note);
    END IF;

    IF cardinality(extra_notes) > 0 THEN
      UPDATE public.uhm_fun_rounds
      SET summary_note = array_to_string(extra_notes, E'\n')
      WHERE id = r.id;
    END IF;

    IF r.message_id IS NOT NULL THEN
      PERFORM public.uhm_cleanup_extend(p_chat, r.message_id, 15);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'round', public.uhm_fun_view(r.id),
    'feedback', fb,
    'guess', gg,
    'win', win
  );
END;
$_$;


ALTER FUNCTION "public"."uhm_fun_guess"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_standings"("p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  ),
  legacy_dooz AS (
    SELECT a.user_id, a.name, g.updated_at AS at, 'dooz'::text AS category,
           CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = a.user_id THEN 3 ELSE 0 END AS points
    FROM public.uhm_dooz_games g
    CROSS JOIN cutoff c
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(user_id, name)
    WHERE g.chat_id = p_chat
      AND g.created_at < c.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
  ),
  credits AS (
    SELECT user_id, name, at, category, points FROM legacy_dooz
    UNION ALL
    SELECT user_id, user_name, created_at, 'fun'::text, points
    FROM public.uhm_fun_points
    WHERE chat_id = p_chat
    UNION ALL
    SELECT user_id, user_name, occurred_at,
           CASE WHEN game_kind = 'dooz' THEN 'dooz' ELSE 'fun' END,
           points
    FROM public.uhm_score_events
    WHERE chat_id = p_chat
    UNION ALL
    SELECT a.uid, a.n, g.updated_at, 'dooz'::text, 0
    FROM public.uhm_dooz_games g
    CROSS JOIN public.uhm_score_config cfg
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(uid, n)
    WHERE g.chat_id = p_chat
      AND g.created_at >= cfg.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
  ),
  totals AS (
    SELECT
      user_id,
      (array_agg(name ORDER BY at DESC))[1] AS name,
      GREATEST(0, COALESCE(SUM(points) FILTER (WHERE category = 'dooz'), 0))::bigint AS dooz_points,
      GREATEST(0, COALESCE(SUM(points) FILTER (WHERE category = 'fun'), 0))::bigint AS fun_points,
      GREATEST(0, COALESCE(SUM(points), 0))::bigint AS total
    FROM credits
    WHERE user_id IS NOT NULL AND user_id > 0
    GROUP BY user_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY total DESC, user_id), '[]'::jsonb)
  FROM (
    SELECT * FROM totals ORDER BY total DESC, user_id LIMIT 10
  ) p;
$$;


ALTER FUNCTION "public"."uhm_fun_standings"("p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  chosen_kind text := lower(trim(COALESCE(p_kind, '')));
  b public.uhm_fun_bank%ROWTYPE;
  r public.uhm_fun_rounds%ROWTYPE;
  opts jsonb;
  answer text;
  golden boolean;
BEGIN
  IF p_chat >= 0 OR (p_user IS NULL OR p_user < 0) THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  UPDATE public.uhm_fun_rounds
  SET state = 'expired', reveal_at = NULL
  WHERE chat_id = p_chat AND state = 'open' AND expires_at <= now();

  IF chosen_kind = 'random' THEN
    SELECT k INTO chosen_kind
    FROM unnest(ARRAY['quiz', 'word', 'number', 'either']) AS k
    WHERE NOT EXISTS (
      SELECT 1 FROM public.uhm_fun_rounds f
      WHERE f.chat_id = p_chat AND f.kind = k AND f.state = 'open'
    )
    ORDER BY random()
    LIMIT 1;

    IF chosen_kind IS NULL THEN
      RETURN jsonb_build_object('error', 'already_open');
    END IF;
  END IF;

  IF chosen_kind NOT IN ('quiz', 'word', 'either', 'number') THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_chat::text || ':' || chosen_kind, 0));

  IF EXISTS (
    SELECT 1 FROM public.uhm_fun_rounds
    WHERE chat_id = p_chat AND kind = chosen_kind AND state = 'open'
  ) THEN
    RETURN jsonb_build_object('error', 'already_open');
  END IF;

  IF p_user > 0 AND EXISTS (
    SELECT 1 FROM public.uhm_fun_rounds
    WHERE chat_id = p_chat AND created_at > now() - interval '4 seconds'
  ) THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  golden := COALESCE(p_force_golden, false) OR (random() < 0.18);

  IF chosen_kind = 'number' THEN
    INSERT INTO public.uhm_fun_rounds (
      chat_id, kind, item_id, owner_id, prompt, secret_answer, is_golden, expires_at
    )
    VALUES (
      p_chat, 'number', 0, GREATEST(p_user, 0),
      'یک عدد ۴ رقمی انتخاب شد.',
      lpad(floor(random() * 10000)::text, 4, '0'),
      golden,
      now() + interval '60 minutes'
    )
    RETURNING * INTO r;

    RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
  END IF;

  SELECT * INTO b
  FROM public.uhm_fun_bank k
  WHERE k.kind = chosen_kind
    AND NOT EXISTS (
      SELECT 1 FROM public.uhm_fun_seen s
      WHERE s.chat_id = p_chat AND s.kind = k.kind AND s.item_id = k.item_id
    )
  ORDER BY random()
  LIMIT 1;

  IF NOT found THEN
    DELETE FROM public.uhm_fun_seen s
    WHERE s.chat_id = p_chat
      AND s.kind = chosen_kind
      AND s.item_id NOT IN (
        SELECT s2.item_id
        FROM public.uhm_fun_seen s2
        WHERE s2.chat_id = p_chat AND s2.kind = chosen_kind
        ORDER BY s2.seen_at DESC
        LIMIT 25
      );

    SELECT * INTO b
    FROM public.uhm_fun_bank k
    WHERE k.kind = chosen_kind
      AND NOT EXISTS (
        SELECT 1 FROM public.uhm_fun_seen s
        WHERE s.chat_id = p_chat AND s.kind = k.kind AND s.item_id = k.item_id
      )
    ORDER BY random()
    LIMIT 1;

    IF NOT found THEN
      SELECT * INTO b FROM public.uhm_fun_bank k WHERE k.kind = chosen_kind ORDER BY random() LIMIT 1;
    END IF;
  END IF;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'exhausted');
  END IF;

  IF chosen_kind = 'quiz' THEN
    SELECT jsonb_agg(v ORDER BY random()) INTO opts FROM jsonb_array_elements(b.payload->'options') v;
    answer := b.payload->'options'->>0;
  ELSIF chosen_kind = 'either' THEN
    opts := b.payload->'options';
    answer := NULL;
  ELSE
    opts := NULL;
    answer := translate(b.payload->>'word', chr(1610) || chr(1603), chr(1740) || chr(1705));
  END IF;

  INSERT INTO public.uhm_fun_rounds (
    chat_id, kind, item_id, owner_id, prompt, options, secret_answer, is_golden, expires_at
  )
  VALUES (
    p_chat,
    chosen_kind,
    b.item_id,
    GREATEST(p_user, 0),
    CASE
      WHEN chosen_kind = 'quiz' THEN b.payload->>'question'
      WHEN chosen_kind = 'word' THEN b.payload->>'hint'
      ELSE 'کدومش بیشتر با سلیقهٔ گروه جوره؟'
    END,
    opts,
    answer,
    golden,
    now() + interval '12 minutes'
  )
  RETURNING * INTO r;

  INSERT INTO public.uhm_fun_seen (chat_id, kind, item_id, seen_at)
  VALUES (p_chat, chosen_kind, b.item_id, now())
  ON CONFLICT (chat_id, kind, item_id) DO UPDATE SET seen_at = now();

  RETURN jsonb_build_object('round', public.uhm_fun_view(r.id));
END;
$$;


ALTER FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_fun_view"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_fun_rounds%ROWTYPE;
  mask text := '';
  ch text;
  i int;
  counts jsonb;
  g jsonb;
  best_g jsonb := NULL;
  vote_cnt int := 0;
  correct_cnt int := 0;
  voters jsonb := '[]'::jsonb;
  quiz_winners jsonb := '[]'::jsonb;
  either_winners jsonb := '[]'::jsonb;
  word_helpers jsonb := '[]'::jsonb;
  secs_left int := NULL;
BEGIN
  SELECT * INTO r FROM public.uhm_fun_rounds WHERE id = p_id;
  IF NOT found THEN RETURN NULL; END IF;

  IF r.reveal_at IS NOT NULL AND r.state = 'open' THEN
    secs_left := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (r.reveal_at - clock_timestamp())))::int);
  END IF;

  IF r.kind = 'word' THEN
    FOR i IN 1..char_length(r.secret_answer) LOOP
      ch := substr(r.secret_answer, i, 1);
      mask := mask || CASE
        WHEN ch IN (' ', chr(8204), '-') THEN ch
        WHEN position(ch IN r.guessed) > 0 OR r.state <> 'open' THEN ch
        ELSE chr(65343)
      END;
    END LOOP;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('name', sub.uname, 'pts', sub.pts) ORDER BY sub.pts DESC), '[]'::jsonb)
      INTO word_helpers
      FROM (
        SELECT (array_agg(user_name ORDER BY id DESC))[1] AS uname, SUM(points)::int AS pts
        FROM public.uhm_score_events
        WHERE game_kind = 'word' AND source_id = r.id AND event_key LIKE 'letter:%'
        GROUP BY user_id
      ) sub;
    END IF;
  END IF;

  IF r.kind IN ('quiz', 'either') THEN
    SELECT COUNT(*)::int INTO vote_cnt FROM public.uhm_fun_votes WHERE round_id = r.id;

    SELECT COALESCE(jsonb_agg(COALESCE(user_name, 'بازیکن') ORDER BY created_at), '[]'::jsonb)
    INTO voters
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;
  END IF;

  IF r.kind = 'quiz' THEN
    SELECT COUNT(*)::int INTO correct_cnt
    FROM public.uhm_fun_votes v
    WHERE v.round_id = r.id
      AND (r.options ->> v.choice) = r.secret_answer;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'name', sub.uname,
        'rank', sub.rk,
        'pts', sub.pts
      ) ORDER BY sub.rk), '[]'::jsonb)
      INTO quiz_winners
      FROM (
        SELECT
          COALESCE(v.user_name, 'بازیکن') AS uname,
          row_number() OVER (ORDER BY v.created_at, v.user_id)::int AS rk,
          (CASE row_number() OVER (ORDER BY v.created_at, v.user_id)
             WHEN 1 THEN 5
             WHEN 2 THEN 3
             ELSE 2
           END) * (CASE WHEN r.is_golden THEN 2 ELSE 1 END) AS pts
        FROM public.uhm_fun_votes v
        WHERE v.round_id = r.id
          AND (r.options ->> v.choice) = r.secret_answer
      ) sub;
    END IF;
  END IF;

  IF r.kind = 'either' THEN
    SELECT jsonb_build_array(
      COUNT(*) FILTER (WHERE choice = 0),
      COUNT(*) FILTER (WHERE choice = 1)
    )
    INTO counts
    FROM public.uhm_fun_votes
    WHERE round_id = r.id;

    IF r.state <> 'open' THEN
      SELECT COALESCE(jsonb_agg(COALESCE(e.user_name, 'بازیکن') ORDER BY e.id), '[]'::jsonb)
      INTO either_winners
      FROM public.uhm_score_events e
      WHERE e.game_kind = 'either'
        AND e.source_id = r.id
        AND e.event_key IN ('majority', 'tie_bonus');
    END IF;
  END IF;

  g := NULL;
  IF r.kind = 'number' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'squares', feedback,
      'digits', guess,
      'name', COALESCE(user_name, 'بازیکن')
    ) ORDER BY created_at, id)
    INTO g
    FROM public.uhm_fun_guesses
    WHERE round_id = r.id;

    SELECT jsonb_build_object(
      'squares', feedback,
      'digits', guess,
      'name', COALESCE(user_name, 'بازیکن')
    )
    INTO best_g
    FROM public.uhm_fun_guesses
    WHERE round_id = r.id
      AND feedback <> 'GGGG'
      AND (feedback LIKE '%G%' OR feedback LIKE '%Y%')
    ORDER BY
      (4 - length(replace(feedback, 'G', ''))) * 3 + (4 - length(replace(feedback, 'Y', ''))) DESC,
      id DESC
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'score_version', CASE WHEN r.created_at >= (SELECT v2_since FROM public.uhm_score_config WHERE id) THEN 2 ELSE 1 END,
    'id', r.id,
    'chat_id', r.chat_id,
    'message_id', r.message_id,
    'kind', r.kind,
    'state', r.state,
    'is_golden', r.is_golden,
    'reveal_secs', secs_left,
    'summary_note', r.summary_note,
    'prompt', r.prompt,
    'options', r.options,
    'mask', mask,
    'guessed', r.guessed,
    'mistakes', r.mistakes,
    'winner_id', r.winner_id,
    'winner_name', CASE WHEN r.winner_id IS NOT NULL THEN public.uhm_decorated_name(r.chat_id, r.winner_id, r.winner_name) ELSE r.winner_name END,
    'counts', counts,
    'vote_count', vote_cnt,
    'correct_count', correct_cnt,
    'voters', voters,
    'quiz_winners', quiz_winners,
    'either_winners', either_winners,
    'word_helpers', word_helpers,
    'guesses', g,
    'best_guess', best_g,
    'answer', CASE WHEN r.state IN ('done', 'expired') AND r.kind IN ('quiz', 'number', 'word') THEN r.secret_answer ELSE NULL END,
    'expires_at', r.expires_at
  );
END;
$$;


ALTER FUNCTION "public"."uhm_fun_view"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_guide_claim"("p_chat" bigint, "p_target_version" integer DEFAULT 1, "p_force" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_group_guides%ROWTYPE;
BEGIN
  IF p_chat >= 0 THEN
    RETURN jsonb_build_object('should_send', false);
  END IF;

  INSERT INTO public.uhm_group_guides (chat_id, guide_version, is_pinned)
  VALUES (p_chat, 0, false)
  ON CONFLICT (chat_id) DO NOTHING;

  SELECT * INTO g FROM public.uhm_group_guides WHERE chat_id = p_chat FOR UPDATE;

  IF NOT p_force THEN
    IF g.guide_version >= p_target_version THEN
      RETURN jsonb_build_object('should_send', false, 'pinned_message_id', g.pinned_message_id);
    END IF;
    IF g.sending_until IS NOT NULL AND g.sending_until > now() THEN
      RETURN jsonb_build_object('should_send', false);
    END IF;
  END IF;

  UPDATE public.uhm_group_guides
  SET sending_until = now() + interval '2 minutes',
      updated_at = now()
  WHERE chat_id = p_chat;

  RETURN jsonb_build_object(
    'should_send', true,
    'chat_id', p_chat,
    'prev_message_id', g.pinned_message_id
  );
END;
$$;


ALTER FUNCTION "public"."uhm_guide_claim"("p_chat" bigint, "p_target_version" integer, "p_force" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_guide_complete"("p_chat" bigint, "p_message_id" bigint, "p_is_pinned" boolean, "p_version" integer DEFAULT 1) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE public.uhm_group_guides
  SET pinned_message_id = p_message_id,
      guide_version = p_version,
      is_pinned = p_is_pinned,
      sending_until = NULL,
      updated_at = now()
  WHERE chat_id = p_chat;

  IF p_message_id IS NOT NULL THEN
    DELETE FROM public.uhm_group_cleanup
    WHERE chat_id = p_chat AND message_id = p_message_id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."uhm_guide_complete"("p_chat" bigint, "p_message_id" bigint, "p_is_pinned" boolean, "p_version" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_guide_pending_auto"("p_target_version" integer DEFAULT 1) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  cid bigint;
BEGIN
  SELECT gg.chat_id
  INTO cid
  FROM public.uhm_group_guides gg
  WHERE gg.guide_version < p_target_version
    AND (gg.sending_until IS NULL OR gg.sending_until <= now())
  ORDER BY gg.chat_id
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF cid IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.uhm_group_guides
  SET sending_until = now() + interval '2 minutes',
      updated_at = now()
  WHERE chat_id = cid;

  RETURN jsonb_build_object('chat_id', cid);
END;
$$;


ALTER FUNCTION "public"."uhm_guide_pending_auto"("p_target_version" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_capture"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if new.user_id is null or new.chat_id>=0 or new.message_id<=0 or not exists(select 1 from public.uhm_idle_users where user_id=new.user_id) then return new;end if;insert into public.uhm_idle_groups(chat_id,user_id,last_at) values(new.chat_id,new.user_id,greatest(new.sent_at,new.received_at)) on conflict(chat_id,user_id) do update set last_at=greatest(public.uhm_idle_groups.last_at,excluded.last_at);if new.sent_at>clock_timestamp()-interval '47 hours' and new.sent_at<clock_timestamp()+interval '2 minutes' then insert into public.uhm_idle_messages(chat_id,message_id,user_id,sent_at) values(new.chat_id,new.message_id,new.user_id,new.sent_at) on conflict(chat_id,message_id) do nothing;end if;return new;exception when others then raise warning 'idle message capture failed';return new;end $$;


ALTER FUNCTION "public"."uhm_idle_capture"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_check"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare x public.uhm_idle_messages%rowtype;allowed boolean;begin select * into x from public.uhm_idle_messages where chat_id=p_chat and message_id=p_message and state='pending' and lease_id=p_lease and lease_until>clock_timestamp() for update;if not found then return false;end if;select coalesce(u.enabled and not g.permission_wait and (g.paused_until is null or g.paused_until<=clock_timestamp()) and (x.manual_requested or g.last_at<=clock_timestamp()-interval '15 minutes') and x.sent_at>clock_timestamp()-interval '47 hours',false) into allowed from public.uhm_idle_users u join public.uhm_idle_groups g on g.user_id=u.user_id and g.chat_id=p_chat where u.user_id=x.user_id;if not coalesce(allowed,false) then update public.uhm_idle_messages set lease_id=null,lease_until=null,updated_at=clock_timestamp() where chat_id=p_chat and message_id=p_message;return false;end if;return true;end $$;


ALTER FUNCTION "public"."uhm_idle_check"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_due"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select exists(select 1 from public.uhm_idle_messages m join public.uhm_idle_groups g on g.chat_id=m.chat_id and g.user_id=m.user_id join public.uhm_idle_users u on u.user_id=m.user_id and u.enabled where m.state='pending' and m.next_at<=now() and m.sent_at>now()-interval '47 hours' and (m.lease_until is null or m.lease_until<now()) and (g.paused_until is null or g.paused_until<=now()) and (m.manual_requested or g.last_at<=now()-interval '15 minutes')) $$;


ALTER FUNCTION "public"."uhm_idle_due"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text" DEFAULT NULL::"text", "p_retry_seconds" integer DEFAULT 300) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if p_deleted then update public.uhm_idle_messages set state='done',lease_id=null,lease_until=null,last_error=null,updated_at=clock_timestamp() where chat_id=p_chat and message_id=p_message and state='pending' and lease_id=p_lease;else update public.uhm_idle_messages set next_at=clock_timestamp()+make_interval(secs=>least(3600,greatest(60,coalesce(p_retry_seconds,300)))),last_error=left(coalesce(p_error,'failed'),120),lease_id=null,lease_until=null,updated_at=clock_timestamp() where chat_id=p_chat and message_id=p_message and state='pending' and lease_id=p_lease;end if;return found;end $$;


ALTER FUNCTION "public"."uhm_idle_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text", "p_retry_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_manual_confirm"("p_user" bigint, "p_request" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare r public.uhm_idle_manual_requests%rowtype;n int;begin select * into r from public.uhm_idle_manual_requests where id=p_request and user_id=p_user for update;if not found then return jsonb_build_object('error','not_found');end if;if r.confirmed_at is not null then return jsonb_build_object('count',r.queued_count,'already',true);end if;if r.expires_at<=clock_timestamp() then return jsonb_build_object('error','expired');end if;if not exists(select 1 from public.uhm_idle_users where user_id=p_user and enabled) then return jsonb_build_object('error','disabled');end if;update public.uhm_idle_messages m set manual_requested=true,next_at=least(m.next_at,clock_timestamp()),updated_at=clock_timestamp() from public.uhm_idle_manual_items i where i.request_id=r.id and m.chat_id=i.chat_id and m.message_id=i.message_id and m.user_id=p_user and m.chat_id=r.chat_id and m.state='pending' and m.sent_at>clock_timestamp()-interval '47 hours';get diagnostics n=row_count;update public.uhm_idle_groups set paused_until=null where user_id=p_user and chat_id=r.chat_id;update public.uhm_idle_manual_requests set confirmed_at=clock_timestamp(),queued_count=n where id=r.id;return jsonb_build_object('count',n,'already',false);end $$;


ALTER FUNCTION "public"."uhm_idle_manual_confirm"("p_user" bigint, "p_request" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_manual_groups"("p_user" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce(jsonb_agg(to_jsonb(x) order by x.last_at desc),'[]'::jsonb) from (select g.chat_id,g.last_at,coalesce((select a.chat_title from public.uhm_group_activity_messages a where a.user_id=p_user and a.chat_id=g.chat_id order by a.received_at desc limit 1),'گروه') title,count(m.message_id)::int pending from public.uhm_idle_groups g join public.uhm_idle_users u on u.user_id=g.user_id and u.enabled left join public.uhm_idle_messages m on m.chat_id=g.chat_id and m.user_id=g.user_id and m.state='pending' and m.sent_at>now()-interval '47 hours' where g.user_id=p_user group by g.chat_id,g.last_at having count(m.message_id)>0 order by g.last_at desc limit 200) x $$;


ALTER FUNCTION "public"."uhm_idle_manual_groups"("p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_manual_preview"("p_user" bigint, "p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare n int;cutoff bigint;req public.uhm_idle_manual_requests%rowtype;title text;begin if not exists(select 1 from public.uhm_idle_groups g join public.uhm_idle_users u on u.user_id=g.user_id and u.enabled where g.user_id=p_user and g.chat_id=p_chat) then return jsonb_build_object('error','not_found');end if;select count(*)::int,max(message_id) into n,cutoff from public.uhm_idle_messages where chat_id=p_chat and user_id=p_user and state='pending' and sent_at>clock_timestamp()-interval '47 hours';if n=0 then return jsonb_build_object('error','empty');end if;select chat_title into title from public.uhm_group_activity_messages where chat_id=p_chat and user_id=p_user order by received_at desc limit 1;insert into public.uhm_idle_manual_requests(user_id,chat_id,cutoff_message_id,preview_count) values(p_user,p_chat,cutoff,n) returning * into req;insert into public.uhm_idle_manual_items(request_id,chat_id,message_id) select req.id,chat_id,message_id from public.uhm_idle_messages where chat_id=p_chat and user_id=p_user and state='pending' and sent_at>clock_timestamp()-interval '47 hours';get diagnostics n=row_count;if n=0 then delete from public.uhm_idle_manual_requests where id=req.id;return jsonb_build_object('error','empty');end if;update public.uhm_idle_manual_requests set preview_count=n where id=req.id;return jsonb_build_object('id',req.id,'count',n,'title',coalesce(title,'گروه'),'expires_at',req.expires_at);end $$;


ALTER FUNCTION "public"."uhm_idle_manual_preview"("p_user" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_permission_failed"("p_chat" bigint, "p_user" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_idle_groups set paused_until=clock_timestamp()+interval '5 minutes',permission_wait=true,last_at=greatest(last_at,clock_timestamp()) where chat_id=p_chat and user_id=p_user;return found;end $$;


ALTER FUNCTION "public"."uhm_idle_permission_failed"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_permission_ok"("p_chat" bigint, "p_user" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare waiting boolean;begin select permission_wait into waiting from public.uhm_idle_groups where chat_id=p_chat and user_id=p_user for update;if not found then return false;end if;if waiting then update public.uhm_idle_groups set permission_wait=false,paused_until=null,last_at=greatest(last_at,clock_timestamp()) where chat_id=p_chat and user_id=p_user;return exists(select 1 from public.uhm_idle_messages where chat_id=p_chat and user_id=p_user and state='pending' and manual_requested);end if;return true;end $$;


ALTER FUNCTION "public"."uhm_idle_permission_ok"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_idle_messages" (
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "sent_at" timestamp with time zone NOT NULL,
    "state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "next_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "lease_id" "uuid",
    "lease_until" timestamp with time zone,
    "last_error" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "manual_requested" boolean DEFAULT false NOT NULL,
    CONSTRAINT "uhm_idle_messages_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_idle_messages_message_id_check" CHECK (("message_id" > 0)),
    CONSTRAINT "uhm_idle_messages_state_check" CHECK (("state" = ANY (ARRAY['pending'::"text", 'done'::"text", 'dead'::"text"])))
);


ALTER TABLE "public"."uhm_idle_messages" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_idle_take"("p_limit" integer DEFAULT 20) RETURNS SETOF "public"."uhm_idle_messages"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_idle_messages set state='dead',last_error='outside Telegram deletion window',lease_id=null,lease_until=null,updated_at=clock_timestamp() where state='pending' and sent_at<=clock_timestamp()-interval '47 hours' and (lease_until is null or lease_until<clock_timestamp());return query with c as (select m.chat_id,m.message_id from public.uhm_idle_messages m join public.uhm_idle_groups g on g.chat_id=m.chat_id and g.user_id=m.user_id join public.uhm_idle_users u on u.user_id=m.user_id and u.enabled where m.state='pending' and m.next_at<=clock_timestamp() and m.sent_at>clock_timestamp()-interval '47 hours' and (m.lease_until is null or m.lease_until<clock_timestamp()) and (g.paused_until is null or g.paused_until<=clock_timestamp()) and (m.manual_requested or g.last_at<=clock_timestamp()-interval '15 minutes') order by m.sent_at,m.chat_id,m.message_id for update of m skip locked limit least(greatest(coalesce(p_limit,20),1),30)) update public.uhm_idle_messages m set lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '3 minutes',attempts=m.attempts+1,updated_at=clock_timestamp() from c where m.chat_id=c.chat_id and m.message_id=c.message_id returning m.*;end $$;


ALTER FUNCTION "public"."uhm_idle_take"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_iran_week_start"("p_ref" timestamp with time zone DEFAULT "now"()) RETURNS timestamp with time zone
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT ((date_trunc('week', (((p_ref AT TIME ZONE 'Asia/Tehran')::date + 2))::timestamp)::date - 2)::timestamp AT TIME ZONE 'Asia/Tehran');
$$;


ALTER FUNCTION "public"."uhm_iran_week_start"("p_ref" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_leaderboard_view"("p_chat" bigint, "p_mode" "text" DEFAULT 'week'::"text", "p_user" bigint DEFAULT NULL::bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  w_start timestamptz := public.uhm_iran_week_start(now());
  w_end timestamptz := w_start + interval '7 days';
  prev_start timestamptz := w_start - interval '7 days';
  leaders jsonb;
  prev_leaders jsonb;
  last_champ jsonb := NULL;
  all_rows jsonb;
  me_row jsonb := NULL;
  above_row jsonb := NULL;
  pr public.uhm_player_progress%ROWTYPE;
  day_now date := (now() AT TIME ZONE 'Asia/Tehran')::date;
  hrs_left int;
BEGIN
  IF p_mode = 'all' THEN
    all_rows := public.uhm_window_standings(p_chat, NULL, NULL, 50);
  ELSE
    all_rows := public.uhm_window_standings(p_chat, w_start, NULL, 50);
  END IF;

  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
  INTO leaders
  FROM (
    SELECT x FROM jsonb_array_elements(all_rows) x LIMIT 10
  ) sub;

  prev_leaders := public.uhm_window_standings(p_chat, prev_start, w_start, 1);
  IF jsonb_array_length(prev_leaders) > 0 THEN
    last_champ := prev_leaders->0;
  END IF;

  IF p_user IS NOT NULL AND p_user > 0 THEN
    SELECT x INTO me_row
    FROM jsonb_array_elements(all_rows) x
    WHERE (x->>'user_id')::bigint = p_user
    LIMIT 1;

    IF me_row IS NOT NULL AND (me_row->>'rank')::int > 1 THEN
      SELECT x INTO above_row
      FROM jsonb_array_elements(all_rows) x
      WHERE (x->>'rank')::int = ((me_row->>'rank')::int - 1)
      LIMIT 1;
    END IF;

    SELECT * INTO pr
    FROM public.uhm_player_progress
    WHERE chat_id = p_chat AND user_id = p_user;
  END IF;

  hrs_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (w_end - now())) / 3600.0)::int);

  RETURN jsonb_build_object(
    'mode', CASE WHEN p_mode = 'all' THEN 'all' ELSE 'week' END,
    'leaders', leaders,
    'last_champion', last_champ,
    'hours_left', hrs_left,
    'me', CASE WHEN p_user IS NOT NULL AND p_user > 0 THEN jsonb_build_object(
      'rank', CASE WHEN me_row IS NOT NULL THEN (me_row->>'rank')::int ELSE NULL END,
      'total', CASE WHEN me_row IS NOT NULL THEN (me_row->>'total')::int ELSE 0 END,
      'above_name', CASE WHEN above_row IS NOT NULL THEN above_row->>'name' ELSE NULL END,
      'gap_to_above', CASE WHEN above_row IS NOT NULL AND me_row IS NOT NULL
                           THEN GREATEST(1, (above_row->>'total')::int - (me_row->>'total')::int + 1)
                           ELSE NULL END,
      'streak', COALESCE(pr.win_streak, 0),
      'best_streak', COALESCE(pr.best_streak, 0),
      'daily_kinds', CASE WHEN pr.daily_day = day_now THEN to_jsonb(pr.daily_kinds) ELSE '[]'::jsonb END,
      'daily_claimed', CASE WHEN pr.daily_day = day_now THEN pr.daily_claimed ELSE false END
    ) ELSE NULL END
  );
END;
$$;


ALTER FUNCTION "public"."uhm_leaderboard_view"("p_chat" bigint, "p_mode" "text", "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_mastermind_squares"("p_secret" "text", "p_guess" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  s_used boolean[] := ARRAY[false, false, false, false];
  res text[] := ARRAY['X', 'X', 'X', 'X'];
  i int;
  j int;
BEGIN
  FOR i IN 1..4 LOOP
    IF substr(p_secret, i, 1) = substr(p_guess, i, 1) THEN
      res[i] := 'G';
      s_used[i] := true;
    END IF;
  END LOOP;

  FOR i IN 1..4 LOOP
    IF res[i] <> 'G' THEN
      FOR j IN 1..4 LOOP
        IF NOT s_used[j] AND substr(p_secret, j, 1) = substr(p_guess, i, 1) THEN
          res[i] := 'Y';
          s_used[j] := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  RETURN array_to_string(res, '');
END;
$$;


ALTER FUNCTION "public"."uhm_mastermind_squares"("p_secret" "text", "p_guess" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_medal_profile"("p_chat" bigint, "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
with cutoff as (select v2_since from public.uhm_score_config where id),
 dooz_ranked as (select g.*,row_number() over(partition by least(g.x_user_id,g.o_user_id),greatest(g.x_user_id,g.o_user_id),(g.updated_at at time zone 'Asia/Tehran')::date order by g.updated_at,g.id) pair_day from public.uhm_dooz_games g where g.chat_id=p_chat and g.o_user_id is not null and g.status in ('won','draw')),
 dooz_wins as (select g.id,'dooz'::text kind,g.updated_at as event_time from dooz_ranked g cross join cutoff c left join public.uhm_score_dooz_awards a on a.game_id=g.id where g.winner_id=p_user and g.status='won' and g.finish_reason is null and length(replace(replace(g.board,'X',''),'O',''))<=4 and ((g.created_at<c.v2_since and g.pair_day<=5) or (g.created_at>=c.v2_since and a.eligible))),
 fun_wins as (select f.id,f.kind,f.created_at as event_time from public.uhm_fun_rounds f where f.chat_id=p_chat and f.winner_id=p_user and f.state='done' and f.kind in ('quiz','word','number')),
 chain_wins as (select r.id,'chain'::text kind,r.finished_at as event_time from public.uhm_chain_rounds r where r.chat_id=p_chat and r.state='done' and exists(select 1 from public.uhm_score_events e where e.game_kind='chain' and e.source_id=r.id and e.user_id=p_user and e.chat_id=p_chat) and exists(select 1 from jsonb_array_elements(coalesce(r.result->'scores','[]')) x where (x->>'user_id')::bigint=p_user and (x->>'winner')::boolean)),
 race_wins as (select -r.id id,'chain'::text kind,r.finished_at event_time from public.uhm_race_matches r where r.chat_id=p_chat and r.state='done' and exists(select 1 from public.uhm_score_events e where e.game_kind='chain' and e.source_id=-r.id and e.event_key='race' and e.user_id=p_user and e.chat_id=p_chat) and exists(select 1 from jsonb_array_elements(coalesce(r.result->'scores','[]')) x where (x->>'user_id')::bigint=p_user and (x->>'winner')::boolean)), wins as (select * from dooz_wins union all select * from fun_wins union all select * from chain_wins union all select * from race_wins),
 limited as (select *,row_number() over(partition by kind,(event_time at time zone 'Asia/Tehran')::date order by event_time,id) rn from wins),
 stats as (select kind,count(*)::int cnt from limited where rn<=case when kind='chain' then 3 else 5 end group by kind),
 catalog(kind,threshold,title,icon,sort) as (values ('dooz',1,'نخستین پیروزی دوز','🎯',1),('dooz',5,'استراتژیست','♟️',2),('dooz',15,'استاد دوز','🏆',3),('quiz',1,'اولین پاسخ درست','💡',4),('quiz',5,'دانای گروه','🧠',5),('quiz',15,'استاد دانستنی‌ها','👑',6),('word',1,'اولین کلمه','🔤',7),('word',5,'واژه‌یاب','📚',8),('word',15,'استاد واژه‌ها','✨',9),('number',1,'اولین عدد','🔢',10),('number',5,'عددشناس','🎲',11),('number',15,'استاد اعداد','💎',12),('chain',1,'اولین زنجیره','🔗',13),('chain',5,'زنجیره‌ساز','⚡',14),('chain',15,'فرمانروای واژه‌ها','🌟',15)),
 badges as (select c.*,coalesce(s.cnt,0) progress,coalesce(s.cnt,0)>=c.threshold unlocked from catalog c left join stats s using(kind))
 select jsonb_build_object('chat_id',p_chat,'user_id',p_user,'achievements',coalesce((select jsonb_agg(to_jsonb(b) order by sort) from badges b),'[]'::jsonb),'unlocked',coalesce((select count(*) from badges where unlocked),0),'total',15,'policy','حداکثر ۵ برد هر بازی در روز؛ زنجیره ۳ برد؛ دوز فقط برد معتبر و بدون تسلیم.')
$$;


ALTER FUNCTION "public"."uhm_medal_profile"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_number_end_cleanup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
begin
 if old.kind='number' and old.state='open' and new.state<>'open' then
   insert into public.uhm_group_cleanup(chat_id,message_id,kind,sent_at,due_at,next_at)
     select chat_id,message_id,'command',sent_at,now(),now() from public.uhm_number_messages where round_id=new.id
     on conflict(chat_id,message_id) do update set due_at=now(),next_at=now() where uhm_group_cleanup.state='pending';
   update public.uhm_group_cleanup set due_at=now()+interval '5 minutes',next_at=now()+interval '5 minutes' where chat_id=new.chat_id and message_id=new.message_id and state='pending';
 end if;
 return new;
end $$;


ALTER FUNCTION "public"."uhm_number_end_cleanup"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_number_message_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text", "p_message" bigint, "p_sent_at" timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$
declare r public.uhm_fun_rounds%rowtype; result jsonb;
begin
 if p_chat>=0 or p_user<=0 or p_message<=0 or p_guess is null or p_guess !~ '^[0-9]{4}$' or p_sent_at is null or p_sent_at>now()+interval '2 minutes' or p_sent_at<now()-interval '47 hours' then return jsonb_build_object('error','invalid'); end if;
 select * into r from public.uhm_fun_rounds where chat_id=p_chat and kind='number' and state='open' and message_id is not null for update;
 if not found then return jsonb_build_object('error','not_found'); end if;
 insert into public.uhm_number_messages(round_id,chat_id,message_id,sent_at) values(r.id,p_chat,p_message,p_sent_at) on conflict do nothing;
 if not found then return jsonb_build_object('error','duplicate'); end if;
 result:=public.uhm_fun_guess(r.id,p_chat,r.message_id,p_user,p_name,p_guess);
 return result || jsonb_build_object('message_id',r.message_id,'round_id',r.id);
end $_$;


ALTER FUNCTION "public"."uhm_number_message_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text", "p_message" bigint, "p_sent_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_on_expired"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if old.status='pending' and new.status='expired' then insert into public.uhm_notification_outbox(booking_id,event,recipient_id,recipient_type) values(new.id,'expired',new.user_id,'customer') on conflict do nothing; insert into public.uhm_notification_outbox(booking_id,event,recipient_id,recipient_type) select new.id,'expired',user_id,'admin' from public.uhm_notification_admins on conflict do nothing; end if; return new; end $$;


ALTER FUNCTION "public"."uhm_on_expired"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_process_engagement"("p_chat" bigint, "p_game_kind" "text", "p_source_id" bigint, "p_winner_id" bigint, "p_winner_name" "text", "p_loser_ids" bigint[], "p_participants" "jsonb", "p_prev_weekly" "jsonb") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  day_now date := (now() AT TIME ZONE 'Asia/Tehran')::date;
  w_start timestamptz := public.uhm_iran_week_start(now());
  notes text[] := ARRAY[]::text[];
  part jsonb;
  uid bigint;
  uname text;
  pr public.uhm_player_progress%ROWTYPE;
  new_kinds text[];
  daily_pts int;
  hot_loser_id bigint;
  hot_loser_name text;
  hot_loser_streak int := 0;
  new_winner_streak int := 0;
  mp jsonb;
  now_unlocked int;
  prev_unlocked int;
  newly_won_titles text[];
  medal_bonus int;
  new_weekly jsonb;
  old_rk int;
  new_rk int;
  passed_name text;
BEGIN
  IF p_chat >= 0 THEN
    RETURN NULL;
  END IF;

  IF p_participants IS NOT NULL AND jsonb_typeof(p_participants) = 'array' THEN
    FOR part IN SELECT * FROM jsonb_array_elements(p_participants) LOOP
      uid := NULLIF(part->>'user_id', '')::bigint;
      uname := LEFT(COALESCE(NULLIF(trim(part->>'name'), ''), 'بازیکن'), 80);
      IF uid IS NULL OR uid <= 0 THEN CONTINUE; END IF;

      PERFORM pg_advisory_xact_lock(hashtextextended('prog:' || p_chat || ':' || uid, 0));

      INSERT INTO public.uhm_player_progress (chat_id, user_id, user_name, unlocked_medals)
      VALUES (p_chat, uid, uname, 0)
      ON CONFLICT (chat_id, user_id) DO UPDATE
        SET user_name = EXCLUDED.user_name,
            updated_at = now();

      SELECT * INTO pr FROM public.uhm_player_progress
      WHERE chat_id = p_chat AND user_id = uid
      FOR UPDATE;

      IF pr.daily_day IS DISTINCT FROM day_now THEN
        new_kinds := ARRAY[p_game_kind];
        UPDATE public.uhm_player_progress
        SET daily_day = day_now,
            daily_kinds = new_kinds,
            daily_claimed = false,
            updated_at = now()
        WHERE chat_id = p_chat AND user_id = uid;
      ELSE
        IF NOT (p_game_kind = ANY(pr.daily_kinds)) THEN
          new_kinds := array_append(pr.daily_kinds, p_game_kind);
        ELSE
          new_kinds := pr.daily_kinds;
        END IF;

        IF cardinality(new_kinds) >= 3 AND NOT pr.daily_claimed THEN
          daily_pts := 6;
          UPDATE public.uhm_player_progress
          SET daily_kinds = new_kinds,
              daily_claimed = true,
              updated_at = now()
          WHERE chat_id = p_chat AND user_id = uid;

          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (
            p_chat,
            uid,
            uname,
            'bonus',
            (extract(epoch FROM day_now::timestamp)::bigint / 86400),
            'daily3:' || day_now::text,
            daily_pts
          )
          ON CONFLICT DO NOTHING;

          IF found THEN
            notes := array_append(notes, format('🎯 ۳ بازیِ امروز %s کامل شد (+%s امتیاز روزانه)', uname, daily_pts));
          END IF;
        ELSE
          UPDATE public.uhm_player_progress
          SET daily_kinds = new_kinds,
              updated_at = now()
          WHERE chat_id = p_chat AND user_id = uid;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF p_winner_id IS NOT NULL AND p_winner_id > 0 THEN
    uname := LEFT(COALESCE(NULLIF(trim(p_winner_name), ''), 'بازیکن'), 80);

    IF p_loser_ids IS NOT NULL AND cardinality(p_loser_ids) > 0 THEN
      SELECT user_id, user_name, win_streak
      INTO hot_loser_id, hot_loser_name, hot_loser_streak
      FROM public.uhm_player_progress
      WHERE chat_id = p_chat
        AND user_id = ANY(p_loser_ids)
        AND user_id <> p_winner_id
        AND win_streak >= 3
      ORDER BY win_streak DESC, updated_at DESC
      LIMIT 1;

      UPDATE public.uhm_player_progress
      SET win_streak = 0,
          updated_at = now()
      WHERE chat_id = p_chat
        AND user_id = ANY(p_loser_ids)
        AND user_id <> p_winner_id
        AND win_streak > 0;

      IF hot_loser_id IS NOT NULL AND hot_loser_streak >= 3 THEN
        IF p_game_kind = 'duel' THEN
          notes := array_append(notes, format('⚡ نوار %s برد پیاپیِ %s تو این دوئل شکسته شد!', hot_loser_streak, hot_loser_name));
        ELSE
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (p_chat, p_winner_id, uname, 'bonus', p_source_id, 'bounty:' || p_game_kind, 4)
          ON CONFLICT DO NOTHING;
          IF found THEN
            notes := array_append(notes, format('⚡ نوار %s بردِ %s قطع شد (+۴ امتیاز شکار رکورد)', hot_loser_streak, hot_loser_name));
          END IF;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.uhm_player_progress (chat_id, user_id, user_name, win_streak, best_streak, last_win_at, unlocked_medals)
    VALUES (p_chat, p_winner_id, uname, 1, 1, now(), 0)
    ON CONFLICT (chat_id, user_id) DO UPDATE
      SET user_name = EXCLUDED.user_name,
          win_streak = public.uhm_player_progress.win_streak + 1,
          best_streak = GREATEST(public.uhm_player_progress.best_streak, public.uhm_player_progress.win_streak + 1),
          last_win_at = now(),
          updated_at = now()
    RETURNING win_streak, unlocked_medals INTO new_winner_streak, prev_unlocked;

    IF new_winner_streak = 2 THEN
      notes := array_append(notes, format('🔥 %s دو دست پشت‌سرهم برد!', uname));
    ELSIF new_winner_streak >= 3 THEN
      notes := array_append(notes, format('🔥 %s رو نوار %s برد پیاپیه!', uname, new_winner_streak));
    END IF;

    mp := public.uhm_medal_profile(p_chat, p_winner_id);
    now_unlocked := COALESCE((mp->>'unlocked')::int, 0);
    IF now_unlocked > COALESCE(prev_unlocked, 0) THEN
      medal_bonus := (now_unlocked - COALESCE(prev_unlocked, 0)) * 5;
      UPDATE public.uhm_player_progress
      SET unlocked_medals = now_unlocked,
          updated_at = now()
      WHERE chat_id = p_chat AND user_id = p_winner_id;

      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_winner_id, uname, 'medal', now_unlocked, 'medal_level:' || now_unlocked::text, medal_bonus)
      ON CONFLICT DO NOTHING;

      SELECT array_agg(x->>'title')
      INTO newly_won_titles
      FROM (
        SELECT x
        FROM jsonb_array_elements(COALESCE(mp->'achievements', '[]'::jsonb)) x
        WHERE (x->>'unlocked')::boolean
        ORDER BY (x->>'threshold')::int DESC, (x->>'sort')::int DESC
        LIMIT GREATEST(1, now_unlocked - COALESCE(prev_unlocked, 0))
      ) sub;

      IF newly_won_titles IS NOT NULL AND cardinality(newly_won_titles) > 0 THEN
        notes := array_append(notes, format('🏅 مدال «%s» برای %s باز شد (+%s امتیاز)', array_to_string(newly_won_titles, '، '), uname, medal_bonus));
      END IF;
    END IF;

    IF p_prev_weekly IS NOT NULL AND jsonb_typeof(p_prev_weekly) = 'array' THEN
      new_weekly := public.uhm_window_standings(p_chat, w_start, NULL, 10);

      SELECT (x->>'rank')::int INTO old_rk
      FROM jsonb_array_elements(p_prev_weekly) x
      WHERE (x->>'user_id')::bigint = p_winner_id
      LIMIT 1;

      SELECT (x->>'rank')::int INTO new_rk
      FROM jsonb_array_elements(new_weekly) x
      WHERE (x->>'user_id')::bigint = p_winner_id
      LIMIT 1;

      IF new_rk IS NOT NULL AND new_rk <= 5 AND (old_rk IS NULL OR new_rk < old_rk) THEN
        SELECT (x->>'name') INTO passed_name
        FROM jsonb_array_elements(p_prev_weekly) x
        WHERE (x->>'rank')::int = new_rk
          AND (x->>'user_id')::bigint <> p_winner_id
        LIMIT 1;

        IF passed_name IS NOT NULL THEN
          IF new_rk = 1 THEN
            notes := array_append(notes, format('👑 %s زد جلوتر از %s و رفت صدر جدول این هفته!', uname, passed_name));
          ELSE
            notes := array_append(notes, format('↑ %s تو جدول هفته رد شد از %s و رفت رتبهٔ %s', uname, passed_name, new_rk));
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  IF cardinality(notes) = 0 THEN
    RETURN NULL;
  END IF;
  RETURN array_to_string(notes, E'\n');
END;
$$;


ALTER FUNCTION "public"."uhm_process_engagement"("p_chat" bigint, "p_game_kind" "text", "p_source_id" bigint, "p_winner_id" bigint, "p_winner_name" "text", "p_loser_ids" bigint[], "p_participants" "jsonb", "p_prev_weekly" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_abort_unattached"("p_id" bigint, "p_chat" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_race_matches set state='cancelled',finished_at=clock_timestamp(),finish_reason='delivery_failed',revision=revision+1 where id=p_id and chat_id=p_chat and state='lobby' and board_id is null;if found then perform public.uhm_race_queue(p_id);return true;end if;return false;end $$;


ALTER FUNCTION "public"."uhm_race_abort_unattached"("p_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_active"("p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select public.uhm_race_view(id,chat_id) from public.uhm_race_matches where chat_id=p_chat and state in ('lobby','playing') order by id desc limit 1 $$;


ALTER FUNCTION "public"."uhm_race_active"("p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_advance"("p_id" bigint, "p_letter" "text", "p_user" bigint, "p_name" "text", "p_word" "text", "p_msg" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  p record;
  maxwins int;
  ties int;
  used int;
  raw_pts int;
  pts int;
  mult int;
  daily_cap int;
  scores jsonb := '[]'::jsonb;
  winner boolean;
  ts timestamptz;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  sole_winner_id bigint := NULL;
  sole_winner_name text := NULL;
  loser_ids bigint[] := ARRAY[]::bigint[];
  participants jsonb := '[]'::jsonb;
  eng_note text;
BEGIN
  SELECT * INTO g FROM public.uhm_race_matches WHERE id = p_id FOR UPDATE;
  IF NOT found OR g.state <> 'playing' THEN
    RETURN jsonb_build_object('error', 'not_playing');
  END IF;
  IF g.deadline IS NULL OR p_letter <> g.letters[g.stage] THEN
    RETURN jsonb_build_object('error', 'not_started');
  END IF;

  INSERT INTO public.uhm_race_stages (match_id, stage, letter, winner_id, winner_name, word, message_id)
  VALUES (g.id, g.stage, p_letter, p_user, p_name, p_word, p_msg)
  ON CONFLICT DO NOTHING;

  IF NOT found THEN
    RETURN jsonb_build_object('error', 'duplicate');
  END IF;

  IF g.stage = 5 THEN
    ts := clock_timestamp();
    mult := CASE WHEN g.is_golden THEN 2 ELSE 1 END;
    daily_cap := CASE WHEN g.is_golden THEN 18 ELSE 12 END;
    prev_weekly := public.uhm_window_standings(g.chat_id, w_start, NULL, 10);

    SELECT COALESCE(MAX(n), 0) INTO maxwins
    FROM (
      SELECT COUNT(*)::int AS n
      FROM public.uhm_race_stages
      WHERE match_id = g.id AND winner_id IS NOT NULL
      GROUP BY winner_id
    ) q;

    SELECT COUNT(*) INTO ties
    FROM (
      SELECT winner_id
      FROM public.uhm_race_stages
      WHERE match_id = g.id AND winner_id IS NOT NULL
      GROUP BY winner_id
      HAVING COUNT(*) = maxwins
    ) q;

    FOR p IN
      SELECT
        pl.user_id,
        pl.user_name,
        (SELECT COUNT(*)::int FROM public.uhm_race_stages s WHERE s.match_id = g.id AND s.winner_id = pl.user_id) AS wins
      FROM public.uhm_race_players pl
      WHERE pl.match_id = g.id
      ORDER BY pl.user_id
    LOOP
      participants := participants || jsonb_build_array(jsonb_build_object('user_id', p.user_id, 'name', p.user_name));

      PERFORM pg_advisory_xact_lock(hashtextextended('chain:' || g.chat_id || ':' || p.user_id || ':' || (ts AT TIME ZONE 'Asia/Tehran')::date::text, 0));

      SELECT COALESCE(SUM(points), 0)::int INTO used
      FROM public.uhm_score_events
      WHERE game_kind = 'chain'
        AND chat_id = g.chat_id
        AND user_id = p.user_id
        AND (occurred_at AT TIME ZONE 'Asia/Tehran')::date = (ts AT TIME ZONE 'Asia/Tehran')::date;

      winner := (p.wins > 0 AND p.wins = maxwins AND ties = 1);
      IF winner THEN
        sole_winner_id := p.user_id;
        sole_winner_name := p.user_name;
      ELSE
        loser_ids := array_append(loser_ids, p.user_id);
      END IF;

      raw_pts := (p.wins + CASE WHEN winner THEN 3 ELSE 0 END) * mult;
      pts := GREATEST(0, LEAST(raw_pts, daily_cap - used));

      IF pts > 0 THEN
        INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points, occurred_at)
        VALUES (g.chat_id, p.user_id, p.user_name, 'chain', -g.id, 'race', pts, ts)
        ON CONFLICT DO NOTHING;
      END IF;

      scores := scores || jsonb_build_array(jsonb_build_object(
        'user_id', p.user_id,
        'name', p.user_name,
        'round_wins', p.wins,
        'points', pts,
        'winner', winner
      ));
    END LOOP;

    UPDATE public.uhm_race_matches
    SET state = 'done',
        deadline = NULL,
        finished_at = ts,
        finish_reason = 'complete',
        result = jsonb_build_object(
          'scores', scores,
          'stages', 5,
          'is_golden', g.is_golden
        ),
        revision = revision + 1
    WHERE id = g.id;

    eng_note := public.uhm_process_engagement(
      g.chat_id, 'chain', -g.id,
      sole_winner_id, sole_winner_name,
      loser_ids, participants, prev_weekly
    );

    IF eng_note IS NOT NULL THEN
      UPDATE public.uhm_race_matches
      SET summary_note = eng_note,
          result = result || jsonb_build_object('summary_note', eng_note)
      WHERE id = g.id;
    END IF;
  ELSE
    UPDATE public.uhm_race_matches
    SET stage = stage + 1,
        deadline = NULL,
        stage_prompt_id = NULL,
        revision = revision + 1
    WHERE id = g.id;
  END IF;

  RETURN public.uhm_race_view(g.id, g.chat_id);
END;
$$;


ALTER FUNCTION "public"."uhm_race_advance"("p_id" bigint, "p_letter" "text", "p_user" bigint, "p_name" "text", "p_word" "text", "p_msg" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_announce_ack"("p_id" bigint, "p_chat" bigint, "p_stage" integer, "p_prompt" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_race_matches set deadline=clock_timestamp()+interval '15 seconds',stage_prompt_id=p_prompt,revision=revision+1 where id=p_id and chat_id=p_chat and state='playing' and stage=p_stage and deadline is null and p_prompt>0;return found;end $$;


ALTER FUNCTION "public"."uhm_race_announce_ack"("p_id" bigint, "p_chat" bigint, "p_stage" integer, "p_prompt" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_race_matches set board_id=p_board where id=p_id and chat_id=p_chat and state='lobby' and board_id is null and p_board>0;return found;end $$;


ALTER FUNCTION "public"."uhm_race_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_create"("p_chat" bigint, "p_user" bigint, "p_name" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
BEGIN
  IF p_chat IS NULL OR p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('race-create:' || p_chat, 0));

  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds WHERE chat_id = p_chat AND state = 'open') THEN
    RETURN jsonb_build_object('error', 'old_game_open');
  END IF;

  SELECT * INTO g
  FROM public.uhm_race_matches
  WHERE chat_id = p_chat AND state IN ('lobby', 'playing')
  FOR UPDATE;

  IF found THEN
    RETURN jsonb_build_object('error', 'already_open', 'id', g.id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.uhm_race_matches
    WHERE chat_id = p_chat AND created_at > clock_timestamp() - interval '6 seconds'
  ) THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  INSERT INTO public.uhm_race_matches (chat_id, owner_id, is_golden)
  VALUES (p_chat, p_user, (random() < 0.18))
  RETURNING * INTO g;

  INSERT INTO public.uhm_race_players (match_id, user_id, user_name, ready)
  VALUES (g.id, p_user, LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), true);

  RETURN public.uhm_race_view(g.id, p_chat);
END;
$$;


ALTER FUNCTION "public"."uhm_race_create"("p_chat" bigint, "p_user" bigint, "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_expire"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  ended bigint[] := '{}';
  advanced bigint[] := '{}';
  started bigint[] := '{}';
  n_ready int;
  chosen text[];
BEGIN
  FOR g IN
    SELECT *
    FROM public.uhm_race_matches
    WHERE state = 'lobby'
      AND board_id IS NOT NULL
      AND auto_start_at IS NOT NULL
      AND auto_start_at <= clock_timestamp()
      AND lobby_deadline > clock_timestamp()
    ORDER BY auto_start_at
    FOR UPDATE SKIP LOCKED
    LIMIT 50
  LOOP
    SELECT COUNT(*) INTO n_ready FROM public.uhm_race_players WHERE match_id = g.id AND ready;
    IF n_ready >= 2 THEN
      SELECT array_agg(letter) INTO chosen
      FROM (
        SELECT unnest(ARRAY['ا','ب','پ','ت','ج','چ','د','ر','س','ش','ف','ک','گ','ل','م','ن','و','ه','ی']) AS letter
        ORDER BY random()
        LIMIT 5
      ) x;

      UPDATE public.uhm_race_matches
      SET state = 'playing',
          started_at = clock_timestamp(),
          stage = 1,
          letters = chosen,
          deadline = NULL,
          stage_prompt_id = NULL,
          auto_start_at = NULL,
          revision = revision + 1
      WHERE id = g.id;
      started := array_append(started, g.id);
    END IF;
  END LOOP;

  FOR g IN
    SELECT *
    FROM public.uhm_race_matches
    WHERE (state = 'lobby' AND lobby_deadline <= clock_timestamp())
       OR (state = 'playing' AND deadline IS NOT NULL AND deadline <= clock_timestamp())
    ORDER BY COALESCE(deadline, lobby_deadline)
    FOR UPDATE SKIP LOCKED
    LIMIT 100
  LOOP
    IF g.state = 'lobby' THEN
      UPDATE public.uhm_race_matches
      SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'lobby_timeout', revision = revision + 1
      WHERE id = g.id;
      ended := array_append(ended, g.id);
    ELSIF g.deadline <= clock_timestamp() THEN
      PERFORM public.uhm_race_advance(g.id, g.letters[g.stage], NULL, NULL, NULL, NULL);
      advanced := array_append(advanced, g.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'started', to_jsonb(started),
    'cancelled', to_jsonb(ended),
    'advanced', to_jsonb(advanced)
  );
END;
$$;


ALTER FUNCTION "public"."uhm_race_expire"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_feedback_allowed"("p_id" bigint, "p_user" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if p_user is null or p_user<=0 or not exists(select 1 from public.uhm_race_matches where id=p_id and state='playing') then return false;end if;insert into public.uhm_race_feedback(match_id,user_id,last_at) values(p_id,p_user,clock_timestamp()) on conflict(match_id,user_id) do update set last_at=clock_timestamp() where public.uhm_race_feedback.last_at<=clock_timestamp()-interval '4 seconds';return found;end $$;


ALTER FUNCTION "public"."uhm_race_feedback_allowed"("p_id" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$ declare g public.uhm_race_matches%rowtype;w text;begin select * into g from public.uhm_race_matches where chat_id=p_chat and state='playing' for update;if not found then return jsonb_build_object('error','not_found');end if;if not exists(select 1 from public.uhm_race_players where match_id=g.id and user_id=p_user and ready) then return jsonb_build_object('error','not_player');end if;if g.deadline is null then return jsonb_build_object('error','wait');end if;if p_msg is null or p_msg<=g.stage_prompt_id then return jsonb_build_object('error','stale');end if;if g.deadline<=clock_timestamp() then perform public.uhm_race_advance(g.id,g.letters[g.stage],null,null,null,null);return jsonb_build_object('error','late','id',g.id);end if;w:=public.uhm_chain_normalize(p_word);if w is null or char_length(w)>40 or char_length(replace(w,'‌',''))<2 or w !~ '^[ء-غف-يپچژکگی‌]+$' or not exists(select 1 from public.uhm_chain_dictionary where word=w) then return jsonb_build_object('error','not_in_dictionary','id',g.id);end if;if translate(left(w,1),'آأإءئؤ','اااایو')<>translate(g.letters[g.stage],'آأإءئؤ','اااایو') then return jsonb_build_object('error','wrong_letter','letter',g.letters[g.stage],'id',g.id);end if;return public.uhm_race_advance(g.id,g.letters[g.stage],p_user,left(coalesce(nullif(trim(p_name),''),'بازیکن'),80),w,p_msg);end $_$;


ALTER FUNCTION "public"."uhm_race_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_lobby"("p_id" bigint, "p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_action" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
  n int;
  unready int;
  chosen text[];
  clean_n text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
BEGIN
  SELECT * INTO g
  FROM public.uhm_race_matches
  WHERE id = p_id AND chat_id = p_chat AND board_id = p_board
  FOR UPDATE;

  IF NOT found THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF g.state <> 'lobby' THEN RETURN jsonb_build_object('error', 'closed'); END IF;
  IF g.lobby_deadline <= clock_timestamp() THEN
    UPDATE public.uhm_race_matches
    SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'lobby_timeout', revision = revision + 1
    WHERE id = p_id;
    RETURN jsonb_build_object('error', 'expired');
  END IF;
  IF p_user IS NULL OR p_user <= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;

  IF p_action IN ('join', 'ready') THEN
    SELECT COUNT(*) INTO n FROM public.uhm_race_players WHERE match_id = p_id;
    IF n >= 20 AND NOT EXISTS (SELECT 1 FROM public.uhm_race_players WHERE match_id = p_id AND user_id = p_user) THEN
      RETURN jsonb_build_object('error', 'full');
    END IF;

    INSERT INTO public.uhm_race_players (match_id, user_id, user_name, ready)
    VALUES (p_id, p_user, clean_n, true)
    ON CONFLICT (match_id, user_id) DO UPDATE
      SET ready = true,
          user_name = EXCLUDED.user_name;

    SELECT COUNT(*) INTO n FROM public.uhm_race_players WHERE match_id = p_id AND ready;
    IF n >= 2 AND g.auto_start_at IS NULL THEN
      UPDATE public.uhm_race_matches
      SET auto_start_at = LEAST(g.lobby_deadline, clock_timestamp() + interval '25 seconds')
      WHERE id = p_id;
    END IF;

  ELSIF p_action = 'start' THEN
    SELECT COUNT(*), COUNT(*) FILTER (WHERE NOT ready)
    INTO n, unready
    FROM public.uhm_race_players
    WHERE match_id = p_id;

    IF n < 2 THEN RETURN jsonb_build_object('error', 'need_two'); END IF;

    IF p_user <> g.owner_id THEN
      IF NOT EXISTS (SELECT 1 FROM public.uhm_race_players WHERE match_id = p_id AND user_id = p_user)
         OR g.created_at > clock_timestamp() - interval '20 seconds' THEN
        RETURN jsonb_build_object('error', 'owner_only');
      END IF;
    END IF;

    IF unready > 0 THEN
      UPDATE public.uhm_race_players SET ready = true WHERE match_id = p_id;
    END IF;

    SELECT array_agg(letter) INTO chosen
    FROM (
      SELECT unnest(ARRAY['ا','ب','پ','ت','ج','چ','د','ر','س','ش','ف','ک','گ','ل','م','ن','و','ه','ی']) AS letter
      ORDER BY random()
      LIMIT 5
    ) x;

    UPDATE public.uhm_race_matches
    SET state = 'playing',
        started_at = clock_timestamp(),
        stage = 1,
        letters = chosen,
        deadline = NULL,
        stage_prompt_id = NULL,
        auto_start_at = NULL,
        revision = revision + 1
    WHERE id = p_id;

  ELSIF p_action = 'cancel' THEN
    IF p_user <> g.owner_id THEN RETURN jsonb_build_object('error', 'owner_only'); END IF;
    UPDATE public.uhm_race_matches
    SET state = 'cancelled', finished_at = clock_timestamp(), finish_reason = 'cancelled', revision = revision + 1
    WHERE id = p_id;
  ELSE
    RETURN jsonb_build_object('error', 'invalid');
  END IF;

  UPDATE public.uhm_race_matches SET revision = revision + 1 WHERE id = p_id;
  RETURN public.uhm_race_view(p_id, p_chat);
END;
$$;


ALTER FUNCTION "public"."uhm_race_lobby"("p_id" bigint, "p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_action" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_pending"() RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select coalesce(jsonb_agg(jsonb_build_object('id',id,'chat_id',chat_id,'state',state)),'[]'::jsonb) from (select id,chat_id,state from public.uhm_race_matches where (state='playing' and deadline is null and (prompt_lease_until is null or prompt_lease_until<now())) or (state in ('done','cancelled') and result_published_at is null and board_id is not null and (result_lease_until is null or result_lease_until<now())) order by id limit 100) x $$;


ALTER FUNCTION "public"."uhm_race_pending"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_prompt_claim"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_race_matches%rowtype;begin update public.uhm_race_matches set prompt_lease=gen_random_uuid(),prompt_lease_until=clock_timestamp()+interval '30 seconds' where id=p_id and state='playing' and deadline is null and (prompt_lease_until is null or prompt_lease_until<clock_timestamp()) returning * into g;if not found then return null;end if;return public.uhm_race_view(g.id,g.chat_id)||jsonb_build_object('lease_id',g.prompt_lease);end $$;


ALTER FUNCTION "public"."uhm_race_prompt_claim"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_prompt_complete"("p_id" bigint, "p_stage" integer, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_race_matches%rowtype;begin if p_message<=0 or p_sent_at is null or p_sent_at>clock_timestamp()+interval '2 minutes' or p_sent_at<clock_timestamp()-interval '47 hours' then return false;end if;update public.uhm_race_matches set deadline=clock_timestamp()+interval '15 seconds',stage_prompt_id=p_message,prompt_lease=null,prompt_lease_until=null,revision=revision+1 where id=p_id and state='playing' and stage=p_stage and deadline is null and prompt_lease=p_lease returning * into g;if not found then return false;end if;perform public.uhm_race_track(g.id,g.chat_id,p_message,p_sent_at,'bot');return true;end $$;


ALTER FUNCTION "public"."uhm_race_prompt_complete"("p_id" bigint, "p_stage" integer, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_prompt_release"("p_id" bigint, "p_lease" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_race_matches set prompt_lease=null,prompt_lease_until=null where id=p_id and prompt_lease=p_lease;return found;end $$;


ALTER FUNCTION "public"."uhm_race_prompt_release"("p_id" bigint, "p_lease" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_queue"("p_id" bigint) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare n int;begin insert into public.uhm_group_cleanup as q(chat_id,message_id,kind,sent_at,due_at,next_at) select m.chat_id,m.message_id,case when m.kind='command' then 'command' else 'bot' end,m.sent_at,clock_timestamp(),clock_timestamp() from public.uhm_race_messages m join public.uhm_race_matches g on g.id=m.match_id and g.chat_id=m.chat_id where g.id=p_id and g.state in ('done','cancelled') and m.message_id is distinct from g.result_message_id and m.sent_at>clock_timestamp()-interval '47 hours' on conflict(chat_id,message_id) do update set due_at=least(q.due_at,clock_timestamp()),next_at=case when q.lease_until>clock_timestamp() then q.next_at else least(q.next_at,clock_timestamp()) end where q.state='pending';get diagnostics n=row_count;return n;end $$;


ALTER FUNCTION "public"."uhm_race_queue"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_result_claim"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_race_matches%rowtype;begin update public.uhm_race_matches set result_lease=gen_random_uuid(),result_lease_until=clock_timestamp()+interval '60 seconds' where id=p_id and state in ('done','cancelled') and board_id is not null and result_published_at is null and (result_lease_until is null or result_lease_until<clock_timestamp()) returning * into g;if not found then return null;end if;return public.uhm_race_view(g.id,g.chat_id)||jsonb_build_object('lease_id',g.result_lease);end $$;


ALTER FUNCTION "public"."uhm_race_result_claim"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  g public.uhm_race_matches%ROWTYPE;
BEGIN
  IF p_message <= 0 OR p_sent_at IS NULL OR p_sent_at > clock_timestamp() + interval '2 minutes' OR p_sent_at < clock_timestamp() - interval '47 hours' THEN
    RETURN false;
  END IF;

  UPDATE public.uhm_race_matches
  SET result_message_id = p_message,
      result_published_at = clock_timestamp(),
      result_lease = NULL,
      result_lease_until = NULL
  WHERE id = p_id
    AND state IN ('done', 'cancelled')
    AND result_published_at IS NULL
    AND result_lease = p_lease
  RETURNING * INTO g;

  IF NOT found THEN RETURN false; END IF;

  DELETE FROM public.uhm_race_messages WHERE chat_id = g.chat_id AND message_id = p_message;
  PERFORM public.uhm_cleanup_enqueue(g.chat_id, p_message, p_sent_at, 'bot');
  PERFORM public.uhm_cleanup_extend(g.chat_id, p_message, 15);
  PERFORM public.uhm_race_queue(g.id);
  RETURN true;
END;
$$;


ALTER FUNCTION "public"."uhm_race_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_result_release"("p_id" bigint, "p_lease" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_race_matches set result_lease=null,result_lease_until=null where id=p_id and result_lease=p_lease;return found;end $$;


ALTER FUNCTION "public"."uhm_race_result_release"("p_id" bigint, "p_lease" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_track"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare g public.uhm_race_matches%rowtype;begin if p_chat>=0 or p_message<=0 or p_kind not in ('bot','command','user') or p_sent_at is null or p_sent_at>clock_timestamp()+interval '2 minutes' or p_sent_at<clock_timestamp()-interval '47 hours' then return false;end if;select * into g from public.uhm_race_matches where id=p_id and chat_id=p_chat for update;if not found or g.result_message_id=p_message then return false;end if;insert into public.uhm_race_messages values(p_id,p_chat,p_message,p_sent_at,p_kind) on conflict do nothing;if g.state in ('done','cancelled') then insert into public.uhm_group_cleanup as q(chat_id,message_id,kind,sent_at,due_at,next_at) values(p_chat,p_message,case when p_kind='command' then 'command' else 'bot' end,p_sent_at,clock_timestamp(),clock_timestamp()) on conflict(chat_id,message_id) do update set due_at=least(q.due_at,clock_timestamp()),next_at=case when q.lease_until>clock_timestamp() then q.next_at else least(q.next_at,clock_timestamp()) end where q.state='pending';end if;return true;end $$;


ALTER FUNCTION "public"."uhm_race_track"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_race_view"("p_id" bigint, "p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ select to_jsonb(m)||jsonb_build_object('players',coalesce((select jsonb_agg(to_jsonb(p) order by p.joined_at,p.user_id) from (select user_id,user_name,ready,joined_at from public.uhm_race_players where match_id=m.id) p),'[]'::jsonb),'stages',coalesce((select jsonb_agg(to_jsonb(s) order by s.stage) from (select stage,letter,winner_id,winner_name,word from public.uhm_race_stages where match_id=m.id) s),'[]'::jsonb)) from public.uhm_race_matches m where m.id=p_id and m.chat_id=p_chat $$;


ALTER FUNCTION "public"."uhm_race_view"("p_id" bigint, "p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_block"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if not exists(select 1 from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease and lease_until>now()) then return false;end if;update public.uhm_rank_managed set blocked=true,updated_at=now() where chat_id=p_chat and user_id=p_user;perform public.uhm_rank_note(p_chat,p_lease,p_user,p_error);return true;end $$;


ALTER FUNCTION "public"."uhm_rank_block"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_commit"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_target" "text", "p_remove" boolean) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if not exists(select 1 from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease and lease_until>now()) then return false;end if;if p_remove then delete from public.uhm_rank_managed where chat_id=p_chat and user_id=p_user and planned_tag=p_target and base_tag=p_target and not blocked;else update public.uhm_rank_managed set applied_tag=p_target,planned_tag=null,updated_at=now() where chat_id=p_chat and user_id=p_user and planned_tag=p_target and not blocked;end if;if not found then return false;end if;delete from public.uhm_rank_notes where chat_id=p_chat and user_id=p_user;return true;end $$;


ALTER FUNCTION "public"."uhm_rank_commit"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_target" "text", "p_remove" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_enqueue"("p_chat" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if p_chat>=0 then return;end if;insert into public.uhm_rank_jobs(chat_id) values(p_chat) on conflict(chat_id) do update set revision=uhm_rank_jobs.revision+1,next_at=least(uhm_rank_jobs.next_at,now()),updated_at=now();begin perform net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-rank-tags',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{}'::jsonb,timeout_milliseconds:=30000);exception when others then raise warning 'rank dispatch failed; cron will retry';end;end $$;


ALTER FUNCTION "public"."uhm_rank_enqueue"("p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_finish"("p_chat" bigint, "p_lease" "uuid", "p_revision" bigint, "p_error" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare rev bigint;begin select revision into rev from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease for update;if not found then return false;end if;if p_error is null and rev=p_revision then delete from public.uhm_rank_jobs where chat_id=p_chat;else update public.uhm_rank_jobs set lease_id=null,lease_until=null,next_at=case when p_error is null then now() else now()+interval '5 minutes' end,last_error=left(p_error,80),updated_at=now() where chat_id=p_chat;end if;return true;end $$;


ALTER FUNCTION "public"."uhm_rank_finish"("p_chat" bigint, "p_lease" "uuid", "p_revision" bigint, "p_error" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_note"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if not exists(select 1 from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease and lease_until>now()) then return false;end if;insert into public.uhm_rank_notes(chat_id,user_id,last_error) values(p_chat,p_user,left(p_error,80)) on conflict(chat_id,user_id) do update set last_error=excluded.last_error,updated_at=now();return true;end $$;


ALTER FUNCTION "public"."uhm_rank_note"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_plan"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_base" "text", "p_target" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if not exists(select 1 from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease and lease_until>now()) then return false;end if; if p_base is null or p_target is null or char_length(p_target)>16 then return false;end if;insert into public.uhm_rank_managed(chat_id,user_id,base_tag,planned_tag) values(p_chat,p_user,p_base,p_target) on conflict(chat_id,user_id) do update set planned_tag=excluded.planned_tag,updated_at=now() where not uhm_rank_managed.blocked and uhm_rank_managed.base_tag=excluded.base_tag;return found;end $$;


ALTER FUNCTION "public"."uhm_rank_plan"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_base" "text", "p_target" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_score_changed"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if tg_table_name='uhm_dooz_games' then if old.status is not distinct from new.status or new.status not in ('won','draw') then return new;end if;end if;begin perform public.uhm_rank_enqueue(new.chat_id);exception when others then raise warning 'rank enqueue failed';end;return new;end $$;


ALTER FUNCTION "public"."uhm_rank_score_changed"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_snapshot"("p_chat" bigint, "p_lease" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if not exists(select 1 from public.uhm_rank_jobs where chat_id=p_chat and lease_id=p_lease and lease_until>now()) then return null;end if;return jsonb_build_object('leaders',public.uhm_fun_standings(p_chat),'managed',coalesce((select jsonb_agg(to_jsonb(m)) from public.uhm_rank_managed m where m.chat_id=p_chat),'[]'::jsonb));end $$;


ALTER FUNCTION "public"."uhm_rank_snapshot"("p_chat" bigint, "p_lease" "uuid") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_rank_jobs" (
    "chat_id" bigint NOT NULL,
    "revision" bigint DEFAULT 1 NOT NULL,
    "lease_id" "uuid",
    "lease_until" timestamp with time zone,
    "next_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_error" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_rank_jobs" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_rank_take"("p_limit" integer DEFAULT 3) RETURNS SETOF "public"."uhm_rank_jobs"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin return query with s as (select chat_id from public.uhm_rank_jobs where next_at<=now() and (lease_until is null or lease_until<now()) order by next_at,chat_id for update skip locked limit least(greatest(p_limit,1),3)) update public.uhm_rank_jobs j set lease_id=gen_random_uuid(),lease_until=now()+interval '5 minutes' from s where j.chat_id=s.chat_id returning j.*; end $$;


ALTER FUNCTION "public"."uhm_rank_take"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_register_game_group_guide_trg"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.chat_id < 0 AND NEW.chat_id <> -999999999999 THEN
    INSERT INTO public.uhm_group_guides (chat_id, guide_version, is_pinned)
    VALUES (NEW.chat_id, 0, false)
    ON CONFLICT (chat_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."uhm_register_game_group_guide_trg"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_resolve_username"("p_chat" bigint, "p_username" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  uid bigint;
  dname text;
BEGIN
  IF u_clean IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT user_id, display_name
  INTO uid, dname
  FROM public.uhm_chat_members
  WHERE chat_id = p_chat AND username_lower = u_clean
  ORDER BY updated_at DESC
  LIMIT 1;

  IF uid IS NULL THEN
    SELECT user_id, display_name
    INTO uid, dname
    FROM public.uhm_chat_members
    WHERE username_lower = u_clean
    ORDER BY updated_at DESC
    LIMIT 1;
  END IF;

  IF uid IS NULL THEN
    SELECT user_id, LEFT(COALESCE(NULLIF(trim(display_name), ''), u_clean), 80)
    INTO uid, dname
    FROM public.uhm_analytics_users
    WHERE lower(regexp_replace(COALESCE(username, ''), '^@+', '')) = u_clean
    ORDER BY last_seen DESC NULLS LAST
    LIMIT 1;
  END IF;

  IF uid IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'user_id', uid,
    'name', COALESCE(NULLIF(trim(dname), ''), '@' || u_clean),
    'username', u_clean
  );
END;
$$;


ALTER FUNCTION "public"."uhm_resolve_username"("p_chat" bigint, "p_username" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_score_dooz_finished"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  cutoff timestamptz;
  lo bigint;
  hi bigint;
  day_now date;
  n int;
  eligible boolean;
  why text;
  mult int := CASE WHEN COALESCE(new.is_golden, false) THEN 2 ELSE 1 END;
  w_start timestamptz := public.uhm_iran_week_start(now());
  prev_weekly jsonb;
  w_name text;
  l_id bigint;
  l_name text;
  notes text[] := ARRAY[]::text[];
  eng_note text;
BEGIN
  SELECT v2_since INTO cutoff FROM public.uhm_score_config WHERE id;
  IF old.status <> 'playing' OR new.status NOT IN ('won', 'draw') OR new.created_at < cutoff OR new.o_user_id IS NULL OR new.x_user_id = new.o_user_id THEN
    RETURN new;
  END IF;

  lo := LEAST(new.x_user_id, new.o_user_id);
  hi := GREATEST(new.x_user_id, new.o_user_id);
  day_now := (now() AT TIME ZONE 'Asia/Tehran')::date;

  PERFORM pg_advisory_xact_lock(hashtextextended('score:dooz:' || new.chat_id || ':' || lo || ':' || hi || ':' || day_now, 0));

  SELECT COUNT(*) INTO n
  FROM public.uhm_score_dooz_awards a
  WHERE a.chat_id = new.chat_id AND a.low_user = lo AND a.high_user = hi AND a.score_day = day_now AND a.eligible;

  why := CASE
    WHEN new.finish_reason = 'resigned' AND (position('X' IN new.board) = 0 OR position('O' IN new.board) = 0) THEN 'early_resignation'
    WHEN n >= 5 THEN 'pair_daily_cap'
    ELSE 'awarded'
  END;
  eligible := (why = 'awarded');

  INSERT INTO public.uhm_score_dooz_awards (game_id, chat_id, low_user, high_user, score_day, eligible, reason)
  VALUES (new.id, new.chat_id, lo, hi, day_now, eligible, why)
  ON CONFLICT DO NOTHING;

  IF NOT found THEN
    RETURN new;
  END IF;

  IF new.message_id IS NOT NULL THEN
    PERFORM public.uhm_cleanup_extend(new.chat_id, new.message_id, 15);
  END IF;

  IF NOT eligible THEN
    IF why = 'pair_daily_cap' THEN
      UPDATE public.uhm_dooz_games
      SET summary_note = 'سقف امتیاز روزانهٔ این دو هم‌بازی پر شده (تفریحی ثبت شد).'
      WHERE id = new.id;
    END IF;
    RETURN new;
  END IF;

  prev_weekly := public.uhm_window_standings(new.chat_id, w_start, NULL, 10);

  IF new.status = 'won' THEN
    w_name := CASE WHEN new.winner_id = new.x_user_id THEN new.x_name ELSE new.o_name END;
    l_id   := CASE WHEN new.winner_id = new.x_user_id THEN new.o_user_id ELSE new.x_user_id END;
    l_name := CASE WHEN new.winner_id = new.x_user_id THEN new.o_name ELSE new.x_name END;

    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES (new.chat_id, new.winner_id, w_name, 'dooz', new.id, 'win', 6 * mult)
    ON CONFLICT DO NOTHING;

    IF COALESCE(new.stake, 0) > 0 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES
        (new.chat_id, new.winner_id, w_name, 'dooz', new.id, 'wager_win', new.stake),
        (new.chat_id, l_id, l_name, 'dooz', new.id, 'wager_loss', -new.stake)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('⚔️ دوئل امتیازی: +%s از %s به %s رسید', new.stake, l_name, w_name));
    END IF;

    eng_note := public.uhm_process_engagement(
      new.chat_id, 'dooz', new.id,
      new.winner_id, w_name,
      ARRAY[l_id],
      jsonb_build_array(
        jsonb_build_object('user_id', new.x_user_id, 'name', new.x_name),
        jsonb_build_object('user_id', new.o_user_id, 'name', new.o_name)
      ),
      prev_weekly
    );
  ELSE
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES
      (new.chat_id, new.x_user_id, new.x_name, 'dooz', new.id, 'draw', 2 * mult),
      (new.chat_id, new.o_user_id, new.o_name, 'dooz', new.id, 'draw', 2 * mult)
    ON CONFLICT DO NOTHING;

    eng_note := public.uhm_process_engagement(
      new.chat_id, 'dooz', new.id,
      NULL, NULL,
      ARRAY[]::bigint[],
      jsonb_build_array(
        jsonb_build_object('user_id', new.x_user_id, 'name', new.x_name),
        jsonb_build_object('user_id', new.o_user_id, 'name', new.o_name)
      ),
      prev_weekly
    );
  END IF;

  IF eng_note IS NOT NULL THEN
    notes := array_append(notes, eng_note);
  END IF;

  IF cardinality(notes) > 0 THEN
    UPDATE public.uhm_dooz_games
    SET summary_note = array_to_string(notes, E'\n')
    WHERE id = new.id;
  END IF;

  RETURN new;
END;
$$;


ALTER FUNCTION "public"."uhm_score_dooz_finished"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_score_fun_winner"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  k text;
  started timestamptz;
  golden boolean := false;
  cutoff timestamptz;
  base_pts int;
BEGIN
  SELECT kind, created_at, COALESCE(is_golden, false)
  INTO k, started, golden
  FROM public.uhm_fun_rounds
  WHERE id = new.round_id;

  SELECT v2_since INTO cutoff FROM public.uhm_score_config WHERE id;
  IF started >= cutoff THEN
    base_pts := CASE k
      WHEN 'quiz' THEN 5
      WHEN 'word' THEN 5
      WHEN 'number' THEN 6
      ELSE new.points
    END;
    new.points := base_pts * CASE WHEN golden THEN 2 ELSE 1 END;
  END IF;
  RETURN new;
END;
$$;


ALTER FUNCTION "public"."uhm_score_fun_winner"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_score_number_guess"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if exists(select 1 from public.uhm_fun_rounds r,public.uhm_score_config s where r.id=new.round_id and r.kind='number' and r.created_at>=s.v2_since) then insert into public.uhm_score_events(chat_id,user_id,user_name,game_kind,source_id,event_key,points) values(new.chat_id,new.user_id,coalesce(nullif(trim(new.user_name),''),'بازیکن'),'number',new.round_id,'participation',1) on conflict do nothing; end if; return new; end $$;


ALTER FUNCTION "public"."uhm_score_number_guess"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_score_vote"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ declare r public.uhm_fun_rounds%rowtype; cutoff timestamptz; day_now date:=(now() at time zone 'Asia/Tehran')::date; begin select * into r from public.uhm_fun_rounds where id=new.round_id; select v2_since into cutoff from public.uhm_score_config where id; if r.kind='either' and r.created_at>=cutoff then perform pg_advisory_xact_lock(hashtextextended('score:vote:'||r.chat_id||':'||new.user_id||':'||day_now,0)); if (select count(*) from public.uhm_score_events e where e.chat_id=r.chat_id and e.user_id=new.user_id and e.game_kind='either' and (e.occurred_at at time zone 'Asia/Tehran')::date=day_now)<3 then insert into public.uhm_score_events(chat_id,user_id,user_name,game_kind,source_id,event_key,points) values(r.chat_id,new.user_id,new.user_name,'either',r.id,'participation',1) on conflict do nothing; end if; end if; return new; end $$;


ALTER FUNCTION "public"."uhm_score_vote"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_sync_member"("p_chat" bigint, "p_user" bigint, "p_username" "text" DEFAULT NULL::"text", "p_name" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  u_clean text := NULLIF(lower(regexp_replace(trim(COALESCE(p_username, '')), '^@+', '')), '');
  n_clean text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
BEGIN
  IF p_chat >= 0 OR p_user IS NULL OR p_user <= 0 THEN
    RETURN;
  END IF;

  IF u_clean IS NOT NULL THEN
    UPDATE public.uhm_chat_members
    SET username_lower = NULL
    WHERE chat_id = p_chat
      AND username_lower = u_clean
      AND user_id <> p_user;
  END IF;

  INSERT INTO public.uhm_chat_members (chat_id, user_id, username_lower, display_name, updated_at)
  VALUES (p_chat, p_user, u_clean, n_clean, now())
  ON CONFLICT (chat_id, user_id) DO UPDATE
    SET username_lower = u_clean,
        display_name = n_clean,
        updated_at = now();
END;
$$;


ALTER FUNCTION "public"."uhm_sync_member"("p_chat" bigint, "p_user" bigint, "p_username" "text", "p_name" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_notification_outbox" (
    "id" bigint NOT NULL,
    "booking_id" bigint NOT NULL,
    "event" "text" NOT NULL,
    "recipient_id" bigint NOT NULL,
    "recipient_type" "text" NOT NULL,
    "state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "available_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "lease_id" "uuid",
    "lease_until" timestamp with time zone,
    "last_error" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "sent_at" timestamp with time zone,
    CONSTRAINT "uhm_notification_outbox_event_check" CHECK (("event" = ANY (ARRAY['expired'::"text", 'reminder'::"text"]))),
    CONSTRAINT "uhm_notification_outbox_recipient_type_check" CHECK (("recipient_type" = ANY (ARRAY['customer'::"text", 'admin'::"text"]))),
    CONSTRAINT "uhm_notification_outbox_state_check" CHECK (("state" = ANY (ARRAY['pending'::"text", 'sent'::"text", 'dead'::"text"])))
);


ALTER TABLE "public"."uhm_notification_outbox" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_take_notifications"("p_limit" integer DEFAULT 20) RETURNS SETOF "public"."uhm_notification_outbox"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin update public.uhm_notification_outbox o set state='dead',last_error='reminder no longer relevant',lease_id=null,lease_until=null from public.uhm_bookings b where b.id=o.booking_id and o.event='reminder' and o.state='pending' and (b.status<>'confirmed' or b.starts_at<=now()); return query with selected as (select id from public.uhm_notification_outbox where state='pending' and available_at<=now() and (lease_until is null or lease_until<now()) order by id for update skip locked limit least(greatest(p_limit,1),20)) update public.uhm_notification_outbox o set lease_id=gen_random_uuid(),lease_until=now()+interval '3 minutes',attempts=o.attempts+1 from selected where o.id=selected.id returning o.*; end $$;


ALTER FUNCTION "public"."uhm_take_notifications"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_user_available_points"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint DEFAULT NULL::bigint) RETURNS integer
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT GREATEST(
    0,
    public.uhm_user_total_points(p_chat, p_user) - public.uhm_user_locked_stake(p_chat, p_user, p_exclude_id)
  );
$$;


ALTER FUNCTION "public"."uhm_user_available_points"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_user_locked_stake"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint DEFAULT NULL::bigint) RETURNS integer
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT COALESCE(SUM(stake), 0)::int
  FROM public.uhm_duels
  WHERE chat_id = p_chat
    AND (p_exclude_id IS NULL OR id <> p_exclude_id)
    AND stake > 0
    AND expires_at > now()
    AND (
      (status = 'waiting' AND challenger_id = p_user)
      OR (status = 'playing' AND (challenger_id = p_user OR opponent_id = p_user))
    );
$$;


ALTER FUNCTION "public"."uhm_user_locked_stake"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_user_total_points"("p_chat" bigint, "p_user" bigint) RETURNS integer
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  )
  SELECT COALESCE((
    SELECT GREATEST(0, SUM(pts))::int
    FROM (
      SELECT CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = p_user THEN 3 ELSE 0 END AS pts
      FROM public.uhm_dooz_games g
      CROSS JOIN cutoff c
      WHERE g.chat_id = p_chat
        AND g.created_at < c.v2_since
        AND g.status IN ('won', 'draw')
        AND g.o_user_id IS NOT NULL
        AND (g.x_user_id = p_user OR g.o_user_id = p_user)
      UNION ALL
      SELECT points AS pts FROM public.uhm_fun_points WHERE chat_id = p_chat AND user_id = p_user
      UNION ALL
      SELECT points AS pts FROM public.uhm_score_events WHERE chat_id = p_chat AND user_id = p_user
    ) s
  ), 0);
$$;


ALTER FUNCTION "public"."uhm_user_total_points"("p_chat" bigint, "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_attach"("p_id" bigint, "p_msg" bigint) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE public.uhm_wd_rounds SET board_message_id = p_msg, last_activity_at = now() WHERE id = p_id AND state = 'open';
  RETURN found;
END $$;


ALTER FUNCTION "public"."uhm_wd_attach"("p_id" bigint, "p_msg" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_cancel"("p_id" bigint) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  UPDATE public.uhm_wd_rounds SET state = 'cancelled', finished_at = now() WHERE id = p_id AND state = 'open';
$$;


ALTER FUNCTION "public"."uhm_wd_cancel"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_clean"("p" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
  SELECT regexp_replace(regexp_replace(
    translate(normalize(btrim(p), NFC), 'يىكۀةھـ', 'ییکههه'),
    '[\u064B-\u065F\u0670\u06D6-\u06ED\u200B\u200D-\u200F\u2066-\u2069]', '', 'g'),
    '\u200C+', E'\u200C', 'g')
$$;


ALTER FUNCTION "public"."uhm_wd_clean"("p" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_custom_claim"("p_token" "text", "p_user" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE c public.uhm_wd_custom%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.uhm_wd_custom
  WHERE token = p_token AND state IN ('pending','awaiting') AND expires_at > now() FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('error', 'expired'); END IF;
  IF c.user_id <> p_user THEN RETURN jsonb_build_object('error', 'not_yours'); END IF;
  UPDATE public.uhm_wd_custom SET state = 'awaiting', expires_at = GREATEST(expires_at, now() + interval '5 minutes')
  WHERE token = p_token;
  RETURN jsonb_build_object('ok', true, 'chat_id', c.chat_id);
END $$;


ALTER FUNCTION "public"."uhm_wd_custom_claim"("p_token" "text", "p_user" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_custom_create"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE tok text;
BEGIN
  IF p_chat >= 0 OR COALESCE(p_user, 0) <= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open') THEN
    RETURN jsonb_build_object('error', 'busy');
  END IF;
  UPDATE public.uhm_wd_custom SET state = 'expired' WHERE user_id = p_user AND state IN ('pending','awaiting');
  tok := substr(md5(random()::text || clock_timestamp()::text || p_user::text), 1, 12);
  INSERT INTO public.uhm_wd_custom (token, chat_id, thread_id, user_id, user_name, expires_at)
  VALUES (tok, p_chat, NULLIF(p_thread, 0), p_user, LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), now() + interval '6 minutes');
  RETURN jsonb_build_object('token', tok);
END $$;


ALTER FUNCTION "public"."uhm_wd_custom_create"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_custom_submit"("p_user" bigint, "p_name" "text", "p_text" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $_$
DECLARE
  c public.uhm_wd_custom%ROWTYPE;
  parts text[];
  w text;
  h text;
  k text;
  res jsonb;
BEGIN
  SELECT * INTO c FROM public.uhm_wd_custom
  WHERE user_id = p_user AND state = 'awaiting' AND expires_at > now()
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('status', 'none'); END IF;

  parts := regexp_match(trim(COALESCE(p_text, '')), '^(\S+?)\s*(?:[-:،,\n]\s*(.*))?$');
  IF parts IS NULL THEN RETURN jsonb_build_object('status', 'bad_format'); END IF;
  w := parts[1];
  h := NULLIF(trim(COALESCE(parts[2], '')), '');
  k := public.uhm_wd_fold(w);
  IF NOT public.uhm_wd_is_word(k) THEN RETURN jsonb_build_object('status', 'bad_format'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_stop WHERE key = k) THEN RETURN jsonb_build_object('status', 'stop'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.uhm_wd_dict WHERE key = k) THEN RETURN jsonb_build_object('status', 'not_in_dict'); END IF;

  res := public.uhm_wd_start(c.chat_id, c.thread_id, p_user, COALESCE(c.user_name, p_name), 'custom', NULL, NULL, NULL, w, h);
  IF res ? 'error' THEN RETURN jsonb_build_object('status', 'busy', 'error', res->>'error'); END IF;
  UPDATE public.uhm_wd_custom SET state = 'used' WHERE token = c.token;
  RETURN jsonb_build_object('status', 'started', 'round', res->'round', 'chat_id', c.chat_id);
END $_$;


ALTER FUNCTION "public"."uhm_wd_custom_submit"("p_user" bigint, "p_name" "text", "p_text" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_due"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  rec record;
  v_out jsonb := '[]'::jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(90028611) THEN RETURN v_out; END IF;

  FOR rec IN
    SELECT id, deadline_at FROM public.uhm_wd_rounds
    WHERE state = 'open' AND board_message_id IS NOT NULL
      AND ((deadline_at IS NOT NULL AND deadline_at <= now())
           OR last_activity_at < now() - interval '5 minutes'
           OR created_at < now() - interval '40 minutes')
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.uhm_wd_finalize(rec.id,
      CASE WHEN rec.deadline_at IS NOT NULL AND rec.deadline_at <= now() THEN 'lost' ELSE 'expired' END, NULL, NULL, NULL);
    v_out := v_out || jsonb_build_array(jsonb_build_object('type', 'finished', 'round', public.uhm_wd_view(rec.id)));
  END LOOP;

  UPDATE public.uhm_wd_rounds SET state = 'cancelled', finished_at = now()
  WHERE state = 'open' AND board_message_id IS NULL AND created_at < now() - interval '1 minute';

  FOR rec IN
    UPDATE public.uhm_wd_rounds SET settled_rev = revision, timer_render_at = now()
    WHERE state = 'open' AND board_message_id IS NOT NULL
      AND ((settled_rev < revision AND (last_guess_at IS NULL OR last_guess_at < now() - interval '2 seconds'))
           OR (mode = 'blitz' AND (timer_render_at IS NULL OR timer_render_at < now() - interval '14 seconds')))
    RETURNING id
  LOOP
    v_out := v_out || jsonb_build_array(jsonb_build_object('type', 'render', 'round', public.uhm_wd_view(rec.id)));
  END LOOP;

  UPDATE public.uhm_wd_custom SET state = 'expired'
  WHERE state IN ('pending','awaiting') AND expires_at < now();

  RETURN v_out;
END $$;


ALTER FUNCTION "public"."uhm_wd_due"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_feedback"("p_secret" "text", "p_guess" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  n int := char_length(p_secret);
  used boolean[];
  res text[];
  i int; j int;
BEGIN
  IF char_length(p_guess) <> n THEN RETURN NULL; END IF;
  used := array_fill(false, ARRAY[n]);
  res := array_fill('X'::text, ARRAY[n]);
  FOR i IN 1..n LOOP
    IF substr(p_secret, i, 1) = substr(p_guess, i, 1) THEN res[i] := 'G'; used[i] := true; END IF;
  END LOOP;
  FOR i IN 1..n LOOP
    IF res[i] <> 'G' THEN
      FOR j IN 1..n LOOP
        IF NOT used[j] AND substr(p_secret, j, 1) = substr(p_guess, i, 1) THEN
          res[i] := 'Y'; used[j] := true; EXIT;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN array_to_string(res, '');
END $$;


ALTER FUNCTION "public"."uhm_wd_feedback"("p_secret" "text", "p_guess" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_finalize"("p_id" bigint, "p_state" "text", "p_prev_weekly" "jsonb", "p_winner" bigint, "p_winner_name" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_wd_rounds%ROWTYPE;
  parts jsonb;
  n_parts int;
  notes text[] := ARRAY[]::text[];
  eng text;
  aw jsonb;
  team_pts int;
  board_due interval;
BEGIN
  SELECT * INTO r FROM public.uhm_wd_rounds WHERE id = p_id FOR UPDATE;
  IF NOT found OR r.state <> 'open' THEN RETURN; END IF;

  UPDATE public.uhm_wd_rounds SET state = p_state, finished_at = now(), revision = revision + 1 WHERE id = p_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', s.uid, 'name', s.uname)), '[]'::jsonb), COUNT(*)
  INTO parts, n_parts
  FROM (SELECT g.user_id AS uid, (array_agg(g.user_name ORDER BY g.id DESC))[1] AS uname
        FROM public.uhm_wd_guesses g WHERE g.round_id = p_id GROUP BY g.user_id) s;

  IF p_state = 'won' AND r.guess_count <= ceil(r.max_guesses / 2.0) THEN
    team_pts := CASE WHEN r.is_golden THEN 4 ELSE 2 END;
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    SELECT r.chat_id, (p->>'user_id')::bigint, p->>'name', 'wordle', r.id, 'team', team_pts
    FROM jsonb_array_elements(parts) AS p
    ON CONFLICT DO NOTHING;
    IF n_parts >= 2 THEN
      notes := array_append(notes, format('🤝 حل سریع تیمی! +%s برای همهٔ %s نفری که حدس زدن', team_pts, n_parts));
    ELSE
      notes := array_append(notes, format('⚡ حل سریع! +%s امتیاز اضافه', team_pts));
    END IF;
  END IF;

  IF r.mode = 'custom' AND COALESCE(r.setter_id, 0) > 0 THEN
    IF p_state = 'lost' THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (r.chat_id, r.setter_id, COALESCE(r.setter_name, 'بازیکن'), 'wordle', r.id, 'setter', 5)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('👑 %s کل گروه رو برد! (+۵)', r.setter_name));
    ELSIF p_state = 'won' AND r.guess_count >= r.max_guesses - 1 THEN
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (r.chat_id, r.setter_id, COALESCE(r.setter_name, 'بازیکن'), 'wordle', r.id, 'setter', 2)
      ON CONFLICT DO NOTHING;
      notes := array_append(notes, format('👑 کلمهٔ سختی بود! +۲ برای %s', r.setter_name));
    END IF;
  END IF;

  IF p_state IN ('won','lost') AND n_parts > 0 THEN
    BEGIN
      eng := public.uhm_process_engagement(
        r.chat_id, 'wordle', r.id,
        CASE WHEN p_state = 'won' THEN p_winner END, p_winner_name,
        ARRAY[]::bigint[], parts, CASE WHEN p_state = 'won' THEN p_prev_weekly END);
      IF eng IS NOT NULL AND eng <> '' THEN notes := array_append(notes, eng); END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'wordle engagement failed: %', SQLERRM;
    END;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', a.n, 'pts', a.p) ORDER BY a.p DESC), '[]'::jsonb) INTO aw
  FROM (SELECT (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, SUM(e.points)::int AS p
        FROM public.uhm_score_events e WHERE e.game_kind = 'wordle' AND e.source_id = p_id
        GROUP BY e.user_id HAVING SUM(e.points) > 0) a;

  UPDATE public.uhm_wd_rounds
  SET result = jsonb_build_object('notes', NULLIF(array_to_string(notes, E'\n'), ''), 'awards', aw)
  WHERE id = p_id;

  INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
  SELECT g.chat_id, g.message_id, 'command', g.created_at, now() + interval '45 seconds', now() + interval '45 seconds'
  FROM public.uhm_wd_guesses g WHERE g.round_id = p_id AND NOT g.msg_deleted AND g.message_id IS NOT NULL
  ON CONFLICT (chat_id, message_id) DO NOTHING;
  UPDATE public.uhm_wd_guesses SET msg_deleted = true WHERE round_id = p_id AND NOT msg_deleted;

  IF r.board_message_id IS NOT NULL THEN
    board_due := CASE WHEN p_state IN ('expired','cancelled') THEN interval '3 minutes' ELSE interval '10 minutes' END;
    INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
    VALUES (r.chat_id, r.board_message_id, 'bot', r.created_at, now() + board_due, now() + board_due)
    ON CONFLICT (chat_id, message_id) DO UPDATE SET due_at = EXCLUDED.due_at, next_at = EXCLUDED.next_at
    WHERE uhm_group_cleanup.state = 'pending';
  END IF;
END $$;


ALTER FUNCTION "public"."uhm_wd_finalize"("p_id" bigint, "p_state" "text", "p_prev_weekly" "jsonb", "p_winner" bigint, "p_winner_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_flag_clear"("p_key" "text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  DELETE FROM public.uhm_wd_meta WHERE key = p_key;
$$;


ALTER FUNCTION "public"."uhm_wd_flag_clear"("p_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_flag_once"("p_key" "text", "p_value" "jsonb" DEFAULT '{}'::"jsonb") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO public.uhm_wd_meta (key, value, updated_at) VALUES (p_key, p_value, now())
  ON CONFLICT (key) DO NOTHING;
  RETURN found;
END $$;


ALTER FUNCTION "public"."uhm_wd_flag_once"("p_key" "text", "p_value" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_fold"("p" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
  SELECT translate(replace(public.uhm_wd_clean(p), E'\u200C', ''), 'آأإٱؤ', 'ااااو')
$$;


ALTER FUNCTION "public"."uhm_wd_fold"("p" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_guess"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_text" "text", "p_msg" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  r public.uhm_wd_rounds%ROWTYPE;
  v_disp text;
  v_key text;
  v_name text;
  nb int;
  b int;
  i int;
  fb text;
  fbs text[] := ARRAY[]::text[];
  any_gy boolean := false;
  new_g int := 0;
  my_g int;
  solved_now int[] := ARRAY[]::int[];
  sb bigint[];
  sn text[];
  sa int[];
  mult numeric;
  prev_weekly jsonb;
  is_won boolean;
  is_finished boolean;
  del_ids bigint[];
  msg_gap bigint;
  is_concurrent boolean;
  v_react text;
  v_cool interval;
BEGIN
  v_disp := public.uhm_wd_clean(p_text);
  v_key := public.uhm_wd_fold(p_text);
  v_name := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  IF v_key IS NULL OR NOT public.uhm_wd_is_word(v_key) OR p_chat >= 0 OR COALESCE(p_user, 0) <= 0 THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;

  SELECT * INTO r FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open' FOR UPDATE;
  IF NOT found OR r.board_message_id IS NULL THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF COALESCE(r.thread_id, 0) <> COALESCE(p_thread, 0) THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF char_length(v_key) <> r.len THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF r.deadline_at IS NOT NULL AND r.deadline_at <= now() THEN RETURN jsonb_build_object('status', 'skip'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds c WHERE c.chat_id = p_chat AND c.state = 'open') THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_stop s WHERE s.key = v_key) AND NOT (v_key = ANY (r.keys)) THEN
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.uhm_wd_dict d WHERE d.key = v_key) AND NOT (v_key = ANY (r.keys)) THEN
    IF EXISTS (SELECT 1 FROM public.uhm_wd_guesses g WHERE g.round_id = r.id AND g.user_id = p_user) THEN
      RETURN jsonb_build_object('status', 'unknown');
    END IF;
    RETURN jsonb_build_object('status', 'skip');
  END IF;
  IF r.setter_id IS NOT NULL AND p_user = r.setter_id THEN RETURN jsonb_build_object('status', 'setter'); END IF;
  IF EXISTS (SELECT 1 FROM public.uhm_wd_guesses g WHERE g.round_id = r.id AND g.key = v_key) THEN
    RETURN jsonb_build_object('status', 'dup');
  END IF;
  v_cool := (CASE WHEN r.mode = 'blitz' THEN interval '5 seconds' ELSE interval '15 seconds' END);
  IF r.last_guess_user = p_user AND r.last_guess_at > now() - v_cool THEN
    RETURN jsonb_build_object('status', 'cooldown',
      'wait', ceil(extract(epoch FROM r.last_guess_at + v_cool - now()))::int);
  END IF;

  is_concurrent := r.last_guess_at IS NOT NULL AND r.last_guess_at > now() - interval '2 seconds';
  nb := cardinality(r.keys);
  sb := r.solved_by; sn := r.solved_name; sa := r.solved_at;
  mult := (CASE WHEN r.is_golden THEN 2 ELSE 1 END) * (CASE WHEN r.mode = 'blitz' THEN 2 ELSE 1 END);
  SELECT COUNT(*) INTO my_g FROM public.uhm_score_events e
  WHERE e.game_kind = 'wordle' AND e.source_id = r.id AND e.user_id = p_user AND e.event_key LIKE 'g:%';

  FOR b IN 1..nb LOOP
    IF sb[b] <> 0 THEN
      fbs := array_append(fbs, ''::text);
      CONTINUE;
    END IF;
    fb := public.uhm_wd_feedback(r.keys[b], v_key);
    fbs := array_append(fbs, fb);
    IF fb ~ '[GY]' THEN any_gy := true; END IF;
    FOR i IN 1..r.len LOOP
      IF substr(fb, i, 1) = 'G' AND NOT EXISTS (
        SELECT 1 FROM public.uhm_wd_guesses g
        WHERE g.round_id = r.id AND substr(COALESCE(g.feedback[b], ''), i, 1) = 'G') THEN
        new_g := new_g + 1;
        IF my_g < 3 THEN
          INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
          VALUES (p_chat, p_user, v_name, 'wordle', r.id, 'g:' || b || ':' || i, 1)
          ON CONFLICT DO NOTHING;
          IF found THEN my_g := my_g + 1; END IF;
        END IF;
      END IF;
    END LOOP;
    IF fb = repeat('G', r.len) THEN solved_now := array_append(solved_now, b); END IF;
  END LOOP;

  INSERT INTO public.uhm_wd_guesses (round_id, chat_id, user_id, user_name, word, key, feedback, message_id, new_greens)
  VALUES (r.id, p_chat, p_user, v_name, v_disp, v_key, fbs, p_msg, new_g);

  IF cardinality(solved_now) > 0 THEN
    BEGIN
      prev_weekly := public.uhm_window_standings(p_chat, public.uhm_iran_week_start(now()), NULL, 10);
    EXCEPTION WHEN OTHERS THEN prev_weekly := NULL;
    END;
    FOREACH b IN ARRAY solved_now LOOP
      sb[b] := p_user;
      sn[b] := v_name;
      sa[b] := r.guess_count + 1;
      INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
      VALUES (p_chat, p_user, v_name, 'wordle', r.id, 'solve:' || b, ceil(public.uhm_wd_solve_points(r.len) * mult)::int)
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  is_won := NOT (0::bigint = ANY (sb));
  is_finished := is_won OR r.guess_count + 1 >= r.max_guesses;

  UPDATE public.uhm_wd_rounds
  SET guess_count = guess_count + 1, solved_by = sb, solved_name = sn, solved_at = sa,
      last_guess_user = p_user, last_guess_at = now(), last_activity_at = now(), revision = revision + 1
  WHERE id = r.id;

  WITH old AS (
    SELECT g.id FROM public.uhm_wd_guesses g
    WHERE g.round_id = r.id AND NOT g.msg_deleted AND g.message_id IS NOT NULL
    ORDER BY g.id DESC OFFSET 5
  ), upd AS (
    UPDATE public.uhm_wd_guesses g2 SET msg_deleted = true FROM old WHERE g2.id = old.id RETURNING g2.message_id
  )
  SELECT array_agg(upd.message_id) INTO del_ids FROM upd;

  SELECT p_msg - r.board_message_id - COUNT(*) INTO msg_gap
  FROM public.uhm_wd_guesses g
  WHERE g.round_id = r.id AND g.msg_deleted AND g.message_id > r.board_message_id;

  IF is_finished THEN
    PERFORM public.uhm_wd_finalize(r.id, CASE WHEN is_won THEN 'won' ELSE 'lost' END, prev_weekly, p_user, v_name);
  END IF;

  v_react := CASE
    WHEN is_won THEN '🏆'
    WHEN cardinality(solved_now) > 0 THEN '🎉'
    WHEN new_g > 0 THEN '🔥'
    WHEN any_gy THEN '⚡'
    ELSE '🗿' END;

  RETURN jsonb_build_object(
    'status', 'ok', 'reaction', v_react, 'finished', is_finished, 'won', is_won,
    'solved_now', to_jsonb(solved_now), 'new_greens', new_g,
    'delete', COALESCE(to_jsonb(del_ids), '[]'::jsonb),
    'relocate', (NOT is_finished AND msg_gap > 8), 'concurrent', is_concurrent,
    'round', public.uhm_wd_view(r.id));
END $$;


ALTER FUNCTION "public"."uhm_wd_guess"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_text" "text", "p_msg" bigint) OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_group_guides" (
    "chat_id" bigint NOT NULL,
    "pinned_message_id" bigint,
    "guide_version" integer DEFAULT 0 NOT NULL,
    "is_pinned" boolean DEFAULT false NOT NULL,
    "sending_until" timestamp with time zone,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_group_guides_chat_id_check" CHECK (("chat_id" < 0))
);


ALTER TABLE "public"."uhm_group_guides" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_guides_pending"() RETURNS SETOF "public"."uhm_group_guides"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT g.* FROM public.uhm_group_guides g
  WHERE g.guide_version < 2 AND g.guide_version >= 1 AND g.pinned_message_id IS NOT NULL
    AND (g.sending_until IS NULL OR g.sending_until < now())
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_meta m
                    WHERE m.key = 'guide_try:' || g.chat_id AND m.updated_at > now() - interval '10 minutes')
$$;


ALTER FUNCTION "public"."uhm_wd_guides_pending"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_has_work"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.uhm_wd_rounds WHERE state = 'open')
      OR EXISTS (SELECT 1 FROM public.uhm_wd_series WHERE state = 'open')
      OR EXISTS (SELECT 1 FROM public.uhm_wd_custom WHERE state IN ('pending','awaiting') AND expires_at < now())
      OR EXISTS (SELECT 1 FROM public.uhm_wd_guides_pending())
$$;


ALTER FUNCTION "public"."uhm_wd_has_work"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_is_word"("p_key" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'pg_catalog'
    AS $_$
  SELECT p_key ~ '^[ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیئء]{3,9}$'
$_$;


ALTER FUNCTION "public"."uhm_wd_is_word"("p_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_ladder_next"("p_series" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  s public.uhm_wd_series%ROWTYPE;
  lr public.uhm_wd_rounds%ROWTYPE;
  res jsonb;
  st jsonb;
  champ jsonb;
BEGIN
  SELECT * INTO s FROM public.uhm_wd_series WHERE id = p_series FOR UPDATE;
  IF NOT found OR s.state <> 'open' THEN RETURN NULL; END IF;
  SELECT * INTO lr FROM public.uhm_wd_rounds WHERE series_id = s.id ORDER BY stage DESC, id DESC LIMIT 1;
  IF NOT found OR lr.state = 'open' OR lr.stage <> s.stage THEN RETURN NULL; END IF;

  IF lr.state IN ('expired','cancelled') THEN
    UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('type', 'abandoned');
  END IF;

  IF s.stage < cardinality(s.lengths) THEN
    res := public.uhm_wd_start(s.chat_id, s.thread_id, s.owner_id, s.owner_name, 'ladder', s.lengths[s.stage + 1], s.id, s.stage + 1);
    IF res ? 'error' THEN
      UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = s.id;
      RETURN jsonb_build_object('type', 'abandoned', 'error', res->>'error');
    END IF;
    UPDATE public.uhm_wd_series SET stage = stage + 1 WHERE id = s.id;
    RETURN jsonb_build_object('type', 'next', 'round', res->'round');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', x.uid, 'name', x.n, 'pts', x.p, 'solves', x.sv) ORDER BY x.p DESC, x.sv DESC), '[]'::jsonb)
  INTO st
  FROM (SELECT e.user_id AS uid, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n,
               SUM(e.points)::int AS p, (COUNT(*) FILTER (WHERE e.event_key LIKE 'solve:%'))::int AS sv
        FROM public.uhm_score_events e
        JOIN public.uhm_wd_rounds rr ON rr.id = e.source_id
        WHERE e.game_kind = 'wordle' AND rr.series_id = s.id
        GROUP BY e.user_id) x;

  champ := st->0;
  IF champ IS NOT NULL AND (champ->>'pts')::int > 0 THEN
    INSERT INTO public.uhm_score_events (chat_id, user_id, user_name, game_kind, source_id, event_key, points)
    VALUES (s.chat_id, (champ->>'user_id')::bigint, champ->>'name', 'bonus', s.id, 'wdladder:' || s.id, 5)
    ON CONFLICT DO NOTHING;
  ELSE
    champ := NULL;
  END IF;

  UPDATE public.uhm_wd_series SET state = 'done', finished_at = now(),
    result = jsonb_build_object('standings', st, 'champion', champ) WHERE id = s.id;
  RETURN jsonb_build_object('type', 'summary', 'chat_id', s.chat_id, 'thread_id', s.thread_id,
                            'standings', st, 'champion', champ, 'bonus', 5);
END $$;


ALTER FUNCTION "public"."uhm_wd_ladder_next"("p_series" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_ladder_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE sid bigint; res jsonb; oid bigint;
BEGIN
  IF p_chat >= 0 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wd:' || p_chat, 0));
  SELECT id INTO oid FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open';
  IF oid IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_open', 'round', public.uhm_wd_view(oid));
  END IF;
  UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE chat_id = p_chat AND state = 'open';
  INSERT INTO public.uhm_wd_series (chat_id, thread_id, owner_id, owner_name, lengths)
  VALUES (p_chat, NULLIF(p_thread, 0), GREATEST(p_user, 0), LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80), ARRAY[3,4,5,6])
  RETURNING id INTO sid;
  res := public.uhm_wd_start(p_chat, p_thread, p_user, p_name, 'ladder', 3, sid, 1);
  IF res ? 'error' THEN DELETE FROM public.uhm_wd_series WHERE id = sid; END IF;
  RETURN res;
END $$;


ALTER FUNCTION "public"."uhm_wd_ladder_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_max_guesses"("p_len" integer, "p_mode" "text") RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT (CASE p_len WHEN 3 THEN 7 WHEN 4 THEN 8 WHEN 5 THEN 9 WHEN 6 THEN 10 WHEN 7 THEN 10 ELSE 11 END)
       + (CASE WHEN p_mode = 'twin' THEN 3 ELSE 0 END)
$$;


ALTER FUNCTION "public"."uhm_wd_max_guesses"("p_len" integer, "p_mode" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_queue_delete"("p_chat" bigint, "p_ids" bigint[], "p_seconds" integer, "p_kind" "text" DEFAULT 'command'::"text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  INSERT INTO public.uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
  SELECT p_chat, x, CASE WHEN p_kind = 'bot' THEN 'bot' ELSE 'command' END, now(),
         now() + make_interval(secs => GREATEST(p_seconds, 0)), now() + make_interval(secs => GREATEST(p_seconds, 0))
  FROM unnest(p_ids) AS x WHERE p_chat < 0 AND x > 0
  ON CONFLICT (chat_id, message_id) DO UPDATE
    SET due_at = LEAST(uhm_group_cleanup.due_at, EXCLUDED.due_at),
        next_at = LEAST(uhm_group_cleanup.next_at, EXCLUDED.next_at)
    WHERE uhm_group_cleanup.state = 'pending';
$$;


ALTER FUNCTION "public"."uhm_wd_queue_delete"("p_chat" bigint, "p_ids" bigint[], "p_seconds" integer, "p_kind" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_rendered"("p_id" bigint, "p_rev" integer) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  UPDATE public.uhm_wd_rounds SET settled_rev = GREATEST(settled_rev, p_rev) WHERE id = p_id AND revision = p_rev;
$$;


ALTER FUNCTION "public"."uhm_wd_rendered"("p_id" bigint, "p_rev" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_solve_points"("p_len" integer) RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE p_len WHEN 3 THEN 3 WHEN 4 THEN 4 WHEN 5 THEN 6 WHEN 6 THEN 7 WHEN 7 THEN 8 WHEN 8 THEN 9 ELSE 10 END
$$;


ALTER FUNCTION "public"."uhm_wd_solve_points"("p_len" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_mode" "text", "p_len" integer, "p_series" bigint DEFAULT NULL::bigint, "p_stage" integer DEFAULT NULL::integer, "p_custom_word" "text" DEFAULT NULL::"text", "p_custom_hint" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  n int;
  nb int := CASE WHEN p_mode = 'twin' THEN 2 ELSE 1 END;
  w record;
  ids int[] := '{}';
  ans text[] := '{}';
  ks text[] := '{}';
  hs text[] := '{}';
  rid bigint;
  clean_name text := LEFT(COALESCE(NULLIF(trim(p_name), ''), 'بازیکن'), 80);
  attempt int;
BEGIN
  IF p_chat >= 0 OR p_mode NOT IN ('classic','twin','blitz','ladder','custom') THEN
    RETURN jsonb_build_object('error', 'invalid');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wd:' || p_chat, 0));

  SELECT id INTO rid FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open';
  IF rid IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_open', 'round', public.uhm_wd_view(rid));
  END IF;

  IF EXISTS (SELECT 1 FROM public.uhm_chain_rounds WHERE chat_id = p_chat AND state = 'open')
     OR EXISTS (SELECT 1 FROM public.uhm_race_matches WHERE chat_id = p_chat AND state IN ('lobby','playing')) THEN
    RETURN jsonb_build_object('error', 'busy_other');
  END IF;

  IF p_series IS NULL AND p_mode <> 'custom' AND EXISTS (
    SELECT 1 FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND created_at > now() - interval '4 seconds') THEN
    RETURN jsonb_build_object('error', 'cooldown');
  END IF;

  IF p_mode = 'custom' THEN
    ks := ARRAY[public.uhm_wd_fold(p_custom_word)];
    ans := ARRAY[public.uhm_wd_clean(p_custom_word)];
    hs := ARRAY[NULLIF(LEFT(trim(COALESCE(p_custom_hint, '')), 120), '')];
    n := char_length(ks[1]);
    IF NOT public.uhm_wd_is_word(ks[1]) THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
  ELSE
    n := COALESCE(p_len, 5);
    IF n < 3 OR n > 9 THEN RETURN jsonb_build_object('error', 'invalid'); END IF;
    FOR attempt IN 1..2 LOOP
      ids := '{}'; ans := '{}'; ks := '{}'; hs := '{}';
      FOR w IN
        SELECT k.id, k.word, k.key, k.hint FROM public.uhm_wd_words k
        WHERE k.len = n AND k.active
          AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_seen s WHERE s.chat_id = p_chat AND s.word_id = k.id)
        ORDER BY random() LIMIT nb
      LOOP
        ids := array_append(ids, w.id);
        ans := array_append(ans, w.word);
        ks := array_append(ks, w.key);
        hs := array_append(hs, w.hint);
      END LOOP;
      EXIT WHEN cardinality(ids) = nb;
      DELETE FROM public.uhm_wd_seen s
      WHERE s.chat_id = p_chat
        AND s.word_id IN (SELECT id FROM public.uhm_wd_words WHERE len = n)
        AND s.word_id NOT IN (
          SELECT s2.word_id FROM public.uhm_wd_seen s2 JOIN public.uhm_wd_words k2 ON k2.id = s2.word_id
          WHERE s2.chat_id = p_chat AND k2.len = n ORDER BY s2.seen_at DESC
          LIMIT LEAST(4, GREATEST((SELECT COUNT(*) FROM public.uhm_wd_words WHERE len = n AND active) - nb, 0) / 2));
    END LOOP;
    IF cardinality(ids) < nb THEN RETURN jsonb_build_object('error', 'no_words'); END IF;
    INSERT INTO public.uhm_wd_seen (chat_id, word_id, seen_at)
    SELECT p_chat, x, now() FROM unnest(ids) AS x
    ON CONFLICT (chat_id, word_id) DO UPDATE SET seen_at = now();
  END IF;

  INSERT INTO public.uhm_wd_rounds (
    chat_id, thread_id, owner_id, owner_name, mode, len, word_ids, answers, keys, hints,
    solved_by, solved_name, solved_at, max_guesses, is_golden, series_id, stage,
    setter_id, setter_name, deadline_at)
  VALUES (
    p_chat, NULLIF(p_thread, 0), GREATEST(COALESCE(p_user, 0), 0), clean_name, p_mode, n, ids, ans, ks, hs,
    array_fill(0::bigint, ARRAY[nb]), array_fill(NULL::text, ARRAY[nb]), array_fill(0, ARRAY[nb]),
    public.uhm_wd_max_guesses(n, p_mode), random() < 0.15, p_series, p_stage,
    CASE WHEN p_mode = 'custom' THEN p_user END, CASE WHEN p_mode = 'custom' THEN clean_name END,
    CASE WHEN p_mode = 'blitz' THEN now() + make_interval(secs => 90 + 15 * GREATEST(n - 5, 0)) END)
  RETURNING id INTO rid;

  RETURN jsonb_build_object('round', public.uhm_wd_view(rid));
END $$;


ALTER FUNCTION "public"."uhm_wd_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_mode" "text", "p_len" integer, "p_series" bigint, "p_stage" integer, "p_custom_word" "text", "p_custom_hint" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_stop"("p_chat" bigint, "p_user" bigint, "p_is_admin" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE r public.uhm_wd_rounds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'open' FOR UPDATE;
  IF NOT found THEN RETURN jsonb_build_object('error', 'none'); END IF;
  IF NOT COALESCE(p_is_admin, false) AND r.owner_id <> p_user AND COALESCE(r.setter_id, 0) <> p_user
     AND r.last_activity_at > now() - interval '90 seconds' THEN
    RETURN jsonb_build_object('error', 'not_owner');
  END IF;
  PERFORM public.uhm_wd_finalize(r.id, 'cancelled', NULL, NULL, NULL);
  IF r.series_id IS NOT NULL THEN
    UPDATE public.uhm_wd_series SET state = 'cancelled', finished_at = now() WHERE id = r.series_id AND state = 'open';
  END IF;
  RETURN jsonb_build_object('round', public.uhm_wd_view(r.id));
END $$;


ALTER FUNCTION "public"."uhm_wd_stop"("p_chat" bigint, "p_user" bigint, "p_is_admin" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_tick_work"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_due jsonb;
  v_lad jsonb;
  v_gd jsonb;
BEGIN
  v_due := public.uhm_wd_due();

  SELECT COALESCE(jsonb_agg(s.id), '[]'::jsonb) INTO v_lad
  FROM public.uhm_wd_series s
  WHERE s.state = 'open'
    AND EXISTS (SELECT 1 FROM public.uhm_wd_rounds r
                WHERE r.series_id = s.id AND r.stage = s.stage AND r.state <> 'open'
                  AND r.finished_at < now() - interval '6 seconds')
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_rounds r WHERE r.series_id = s.id AND r.state = 'open');

  UPDATE public.uhm_wd_series s SET state = 'cancelled', finished_at = now()
  WHERE s.state = 'open' AND s.created_at < now() - interval '2 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.uhm_wd_rounds r WHERE r.series_id = s.id AND r.stage = s.stage);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('chat_id', g.chat_id, 'message_id', g.pinned_message_id,
                                               'is_pinned', g.is_pinned)), '[]'::jsonb)
  INTO v_gd FROM (SELECT * FROM public.uhm_wd_guides_pending() LIMIT 5) g;

  INSERT INTO public.uhm_wd_meta (key, value, updated_at)
  SELECT 'guide_try:' || (x->>'chat_id'), '{}'::jsonb, now() FROM jsonb_array_elements(v_gd) x
  ON CONFLICT (key) DO UPDATE SET updated_at = now();

  RETURN jsonb_build_object('due', v_due, 'ladders', v_lad, 'guides', v_gd);
END $$;


ALTER FUNCTION "public"."uhm_wd_tick_work"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_top"("p_chat" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  WITH wk AS (
    SELECT e.user_id, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, SUM(e.points)::int AS p,
           (COUNT(*) FILTER (WHERE e.event_key LIKE 'solve:%'))::int AS s
    FROM public.uhm_score_events e
    WHERE e.chat_id = p_chat AND e.game_kind = 'wordle' AND e.occurred_at >= public.uhm_iran_week_start(now())
    GROUP BY e.user_id
  ), al AS (
    SELECT e.user_id, (array_agg(e.user_name ORDER BY e.id DESC))[1] AS n, COUNT(*)::int AS s
    FROM public.uhm_score_events e
    WHERE e.chat_id = p_chat AND e.game_kind = 'wordle' AND e.event_key LIKE 'solve:%'
    GROUP BY e.user_id
  )
  SELECT jsonb_build_object(
    'week', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', x.n, 'pts', x.p, 'solves', x.s) ORDER BY x.p DESC, x.s DESC)
                      FROM (SELECT * FROM wk ORDER BY p DESC, s DESC LIMIT 10) x), '[]'::jsonb),
    'all', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', y.n, 'solves', y.s) ORDER BY y.s DESC)
                     FROM (SELECT * FROM al ORDER BY s DESC LIMIT 5) y), '[]'::jsonb),
    'rounds', (SELECT COUNT(*) FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state IN ('won','lost')),
    'wins', (SELECT COUNT(*) FROM public.uhm_wd_rounds WHERE chat_id = p_chat AND state = 'won'))
$$;


ALTER FUNCTION "public"."uhm_wd_top"("p_chat" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_wd_view"("p_id" bigint) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT jsonb_build_object(
    'id', r.id, 'chat_id', r.chat_id, 'thread_id', r.thread_id, 'board', r.board_message_id,
    'mode', r.mode, 'len', r.len, 'state', r.state, 'max', r.max_guesses, 'count', r.guess_count,
    'golden', r.is_golden, 'boards', cardinality(r.keys),
    'solved_name', to_jsonb(r.solved_name), 'solved_at', to_jsonb(r.solved_at),
    'answers', CASE WHEN r.state <> 'open' THEN to_jsonb(r.answers) END,
    'has_hint', EXISTS (SELECT 1 FROM unnest(r.hints) h WHERE h IS NOT NULL AND h <> ''),
    'hint_from', ceil(r.max_guesses / 2.0)::int,
    'hints', CASE WHEN r.state <> 'open' OR r.guess_count >= ceil(r.max_guesses / 2.0) THEN to_jsonb(r.hints) END,
    'deadline_left', CASE WHEN r.deadline_at IS NOT NULL AND r.state = 'open'
                          THEN GREATEST(0, extract(epoch FROM r.deadline_at - now()))::int END,
    'series_id', r.series_id, 'stage', r.stage,
    'stages', (SELECT cardinality(s.lengths) FROM public.uhm_wd_series s WHERE s.id = r.series_id),
    'setter_name', r.setter_name, 'owner_name', r.owner_name, 'result', r.result, 'revision', r.revision,
    'guesses', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('n', g.user_name, 'w', g.word, 'k', g.key, 'f', to_jsonb(g.feedback)) ORDER BY g.id)
      FROM public.uhm_wd_guesses g WHERE g.round_id = r.id), '[]'::jsonb)
  )
  FROM public.uhm_wd_rounds r WHERE r.id = p_id
$$;


ALTER FUNCTION "public"."uhm_wd_view"("p_id" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_window_standings"("p_chat" bigint, "p_since" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_limit" integer DEFAULT 10) RETURNS "jsonb"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  WITH cutoff AS (
    SELECT v2_since FROM public.uhm_score_config WHERE id
  ),
  legacy_dooz AS (
    SELECT a.user_id, a.name, g.updated_at AS at, 'dooz'::text AS category,
           CASE WHEN g.status = 'draw' THEN 1 WHEN g.winner_id = a.user_id THEN 3 ELSE 0 END AS points
    FROM public.uhm_dooz_games g
    CROSS JOIN cutoff c
    CROSS JOIN LATERAL (VALUES (g.x_user_id, g.x_name), (g.o_user_id, g.o_name)) a(user_id, name)
    WHERE g.chat_id = p_chat
      AND g.created_at < c.v2_since
      AND g.status IN ('won', 'draw')
      AND g.o_user_id IS NOT NULL
      AND (p_since IS NULL OR g.updated_at >= p_since)
      AND (p_until IS NULL OR g.updated_at < p_until)
  ),
  credits AS (
    SELECT user_id, name, at, category, points FROM legacy_dooz
    UNION ALL
    SELECT user_id, user_name, created_at, 'fun'::text, points
    FROM public.uhm_fun_points
    WHERE chat_id = p_chat
      AND (p_since IS NULL OR created_at >= p_since)
      AND (p_until IS NULL OR created_at < p_until)
    UNION ALL
    SELECT user_id, user_name, occurred_at,
           CASE WHEN game_kind = 'dooz' THEN 'dooz' ELSE 'fun' END,
           points
    FROM public.uhm_score_events
    WHERE chat_id = p_chat
      AND (p_since IS NULL OR occurred_at >= p_since)
      AND (p_until IS NULL OR occurred_at < p_until)
  ),
  totals AS (
    SELECT
      c.user_id,
      (array_agg(c.name ORDER BY c.at DESC))[1] AS name,
      GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.category = 'dooz'), 0))::int AS dooz_points,
      GREATEST(0, COALESCE(SUM(c.points) FILTER (WHERE c.category = 'fun'), 0))::int AS fun_points,
      GREATEST(0, COALESCE(SUM(c.points), 0))::int AS total,
      COALESCE(pr.win_streak, 0) AS streak
    FROM credits c
    LEFT JOIN public.uhm_player_progress pr
      ON pr.chat_id = p_chat AND pr.user_id = c.user_id
    WHERE c.user_id IS NOT NULL AND c.user_id > 0
    GROUP BY c.user_id, pr.win_streak
    HAVING GREATEST(0, COALESCE(SUM(c.points), 0)) > 0
  ),
  ranked AS (
    SELECT
      row_number() OVER (ORDER BY total DESC, dooz_points DESC, user_id ASC)::int AS rank,
      user_id, name, dooz_points, fun_points, total, streak
    FROM totals
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.rank), '[]'::jsonb)
  FROM (
    SELECT * FROM ranked ORDER BY rank LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
  ) r;
$$;


ALTER FUNCTION "public"."uhm_window_standings"("p_chat" bigint, "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."uhm_word_result_cleanup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$ begin if old.kind='word' and old.state='open' and new.state<>'open' and new.message_id is not null then update public.uhm_group_cleanup set due_at=now()+interval '5 minutes',next_at=now()+interval '5 minutes' where chat_id=new.chat_id and message_id=new.message_id and state='pending'; end if; return new; end $$;


ALTER FUNCTION "public"."uhm_word_result_cleanup"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_analytics_messages" (
    "update_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "content" "jsonb" NOT NULL
);


ALTER TABLE "public"."uhm_analytics_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_analytics_meta" (
    "id" boolean DEFAULT true NOT NULL,
    "activated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_analytics_meta_id_check" CHECK ("id")
);


ALTER TABLE "public"."uhm_analytics_meta" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_analytics_seen" (
    "update_id" bigint NOT NULL,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_analytics_seen" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_analytics_sessions" (
    "admin_id" bigint NOT NULL,
    "state" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_analytics_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_analytics_users" (
    "user_id" bigint NOT NULL,
    "username" "text",
    "display_name" "text" DEFAULT ''::"text" NOT NULL,
    "first_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    "message_count" bigint DEFAULT 0 NOT NULL,
    "start_count" bigint DEFAULT 0 NOT NULL,
    "last_start" timestamp with time zone
);


ALTER TABLE "public"."uhm_analytics_users" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_bookings" (
    "id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "display_name" "text" DEFAULT ''::"text" NOT NULL,
    "username" "text",
    "starts_at" timestamp with time zone NOT NULL,
    "ends_at" timestamp with time zone NOT NULL,
    "answers" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "reminder_sent_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_bookings_check" CHECK (("ends_at" > "starts_at")),
    CONSTRAINT "uhm_bookings_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'confirmed'::"text", 'rejected'::"text", 'cancelled'::"text", 'expired'::"text"])))
);


ALTER TABLE "public"."uhm_bookings" OWNER TO "postgres";


ALTER TABLE "public"."uhm_bookings" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_bookings_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_chain_cleanup_messages" (
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "sent_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_chain_cleanup_messages_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_chain_cleanup_messages_kind_check" CHECK (("kind" = ANY (ARRAY['bot'::"text", 'command'::"text"]))),
    CONSTRAINT "uhm_chain_cleanup_messages_message_id_check" CHECK (("message_id" > 0))
);


ALTER TABLE "public"."uhm_chain_cleanup_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_chain_dictionary" (
    "word" "text" NOT NULL,
    "source" "text" DEFAULT 'Lilak Apache-2.0 commit 4f1f426113e764ea099865232fd5e0fa34563c60'::"text" NOT NULL,
    CONSTRAINT "uhm_chain_dictionary_word_check" CHECK ((("char_length"("word") >= 2) AND ("char_length"("word") <= 40)))
);


ALTER TABLE "public"."uhm_chain_dictionary" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_chain_dictionary_import" (
    "source" "text" NOT NULL,
    "request_id" bigint NOT NULL,
    "requested_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "imported_at" timestamp with time zone,
    "imported_rows" integer
);


ALTER TABLE "public"."uhm_chain_dictionary_import" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_chain_rounds" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "owner_id" bigint NOT NULL,
    "board_id" bigint,
    "state" "text" DEFAULT 'open'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ends_at" timestamp with time zone DEFAULT ("now"() + '00:03:00'::interval) NOT NULL,
    "finished_at" timestamp with time zone,
    "last_user" bigint,
    "last_word" "text",
    "turn_count" integer DEFAULT 0 NOT NULL,
    "result" "jsonb",
    "published_at" timestamp with time zone,
    "result_lease_id" "uuid",
    "result_lease_until" timestamp with time zone,
    "result_message_id" bigint,
    CONSTRAINT "uhm_chain_rounds_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_chain_rounds_state_check" CHECK (("state" = ANY (ARRAY['open'::"text", 'done'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."uhm_chain_rounds" OWNER TO "postgres";


ALTER TABLE "public"."uhm_chain_rounds" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_chain_rounds_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_chain_turns" (
    "id" bigint NOT NULL,
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "message_id" bigint NOT NULL,
    "word" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_chain_turns" OWNER TO "postgres";


ALTER TABLE "public"."uhm_chain_turns" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_chain_turns_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_channels" (
    "id" bigint NOT NULL,
    "username" "text" NOT NULL,
    "title" "text" DEFAULT ''::"text" NOT NULL,
    "enabled" boolean DEFAULT true NOT NULL,
    CONSTRAINT "uhm_channels_username_check" CHECK (("username" ~ '^@[A-Za-z0-9_]{5,32}$'::"text"))
);


ALTER TABLE "public"."uhm_channels" OWNER TO "postgres";


ALTER TABLE "public"."uhm_channels" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_channels_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_chat_members" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "username_lower" "text",
    "display_name" "text" DEFAULT 'بازیکن'::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_chat_members_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_chat_members_user_id_check" CHECK (("user_id" > 0))
);


ALTER TABLE "public"."uhm_chat_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_config" (
    "id" boolean DEFAULT true NOT NULL,
    "timezone" "text" DEFAULT 'Asia/Tehran'::"text" NOT NULL,
    "duration_minutes" integer DEFAULT 45 NOT NULL,
    "horizon_days" integer DEFAULT 14 NOT NULL,
    "lead_minutes" integer DEFAULT 60 NOT NULL,
    "pending_hours" integer DEFAULT 24 NOT NULL,
    "cutoff_minutes" integer DEFAULT 60 NOT NULL,
    "reminder_minutes" integer DEFAULT 60 NOT NULL,
    "welcome" "text" DEFAULT 'سلام! به سیستم نوبت‌دهی پشتیبانی Assetto Corsa خوش آمدید.'::"text" NOT NULL,
    CONSTRAINT "uhm_config_cutoff_minutes_check" CHECK ((("cutoff_minutes" >= 0) AND ("cutoff_minutes" <= 10080))),
    CONSTRAINT "uhm_config_duration_minutes_check" CHECK ((("duration_minutes" >= 5) AND ("duration_minutes" <= 480))),
    CONSTRAINT "uhm_config_horizon_days_check" CHECK ((("horizon_days" >= 1) AND ("horizon_days" <= 90))),
    CONSTRAINT "uhm_config_id_check" CHECK ("id"),
    CONSTRAINT "uhm_config_lead_minutes_check" CHECK ((("lead_minutes" >= 0) AND ("lead_minutes" <= 10080))),
    CONSTRAINT "uhm_config_pending_hours_check" CHECK ((("pending_hours" >= 1) AND ("pending_hours" <= 168))),
    CONSTRAINT "uhm_config_reminder_minutes_check" CHECK ((("reminder_minutes" >= 1) AND ("reminder_minutes" <= 10080)))
);


ALTER TABLE "public"."uhm_config" OWNER TO "postgres";


ALTER TABLE "public"."uhm_dooz_games" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_dooz_games_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_dooz_rating_matches" (
    "game_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "x_user_id" bigint NOT NULL,
    "o_user_id" bigint NOT NULL,
    "finished_at" timestamp with time zone NOT NULL,
    "rated" boolean NOT NULL,
    "reason" "text",
    "repeat_flag" boolean DEFAULT false NOT NULL,
    "x_before" numeric(12,4),
    "x_after" numeric(12,4),
    "o_before" numeric(12,4),
    "o_after" numeric(12,4),
    "x_delta" numeric(12,4),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_dooz_rating_matches" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_dooz_ratings" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "rating" numeric(12,4) DEFAULT 1000 NOT NULL,
    "rated_games" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_dooz_ratings" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_duels_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_duels_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_duels_id_seq" OWNED BY "public"."uhm_duels"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_exceptions" (
    "id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "starts_at" timestamp with time zone NOT NULL,
    "ends_at" timestamp with time zone NOT NULL,
    CONSTRAINT "uhm_exceptions_check" CHECK (("starts_at" < "ends_at")),
    CONSTRAINT "uhm_exceptions_kind_check" CHECK (("kind" = ANY (ARRAY['open'::"text", 'block'::"text"])))
);


ALTER TABLE "public"."uhm_exceptions" OWNER TO "postgres";


ALTER TABLE "public"."uhm_exceptions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_exceptions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_fun_bank" (
    "kind" "text" NOT NULL,
    "item_id" integer NOT NULL,
    "payload" "jsonb" NOT NULL,
    CONSTRAINT "uhm_fun_bank_kind_check" CHECK (("kind" = ANY (ARRAY['quiz'::"text", 'word'::"text", 'either'::"text", 'number'::"text"])))
);


ALTER TABLE "public"."uhm_fun_bank" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_fun_guesses" (
    "id" bigint NOT NULL,
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text",
    "guess" "text" NOT NULL,
    "feedback" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_fun_guesses" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_fun_guesses_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_fun_guesses_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_fun_guesses_id_seq" OWNED BY "public"."uhm_fun_guesses"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_fun_points" (
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "points" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_fun_points" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_fun_rounds" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint,
    "kind" "text" NOT NULL,
    "item_id" integer NOT NULL,
    "owner_id" bigint NOT NULL,
    "state" "text" DEFAULT 'open'::"text" NOT NULL,
    "prompt" "text" NOT NULL,
    "options" "jsonb",
    "secret_answer" "text",
    "guessed" "text" DEFAULT ''::"text" NOT NULL,
    "mistakes" integer DEFAULT 0 NOT NULL,
    "winner_id" bigint,
    "winner_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '00:10:00'::interval) NOT NULL,
    "is_golden" boolean DEFAULT false NOT NULL,
    "reveal_at" timestamp with time zone,
    "summary_note" "text",
    CONSTRAINT "uhm_fun_rounds_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_fun_rounds_kind_check" CHECK (("kind" = ANY (ARRAY['quiz'::"text", 'word'::"text", 'either'::"text", 'number'::"text"]))),
    CONSTRAINT "uhm_fun_rounds_state_check" CHECK (("state" = ANY (ARRAY['open'::"text", 'done'::"text", 'expired'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."uhm_fun_rounds" OWNER TO "postgres";


ALTER TABLE "public"."uhm_fun_rounds" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_fun_rounds_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_fun_seen" (
    "chat_id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "item_id" integer NOT NULL,
    "seen_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_fun_seen" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_fun_votes" (
    "round_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "choice" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_fun_votes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_group_activity_messages" (
    "update_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "chat_title" "text" DEFAULT ''::"text" NOT NULL,
    "user_id" bigint,
    "user_name" "text" DEFAULT ''::"text" NOT NULL,
    "username" "text",
    "message_type" "text" NOT NULL,
    "message_text" "text",
    "sent_at" timestamp with time zone NOT NULL,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_group_activity_messages_chat_id_check" CHECK (("chat_id" < 0))
);


ALTER TABLE "public"."uhm_group_activity_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_group_sparks" (
    "chat_id" bigint NOT NULL,
    "last_spark_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_human_msg_id" bigint,
    CONSTRAINT "uhm_group_sparks_chat_id_check" CHECK (("chat_id" < 0))
);


ALTER TABLE "public"."uhm_group_sparks" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_idle_groups" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "last_at" timestamp with time zone NOT NULL,
    "paused_until" timestamp with time zone,
    "permission_wait" boolean DEFAULT false NOT NULL,
    CONSTRAINT "uhm_idle_groups_chat_id_check" CHECK (("chat_id" < 0))
);


ALTER TABLE "public"."uhm_idle_groups" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_idle_manual_items" (
    "request_id" "uuid" NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL
);


ALTER TABLE "public"."uhm_idle_manual_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_idle_manual_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "cutoff_message_id" bigint NOT NULL,
    "preview_count" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("clock_timestamp"() + '00:05:00'::interval) NOT NULL,
    "confirmed_at" timestamp with time zone,
    "queued_count" integer,
    CONSTRAINT "uhm_idle_manual_requests_chat_id_check" CHECK (("chat_id" < 0))
);


ALTER TABLE "public"."uhm_idle_manual_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_idle_users" (
    "user_id" bigint NOT NULL,
    "enabled" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_idle_users_user_id_check" CHECK (("user_id" > 0))
);


ALTER TABLE "public"."uhm_idle_users" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_notification_admins" (
    "user_id" bigint NOT NULL
);


ALTER TABLE "public"."uhm_notification_admins" OWNER TO "postgres";


ALTER TABLE "public"."uhm_notification_outbox" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_notification_outbox_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_number_messages" (
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "sent_at" timestamp with time zone NOT NULL
);


ALTER TABLE "public"."uhm_number_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_player_progress" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" DEFAULT 'بازیکن'::"text" NOT NULL,
    "win_streak" integer DEFAULT 0 NOT NULL,
    "best_streak" integer DEFAULT 0 NOT NULL,
    "last_win_at" timestamp with time zone,
    "daily_day" "date",
    "daily_kinds" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "daily_claimed" boolean DEFAULT false NOT NULL,
    "unlocked_medals" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_player_progress_best_streak_check" CHECK (("best_streak" >= 0)),
    CONSTRAINT "uhm_player_progress_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_player_progress_unlocked_medals_check" CHECK (("unlocked_medals" >= 0)),
    CONSTRAINT "uhm_player_progress_user_id_check" CHECK (("user_id" > 0)),
    CONSTRAINT "uhm_player_progress_win_streak_check" CHECK (("win_streak" >= 0))
);


ALTER TABLE "public"."uhm_player_progress" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_questions" (
    "id" bigint NOT NULL,
    "title" "text" NOT NULL,
    "required" boolean DEFAULT true NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    "enabled" boolean DEFAULT true NOT NULL,
    CONSTRAINT "uhm_questions_title_check" CHECK ((("length"("title") >= 1) AND ("length"("title") <= 500)))
);


ALTER TABLE "public"."uhm_questions" OWNER TO "postgres";


ALTER TABLE "public"."uhm_questions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_questions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_race_feedback" (
    "match_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "last_at" timestamp with time zone NOT NULL
);


ALTER TABLE "public"."uhm_race_feedback" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_race_matches" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "owner_id" bigint NOT NULL,
    "board_id" bigint,
    "state" "text" DEFAULT 'lobby'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "lobby_deadline" timestamp with time zone DEFAULT ("now"() + '00:02:00'::interval) NOT NULL,
    "started_at" timestamp with time zone,
    "finished_at" timestamp with time zone,
    "letters" "text"[],
    "stage" integer DEFAULT 0 NOT NULL,
    "deadline" timestamp with time zone,
    "stage_prompt_id" bigint,
    "revision" bigint DEFAULT 1 NOT NULL,
    "finish_reason" "text",
    "result" "jsonb",
    "prompt_lease" "uuid",
    "prompt_lease_until" timestamp with time zone,
    "result_lease" "uuid",
    "result_lease_until" timestamp with time zone,
    "result_message_id" bigint,
    "result_published_at" timestamp with time zone,
    "is_golden" boolean DEFAULT false NOT NULL,
    "auto_start_at" timestamp with time zone,
    "summary_note" "text",
    CONSTRAINT "uhm_race_matches_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_race_matches_owner_id_check" CHECK (("owner_id" > 0)),
    CONSTRAINT "uhm_race_matches_stage_check" CHECK ((("stage" >= 0) AND ("stage" <= 5))),
    CONSTRAINT "uhm_race_matches_state_check" CHECK (("state" = ANY (ARRAY['lobby'::"text", 'playing'::"text", 'done'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."uhm_race_matches" OWNER TO "postgres";


ALTER TABLE "public"."uhm_race_matches" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_race_matches_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_race_messages" (
    "match_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "message_id" bigint NOT NULL,
    "sent_at" timestamp with time zone NOT NULL,
    "kind" "text" NOT NULL,
    CONSTRAINT "uhm_race_messages_kind_check" CHECK (("kind" = ANY (ARRAY['bot'::"text", 'command'::"text", 'user'::"text"])))
);


ALTER TABLE "public"."uhm_race_messages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_race_players" (
    "match_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "ready" boolean DEFAULT false NOT NULL,
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_race_players_user_id_check" CHECK (("user_id" > 0))
);


ALTER TABLE "public"."uhm_race_players" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_race_stages" (
    "match_id" bigint NOT NULL,
    "stage" integer NOT NULL,
    "letter" "text" NOT NULL,
    "winner_id" bigint,
    "winner_name" "text",
    "word" "text",
    "message_id" bigint,
    "finished_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_race_stages_stage_check" CHECK ((("stage" >= 1) AND ("stage" <= 5)))
);


ALTER TABLE "public"."uhm_race_stages" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_rank_managed" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "base_tag" "text" NOT NULL,
    "applied_tag" "text",
    "planned_tag" "text",
    "blocked" boolean DEFAULT false NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_rank_managed" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_rank_notes" (
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "last_error" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_rank_notes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_score_config" (
    "id" boolean DEFAULT true NOT NULL,
    "v2_since" timestamp with time zone NOT NULL,
    CONSTRAINT "uhm_score_config_id_check" CHECK ("id")
);


ALTER TABLE "public"."uhm_score_config" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_score_dooz_awards" (
    "game_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "low_user" bigint NOT NULL,
    "high_user" bigint NOT NULL,
    "score_day" "date" NOT NULL,
    "eligible" boolean NOT NULL,
    "reason" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_score_dooz_awards" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_score_events" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "game_kind" "text" NOT NULL,
    "source_id" bigint NOT NULL,
    "event_key" "text" NOT NULL,
    "points" integer NOT NULL,
    "occurred_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uhm_score_events_game_kind_check" CHECK (("game_kind" = ANY (ARRAY['dooz'::"text", 'word'::"text", 'number'::"text", 'either'::"text", 'chain'::"text", 'quiz'::"text", 'duel'::"text", 'bonus'::"text", 'medal'::"text", 'wordle'::"text"]))),
    CONSTRAINT "uhm_score_events_points_check" CHECK ((("points" <> 0) AND ("points" >= '-10000000'::integer) AND ("points" <= 10000000)))
);


ALTER TABLE "public"."uhm_score_events" OWNER TO "postgres";


ALTER TABLE "public"."uhm_score_events" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_score_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."uhm_sessions" (
    "user_id" bigint NOT NULL,
    "state" "text" DEFAULT 'idle'::"text" NOT NULL,
    "data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_custom" (
    "token" "text" NOT NULL,
    "chat_id" bigint NOT NULL,
    "thread_id" bigint,
    "user_id" bigint NOT NULL,
    "user_name" "text",
    "state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    CONSTRAINT "uhm_wd_custom_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_wd_custom_state_check" CHECK (("state" = ANY (ARRAY['pending'::"text", 'awaiting'::"text", 'used'::"text", 'expired'::"text"])))
);


ALTER TABLE "public"."uhm_wd_custom" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_dict" (
    "key" "text" NOT NULL,
    "len" smallint NOT NULL
);


ALTER TABLE "public"."uhm_wd_dict" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_guesses" (
    "id" bigint NOT NULL,
    "round_id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "user_id" bigint NOT NULL,
    "user_name" "text" NOT NULL,
    "word" "text" NOT NULL,
    "key" "text" NOT NULL,
    "feedback" "text"[] NOT NULL,
    "message_id" bigint,
    "new_greens" integer DEFAULT 0 NOT NULL,
    "msg_deleted" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_wd_guesses" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_wd_guesses_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_wd_guesses_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_wd_guesses_id_seq" OWNED BY "public"."uhm_wd_guesses"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_wd_meta" (
    "key" "text" NOT NULL,
    "value" "jsonb",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_wd_meta" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_rounds" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "thread_id" bigint,
    "board_message_id" bigint,
    "owner_id" bigint DEFAULT 0 NOT NULL,
    "owner_name" "text",
    "mode" "text" NOT NULL,
    "len" smallint NOT NULL,
    "word_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
    "answers" "text"[] NOT NULL,
    "keys" "text"[] NOT NULL,
    "hints" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "solved_by" bigint[] NOT NULL,
    "solved_name" "text"[] NOT NULL,
    "solved_at" integer[] NOT NULL,
    "max_guesses" integer NOT NULL,
    "guess_count" integer DEFAULT 0 NOT NULL,
    "state" "text" DEFAULT 'open'::"text" NOT NULL,
    "is_golden" boolean DEFAULT false NOT NULL,
    "series_id" bigint,
    "stage" integer,
    "setter_id" bigint,
    "setter_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_activity_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "deadline_at" timestamp with time zone,
    "finished_at" timestamp with time zone,
    "last_guess_user" bigint,
    "last_guess_at" timestamp with time zone,
    "revision" integer DEFAULT 0 NOT NULL,
    "settled_rev" integer DEFAULT 0 NOT NULL,
    "timer_render_at" timestamp with time zone,
    "result" "jsonb",
    CONSTRAINT "uhm_wd_rounds_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_wd_rounds_len_check" CHECK ((("len" >= 3) AND ("len" <= 9))),
    CONSTRAINT "uhm_wd_rounds_mode_check" CHECK (("mode" = ANY (ARRAY['classic'::"text", 'twin'::"text", 'blitz'::"text", 'ladder'::"text", 'custom'::"text"]))),
    CONSTRAINT "uhm_wd_rounds_state_check" CHECK (("state" = ANY (ARRAY['open'::"text", 'won'::"text", 'lost'::"text", 'expired'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."uhm_wd_rounds" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_wd_rounds_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_wd_rounds_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_wd_rounds_id_seq" OWNED BY "public"."uhm_wd_rounds"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_wd_seen" (
    "chat_id" bigint NOT NULL,
    "word_id" integer NOT NULL,
    "seen_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."uhm_wd_seen" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_series" (
    "id" bigint NOT NULL,
    "chat_id" bigint NOT NULL,
    "thread_id" bigint,
    "owner_id" bigint DEFAULT 0 NOT NULL,
    "owner_name" "text",
    "lengths" integer[] NOT NULL,
    "stage" integer DEFAULT 1 NOT NULL,
    "state" "text" DEFAULT 'open'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "finished_at" timestamp with time zone,
    "result" "jsonb",
    CONSTRAINT "uhm_wd_series_chat_id_check" CHECK (("chat_id" < 0)),
    CONSTRAINT "uhm_wd_series_state_check" CHECK (("state" = ANY (ARRAY['open'::"text", 'done'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."uhm_wd_series" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_wd_series_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_wd_series_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_wd_series_id_seq" OWNED BY "public"."uhm_wd_series"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_wd_stop" (
    "key" "text" NOT NULL
);


ALTER TABLE "public"."uhm_wd_stop" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."uhm_wd_words" (
    "id" integer NOT NULL,
    "word" "text" NOT NULL,
    "key" "text" NOT NULL,
    "len" smallint NOT NULL,
    "hint" "text",
    "source" "text" DEFAULT 'curated'::"text" NOT NULL,
    "active" boolean DEFAULT true NOT NULL,
    CONSTRAINT "uhm_wd_words_len_check" CHECK ((("len" >= 3) AND ("len" <= 9)))
);


ALTER TABLE "public"."uhm_wd_words" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."uhm_wd_words_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."uhm_wd_words_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."uhm_wd_words_id_seq" OWNED BY "public"."uhm_wd_words"."id";



CREATE TABLE IF NOT EXISTS "public"."uhm_weekly" (
    "id" bigint NOT NULL,
    "weekday" integer NOT NULL,
    "start_time" time without time zone NOT NULL,
    "end_time" time without time zone NOT NULL,
    CONSTRAINT "uhm_weekly_check" CHECK (("start_time" < "end_time")),
    CONSTRAINT "uhm_weekly_weekday_check" CHECK ((("weekday" >= 1) AND ("weekday" <= 7)))
);


ALTER TABLE "public"."uhm_weekly" OWNER TO "postgres";


ALTER TABLE "public"."uhm_weekly" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."uhm_weekly_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE ONLY "public"."uhm_duels" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_duels_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_fun_guesses" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_fun_guesses_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_wd_guesses" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_wd_guesses_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_wd_rounds" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_wd_rounds_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_wd_series" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_wd_series_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_wd_words" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."uhm_wd_words_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."uhm_analytics_messages"
    ADD CONSTRAINT "uhm_analytics_messages_pkey" PRIMARY KEY ("update_id");



ALTER TABLE ONLY "public"."uhm_analytics_meta"
    ADD CONSTRAINT "uhm_analytics_meta_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_analytics_seen"
    ADD CONSTRAINT "uhm_analytics_seen_pkey" PRIMARY KEY ("update_id");



ALTER TABLE ONLY "public"."uhm_analytics_sessions"
    ADD CONSTRAINT "uhm_analytics_sessions_pkey" PRIMARY KEY ("admin_id");



ALTER TABLE ONLY "public"."uhm_analytics_users"
    ADD CONSTRAINT "uhm_analytics_users_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."uhm_bookings"
    ADD CONSTRAINT "uhm_bookings_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_chain_cleanup_messages"
    ADD CONSTRAINT "uhm_chain_cleanup_messages_pkey" PRIMARY KEY ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_chain_dictionary_import"
    ADD CONSTRAINT "uhm_chain_dictionary_import_pkey" PRIMARY KEY ("source");



ALTER TABLE ONLY "public"."uhm_chain_dictionary"
    ADD CONSTRAINT "uhm_chain_dictionary_pkey" PRIMARY KEY ("word");



ALTER TABLE ONLY "public"."uhm_chain_rounds"
    ADD CONSTRAINT "uhm_chain_rounds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_chain_turns"
    ADD CONSTRAINT "uhm_chain_turns_chat_id_message_id_key" UNIQUE ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_chain_turns"
    ADD CONSTRAINT "uhm_chain_turns_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_chain_turns"
    ADD CONSTRAINT "uhm_chain_turns_round_id_word_key" UNIQUE ("round_id", "word");



ALTER TABLE ONLY "public"."uhm_channels"
    ADD CONSTRAINT "uhm_channels_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_channels"
    ADD CONSTRAINT "uhm_channels_username_key" UNIQUE ("username");



ALTER TABLE ONLY "public"."uhm_chat_members"
    ADD CONSTRAINT "uhm_chat_members_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_config"
    ADD CONSTRAINT "uhm_config_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_dooz_games"
    ADD CONSTRAINT "uhm_dooz_games_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_dooz_rating_matches"
    ADD CONSTRAINT "uhm_dooz_rating_matches_pkey" PRIMARY KEY ("game_id");



ALTER TABLE ONLY "public"."uhm_dooz_ratings"
    ADD CONSTRAINT "uhm_dooz_ratings_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_duels"
    ADD CONSTRAINT "uhm_duels_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_exceptions"
    ADD CONSTRAINT "uhm_exceptions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_fun_bank"
    ADD CONSTRAINT "uhm_fun_bank_pkey" PRIMARY KEY ("kind", "item_id");



ALTER TABLE ONLY "public"."uhm_fun_guesses"
    ADD CONSTRAINT "uhm_fun_guesses_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_fun_points"
    ADD CONSTRAINT "uhm_fun_points_pkey" PRIMARY KEY ("round_id");



ALTER TABLE ONLY "public"."uhm_fun_rounds"
    ADD CONSTRAINT "uhm_fun_rounds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_fun_seen"
    ADD CONSTRAINT "uhm_fun_seen_pkey" PRIMARY KEY ("chat_id", "kind", "item_id");



ALTER TABLE ONLY "public"."uhm_fun_votes"
    ADD CONSTRAINT "uhm_fun_votes_pkey" PRIMARY KEY ("round_id", "user_id");



ALTER TABLE ONLY "public"."uhm_group_activity_messages"
    ADD CONSTRAINT "uhm_group_activity_messages_chat_id_message_id_key" UNIQUE ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_group_activity_messages"
    ADD CONSTRAINT "uhm_group_activity_messages_pkey" PRIMARY KEY ("update_id");



ALTER TABLE ONLY "public"."uhm_group_cleanup"
    ADD CONSTRAINT "uhm_group_cleanup_pkey" PRIMARY KEY ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_group_guides"
    ADD CONSTRAINT "uhm_group_guides_pkey" PRIMARY KEY ("chat_id");



ALTER TABLE ONLY "public"."uhm_group_sparks"
    ADD CONSTRAINT "uhm_group_sparks_pkey" PRIMARY KEY ("chat_id");



ALTER TABLE ONLY "public"."uhm_idle_groups"
    ADD CONSTRAINT "uhm_idle_groups_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_idle_manual_items"
    ADD CONSTRAINT "uhm_idle_manual_items_pkey" PRIMARY KEY ("request_id", "chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_idle_manual_requests"
    ADD CONSTRAINT "uhm_idle_manual_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_idle_messages"
    ADD CONSTRAINT "uhm_idle_messages_pkey" PRIMARY KEY ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_idle_users"
    ADD CONSTRAINT "uhm_idle_users_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."uhm_notification_admins"
    ADD CONSTRAINT "uhm_notification_admins_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."uhm_notification_outbox"
    ADD CONSTRAINT "uhm_notification_outbox_booking_id_event_recipient_id_key" UNIQUE ("booking_id", "event", "recipient_id");



ALTER TABLE ONLY "public"."uhm_notification_outbox"
    ADD CONSTRAINT "uhm_notification_outbox_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_number_messages"
    ADD CONSTRAINT "uhm_number_messages_pkey" PRIMARY KEY ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_player_progress"
    ADD CONSTRAINT "uhm_player_progress_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_questions"
    ADD CONSTRAINT "uhm_questions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_race_feedback"
    ADD CONSTRAINT "uhm_race_feedback_pkey" PRIMARY KEY ("match_id", "user_id");



ALTER TABLE ONLY "public"."uhm_race_matches"
    ADD CONSTRAINT "uhm_race_matches_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_race_messages"
    ADD CONSTRAINT "uhm_race_messages_pkey" PRIMARY KEY ("chat_id", "message_id");



ALTER TABLE ONLY "public"."uhm_race_players"
    ADD CONSTRAINT "uhm_race_players_pkey" PRIMARY KEY ("match_id", "user_id");



ALTER TABLE ONLY "public"."uhm_race_stages"
    ADD CONSTRAINT "uhm_race_stages_pkey" PRIMARY KEY ("match_id", "stage");



ALTER TABLE ONLY "public"."uhm_rank_jobs"
    ADD CONSTRAINT "uhm_rank_jobs_pkey" PRIMARY KEY ("chat_id");



ALTER TABLE ONLY "public"."uhm_rank_managed"
    ADD CONSTRAINT "uhm_rank_managed_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_rank_notes"
    ADD CONSTRAINT "uhm_rank_notes_pkey" PRIMARY KEY ("chat_id", "user_id");



ALTER TABLE ONLY "public"."uhm_score_config"
    ADD CONSTRAINT "uhm_score_config_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_score_dooz_awards"
    ADD CONSTRAINT "uhm_score_dooz_awards_pkey" PRIMARY KEY ("game_id");



ALTER TABLE ONLY "public"."uhm_score_events"
    ADD CONSTRAINT "uhm_score_events_game_kind_source_id_user_id_event_key_key" UNIQUE ("game_kind", "source_id", "user_id", "event_key");



ALTER TABLE ONLY "public"."uhm_score_events"
    ADD CONSTRAINT "uhm_score_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_sessions"
    ADD CONSTRAINT "uhm_sessions_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."uhm_wd_custom"
    ADD CONSTRAINT "uhm_wd_custom_pkey" PRIMARY KEY ("token");



ALTER TABLE ONLY "public"."uhm_wd_dict"
    ADD CONSTRAINT "uhm_wd_dict_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."uhm_wd_guesses"
    ADD CONSTRAINT "uhm_wd_guesses_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_wd_guesses"
    ADD CONSTRAINT "uhm_wd_guesses_round_id_key_key" UNIQUE ("round_id", "key");



ALTER TABLE ONLY "public"."uhm_wd_meta"
    ADD CONSTRAINT "uhm_wd_meta_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."uhm_wd_rounds"
    ADD CONSTRAINT "uhm_wd_rounds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_wd_seen"
    ADD CONSTRAINT "uhm_wd_seen_pkey" PRIMARY KEY ("chat_id", "word_id");



ALTER TABLE ONLY "public"."uhm_wd_series"
    ADD CONSTRAINT "uhm_wd_series_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_wd_stop"
    ADD CONSTRAINT "uhm_wd_stop_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."uhm_wd_words"
    ADD CONSTRAINT "uhm_wd_words_key_key" UNIQUE ("key");



ALTER TABLE ONLY "public"."uhm_wd_words"
    ADD CONSTRAINT "uhm_wd_words_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_weekly"
    ADD CONSTRAINT "uhm_weekly_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."uhm_weekly"
    ADD CONSTRAINT "uhm_weekly_weekday_start_time_end_time_key" UNIQUE ("weekday", "start_time", "end_time");



CREATE INDEX "uhm_analytics_messages_user" ON "public"."uhm_analytics_messages" USING "btree" ("user_id", "update_id" DESC);



CREATE INDEX "uhm_analytics_users_last" ON "public"."uhm_analytics_users" USING "btree" ("last_seen" DESC);



CREATE INDEX "uhm_analytics_users_name" ON "public"."uhm_analytics_users" USING "btree" ("lower"("username"));



CREATE INDEX "uhm_bookings_active_time" ON "public"."uhm_bookings" USING "btree" ("starts_at", "ends_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'confirmed'::"text"]));



CREATE INDEX "uhm_bookings_user" ON "public"."uhm_bookings" USING "btree" ("user_id", "starts_at" DESC);



CREATE INDEX "uhm_chain_cleanup_messages_round" ON "public"."uhm_chain_cleanup_messages" USING "btree" ("round_id");



CREATE UNIQUE INDEX "uhm_chain_one_open" ON "public"."uhm_chain_rounds" USING "btree" ("chat_id") WHERE ("state" = 'open'::"text");



CREATE INDEX "uhm_chain_turns_by_round" ON "public"."uhm_chain_turns" USING "btree" ("round_id", "id");



CREATE INDEX "uhm_chat_members_global_username_idx" ON "public"."uhm_chat_members" USING "btree" ("username_lower", "updated_at" DESC) WHERE ("username_lower" IS NOT NULL);



CREATE INDEX "uhm_chat_members_username_idx" ON "public"."uhm_chat_members" USING "btree" ("chat_id", "username_lower") WHERE ("username_lower" IS NOT NULL);



CREATE INDEX "uhm_dooz_expiry" ON "public"."uhm_dooz_games" USING "btree" ("expires_at") WHERE ("status" = ANY (ARRAY['waiting'::"text", 'playing'::"text"]));



CREATE INDEX "uhm_dooz_group_player" ON "public"."uhm_dooz_games" USING "btree" ("chat_id", "x_user_id", "status");



CREATE INDEX "uhm_dooz_rating_group" ON "public"."uhm_dooz_ratings" USING "btree" ("chat_id", "rating" DESC);



CREATE INDEX "uhm_dooz_rating_pair" ON "public"."uhm_dooz_rating_matches" USING "btree" ("chat_id", "finished_at" DESC, "x_user_id", "o_user_id");



CREATE INDEX "uhm_dooz_standings_idx" ON "public"."uhm_dooz_games" USING "btree" ("chat_id", "updated_at" DESC) WHERE ("status" = ANY (ARRAY['won'::"text", 'draw'::"text"]));



CREATE INDEX "uhm_duels_chat_active_idx" ON "public"."uhm_duels" USING "btree" ("chat_id", "status", "expires_at") WHERE ("status" = ANY (ARRAY['setup'::"text", 'waiting'::"text", 'playing'::"text"]));



CREATE INDEX "uhm_exceptions_time" ON "public"."uhm_exceptions" USING "btree" ("starts_at", "ends_at");



CREATE INDEX "uhm_fun_guesses_round_idx" ON "public"."uhm_fun_guesses" USING "btree" ("round_id", "created_at");



CREATE UNIQUE INDEX "uhm_fun_open_round" ON "public"."uhm_fun_rounds" USING "btree" ("chat_id", "kind") WHERE ("state" = 'open'::"text");



CREATE INDEX "uhm_fun_point_group" ON "public"."uhm_fun_points" USING "btree" ("chat_id", "user_id");



CREATE INDEX "uhm_fun_rounds_reveal_idx" ON "public"."uhm_fun_rounds" USING "btree" ("reveal_at") WHERE (("state" = 'open'::"text") AND ("reveal_at" IS NOT NULL));



CREATE INDEX "uhm_group_activity_chat_time" ON "public"."uhm_group_activity_messages" USING "btree" ("chat_id", "sent_at" DESC, "update_id" DESC);



CREATE INDEX "uhm_group_activity_retention" ON "public"."uhm_group_activity_messages" USING "btree" ("received_at");



CREATE INDEX "uhm_group_activity_user_time" ON "public"."uhm_group_activity_messages" USING "btree" ("chat_id", "user_id", "sent_at" DESC);



CREATE INDEX "uhm_group_cleanup_due" ON "public"."uhm_group_cleanup" USING "btree" ("next_at") WHERE ("state" = 'pending'::"text");



CREATE INDEX "uhm_idle_queue" ON "public"."uhm_idle_messages" USING "btree" ("next_at", "chat_id") WHERE ("state" = 'pending'::"text");



CREATE INDEX "uhm_notification_due_idx" ON "public"."uhm_notification_outbox" USING "btree" ("available_at", "id") WHERE ("state" = 'pending'::"text");



CREATE UNIQUE INDEX "uhm_race_one_active_group" ON "public"."uhm_race_matches" USING "btree" ("chat_id") WHERE ("state" = ANY (ARRAY['lobby'::"text", 'playing'::"text"]));



CREATE INDEX "uhm_score_dooz_pair_day" ON "public"."uhm_score_dooz_awards" USING "btree" ("chat_id", "low_user", "high_user", "score_day") WHERE "eligible";



CREATE INDEX "uhm_score_events_group_user" ON "public"."uhm_score_events" USING "btree" ("chat_id", "user_id", "occurred_at" DESC);



CREATE INDEX "uhm_score_events_round" ON "public"."uhm_score_events" USING "btree" ("game_kind", "source_id", "user_id");



CREATE INDEX "uhm_wd_custom_user" ON "public"."uhm_wd_custom" USING "btree" ("user_id", "state");



CREATE INDEX "uhm_wd_guesses_round" ON "public"."uhm_wd_guesses" USING "btree" ("round_id", "id");



CREATE UNIQUE INDEX "uhm_wd_rounds_one_open" ON "public"."uhm_wd_rounds" USING "btree" ("chat_id") WHERE ("state" = 'open'::"text");



CREATE INDEX "uhm_wd_rounds_open_scan" ON "public"."uhm_wd_rounds" USING "btree" ("state") WHERE ("state" = 'open'::"text");



CREATE INDEX "uhm_wd_rounds_series" ON "public"."uhm_wd_rounds" USING "btree" ("series_id");



CREATE INDEX "uhm_wd_words_len" ON "public"."uhm_wd_words" USING "btree" ("len") WHERE "active";



CREATE OR REPLACE TRIGGER "trg_register_guide_dooz" AFTER INSERT ON "public"."uhm_dooz_games" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_register_game_group_guide_trg"();



CREATE OR REPLACE TRIGGER "trg_register_guide_duels" AFTER INSERT ON "public"."uhm_duels" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_register_game_group_guide_trg"();



CREATE OR REPLACE TRIGGER "trg_register_guide_fun" AFTER INSERT ON "public"."uhm_fun_rounds" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_register_game_group_guide_trg"();



CREATE OR REPLACE TRIGGER "trg_register_guide_race" AFTER INSERT ON "public"."uhm_race_matches" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_register_game_group_guide_trg"();



CREATE OR REPLACE TRIGGER "uhm_chain_cleanup_when_finished" AFTER UPDATE OF "state" ON "public"."uhm_chain_rounds" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_chain_cleanup_on_finish"();



CREATE OR REPLACE TRIGGER "uhm_dooz_rating_finalized" AFTER UPDATE OF "status" ON "public"."uhm_dooz_games" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_dooz_elo_trigger"();



CREATE OR REPLACE TRIGGER "uhm_expired_notification" AFTER UPDATE OF "status" ON "public"."uhm_bookings" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_on_expired"();



CREATE OR REPLACE TRIGGER "uhm_idle_capture_trigger" AFTER INSERT ON "public"."uhm_group_activity_messages" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_idle_capture"();



CREATE OR REPLACE TRIGGER "uhm_number_end_cleanup_trigger" AFTER UPDATE OF "state" ON "public"."uhm_fun_rounds" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_number_end_cleanup"();



CREATE OR REPLACE TRIGGER "uhm_rank_dooz_trigger" AFTER UPDATE OF "status" ON "public"."uhm_dooz_games" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_rank_score_changed"();



CREATE OR REPLACE TRIGGER "uhm_rank_fun_point_trigger" AFTER INSERT ON "public"."uhm_fun_points" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_rank_score_changed"();



CREATE OR REPLACE TRIGGER "uhm_rank_score_event_trigger" AFTER INSERT ON "public"."uhm_score_events" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_rank_score_changed"();



CREATE OR REPLACE TRIGGER "uhm_score_dooz_finished_trigger" AFTER UPDATE OF "status" ON "public"."uhm_dooz_games" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_score_dooz_finished"();



CREATE OR REPLACE TRIGGER "uhm_score_fun_winner_trigger" BEFORE INSERT ON "public"."uhm_fun_points" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_score_fun_winner"();



CREATE OR REPLACE TRIGGER "uhm_score_number_guess_trigger" AFTER INSERT ON "public"."uhm_fun_guesses" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_score_number_guess"();



CREATE OR REPLACE TRIGGER "uhm_score_vote_trigger" AFTER INSERT ON "public"."uhm_fun_votes" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_score_vote"();



CREATE OR REPLACE TRIGGER "uhm_word_result_cleanup_trigger" AFTER UPDATE OF "state" ON "public"."uhm_fun_rounds" FOR EACH ROW EXECUTE FUNCTION "public"."uhm_word_result_cleanup"();



ALTER TABLE ONLY "public"."uhm_analytics_messages"
    ADD CONSTRAINT "uhm_analytics_messages_update_id_fkey" FOREIGN KEY ("update_id") REFERENCES "public"."uhm_analytics_seen"("update_id");



ALTER TABLE ONLY "public"."uhm_analytics_messages"
    ADD CONSTRAINT "uhm_analytics_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."uhm_analytics_users"("user_id");



ALTER TABLE ONLY "public"."uhm_chain_cleanup_messages"
    ADD CONSTRAINT "uhm_chain_cleanup_messages_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_chain_rounds"("id");



ALTER TABLE ONLY "public"."uhm_chain_turns"
    ADD CONSTRAINT "uhm_chain_turns_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_chain_rounds"("id");



ALTER TABLE ONLY "public"."uhm_dooz_rating_matches"
    ADD CONSTRAINT "uhm_dooz_rating_matches_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "public"."uhm_dooz_games"("id");



ALTER TABLE ONLY "public"."uhm_fun_guesses"
    ADD CONSTRAINT "uhm_fun_guesses_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_fun_rounds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."uhm_fun_points"
    ADD CONSTRAINT "uhm_fun_points_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_fun_rounds"("id");



ALTER TABLE ONLY "public"."uhm_fun_rounds"
    ADD CONSTRAINT "uhm_fun_rounds_kind_item_id_fkey" FOREIGN KEY ("kind", "item_id") REFERENCES "public"."uhm_fun_bank"("kind", "item_id");



ALTER TABLE ONLY "public"."uhm_fun_votes"
    ADD CONSTRAINT "uhm_fun_votes_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_fun_rounds"("id");



ALTER TABLE ONLY "public"."uhm_idle_groups"
    ADD CONSTRAINT "uhm_idle_groups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."uhm_idle_users"("user_id");



ALTER TABLE ONLY "public"."uhm_idle_manual_items"
    ADD CONSTRAINT "uhm_idle_manual_items_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."uhm_idle_manual_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."uhm_idle_manual_requests"
    ADD CONSTRAINT "uhm_idle_manual_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."uhm_idle_users"("user_id");



ALTER TABLE ONLY "public"."uhm_idle_messages"
    ADD CONSTRAINT "uhm_idle_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."uhm_idle_users"("user_id");



ALTER TABLE ONLY "public"."uhm_notification_outbox"
    ADD CONSTRAINT "uhm_notification_outbox_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "public"."uhm_bookings"("id");



ALTER TABLE ONLY "public"."uhm_number_messages"
    ADD CONSTRAINT "uhm_number_messages_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_fun_rounds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."uhm_race_feedback"
    ADD CONSTRAINT "uhm_race_feedback_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "public"."uhm_race_matches"("id");



ALTER TABLE ONLY "public"."uhm_race_messages"
    ADD CONSTRAINT "uhm_race_messages_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "public"."uhm_race_matches"("id");



ALTER TABLE ONLY "public"."uhm_race_players"
    ADD CONSTRAINT "uhm_race_players_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "public"."uhm_race_matches"("id");



ALTER TABLE ONLY "public"."uhm_race_stages"
    ADD CONSTRAINT "uhm_race_stages_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "public"."uhm_race_matches"("id");



ALTER TABLE ONLY "public"."uhm_score_dooz_awards"
    ADD CONSTRAINT "uhm_score_dooz_awards_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "public"."uhm_dooz_games"("id");



ALTER TABLE ONLY "public"."uhm_wd_guesses"
    ADD CONSTRAINT "uhm_wd_guesses_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "public"."uhm_wd_rounds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."uhm_wd_rounds"
    ADD CONSTRAINT "uhm_wd_rounds_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "public"."uhm_wd_series"("id") ON DELETE SET NULL;



ALTER TABLE "public"."uhm_analytics_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_analytics_meta" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_analytics_seen" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_analytics_sessions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_analytics_users" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_bookings" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chain_cleanup_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chain_dictionary" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chain_dictionary_import" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chain_rounds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chain_turns" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_channels" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_chat_members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_config" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_dooz_games" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_dooz_rating_matches" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_dooz_ratings" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_duels" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_exceptions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_fun_bank" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_fun_guesses" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "uhm_fun_guesses_all" ON "public"."uhm_fun_guesses" TO "authenticated", "anon" USING (true) WITH CHECK (true);



ALTER TABLE "public"."uhm_fun_points" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_fun_rounds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_fun_seen" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_fun_votes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_group_activity_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_group_cleanup" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_group_guides" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_group_sparks" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_idle_groups" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_idle_manual_items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_idle_manual_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_idle_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_idle_users" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_notification_admins" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_notification_outbox" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_number_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_player_progress" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_questions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_race_feedback" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_race_matches" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_race_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_race_players" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_race_stages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_rank_jobs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_rank_managed" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_rank_notes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_score_config" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_score_dooz_awards" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_score_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_sessions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_custom" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_dict" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_guesses" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_meta" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_rounds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_seen" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_series" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_stop" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_wd_words" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."uhm_weekly" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_analytics_overview"("p_admin_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_analytics_overview"("p_admin_ids" bigint[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_analytics_record"("p_update_id" bigint, "p_message" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_analytics_record"("p_update_id" bigint, "p_message" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_available_slots"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_available_slots"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_cancel_unattached"("p_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_cancel_unattached"("p_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_cleanup_on_finish"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_cleanup_on_finish"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_expire"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_expire"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_finish"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_finish"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_normalize"("p_text" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_normalize"("p_text" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_pending"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_pending"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_play"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_play"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_play_active"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_play_active"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_play_core"("p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."uhm_chain_published"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_published"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_queue_cleanup"("p_round" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_queue_cleanup"("p_round" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_result_claim"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_result_claim"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_result_release"("p_id" bigint, "p_lease" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_result_release"("p_id" bigint, "p_lease" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_start"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_start"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_chain_track_message"("p_round" bigint, "p_chat" bigint, "p_message" bigint, "p_kind" "text", "p_sent_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_chain_track_message"("p_round" bigint, "p_chat" bigint, "p_message" bigint, "p_kind" "text", "p_sent_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_claim"("p_user_id" bigint, "p_name" "text", "p_username" "text", "p_start" timestamp with time zone, "p_answers" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_claim"("p_user_id" bigint, "p_name" "text", "p_username" "text", "p_start" timestamp with time zone, "p_answers" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_claim_quiet_group_spark"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_claim_quiet_group_spark"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_cleanup_enqueue"("p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_cleanup_enqueue"("p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_cleanup_expire_numbers"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_cleanup_expire_numbers"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_cleanup_extend"("p_chat" bigint, "p_message" bigint, "p_minutes" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_cleanup_extend"("p_chat" bigint, "p_message" bigint, "p_minutes" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_cleanup_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_cleanup_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text") TO "service_role";



GRANT ALL ON TABLE "public"."uhm_group_cleanup" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_cleanup_take"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_cleanup_take"("p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_group"("p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_group"("p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_groups"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_groups"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_message"("p_chat" bigint, "p_update" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_message"("p_chat" bigint, "p_update" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_messages"("p_chat" bigint, "p_user" bigint, "p_offset" integer, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_messages"("p_chat" bigint, "p_user" bigint, "p_offset" integer, "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_record"("p_update_id" bigint, "p_message" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_record"("p_update_id" bigint, "p_message" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dash_user"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dash_user"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_decide"("p_id" bigint, "p_action" "text", "p_user_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_decide"("p_id" bigint, "p_action" "text", "p_user_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_decorated_name"("p_chat" bigint, "p_user" bigint, "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_decorated_name"("p_chat" bigint, "p_user" bigint, "p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_action"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_cell" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_action"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_cell" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_attach"("p_id" bigint, "p_chat" bigint, "p_message" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_attach"("p_id" bigint, "p_chat" bigint, "p_message" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_create"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_target_user" bigint, "p_target_name" "text", "p_stake" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_create"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_target_user" bigint, "p_target_name" "text", "p_stake" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_elo_apply"("p_game_id" bigint) FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."uhm_dooz_elo_trigger"() FROM PUBLIC;



GRANT ALL ON TABLE "public"."uhm_dooz_games" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_json"("g" "public"."uhm_dooz_games") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_json"("g" "public"."uhm_dooz_games") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_rating_result"("p_game_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_rating_result"("p_game_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_resign"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_resign"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_dooz_standings"("p_chat" bigint, "p_user" bigint, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_dooz_standings"("p_chat" bigint, "p_user" bigint, "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_cancel_unattached"("p_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_cancel_unattached"("p_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_claim_roll"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_claim_roll"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_configure"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_action" "text", "p_value" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_configure"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_action" "text", "p_value" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_create"("p_chat" bigint, "p_challenger_id" bigint, "p_challenger_name" "text", "p_challenger_username" "text", "p_opponent_id" bigint, "p_opponent_name" "text", "p_opponent_username" "text", "p_room" "text", "p_stake" integer, "p_all_in" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_create"("p_chat" bigint, "p_challenger_id" bigint, "p_challenger_name" "text", "p_challenger_username" "text", "p_opponent_id" bigint, "p_opponent_name" "text", "p_opponent_username" "text", "p_room" "text", "p_stake" integer, "p_all_in" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_due_timeouts"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_due_timeouts"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_init_state"("p_room" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_init_state"("p_room" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_number_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_number_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_pick_quiz"("p_exclude" integer[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_pick_quiz"("p_exclude" integer[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_play"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_value" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_play"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_action" "text", "p_value" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_record_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint, "p_value" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_record_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint, "p_value" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_release_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_release_roll"("p_id" bigint, "p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text", "p_username" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_rematch"("p_prev_id" bigint, "p_chat" bigint, "p_user" bigint, "p_name" "text", "p_username" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_respond"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_username" "text", "p_action" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_respond"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_username" "text", "p_action" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_set_custom_stake"("p_chat" bigint, "p_user" bigint, "p_stake" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_set_custom_stake"("p_chat" bigint, "p_user" bigint, "p_stake" integer) TO "service_role";



GRANT ALL ON TABLE "public"."uhm_duels" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_settle_internal"("p_duel_id" bigint, "p_final_status" "text", "p_winner_id" bigint, "p_new_state" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_settle_internal"("p_duel_id" bigint, "p_final_status" "text", "p_winner_id" bigint, "p_new_state" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_duel_view"("d" "public"."uhm_duels") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_duel_view"("d" "public"."uhm_duels") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_enqueue_notifications"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_enqueue_notifications"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_finish_notification"("p_id" bigint, "p_lease" "uuid", "p_sent" boolean, "p_permanent" boolean, "p_error" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_finish_notification"("p_id" bigint, "p_lease" "uuid", "p_sent" boolean, "p_permanent" boolean, "p_error" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_action"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_action"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_action_v1_core"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_value" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."uhm_fun_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_attach"("p_id" bigint, "p_chat" bigint, "p_msg" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_cancel_unattached"("p_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_cancel_unattached"("p_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_due_reveals"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_due_reveals"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_finalize_round"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_finalize_round"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_guess"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_guess"("p_id" bigint, "p_chat" bigint, "p_msg" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_standings"("p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_standings"("p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_start"("p_chat" bigint, "p_user" bigint, "p_kind" "text", "p_force_golden" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_fun_view"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_fun_view"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_guide_claim"("p_chat" bigint, "p_target_version" integer, "p_force" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_guide_claim"("p_chat" bigint, "p_target_version" integer, "p_force" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_guide_complete"("p_chat" bigint, "p_message_id" bigint, "p_is_pinned" boolean, "p_version" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_guide_complete"("p_chat" bigint, "p_message_id" bigint, "p_is_pinned" boolean, "p_version" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_guide_pending_auto"("p_target_version" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_guide_pending_auto"("p_target_version" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_capture"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."uhm_idle_check"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_check"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_due"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_due"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text", "p_retry_seconds" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_finish"("p_chat" bigint, "p_message" bigint, "p_lease" "uuid", "p_deleted" boolean, "p_error" "text", "p_retry_seconds" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_manual_confirm"("p_user" bigint, "p_request" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_manual_confirm"("p_user" bigint, "p_request" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_manual_groups"("p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_manual_groups"("p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_manual_preview"("p_user" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_manual_preview"("p_user" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_permission_failed"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_permission_failed"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_permission_ok"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_permission_ok"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_idle_take"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_idle_take"("p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_iran_week_start"("p_ref" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_iran_week_start"("p_ref" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_leaderboard_view"("p_chat" bigint, "p_mode" "text", "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_leaderboard_view"("p_chat" bigint, "p_mode" "text", "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_mastermind_squares"("p_secret" "text", "p_guess" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_mastermind_squares"("p_secret" "text", "p_guess" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_medal_profile"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_medal_profile"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_number_end_cleanup"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_number_end_cleanup"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_number_message_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text", "p_message" bigint, "p_sent_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_number_message_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_guess" "text", "p_message" bigint, "p_sent_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_on_expired"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_on_expired"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_process_engagement"("p_chat" bigint, "p_game_kind" "text", "p_source_id" bigint, "p_winner_id" bigint, "p_winner_name" "text", "p_loser_ids" bigint[], "p_participants" "jsonb", "p_prev_weekly" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_process_engagement"("p_chat" bigint, "p_game_kind" "text", "p_source_id" bigint, "p_winner_id" bigint, "p_winner_name" "text", "p_loser_ids" bigint[], "p_participants" "jsonb", "p_prev_weekly" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_abort_unattached"("p_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_abort_unattached"("p_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_active"("p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_active"("p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_advance"("p_id" bigint, "p_letter" "text", "p_user" bigint, "p_name" "text", "p_word" "text", "p_msg" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_advance"("p_id" bigint, "p_letter" "text", "p_user" bigint, "p_name" "text", "p_word" "text", "p_msg" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_announce_ack"("p_id" bigint, "p_chat" bigint, "p_stage" integer, "p_prompt" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_announce_ack"("p_id" bigint, "p_chat" bigint, "p_stage" integer, "p_prompt" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_attach"("p_id" bigint, "p_chat" bigint, "p_board" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_create"("p_chat" bigint, "p_user" bigint, "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_create"("p_chat" bigint, "p_user" bigint, "p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_expire"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_expire"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_feedback_allowed"("p_id" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_feedback_allowed"("p_id" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_guess"("p_chat" bigint, "p_user" bigint, "p_name" "text", "p_msg" bigint, "p_word" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_lobby"("p_id" bigint, "p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_action" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_lobby"("p_id" bigint, "p_chat" bigint, "p_board" bigint, "p_user" bigint, "p_name" "text", "p_action" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_pending"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_pending"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_prompt_claim"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_prompt_claim"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_prompt_complete"("p_id" bigint, "p_stage" integer, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_prompt_complete"("p_id" bigint, "p_stage" integer, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_prompt_release"("p_id" bigint, "p_lease" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_prompt_release"("p_id" bigint, "p_lease" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_queue"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_queue"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_result_claim"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_result_claim"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_result_complete"("p_id" bigint, "p_lease" "uuid", "p_message" bigint, "p_sent_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_result_release"("p_id" bigint, "p_lease" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_result_release"("p_id" bigint, "p_lease" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_track"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_track"("p_id" bigint, "p_chat" bigint, "p_message" bigint, "p_sent_at" timestamp with time zone, "p_kind" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_race_view"("p_id" bigint, "p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_race_view"("p_id" bigint, "p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_block"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_block"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_commit"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_target" "text", "p_remove" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_commit"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_target" "text", "p_remove" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_enqueue"("p_chat" bigint) FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."uhm_rank_finish"("p_chat" bigint, "p_lease" "uuid", "p_revision" bigint, "p_error" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_finish"("p_chat" bigint, "p_lease" "uuid", "p_revision" bigint, "p_error" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_note"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_note"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_error" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_plan"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_base" "text", "p_target" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_plan"("p_chat" bigint, "p_lease" "uuid", "p_user" bigint, "p_base" "text", "p_target" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_score_changed"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_score_changed"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_snapshot"("p_chat" bigint, "p_lease" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_snapshot"("p_chat" bigint, "p_lease" "uuid") TO "service_role";



GRANT ALL ON TABLE "public"."uhm_rank_jobs" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_rank_take"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_rank_take"("p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_register_game_group_guide_trg"() TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_register_game_group_guide_trg"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_register_game_group_guide_trg"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_resolve_username"("p_chat" bigint, "p_username" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_resolve_username"("p_chat" bigint, "p_username" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_score_dooz_finished"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_score_dooz_finished"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_score_fun_winner"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_score_fun_winner"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_score_number_guess"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_score_number_guess"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_score_vote"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_score_vote"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_sync_member"("p_chat" bigint, "p_user" bigint, "p_username" "text", "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_sync_member"("p_chat" bigint, "p_user" bigint, "p_username" "text", "p_name" "text") TO "service_role";



GRANT ALL ON TABLE "public"."uhm_notification_outbox" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_take_notifications"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_take_notifications"("p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_user_available_points"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_user_available_points"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_user_locked_stake"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_user_locked_stake"("p_chat" bigint, "p_user" bigint, "p_exclude_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_user_total_points"("p_chat" bigint, "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_user_total_points"("p_chat" bigint, "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_attach"("p_id" bigint, "p_msg" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_attach"("p_id" bigint, "p_msg" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_cancel"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_cancel"("p_id" bigint) TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_clean"("p" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_clean"("p" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_clean"("p" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_custom_claim"("p_token" "text", "p_user" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_custom_claim"("p_token" "text", "p_user" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_custom_create"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_custom_create"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_custom_submit"("p_user" bigint, "p_name" "text", "p_text" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_custom_submit"("p_user" bigint, "p_name" "text", "p_text" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_due"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_due"() TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_feedback"("p_secret" "text", "p_guess" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_feedback"("p_secret" "text", "p_guess" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_feedback"("p_secret" "text", "p_guess" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_finalize"("p_id" bigint, "p_state" "text", "p_prev_weekly" "jsonb", "p_winner" bigint, "p_winner_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_finalize"("p_id" bigint, "p_state" "text", "p_prev_weekly" "jsonb", "p_winner" bigint, "p_winner_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_flag_clear"("p_key" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_flag_clear"("p_key" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_flag_once"("p_key" "text", "p_value" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_flag_once"("p_key" "text", "p_value" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_fold"("p" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_fold"("p" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_fold"("p" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_guess"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_text" "text", "p_msg" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_guess"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_text" "text", "p_msg" bigint) TO "service_role";



GRANT ALL ON TABLE "public"."uhm_group_guides" TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_guides_pending"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_guides_pending"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_has_work"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_has_work"() TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_is_word"("p_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_is_word"("p_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_is_word"("p_key" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_ladder_next"("p_series" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_ladder_next"("p_series" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_ladder_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_ladder_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_max_guesses"("p_len" integer, "p_mode" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_max_guesses"("p_len" integer, "p_mode" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_max_guesses"("p_len" integer, "p_mode" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_queue_delete"("p_chat" bigint, "p_ids" bigint[], "p_seconds" integer, "p_kind" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_queue_delete"("p_chat" bigint, "p_ids" bigint[], "p_seconds" integer, "p_kind" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_rendered"("p_id" bigint, "p_rev" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_rendered"("p_id" bigint, "p_rev" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."uhm_wd_solve_points"("p_len" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."uhm_wd_solve_points"("p_len" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."uhm_wd_solve_points"("p_len" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_mode" "text", "p_len" integer, "p_series" bigint, "p_stage" integer, "p_custom_word" "text", "p_custom_hint" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_start"("p_chat" bigint, "p_thread" bigint, "p_user" bigint, "p_name" "text", "p_mode" "text", "p_len" integer, "p_series" bigint, "p_stage" integer, "p_custom_word" "text", "p_custom_hint" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_stop"("p_chat" bigint, "p_user" bigint, "p_is_admin" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_stop"("p_chat" bigint, "p_user" bigint, "p_is_admin" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_tick_work"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_tick_work"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_top"("p_chat" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_top"("p_chat" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_wd_view"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_wd_view"("p_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_window_standings"("p_chat" bigint, "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_window_standings"("p_chat" bigint, "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."uhm_word_result_cleanup"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."uhm_word_result_cleanup"() TO "service_role";



GRANT ALL ON TABLE "public"."uhm_analytics_messages" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_analytics_meta" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_analytics_seen" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_analytics_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_analytics_users" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_bookings" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_bookings_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_bookings_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_bookings_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_chain_dictionary" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_chain_dictionary_import" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_chain_rounds" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_chain_rounds_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_chain_rounds_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_chain_rounds_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_chain_turns" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_chain_turns_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_chain_turns_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_chain_turns_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_channels" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_channels_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_channels_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_channels_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_chat_members" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_config" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_dooz_games_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_dooz_games_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_dooz_games_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_dooz_rating_matches" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_dooz_ratings" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_duels_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_duels_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_duels_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_exceptions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_exceptions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_exceptions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_exceptions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_bank" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_guesses" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_fun_guesses_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_fun_guesses_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_fun_guesses_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_points" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_rounds" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_fun_rounds_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_fun_rounds_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_fun_rounds_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_seen" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_fun_votes" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_group_activity_messages" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_group_sparks" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_notification_admins" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_notification_outbox_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_notification_outbox_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_notification_outbox_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_number_messages" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_player_progress" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_questions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_questions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_questions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_questions_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_race_matches_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_race_matches_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_race_matches_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_rank_managed" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_rank_notes" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_score_config" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_score_dooz_awards" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_score_events" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_score_events_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_score_events_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_score_events_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_custom" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_custom" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_custom" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_dict" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_dict" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_dict" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_guesses" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_guesses" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_guesses" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_wd_guesses_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_wd_guesses_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_wd_guesses_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_meta" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_meta" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_meta" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_rounds" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_rounds" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_rounds" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_wd_rounds_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_wd_rounds_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_wd_rounds_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_seen" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_seen" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_seen" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_series" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_series" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_series" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_wd_series_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_wd_series_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_wd_series_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_stop" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_stop" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_stop" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_wd_words" TO "anon";
GRANT ALL ON TABLE "public"."uhm_wd_words" TO "authenticated";
GRANT ALL ON TABLE "public"."uhm_wd_words" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_wd_words_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_wd_words_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_wd_words_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."uhm_weekly" TO "service_role";



GRANT ALL ON SEQUENCE "public"."uhm_weekly_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."uhm_weekly_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."uhm_weekly_id_seq" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







