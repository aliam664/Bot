// Reply bank («🗂 حافظه‌ی جواب‌ها»): the bot keeps its good chat replies together with the
// sentence they answered, and answers from them when the AI can not (limits / tokens used up,
// every model failing, an unusable answer).
//
//   keep     after a chat reply went out: only a general one (bankable) — no action, no
//            behaviour label, no card answer, no personal fact / time / number / link, no
//            context-only message («آره», «اینو», a reply to a game board), not a repeat. The
//            member's name / nickname becomes «{name}» (the next member gets theirs).
//   match    the sentence is normalised (bankNorm: Arabic letters, ZWNJ, repeated letters,
//            punctuation, emoji and the bot's tag ignored): the same sentence, an almost
//            identical one (letter-pair similarity, stricter for short ones), or one with the
//            same meaning (Gemini embedding of the sentence — its own free quota, so it still
//            works when chat's limits are used up; the cron embeds the bank in batches).
//   answer   among the best matches: the script the member writes in (Finglish / Persian),
//            not what the bot just said, the least recently used — variety, not a parrot.
//   canned   nothing in the bank: a short greeting / thanks / bye / laugh … still gets a
//            friendly ready answer (cannedReply) instead of "try again".
import { BOT_USERNAME } from "../_shared/bot.ts";
import { rpc } from "./clients.ts";
import { embed } from "./embed.ts";
import { isRude } from "./moderation.ts";

/** «{name}» in a kept answer: the member it is said to. */
export const NAME_SLOT = "{name}";

const MENTION = new RegExp(`@${BOT_USERNAME}(?!\\w)`, "gi");
const ARABIC: Record<string, string> = {
  "ي": "ی",
  "ى": "ی",
  "ئ": "ی",
  "ك": "ک",
  "ة": "ه",
  "ۀ": "ه",
  "أ": "ا",
  "إ": "ا",
  "آ": "ا",
  "ؤ": "و",
};
const DIGITS: Record<string, string> = Object.fromEntries(
  [..."۰۱۲۳۴۵۶۷۸۹"].map((d, i) => [d, String(i)]).concat([..."٠١٢٣٤٥٦٧٨٩"].map((d, i) => [d, String(i)])),
);

/**
 * The sentence as the bank compares it: «سلاااام، خوبی؟؟ 😍» → "سلام خوبی",
 * «می‌خوام» = «میخوام», «كيه» = «کیه», «Salaaam» → "salam". Emoji alone stay (a «😂» is a sentence too).
 */
export function bankNorm(text: string): string {
  let s = String(text || "").replace(MENTION, " ").normalize("NFC").toLowerCase();
  s = s.replace(/[يىئكةۀأإآؤ]/g, (c) => ARABIC[c] || c).replace(/[۰-۹٠-٩]/g, (d) => DIGITS[d] || d);
  s = s.replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "").replace(/\u200c/g, "");
  const letters = s.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/(\p{L})\1+/gu, "$1").replace(/\s+/g, " ").trim();
  if (letters) return letters.slice(0, 300);
  const emoji = [...s.matchAll(/\p{Extended_Pictographic}/gu)].map((x) => x[0]);
  return [...new Set(emoji)].join("").slice(0, 60);
}

/** Words for the candidate search (the database's array overlap). */
export const bankWords = (norm: string): string[] =>
  [...new Set(norm.split(" ").filter((w) => w.length >= 2))].slice(0, 30);

const pairs = (s: string) => {
  const out = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) {
    const p = t.slice(i, i + 2);
    out.set(p, (out.get(p) || 0) + 1);
  }
  return out;
};

/** Letter-pair (Dice) similarity of two normalised sentences, 0..1. */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const pa = pairs(a), pb = pairs(b);
  let both = 0, total = 0;
  for (const [p, n] of pa) {
    both += Math.min(n, pb.get(p) || 0);
    total += n;
  }
  for (const n of pb.values()) total += n;
  return total ? (2 * both) / total : 0;
}

