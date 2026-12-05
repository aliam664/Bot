-- Seed data for public.uhm_weekly (7 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_weekly.sql

insert into public.uhm_weekly select * from json_populate_recordset(null::public.uhm_weekly, '[{"id":2,"weekday":1,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":3,"weekday":2,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":4,"weekday":3,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":5,"weekday":4,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":6,"weekday":5,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":7,"weekday":6,"start_time":"18:00:00","end_time":"23:59:00"}, 
 {"id":8,"weekday":7,"start_time":"18:00:00","end_time":"23:59:00"}]') on conflict do nothing;
