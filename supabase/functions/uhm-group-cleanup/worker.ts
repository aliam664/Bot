// One run: close expired number-guess boards, then delete queued bot/group messages
// (uhm_cleanup_take → deleteMessage → uhm_cleanup_finish). Leases make runs safe to overlap.
import { createRpc } from "../_shared/supabase.ts";
import { callTelegram, isAlreadyDeleted, postTelegram } from "../_shared/telegram.ts";

/** uhm_cleanup_* SQL functions. */
const rpc = createRpc("uhm_cleanup_", (res) => Error("cleanup database " + res.status));

const EXPIRED_NUMBER_TEXT = "🔢 UHM | حدس عدد\n\n⏰ زمان بازی تمام شد. برای بازی جدید /number را بفرستید.";

interface QueuedMessage {
  chat_id: number;
  message_id: number;
  lease_id: string;
}

/** Delete one queued message. "Already deleted" counts as success. */
async function remove(x: QueuedMessage) {
  try {
    const { res, data } = await callTelegram("deleteMessage", { chat_id: x.chat_id, message_id: x.message_id });
    if (res.ok && data.ok) return { deleted: true, error: null };
    if (isAlreadyDeleted(res.status, data.description)) return { deleted: true, error: null };
    return { deleted: false, error: `telegram ${res.status}` };
  } catch (_) {
    return { deleted: false, error: "network error" };
  }
}

/** Mark timed-out number boards as finished in the database and edit their message. */
async function expireNumberBoards() {
  const boards = await rpc("expire_numbers", {});
  for (const b of boards) {
    if (!b.message_id) continue;
    try {
      await postTelegram("editMessageText", {
        chat_id: b.chat_id,
        message_id: b.message_id,
        text: EXPIRED_NUMBER_TEXT,
        reply_markup: { inline_keyboard: [] },
      });
    } catch (_) {
      console.error("number expiration update failed");
    }
  }
}

export async function runCleanup() {
  try {
    await expireNumberBoards();
  } catch (_) {
    console.error("number expiry processing failed");
  }
  const items: QueuedMessage[] = await rpc("take", { p_limit: 30 });
  let deleted = 0, failed = 0;
  for (const x of items) {
    const r = await remove(x);
    await rpc("finish", {
      p_chat: x.chat_id,
      p_message: x.message_id,
      p_lease: x.lease_id,
      p_deleted: r.deleted,
      p_error: r.error,
    });
    if (r.deleted) deleted++;
    else failed++;
  }
  return { leased: items.length, deleted, failed };
}
