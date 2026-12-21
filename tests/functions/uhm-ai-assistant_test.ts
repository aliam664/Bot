// uhm-ai-assistant end to end with fake Telegram, database and AI providers.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import {
  ADMIN,
  bot,
  callback,
  GROUP,
  groupMsg,
  hook,
  job,
  privateChat,
  privateMsg,
  replyTo,
} from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const fun = await loadHandler(sourceEntry("uhm-group-fun"));

const run = (s: Omit<Scenario, "name">) => runScenario(handler, "uhm-ai-assistant", { name: "t", ...s });
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const LOOKING = "📸 دارم نگاه می‌کنم…";
/** The messages sent, without the «looking at the photo» status (it is deleted when the answer comes). */
const said = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.text !== LOOKING);
const rpcBodies = (t: TraceEntry[], name: string) =>
  fetches(t).filter((e) => e.url.endsWith(`/rest/v1/rpc/uhm_ai_${name}`)).map((e) => e.body);
const response = (t: TraceEntry[]) => t.find((e) => e.kind === "response") as any;
const handled = (t: TraceEntry[]) => JSON.parse(response(t).text).handled;
/** Everything the bot sent to Telegram or wrote to the log, as one string. */
const visible = (t: TraceEntry[]) =>
  JSON.stringify([
    ...fetches(t).filter((e) => e.url.includes("api.telegram.org")).map((e) => e.body),
    ...t.filter((e) => e.kind === "console"),
  ]);

const question = (text: string) => groupMsg(text, replyTo(bot));
const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash-lite", secret: FAKE.gemini };
const groq = { key_id: 2, provider: "groq", model: "openai/gpt-oss-120b", secret: FAKE.groq };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });

