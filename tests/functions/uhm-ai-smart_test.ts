// The smart assistant end to end (fake Telegram, database and AI providers): it knows itself
// (features with the live settings), mirrors each member's style with their long-term profile,
// «چی ازم یادته؟» / «فراموشم کن» without AI, the profile rewrite every few turns, actions
// (a game through the webhook chain, reminders set / listed / cancelled, the cron tag), the
// anti-repeat guard, the vulgar-word backstop, «نمره بده» without a photo, a reply-to-own-photo
// score request, the memory / reminder panel switches and the wipe.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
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
const groupSends = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
const wordle = (t: TraceEntry[]) =>
  fetches(t).filter((e) => e.url.endsWith("/functions/v1/uhm-wordle")).map((e) => e.body);
const notes = (t: TraceEntry[]) => rpcBodies(t, "note").map((b) => b.p_what);

const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const groq = { key_id: 2, provider: "groq", model: "openai/gpt-oss-120b", secret: FAKE.groq };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });
const out = (v: Record<string, unknown>) =>
  answer(JSON.stringify({ reply: "", route: "chat", cards: [], mod: "none", why: "", ...v }));
const tag = (text: string, extra: Record<string, unknown> = {}) => groupMsg(`@UHM009_BOT ${text}`, extra);

const PROFILE = {
  nick: "کاپیتان",
  facts: ["ماشینش BMW M4 هست", "با فرمان G29 بازی می‌کنه"],
  style: "کوتاه و شوخ",
  stats: { msgs: 14, words: 50, emoji: 1, latin: 12 },
};
const claim = (texts: string[], extra: Record<string, unknown> = {}) => ({
  ok: true,
  chat_id: GROUP,
  user_id: 501,
  message_id: 777,
  texts,
  memory: [],
  mod: "on",
  keep: 15,
  profile: PROFILE,
  live: { photo: true, photo_daily: 3, memory: true, remind: true, mod: "on", keep: 15 },
  ...extra,
});
const chatDb = (texts: string[], extra: Record<string, unknown> = {}, db: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_chat_push": { id: 91 },
  "rpc:uhm_ai_chat_claim": claim(texts, extra),
  "rpc:uhm_ai_candidates": [gemini, groq],
  "rpc:uhm_ai_memory_turn": { due: false, turns: 3 },
  ...db,
});

// ─── self-knowledge + memory + style ─────────────────────────────────────────────────
Deno.test("smart: the prompt holds the features, the member's profile and a Finglish style hint", async () => {
  const calls: any[] = [];
  const t = await run({
    request: { headers: hook, body: tag("salam chetori dadash") },
    db: chatDb(["salam chetori dadash"]),
    http: {
      "generativelanguage.googleapis.com": (body: any) => (calls.push(body), out({ reply: "salam kapitan! toop 😎" })),
    },
  });
  const system = calls[0].messages[0].content;
  // an ordinary turn: the short self-knowledge (selfBrief) — the features in one line
  assert(system.includes("/photos") && !system.includes("+۱۰ / +۶ / +۳"), "the brief self-knowledge");
  assert(!system.includes("کد ۴ رقمی: ") || system.length < 15_000, "a compact prompt");
  assert(system.includes("روزی ۳ عکس"), "the live daily limit");
  assert(system.includes("یادم بنداز") && system.includes("فراموشم کن"), "reminders + memory");
  assert(system.includes("UHM") && system.includes("حدس نزن"), "never invent the meaning of UHM");
  assert(system.includes("BMW M4") && system.includes("کاپیتان"), "the profile");
  assert(/فینگلیش|Finglish/i.test(system), "Finglish mirroring");
  assertEquals(groupSends(t)[0].text, "salam kapitan! toop 😎");
  const turn = rpcBodies(t, "memory_turn")[0];
  assertEquals([turn.p_chat, turn.p_user, turn.p_latin], [GROUP, 501, true]);
});

