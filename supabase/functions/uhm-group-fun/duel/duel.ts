// Duel flow: create, accept/decline, room moves ("duel:*" callbacks).
import { isGroupChat } from "../../_shared/chat.ts";
import { blocked, blockText, gate, noticeBanned } from "../../_shared/gate.ts";
import { faNum, playerName } from "../../_shared/text.ts";
import { answer, duelRpc, enqueueCleanup, extendCleanup, syncMember, tg } from "../clients.ts";
import { parseId } from "../config.ts";
import { duelView } from "./render.ts";
import { ensureGroupGuide } from "../guide.ts";

export function duelErrorText(r: any): string {
  if (!r?.error) return "";
  switch (r.error) {
    case "missing_target":
      return "برای شروع دوئل شرطی، یا روی پیام حریفت ریپلای بزن و بنویس «دوئل»، یا تگش کن (مثلاً: دوئل @username 25).";
    case "self_duel":
      return "با خودت که نمی‌شه دوئل ببندی! رو پیام یکی دیگه ریپلای بزن یا تگش کن.";
    case "already_playing":
      return "یه دوئل فعال همین الان وسط بازیه؛ اول همونو تموم کن!";
    case "zero_balance_allin":
      if (Number(r.c_avail || 0) <= 0) {
        return "موجودی فعلیت ۰ امتیازه! اول تو بازی‌های گروهی (/quiz یا /either) چند امتیاز جمع کن تا بشه شرط بست.";
      }
      return `موجودی فعلی ${r.opp_name || "حریفت"} ۰ امتیازه و نمی‌شه روش شرطِ کل موجودی بست!`;
    case "challenger_insufficient":
      return `موجودی آزادت الان ${faNum(r.c_avail ?? 0)} امتیازه؛ نمی‌تونی روی بیشتر از اون شرط ببندی!`;
    case "opponent_insufficient":
      return `${r.opp_name || "حریفت"} الان ${faNum(r.o_avail ?? 0)} امتیاز آزاد داره؛ بیشترین شرط مشترک‌تون ${
        faNum(r.o_avail ?? 0)
      } امتیازه!`;
    case "invalid_stake":
      return "مقدار شرط نامعتبره؛ یه عدد درست بنویس.";
    default:
      return "الان نشد دوئل رو باز کنم؛ یه بار دیگه امتحان کن.";
  }
}

export async function duelStart(m: any, parsed: any) {
  const chat = m.chat.id;
  await enqueueCleanup(chat, m.message_id, m.date, "command");

  if (parsed.errorText) {
    await tg("sendMessage", { chat_id: chat, text: parsed.errorText });
    return;
  }

  if (!parsed.oppId && !parsed.oppUsername) {
    await tg("sendMessage", {
      chat_id: chat,
      text: "برای شروع دوئل شرطی، روی پیام حریفت ریپلای بزن و بنویس «دوئل» یا تگش کن (مثلاً: دوئل @username 25).",
    });
    return;
  }

  const g = await gate(chat, m.from.id, "duel");
  const why = blocked(g);
  if (why === "banned") return await noticeBanned(chat, m.from.id, g!);
  if (why) {
    await tg("sendMessage", { chat_id: chat, text: blockText(why, g!, "duel") });
    return;
  }

  const r = await duelRpc("create", {
    p_chat: chat,
    p_challenger_id: m.from.id,
    p_challenger_name: playerName(m.from),
    p_challenger_username: m.from.username || null,
    p_opponent_id: parsed.oppId,
    p_opponent_name: parsed.oppName,
    p_opponent_username: parsed.oppUsername,
    p_room: parsed.room,
    p_stake: parsed.stake,
    p_all_in: Boolean(parsed.allIn),
  });

  if (r?.error) {
    await tg("sendMessage", { chat_id: chat, text: duelErrorText(r) });
    return;
  }

  const duel = r.duel;
  let sent: any;
  try {
    sent = await tg("sendMessage", { chat_id: chat, ...duelView(duel) });
    const ok = await duelRpc("attach", { p_id: duel.id, p_chat: chat, p_msg: sent.message_id });
    if (!ok) throw Error("duel attach failed");
    await ensureGroupGuide(chat, false);
  } catch (e) {
    try {
      await duelRpc("cancel_unattached", { p_id: duel.id, p_chat: chat });
    } catch (_) { /* best effort */ }
    if (sent?.message_id) {
      try {
        await tg("editMessageText", {
          chat_id: chat,
          message_id: sent.message_id,
          text: "ساخت دوئل کامل نشد؛ دوباره امتحان کن.",
        });
      } catch (_) { /* best effort */ }
    }
    throw e;
  }
}

