-- The admin alerts' watch (uhm-ai-assistant {"watch":true}, every minute): the summary of
-- failures that kept coming after their alert, Telegram's webhook errors (the whole bot silent),
-- functions that crashed before they could tell (pg_net answers) and the AI pool's health.
select cron.schedule(
  'uhm-alert-watch',
  '* * * * *',
  $$ select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-ai-assistant',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{"watch":true}'::jsonb,timeout_milliseconds:=30000); $$
);

-- Keep the run log of this frequent job short.
select cron.schedule('uhm-alert-watch-retention', '50 4 * * *',
  $$ delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname = 'uhm-alert-watch')
     and end_time < now() - interval '2 days'; $$);
