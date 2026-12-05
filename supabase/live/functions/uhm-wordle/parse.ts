// Parsing of /wordle arguments and group commands.
import { norm } from "./text.ts";

// guesses: any single Persian word of 3–9 letters during an open round
export const WORD_RE =
  /^[\u0621-\u063a\u0641-\u064a\u064b-\u065f\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u06c0\u0629\u200c\u200d]{3,30}$/u;

export type Parsed = { act: "start" | "stop" | "top" | "help" | "custom"; mode?: string; len?: number | null };
export function parseWordle(argRaw: string, slash: boolean): Parsed | null {
  const a = norm(argRaw);
  if (!a) return { act: "start", mode: "classic", len: 5 };
  if (/^(توقف|استاپ|stop|پایان|بستن|بس)$/i.test(a)) return { act: "stop" };
  if (/^(برترین ?ها|برترین|top|جدول|رتبه ?بندی|رتبه ها|لیگ)$/i.test(a)) return { act: "top" };
  if (/^(راهنما|help|قوانین|آموزش)$/i.test(a)) return { act: "help" };
  if (/^(من|my|custom|کلمه ی? ?من)$/i.test(a)) return { act: "custom" };
  if (/^(پلکانی|پله ای|پله|نردبان|نردبانی|ladder)$/i.test(a)) return { act: "start", mode: "ladder", len: null };
  const num = a.match(/(?:^|\s)(\d)(?:\s|$)/);
  const n = num ? Number(num[1]) : null;
  if (n !== null && (n < 3 || n > 9)) return slash ? { act: "help" } : null;
  const rest = a.replace(/(?:^|\s)\d(?:\s|$)/, " ").replace(/حرفی|حرف/g, " ").replace(/\s+/g, " ").trim();
  if (!rest) return { act: "start", mode: "classic", len: n ?? 5 };
  if (/^(دوقلو|دو قلو|twin|جفت)$/i.test(rest)) return { act: "start", mode: "twin", len: n ?? 5 };
  if (/^(سرعتی|سریع|blitz|speed)$/i.test(rest)) return { act: "start", mode: "blitz", len: n ?? 5 };
  if (/^(شانسی|تصادفی|random)$/i.test(rest)) {
    return { act: "start", mode: "classic", len: n ?? 4 + Math.floor(Math.random() * 4) };
  }
  return slash ? { act: "help" } : null;
}
export function parseGroupCommand(
  text: string,
): { kind: "wordle"; p: Parsed } | { kind: "guide"; pin: boolean } | null {
  const raw = String(text || "").trim();
  const sl = raw.match(/^\/wordle(?:@UHM009_BOT)?(?:\s+([\s\S]*))?$/i);
  if (sl) {
    const p = parseWordle(sl[1] || "", true);
    return p ? { kind: "wordle", p } : null;
  }
  if (/^\/(guide|help)(?:@UHM009_BOT)?(?:\s|$)/i.test(raw)) return { kind: "guide", pin: false };
  if (/^\/pin(?:@UHM009_BOT)?(?:\s|$)/i.test(raw)) return { kind: "guide", pin: true };
  if (raw.length > 40 || raw.startsWith("/")) return null;
  if (/^(پین\s+راهنما|پین\s+بازی)$/u.test(raw)) return { kind: "guide", pin: true };
  if (/^(راهنمای\s+بازی|راهنمای\s+ربات)$/u.test(raw)) return { kind: "guide", pin: false };
  const t = norm(raw);
  const fw = t.match(/^وردل(?:\s+(.*))?$/);
  if (fw) {
    const p = parseWordle(fw[1] || "", false);
    return p ? { kind: "wordle", p } : null;
  }
  if (/^کلمه ?ی? ?من$/.test(t) || /^کلمهی من$/.test(t)) return { kind: "wordle", p: { act: "custom" } };
  if (/^(توقف|بستن|پایان) وردل$/.test(t)) return { kind: "wordle", p: { act: "stop" } };
  if (/^(برترین ?های? وردل|جدول وردل|لیگ وردل)$/.test(t)) return { kind: "wordle", p: { act: "top" } };
  if (/^(راهنمای وردل|قوانین وردل|وردل چیه)$/.test(t)) return { kind: "wordle", p: { act: "help" } };
  return null;
}
