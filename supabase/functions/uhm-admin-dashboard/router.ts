// Routes one Telegram update. Returns { handled } so uhm-group-fun knows whether to
// continue down the webhook chain.
import { ReportedError } from "../_shared/alert.ts";
import { commandRegex } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { button, webAppButton } from "../_shared/keyboard.ts";
import { isAdmin, isPersonal } from "./access.ts";
import { rpc, send, tg } from "./clients.ts";
import { handleReportCallback, showHome } from "./group_reports.ts";
import { handlePersonalCallback, personalHome } from "./personal_cleanup.ts";

/** Word chain / medals / race traffic lives in uhm-wordchain-service. */
const WORDCHAIN = "uhm-wordchain-service";
const CHAIN_COMMAND = commandRegex(["chain", "medals"]);
const DASHBOARD_COMMAND = commandRegex(["dashboard"]);
const ADMIN_COMMAND = commandRegex(["admin"]);
/** "بات <word>" — a word-chain answer addressed to the bot. */
const BOT_WORD = /^\s*بات[ \t]+[^\s]+\s*$/u;

export async function handleUpdate(u: any): Promise<{ handled: boolean }> {
  const m = u.message, q = u.callback_query;

  // 1. Record group messages for the reports (never blocks the update).
  if (isGroupChat(m?.chat) && Number.isSafeInteger(u.update_id) && Number.isSafeInteger(m.message_id)) {
    try {
      await rpc("record", { p_update_id: u.update_id, p_message: m });
    } catch (e) {
      console.error("group analytics record failed", String(e));
    }
  }

  // 2. Possible word-chain traffic: commands, replies, "بات <word>".
  const chainCommand = isGroupChat(m?.chat) && CHAIN_COMMAND.test(String(m.text || ""));
  const chainCandidate = chainCommand ||
    (isGroupChat(m?.chat) && m?.from?.id && !m.from.is_bot && typeof m.text === "string" &&
      ((Number.isSafeInteger(m?.reply_to_message?.message_id) && !m.text.startsWith("/")) || BOT_WORD.test(m.text)));
  if (chainCandidate) {
    try {
      const cr = await forwardUpdate(WORDCHAIN, u);
      if (cr.status === 500) throw new ReportedError("wordchain service unavailable"); // it told the admins
      if (!cr.ok) throw Error(`wordchain service unavailable (${cr.status})`);
      if ((await cr.json()).handled) return { handled: true };
    } catch (e) {
      console.error("wordchain forwarding failed", String(e));
      if (chainCommand) throw e;
    }
  }

  // 3. Callback buttons.
  if (q?.data?.startsWith("ad:mine:")) {
    await handlePersonalCallback(q);
    return { handled: true };
  }
  if (q?.data?.startsWith("ad:race:")) {
    const cr = await forwardUpdate(WORDCHAIN, u);
    if (cr.status === 500) throw new ReportedError("race callback forwarding failed"); // it told the admins
    if (!cr.ok) throw Error(`race callback forwarding failed (${cr.status})`);
    return { handled: !!(await cr.json()).handled };
  }
  if (q?.data?.startsWith("ad:")) {
    await handleReportCallback(q);
    return { handled: true };
  }

  // 4. Private commands.
  if (m?.chat?.type === "private" && DASHBOARD_COMMAND.test(String(m.text || ""))) {
    if (isAdmin(m.from, m.chat)) await showHome(m.chat.id);
    else if (isPersonal(m.from, m.chat)) await personalHome(m.chat.id);
    else await tg("sendMessage", { chat_id: m.chat.id, text: "دسترسی مجاز نیست." });
    return { handled: true };
  }
  if (m?.chat?.type === "private" && isAdmin(m.from, m.chat) && ADMIN_COMMAND.test(String(m.text || ""))) {
    // Not "handled": the booking bot also answers /admin further down the chain.
    await send(m.chat.id, "📊 برای دیدن گزارش کاربران و گروه‌ها:", [
      [webAppButton("🛡 پنل زنده‌ی بازی‌ها")],
      [button("🛡 پنل گزارش مدیران", "ad:home")],
    ]);
  }
  return { handled: false };
}
