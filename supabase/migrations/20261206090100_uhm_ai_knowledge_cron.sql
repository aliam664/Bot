-- Knowledge base housekeeping: raw group messages are kept only briefly, so analysed ones
-- (older than 48 hours) and never-analysed ones (older than 7 days) are removed every hour.
-- The analysis itself runs from the existing uhm-ai-assistant-tick job (uhm_ai_has_work).
select cron.schedule('uhm-ai-kb-trim', '17 * * * *', $$ select public.uhm_ai_kb_trim(); $$);