Deno.test("group question → best slot answers, reply is cached and cleaned up later", async () => {
  let providerCall: any = null;
  const t = await run({
    request: { headers: hook, body: question("وردل چطوری بازی می‌شه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: true, used: 1, limit: 5 }, "rpc:uhm_ai_candidates": [gemini] },
    http: {
      "generativelanguage.googleapis.com": (body: any, url: URL, headers: any) => {
        providerCall = { body, path: url.pathname, auth: headers.authorization };
        return answer("**وردل** رو با نوشتن «وردل» شروع کن.");
      },
    },
  });
  assertEquals(handled(t), true);
  assertEquals(providerCall.path, "/v1beta/openai/chat/completions");
  assertEquals(providerCall.auth, `Bearer ${FAKE.gemini}`);
  assertEquals(providerCall.body.model, "gemini-2.5-flash-lite");
  assertEquals(providerCall.body.reasoning_effort, "none");
  assert(providerCall.body.messages[0].content.includes("دانسته‌ها"), "system prompt with knowledge");
  assert(providerCall.body.messages[1].content.includes("وردل چطوری بازی می‌شه؟"));
  assert(!JSON.stringify(providerCall.body).includes("Ali"), "no user data goes to the provider");
  assertEquals(tgCalls(t, "sendChatAction")[0].action, "typing");
  const sent = tgCalls(t, "sendMessage")[0];
  assertEquals(sent.text, "وردل رو با نوشتن «وردل» شروع کن.");
  assertEquals(sent.chat_id, GROUP);
  assertEquals(sent.reply_parameters.allow_sending_without_reply, true);
  assertEquals(rpcBodies(t, "quota_take")[0], { p_chat: GROUP, p_user: 501, p_unlimited: false });
  assertEquals(rpcBodies(t, "slot_result")[0].p_outcome, "ok");
  assertEquals(rpcBodies(t, "cache_put")[0].p_answer, sent.text);
  assert(/^[0-9a-f]{64}$/.test(rpcBodies(t, "cache_put")[0].p_hash));
  assertEquals(fetches(t).filter((e) => e.url.endsWith("/uhm_cleanup_extend"))[0].body.p_minutes, 30);
  assert(!visible(t).includes(FAKE.gemini));
});

Deno.test("a slot at its limit is put to rest and the next one answers", async () => {
  const t = await run({
    request: { headers: hook, body: question("@UHM009_BOT امتیاز دوز چنده؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: true }, "rpc:uhm_ai_candidates": [groq, gemini] },
    http: {
      "api.groq.com": {
        __status: 429,
        __headers: { "retry-after": "30" },
        __body: { error: { message: "Rate limit reached on requests per minute" } },
      },
      "generativelanguage.googleapis.com": answer("برد ۶ و مساوی ۲ امتیاز داره."),
    },
  });
  const results = rpcBodies(t, "slot_result");
  assertEquals(results.map((r) => [r.p_key, r.p_outcome]), [[2, "model_cooldown"], [1, "ok"]]);
  assertEquals(results[0].p_until, "2026-12-05T10:00:33.000Z");
  assert(results[0].p_reason.startsWith("rate · 429"), results[0].p_reason);
  assertEquals(tgCalls(t, "sendMessage")[0].text, "برد ۶ و مساوی ۲ امتیاز داره.");
});

Deno.test("all keys resting → unavailable message, wait list, refund, admins told once", async () => {
  const t = await run({
    request: { headers: hook, body: question("کوییز چطوری شروع می‌شه؟") },
    db: {
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [],
      "rpc:uhm_ai_capacity": { available: 0, keys: 2, next_at: "2026-12-05T11:00:00Z" },
      "rpc:uhm_ai_wait_add": 1,
      "rpc:uhm_ai_mark_exhausted": true,
    },
  });
  assertEquals(handled(t), true);
  assertEquals(rpcBodies(t, "quota_refund"), [{ p_chat: GROUP, p_user: 501 }]);
  assertEquals(rpcBodies(t, "wait_add"), [{ p_chat: GROUP, p_user: 501, p_name: "Ali Test", p_thread: null }]);
  const sent = tgCalls(t, "sendMessage");
  assert(sent[0].text.includes("فعلاً قابلیت پاسخ‌گویی در دسترس نیست"), sent[0].text);
  assert(sent[0].text.includes("تگت می‌کنم"));
  assertEquals(sent.slice(1).map((m) => m.chat_id), [111, 222]); // TELEGRAM_ADMIN_IDS
  assert(sent[1].text.includes("۱۴:۳۰"), sent[1].text); // 11:00 UTC in Tehran
});

Deno.test("limits: per-user day, gap; cache hits skip the limits", async () => {
  const day = await run({
    request: { headers: hook, body: question("دوئل چیه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: false, reason: "user_daily", limit: 5 } },
  });
  assert(tgCalls(day, "sendMessage")[0].text.includes("سهمیه‌ی امروزت (۵ سوال)"));
  assertEquals(rpcBodies(day, "candidates").length, 0);

  const gap = await run({
    request: { headers: hook, body: question("دوئل چیه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: false, reason: "gap", wait: 12 } },
  });
  assert(tgCalls(gap, "sendMessage")[0].text.includes("۱۲ ثانیه"));

  const off = await run({
    request: { headers: hook, body: question("دوئل چیه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: false, reason: "disabled" } },
  });
  assertEquals([handled(off), tgCalls(off, "sendMessage").length], [true, 0]);

  const cached = await run({
    request: { headers: hook, body: question("دوئل چیه؟") },
    db: { "rpc:uhm_ai_cache_get": "دوئل یعنی شرط‌بندی دو نفره." },
  });
  assertEquals(tgCalls(cached, "sendMessage")[0].text, "دوئل یعنی شرط‌بندی دو نفره.");
  assertEquals(rpcBodies(cached, "quota_take").length, 0);
  assertEquals(rpcBodies(cached, "note"), [{ p_what: "cache" }]);
});

Deno.test("chatter, other users' replies and private users are not claimed", async () => {
  for (
    const body of [
      groupMsg("وردل چطوریه؟"),
      groupMsg("/score", replyTo(bot)),
      privateMsg(501, "سلام"),
      privateMsg(501, FAKE.gemini), // not an admin
    ]
  ) {
    const t = await run({ request: { headers: hook, body } });
    assertEquals(handled(t), false);
    assertEquals(fetches(t).length, 0);
  }
  // A reply to any bot message is offered as a chat turn (p_any_bot); when chat is off
  // (chat_push → null) it keeps going down the chain: only the chat check touched the database.
  const game = await run({ request: { headers: hook, body: question("خخخ عالی بود") } });
  assertEquals(handled(game), false);
  assertEquals(fetches(game).map((e) => new URL(e.url).pathname), ["/rest/v1/rpc/uhm_ai_chat_push"]);
  assertEquals(rpcBodies(game, "chat_push")[0], {
    p_chat: GROUP,
    p_user: 501,
    p_message: rpcBodies(game, "chat_push")[0].p_message,
    p_text: "خخخ عالی بود",
    p_reply_to: rpcBodies(game, "chat_push")[0].p_reply_to,
    p_mentioned: false,
    p_any_bot: true,
  });
  const intro = await run({ request: { headers: hook, body: groupMsg("@UHM009_BOT") } });
  assert(tgCalls(intro, "sendMessage")[0].text.includes("دستیار راهنمای ربات"));
});

// ─── photos ──────────────────────────────────────────────────────────────────────────
const photoMsg = (caption: string | undefined, extra: Record<string, unknown> = {}) =>
  groupMsg(undefined, {
    photo: [{ file_id: "SMALL", file_unique_id: "u-small" }, { file_id: "BIG", file_unique_id: "u-big" }],
    ...(caption === undefined ? {} : { caption }),
    ...extra,
  });
const photoFile = {
  getFile: { file_id: "BIG", file_path: "photos/file_9.jpg", file_size: 4 },
  "file_9.jpg": { __status: 200, __text: "JPEG" },
};
const geminiSees = { key_id: 1, provider: "gemini", model: "gemini-3.8-flash", secret: FAKE.gemini };

Deno.test("photo question: a vision slot describes it, then the usual flow answers (one question used)", async () => {
  const candidateCalls: any[] = [];
  const providerCalls: any[] = [];
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT این صفحه یعنی چی؟") },
    tg: photoFile,
    db: {
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": (body: any) => {
        candidateCalls.push(body);
        return body.p_models ? [groq, geminiSees] : [geminiSees];
      },
    },
    http: {
      "generativelanguage.googleapis.com": (body: any) => {
        providerCalls.push(body);
        return Array.isArray(body.messages[1].content)
          ? answer("صفحه‌ی بازی وردل ربات؛ سه ردیف حدس با خونه‌های سبز و زرد.")
          : answer("خونه‌ی سبز یعنی حرف و جاش درسته، زرد یعنی حرف هست ولی جاش فرق داره.");
      },
    },
  });
  assertEquals(handled(t), true);
  // 1. vision: only vision-capable slots (groq's gpt-oss is dropped), the image as a data URI
  assertEquals(candidateCalls[0].p_limit, 12);
  assert(typeof candidateCalls[0].p_models === "string" && candidateCalls[0].p_models.includes("gemini"));
  const seen = providerCalls[0];
  assertEquals(seen.model, "gemini-3.8-flash");
  assertEquals(seen.messages[1].content[1], {
    type: "image_url",
    image_url: { url: `data:image/jpeg;base64,${btoa("JPEG")}` },
  });
  assert(seen.messages[1].content[0].text.includes("این صفحه یعنی چی؟"));
  assertEquals(tgCalls(t, "getFile")[0].file_id, "BIG");
  // 2. the answer: caption + description go through the normal knowledge flow
  assertEquals(candidateCalls[1].p_models, undefined);
  assert(providerCalls[1].messages[1].content.includes("(عکس: صفحه‌ی بازی وردل ربات"));
  assertEquals(said(t)[0].text, "خونه‌ی سبز یعنی حرف و جاش درسته، زرد یعنی حرف هست ولی جاش فرق داره.");
  // at once «📸 دارم نگاه می‌کنم…» as a reply to the photo; deleted when the answer comes
  const status = tgCalls(t, "sendMessage")[0];
  assertEquals(status.text, LOOKING);
  assert(Number(status.reply_parameters?.message_id) > 0);
  assertEquals(tgCalls(t, "deleteMessage").length, 1);
  assertEquals(rpcBodies(t, "quota_take").length, 1);
  assertEquals(rpcBodies(t, "quota_refund").length, 0);
  assertEquals(rpcBodies(t, "cache_put").length, 2); // the question's and the photo's key
  assert(rpcBodies(t, "note").some((n) => n.p_what === "photo"));
  assert(!visible(t).includes(FAKE.gemini));
});

Deno.test("photo question: cache hit by photo + caption skips the limits and the AI", async () => {
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT") },
    db: { "rpc:uhm_ai_cache_get": "این عکس وردله." },
  });
  assertEquals(said(t)[0].text, "این عکس وردله.");
  assertEquals(rpcBodies(t, "quota_take").length, 0);
  assertEquals(tgCalls(t, "getFile").length, 0);
});

Deno.test("photo question: no vision slot → the caption is answered as text; no caption → honest notice", async () => {
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT امتیاز دوز چنده؟") },
    tg: photoFile,
    db: {
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": (body: any) => (body.p_models ? [groq] : [groq]),
      "rpc:uhm_ai_capacity": { available: 1 },
    },
    http: { "api.groq.com": answer("برد ۶ و مساوی ۲ امتیاز داره.") },
  });
  assertEquals(said(t)[0].text, "برد ۶ و مساوی ۲ امتیاز داره.");
  assertEquals(rpcBodies(t, "quota_take").length, 2);
  assertEquals(rpcBodies(t, "quota_refund").length, 1); // the photo attempt was given back

  const bare = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT") },
    tg: photoFile,
    db: { "rpc:uhm_ai_quota_take": { ok: true }, "rpc:uhm_ai_candidates": [], "rpc:uhm_ai_capacity": { available: 0 } },
  });
  assert(said(bare)[0].text.includes("نمی‌تونم عکس رو بررسی کنم"));
  assertEquals(rpcBodies(bare, "quota_refund").length, 1);

  const lost = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT ارور؟") },
    tg: { getFile: { file_id: "BIG", file_path: "photos/file_9.jpg", file_size: 50 * 1024 * 1024 } },
    db: { "rpc:uhm_ai_quota_take": { ok: true } },
  });
  assert(said(lost)[0].text.includes("نتونستم عکس رو باز کنم"));
});

