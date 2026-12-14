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
//   self     the assistant knows everything it can (and can not) do, with the live settings
//            (self.ts) — it never invents a feature, a meaning or a fact
//   memory   every member's long-term profile (facts, nickname, style; memory.ts) goes into the
//            prompt; the reply mirrors their style (length, emoji, Finglish). Every few turns
//            the profile is rewritten in the background. «چی ازم یادته؟» / «فراموشم کن» are
//            answered without AI.
//   act      the model may DO something (actions.ts): start a game, show the member's score /
//            daily / photos…, set / list / cancel reminders, remember a fact, a nickname
//   guards   a repeated message gets a fresh answer (the third time: silence); very vulgar
//            words are punished even when the AI fails on them (moderation.ts RUDE); a score
//            request without a photo is told how to send one; only real questions go to the
//            admins' unanswered list (kb.ts worthUnanswered).
import { BOT_USERNAME } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { playerName } from "../_shared/text.ts";
import { rpc, sendAssistant, sendGroup, tgQuiet } from "./clients.ts";
import { ANSWER_KEEP_MIN, BOT_ID, isAdminUser } from "./config.ts";
import { helpersOf } from "./auto.ts";
import { type Card, kbWords, topicOf, worthUnanswered } from "./kb.ts";
import { findCards } from "./kb_find.ts";
import { sendPhotos } from "./media.ts";
import { isRude, punish } from "./moderation.ts";
import { buildChatMessages, type ChatContext, type ChatOut, parseChatOut, polish, type Turn } from "./persona.ts";
import { complete, type CompleteOptions } from "./pool.ts";
import { faNum, normalizeQuestion, sha256Hex } from "./text.ts";
import { isPre, runPost, runPre, tehranStamp } from "./actions.ts";
import {
  FORGOT_TEXT,
  isFinglish,
  isMemoryForget,
  isMemoryShow,
  memoryText,
  NOTHING_TO_FORGET,
  profileBlock,
  refreshMemory,
  styleHint,
  styleStats,
} from "./memory.ts";
import { liveOf, selfKnowledge } from "./self.ts";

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

/** Thinking models that never answered a chat turn in time (seen live: 0 of 16). */
export const SLOW_FOR_CHAT = /^gemini-[3-9][\d.]*-flash(?:-preview[\w-]*)?$/;

const CHAT_AI: CompleteOptions = {
  maxTokens: 800,
  budgetMs: 13_000,
  callTimeoutMs: 7_000,
  attempts: 3,
  raw: true,
  temperature: 0.75,
  prefer: ["gemini", "groq"],
  skip: SLOW_FOR_CHAT,
};

/** A message that asks for a score — answered with how to send a photo when there is none. */
export const SCORE_ASK =
  /(?:نمره|امتیاز)\s*(?:بده|بدید|بدین|میدی|می‌دی|بهم|به\s*(?:این|عکسم))|(?:نمره|امتیاز)\s*(?:عکسم|عکس\s*من)|\brate\s+(?:it|this|me)\b/iu;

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

