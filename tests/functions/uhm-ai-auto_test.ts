// Automatic answers of uhm-ai-assistant end to end (fake Telegram, database, AI provider):
// ready answers, waiting for the admin, answers only from sure cards, silence otherwise,
// shadow mode, 👍/👎 (the admins told once) and the panel.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { ADMIN, callback, GROUP, hook, job, privateChat, user } from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");

const run = (s: Omit<Scenario, "name">) => {
  auto.resetAutoCaches();
  return runScenario(handler, "uhm-ai-assistant", { name: "t", ...s });
};
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const rpcBodies = (t: TraceEntry[], name: string) =>
  fetches(t).filter((e) => e.url.endsWith(`/rest/v1/rpc/uhm_ai_${name}`)).map((e) => e.body);
const chatCalls = (t: TraceEntry[]) =>
  fetches(t).filter((e) => e.url.includes("generativelanguage") && !e.url.includes("batchEmbedContents"));
const groupSends = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
const finishes = (t: TraceEntry[]) => rpcBodies(t, "auto_finish").map((b) => [b.p_id, b.p_state, b.p_outcome]);

const OWNER = 7244631843;
const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash-lite", secret: FAKE.gemini };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });
const vec = Array.from({ length: 8 }, (_, i) => (i === 0 ? 1 : 0.1));
/** The triage call (triage.ts) is recognised by its JSON shape; by default a sure technical problem. */
const isTriage = (body: any) => String(body?.messages?.[0]?.content || "").includes('{"kind":"…"');
const TRIAGE_OK = JSON.stringify({
  kind: "problem",
  confidence: 92,
  q: "فرمون برعکس می‌چرخه",
  vague: false,
  clarify: "",
});
const gem = (chat?: (body: any) => unknown, triage = TRIAGE_OK) => (body: any, url: URL) =>
  url.pathname.includes(":batchEmbedContents")
    ? { __status: 200, __body: { embeddings: body.requests.map(() => ({ values: vec })) } }
    : isTriage(body)
    ? answer(triage)
    : chat?.(body);
const SETTINGS = {
  enabled: true,
  kb_chat: GROUP,
  owner: "on",
  plain: "on",
  quick: true,
  delay: 60,
  strict: "strict",
};
const admins = [{ user: { id: OWNER, is_bot: false, username: "Uhm_009" }, status: "creator" }];
const QUICK = {
  chat: GROUP,
  on: true,
  items: [{
    id: 2,
    slug: "pack",
    title: "پک گرافیکی",
    words: ["پک", "گرافیک"],
    exclude: ["پک ماشین"],
    answer: "🎨 پک: https://t.me/UhmChannel009/28",
    card_id: 9,
    enabled: true,
    prio: 20,
    cooldown_min: 10,
  }],
};
const item = (id: number, body: string, extra: Record<string, unknown> = {}) => ({
  id,
  chat_id: GROUP,
  message_id: 700 + id,
  user_id: 501,
  reply_to: null,
  reply_user: null,
  thread_id: null,
  body,
  state: "new",
  level: null,
  extended: false,
  ...extra,
});
const take = (items: any[], settings: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_auto_take": { settings: { ...SETTINGS, ...settings }, items },
});
const wheel = {
  id: 2,
  problem: "فرمون برعکس می‌چرخه",
  solution: "تو Content Manager ← Controls تیک Invert رو بزن.",
  terms_a: "فرمون برعکس میچرخه",
  status: "approved",
};
const cleanCtx = { answered: false, talking: false, newer: false, asked_bot: false, helper_active: false };

