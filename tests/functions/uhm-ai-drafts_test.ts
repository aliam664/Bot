// «✍️ پیش‌نویس از جواب ادمین» end to end: which replies become a draft (verbatim, follow-ups,
// photos, thanks / «نشد»), the minute job (claim → pending card → admins told) and the panel toggle.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { ADMIN, callback, GROUP, hook, job, privateChat, user } from "../support/updates.ts";
import type { LearnItem } from "../../supabase/functions/uhm-ai-assistant/auto_learn.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const { draftFrom } = await import("../../supabase/functions/uhm-ai-assistant/auto_learn.ts");
const run = (s: Omit<Scenario, "name">) => {
  auto.resetAutoCaches();
  return runScenario(handler, "uhm-ai-assistant", { name: "t", ...s });
};
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const rpcBodies = (t: TraceEntry[], name: string) =>
  fetches(t).filter((e) => e.url.endsWith(`/rest/v1/rpc/uhm_ai_${name}`)).map((e) => e.body);

const OWNER = 7244631843;
const ASKER = 501;
const ADMINS = new Set([String(OWNER)]);
const LINK = "https://t.me/UhmChannel009/27";
let n = 0;
const msg = (user: number, body: string, sec: number, over: Record<string, unknown> = {}) => ({
  message_id: 100 + ++n,
  user_id: user,
  reply_to: null,
  kind: "text" as const,
  body,
  sent_at: new Date(Date.UTC(2026, 11, 4, 10, 0, sec)).toISOString(),
  direct: false,
  ...over,
});
const item = (thread: any[], body = "داداش ماشینا تو بازی سیاه شدن چیکار کنم؟"): LearnItem => ({
  id: 9,
  chat_id: GROUP,
  message_id: 77,
  user_id: ASKER,
  body,
  outcome: "unsure",
  thread,
});

Deno.test("draft: the admin's reply + follow-up lines, verbatim with the link; thanks → confirmed", () => {
  const d = draftFrom(
    item([
      msg(555, "منم همین مشکلو دارم", 20, { reply_to: 77, direct: true }),
      msg(OWNER, `لایت‌پچ رو آپدیت کن: ${LINK}`, 30, { reply_to: 77, direct: true }),
      msg(OWNER, "بعد تو CM گزینه‌ی Smart Mirror رو خاموش کن", 90),
      msg(OWNER, "", 120, { kind: "photo", file_id: "F1", file_uid: "U1" }),
      msg(OWNER, "یه چیز دیگه: کسی امشب آنلاین میاد؟", 900), // 13 minutes later: not part of it
      msg(ASKER, "مرسی داداش درست شد 🙏", 1000),
    ]),
    ADMINS,
  );
  assert(d.ok);
  if (!d.ok) return;
  assertEquals(d.by, OWNER);
  assertEquals(d.solution, `لایت‌پچ رو آپدیت کن: ${LINK}\nبعد تو CM گزینه‌ی Smart Mirror رو خاموش کن`);
  assertEquals(d.photos, [{ file_id: "F1", uid: "U1" }]);
  assertEquals(d.confirmed, true);
  assertEquals(d.messages.length, 3);
});

Deno.test("draft: the test account neither asks nor answers", () => {
  const TEST = 7999822666;
  const withTest = new Set([...ADMINS, String(TEST)]);
  const reply = msg(TEST, "لایت‌پچ رو آپدیت کن داداش، نسخه‌ی کانال", 30, { reply_to: 77, direct: true });
  assertEquals(draftFrom(item([reply]), withTest), { ok: false, reason: "no_admin" });
  assertEquals(draftFrom({ ...item([reply]), user_id: TEST }, withTest), { ok: false, reason: "ignored" });
});

Deno.test("draft: no admin, a tag-only question, junk replies and «نشد» → no draft", () => {
  const reply = (body: string) => msg(OWNER, body, 30, { reply_to: 77, direct: true });
  assertEquals(
    draftFrom(item([msg(555, "تنظیمات CSP رو ریست کن داداش", 30, { reply_to: 77, direct: true })]), ADMINS),
    {
      ok: false,
      reason: "no_admin",
    },
  );
  assertEquals(draftFrom(item([reply("لایت‌پچ رو آپدیت کن داداش")], "@Uhm_009"), ADMINS), {
    ok: false,
    reason: "no_question",
  });
  assertEquals(draftFrom(item([reply("پیوی بیا")]), ADMINS), { ok: false, reason: "short" });
  assertEquals(draftFrom(item([reply("بیشتر توضیح بده چی شده دقیقا")]), ADMINS), { ok: false, reason: "non_solution" });
  assertEquals(
    draftFrom(item([reply("لایت‌پچ رو آپدیت کن داداش، نسخه‌ی کانال"), msg(ASKER, "نشد هنوزم سیاهه", 200)]), ADMINS),
    { ok: false, reason: "failed" },
  );
  const photoOnly = draftFrom(
    item([msg(OWNER, "", 30, { reply_to: 77, direct: true, kind: "photo", file_id: "P" })]),
    ADMINS,
  );
  assert(photoOnly.ok && photoOnly.solution === "عکس زیر رو ببین 👇");
});

