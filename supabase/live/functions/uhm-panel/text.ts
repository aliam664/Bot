// Persian texts and formatting of the admin panel (Telegram side).

export { PANEL_URL } from "../_shared/keyboard.ts";

export const GAME_NAMES: Record<string, string> = {
  all: "همه‌ی بازی‌ها",
  wordle: "وردل",
  quiz: "کوییز",
  number: "کد عددی",
  word: "حدس کلمه",
  either: "دوراهی",
  dooz: "دوز",
  duel: "دوئل",
  race: "مسابقه کلمات",
  chain: "زنجیره",
};
export const gameName = (g: string | null | undefined) => GAME_NAMES[g || ""] || g || "";

const nf = new Intl.NumberFormat("fa-IR");
export const fa = (n: unknown) => nf.format(Number(n) || 0);
export const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + fa(Math.abs(n));

const pdate = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { day: "numeric", month: "long", timeZone: "Asia/Tehran" });
export const weekRange = (startIso: string) => {
  const s = new Date(startIso).getTime();
  return `${pdate.format(new Date(s))} تا ${pdate.format(new Date(s + 6 * 864e5))}`;
};

/** "YYYY-MM-DD" of an instant in Tehran (Iran has no DST since 2022: UTC+3:30). */
export const tehranDate = (iso: string) => new Date(new Date(iso).getTime() + 3.5 * 3600e3).toISOString().slice(0, 10);

/** Text that replaces the message of a game an admin closed. */
export const CLOSED_TEXT = "⏹ این بازی توسط مدیریت بسته شد.";

export const DEFAULT_WARNING =
  "سلام 👋\nیک یادآوری دوستانه از طرف مدیران گروه: لطفاً در بازی‌ها قوانین را رعایت کن تا برای همه منصفانه و خوش بگذرد. 🙏";

export const warningText = (custom: string) =>
  custom.trim() ? `⚠️ پیام مدیران گروه:\n\n${custom.trim().slice(0, 600)}` : DEFAULT_WARNING;

/** Draft of the weekly winners post (admins can edit it before sending). */
export function winnersText(rows: any[], startIso: string): string {
  const medal = ["🥇", "🥈", "🥉"];
  if (!rows.length) {
    return `🏆 لیگ هفته (${weekRange(startIso)})\n\nاین هفته کسی امتیاز نگرفت. هفته‌ی جدید شروع شده؛ بزن بریم! 🔥`;
  }
  const top = rows.slice(0, 3).map((r, i) => `${medal[i]} ${r.name} — ${fa(r.total)} امتیاز`);
  const rest = rows.slice(3, 10).map((r) => `${fa(r.rank)}. ${r.name} (${fa(r.total)})`);
  return [
    `🏆 برنده‌های لیگ هفته`,
    `🗓 ${weekRange(startIso)}`,
    "",
    ...top,
    ...(rest.length ? ["", "👏 بقیه‌ی ده نفر اول:", ...rest] : []),
    "",
    `تبریک به همه! 🎉 لیگ هفته‌ی جدید از همین الان شروع شده — /score`,
  ].join("\n");
}

export function alertText(a: any): string {
  const d = a.detail || {};
  const who = a.user_name || a.user_id;
  if (a.kind === "fast_quiz") {
    return `🚨 جواب مشکوک\n👤 ${who}\n🧠 کوییز — جواب درست در ${fa(d.secs)} ثانیه\n❓ ${d.prompt || ""}`;
  }
  if (a.kind === "fast_number") {
    return `🚨 جواب مشکوک\n👤 ${who}\n🔢 کد عددی — با ${fa(d.guesses)} حدس در ${fa(d.secs)} ثانیه`;
  }
  return `🚨 هشدار ${a.kind}\n👤 ${who}`;
}

/** One-line summary of a sensitive admin action (sent to every other admin). */
export function dangerSummary(op: string, a: any, r: any): string | null {
  switch (op) {
    case "void":
      return `🧯 ابطال ${gameName(a.kind)} — ${fa(r?.total)} امتیاز پس گرفته شد`;
    case "bulk_points":
      return `🎁 ${signed(Number(a.points))} امتیاز برای ${fa(r?.count)} نفر (${gameName(a.kind)})`;
    case "points":
      return Math.abs(Number(a.points)) >= 50 ? `± ${signed(Number(a.points))} امتیاز برای ${r?.name || a.name}` : null;
    case "ban":
      return a.game === "all" || !Number(a.minutes)
        ? `⛔ محرومیت ${Number(a.minutes) ? "" : "دائمی "}${r?.name || a.name} از ${gameName(a.game)}`
        : null;
    case "set_quiet":
      return Number(a.minutes) > 0 ? `🤫 حالت سکوت برای ${fa(a.minutes)} دقیقه روشن شد` : null;
    case "set_multiplier":
      return Number(a.factor) > 1 ? `✖️ ضریب امتیاز ×${fa(a.factor)} برای ${fa(a.hours)} ساعت` : null;
    case "set_game":
      return a.on ? null : `⏸ ${gameName(a.game)} خاموش شد`;
    case "winners_send":
      return "📣 اعلام برنده‌های هفته در گروه منتشر شد";
    case "undo":
      return r?.action === "void" ? "↩️ ابطال یک بازی برگشت خورد" : null;
    default:
      return null;
  }
}
