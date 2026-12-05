// Database + Telegram clients of the admin dashboard.
import { keyboard } from "../_shared/keyboard.ts";
import { createRpc } from "../_shared/supabase.ts";
import { createTelegram } from "../_shared/telegram.ts";

/** uhm_dash_* SQL functions (group reports). */
export const rpc = createRpc("uhm_dash_", (res) => Error("dashboard database " + res.status));
/** uhm_idle_* SQL functions (personal "delete my messages"). */
export const idleRpc = createRpc("uhm_idle_", (res) => Error("personal cleanup database " + res.status));

export const tg = createTelegram({ fail: (_method, res) => Error("telegram " + res.status) });

export const send = (chat_id: number, text: string, rows: unknown[][]) =>
  tg("sendMessage", { chat_id, text, reply_markup: keyboard(rows) });
