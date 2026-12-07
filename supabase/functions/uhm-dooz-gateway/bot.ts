// "👹 غول UHM" in groups — a member against the bot (unrated). Started with «/dooz bot» («/dooz ربات»),
// with «🤖 با ربات» under an invitation, or by replying /dooz to the bot; the start menu turns into the
// board. "dzb:<action>[:...]" buttons:
//   m                     open the menu for the presser        n:<owner>:<3|5>:<h|b>  start (owner only)
//   p:<id>:<cell>         a move (+ the bot's reply)           q / qy / qn:<id>       resign: ask / yes / no
//   a:<id>:<h|b>          the next hand on the same message    r                      my record (popup)
//   hu:<owner>            "no, with people" → a normal /dooz   x:<owner>              close the menu
//   z                     a finished / taken cell (nothing to do)
import { noticeBanned } from "../_shared/gate.ts";
import { playerName } from "../_shared/text.ts";
import { answer, rpc, tg } from "./clients.ts";
import { errorText, playCell, rematchArgs, startCasual } from "./casual.ts";
import { recordPopup, renderCasual, renderMenu } from "./casual_render.ts";
import { createGame, doozBlock } from "./game.ts";

const parseId = (x: unknown) => (/^\d{1,16}$/.test(String(x)) ? Number(x) : null);

/** «/dooz bot» etc.: the start menu (after the admin panel's rules). */
export async function sendMenu(chat: number, user: any) {
  const block = await doozBlock(chat, user.id);
  if (block) {
    if (block.why === "banned") return await noticeBanned(chat, user.id, block.g);
    return tg("sendMessage", { chat_id: chat, text: block.text });
  }
  return tg("sendMessage", { chat_id: chat, ...renderMenu(user.id, playerName(user)) });
}

async function edit(chat: number, msg: number, view: { text: string; reply_markup: unknown }) {
  try {
    await tg("editMessageText", { chat_id: chat, message_id: msg, ...view });
  } catch (_) {
    console.error("dooz bot board update failed");
  }
}

/** Loads a game of this message (null when the id does not belong to it). */
async function load(id: number, chat: number, msg: number) {
  const g = await rpc("casual_get", { p_id: id });
  return g && Number(g.chat_id) === chat && Number(g.message_id) === msg ? g : null;
}

export async function botCallback(q: any) {
  const chat = q.message.chat.id;
  const msg = q.message.message_id;
  const parts = String(q.data || "").split(":");
  const action = parts[1];
  const user = Number(q.from.id);

  if (action === "z") return answer(q);
  if (action === "r") {
    const rec = await rpc("casual_record", { p_user: user }).catch(() => null);
    return answer(q, recordPopup(rec), true);
  }
  if (action === "m") {
    await answer(q);
    return sendMenu(chat, q.from);
  }

  if (action === "n" || action === "hu" || action === "x") {
    const owner = parseId(parts[2]);
    if (!owner || owner !== user) {
      return answer(q, "این منو مال یه نفر دیگه‌ست؛ خودت بنویس /dooz bot 😉", true);
    }
    if (action === "x") {
      await answer(q);
      try {
        await tg("deleteMessage", { chat_id: chat, message_id: msg });
      } catch (_) { /* best effort */ }
      return;
    }
    const block = await doozBlock(chat, user);
    if (block) return answer(q, block.text, true);
    if (action === "hu") {
      await answer(q, "دعوت برای بچه‌های گروه فرستاده شد ⚔️");
      try {
        await tg("deleteMessage", { chat_id: chat, message_id: msg });
      } catch (_) { /* best effort */ }
      return createGame(chat, q.from);
    }
    const size = parts[3] === "5" ? 5 : 3;
    const self = { id: user, name: playerName(q.from) };
    const humanFirst = parts[4] !== "b";
    const r = await startCasual({
      mode: "bot",
      size,
      chat,
      message: msg,
      by: user,
      x: humanFirst ? self : null,
      o: humanFirst ? null : self,
    });
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(chat, msg, renderCasual(r.game));
      return;
    }
    await answer(q, humanFirst ? "شروع کن! 🎯" : "غول شروع کرد 👹");
    return edit(chat, msg, renderCasual(r.game));
  }

  const id = parseId(parts[2]);
  if (!id) return answer(q, "دکمه نامعتبره.");
  const g = await load(id, chat, msg);
  if (!g) return answer(q, errorText("not_found"), true);

  if (action === "p") {
    const cell = /^\d{1,2}$/.test(parts[3] || "") ? Number(parts[3]) : -1;
    const r = await playCell(g, user, cell);
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(chat, msg, renderCasual(r.game));
      return;
    }
    await answer(q);
    return edit(chat, msg, renderCasual(r.game));
  }

  if (action === "q" || action === "qn") {
    if (String(g.x_user) !== String(user) && String(g.o_user) !== String(user)) {
      return answer(q, errorText("not_player"), true);
    }
    await answer(q);
    if (g.status !== "playing") return edit(chat, msg, renderCasual(g));
    return edit(chat, msg, renderCasual(g, { confirmQuit: action === "q" }));
  }
  if (action === "qy") {
    const r = await rpc("casual_resign", { p_id: id, p_user: user });
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(chat, msg, renderCasual(r.game));
      return;
    }
    await answer(q, "تسلیم ثبت شد. دفعه‌ی بعد! 💪");
    return edit(chat, msg, renderCasual(r.game));
  }

  if (action === "a") {
    if (g.status === "playing") return answer(q, "این دست هنوز تموم نشده!");
    const block = await doozBlock(chat, user);
    if (block) return answer(q, block.text, true);
    const args = rematchArgs(g, user, playerName(q.from), parts[3] !== "b");
    if (!args) return answer(q, errorText("not_player"), true);
    const r = await startCasual(args);
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(chat, msg, renderCasual(r.game));
      return;
    }
    await answer(q, "دست بعد! 🔄");
    return edit(chat, msg, renderCasual(r.game));
  }

  return answer(q, "دکمه نامعتبره.");
}
