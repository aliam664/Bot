// Things the assistant DOES in a chat turn (the model's "act" field, checked here):
//
//   game       starts a game for the member — wordle (length 3–9, twin / blitz / random /
//              ladder), quiz (topic + level), dooz, number, word, either, chain
//   show       the member's own view of: score (league week + their rank), daily, iq, photos,
//              guide, rank / mystats (dooz), medals
//   remind     «ساعت ۱۰ یادم بنداز …» / «۲۰ دقیقه دیگه …» → uhm_ai_reminders (the cron tick
//              tags the member when it is due, job.ts → runReminders)
//   reminders  the member's waiting reminders · cancel_reminders: one (n) or all (n = 0)
//   remember   «یادت باشه …» → one fact in the member's memory at once
//   nick       the friendly nickname they asked for (memory.ts safeNick)
//
// Games and views run exactly like the member typed the command: a synthetic update goes to
// the front of the webhook chain (uhm-wordle → uhm-group-fun → …) WITHOUT an update_id (so
// nothing records it) and with the bot's reply as its message (the command clean-up then
// removes that reply, never the member's message). Only whitelisted commands are built here —
// the model never writes a command itself.
import { forwardUpdate } from "../_shared/http.ts";
import { playerName } from "../_shared/text.ts";
import { rpc } from "./clients.ts";
import { safeNick } from "./memory.ts";
import { esc, faNum } from "./text.ts";

/** The front webhook of the bot (Telegram calls it first). */
export const FRONT = "uhm-wordle";

export type Act =
  | { type: "game"; game: string; len?: number; mode?: string; topic?: string; level?: string }
  | { type: "show"; what: string }
  | { type: "remind"; text: string; in_min?: number; at?: string }
  | { type: "reminders" }
  | { type: "cancel_reminders"; n: number }
  | { type: "remember"; fact: string }
  | { type: "nick"; nick: string };

export const GAMES = ["wordle", "quiz", "dooz", "number", "word", "either", "chain"] as const;
export const VIEWS = ["score", "daily", "iq", "photos", "guide", "rank", "mystats", "medals"] as const;
const WORDLE_MODES: Record<string, string> = { twin: "دوقلو", blitz: "سرعتی", random: "شانسی", ladder: "پلکانی" };
const LEVELS: Record<string, string> = {
  easy: "آسون",
  medium: "متوسط",
  hard: "سخت",
  "آسون": "آسون",
  "آسان": "آسون",
  "متوسط": "متوسط",
  "سخت": "سخت",
};

