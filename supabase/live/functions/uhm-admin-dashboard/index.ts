// uhm-admin-dashboard — private admin reporting (called by uhm-group-fun).
//
// Accepts only the authenticated internal webhook chain. Handles:
//   • recording group messages for the reports (uhm_dash_record)
//   • forwarding word-chain / medals / race traffic to uhm-wordchain-service
//   • "ad:*" callbacks: group reports for admins, "delete my messages" for the owner
//   • /dashboard and /admin in private chat
import { reportError } from "../_shared/alert.ts";
import { ADMIN_IDS, BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { errorResponse, guard, WEBHOOK_HEADER } from "../_shared/http.ts";
import { handleUpdate } from "./router.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, WEBHOOK_SECRET, ADMIN_IDS.length],
    header: WEBHOOK_HEADER,
    secret: WEBHOOK_SECRET,
  });
  if (denied) return denied;
  let update: unknown;
  try {
    update = await req.json();
    return Response.json(await handleUpdate(update));
  } catch (e) {
    console.error("admin dashboard error", String(e));
    await reportError("uhm-admin-dashboard", "webhook", e, { update });
    return errorResponse();
  }
});
