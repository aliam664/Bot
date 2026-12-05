// One user: profile + messages, search, JSON export, media preview.
import { button, keyboard } from "../_shared/keyboard.ts";
import { TELEGRAM_API } from "../_shared/telegram.ts";
import { tehranDateTimeOrDash } from "../_shared/time.ts";
import { setSession } from "./admin_session.ts";
import { db, send, tg } from "./clients.ts";
import { media, messageDescription, parseUserId, shortText } from "./format.ts";
import { statsMenu } from "./overview.ts";

export async function userView(chat, id, p) {
  if (!parseUserId(id)) return send(chat, "شناسه معتبر نیست.", statsMenu);
  const list = await db(`uhm_analytics_users?user_id=eq.${id}&limit=1`);
  if (!list.length) return send(chat, "کاربری با این شناسه پیدا نشد.", statsMenu);
  const u = list[0];
  const messages = await db(
      `uhm_analytics_messages?user_id=eq.${id}&select=update_id,received_at,content&order=update_id.desc&limit=6&offset=${
        p * 5
      }`,
    ),
    shown = messages.slice(0, 5);
  const description = shown.map((m, i) => `${p * 5 + i + 1}. ${messageDescription(m)}`).join("\n\n");
  const buttons = shown.filter((m) => media(m.content || {})).map(
    (m) => [button(`دیدن فایل پیام ${p * 5 + shown.indexOf(m) + 1}`, `as:media:${m.update_id}`)],
  );
  const nav: any[] = [];
  if (p > 0) nav.push(button("پیام‌های جدیدتر", `as:user:${id}:${p - 1}`));
  if (messages.length > 5) nav.push(button("پیام‌های قدیمی‌تر", `as:user:${id}:${p + 1}`));
  if (nav.length) buttons.push(nav);
  buttons.push([button("خروجی پیام‌ها", "as:export:" + id + ":0"), button("حذف تاریخچه", "as:delete:" + id)]);
  buttons.push([button("بازگشت به کاربران", "as:users:0"), button("آمار", "as:menu")]);
  return send(
    chat,
    `پرونده کاربر\n\n${shortText(u.display_name) || "کاربر"}${
      u.username ? " | @" + shortText(u.username) : ""
    }\nشناسه: ${u.user_id}\nاولین پیام ثبت‌شده: ${tehranDateTimeOrDash(u.first_seen)}\nآخرین فعالیت: ${
      tehranDateTimeOrDash(u.last_seen)
    }\nتعداد پیام‌ها: ${u.message_count}\nتعداد Start: ${u.start_count}\n\nپیام‌ها | صفحه ${p + 1}\n${
      description || "پیامی در تاریخچه باقی نمانده است."
    }\n\nمتن‌های بلند در این نما کوتاه می‌شوند؛ در خروجی کامل‌اند.`,
    keyboard(buttons),
  );
}
export async function search(chat, query) {
  const q = String(query).trim().replace(/^@/, "");
  let path;
  if (parseUserId(q)) path = `uhm_analytics_users?user_id=eq.${q}&select=user_id&limit=1`;
  else if (/^[A-Za-z0-9_]{1,32}$/.test(q)) {
    path = `uhm_analytics_users?username=ilike.${encodeURIComponent(q)}&select=user_id&limit=1`;
  } else {return send(
      chat,
      "شناسه عددی یا نام کاربری معتبر بفرست؛ مثل @username.",
      keyboard([[button("انصراف", "as:menu")]]),
    );}
  const list = await db(path);
  await setSession(chat, "");
  if (!list.length) {
    return send(chat, "کاربری با این شناسه پیدا نشد. فقط کاربران ثبت‌شده پس از فعال‌سازی قابل جست‌وجو هستند.", statsMenu);
  }
  return userView(chat, list[0].user_id, 0);
}
export async function exportUser(chat, id, p) {
  if (!parseUserId(id)) return;
  const items = await db(
      `uhm_analytics_messages?user_id=eq.${id}&select=update_id,received_at,content&order=update_id.desc&limit=201&offset=${
        p * 200
      }`,
    ),
    chunk = items.slice(0, 200);
  if (!chunk.length) {
    return send(
      chat,
      "در این بخش پیامی برای خروجی وجود ندارد.",
      keyboard([[button("بازگشت به پرونده", `as:user:${id}:0`)]]),
    );
  }
  const body = {
    note: "Private user messages. Media is represented by Telegram file identifiers, not downloaded files.",
    user_id: id,
    part: p + 1,
    exported_at: new Date().toISOString(),
    messages: chunk,
  };
  const form = new FormData();
  form.append("chat_id", String(chat));
  form.append("caption", `خروجی محرمانه پیام‌ها • کاربر ${id} • بخش ${p + 1}`);
  form.append(
    "document",
    new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }),
    `uhm-user-${id}-part-${p + 1}.json`,
  );
  const r = await fetch(TELEGRAM_API + "sendDocument", { method: "POST", body: form });
  const j = await r.json();
  if (!r.ok || !j.ok) throw Error("export failed");
  const nav: any[] = [];
  if (p > 0) nav.push(button("بخش قبلی", `as:export:${id}:${p - 1}`));
  if (items.length > 200) nav.push(button("دریافت بخش بعدی", `as:export:${id}:${p + 1}`));
  nav.push(button("بازگشت", `as:user:${id}:0`));
  return send(
    chat,
    `خروجی بخش ${p + 1}: ${chunk.length} پیام. فایل‌ها در خروجی با شناسه تلگرام ثبت شده‌اند، نه محتوای دانلودشده.`,
    keyboard([nav]),
  );
}
export async function mediaView(chat, id) {
  if (!parseUserId(id)) return;
  const list = await db(`uhm_analytics_messages?update_id=eq.${id}&select=content&limit=1`);
  const item = list[0] && media(list[0].content || {});
  if (!item) return send(chat, "فایل این پیام در دسترس نیست.", statsMenu);
  try {
    return await tg(item[0], { chat_id: chat, [item[1]]: item[2] });
  } catch (_) {
    return send(chat, "تلگرام این فایل را در دسترس قرار نداد.", statsMenu);
  }
}