/** How close a kept sentence must be (short ones must be the very same: «سلام» ≠ «سلامتی»). */
export function minSimilarity(norm: string): number {
  const n = norm.replace(/ /g, "").length;
  if (n <= 6) return 1;
  if (n <= 15) return 0.86;
  return 0.78;
}
/** Same meaning by the embedding alone / together with some shared letters. */
export const MEANING_ALONE = 0.9;
export const MEANING_WITH_LETTERS = 0.85;

/** How well a kept sentence answers this one (0 = not at all). */
export function matchScore(norm: string, cand: { norm: string; sim?: number | null }): number {
  const letters = similarity(norm, cand.norm);
  let score = letters >= minSimilarity(norm) ? letters : 0;
  const sim = Number(cand.sim);
  if (Number.isFinite(sim) && sim > 0) {
    if (sim >= MEANING_ALONE || (sim >= MEANING_WITH_LETTERS && letters >= 0.35)) score = Math.max(score, sim);
  }
  return score;
}

// ─── what is kept ────────────────────────────────────────────────────────────────────
/** A message that only means something after the previous one («آره», «چرا؟», «اینو»…). */
const CONTEXT_ONLY =
  /^(?:آره|اره|آرع|نه|نع|نخیر|باشه|باشع|اوکی|اوکیه|ok|okay|اوک|خب|خوب|چرا|چی|چیو|کی|کجا|کجاش|چطور|چجوری|همین|همینه|اون|این|اینو|اونو|اینم|اونم|منظورت|یعنی|مثلا|پس|ولی|اما|بعدش|دیگه|بعد|yes|no|why|what|ye|na|are|kheili|خیلی)(?:\s|$)/iu;
/** Points at something outside the message. */
const POINTS_AWAY =
  /(?:^|\s)(?:اینو|اونو|اینا|اونا|همینو|بالایی|بالا رو|پیام\s*بالا|این\s*عکس|این\s*پیام|این\s*جدول|اون\s*پیام|جوابش|ایشون|ایشالا اون)(?:\s|$)/u;
/** About the member themself / the bot's memory of them. */
const PERSONAL =
  /یادت|یادمه|یادم\s*هست|منو\s*می\s*?شناسی|من\s*کی\s*ام|من\s*کیم|اسمم|اسم\s*من|سیستمم|سیستم\s*من|گرافیکم|کارت\s*گرافیکم|رتبه\s*?(?:ام|م)|امتیازم|امتیاز\s*من|نمره\s*?(?:ام|م)\b|چند\s*سالمه|کجا\s*زندگی/u;
/** Time, numbers, links, tags and memory talk make an answer true only once. */
const ONCE_ONLY =
  /یادمه|یادم\s*هست|یادته|ساعت\s*\d|امروز|دیروز|فردا|امشب|دیشب|پریروز|این\s*هفته|هفته\s*بعد|الان\s*ساعت|\d{2,}|[۰-۹]{2,}|https?:|t\.me|@\w|<|>/iu;

export interface KeepInput {
  /** What the member said (the merged texts of the turn). */
  prompt: string;
  reply: string;
  route: string;
  mod: string;
  act: unknown;
  /** The member said the same thing before (the reply is about the repeat). */
  again: number;
  /** The turn replied to a message that is not part of this chat (a game board, a member…). */
  quotedOther: boolean;
  /** Special instructions went into the prompt (a setup question, «send a photo» …). */
  notes: number;
  /** Cards were used (a technical answer: the knowledge base keeps those). */
  cards: number;
}

