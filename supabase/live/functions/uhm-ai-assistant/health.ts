// «🩺 وضعیت» — the bot's health at a glance, the rights check and the weekly admin report.
//
//   rights   every 15 minutes (cron) the bot's own rights in the knowledge-base group and every
//            group active this week are read (getChatMember): it must be an admin that can
//            delete messages and restrict members (games clean up, behaviour rules mute). When
//            that changes — taken away, the bot restricted (like on Dec 16) or given back — the
//            bot admins are told at once, with what is missing.
//   cleanup  queued deletions older than 47 hours are dropped (Telegram refuses them).
//   weekly   Friday from 21:30 (Tehran), once: messages and people, the assistant's answers and
//            👍 / 👎 (satisfaction), clarifying questions, new / flagged cards, the most used cards,
//            the top unanswered questions, photos, member profiles and the chat speed.
import { notifyAdmins, rpc, tgQuiet } from "./clients.ts";
import { BOT_ID } from "./config.ts";
import { clip, esc, faNum, tehranTime } from "./text.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });

export interface Rights {
  status: string;
  delete: boolean;
  restrict: boolean;
  pin: boolean;
}

/** What getChatMember says about the bot → its rights. */
export function rightsOf(member: any): Rights {
  const status = String(member?.status || "unknown");
  const creator = status === "creator";
  return {
    status,
    delete: creator || (status === "administrator" && member?.can_delete_messages === true),
    restrict: creator || (status === "administrator" && member?.can_restrict_members === true),
    pin: creator || (status === "administrator" && member?.can_pin_messages === true),
  };
}

export function missingRights(r: Rights): string[] {
  const out: string[] = [];
  if (r.status === "restricted") out.push("ربات محدود (restricted) شده");
  else if (r.status === "left" || r.status === "kicked") out.push("ربات از گروه بیرونه");
  else if (r.status !== "administrator" && r.status !== "creator") out.push("ربات ادمین نیست");
  if (!r.delete) out.push("پاک کردن پیام‌ها");
  if (!r.restrict) out.push("محدود کردن اعضا (میوت)");
  if (!r.pin) out.push("سنجاق کردن پیام (برای راهنما)");
  return out;
}

/** The cron part: rights of every group, told on a change; old deletions dropped. */
export async function runHealth(): Promise<{ checked: number; changed: number; expired: number }> {
  const chats: number[] = ((await rpc("health_chats").catch(() => [])) || []).map(Number).filter(Boolean);
  let changed = 0;
  for (const chat of chats) {
    const [member, info] = await Promise.all([
      tgQuiet("getChatMember", { chat_id: chat, user_id: BOT_ID }),
      tgQuiet("getChat", { chat_id: chat }),
    ]);
    if (!member && !info) continue; // Telegram did not answer: next time
    const r = rightsOf(member || { status: "left" });
    const title = String(info?.title || "");
    const res = await rpc("health_put", {
      p_chat: chat,
      p_title: clip(title, 120),
      p_status: r.status,
      p_delete: r.delete,
      p_restrict: r.restrict,
      p_pin: r.pin,
    }).catch(() => null);
    if (!res?.changed) continue;
    changed++;
    const missing = missingRights(r);
    await notifyAdmins(
      res.ok
        ? `✅ <b>دسترسی ربات تو «${
          esc(title || String(chat))
        }» برگشت</b>\nهمه‌چی دوباره کار می‌کنه (پاک کردن پیام‌ها، میوت، بازی‌ها).`
        : `⚠️ <b>دسترسی ربات تو «${esc(title || String(chat))}» کم شده!</b>\n\nچیزهایی که کمه:\n${
          missing.map((x) => `• ${x}`).join("\n")
        }\n\nتا درست نشه بازی‌ها پیام‌هاشون رو پاک نمی‌کنن، میوت کار نمی‌کنه و ممکنه ربات نتونه جواب بده. لطفاً از تنظیمات گروه، ربات رو دوباره ادمین کنید با همین دسترسی‌ها.`,
      kb([[b("🩺 وضعیت ربات", "ai:hl")]]),
    );
  }
  const expired = Number(await rpc("cleanup_expire").catch(() => 0)) || 0;
  return { checked: chats.length, changed, expired };
}

const secs = (ms: unknown) => faNum((Math.round(Number(ms) / 100) / 10).toFixed(1).replace(".", "٫"));
const pct = (up: number, down: number) => (up + down ? `${faNum(Math.round((up / (up + down)) * 100))}٪` : "—");

