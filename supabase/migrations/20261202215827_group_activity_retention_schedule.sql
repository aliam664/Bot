select cron.alter_job(job_id:=jobid,schedule:='*/5 * * * *') from cron.job where jobname='uhm-group-activity-90d-retention';