const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const persianWords = (s: unknown) =>
  String(s ?? "").replace(/[^\u0621-\u064A\u067E-\u06D3\u200c ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);

/** The model's "act" → a checked action (null: none / not allowed). */
export function parseAct(v: any): Act | null {
  if (!v || typeof v !== "object") return null;
  const type = String(v.type || "").toLowerCase();
  switch (type) {
    case "game": {
      const game = String(v.game || "").toLowerCase();
      if (!(GAMES as readonly string[]).includes(game)) return null;
      const len = Math.round(Number(v.len));
      const mode = String(v.mode || "").toLowerCase();
      return {
        type,
        game,
        ...(game === "wordle" && len >= 3 && len <= 9 ? { len } : {}),
        ...(game === "wordle" && WORDLE_MODES[mode] ? { mode } : {}),
        ...(game === "quiz" && persianWords(v.topic) ? { topic: persianWords(v.topic) } : {}),
        ...(game === "quiz" && LEVELS[String(v.level || "").toLowerCase()]
          ? { level: LEVELS[String(v.level).toLowerCase()] }
          : {}),
      };
    }
    case "show": {
      const what = String(v.what || "").toLowerCase();
      return (VIEWS as readonly string[]).includes(what) ? { type, what } : null;
    }
    case "remind": {
      const text = clean(v.text, 300);
      if (!text) return null;
      const inMin = Number(v.in_min);
      if (Number.isFinite(inMin) && inMin > 0) return { type, text, in_min: Math.round(inMin) };
      if (typeof v.at === "string" && v.at.trim()) return { type, text, at: v.at.trim().slice(0, 25) };
      return null;
    }
    case "reminders":
      return { type };
    case "cancel_reminders": {
      const n = Math.round(Number(v.n ?? 0));
      return { type, n: Number.isFinite(n) && n > 0 ? n : 0 };
    }
    case "remember": {
      const fact = clean(v.fact, 120);
      return fact ? { type, fact } : null;
    }
    case "nick": {
      if (v.nick === "" || v.nick === null) return { type, nick: "" };
      const nick = safeNick(v.nick);
      return nick ? { type, nick } : null;
    }
    default:
      return null;
  }
}

/** The text the member would have typed for a game / view. */
export function commandFor(a: Act): string | null {
  if (a.type === "show") return `/${a.what}`;
  if (a.type !== "game") return null;
  switch (a.game) {
    case "wordle":
      return a.mode === "ladder"
        ? "وردل پلکانی"
        : ["وردل", a.len ? String(a.len) : "", a.mode ? WORDLE_MODES[a.mode] : ""].filter(Boolean).join(" ");
    case "quiz":
      return ["/quiz", a.topic || "", a.level || ""].filter(Boolean).join(" ");
    default:
      return `/${a.game}`;
  }
}

/** Actions that change the reply (run BEFORE it is sent); games / views run after it. */
export const isPre = (a: Act) => a.type !== "game" && a.type !== "show";

// ─── time ────────────────────────────────────────────────────────────────────────────
/** Iran keeps +03:30 all year (no daylight saving since 2022). */
const TEHRAN_OFFSET_MIN = 210;

/** "YYYY-MM-DD" and "HH:MM" in Tehran (for the prompt). */
export function tehranStamp(d = new Date()): { date: string; time: string } {
  const t = new Date(d.getTime() + TEHRAN_OFFSET_MIN * 60_000).toISOString();
  return { date: t.slice(0, 10), time: t.slice(11, 16) };
}

/** When a reminder is due: in_min from now, or "YYYY-MM-DD HH:MM" Tehran (a time already
 * passed today → the same time tomorrow). null when unreadable. */
export function dueAt(a: { in_min?: number; at?: string }, now = new Date()): Date | null {
  if (a.in_min && a.in_min > 0) return new Date(now.getTime() + Math.min(a.in_min, 44_640) * 60_000);
  const raw = String(a.at || "").replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0)).trim();
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
  let y: number, mo: number, d: number, h: number, mi: number;
  if (m) {
    [y, mo, d, h, mi] = m.slice(1).map(Number);
  } else {
    m = raw.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const today = tehranStamp(now).date.split("-").map(Number);
    [y, mo, d] = today;
    [h, mi] = [Number(m[1]), Number(m[2])];
  }
  if (h > 23 || mi > 59 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let t = Date.UTC(y, mo - 1, d, h, mi) - TEHRAN_OFFSET_MIN * 60_000;
  if (t <= now.getTime() && t > now.getTime() - 86_400_000) t += 86_400_000;
  return new Date(t);
}

const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

/** "امروز ساعت ۲۲:۰۰" / "فردا ساعت ۸:۳۰" / "جمعه ۲۰ دسامبر ساعت ۱۰:۰۰" (Tehran). */
export function whenText(d: Date, now = new Date()): string {
  const local = (x: Date) => new Date(x.getTime() + TEHRAN_OFFSET_MIN * 60_000);
  const a = local(d), n = local(now);
  const day = (x: Date) => x.toISOString().slice(0, 10);
  const hm = `${a.getUTCHours()}:${String(a.getUTCMinutes()).padStart(2, "0")}`;
  const tomorrow = new Date(n.getTime() + 86_400_000);
  const label = day(a) === day(n)
    ? "امروز"
    : day(a) === day(tomorrow)
    ? "فردا"
    : `${WEEKDAYS[a.getUTCDay()]} ${
      new Intl.DateTimeFormat("fa-IR", { timeZone: "UTC", month: "long", day: "numeric" })
        .format(a)
    }`;
  return `${label} ساعت ${faNum(hm)}`;
}

// ─── running ─────────────────────────────────────────────────────────────────────────
const threadOf = (m: any) => (m.is_topic_message && m.message_thread_id ? Number(m.message_thread_id) : null);

