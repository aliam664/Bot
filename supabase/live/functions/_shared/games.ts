// Game definitions shared by uhm-group-fun and uhm-wordchain-service.
import { button, keyboard } from "./keyboard.ts";

/** Letters used by the group "word" game keyboard. */
export const FUN_ALPHABET = "ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآائ";

/** Duel rooms ("دوئل"): icon, long title, short title and the one-line rule. */
export const ROOM_META: Record<string, { icon: string; title: string; short: string; desc: string }> = {
  dice: {
    icon: "🎲",
    title: "تاس تلگرام",
    short: "تاس",
    desc: "پرتاب تاس واقعی تلگرام؛ عدد بالاتر بانک رو می‌بره (مساوی = پرتاب مجدد)",
  },
  rps: {
    icon: "✂️",
    title: "سنگ‌کاغذقیچی",
    short: "سنگ‌کاغذقیچی",
    desc: "انتخاب هم‌زمان و مخفی؛ اولین نفری که ۲ دست ببره برنده است",
  },
  dooz: {
    icon: "❌",
    title: "دوز ۳×۳",
    short: "دوز",
    desc: "نبرد فکری روی صفحه ۳×۳؛ شروع‌کننده به شکل شانسی تعیین می‌شه",
  },
  quiz: {
    icon: "⚡",
    title: "کوییز سرعتی ۱ب۱",
    short: "کوییز ۱ب۱",
    desc: "فقط بین شما دو نفر؛ اولین کسی که ۲ سوال رو زودتر درست بزنه می‌بره",
  },
  number: {
    icon: "🔐",
    title: "شکار کد ۴ رقمی",
    short: "کد ۴ رقمی",
    desc: "کد مخفی مشترک؛ هرکس زودتر قفل رو باز کنه شرط رو می‌بره",
  },
};

/** Two-colour 8-block bar for "either" polls: share of a vs b in percent. */
export function splitBar(a: number, b: number) {
  const total = a + b;
  if (!total) return { bar: "▫️▫️▫️▫️▫️▫️▫️▫️", pa: 0, pb: 0 };
  const pa = Math.round((a * 100) / total);
  const pb = 100 - pa;
  const blocksA = a === 0 ? 0 : b === 0 ? 8 : Math.min(7, Math.max(1, Math.round((a * 8) / total)));
  const bar = "🟩".repeat(blocksA) + "🟦".repeat(8 - blocksA);
  return { bar, pa, pb };
}

/** Version of the pinned guide below (uhm-wordle upgrades groups to its own v2 guide). */
export const GUIDE_VERSION_V1 = 1;

/** The v1 pinned game-group guide (text + quick start buttons). */
export function renderGuidePayload() {
  const text = `سلام بچه‌ها! 👋\n` +
    `اینجا هر وقت جمع جور بود یا حوصله‌تون سر رفت، می‌تونین هم دسته‌جمعی بازی کنین و هم سرِ امتیازاتون با هم کل‌کل و دوئل ببندین.\n\n` +
    `🎮 بازی‌های دسته‌جمعی گروه\n` +
    `• /quiz — مسابقه اطلاعات عمومی سرعتی\n` +
    `• /either — دوراهی؛ حدس بزن اکثریت با کدومه\n` +
    `• /word — حدس کلمه تیمی با راهنما\n` +
    `• /number — باز کردن قفل ۴ رقمی (فقط عدد بفرست)\n` +
    `• /chain — مسابقه سرعت کلمه‌سازی با حروف\n\n` +
    `⚔️ دوئل و شرط‌بندی دو نفره\n` +
    `رو پیام هرکسی خواستی ریپلای بزن (یا تگش کن) و بنویس «دوئل»:\n` +
    `• راحت‌ترین حالت: ریپلای رو پیام حریف + نوشتنِ «دوئل»\n` +
    `• دعوت مستقیم: دوئل @username 50  یا  دوئل تاس کل\n` +
    `تو ۵ تا روم مختلف (🎲 تاس تلگرام، ✂️ سنگ‌کاغذقیچی، ❌ دوز، ⚡ کوییز ۱ب۱ و 🔐 کد ۴ رقمی) می‌تونی روی هر مقدار امتیاز — حتی کل موجودیت — شرط ببندی!\n\n` +
    `🏆 لیگ و رکوردها\n` +
    `هر هفته از شنبه تا جمعه لیگ هفتگی داریم؛ با /score جدول و فاصله‌ت با صدر رو ببین، با /daily جایزهٔ ۳ بازی روزانه‌ت رو بگیر و با /medals مدال‌هاتو چک کن.\n\n` +
    `با دکمه‌های پایین هم هر وقت خواستی می‌تونی سریع یه دست بازی راه بندازی 👇`;

  const rows = [
    [button("بازی شانسی 🎲", "fun:next:random"), button("کوییز سریع 🧠", "fun:again:quiz")],
    [button("دوراهی گروه 🤔", "fun:again:either"), button("جدول این هفته 🏆", "fun:score:week")],
  ];
  return { text, reply_markup: keyboard(rows) };
}
