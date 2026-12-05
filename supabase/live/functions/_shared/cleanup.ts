// Queue for deleting bot messages in groups later (processed by uhm-group-cleanup).
import type { RestRequest } from "./supabase.ts";

type Rest = (path: string, req?: RestRequest) => Promise<any>;

/**
 * Bound to a function's own PostgREST client so errors are logged the same way.
 *   enqueue(chat, message_id, telegram_date_seconds, "bot")  → uhm_cleanup_enqueue
 *   extend(chat, message_id, minutes)                         → uhm_cleanup_extend
 */
export function createCleanupQueue(db: Rest) {
  return {
    async enqueue(chat: number, msg: number, seconds: unknown, kind: string) {
      const sent = Number.isFinite(Number(seconds)) && Number(seconds) > 0
        ? new Date(Number(seconds) * 1000)
        : new Date();
      try {
        await db("rpc/uhm_cleanup_enqueue", {
          method: "POST",
          body: { p_chat: chat, p_message: msg, p_sent_at: sent.toISOString(), p_kind: kind },
        });
      } catch (_) {
        console.error("group cleanup enqueue failed");
      }
    },
    async extend(chat: number, msg: number, mins = 15) {
      try {
        await db("rpc/uhm_cleanup_extend", {
          method: "POST",
          body: { p_chat: chat, p_message: msg, p_minutes: mins },
        });
      } catch (_) { /* best effort */ }
    },
  };
}