/** A pre action → the line that replaces / follows the model's reply ("" = keep the reply). */
export async function runPre(m: any, a: Act, memoryOn = true): Promise<{ text: string; replace: boolean }> {
  const chat = Number(m.chat.id), user = Number(m.from.id);
  await rpc("note", { p_what: `act_${a.type}` }).catch(() => null);
  switch (a.type) {
    case "remind": {
      const due = dueAt(a);
      if (!due) {
        return {
          text: "⏰ زمان یادآوری رو نفهمیدم؛ مثلاً بگو «ساعت ۲۲ یادم بنداز …» یا «۲۰ دقیقه دیگه».",
          replace: true,
        };
      }
      const r = await rpc("remind_add", {
        p_chat: chat,
        p_thread: threadOf(m),
        p_user: user,
        p_name: playerName(m.from),
        p_body: a.text,
        p_due: due.toISOString(),
        p_message: m.message_id,
      }).catch(() => null);
      if (r?.ok) return { text: `⏰ ${whenText(due)} یادت می‌ندازم: «${a.text}»`, replace: false };
      const why: Record<string, string> = {
        off: "⏰ یادآوری فعلاً خاموشه (ادمین‌ها خاموشش کردن).",
        time: "⏰ یادآوری فقط از یه دقیقه بعد تا ۳۱ روز آینده می‌شه.",
        limit: "⏰ الان ۵ تا یادآوری در انتظار داری؛ اول یکی رو پاک کن («یادآوری‌هام»).",
      };
      return { text: why[r?.reason] || "⚠️ الان نتونستم یادآوری رو ثبت کنم؛ یه کم بعد دوباره بگو.", replace: true };
    }
    case "reminders": {
      const list: any[] = (await rpc("remind_list", { p_chat: chat, p_user: user }).catch(() => [])) || [];
      return { text: remindersText(list), replace: true };
    }
    case "cancel_reminders": {
      let id: number | null = null;
      if (a.n > 0) {
        const list: any[] = (await rpc("remind_list", { p_chat: chat, p_user: user }).catch(() => [])) || [];
        id = Number(list[a.n - 1]?.id) || null;
        if (!id) return { text: `⏰ یادآوری شماره‌ی ${faNum(a.n)} پیدا نشد.\n${remindersText(list)}`, replace: true };
      }
      const n = Number(await rpc("remind_cancel", { p_chat: chat, p_user: user, p_id: id }).catch(() => 0)) || 0;
      return {
        text: n ? `🗑 ${faNum(n)} یادآوری پاک شد.` : "⏰ یادآوری در انتظاری نداشتی.",
        replace: true,
      };
    }
    case "remember": {
      if (!memoryOn) return { text: "🧠 حافظه‌ی بلندمدتم فعلاً خاموشه.", replace: true };
      const ok = await rpc("memory_add", { p_user: user, p_name: playerName(m.from), p_fact: a.fact }).catch(() =>
        false
      );
      return ok ? { text: "", replace: false } : { text: "⚠️ الان نتونستم یادم بمونه؛ یه بار دیگه بگو.", replace: true };
    }
    case "nick": {
      if (!memoryOn) return { text: "", replace: false };
      await rpc("memory_nick", { p_user: user, p_name: playerName(m.from), p_nick: a.nick }).catch(() => null);
      return { text: "", replace: false };
    }
    default:
      return { text: "", replace: false };
  }
}

export function remindersText(list: any[]): string {
  if (!list.length) return "⏰ یادآوری در انتظاری نداری. مثلاً بگو «ساعت ۲۲ یادم بنداز بازی کنیم».";
  return `⏰ یادآوری‌هات:\n${
    list.map((r, i) => `${faNum(i + 1)}. ${whenText(new Date(r.due_at))} — ${clean(r.body, 80)}`).join("\n")
  }\nبرای پاک کردن بگو «یادآوری ۱ رو پاک کن» یا «همه‌ی یادآوری‌هامو پاک کن».`;
}

/**
 * A game / view: the member's command, as if they typed it, through the webhook chain. `asMessage`
 * = the bot's reply (the command clean-up removes it, never the member's message).
 */
export async function runPost(m: any, a: Act, asMessage: number): Promise<boolean> {
  const text = commandFor(a);
  if (!text || (a.type !== "game" && a.type !== "show")) return false;
  await rpc("note", { p_what: `act_${a.type}` }).catch(() => null);
  const update = {
    message: {
      message_id: asMessage,
      date: Math.floor(Date.now() / 1000),
      chat: m.chat,
      from: m.from,
      text,
      ...(m.is_topic_message && m.message_thread_id
        ? { is_topic_message: true, message_thread_id: m.message_thread_id }
        : {}),
    },
  };
  try {
    const r = await forwardUpdate(FRONT, update);
    await r.text().catch(() => "");
    return r.ok;
  } catch (e) {
    console.error("ai act failed", String(e));
    return false;
  }
}

// ─── the cron tick: due reminders ────────────────────────────────────────────────────
export function reminderText(r: any): string {
  const name = esc(String(r.name || "رفیق").slice(0, 40));
  return `⏰ <a href="tg://user?id=${Number(r.user_id)}">${name}</a> یادت باشه:\n<b>${esc(clean(r.body, 300))}</b>`;
}
