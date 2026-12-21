// Chat, behaviour rules and the photo contest of uhm-ai-assistant end to end (fake Telegram,
// database and AI providers): tag / reply → one AI call → polished reply; debounce and the
// hidden caps; warning, the verified 32-second mute (lifted when Telegram makes it
// permanent), no rights → ignore + admins told, admins never muted, severe → deleted +
// «🔓 رفع سکوت»; photo scores out of 100 by two (or three) judges, one photo a day, the
// ranking, the Friday announcement; the panel «💬 گپ، رفتار و عکس».
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { BOT_ID, loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { ADMIN, bot, callback, GROUP, groupMsg, hook, job, privateChat, replyTo, user } from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");

const run = (s: Omit<Scenario, "name">) => {
  auto.resetAutoCaches();
  mod.resetModCaches();
  return runScenario(handler, "uhm-ai-assistant", { name: "t", ...s });
};
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const rpcBodies = (t: TraceEntry[], name: string) =>
  fetches(t).filter((e) => e.url.endsWith(`/rest/v1/rpc/uhm_ai_${name}`)).map((e) => e.body);
const response = (t: TraceEntry[]) => t.find((e) => e.kind === "response") as any;
const handled = (t: TraceEntry[]) => JSON.parse(response(t).text).handled;
const LOOKING = "📸 دارم نگاه می‌کنم…";
/** The messages sent to the group, without the «looking at the photo» status (deleted at the end). */
const groupSends = (t: TraceEntry[]) =>
  tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP && b.text !== LOOKING);
const statusOf = (t: TraceEntry[]) => tgCalls(t, "sendMessage").find((b) => b.text === LOOKING);
const adminSends = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.chat_id === 111 || b.chat_id === 222);

const NOW = 1796464803; // 2026-12-05T10:00:03Z, the world's clock
const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const groq = { key_id: 2, provider: "groq", model: "openai/gpt-oss-120b", secret: FAKE.groq };
const groqSees = { key_id: 2, provider: "groq", model: "meta-llama/llama-4-scout-17b-16e-instruct", secret: FAKE.groq };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });
const out = (v: Record<string, unknown>) =>
  answer(JSON.stringify({ reply: "", route: "chat", cards: [], mod: "none", why: "", ...v }));

const tag = (text: string, extra: Record<string, unknown> = {}) => groupMsg(`@UHM009_BOT ${text}`, extra);
const claim = (texts: string[], extra: Record<string, unknown> = {}) => ({
  ok: true,
  chat_id: GROUP,
  user_id: 501,
  message_id: 777,
  texts,
  memory: [],
  mod: "on",
  keep: 15,
  ...extra,
});
const chatDb = (texts: string[], extra: Record<string, unknown> = {}, db: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_chat_push": { id: 91 },
  "rpc:uhm_ai_chat_claim": claim(texts, extra),
  "rpc:uhm_ai_candidates": [groq, gemini],
  ...db,
});

// ─── chat ────────────────────────────────────────────────────────────────────────────
Deno.test("chat: a tag is a chat turn — typing, debounce claim, Gemini first, polished reply remembered", async () => {
  const calls: any[] = [];
  const t = await run({
    request: { headers: hook, body: tag("سلام خوبی؟") },
    db: chatDb(["سلام خوبی؟"], { memory: [{ role: "user", text: "قبلی" }, { role: "bot", text: "جواب قبلی" }] }),
    http: {
      "generativelanguage.googleapis.com": (body: any) => {
        calls.push(body);
        return out({ reply: "به عنوان یک هوش مصنوعی احساس ندارم. سلام رفیق! توپ توپم 😎🔥🎉🚗" });
      },
      "api.groq.com": () => {
        throw new Error("Groq must not be called when Gemini answers");
      },
    },
  });
  assertEquals(handled(t), true);
  const push = rpcBodies(t, "chat_push")[0];
  assertEquals([push.p_chat, push.p_user, push.p_text, push.p_mentioned, push.p_reply_to], [
    GROUP,
    501,
    "سلام خوبی؟",
    true,
    null,
  ]);
  assertEquals(tgCalls(t, "sendChatAction")[0].action, "typing");
  assertEquals(rpcBodies(t, "chat_claim")[0], { p_id: 91, p_unlimited: false });
  assertEquals(rpcBodies(t, "quota_take").length, 0, "chat does not use the question quota");
  assertEquals(rpcBodies(t, "cache_get").length, 0, "chat is not cached");
  assertEquals(calls.length, 1);
  const system = calls[0].messages[0].content;
  assert(system.includes("دستیار UHM"), "persona");
  assert(system.includes("Ali") && system.includes("Test group") && system.includes("۱۳:۳۰"), "context");
  assert(calls[0].messages[1].content.includes("جواب قبلی"), "memory");
  const sent = groupSends(t)[0];
  assertEquals(sent.text, "سلام رفیق! توپ توپم 😎", "no 'as an AI', one emoji when the member wrote none");
  assertEquals(sent.reply_parameters.message_id, 777);
  assert(rpcBodies(t, "chat_reply")[0].p_message > 5000);
  assertEquals(rpcBodies(t, "chat_reply")[0], {
    p_chat: GROUP,
    p_user: 501,
    p_message: rpcBodies(t, "chat_reply")[0].p_message,
    p_text: sent.text,
    p_kind: "chat",
  });
  const keep = fetches(t).filter((e) => e.url.endsWith("/uhm_cleanup_extend"))[0].body.p_minutes;
  assertEquals(keep, 15);
});

/** A streamed (SSE) answer, the JSON in the order the persona asks for: the label first, the reply last. */
const streamOut = (v: Record<string, unknown>, cut = 6) => {
  const raw = JSON.stringify({ mod: "none", why: "", route: "chat", cards: [], act: null, ...v });
  const pieces: string[] = [];
  for (let i = 0; i < raw.length; i += cut) pieces.push(raw.slice(i, i + cut));
  return {
    __status: 200,
    __headers: { "content-type": "text/event-stream" },
    __text: pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("") +
      "data: [DONE]\n\n",
  };
};
const gemini36 = { key_id: 1, provider: "gemini", model: "gemini-3.6-flash", secret: FAKE.gemini };

