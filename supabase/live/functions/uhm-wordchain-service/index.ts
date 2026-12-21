// uhm-wordchain-service — Persian word chain, speed race (/chain), medals (/medals),
// live fun-round reveals, duel timeouts, the auto guide and quiet-group "sparks".
//
//   POST (webhook chain, x-telegram-bot-api-secret-token) → handleUpdate → { handled }
//   POST (pg_cron, x-uhm-job-secret)                      → runJob → stats JSON
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import {
  errorResponse,
  JOB_HEADER,
  methodNotAllowed,
  notConfigured,
  unauthorized,
  WEBHOOK_HEADER,
} from "../_shared/http.ts";
import { handleUpdate } from "./router.ts";
import { runJob } from "./scheduler.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return methodNotAllowed();
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !WEBHOOK_SECRET || !JOB_SECRET) return notConfigured();

  const isJob = req.headers.get(JOB_HEADER) === JOB_SECRET;
  if (!isJob && req.headers.get(WEBHOOK_HEADER) !== WEBHOOK_SECRET) return unauthorized();

  let update: unknown;
  try {
    if (isJob) return Response.json(await runJob());
    update = await req.json();
    return Response.json(await handleUpdate(update));
  } catch (e) {
    console.error("chain service failed", String(e));
    await reportError("uhm-wordchain-service", isJob ? "job" : "webhook", e, {
      update,
      ...(isJob ? { impact: "زمان‌بندی زنجیره‌ی کلمات (نوبت‌ها و پایان بازی) انجام نشد." } : {}),
    });
    return errorResponse();
  }
});
