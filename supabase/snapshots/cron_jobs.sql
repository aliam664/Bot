-- pg_cron jobs exported from the live project (re-create with cron.schedule).
-- Secrets are read from Vault at run time; no secret values are stored here.

-- job 2 active=True
select cron.schedule('uhm-booking-reminders', '* * * * *', $cron$select net.http_post(url := 'https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-notification-worker', headers := jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)), body := '{}'::jsonb, timeout_milliseconds := 30000);$cron$);

-- job 4 active=True
select cron.schedule('uhm-group-message-cleanup', '* * * * *', $cron$select net.http_post(url := 'https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-group-cleanup',headers := jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body := '{}'::jsonb,timeout_milliseconds := 30000);$cron$);

-- job 5 active=True
select cron.schedule('uhm-rank-tag-sync', '* * * * *', $cron$select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-rank-tags',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{}'::jsonb,timeout_milliseconds:=30000);$cron$);

-- job 6 active=True
select cron.schedule('uhm-group-activity-90d-retention', '*/5 * * * *', $cron$delete from public.uhm_group_activity_messages where received_at < now()-interval '90 days'$cron$);

-- job 7 active=True
select cron.schedule('uhm-wordchain-expire', '* * * * *', $cron$select public.uhm_chain_expire()$cron$);

-- job 8 active=True
select cron.schedule('uhm-wordchain-notify', '* * * * *', $cron$select net.http_post(url := 'https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-wordchain-service',headers := jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body := '{}'::jsonb,timeout_milliseconds := 30000);$cron$);

-- job 9 active=True
select cron.schedule('uhm-wordchain-cleanup-tracking', '30 3 * * *', $cron$delete from public.uhm_chain_cleanup_messages m using public.uhm_chain_rounds g where g.id=m.round_id and g.state in ('done','cancelled') and g.finished_at<now()-interval '7 days'$cron$);

-- job 11 active=True
select cron.schedule('uhm-speed-race-tick', '5 seconds', $cron$select net.http_post(url := 'https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-wordchain-service',headers := jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body := '{}'::jsonb,timeout_milliseconds := 30000) where exists (select 1 from public.uhm_race_matches g where (g.state='lobby' and g.lobby_deadline<=clock_timestamp()) or (g.state='playing' and ((g.deadline is not null and g.deadline<=clock_timestamp()) or (g.deadline is null and (g.prompt_lease_until is null or g.prompt_lease_until<clock_timestamp())))) or (g.state in ('done','cancelled') and g.board_id is not null and g.result_published_at is null and (g.result_lease_until is null or g.result_lease_until<clock_timestamp())))$cron$);

-- job 12 active=True
select cron.schedule('uhm-speed-race-log-retention', '15 4 * * *', $cron$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname='uhm-speed-race-tick') and end_time<now()-interval '2 days';$cron$);

-- job 13 active=True
select cron.schedule('uhm-speed-race-tracking-retention', '45 3 * * *', $cron$delete from public.uhm_race_messages m using public.uhm_race_matches g where g.id=m.match_id and g.state in ('done','cancelled') and g.finished_at<now()-interval '7 days';delete from public.uhm_race_feedback f using public.uhm_race_matches g where g.id=f.match_id and g.state in ('done','cancelled') and g.finished_at<now()-interval '7 days';$cron$);

-- job 14 active=True
select cron.schedule('uhm-idle-cleanup-tick', '10 seconds', $cron$select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-idle-cleanup',headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),body:='{}'::jsonb,timeout_milliseconds:=60000) where public.uhm_idle_due();$cron$);

-- job 15 active=True
select cron.schedule('uhm-idle-cleanup-retention', '25 4 * * *', $cron$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname='uhm-idle-cleanup-tick') and end_time<now()-interval '2 days';delete from public.uhm_idle_messages where ((state='pending' and sent_at<now()-interval '47 hours' and (lease_until is null or lease_until<now())) or (state in ('done','dead') and updated_at<now()-interval '7 days'));$cron$);

-- job 16 active=True
select cron.schedule('uhm-idle-manual-retention', '35 4 * * *', $cron$delete from public.uhm_idle_manual_requests where created_at<now()-interval '7 days';$cron$);

-- job 17 active=True
select cron.schedule('uhm-wordle-tick', '5 seconds', $cron$select net.http_post(url:='https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-wordle', headers:=jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',(select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)), body:='{}'::jsonb, timeout_milliseconds:=30000) where public.uhm_wd_has_work();$cron$);
