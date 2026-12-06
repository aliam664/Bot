// /clean: the group's admins choose how tidy the guessing games keep the chat (docs/TIDY_GAMES.md).
// The same setting is in the admin panel (Manage → tidy game chat). Stored by uhm_panel_set_clean.
import { ADMIN_IDS } from "../../_shared/env.ts";
import { button, keyboard } from "../../_shared/keyboard.ts";
import { playerName } from "../../_shared/text.ts";
import { answer, db, tg } from "../clients.ts";
import { isChatAdmin } from "../guide.ts";

export const CLEAN_GAMES = [
  { id: "number", icon: "🔢", name: "کد ۴ رقمی" },
  { id: "wordle", icon: "🟩", name: "وردل" },
] as const;
export const CLEAN_MODES = [
  { id: "best3", name: "۳ آخر + بهترین", about: "۳ حدس آخر و پیام بهترین سرنخ می‌مونه (همیشه ۴ پیام)" },
  { id: "last5", name: "۵ آخر", about: "فقط ۵ حدس آخر می‌مونه" },
  { id: "off", name: "خاموش", about: "حدس‌ها زود پاک نمی‌شن" },
] as const;
const modeName = (id: string) => CLEAN_MODES.find((x) => x.id === id)?.name || CLEAN_MODES[0].name;

/** A bot admin, an anonymous admin posting as the group, or an admin of this group. */
async function canManage(chat: number, from: any, senderChat?: any) {
  if (senderChat?.id === chat) return true;
  if (!from?.id) return false;
  if (ADMIN_IDS.includes(String(from.id))) return true;
  return await isChatAdmin(chat, from.id);
}

async function modes(chat: number): Promise<Record<string, string>> {
  try {
    const s = await db("rpc/uhm_panel_settings_get", { method: "POST", body: { p_chat: chat } });
    return s?.clean || {};
  } catch (_) {
    return {};
  }
}

export function cleanView(clean: Record<string, string>) {
  const text = "🧹 مرتب نگه داشتن گروه موقع بازی\n━━━━━━━━━━━━━━\n" +
    "موقع بازی حدس‌های قدیمی پاک می‌شن تا گروه شلوغ نشه؛ پیام‌های عادی دست نمی‌خورن.\n\n" +
    CLEAN_MODES.map((m) => `• ${m.name}: ${m.about}`).join("\n") + "\n\n" +
    CLEAN_GAMES.map((g) => `${g.icon} ${g.name}: ${modeName(clean[g.id] || "best3")}`).join("\n") +
    "\n\nفقط ادمین‌های گروه می‌تونن عوضش کنن.";
  const rows = CLEAN_GAMES.map((g) =>
    CLEAN_MODES.map((m) =>
      button(`${g.icon} ${(clean[g.id] || "best3") === m.id ? "✅ " : ""}${m.name}`, `fun:clean:${g.id}:${m.id}`)
    )
  );
  return { text, reply_markup: keyboard(rows) };
}

/** "/clean" typed in the group. */
export async function cleanCommand(m: any) {
  const chat = m.chat.id;
  if (!(await canManage(chat, m.from, m.sender_chat))) {
    await tg("sendMessage", {
      chat_id: chat,
      text: "فقط ادمین‌های گروه می‌تونن تنظیم پاک شدن پیام‌های بازی رو عوض کنن.",
      reply_to_message_id: m.message_id,
      allow_sending_without_reply: true,
    });
    return;
  }
  await tg("sendMessage", { chat_id: chat, ...cleanView(await modes(chat)) });
}

/** "fun:clean:<game>:<mode>" button on the /clean card. */
export async function cleanCallback(q: any, parts: string[]) {
  const chat = q.message.chat.id;
  const [game, mode] = [parts[2], parts[3]];
  if (!CLEAN_GAMES.some((g) => g.id === game) || !CLEAN_MODES.some((x) => x.id === mode)) {
    await answer(q);
    return;
  }
  if (!(await canManage(chat, q.from))) {
    await answer(q, "فقط ادمین‌های گروه می‌تونن این رو عوض کنن.", true);
    return;
  }
  const name = playerName(q.from);
  let r: any = null;
  try {
    r = await db("rpc/uhm_panel_set_clean", {
      method: "POST",
      body: { p_chat: chat, p_game: game, p_mode: mode, p_admin: q.from.id, p_admin_name: name },
    });
  } catch (_) { /* answered below */ }
  if (!r?.ok) {
    await answer(q, "نشد؛ یه کم بعد دوباره امتحان کن.", true);
    return;
  }
  const g = CLEAN_GAMES.find((x) => x.id === game)!;
  await answer(q, `${g.icon} ${g.name}: ${modeName(mode)}`);
  if (r.unchanged) return;
  try {
    await tg("editMessageText", {
      chat_id: chat,
      message_id: q.message.message_id,
      ...cleanView(r.settings?.clean || {}),
    });
  } catch (_) { /* best effort */ }
}
