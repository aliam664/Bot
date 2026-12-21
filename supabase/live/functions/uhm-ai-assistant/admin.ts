// Admin panel in the bot's private chat: /ai, "ai:*" buttons and pasted keys.
//
// A pasted key is deleted from the chat immediately, never logged, validated against the
// provider, classified (best free models first) and stored in Supabase Vault. The panel
// only ever shows the last 4 characters.
import { commandRegex } from "../_shared/bot.ts";
import { answerCallback, rpc, tg, tgQuiet } from "./clients.ts";
import { isAdminChat } from "./config.ts";
import { GUIDES, KEY_FORMATS } from "./guides.ts";
import { validateKey } from "./pool.ts";
import { detectKey, PROVIDER_IDS, type ProviderId, PROVIDERS } from "./providers.ts";
import { clip, esc, faNum, keyHint, sha256Hex, tehranTime } from "./text.ts";
import { homeView, kbCallback, kbSessionMessage } from "./kb_admin.ts";
import { autoCallback, autoSessionMessage, autoView } from "./auto_admin.ts";
import { chatCallback, chatSessionMessage, chatView, unmuteCallback } from "./chat_admin.ts";
import { bankCallback } from "./bank_admin.ts";
import { stickerCallback, stickerPrivate, stickerSessionMessage, stickerView } from "./sticker_admin.ts";
import { notProblemCallback } from "./auto.ts";
import { healthView, runHealth } from "./health.ts";
import { memberCardText } from "./insight.ts";
import { resetTriageCaches } from "./triage.ts";
import { unansweredCallback, unSessionMessage } from "./unanswered.ts";

const AI_COMMAND = commandRegex(["ai"]);
/** The booking bot's private admin panel; we add our entry button to it. */
const ADMIN_COMMAND = commandRegex(["admin"]);
const CANCEL = /^(\/cancel|انصراف|لغو)$/i;
const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;

type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });

// ─── rendering ───────────────────────────────────────────────────────────────────────
const REASONS: Record<string, string> = {
  daily: "سهمیه‌ی روزانه",
  rate: "محدودیت لحظه‌ای",
  credit: "اعتبار حساب",
  model: "مدل در دسترس نیست",
  auth: "کلید رد شد",
  error: "خطای سرویس",
};
const reasonLabel = (r: unknown) => REASONS[String(r || "").split(" · ")[0]] || "استراحت";
const future = (iso: unknown, now: number) => !!iso && Date.parse(String(iso)) > now;
const later = (a: unknown, b: unknown) => (!a ? b : !b ? a : Date.parse(String(a)) > Date.parse(String(b)) ? a : b);

function slotState(k: any, m: any, now: number): string {
  if (k.status === "invalid") return "⛔ نامعتبر";
  if (k.status === "paused") return "⏸ متوقف";
  if (!m.enabled) return `🚫 غیرفعال (${reasonLabel(m.cooldown_reason)})`;
  const kc = future(k.cooldown_until, now), mc = future(m.cooldown_until, now);
  if (kc || mc) {
    const until = kc && mc ? later(k.cooldown_until, m.cooldown_until) : kc ? k.cooldown_until : m.cooldown_until;
    return `⏳ تا ${tehranTime(String(until))} (${reasonLabel(kc ? k.cooldown_reason : m.cooldown_reason)})`;
  }
  return "🟢 آماده";
}

function keyState(k: any, now: number): string {
  if (k.status === "invalid") return "⛔ نامعتبر";
  if (k.status === "paused") return "⏸ متوقف";
  if (future(k.cooldown_until, now)) return `⏳ تا ${tehranTime(k.cooldown_until)} (${reasonLabel(k.cooldown_reason)})`;
  const models: any[] = k.models || [];
  const usable = models.filter((m) => m.enabled);
  const ready = usable.filter((m) => !future(m.cooldown_until, now));
  if (!usable.length) return "🚫 مدل فعالی نداره";
  if (!ready.length) {
    const next = usable.map((m) => m.cooldown_until).sort()[0];
    return `⏳ همه‌ی مدل‌ها تا ${tehranTime(next)}`;
  }
  return `🟢 ${faNum(ready.length)} از ${faNum(usable.length)} مدل آماده`;
}

const keyName = (k: any) =>
  `${PROVIDERS[k.provider as ProviderId]?.emoji || "🔑"} ${
    PROVIDERS[k.provider as ProviderId]?.title || k.provider
  } …${k.hint}`;