Deno.test("auto: a pack request gets the ready answer at once (reply, kept 60 min, counted)", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "پک بده")]),
      "rpc:uhm_ai_quick_list": QUICK,
      "rpc:uhm_ai_quick_claim": { fresh: true, user_recent: false },
    },
    tg: { getChatAdministrators: admins },
  });
  const sent = groupSends(t);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].text, QUICK.items[0].answer);
  assertEquals(sent[0].reply_parameters, { message_id: 701, allow_sending_without_reply: false });
  assertEquals(rpcBodies(t, "quick_sent")[0], { p_id: 2, p_chat: GROUP, p_message: 5002 });
  assertEquals(rpcBodies(t, "kb_hit")[0].p_ids, [9]);
  assertEquals(finishes(t), [[1, "done", "quick"]]);
  assertEquals(chatCalls(t).length, 0, "no AI for ready answers");
});

Deno.test("auto: the same request minutes later → a link to the answer; the same member → silence", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "لینک پک گرافیکی رو بدید", { user_id: 502 }), item(2, "پک بده")]),
      "rpc:uhm_ai_quick_list": QUICK,
      "rpc:uhm_ai_quick_claim": (b: any) =>
        b.p_user === 502 ? { fresh: false, user_recent: false, last_message: 4134 } : { user_recent: true },
    },
    tg: { getChatAdministrators: admins },
  });
  const sent = groupSends(t);
  assertEquals(sent.length, 1);
  assert(sent[0].text.includes("https://t.me/c/1234567890/4134"), sent[0].text);
  assert(sent[0].text.startsWith("👆"));
  assertEquals(finishes(t), [[1, "done", "quick_short"], [2, "skip", "quick_dup"]]);
});

Deno.test("auto: questions wait (admin tagged → owner level); chatter, admins and bot questions skipped", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([
        item(1, "@Uhm_009 فرمونم برعکس میچرخه چیکار کنم"),
        item(2, "رزولوشن بازی رو چطور عوض کنم"),
        item(3, "دمت گرم داداش"),
        item(4, "پک بده", { user_id: OWNER }),
        item(5, "@UHM009_BOT چرا کرش میکنه"),
        item(6, "منم همین مشکل رو دارم", { reply_user: 777 }),
        item(7, "ارور میده چیکار کنم", { reply_user: OWNER }),
      ]),
      "rpc:uhm_ai_quick_list": QUICK,
    },
    tg: { getChatAdministrators: admins },
  });
  assertEquals(groupSends(t).length, 0);
  assertEquals(rpcBodies(t, "auto_wait").map((b) => [b.p_id, b.p_level, b.p_delay]), [
    [1, "owner", 60],
    [2, "plain", 60],
    [7, "owner", 60],
  ]);
  assertEquals(finishes(t), [[3, "skip", "chatter"], [4, "skip", "helper"], [5, "skip", "bot"], [
    6,
    "skip",
    "to_other",
  ]]);
});

Deno.test("auto: after the wait — a sure card, confirmed by the AI → answer with 👍/👎", async () => {
  let prompt: any = null;
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "owner", reply_user: OWNER })]),
      "rpc:uhm_ai_auto_context": { ...cleanCtx, parent: { body: "آپدیت جدید اومد", user_id: OWNER }, earlier: [] },
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [wheel] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.84 }] },
      "rpc:uhm_ai_candidates": [gemini],
    },
    tg: { getChatAdministrators: admins },
    http: {
      "generativelanguage.googleapis.com": gem((body) => {
        prompt = body.messages;
        return answer("تو Content Manager برو Controls و تیک Invert رو بزن. [[1]]");
      }),
    },
  });
  const sent = groupSends(t);
  assertEquals(sent.length, 1);
  assert(sent[0].text.startsWith(auto.OWNER_INTRO), sent[0].text);
  assert(sent[0].text.includes("تیک Invert"));
  assert(sent[0].text.endsWith(auto.FOOTER));
  assertEquals(sent[0].reply_markup, auto.autoButtons(1));
  assertEquals(sent[0].reply_parameters.message_id, 701);
  assert(prompt[0].content.includes("فرمون برعکس"));
  assert(prompt[1].content.includes("آپدیت جدید اومد"), "the admin's message as context");
  const f = rpcBodies(t, "auto_finish")[0];
  assertEquals([f.p_state, f.p_outcome, f.p_level, f.p_cards, f.p_sim, f.p_ai], [
    "done",
    "answer",
    "owner",
    [2],
    0.84,
    2, // the triage + the answer
  ]);
  assertEquals(rpcBodies(t, "kb_hit")[0].p_ids, [2]);
  assert(rpcBodies(t, "cache_put").some((b) => String(b.p_answer).includes('"ids":[2]')));
  assert(rpcBodies(t, "cache_put").some((b) => String(b.p_answer).includes('"kind":"problem"')), "the triage cached");
});

