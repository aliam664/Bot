// Database + Telegram clients of the admin panel.
import { createRpc } from "../_shared/supabase.ts";
import { createTelegram } from "../_shared/telegram.ts";

/** Error with a stable code the Mini App understands (answered as {error: code}). */
export class PanelError extends Error {
  constructor(public code: string, public status = 400) {
    super(code);
  }
}

/** uhm_panel_* SQL functions. */
export const rpc = createRpc("uhm_panel_", async (res, what) => {
  console.error("panel db", what, res.status, (await res.text()).slice(0, 300));
  return new PanelError("server", 500);
});

/** Other public SQL functions (uhm_iran_week_start …). */
export const sql = createRpc("", (res, what) => {
  console.error("panel db", what, res.status);
  return new PanelError("server", 500);
});

/** Telegram call that throws on errors (with Telegram's description). */
export const tg = createTelegram({
  fail: (method, res, data) => Object.assign(new Error(`telegram ${method} ${res.status}`), { data }),
});

/** Telegram call that answers null instead of throwing. */
export async function tgTry(method: string, body: Record<string, any>): Promise<any> {
  try {
    return await tg(method, body);
  } catch (_) {
    return null;
  }
}