Deno.test("chat: the reply streams — first words as a reply, the same message edited to the final text", async () => {
  const calls: any[] = [];
  const t = await run({
    request: { headers: hook, body: tag("یه جوک بگو") },
    db: chatDb(["یه جوک بگو"], {}, { "rpc:uhm_ai_candidates": [gemini36, groq] }),
    http: {
      "generativelanguage.googleapis.com": (body: any) => (
        calls.push(body),
          streamOut({ reply: "یه بار یه راننده رفت تو پیت‌استاپ، گفتن لاستیک عوض کنیم؟ گفت نه، دنده رو عوض کنید! 😄" })
      ),
    },
  });
  // a chat call: streamed, thinking minimal, a capped answer
  assertEquals([calls[0].stream, calls[0].reasoning_effort], [true, "minimal"]);
  assert(calls[0].max_tokens <= 500);
  const first = groupSends(t)[0];
  assert(first.text.endsWith(" ▍"), first.text);
  assertEquals(first.reply_parameters.message_id, 777);
  assertEquals(groupSends(t).length, 1, "one message, edited");
  const edits = tgCalls(t, "editMessageText");
  const last = edits[edits.length - 1];
  assertEquals(last.text, "یه بار یه راننده رفت تو پیت‌استاپ، گفتن لاستیک عوض کنیم؟ گفت نه، دنده رو عوض کنید! 😄");
  const reply = rpcBodies(t, "chat_reply")[0];
  assertEquals([reply.p_message, reply.p_text], [last.message_id, last.text]);
  // the speed is measured (first visible text / the whole answer)
  const lat = rpcBodies(t, "latency_add")[0];
  assertEquals([lat.p_kind, lat.p_provider, lat.p_model], ["chat", "gemini", "gemini-3.6-flash"]);
  assert(lat.p_first <= lat.p_total);
});

Deno.test("chat: an offence aimed at the bot never shows a text (the label comes first)", async () => {
  const t = await run({
    request: { headers: hook, body: tag("خیلی خنگی") },
    db: chatDb(["خیلی خنگی"], {}, {
      "rpc:uhm_ai_candidates": [gemini36],
      "rpc:uhm_ai_mod_mode": "on",
      "rpc:uhm_ai_offense_prior": 0,
    }),
    tg: { getChatMember: member(NOW + 32) },
    http: {
      "generativelanguage.googleapis.com": streamOut({
        mod: "medium",
        cat: "insult",
        why: "توهین به ربات",
        reply: "این متن نباید هیچ‌وقت دیده بشه چون برچسب رفتار داره",
      }),
    },
  });
  assert(!tgCalls(t, "sendMessage").some((b) => String(b.text).includes("نباید هیچ‌وقت")));
  assertEquals(tgCalls(t, "editMessageText").length, 0);
  assertEquals(rpcBodies(t, "offense_add").length, 1);
});

Deno.test("chat: a reply to an assistant message counts even without a question", async () => {
  const t = await run({
    request: { headers: hook, body: groupMsg("خخخ عالی بود", replyTo(bot)) },
    db: chatDb(["خخخ عالی بود"]),
    http: { "generativelanguage.googleapis.com": out({ reply: "😄 قابلی نداشت!" }) },
  });
  assertEquals(handled(t), true);
  assertEquals(rpcBodies(t, "chat_push")[0].p_reply_to, 600);
  assertEquals(rpcBodies(t, "chat_push")[0].p_mentioned, false);
  assertEquals(groupSends(t)[0].text, "😄 قابلی نداشت!");
});

Deno.test("chat: a newer message of the same member answers — this one stays silent", async () => {
  const t = await run({
    request: { headers: hook, body: tag("یه چیز دیگه") },
    db: { "rpc:uhm_ai_chat_push": { id: 90 }, "rpc:uhm_ai_chat_claim": null },
  });
  assertEquals(handled(t), true);
  assertEquals(groupSends(t).length, 0);
  assertEquals(rpcBodies(t, "candidates").length, 0);
});

Deno.test("chat: hidden caps — one friendly notice, later silence; ignored members get nothing", async () => {
  const first = await run({
    request: { headers: hook, body: tag("بازم سلام") },
    db: {
      "rpc:uhm_ai_chat_push": { id: 1 },
      "rpc:uhm_ai_chat_claim": { ok: false, reason: "user_daily", notice: true },
    },
  });
  assert(groupSends(first)[0].text.includes("امروز حسابی گپ زدیم"));
  assertEquals(rpcBodies(first, "chat_cap_noted")[0], { p_chat: GROUP, p_user: 501, p_reason: "user_daily" });

  const later = await run({
    request: { headers: hook, body: tag("بازم سلام") },
    db: {
      "rpc:uhm_ai_chat_push": { id: 2 },
      "rpc:uhm_ai_chat_claim": { ok: false, reason: "group_daily", notice: false },
    },
  });
  assertEquals(groupSends(later).length, 0);

  const ignored = await run({
    request: { headers: hook, body: tag("سلام") },
    db: { "rpc:uhm_ai_chat_push": { ignored: true } },
  });
  assertEquals([handled(ignored), groupSends(ignored).length], [true, 0]);
});

Deno.test("chat: an Assetto Corsa question uses the cards (👍/👎 + hit), without a card it goes to unanswered", async () => {
  const card = { id: 23, problem: "تصویر موقع حرکت تار و کشیده می‌شه", solution: "Motion Blur رو صفر کن.", rank: 0.9 };
  const t = await run({
    request: { headers: hook, body: tag("تصویر بازی موقع حرکت تار میشه چیکار کنم") },
    db: chatDb(["تصویر بازی موقع حرکت تار میشه چیکار کنم"], {}, {
      "rpc:uhm_ai_kb_search": { rev: 140, items: [] },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...card, sim: 0.86 }] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
    }),
    http: {
      "generativelanguage.googleapis.com": (body: any, url: URL) =>
        url.pathname.includes(":batchEmbedContents")
          ? {
            __status: 200,
            __body: { embeddings: body.requests.map(() => ({ values: [1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1] })) },
          }
          : out({ reply: "Motion Blur رو از تنظیمات صفر کن.", route: "ac", cards: [1] }),
    },
  });
  const sent = groupSends(t)[0];
  assertEquals(sent.reply_markup.inline_keyboard[0][0].callback_data, "ai:fb:23:1");
  assertEquals(rpcBodies(t, "kb_hit")[0], { p_ids: [23] });
  assertEquals(rpcBodies(t, "chat_reply")[0].p_kind, "ac");
  assertEquals(fetches(t).filter((e) => e.url.endsWith("/uhm_cleanup_extend"))[0].body.p_minutes, 30);
  assertEquals(sent.text, "Motion Blur رو از تنظیمات صفر کن.");

  const none = await run({
    request: { headers: hook, body: tag("فلان مود عجیب کار نمیکنه چرا") },
    db: chatDb(["فلان مود عجیب کار نمیکنه چرا"]),
    http: {
      "generativelanguage.googleapis.com": out({ reply: "اینو هنوز دقیق نمی‌دونم 🙏", route: "ac", cards: [] }),
    },
  });
  assertEquals(groupSends(none)[0].text, "اینو هنوز دقیق نمی‌دونم 🙏");
  assertEquals(rpcBodies(none, "kb_unanswered_add")[0].p_question, "فلان مود عجیب کار نمیکنه چرا");
});