Deno.test("auto: after the wait — someone answered / the admin is talking / limits → silent, no AI", async () => {
  const waiting = (id: number) => item(id, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "plain" });
  const cases: [Record<string, unknown>, unknown, string][] = [
    [{ ...cleanCtx, answered: true }, { ok: true }, "answered"],
    [{ ...cleanCtx, talking: true }, { ok: true }, "talking"],
    [{ ...cleanCtx, newer: true }, { ok: true }, "merged"],
    [{ ...cleanCtx, asked_bot: true }, { ok: true }, "asked_bot"],
    [cleanCtx, { ok: false, reason: "gap" }, "limit_gap"],
  ];
  for (const [ctx, quota, outcome] of cases) {
    const t = await run({
      request: { headers: job, body: { auto: true } },
      db: { ...take([waiting(1)]), "rpc:uhm_ai_auto_context": ctx, "rpc:uhm_ai_auto_quota": quota },
      tg: { getChatAdministrators: admins },
    });
    assertEquals(finishes(t), [[1, "skip", outcome]], outcome);
    assertEquals(groupSends(t).length + chatCalls(t).length, 0, outcome);
  }
});

Deno.test("auto: an admin is active → wait 2 more minutes (once)", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "owner" })]),
      "rpc:uhm_ai_auto_context": { ...cleanCtx, helper_active: true },
    },
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(t, "auto_wait").map((b) => [b.p_level, b.p_delay, b.p_extended]), [["owner", 120, true]]);
  assertEquals(finishes(t), []);
});

Deno.test("auto: no sure card (strict bar without a tag) → silent without asking the AI", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "plain" })]),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.79 }] },
    },
    tg: { getChatAdministrators: admins },
    http: { "generativelanguage.googleapis.com": gem() },
  });
  assertEquals(finishes(t), [[1, "skip", "unsure"]]);
  assertEquals(chatCalls(t).length, 0);
  assertEquals(groupSends(t).length, 0);
});

Deno.test("auto: the AI says the card does not solve it → silent (remembered), never «I don't know»", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "owner" })]),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.8 }] },
      "rpc:uhm_ai_candidates": [gemini],
    },
    tg: { getChatAdministrators: admins },
    http: { "generativelanguage.googleapis.com": gem(() => answer("NO_ANSWER")) },
  });
  assertEquals(finishes(t), [[1, "skip", "unsure_ai"]]);
  assert(rpcBodies(t, "cache_put").some((b) => b.p_answer === "NO_ANSWER"), "the «no answer» is remembered");
  assertEquals(tgCalls(t, "sendMessage").length, 0);
});

Deno.test("auto: shadow mode sends the answer to the bot admins only", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "plain" })], { plain: "shadow" }),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.9 }] },
      "rpc:uhm_ai_candidates": [gemini],
    },
    tg: { getChatAdministrators: admins },
    http: { "generativelanguage.googleapis.com": gem(() => answer("تیک Invert رو بزن. [[1]]")) },
  });
  assertEquals(groupSends(t).length, 0);
  const pv = tgCalls(t, "sendMessage");
  assertEquals(pv.map((b) => b.chat_id), [111, 222]);
  assert(pv[0].text.includes("حالت آزمایشی"));
  assert(pv[0].text.includes("https://t.me/c/1234567890/701"));
  assertEquals(finishes(t), [[1, "done", "shadow"]]);
});

