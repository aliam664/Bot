// One-off setup endpoint (header x-uhm-setup-secret = UHM_FUN_SETUP_SECRET):
//   { "action": "probe" }    → webhook info + a test forward down the chain
//   { "action": "activate" } → set group commands and point the webhook at uhm-group-fun
// The webhook is only changed when it currently points at uhm-dooz-gateway or uhm-group-fun.
import { ALLOWED_UPDATES } from "../_shared/bot.ts";
import { SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { tg } from "./clients.ts";
import { GROUP_COMMANDS } from "./config.ts";
import { forward } from "./router.ts";

/** update_id used by the probe; harmless for every function of the chain. */
const PROBE_UPDATE_ID = -987654321;

export async function handleSetup(req: Request): Promise<Response> {
  try {
    const x = await req.json();
    if (x.action === "probe") {
      const wh = await tg("getWebhookInfo", {}, { skipCleanup: true });
      await forward({ update_id: PROBE_UPDATE_ID });
      return Response.json({
        ok: true,
        url: wh.url,
        pending: wh.pending_update_count,
        last_error: !!wh.last_error_message,
        forward_ok: true,
      });
    }
    if (x.action !== "activate") return new Response("Bad request", { status: 400 });
    const before = await tg("getWebhookInfo", {}, { skipCleanup: true });
    if (
      ![`${SUPABASE_URL}/functions/v1/uhm-dooz-gateway`, `${SUPABASE_URL}/functions/v1/uhm-group-fun`].includes(
        before.url,
      )
    ) {
      return new Response("Unexpected webhook; no change made", { status: 409 });
    }
    await tg("setMyCommands", { scope: { type: "all_group_chats" }, commands: GROUP_COMMANDS }, { skipCleanup: true });
    await tg(
      "setWebhook",
      {
        url: `${SUPABASE_URL}/functions/v1/uhm-group-fun`,
        secret_token: WEBHOOK_SECRET,
        allowed_updates: ALLOWED_UPDATES,
        drop_pending_updates: false,
      },
      { skipCleanup: true },
    );
    const wh = await tg("getWebhookInfo", {}, { skipCleanup: true });
    return Response.json({
      ok: true,
      url: wh.url,
      pending: wh.pending_update_count,
      last_error: !!wh.last_error_message,
    });
  } catch (e) {
    console.error("setup failed", String(e));
    return new Response("Setup failed", { status: 502 });
  }
}