Deno.test("chat: no AI slot and nothing in the reply bank → a short busy line, nothing remembered", async () => {
  const q = "نظرت درباره بارون چیه";
  const t = await run({
    request: { headers: hook, body: tag(q) },
    db: { ...chatDb([q]), "rpc:uhm_ai_candidates": [], "rpc:uhm_ai_capacity": { available: 0 } },
  });
  assert(groupSends(t)[0].text.includes("چند دقیقه دیگه"));
  assertEquals(rpcBodies(t, "chat_reply").length, 0);
  assertEquals(rpcBodies(t, "bank_find")[0].p_norm, "نظرت درباره بارون چیه");
});

// ─── the reply bank ──────────────────────────────────────────────────────────────────
Deno.test("bank: a good general reply is kept with its sentence (the member's name → {name})", async () => {
  const t = await run({
    request: { headers: hook, body: tag("سلاااام، چطوری؟؟") },
    db: chatDb(["سلاااام، چطوری؟؟"]),
    http: { "generativelanguage.googleapis.com": out({ reply: "سلام Ali! توپ توپم 😎 تو چطوری؟" }) },
  });
  const kept = rpcBodies(t, "bank_add");
  assertEquals(kept.length, 1);
  assertEquals(kept[0].p_norm, "سلام چطوری");
  assertEquals(kept[0].p_prompt, "سلاااام، چطوری؟؟");
  assertEquals(kept[0].p_answer, "سلام {name}! توپ توپم 😎 تو چطوری؟");
  assertEquals([kept[0].p_chat, kept[0].p_user, kept[0].p_route, kept[0].p_finglish], [GROUP, 501, "chat", false]);
});

Deno.test("bank: personal, card, action and context-only replies are not kept", async () => {
  const cases: [string, Record<string, unknown>][] = [
    ["چی ازم یادته درباره سیستمم", { reply: "یادمه کارت گرافیکت 3060ـه" }],
    ["آره", { reply: "باشه پس 😎" }],
    ["یه وردل بیار", { reply: "اینم وردل!", act: { type: "game", game: "wordle" } }],
    ["ساعت چنده", { reply: "الان ساعت ۱۳:۳۰ـه" }],
  ];
  for (const [text, v] of cases) {
    const t = await run({
      request: { headers: hook, body: tag(text) },
      db: chatDb([text]),
      http: { "generativelanguage.googleapis.com": out(v) },
    });
    assertEquals(rpcBodies(t, "bank_add").length, 0, text);
  }
});

Deno.test("bank: every model fails → a kept answer for the same sentence, sent as a normal chat reply", async () => {
  const t = await run({
    request: { headers: hook, body: tag("سلام چطوریییی") },
    db: chatDb(["سلام چطوریییی"], {}, {
      "rpc:uhm_ai_bank_find": {
        on: true,
        items: [
          { id: 4, norm: "سلام چطوری", answer: "سلام {name}! توپ توپم 😎", used: 3 },
          { id: 5, norm: "بارون میاد", answer: "☔️ عشقه" },
        ],
      },
    }),
    http: {
      "generativelanguage.googleapis.com": { __status: 500, __text: "boom" },
      "api.groq.com": { __status: 503, __text: "over capacity" },
    },
  });
  assertEquals(groupSends(t).map((b) => b.text), ["سلام Ali! توپ توپم 😎"]);
  assertEquals(rpcBodies(t, "bank_use"), [{ p_id: 4 }]);
  assertEquals(rpcBodies(t, "chat_reply")[0].p_kind, "bank"); // remembered: a reply to it is a chat turn
  assertEquals(rpcBodies(t, "bank_add").length, 0); // never kept again
});

Deno.test("bank: nothing kept but a greeting → a friendly ready answer instead of «try again»", async () => {
  const t = await run({
    request: { headers: hook, body: tag("سلام") },
    db: { ...chatDb(["سلام"]), "rpc:uhm_ai_candidates": [], "rpc:uhm_ai_capacity": { available: 0 } },
  });
  const said = groupSends(t)[0].text;
  assert(!said.includes("چند دقیقه دیگه") && !said.includes("{name}"), said);
  assertEquals(rpcBodies(t, "chat_reply")[0].p_kind, "canned");
});

Deno.test("bank: «فراموشم کن» removes the member's kept sentences too", async () => {
  const t = await run({
    request: { headers: hook, body: tag("فراموشم کن") },
    db: { ...chatDb(["فراموشم کن"]), "rpc:uhm_ai_memory_forget": false, "rpc:uhm_ai_bank_forget": 3 },
  });
  assertEquals(rpcBodies(t, "bank_forget"), [{ p_user: 501 }]);
  assert(!groupSends(t)[0].text.includes("چیزی ازت"), groupSends(t)[0].text);
});

Deno.test("panel: «🗂 حافظه‌ی جواب‌ها» shows the numbers, deletes one, switches off, clears after asking", async () => {
  const view = {
    on: true,
    total: 2,
    sentences: 2,
    served: 5,
    embedded: 1,
    today_bank: 2,
    today_canned: 1,
    offset: 0,
    items: [{ id: 9, prompt: "سلام چطوری", answer: "سلام {name}! 😎", saved: 3, used: 4 }],
  };
  const db = { "rpc:uhm_ai_bank_view": view, "rpc:uhm_ai_bank_delete": true, "rpc:uhm_ai_bank_clear": 2 };
  const cb = (data: string) => callback(data, { chat: privateChat(ADMIN), from: user(ADMIN) });
  const open = await run({ request: { headers: hook, body: cb("ai:rb") }, db });
  const shown = tgCalls(open, "editMessageText")[0];
  assert(shown.text.includes("حافظه‌ی جواب‌ها") && shown.text.includes("‹اسم›"), shown.text);
  assert(shown.text.includes("امروز ۲"), "today from the bank");
  const data = shown.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(data.includes("ai:rb:d:9:0") && data.includes("ai:rb:x") && data.includes("ai:rb:t:0"), data.join());
  const del = await run({ request: { headers: hook, body: cb("ai:rb:d:9:0") }, db });
  assertEquals(rpcBodies(del, "bank_delete"), [{ p_id: 9 }]);
  const off = await run({ request: { headers: hook, body: cb("ai:rb:t:0") }, db });
  assertEquals(rpcBodies(off, "bank_set"), [{ p_on: false }]);
  const ask = await run({ request: { headers: hook, body: cb("ai:rb:x") }, db });
  assertEquals(rpcBodies(ask, "bank_clear").length, 0);
  const yes = await run({ request: { headers: hook, body: cb("ai:rb:xy") }, db });
  assertEquals(rpcBodies(yes, "bank_clear").length, 1);
});

