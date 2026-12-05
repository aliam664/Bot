// Database + Telegram clients of the dooz (tic-tac-toe) gateway.
import { createCleanupQueue } from "../_shared/cleanup.ts";
import { createRest } from "../_shared/supabase.ts";
import { createTelegram, isNotModified } from "../_shared/telegram.ts";

export const db = createRest({
  fail: (res, path) => {
    console.error("dooz database", path, res.status);
    return Error("database error");
  },
});

/** uhm_dooz_* SQL functions. */
export const rpc = (n: string, b: Record<string, unknown> = {}) => db(`rpc/uhm_dooz_${n}`, { method: "POST", body: b });

const cleanup = createCleanupQueue(db);

/** Bot API client. Group messages sent by the bot are queued for later cleanup. */
export const tg = createTelegram({
  fail: (method, res, data) => {
    if (method === "editMessageText" && isNotModified(data)) return null;
    console.error("dooz telegram", method, res.status, data?.description || "");
    return Error("telegram error");
  },
  after: async (method, body, result) => {
    if (method === "sendMessage" && Number(body.chat_id) < 0 && Number.isSafeInteger(result?.message_id)) {
      await cleanup.enqueue(Number(body.chat_id), result.message_id, result.date, "bot");
    }
  },
});

/** Answer a callback query, ignoring errors (e.g. too old). */
export async function answer(q: any, text = "", show_alert = false) {
  try {
    await tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert });
  } catch (_) { /* ignore */ }
}
