// Chat in groups («💬 گپ»): a tag of @UHM009_BOT or a reply to ANY message the assistant
// sent is a chat turn — no question words needed, no gap between messages, not cached and not
// counted against the 5 questions a day (hidden caps per member / group instead, see the
// panel). Replies to the games' messages still go to the games (the database only knows the
// assistant's own messages).
//
//   push     the message is stored as pending (uhm_ai_chat_push); "typing…" at once
//   debounce 1.5 s later only the member's newest pending message answers — with the texts
//            of the others merged in (uhm_ai_chat_claim also gives the memory: the last 10
//            turns within 45 minutes)
//   one call persona.ts: reply + route (chat / bot guide / Assetto Corsa cards / bored → a
//            game) + behaviour label; Gemini Flash first, then Groq (target < 5 s)
//   send     polished reply, deleted after chat_keep_min (15) minutes; a reply to it is
//            again a chat turn. A label other than "none" goes to moderation.ts instead.
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { playerName } from "../_shared/text.ts";
import { rpc, sendAssistant, sendGroup, tgQuiet } from "./clients.ts";
import { ANSWER_KEEP_MIN, BOT_ID, isAdminUser } from "./config.ts";
import { helpersOf } from "./auto.ts";
import { type Card, kbWords, topicOf } from "./kb.ts";
import { findCards } from "./kb_find.ts";
import { sendPhotos } from "./media.ts";
import { punish } from "./moderation.ts";
import { buildChatMessages, type ChatContext, type ChatOut, parseChatOut, polish, type Turn } from "./persona.ts";
import { complete, type CompleteOptions } from "./pool.ts";
import { faNum, normalizeQuestion, sha256Hex } from "./text.ts";

/** One member's messages within this time are answered together. */
export const CHAT_DEBOUNCE_MS = 1500;
/** Cards given to a chat turn that looks technical. */
export const CHAT_CARDS = 3;

const MENTION = new RegExp(`@${BOT_USERNAME}(?!\\w)`, "gi");

export interface ChatTrigger {
  /** The text without the tag. */
  text: string;
  mentioned: boolean;
  /** The replied message when it is the bot's (the database decides if it is the assistant's). */
  replyTo: number | null;
}

/** A text message for the bot (tag / reply to the bot)? Decided without I/O. */
export function chatTrigger(m: any): ChatTrigger | null {
  if (!isGroupChat(m?.chat) || !m.from?.id || m.from.is_bot || typeof m.text !== "string") return null;
  if (m.via_bot || m.forward_origin || m.forward_date) return null;
  const raw = m.text;
  if (raw.trim().startsWith("/")) return null;
  MENTION.lastIndex = 0;
  const mentioned = MENTION.test(raw);
  const replyToBot = !!BOT_ID && Number(m.reply_to_message?.from?.id) === BOT_ID;
  if (!mentioned && !replyToBot) return null;
  return {
    text: raw.replace(MENTION, " ").replace(/\s+/g, " ").trim(),
    mentioned,
    replyTo: replyToBot ? Number(m.reply_to_message.message_id) || null : null,
  };
}

const CHAT_AI: CompleteOptions = {
  maxTokens: 700,
  budgetMs: 12_000,
  callTimeoutMs: 7_000,
  attempts: 3,
  raw: true,
  temperature: 0.7,
  prefer: ["gemini", "groq"],
};

export const BUSY_TEXT = "😴 یه لحظه نفسم بند اومد! چند دقیقه دیگه دوباره صدام کن.";
export const FAIL_TEXT = "😅 الان نتونستم درست جواب بدم؛ یه بار دیگه بگو؟";
export const CAP_TEXT = "😴 امروز حسابی گپ زدیم! بقیه‌ش باشه برای فردا 🌙";
export const EMPTY_TEXT = "(فقط منو تگ کرد، بدون متن)";

const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

/** "۲۱:۳۰" and the weekday in Tehran. */
export function tehranNow(d = new Date()): { time: string; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tehran",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { time: faNum(`${get("hour")}:${get("minute")}`), weekday: WEEKDAYS[day] || "" };
}

const threadOf = (
  m: any,
) => (m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {});

const replyBody = (m: any, messageId: number, text: string, extra: Record<string, unknown> = {}) => ({
  chat_id: m.chat.id,
  text,
  reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
  link_preview_options: { is_disabled: true },
  ...threadOf(m),
  ...extra,
});

