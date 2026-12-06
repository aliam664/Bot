// "dz:<action>:<game id>[:...]" callback buttons.
import { isGroupChat } from "../_shared/chat.ts";
import { button, keyboard } from "../_shared/keyboard.ts";
import { faNum, playerName } from "../_shared/text.ts";
import { answer, db, rpc, tg } from "./clients.ts";
import { createGame, doozBlock, refresh, sendAndAttachGame } from "./game.ts";
import { showRank, showRules } from "./standings.ts";

export const parseId = (x: unknown) => (/^\d{1,16}$/.test(String(x)) ? Number(x) : null);

export const ACTION_ERRORS: Record<string, string> = {
  self_join: "با خودت که نمی‌تونی دوز بزنی!",
  not_owner: "فقط کسی که دعوت رو ساخته می‌تونه لغوش کنه.",
  not_target: "این دکمه مخصوص کسیه که به دوئل دعوت شده.",
  not_player: "این دست بین دو نفر دیگه در جریانه!",
  not_turn: "الان نوبت تو نیست، صبر کن حریفت بازی کنه.",
  occupied: "این خونه پره، یه خونهٔ خالی بزن.",
  not_waiting: "این دعوت دیگه باز نیست.",
  not_playing: "این بازی تموم شده.",
  expired: "مهلت این دست تموم شده.",
};

export async function handleCallback(q: any) {
  const msgObj = q.message;
  if (!isGroupChat(msgObj?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msgObj.message_id)) {
    await answer(q);
    return;
  }
  const chat = msgObj.chat.id;
  const msg = msgObj.message_id;
  const parts = String(q.data || "").split(":");
  const action = parts[1];
  const id = parseId(parts[2]);

  if (action === "rules") {
    await answer(q);
    await showRules(chat);
    return;
  }
  if (action === "rank") {
    await answer(q);
    await showRank(chat);
    return;
  }
  if (action === "mine") {
    await answer(q);
    await showRank(chat, q.from.id);
    return;
  }
  if (!id) {
    await answer(q);
    return;
  }

  if (action === "askresign") {
    const rows = await db(
      `uhm_dooz_games?id=eq.${id}&chat_id=eq.${chat}&message_id=eq.${msg}&select=id,status,x_user_id,o_user_id&limit=1`,
    );
    const g = rows?.[0];
    if (!g || g.status !== "playing") {
      await answer(q, "این بازی دیگه فعال نیست.", true);
      return;
    }
    if (![String(g.x_user_id), String(g.o_user_id)].includes(String(q.from.id))) {
      await answer(q, ACTION_ERRORS.not_player, true);
      return;
    }
    await answer(q);
    await tg("sendMessage", {
      chat_id: chat,
      text: `${playerName(q.from)}، مطمئنی می‌خوای این دست رو واگذار کنی؟`,
      reply_markup: keyboard([
        [
          button("آره، تسلیم می‌شم", `dz:giveup:${id}:${msg}:${q.from.id}`),
          button("نه، ادامه می‌دم", `dz:keep:${id}:${q.from.id}`),
        ],
      ]),
    });
    return;
  }

  if (action === "keep") {
    const who = parseId(parts[3]);
    if (!who || String(q.from.id) !== parts[3]) {
      await answer(q, "فقط بازیکنی که درخواست داده می‌تونه تصمیم بگیره.", true);
      return;
    }
    await answer(q, "ایول، بازی ادامه داره!");
    try {
      await tg("deleteMessage", { chat_id: chat, message_id: msg });
    } catch (_) { /* best effort */ }
    return;
  }

  if (action === "giveup") {
    const original = parseId(parts[3]);
    const who = parseId(parts[4]);
    if (!original || !who || String(q.from.id) !== parts[4]) {
      await answer(q, "فقط بازیکنی که درخواست داده می‌تونه تایید کنه.", true);
      return;
    }
    const r = await rpc("resign", { p_id: id, p_chat: chat, p_message: original, p_user: q.from.id });
    if (r.error) {
      await answer(q, ACTION_ERRORS[r.error] || "امکان تسلیم نیست.", true);
      if (r.game) await refresh(r.game);
      return;
    }
    await answer(q, "واگذاری ثبت شد.");
    await refresh(r.game);
    try {
      await tg("deleteMessage", { chat_id: chat, message_id: msg });
    } catch (_) { /* best effort */ }
    return;
  }

  if (action === "rematch" || action === "new" || action === "join") {
    const block = await doozBlock(chat, q.from.id);
    if (block) {
      await answer(q, block.text, true);
      return;
    }
  }

  if (action === "rematch") {
    const r = await rpc("rematch", {
      p_prev_id: id,
      p_chat: chat,
      p_user: q.from.id,
      p_name: playerName(q.from),
    });
    if (r.error === "already_active") {
      await answer(q, "الان یه بازی باز تو گروه داری؛ اول همونو تموم کن.", true);
      return;
    }
    if (r.error) {
      await answer(q, "الان نشد بازی جدید بسازم.", true);
      return;
    }
    await answer(q, "دعوت دور بعد فرستاده شد! ⚔️");
    await sendAndAttachGame(chat, r.game);
    return;
  }

  if (action === "new") {
    const g = await db(
      `uhm_dooz_games?id=eq.${id}&chat_id=eq.${chat}&message_id=eq.${msg}&select=id,status&limit=1`,
    );
    if (!g?.length || !["won", "draw", "cancelled", "expired"].includes(g[0].status)) {
      await answer(q, "این دست هنوز تموم نشده!");
      return;
    }
    await answer(q, "بزن بریم!");
    await createGame(chat, q.from);
    return;
  }

  if (!["join", "decline", "cancel", "play"].includes(action)) {
    await answer(q, "دکمه نامعتبره.");
    return;
  }

  const cell = action === "play" && /^[0-8]$/.test(parts[3] || "") ? Number(parts[3]) : null;
  const r = await rpc("action", {
    p_id: id,
    p_chat: chat,
    p_message: msg,
    p_user: q.from.id,
    p_name: playerName(q.from),
    p_action: action,
    p_cell: cell,
  });

  if (r.error) {
    let msgText = ACTION_ERRORS[r.error] || "الان نمیشه این کارو انجام داد.";
    if (r.error === "reserved_target") {
      msgText = `این دعوت تا ${faNum(r.secs_left)} ثانیه دیگه مخصوص ${r.target_name} رزرو شده!`;
    } else if (r.error === "insufficient_opponent_points") {
      msgText = `این دوئل روی ${faNum(r.stake)} امتیاز بسته شده (امتیاز فعلی تو: ${faNum(r.have)}).`;
    }
    await answer(q, msgText, true);
    if (r.game && ["expired", "not_waiting", "not_playing"].includes(r.error)) {
      await refresh(r.game);
    }
    return;
  }

  if (r.declined) {
    await answer(q, "باشه! دعوت برای بقیهٔ بچه‌های گروه آزاد شد.");
  } else {
    await answer(q);
  }
  await refresh(r.game);
}