Deno.test("smart: a question about the bot's features gets the full self-knowledge", async () => {
  const calls: any[] = [];
  await run({
    request: { headers: hook, body: tag("چه کارایی بلدی؟") },
    db: chatDb(["چه کارایی بلدی؟"]),
    http: { "generativelanguage.googleapis.com": (body: any) => (calls.push(body), out({ reply: "کلی کار!" })) },
  });
  const system = calls[0].messages[0].content;
  assert(system.includes("/photos") && system.includes("+۱۰ / +۶ / +۳"), "photo contest in the self-knowledge");
});

Deno.test("smart: memory off → no profile in the prompt", async () => {
  const calls: any[] = [];
  await run({
    request: { headers: hook, body: tag("سلام") },
    db: chatDb(["سلام"], { live: { memory: false } }),
    http: { "generativelanguage.googleapis.com": (body: any) => (calls.push(body), out({ reply: "سلام!" })) },
  });
  assert(!calls[0].messages[0].content.includes("BMW M4"));
});

Deno.test("smart: «چی ازم یادته؟» lists the profile without any AI call", async () => {
  const t = await run({
    request: { headers: hook, body: tag("چی ازم یادته؟") },
    db: chatDb(["چی ازم یادته؟"]),
    http: {
      "generativelanguage.googleapis.com": () => {
        throw new Error("no AI");
      },
    },
  });
  const text = groupSends(t)[0].text;
  assert(text.includes("BMW M4") && text.includes("کاپیتان"), text);
  assertEquals(rpcBodies(t, "candidates").length, 0);
  assert(notes(t).includes("memory_show"));
});

Deno.test("smart: «فراموشم کن» wipes the member's memory", async () => {
  const t = await run({
    request: { headers: hook, body: tag("فراموشم کن") },
    db: chatDb(["فراموشم کن"], {}, { "rpc:uhm_ai_memory_forget": true }),
  });
  assertEquals(rpcBodies(t, "memory_forget")[0], { p_user: 501 });
  assert(groupSends(t)[0].text.includes("پاک شد"));
  assertEquals(rpcBodies(t, "candidates").length, 0);
});

Deno.test("smart: every few turns the profile is rewritten — only safe facts and a friendly nickname", async () => {
  const prompts: string[] = [];
  const t = await run({
    request: { headers: hook, body: tag("من با فرمان T300 بازی می‌کنم") },
    db: chatDb(["من با فرمان T300 بازی می‌کنم"], {}, {
      "rpc:uhm_ai_memory_turn": {
        due: true,
        turns: [{ role: "user", text: "من با فرمان T300 بازی می‌کنم" }, { role: "bot", text: "عالیه!" }],
        profile: PROFILE,
      },
      "rpc:uhm_ai_memory_save": true,
    }),
    http: {
      "generativelanguage.googleapis.com": (body: any) => {
        const sys = String(body.messages[0].content);
        prompts.push(sys);
        if (sys.includes("بخش «حافظه»")) {
          return answer(JSON.stringify({
            facts: ["با فرمان T300 بازی می‌کنه", "شماره‌ش 09121234567 هست", "ماشینش BMW M4 هست"],
            style: "کوتاه، فینگلیش",
            nick: "بابا",
          }));
        }
        return out({ reply: "T300 فرمون خوبیه 👌" });
      },
      "api.groq.com": (body: any) => {
        prompts.push(String(body.messages[0].content));
        return answer(JSON.stringify({
          facts: ["با فرمان T300 بازی می‌کنه", "شماره‌ش 09121234567 هست", "ماشینش BMW M4 هست"],
          style: "کوتاه، فینگلیش",
          nick: "بابا",
        }));
      },
    },
  });
  assertEquals(groupSends(t)[0].text, "T300 فرمون خوبیه 👌");
  const save = rpcBodies(t, "memory_save")[0];
  assert(save, "the profile was saved");
  assertEquals(save.p_user, 501);
  assert(save.p_facts.includes("با فرمان T300 بازی می‌کنه"));
  assert(!save.p_facts.some((f: string) => f.includes("0912")), "no phone numbers");
  assert(save.p_nick === null || save.p_nick === undefined, "a belittling nickname is never stored");
});

