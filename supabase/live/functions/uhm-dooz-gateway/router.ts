// Routes one Telegram update: "dz:*" buttons and dooz commands in groups;
// everything else goes on to uhm-analytics-gateway.
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { enDigits } from "../_shared/text.ts";
import { handleCallback } from "./callbacks.ts";
import { createGame } from "./game.ts";
import { showRank, showRules } from "./standings.ts";

const NEXT = "uhm-analytics-gateway";
/** /start, /dooz [stake 1-10], /rank, /mystats, /doozrules */
const COMMAND = new RegExp(`^\\/(start|dooz|rank|mystats|doozrules)(?:@${BOT_USERNAME})?(?:\\s+([^\\r\\n]+))?$`, "i");

async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const t = await r.text();
  if (!r.ok || t === "Error") throw Error("analytics gateway failed");
}

export async function handleUpdate(u: any) {
  const m = u.message;
  const q = u.callback_query;

  if (q?.data?.startsWith("dz:")) return handleCallback(q);

  if (isGroupChat(m?.chat) && m.from?.id && !m.from.is_bot) {
    const cmd = COMMAND.exec(String(m.text || "").trim());
    if (cmd) {
      const action = cmd[1].toLowerCase();
      if (action === "start" || action === "dooz") {
        const arg = enDigits(String(cmd[2] || "").trim());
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