export function panelView(v: any) {
  const s = v.settings || {};
  const cap = v.capacity || {};
  const keys: any[] = v.keys || [];
  const today = v.today || {};
  const count = (st: string) => keys.filter((k) => k.status === st).length;
  const capLine = !keys.length
    ? "⚪️ هنوز کلیدی ثبت نشده"
    : Number(cap.available) > 0
    ? `🟢 ${faNum(cap.available)} از ${faNum(cap.slots)} مدل آماده`
    : `🔴 همه در استراحت${cap.next_at ? ` — برگشت حدود ${tehranTime(cap.next_at)}` : ""}`;
  const text = `🤖 <b>دستیار هوشمند ربات — مدیریت</b>
━━━━━━━━━━━━━━
وضعیت: ${s.enabled ? "✅ روشن" : "⏸ خاموش"}
ظرفیت الان: ${capLine}
کلیدها: ${faNum(keys.length)} (${faNum(count("active"))} فعال، ${faNum(count("paused"))} متوقف، ${
    faNum(count("invalid"))
  } نامعتبر)
امروز: ${faNum(today.answer || 0)} جواب · ${faNum(today.cache || 0)} از حافظه · ${faNum(today.busy || 0)} بی‌ظرفیت · ${
    faNum(today.fail || 0)
  } خطا
صف انتظار: ${faNum(v.waiting || 0)} نفر
سقف: هر نفر ${faNum(s.user_daily)} سوال در روز (فاصله ${faNum(s.min_gap_seconds)} ثانیه) · هر گروه ${
    faNum(s.group_daily)
  }
${reserveLine(s)}${speedLine(v.latency)}

کاربرها با ریپلای روی پیام ربات (یا تگ @UHM009_BOT) سوال می‌پرسن. وقتی ظرفیت همه‌ی کلیدها پر بشه، اسمشون تو صف می‌ره و با برگشتن ظرفیت تو گروه تگ می‌شن.`;
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b("🔑 کلیدها و مصرف", "ai:cat:k"), b("📚 دانش و جواب‌ها", "ai:cat:q")],
      [b("💬 گپ، رفتار و سرگرمی", "ai:cat:c"), b("👥 اعضا و سیستم‌ها", "ai:cat:m")],
      [b("🩺 وضعیت ربات", "ai:hl")],
      [b(s.enabled ? "⏸ خاموش کردن" : "▶️ روشن کردن", "ai:tog"), b("🔄 بروزرسانی", "ai:p")],
    ]),
  };
}

const onOff = (v: unknown) => (v ? "✅" : "⏸");

/** The panel's categories (each a small menu). */
export function categoryView(cat: string, v?: { insight?: boolean; triage?: boolean; welcome?: boolean } | null) {
  const x = v || {};
  const back = [b("« پنل", "ai:p")];
  switch (cat) {
    case "k":
      return {
        text: "🔑 <b>کلیدها و مصرف</b>\nکلیدهای API، ظرفیت مدل‌ها، سقف سوال‌ها و ذخیره‌ی گپ.",
        ...HTML,
        reply_markup: kb([
          [b("➕ افزودن کلید", "ai:add"), b("📋 کلیدها", "ai:keys")],
          [b("📊 مصرف امروز و ذخیره‌ی گپ", "ai:u")],
          [b("⚙️ سقف‌ها", "ai:set"), b("📖 راهنمای گرفتن کلید", "ai:help")],
          back,
        ]),
      };
    case "q":
      return {
        text: "📚 <b>دانش و جواب‌ها</b>\nدانشنامه‌ی گروه، سوال‌های بی‌جواب، جواب خودکار و فیلتر هوشمند مشکل‌ها.\n\n" +
          `🧠 فیلتر هوشمند: ${
            onOff(x.triage)
          } — قبل از هر جواب خودکار، هوش مصنوعی با گفتگوی قبلی تصمیم می‌گیره پیام واقعاً مشکل/سوال فنیه یا گپ و شوخی.`,
        ...HTML,
        reply_markup: kb([
          [b("📚 دانشنامه", "ai:kb"), b("❓ بی‌جواب‌ها", "ai:un:l:0")],
          [b("🙋 جواب خودکار", "ai:au")],
          [b(`🧠 فیلتر هوشمند: ${x.triage ? "روشن" : "خاموش"}`, "ai:xt:triage")],
          back,
        ]),
      };
    case "c":
      return {
        text: "💬 <b>گپ، رفتار و سرگرمی</b>\nگپ با ربات، قوانین رفتار، مسابقه‌ی عکس، استیکرها و خوشامد اعضای تازه.\n\n" +
          `👋 خوشامد: ${
            onOff(x.welcome)
          } — به عضو تازه یه پیام کوتاه (پک، قانون‌ها، چطور بپرسه) که ۱۰ دقیقه بعد پاک می‌شه.`,
        ...HTML,
        reply_markup: kb([
          [b("💬 گپ، رفتار و عکس", "ai:ch"), b("🎭 استیکرها", "ai:st")],
          [b(`👋 خوشامد: ${x.welcome ? "روشن" : "خاموش"}`, "ai:xt:welcome")],
          back,
        ]),
      };
    default:
      return {
        text:
          "👥 <b>اعضا و سیستم‌ها</b>\nپرونده‌ی هر عضو از روی همه‌ی پیام‌هاش تو گروه: سیستمش، لحن و شخصیتش، سطحش، علاقه‌هاش و مشکل‌هاش — " +
          "ربات با همین‌ها باهاش طبیعی‌تر حرف می‌زنه و جواب مشکل رو برای سیستم خودش می‌ده. اعضا با /mysetup سیستمشون رو می‌بینن و درست می‌کنن و با «فراموشم کن» همه‌چی پاک می‌شه.\n\n" +
          `🧠 تحلیل اعضا: ${onOff(x.insight)}`,
        ...HTML,
        reply_markup: kb([
          [b("🧠 پرونده‌ی اعضا", "ai:mp:0")],
          [b(`🧠 تحلیل خودکار: ${x.insight ? "روشن" : "خاموش"}`, "ai:xt:insight")],
          back,
        ]),
      };
  }
}

