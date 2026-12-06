-- Automatic answers: every 10 seconds, but the Edge Function is only called when a queued
-- message is due (uhm_ai_auto_due — plain SQL). The function answers at once and does the
-- work in the background, so the 30 s HTTP timeout is never reached.
select cron.schedule(
  'uhm-ai-auto-tick',
  '10 seconds',
  $$ select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-ai-assistant',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{"auto":true}'::jsonb,timeout_milliseconds:=30000) where public.uhm_ai_auto_due(); $$
);

-- Keep the run log of this frequent job short.
select cron.schedule('uhm-ai-auto-retention', '40 4 * * *',
  $$ delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname = 'uhm-ai-auto-tick')
     and end_time < now() - interval '2 days'; $$);
