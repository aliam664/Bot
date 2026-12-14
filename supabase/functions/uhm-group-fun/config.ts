// Configuration and constants of uhm-group-fun.
import { BOT_TOKEN, env } from "../_shared/env.ts";

export const SETUP_SECRET = env("UHM_FUN_SETUP_SECRET");
export const BOT_ID_TEXT = BOT_TOKEN.includes(":") ? BOT_TOKEN.split(":")[0] : "";
export const parseId = (x: unknown) => (/^[0-9]{1,16}$/.test(String(x)) ? Number(x) : null);

export const CMD_CLEANUP =
  /^\/(start|dooz|rank|mystats|doozrules|quiz|word|either|number|score|daily|iq|duel|guide|help|pin|clean|photos)(?:@UHM009_BOT)?(?:\s|$)/i;
export const CMD_FUN = /^\/(quiz|word|either|number|score|daily|iq|guide|help|pin|clean)(?:@UHM009_BOT)?(?:\s|$)/i;

export const GROUP_COMMANDS = [
  { command: "duel", description: "دوئل و شرط‌بندی دو نفره (با ریپلای یا تگ)" },
  { command: "quiz", description: "کوییز موضوعی: ۸ موضوع، ۳ سطح (چندنفره)" },
  { command: "either", description: "دوراهی و حدس نظر جمع" },
  { command: "word", description: "حدس کلمه گروهی" },
  { command: "number", description: "پیدا کردن کد ۴ رقمی" },
  { command: "iq", description: "ریتینگ هوش کد ۴ رقمی و ذهن‌های برتر" },
  { command: "chain", description: "مسابقه سرعت کلمات" },
  { command: "dooz", description: "دوز دو نفره آزاد" },
  { command: "score", description: "لیگ هفتگی و جدول امتیازها" },
  { command: "daily", description: "چالش روزانه و نوار برد من" },
  { command: "medals", description: "مدال‌ها و افتخارات من" },
  { command: "guide", description: "راهنمای بازی‌ها و دوئل" },
];

export const feedbackSquares = (fb: unknown) =>
  String(fb)
    .split("")
    .map((c) => (c === "G" ? "🟩" : c === "Y" ? "🟨" : c === "X" ? "⬜" : "·"))
    .join("");
