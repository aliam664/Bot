// Admin alerts end to end (fake Telegram, database and AI providers): a failure anywhere → a
// private message to every bot admin (part, error without secrets, code place, member, text),
// at most once per cooldown (uhm_alert_take decides), the member told when the bot could not
// answer, a failure that the next function already told is not told twice, the «🔕» buttons
// and the minute watch (summary, Telegram webhook errors, crashed cron calls, the AI pool).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { callback, GROUP, groupMsg, hook, job, privateChat } from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const ai = await loadHandler(sourceEntry("uhm-ai-assistant"));
const wordle = await loadHandler(sourceEntry("uhm-wordle"));
const fun = await loadHandler(sourceEntry("uhm-group-fun"));
const alert = await import("../../supabase/functions/_shared/alert.ts");
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");

const run = (handler: any, slug: string, s: Omit<Scenario, "name">) => {
  alert.resetAlertMemory();
  auto.resetAutoCaches();
  mod.resetModCaches();
  return runScenario(handler, slug, { name: "t", ...s });
};
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const adminSends = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.chat_id === 111 || b.chat_id === 222);
const takes = (t: TraceEntry[]) => fetches(t).filter((e) => e.url.endsWith("/rpc/uhm_alert_take")).map((e) => e.body);
const SEND = { send: true, repeats: 0, total: 1 };

const gemini = { key_id: 1, provider: "gemini", model: "gemini-3.5-flash-lite", secret: FAKE.gemini };
const groq = { key_id: 2, provider: "groq", model: "openai/gpt-oss-120b", secret: FAKE.groq };
const tag = (text: string) => groupMsg(`@UHM009_BOT ${text}`);
/** Nothing in the reply bank and no ready answer for it (a greeting would get one). */
const Q = "نظرت درباره بارون چیه";
const chatDb = (extra: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_chat_push": { id: 91 },
  "rpc:uhm_ai_chat_claim": {
    ok: true,
    chat_id: GROUP,
    user_id: 501,
    message_id: 777,
    texts: [Q],
    memory: [],
    mod: "on",
    keep: 15,
  },
  "rpc:uhm_ai_candidates": [groq, gemini],
  "rpc:uhm_ai_capacity": { keys: 2, slots: 2, available: 2 },
  ...extra,
});
const broken = {
  "generativelanguage.googleapis.com": { __status: 500, __text: `{"error":"internal ${FAKE.gemini}"}` },
  "api.groq.com": { __status: 503, __text: "over capacity" },
};

// ─── the assistant ───────────────────────────────────────────────────────────────────
Deno.test("alerts: every AI model fails in a chat → the member hears it, both admins get one alert", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({ "rpc:uhm_alert_take": SEND }),
    http: broken,
  });
  const member = tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
  assert(member.some((b) => b.text.includes("نتونستم")), "the member is told");
  const admins = adminSends(t);
  assertEquals(admins.map((b) => b.chat_id), [111, 222]);
  const text = admins[0].text;
  assert(text.includes("دستیار هوشمند") && text.includes("گپ با ربات"), "the part");
  assert(text.includes("همه‌ی مدل‌های هوش مصنوعی که امتحان شدن خطا دادن"), "what happened");
  assert(text.includes("groq") && text.includes("gemini"), "which models failed (details)");
  assert(text.includes("به کاربر گفته شد"), "the member was told");
  assert(text.includes("Ali") && text.includes(Q), "who and what");
  assert(!text.includes(FAKE.gemini), "never a key");
  assertEquals(admins[0].parse_mode, "HTML");
  assertEquals(admins[0].reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), [
    "ai:al:m:60",
    "ai:al:m:1440",
  ]);
  const take = takes(t)[0];
  assertEquals([take.p_fn, take.p_part, take.p_cooldown], ["uhm-ai-assistant", "chat", 600]);
});

Deno.test("alerts: every model fails but the reply bank answers → the member gets it, the admins read so", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({
      "rpc:uhm_alert_take": SEND,
      "rpc:uhm_ai_bank_find": { on: true, items: [{ id: 7, norm: "نظرت درباره بارون چیه", answer: "بارون عشقه ☔️" }] },
    }),
    http: broken,
  });
  const member = tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
  assertEquals(member.map((b) => b.text), ["بارون عشقه ☔️"]);
  const text = adminSends(t)[0].text;
  assert(text.includes("از حافظه‌ی جواب‌ها جواب داد"), "what the member got instead");
  assert(!text.includes("به کاربر گفته شد"), "the member was not told about a problem");
});

