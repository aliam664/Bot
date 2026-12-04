-- Seed data for public.uhm_wd_meta (2 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_wd_meta.sql

insert into public.uhm_wd_meta select * from json_populate_recordset(null::public.uhm_wd_meta, '[{"key":"cmds:-1005905317184:wd2","value":{},"updated_at":"2026-12-04T21:53:02.745522+00:00"}, 
 {"key":"guide_try:-1005905317184","value":{},"updated_at":"2026-12-04T21:53:02.469293+00:00"}]') on conflict do nothing;
