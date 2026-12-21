// Database + Telegram clients of uhm-wordle and the small helpers built on them.
import { SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { createRpc } from "../_shared/supabase.ts";
import { isNotModified, postTelegram } from "../_shared/telegram.ts";
import { reportError } from "../_shared/alert.ts";

/** Call any SQL function by its full name, e.g. rpc("uhm_wd_start", {...}). */
export const rpc = createRpc(
  "",
  async (res, name) => Error(`db ${name} ${res.status} ${(await res.text()).slice(0, 160)}`),
  "text",
);

/** Read-only PostgREST GET (e.g. "uhm_wd_rounds?select=..."). */
export async function rest(path: string) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${SERVICE_ROLE_KEY}` },
  });
  if (!r.ok) throw Error(`rest ${path} ${r.status}`);
  return await r.json();
}

/** Bot API call; "message is not modified" resolves to true. */
export async function tg(method: string, b: Record<string, unknown>) {
  const r = await postTelegram(method, b);
  const j = await r.json().catch(() => ({}));
  if (!j?.ok) {
    if (isNotModified(j)) return true;
    throw Error(`tg ${method}: ${j?.description || r.status}`);
  }
  return j.result;
}

/** Await p; on error log it under `tag` (when given), tell the admins and return null. */
export const quiet = async <T>(p: Promise<T>, tag = ""): Promise<T | null> => {
  try {
    return await p;
  } catch (e) {
    if (tag) {
      console.error(tag, String(e));
      await reportError("uhm-wordle", tag, e);
    }
    return null;
  }
};
export const where = (chat: number, thread?: number | null) => ({
  chat_id: chat,
  ...(thread ? { message_thread_id: thread } : {}),
});
export const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };

export async function say(
  chat: number,
  thread: number,
  text: string,
  ttl: number,
  extra: Record<string, unknown> = {},
) {
  const m = await quiet(
    tg("sendMessage", { ...where(chat, thread), text, ...HTML, disable_notification: true, ...extra }),
    "say",
  );
  if (m?.message_id && ttl > 0) await queueDelete(chat, [m.message_id], ttl, "bot");
  return m;
}
export async function queueDelete(chat: number, ids: number[], secs: number, kind: "bot" | "command" = "command") {
  const ok = ids.filter((x) => Number.isSafeInteger(x) && x > 0);
  if (chat < 0 && ok.length) {
    await quiet(rpc("uhm_wd_queue_delete", { p_chat: chat, p_ids: ok, p_seconds: secs, p_kind: kind }), "queue");
  }
}
export async function react(chat: number, msg: number, emoji: string) {
  if (!emoji) return;
  await quiet(
    tg("setMessageReaction", {
      chat_id: chat,
      message_id: msg,
      reaction: [{ type: "emoji", emoji }],
      is_big: emoji === "🏆",
    }),
  );
}
export async function isAdmin(chat: number, m: any) {
  if (m?.sender_chat?.id === chat) return true;
  const r = await quiet(tg("getChatMember", { chat_id: chat, user_id: m.from.id }));
  return ["creator", "administrator"].includes((r as any)?.status);
}
