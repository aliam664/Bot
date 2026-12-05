-- Seed data for public.uhm_config (1 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_config.sql

insert into public.uhm_config select * from json_populate_recordset(null::public.uhm_config, E'[{"id":true,"timezone":"Asia/Tehran","duration_minutes":60,"horizon_days":14,"lead_minutes":15,"pending_hours":24,"cutoff_minutes":60,"reminder_minutes":10,"welcome":"🔵 سلام! به ربات آفلاین UHM خوش اومدی.\\n\\nبرای رفع مشکلت، مراحل زیر رو دنبال کن."}]') on conflict do nothing;
