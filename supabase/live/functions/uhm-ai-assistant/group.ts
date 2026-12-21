// Questions in groups: a reply to one of the bot's messages that looks like a question,
// or any message that tags @UHM009_BOT — also a photo with such a caption (the picture is
// described by a vision model first, see vision.ts). Flow: answer cache → daily limits →
// key pool → (all keys resting) wait list + "I'll tag you when I'm back".
import { aiFailed } from "./alerts.ts";
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { playerName } from "../_shared/text.ts";
import { notifyAdmins, rpc, sendAssistant, sendGroup, tgQuiet } from "./clients.ts";
import { ANSWER_KEEP_MIN, BOT_ID, isAdminUser, KNOWLEDGE_VERSION, MAX_QUESTION_CHARS } from "./config.ts";
import {
  buildKbMessages,
  type Card,
  DONT_KNOW,
  isNoAnswer,
  type Photo,
  photoOf,
  takeRefs,
  topicOf,
  worthUnanswered,
} from "./kb.ts";
import { findCards, type Found, wordSearch } from "./kb_find.ts";
import { sendPhotos } from "./media.ts";
import { ask, complete } from "./pool.ts";
import { faNum, normalizeQuestion, sha256Hex, tehranTime } from "./text.ts";
import { describePhoto, withPhoto } from "./vision.ts";
import { noteUnanswered } from "./unanswered.ts";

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
  /** A photo (or an image sent as a file) the question is about. */
  photo?: Photo;
}

/** Is this group message for the assistant? (Decided without any I/O.) */
export function groupTrigger(m: any): Trigger | null {
  if (!isGroupChat(m?.chat) || !m.from?.id || m.from.is_bot) return null;
  const photo = typeof m.text === "string" ? null : photoOf(m);
  const text = typeof m.text === "string" ? m.text : photo && typeof m.caption === "string" ? m.caption : "";
  if ((!text.trim() && !photo) || text.trim().startsWith("/")) return null;
  const replyToBot = !!BOT_ID && Number(m.reply_to_message?.from?.id) === BOT_ID;
  MENTION.lastIndex = 0;
  const mentioned = MENTION.test(text);
  if (!replyToBot && !mentioned) return null;
  const question = text.replace(MENTION, " ").replace(/\s+/g, " ").trim();
  const t = photo ? { question, photo } : { question };
  if (mentioned) return t;
  return QUESTION.test(question) && question.length >= 4 ? t : null;
}

const replyTo = (m: any, text: string, extra: Record<string, unknown> = {}) => ({
  chat_id: m.chat.id,
  text,
  reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  link_preview_options: { is_disabled: true },
  ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  ...extra,
});

const say = (m: any, text: string, keepMin = 5) => sendAssistant(replyTo(m, text), keepMin, "answer", m.from?.id);

const feedback = (id: number) => ({
  inline_keyboard: [[
    { text: "👍 حل شد", callback_data: `ai:fb:${id}:1` },
    { text: "👎 حل نشد", callback_data: `ai:fb:${id}:0` },
  ]],
});

/** An answer built from cards: text + 👍/👎 + the photos of the cards it used. */
async function deliver(m: any, text: string, used: Card[], scope: string) {
  await sendAssistant(
    replyTo(m, text, used.length ? { reply_markup: feedback(used[0].id) } : {}),
    ANSWER_KEEP_MIN,
    "answer",
    m.from?.id,
  );
  const withPhotos = used.find((c) => c.photos?.length);
  if (withPhotos) {
    await sendPhotos(withPhotos.id, withPhotos.photos!, {
      chat_id: m.chat.id,
      reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
      ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
    }, ANSWER_KEEP_MIN).catch(() => 0);
  }
  if (used.length) await rpc("kb_hit", { p_ids: used.map((c) => c.id) }).catch(() => null);
  await rpc("note", { p_what: scope }).catch(() => null);
}

/** Cached answer: plain text, or {t, ids} for an answer built from cards. */
export function readCached(raw: string): { text: string; ids: number[] } {
  if (raw.startsWith('{"t":')) {
    try {
      const v = JSON.parse(raw);
      return { text: String(v.t || ""), ids: Array.isArray(v.ids) ? v.ids.map(Number).filter(Boolean) : [] };
    } catch (_) { /* plain text */ }
  }
  return { text: raw, ids: [] };
}

