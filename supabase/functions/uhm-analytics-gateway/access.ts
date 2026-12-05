// Who counts as a statistics admin (private chat with an id from TELEGRAM_ADMIN_IDS).
import { ADMIN_IDS } from "../_shared/env.ts";

export const isAdmin = (id, chat) => String(id) === String(chat) && ADMIN_IDS.includes(String(id));
