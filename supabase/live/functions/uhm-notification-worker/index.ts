// At-least-once queue: transactions lease per-recipient notices, retries use backoff.
const env=n=>Deno.env.get(n)||'';
const base=env('SUPABASE_URL'), key=env('SUPABASE_SERVICE_ROLE_KEY'), token=env('TELEGRAM_BOT_TOKEN'), secret=env('UHM_JOB_SECRET');
async function db(path,body) {
 const r=await fetch(`${base}/rest/v1/${path}`,{method:body===undefined?'GET':'POST',headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 if(!r.ok) throw Error(`database ${r.status}`); return await r.json();
}
const rpc=(n,b={})=>db('rpc/uhm_'+n,b);
const fmt=t=>new Intl.DateTimeFormat('fa-IR-u-ca-persian',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(t));
async function deliver(n){
 const bookings=await db('uhm_bookings?id=eq.'+n.booking_id+'&select=id,status,starts_at,display_name&limit=1'); const b=bookings[0];
 if(!b || (n.event==='reminder' && (b.status!=='confirmed'||new Date(b.starts_at)<=new Date()))) return {sent:false,permanent:true,error:'notice no longer relevant'};
 const message=n.event==='expired'?`⌛ درخواست #${n.booking_id} به علت پایان مهلت بررسی منقضی شد.`:n.recipient_type==='admin'?`🔔 یادآوری نوبت #${n.booking_id}: ${fmt(b.starts_at)} (ایران) | ${b.display_name}`:`🔔 یادآوری: نوبت #${n.booking_id} در ${fmt(b.starts_at)} (ساعت ایران) شروع می‌شود.`;
 try {
  const payload={chat_id:n.recipient_id,text:message};
  if(n.recipient_type==='customer')payload.reply_markup={inline_keyboard:[[{text:'📋 نوبت‌های من',callback_data:'mine'}],[{text:'📅 درخواست نوبت',callback_data:'book'}]]};
  const r=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const j=await r.json(); if(r.ok&&j.ok)return {sent:true,permanent:false,error:null};
  return {sent:false,permanent:r.status===403||r.status===400,error:`telegram ${r.status}`};
 } catch(_){return {sent:false,permanent:false,error:'network failure'}}
}
Deno.serve(async req=>{
 if(req.method!=='POST')return new Response('Method not allowed',{status:405});
 if(!base||!key||!token||!secret)return new Response('Not configured',{status:503});
 if(req.headers.get('x-uhm-job-secret')!==secret)return new Response('Unauthorized',{status:401});
 try {
  const queued=await rpc('enqueue_notifications'); const items=await rpc('take_notifications',{p_limit:20});
  let sent=0,failed=0;
  for(const n of items){let result;try{result=await deliver(n)}catch(_){result={sent:false,permanent:false,error:'database read error'}}
   await rpc('finish_notification',{p_id:n.id,p_lease:n.lease_id,p_sent:result.sent,p_permanent:result.permanent,p_error:result.error});
   if(result.sent)sent++;else failed++;
  }
  return Response.json({queued,leased:items.length,sent,failed});
 }catch(e){console.error('notification worker failure',String(e));return new Response('Job error',{status:500})}
});