/** Same text (spaces, ZWNJ, punctuation and letter repeats ignored). */
export const sameText = (a: string, b: string) => {
  const n = (s: string) =>
    String(s || "").replace(/[\u200c\s«»"'.!؟?،,…]+/g, "").replace(/(.)\1{2,}/gu, "$1$1").toLowerCase();
  return !!n(a) && n(a) === n(b);
};

/** How many times the member already said this same text AND got an answer. */
export function repeats(text: string, memory: Turn[]): number {
  return memory.filter((t, i) => t.role === "user" && memory[i + 1]?.role === "bot" && sameText(t.text, text))
    .length;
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
  const live = liveOf(c.live);
  const profile = live.memory ? c.profile || null : null;
  const keepMin = Number(c.keep) || 15;
  const ctx = contextOf(m, false);

  let memoryDue: any = null;
  /** A finished reply: sent, remembered (memory + "a reply to it is a chat turn"), the style counted. */
  const finish = async (reply: string, kind: string, extra: Record<string, unknown> = {}, keep = keepMin) => {
    const sent = await sendGroup(replyBody(m, target, reply, extra), keep).catch(() => null);
    if (!sent?.message_id) return null;
    await rpc("chat_reply", {
      p_chat: m.chat.id,
      p_user: m.from.id,
      p_message: sent.message_id,
      p_text: reply.replace(/<[^>]+>/g, ""),
      p_kind: kind,
    }).catch(() => null);
    const st = styleStats(text);
    const due = await rpc("memory_turn", {
      p_chat: m.chat.id,
      p_user: m.from.id,
      p_name: ctx.name,
      p_words: st.words,
      p_emoji: st.emoji,
      p_latin: st.latin,
    }).catch(() => null);
    if (due?.due) memoryDue = due;
    return sent;
  };
  /** The profile is rewritten last (one more AI call) — games and photos go out first. */
  const remember = async () => {
    if (memoryDue) {
      await refreshMemory(Number(m.from.id), memoryDue).catch((e) => console.error("ai memory", String(e)));
    }
  };

  // «چی ازم یادته؟» / «فراموشم کن»: no AI needed
  if (text && isMemoryForget(text)) {
    const gone = await rpc("memory_forget", { p_user: m.from.id }).catch(() => false);
    await rpc("note", { p_what: "memory_forget" }).catch(() => null);
    return void (await sendGroup(replyBody(m, target, gone ? FORGOT_TEXT : NOTHING_TO_FORGET), keepMin).catch(() =>
      null
    ));
  }
  if (text && isMemoryShow(text)) {
    await rpc("note", { p_what: "memory_show" }).catch(() => null);
    await finish(memoryText(profile, ctx.name, live.memory), "chat", { parse_mode: "HTML" });
    return remember();
  }

  // the same text again and again: the third time the bot stays quiet
  const again = text ? repeats(text, memory) : 0;
  if (again >= 2 && !isRude(text)) {
    await rpc("note", { p_what: "chat_repeat" }).catch(() => null);
    return;
  }

  const helpers = await helpersOf(m.chat.id);
  const admin = isAdminUser(m.from) || helpers.ids.has(String(m.from.id));
  ctx.admin = admin;

  let cards: Card[] = [];
  if (text && topicOf(text) !== "bot" && kbWords(text).length >= 2) {
    const found = await findCards(text).catch(() => null);
    cards = (found?.cards || []).slice(0, CHAT_CARDS);
  }
  const notes: string[] = [];
  if (again === 1) {
    notes.push("کاربر همین حرف رو قبلاً هم زده؛ جواب قبلیت رو تکرار نکن، یه جواب تازه بده یا بپرس منظورش چیه.");
  }
  if (live.photo && SCORE_ASK.test(text)) {
    notes.push(
      "اگه منظورش نمره‌ی عکسه: عکسی همراه این پیام نیست؛ بگو عکس رو بفرسته و تو کپشنش تگت کنه و بنویسه «نمره بده».",
    );
  }
  const finglish = isFinglish(text);
  const extra = {
    self: selfKnowledge(live),
    profile: profileBlock(profile),
    style: styleHint(profile, finglish),
    notes,
    date: tehranStamp().date,
  };

  const punishRude = async (why: string) => {
    if (c.mod === "off") return false;
    const done = await punish(
      { ...m, message_id: target },
      { level: "severe", reason: why },
      String(c.mod || "on"),
      admin,
      (txt) => replyBody(m, target, txt),
    );
    return done !== "none";
  };

  await typing(m);
  const res = await complete(buildChatMessages(text || EMPTY_TEXT, ctx, memory, cards, extra), CHAT_AI);
  if (!res.ok) {
    if (isRude(text) && (await punishRude("فحش رکیک به ربات"))) return;
    await rpc("note", { p_what: res.exhausted ? "chat_busy" : "chat_fail" }).catch(() => null);
    return say(res.exhausted ? BUSY_TEXT : FAIL_TEXT);
  }
  const out: ChatOut | null = parseChatOut(res.text, cards.length);
  if (!out || (!out.reply && out.mod === "none" && !out.act)) {
    if (isRude(text) && (await punishRude("فحش رکیک به ربات"))) return;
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
  } else if (out.mod === "none" && isRude(text) && kbWords(text).length <= 6) {
    // a short message that is nothing but heavy swearing at the bot: the model let it pass
    if (await punishRude("فحش رکیک به ربات (فیلتر پشتیبان)")) return;
  }

  const used = out.route === "ac" ? out.cards.map((i) => cards[i]).filter(Boolean) : [];
  let reply = polish(out.reply, text, out.route);
  // an action that changes the reply (reminders, memory) runs first
  if (out.act && isPre(out.act)) {
    const r = await runPre({ ...m, message_id: target }, out.act, live.memory);
    if (r.replace) reply = r.text;
    else if (r.text) reply = out.reply ? `${reply}\n${r.text}` : r.text;
  }
  // the bot must not say the very same thing twice in a row
  const lastBot = [...memory].reverse().find((x) => x.role === "bot");
  if (again && lastBot && sameText(lastBot.text, reply) && !out.act) {
    await rpc("note", { p_what: "chat_repeat" }).catch(() => null);
    return;
  }
  if (out.route === "ac" && !used.length && text && worthUnanswered(text)) {
    const hash = await sha256Hex(`unanswered|${normalizeQuestion(text)}`);
    await rpc("kb_unanswered_add", { p_hash: hash, p_question: text.slice(0, 500), p_chat: m.chat.id }).catch(() =>
      null
    );
  }
  const keep = used.length ? Math.max(keepMin, ANSWER_KEEP_MIN) : keepMin;
  const sent = await finish(
    reply,
    out.route,
    used.length ? { reply_markup: feedback(used[0].id) } : {},
    keep,
  );
  if (!sent?.message_id) return;
  if (out.act && !isPre(out.act)) await runPost(m, out.act, Number(sent.message_id));
  try {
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
  } finally {
    await remember();
  }
}