/** «🧠 پرونده‌ی اعضا»: progress + a page of members. */
export function membersView(r: any, offset: number) {
  const items: any[] = r?.items || [];
  const total = Number(r?.total || 0);
  const all = Number(r?.all_msgs || 0), used = Number(r?.msgs || 0);
  const text = `🧠 <b>پرونده‌ی اعضا</b>\n` +
    `${faNum(r?.done || 0)} از ${faNum(r?.members || 0)} عضو تحلیل شدن · ${
      faNum(r?.with_setup || 0)
    } نفر با سیستم معلوم\n` +
    `پیام‌های خونده‌شده: ${faNum(used)} از ${faNum(all)}${
      Number(r?.pending) ? ` · ⏳ ${faNum(r.pending)} نفر تو صف (هر دقیقه ۲ نفر، با سهم پس‌زمینه)` : " · ✅ همه به‌روز"
    }${r?.on === false ? "\n⏸ تحلیل خودکار خاموشه." : ""}\n\n` +
    (items.length
      ? items.map((x, i) =>
        `${faNum(offset + i + 1)}. ${esc(String(x.name || x.user_id))}${x.gpu ? ` · 🖥 ${esc(x.gpu)}` : ""}${
          x.level ? ` · ${esc(x.level)}` : ""
        } · ${faNum(x.msgs || 0)} پیام`
      ).join("\n")
      : "هنوز پرونده‌ای ساخته نشده؛ چند دقیقه بعد دوباره ببین.");
  const rows: Button[][] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(
      items.slice(i, i + 2).map((x, j) =>
        b(`🔎 ${faNum(offset + i + j + 1)}. ${clip(String(x.name || ""), 14)}`, `ai:mv:${x.user_id}`)
      ),
    );
  }
  const nav: Button[] = [];
  if (offset > 0) nav.push(b("« قبلی", `ai:mp:${Math.max(0, offset - 8)}`));
  if (offset + items.length < total) nav.push(b("بعدی »", `ai:mp:${offset + 8}`));
  if (nav.length) rows.push(nav);
  rows.push([b("« اعضا", "ai:cat:m")]);
  return { text: clip(text, 4000), ...HTML, reply_markup: kb(rows) };
}

/** The chat reserve in one line (the panel). */
function reserveLine(s: any): string {
  const r = Number(s.ai_reserve ?? 40);
  return `ذخیره‌ی گپ: ${faNum(r)}٪ از هر سقف (کارهای پس‌زمینه تا ${faNum(100 - r)}٪)`;
}

const secs = (ms: unknown) => faNum((Math.round(Number(ms) / 100) / 10).toFixed(1).replace(".", "٫"));

/** The chat speed of the last 24 hours in one line (empty without data). */
function speedLine(l: any): string {
  if (!l || !Number(l.n)) return "";
  return `\nسرعت گپ (۲۴ ساعت، ${faNum(l.n)} جواب): اولین کلمه ${secs(l.first)} ث · کل جواب ${
    secs(l.total)
  } ث · ۹۰٪ زیر ${secs(l.p90)} ث`;
}

const compact = (n: number) =>
  n >= 1_000_000
    ? `${faNum(Math.round(n / 100_000) / 10)}M`
    : n >= 10_000
    ? `${faNum(Math.round(n / 1000))}K`
    : faNum(n);