Deno.test("photo question: an unrelated picture is not answered and costs nothing", async () => {
  const t = await run({
    request: { headers: hook, body: photoMsg("@UHM009_BOT") },
    tg: photoFile,
    db: { "rpc:uhm_ai_quota_take": { ok: true }, "rpc:uhm_ai_candidates": [geminiSees] },
    http: { "generativelanguage.googleapis.com": answer("UNRELATED") },
  });
  assert(said(t)[0].text.includes("چیزی مربوط به بازی یا ربات ندیدم"));
  assertEquals(rpcBodies(t, "quota_refund").length, 1);
  // photos that are not for the bot are not claimed
  for (const body of [photoMsg(undefined, replyTo(bot)), photoMsg("خخخ", replyTo(bot)), photoMsg("سلام")]) {
    const x = await run({ request: { headers: hook, body } });
    assertEquals(handled(x), false);
  }
});

Deno.test("admin /ai shows the panel", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "/ai") },
    db: {
      "rpc:uhm_ai_admin_view": {
        now: "2026-12-05T10:00:03Z",
        settings: { enabled: true, user_daily: 5, group_daily: 40, min_gap_seconds: 20 },
        capacity: { available: 2, slots: 3, keys: 1 },
        waiting: 0,
        today: { answer: 4 },
        keys: [{ id: 1, provider: "groq", hint: "GGGG", status: "active", models: [] }],
      },
    },
  });
  assertEquals(handled(t), true);
  const m = tgCalls(t, "sendMessage")[0];
  assert(m.text.includes("دستیار هوشمند ربات") && m.text.includes("🟢 ۲ از ۳ مدل آماده"), m.text);
  assertEquals(m.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), ["ai:cat:k", "ai:cat:q"]);
  assert(m.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === "ai:hl"), "🩺 status");
});

