// Who may use which part of the dashboard.
import { ADMIN_IDS } from "../_shared/env.ts";

export const isAdmin = (u, c) =>
  c?.type === "private" && u?.id && !u.is_bot && String(u.id) === String(c.id) && ADMIN_IDS.includes(String(u.id));
export const PERSONAL_ID = "7999822666";
export const isPersonal = (u, c) =>
  c?.type === "private" && u?.id && !u.is_bot && String(u.id) === PERSONAL_ID && String(c.id) === PERSONAL_ID;
