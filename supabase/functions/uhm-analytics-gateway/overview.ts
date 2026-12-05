// Statistics overview and the user list.
import { ADMIN_IDS } from "../_shared/env.ts";
import { button, keyboard } from "../_shared/keyboard.ts";
import { tehranDateTimeOrDash } from "../_shared/time.ts";
import { db, rpc, send } from "./clients.ts";
import { shortText } from "./format.ts";

export const statsMenu = keyboard([[button("فهرست کاربران", "as:users:0"), button("جست‌وجوی کاربر", "as:search")], [
  button("به‌روزرسانی آمار", "as:menu"),
]]);
export async function showOverview(chat) {
  const s = await rpc("overview", { p_admin_ids: ADMIN_IDS.map(Number) });
  return send(
    chat,
    `UHM | آمار ربات\n\nشروع ثبت: ${
      tehranDateTimeOrDash(s.activated_at)
    } (ایران)\n\nکاربران ثبت‌شده: ${s.users}\nکاربران جدید در ۲۴ ساعت: ${s.new_24h}\nکاربران فعال در ۲۴ ساعت: ${s.active_24h}\nکاربران فعال در ۷ روز: ${s.active_7d}\n\nدفعات Start: ${s.starts}\nکاربران یکتای Start: ${s.unique_start_users}\nکل پیام‌های دریافتی: ${s.messages}\nپیام‌های نگهداری‌شده: ${s.retained_messages}\n\nکل درخواست‌های نوبت: ${s.bookings_total}\nدر انتظار بررسی: ${s.bookings_pending}\nتأییدشده: ${s.bookings_confirmed}\n\nآمار پیام و کاربر از زمان فعال‌سازی ثبت می‌شود؛ ادمین‌ها در شمار کاربران نیستند.`,
    statsMenu,
  );
}
export async function showUsers(chat, p) {
  const list = await db(
      `uhm_analytics_users?select=user_id,username,display_name,last_seen&order=last_seen.desc,user_id.asc&limit=9&offset=${
        p * 8
      }`,
    ),
    more = list.length > 8,
    shown = list.slice(0, 8);
  const buttons = shown.map(
    (u) => [
      button(
        `${shortText(u.display_name) || "کاربر"}${u.username ? " · @" + shortText(u.username) : ""}`,
        `as:user:${u.user_id}:0`,
      ),
    ],
  );
  const nav: any[] = [];
  if (p > 0) nav.push(button("صفحه قبل", `as:users:${p - 1}`));
  if (more) nav.push(button("صفحه بعد", `as:users:${p + 1}`));
  if (nav.length) buttons.push(nav);
  buttons.push([button("جست‌وجو", "as:search"), button("آمار", "as:menu")]);
  return send(
    chat,
    `کاربران ثبت‌شده | صفحه ${p + 1}\n\n${
      shown.length ? "برای دیدن پیام‌ها، یک کاربر را انتخاب کن." : "در این صفحه کاربری پیدا نشد."
    }`,
    keyboard(buttons),
  );
}
