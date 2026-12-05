-- Seed data for public.uhm_score_config (1 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_score_config.sql

insert into public.uhm_score_config select * from json_populate_recordset(null::public.uhm_score_config, '[{"id":true,"v2_since":"2026-12-02T21:34:19.731762+00:00"}]') on conflict do nothing;
