// "wd:*" callback buttons.
import { isGroupChat } from "../_shared/chat.ts";
import { WEBHOOK_SECRET } from "../_shared/env.ts";
import { quiet, tg } from "./clients.ts";
import { forward } from "./forward.ts";
import { panelBlock, start } from "./game.ts";
import { threadOf, Z } from "./text.ts";

export async function wdCallback(q: any) {
  const chat = Number(q.message?.chat?.id || 0);
  const data = String(q.data || "");
  const ans = (text = "", alert = false) =>
    quiet(tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: alert }));
  if (!isGroupChat(q.message?.chat) || !q.from?.id) {
    await ans(Z`این دکمه فقط تو گروه کار می~کنه`);
    return;
  }
  const thread = threadOf(q.message);
  if (data === "wd:new" || data === "wd:ladder") {
    const r = await start(
      chat,
      thread,
      q.from,
      data === "wd:ladder" ? "ladder" : "classic",
      data === "wd:ladder" ? null : 5,
      true,
    );
    if (r === "panel") {
      await ans((await panelBlock(chat, q.from.id))?.text || "", true);
      return;
    }
    await ans(
      r === "ok"
        ? Z`وردل شروع شد! کلمه~ها رو تو گروه تایپ کنین 🟩`
        : r === "open"
        ? Z`یه وردل در جریانه؛ صفحه~ش رو آوردم پایین 👇`
        : r === "banned"
        ? Z`⛔️ تو از وردل محرومی`
        : "",
      r === "banned",
    );
    return;
  }
  if (data === "wd:fun:random" || data === "wd:fun:score") {
    // Re-use uhm-group-fun's own command paths with a synthetic command message.
    // message_id is null on purpose: fun then skips cleanup/dashboard/numeric handling for it.
    const games = ["quiz", "either", "word", "number"];
    const cmd = data === "wd:fun:score" ? "/score" : "/" + games[Math.floor(Math.random() * games.length)];
    const synthetic = {
      update_id: 0,
      message: {
        message_id: null,
        date: Math.floor(Date.now() / 1000),
        chat: q.message.chat,
        from: q.from,
        text: cmd,
        entities: [{ type: "bot_command", offset: 0, length: cmd.length }],
      },
    };
    await ans(data === "wd:fun:score" ? "" : Z`🎲 ${cmd}`);
    await quiet(forward(JSON.stringify(synthetic), WEBHOOK_SECRET), "fun bridge");
    return;
  }
  await ans();
}
