// The 4-digit code card (live board, finished round with the Code IQ result) and the /iq "best brains" board.
import { button, keyboard } from "../../_shared/keyboard.ts";
import { faNum, oneLine } from "../../_shared/text.ts";
import { feedbackSquares } from "../config.ts";
import type { Analysis, Move, RoundSummary } from "./code_iq.ts";

/** Brain-rating titles, "from a spark to Khwarizmi" (the father of the algorithm). */
export const IQ_TIERS = [
  { min: 2000, icon: "💎", name: "خوارزمی" },
  { min: 1850, icon: "🧠", name: "نابغه" },
  { min: 1700, icon: "🦉", name: "فرزانه" },
  { min: 1550, icon: "🕵️", name: "کارآگاه" },
  { min: 1400, icon: "🔍", name: "ردیاب" },
  { min: 1250, icon: "🧩", name: "معماگشا" },
  { min: 1100, icon: "🔑", name: "کلیدیاب" },
  { min: -Infinity, icon: "✨", name: "جرقه" },
];
export const tierOf = (rating: number) => IQ_TIERS.find((t) => rating >= t.min)!;
/** Rated rounds before a rating counts as established. */
export const PROVISIONAL = 5;

const LRM = "\u200E";
const HEAD = "UHM | 🔐 کد ۴ رقمی";
const RULE = "━━━━━━━━━━━━━━";
const spaced = (digits: unknown) => faNum(String(digits ?? "").split("").join(" "));
const signed = (n: number) => (n > 0 ? `+${faNum(n)}` : n < 0 ? `−${faNum(-n)}` : "±۰");
const nameOf = (x: unknown) => oneLine(x || "بازیکن", 40);
const MARK: Record<string, string> = { brilliant: " 💎", deduction: " 🧠", great: " ✨" };

/** One guess line; LRM keeps squares and digits left-to-right next to Persian names. */
function guessLine(x: any, m?: Move | null) {
  return `${LRM}${feedbackSquares(x.squares)}  ${spaced(x.digits)}  ·  ${nameOf(x.name)}${m ? MARK[m.mark] || "" : ""}`;
}

/** Marks for the guesses on the card (analysis moves are aligned with the round's guesses). */
const movesOf = (g: any): (Move | null)[] => (g.iq?.live as Analysis | undefined)?.moves ?? [];

function remainingLine(n: number) {
  if (n <= 1) return "🧩 فقط ۱ کد ممکن مونده — کی استنتاجش می‌کنه؟ 🧠";
  if (n <= 5) return `🧩 فقط ${faNum(n)} کد ممکن مونده!`;
  return `🧩 ${faNum(n)} کد هنوز ممکنه`;
}

function boardLines(a: Analysis) {
  const out: string[] = [];
  const { present, absent, fixed } = a.board;
  if (present.length) out.push(`✅ هست: ${faNum(present.join(" "))}`);
  if (absent.length) out.push(`❌ نیست: ${faNum(absent.join(" "))}`);
  if (fixed.some((d) => d !== null)) {
    out.push(`${LRM}📍 ${fixed.map((d) => (d === null ? "▫️" : faNum(d))).join(" ")}  ·  جای قطعی`);
  }
  return out;
}

function openText(g: any, goldTag: string, mult: number) {
  const gs: any[] = Array.isArray(g.guesses) ? g.guesses : [];
  const a = g.iq?.live as Analysis | undefined;
  if (gs.length === 0) {
    return `${HEAD}${goldTag}\n${RULE}\n\n` +
      `یه کد ۴ رقمی مخفی شد (۰۰۰۰ تا ۹۹۹۹ · رقم تکراری هم داریم).\n` +
      `همین‌جا تو گروه یه عدد ۴ رقمی بفرست؛ ریپلای لازم نیست.\n\n` +
      `🟩 رقم و جای درست · 🟨 رقم درست، جای اشتباه · ⬜ نیست\n\n` +
      `🏆 پیدا کردن کد +${faNum(6 * mult)} امتیاز\n` +
      `🧠 با استدلال حلش کنی جایزه و «ریتینگ هوش» می‌گیری — با شانس نه! (/iq)`;
  }
  const moves = movesOf(g);
  const shown = gs.slice(-9);
  const offset = gs.length - shown.length;
  let text = `${HEAD}${goldTag}\n${RULE}\n` +
    `🔎 ${faNum(gs.length)} حدس${a ? ` · ${remainingLine(a.remaining)}` : ""}\n`;
  const board = a ? boardLines(a) : [];
  if (board.length) text += `\n${board.join("\n")}\n`;
  if (g.best_guess && !shown.some((x) => x.digits === g.best_guess.digits && x.name === g.best_guess.name)) {
    text += `\n📌 بهترین سرنخ:\n${guessLine(g.best_guess)}\n`;
  }
  text += `\n🕘 آخرین حدس‌ها:\n` + shown.map((x, i) => guessLine(x, moves[offset + i])).join("\n");
  text += `\n\n✍️ یه عدد ۴ رقمی بفرست · 🟩 جای درست · 🟨 جای اشتباه`;
  return text;
}

