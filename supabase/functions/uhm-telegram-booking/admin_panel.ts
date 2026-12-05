// Admin panel screens ("a:*") and the text inputs they ask for.
import { button, keyboard } from "../_shared/keyboard.ts";
import { enDigits } from "../_shared/text.ts";
import { tehranDateTime } from "../_shared/time.ts";
import { bookingInfo } from "./booking_flow.ts";
import { del, getConfig, ins, patch, rows, setState } from "./db.ts";
import { adminMenu } from "./keyboards.ts";
import { send } from "./messaging.ts";
import { localToUtc } from "./tehran_time.ts";
import { clean } from "./util.ts";

export async function showPanel(chat, s) {
  if (s === "pending" || s === "bookings") {
    const q = s === "pending"
        ? `status=eq.pending&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&order=starts_at.asc&limit=30`
        : `status=in.(pending,confirmed)&starts_at=gt.${
          encodeURIComponent(new Date().toISOString())
        }&order=starts_at.asc&limit=30`,
      list = await rows("bookings", q);
    if (!list.length) return send(chat, "موردی پیدا نشد.", adminMenu);
    for (const b of list) {
      await send(
        chat,
        bookingInfo(b),
        b.status === "pending"
          ? keyboard([[button("✅ تأیید", `approve:${b.id}`), button("❌ رد", `reject:${b.id}`)]])
          : keyboard([[button("❌ لغو توسط مدیر", `acancel:${b.id}`)]]),
      );
    }
    return send(chat, "پایان فهرست (حداکثر ۳۰ مورد).", adminMenu);
  }
  if (s === "channels") {
    const list = await rows("channels", "order=id");
    return send(
      chat,
      "کانال‌های اجباری:\n" + (list.map((x) => `#${x.id} ${x.username}`).join("\n") || "هنوز کانالی ثبت نشده.") +
        "\nربات را در کانال‌ها ادمین کنید.",
      keyboard([[button("➕ افزودن", "a:add_channel"), button("🗑 حذف", "a:del_channel")], [
        button("↩️ مدیریت", "a:menu"),
      ]]),
    );
  }
  if (s === "questions") {
    const list = await rows("questions", "order=position,id");
    return send(
      chat,
      "سؤال‌ها:\n" +
        (list.map((x) => `#${x.id} ${x.title} | ${x.required ? "اجباری" : "اختیاری"}`).join("\n") ||
          "هنوز سؤالی ثبت نشده."),
      keyboard([[button("➕ افزودن", "a:add_question"), button("🗑 حذف", "a:del_question")], [
        button("↩️ مدیریت", "a:menu"),
      ]]),
    );
  }
  if (s === "weekly") {
    const list = await rows("weekly", "order=weekday,start_time");
    return send(
      chat,
      "برنامه هفتگی (۱ دوشنبه تا ۷ یکشنبه):\n" +
        (list.map((x) => `#${x.id} روز ${x.weekday} | ${x.start_time.slice(0, 5)} تا ${x.end_time.slice(0, 5)}`).join(
          "\n",
        ) || "هنوز برنامه‌ای تنظیم نشده."),
      keyboard([[button("➕ افزودن بازه", "a:add_weekly"), button("🗑 حذف بازه", "a:del_weekly")], [
        button("↩️ مدیریت", "a:menu"),
      ]]),
    );
  }
  if (s === "exceptions") {
    const list = await rows(
      "exceptions",
      `ends_at=gt.${encodeURIComponent(new Date().toISOString())}&order=starts_at&limit=30`,
    );
    return send(
      chat,
      "زمان‌های استثنا:\n" +
        (list.map((x) =>
          `#${x.id} ${x.kind === "open" ? "آزاد" : "مسدود"} | ${tehranDateTime(x.starts_at)} تا ${
            tehranDateTime(x.ends_at)
          }`
        )
          .join("\n") || "موردی وجود ندارد."),
      keyboard([[button("➕ زمان آزاد", "a:add_open"), button("⛔ مسدود کردن", "a:add_block")], [
        button("🗑 حذف استثنا", "a:del_exception"),
        button("↩️ مدیریت", "a:menu"),
      ]]),
    );
  }
  if (s === "settings") {
    const c = await getConfig();
    return send(
      chat,
      `تنظیمات (ساعت ایران):\nمدت جلسه: ${c.duration_minutes} دقیقه\nافق رزرو: ${c.horizon_days} روز\nحداقل فاصله تا رزرو: ${c.lead_minutes} دقیقه\nمهلت انتظار: ${c.pending_hours} ساعت\nپایان مهلت قبل از جلسه: ${c.cutoff_minutes} دقیقه\nیادآوری قبل از جلسه: ${c.reminder_minutes} دقیقه\n\nپیام خوش‌آمد: ${c.welcome}`,
      keyboard([
        [button("⏱ مدت جلسه", "a:set_duration_minutes"), button("📆 افق رزرو", "a:set_horizon_days")],
        [button("⏳ حداقل فاصله", "a:set_lead_minutes"), button("⌛ مهلت انتظار", "a:set_pending_hours")],
        [button("🔔 زمان یادآوری", "a:set_reminder_minutes"), button("🛑 پایان مهلت", "a:set_cutoff_minutes")],
        [button("✍️ پیام خوش‌آمد", "a:set_welcome"), button("↩️ مدیریت", "a:menu")],
      ]),
    );
  }
  return send(chat, "پنل مدیریت UHM\nبخش موردنظر را انتخاب کنید:", adminMenu);
}
export const prompts = {
  add_channel: "آیدی عمومی کانال را بفرستید؛ مثال: @example_channel",
  del_channel: "شماره # کانال را بفرستید.",
  add_question: "سؤال و وضعیت را با | جدا کنید. مثال:\nمشکل بازی چیست؟ | اجباری\nیا: توضیح بیشتر | اختیاری",
  del_question: "شماره # سؤال را بفرستید.",
  add_weekly: "روز هفته (دوشنبه=1 تا یکشنبه=7)، شروع و پایان را بفرستید؛ مثال:\n6 | 18:00 | 22:00",
  del_weekly: "شماره # بازه را بفرستید.",
  add_open: "شروع و پایان را با تاریخ میلادی و ساعت ایران بفرستید:\n2027-01-15 18:00 | 2027-01-15 21:00",
  add_block: "شروع و پایان بازه مسدود را بفرستید:\n2027-01-15 18:00 | 2027-01-15 21:00",
  del_exception: "شماره # استثنا را بفرستید.",
  set_duration_minutes: "مدت جلسه به دقیقه (۵ تا ۴۸۰). نوبت‌های قبلی تغییر نمی‌کنند.",
  set_horizon_days: "تعداد روز قابل رزرو (۱ تا ۹۰).",
  set_lead_minutes: "حداقل فاصله تا شروع به دقیقه (۰ تا ۱۰۰۸۰).",
  set_pending_hours: "حداکثر زمان انتظار به ساعت (۱ تا ۱۶۸). نوبت‌های قبلی تغییر نمی‌کنند.",
  set_cutoff_minutes: "مهلت پایان انتظار پیش از جلسه به دقیقه (۰ تا ۱۰۰۸۰).",
  set_reminder_minutes: "زمان یادآوری پیش از جلسه به دقیقه (۱ تا ۱۰۰۸۰).",
  set_welcome: "متن خوش‌آمدگویی جدید (حداکثر ۵۰۰ حرف).",
};
export async function adminInput(user, chat, op, text) {
  const raw = clean(text, 1000), num = enDigits(raw), parts = raw.split("|").map((x) => x.trim());
  if (op === "add_channel") {
    const username = raw.startsWith("@") ? raw : "@" + raw;
    if (!/^@[A-Za-z0-9_]{5,32}$/.test(username)) throw Error("آیدی کانال معتبر نیست.");
    await ins("channels", { username });
  } else if (op === "add_question") {
    if (parts.length !== 2 || !parts[0] || !["اجباری", "اختیاری"].includes(parts[1])) {
      throw Error("فرمت را مطابق نمونه وارد کنید.");
    }
    const qs = await rows("questions", "select=position&order=position.desc&limit=1");
    await ins("questions", {
      title: parts[0].slice(0, 500),
      required: parts[1] === "اجباری",
      position: (qs[0]?.position || 0) + 1,
    });
  } else if (op.startsWith("del_")) {
    const id = enDigits(raw).replace(/^#/, "");
    if (!/^\d+$/.test(id)) throw Error("شماره معتبر وارد کنید.");
    const map = {
      del_channel: "channels",
      del_question: "questions",
      del_weekly: "weekly",
      del_exception: "exceptions",
    };
    if (!map[op]) throw Error("عملیات نامعتبر است.");
    const r = await del(map[op], `id=eq.${id}`);
    if (!r.length) throw Error("موردی پیدا نشد.");
  } else if (op === "add_weekly") {
    const p = num.split("|").map((x) => x.trim());
    if (
      p.length !== 3 || !/^[1-7]$/.test(p[0]) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(p[1]) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(p[2]) || p[1] >= p[2]
    ) throw Error("فرمت یا بازه معتبر نیست.");
    await ins("weekly", { weekday: +p[0], start_time: p[1], end_time: p[2] });
  } else if (op === "add_open" || op === "add_block") {
    const p = num.split("|").map((x) => x.trim());
    if (p.length !== 2) throw Error("دو زمان را با | جدا کنید.");
    const start = localToUtc(p[0]), end = localToUtc(p[1]);
    if (start >= end) throw Error("پایان باید بعد از شروع باشد.");
    await ins("exceptions", { kind: op === "add_open" ? "open" : "block", starts_at: start, ends_at: end });
  } else if (op.startsWith("set_")) {
    const key = op.slice(4),
      bounds = {
        duration_minutes: [5, 480],
        horizon_days: [1, 90],
        lead_minutes: [0, 10080],
        pending_hours: [1, 168],
        cutoff_minutes: [0, 10080],
        reminder_minutes: [1, 10080],
      };
    let v: string | number = raw;
    if (key !== "welcome") {
      if (!bounds[key] || !/^\d+$/.test(num)) throw Error("عدد معتبر وارد کنید.");
      v = +num;
      if (v < bounds[key][0] || v > bounds[key][1]) throw Error("عدد خارج از محدوده است.");
    } else if (!raw || raw.length > 500) throw Error("متن نامعتبر است.");
    await patch("config", "id=eq.true", { [key]: v });
  } else throw Error("عملیات نامعتبر است.");
  await setState(user, "idle");
  return send(chat, "✅ تنظیمات ذخیره شد.", adminMenu);
}
