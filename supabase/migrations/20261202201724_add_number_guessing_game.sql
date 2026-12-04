-- Allow the new 'number' game kind on rounds and bank
ALTER TABLE public.uhm_fun_rounds DROP CONSTRAINT IF EXISTS uhm_fun_rounds_kind_check;
ALTER TABLE public.uhm_fun_rounds ADD CONSTRAINT uhm_fun_rounds_kind_check CHECK (kind = ANY (ARRAY['quiz'::text, 'word'::text, 'either'::text, 'number'::text]));

ALTER TABLE public.uhm_fun_bank DROP CONSTRAINT IF EXISTS uhm_fun_bank_kind_check;
ALTER TABLE public.uhm_fun_bank ADD CONSTRAINT uhm_fun_bank_kind_check CHECK (kind = ANY (ARRAY['quiz'::text, 'word'::text, 'either'::text, 'number'::text]));

-- Dummy bank entry so the (kind, item_id) FK is satisfiable for number rounds
INSERT INTO public.uhm_fun_bank(kind, item_id, payload)
VALUES ('number', 0, '{"note":"random 4-digit number guessing game; no static content needed"}'::jsonb)
ON CONFLICT (kind, item_id) DO NOTHING;

-- Guess history for the number game
CREATE TABLE IF NOT EXISTS public.uhm_fun_guesses (
  id bigserial PRIMARY KEY,
  round_id bigint NOT NULL REFERENCES public.uhm_fun_rounds(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL,
  user_id bigint NOT NULL,
  user_name text,
  guess text NOT NULL,
  feedback text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS uhm_fun_guesses_round_idx ON public.uhm_fun_guesses(round_id, created_at);
ALTER TABLE public.uhm_fun_guesses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS uhm_fun_guesses_all ON public.uhm_fun_guesses;
CREATE POLICY uhm_fun_guesses_all ON public.uhm_fun_guesses FOR ALL TO authenticated, anon USING (true) WITH CHECK (true);

-- Extended start: supports the 'number' kind (random 4-digit code, 60-min expiry)
CREATE OR REPLACE FUNCTION public.uhm_fun_start(p_chat bigint, p_user bigint, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare b public.uhm_fun_bank%rowtype;r public.uhm_fun_rounds%rowtype;opts jsonb;answer text;
begin
  if p_chat>=0 or p_user<=0 then return jsonb_build_object('error','invalid'); end if;
  if p_kind='number' then
    if exists(select 1 from public.uhm_fun_rounds where chat_id=p_chat and created_at>now()-interval '10 seconds') then return jsonb_build_object('error','cooldown'); end if;
    update public.uhm_fun_rounds set state='expired' where chat_id=p_chat and kind='number' and state='open' and expires_at<=now();
    if exists(select 1 from public.uhm_fun_rounds where chat_id=p_chat and kind='number' and state='open') then return jsonb_build_object('error','already_open'); end if;
    insert into public.uhm_fun_rounds(chat_id,kind,item_id,owner_id,prompt,secret_answer,expires_at)
      values(p_chat,'number',0,p_user,'یک عدد ۴ رقمی (۰۰۰۰ تا ۹۹۹۹) انتخاب شد. روی پیام بازی ریپلای بزن و عددت رو بفرست.', lpad(floor(random()*10000)::text,4,'0'), now()+interval '60 minutes')
      returning * into r;
    return jsonb_build_object('round',public.uhm_fun_view(r.id));
  end if;
  if p_kind not in ('quiz','word','either') then return jsonb_build_object('error','invalid'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_chat::text||':'||p_kind,0));
  update public.uhm_fun_rounds set state='expired' where chat_id=p_chat and kind=p_kind and state='open' and expires_at<=now();
  if exists(select 1 from public.uhm_fun_rounds where chat_id=p_chat and kind=p_kind and state='open') then return jsonb_build_object('error','already_open'); end if;
  if exists(select 1 from public.uhm_fun_rounds where chat_id=p_chat and created_at>now()-interval '10 seconds') then return jsonb_build_object('error','cooldown'); end if;
  select * into b from public.uhm_fun_bank k where k.kind=p_kind and not exists(select 1 from public.uhm_fun_seen s where s.chat_id=p_chat and s.kind=k.kind and s.item_id=k.item_id) order by random() limit 1;
  if not found then return jsonb_build_object('error','exhausted'); end if;
  if p_kind='quiz' then select jsonb_agg(v order by random()) into opts from jsonb_array_elements(b.payload->'options') v; answer:=b.payload->'options'->>0;
  elsif p_kind='either' then opts:=b.payload->'options';
  else answer:=translate(b.payload->>'word', chr(0x064A)||chr(0x0643), chr(0x06CC)||chr(0x06A9));
  end if;
  insert into public.uhm_fun_rounds(chat_id,kind,item_id,owner_id,prompt,options,secret_answer) values(p_chat,p_kind,b.item_id,p_user,case when p_kind='quiz' then b.payload->>'question' when p_kind='word' then b.payload->>'hint' else 'تو کدوم رو انتخاب می‌کنی؟' end,opts,answer) returning * into r;
  insert into public.uhm_fun_seen(chat_id,kind,item_id) values(p_chat,p_kind,b.item_id);
  return jsonb_build_object('round',public.uhm_fun_view(r.id));
end $function$;

-- Extended view: returns guess history + reveals answer for number
CREATE OR REPLACE FUNCTION public.uhm_fun_view(p_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r public.uhm_fun_rounds%rowtype;mask text:='';ch text;i int;counts jsonb;g jsonb;
begin
  select * into r from public.uhm_fun_rounds where id=p_id;
  if not found then return null; end if;
  if r.kind='word' then
    for i in 1..char_length(r.secret_answer) loop
      ch:=substr(r.secret_answer,i,1);
      mask:=mask || case when ch in (' ','‌','-') then ch when position(ch in r.guessed)>0 or r.state<>'open' then ch else chr(0xFF3F) end;
    end loop;
  end if;
  if r.kind='either' then
    select jsonb_build_array(count(*) filter(where choice=0),count(*) filter(where choice=1)) into counts from public.uhm_fun_votes where round_id=r.id;
  end if;
  g:=null;
  if r.kind='number' then
    select jsonb_agg(jsonb_build_object('squares',feedback,'digits',guess,'name',coalesce(user_name,'بازیکن')) order by created_at) into g from public.uhm_fun_guesses where round_id=r.id;
  end if;
  return jsonb_build_object('id',r.id,'chat_id',r.chat_id,'message_id',r.message_id,'kind',r.kind,'state',r.state,'prompt',r.prompt,'options',r.options,'mask',mask,'guessed',r.guessed,'mistakes',r.mistakes,'winner_name',r.winner_name,'counts',counts,'guesses',g,'answer',case when r.state in ('done','expired') and r.kind in ('quiz','number') then r.secret_answer else null end,'expires_at',r.expires_at);
end $function$;

-- New: submit a 4-digit guess for the number game (Wordle-style feedback)
CREATE OR REPLACE FUNCTION public.uhm_fun_guess(p_id bigint, p_chat bigint, p_msg bigint, p_user bigint, p_name text, p_guess text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r public.uhm_fun_rounds%rowtype;
  clean_name text:=left(coalesce(nullif(trim(p_name),''),'بازیکن'),80);
  t text; gg text; fb text:=''; used boolean[]; i int; j int; d char; win boolean:=false;
begin
  if p_guess !~ '^[0-9]{4}$' then return jsonb_build_object('error','invalid'); end if;
  select * into r from public.uhm_fun_rounds where id=p_id and chat_id=p_chat and message_id=p_msg and kind='number' for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if r.state<>'open' then return jsonb_build_object('error','closed','round',public.uhm_fun_view(r.id)); end if;
  if r.expires_at<=now() then update public.uhm_fun_rounds set state='expired' where id=r.id; return jsonb_build_object('error','expired','round',public.uhm_fun_view(r.id)); end if;
  t:=r.secret_answer; gg:=p_guess; used:=array[false,false,false,false];
  for i in 1..4 loop
    if substr(gg,i,1)=substr(t,i,1) then fb:=fb||'G'; used[i]:=true; else fb:=fb||'.'; end if;
  end loop;
  for i in 1..4 loop
    if substr(fb,i,1)='G' then continue; end if;
    d:=substr(gg,i,1);
    for j in 1..4 loop
      if not used[j] and substr(t,j,1)=d then used[j]:=true; fb:=overlay(fb placing 'Y' from i); exit; end if;
    end loop;
    if substr(fb,i,1)<>'Y' then fb:=overlay(fb placing 'X' from i); end if;
  end loop;
  insert into public.uhm_fun_guesses(round_id,chat_id,user_id,user_name,guess,feedback) values(r.id,r.chat_id,p_user,clean_name,gg,fb);
  win:=(fb='GGGG');
  if win then
    update public.uhm_fun_rounds set state='done',winner_id=p_user,winner_name=clean_name where id=r.id;
    insert into public.uhm_fun_points(round_id,chat_id,user_id,user_name,points) values(r.id,r.chat_id,p_user,clean_name,3) on conflict do nothing;
  end if;
  return jsonb_build_object('round',public.uhm_fun_view(r.id),'feedback',fb,'guess',gg,'win',win);
end $function$;