/** Honest "not yet": the question goes to the admins' list of things to teach. */
async function dontKnow(m: any, question: string) {
  if (question && worthUnanswered(question)) {
    await noteUnanswered({
      question,
      chat: m.chat.id,
      message: m.message_id,
      user: m.from?.id ?? null,
      name: m.from ? playerName(m.from) : null,
    }).catch(() => null);
  }
  await rpc("note", { p_what: "kb_unknown" }).catch(() => null);
  return say(m, DONT_KNOW, ANSWER_KEEP_MIN);
}

export const INTRO_TEXT = "سلام! 👋 من دستیار راهنمای ربات‌ام.\n" +
  "سوالت درباره‌ی بازی‌ها، دستورها و امتیازها رو با تگ من یا با ریپلای روی پیام‌هام بپرس.\n" +
  "راهنمای کامل: /guide";

const tooLong = (m: any) => say(m, `سوالت خیلی طولانیه؛ لطفاً کوتاه‌تر بپرس (حداکثر ${faNum(MAX_QUESTION_CHARS)} حرف) 🙏`);

/** Answers from a cached reply when it is still valid; true when something was sent. */
async function fromCache(m: any, cached: unknown, scope = "cache"): Promise<boolean> {
  if (typeof cached !== "string" || !cached) return false;
  const hit = readCached(cached);
  const used: Card[] = hit.ids.length ? (await rpc("kb_cards_get", { p_ids: hit.ids }).catch(() => null)) || [] : [];
  if (!hit.text || (hit.ids.length && !used.length)) return false;
  await rpc("note", { p_what: scope }).catch(() => null);
  if (used.length) await deliver(m, hit.text, used, "kb_cache");
  else await say(m, hit.text, ANSWER_KEEP_MIN);
  return true;
}

/** Takes one question from the daily limits; false (and the user is told) when refused. */
async function takeQuota(m: any): Promise<boolean> {
  const quota = await rpc("quota_take", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_unlimited: isAdminUser(m.from),
  });
  if (quota?.ok) return true;
  switch (quota?.reason) {
    case "gap":
      await say(m, `⏳ یه کم صبر کن؛ ${faNum(quota.wait)} ثانیه دیگه سوالت رو بپرس.`);
      break;
    case "user_daily":
      await say(m, `🌙 سهمیه‌ی امروزت (${faNum(quota.limit)} سوال) تموم شد؛ فردا دوباره بپرس.\nراهنمای کامل: /guide`);
      break;
    case "group_daily":
      await say(
        m,
        `🌙 سهمیه‌ی امروزِ این گروه (${faNum(quota.limit)} سوال) تموم شد؛ فردا دوباره در خدمتم.\nراهنمای کامل: /guide`,
      );
      break;
    default:
      break; // switched off by the admins: stay silent
  }
  return false;
}

const refund = (m: any) => rpc("quota_refund", { p_chat: m.chat.id, p_user: m.from.id }).catch(() => null);

const typing = (m: any) =>
  tgQuiet("sendChatAction", {
    chat_id: m.chat.id,
    action: "typing",
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  });

/**
 * A photo for the assistant: cached by photo + caption; one question of the user's limit
 * covers the picture description and the answer.
 */
/** Sent the moment a photo is being looked at (deleted when the answer comes). */
export const LOOKING_TEXT = "📸 دارم نگاه می‌کنم…";

export async function answerPhoto(m: any, caption: string, photo: Photo) {
  if (caption.length > MAX_QUESTION_CHARS) return tooLong(m);
  const key = await sha256Hex(`v${KNOWLEDGE_VERSION}|img|${photo.uid || photo.file_id}|${normalizeQuestion(caption)}`);
  if (await fromCache(m, await rpc("cache_get", { p_hash: key }).catch(() => null))) return;
  if (!(await takeQuota(m))) return;
  // at once: the member sees the photo is being looked at (gone when the answer comes)
  const status = await sendGroup({
    chat_id: m.chat.id,
    text: LOOKING_TEXT,
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  }, 5).catch(() => null);
  await typing(m);
  const seen = await describePhoto(photo, caption);
  if (status?.message_id) await tgQuiet("deleteMessage", { chat_id: m.chat.id, message_id: status.message_id });
  if (seen.ok) await rpc("note", { p_what: "photo" }).catch(() => null);
  if (seen.ok && !seen.unrelated) {
    return answerGroup(m, withPhoto(caption, seen.text), { prepaid: true, alsoCache: key });
  }
  if (seen.ok && caption) return answerGroup(m, caption, { prepaid: true }); // the picture adds nothing
  await refund(m);
  if (seen.ok) {
    await rpc("note", { p_what: "photo_unrelated" }).catch(() => null);
    return say(m, "🙂 تو این عکس چیزی مربوط به بازی یا ربات ندیدم؛ اگه سوالی داری با متن بپرس.");
  }
  // No vision model right now: a caption can still be answered as text.
  if (caption && seen.reason !== "download") return answerGroup(m, caption);
  await rpc("note", { p_what: `photo_${seen.reason}` }).catch(() => null);
  return say(
    m,
    seen.reason === "download"
      ? "📷 نتونستم عکس رو باز کنم؛ دوباره بفرستش یا مشکلت رو با متن بنویس."
      : "📷 الان نمی‌تونم عکس رو بررسی کنم؛ چند دقیقه دیگه دوباره بفرست یا مشکلت رو با متن بنویس.",
  );
}