// ─── behaviour ───────────────────────────────────────────────────────────────────────
const botAdmin = { status: "administrator", can_restrict_members: true, can_delete_messages: true };
const member = (until: number, extra: Record<string, unknown> = {}) => (body: any) =>
  body.user_id === BOT_ID ? botAdmin : { status: "restricted", until_date: until, can_send_messages: false, ...extra };

Deno.test("behaviour: first mild offence → polite warning, logged; no mute", async () => {
  const t = await run({
    request: { headers: hook, body: tag("ربات خنگ") },
    db: { ...chatDb(["ربات خنگ"]), "rpc:uhm_ai_offense_prior": 0 },
    tg: { getChatMember: member(NOW + 32) },
    http: { "generativelanguage.googleapis.com": out({ reply: "باشه", mod: "mild", why: "توهین سبک" }) },
  });
  assertEquals(tgCalls(t, "restrictChatMember").length, 0);
  assert(groupSends(t)[0].text.includes("Ali جان، بیا محترمانه گپ بزنیم"), groupSends(t)[0].text);
  const log = rpcBodies(t, "offense_add")[0];
  assertEquals([log.p_level, log.p_action, log.p_reason], ["mild", "warn", "توهین سبک"]);
  assertEquals(rpcBodies(t, "chat_reply").length, 0, "the model's reply is not sent");
});

Deno.test("behaviour: the warning is an assistant message — a reply to it continues the chat (seen live)", async () => {
  const t = await run({
    request: { headers: hook, body: tag("ربات خنگ") },
    db: { ...chatDb(["ربات خنگ"]), "rpc:uhm_ai_offense_prior": 0 },
    tg: { getChatMember: member(NOW + 32) },
    http: { "generativelanguage.googleapis.com": out({ reply: "باشه", mod: "mild", cat: "insult", why: "x" }) },
  });
  const reg = rpcBodies(t, "bot_msg_add");
  assertEquals(reg.length, 1);
  assertEquals([reg[0].p_chat, reg[0].p_kind, reg[0].p_user], [GROUP, "mod", 501]);
});

Deno.test("behaviour: a drug joke («بریم گل بکشیم») flagged by the model is no offence — a normal reply", async () => {
  const t = await run({
    request: { headers: hook, body: tag("جمعه هستی بریم گل بکشیم") },
    db: { ...chatDb(["جمعه هستی بریم گل بکشیم"]), "rpc:uhm_ai_offense_prior": 0 },
    tg: { getChatMember: member(NOW + 32) },
    http: {
      "generativelanguage.googleapis.com": out({ reply: "من فقط دود لاستیک می‌کشم 😎", mod: "mild", why: "مواد مخدر" }),
    },
  });
  assertEquals(rpcBodies(t, "offense_add").length, 0);
  assertEquals(tgCalls(t, "restrictChatMember").length, 0);
  assertEquals(groupSends(t)[0].text, "من فقط دود لاستیک می‌کشم 😎");
  assertEquals(rpcBodies(t, "chat_reply").length, 1);
});

Deno.test("behaviour: a repeat / medium offence → a real 32 s mute, verified with getChatMember", async () => {
  const t = await run({
    request: { headers: hook, body: tag("فحش") },
    db: { ...chatDb(["فحش"]), "rpc:uhm_ai_offense_prior": 1 },
    tg: { getChatMember: member(NOW + 32) },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "medium", why: "فحش به ربات" }) },
  });
  const mute = tgCalls(t, "restrictChatMember");
  assertEquals(mute.length, 1);
  assertEquals(mute[0], {
    chat_id: GROUP,
    user_id: 501,
    permissions: { can_send_messages: false },
    use_independent_chat_permissions: true,
    until_date: NOW + 32,
  });
  assert(mute[0].until_date - NOW >= 30, "never under Telegram's 30 s (= forever)");
  const checks = tgCalls(t, "getChatMember").map((b) => b.user_id);
  assertEquals(checks, [BOT_ID, 501], "rights first, then the verification");
  assert(groupSends(t)[0].text.startsWith("🤐 Ali جان، ۳۰ ثانیه استراحت"), groupSends(t)[0].text);
  assertEquals(rpcBodies(t, "offense_add")[0].p_action, "mute");
  assertEquals(adminSends(t).length, 0, "admins are only told about severe ones");
});

Deno.test("behaviour: Telegram made the mute permanent → lifted at once with the group's defaults", async () => {
  const t = await run({
    request: { headers: hook, body: tag("فحش") },
    db: { ...chatDb(["فحش"]), "rpc:uhm_ai_offense_prior": 2 },
    tg: {
      getChatMember: member(0),
      getChat: { id: GROUP, permissions: { can_send_messages: true, can_send_photos: false } },
    },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "medium", why: "فحش" }) },
  });
  const calls = tgCalls(t, "restrictChatMember");
  assertEquals(calls.length, 2);
  assertEquals(calls[1].permissions, { can_send_messages: true, can_send_photos: false });
  assertEquals(calls[1].until_date, undefined);
  const log = rpcBodies(t, "offense_add")[0];
  assertEquals([log.p_action, log.p_ignore_sec], ["failed", 30]);
});

Deno.test("behaviour: without the right to restrict → ignored for 30 s and the admins are told", async () => {
  const t = await run({
    request: { headers: hook, body: tag("فحش") },
    db: { ...chatDb(["فحش"]), "rpc:uhm_ai_offense_prior": 3 },
    tg: { getChatMember: (b: any) => (b.user_id === BOT_ID ? { status: "member" } : { status: "member" }) },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "medium", why: "فحش" }) },
  });
  assertEquals(tgCalls(t, "restrictChatMember").length, 0);
  assert(groupSends(t)[0].text.includes("۳۰ ثانیه جوابت رو نمی‌دم"));
  const log = rpcBodies(t, "offense_add")[0];
  assertEquals([log.p_action, log.p_ignore_sec], ["ignore", 30]);
  assertEquals(adminSends(t).length, 2);
  assert(adminSends(t)[0].text.includes("Ban users"));
});

Deno.test("behaviour: admins are never muted — a joke instead", async () => {
  const t = await run({
    request: { headers: hook, body: groupMsg("@UHM009_BOT فحش", { from: user(ADMIN) }) },
    db: chatDb(["فحش"], { user_id: ADMIN }),
    tg: { getChatMember: member(NOW + 32) },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "severe", why: "فحش رکیک" }) },
  });
  assertEquals(tgCalls(t, "restrictChatMember").length, 0);
  assertEquals(tgCalls(t, "deleteMessage").length, 0);
  assert(groupSends(t)[0].text.includes("ادمین‌ها رو نمی‌شه ساکت کرد"));
  assertEquals(rpcBodies(t, "offense_add")[0].p_action, "admin");
});