/** Usage of today against the limits, the chat reserve (➖ / ➕) and the chat speed. */
export function usageView(v: any) {
  const s = v.settings || {};
  const r = Number(s.ai_reserve ?? 40);
  const rows: any[] = Array.isArray(v.usage) ? v.usage : [];
  const pct = (used: number, cap: number) => (cap > 0 ? Math.min(999, Math.round((used / cap) * 100)) : 0);
  const dot = (p: number) => (p >= 100 - r ? "🔴" : p >= 100 - r - 20 ? "🟡" : "🟢");
  const lines = rows.map((u) => {
    const req = Number(u.req) || 0, tok = Number(u.tok) || 0;
    const capR = Number(u.cap_req) || 0, capT = Number(u.cap_tok) || 0;
    const p = Math.max(pct(req, capR), pct(tok, capT));
    const name = u.model === "*" ? `${PROVIDERS[u.provider as ProviderId]?.title || u.provider} (همه‌ی مدل‌ها)` : u.model;
    const parts = [
      capR ? `${faNum(req)}/${faNum(capR)} درخواست` : "",
      capT ? `${compact(tok)}/${compact(capT)} توکن` : "",
    ].filter(Boolean).join(" · ");
    return `${dot(p)} <code>${esc(String(name))}</code>${Number(u.keys) > 1 ? ` ×${faNum(u.keys)}` : ""} — ${
      parts || "—"
    } (${faNum(p)}٪)${u.learned ? " 📏" : ""}`;
  });
  const left = Number(v.sticker_left);
  const today = v.today || {};
  const text = `📊 <b>مصرف امروز و ذخیره‌ی گپ</b>\n━━━━━━━━━━━━━━\n` +
    `${lines.join("\n") || "هنوز مصرفی ثبت نشده."}\n\n` +
    `🛡 <b>ذخیره‌ی گپ: ${faNum(r)}٪</b>\n` +
    `• گپ و رفتار: تا ۱۰۰٪ هر سقف\n• نمره‌ی عکس و جواب خودکار: تا ${faNum(100 - r / 2)}٪\n` +
    `• بررسی استیکر، یادگیری دانشنامه و بازبینی‌ها: تا ${faNum(100 - r)}٪\n` +
    `• بررسی استیکر: حداکثر ${faNum(s.sticker_daily ?? 60)} در روز (امروز ${faNum(today.sticker_tried || 0)}${
      Number.isFinite(left) ? `، ${faNum(left)} مونده` : ""
    })` +
    speedLine(v.latency) +
    `\n\n🟢 کم · 🟡 نزدیک سهم پس‌زمینه · 🔴 فقط گپ · 📏 سقف از خطاهای واقعی یاد گرفته شده.\n` +
    `روز سرویس‌ها: Gemini نیمه‌شب آمریکا (حدود ۱۰:۳۰ تهران)، بقیه نیمه‌شب UTC.`;
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b("➖", "ai:r:-"), b(`ذخیره‌ی گپ: ${faNum(r)}٪`, "ai:noop"), b("➕", "ai:r:+")],
      [b("🔄 بروزرسانی", "ai:u"), b("« پنل", "ai:p")],
    ]),
  };
}

/** One ➖ / ➕ step of the chat reserve. */
export const RESERVE_STEP = 10;

export function keysView(v: any) {
  const now = Date.parse(v.now) || Date.now();
  const keys: any[] = v.keys || [];
  const lines = keys.map((k, i) => `${faNum(i + 1)}. ${esc(keyName(k))} — ${keyState(k, now)}`);
  const text = `📋 <b>کلیدهای ثبت‌شده</b>\n\n${lines.join("\n") || "هنوز کلیدی ثبت نشده."}\n\n` +
    `ربات خودش بین کلیدها می‌چرخه: کلیدی که به سقفش رسیده تا زمان پر شدن دوباره کنار گذاشته می‌شه و از بقیه استفاده می‌شه.`;
  const rows = keys.map((k, i) => [b(`${faNum(i + 1)} · ${keyName(k)}`, `ai:k:${k.id}`)]);
  rows.push([b("➕ افزودن کلید", "ai:add"), b("« پنل", "ai:p")]);
  return { text, ...HTML, reply_markup: kb(rows) };
}

export function keyView(v: any, id: number, note = "") {
  const now = Date.parse(v.now) || Date.now();
  const k = (v.keys || []).find((x: any) => Number(x.id) === id);
  if (!k) return keysView(v);
  const models = (k.models || []).map((m: any) => `• <code>${esc(m.model)}</code> — ${slotState(k, m, now)}`);
  const text = `${esc(keyName(k))}\n━━━━━━━━━━━━━━\n` +
    `وضعیت: ${keyState(k, now)}\n` +
    `ثبت: ${tehranTime(k.created_at)} · آخرین جواب موفق: ${tehranTime(k.last_ok_at)}\n` +
    `جواب موفق: ${faNum(k.ok_total)} · خطا/سقف: ${faNum(k.fail_total)}\n\n` +
    `مدل‌ها (به ترتیب اولویت):\n${models.join("\n") || "—"}` +
    (k.last_error ? `\n\nآخرین خطا: <code>${esc(String(k.last_error).slice(0, 160))}</code>` : "") +
    (note ? `\n\n${note}` : "");
  const rows = [
    [b("🧪 تست و طبقه‌بندی دوباره", `ai:kt:${k.id}`)],
    [
      k.status === "paused" ? b("▶️ فعال کردن", `ai:ks:${k.id}`) : b("⏸ توقف", `ai:ks:${k.id}`),
      b("🗑 حذف", `ai:kd:${k.id}`),
    ],
    [b("« کلیدها", "ai:keys")],
  ];
  if (k.status === "invalid") rows[1].shift();
  return { text, ...HTML, reply_markup: kb(rows) };
}

