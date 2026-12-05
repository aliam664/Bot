// Topic / level picker for /quiz. Topics mirror content/quiz/*.json (checked by
// tests/unit/quiz_topics_test.ts); questions live in public.uhm_fun_bank with
// payload.category / payload.level (scripts/build_quiz_bank.py).
//
// Callback data (all under the "fun:" prefix routed to funCallback):
//   fun:qm                 open the topic menu as a new message (from a finished card)
//   fun:qb                 back to the topic menu (edits the menu message)
//   fun:qt:<topic|all>     topic chosen → level menu (edits the menu message)
//   fun:ql:<topic|all>:<level|any>  start from the menu (the menu message is removed)
//   fun:qa:<topic|all>:<level|any>  "play again" on a finished card (card is kept)
import { button, keyboard } from "../../_shared/keyboard.ts";

export const QUIZ_TOPICS = [
  { slug: "general", title: "اطلاعات عمومی", emoji: "🧠", aliases: ["عمومی", "اطلاعات"] },
  { slug: "science", title: "علم و طبیعت", emoji: "🔬", aliases: ["علم", "علوم", "طبیعت", "علمی"] },
  { slug: "geography", title: "جغرافیا", emoji: "🌍", aliases: ["جغرافی"] },
  { slug: "history", title: "تاریخ", emoji: "📜", aliases: ["تاریخی"] },
  { slug: "sports", title: "ورزش", emoji: "⚽", aliases: ["ورزشی", "فوتبال"] },
  { slug: "animals", title: "حیوانات", emoji: "🐾", aliases: ["حیوان", "جانوران", "جانور"] },
  { slug: "tech", title: "فناوری و کامپیوتر", emoji: "💻", aliases: ["فناوری", "کامپیوتر", "تکنولوژی", "رایانه"] },
  { slug: "iran_culture", title: "ادبیات و فرهنگ ایران", emoji: "📚", aliases: ["ادبیات", "فرهنگ", "شعر"] },
] as const;

export const QUIZ_LEVELS = [
  { slug: "easy", title: "آسون", emoji: "🟢", aliases: ["آسان", "ساده", "راحت"] },
  { slug: "medium", title: "متوسط", emoji: "🟡", aliases: ["معمولی", "متوسطه"] },
  { slug: "hard", title: "سخت", emoji: "🔴", aliases: ["دشوار", "حرفه‌ای"] },
] as const;

export type QuizFilter = { category?: string; level?: string };

export const quizTopic = (slug?: string | null) => QUIZ_TOPICS.find((t) => t.slug === slug);
export const quizLevel = (slug?: string | null) => QUIZ_LEVELS.find((l) => l.slug === slug);

/** "all" / "any" (or anything unknown) → undefined = no filter. */
export function quizFilter(topic?: string, level?: string): QuizFilter {
  return { category: quizTopic(topic)?.slug, level: quizLevel(level)?.slug };
}

const norm = (s: string) => s.replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\u200c/g, "").trim().toLowerCase();

function findWord<T extends { slug: string; title: string; aliases: readonly string[] }>(
  list: readonly T[],
  words: string[],
): T | undefined {
  for (const item of list) {
    const names = [item.slug, item.title, ...item.aliases].map(norm);
    if (words.some((w) => names.includes(w))) return item;
  }
  // Multi-word titles ("فناوری و کامپیوتر") typed in full.
  const joined = words.join(" ");
  return list.find((item) => joined.includes(norm(item.title)));
}

/** "/quiz تاریخ سخت" → { category: "history", level: "hard" }. */
export function parseQuizArgs(rest: string): QuizFilter {
  const words = norm(rest).split(/\s+/).filter(Boolean);
  if (!words.length) return {};
  return { category: findWord(QUIZ_TOPICS, words)?.slug, level: findWord(QUIZ_LEVELS, words)?.slug };
}

/** Short tag for a quiz card header, e.g. "📜 تاریخ · 🔴 سخت" ("" when unknown). */
export function quizTag(category?: string | null, level?: string | null): string {
  const t = quizTopic(category);
  const l = quizLevel(level);
  return [t && `${t.emoji} ${t.title}`, l && `${l.emoji} ${l.title}`].filter(Boolean).join(" · ");
}

const HEAD = "UHM | کوییز";
const LINE = "━━━━━━━━━━━━━━";

export function quizTopicMenu() {
  const rows: any[][] = [];
  for (let i = 0; i < QUIZ_TOPICS.length; i += 2) {
    rows.push(QUIZ_TOPICS.slice(i, i + 2).map((t) => button(`${t.emoji} ${t.title}`, `fun:qt:${t.slug}`)));
  }
  rows.push([button("🎲 همهٔ موضوع‌ها", "fun:qt:all")]);
  return {
    text: `${HEAD}\n${LINE}\n\n📚 موضوع سوال‌ها رو انتخاب کن:\n\n` +
      `هر موضوع سه سطح داره: 🟢 آسون · 🟡 متوسط · 🔴 سخت`,
    reply_markup: keyboard(rows),
  };
}

export function quizLevelMenu(topic: string) {
  const t = quizTopic(topic);
  const slug = t?.slug || "all";
  const label = t ? `${t.emoji} ${t.title}` : "🎲 همهٔ موضوع‌ها";
  return {
    text: `${HEAD} · ${label}\n${LINE}\n\nسطح سختی رو انتخاب کن:`,
    reply_markup: keyboard([
      QUIZ_LEVELS.map((l) => button(`${l.emoji} ${l.title}`, `fun:ql:${slug}:${l.slug}`)),
      [button("🎲 فرقی نداره", `fun:ql:${slug}:any`)],
      [button("↩️ برگشت به موضوع‌ها", "fun:qb")],
    ]),
  };
}

/** Is this message one of the picker menus (not a quiz card)? */
export const isQuizMenu = (text: unknown) =>
  typeof text === "string" && text.startsWith(HEAD) && (text.includes("موضوع سوال‌ها") || text.includes("سطح سختی"));
