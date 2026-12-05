// Admin check: private chat with an id listed in TELEGRAM_ADMIN_IDS.
import { ADMIN_IDS } from "../_shared/env.ts";

export const isAdmin = (u, c) => String(u) === String(c) && ADMIN_IDS.includes(String(u));
