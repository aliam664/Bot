// Database + Telegram clients of uhm-ai-assistant.
import { createCleanupQueue } from "../_shared/cleanup.ts";
import { ADMIN_IDS } from "../_shared/env.ts";
import { createRest } from "../_shared/supabase.ts";
import { isAlreadyDeleted, isNotModified } from "../_shared/telegram.ts";
import { callTelegram } from "../_shared/telegram.ts";

export const db = createRest({
  prefer: null,
  fail: (res, path) => {
    console.error("ai database", path, res.status);
    return Error("database error");
  },
});

/** rpc("quota_take", {...}) → public.uhm_ai_quota_take */
export const rpc = (name: string, body: Record<string, unknown> = {}) =>
  db(`rpc/uhm_ai_${name}`, { method: "POST", body });

const cleanup = createCleanupQueue(db);

/** Bot API call; "not modified" edits and already deleted messages resolve to null. */
export async function tg(method: string, body: Record<string, any>): Promise<any> {
  const { res, data } = await callTelegram(method, body);
  if (!res.ok || !data.ok) {
    if (method === "editMessageText" && isNotModified(data)) return null;
    if (method === "deleteMessage" && isAlreadyDeleted(res.status, data?.description)) return null;
    console.error("ai telegram", method, res.status, data?.description || "");
    throw Error(`telegram ${res.status}`);
  }
  return data.result;
}

/** Same as tg() but never throws (best effort side calls). */
export async function tgQuiet(method: string, body: Record<string, any>): Promise<any> {
  try {
    return await tg(method, body);
  } catch (_) {
    return null;
  }
}

/** Lets uhm-group-cleanup delete bot messages in a group after `keepMin` minutes. */
export async function trackGroup(chat: number, sent: any, keepMin: number) {
  if (Number(chat) >= 0) return;
  for (const m of Array.isArray(sent) ? sent : [sent]) {
    if (!m?.message_id) continue;
    await cleanup.enqueue(Number(chat), m.message_id, m.date, "bot");
    if (keepMin > 5) await cleanup.extend(Number(chat), m.message_id, keepMin);
  }
}

/** Send a group message and let uhm-group-cleanup delete it after `keepMin` minutes. */
export async function sendGroup(body: Record<string, any>, keepMin: number) {
  const sent = await tg("sendMessage", body);
  await trackGroup(Number(body.chat_id), sent, keepMin);
  return sent;
}

/** Private message to every bot admin (admins who never started the bot are skipped). */
export async function notifyAdmins(text: string, reply_markup?: unknown) {
  for (const id of ADMIN_IDS) {
    await tgQuiet("sendMessage", {
      chat_id: Number(id),
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(reply_markup ? { reply_markup } : {}),
    });
  }
}

export async function answerCallback(q: any, text = "", show_alert = false) {
  await tgQuiet("answerCallbackQuery", { callback_query_id: q.id, text, show_alert });
}