Deno.test("alerts: the same failure within its cooldown → counted, no message", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({ "rpc:uhm_alert_take": { send: false, pending: 3 } }),
    http: broken,
  });
  assertEquals(takes(t).length, 1);
  assertEquals(adminSends(t).length, 0);
});

Deno.test("alerts: the repeats since the last alert are in the next one", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({ "rpc:uhm_alert_take": { send: true, repeats: 4, total: 9 } }),
    http: broken,
  });
  assert(adminSends(t)[0].text.includes("۴ بار دیگه"), "repeats");
});

Deno.test("alerts: the database is down → the alert still goes out (counted in the worker)", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({ "rpc:uhm_alert_take": { __status: 503, __text: "down" } }),
    http: broken,
  });
  assertEquals(adminSends(t).length, 2);
});

Deno.test("alerts: a crash inside a chat turn → «یه مشکلی پیش اومد» to the member + the admins", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: tag(Q) },
    db: chatDb({
      "rpc:uhm_ai_chat_claim": { ok: true, texts: { not: "a list" }, memory: [] }, // .map is not a function
      "rpc:uhm_alert_take": SEND,
    }),
  });
  const sorry = tgCalls(t, "sendMessage").find((b) => b.chat_id === GROUP);
  assert(sorry?.text.includes("یه مشکلی پیش اومد"), "the member hears it");
  const admin = adminSends(t)[0]?.text || "";
  assert(admin.includes("گپ با ربات") && admin.includes("TypeError"), admin);
  assert(admin.includes("uhm-ai-assistant/chat.ts:"), "the code place");
});

Deno.test("alerts: «🔕 ۱ ساعت» mutes for every admin; a member cannot", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: {
      headers: hook,
      body: callback("ai:al:m:60", { chat: privateChat(111), from: { id: 111, first_name: "Admin" } }),
    },
    db: { "rpc:uhm_alert_mute": { muted_until: "2026-12-05T11:00:03Z" } },
  });
  const mute = fetches(t).find((e) => e.url.endsWith("/rpc/uhm_alert_mute"));
  assertEquals(mute.body, { p_minutes: 60 });
  assert(tgCalls(t, "answerCallbackQuery")[0].text.includes("بی‌صدا"));
  assertEquals(tgCalls(t, "editMessageReplyMarkup")[0].reply_markup.inline_keyboard[0][0].callback_data, "ai:al:m:0");

  const m = await run(ai, "uhm-ai-assistant", { request: { headers: hook, body: callback("ai:al:m:60") } });
  assertEquals(fetches(m).filter((e) => e.url.endsWith("/rpc/uhm_alert_mute")).length, 0);
  assertEquals(tgCalls(m, "answerCallbackQuery")[0].show_alert, true);
});