Deno.test("behaviour: severe → message deleted, mute, admins get «🔓 رفع سکوت»; the button lifts it", async () => {
  const t = await run({
    request: { headers: hook, body: tag("محتوای جنسی") },
    db: { ...chatDb(["محتوای جنسی"]), "rpc:uhm_ai_offense_prior": 0 },
    tg: { getChatMember: member(NOW + 33) },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "severe", why: "محتوای جنسی" }) },
  });
  assertEquals(tgCalls(t, "deleteMessage")[0], { chat_id: GROUP, message_id: 777 });
  assertEquals(tgCalls(t, "restrictChatMember").length, 1);
  const dm = adminSends(t);
  assertEquals(dm.length, 2);
  assert(dm[0].text.includes("تخلف شدید") && dm[0].text.includes("محتوای جنسی"), dm[0].text);
  assertEquals(dm[0].reply_markup.inline_keyboard[0][0], { text: "🔓 رفع سکوت", callback_data: `ai:um:${GROUP}:501` });
  assertEquals(groupSends(t)[0].reply_parameters, undefined, "the deleted message is not replied to");

  const un = await run({
    request: { headers: hook, body: callback(`ai:um:${GROUP}:501`, { chat: privateChat(ADMIN), from: user(ADMIN) }) },
    tg: { getChat: { id: GROUP, permissions: { can_send_messages: true } } },
  });
  assertEquals(tgCalls(un, "restrictChatMember")[0], {
    chat_id: GROUP,
    user_id: 501,
    permissions: { can_send_messages: true },
    use_independent_chat_permissions: true,
  });
  assertEquals(tgCalls(un, "answerCallbackQuery")[0].text, "🔓 سکوتش برداشته شد");

  const stranger = await run({ request: { headers: hook, body: callback(`ai:um:${GROUP}:501`) } });
  assertEquals(tgCalls(stranger, "restrictChatMember").length, 0, "only bot admins");
});

Deno.test("behaviour: mode warn-only never mutes; off ignores the label and replies", async () => {
  const warn = await run({
    request: { headers: hook, body: tag("فحش") },
    db: { ...chatDb(["فحش"], { mod: "warn" }), "rpc:uhm_ai_offense_prior": 5 },
    tg: { getChatMember: member(NOW + 32) },
    http: { "generativelanguage.googleapis.com": out({ reply: "…", mod: "medium", why: "فحش" }) },
  });
  assertEquals(tgCalls(warn, "restrictChatMember").length, 0);
  assertEquals(rpcBodies(warn, "offense_add")[0].p_action, "warn");

  const off = await run({
    request: { headers: hook, body: tag("فحش") },
    db: chatDb(["فحش"], { mod: "off" }),
    http: { "generativelanguage.googleapis.com": out({ reply: "باشه رفیق.", mod: "medium", why: "فحش" }) },
  });
  assertEquals(rpcBodies(off, "offense_add").length, 0);
  assertEquals(groupSends(off)[0].text, "باشه رفیق.");
});

// ─── photos ──────────────────────────────────────────────────────────────────────────
const photoMsg = (caption: string, extra: Record<string, unknown> = {}) =>
  groupMsg(undefined, {
    photo: [{ file_id: "SMALL", file_unique_id: "u-small" }, { file_id: "BIG", file_unique_id: "u-big" }],
    caption,
    ...extra,
  });
const photoFile = {
  getFile: { file_id: "BIG", file_path: "photos/file_9.jpg", file_size: 4 },
  "file_9.jpg": { __status: 200, __text: "JPEG" },
};
const KEYS = ["art", "quality", "realism", "focus", "light", "composition", "color", "angle", "detail", "mood"];
const judge = (base: number[], extra: Record<string, unknown> = {}) =>
  answer(JSON.stringify({
    kind: "showcase",
    scores: Object.fromEntries(KEYS.map((k, i) => [k, [base[i], `دلیل ${k}`]])),
    strengths: ["نور غروب قشنگه"],
    flaws: ["نشانگر موس دیده می‌شه"],
    ...extra,
  }));
const A = [7.2, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3];
const B = [7.0, 6.3, 6.5, 6.9, 7.1, 6.6, 6.8, 6.0, 6.4, 7.6];

const storage = (log: string[] = []) => (_body: unknown, url: URL) => {
  log.push(url.pathname);
  return url.pathname.includes("/object/sign/")
    ? { __status: 200, __body: { signedURL: "/object/sign/uhm-ai-photos/x.jpg?token=t" } }
    : { __status: 200, __body: { Key: "uhm-ai-photos/x.jpg" } };
};
/** Messages queued for deletion — not the «looking at the photo» status (deleted at once anyway). */
const cleanupCalls = (t: TraceEntry[]) => {
  const gone = new Set(tgCalls(t, "deleteMessage").map((b) => b.message_id));
  return fetches(t).filter((e) => e.url.includes("/rpc/uhm_cleanup_") && !gone.has(e.body?.p_message)).length;
};

