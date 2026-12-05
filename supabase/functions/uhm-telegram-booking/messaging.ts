// Sending messages: to one chat, best-effort, and to every admin.
import { ADMIN_IDS } from "../_shared/env.ts";
import { createTelegram } from "../_shared/telegram.ts";

export const tg = createTelegram({
  fail: (method, res, data) => {
    console.error("telegram error", method, res.status, data.description);
    return Error("خطا در ارتباط با تلگرام.");
  },
});
export const send = (chat_id: number | string, text: string, reply_markup?: unknown) =>
  tg("sendMessage", { chat_id, text, reply_markup });

/** Send without throwing; returns whether it worked. */
export async function safe(chat: number | string, text: string, markup?: unknown) {
  try {
    await send(chat, text, markup);
    return true;
  } catch (e) {
    console.error("notification failed", String(e));
    return false;
  }
}
/** Send to every admin (best-effort). */
export async function notify(text: string, markup?: unknown) {
  await Promise.all(ADMIN_IDS.map((id) => safe(id, text, markup)));
}
