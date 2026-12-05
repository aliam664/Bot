// Mandatory channel membership check before booking.
import { button, keyboard } from "../_shared/keyboard.ts";
import { rows } from "./db.ts";
import { send, tg } from "./messaging.ts";

export async function checkMembership(user, chat) {
  const channels = await rows("channels", "enabled=eq.true&order=id"), missing: any[] = [];
  for (const c of channels) {
    try {
      const m = await tg("getChatMember", { chat_id: c.username, user_id: user });
      if (
        !["creator", "administrator", "member"].includes(m.status) && !(m.status === "restricted" && m.is_member)
      ) missing.push(c);
    } catch (_) {
      missing.push(c);
    }
  }
  if (!missing.length) return true;
  await send(
    chat,
    "ابتدا در همه کانال‌های زیر عضو شوید و سپس «بررسی عضویت» را بزنید. اگر بررسی ناموفق است به پشتیبان اطلاع دهید.",
    keyboard([...missing.map((c) => [{ text: c.title || c.username, url: `https://t.me/${c.username.slice(1)}` }]), [
      button("🔄 بررسی عضویت", "join"),
    ]]),
  );
  return false;
}