Deno.test("photo: tag + «نمره بده» → two judges averaged, the code sums, a kept card with the photo + analysis", async () => {
  const providers: string[] = [];
  const update: any = photoMsg("@UHM009_BOT نمره بده");
  const t = await run({
    request: { headers: hook, body: update },
    db: {
      "rpc:uhm_ai_photo_take": { ok: true, id: 5, left: 2 },
      "rpc:uhm_ai_candidates": [geminiSeesFlash, groqSees],
      "rpc:uhm_ai_photo_save": {
        week_rank: 2,
        week_photos: 7,
        week_people: 4,
        all_rank: 4,
        all_photos: 20,
        count: 3,
        left: 2,
        limit: 3,
        extra: false,
      },
    },
    tg: { ...photoFile, sendPhoto: { message_id: 6100, date: NOW, chat: { id: GROUP } } },
    http: {
      "proj.supabase.co": storage(),
      "generativelanguage.googleapis.com": (body: any) => {
        providers.push("gemini");
        assert(!JSON.stringify(body).includes("نمره بده"), "the caption is never shown to the judges");
        assertEquals(body.temperature, 0.2);
        return judge(A);
      },
      "api.groq.com": () => (providers.push("groq"), judge(B)),
    },
  });
  assertEquals(handled(t), true);
  assertEquals(providers.sort(), ["gemini", "groq"], "two different judges, no third");
  const take = rpcBodies(t, "photo_take")[0];
  assertEquals([take.p_chat, take.p_user, take.p_file, take.p_uid], [GROUP, 501, "BIG", "u-big"]);
  const save = rpcBodies(t, "photo_save")[0];
  // per criterion: mean of the two judges rounded to 0.1; total = sum
  const expected = KEYS.map((_, i) => Math.round(((A[i] + B[i]) / 2) * 10) / 10);
  assertEquals(KEYS.map((k) => save.p_scores[k]), expected);
  assertEquals(save.p_total, Math.round(expected.reduce((s, x) => s + x, 0) * 10) / 10);
  assertEquals(save.p_judges, 2);
  // the bot's own copy of the photo
  const upload = fetches(t).find((e) => e.url.includes("/storage/v1/object/uhm-ai-photos/"));
  assertEquals(upload.url, "https://proj.supabase.co/storage/v1/object/uhm-ai-photos/1001234567890/5.jpg");
  assertEquals(upload.headers["x-upsert"], "true");
  // the score card: the photo again + the scores, a reply to the member's photo
  const card = tgCalls(t, "sendPhoto")[0];
  assertEquals([card.chat_id, card.photo, card.reply_parameters.message_id], [GROUP, "BIG", update.message.message_id]);
  assert(card.caption.includes("از ۱۰۰") && card.caption.includes("رتبه در جدول کل: ۴ از ۲۰ عکس"), card.caption);
  assert(card.caption.includes("🎨 هنر") && card.caption.includes("امروز ۲ عکس دیگه"), card.caption);
  assert([...card.caption.replace(/<[^>]+>/g, "")].length <= 1024);
  // the full analysis answers the card
  const detail = groupSends(t)[0];
  assert(detail.text.includes("🎨 هنر و خلاقیت") && detail.text.includes("نکته‌های اسِتو کورسا"), detail.text);
  assertEquals(detail.reply_parameters.message_id, 6100);
  assertEquals(rpcBodies(t, "photo_media")[0], { p_id: 5, p_path: "1001234567890/5.jpg", p_card: 6100 });
  assertEquals(cleanupCalls(t), 0, "score messages are never deleted");
  assertEquals(rpcBodies(t, "bot_msg_add").map((b) => b.p_kind), ["photo", "photo"], "replies start a chat turn");
  // at once «📸 دارم نگاه می‌کنم…» (the first message), deleted when the card is out
  const status = statusOf(t);
  assert(status && tgCalls(t, "sendMessage")[0] === status, "the status goes out first");
  assertEquals(status.reply_parameters.message_id, update.message.message_id);
  assert(tgCalls(t, "deleteMessage").length >= 1);
});

Deno.test("photo: Telegram refuses the file again → the card uses the stored copy; no storage → the text", async () => {
  const paths: string[] = [];
  let n = 0;
  const base = {
    request: { headers: hook, body: photoMsg("@UHM009_BOT نمره بده") },
    db: {
      "rpc:uhm_ai_photo_take": { ok: true, id: 9, left: 0 },
      "rpc:uhm_ai_candidates": [geminiSeesFlash, groqSees],
      "rpc:uhm_ai_photo_save": { week_rank: 1, week_photos: 1, left: 0, limit: 3 },
    },
    http: {
      "generativelanguage.googleapis.com": judge(A),
      "api.groq.com": judge(B),
    },
  };
  const refuse = (body: any) =>
    String(body.photo).startsWith("http")
      ? { message_id: 7000 + ++n, date: NOW, chat: { id: GROUP } }
      : { __status: 400, __body: { ok: false, description: "Bad Request: wrong file" } };
  const t = await run({
    ...base,
    tg: { ...photoFile, sendPhoto: refuse },
    http: { ...base.http, "proj.supabase.co": storage(paths) },
  });
  const cards = tgCalls(t, "sendPhoto");
  assertEquals(cards.length, 2);
  assert(cards[1].photo.startsWith("https://proj.supabase.co/storage/v1/object/sign/uhm-ai-photos/"), cards[1].photo);
  assert(paths.includes("/storage/v1/object/sign/uhm-ai-photos/1001234567890/9.jpg"));
  assert(cards[1].caption.includes("سهم امروزت تموم شد"));
  assertEquals(rpcBodies(t, "photo_media")[0], { p_id: 9, p_path: "1001234567890/9.jpg", p_card: 7001 });

  const none = await run({
    ...base,
    tg: { ...photoFile, sendPhoto: { __status: 400, __body: { ok: false, description: "Bad Request" } } },
    http: { ...base.http, "proj.supabase.co": { __status: 500, __body: {} } },
  });
  const text = groupSends(none)[0].text;
  assert(text.includes("از ۱۰۰") && text.includes("🎨 هنر و خلاقیت"), text);
  assertEquals(rpcBodies(none, "photo_media")[0], { p_id: 9, p_path: null, p_card: null });
  assertEquals(cleanupCalls(none), 0);
});

const geminiSeesFlash = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };

Deno.test("photo: judges disagree by more than 1.5 on a criterion → a third judge, median", async () => {
  let n = 0;
  const far = [...B];
  far[0] = 9.5; // art: 7.2 vs 9.5
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT تحلیل کن") },
    db: {
      "rpc:uhm_ai_photo_take": { ok: true, id: 6 },
      "rpc:uhm_ai_candidates": [geminiSeesFlash, groqSees],
      "rpc:uhm_ai_photo_save": { week_rank: 1, week_people: 1, best: true },
    },
    tg: photoFile,
    http: {
      "proj.supabase.co": storage(),
      "generativelanguage.googleapis.com": () => (n++, n === 1 ? judge(A) : judge([8.0, ...A.slice(1)])),
      "api.groq.com": () => judge(far),
    },
  });
  const save = rpcBodies(t, "photo_save")[0];
  assertEquals(save.p_judges, 3);
  assertEquals(save.p_scores.art, 8.0, "median of 7.2, 9.5, 8.0");
});

