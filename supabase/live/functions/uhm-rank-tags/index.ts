// Rank tag synchronizer. Never overwrite an externally changed tag or title.
const env=n=>Deno.env.get(n)||'';
const BASE=env('SUPABASE_URL'),KEY=env('SUPABASE_SERVICE_ROLE_KEY'),TOKEN=env('TELEGRAM_BOT_TOKEN'),SECRET=env('UHM_JOB_SECRET');
const suffix=['𝟏ˢᵗ','𝟐ⁿᵈ','𝟑ʳᵈ'];
async function rpc(n,body){const res=await fetch(`${BASE}/rest/v1/rpc/uhm_rank_${n}`,{method:'POST',headers:{apikey:KEY,Authorization:`Bearer ${KEY}`,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!res.ok)throw Error('database '+res.status);return await res.json()}
async function telegram(method,body){const r=await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok||!data.ok)throw Error(`telegram ${r.status}: ${String(data.description||'').slice(0,120)}`);return data.result}
async function reconcile(job){
 const lease=job.lease_id,chat=job.chat_id;
 const snap=await rpc('snapshot',{p_chat:chat,p_lease:lease});if(!snap)throw Error('lease expired');
 const leaders=snap.leaders||[],states=snap.managed||[];
 const stateMap=new Map(states.map(s=>[String(s.user_id),s]));
 const targets=new Map(leaders.slice(0,3).map((x,i)=>[String(x.user_id),{id:x.user_id,mark:suffix[i]}]));
 for(const state of states)if(!targets.has(String(state.user_id)))targets.set(String(state.user_id),{id:state.user_id,mark:null});
 let failed=0;
 for(const {id,mark} of targets.values()){
  const state=stateMap.get(String(id));if(state?.blocked)continue;
  try{
   const m=await telegram('getChatMember',{chat_id:chat,user_id:id}),admin=m.status==='administrator';
   if(!['member','restricted'].includes(m.status)&&!admin){await rpc('note',{p_chat:chat,p_lease:lease,p_user:id,p_error:'unsupported_'+String(m.status||'unknown').slice(0,30)});continue}
   if(admin&&!m.can_be_edited){await rpc('note',{p_chat:chat,p_lease:lease,p_user:id,p_error:'admin_not_editable'});continue}
   const current=String((admin?m.custom_title:m.tag)||'');
   if(state&&![state.base_tag,state.applied_tag,state.planned_tag].filter(x=>x!==null).includes(current)){await rpc('block',{p_chat:chat,p_lease:lease,p_user:id,p_error:'tag_modified_externally'});continue}
   const base=state?state.base_tag:current;
   if(mark===null&&!state)continue;
   const desired=mark===null?base:base?`${base} ${mark}`:mark;
   if([...desired].length>16){await rpc('note',{p_chat:chat,p_lease:lease,p_user:id,p_error:'tag_too_long'});continue}
   const ok=await rpc('plan',{p_chat:chat,p_lease:lease,p_user:id,p_base:base,p_target:desired});if(!ok)throw Error('lease expired');
   if(current!==desired&&await telegram(admin?'setChatAdministratorCustomTitle':'setChatMemberTag',admin?{chat_id:chat,user_id:id,custom_title:desired}:{chat_id:chat,user_id:id,tag:desired})!==true)throw Error('telegram tag update rejected');
   if(!await rpc('commit',{p_chat:chat,p_lease:lease,p_user:id,p_target:desired,p_remove:mark===null}))throw Error('lease expired');
  }catch(e){console.error('rank member failed',String(e));try{await rpc('note',{p_chat:chat,p_lease:lease,p_user:id,p_error:String(e).slice(0,80)})}catch(_){}failed++}
 }
 return failed;
}
Deno.serve(async req=>{
 if(req.method!=='POST')return new Response('Method not allowed',{status:405});
 if(!BASE||!KEY||!TOKEN||!SECRET)return new Response('Not configured',{status:503});
 if(req.headers.get('x-uhm-job-secret')!==SECRET)return new Response('Unauthorized',{status:401});
 try{const jobs=await rpc('take',{p_limit:3});let completed=0,failed=0;
  for(const job of jobs){let error=null;try{if(await reconcile(job))error='member_sync_failed'}catch(e){console.error('rank job failed',String(e));error='sync_failed'}await rpc('finish',{p_chat:job.chat_id,p_lease:job.lease_id,p_revision:job.revision,p_error:error});if(error)failed++;else completed++}
  return Response.json({leased:jobs.length,completed,failed})
 }catch(e){console.error('rank worker failed',String(e));return new Response('Job error',{status:500})}
});