Deno.test("auto: 👎 under an automatic answer → card vote, to-learn list, admins told once", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:af:5:0", { from: user(502) }) },
    db: {
      "rpc:uhm_ai_auto_vote": {
        ok: true,
        again: false,
        asker: false,
        notify: true,
        card: 2,
        chat_id: GROUP,
        message_id: 705,
        body: "فرمونم برعکس میچرخه",
        answer: "تیک Invert رو بزن",
      },
    },
  });
  assertEquals(rpcBodies(t, "auto_vote")[0], { p_id: 5, p_user: 502, p_vote: -1 });
  assertEquals(rpcBodies(t, "kb_vote")[0], { p_card: 2, p_user: 502, p_vote: -1 });
  assertEquals(rpcBodies(t, "kb_unanswered_add")[0].p_question, "فرمونم برعکس میچرخه");
  const pv = tgCalls(t, "sendMessage");
  assertEquals(pv.map((b) => b.chat_id), [111, 222]);
  assert(pv[0].text.includes("حل نکرد"));
  assert(pv[0].text.includes("https://t.me/c/1234567890/705"));
  assertEquals(JSON.parse(t.find((e) => e.kind === "response")!.text as string).handled, true);

  const again = await run({
    request: { headers: hook, body: callback("ai:af:5:1", { from: user(502) }) },
    db: { "rpc:uhm_ai_auto_vote": { ok: true, again: true } },
  });
  assertEquals(tgCalls(again, "answerCallbackQuery")[0].text, "رأیت قبلاً ثبت شده 🙏");
  assertEquals(rpcBodies(again, "kb_vote").length, 0);
});

const adminCb = (data: string) => callback(data, { chat: privateChat(ADMIN), from: user(ADMIN) });
const view = {
  settings: {
    enabled: true,
    chat: GROUP,
    kb: true,
    owner: "on",
    plain: "on",
    quick: true,
    delay: 60,
    strict: "strict",
    gap: 5,
    hour: 15,
    daily: 60,
  },
  chat_title: "UHM Chat",
  today: { auto_answer: 2, auto_quick: 3, auto_up: 1 },
  waiting: 0,
  topics: [{ id: 2, title: "پک گرافیکی", enabled: true, uses: 3 }],
  recent: [],
};

Deno.test("panel: 🙋 view, level switch cycles, admins only", async () => {
  const t = await run({ request: { headers: hook, body: adminCb("ai:au") }, db: { "rpc:uhm_ai_auto_view": view } });
  const e = tgCalls(t, "editMessageText")[0];
  assert(e.text.includes("جواب خودکار"));
  assert(e.text.includes("UHM Chat"));

  const sw = await run({ request: { headers: hook, body: adminCb("ai:au:o") }, db: { "rpc:uhm_ai_auto_view": view } });
  assertEquals(rpcBodies(sw, "auto_settings_update")[0], { p_owner: "off" });

  const st = await run({
    request: { headers: hook, body: adminCb("ai:au:d:+") },
    db: { "rpc:uhm_ai_auto_view": view },
  });
  assertEquals(rpcBodies(st, "auto_settings_update")[0], { p_delay: 75 });

  const other = await run({
    request: { headers: hook, body: callback("ai:au:o", { chat: privateChat(501), from: user(501) }) },
    db: { "rpc:uhm_ai_auto_view": view },
  });
  assertEquals(rpcBodies(other, "auto_settings_update").length, 0);
});

Deno.test("panel: edit a ready answer's words through a private-chat session", async () => {
  const start = await run({
    request: { headers: hook, body: adminCb("ai:au:tw:2") },
  });
  assertEquals(rpcBodies(start, "session_put")[0], { p_user: ADMIN, p_state: "au_words", p_data: { id: 2 } });

  const topic = { ...QUICK.items[0], words: ["پک", "گرافیک", "v8"], uses: 3 };
  const t = await run({
    request: {
      headers: hook,
      body: {
        update_id: 99,
        message: {
          message_id: 10,
          date: 1796464800,
          chat: privateChat(ADMIN),
          from: user(ADMIN),
          text: "پک، گرافیک، v8",
        },
      },
    },
    db: {
      "rpc:uhm_ai_session_get": { state: "au_words", data: { id: 2 } },
      "rpc:uhm_ai_quick_save": topic,
    },
  });
  assertEquals(rpcBodies(t, "quick_save")[0], { p_id: 2, p_words: ["پک", "گرافیک", "v8"] });
  const reply = tgCalls(t, "sendMessage")[0];
  assert(reply.text.includes("کلمه‌ها ذخیره شد"));
});

