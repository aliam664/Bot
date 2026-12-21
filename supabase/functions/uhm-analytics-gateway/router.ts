// Routes one Telegram update: record private messages, admin statistics tools,
// then pass everything on to uhm-telegram-booking.
import { ReportedError } from "../_shared/alert.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { button, keyboard } from "../_shared/keyboard.ts";
import { isAdmin } from "./access.ts";
import { getSession, setSession } from "./admin_session.ts";
import { handleAnalyticsCallback } from "./callbacks.ts";
import { rpc, send } from "./clients.ts";
import { showOverview } from "./overview.ts";
import { search } from "./user_profile.ts";

const NEXT = "uhm-telegram-booking";

async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const body = await r.text();
  // its own "Error": uhm-telegram-booking already told the admins
  if (r.status === 500 || body === "Error") throw new ReportedError("main bot failed");
  if (!r.ok) throw Error(`main bot failed (${r.status})`);
}

export async function handleUpdate(u: any) {
  const m = u.message, c = u.callback_query;
  // Statistics of private messages (admins excluded by the SQL function).
  if (m?.chat?.type === "private" && m.from?.id && !m.from.is_bot && Number.isSafeInteger(u.update_id)) {
    await rpc("record", { p_update_id: u.update_id, p_message: m });
  }
  if (c?.data?.startsWith("as:")) return handleAnalyticsCallback(c);

  if (m?.chat?.type === "private" && isAdmin(m.from?.id, m.chat.id)) {
    const textValue = String(m.text || "");
    if (/^\/stats(?:\s|$)/.test(textValue)) {
      await setSession(m.chat.id, "");
      return showOverview(m.chat.id);
    }
    const st = await getSession(m.chat.id);
    if (st === "search" && !textValue.startsWith("/") && textValue) return search(m.chat.id, textValue);
    if (st && textValue.startsWith("/")) await setSession(m.chat.id, "");
  }

  await forward(u);
  if (m?.chat?.type === "private" && isAdmin(m.from?.id, m.chat.id) && /^\/admin(?:\s|$)/.test(String(m.text || ""))) {
    // The booking bot has just shown its admin panel; add the statistics entry point.
    await send(m.chat.id, "برای آمار و پیام‌های کاربران:", keyboard([[button("آمار و پیام‌ها", "as:menu")]]));
  }
}
