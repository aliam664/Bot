// Admin alerts: when a part of the bot fails, every bot admin (TELEGRAM_ADMIN_IDS) gets a private
// message — which part, what went wrong (secrets removed), where in the code, for whom, and
// that the bot could not answer — instead of the failure ending silently in the function log.
//
//   await reportError("uhm-wordle", "guess", e, { update });       // in a catch
//   await alertAdmins("uhm-ai-assistant", { part: "chat", error: "no model answered", told: true });
//
// Never throws, never alerts about itself. The same failure (function + part + error with the
// numbers taken out) is told at most once per cooldown (10 min by default) and at most 8
// messages go out in 10 minutes overall (uhm_alert_take); the repeats are counted and come in
// the next message or in the summary of the cron job (sendAlertDigest). Admins can mute all
// alerts for an hour / a day with the buttons under the message (uhm-ai-assistant, «ai:al:*»).
// Harmless Telegram answers (the user blocked the bot, a message already deleted …) are no
// failures and are never told.
import { ADMIN_IDS, BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "./env.ts";
import { serviceHeaders } from "./supabase.ts";
import { callTelegram } from "./telegram.ts";
import { faNum } from "./text.ts";
import { tehranDateTime } from "./time.ts";

/** Persian names of the functions (what the admin reads). */
export const PART_NAMES: Record<string, string> = {
  "uhm-wordle": "ورودی ربات و وردل",
  "uhm-group-fun": "بازی‌های گروهی",
  "uhm-ai-assistant": "دستیار هوشمند",
  "uhm-dooz-gateway": "دوز",
  "uhm-admin-dashboard": "داشبورد ادمین",
  "uhm-wordchain-service": "زنجیره‌ی کلمات",
  "uhm-analytics-gateway": "آمار",
  "uhm-telegram-booking": "رزرو",
  "uhm-group-cleanup": "پاک‌سازی پیام‌های گروه",
  "uhm-idle-cleanup": "پاک‌سازی بازی‌های رهاشده",
  "uhm-notification-worker": "اعلان‌ها",
  "uhm-rank-tags": "تگ رتبه‌ها",
  "uhm-panel": "پنل مینی‌اپ",
  telegram: "اتصال تلگرام (وب‌هوک)",
  cron: "کارهای زمان‌بندی‌شده",
};

/** Persian names of the parts (the raw name stays the key in the database). */
export const PART_LABELS: Record<string, string> = {
  webhook: "پیام‌های ورودی",
  job: "کار زمان‌بندی‌شده",
  tick: "تایمر بازی‌ها",
  background: "کار پس‌زمینه",
  chat: "گپ با ربات",
  question: "جواب سوال",
  "photo question": "سوال با عکس",
  "photo score": "نمره‌ی عکس",
  "photo board": "جدول عکس‌ها",
  "photo of the week": "عکس هفته",
  "photo rescore": "نمره‌دهی دوباره‌ی عکس‌ها",
  summary: "خلاصه‌ی گروه",
  faq: "مشکلات رایج (/faq)",
  "my setup": "سیستم من",
  "log check": "بررسی فایل لاگ",
  learn: "یاد دادن (/learn)",
  welcome: "خوش‌آمد اعضای تازه",
  "sticker record": "استیکرها",
  "sticker learning": "یادگیری استیکرها",
  "admin button": "دکمه‌های پنل ادمین",
  "private message": "پیام خصوصی ادمین",
  "auto answers": "جواب خودکار",
  "auto answers job": "جواب خودکار",
  "kb drafts": "پیش‌نویس دانشنامه",
  "knowledge base": "دانشنامه",
  "health check": "بررسی دسترسی‌های ربات",
  "weekly report": "گزارش هفتگی",
  "member insight": "پرونده‌ی اعضا",
  "unanswered clean": "سوال‌های بی‌جواب",
  "AI pool": "مدل‌های هوش مصنوعی",
  "AI keys": "کلیدهای هوش مصنوعی",
  "function crash": "از کار افتادن یک تابع",
  backlog: "صف پیام‌ها",
  guess: "حدس وردل",
  watch: "نگهبان هشدارها",
};

/** «جواب سوال» for "question"; «ارتباط با uhm-group-fun» for "call uhm-group-fun". */
export function partLabel(part: string): string {
  if (PART_LABELS[part]) return PART_LABELS[part];
  const call = part.match(/^call (.+)$/);
  if (call) return `ارتباط با ${PART_NAMES[call[1]] || call[1]}`;
  return part;
}

/** Default consequence line. */
export const NO_ANSWER = "ربات نتونست به این درخواست جواب بده.";

export interface AlertInfo {
  /** Which part of the function ("chat", "webhook", "job", "guess" …). */
  part: string;
  /** The error (an Error, a Telegram description, a short text) — the same error is one alert. */
  error?: unknown;
  /** More about this time (shown, but not part of "the same failure"). */
  detail?: string;
  /** The Telegram update it happened on (chat, member and text are taken from it). */
  update?: unknown;
  /** The message it happened on (when there is no whole update). */
  message?: any;
  /** The member was already told something went wrong. */
  told?: boolean;
  /** What it means for the members (default: the bot could not answer). */
  impact?: string;
  /** Minutes between two messages about the same failure (default 10). */
  cooldownMin?: number;
}

/** An error the function that threw it already told the admins about (callers stay quiet). */
export class ReportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportedError";
  }
}

