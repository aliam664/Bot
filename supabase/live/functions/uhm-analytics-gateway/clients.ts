// Database + Telegram clients of the analytics gateway.
import { createRest } from "../_shared/supabase.ts";
import { createTelegram } from "../_shared/telegram.ts";

export const db = createRest({
  fail: (res) => {
    console.error("analytics db", res.status);
    return Error("database error");
  },
});
/** uhm_analytics_* SQL functions. */
export const rpc = (name: string, body?: Record<string, unknown>) =>
  db("rpc/uhm_analytics_" + name, { method: "POST", body });

export const tg = createTelegram({
  fail: (method, res) => {
    console.error("telegram error", method, res.status);
    return Error("telegram error");
  },
});

export const send = (chat_id: number, text: string, reply_markup?: unknown) =>
  tg("sendMessage", { chat_id, text, reply_markup });
