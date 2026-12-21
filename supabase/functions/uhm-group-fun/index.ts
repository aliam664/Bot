// uhm-group-fun — group games (quiz, either, word, number, score, daily), 1v1 duel rooms
// with stakes, and the pinned game-group guide. Called by uhm-wordle; unhandled updates
// go unchanged to uhm-dooz-gateway (see router.ts for the order).
import { reportError } from "../_shared/alert.ts";
import { BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { errorResponse, methodNotAllowed, notConfigured, ok, unauthorized, WEBHOOK_HEADER } from "../_shared/http.ts";
import { SETUP_SECRET } from "./config.ts";
import { handleUpdate } from "./router.ts";
import { handleSetup } from "./setup.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return methodNotAllowed();
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !BOT_TOKEN || !WEBHOOK_SECRET) return notConfigured();
  if (SETUP_SECRET && req.headers.get("x-uhm-setup-secret") === SETUP_SECRET) return handleSetup(req);
  if (req.headers.get(WEBHOOK_HEADER) !== WEBHOOK_SECRET) return unauthorized();

  let update: unknown;
  try {
    update = await req.json();
    await handleUpdate(update);
    return ok();
  } catch (e) {
    console.error("fun gateway failure", String(e));
    await reportError("uhm-group-fun", "webhook", e, { update });
    return errorResponse();
  }
});