Deno.test("photo: three a day, duplicates keep the earlier score, not a showcase → the right path", async () => {
  const daily = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT نمره بده") },
    db: { "rpc:uhm_ai_photo_take": { ok: false, reason: "daily", limit: 3, count: 3, total: 71.4, message_id: 650 } },
  });
  const d = groupSends(daily)[0].text;
  assert(d.includes("روزی ۳ عکس") && d.includes("۷۱٫۴") && d.includes("t.me/c/1234567890/650"), d);
  assertEquals(cleanupCalls(daily), 1, "the short notices still go away");
  assertEquals(rpcBodies(daily, "candidates").length, 0);

  const dup = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT نمره بده") },
    db: { "rpc:uhm_ai_photo_take": { ok: false, reason: "dup", total: 66, name: "Reza", message_id: 640 } },
  });
  assert(groupSends(dup)[0].text.includes("قبلاً ثبت شده (Reza)"));

  const meme = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT چطوره") },
    db: { "rpc:uhm_ai_photo_take": { ok: true, id: 7 }, "rpc:uhm_ai_candidates": [geminiSeesFlash, groqSees] },
    tg: photoFile,
    http: {
      "generativelanguage.googleapis.com": answer('{"kind":"unrelated"}'),
      "api.groq.com": answer('{"kind":"unrelated"}'),
    },
  });
  assertEquals(rpcBodies(meme, "photo_drop")[0], { p_id: 7 }, "the day is free again");
  assert(groupSends(meme)[0].text.includes("عکس بازی نیست"));
  assertEquals(rpcBodies(meme, "photo_save").length, 0);

  const adultMsg: any = photoMsg("@UHM009_BOT نمره بده");
  const adult = await run({
    request: { headers: hook, body: adultMsg },
    db: {
      "rpc:uhm_ai_photo_take": { ok: true, id: 8 },
      "rpc:uhm_ai_candidates": [geminiSeesFlash, groqSees],
      "rpc:uhm_ai_mod_mode": "on",
      "rpc:uhm_ai_offense_prior": 0,
    },
    tg: { ...photoFile, getChatMember: member(NOW + 32) },
    http: {
      "generativelanguage.googleapis.com": answer('{"kind":"adult"}'),
      "api.groq.com": answer('{"kind":"adult"}'),
    },
  });
  // the photo goes (and so does the «looking at it» status)
  assertEquals(tgCalls(adult, "deleteMessage").filter((b) => b.message_id === adultMsg.message.message_id).length, 1);
  assertEquals(tgCalls(adult, "deleteMessage").length, 2);
  assertEquals(tgCalls(adult, "restrictChatMember").length, 1);
});

Deno.test("photo: a photo with a tag but no scoring word keeps the usual photo help", async () => {
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT این ارور چیه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: false, reason: "disabled" } },
  });
  assertEquals(rpcBodies(t, "photo_take").length, 0);
  assertEquals(rpcBodies(t, "quota_take").length, 1);
});

Deno.test("photo: /photos shows the weekly and all-time top 10 with links and my photos", async () => {
  const t = await run({
    request: { headers: hook, body: groupMsg("/photos") },
    db: {
      "rpc:uhm_ai_photo_top": {
        week: [
          { rank: 1, name: "Reza", message_id: 640, card_id: 641, total: 81.3 },
          { rank: 2, name: "Ali", message_id: 650, total: 74 },
          { rank: 3, name: "Reza", message_id: 655, card_id: 656, total: 73 },
        ],
        week_photos: 12,
        week_people: 5,
        all: [
          { rank: 1, name: "Reza", message_id: 640, card_id: 641, total: 81.3 },
          { rank: 2, name: "Ali", message_id: 650, total: 74 },
          { rank: 3, name: "Reza", message_id: 655, card_id: 656, total: 73 },
        ],
        all_photos: 31,
        limit: 3,
        mine: {
          count: 3,
          best: { total: 74, message_id: 650 },
          week_rank: 2,
          week_photos: 12,
          all_rank: 5,
          today: 2,
          limit: 3,
        },
      },
    },
  });
  const text = groupSends(t)[0].text;
  assert(text.includes('🥇 <a href="https://t.me/c/1234567890/641">Reza</a> — <b>۸۱٫۳</b>'), text);
  assert(text.includes('🥉 <a href="https://t.me/c/1234567890/656">Reza</a>'), "every photo is a row");
  assert(text.includes('🥈 <a href="https://t.me/c/1234567890/650">Ali</a>'), "no card → the original");
  assert(text.includes("همه‌ی دوران</b> — ۳۱ عکس"), text);
  assert(!text.includes("این هفته") && !text.includes("Sara"), "the table is all-time only, never weekly");
  assert(text.includes("بهترین رتبه ۵ از ۳۱") && text.includes("امروز ۲ از ۳ عکس"), text);
  assert(text.includes("روزی ۳ عکس"));
  assertEquals(rpcBodies(t, "photo_top")[0], { p_chat: GROUP, p_user: 501 });
});

Deno.test("photo: Friday night the cron posts the photo of the week with the league points", async () => {
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_photo_week_due": true,
      "rpc:uhm_ai_photo_week_claim": [{
        chat_id: GROUP,
        week: "2026-12-05",
        people: 9,
        photos: 21,
        top: [
          { rank: 1, name: "Reza", message_id: 640, card_id: 641, file_id: "F1", total: 81.3, points: 10 },
          { rank: 2, name: "Ali", message_id: 650, file_id: "F2", total: 74, points: 6 },
          { rank: 3, name: "Sara", message_id: 660, file_id: "F3", total: 70.1, points: 3 },
        ],
      }],
    },
  });
  assertEquals(JSON.parse(response(t).text).photo_week, true);
  const p = tgCalls(t, "sendPhoto")[0];
  assertEquals(p.photo, "F1");
  assert(p.caption.includes("عکس برتر هفته") && p.caption.includes("<b>+۱۰</b>") && p.caption.includes("<b>+۳</b>"));
  assert(p.caption.includes("t.me/c/1234567890/641") && p.caption.includes("۲۱ عکس"), p.caption);
  assertEquals(cleanupCalls(t), 0, "the photo of the week stays");
});

Deno.test("photo: the photo of the week falls back to the stored copy when the file id is gone", async () => {
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_photo_week_due": true,
      "rpc:uhm_ai_photo_week_claim": [{
        chat_id: GROUP,
        people: 1,
        photos: 1,
        top: [{
          rank: 1,
          name: "Reza",
          message_id: 640,
          file_id: "GONE",
          path: "1001234567890/5.jpg",
          total: 80,
          points: 10,
        }],
      }],
    },
    tg: {
      sendPhoto: (body: any) =>
        body.photo === "GONE"
          ? { __status: 400, __body: { ok: false, description: "Bad Request: wrong file identifier" } }
          : { message_id: 7100, date: NOW, chat: { id: GROUP } },
    },
    http: { "proj.supabase.co": storage() },
  });
  const sent = tgCalls(t, "sendPhoto");
  assertEquals(sent.length, 2);
  assert(sent[1].photo.includes("/object/sign/uhm-ai-photos/"), sent[1].photo);
  assertEquals(groupSends(t).length, 0);
});

