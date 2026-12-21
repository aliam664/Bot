// Chat in groups («💬 گپ»): a tag of @UHM009_BOT or a reply to ANY message of the bot (its
// own replies, but also the score table, a game board, the welcome, the guide …) is a chat
// turn — no question words needed, no gap between messages, not counted against the 5
// questions a day (hidden caps per member / group instead, see the panel). The games' moves
// never get here: uhm-wordle, the number games and the word chain take them earlier.
//
//   push     the message is stored as pending (uhm_ai_chat_push); "typing…" at once
//   debounce a message that looks finished (a question mark, «!», an emoji, a sticker, a
//            sentence of 4+ words) waits only 0.3 s, a short unfinished one 1.2 s; then only
//            the member's newest pending message answers — with the texts of the others merged
//            in (uhm_ai_chat_claim also gives the memory: the last 10 turns within 45 minutes)
//   one call persona.ts: behaviour label FIRST, then route (chat / bot guide / Assetto Corsa
//            cards / bored → a game), act, sticker and the reply LAST; thinking "minimal",
//            at most 500 tokens, a compact prompt (the games guide and the full self-knowledge
//            only when the message is about them). The race (pool.ts): when the first model
//            has not written anything for 2.5 s the next one starts too; the first to write wins.
//   live     the reply streams (live.ts): the first words go out as soon as the model has
//            written them, then the same message is edited about once a second; only after
//            "mod":"none" was written (a turn aimed at the bot never shows a wrong text).
//   send     polished reply (the last edit), deleted after chat_keep_min (15) minutes; a reply
//            to it is again a chat turn. A label other than "none" goes to moderation.ts.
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
//   sticker  the model may add a sticker (or answer with one alone): stickers.ts picks a ready
//            one of that feeling (no repeats, cool-downs, friendly-only for the members the
//            admins marked so) — never under technical help, moderation or a sad message.
//            A sticker sent as a reply to the bot is a chat turn too («[استیکر 😂: …]»).
//   reply    the message the member replied to goes into the prompt («پیامی که … ریپلای کرده»)
//   bank     every general reply is kept with its sentence (bank.ts); when no AI model can
//            answer (limits / tokens used up, every model failing, an unusable answer) the
//            bot answers from those kept replies — or a ready one for a greeting / thanks —
//            instead of «try again» (the admins are still told, with what was said).
import { alertAdmins } from "../_shared/alert.ts";
import { aiFailed } from "./alerts.ts";
import { hasSetup, setupLine } from "./insight.ts";
import { noteUnanswered } from "./unanswered.ts";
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
import {
  buildChatMessages,
  type ChatContext,
  type ChatOut,
  dropFakeActs,
  dropStickerClaims,
  needsGuide,
  needsSelf,
  parseChatOut,
  polish,
  streamableReply,
  type Turn,
} from "./persona.ts";
import { complete, type CompleteOptions } from "./pool.ts";
import { liveMode, LiveReply } from "./live.ts";
import { clip, faNum } from "./text.ts";
import { isPre, runPost, runPre, tehranStamp } from "./actions.ts";
import { type Fallback, fallbackReply, keepReply } from "./bank.ts";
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
import { liveOf, selfBrief, selfKnowledge } from "./self.ts";
import {
  askedTag,
  asTag,
  pickSticker,
  repliedText,
  SAD,
  sendSticker,
  STICKER_ASK,
  stickerOf,
  stickerTurnText,
  type Tag,
  TAG_FA,
} from "./stickers.ts";

/** One member's messages within this time are answered together (a short, unfinished message). */
export const CHAT_DEBOUNCE_MS = 1200;
/** …and a message that looks finished waits only this long (a quick second message still joins). */
export const CHAT_DEBOUNCE_DONE_MS = 300;

/** Ends like a finished message: ? ! . … an emoji or a closing bracket / quote. */
const DONE_END = /(?:[؟?!.…»)\]]|\p{Extended_Pictographic}|\uFE0F)\s*$/u;