Deno.test("admin pastes a key: deleted at once, validated, classified, stored — never shown", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, `  ${FAKE.gemini}  `) },
    db: { "rpc:uhm_ai_key_add": { id: 7 } },
    http: {
      "generativelanguage.googleapis.com": (_b: any, url: URL) =>
        url.pathname.endsWith("/models")
          ? {
            __status: 200,
            __body: {
              data: [{ id: "models/gemini-2.5-flash-lite" }, { id: "models/gemma-4-31b-it" }, {
                id: "models/imagen-4",
              }],
            },
          }
          : answer("OK"),
    },
  });
  assertEquals(handled(t), true);
  const calls = fetches(t).map((e) => e.url.split("/").pop());
  assertEquals(calls[0], "deleteMessage"); // before anything else
  const add = rpcBodies(t, "key_add")[0];
  assertEquals(add.p_provider, "gemini");
  assertEquals(add.p_secret, FAKE.gemini);
  assertEquals(add.p_hint, FAKE.gemini.slice(-4));
  assert(/^[0-9a-f]{64}$/.test(add.p_hash));
  assertEquals(add.p_models, [{ model: "gemini-2.5-flash-lite", rank: 10 }, { model: "gemma-4-31b-it", rank: 22 }]);
  assertEquals(add.p_added_by, ADMIN);
  const final = tgCalls(t, "editMessageText").pop();
  assert(final.text.includes("✅") && final.text.includes("gemma-4-31b-it"), final.text);
  assert(!visible(t).includes(FAKE.gemini), "the key must never be echoed or logged");
});