Deno.test("alerts: the watch — summary, webhook error, crashed cron calls, the AI pool", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: job, body: { watch: true } },
    db: {
      "rpc:uhm_alert_take": SEND,
      "rpc:uhm_alert_digest": [{
        fn: "uhm-wordle",
        part: "guess",
        error: "db uhm_wd_guess 500",
        count: 7,
        total: 9,
        last_at: "2026-12-05T09:58:00Z",
      }],
      "rpc:uhm_alert_http_failures": [{ status: 546, timed_out: false, error: null, body: "WORKER_LIMIT", count: 2 }],
      "rpc:uhm_alert_ai_health": {
        keys: 3,
        healthy: 0,
        working: 1,
        dead: [{ id: 7, provider: "openrouter", last_ok: "2026-12-01T00:00:00Z", error: "error · 0 timeout" }],
      },
    },
    tg: {
      getWebhookInfo: {
        url: "https://proj.supabase.co/functions/v1/uhm-wordle",
        pending_update_count: 12,
        last_error_date: 1796464803 - 30,
        last_error_message: "Wrong response from the webhook: 500 Internal Server Error",
      },
    },
  });
  const res = JSON.parse((t.find((e) => e.kind === "response") as any).text);
  assertEquals([res.watch, res.digest, res.webhook, res.crashes, res.ai], [true, 1, true, 1, "down"]);
  const texts = adminSends(t).filter((b) => b.chat_id === 111).map((b) => b.text);
  assert(texts[0].includes("تکرار شدن") && texts[0].includes("۷ بار"), "summary first");
  assert(texts.some((x) => x.includes("Wrong response from the webhook")), "webhook");
  assert(texts.some((x) => x.includes("HTTP 546")), "crashed cron call");
  assert(texts.some((x) => x.includes("هیچ مدل سالمی نمونده")), "AI pool down");
  assert(texts.some((x) => x.includes("بیش از ۲ روزه") && x.includes("#7")), "dead key");
  const parts = takes(t).map((b) => `${b.p_fn}/${b.p_part}`);
  assertEquals(parts, [
    "telegram/webhook",
    "cron/function crash",
    "uhm-ai-assistant/AI pool",
    "uhm-ai-assistant/AI keys",
  ]);
});

Deno.test("alerts: a quiet watch sends nothing", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: job, body: { watch: true } },
    db: {
      "rpc:uhm_alert_digest": [],
      "rpc:uhm_alert_http_failures": [],
      "rpc:uhm_alert_ai_health": { keys: 3, healthy: 5, working: 3, dead: [] },
    },
  });
  assertEquals(adminSends(t).length, 0);
  assertEquals(takes(t).length, 0);
});

// ─── the webhook chain ───────────────────────────────────────────────────────────────
Deno.test("alerts: uhm-group-fun does not answer (502) → uhm-wordle tells the admins", async () => {
  const t = await run(wordle, "uhm-wordle", {
    request: { headers: hook, body: groupMsg("hi") },
    fn: { "uhm-group-fun": { __status: 502, __text: "bad gateway" } },
    db: { "rpc:uhm_alert_take": SEND },
  });
  const admin = adminSends(t);
  assertEquals(admin.length, 2);
  assert(admin[0].text.includes("uhm-group-fun جواب HTTP 502 داد"));
  assertEquals(takes(t)[0].p_fn, "uhm-wordle");
});

Deno.test("alerts: uhm-group-fun's own 500 (it told the admins already) → not told twice", async () => {
  const t = await run(wordle, "uhm-wordle", {
    request: { headers: hook, body: groupMsg("hi") },
    fn: { "uhm-group-fun": { __status: 500, __text: "Error" } },
    db: { "rpc:uhm_alert_take": SEND },
  });
  assertEquals(takes(t).length, 0);
  assertEquals(adminSends(t).length, 0);
});

Deno.test("alerts: a game crash in uhm-group-fun → told once; the dooz gateway's own error is not repeated", async () => {
  const crash = await run(fun, "uhm-group-fun", {
    request: { headers: hook, body: callback("fun:close:88") },
    db: { "rpc:uhm_fun_action": { __status: 500, __text: "x" }, "rpc:uhm_alert_take": SEND },
  });
  assertEquals(takes(crash).map((b) => `${b.p_fn}/${b.p_part}`), ["uhm-group-fun/webhook"]);
  assert(adminSends(crash)[0].text.includes("دکمه: fun:close:88"), "what the member pressed");

  const dooz = await run(fun, "uhm-group-fun", {
    request: { headers: hook, body: groupMsg("hello") },
    fn: { "uhm-dooz-gateway": "Error" },
    db: { "rpc:uhm_alert_take": SEND },
  });
  assertEquals(takes(dooz).length, 0);
});

Deno.test("alerts: harmless Telegram answers are never told", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: job, body: { watch: true } },
    db: { "rpc:uhm_alert_take": SEND, "rpc:uhm_alert_digest": [], "rpc:uhm_alert_http_failures": [] },
  });
  assertEquals(adminSends(t).length, 0);
  assertEquals(
    await alert.alertAdmins("uhm-wordle", {
      part: "x",
      error: new Error("tg sendMessage: Forbidden: bot was blocked by the user"),
    }),
    false,
  );
});