/** Telegram / network answers that are no bug of the bot. */
const BENIGN = new RegExp(
  [
    "bot was blocked by the user",
    "user is deactivated",
    "query is too old",
    "query id is invalid",
    "message is not modified",
    "message to delete not found",
    "message can't be deleted",
    "message to edit not found",
    "bot can't initiate conversation",
    "bot was kicked",
    "chat not found",
    "have no rights to send",
    "not enough rights to send",
    "PEER_ID_INVALID",
    "USER_IS_BLOCKED",
  ].join("|"),
  "i",
);

export const isBenign = (text: string) => BENIGN.test(text);

/** Anything secret out: the bot token, our own secrets, provider keys, bearer tokens, JWTs. */
export function redactSecrets(text: string): string {
  let out = String(text ?? "");
  for (const s of [BOT_TOKEN, SERVICE_ROLE_KEY, JOB_SECRET, WEBHOOK_SECRET]) {
    if (s && s.length >= 8) out = out.split(s).join("***");
  }
  return out
    .replace(/bot\d{5,}:[\w-]{20,}/g, "bot***")
    .replace(/\d{6,}:AA[\w-]{20,}/g, "***")
    .replace(/AIza[\w-]{20,}/g, "***")
    .replace(/AQ\.[\w-]{20,}/g, "***")
    .replace(/gsk_[0-9A-Za-z]{20,}/g, "***")
    .replace(/sk-[\w-]{16,}/g, "***")
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g, "***")
    .replace(/(Bearer\s+)\S+/gi, "$1***")
    .replace(/([?&](?:key|token|secret|apikey|api_key)=)[^&\s"']+/gi, "$1***");
}

/** An error → one readable line. */
export function errorText(e: unknown): string {
  if (e instanceof Error) {
    const name = e.name && e.name !== "Error" && e.name !== "ReportedError" ? `${e.name}: ` : "";
    return `${name}${e.message || "خطای بدون متن"}`;
  }
  if (typeof e === "string") return e;
  if (e === undefined || e === null) return "خطای نامشخص";
  try {
    return JSON.stringify(e);
  } catch (_) {
    return String(e);
  }
}

/** The first place in our own code of an error's stack («uhm-wordle/guess.ts:45»). */
export function placeOf(e: unknown): string | null {
  const stack = e instanceof Error ? String(e.stack || "") : "";
  for (const line of stack.split("\n").slice(1)) {
    const m = line.match(/functions\/((?:_shared|uhm-[\w-]+)\/[\w./-]+\.ts):(\d+)/);
    if (m) return `${m[1]}:${m[2]}`;
  }
  return null;
}

/** The same failure on another message: numbers, ids and quotes do not make it a new one. */
export function alertKey(fn: string, part: string, error: string): string {
  const norm = error.toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/"[^"]*"|'[^']*'|«[^»]*»/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${fn}|${part}|${norm}`;
}

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** At most `max` characters, never half of an emoji. */
const cut = (s: unknown, max: number) => {
  const arr = [...String(s ?? "").replace(/\s+/g, " ").trim()];
  return arr.length > max ? arr.slice(0, max - 1).join("") + "…" : arr.join("");
};

interface Who {
  chat?: number;
  chatTitle?: string;
  chatType?: string;
  user?: number;
  name?: string;
  text?: string;
}

/** Chat, member and text of an update / a message. */
export function whoOf(update: any, message?: any): Who {
  const q = update?.callback_query;
  const m = message || update?.message || update?.edited_message || q?.message || null;
  const from = message?.from || update?.message?.from || update?.edited_message?.from || q?.from || null;
  const text = q?.data
    ? `دکمه: ${q.data}`
    : m?.text ?? m?.caption ?? (m?.photo ? "[عکس]" : m?.sticker ? "[استیکر]" : "");
  return {
    ...(m?.chat?.id ? { chat: Number(m.chat.id), chatTitle: m.chat.title || "", chatType: m.chat.type || "" } : {}),
    ...(from?.id ? { user: Number(from.id), name: [from.first_name, from.last_name].filter(Boolean).join(" ") } : {}),
    ...(text ? { text: String(text) } : {}),
  };
}

