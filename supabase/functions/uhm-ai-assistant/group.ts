// Questions in groups: a reply to one of the bot's messages that looks like a question,
// or any message that tags @UHM009_BOT. Flow: answer cache → daily limits → key pool →
// (all keys resting) wait list + "I'll tag you when I'm back".
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { playerName } from "../_shared/text.ts";
import { notifyAdmins, rpc, sendGroup, tgQuiet } from "./clients.ts";
import { ANSWER_KEEP_MIN, BOT_ID, isAdminUser, KNOWLEDGE_VERSION, MAX_QUESTION_CHARS } from "./config.ts";
import { ask } from "./pool.ts";
import { faNum, normalizeQuestion, sha256Hex, tehranTime } from "./text.ts";

const MENTION = new RegExp(`@${BOT_USERNAME}\\b`, "gi");
/** Question words / marks (Persian + English). */
const QUESTION = new RegExp(
  [
    "[?؟]",
    "چطور",
    "چجوری",
    "چه\\s*جوری",
    "چگونه",
    "چیه",
    "چیست",
    "چی(?![\\u0600-\\u06FF])",
    "چرا",
    "کجا",
    "کدوم",
    "کدام",
    "چند",
    "چقدر",
    "آیا",
    "می\\u200c?شه",
    "میشه",
    "می\\u200c?تونم",
    "میتونم",
    "چیکار",
    "چه\\s*کار",
    "یعنی\\s*چی",
    "راهنمایی",
    "توضیح",
    "\\bhow\\b",
    "\\bwhat\\b",
    "\\bwhy\\b",
    "\\bhelp\\b",
  ].join("|"),
  "i",
);

export interface Trigger {
  question: string;
}

/** Is this group message for the assistant? (Decided without any I/O.) */
export function groupTrigger(m: any): Trigger | null {
  if (!isGroupChat(m?.chat) || !m.from?.id || m.from.is_bot) return null;
  const text = typeof m.text === "string" ? m.text : "";
  if (!text.trim() || text.trim().startsWith("/")) return null;
  const replyToBot = !!BOT_ID && Number(m.reply_to_message?.from?.id) === BOT_ID;
  MENTION.lastIndex = 0;
  const mentioned = MENTION.test(text);
  if (!replyToBot && !mentioned) return null;
  const question = text.replace(MENTION, " ").replace(/\s+/g, " ").trim();
  if (mentioned) return { question };
  return QUESTION.test(question) && question.length >= 4 ? { question } : null;
}

const replyTo = (m: any, text: string, extra: Record<string, unknown> = {}) => ({
  chat_id: m.chat.id,
  text,
  reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  link_preview_options: { is_disabled: true },
  ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  ...extra,
});

const say = (m: any, text: string, keepMin = 5) => sendGroup(replyTo(m, text), keepMin);

export const INTRO_TEXT = "سلام! 👋 من دستیار راهنمای ربات‌ام.\n" +
  "سوالت درباره‌ی بازی‌ها، دستورها و امتیازها رو با تگ من یا با ریپلای روی پیام‌هام بپرس.\n" +
  "راهنمای کامل: /guide";

export async function answerGroup(m: any, question: string) {
  if (!question) return say(m, INTRO_TEXT);
  if (question.length > MAX_QUESTION_CHARS) {
    return say(m, `سوالت خیلی طولانیه؛ لطفاً کوتاه‌تر بپرس (حداکثر ${faNum(MAX_QUESTION_CHARS)} حرف) 🙏`);
  }

  // 1. Same question answered before? (does not count against the limits)
  const qhash = await sha256Hex(`v${KNOWLEDGE_VERSION}|${normalizeQuestion(question)}`);
  const cached = await rpc("cache_get", { p_hash: qhash }).catch(() => null);
  if (typeof cached === "string" && cached) {
    await rpc("note", { p_what: "cache" }).catch(() => null);
    return say(m, cached, ANSWER_KEEP_MIN);
  }

  // 2. Daily limits (bot admins are unlimited).
  const quota = await rpc("quota_take", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_unlimited: isAdminUser(m.from),
  });
  if (!quota?.ok) {
    switch (quota?.reason) {
      case "gap":
        return say(m, `⏳ یه کم صبر کن؛ ${faNum(quota.wait)} ثانیه دیگه سوالت رو بپرس.`);
      case "user_daily":
        return say(m, `🌙 سهمیه‌ی امروزت (${faNum(quota.limit)} سوال) تموم شد؛ فردا دوباره بپرس.\nراهنمای کامل: /guide`);
      case "group_daily":
        return say(
          m,
          `🌙 سهمیه‌ی امروزِ این گروه (${faNum(quota.limit)} سوال) تموم شد؛ فردا دوباره در خدمتم.\nراهنمای کامل: /guide`,
        );
      default:
        return; // switched off by the admins: stay silent
    }
  }

  // 3. Ask the key pool.
  await tgQuiet("sendChatAction", {
    chat_id: m.chat.id,
    action: "typing",
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  });
  const res = await ask(question);
  if (res.ok) {
    await rpc("cache_put", { p_hash: qhash, p_answer: res.text }).catch(() => null);
    await rpc("note", { p_what: "answer" }).catch(() => null);
    return say(m, res.text, ANSWER_KEEP_MIN);
  }

  // 4. No answer: give the question back to the user's quota.
  await rpc("quota_refund", { p_chat: m.chat.id, p_user: m.from.id }).catch(() => null);
  if (!res.exhausted) {
    await rpc("note", { p_what: "fail" }).catch(() => null);
    return say(m, "⚠️ الان نتونستم جواب بدم؛ چند دقیقه دیگه دوباره بپرس.");
  }
  await rpc("note", { p_what: "busy" }).catch(() => null);
  await rpc("wait_add", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_thread: m.is_topic_message && m.message_thread_id ? m.message_thread_id : null,
  }).catch(() => null);
  await say(
    m,
    "😴 فعلاً قابلیت پاسخ‌گویی در دسترس نیست (ظرفیت امروزِ دستیار پر شده).\n" +
      "اسمت رو نوشتم؛ به محض اینکه برگشت، همین‌جا تگت می‌کنم تا سوالت رو بپرسی 🔔",
  );
  if (await rpc("mark_exhausted").catch(() => false)) {
    const cap = await rpc("capacity").catch(() => null);
    const keys = Number(cap?.keys || 0);
    await notifyAdmins(
      keys
        ? `⚠️ ظرفیت همه‌ی کلیدهای دستیار هوشمند پر شده و کاربرها تو صف انتظارن.\n` +
          `نزدیک‌ترین برگشت: ${tehranTime(cap?.next_at)} (وقت تهران).\n` +
          `برای ظرفیت بیشتر از پنل /ai کلید جدید اضافه کن.`
        : `⚠️ کاربرها از دستیار هوشمند سوال می‌پرسن ولی هیچ کلید فعالی ثبت نشده.\nاز پنل /ai کلید اضافه کن.`,
    );
  }
}