Deno.test("admin pastes a rejected key: nothing stored", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, FAKE.groq) },
    http: { "api.groq.com": { __status: 401, __body: { error: { message: "Invalid API Key" } } } },
  });
  assertEquals(rpcBodies(t, "key_add").length, 0);
  assert(tgCalls(t, "editMessageText").pop().text.includes("❌"));
  assert(!visible(t).includes(FAKE.groq));
});

Deno.test("add-key session: unknown text is deleted and the provider is asked", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "این کلید منه: 12345") },
    db: { "rpc:uhm_ai_session_get": { state: "await_key", provider: null } },
  });
  assertEquals(handled(t), true);
  assertEquals(tgCalls(t, "deleteMessage").length, 1);
  const m = tgCalls(t, "sendMessage")[0];
  assert(m.text.includes("نشناختم"));
  assert(m.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === "ai:ap:cloudflare"));

  const other = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "/start") },
    db: { "rpc:uhm_ai_session_get": { state: "await_key", provider: null } },
  });
  assertEquals([handled(other), tgCalls(other, "deleteMessage").length], [false, 0]);
  assertEquals(rpcBodies(other, "session_clear").length, 1);
});

Deno.test("private /admin gets the AI panel button and still goes on to the booking panel", async () => {
  const t = await run({ request: { headers: hook, body: privateMsg(ADMIN, "/admin") } });
  assertEquals(handled(t), false);
  const m = tgCalls(t, "sendMessage")[0];
  assert(m.text.includes("کلیدهای API"), m.text);
  assertEquals(m.reply_markup.inline_keyboard[0][0].callback_data, "ai:p");
  const stranger = await run({ request: { headers: hook, body: privateMsg(501, "/admin") } });
  assertEquals([handled(stranger), fetches(stranger).length], [false, 0]);
});

Deno.test("buttons: admin only; key list and how-to guide", async () => {
  const stranger = await run({
    request: { headers: hook, body: callback("ai:keys", { chat: privateChat(501) }) },
  });
  assertEquals(handled(stranger), true);
  assertEquals(tgCalls(stranger, "answerCallbackQuery")[0].show_alert, true);
  assertEquals(rpcBodies(stranger, "admin_view").length, 0);

  const view = {
    now: "2026-12-05T10:00:03Z",
    settings: { enabled: true },
    keys: [{
      id: 3,
      provider: "openrouter",
      hint: "a1a1",
      status: "active",
      cooldown_until: "2026-12-06T00:01:00Z",
      cooldown_reason: "daily · 429",
      models: [],
    }],
  };
  const keys = await run({
    request: {
      headers: hook,
      body: callback("ai:keys", { chat: privateChat(ADMIN), from: { id: ADMIN, is_bot: false } }),
    },
    db: { "rpc:uhm_ai_admin_view": view },
  });
  const e = tgCalls(keys, "editMessageText")[0];
  assert(
    e.text.includes("OpenRouter …a1a1") && e.text.includes("فردا ۰۳:۳۱") && e.text.includes("سهمیه‌ی روزانه"),
    e.text,
  );

  const guide = await run({
    request: {
      headers: hook,
      body: callback("ai:h:cloudflare", { chat: privateChat(ADMIN), from: { id: ADMIN, is_bot: false } }),
    },
  });
  const g = tgCalls(guide, "editMessageText")[0];
  assert(g.text.includes("Account ID") && g.parse_mode === "HTML");
  assertEquals(g.reply_markup.inline_keyboard[0][0].callback_data, "ai:ap:cloudflare");
});

