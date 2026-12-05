// Database access of the booking bot (tables uhm_bookings, uhm_sessions, uhm_config, ...).
import { createRest } from "../_shared/supabase.ts";

export const db = createRest({
  fail: async (res) => {
    const text = await res.text();
    console.error("db error", res.status, text.slice(0, 300));
    return Error("خطا در پایگاه داده؛ دوباره تلاش کنید.");
  },
});
/** SELECT from uhm_<table> with a PostgREST query string. */
export const rows = (t: string, q = "") => db("uhm_" + t + "?" + q);
/** INSERT into uhm_<table>. */
export const ins = (t: string, b: unknown) => db("uhm_" + t, { method: "POST", body: b });
/** UPDATE uhm_<table> rows matching the query; returns the updated rows. */
export const patch = (t: string, q: string, b: unknown) => db("uhm_" + t + "?" + q, { method: "PATCH", body: b });
/** DELETE uhm_<table> rows matching the query; returns the deleted rows. */
export const del = (t: string, q: string) => db("uhm_" + t + "?" + q, { method: "DELETE" });
/** Call the SQL function uhm_<name>. */
export const rpc = (n: string, b: Record<string, unknown> = {}) => db("rpc/uhm_" + n, { method: "POST", body: b });
export async function getState(id) {
  return (await rows("sessions", `user_id=eq.${id}&limit=1`))[0] || { state: "idle", data: {} };
}
export const setState = (id, state, data = {}) =>
  db("uhm_sessions?on_conflict=user_id", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { user_id: id, state, data, updated_at: new Date().toISOString() },
  });
export async function getConfig() {
  return (await rows("config", "id=eq.true"))[0];
}