// ─── photos, replies of others, the recent conversation, unanswered ─────────────────
const geminiSees = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const photoTg = {
  getChatAdministrators: admins,
  getFile: { file_id: "PH", file_path: "photos/file_3.jpg", file_size: 4 },
  "file_3.jpg": { __status: 200, __text: "JPEG" },
};

Deno.test("auto: a photo is queued and waits; when due a vision model reads it, then the cards answer", async () => {
  const fresh = await run({
    request: { headers: job, body: { auto: true } },
    db: { ...take([item(1, "", { photo: "PH" })]) },
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(fresh, "auto_wait")[0].p_level, "plain", "a photo without a caption still waits");

  const prompts: any[] = [];
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "", { state: "wait", level: "plain", photo: "PH" })]),
      "rpc:uhm_ai_auto_context": { ...cleanCtx, around: ["کسی می‌دونه فرمون چرا برعکسه", "منم دیروز داشتم"] },
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [wheel] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.84 }] },
      "rpc:uhm_ai_candidates": [geminiSees],
    },
    tg: photoTg,
    http: {
      "generativelanguage.googleapis.com": gem((body) => {
        prompts.push(body.messages);
        return prompts.length === 1
          ? answer("پنجره‌ی تنظیمات Controls تو Content Manager؛ فرمون برعکس می‌چرخه و خطای Invert دیده می‌شه.")
          : answer("تو Content Manager برو Controls و تیک Invert رو بزن. [[1]]");
      }),
    },
  });
  assertEquals(prompts.length, 2, "vision, then the answer");
  assert(JSON.stringify(prompts[0]).includes("image_url"));
  assert(prompts[1][1].content.includes("(عکس: پنجره‌ی تنظیمات Controls"), "the description joins the question");
  assert(prompts[1][1].content.includes("گفتگوی چند دقیقه‌ی اخیر گروه"), "recent conversation as context");
  assertEquals(groupSends(t).length, 1);
  const f = rpcBodies(t, "auto_finish")[0];
  assertEquals([f.p_outcome, f.p_ai], ["answer", 3], "vision + triage + answer");
});

Deno.test("auto: a showcase photo without a question stays unanswered (one vision call)", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "", { state: "wait", level: "plain", photo: "PH" })]),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_candidates": [geminiSees],
    },
    tg: photoTg,
    http: { "generativelanguage.googleapis.com": gem(() => answer("یه پورشه‌ی قرمز تو غروب کنار دریا، نور قشنگ.")) },
  });
  assertEquals(groupSends(t).length, 0);
  assertEquals(finishes(t), [[1, "skip", "photo_showcase"]]);
});

Deno.test("auto: «منم همین مشکلو دارم» does not silence the bot; a real reply does", async () => {
  const base = {
    ...take([item(1, "فرمونم برعکس میچرخه چیکار کنم", { state: "wait", level: "plain" })]),
    "rpc:uhm_ai_auto_quota": { ok: true },
    "rpc:uhm_ai_kb_search": { rev: 4, items: [wheel] },
    "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
    "rpc:uhm_ai_kb_semantic": { items: [{ ...wheel, sim: 0.84 }] },
    "rpc:uhm_ai_candidates": [gemini],
  };
  const http = {
    "generativelanguage.googleapis.com": gem(() =>
      answer("تو Content Manager برو Controls و تیک Invert رو بزن. [[1]]")
    ),
  };
  const metoo = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...base,
      "rpc:uhm_ai_auto_context": { ...cleanCtx, replies: [{ kind: "text", body: "منم همین مشکلو دارم" }] },
    },
    tg: { getChatAdministrators: admins },
    http,
  });
  assertEquals(groupSends(metoo).length, 1);

  const real = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...base,
      "rpc:uhm_ai_auto_context": { ...cleanCtx, replies: [{ kind: "text", body: "از کنترلز تیک invert رو بزن" }] },
    },
    tg: { getChatAdministrators: admins },
    http,
  });
  assertEquals(groupSends(real).length, 0);
  assertEquals(finishes(real), [[1, "skip", "answered"]]);
});

