-- Seed data for public.uhm_channels (1 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_channels.sql

insert into public.uhm_channels select * from json_populate_recordset(null::public.uhm_channels, '[{"id":2,"username":"@UhmChannel009","title":"","enabled":true}]') on conflict do nothing;
