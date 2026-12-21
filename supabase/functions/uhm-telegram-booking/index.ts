// uhm-telegram-booking — the booking bot (last step of the webhook chain).
//
//   POST (Telegram chain, x-telegram-bot-api-secret-token)  → private chat booking flow + admin panel
//   POST ?job=1 (pg_cron, x-uhm-job-secret)                  → expire pending requests, send reminders
//
// Webhook errors are answered with HTTP 200 (so Telegram does not retry) after telling
// the user what went wrong; job errors return 500.
import { reportError } from "../_shared/alert.ts";
import { ADMIN_IDS, BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import {
  errorResponse,
  JOB_HEADER,
  methodNotAllowed,
  notConfigured,
  ok,
  unauthorized,
  WEBHOOK_HEADER,
} from "../_shared/http.ts";
import { handleCallback } from "./callbacks.ts";
import { runJobs } from "./jobs.ts";
import { handleMessage } from "./messages.ts";
import { safe } from "./messaging.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return methodNotAllowed();
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !WEBHOOK_SECRET || !ADMIN_IDS.length) {
    console.error("missing configuration");
    return notConfigured();
  }
  const job = new URL(req.url).searchParams.get("job") === "1";
  const authorized = job
    ? !!JOB_SECRET && req.headers.get(JOB_HEADER) === JOB_SECRET
    : req.headers.get(WEBHOOK_HEADER) === WEBHOOK_SECRET;
  if (!authorized) return unauthorized();
  let update;
  try {
    if (job) return Response.json(await runJobs());
    update = await req.json();
    if (update.callback_query) await handleCallback(update.callback_query);
    else if (update.message) await handleMessage(update.message);
    return ok();
  } catch (err) {
    console.error("handler failed", String(err));
    await reportError("uhm-telegram-booking", job ? "job" : "webhook", err, {
      update,
      ...(job ? { impact: "یادآوری‌های رزرو ارسال نشدن." } : {}),
    });
    if (!job) {
      try {
        const chat = update?.message?.chat?.id || update?.callback_query?.message?.chat?.id;
        if (chat) await safe(chat, `⚠️ ${err instanceof Error ? err.message : "خطا در انجام عملیات."}`);
      } catch (_) { /* best effort */ }
    }
    return errorResponse(job ? 500 : 200);
  }
});