/** «🩺 وضعیت» in /ai. */
export function healthView(v: any) {
  const chats: any[] = v?.chats || [];
  const k = v?.keys || {}, m = v?.models || {}, l = v?.latency || {}, a = v?.auto || {}, i = v?.insight || {};
  const up = Number(a.up || 0), down = Number(a.down || 0);
  const groupLines = chats.length
    ? chats.map((c) =>
      `${c.ok ? "🟢" : "🔴"} ${esc(clip(c.title || String(c.chat_id), 40))}${
        c.ok ? "" : ` — ${
          esc(
            missingRights({ status: c.status, delete: c.can_delete, restrict: c.can_restrict, pin: c.can_pin }).join(
              "، ",
            ),
          )
        }`
      }`
    ).join("\n")
    : "— هنوز بررسی نشده (هر ۱۵ دقیقه)";
  const text = `🩺 <b>وضعیت ربات</b> · ${tehranTime(v?.now)}
━━━━━━━━━━━━━━
<b>گروه‌ها و دسترسی ربات</b>
${groupLines}

<b>هوش مصنوعی</b>
🔑 کلیدها: ${faNum(k.active || 0)} فعال${Number(k.invalid) ? ` · ⛔ ${faNum(k.invalid)} نامعتبر` : ""}${
    Number(k.paused) ? ` · ⏸ ${faNum(k.paused)} متوقف` : ""
  }
🧩 مدل‌ها: ${faNum(m.enabled || 0)} روشن · ${faNum(m.resting || 0)} در استراحت${
    Number(m.failing) ? ` · ⚠️ ${faNum(m.failing)} پشت‌سرهم خطا (خودکار کنار گذاشته می‌شن)` : ""
  }
⚡️ سرعت گپ (۲۴ ساعت): ${
    Number(l.n) ? `اولین کلمه ${secs(l.first)} ث · ۹۰٪ زیر ${secs(l.p90)} ث (${faNum(l.n)} جواب)` : "—"
  }

<b>جواب خودکار (۲۴ ساعت)</b>
💬 ${faNum(a.answers || 0)} جواب · 👍 ${faNum(up)} / 👎 ${faNum(down)} (رضایت ${pct(up, down)})
🤔 ${faNum(a.clarify || 0)} سوال روشن‌کننده · 🚫 ${faNum(a.not_problem || 0)} پیام که هوش مصنوعی گفت مشکل نیست
❓ بی‌جواب‌ها: ${faNum(v?.unanswered || 0)}

<b>بقیه</b>
🧠 پرونده‌ی اعضا: ${faNum(i.done || 0)} نفر (${faNum(i.setup || 0)} با سیستم معلوم)
📨 پیام‌های ۲۴ ساعت گروه‌ها: ${faNum(v?.msgs24 || 0)}${
    Number(v?.stuck_cleanup) ? `\n🧹 ${faNum(v.stuck_cleanup)} پیام قدیمی تو صف پاک شدن (خودکار حذف می‌شن)` : ""
  }`;
  return {
    text: clip(text, 4000),
    ...HTML,
    reply_markup: kb([[b("🔄 بروزرسانی", "ai:hl"), b("🔍 بررسی دسترسی الان", "ai:hlc")], [b("« پنل", "ai:p")]]),
  };
}

// ─── the weekly report ───────────────────────────────────────────────────────────────
export function weeklyText(s: any): string {
  const a = s?.auto || {}, l = s?.latency || {};
  const up = Number(a.up || 0), down = Number(a.down || 0);
  const top: any[] = s?.top_unanswered || [];
  const cards: any[] = s?.top_cards || [];
  return `📊 <b>گزارش هفتگی دستیار</b>
━━━━━━━━━━━━━━
👥 ${faNum(s?.people || 0)} نفر · ${faNum(s?.msgs || 0)} پیام تو گروه‌ها
💬 ${faNum(s?.chat || 0)} گپ با ربات

🙋 <b>جواب خودکار</b>
• ${faNum(a.answers || 0)} جواب + ${faNum(a.quick || 0)} جواب آماده
• 👍 ${faNum(up)} / 👎 ${faNum(down)} — رضایت ${pct(up, down)}
• ${faNum(a.clarify || 0)} سوال روشن‌کننده · ${faNum(a.unsure || 0)} بار جواب مطمئن نداشت

📚 <b>دانشنامه</b>
• ${faNum(s?.cards_new || 0)} کارت تازه${
    Number(s?.cards_flagged) ? ` · ⚠️ ${faNum(s.cards_flagged)} کارت با 👎 زیاد برگشت برای بررسی` : ""
  }${cards.length ? `\n• پرکاربردترین‌ها: ${cards.map((c) => `#${faNum(c.id)} (${faNum(c.hits)} بار)`).join("، ")}` : ""}

❓ <b>بی‌جواب‌ها</b>: ${faNum(s?.unanswered_new || 0)} سوال تازه · ${faNum(s?.unanswered_open || 0)} منتظر جواب${
    top.length
      ? `\n${
        top.map((u, i) => `${faNum(i + 1)}. ${esc(clip(u.question, 90))}${u.asks > 1 ? ` (${faNum(u.asks)} بار)` : ""}`)
          .join("\n")
      }`
      : ""
  }

📸 ${faNum(s?.photos || 0)} عکس نمره گرفت · 🧠 ${faNum(s?.insight || 0)} پرونده‌ی عضو
⚡️ سرعت گپ: ${Number(l.n) ? `اولین کلمه ${secs(l.first)} ث · ۹۰٪ زیر ${secs(l.p90)} ث` : "—"}`;
}

export async function runWeekly(): Promise<boolean> {
  const key = await rpc("week_key").catch(() => null);
  if (!key || !(await rpc("once_claim", { p_key: key }).catch(() => false))) return false;
  const s = await rpc("weekly_stats").catch(() => null);
  if (!s) return false;
  await notifyAdmins(weeklyText(s), kb([[b("❓ بی‌جواب‌ها", "ai:un:l:0"), b("🩺 وضعیت", "ai:hl")]]));
  return true;
}
