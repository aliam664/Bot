// Delete opted-in users' observed group messages only after group-specific inactivity.
// The database owns identity, quiet-time checks, queues and per-message leases.
const env=n=>Deno.env.get(n)||'';
const BASE=env('SUPABASE_URL'), KEY=env('SUPABASE_SERVICE_ROLE_KEY'), TOKEN=env('TELEGRAM_BOT_TOKEN'), SECRET=env('UHM_JOB_SECRET');
const botId=Number(TOKEN.split(':')[0]);
async function rpc(name,body={}){
 const r=await fetch(`${BASE}/rest/v1/rpc/uhm_idle_${name}`,{method:'POST',headers:{apikey:KEY,Authorization:`Bearer ${KEY}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!r.ok)throw Error('idle database '+name+' '+r.status);
 return r.json();
}
async function tg(method,body){
 try{
  const r=await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const j=await r.json();return {ok:r.ok&&j.ok,result:j.result,description:String(j.description||''),status:r.status,retry:Number(j.parameters?.retry_after)||300};
 }catch(_){return {ok:false,status:0,description:'network error',retry:300}}
}
async function finish(x,deleted,error,retry=300){return rpc('finish',{p_chat:x.chat_id,p_message:x.message_id,p_lease:x.lease_id,p_deleted:deleted,p_error:error,p_retry_seconds:retry})}
async function worker(){
 const items=await rpc('take',{p_limit:10});let deleted=0,failed=0,deferred=0;const access=new Map();
 for(let i=0;i<items.length;i++){
  const x=items[i];
  const key=`${x.chat_id}:${x.user_id}`;
  if(!access.has(key)){
   const member=Number.isSafeInteger(botId)&&botId>0?await tg('getChatMember',{chat_id:x.chat_id,user_id:botId}):{ok:false};
   const hasRight=member.ok&&(member.result?.status==='creator'||(member.result?.status==='administrator'&&member.result?.can_delete_messages===true));
   if(!hasRight){await rpc('permission_failed',{p_chat:x.chat_id,p_user:x.user_id});access.set(key,false)}
   else access.set(key,await rpc('permission_ok',{p_chat:x.chat_id,p_user:x.user_id}));
  }
  if(!access.get(key)){await finish(x,false,'no deletion permission or safety pause',300);deferred++;continue}
  if(!await rpc('check',{p_chat:x.chat_id,p_message:x.message_id,p_lease:x.lease_id})){deferred++;continue}
  const res=await tg('deleteMessage',{chat_id:x.chat_id,message_id:x.message_id});
  if(res.ok||(res.status===400&&/message to delete not found/i.test(res.description))){await finish(x,true,null);deleted++}
  else{await finish(x,false,`telegram ${res.status}`,res.retry);failed++;if(res.status===429){for(const rest of items.slice(i+1)){await finish(rest,false,'telegram rate limit',res.retry);deferred++}break}}
 }
 return {leased:items.length,deleted,failed,deferred};
}
Deno.serve(async req=>{
 if(req.method!=='POST')return new Response('Method not allowed',{status:405});
 if(!BASE||!KEY||!TOKEN||!SECRET)return new Response('Not configured',{status:503});
 if(req.headers.get('x-uhm-job-secret')!==SECRET)return new Response('Unauthorized',{status:401});
 try{return Response.json(await worker())}catch(e){console.error('idle cleanup failure',String(e));return new Response('Job error',{status:500})}
});