const groq = { key_id: 2, provider: "groq", model: "llama-3.3-70b-versatile", secret: FAKE.groq };
const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash-lite", secret: FAKE.gemini };
const answer = (content: unknown, tokens = 50) => ({
  __status: 200,
  __body: {
    choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }],
    usage: { total_tokens: tokens },
  },
});
const AI_Q = "ماشین‌ها تو بازی سیاه دیده می‌شن";
const AI_A = `1. لایت‌پچ رو آپدیت کنید: ${LINK}\n2. تو Content Manager گزینه‌ی Smart Mirror رو خاموش کنید.`;
const written = (over: Record<string, unknown> = {}) => ({
  keep: true,
  q: AI_Q,
  a: AI_A,
  c: "گرافیک",
  k: "ماشین سیاه,لایت پچ,csp,smart mirror",
  p: [],
  s: 90,
  why: "admin solved it",
  ...over,
});
/** The AI fakes: Groq writes the card, Gemini judges it. */
const ai = (card: unknown, check: unknown = { checks: [{ i: 0, keep: true, s: 88 }] }) => ({
  "api.groq.com": () => answer(card),
  "generativelanguage.googleapis.com": () => answer(check),
});

const due = (thread: any[], extra: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_learn_due": true,
  "rpc:uhm_ai_learn_take": { room: 3, items: [item(thread)] },
  "rpc:uhm_ai_candidates": [groq, gemini],
  "rpc:uhm_ai_kb_search": { rev: 1, items: [] },
  "rpc:uhm_ai_kb_card_add": { id: 61 },
  "rpc:uhm_ai_kb_card_get": (b: any) => ({
    id: b.p_id,
    problem: AI_Q,
    solution: AI_A,
    status: "pending",
    source: "reply",
    category: "گرافیک",
    photos: [],
  }),
  ...extra,
});
const admins = [{ user: { id: OWNER, is_bot: false, username: "Uhm_009" }, status: "creator" }];
const answered = [
  msg(OWNER, `لایت‌پچ رو آپدیت کن: ${LINK}`, 30, { reply_to: 77, direct: true }),
  msg(OWNER, "بعد تو CM گزینه‌ی Smart Mirror رو خاموش کن", 60),
  msg(ASKER, "مرسی", 300),
];

Deno.test("job: an admin's reply → the AI writes the card, a judge checks it → pending card → admins get it with ✅ / 🗑", async () => {
  let prompt = "";
  const t = await run({
    request: { headers: job, body: {} },
    db: due(answered),
    tg: { getChatAdministrators: admins },
    http: {
      ...ai(written()),
      "api.groq.com": (body: any) => {
        prompt = body.messages[1].content;
        return answer(written());
      },
    },
  });
  assert(prompt.startsWith("## T1\nA: داداش ماشینا تو بازی سیاه شدن چیکار کنم؟\nB★ ↩A: لایت‌پچ رو آپدیت کن"), prompt);
  const add = rpcBodies(t, "kb_card_add")[0];
  assertEquals(
    [add.p_source, add.p_status, add.p_problem, add.p_solution, add.p_category, add.p_by, add.p_confidence],
    ["reply", "pending", AI_Q, AI_A, "گرافیک", OWNER, 93],
  );
  assertEquals(add.p_keywords, "ماشین سیاه,لایت پچ,csp,smart mirror");
  assert(add.p_terms_a.includes("smart") && add.p_terms_a.includes("سیاه"));
  assertEquals(rpcBodies(t, "learn_done"), [{ p_id: 9, p_state: "draft", p_card: 61 }]);
  assertEquals(rpcBodies(t, "kb_note").map((n) => [n.p_scope, n.p_n]), [["kb_calls", 2], ["kb_tokens", 100]]);
  const pm = tgCalls(t, "sendMessage");
  assertEquals(pm.map((b) => b.chat_id), [111, 222]);
  assert(pm[0].text.includes("پیش‌نویس از جواب ادمین"));
  assert(pm[0].text.includes("✔ سوال‌کننده گفت مشکلش حل شد"));
  assert(pm[0].text.includes("https://t.me/c/1234567890/77"));
  assert(pm[0].text.includes("✍️ جواب ادمین تو گروه"));
  assert(pm[0].text.includes("یه داور دوم با گفتگو چکش کرده"));
  assert(pm[0].text.includes("<blockquote>لایت‌پچ رو آپدیت کن"), "the admin's original words next to the card");
  const buttons = pm[0].reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(buttons.includes("ai:kbok:61:0") && buttons.includes("ai:kbno:61:0"));
  assertEquals(tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP).length, 0, "nothing in the group");
});

