// uhm-dooz-gateway — group tic-tac-toe (دوز) with stakes and Elo-style rating.
// Called by uhm-group-fun; all ordinary updates are forwarded to uhm-analytics-gateway.
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { errorResponse, guard, ok, WEBHOOK_HEADER } from "../_shared/http.ts";
import { handleUpdate } from "./router.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, WEBHOOK_SECRET],
    header: WEBHOOK_HEADER,
    secret: WEBHOOK_SECRET,
  });
  if (denied) return denied;
  let update: unknown;
  try {
    update = await req.json();
    await handleUpdate(update);
    return ok();
  } catch (err) {
    console.error("dooz gateway failure", String(err));
    await reportError("uhm-dooz-gateway", "webhook", err, { update });
    return errorResponse();
  }
});
