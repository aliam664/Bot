// Routes one Telegram update: "dz:*" buttons and dooz commands in groups, "dzb:*" (👹 غول UHM in
// groups), inline dooz ("dzi:*" buttons + inline queries); everything else goes on to
// uhm-analytics-gateway.
import { ReportedError } from "../_shared/alert.ts";
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { BOT_ID } from "../_shared/env.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { enDigits } from "../_shared/text.ts";
import { botCallback, sendMenu } from "./bot.ts";
import { handleCallback } from "./callbacks.ts";
import { answer } from "./clients.ts";
import { createGame } from "./game.ts";
import { inlineCallback, inlineQuery } from "./inline.ts";
import { showRank, showRules } from "./standings.ts";

const NEXT = "uhm-analytics-gateway";
/** "/dooz bot" — a game against the bot. */
const AGAINST_BOT = /^(bot|robot|ai|ربات|روبات|غول)$/i;
/** /start, /dooz [stake 1-10 | bot], /rank, /mystats, /doozrules */
const COMMAND = new RegExp(`^\\/(start|dooz|rank|mystats|doozrules)(?:@${BOT_USERNAME})?(?:\\s+([^\\r\\n]+))?$`, "i");

async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const t = await r.text();
  // its own 500 / "Error": uhm-analytics-gateway (or the one after it) already told the admins
  if (r.status === 500 || t === "Error") throw new ReportedError("analytics gateway failed");
  if (!r.ok) throw Error(`analytics gateway failed (${r.status})`);
}

export async function handleUpdate(u: any) {
  const m = u.message;
  const q = u.callback_query;

  if (q?.data?.startsWith("dz:")) return handleCallback(q);
  if (q?.data?.startsWith("dzi:")) return inlineCallback(q);
  if (q?.data?.startsWith("dzb:")) {
    const chat = q.message?.chat;
    if (!isGroupChat(chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(q.message.message_id)) {
      return answer(q);
    }
    return botCallback(q);
  }
  if (u.inline_query) return inlineQuery(u.inline_query);

  if (isGroupChat(m?.chat) && m.from?.id && !m.from.is_bot) {
    const cmd = COMMAND.exec(String(m.text || "").trim());
    if (cmd) {
      const action = cmd[1].toLowerCase();
      if (action === "start" || action === "dooz") {
        const arg = enDigits(String(cmd[2] || "").trim());
        const toBot = !!m.reply_to_message?.from?.is_bot && (Number(m.reply_to_message.from.id) === BOT_ID ||
          String(m.reply_to_message.from.username || "").toLowerCase() === BOT_USERNAME.toLowerCase());
        if (AGAINST_BOT.test(arg) || (toBot && !arg)) return await sendMenu(m.chat.id, m.from);
        const stake = /^([1-9]|10)$/.test(arg) ? Number(arg) : 0;
        await createGame(m.chat.id, m.from, m.reply_to_message?.from, stake);
      } else if (action === "rank") {
        await showRank(m.chat.id);
      } else if (action === "mystats") {
        await showRank(m.chat.id, m.from.id);
      } else {
        await showRules(m.chat.id);
      }
      return;
    }
  }

  await forward(u);
}
