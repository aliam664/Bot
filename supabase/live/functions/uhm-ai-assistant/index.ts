// uhm-ai-assistant — AI help assistant for the bot's groups.
//   • group: answers questions about the bot (reply to the bot / tag @UHM009_BOT) with a
//     pool of free AI provider keys (Gemini, Groq, OpenRouter, Cloudflare Workers AI)
//   • private: /ai admin panel — add keys (auto-detected, validated, stored in Vault),
//     key status, how-to-get-a-key guides, daily limits
//   • cron: tags waiting users when answering is possible again, learns the knowledge base
//   • cron {"auto":true} (every 10 s when due): automatic answers in the knowledge-base group
//   • cron {"watch":true} (every minute): the admin alerts' watch (alerts.ts, _shared/alert.ts)
//   • any failure → a private message to the bot admins (_shared/alert.ts)
// Called by uhm-group-fun with the Telegram update; answers {handled: boolean}.
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import {
  JOB_HEADER,
  jobError,
  methodNotAllowed,
  notConfigured,
  unauthorized,
  WEBHOOK_HEADER,
} from "../_shared/http.ts";
import { reportError } from "../_shared/alert.ts";
import { runWatch } from "./alerts.ts";
import { runAutoJob, runJob, runTrialJob } from "./job.ts";
import { handleUpdate } from "./router.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return methodNotAllowed();
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !WEBHOOK_SECRET) return notConfigured();

  if (JOB_SECRET && req.headers.get(JOB_HEADER) === JOB_SECRET) {
    const body = await req.json().catch(() => null);
    try {
      if (body?.watch === true) return Response.json(await runWatch());
      if (body?.auto === true) return Response.json(await runAutoJob());
      if (body?.trial === true) return Response.json(await runTrialJob(body));
      return Response.json(await runJob());
    } catch (e) {
      console.error("ai job failure", String(e));
      const part = body?.watch ? "watch" : body?.auto ? "auto answers job" : body?.trial ? "trial job" : "job";
      await reportError("uhm-ai-assistant", part, e, {
        impact: "کارهای زمان‌بندی‌شده‌ی دستیار (جواب خودکار، یادآوری، عکس هفته …) این دور انجام نشد.",
      });
      return jobError();
    }
  }
  if (req.headers.get(WEBHOOK_HEADER) !== WEBHOOK_SECRET) return unauthorized();

  let update: unknown;
  try {
    update = await req.json();
  } catch (_) {
    return Response.json({ handled: false }, { status: 400 });
  }
  try {
    return Response.json({ handled: await handleUpdate(update) });
  } catch (e) {
    // uhm-group-fun reads a 500 as "not handled" (the chain goes on) and knows the admins were told
    console.error("ai webhook failure", String(e));
    await reportError("uhm-ai-assistant", "webhook", e, { update });
    return Response.json({ handled: false }, { status: 500 });
  }
});
