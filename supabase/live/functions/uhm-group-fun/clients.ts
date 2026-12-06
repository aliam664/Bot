// Database + Telegram clients of uhm-group-fun.
import { createCleanupQueue } from "../_shared/cleanup.ts";
import { createRest } from "../_shared/supabase.ts";
import { callTelegram, isNotModified } from "../_shared/telegram.ts";
import { playerName } from "../_shared/text.ts";

export const db = createRest({
  prefer: null,
  fail: (res, path) => {
    console.error("fun database", path, res.status);
    return Error("database error");
  },
});

export const funRpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_fun_${n}`, { method: "POST", body: b });

export const duelRpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_duel_${n}`, { method: "POST", body: b });

/** Tidy game chat (uhm_clean_*): which guess messages stay, reactions, the clean mode setting. */
export const cleanRpc = (n: string, b: Record<string, unknown> = {}) =>
  db(`rpc/uhm_clean_${n}`, { method: "POST", body: b });

export async function syncMember(chat: number, user: any) {
  if (!user?.id || user.is_bot || chat >= 0) return;
  try {
    await db("rpc/uhm_sync_member", {
      method: "POST",
      body: {
        p_chat: chat,
        p_user: user.id,
        p_username: user.username || null,
        p_name: playerName(user),
      },
    });
  } catch (_) { /* best effort */ }
}

const cleanup = createCleanupQueue(db);
/** Queue a group message for deletion by uhm-group-cleanup. */
export const enqueueCleanup = cleanup.enqueue;
/** Keep a queued message longer (e.g. while a game is still running). */
export const extendCleanup = cleanup.extend;

/**
 * Bot API call. Group messages / dice sent by the bot are queued for cleanup
 * unless skipCleanup is set. "message is not modified" edits resolve to null.
 */
export async function tg(
  method: string,
  body: Record<string, any>,
  opts: { skipCleanup?: boolean } = {},
) {
  const { res: r, data } = await callTelegram(method, body);
  if (!r.ok || !data.ok) {
    if (method === "editMessageText" && isNotModified(data)) return null;
    console.error("fun telegram", method, r.status, data?.description || "");
    throw Error(`telegram ${r.status}: ${data?.description || "error"}`);
  }
  if (
    !opts.skipCleanup &&
    (method === "sendMessage" || method === "sendDice") &&
    Number(body.chat_id) < 0 &&
    Number.isSafeInteger(data.result?.message_id)
  ) {
    await enqueueCleanup(Number(body.chat_id), data.result.message_id, data.result.date, "bot");
  }
  return data.result;
}

/** Best-effort Telegram call (reactions, deletes): failures are logged by tg() and ignored. */
export async function quiet<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (_) {
    return null;
  }
}

/** React to a player's message; 🏆 gets the big animation. */
export function react(chat: number, msg: number, emoji: string) {
  if (!emoji || !msg) return Promise.resolve(null);
  return quiet(tg("setMessageReaction", {
    chat_id: chat,
    message_id: msg,
    reaction: [{ type: "emoji", emoji }],
    is_big: emoji === "🏆",
  }));
}

/** Delete group messages (up to 100 per call). */
export function deleteMessages(chat: number, ids: unknown) {
  const list = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [];
  if (!list.length) return Promise.resolve(null);
  return quiet(tg("deleteMessages", { chat_id: chat, message_ids: list.slice(0, 100) }));
}

export async function answer(q: any, text = "", show_alert = false) {
  try {
    await tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert });
  } catch (_) { /* best effort */ }
}
