// uhm-analytics-gateway — private-message analytics and admin statistics tools.
// Called by uhm-dooz-gateway; forwards normal updates unchanged to uhm-telegram-booking.
import { ADMIN_IDS, BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { errorResponse, guard, ok, WEBHOOK_HEADER } from "../_shared/http.ts";
import { handleUpdate } from "./router.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, WEBHOOK_SECRET, ADMIN_IDS.length],
    header: WEBHOOK_HEADER,
    secret: WEBHOOK_SECRET,
  });
  if (denied) return denied;
  try {
    await handleUpdate(await req.json());
    return ok();
  } catch (err) {
    console.error("analytics gateway failure", String(err));
    return errorResponse();
  }
});
