// uhm-wordle — the FRONT webhook of @UHM009_BOT (Telegram calls this function first).
//
// Owns: group Wordle (3–9 letters) commands and guesses, the "my word" private flow,
// the v3 pinned guide and its intercepts, and the Wordle anti-cheat (anticheat.ts). Every other update is forwarded unchanged
// to uhm-group-fun (rollback = point the webhook back there).
//
//   POST (Telegram, x-telegram-bot-api-secret-token) → router.handleUpdate
//   POST (pg_cron, x-uhm-job-secret) {}               → jobs.tick (timeouts, boards, guide upgrades, anti-cheat audits)
//   POST (x-uhm-job-secret) {"action": "hook" | "unhook" | "info" | "inline" | "inline_off"} → jobs.setup
//        (webhook management; "inline" turns on inline mode for inline dooz)
//
// With UHM_WD_TEST set the module does not start a server and exposes its internals for tests.
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { reportError } from "../_shared/alert.ts";
import { JOB_HEADER, methodNotAllowed, notConfigured, unauthorized, WEBHOOK_HEADER } from "../_shared/http.ts";
import { setup, tick } from "./jobs.ts";
import { handleUpdate } from "./router.ts";

export { guessCandidate, parseAcCommand } from "./anticheat.ts";
export { rpc, tg } from "./clients.ts";
export { guidePayload } from "./guide.ts";
export { onGuess } from "./guess.ts";
export { tick } from "./jobs.ts";
export { parseGroupCommand, parseWordle } from "./parse.ts";
export type { Parsed } from "./parse.ts";
export { letterInfo, renderBoard, renderResult } from "./render.ts";
export { handleUpdate } from "./router.ts";

async function serve(req: Request) {
  if (req.method !== "POST") return methodNotAllowed();
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !WEBHOOK_SECRET || !JOB_SECRET) return notConfigured();
  if (req.headers.get(JOB_HEADER) === JOB_SECRET) {
    const b = await req.json().catch(() => ({}));
    try {
      return Response.json(b?.action ? await setup(String(b.action)) : await tick());
    } catch (e) {
      console.error("wordle job failed", String(e));
      await reportError("uhm-wordle", b?.action ? `setup ${String(b.action).slice(0, 20)}` : "tick", e, {
        impact: "تایمر وردل / مسابقه‌ی سرعت انجام نشد (نوبت‌ها و پایان دورها عقب می‌افتن).",
      });
      return Response.json({ error: String(e) }, { status: 500 });
    }
  }
  const hdr = req.headers.get(WEBHOOK_HEADER) || "";
  if (hdr !== WEBHOOK_SECRET) return unauthorized();
  const raw = await req.text();
  let u: any;
  try {
    u = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  try {
    return await handleUpdate(u, raw, hdr);
  } catch (e) {
    console.error("wordle webhook failed", String(e));
    await reportError("uhm-wordle", "webhook", e, { update: u });
    return new Response("Error", { status: 500 });
  }
}

if (!Deno.env.get("UHM_WD_TEST")) Deno.serve(serve);
