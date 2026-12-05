// Database + Telegram clients of the word-chain service, plus message tracking
// (bot messages are queued for cleanup; race / chain messages are linked to their round).
import { createRpc } from "../_shared/supabase.ts";
import { createTelegram, isNotModified } from "../_shared/telegram.ts";

/** Call any SQL function by its full name, e.g. rpc("uhm_race_pending"). */
export const rpc = createRpc("", (res, name) => Error("database " + name + " " + res.status), "text");

export const telegram = createTelegram({
  fail: (method, res, data) => {
    if (method === "editMessageText" && isNotModified(data)) return true;
    return Error("telegram " + method + " " + res.status);
  },
});

export async function answer(q: any, msg = "", show_alert = false) {
  try {
    await telegram("answerCallbackQuery", { callback_query_id: q.id, text: msg, show_alert });
  } catch (_) { /* best effort */ }
}

export async function queue(chat: number, id: number, date: unknown, kind: string) {
  try {
    await rpc("uhm_cleanup_enqueue", {
      p_chat: chat,
      p_message: id,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
      p_kind: kind,
    });
  } catch (_) {
    console.error("chain cleanup enqueue failed");
  }
}

export async function extendCleanup(chat: number, id: number, mins = 15) {
  try {
    await rpc("uhm_cleanup_extend", { p_chat: chat, p_message: id, p_minutes: mins });
  } catch (_) { /* best effort */ }
}

export async function send(chat: number, t: string, reply?: number, reply_markup?: unknown) {
  const m = await telegram("sendMessage", {
    chat_id: chat,
    text: t,
    ...(reply ? { reply_parameters: { message_id: reply, allow_sending_without_reply: true } } : {}),
    ...(reply_markup ? { reply_markup } : {}),
  });
  if (m?.message_id) await queue(chat, m.message_id, m.date, "bot");
  return m;
}

export async function track(round: number, chat: number, id: number, kind: string, date: unknown) {
  if (!round || !id) return;
  try {
    await rpc("uhm_chain_track_message", {
      p_round: round,
      p_chat: chat,
      p_message: id,
      p_kind: kind,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
    });
  } catch (_) {
    console.error("chain message tracking failed");
  }
}

export async function sendTracked(round: number, chat: number, t: string, reply?: number) {
  const m = await send(chat, t, reply);
  if (m?.message_id) await track(round, chat, m.message_id, "bot", m.date);
  return m;
}

export async function raceTrack(id: number, chat: number, msgId: number, kind: string, date: unknown) {
  if (!id || !msgId) return;
  try {
    await rpc("uhm_race_track", {
      p_id: id,
      p_chat: chat,
      p_message: msgId,
      p_sent_at: new Date((Number(date) || Date.now() / 1000) * 1000).toISOString(),
      p_kind: kind,
    });
  } catch (_) {
    console.error("race track failed");
  }
}
