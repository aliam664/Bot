// uhm-group-cleanup — cron worker (x-uhm-job-secret).
// Deletes bot messages that were queued for cleanup in groups and closes expired
// "guess the number" boards. Never touches private chats or message content.
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { guard, JOB_HEADER, jobError } from "../_shared/http.ts";
import { runCleanup } from "./worker.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, JOB_SECRET],
    header: JOB_HEADER,
    secret: JOB_SECRET,
  });
  if (denied) return denied;
  try {
    return Response.json(await runCleanup());
  } catch (e) {
    console.error("cleanup worker error");
    await reportError("uhm-group-cleanup", "job", e, { impact: "پیام‌های قدیمی گروه پاک نشدن." });
    return jobError();
  }
});