const WIN_TEXT = (s: RoundSummary["win"] & object, bonus?: number) => {
  const plus = bonus ? ` (+${faNum(bonus)})` : "";
  switch (s.kind) {
    case "deduction":
      return bonus ? `🧠 استنتاج کامل! فقط همین یه کد ممکن مونده بود${plus}` : "🧩 با حذف همهٔ احتمال‌ها پیدا شد";
    case "smart":
      return `🎯 هوش و کمی شانس — از بین ${faNum(s.before)} کد ممکن${plus}`;
    case "semi":
      return `🎲 نیمه‌شانسی — از بین ${faNum(s.before)} کد ممکن`;
    default:
      return `🍀 برد شانسی — ۱ از ${faNum(s.before)}!`;
  }
};

function ratingLines(rated: any) {
  const ps: any[] = Array.isArray(rated?.players) ? [...rated.players] : [];
  if (!ps.length) return [];
  ps.sort((x, y) => Number(y.new) - Number(x.new));
  const lines = ps.slice(0, 6).map((p) => {
    const t = tierOf(Number(p.new));
    const before = tierOf(Number(p.old));
    const prov = Number(p.rounds) < PROVISIONAL ? " (موقت)" : "";
    const change = p.delta === null || p.delta === undefined ? "بدون تغییر" : signed(Number(p.delta));
    const up = t.min > before.min ? ` ⬆️ ${t.name} شد!` : t.min < before.min ? ` ⬇️ ${t.name}` : "";
    return `${t.icon} ${nameOf(p.name)}  ${faNum(p.new)} (${change})${prov}${up}`;
  });
  const out = ["📈 ریتینگ هوش", ...lines];
  if (rated.crown?.name) out.push(`👑 شاه‌کلید گروه: ${nameOf(rated.crown.name)} (${faNum(rated.crown.rating)})`);
  return out;
}

function finishedText(g: any, goldTag: string, mult: number, noteBlock: string) {
  const gs: any[] = Array.isArray(g.guesses) ? g.guesses : [];
  const moves = movesOf(g);
  const shown = gs.slice(-6);
  const offset = gs.length - shown.length;
  let text = `${HEAD}${goldTag}\n${RULE}\n\n`;
  if (shown.length) text += shown.map((x, i) => guessLine(x, moves[offset + i])).join("\n") + "\n\n";
  if (!g.winner_name) {
    const a = g.iq?.live as Analysis | undefined;
    text += `⌛️ مهلت تموم شد · کد مخفی ${faNum(g.answer || "----")} بود.`;
    if (a && gs.length) text += `\n🧩 آخرش ${faNum(a.remaining)} کد هنوز ممکن بود.`;
    return text + noteBlock;
  }
  const sum = g.iq?.summary as RoundSummary | undefined;
  const rated = g.iq?.rated;
  const bonuses: any[] = Array.isArray(rated?.bonuses) ? rated.bonuses : [];
  const bonusOf = (key: string) => bonuses.find((b) => b.key === key);
  text += `🔓 کد: ${faNum(g.answer)} · با ${faNum(gs.length)} حدس\n🏆 برنده: ${g.winner_name} (+${faNum(6 * mult)})`;
  if (sum?.win) {
    const b = bonusOf(sum.win.kind === "deduction" ? "deduction" : "smart_solve");
    text += `\n${WIN_TEXT(sum.win, b ? Number(b.pts) : undefined)}`;
  }
  const clue = bonusOf("clue_master");
  if (clue) text += `\n🤝 سرنخ‌ساز: ${nameOf(clue.name)} (+${faNum(clue.pts)})`;
  const sharers = (sum?.players ?? []).filter((p) => p.share > 0);
  if (sharers.length >= 2) {
    text += `\n📊 سهم سرنخ‌ها: ${sharers.slice(0, 4).map((p) => `${nameOf(p.name)} ${faNum(p.share)}٪`).join(" · ")}`;
  }
  if (sum?.best) text += `\n💎 حرکت برتر: ${nameOf(sum.best.name)} · ${faNum(sum.best.digits)}`;
  const rl = ratingLines(rated);
  if (rl.length) text += `\n\n${rl.join("\n")}`;
  return text + noteBlock;
}