const BUTTONS = {
  inline_keyboard: [[
    { text: "🔕 ۱ ساعت بی‌صدا", callback_data: "ai:al:m:60" },
    { text: "🔕 ۲۴ ساعت", callback_data: "ai:al:m:1440" },
  ]],
};

/** The alert as the admins read it (HTML). */
export function alertText(
  fn: string,
  info: AlertInfo,
  error: string,
  place: string | null,
  who: Who,
  stats: { repeats?: number; total?: number } = {},
  now: number = Date.now(),
): string {
  const lines = [
    "🚨 <b>یه مشکل تو ربات پیش اومد</b>",
    "",
    `🧩 بخش: <b>${esc(PART_NAMES[fn] || fn)}</b> › ${esc(partLabel(info.part))}`,
    `❗️ خطا: <code>${esc(cut(error, 300))}</code>`,
  ];
  if (info.detail) lines.push(`🔎 جزئیات: <code>${esc(cut(redactSecrets(info.detail), 400))}</code>`);
  if (place) lines.push(`📍 کد: <code>${esc(place)}</code>`);
  if (who.user || who.chat) {
    const where = who.chat && who.chat < 0 ? `گروه ${esc(cut(who.chatTitle || who.chat, 40))}` : who.chat ? "پی‌وی" : "";
    const person = who.user ? `<a href="tg://user?id=${who.user}">${esc(cut(who.name || who.user, 30))}</a>` : "";
    lines.push(`👤 ${[person, where].filter(Boolean).join(" · ")}`);
  }
  if (who.text) lines.push(`💬 «${esc(cut(who.text, 90))}»`);
  if (stats.repeats && stats.repeats > 0) {
    lines.push(`🔁 از هشدار قبلی ${faNum(stats.repeats)} بار دیگه هم تکرار شده (کل: ${faNum(stats.total || 0)})`);
  }
  lines.push("", `⚠️ ${esc(info.impact || NO_ANSWER)}`);
  if (info.told) lines.push("🙋 به کاربر گفته شد که یه مشکلی پیش اومده.");
  lines.push(`🕒 ${tehranDateTime(now)}`);
  return lines.join("\n");
}

/** Last message per failure when the database cannot count (fallback; per worker). */
const memory = new Map<string, number>();
/** Only for tests: forget the fallback counting. */
export function resetAlertMemory() {
  memory.clear();
}

