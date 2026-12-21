// uhm-panel — API of the admin Mini App (panel/ on GitHub Pages). See docs/ADMIN_PANEL.md.
//
//   OPTIONS                                   → CORS preflight
//   POST (x-uhm-job-secret)                   → scheduled job: suspicious-answer alerts, weekly winners reminder
//   POST (X-Telegram-Init-Data) {op:"stream"} → NDJSON live stream of open games
//   POST (X-Telegram-Init-Data) {op, ...}     → {data} | {error}
//
// Only the bot's admins (TELEGRAM_ADMIN_IDS) get in: the Mini App's initData must carry a valid
// Telegram signature (HMAC with the bot token) and be at most 24 hours old.
import { reportError } from "../_shared/alert.ts";
import { ADMIN_IDS, BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { JOB_HEADER } from "../_shared/http.ts";
import { verifyInitData } from "./auth.ts";
import { PanelError } from "./clients.ts";
import { runOp } from "./ops.ts";
import { runJob } from "./side.ts";
import { liveStream } from "./stream.ts";

export const INIT_HEADER = "x-telegram-init-data";
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-telegram-init-data",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

export async function serve(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !ADMIN_IDS.length) {
    return json({ error: "not_configured" }, 503);
  }

  const job = req.headers.get(JOB_HEADER);
  if (job !== null) {
    if (!JOB_SECRET || job !== JOB_SECRET) return json({ error: "unauthorized" }, 401);
    try {
      return json(await runJob());
    } catch (e) {
      console.error("panel job failed", String(e));
      await reportError("uhm-panel", "job", e, { impact: "هشدارهای پنل و کارهای زمان‌بندی‌شده‌ی آن انجام نشد." });
      return json({ error: "job" }, 500);
    }
  }

  const auth = await verifyInitData(req.headers.get(INIT_HEADER) || "", BOT_TOKEN);
  if (!auth.ok) return json({ error: auth.code }, 401);
  if (!ADMIN_IDS.includes(String(auth.user.id))) return json({ error: "forbidden" }, 403);

  let body: any;
  try {
    body = await req.json();
  } catch (_) {
    return json({ error: "bad_json" }, 400);
  }
  if (!body || typeof body !== "object" || typeof body.op !== "string") return json({ error: "bad_op" }, 400);
  if (body.op === "stream") return liveStream(String(body.rev || "").slice(0, 32), CORS);

  try {
    const data: any = await runOp(body.op, body, auth.user);
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.error === "string") {
      return json({ error: data.error }, 400);
    }
    return json({ data });
  } catch (e) {
    if (e instanceof PanelError) return json({ error: e.code }, e.status);
    console.error("panel op failed", body.op, String(e));
    await reportError("uhm-panel", `op ${String(body.op).slice(0, 30)}`, e, {
      impact: "کاری که ادمین تو پنل مینی‌اپ خواست انجام نشد.",
    });
    return json({ error: "server" }, 500);
  }
}

Deno.serve(serve);
