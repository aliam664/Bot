// Automatic answers — the cheap rules (no I/O): does a message ask something, is it a
// "give me the pack" request (ready answer), and who is it addressed to.
//
// The database queues messages with a coarser superset of these rules
// (uhm_ai_auto_signal); tests/db/ai_auto_db_test.ts checks that nothing accepted here is
// missed there.
import { normalizeQuestion } from "./text.ts";

/** Persian words have no \b: a match must not start inside another word (suffixes are fine). */
const words = (list: string[]) => new RegExp(`(?<![\\u0600-\\u06FF\\w])(?:${list.join("|")})`, "iu");

/** Question words (on normalised text: no half-spaces, Persian letters, lower case). */
export const QUESTION = words([
  "چطور",
  "چجوری",
  "چه\\s*جوری",
  "چگونه",
  "چرا",
  "کجا",
  "کدوم",
  "کدام",
  "چیه",
  "چیست",
  "چی(?![\\u0600-\\u06FF])",
  "چیکار",
  "چکار",
  "چند",
  "چقدر",
  "آیا",
  "میشه",
  "میتونم",
  "میتونید",
  "میتونین",
  "یعنی\\s*چی",
  "how\\b",
  "why\\b",
  "what\\b",
  "where\\b",
  "which\\b",
]);

/** Something does not work. */
export const PROBLEM = words([
  "نمی(?:شه|شد|کنه|کرد|ده|داد|اد|آد|ره|رفت|زنه|گیره|خونه|بینه|اره|یاد|تونم|چرخه)",
  "کار\\s*نمی",
  "ارور",
  "error",
  "خطا",
  "کرش",
  "crash",
  "هنگ",
  "فریز",
  "freeze",
  "لگ(?![\\u0600-\\u06FF])",
  "lag\\b",
  "مشکل",
  "باگ",
  "bug",
  "خراب",
  "قطع",
  "برعکس",
  "سیاه",
  "تاریک",
  "پرید",
]);

/** Asking for something (a file, a link, help). */
export const REQUEST = words([
  "بده(?![\\u0600-\\u06FF])",
  "بدید",
  "بدین",
  "بدی(?![\\u0600-\\u06FF])",
  "بفرست",
  "بزار",
  "بذار",
  "لینک",
  "link",
  "دانلود",
  "download",
  "میخوام",
  "میخواستم",
  "میخوایم",
  "لازم\\s*دارم",
  "دارید",
  "دارین",
  "داری(?![\\u0600-\\u06FF])",
  "داره\\s*(?:کسی)?",
  "آموزش",
  "اموزش",
  "نصب",
  "بریزم",
  "بزنم",
  "کمک",
  "help\\b",
  "درست\\s*کن",
]);

/**
 * Wants to get / install something — the gate of the ready answers (a bare «؟» or «میشه»
 * is not enough: «از تو پیور میشه رفلکشن بالا برد؟» asks about settings, not for Pure).
 */
export const GET = words([
  "بده(?![\\u0600-\\u06FF])",
  "بدید",
  "بدین",
  "بدی(?![\\u0600-\\u06FF])",
  "میدی(?:د|ن)?(?![\\u0600-\\u06FF])",
  "بفرست",
  "بزار",
  "بذار",
  "لینک",
  "link",
  "دانلود",
  "download",
  "میخوام",
  "میخواستم",
  "میخوایم",
  "لازم\\s*دارم",
  "دارید",
  "دارین",
  "داری(?![\\u0600-\\u06FF])",
  "کسی\\s*داره",
  "آموزش",
  "اموزش",
  "نصب",
  "بریز(?:م|ید|ین)?(?![\\u0600-\\u06FF])",
  "کمک",
  "help\\b",
  "درست\\s*کن(?![\\u0600-\\u06FF])",
  "کجا",
  "کدوم",
  "کدام",
  "بگیرم",
  "گیر\\s*بیارم",
  "یاد\\s*بده",
]);

/** «چطوری … نصب کنم» — how to get it running. */
export const HOWTO = words(["چطور", "چجوری", "چه\\s*جوری", "چگونه", "how\\b"]);
export const ACTION = words(["نصب", "فعال", "بریز", "بزن", "دانلود", "بگیر", "بیار", "اجرا", "install"]);

/** «گرافیکم زشته» — wants it better (short messages only: long ones describe a problem). */
export const WANT = words(["زشت", "افتضاح"]);
const WANT_MAX = 40;

/** Already done («زدم», «نصب کردم») — then it is a problem report, not a request. */
export const DONE = words(["کردم", "زدم", "ریختم", "گذاشتم", "نصب\\s*شد", "دانلود\\s*شد"]);

