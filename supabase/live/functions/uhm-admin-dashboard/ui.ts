// Shared UI pieces of the admin dashboard.
import { button } from "../_shared/keyboard.ts";

export const parsePage = (x) => /^\d{1,4}$/.test(String(x)) ? Math.min(9999, Number(x)) : 0;
export const menu = [[button("👥 آمار و پیام‌های گروه‌ها", "ad:groups:0")], [
  button("📊 آمار و پیام‌های ربات", "as:menu"),
]];