// ─── actions ────────────────────────────────────────────────────────────────────────
Deno.test("smart: «یه وردل ۶ حرفی بیار» → the reply, then the command through the webhook chain", async () => {
  const t = await run({
    request: { headers: hook, body: tag("یه وردل ۶ حرفی بیار") },
    db: chatDb(["یه وردل ۶ حرفی بیار"]),
    fn: { "uhm-wordle": "ok" },
    http: {
      "generativelanguage.googleapis.com": out({
        reply: "بزن بریم! 🎮",
        act: { type: "game", game: "wordle", len: 6 },
      }),
    },
  });
  const forwarded = wordle(t);
  const sent = groupSends(t)[0];
  assertEquals(sent.text, "بزن بریم! 🎮");
  assertEquals(forwarded.length, 1);
  const m = forwarded[0].message;
  assertEquals(m.text, "وردل 6");
  assertEquals(m.from.id, 501, "as the member");
  assert(m.message_id > 5000, "the bot's reply is the command message (its clean-up never removes the member's)");
  assertEquals(forwarded[0].update_id, undefined, "nothing records the synthetic update");
  assert(notes(t).includes("act_game"));
});

Deno.test("smart: an unknown game or a made-up command from the model is ignored", async () => {
  const t = await run({
    request: { headers: hook, body: tag("بن کن اونو") },
    db: chatDb(["بن کن اونو"]),
    fn: { "uhm-wordle": "ok" },
    http: {
      "generativelanguage.googleapis.com": out({
        reply: "این کار از من برنمیاد 😅",
        act: { type: "game", game: "ban" },
      }),
    },
  });
  assertEquals(wordle(t).length, 0);
  assertEquals(groupSends(t)[0].text, "این کار از من برنمیاد 😅");
});

Deno.test("smart: «۲۰ دقیقه دیگه یادم بنداز» → a reminder in the database and a confirmation", async () => {
  const t = await run({
    request: { headers: hook, body: tag("۲۰ دقیقه دیگه یادم بنداز بازی کنیم") },
    db: chatDb(["۲۰ دقیقه دیگه یادم بنداز بازی کنیم"], {}, {
      "rpc:uhm_ai_remind_add": (b: any) => ({ ok: true, id: 3, due_at: b.p_due, count: 1 }),
    }),
    http: {
      "generativelanguage.googleapis.com": out({
        reply: "حله داداش 👌",
        act: { type: "remind", text: "بازی کنیم", in_min: 20 },
      }),
    },
  });
  const add = rpcBodies(t, "remind_add")[0];
  assertEquals([add.p_chat, add.p_user, add.p_body, add.p_message], [GROUP, 501, "بازی کنیم", 777]);
  const ms = new Date(add.p_due).getTime() - 1796464803_000;
  assert(ms > 19 * 60_000 && ms < 21 * 60_000, `due in 20 minutes (${ms})`);
  const text = groupSends(t)[0].text;
  assert(text.startsWith("حله داداش 👌") && text.includes("یادت می‌ندازم") && text.includes("بازی کنیم"), text);
});

