// Per-admin input state ("search" while waiting for a user id / @username).
import { db } from "./clients.ts";

export async function getSession(id) {
  return (await db(`uhm_analytics_sessions?admin_id=eq.${id}&select=state&limit=1`))[0]?.state || "";
}
export async function setSession(id, state) {
  if (!state) return db(`uhm_analytics_sessions?admin_id=eq.${id}`, { method: "DELETE" });
  return db("uhm_analytics_sessions?on_conflict=admin_id", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { admin_id: id, state, updated_at: new Date().toISOString() },
  });
}
