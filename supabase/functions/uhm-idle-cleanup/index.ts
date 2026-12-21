// uhm-idle-cleanup — cron worker (x-uhm-job-secret).
// Deletes opted-in users' observed group messages only after group-specific inactivity.
// The database owns identity, quiet-time checks, queues and per-message leases.
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { guard, JOB_HEADER, jobError } from "../_shared/http.ts";
import { runIdleCleanup } from "./worker.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, JOB_SECRET],
    header: JOB_HEADER,
    secret: JOB_SECRET,
  });
  if (denied) return denied;
  try {
    return Response.json(await runIdleCleanup());
  } catch (e) {
    console.error("idle cleanup failure", String(e));
    await reportError("uhm-idle-cleanup", "job", e, { impact: "بازی‌های رهاشده بسته نشدن." });
    return jobError();
  }
});
