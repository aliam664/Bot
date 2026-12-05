// One run: delete opted-in users' group messages after inactivity
// (uhm_idle_take → permission + quiet-time checks → deleteMessage → uhm_idle_finish).
import { BOT_ID } from "../_shared/env.ts";
import { createRpc } from "../_shared/supabase.ts";
import { callTelegram, isAlreadyDeleted } from "../_shared/telegram.ts";

/** uhm_idle_* SQL functions. */
const rpc = createRpc("uhm_idle_", (res, name) => Error("idle database " + name + " " + res.status));

const DEFAULT_RETRY_SECONDS = 300;

interface IdleItem {
  chat_id: number;
  user_id: number;
  message_id: number;
  lease_id: string;
}

/** Bot API call with a 5 s timeout; never throws. */
async function tg(method: string, body: Record<string, unknown>) {
  try {
    const { res, data } = await callTelegram(method, body, { signal: AbortSignal.timeout(5000) });
    return {
      ok: res.ok && data.ok,
      result: data.result,
      description: String(data.description || ""),
      status: res.status,
      retry: Number(data.parameters?.retry_after) || DEFAULT_RETRY_SECONDS,
    };
  } catch (_) {
    return { ok: false, status: 0, description: "network error", retry: DEFAULT_RETRY_SECONDS } as const;
  }
}

function finish(x: IdleItem, deleted: boolean, error: string | null, retry = DEFAULT_RETRY_SECONDS) {
  return rpc("finish", {
    p_chat: x.chat_id,
    p_message: x.message_id,
    p_lease: x.lease_id,
    p_deleted: deleted,
    p_error: error,
    p_retry_seconds: retry,
  });
}

/** Can the bot delete messages in this chat? (creator, or admin with can_delete_messages) */
async function botCanDelete(chat: number) {
  const member: any = Number.isSafeInteger(BOT_ID) && BOT_ID > 0
    ? await tg("getChatMember", { chat_id: chat, user_id: BOT_ID })
    : { ok: false };
  return member.ok &&
    (member.result?.status === "creator" ||
      (member.result?.status === "administrator" && member.result?.can_delete_messages === true));
}

export async function runIdleCleanup() {
  const items: IdleItem[] = await rpc("take", { p_limit: 10 });
  let deleted = 0, failed = 0, deferred = 0;
  const access = new Map<string, boolean>(); // "chat:user" -> may delete
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    const key = `${x.chat_id}:${x.user_id}`;
    if (!access.has(key)) {
      if (!await botCanDelete(x.chat_id)) {
        await rpc("permission_failed", { p_chat: x.chat_id, p_user: x.user_id });
        access.set(key, false);
      } else access.set(key, await rpc("permission_ok", { p_chat: x.chat_id, p_user: x.user_id }));
    }
    if (!access.get(key)) {
      await finish(x, false, "no deletion permission or safety pause", DEFAULT_RETRY_SECONDS);
      deferred++;
      continue;
    }
    if (!await rpc("check", { p_chat: x.chat_id, p_message: x.message_id, p_lease: x.lease_id })) {
      deferred++;
      continue;
    }
    const res = await tg("deleteMessage", { chat_id: x.chat_id, message_id: x.message_id });
    if (res.ok || isAlreadyDeleted(res.status, res.description)) {
      await finish(x, true, null);
      deleted++;
    } else {
      await finish(x, false, `telegram ${res.status}`, res.retry);
      failed++;
      if (res.status === 429) {
        // Rate limited: push the rest of this batch back.
        for (const rest of items.slice(i + 1)) {
          await finish(rest, false, "telegram rate limit", res.retry);
          deferred++;
        }
        break;
      }
    }
  }
  return { leased: items.length, deleted, failed, deferred };
}