const typing = (m: any) => tgQuiet("sendChatAction", { chat_id: m.chat.id, action: "typing", ...threadOf(m) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const feedback = (id: number) => ({
  inline_keyboard: [[
    { text: "👍 حل شد", callback_data: `ai:fb:${id}:1` },
    { text: "👎 حل نشد", callback_data: `ai:fb:${id}:0` },
  ]],
});

export function contextOf(m: any, admin: boolean): ChatContext {
  const now = tehranNow();
  return {
    name: String(m.from?.first_name || playerName(m.from) || "").trim(),
    admin,
    time: now.time,
    weekday: now.weekday,
    group: String(m.chat?.title || ""),
    topic: m.is_topic_message ? String(m.reply_to_message?.forum_topic_created?.name || "") : "",
  };
}

/** The whole chat turn (after the response: EdgeRuntime.waitUntil). */
export async function runChat(m: any, t: ChatTrigger, pendingId: number) {
  await typing(m);
  await sleep(CHAT_DEBOUNCE_MS);
  const c = await rpc("chat_claim", { p_id: pendingId, p_unlimited: isAdminUser(m.from) }).catch(() => null);
  if (!c) return; // a newer message of the same member answers (this text is merged into it)
  const target = Number(c.message_id) || m.message_id;
  const say = (text: string, keep = 5) =>
    sendAssistant(replyBody(m, target, text), keep, "chat", m.from.id).catch(() => null);
  if (!c.ok) {
    if (c.notice) {
      await rpc("chat_cap_noted", { p_chat: m.chat.id, p_user: m.from.id, p_reason: c.reason }).catch(() => null);
      await say(CAP_TEXT);
    }
    return;
  }
  const texts: string[] = (c.texts || []).map(String).filter(Boolean);
  const text = (texts.length ? texts.join("\n") : t.text).trim();
  const memory: Turn[] = (c.memory || []).map((x: any) => ({
    role: x.role === "bot" ? "bot" : "user",
    text: String(x.text || ""),
  }));
  const helpers = await helpersOf(m.chat.id);
  const admin = isAdminUser(m.from) || helpers.ids.has(String(m.from.id));

  let cards: Card[] = [];
  if (text && topicOf(text) !== "bot" && kbWords(text).length >= 2) {
    const found = await findCards(text).catch(() => null);
    cards = (found?.cards || []).slice(0, CHAT_CARDS);
  }
  await typing(m);
  const res = await complete(buildChatMessages(text || EMPTY_TEXT, contextOf(m, admin), memory, cards), CHAT_AI);
  if (!res.ok) {
    await rpc("note", { p_what: res.exhausted ? "chat_busy" : "chat_fail" }).catch(() => null);
    return say(res.exhausted ? BUSY_TEXT : FAIL_TEXT);
  }
  const out: ChatOut | null = parseChatOut(res.text, cards.length);
  if (!out || (!out.reply && out.mod === "none")) {
    await rpc("note", { p_what: "chat_fail" }).catch(() => null);
    return say(FAIL_TEXT);
  }

  // Behaviour: only what is aimed at the bot (the label says so); the reply is not sent then.
  if (out.mod !== "none" && c.mod !== "off") {
    const done = await punish(
      { ...m, message_id: target },
      { level: out.mod, reason: out.why },
      String(c.mod || "on"),
      admin,
      (txt) => replyBody(m, target, txt),
    );
    if (done !== "none") return;
  }

  const used = out.route === "ac" ? out.cards.map((i) => cards[i]).filter(Boolean) : [];
  const reply = polish(out.reply, text, out.route);
  if (out.route === "ac" && !used.length && text) {
    const hash = await sha256Hex(`unanswered|${normalizeQuestion(text)}`);
    await rpc("kb_unanswered_add", { p_hash: hash, p_question: text.slice(0, 500), p_chat: m.chat.id }).catch(() =>
      null
    );
  }
  const keep = used.length ? Math.max(Number(c.keep) || 15, ANSWER_KEEP_MIN) : Number(c.keep) || 15;
  const sent = await sendGroup(
    replyBody(m, target, reply, used.length ? { reply_markup: feedback(used[0].id) } : {}),
    keep,
  ).catch(() => null);
  if (!sent?.message_id) return;
  await rpc("chat_reply", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_message: sent.message_id,
    p_text: reply,
    p_kind: out.route,
  }).catch(() => null);
  if (used.length) {
    const withPhotos = used.find((x) => x.photos?.length);
    if (withPhotos) {
      await sendPhotos(withPhotos.id, withPhotos.photos!, {
        chat_id: m.chat.id,
        reply_parameters: { message_id: target, allow_sending_without_reply: true },
        ...threadOf(m),
      }, keep).catch(() => 0);
    }
    await rpc("kb_hit", { p_ids: used.map((x) => x.id) }).catch(() => null);
  }
}
