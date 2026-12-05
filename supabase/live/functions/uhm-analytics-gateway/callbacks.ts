// "as:*" callback buttons (admins only).
import { button, keyboard } from "../_shared/keyboard.ts";
import { isAdmin } from "./access.ts";
import { setSession } from "./admin_session.ts";
import { db, send, tg } from "./clients.ts";
import { parsePage, parseUserId } from "./format.ts";
import { showOverview, showUsers } from "./overview.ts";
import { exportUser, mediaView, userView } from "./user_profile.ts";

export async function handleAnalyticsCallback(q) {
  const chat = q.message?.chat?.id, user = q.from?.id;
  if (q.message?.chat?.type !== "private" || !isAdmin(user, chat)) return;
  try {
    await tg("answerCallbackQuery", { callback_query_id: q.id });
  } catch (_) { /* best effort */ }
  const a = (q.data || "").split(":"), action = a[1];
  if (action === "menu") {
    await setSession(chat, "");
    return showOverview(chat);
  }
  if (action === "users") return showUsers(chat, parsePage(a[2]));
  if (action === "search") {
    await setSession(chat, "search");
    return send(
      chat,
      "شناسه عددی یا نام کاربری کاربر رو بفرست. برای انصراف /stats رو بزن.",
      keyboard([[button("انصراف", "as:menu")]]),
    );
  }
  if (action === "user") return userView(chat, parseUserId(a[2]), parsePage(a[3]));
  if (action === "export") return exportUser(chat, parseUserId(a[2]), parsePage(a[3]));
  if (action === "media") return mediaView(chat, parseUserId(a[2]));
  if (action === "delete") {
    const id = parseUserId(a[2]);
    if (!id) return;
    return send(
      chat,
      `تمام تاریخچه پیام‌های کاربر ${id} حذف شود؟ این کار برگشت‌پذیر نیست. شمارنده‌های کلی باقی می‌مانند.`,
      keyboard([[button("بله، حذف شود", `as:deleteyes:${id}`), button("انصراف", `as:user:${id}:0`)]]),
    );
  }
  if (action === "deleteyes") {
    const id = parseUserId(a[2]);
    if (!id) return;
    await db(`uhm_analytics_messages?user_id=eq.${id}`, { method: "DELETE", prefer: "return=minimal" });
    return send(
      chat,
      "تاریخچه پیام‌های این کاربر حذف شد. شمارنده‌های کلی باقی ماندند.",
      keyboard([[button("بازگشت به پرونده", `as:user:${id}:0`), button("آمار", "as:menu")]]),
    );
  }
}
