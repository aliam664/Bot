// Game lifecycle: create, post + attach the board message, refresh the board.
import { type Block, blocked, blockText, type Gate, gate, noticeBanned } from "../_shared/gate.ts";
import { faNum, playerName } from "../_shared/text.ts";
import { db, rpc, tg } from "./clients.ts";
import { ratingDetails, renderGame } from "./render.ts";

export async function refresh(g: any) {
  try {
    let live = g;
    if (!live?.x_display) {
      const rows = await db(`uhm_dooz_games?id=eq.${g.id}&chat_id=eq.${g.chat_id}&select=*&limit=1`);
      if (rows?.[0]) live = { ...rows[0], x_display: g.x_display, o_display: g.o_display };
    }
    const v = renderGame(live);
    if (["won", "draw"].includes(live.status)) {
      try {
        const r = await rpc("rating_result", { p_game_id: live.id, p_chat: live.chat_id });
        v.text += ratingDetails(live, r);
      } catch (_) {
        console.error("rating result unavailable");
      }
    }
    await tg("editMessageText", { chat_id: live.chat_id, message_id: live.message_id, ...v });
  } catch (_) {
    console.error("dooz board update failed");
  }
}

export async function sendAndAttachGame(chat: number, g: any) {
  let sent: any;
  try {
    sent = await tg("sendMessage", { chat_id: chat, ...renderGame(g) });
    const attached = await rpc("attach", { p_id: g.id, p_chat: chat, p_message: sent.message_id });
    if (!attached) throw Error("attach failed");
  } catch (err) {
    try {
      await db(`uhm_dooz_games?id=eq.${g.id}&status=eq.waiting`, {
        method: "PATCH",
        body: { status: "cancelled" },
      });
    } catch (_) { /* best effort */ }
    if (sent?.message_id) {
      try {
        await tg("editMessageText", {
          chat_id: chat,
          message_id: sent.message_id,
          text: "ساخت بازی کامل نشد؛ یه بار دیگه امتحان کن.",
        });
      } catch (_) { /* best effort */ }
    }
    throw err;
  }
}

/** Admin panel rules (dooz off, quiet mode, panel ban) for starting or joining a game. */
export async function doozBlock(chat: number, user: number): Promise<{ why: Block; g: Gate; text: string } | null> {
  const g = await gate(chat, user, "dooz");
  const why = blocked(g);
  return why ? { why, g: g!, text: blockText(why, g!, "dooz") } : null;
}

export async function createGame(chat: number, user: any, targetUser?: any, stake = 0) {
  const block = await doozBlock(chat, user.id);
  if (block) {
    if (block.why === "banned") return await noticeBanned(chat, user.id, block.g);
    return tg("sendMessage", { chat_id: chat, text: block.text });
  }
  const targetId = targetUser?.id && !targetUser.is_bot && Number(targetUser.id) !== Number(user.id)
    ? Number(targetUser.id)
    : null;
  const targetName = targetId ? playerName(targetUser) : null;

  const r = await rpc("create", {
    p_chat: chat,
    p_user: user.id,
    p_name: playerName(user),
    p_target_user: targetId,
    p_target_name: targetName,
    p_stake: stake,
  });

  if (r.error === "already_active") {
    return tg("sendMessage", {
      chat_id: chat,
      text: "یه دست دوز فعال یا دعوت باز تو این گروه داری؛ اول همونو تموم یا لغو کن.",
    });
  }
  if (r.error === "insufficient_points") {
    return tg("sendMessage", {
      chat_id: chat,
      text: `برای دوئل ${faNum(r.stake)} امتیازی، حداقل ${faNum(r.stake)} امتیاز کل لازمه (موجودی الانت: ${
        faNum(r.have)
      }). می‌تونی با /dooz معمولی شروع کنی!`,
    });
  }
  if (r.error) throw Error("create failed");
  return sendAndAttachGame(chat, r.game);
}