/** Text of the number card; `goldTag` / `noteBlock` come from funView. */
export function numberText(g: any, goldTag: string, mult: number, noteBlock: string) {
  return g.state === "open" ? openText(g, goldTag, mult) : finishedText(g, goldTag, mult, noteBlock);
}

// ─── /iq ──────────────────────────────────────────────────────────────────────────────
export const IQ_BOARD_HEAD = "UHM | 🧠 ذهن‌های برتر کد";

export function iqBoardView(data: any) {
  const leaders: any[] = Array.isArray(data?.leaders) ? data.leaders : [];
  let text = `${IQ_BOARD_HEAD}\n${RULE}\nریتینگ هوش فقط کیفیت فکر رو می‌سنجه، نه شانس رو.\n`;
  const crown = data?.crown;
  const star = data?.week_star;
  if (crown?.name || star?.name) text += "\n";
  if (crown?.name) text += `👑 شاه‌کلید: ${nameOf(crown.name)} · ${faNum(crown.rating)}\n`;
  if (star?.name) text += `🌟 ذهن هفته: ${nameOf(star.name)} (${signed(Number(star.gain))})\n`;
  if (!leaders.length) {
    text += "\nهنوز هیچ دست کدی ریتینگ نگرفته — با /number اولین ذهن گروه باش!";
  } else {
    text += "\n" + leaders.map((p, i) => {
      const t = tierOf(Number(p.rating));
      const medal = ["🥇", "🥈", "🥉"][i] || `${faNum(i + 1)}.`;
      const prov = Number(p.rounds) < PROVISIONAL ? " (موقت)" : "";
      const extras = [
        `${faNum(p.rounds)} دست`,
        `دقت ${faNum(p.accuracy)}٪`,
        Number(p.deductions) ? `🧠 ${faNum(p.deductions)}` : "",
        Number(p.brilliant) ? `💎 ${faNum(p.brilliant)}` : "",
      ].filter(Boolean).join(" · ");
      return `${medal} ${t.icon} ${nameOf(p.name)} — ${faNum(p.rating)} · ${t.name}${prov}\n      ${extras}`;
    }).join("\n");
  }
  const me = data?.me;
  if (me) {
    const t = tierOf(Number(me.rating));
    const next = [...IQ_TIERS].reverse().find((x) => x.min > Number(me.rating));
    const prov = Number(me.rounds) < PROVISIONAL
      ? ` · ${faNum(PROVISIONAL - Number(me.rounds))} دست دیگه تا ریتینگ قطعی`
      : "";
    text += `\n\n📍 تو: رتبهٔ ${faNum(me.rank)} · ${t.icon} ${t.name} ${faNum(me.rating)}${prov}` +
      (next ? `\n⏫ ${faNum(next.min - Number(me.rating))} امتیاز تا ${next.icon} ${next.name}` : "");
  }
  text += `\n\n🎖 ${[...IQ_TIERS].reverse().map((t) => `${t.icon} ${t.name}`).join(" ← ")}` +
    `\n🧠 استنتاج · 💎 حرکت درخشان · دقت = میانگین کیفیت تصمیم‌ها`;
  const reply_markup = keyboard([[
    button("🔐 یه کد جدید", "fun:again:number"),
    button("لیگ این هفته 🏆", "fun:score:week"),
  ]]);
  return { text, reply_markup };
}
