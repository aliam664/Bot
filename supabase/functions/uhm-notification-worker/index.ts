// uhm-notification-worker — cron worker (x-uhm-job-secret) for booking notices.
// At-least-once queue: transactions lease per-recipient notices, retries use backoff.
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { guard, JOB_HEADER, jobError } from "../_shared/http.ts";
import { runNotifications } from "./worker.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, JOB_SECRET],
    header: JOB_HEADER,
    secret: JOB_SECRET,
  });
  if (denied) return denied;
  try {
    return Response.json(await runNotifications());
  } catch (e) {
    console.error("notification worker failure", String(e));
    await reportError("uhm-notification-worker", "job", e, { impact: "اعلان‌ها ارسال نشدن." });
    return jobError();
  }
});