export function helpView() {
  const text =
    `📖 <b>راهنمای گرفتن کلید</b>\n\nدستیار با ۷ سرویس رایگان کار می‌کنه. از هر کدوم می‌تونی چند کلید بدی؛ ربات خودش نوعشون رو تشخیص می‌ده، بهترین مدل‌های رایگان هر کلید رو پیدا می‌کنه و بینشون می‌چرخه.\n\n${KEY_FORMATS}\n\nسرویس رو انتخاب کن تا قدم‌به‌قدم بگم چطور کلید بگیری:`;
  const rows = [
    [b(`${PROVIDERS.gemini.emoji} Gemini`, "ai:h:gemini"), b(`${PROVIDERS.groq.emoji} Groq`, "ai:h:groq")],
    [
      b(`${PROVIDERS.openrouter.emoji} OpenRouter`, "ai:h:openrouter"),
      b(`${PROVIDERS.cloudflare.emoji} Cloudflare`, "ai:h:cloudflare"),
    ],
    [
      b(`${PROVIDERS.xkiro.emoji} xKiro`, "ai:h:xkiro"),
      b(`${PROVIDERS.orcarouter.emoji} OrcaRouter`, "ai:h:orcarouter"),
      b(`${PROVIDERS.llm7.emoji} LLM7`, "ai:h:llm7"),
    ],
    [b("« پنل", "ai:p")],
  ];
  return { text, ...HTML, reply_markup: kb(rows) };
}

export function guideView(p: ProviderId) {
  return {
    text: GUIDES[p],
    ...HTML,
    reply_markup: kb([[b(`➕ افزودن کلید ${PROVIDERS[p].title}`, `ai:ap:${p}`)], [b("« راهنما", "ai:help")]]),
  };
}

export function settingsView(v: any) {
  const s = v.settings || {};
  const text = `⚙️ <b>سقف‌های استفاده</b>\n\n` +
    `• هر نفر: ${faNum(s.user_daily)} سوال در روز\n• هر گروه: ${faNum(s.group_daily)} سوال در روز\n` +
    `• فاصله‌ی بین دو سوال هر نفر: ${faNum(s.min_gap_seconds)} ثانیه\n\n` +
    `روز به وقت تهران حساب می‌شه. جواب‌هایی که از حافظه میان و سوال‌های ادمین‌های ربات حساب نمی‌شن.`;
  const row = (label: string, key: string) => [b("➖", `ai:s${key}:-`), b(label, "ai:noop"), b("➕", `ai:s${key}:+`)];
  return {
    text,
    ...HTML,
    reply_markup: kb([
      row(`هر نفر: ${faNum(s.user_daily)}`, "u"),
      row(`هر گروه: ${faNum(s.group_daily)}`, "g"),
      row(`فاصله: ${faNum(s.min_gap_seconds)} ث`, "f"),
      [b("« پنل", "ai:p")],
    ]),
  };
}

function addView(provider: ProviderId | null) {
  const p = provider ? PROVIDERS[provider] : null;
  const text = p
    ? `➕ <b>افزودن کلید ${
      esc(p.title)
    }</b>\n\nکلید رو همین‌جا بفرست. پیامت بلافاصله پاک می‌شه و کلید رمزنگاری‌شده ذخیره می‌شه.${
      provider === "cloudflare"
        ? "\n\nAccount ID و توکن رو تو یه پیام بفرست."
        : provider === "llm7"
        ? "\n\nتوکن رو از token.llm7.io بگیر."
        : ""
    }`
    : `➕ <b>افزودن کلید</b>\n\nکلید رو همین‌جا بفرست؛ نوعش خودکار تشخیص داده می‌شه:\n${KEY_FORMATS}\n\n` +
      `🔒 پیامت بلافاصله پاک می‌شه، کلید فقط رمزنگاری‌شده (Supabase Vault) ذخیره می‌شه و هیچ‌جا کامل نشون داده نمی‌شه.`;
  return {
    text,
    ...HTML,
    reply_markup: kb([[
      b("📖 راهنمای گرفتن کلید", provider ? `ai:h:${provider}` : "ai:help"),
      b("✖️ انصراف", "ai:cancel"),
    ]]),
  };
}

const providerButton = (p: ProviderId) => b(`${PROVIDERS[p].emoji} ${PROVIDERS[p].title}`, `ai:ap:${p}`);
const providerButtons = () =>
  kb([
    PROVIDER_IDS.slice(0, 2).map(providerButton),
    PROVIDER_IDS.slice(2, 4).map(providerButton),
    PROVIDER_IDS.slice(4).map(providerButton),
    [b("✖️ انصراف", "ai:cancel")],
  ]);

// ─── private messages ────────────────────────────────────────────────────────────────
/**
 * Claims an admin's private message when it is /ai, part of an "add key" session, or
 * contains something that looks like a provider key (so it never reaches the analytics
 * logger further down the webhook chain). Returns whether it was handled.
 */