/** Removed before the topic words are matched: «کارت گرافیک» is hardware, not a graphics pack. */
export const MASK = /(?:کارت\s*گرافیک(?:ی|م|ت|ش)?|گرافیک\s*کارت|graphics?\s*card|gpu)/giu;

const MARK = /[?؟]/;

/** Does the message ask / report a problem / request something? */
export function askSignal(raw: string): boolean {
  if (MARK.test(raw)) return true;
  const t = normalizeQuestion(raw);
  return QUESTION.test(t) || PROBLEM.test(t) || REQUEST.test(t);
}

export interface QuickTopic {
  id: number;
  slug: string;
  title: string;
  words: string[];
  exclude: string[];
  answer: string;
  card_id?: number | null;
  enabled: boolean;
  prio?: number;
  cooldown_min?: number;
  uses?: number;
}

/** Longest normalised message a ready answer is matched in (long ones are detailed problems). */
export const QUICK_MAX_CHARS = 160;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Phrases → one regex (normalised, spaces optional), or null when the list is empty. */
export function phraseRegex(list: string[]): RegExp | null {
  const parts = (list || []).map((p) => normalizeQuestion(p)).filter(Boolean)
    .map((p) => p.split(" ").map(escape).join("\\s*"));
  return parts.length ? words(parts) : null;
}

export type QuickMiss = "long" | "joke" | "problem" | "done" | "plan" | "no_request" | "no_topic";

/**
 * Says what they are about to do themselves, not a request: «میرم یه شات با dlss بگیرم بیام»,
 * «برم عکس بگیرم», «الان اسکرین می‌گیرم».
 */
export const PLAN = new RegExp(
  [
    "(?<![\\u0600-\\u06FF])(?:میرم|بزار\\s*برم|بذار\\s*برم)(?![\\u0600-\\u06FF])",
    "(?:شات|اسکرین|اسکرین\\s*شات|عکس|فیلم|ویدیو|ریپلی|replay|screenshot)\\s*(?:\\S+\\s*){0,3}(?:بگیرم|میگیرم|بگیرم\\s*بیام)",
  ].join("|"),
  "iu",
);

/** «بیا ترافیکو درست کن😂» is a joke, not a request. */
const JOKE = /[😂🤣😹😆😅]/u;

/** Does a short message ask to get / install something (no topic yet)? */
export function quickGate(raw: string): QuickMiss | null {
  const t = normalizeQuestion(raw);
  if (!t || t.length > QUICK_MAX_CHARS) return "long";
  if (JOKE.test(raw)) return "joke";
  if (PROBLEM.test(t)) return "problem";
  if (DONE.test(t)) return "done";
  if (PLAN.test(t)) return "plan";
  const get = GET.test(t) || (HOWTO.test(t) && ACTION.test(t)) || (WANT.test(t) && t.length <= WANT_MAX);
  return get ? null : "no_request";
}

/** The ready answer for a message, or why there is none. */
export function quickMatch(raw: string, topics: QuickTopic[]): { topic: QuickTopic } | { miss: QuickMiss } {
  const miss = quickGate(raw);
  if (miss) return { miss };
  const t = normalizeQuestion(raw);
  const masked = t.replace(MASK, " ");
  const sorted = [...(topics || [])].filter((q) => q.enabled)
    .sort((a, b) => Number(a.prio ?? 50) - Number(b.prio ?? 50) || a.id - b.id);
  for (const q of sorted) {
    if (!phraseRegex(q.words)?.test(masked)) continue;
    if (phraseRegex(q.exclude)?.test(t)) continue;
    return { topic: q };
  }
  return { miss: "no_topic" };
}

export const quickTopic = (raw: string, topics: QuickTopic[]): QuickTopic | null => {
  const r = quickMatch(raw, topics);
  return "topic" in r ? r.topic : null;
};

/** Does the text tag one of these usernames (without «@»)? */
export function mentionsAny(raw: string, usernames: string[]): boolean {
  const names = (usernames || []).map((u) => String(u || "").replace(/^@/, "")).filter((u) => /^\w{3,64}$/.test(u));
  if (!names.length) return false;
  return new RegExp(`@(?:${names.join("|")})(?!\\w)`, "i").test(raw);
}

/** Phrases typed by an admin («پک، پک گرافیکی، v8») → a clean list. */
export function parsePhrases(text: string, max = 40): string[] {
  const out: string[] = [];
  for (const p of String(text || "").split(/[,،\n]+/)) {
    const v = p.replace(/\s+/g, " ").trim().slice(0, 60);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/** t.me link of a group message (supergroups only). */
export function messageLink(chat: number, message: number): string {
  const id = String(chat).replace(/^-100/, "");
  return /^\d+$/.test(id) && String(chat).startsWith("-100") ? `https://t.me/c/${id}/${message}` : "";
}