Deno.test("job: junk never becomes a card — the AI says no, invents a link, or the judge rejects it", async () => {
  const cases: [unknown, unknown, string][] = [
    [written({ keep: false, why: "سوال متقابل" }), undefined, "ai:سوال متقابل"],
    [
      written({ a: "Content Manager رو از https://assettocorsa.club/content-manager دوباره نصب کن" }),
      undefined,
      "ungrounded:link:assettocorsa.club/content-manager",
    ],
    [written({ a: "پورت 9600 رو تو مودم باز کن" }), undefined, "ungrounded:number:9600"],
    [written(), { checks: [{ i: 0, keep: false, s: 30, why: "جواب سوال دیگه‌ست" }] }, "judge:جواب سوال دیگه‌ست"],
    [written(), { checks: [{ i: 0, keep: true, s: 40 }] }, "judge:rejected"],
    ["not json at all", undefined, "ai_unreadable"],
  ];
  for (const [card, check, note] of cases) {
    const t = await run({
      request: { headers: job, body: {} },
      db: due(answered),
      tg: { getChatAdministrators: admins },
      http: ai(card, check),
    });
    assertEquals(rpcBodies(t, "learn_done"), [{ p_id: 9, p_state: "skip", p_note: note }], note);
    assertEquals(rpcBodies(t, "kb_card_add").length, 0, note);
    assertEquals(tgCalls(t, "sendMessage").length, 0, note);
  }
});

Deno.test("job: no free AI slot → the question waits; no judge → still a draft, marked so", async () => {
  const busy = await run({
    request: { headers: job, body: {} },
    db: due(answered, { "rpc:uhm_ai_candidates": [] }),
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(busy, "learn_done").length, 0, "looked at again later");
  assertEquals(rpcBodies(busy, "kb_card_add").length, 0);

  const alone = await run({
    request: { headers: job, body: {} },
    db: due(answered, { "rpc:uhm_ai_candidates": [groq] }),
    tg: { getChatAdministrators: admins },
    http: { "api.groq.com": (body: any) => answer(body.messages[0].content.includes("داور") ? "busy" : written()) },
  });
  const add = rpcBodies(alone, "kb_card_add")[0];
  assertEquals([add.p_status, add.p_confidence], ["pending", 75]);
  assert(tgCalls(alone, "sendMessage")[0].text.includes("داور دوم در دسترس نبود"));
});

Deno.test("job: a similar card is pointed out; junk is marked skip; no admin reply stays for later; room 0 → stop", async () => {
  const similar = await run({
    request: { headers: job, body: {} },
    db: due(answered, {
      "rpc:uhm_ai_kb_search": {
        rev: 1,
        items: [{ id: 14, problem: "ماشینا تو بازی سیاه شدن چیکار کنم", status: "approved" }],
      },
    }),
    tg: { getChatAdministrators: admins },
    http: ai(written()),
  });
  assert(tgCalls(similar, "sendMessage")[0].text.includes("شبیه کارت #۱۴"));

  const junk = await run({
    request: { headers: job, body: {} },
    db: due([msg(OWNER, "پیوی بیا", 30, { reply_to: 77, direct: true })]),
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(junk, "learn_done"), [{ p_id: 9, p_state: "skip", p_note: "short" }]);
  assertEquals(rpcBodies(junk, "kb_card_add").length, 0);
  assertEquals(fetches(junk).filter((e) => e.url.includes("api.groq.com")).length, 0, "no AI for obvious junk");

  const later = await run({
    request: { headers: job, body: {} },
    db: due([msg(555, "تنظیمات CSP رو ریست کن داداش", 30, { reply_to: 77, direct: true })]),
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(later, "learn_done").length, 0);

  const full = await run({
    request: { headers: job, body: {} },
    db: due([msg(OWNER, `لایت‌پچ رو آپدیت کن: ${LINK}`, 30, { reply_to: 77, direct: true })], {
      "rpc:uhm_ai_learn_take": { room: 0, items: [] },
    }),
    tg: { getChatAdministrators: admins },
  });
  assertEquals(rpcBodies(full, "kb_card_add").length, 0);
});

Deno.test("panel: the «✍️ پیش‌نویس از جواب ادمین» line, toggle and review button", async () => {
  const view = {
    settings: {
      enabled: true,
      chat: GROUP,
      owner: "on",
      plain: "on",
      quick: true,
      delay: 60,
      strict: "strict",
      gap: 5,
      hour: 15,
      daily: 60,
      learn: true,
      learn_daily: 10,
    },
    today: {},
    topics: [],
    recent: [],
    drafts: 2,
  };
  const t = await run({
    request: { headers: hook, body: callback("ai:au:lr", { from: user(ADMIN), chat: privateChat(ADMIN) }) },
    db: { "rpc:uhm_ai_auto_view": view },
  });
  assertEquals(rpcBodies(t, "learn_settings_update"), [{ p_on: false }]);
  const edit = tgCalls(t, "editMessageText")[0];
  assert(edit.text.includes("پیش‌نویس از جواب ادمین:</b> ✅ روشن"));
  assert(edit.text.includes("۲ منتظر تأیید"));
  const buttons = edit.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(buttons.includes("ai:au:lr") && buttons.includes("ai:kbr:0"));
});