export async function handleAdminMessage(m: any): Promise<boolean> {
  if (!isAdminChat(m.from, m.chat)) return false;
  // a sticker: teach the bot its meaning, or its whole pack (sticker_admin.ts)
  if (m.sticker) return await stickerPrivate(m);
  const plain = typeof m.text === "string";
  const text = String(m.text ?? m.caption ?? "").trim();
  if (!text && !m.photo && !m.document) return false;
  const user = m.from.id;

  if (AI_COMMAND.test(text)) {
    await rpc("session_clear", { p_user: user }).catch(() => null);
    await tg("sendMessage", { chat_id: m.chat.id, ...panelView(await rpc("admin_view")) });
    return true;
  }

  if (ADMIN_COMMAND.test(text)) {
    // Not "handled": the booking bot shows its /admin panel further down the chain.
    await rpc("session_clear", { p_user: user }).catch(() => null);
    await tg("sendMessage", {
      chat_id: m.chat.id,
      text: "🤖 دستیار هوشمند ربات: افزودن و مدیریت کلیدهای API، راهنمای گرفتن کلید و سقف‌ها:",
      reply_markup: kb([[b("🤖 دستیار هوشمند و کلیدهای API", "ai:p")], [b("📚 دانشنامه‌ی گروه", "ai:kb")]]),
    });
    return false;
  }

  const keyLike = plain ? detectKey(text) : null;
  let session: any = null;
  if (!keyLike) {
    session = await rpc("session_get", { p_user: user }).catch(() => null);
    if (!session) return false;
    if (text.startsWith("/") && !CANCEL.test(text)) {
      await rpc("session_clear", { p_user: user }).catch(() => null);
      return false; // another command: leave the session
    }
    if (String(session.state).startsWith("kb_")) {
      if (!CANCEL.test(text)) return await kbSessionMessage(m, session);
      await rpc("session_clear", { p_user: user }).catch(() => null);
      await tg("sendMessage", { chat_id: m.chat.id, ...homeView(await rpc("kb_view")) });
      return true;
    }
    if (String(session.state).startsWith("ch_")) {
      if (!CANCEL.test(text)) return await chatSessionMessage(m, session);
      await rpc("session_clear", { p_user: user }).catch(() => null);
      await tg("sendMessage", { chat_id: m.chat.id, ...chatView(await rpc("chat_view")) });
      return true;
    }
    if (String(session.state).startsWith("st_")) {
      if (!CANCEL.test(text)) return await stickerSessionMessage(m, session);
      await rpc("session_clear", { p_user: user }).catch(() => null);
      await tg("sendMessage", { chat_id: m.chat.id, ...stickerView(await rpc("sticker_view")) });
      return true;
    }
    if (String(session.state).startsWith("un_")) {
      if (!CANCEL.test(text)) return await unSessionMessage(m, session);
      await rpc("session_clear", { p_user: user }).catch(() => null);
      await tg("sendMessage", { chat_id: m.chat.id, ...homeView(await rpc("kb_view")) });
      return true;
    }
    if (String(session.state).startsWith("au_")) {
      if (!CANCEL.test(text)) return await autoSessionMessage(m, session);
      await rpc("session_clear", { p_user: user }).catch(() => null);
      await tg("sendMessage", { chat_id: m.chat.id, ...autoView(await rpc("auto_view")) });
      return true;
    }
    if (!plain) return false; // waiting for a key: only plain text
  }

  // From here on the message is ours and may hold a key: remove it from the chat first.
  await tgQuiet("deleteMessage", { chat_id: m.chat.id, message_id: m.message_id });
  if (session && CANCEL.test(text)) {
    await rpc("session_clear", { p_user: user }).catch(() => null);
    await tg("sendMessage", { chat_id: m.chat.id, ...panelView(await rpc("admin_view")) });
    return true;
  }
  await addKey(m.chat.id, user, text, (session?.provider as ProviderId) || null);
  return true;
}

