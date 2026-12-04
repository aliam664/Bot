-- Seed data for public.uhm_questions (3 rows) exported from the live project.
-- Re-import: psql "$DB_URL" -f supabase/seed/uhm_questions.sql

insert into public.uhm_questions select * from json_populate_recordset(null::public.uhm_questions, '[{"id":1,"title":"مشخصات سیستمت رو بگو","required":true,"position":1,"enabled":true}, 
 {"id":3,"title":"مشکلت رو توضیح بده","required":true,"position":2,"enabled":true}, 
 {"id":4,"title":"آیدی دورسان دسک (dorsandesk.ir)","required":false,"position":3,"enabled":true}]') on conflict do nothing;