Deno.test("cron: tags the waiting users once a slot is free", async () => {
  const t = await run({
    request: { headers: job },
    db: {
      "rpc:uhm_ai_wait_take": {
        available: true,
        items: [
          { chat_id: GROUP, user_id: 501, name: "Ali <b>", thread_id: null },
          { chat_id: GROUP, user_id: 502, name: "Sara", thread_id: null },
          { chat_id: -100777, user_id: 503, name: "Reza", thread_id: 9 },
        ],
      },
    },
  });
  assertEquals(JSON.parse(response(t).text), {
    notified: 3,
    messages: 2,
    knowledge: false,
    embeddings: false,
    bank_embeddings: false,
    drafts: false,
    photo_week: false,
    rescore: false,
    reminders: 0,
    stickers: false,
    losses: 0,
    insight: false,
    unanswered_clean: false,
    health: false,
    weekly: false,
  });
  const sent = tgCalls(t, "sendMessage");
  assert(sent[0].text.includes('<a href="tg://user?id=501">Ali &lt;b&gt;</a>'), sent[0].text);
  assert(sent[0].text.includes("الان قابلیت پاسخ‌گویی هست"));
  assertEquals([sent[1].chat_id, sent[1].message_thread_id], [-100777, 9]);

  const idle = await run({
    request: { headers: job },
    db: { "rpc:uhm_ai_wait_take": { available: false, items: [] } },
  });
  assertEquals(tgCalls(idle, "sendMessage").length, 0);
  assertEquals((await run({ request: { headers: { "x-uhm-job-secret": "nope" } } }).then(response)).status, 401);
});

// ─── uhm-group-fun hands updates over ────────────────────────────────────────────────
const runFun = (s: Omit<Scenario, "name">) => runScenario(fun, "uhm-group-fun", { name: "t", ...s });
const forwardedTo = (t: TraceEntry[]) =>
  fetches(t).filter((e) => e.url.includes("/functions/v1/")).map((e) => e.url.split("/").pop());

Deno.test("group-fun: questions go to the assistant and stop there when handled", async () => {
  const t = await runFun({
    request: { headers: hook, body: question("وردل چطوریه؟") },
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  assertEquals(forwardedTo(t), ["uhm-admin-dashboard", "uhm-ai-assistant"]);

  const chatter = await runFun({
    request: { headers: hook, body: question("خخخ") },
    fn: { "uhm-ai-assistant": { handled: false } },
  });
  assertEquals(forwardedTo(chatter), ["uhm-admin-dashboard", "uhm-ai-assistant", "uhm-dooz-gateway"]);

  const plain = await runFun({ request: { headers: hook, body: groupMsg("سلام") } });
  assertEquals(forwardedTo(plain), ["uhm-admin-dashboard", "uhm-dooz-gateway"]); // no extra hop

  // a photo whose caption tags the bot (or replies to it) also goes to the assistant
  const photo = await runFun({
    request: { headers: hook, body: photoMsg("@UHM009_BOT این ارور چیه؟") },
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  assertEquals(forwardedTo(photo), ["uhm-admin-dashboard", "uhm-ai-assistant"]);
  const quiet = await runFun({ request: { headers: hook, body: photoMsg("عکس ماشینم") } });
  assertEquals(forwardedTo(quiet), ["uhm-admin-dashboard", "uhm-dooz-gateway"]);
});

Deno.test("group-fun: a pasted key never travels on, even when the assistant is down", async () => {
  const t = await runFun({
    request: { headers: hook, body: privateMsg(ADMIN, FAKE.openrouter) },
    fn: { "uhm-ai-assistant": { __status: 500, __body: null } },
  });
  assertEquals(forwardedTo(t), ["uhm-ai-assistant"]);
  assertEquals(tgCalls(t, "deleteMessage").length, 1);
  for (const key of [FAKE.xkiro, FAKE.orca, FAKE.geminiAq]) {
    const k = await runFun({
      request: { headers: hook, body: privateMsg(ADMIN, key) },
      fn: { "uhm-ai-assistant": { __status: 500, __body: null } },
    });
    assertEquals([forwardedTo(k), tgCalls(k, "deleteMessage").length], [["uhm-ai-assistant"], 1]);
  }

  const admin = await runFun({
    request: { headers: hook, body: privateMsg(ADMIN, "/admin") },
    fn: { "uhm-ai-assistant": { handled: false } },
  });
  assertEquals(forwardedTo(admin), ["uhm-ai-assistant", "uhm-admin-dashboard", "uhm-dooz-gateway"]);
});

// ─── extras: /faq, /mysetup, «خلاصه بگو», the welcome ─────────────────────────────────
Deno.test("/faq in the group: the top problems with a button each; a button sends the solution", async () => {
  const t = await run({
    request: { headers: hook, body: groupMsg("/faq") },
    db: {
      "rpc:uhm_ai_faq_list": [{ id: 4, problem: "فرمون برعکس می‌چرخه", hits: 9 }, { id: 7, problem: "CM باز نمیشه" }],
    },
  });
  assertEquals(handled(t), true);
  const m = said(t)[0];
  assert(m.text.includes("فرمون برعکس می‌چرخه") && m.text.includes("CM باز نمیشه"), m.text);
  assertEquals(m.reply_markup.inline_keyboard.map((r: any) => r[0].callback_data), ["ai:fq:4", "ai:fq:7"]);

  const c = await run({
    request: { headers: hook, body: callback("ai:fq:4", { chat: { id: GROUP, type: "supergroup" } }) },
    db: { "rpc:uhm_ai_faq_card": { id: 4, problem: "فرمون برعکس", solution: "تیک <Invert> رو بزن", photos: [] } },
  });
  assertEquals(handled(c), true);
  assert(said(c)[0].text.includes("تیک &lt;Invert&gt; رو بزن"));
  assertEquals(rpcBodies(c, "kb_hit")[0].p_ids, [4]);
});

Deno.test("/mysetup: saves the member's own words; the buttons belong to the owner only", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(501, "/mysetup gtx 1650، رم 8 گیگ، فرمون g29") },
    db: {
      "rpc:uhm_ai_insight_self": { ok: true },
      "rpc:uhm_ai_insight_get": { setup: { gpu: "GTX 1650", ram: "8GB", wheel: "G29" } },
      "rpc:uhm_ai_insight_same": 2,
    },
  });
  assertEquals(handled(t), true);
  const self = rpcBodies(t, "insight_self")[0];
  assertEquals([self.p_user, self.p_setup.gpu, self.p_setup.wheel], [501, "GTX 1650", "G29"]);
  assert(said(t)[0].text.includes("GTX 1650"), said(t)[0].text);

  const other = await run({ request: { headers: hook, body: callback("ai:my:d:501", { from: { id: 502 } }) } });
  assertEquals(rpcBodies(other, "insight_clear_setup").length, 0, "someone else cannot delete it");
  const own = await run({ request: { headers: hook, body: callback("ai:my:d:501", { from: { id: 501 } }) } });
  assertEquals(rpcBodies(own, "insight_clear_setup")[0].p_user, 501);
});