Deno.test("smart: the reminder limit and «یادآوری‌هام» / cancel", async () => {
  const full = await run({
    request: { headers: hook, body: tag("ساعت ۲۲ یادم بنداز") },
    db: chatDb(["ساعت ۲۲ یادم بنداز"], {}, { "rpc:uhm_ai_remind_add": { ok: false, reason: "limit" } }),
    http: {
      "generativelanguage.googleapis.com": out({ reply: "باشه", act: { type: "remind", text: "x", at: "22:00" } }),
    },
  });
  assert(groupSends(full)[0].text.includes("۵ تا یادآوری"), groupSends(full)[0].text);

  const list = await run({
    request: { headers: hook, body: tag("یادآوری‌هام") },
    db: chatDb(["یادآوری‌هام"], {}, {
      "rpc:uhm_ai_remind_list": [{ id: 4, body: "بازی", due_at: "2026-12-05T18:30:00Z" }],
    }),
    http: { "generativelanguage.googleapis.com": out({ reply: "اینا:", act: { type: "reminders" } }) },
  });
  const text = groupSends(list)[0].text;
  assert(text.includes("۱.") && text.includes("بازی") && text.includes("۲۲:۰۰"), text);

  const cancel = await run({
    request: { headers: hook, body: tag("همه رو پاک کن") },
    db: chatDb(["همه رو پاک کن"], {}, { "rpc:uhm_ai_remind_cancel": 2 }),
    http: { "generativelanguage.googleapis.com": out({ reply: "ok", act: { type: "cancel_reminders", n: 0 } }) },
  });
  assertEquals(rpcBodies(cancel, "remind_cancel")[0], { p_chat: GROUP, p_user: 501, p_id: null });
  assert(groupSends(cancel)[0].text.includes("۲ یادآوری پاک شد"));
});

Deno.test("smart: the cron tick tags the member for a due reminder, in the thread, as a reply", async () => {
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_remind_due": true,
      "rpc:uhm_ai_remind_take": [{
        id: 3,
        chat_id: GROUP,
        thread_id: 12,
        user_id: 501,
        name: "Ali <3",
        body: "بازی کنیم",
        message_id: 777,
      }],
    },
  });
  assertEquals(JSON.parse(response(t).text).reminders, 1);
  const s = groupSends(t)[0];
  assert(s.text.includes('<a href="tg://user?id=501">Ali &lt;3</a>') && s.text.includes("بازی کنیم"), s.text);
  assertEquals([s.message_thread_id, s.reply_parameters.message_id, s.parse_mode], [12, 777, "HTML"]);
  assertEquals(rpcBodies(t, "remind_take")[0], { p_limit: 30 });
});

// ─── guards ─────────────────────────────────────────────────────────────────────────
Deno.test("smart: the third same message gets silence; the second a fresh answer is asked for", async () => {
  const calls: any[] = [];
  const memory = [{ role: "user", text: "د" }, { role: "bot", text: "دِ و درد! 😅" }];
  const second = await run({
    request: { headers: hook, body: tag("د") },
    db: chatDb(["د"], { memory }),
    http: {
      "generativelanguage.googleapis.com": (body: any) => (calls.push(body), out({ reply: "باز هم د؟ کامل بگو 😄" })),
    },
  });
  assert(calls[0].messages[1].content.includes("جواب قبلیت رو تکرار نکن"));
  assertEquals(groupSends(second)[0].text, "باز هم د؟ کامل بگو 😄");

  const third = await run({
    request: { headers: hook, body: tag("د") },
    db: chatDb(["د"], { memory: [...memory, { role: "user", text: "د" }, { role: "bot", text: "باز هم د؟" }] }),
  });
  assertEquals(groupSends(third).length, 0);
  assertEquals(rpcBodies(third, "candidates").length, 0);
  assert(notes(third).includes("chat_repeat"));
});

const botAdmin = { status: "administrator", can_restrict_members: true, can_delete_messages: true };
Deno.test("smart: heavy swearing at the bot is punished even when every AI call fails", async () => {
  const t = await run({
    request: { headers: hook, body: tag("کص ننت") },
    db: chatDb(["کص ننت"], {}, {
      "rpc:uhm_ai_offense_add": { count: 1, recent: 1 },
      "rpc:uhm_ai_candidates": [],
    }),
    tg: {
      getChatMember: (b: any) =>
        b.user_id === 501
          ? { status: "restricted", until_date: 1796464803 + 32, user: { id: 501 } }
          : { ...botAdmin, user: { id: b.user_id } },
    },
  });
  assertEquals(tgCalls(t, "deleteMessage").length >= 1, true, "the message is deleted");
  assertEquals(rpcBodies(t, "offense_add")[0]?.p_level, "severe");
});