async function addKey(chat: number, user: number, text: string, forced: ProviderId | null) {
  const det = detectKey(text, forced);
  if (!det) {
    await rpc("session_set", { p_user: user, p_state: "await_key", p_provider: forced }).catch(() => null);
    await tg("sendMessage", {
      chat_id: chat,
      text:
        `❓ این پیام رو به‌عنوان کلید نشناختم (پیامت پاک شد).\nنوع کلید رو انتخاب کن و دوباره بفرست:\n${KEY_FORMATS}`,
      ...HTML,
      reply_markup: providerButtons(),
    });
    return;
  }
  await rpc("session_clear", { p_user: user }).catch(() => null);
  const p = PROVIDERS[det.provider];
  const hint = keyHint(det.secret);
  const status = await tg("sendMessage", {
    chat_id: chat,
    text: `⏳ کلید ${esc(p.title)} …${
      esc(hint)
    } دریافت شد و پیامت پاک شد.\nدر حال بررسی کلید و پیدا کردن بهترین مدل‌های رایگان…`,
    ...HTML,
  });
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: chat, message_id: status.message_id, ...payload });

  const v = await validateKey(det.provider, det.secret);
  if (!v.ok) {
    return edit({
      text: `❌ کلید ${esc(p.title)} …${esc(hint)} اضافه نشد.\n${esc(v.error)}`,
      ...HTML,
      reply_markup: kb([[b("🔁 کلید دیگه", "ai:add"), b("📖 راهنما", `ai:h:${det.provider}`)], [b("« پنل", "ai:p")]]),
    });
  }
  const r = await rpc("key_add", {
    p_provider: det.provider,
    p_secret: det.secret,
    p_hash: await sha256Hex(det.secret),
    p_hint: hint,
    p_models: v.models,
    p_added_by: user,
    p_cooldown_until: v.keyCooldown?.until || null,
    p_cooldown_reason: v.keyCooldown?.reason || null,
  });
  if (r?.error === "duplicate") {
    return edit({
      text: `ℹ️ این کلید ${esc(p.title)} …${esc(hint)} قبلاً ثبت شده بود.`,
      ...HTML,
      reply_markup: kb([[b("📋 کلیدها", "ai:keys"), b("« پنل", "ai:p")]]),
    });
  }
  const now = Date.now();
  const lines = v.models.map((m) =>
    `• <code>${esc(m.model)}</code> — ${
      v.keyCooldown
        ? `⏳ تا ${tehranTime(v.keyCooldown.until)} (${reasonLabel(v.keyCooldown.reason)})`
        : future(m.cooldown_until, now)
        ? `⏳ تا ${tehranTime(m.cooldown_until)} (${reasonLabel(m.cooldown_reason)})`
        : m.model === v.working
        ? "🟢 تست شد"
        : "🟢 آماده"
    }`
  );
  return edit({
    text: `✅ کلید ${esc(p.title)} …${esc(hint)} اضافه شد و رمزنگاری‌شده ذخیره شد.\n\nمدل‌ها به ترتیب اولویت:\n${
      lines.join("\n")
    }`,
    ...HTML,
    reply_markup: kb([[b("➕ کلید بعدی", "ai:add"), b("📋 کلیدها", "ai:keys")], [b("« پنل", "ai:p")]]),
  });
}

// ─── buttons ─────────────────────────────────────────────────────────────────────────
const STEPS: Record<string, { field: string; param: string; step: number }> = {
  u: { field: "user_daily", param: "p_user_daily", step: 1 },
  g: { field: "group_daily", param: "p_group_daily", step: 5 },
  f: { field: "min_gap_seconds", param: "p_min_gap", step: 5 },
};