Deno.test("«@bot خلاصه بگو»: the last two hours in a few lines (rate-limited)", async () => {
  const t = await run({
    request: { headers: hook, body: groupMsg("@UHM009_BOT خلاصه بگو") },
    db: {
      "rpc:uhm_ai_rate_claim": true,
      "rpc:uhm_ai_group_recent": [
        "کسی می‌دونه CM چرا باز نمیشه",
        "ارور میده",
        "net framework رو نصب کن",
        "کدوم ورژن؟",
        "۴.۸",
        "باشه الان",
        "درست شد مرسی",
        "خواهش",
        "بریم سرور؟",
      ].map((t, i) => ({ name: i % 2 ? "Sara" : "Ali", t })),
      "rpc:uhm_ai_candidates": [gemini],
    },
    http: { "generativelanguage.googleapis.com": answer("🛠 Ali مشکل باز نشدن CM داشت که با نصب net framework حل شد.") },
  });
  assertEquals(handled(t), true);
  const out = said(t).map((b) => b.text).join("\n");
  assert(out.includes("net framework"), out);
  assertEquals(rpcBodies(t, "group_recent")[0].p_minutes, 120);

  const busy = await run({
    request: { headers: hook, body: groupMsg("@UHM009_BOT خلاصه بگو") },
    db: { "rpc:uhm_ai_rate_claim": false },
  });
  assertEquals(rpcBodies(busy, "group_recent").length, 0, "once per ten minutes");
});

Deno.test("a new member gets a short welcome that deletes itself; the chain goes on", async () => {
  const t = await run({
    request: {
      headers: hook,
      body: groupMsg(undefined, { new_chat_members: [{ id: 901, first_name: "Nima", is_bot: false }] }),
    },
    db: { "rpc:uhm_ai_extra_view": { welcome: true }, "rpc:uhm_ai_welcome_claim": true, "rpc:uhm_ai_kb_view": {} },
  });
  assertEquals(handled(t), false);
  const w = said(t)[0];
  assert(w.text.includes("tg://user?id=901") && w.text.includes("خوش اومدی"), w.text);
});