/** One rpc without the function's own client (which may be the broken part). */
async function rpc(name: string, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: serviceHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error(`database ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** A private message to every admin (HTML); true when at least one got it. */
export async function sendToAdmins(text: string, reply_markup: unknown = BUTTONS): Promise<boolean> {
  let sent = false;
  for (const id of ADMIN_IDS) {
    try {
      const { data } = await callTelegram("sendMessage", {
        chat_id: Number(id),
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(reply_markup ? { reply_markup } : {}),
      });
      if (data?.ok) sent = true;
    } catch (_) { /* an admin who never started the bot / Telegram down: nothing more to do */ }
  }
  return sent;
}

let busy = 0;

/** Tells the admins about a failure (deduplicated). True when a message went out. */
export async function alertAdmins(fn: string, info: AlertInfo): Promise<boolean> {
  if (!ADMIN_IDS.length || busy > 3) return false;
  if (info.error instanceof ReportedError) return false;
  busy++;
  try {
    const error = redactSecrets(errorText(info.error ?? "خطای نامشخص"));
    if (isBenign(error)) return false;
    const place = placeOf(info.error);
    const who = whoOf(info.update, info.message);
    const key = alertKey(fn, info.part, error);
    const cooldown = Math.round((info.cooldownMin ?? 10) * 60);
    let take: any = null;
    try {
      take = await rpc("uhm_alert_take", {
        p_key: key,
        p_fn: fn,
        p_part: info.part,
        p_error: cut(error, 600),
        p_place: place,
        p_cooldown: cooldown,
      });
    } catch (_) { /* the database may be the broken part: counted here instead */ }
    if (typeof take?.send !== "boolean") {
      const last = memory.get(key) || 0;
      if (Date.now() - last < cooldown * 1000) return false;
      memory.set(key, Date.now());
      take = { send: true };
    }
    if (!take.send) return false;
    return await sendToAdmins(
      alertText(fn, info, error, place, who, { repeats: Number(take.repeats) || 0, total: Number(take.total) || 0 }),
    );
  } catch (_) {
    return false;
  } finally {
    busy--;
  }
}

/** Shortcut for a catch block (the caller keeps its own log line). */
export function reportError(
  fn: string,
  part: string,
  error: unknown,
  extra: Omit<AlertInfo, "part" | "error"> = {},
): Promise<boolean> {
  return alertAdmins(fn, { part, error, ...extra });
}

/**
 * Another function of the chain did not answer properly. Its own 500 means it already told the
 * admins; anything else (a timeout, a boot error, a worker limit, no connection) it could not.
 */
export function reportDownstream(
  fn: string,
  slug: string,
  failure: { status?: number; error?: unknown },
  extra: Omit<AlertInfo, "part" | "error"> = {},
): Promise<boolean> {
  if (failure.status === 500 || failure.error instanceof ReportedError) return Promise.resolve(false);
  const what = failure.status
    ? `${slug} جواب HTTP ${failure.status} داد${
      failure.status === 546 ? " (سقف CPU/حافظه)" : failure.status === 504 ? " (زمانش تموم شد)" : ""
    }`
    : `${slug} در دسترس نیست: ${errorText(failure.error)}`;
  return alertAdmins(fn, { part: `call ${slug}`, error: what, ...extra });
}

/** The summary of the failures that kept coming after their alert (cron). */
export async function sendAlertDigest(now: number = Date.now()): Promise<number> {
  let rows: any[] = [];
  try {
    rows = (await rpc("uhm_alert_digest", {})) || [];
  } catch (_) {
    return 0;
  }
  if (!Array.isArray(rows) || !rows.length) return 0;
  const lines = rows.slice(0, 10).map((r) =>
    `• <b>${esc(PART_NAMES[r.fn] || r.fn)}</b> › ${esc(partLabel(String(r.part || "")))}: <code>${
      esc(cut(r.error, 120))
    }</code> — ` +
    `${faNum(Number(r.count) || 0)} بار دیگه (آخرین: ${tehranDateTime(r.last_at || now)})`
  );
  await sendToAdmins(
    ["🔁 <b>این مشکل‌ها بعد از هشدار قبلی هم تکرار شدن:</b>", "", ...lines, "", `🕒 ${tehranDateTime(now)}`].join(
      "\n",
    ),
  );
  return rows.length;
}

/** «🔕» buttons: mute every alert for `minutes` (0 = back on). */
export async function muteAlerts(minutes: number): Promise<string | null> {
  try {
    const r = await rpc("uhm_alert_mute", { p_minutes: Math.max(0, Math.round(minutes)) });
    return r?.muted_until ? String(r.muted_until) : null;
  } catch (_) {
    return null;
  }
}

/** pg_net answers where a function crashed before it could tell (timeouts, worker limits). */
export async function checkCronFailures(): Promise<number> {
  let rows: any[] = [];
  try {
    rows = (await rpc("uhm_alert_http_failures", {})) || [];
  } catch (_) {
    return 0;
  }
  if (!Array.isArray(rows)) return 0;
  for (const r of rows) {
    const what = r.timed_out
      ? "زمانش تموم شد (timeout)"
      : r.error
      ? String(r.error)
      : `HTTP ${r.status}${r.body ? `: ${String(r.body).slice(0, 120)}` : ""}`;
    await alertAdmins("cron", {
      part: "function crash",
      error: `${what}${Number(r.count) > 1 ? ` ×${r.count}` : ""}`,
      impact: "یکی از کارهای زمان‌بندی‌شده (تایمر بازی‌ها، پاک‌سازی، دستیار …) انجام نشد.",
      cooldownMin: 30,
    });
  }
  return rows.length;
}

/** Telegram cannot deliver updates to the bot (getWebhookInfo): the whole bot is silent. */
export async function checkWebhook(now: number = Date.now()): Promise<boolean> {
  try {
    const { data } = await callTelegram("getWebhookInfo", {});
    const info = data?.result;
    if (!info) return false;
    const lastError = Number(info.last_error_date || 0) * 1000;
    const pending = Number(info.pending_update_count || 0);
    if (lastError && now - lastError < 3 * 60_000) {
      return await alertAdmins("telegram", {
        part: "webhook",
        error: String(info.last_error_message || "delivery failed"),
        detail: `${faNum(pending)} پیام در صف`,
        impact: "تلگرام نمی‌تونه پیام‌ها رو به ربات برسونه؛ ربات فعلاً به هیچ پیامی جواب نمی‌ده.",
        cooldownMin: 30,
      });
    }
    if (pending >= 100) {
      return await alertAdmins("telegram", {
        part: "backlog",
        error: `${faNum(pending)} پیام تو صف تلگرام مونده`,
        impact: "پیام‌ها پشت سر هم مونده‌ن و ربات با تأخیر جواب می‌ده.",
        cooldownMin: 30,
      });
    }
  } catch (_) { /* Telegram unreachable from here: next minute */ }
  return false;
}