Deno.test("auto: a real question without a card goes to «❓ بی‌جواب‌ها»", async () => {
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "سرور آنلاین وصل نمیشه ارور checksum میده چیکار کنم", { state: "wait", level: "plain" })]),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [] },
    },
    tg: { getChatAdministrators: admins },
    http: { "generativelanguage.googleapis.com": gem() },
  });
  assertEquals(finishes(t), [[1, "skip", "unsure"]]);
  assertEquals(rpcBodies(t, "kb_unanswered_add")[0].p_question, "سرور آنلاین وصل نمیشه ارور checksum میده چیکار کنم");
});

// ─── the triage (triage.ts): the AI decides with the conversation ─────────────────────
Deno.test("auto: the triage says chatter / to a person → silent, no card search", async () => {
  for (const kind of ["chat", "to_person", "showcase"]) {
    const t = await run({
      request: { headers: job, body: { auto: true } },
      db: {
        ...take([item(1, "لگ میشم بازیم خرابه دیگه", { state: "wait", level: "plain" })]),
        "rpc:uhm_ai_auto_context": { ...cleanCtx, around: ["Ali: بریم یه دور سرور؟", "Sara: آره بیا"] },
        "rpc:uhm_ai_auto_quota": { ok: true },
        "rpc:uhm_ai_candidates": [gemini],
      },
      tg: { getChatAdministrators: admins },
      http: {
        "generativelanguage.googleapis.com": gem(
          () => answer("نباید صدا زده بشه"),
          JSON.stringify({ kind, confidence: 90, q: "", vague: false, clarify: "" }),
        ),
      },
    });
    assertEquals(finishes(t), [[1, "skip", `triage_${kind}`]], kind);
    assertEquals(rpcBodies(t, "kb_search").length, 0, kind);
    assertEquals(groupSends(t).length, 0, kind);
  }
});

Deno.test("auto: a real but vague problem without a card → one friendly clarifying question", async () => {
  const vague = JSON.stringify({
    kind: "problem",
    confidence: 85,
    q: "بازی خراب می‌شه",
    vague: true,
    clarify: "کارت گرافیکت چیه و تو چه مپی این‌طوری می‌شه؟",
  });
  const t = await run({
    request: { headers: job, body: { auto: true } },
    db: {
      ...take([item(1, "بازیم خراب شده چیکار کنم", { state: "wait", level: "plain" })]),
      "rpc:uhm_ai_auto_context": cleanCtx,
      "rpc:uhm_ai_auto_quota": { ok: true },
      "rpc:uhm_ai_kb_search": { rev: 4, items: [] },
      "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini },
      "rpc:uhm_ai_kb_semantic": { items: [] },
      "rpc:uhm_ai_rate_claim": true,
      "rpc:uhm_ai_candidates": [gemini],
    },
    tg: { getChatAdministrators: admins },
    http: { "generativelanguage.googleapis.com": gem(() => answer("x"), vague) },
  });
  const sent = groupSends(t);
  assertEquals(sent.length, 1);
  assert(sent[0].text.includes("کارت گرافیکت چیه"), sent[0].text);
  assertEquals(sent[0].reply_parameters.message_id, 701);
  assertEquals(finishes(t), [[1, "done", "clarify"]]);
  assertEquals(rpcBodies(t, "rate_claim")[0].p_key, `clarify:${GROUP}:501`);
});
