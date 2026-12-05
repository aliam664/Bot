-- Cron jobs of the AI help assistant.
--   uhm-ai-assistant-tick      every minute, but only calls the Edge Function when someone is
--                              on the wait list AND a provider slot is free again
--                              (uhm_ai_has_work) — the function then tags them in their group.
--   uhm-ai-assistant-maintain  daily housekeeping (cache 14 days, counters 35 days, ...).
select cron.schedule(
  'uhm-ai-assistant-tick',
  '* * * * *',
  $$ select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-ai-assistant',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{}'::jsonb,timeout_milliseconds:=30000) where public.uhm_ai_has_work(); $$
);

select cron.schedule('uhm-ai-assistant-maintain', '50 4 * * *', $$ select public.uhm_ai_maintain(); $$);