/** Is this reply worth keeping for anyone who says the same? */
export function bankable(k: KeepInput): boolean {
  if (k.mod !== "none" || k.act || k.again || k.quotedOther || k.notes || k.cards) return false;
  if (k.route !== "chat" && k.route !== "bot") return false;
  const prompt = String(k.prompt || "").replace(MENTION, " ").replace(/\s+/g, " ").trim();
  const reply = String(k.reply || "").trim();
  if (!prompt || prompt.startsWith("[استیکر") || prompt.length > 200) return false;
  if (reply.length < 2 || reply.length > 600) return false;
  const norm = bankNorm(prompt);
  const words = norm.split(" ").filter(Boolean).length;
  if (!norm || words > 20) return false;
  if (words <= 3 && CONTEXT_ONLY.test(norm)) return false;
  if (POINTS_AWAY.test(prompt) || PERSONAL.test(prompt) || isRude(prompt)) return false;
  if (ONCE_ONLY.test(reply) || PERSONAL.test(reply)) return false;
  return true;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The member's own name / nickname in the answer → «{name}». */
export function withNameSlot(reply: string, names: (string | null | undefined)[]): string {
  let out = reply;
  for (
    const n of names.map((x) => String(x || "").trim()).filter((x) => x.length >= 2).sort((a, b) => b.length - a.length)
  ) {
    out = out.replace(new RegExp(`(^|[^\\p{L}])${escapeRe(n)}(?=$|[^\\p{L}])`, "gu"), `$1${NAME_SLOT}`);
  }
  return out;
}

/** «{name}» → the member's nickname / first name («رفیق» without one). */
export const fillName = (answer: string, name: string | null | undefined) =>
  answer.split(NAME_SLOT).join(String(name || "").trim() || "رفیق");

export interface KeepContext {
  chat: number;
  user: number;
  finglish: boolean;
  names: (string | null | undefined)[];
}

/** Keeps a reply (after it went out). Never throws. */
export async function keepReply(k: KeepInput, c: KeepContext): Promise<boolean> {
  try {
    if (!bankable(k)) return false;
    const norm = bankNorm(k.prompt);
    const r = await rpc("bank_add", {
      p_norm: norm,
      p_words: bankWords(norm),
      p_prompt: String(k.prompt).replace(MENTION, " ").replace(/\s+/g, " ").trim().slice(0, 300),
      p_answer: withNameSlot(String(k.reply).trim(), c.names),
      p_route: k.route,
      p_finglish: c.finglish,
      p_chat: c.chat,
      p_user: c.user,
    });
    return !!r?.ok;
  } catch (e) {
    console.error("ai bank keep", String(e));
    return false;
  }
}

// ─── answering from the bank ─────────────────────────────────────────────────────────
export interface BankItem {
  id: number;
  norm: string;
  answer: string;
  finglish?: boolean;
  used?: number;
  used_at?: string | null;
  sim?: number | null;
}

/** The answer to give among the candidates, or null (none close enough). */
export function pickAnswer(
  norm: string,
  items: BankItem[],
  o: { finglish: boolean; name?: string | null; avoid?: string[]; random?: () => number } = { finglish: false },
): (BankItem & { score: number }) | null {
  // never what the bot has just said to this member
  const avoid = (o.avoid || []).map(bankNorm).filter(Boolean);
  const said = (it: BankItem) => {
    const a = bankNorm(fillName(it.answer, o.name));
    return avoid.some((x) => similarity(a, x) >= 0.9);
  };
  const scored = items.map((it) => ({ ...it, score: matchScore(norm, it) })).filter((it) => it.score > 0 && !said(it));
  if (!scored.length) return null;
  const top = Math.max(...scored.map((x) => x.score));
  let pool = scored.filter((x) => x.score >= top - 0.03);
  const script = pool.filter((x) => !!x.finglish === o.finglish);
  if (script.length) pool = script;
  const at = (x: BankItem) => (x.used_at ? Date.parse(x.used_at) || 0 : 0);
  pool.sort((a, b) => at(a) - at(b) || (Number(a.used) || 0) - (Number(b.used) || 0));
  // the least recently used few, one of them at random
  const few = pool.slice(0, Math.min(3, pool.length));
  return few[Math.floor((o.random || Math.random)() * few.length)] || null;
}

// Ready answers when nothing in the bank fits (short messages only).
interface Canned {
  re: RegExp;
  fa: string[];
  en: string[];
}
const CANNED: Canned[] = [
  {
    re: /^(?:خ{2,}|ه{3,}|کخ+|😂|🤣|😆|😅|😁|lol|haha+|hah+|kh{2,}|x{2,}d?)$/iu,
    fa: ["😄😄", "خنده‌ت قشنگه 😂", "😂 دمت گرم"],
    en: ["😄😄", "khandat ghashange 😂"],
  },
  {
    re:
      /(?:^|\s)(?:مرسی|مرسیی|ممنون|ممنونم|مچکرم|متشکرم|سپاس|دمت\s*گرم|دستت\s*درد\s*نکنه|مخلصم|مرسی\s*داداش|merci|mersi|mamnon|mamnoon|thanks|thank\s*you|thx|tnx|damet\s*garm)(?:\s|$)/iu,
    fa: [`خواهش می‌کنم ${NAME_SLOT} 🌹`, "قربونت، کاری داشتی بگو 😊", "فدات 😎"],
    en: [`khahesh mikonam ${NAME_SLOT} 🌹`, "ghorbunet, kari dashti begu 😊"],
  },
  {
    re:
      /(?:^|\s)(?:خداحافظ|خدافظ|خدانگهدار|بای|بای\s*بای|شب\s*بخیر|شبت\s*بخیر|شب\s*خوش|bye|khodafez|khodahafez|shab\s*bekheir|shab\s*bekheyr|good\s*night)(?:\s|$)/iu,
    fa: [`خدانگهدار ${NAME_SLOT} 👋`, "شبت خوش 🌙 مراقب خودت باش", "فعلاً رفیق، زود برگرد 😎"],
    en: [`khodanegahdar ${NAME_SLOT} 👋`, "shabet khosh 🌙"],
  },
  {
    re:
      /(?:^|\s)(?:خوبی|خوبین|خوبید|چطوری|چطورین|چطورید|چه\s*خبر|چخبر|حالت\s*چطوره|احوالت|khobi|khubi|chetori|che\s*khabar|chekhabar|how\s*are\s*you|wassup|sup)(?:\s|$)/iu,
    fa: ["خوبم مرسی 😊 تو چطوری؟", "توپ توپم! تو چه خبر؟ 😎", `قربونت ${NAME_SLOT}، خوبم 🙂 تو خوبی؟`],
    en: ["khobam merci 😊 to chetori?", "toop toopam! to che khabar? 😎"],
  },
  {
    re:
      /^(?:سلام|سلامم|سلام\s*علیکم|سلام\s*بچه\s*ها|درود|هلو|های|hi|hello|hey|salam|slm|dorood|سلام\s*داداش|سلام\s*رفیق|سلام\s*ربات)$/iu,
    fa: [`سلام ${NAME_SLOT}! 👋 جانم؟`, "سلام رفیق 😎 چه خبر؟", `درود ${NAME_SLOT}! بگو ببینم 🙂`],
    en: [`salam ${NAME_SLOT}! 👋 jaanam?`, "salam refigh 😎 che khabar?"],
  },
  {
    re:
      /(?:^|\s)(?:عاشقتم|دوستت\s*دارم|دوست\s*دارم|گلی|نوکرتم|مخلصیم|قربونت|عزیزی|ایول|ای\s*ول|دمت\s*گرم|باحالی|aashegham|asheghetam|dooset\s*daram|eyval)(?:\s|$)/iu,
    fa: [`تو هم گلی ${NAME_SLOT} 🌹`, "مخلصیم رفیق ❤️", "ای ول، انرژیت عالیه 😎"],
    en: [`to ham goli ${NAME_SLOT} 🌹`, "mokhlesim refigh ❤️"],
  },
  {
    re:
      /(?:کی\s*هستی|تو\s*کی\s*ای|تو\s*کی\s*هستی|اسمت\s*چیه|چی\s*هستی|تو\s*چی\s*هستی|ربات\s*کیه|who\s*are\s*you|to\s*ki\s*hasti)/iu,
    fa: ["من دستیار گروه UHMـم 🤖 بازی، جدول، راهنما… هر چی لازم داری بگو! راهنما: /guide"],
    en: ["man dastyar-e goroohe UHM-am 🤖 bazi, jadval, rahnama… rahnama: /guide"],
  },
  {
    re: /(?:حوصلم|حوصله\s*ام|حوصلم\s*سر|بیکارم|بی\s*حوصله|بازی\s*کنیم|یه\s*بازی|حوصله\s*ندارم|bored|hoselam)/iu,
    fa: ["بیا یه دست بازی کنیم! 🎮 /wordle یا /quiz رو بزن", "یه وردل بزنیم؟ /wordle 😎"],
    en: ["bia ye dast bazi konim! 🎮 /wordle ya /quiz"],
  },
];

/** A friendly ready answer for a short everyday message, or null. */
export function cannedReply(text: string, o: { finglish: boolean; name?: string | null; random?: () => number }) {
  const norm = bankNorm(text);
  const raw = String(text || "").replace(MENTION, " ").trim();
  if (!norm || norm.split(" ").length > 4 || isRude(raw)) return null;
  const hit = CANNED.find((c) => c.re.test(norm) || c.re.test(raw));
  if (!hit) return null;
  const list = o.finglish ? hit.en : hit.fa;
  const pick = list[Math.floor((o.random || Math.random)() * list.length)] || list[0];
  return fillName(pick, o.name);
}

export interface Fallback {
  text: string;
  kind: "bank" | "canned";
  id?: number;
  /** The kept sentence it answered (for the admins' alert). */
  matched?: string;
}

/** What to say when no AI model could answer: a kept answer, a ready one, or null. Never throws. */
export async function fallbackReply(
  text: string,
  o: { finglish: boolean; name?: string | null; avoid?: string[]; embedMs?: number },
): Promise<Fallback | null> {
  try {
    const norm = bankNorm(text);
    if (norm && !isRude(text)) {
      // the meaning needs a few letters (short ones must match exactly anyway)
      const vec = norm.replace(/ /g, "").length >= 8
        ? await embed([String(text).replace(MENTION, " ").trim()], o.embedMs ?? 2500).catch(() => null)
        : null;
      const found = await rpc("bank_find", {
        p_norm: norm,
        p_words: bankWords(norm),
        p_vec: vec?.vectors?.[0] ?? null,
        p_model: vec?.model ?? null,
      }).catch(() => null);
      const items: BankItem[] = Array.isArray(found?.items) ? found.items : [];
      const best = found?.on === false
        ? null
        : pickAnswer(norm, items, { finglish: o.finglish, name: o.name, avoid: o.avoid });
      if (best) {
        await rpc("bank_use", { p_id: best.id }).catch(() => null);
        return { text: fillName(best.answer, o.name), kind: "bank", id: best.id, matched: best.norm };
      }
    }
    const canned = cannedReply(text, o);
    return canned ? { text: canned, kind: "canned" } : null;
  } catch (e) {
    console.error("ai bank fallback", String(e));
    return null;
  }
}

/** Cron: vectors for the new sentences of the bank. Returns how many were stored. */
export async function embedPendingBank(max = 100): Promise<number> {
  const todo: { id: number; prompt: string }[] = (await rpc("bank_emb_todo", { p_limit: max })) || [];
  if (!todo.length) return 0;
  const r = await embed(todo.map((x) => x.prompt), 20_000);
  if (!r) {
    await rpc("kb_emb_fail", { p_minutes: 30 }).catch(() => null);
    return 0;
  }
  const items = todo.map((x, i) => ({ id: x.id, v: r.vectors[i] }));
  return Number(await rpc("bank_emb_set", { p_model: r.model, p_items: items })) || 0;
}
