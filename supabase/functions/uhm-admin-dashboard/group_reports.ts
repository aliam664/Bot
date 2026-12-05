// Admin reports: groups → group → messages / users ("ad:*" callbacks).
import { validGroupId, validUserId } from "../_shared/chat.ts";
import { button } from "../_shared/keyboard.ts";
import { oneLine } from "../_shared/text.ts";
import { tehranDateTimeOrDash } from "../_shared/time.ts";
import { isAdmin, PERSONAL_ID } from "./access.ts";
import { rpc, send, tg } from "./clients.ts";
import { menu, parsePage } from "./ui.ts";

export async function showHome(chat) {
  return send(
    chat,
    "🛡 UHM | پنل گزارش مدیران\n━━━━━━━━━━━━\n\n👥 آمار و پیام‌های گروه و اطلاعات کاربران\n📊 آمار کاربران و پیام‌های خصوصی ربات\n\n🔒 دسترسی فقط برای ادمین‌های تعریف‌شدهٔ ربات است. اطلاعات گروه از زمان فعال‌سازی ثبت می‌شود و پس از ۹۰ روز حذف می‌شود. متن و کپشن دریافت‌شده، حتی پس از حذف از تلگرام، در این دوره باقی می‌مانند.",
    String(chat) === PERSONAL_ID ? [...menu, [button("🧹 پاک‌کردن پیام‌های من", "ad:mine:list:0")]] : menu,
  );
}
export async function showGroups(chat, p) {
  const all = await rpc("groups"), items = all.slice(p * 8, p * 8 + 8);
  const rows = items.map((
    g,
  ) => [button(`${oneLine(g.title, 35) || "گروه"} · ${g.messages} پیام`, `ad:g:${g.chat_id}`)]);
  const nav: any[] = [];
  if (p > 0) nav.push(button("◀️ قبلی", `ad:groups:${p - 1}`));
  if (all.length > (p + 1) * 8) nav.push(button("بعدی ▶️", `ad:groups:${p + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button("🏠 پنل", "ad:home")]);
  return send(
    chat,
    `👥 گروه‌ها | صفحه ${p + 1}\n\n${
      items.length ? "گروه موردنظر را انتخاب کن." : "هنوز پیامی از گروه ثبت نشده است."
    }\n\nفقط گروه‌هایی نمایش داده می‌شوند که ربات پیامشان را دریافت کرده است.`,
    rows,
  );
}
export async function groupView(chat, id) {
  const g = await rpc("group", { p_chat: id });
  const top = g.top_users || [], leaders = g.leaderboard || [];
  const lines = leaders.slice(0, 3).map((x, i) => `${["🥇", "🥈", "🥉"][i]} ${oneLine(x.name, 60)} · ${x.total}`).join(
    "\n",
  );
  const rows = [[button("💬 پیام‌های گروه", `ad:m:${id}:0`)]];
  for (const x of top) {
    rows.push([button(`👤 ${oneLine(x.name, 35)} · ${x.messages} پیام`, `ad:u:${id}:${x.user_id}:0`)]);
  }
  rows.push([button("👥 گروه‌ها", "ad:groups:0"), button("🏠 پنل", "ad:home")]);
  return send(
    chat,
    `📍 ${
      oneLine(g.title, 100)
    }\n━━━━━━━━━━━━\n\n💬 پیام‌ها: ${g.total}\n🕒 پیام ۲۴ ساعت: ${g.messages_24h} | ۷ روز: ${g.messages_7d}\n👤 فعال ۲۴ ساعت: ${g.active_24h} | ۷ روز: ${g.active_7d}\n👥 کاربران ثبت‌شده: ${g.participants}\n\n🏆 برترین امتیازها\n${
      lines || "هنوز امتیازی ثبت نشده."
    }\n\nپراستفاده‌ترین کاربران را از دکمه‌ها ببین. آمار پیام فقط مربوط به داده‌های نگهداری‌شده است.`,
    rows,
  );
}
export async function showMessages(chat, id, user, p) {
  const list = await rpc("messages", { p_chat: id, p_user: user, p_offset: p * 5, p_limit: 6 }),
    shown = list.slice(0, 5),
    rows: any[] = [];
  const desc = shown.map((m, i) =>
    `${i + 1}. ${oneLine(m.user_name, 50)} · ${tehranDateTimeOrDash(m.sent_at)}\n${
      oneLine(m.message_text, 180) || "[" + oneLine(m.message_type, 20) + "]"
    }`
  ).join("\n\n");
  for (let i = 0; i < shown.length; i++) {
    const m = shown[i];
    rows.push([
      button(`🔎 پیام ${i + 1}`, `ad:msg:${id}:${m.update_id}`),
      ...(m.user_id ? [button("👤 کاربر", `ad:u:${id}:${m.user_id}:0`)] : []),
    ]);
  }
  const nav: any[] = [];
  if (p > 0) nav.push(button("◀️ جدیدتر", `ad:${user ? "um" : "m"}:${id}:${user ? user + ":" : ""}${p - 1}`));
  if (list.length > 5) {
    nav.push(button("قدیمی‌تر ▶️", `ad:${user ? "um" : "m"}:${id}:${user ? user + ":" : ""}${p + 1}`));
  }
  if (nav.length) rows.push(nav);
  rows.push([button("↩️ گروه", `ad:g:${id}`), button("🏠 پنل", "ad:home")]);
  return send(
    chat,
    `💬 پیام‌های ${user ? "کاربر" : "گروه"} | صفحه ${p + 1}\n━━━━━━━━━━━━\n\n${desc || "پیامی در این بخش پیدا نشد."}`,
    rows,
  );
}
export async function userView(chat, id, user) {
  const u = await rpc("user", { p_chat: id, p_user: user });
  const rows = [[button("💬 پیام‌های این کاربر در گروه", `ad:um:${id}:${user}:0`)]];
  if (u.bot_user) rows.push([button("🤖 پروندهٔ کاربر در ربات", `as:user:${user}:0`)]);
  rows.push([button("↩️ گروه", `ad:g:${id}`), button("🏠 پنل", "ad:home")]);
  return send(
    chat,
    `👤 پروندهٔ کاربر\n━━━━━━━━━━━━\n${oneLine(u.name, 80)}${
      u.username ? " | @" + oneLine(u.username, 64) : ""
    }\nشناسه: ${user}\n\n💬 پیام‌های گروه: ${u.messages}\n۲۴ ساعت: ${u.messages_24h} | ۷ روز: ${u.messages_7d}\nاولین پیام موجود: ${
      tehranDateTimeOrDash(u.first_seen)
    }\nآخرین پیام موجود: ${tehranDateTimeOrDash(u.last_seen)}\n\n🤖 پیام‌های ثبت‌شده در ربات: ${
      u.bot_user ? u.bot_messages : "کاربر در آمار ربات ثبت نشده"
    }${u.bot_user ? "\nآخرین فعالیت در ربات: " + tehranDateTimeOrDash(u.bot_last_seen) : ""}`,
    rows,
  );
}
export async function messageView(chat, id, update) {
  const m = await rpc("message", { p_chat: id, p_update: update });
  if (!m) return send(chat, "این پیام دیگر موجود نیست.", [[button("↩️ گروه", `ad:g:${id}`)]]);
  const rows: any[] = [];
  if (m.user_id) rows.push([button("👤 پروندهٔ کاربر", `ad:u:${id}:${m.user_id}:0`)]);
  rows.push([button("💬 پیام‌ها", `ad:m:${id}:0`), button("↩️ گروه", `ad:g:${id}`)]);
  return send(
    chat,
    `💬 جزئیات پیام\n━━━━━━━━━━━━\n👤 ${oneLine(m.user_name, 80)}${
      m.username ? " | @" + oneLine(m.username, 64) : ""
    }\n🕒 ${tehranDateTimeOrDash(m.sent_at)}\nنوع: ${oneLine(m.message_type, 30)}\n\n${
      String(m.message_text || "متن یا کپشنی ندارد.").slice(0, 3000)
    }`,
    rows,
  );
}
export async function handleReportCallback(q) {
  const chat = q.message?.chat;
  if (!isAdmin(q.from, chat)) {
    try {
      await tg("answerCallbackQuery", { callback_query_id: q.id, text: "دسترسی مجاز نیست.", show_alert: true });
    } catch (_) { /* best effort */ }
    return;
  }
  await tg("answerCallbackQuery", { callback_query_id: q.id });
  const parts = String(q.data || "").split(":"), act = parts[1], cid = chat.id;
  if (act === "home") return showHome(cid);
  if (act === "groups") return showGroups(cid, parsePage(parts[2]));
  const g = validGroupId(parts[2]);
  if (!g) return send(cid, "شناسهٔ گروه نامعتبر است.", menu);
  if (act === "g") return groupView(cid, g);
  if (act === "m") return showMessages(cid, g, null, parsePage(parts[3]));
  if (act === "u") {
    const user = validUserId(parts[3]);
    if (user) return userView(cid, g, user);
  }
  if (act === "um") {
    const user = validUserId(parts[3]);
    if (user) return showMessages(cid, g, user, parsePage(parts[4]));
  }
  if (act === "msg") {
    const id = validUserId(parts[3]);
    if (id) return messageView(cid, g, id);
  }
  return send(cid, "درخواست نامعتبر است.", menu);
}
