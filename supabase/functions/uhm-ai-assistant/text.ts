// Text helpers of uhm-ai-assistant.
import { enDigits, faNum } from "../_shared/text.ts";

export { faNum };

/**
 * At most `max` characters of `s`, never cut inside a character: fancy-font names
 * (𝑫𝒂𝒓𝒌…), emoji and flags are two UTF-16 units each, and half of one makes Telegram
 * reject the whole message. Cuts on whole graphemes (emoji + modifiers stay together).
 */
export function clip(s: unknown, max: number): string {
  const str = wellFormed(String(s ?? ""));
  if (str.length <= max) return str;
  let out = "";
  for (const { segment } of graphemes.segment(str)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out;
}
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Lone surrogates (half characters) → U+FFFD, so Telegram never rejects the text. */
export const wellFormed = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/** HTML escape for Telegram parse_mode HTML. */
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Normal form of a question for the answer cache: Persian letters, no diacritics or
 * half-spaces, latin digits, no punctuation, single spaces, lower case.
 */
export function normalizeQuestion(q: string): string {
  return enDigits(String(q || ""))
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ة]/g, "ه")
    .replace(/[أإٱ]/g, "ا")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // harakat, tatweel
    .replace(/[\u200c\u200d\u200e\u200f]/g, "")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "…x7Qa" — the only part of a key ever shown. */
export const keyHint = (secret: string) => secret.replace(/\s+/g, "").slice(-4);

/** Removes anything that looks like a provider key from a text (for logs / stored errors). */
export function redact(text: string, secret = ""): string {
  let out = String(text || "");
  for (const part of secret.split(/[:\s]+/).filter((p) => p.length >= 12)) out = out.split(part).join("***");
  return out
    .replace(/AIza[0-9A-Za-z_\-]{20,}/g, "***")
    .replace(/gsk_[0-9A-Za-z]{20,}/g, "***")
    .replace(/sk-or-[0-9A-Za-z\-]{20,}/g, "***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***");
}

/** Model output → plain Telegram text (no markdown, no reasoning blocks, bounded length). */
export function cleanAnswer(raw: string, max: number): string {
  let t = String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\r/g, "")
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const stop = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". "), cut.lastIndexOf("۔"));
    t = (stop > max * 0.6 ? cut.slice(0, stop + 1) : cut).trim() + " …";
  }
  return t;
}

/** "۱۰:۳۰" (Tehran) with "فردا" / date when the instant is not today. */
export function tehranTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const part = (x: Date, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tehran", ...o }).format(x);
  const hm = part(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const day = (x: Date) => part(x, { year: "numeric", month: "2-digit", day: "2-digit" });
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const prefix = day(d) === day(now) ? "" : day(d) === day(tomorrow) ? "فردا " : `${faNum(day(d))} `;
  return prefix + faNum(hm);
}