export async function duelCallback(q: any) {
  const msg = q.message;
  if (!isGroupChat(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }

  const chat = msg.chat.id;
  await syncMember(chat, q.from);
  const parts = String(q.data || "").split(":");
  const kind = parts[1];

  if (kind === "cfg") {
    const id = parseId(parts[2]);
    const act = parts[3] || "";
    const val = parts[4] || "";
    if (!id) return await answer(q);

    const r = await duelRpc("configure", {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_action: act,
      p_value: val,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        challenger_only: "فقط سازندهٔ دوئل می‌تونه تنظیماتش رو تغییر بده!",
        expired: "مهلت تنظیم این دوئل تموم شده.",
        not_setup: "این دوئل دیگه از حالت تنظیم خارج شده.",
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      if (r.duel) {
        try {
          await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) { /* best effort */ }
      }
      return;
    }

    const toast = act === "send"
      ? "دعوت دوئل فرستاده شد! منتظر جواب حریفت بمون ⚔️"
      : act === "cancel"
      ? "دوئل لغو شد."
      : "آپدیت شد ✓";
    await answer(q, toast);
    if (r?.duel) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
      } catch (_) { /* best effort */ }
    }
    return;
  }

  if (kind === "resp") {
    const id = parseId(parts[2]);
    const act = parts[3] || "";
    if (!id || !["accept", "decline", "cancel"].includes(act)) return await answer(q);
    if (act === "accept") {
      const g = await gate(chat, q.from.id, "duel");
      const why = blocked(g);
      if (why) return await answer(q, blockText(why, g!, "duel"), true);
    }

    const r = await duelRpc("respond", {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_name: playerName(q.from),
      p_username: q.from.username || null,
      p_action: act,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_target: `این دعوت فقط مخصوص ${r.opp_name || "حریف انتخاب‌شده"} است!`,
        challenger_only: "فقط دعوت‌کننده می‌تونه دعوت رو لغو کنه.",
        expired: "مهلت قبول این دوئل تموم شده.",
        not_waiting: "این دعوت دیگه باز نیست.",
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      if (r.duel) {
        try {
          await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) { /* best effort */ }
      }
      return;
    }

    const toast = act === "accept"
      ? "شرط بسته شد! بازی شروع شد 🔥"
      : act === "decline"
      ? "دعوت دوئل رو رد کردی."
      : "دعوت لغو شد.";
    await answer(q, toast);
    if (r?.duel) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
      } catch (_) { /* best effort */ }
    }
    return;
  }

  if (kind === "roll") {
    const id = parseId(parts[2]);
    if (!id) return await answer(q);

    const claim = await duelRpc("claim_roll", {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
    });

    if (claim?.error) {
      const map: Record<string, string> = {
        not_participant: "این تاس فقط مخصوص دو نفرِ داخل دوئله!",
        already_rolled: "تاست رو تو این راند انداختی؛ منتظر حریفت بمون!",
        not_playing: "این دوئل تموم شده.",
      };
      await answer(q, map[claim.error] || "الان نشد تاس بریزی.", claim.error === "not_participant");
      if (claim.duel) {
        try {
          await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(claim.duel) });
        } catch (_) { /* best effort */ }
      }
      return;
    }

    await answer(q, "🎲 تاست رفت هوا!");

    let diceMsg: any;
    try {
      diceMsg = await tg("sendDice", { chat_id: chat, emoji: "🎲" });
    } catch (e) {
      await duelRpc("release_roll", { p_id: id, p_chat: chat, p_user: q.from.id });
      throw e;
    }

    const val = Number(diceMsg?.dice?.value || (Math.floor(Math.random() * 6) + 1));
    const rec = await duelRpc("record_roll", {
      p_id: id,
      p_chat: chat,
      p_user: q.from.id,
      p_value: val,
    });

    const waitMs = rec?.phase === "waiting_other" ? 2600 : 3300;
    await new Promise((res) => setTimeout(res, waitMs));

    if (rec?.duel) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(rec.duel) });
        if (rec.phase === "finished") await extendCleanup(chat, msg.message_id, 15);
      } catch (_) { /* best effort */ }
    }
    return;
  }

  if (kind === "play") {
    const id = parseId(parts[2]);
    const act = parts[3] || "";
    const val = parts[4] || "";
    if (!id) return await answer(q);

    const r = await duelRpc("play", {
      p_id: id,
      p_chat: chat,
      p_msg: msg.message_id,
      p_user: q.from.id,
      p_name: playerName(q.from),
      p_action: act,
      p_value: val,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_participant: "فقط دو نفرِ داخل دوئل می‌تونن بازی کنن!",
        already_picked: "انتخابت قفل شده؛ منتظر حرکت حریفت بمون!",
        not_your_turn: "الان نوبت حریفته!",
        cell_taken: "این خونه پره!",
        already_missed: "تو این سوال اشتباه زدی؛ منتظر باش حریفت بزنه!",
        not_playing: "این دوئل تموم شده.",
      };
      await answer(q, map[r.error] || "الان نشد.", r.error === "not_participant");
      if (r.duel) {
        try {
          await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        } catch (_) { /* best effort */ }
      }
      return;
    }

    await answer(q, r?.toast || "");
    if (r?.duel) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...duelView(r.duel) });
        if (["won", "draw", "forfeit"].includes(r.duel.status)) {
          await extendCleanup(chat, msg.message_id, 15);
        }
      } catch (_) { /* best effort */ }
    }
    return;
  }

  if (kind === "rematch") {
    const prevId = parseId(parts[2]);
    if (!prevId) return await answer(q);

    const r = await duelRpc("rematch", {
      p_prev_id: prevId,
      p_chat: chat,
      p_user: q.from.id,
      p_name: playerName(q.from),
      p_username: q.from.username || null,
    });

    if (r?.error) {
      const map: Record<string, string> = {
        not_participant: "فقط خودِ دو نفرِ این دوئل می‌تونن دکمهٔ انتقام رو بزنن!",
      };
      await answer(q, map[r.error] || duelErrorText(r), true);
      return;
    }

    const duel = r.duel;
    let sent: any;
    try {
      sent = await tg("sendMessage", { chat_id: chat, ...duelView(duel) });
      const ok = await duelRpc("attach", { p_id: duel.id, p_chat: chat, p_msg: sent.message_id });
      if (!ok) throw Error("rematch attach failed");
      await answer(q, "دعوت انتقام فرستاده شد! ⚔️");
    } catch (e) {
      try {
        await duelRpc("cancel_unattached", { p_id: duel.id, p_chat: chat });
      } catch (_) { /* best effort */ }
      throw e;
    }
    return;
  }

  await answer(q);
}