// ─── panel ───────────────────────────────────────────────────────────────────────────
const VIEW = {
  settings: {
    enabled: true,
    chat: "on",
    user_daily: 200,
    group_daily: 2000,
    keep: 15,
    mod: "on",
    photo: true,
    photo_daily: 3,
  },
  today: { chat_chat: 40, chat_ac: 5, mod_mute: 2, photo_scored: 3 },
  people: 12,
  offenses: [{ at: "2026-12-05T09:00:00Z", name: "Bad", level: "medium", reason: "فحش", action: "mute" }],
  photos: [
    {
      id: 5,
      at: "2026-12-05T09:00:00Z",
      name: "Reza",
      total: 81.3,
      chat_id: GROUP,
      message_id: 640,
      card_id: 641,
      saved: true,
    },
    { id: 4, at: "2026-12-05T08:00:00Z", name: "Ali", total: 70, chat_id: GROUP, message_id: 630, saved: false },
  ],
};

Deno.test("panel: «💬 گپ، رفتار و عکس» shows the numbers and changes settings", async () => {
  const admin = { chat: privateChat(ADMIN), from: user(ADMIN) };
  const t = await run({
    request: { headers: hook, body: callback("ai:ch", admin) },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  const view = tgCalls(t, "editMessageText")[0];
  assert(view.text.includes("گپ، رفتار و عکس") && view.text.includes("۴۵ جواب گپ"), view.text);
  assert(view.text.includes("سکوت ۲") && view.text.includes("Reza"));
  assert(view.text.includes('<a href="https://t.me/c/1234567890/641">Reza</a> — ۸۱٫۳ 💾'), "links open the bot's card");
  assert(
    view.text.includes('<a href="https://t.me/c/1234567890/630">Ali</a> — ۷۰٫۰') && !view.text.includes("۷۰٫۰ 💾"),
  );
  assert(view.text.includes("روزی ۳ عکس (ادمین‌ها بی‌محدودیت)"), view.text);
  const buttons = view.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  for (
    const d of [
      "ai:ch:c",
      "ai:ch:f",
      "ai:ch:m",
      "ai:ch:u:+",
      "ai:ch:p:+",
      "ai:ch:p:-",
      "ai:ch:v:5",
      "ai:ch:rm:5",
      "ai:ch:rl",
    ]
  ) {
    assert(buttons.includes(d), d);
  }

  const m = await run({
    request: { headers: hook, body: callback("ai:ch:m", admin) },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  assertEquals(rpcBodies(m, "chat_settings_update")[0], { p_mod: "off" });
  const u = await run({
    request: { headers: hook, body: callback("ai:ch:u:+", admin) },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  assertEquals(rpcBodies(u, "chat_settings_update")[0], { p_user_daily: 250 });
  const p = await run({
    request: { headers: hook, body: callback("ai:ch:p:+", admin) },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  assertEquals(rpcBodies(p, "chat_settings_update")[0], { p_photo_daily: 4 });
  const rm = await run({
    request: { headers: hook, body: callback("ai:ch:rm:5", admin) },
    db: {
      "rpc:uhm_ai_chat_view": VIEW,
      "rpc:uhm_ai_photo_remove": { ok: true, name: "Reza", total: 81.3, chat_id: GROUP, card_id: 641 },
    },
  });
  assertEquals(rpcBodies(rm, "photo_remove")[0], { p_id: 5 });
  assertEquals(tgCalls(rm, "deleteMessage")[0], { chat_id: GROUP, message_id: 641 }, "the score card goes too");
  assert(tgCalls(rm, "editMessageText")[0].text.includes("از جدول حذف شد"));

  const main = await run({
    request: { headers: hook, body: callback("ai:p", admin) },
    db: { "rpc:uhm_ai_admin_view": {} },
  });
  const all = tgCalls(main, "editMessageText")[0].reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(all.includes("ai:cat:c"), "entry in the main panel");
  const cat = await run({
    request: { headers: hook, body: callback("ai:cat:c", admin) },
    db: { "rpc:uhm_ai_extra_view": { welcome: true } },
  });
  const inCat = tgCalls(cat, "editMessageText")[0].reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(inCat.includes("ai:ch") && inCat.includes("ai:xt:welcome"), "inside «💬 گپ، رفتار و سرگرمی»");
});

Deno.test("panel: 🖼 shows the photo — Telegram's copy, else the stored copy", async () => {
  const admin = { chat: privateChat(ADMIN), from: user(ADMIN) };
  const photo = { id: 5, chat_id: GROUP, name: "Reza", message_id: 640, card_id: 641, total: 81.3, status: "scored" };
  const t = await run({
    request: { headers: hook, body: callback("ai:ch:v:5", admin) },
    db: { "rpc:uhm_ai_photo_get": { ...photo, file_id: "F1", path: "1001234567890/5.jpg" } },
  });
  assertEquals(rpcBodies(t, "photo_get")[0], { p_id: 5 });
  const sent = tgCalls(t, "sendPhoto")[0];
  assertEquals([sent.chat_id, sent.photo], [ADMIN, "F1"]);
  assert(sent.caption.includes("Reza") && sent.caption.includes("t.me/c/1234567890/641"), sent.caption);

  const stored = await run({
    request: { headers: hook, body: callback("ai:ch:v:5", admin) },
    db: { "rpc:uhm_ai_photo_get": { ...photo, file_id: "GONE", path: "1001234567890/5.jpg" } },
    tg: {
      sendPhoto: (body: any) =>
        body.photo === "GONE"
          ? { __status: 400, __body: { ok: false, description: "Bad Request" } }
          : { message_id: 1 },
    },
    http: { "proj.supabase.co": storage() },
  });
  const tries = tgCalls(stored, "sendPhoto");
  assertEquals(tries.length, 2);
  assert(tries[1].photo.includes("/object/sign/uhm-ai-photos/"));

  const lost = await run({
    request: { headers: hook, body: callback("ai:ch:v:5", admin) },
    db: { "rpc:uhm_ai_photo_get": { ...photo, file_id: "GONE", path: null } },
    tg: { sendPhoto: { __status: 400, __body: { ok: false, description: "Bad Request" } } },
  });
  assert(tgCalls(lost, "sendMessage")[0].text.includes("دیگه در دسترس نیست"));
});

Deno.test("panel: remove a photo by pasting its link", async () => {
  const t = await run({
    request: {
      headers: hook,
      body: {
        update_id: 1,
        message: {
          message_id: 9,
          date: 1,
          chat: privateChat(ADMIN),
          from: user(ADMIN),
          text: "https://t.me/c/1234567890/640",
        },
      },
    },
    db: {
      "rpc:uhm_ai_session_get": { state: "ch_photo", data: {} },
      "rpc:uhm_ai_photo_remove": { ok: true, name: "Reza", total: 81.3 },
      "rpc:uhm_ai_chat_view": VIEW,
    },
  });
  assertEquals(rpcBodies(t, "photo_remove")[0], { p_chat: GROUP, p_message: 640 });
  assert(tgCalls(t, "sendMessage")[0].text.includes("از جدول حذف شد"));
});