/** How long to wait for more messages of the same member before answering. */
export function debounceFor(t: ChatTrigger): number {
  const text = String(t.text || "").trim();
  if (t.sticker || !text) return CHAT_DEBOUNCE_DONE_MS;
  if (DONE_END.test(text)) return CHAT_DEBOUNCE_DONE_MS;
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words >= 4) return CHAT_DEBOUNCE_DONE_MS; // a whole sentence
  return CHAT_DEBOUNCE_MS;
}
/** Cards given to a chat turn that looks technical. */
export const CHAT_CARDS = 3;

const MENTION = new RegExp(`@${BOT_USERNAME}(?!\\w)`, "gi");

export interface ChatTrigger {
  /** The text without the tag. */
  text: string;
  mentioned: boolean;
  /** The replied message when it is the bot's (any of its messages). */
  replyTo: number | null;
  /** A sticker sent as a reply to the bot (its text is «[استیکر …]»). */
  sticker?: boolean;
}

/** A text message for the bot (tag / reply to the bot)? Decided without I/O. */
export function chatTrigger(m: any): ChatTrigger | null {
  if (!isGroupChat(m?.chat) || !m.from?.id || m.from.is_bot) return null;
  if (m.via_bot || m.forward_origin || m.forward_date) return null;
  const st = typeof m.text !== "string" ? stickerOf(m) : null;
  if (st) {
    if (!BOT_ID || Number(m.reply_to_message?.from?.id) !== BOT_ID) return null;
    return {
      text: stickerTurnText(st.emoji, null),
      mentioned: false,
      replyTo: Number(m.reply_to_message.message_id) || null,
      sticker: true,
    };
  }
  if (typeof m.text !== "string") return null;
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

const stickerName = (tag: Tag) => TAG_FA[tag];

/**
 * Models never used for a chat turn: Gemini 4 Hydrogen always thinks (a short answer comes back
 * empty), Gemma 4 26B needs ~14 s and writes its thoughts (measured 2026-12-15). The slower
 * Gemini flash versions (3.7 / 3.8) are ranked after the quick ones instead (providers.ts).
 */
export const SLOW_FOR_CHAT = /hydrogen|^gemma-4-26b/;

/** The answer must start within this long, or the next model joins the race. */
export const CHAT_RACE_MS = 2_500;

export const CHAT_AI: CompleteOptions = {
  // a JSON with a reply of 1–5 lines; thinking "minimal" (Gemini 3 flash) / "low" (gpt-oss)
  maxTokens: 500,
  budgetMs: 14_000,
  callTimeoutMs: 7_000,
  attempts: 4,
  raw: true,
  temperature: 0.75,
  prefer: ["gemini", "groq"],
  skip: SLOW_FOR_CHAT,
  tier: "chat",
  effort: "minimal",
  raceAfterMs: CHAT_RACE_MS,
};

/** A message that asks for a score — answered with how to send a photo when there is none. */
export const SCORE_ASK =
  /(?:نمره|امتیاز)\s*(?:بده|بدید|بدین|میدی|می‌دی|بهم|به\s*(?:این|عکسم))|(?:نمره|امتیاز)\s*(?:عکسم|عکس\s*من)|\brate\s+(?:it|this|me)\b/iu;

export const BUSY_TEXT = "😴 یه لحظه نفسم بند اومد! چند دقیقه دیگه دوباره صدام کن.";
export const FAIL_TEXT = "😅 الان نتونستم درست جواب بدم؛ یه بار دیگه بگو؟";
/** A sticker was asked for, but none is free right now (cool-down, all used a moment ago). */
export const NO_STICKER_TEXT = "😅 استیکرام یه لحظه نفسشون گرفت؛ چند ثانیه دیگه دوباره بخواه!";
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

/** The replied text (repliedText: spaces folded, 200 chars) is this message of the bot. */
export const sameQuote = (said: string, quoted: string) =>
  String(said || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 200) === quoted;

/** What the admins read when the member got an answer from the bank instead. */
export const bankImpact = (fb: Fallback) =>
  fb.kind === "bank"
    ? `ربات به‌جاش از حافظه‌ی جواب‌ها جواب داد («${clip(fb.matched || "", 40)}» → «${clip(fb.text, 80)}»).`
    : `ربات به‌جاش یه جواب آماده داد («${clip(fb.text, 80)}»).`;

/** Asking for one more round / game is meant to be repeated («یه دست دیگه», «یکی دیگه»…). */
export const AGAIN_OK =
  /(?:یه|یک|1)\s*(?:دست|دور|بازی|راند|سوال|کلمه|وردل|دوز|کوییز|کوئیز)\s*(?:ی\s*)?دیگه|یکی\s*دیگه|دوباره\s*(?:بازی|بزنیم|بریم)|\bagain\b|\brematch\b/iu;

/** How many times the member already said this same text AND got an answer (0 for «یه دست دیگه»). */
export function repeats(text: string, memory: Turn[]): number {
  if (AGAIN_OK.test(text)) return 0;
  return memory.filter((t, i) => t.role === "user" && memory[i + 1]?.role === "bot" && sameText(t.text, text))
    .length;
}

/** The whole chat turn (after the response: EdgeRuntime.waitUntil). */
export async function runChat(m: any, t: ChatTrigger, pendingId: number) {
  const started = Date.now();
  await typing(m);
  await sleep(debounceFor(t));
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
  /** A message the bot sent (text or sticker): remembered and the style counted. */
  const recordSent = async (messageId: number, said: string, kind: string) => {
    await rpc("chat_reply", {
      p_chat: m.chat.id,
      p_user: m.from.id,
      p_message: messageId,
      p_text: said,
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
    return { message_id: messageId };
  };
  /** The streamed message (when the reply was shown live) gets its final text instead of a new one. */
  let streamed: LiveReply | null = null;
  const finish = async (reply: string, kind: string, extra: Record<string, unknown> = {}, keep = keepMin) => {
    // the streamed message gets the final text (finish sends a normal one when nothing was shown)
    const lr = streamed;
    streamed = null; // only the reply itself; later messages are new ones
    const sent = lr
      ? await lr.finish(reply, extra, keep)
      : await sendGroup(replyBody(m, target, reply, extra), keep).catch(() => null);
    if (!sent?.message_id) return null;
    await recordSent(Number(sent.message_id), reply.replace(/<[^>]+>/g, ""), kind);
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
    const kept = Number(await rpc("bank_forget", { p_user: m.from.id }).catch(() => 0)) || 0;
    await rpc("note", { p_what: "memory_forget" }).catch(() => null);
    return void (await sendGroup(replyBody(m, target, gone || kept ? FORGOT_TEXT : NOTHING_TO_FORGET), keepMin).catch(
      () => null,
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
  // a setup the scanner found (not typed by the member): asked once to confirm, on a technical question
  const ins = profile?.insight;
  if (cards.length && hasSetup(ins?.setup) && !ins?.self_setup) {
    if (await rpc("once_claim", { p_key: `setup_ask:${m.from.id}` }).catch(() => false)) {
      notes.push(
        `آخر جوابت کوتاه و طبیعی یه بار بپرس سیستمش «${
          setupLine(ins!.setup, 4)
        }»ـه یا نه، و اگه نه با دستور /mysetup درستش کنه (فقط همین یه بار).`,
      );
    }
  }
  const finglish = isFinglish(text);
  const stickerTags: string[] = live.sticker === "off" || SAD.test(text)
    ? []
    : (Array.isArray(c.stickers) ? c.stickers : []).map(String);
  const quotedText = repliedText(m);
  const extra = {
    // the full self-knowledge / games guide only when the message is about them (a small prompt is faster)
    self: needsSelf(text) || needsSelf(quotedText || "") ? selfKnowledge(live) : selfBrief(live),
    guide: needsGuide(text, quotedText || ""),
    profile: profileBlock(profile),
    style: styleHint(profile, finglish),
    notes,
    date: tehranStamp().date,
    stickers: stickerTags,
    quoted: quotedText
      ? {
        bot: !!t.replyTo,
        name: String(m.reply_to_message?.from?.first_name || ""),
        // the bot's own message: the full text it remembers (a reply to a sticker has none)
        text: quotedText,
      }
      : null,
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

  /**
   * No AI answer: a kept reply to the same / a similar sentence, or a ready one for a greeting.
   * Sent like a normal reply (a reply to it is again a chat turn). Null = nothing fits.
   */
  const fromBank = async (): Promise<Fallback | null> => {
    if (!text || again) return null;
    const fb = await fallbackReply(text, {
      finglish,
      name: profile?.nick || ctx.name,
      avoid: memory.filter((x) => x.role === "bot").slice(-3).map((x) => x.text),
    });
    if (!fb) return null;
    const sent = await finish(fb.text, fb.kind);
    // counted by chat_reply as chat_bank / chat_canned (the panel's «امروز»)
    return sent?.message_id ? fb : null;
  };

  await typing(m);
  // Live: the reply shows while it is written — not for a repeated text (the reply may be
  // dropped), a vulgar one (the back-up filter may punish) or a sticker request.
  const stream = !again && !isRude(text) && !STICKER_ASK.test(text)
    ? new LiveReply({ mode: liveMode(m.chat.id), body: replyBody(m, target, ""), keepMin })
    : null;
  const res = await complete(buildChatMessages(text || EMPTY_TEXT, ctx, memory, cards, extra), {
    ...CHAT_AI,
    ...(stream ? { onText: (raw: string) => stream.push(streamableReply(raw) || "") } : {}),
  });
  /** The turn ends without the streamed text: whatever was shown (or is on its way) goes. */
  const shown = async () => {
    await stream?.cancel();
  };
  if (!res.ok) {
    await shown();
    if (isRude(text) && (await punishRude("فحش رکیک به ربات"))) return;
    await rpc("note", { p_what: res.exhausted ? "chat_busy" : "chat_fail" }).catch(() => null);
    const fb = await fromBank();
    if (!fb) await say(res.exhausted ? BUSY_TEXT : FAIL_TEXT);
    await aiFailed("chat", res, m, !fb, fb ? bankImpact(fb) : undefined);
    return;
  }
  const timing = () =>
    rpc("latency_add", {
      p_kind: "chat",
      p_first: stream?.shownAt ? stream.shownAt - started : Date.now() - started,
      p_total: Date.now() - started,
      p_provider: res.provider,
      p_model: res.model,
    }).catch(() => null);
  const out: ChatOut | null = parseChatOut(res.text, cards.length);
  if (out && !stickerTags.includes(out.sticker as string)) out.sticker = null;
  // «یه استیکر بفرست»: a sticker goes out even when the model named none / one without stickers
  const stickerTalk = STICKER_ASK.test(text);
  const askedSticker = stickerTalk && stickerTags.length > 0;
  if (out && askedSticker && !out.sticker && out.mod === "none" && !out.act) {
    out.sticker = askedTag(stickerTags, null);
  }
  if (!out || (!out.reply && out.mod === "none" && !out.act && !out.sticker)) {
    await shown();
    if (isRude(text) && (await punishRude("فحش رکیک به ربات"))) return;
    await rpc("note", { p_what: "chat_fail" }).catch(() => null);
    const fb = await fromBank();
    if (!fb) await say(FAIL_TEXT);
    await alertAdmins("uhm-ai-assistant", {
      part: "chat",
      error: "جواب هوش مصنوعی قابل استفاده نبود (خالی یا خراب)",
      detail: `${res.provider} · ${res.model}: ${clip(res.text.replace(/\s+/g, " "), 160)}`,
      message: m,
      told: !fb,
      ...(fb ? { impact: bankImpact(fb) } : {}),
      cooldownMin: 30,
    });
    return;
  }

  // Behaviour: only what is aimed at the bot (the label says so); the reply is not sent then.
  if (out.mod !== "none" && c.mod !== "off") {
    await shown(); // never happens: nothing is shown before "mod":"none"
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
  // an empty reply stays empty (a sticker alone, or the action speaks)
  let reply = String(out.reply || "").trim() ? dropFakeActs(polish(out.reply, text, out.route), !!out.act) : "";
  // a sticker never goes under technical help, the bot guide or a card answer
  const stickerTag: Tag | null = out.sticker && out.mod === "none" &&
      (out.route === "chat" || out.route === "bored" || askedSticker) && !used.length
    ? asTag(out.sticker)
    : null;
  // an action that changes the reply (reminders, memory) runs first
  if (out.act && isPre(out.act)) {
    const r = await runPre({ ...m, message_id: target }, out.act, live.memory);
    if (r.replace) reply = r.text;
    else if (r.text) reply = out.reply ? `${reply}\n${r.text}` : r.text;
  }
  // the bot must not say the very same thing twice in a row
  const lastBot = [...memory].reverse().find((x) => x.role === "bot");
  if (again && lastBot && sameText(lastBot.text, reply) && !out.act) {
    await shown();
    await rpc("note", { p_what: "chat_repeat" }).catch(() => null);
    return;
  }
  if (out.route === "ac" && !used.length && text && worthUnanswered(text)) {
    await noteUnanswered({
      question: text,
      chat: m.chat.id,
      message: target,
      user: m.from.id,
      name: playerName(m.from),
    }).catch(() => null);
  }
  const keep = used.length ? Math.max(keepMin, ANSWER_KEEP_MIN) : keepMin;
  const picked = stickerTag ? await pickSticker(m.chat.id, m.from.id, stickerTag, askedSticker ? "ask" : "chat") : null;
  // «بفرما اینم یه استیکر» without a sticker would be a lie
  if (!picked && reply) reply = dropStickerClaims(reply, stickerTalk);
  if (!reply && !picked && askedSticker && !out.act) reply = NO_STICKER_TEXT;
  if (!reply && !picked) {
    // nothing left to say (the claim was dropped, or no sticker of that feeling is free)
    await shown();
    if (!out.act) {
      await rpc("note", { p_what: "chat_fail" }).catch(() => null);
      return say(FAIL_TEXT);
    }
    reply = "🙂";
  }
  let sent: any = null;
  if (reply) {
    streamed = stream;
    sent = await finish(
      reply,
      out.route,
      used.length ? { reply_markup: feedback(used[0].id) } : {},
      keep,
    );
    if (!sent?.message_id) return;
    await timing();
  } else await shown(); // a sticker alone answers
  if (picked) {
    // with a text: right after it, as a reply to the member; alone: it is the answer
    const st = await sendSticker(
      {
        chat_id: m.chat.id,
        reply_parameters: { message_id: target, allow_sending_without_reply: true },
        ...threadOf(m),
      },
      picked,
      keepMin,
      reply ? { kind: "chat", user: m.from.id } : null,
    );
    if (!reply) {
      if (!st?.message_id) return say(FAIL_TEXT);
      sent = await recordSent(Number(st.message_id), `[استیکر: ${stickerName(picked.tag)}]`, out.route);
    }
  }
  if (!sent?.message_id) return;
  if (out.act && !isPre(out.act)) await runPost(m, out.act, Number(sent.message_id));
  if (reply) {
    await keepReply({
      prompt: text,
      reply,
      route: out.route,
      mod: out.mod,
      act: out.act,
      again,
      quotedOther: !!quotedText && !memory.some((x) => x.role === "bot" && sameQuote(x.text, quotedText)),
      notes: notes.length,
      cards: used.length,
    }, { chat: m.chat.id, user: m.from.id, finglish, names: [ctx.name, profile?.nick, playerName(m.from)] });
  }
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
