// Inline keyboards used across the booking bot.
import { button, keyboard } from "../_shared/keyboard.ts";

export const mainMenu = keyboard([[button("📅 درخواست نوبت", "book"), button("📋 نوبت‌های من", "mine")], [
  button("🔄 بررسی عضویت", "join"),
]]);
export const adminMenu = keyboard([
  [button("📥 درخواست‌های منتظر", "a:pending"), button("📆 نوبت‌های آینده", "a:bookings")],
  [button("🕒 برنامه هفتگی", "a:weekly"), button("📌 زمان‌های استثنا", "a:exceptions")],
  [button("📣 کانال‌ها", "a:channels"), button("❓ سؤال‌ها", "a:questions")],
  [button("⚙️ تنظیمات", "a:settings"), button("🔄 لغو عملیات", "a:reset")],
]);
