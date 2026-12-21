// Database + Telegram clients of uhm-ai-assistant.
import { createCleanupQueue } from "../_shared/cleanup.ts";
import { ADMIN_IDS } from "../_shared/env.ts";
import { createRest } from "../_shared/supabase.ts";
import { isAlreadyDeleted, isNotModified } from "../_shared/telegram.ts";
import { callTelegram } from "../_shared/telegram.ts";
import { wellFormed } from "./text.ts";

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
  const { res, data } = await callTelegram(method, safeText(body));
  if (!res.ok || !data.ok) {
    if (method === "editMessageText" && isNotModified(data)) return null;
    if (method === "deleteMessage" && isAlreadyDeleted(res.status, data?.description)) return null;
    console.error("ai telegram", method, res.status, data?.description || "");
    throw Error(`telegram ${res.status}${data?.description ? `: ${String(data.description).slice(0, 160)}` : ""}`);
  }
  return data.result;
}

/**
 * Safety net for every send/edit: a half character anywhere (a name cut in the middle of
 * an emoji or a fancy letter) makes Telegram reject the whole message, so lone surrogates
 * in `text` / `caption` are replaced before sending.
 */
function safeText(body: Record<string, any>): Record<string, any> {
  let out = body;
  for (const k of ["text", "caption"]) {
    const v = body?.[k];
    if (typeof v !== "string") continue;
    const fixed = wellFormed(v);
    if (fixed !== v) out = { ...out, [k]: fixed };
  }
  return out;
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

/** A tracked group message stays longer (a streamed chat reply that became a card answer). */
export async function keepLonger(chat: number, message: number, keepMin: number) {
  if (Number(chat) < 0 && keepMin > 5) await cleanup.extend(Number(chat), message, keepMin);
}

/** Send a group message and let uhm-group-cleanup delete it after `keepMin` minutes. */
export async function sendGroup(body: Record<string, any>, keepMin: number) {
  const sent = await tg("sendMessage", body);
  await trackGroup(Number(body.chat_id), sent, keepMin);
  return sent;
}

/**
 * A group message of the assistant: like sendGroup, and a reply to it later starts a chat turn
 * (uhm_ai_bot_messages). `user` = the member it answers.
 */
export async function sendAssistant(body: Record<string, any>, keepMin: number, kind = "answer", user?: number) {
  return await postAssistant("sendMessage", body, keepMin, kind, user);
}

/** Never deleted by the clean-up (photo score cards, the photo of the week). */
export const KEEP_FOREVER = 0;

/**
 * Like sendAssistant for any send method (sendPhoto …). keepMin = KEEP_FOREVER: the message is
 * not queued for the clean-up at all.
 */
export async function postAssistant(
  method: string,
  body: Record<string, any>,
  keepMin: number,
  kind = "answer",
  user?: number,
) {
  const sent = await tg(method, body);
  if (keepMin > KEEP_FOREVER) await trackGroup(Number(body.chat_id), sent, keepMin);
  if (sent?.message_id && Number(body.chat_id) < 0) {
    await rpc("bot_msg_add", {
      p_chat: Number(body.chat_id),
      p_message: sent.message_id,
      p_kind: kind,
      p_user: user ?? null,
    }).catch(() => null);
  }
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
