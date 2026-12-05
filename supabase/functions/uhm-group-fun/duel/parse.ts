// Detects duel invitations: "دوئل" as a reply, or "دوئل @user 50" / "دوئل تاس کل".
import { enDigits, playerName } from "../../_shared/text.ts";
import { BOT_ID_TEXT } from "../config.ts";

export function parseDuelMessage(m: any) {
  const raw = String(m.text || "").trim();
  if (!raw) return null;

  const isSlash = /^\/duel(?:@UHM009_BOT)?(?:\s|$)/i.test(raw);
  const isFaWord = /^دوئل(?:\s|$)/.test(raw);
  if (!isSlash && !isFaWord) return null;

  const rest = isSlash ? raw.replace(/^\/duel(?:@UHM009_BOT)?/i, "").trim() : raw.replace(/^دوئل/, "").trim();

  const replyMsg = m.reply_to_message && !m.reply_to_message.forum_topic_created ? m.reply_to_message : null;
  const replyFrom = replyMsg?.from;

  let oppId: number | null = null;
  let oppName: string | null = null;
  let oppUsername: string | null = null;

  const entities: any[] = Array.isArray(m.entities) ? m.entities : [];
  for (const ent of entities) {
    if (ent?.type === "text_mention" && ent.user?.id && !ent.user.is_bot) {
      oppId = Number(ent.user.id);
      oppName = playerName(ent.user);
      oppUsername = ent.user.username || null;
      break;
    }
  }

  const mentionMatch = rest.match(/@([A-Za-z0-9_]{4,32})/);
  if (!oppId && mentionMatch && mentionMatch[1].toLowerCase() !== "uhm009_bot") {
    oppUsername = mentionMatch[1];
  }

  if (!oppId && !oppUsername && replyFrom?.id) {
    if (replyFrom.is_bot || (BOT_ID_TEXT && String(replyFrom.id) === BOT_ID_TEXT)) {
      return { errorText: "با ربات که نمی‌شه شرط ببندی! رو پیام یکی از بچه‌های گروه ریپلای بزن." };
    }
    oppId = Number(replyFrom.id);
    oppName = playerName(replyFrom);
    oppUsername = replyFrom.username || null;
  }

  const cleaned = enDigits(rest.replace(/@[A-Za-z0-9_]{4,32}/g, " "))
    .replace(/[،,\-_:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let room: string | null = null;
  if (/(^|\s)(تاس|dice)(\s|$)/i.test(cleaned)) room = "dice";
  else if (/(^|\s)(سنگ|کاغذ|قیچی|سنگ‌کاغذقیچی|rps)(\s|$)/i.test(cleaned)) room = "rps";
  else if (/(^|\s)(دوز|dooz|xo)(\s|$)/i.test(cleaned)) room = "dooz";
  else if (/(^|\s)(کوییز|سوال|اطلاعات|quiz)(\s|$)/i.test(cleaned)) room = "quiz";
  else if (/(^|\s)(کد|عدد|ارقام|number)(\s|$)/i.test(cleaned)) room = "number";

  const allIn = /(^|\s)(کل|همه|آل\s*این|آل‌این|all|allin|max)(\s|$)/i.test(cleaned);
  let stake: number | null = null;
  const numMatch = cleaned.match(/(?:^|\s)(\d{1,7})(?:\s|$)/);
  if (!allIn && numMatch) {
    stake = Number(numMatch[1]);
  }

  if (!isSlash && !oppId && !oppUsername) {
    const words = cleaned ? cleaned.split(" ") : [];
    const looksLikeCommand = words.length === 0 || (words.length <= 2 && (room !== null || allIn || stake !== null));
    if (!looksLikeCommand) return null;
  }

  return {
    isCommand: true,
    oppId,
    oppName,
    oppUsername,
    room,
    stake,
    allIn,
  };
}