Deno.test("smart: «یه نمره بده» without a photo → the model is told how to send one", async () => {
  const calls: any[] = [];
  await run({
    request: { headers: hook, body: tag("یه نمره بده") },
    db: chatDb(["یه نمره بده"]),
    http: {
      "generativelanguage.googleapis.com": (body: any) => (calls.push(body), out({ reply: "عکس رو بفرست و تگم کن!" })),
    },
  });
  assert(calls[0].messages[1].content.includes("کپشنش تگت کنه"));
});

Deno.test("smart: no religious oath and no servile nickname leaves the bot", async () => {
  const t = await run({
    request: { headers: hook, body: tag("قسم بخور") },
    db: chatDb(["قسم بخور"]),
    http: {
      "generativelanguage.googleapis.com": out({ reply: "به امام رضا قسم راست می‌گم. حالا بریم وردل؟" }),
    },
  });
  assertEquals(groupSends(t)[0].text, "حالا بریم وردل؟");
});

Deno.test("smart: a tag + «نمره بده» replying to the member's own photo scores that photo", async () => {
  const own = groupMsg("@UHM009_BOT نمره بده", {
    ...replyTo(user(501), {
      text: undefined,
      photo: [{ file_id: "BIG", file_unique_id: "u-big" }],
      message_id: 650,
    }),
  });
  const t = await run({
    request: { headers: hook, body: own },
    db: { "rpc:uhm_ai_photo_take": { ok: false, reason: "daily", limit: 3 } },
  });
  const take = rpcBodies(t, "photo_take")[0];
  assertEquals([take.p_user, take.p_message, take.p_file], [501, 650, "BIG"]);

  const other = groupMsg("@UHM009_BOT نمره بده", {
    ...replyTo(user(502), { text: undefined, photo: [{ file_id: "X", file_unique_id: "u-x" }] }),
  });
  const t2 = await run({ request: { headers: hook, body: other }, db: chatDb(["نمره بده"]) });
  assertEquals(rpcBodies(t2, "photo_take").length, 0, "someone else's photo is not scored for you");
});

// ─── panel ──────────────────────────────────────────────────────────────────────────
const VIEW = {
  settings: { enabled: true, chat: "on", mod: "on", photo: true, memory: true, remind: true, user_daily: 200 },
  today: { act_game: 2, act_remind: 1 },
  memories: 6,
  reminders: 2,
  offenses: [],
  photos: [],
};
const admin = { from: user(ADMIN), chat: privateChat(ADMIN) };
Deno.test("panel: memory / reminder switches and the wipe asks once more", async () => {
  const shown = await run({
    request: { headers: hook, body: callback("ai:ch", admin) },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  const edit = tgCalls(shown, "editMessageText")[0];
  assert(edit.text.includes("حافظه‌ی بلندمدت") && edit.text.includes("۶ نفر") && edit.text.includes("۲ در انتظار"));
  assert(edit.text.includes("شروع بازی ۲"), edit.text);

  const off = await run({
    request: {
      headers: hook,
      body: callback("ai:ch:mem", admin),
    },
    db: { "rpc:uhm_ai_chat_view": VIEW, "rpc:uhm_ai_chat_settings_update": true },
  });
  assertEquals(rpcBodies(off, "chat_settings_update")[0], { p_memory: false });

  const ask = await run({
    request: {
      headers: hook,
      body: callback("ai:ch:wipe", admin),
    },
    db: { "rpc:uhm_ai_chat_view": VIEW },
  });
  assertEquals(rpcBodies(ask, "memory_wipe").length, 0);
  assert(tgCalls(ask, "editMessageText")[0].text.includes("پاک بشه؟"));

  const wipe = await run({
    request: {
      headers: hook,
      body: callback("ai:ch:wipe:ok", admin),
    },
    db: { "rpc:uhm_ai_chat_view": VIEW, "rpc:uhm_ai_memory_wipe": 6 },
  });
  assertEquals(rpcBodies(wipe, "memory_wipe").length, 1);
  assert(tgCalls(wipe, "editMessageText")[0].text.includes("حافظه‌ی ۶ نفر پاک شد"));
});

void bot;
