// Owner-only "delete my messages" panel ("ad:mine:*" callbacks), backed by uhm_idle_manual_*.
import { validGroupId } from "../_shared/chat.ts";
import { button } from "../_shared/keyboard.ts";
import { oneLine } from "../_shared/text.ts";
import { isPersonal, PERSONAL_ID } from "./access.ts";
import { idleRpc, send, tg } from "./clients.ts";
import { parsePage } from "./ui.ts";

export async function personalHome(chat) {
  return send(
    chat,
    "🧹 پنل شخصی پیام‌های من\n━━━━━━━━━━━━\n\nبرای حذف پیام‌ها، گروه را انتخاب و درخواست را تأیید کن. فقط پیام‌های خودت که ربات ثبت کرده و تلگرام اجازهٔ حذفشان را می‌دهد در صف قرار می‌گیرند.",
    [[button("🧹 پاک‌کردن پیام‌های من", "ad:mine:list:0")]],
  );
}
export async function personalGroups(chat, p) {
  const all = await idleRpc("manual_groups", { p_user: Number(PERSONAL_ID) }),
    list = all.slice(p * 8, p * 8 + 8),
    rows = list.map((
      g,
    ) => [button(`🗑 ${oneLine(g.title, 32) || "گروه"} · ${g.pending}`, `ad:mine:pick:${g.chat_id}:${p}`)]),
    nav: any[] = [];
  if (p > 0) nav.push(button("◀️ قبلی", `ad:mine:list:${p - 1}`));
  if (all.length > (p + 1) * 8) nav.push(button("بعدی ▶️", `ad:mine:list:${p + 1}`));
  if (nav.length) rows.push(nav);
  return send(
    chat,
    `🧹 پاک‌کردن پیام‌های من | صفحه ${p + 1}\n━━━━━━━━━━━━\n\n${
      list.length
        ? "گروه را انتخاب کن. عدد کنار هر گروه، تعداد پیام‌های ثبت‌شده در انتظار حذف است."
        : "پیام قابل‌صف‌بندی در گروه‌های ثبت‌شده پیدا نشد."
    }\n\n⏱ فقط پیام‌های ثبت‌شده در بازهٔ حدود ۴۷ ساعت اخیر بررسی می‌شوند.`,
    rows,
  );
}
export async function handlePersonalCallback(q) {
  const chat = q.message?.chat;
  if (!isPersonal(q.from, chat)) {
    try {
      await tg("answerCallbackQuery", {
        callback_query_id: q.id,
        text: "این بخش فقط برای صاحب حساب است.",
        show_alert: true,
      });
    } catch (_) { /* best effort */ }
    return;
  }
  const parts = String(q.data || "").split(":"), act = parts[2], cid = chat.id;
  if (act === "list") {
    await tg("answerCallbackQuery", { callback_query_id: q.id });
    return personalGroups(cid, parsePage(parts[3]));
  }
  if (act === "pick") {
    const groupId = validGroupId(parts[3]), p = parsePage(parts[4]);
    if (!groupId) {
      await tg("answerCallbackQuery", { callback_query_id: q.id, text: "گروه نامعتبر است.", show_alert: true });
      return;
    }
    const r = await idleRpc("manual_preview", { p_user: Number(PERSONAL_ID), p_chat: groupId });
    if (r.error) {
      await tg("answerCallbackQuery", {
        callback_query_id: q.id,
        text: r.error === "empty" ? "پیام قابل‌حذفی برای این گروه پیدا نشد." : "این گروه در دسترس نیست.",
        show_alert: true,
      });
      return;
    }
    await tg("answerCallbackQuery", { callback_query_id: q.id });
    return send(
      cid,
      `⚠️ تأیید حذف پیام‌های من\n━━━━━━━━━━━━\n\n👥 گروه: ${
        oneLine(r.title, 100)
      }\n🗑 حداکثر ${r.count} پیام ثبت‌شده از خودت در صف حذف فوری قرار می‌گیرد.\n\nحذف تلگرام برگشت‌پذیر نیست. پیام‌های تازه‌تر از زمان این انتخاب شامل نمی‌شوند. موفقیت به مجوز ربات و محدودیت تلگرام بستگی دارد. نسخهٔ ثبت‌شده در داشبورد طبق تنظیم قبلی تا ۹۰ روز می‌ماند.\n\nاین تأیید تا ۵ دقیقه معتبر است.`,
      [[button("✅ تأیید حذف", `ad:mine:confirm:${r.id}`)], [button("↩️ انصراف", `ad:mine:list:${p}`)]],
    );
  }
  if (act === "confirm") {
    const id = String(parts[3] || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      await tg("answerCallbackQuery", { callback_query_id: q.id, text: "درخواست نامعتبر است.", show_alert: true });
      return;
    }
    const r = await idleRpc("manual_confirm", { p_user: Number(PERSONAL_ID), p_request: id });
    if (r.error) {
      await tg("answerCallbackQuery", {
        callback_query_id: q.id,
        text: r.error === "expired" ? "فرصت تأیید تمام شد؛ گروه را دوباره انتخاب کن." : "امکان ثبت درخواست نیست.",
        show_alert: true,
      });
      return;
    }
    await tg("answerCallbackQuery", {
      callback_query_id: q.id,
      text: r.already ? "این درخواست قبلاً ثبت شده." : "درخواست ثبت شد.",
    });
    return send(
      cid,
      `🧹 درخواست حذف ثبت شد\n\n${r.count} پیام از انتخابت در صف حذف قرار گرفت. حذف به‌تدریج و فقط با مجوز ربات انجام می‌شود؛ این عدد به معنی حذف موفق همهٔ پیام‌ها نیست.`,
      [[button("↩️ گروه‌ها", "ad:mine:list:0")]],
    );
  }
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: "درخواست نامعتبر است.", show_alert: true });
}