export interface AnswerOptions {
  /** The question was already counted (a photo question). */
  prepaid?: boolean;
  /** Also keep the answer under this cache key (the photo's). */
  alsoCache?: string;
}

export async function answerGroup(m: any, question: string, o: AnswerOptions = {}) {
  if (!question) return say(m, INTRO_TEXT);
  if (!o.prepaid && question.length > MAX_QUESTION_CHARS) return tooLong(m);

  // 0. Questions about the racing game (anything but the bot's own games) are answered from
  //    the group's knowledge cards. The cheap word search gives the cards revision first:
  //    a repeated question is answered from the cache without any search or AI call.
  const topic = topicOf(question);
  const useKb = topic !== "bot";
  const words = useKb ? await wordSearch(question) : null;

  // 1. Same question answered before? (does not count against the limits)
  const qhash = await sha256Hex(
    `v${KNOWLEDGE_VERSION}|${useKb ? `kb${words!.rev}|` : ""}${normalizeQuestion(question)}`,
  );
  const cached = await rpc("cache_get", { p_hash: qhash }).catch(() => null);
  if (await fromCache(m, cached)) {
    if (o.prepaid) await refund(m);
    if (o.alsoCache) await rpc("cache_put", { p_hash: o.alsoCache, p_answer: cached }).catch(() => null);
    return;
  }
  const remember = async (answer: string) => {
    await rpc("cache_put", { p_hash: qhash, p_answer: answer }).catch(() => null);
    if (o.alsoCache) await rpc("cache_put", { p_hash: o.alsoCache, p_answer: answer }).catch(() => null);
  };

  // 1b. Candidate cards by meaning and by words. None for a game question → honest
  //     "I don't know yet" without spending an AI call.
  const found: Found | null = useKb ? await findCards(question, words!) : null;
  const cards = found?.cards || [];
  const fromKb = cards.length > 0;
  if (!fromKb && topic === "game") {
    if (o.prepaid) await refund(m);
    return dontKnow(m, question);
  }

  // 2. Daily limits (bot admins are unlimited).
  if (!o.prepaid && !(await takeQuota(m))) return;

  // 3. Ask the key pool.
  await typing(m);
  const res = fromKb ? await complete(buildKbMessages(question, cards)) : await ask(question);
  if (res.ok && isNoAnswer(res.text)) {
    await refund(m);
    return dontKnow(m, question);
  }
  if (res.ok && fromKb) {
    const r = takeRefs(res.text, cards.length);
    if (!r.text) {
      await refund(m);
      return dontKnow(m, question);
    }
    const used = r.used.map((i) => cards[i]);
    await remember(JSON.stringify({ t: r.text, ids: used.map((c) => c.id) }));
    return deliver(m, r.text, used, "kb_answer");
  }
  if (res.ok) {
    await remember(res.text);
    await rpc("note", { p_what: "answer" }).catch(() => null);
    return say(m, res.text, ANSWER_KEEP_MIN);
  }

  // 4. No answer: give the question back to the user's quota. A card that is almost surely
  //    the answer is still sent as it is (better than "come back later").
  await refund(m);
  if (found?.sure) return deliver(m, `💡 ${found.sure.solution}`, [found.sure], "kb_direct");
  if (!res.exhausted) {
    await rpc("note", { p_what: "fail" }).catch(() => null);
    await say(m, "⚠️ الان نتونستم جواب بدم؛ چند دقیقه دیگه دوباره بپرس.");
    await aiFailed("question", res, m);
    return;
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