export async function handleCallback(q: any) {
  const msg = q.message;
  if (!isAdminChat(q.from, msg?.chat)) return answerCallback(q, "این بخش فقط برای ادمین‌های ربات است.", true);
  const data = String(q.data || "");
  const [, action = "", arg = ""] = data.split(":");
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const view = () => rpc("admin_view");
  const id = Number(arg);
  if (action.startsWith("kb")) return kbCallback(q, data.split(":").slice(1));
  if (action === "au") return autoCallback(q, data.split(":").slice(2));
  if (action === "ch") return chatCallback(q, data.split(":").slice(2));
  if (action === "rb") return bankCallback(q, data.split(":").slice(2));
  if (action === "st") return stickerCallback(q, data.split(":").slice(2));
  if (action === "um") return unmuteCallback(q, data.split(":").slice(2));
  if (action === "un") return unansweredCallback(q, data.split(":").slice(2));
  if (action === "np") return notProblemCallback(q, id);

  switch (action) {
    case "p":
      await answerCallback(q);
      return edit(panelView(await view()));
    case "cat":
      await answerCallback(q);
      return edit(categoryView(arg, await rpc("extra_view").catch(() => ({}))));
    case "xt": {
      const cur = (await rpc("extra_view").catch(() => null)) || {};
      const key = ["insight", "triage", "welcome"].includes(arg) ? arg : "triage";
      const next = await rpc("extra_set", { [`p_${key}`]: !cur?.[key] }).catch(() => cur);
      resetTriageCaches();
      await answerCallback(q, next?.[key] ? "روشن شد ✅" : "خاموش شد ⏸");
      return edit(categoryView(key === "triage" ? "q" : key === "welcome" ? "c" : "m", next || {}));
    }
    case "hl":
      await answerCallback(q);
      return edit(healthView(await rpc("health_view")));
    case "hlc":
      await answerCallback(q, "🔍 دارم دسترسی‌ها رو بررسی می‌کنم…");
      await runHealth().catch((e) => console.error("ai health", String(e)));
      return edit(healthView(await rpc("health_view")));
    case "mp":
      await answerCallback(q);
      return edit(
        membersView(await rpc("insight_list", { p_offset: Math.max(0, id || 0), p_limit: 8 }), Math.max(0, id || 0)),
      );
    case "mv": {
      await answerCallback(q);
      const r = await rpc("insight_admin_get", { p_user: id }).catch(() => null);
      if (!r) return edit(membersView(await rpc("insight_list", { p_offset: 0, p_limit: 8 }), 0));
      return edit({
        text: clip(memberCardText(r), 4000),
        ...HTML,
        reply_markup: kb([[b("🔁 تحلیل دوباره از اول", `ai:mr:${id}`)], [b("« پرونده‌ها", "ai:mp:0")]]),
      });
    }
    case "mr":
      await rpc("insight_rescan", { p_user: id }).catch(() => null);
      await answerCallback(q, "🔁 تو صف تحلیل دوباره قرار گرفت (چند دقیقه)");
      return edit(membersView(await rpc("insight_list", { p_offset: 0, p_limit: 8 }), 0));
    case "tog": {
      const v = await view();
      await rpc("settings_update", { p_enabled: !v.settings?.enabled });
      await answerCallback(q, v.settings?.enabled ? "دستیار خاموش شد" : "دستیار روشن شد");
      return edit(panelView(await view()));
    }
    case "add":
    case "ap": {
      const provider = action === "ap" && (PROVIDER_IDS as string[]).includes(arg) ? (arg as ProviderId) : null;
      await rpc("session_set", { p_user: q.from.id, p_state: "await_key", p_provider: provider });
      await answerCallback(q);
      return edit(addView(provider));
    }
    case "cancel":
      await rpc("session_clear", { p_user: q.from.id }).catch(() => null);
      await answerCallback(q, "لغو شد");
      return edit(panelView(await view()));
    case "keys":
      await answerCallback(q);
      return edit(keysView(await view()));
    case "k":
      await answerCallback(q);
      return edit(keyView(await view(), id));
    case "ks": {
      const k = ((await view()).keys || []).find((x: any) => Number(x.id) === id);
      if (k) await rpc("key_set_status", { p_id: id, p_status: k.status === "paused" ? "active" : "paused" });
      await answerCallback(q, k?.status === "paused" ? "کلید فعال شد" : "کلید متوقف شد");
      return edit(keyView(await view(), id));
    }
    case "kt": {
      await answerCallback(q, "در حال تست کلید…");
      const k = await rpc("key_secret", { p_id: id });
      if (!k?.secret) return edit(keysView(await view()));
      const v = await validateKey(k.provider, k.secret);
      let note: string;
      if (v.ok) {
        await rpc("key_refresh", {
          p_id: id,
          p_models: v.models,
          p_cooldown_until: v.keyCooldown?.until || null,
          p_cooldown_reason: v.keyCooldown?.reason || null,
        });
        note = "✅ تست شد و مدل‌ها دوباره طبقه‌بندی شدن.";
      } else {
        const rejected = /رد شد/.test(v.error);
        await rpc("slot_result", {
          p_key: id,
          p_model: "",
          p_outcome: rejected ? "invalid" : "error",
          p_reason: `${rejected ? "auth" : "error"} · ${v.error}`.slice(0, 200),
        });
        note = `❌ ${esc(v.error)}`;
      }
      return edit(keyView(await view(), id, note));
    }
    case "kd": {
      await answerCallback(q);
      const k = ((await view()).keys || []).find((x: any) => Number(x.id) === id);
      if (!k) return edit(keysView(await view()));
      return edit({
        text: `🗑 کلید ${esc(keyName(k))} حذف بشه؟\nکلید از Vault هم پاک می‌شه و قابل برگشت نیست.`,
        ...HTML,
        reply_markup: kb([[b("✅ بله، حذف کن", `ai:kdy:${id}`), b("✖️ نه", `ai:k:${id}`)]]),
      });
    }
    case "kdy":
      await rpc("key_delete", { p_id: id });
      await answerCallback(q, "کلید حذف شد");
      return edit(keysView(await view()));
    case "help":
      await answerCallback(q);
      return edit(helpView());
    case "h":
      await answerCallback(q);
      return (PROVIDER_IDS as string[]).includes(arg) ? edit(guideView(arg as ProviderId)) : edit(helpView());
    case "set":
      await answerCallback(q);
      return edit(settingsView(await view()));
    case "u":
      await answerCallback(q);
      return edit(usageView(await view()));
    case "r": {
      const cur = Number((await view()).settings?.ai_reserve ?? 40);
      const next = await rpc("reserve_set", { p_value: arg === "-" ? cur - RESERVE_STEP : cur + RESERVE_STEP })
        .catch(() => null);
      await answerCallback(q, next === null ? "ذخیره نشد؛ دوباره امتحان کن." : `ذخیره‌ی گپ: ${faNum(next)}٪`);
      return edit(usageView(await view()));
    }
    case "su":
    case "sg":
    case "sf": {
      const st = STEPS[action[1]];
      const v = await view();
      const cur = Number(v.settings?.[st.field] || 0);
      await rpc("settings_update", { [st.param]: arg === "-" ? cur - st.step : cur + st.step });
      await answerCallback(q);
      return edit(settingsView(await view()));
    }
    default:
      return answerCallback(q);
  }
}
