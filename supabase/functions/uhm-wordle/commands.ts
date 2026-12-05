// /wordle (وردل) group command: start modes, stop, top, help.
import { BOT_USERNAME } from "../_shared/bot.ts";
import { playerName } from "../_shared/text.ts";
import { acBanned, BANNED_TEXT } from "./anticheat.ts";
import { isAdmin, queueDelete, rpc, say } from "./clients.ts";
import { finish, start } from "./game.ts";
import { HELP_TEXT } from "./guide.ts";
import type { Parsed } from "./parse.ts";
import { renderTop } from "./render.ts";
import { clip, esc, threadOf, Z } from "./text.ts";

export async function wordleCommand(m: any, p: Parsed) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 60, "command");
  if (p.act === "start") {
    await start(chat, thread, m.from, p.mode!, p.len ?? null);
    return;
  }
  if (p.act === "help") {
    await say(chat, thread, HELP_TEXT, 120);
    return;
  }
  if (p.act === "top") {
    await say(chat, thread, renderTop(await rpc("uhm_wd_top", { p_chat: chat })), 120);
    return;
  }
  if (p.act === "stop") {
    const admin = await isAdmin(chat, m);
    const r = await rpc("uhm_wd_stop", { p_chat: chat, p_user: m.from.id, p_is_admin: admin });
    if (r?.round) await finish(r.round);
    else if (r?.error === "not_owner") {
      await say(
        chat,
        thread,
        Z`فقط شروع~کننده~ی بازی یا ادمین~ها می~تونن الان وردل رو ببندن (یا اگه ۹۰ ثانیه کسی حدس نزنه، هر کسی).`,
        20,
      );
    } else await say(chat, thread, Z`الان وردلی در جریان نیست. با «وردل» یکی شروع کن!`, 15);
    return;
  }
  if (p.act === "custom") {
    if (await acBanned(chat, m.from.id)) {
      await say(chat, thread, BANNED_TEXT, 20);
      return;
    }
    const r = await rpc("uhm_wd_custom_create", {
      p_chat: chat,
      p_thread: thread,
      p_user: m.from.id,
      p_name: playerName(m.from),
    });
    if (r?.error === "busy") {
      await say(chat, thread, Z`یه وردل در جریانه؛ بعد از تموم شدنش «کلمه~ی من» رو بزن.`, 20);
      return;
    }
    if (!r?.token) return;
    const link = `https://t.me/${BOT_USERNAME}?start=wd_${r.token}`;
    await say(
      chat,
      thread,
      Z`🤫 <b>${
        esc(clip(playerName(m.from), 24))
      }</b> می~خواد یه کلمه برای گروه انتخاب کنه!\n👈 <a href="${link}">اینجا بزن</a> و کلمه~ت رو تو پی~وی ربات بفرست (۶ دقیقه فرصت داری).\nاگه گروه نتونه حلش کنه، ۵ امتیاز مال توئه 😈`,
      360,
    );
  }
}
