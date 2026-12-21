// Knowledge base of uhm-ai-assistant end to end (fake Telegram, database, AI provider,
// storage): answers from cards, honest "I don't know", /learn, 👍/👎, the learning job,
// the admin panel and the history import.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import {
  ADMIN,
  bot,
  callback,
  DATE,
  GROUP,
  groupMsg,
  hook,
  job,
  privateChat,
  privateMsg,
  replyTo,
  user,
} from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const fun = await loadHandler(sourceEntry("uhm-group-fun"));

const run = (s: Omit<Scenario, "name">) => runScenario(handler, "uhm-ai-assistant", { name: "t", ...s });
const runFun = (s: Omit<Scenario, "name">) => runScenario(fun, "uhm-group-fun", { name: "t", ...s });
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const rpcBodies = (t: TraceEntry[], name: string) =>
  fetches(t).filter((e) => e.url.endsWith(`/rest/v1/rpc/uhm_ai_${name}`)).map((e) => e.body);
const providerCalls = (t: TraceEntry[]) => fetches(t).filter((e) => e.url.includes("generativelanguage"));
const response = (t: TraceEntry[]) => t.find((e) => e.kind === "response") as any;
const handled = (t: TraceEntry[]) => JSON.parse(response(t).text).handled;
const forwardedTo = (t: TraceEntry[]) =>
  fetches(t).filter((e) => e.url.includes("/functions/v1/")).map((e) => e.url.split("/").pop());

const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash-lite", secret: FAKE.gemini };
const answer = (content: string, tokens = 0) => ({
  __status: 200,
  __body: { choices: [{ message: { content } }], ...(tokens ? { usage: { total_tokens: tokens } } : {}) },
});
const ask = (text: string) => groupMsg(`@UHM009_BOT ${text}`);
const BOT_KNOWLEDGE = "ربات بازی‌های گروهی فارسی";
const vec = (x: number) => Array.from({ length: 8 }, (_, i) => (i === 0 ? x : 0.1));
/** One fake for both Gemini endpoints: chat (OpenAI-compatible) and embeddings. */
const geminiHost =
  (o: { chat?: (body: any) => unknown; embed?: (body: any, url: URL) => unknown }) => (body: any, url: URL) =>
    url.pathname.includes(":batchEmbedContents")
      ? (o.embed
        ? o.embed(body, url)
        : { __status: 200, __body: { embeddings: body.requests.map(() => ({ values: vec(1) })) } })
      : o.chat?.(body);
const embKey = { "rpc:uhm_ai_kb_emb_key": { key_id: 3, secret: FAKE.gemini } };
const cmCard = {
  id: 7,
  problem: "Content Manager باز نمی‌شه",
  solution: "دات‌نت ۴.۸ رو نصب کن و ری‌استارت کن.",
  terms_a: "content manager باز نمیشه",
  photos: [{ file_id: "photo-7", uid: "u7", path: "cards/7/u7.jpg" }],
  status: "approved",
};
const blackCard = {
  id: 9,
  problem: "صفحه سیاه بعد از اجرا",
  solution: "CSP رو آپدیت کن.",
  terms_a: "صفحه سیاه اجرا csp",
  photos: [{ file_id: "photo-9" }],
  status: "approved",
};

Deno.test("knowledge: even a near-exact card is checked by the AI and answered in its own words", async () => {
  let prompt: any = null;
  const t = await run({
    request: { headers: hook, body: ask("content manager باز نمیشه") },
    db: {
      "rpc:uhm_ai_kb_search": { rev: 3, items: [cmCard] },
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [gemini],
    },
    http: {
      "generativelanguage.googleapis.com": geminiHost({
        chat: (body) => {
          prompt = body.messages;
          return answer("سلام رفیق! دات‌نت ۴.۸ رو نصب کن و یه بار ری‌استارت کن، درست می‌شه. [[1]]");
        },
      }),
    },
  });
  assertEquals(handled(t), true);
  assertEquals(rpcBodies(t, "kb_search")[0].p_words, ["content", "manager", "باز"]);
  assert(prompt[0].content.includes("[1] مشکل: Content Manager باز نمی‌شه"));
  assert(prompt[0].content.includes("کدوم کارت «همین مشکل» رو حل می‌کنه"), "the AI judges the candidates");
  const sent = tgCalls(t, "sendMessage")[0];
  assertEquals(sent.text, "سلام رفیق! دات‌نت ۴.۸ رو نصب کن و یه بار ری‌استارت کن، درست می‌شه.");
  assertEquals(sent.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), ["ai:fb:7:1", "ai:fb:7:0"]);
  assertEquals(tgCalls(t, "sendPhoto")[0].photo, "photo-7");
  assertEquals(rpcBodies(t, "kb_hit")[0], { p_ids: [7] });
  assertEquals(rpcBodies(t, "note").map((b) => b.p_what), ["kb_answer"]);
  assertEquals(rpcBodies(t, "quota_take").length, 1);
  assertEquals(JSON.parse(rpcBodies(t, "cache_put")[0].p_answer), {
    t: "سلام رفیق! دات‌نت ۴.۸ رو نصب کن و یه بار ری‌استارت کن، درست می‌شه.",
    ids: [7],
  });
});

Deno.test("knowledge: semantic search finds the card when the words differ", async () => {
  let embedReq: any = null, embedHeaders: any = null, prompt: any = null;
  const t = await run({
    request: { headers: hook, body: ask("سی ام هرکاری میکنم اجرا نمیشه") },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_search": { rev: 5, items: [] },
      "rpc:uhm_ai_kb_semantic": { rev: 5, items: [{ ...cmCard, sim: 0.78 }] },
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [gemini],
    },
    http: {
      "generativelanguage.googleapis.com": (body: any, url: URL, headers: any) => {
        if (url.pathname.includes(":batchEmbedContents")) {
          embedReq = { body, path: url.pathname };
          embedHeaders = headers;
          return { __status: 200, __body: { embeddings: [{ values: vec(0.5) }] } };
        }
        prompt = body.messages;
        return answer("Content Manager با نصب دات‌نت ۴.۸ و ری‌استارت درست می‌شه. [[1]]");
      },
    },
  });
  assertEquals(embedReq.path, "/v1beta/models/gemini-embedding-2:batchEmbedContents");
  assertEquals(embedReq.body.requests[0].content.parts[0].text, "سی ام هرکاری میکنم اجرا نمیشه");
  assertEquals([embedReq.body.requests[0].taskType, embedReq.body.requests[0].outputDimensionality], [
    "SEMANTIC_SIMILARITY",
    768,
  ]);
  assertEquals(embedHeaders["x-goog-api-key"], FAKE.gemini, "the key travels in a header, not in the URL");
  const sem = rpcBodies(t, "kb_semantic")[0];
  assertEquals([sem.p_model, sem.p_vec.length, sem.p_status], ["gemini-embedding-2@768", 8, "approved"]);
  assert(prompt[0].content.includes("[1] مشکل: Content Manager باز نمی‌شه"));
  assertEquals(tgCalls(t, "sendMessage")[0].reply_markup.inline_keyboard[0][0].callback_data, "ai:fb:7:1");
});

Deno.test("knowledge: a retired embedding model falls back to the next one", async () => {
  const paths: string[] = [];
  const t = await run({
    request: { headers: hook, body: ask("مود ماشین رو نصب کردم تو بازی نمیاد") },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_search": { rev: 5, items: [] },
      "rpc:uhm_ai_kb_semantic": { rev: 5, items: [] },
    },
    http: {
      "generativelanguage.googleapis.com": geminiHost({
        embed: (body, url) => {
          paths.push(url.pathname);
          return url.pathname.includes("embedding-2")
            ? { __status: 404, __body: { error: { code: 404 } } }
            : { __status: 200, __body: { embeddings: body.requests.map(() => ({ values: vec(1) })) } };
        },
      }),
    },
  });
  assertEquals(paths.length, 2);
  assertEquals(rpcBodies(t, "kb_semantic")[0].p_model, "gemini-embedding-001@768");
  assert(tgCalls(t, "sendMessage")[0].text.includes("هنوز نمی‌دونم"), "no candidate at all → honest answer");
});

Deno.test("knowledge: a repeated question comes from the cache with its cards (no search, no AI)", async () => {
  const t = await run({
    request: { headers: hook, body: ask("content manager باز نمیشه") },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_search": { rev: 3, items: [cmCard] },
      "rpc:uhm_ai_cache_get": JSON.stringify({ t: "دات‌نت ۴.۸ رو نصب کن.", ids: [7] }),
      "rpc:uhm_ai_kb_cards_get": [cmCard],
    },
  });
  assertEquals(rpcBodies(t, "kb_cards_get")[0], { p_ids: [7] });
  const sent = tgCalls(t, "sendMessage")[0];
  assertEquals(sent.text, "دات‌نت ۴.۸ رو نصب کن.");
  assertEquals(sent.reply_markup.inline_keyboard[0][0].callback_data, "ai:fb:7:1");
  assertEquals(rpcBodies(t, "note").map((b) => b.p_what), ["cache", "kb_cache"]);
  assertEquals([rpcBodies(t, "kb_semantic").length, rpcBodies(t, "quota_take").length], [0, 0]);
  assertEquals(fetches(t).filter((e) => e.url.includes("generativelanguage")).length, 0);
});

Deno.test("knowledge: no free AI slot → a card that is almost surely the answer is sent as it is", async () => {
  const t = await run({
    request: { headers: hook, body: ask("content manager باز نمیشه") },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_search": { rev: 3, items: [cmCard] },
      "rpc:uhm_ai_kb_semantic": { rev: 3, items: [{ ...cmCard, sim: 0.91 }] },
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [],
    },
    http: { "generativelanguage.googleapis.com": geminiHost({}) },
  });
  assertEquals(tgCalls(t, "sendMessage")[0].text, "💡 دات‌نت ۴.۸ رو نصب کن و ری‌استارت کن.");
  assertEquals(rpcBodies(t, "quota_refund").length, 1);
  assertEquals(rpcBodies(t, "wait_add").length, 0, "no wait list: the question was answered");
  assertEquals(rpcBodies(t, "note").map((b) => b.p_what), ["kb_direct"]);
});

Deno.test("knowledge: a game question no card knows → honest 'not yet' (no AI, no quota), saved for the admins", async () => {
  const t = await run({
    request: { headers: hook, body: ask("فرمان g29 رو ویندوز نمیشناسه") },
    db: { "rpc:uhm_ai_kb_search": { rev: 3, items: [] } },
  });
  const sent = tgCalls(t, "sendMessage")[0];
  assert(sent.text.includes("هنوز نمی‌دونم"), sent.text);
  const u = rpcBodies(t, "kb_unanswered_add")[0];
  assertEquals([u.p_question, u.p_chat], ["فرمان g29 رو ویندوز نمیشناسه", GROUP]);
  assert(/^[0-9a-f]{64}$/.test(u.p_hash));
  assertEquals([rpcBodies(t, "quota_take").length, providerCalls(t).length], [0, 0]);
});

Deno.test("knowledge: related cards → a short AI answer from the cards only, with their photos", async () => {
  let prompt: any = null;
  const t = await run({
    request: { headers: hook, body: ask("بعد از آپدیت صفحه سیاه میاد و ماشین لود نمیشه") },
    db: {
      "rpc:uhm_ai_kb_search": { rev: 4, items: [blackCard] },
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [gemini],
    },
    http: {
      "generativelanguage.googleapis.com": (body: any) => {
        prompt = body.messages;
        return answer("اول CSP رو آپدیت کن. [[1]]");
      },
    },
  });
  assert(prompt[0].content.includes("[1] مشکل: صفحه سیاه بعد از اجرا"), "the card is in the prompt");
  assert(!prompt[0].content.includes(BOT_KNOWLEDGE), "the bot knowledge is not sent (fewer tokens)");
  const sent = tgCalls(t, "sendMessage")[0];
  assertEquals(sent.text, "اول CSP رو آپدیت کن.");
  assertEquals(sent.reply_markup.inline_keyboard[0][0].callback_data, "ai:fb:9:1");
  assertEquals(tgCalls(t, "sendPhoto")[0].photo, "photo-9");
  assertEquals(JSON.parse(rpcBodies(t, "cache_put")[0].p_answer), { t: "اول CSP رو آپدیت کن.", ids: [9] });
  assertEquals(rpcBodies(t, "note").map((b) => b.p_what), ["kb_answer"]);
});

Deno.test("knowledge: the model says the cards do not answer → quota back + 'not yet'", async () => {
  const t = await run({
    request: { headers: hook, body: ask("صفحه سیاه تو VR فقط") },
    db: {
      "rpc:uhm_ai_kb_search": { rev: 4, items: [blackCard] },
      "rpc:uhm_ai_quota_take": { ok: true },
      "rpc:uhm_ai_candidates": [gemini],
    },
    http: { "generativelanguage.googleapis.com": answer("NO_ANSWER") },
  });
  assertEquals(rpcBodies(t, "quota_refund").length, 1);
  assertEquals(rpcBodies(t, "kb_unanswered_add").length, 1);
  assert(tgCalls(t, "sendMessage")[0].text.includes("هنوز نمی‌دونم"));
  assertEquals(rpcBodies(t, "cache_put").length, 0);
});

Deno.test("knowledge: questions about the bot's own games do not search the cards", async () => {
  const t = await run({
    request: { headers: hook, body: ask("وردل چطوری بازی می‌شه؟") },
    db: { "rpc:uhm_ai_quota_take": { ok: true }, "rpc:uhm_ai_candidates": [gemini] },
    http: { "generativelanguage.googleapis.com": answer("بنویس وردل.") },
  });
  assertEquals(rpcBodies(t, "kb_search").length, 0);
  assert(providerCalls(t)[0].body.messages[0].content.includes("NO_ANSWER"), "racing questions are marked");
});

Deno.test("knowledge: 👍/👎 from anyone in the group; a flagged card is reported to the admins", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:fb:9:0", { from: user(501) }) },
    db: { "rpc:uhm_ai_kb_vote": { changed: true, flagged: true }, "rpc:uhm_ai_kb_notify_claim": true },
  });
  assertEquals(handled(t), true);
  assertEquals(rpcBodies(t, "kb_vote")[0], { p_card: 9, p_user: 501, p_vote: -1 });
  assert(tgCalls(t, "answerCallbackQuery")[0].text.includes("ممنون"));
  assertEquals(tgCalls(t, "sendMessage").map((m) => m.chat_id), [111, 222]);
});

Deno.test("/learn: a group admin teaches quietly — the command disappears, the card arrives in private", async () => {
  const body = groupMsg("/learn دات‌نت ۴.۸ رو نصب کن", {
    from: user(ADMIN),
    ...replyTo(user(501), { text: "Content Manager باز نمیشه چرا؟" }),
  });
  const t = await run({
    request: { headers: hook, body },
    db: { "rpc:uhm_ai_kb_card_add": { id: 31 }, "rpc:uhm_ai_kb_card_get": { ...cmCard, id: 31, source: "admin" } },
  });
  assertEquals(handled(t), true);
  assertEquals(tgCalls(t, "deleteMessage")[0], { chat_id: GROUP, message_id: body.message.message_id });
  const add = rpcBodies(t, "kb_card_add")[0];
  assertEquals(
    [add.p_problem, add.p_solution, add.p_source, add.p_status, add.p_by],
    ["Content Manager باز نمیشه چرا؟", "دات‌نت ۴.۸ رو نصب کن", "admin", "approved", ADMIN],
  );
  assert(add.p_terms_a.includes("content"), add.p_terms_a);
  const sent = tgCalls(t, "sendMessage");
  assertEquals(sent.map((m) => m.chat_id), [ADMIN], "nothing is posted in the group");
  assert(sent[0].text.includes("یاد گرفتم"));
});

Deno.test("/learn: bare reply to an answer uses the question it replied to; non-admins are ignored", async () => {
  const body = groupMsg("/learn", { from: user(502), ...replyTo(user(503), { text: "G Hub رو نصب کن" }) });
  const t = await run({
    request: { headers: hook, body },
    tg: { getChatMember: { status: "administrator" } },
    db: {
      "rpc:uhm_ai_kb_inbox_get": { message_id: 600, parent: { body: "فرمان لاجیتک کار نمی‌کنه" } },
      "rpc:uhm_ai_kb_card_add": { id: 32 },
    },
  });
  const add = rpcBodies(t, "kb_card_add")[0];
  assertEquals([add.p_problem, add.p_solution], ["فرمان لاجیتک کار نمی‌کنه", "G Hub رو نصب کن"]);

  const stranger = await run({ request: { headers: hook, body: groupMsg("/learn x", { from: user(504) }) } });
  assertEquals(tgCalls(stranger, "deleteMessage").length, 1);
  assertEquals(rpcBodies(stranger, "kb_card_add").length, 0);
  assertEquals(tgCalls(stranger, "sendMessage").length, 0);
});

const inbox = [
  {
    id: 1,
    user: 501,
    reply: null,
    kind: "text",
    body: "سلام کسی میدونه چرا Content Manager باز نمیشه؟",
    at: "2026-12-06T10:00:00Z",
  },
  {
    id: 2,
    user: 20,
    reply: 1,
    kind: "text",
    body: "دات نت ۴.۸ رو نصب کن، این تنظیم رو هم بزن",
    at: "2026-12-06T10:02:00Z",
  },
  { id: 3, user: 20, reply: 1, kind: "photo", body: "", file: "file-3", uid: "u3", at: "2026-12-06T10:02:30Z" },
  { id: 4, user: 501, reply: 2, kind: "text", body: "مرسی درست شد", at: "2026-12-06T10:05:00Z" },
  { id: 5, user: 777, reply: null, kind: "text", body: "خخخخ", at: "2026-12-06T11:00:00Z" },
];

Deno.test("learning job: only Q&A conversations reach the model, anonymous; invented cards dropped, a judge checks the rest", async () => {
  let transcript = "";
  let judged: any[] = [];
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_kb_is_due": true,
      "rpc:uhm_ai_kb_claim": { ok: true, chat_id: GROUP, calls_left: 40, auto_approve: true },
      "rpc:uhm_ai_kb_inbox_take": [
        ...inbox,
        {
          id: 6,
          user: 7999822666,
          reply: null,
          kind: "text",
          body: "مشکل ارور دارم؟ ۱۲۳۴",
          at: "2026-12-06T10:03:00Z",
        },
      ],
      "rpc:uhm_ai_candidates": [gemini, {
        key_id: 2,
        provider: "groq",
        model: "llama-3.3-70b-versatile",
        secret: FAKE.groq,
      }],
      "rpc:uhm_ai_kb_search": { rev: 1, items: [] },
      "rpc:uhm_ai_kb_card_add": (b: any) => ({ id: b.p_status === "approved" ? 41 : 42 }),
      "rpc:uhm_ai_kb_notify_claim": true,
    },
    tg: {
      getChatAdministrators: [{ user: { id: 20, is_bot: false }, status: "administrator" }],
      getFile: { file_path: "photos/u3.jpg", file_size: 1000 },
      "u3.jpg": { __status: 200, __text: "JPEG" },
    },
    http: {
      "api.groq.com": (body: any) => {
        transcript = body.messages[1].content;
        return answer(
          JSON.stringify({
            cards: [
              {
                t: 1,
                q: "Content Manager باز نمی‌شه",
                a: "دات‌نت ۴.۸ رو نصب کن",
                c: "نصب",
                k: "cm dotnet",
                p: ["P1"],
                e: ["دات نت ۴.۸ رو نصب کن"],
                s: 92,
                ok: true,
                adm: true,
              },
              // invented: the link is nowhere in the conversation
              {
                t: 1,
                q: "دانلود Content Manager",
                a: "از https://assettocorsa.club/content-manager بگیر",
                c: "نصب",
                e: ["دات نت ۴.۸ رو نصب کن"],
                s: 95,
                adm: true,
              },
              // no evidence at all
              { t: 1, q: "تنظیم پیشنهادی CM", a: "تیک گزینه‌ی X رو بزن", c: "تنظیمات", s: 90 },
              { t: 1, q: "کدوم تنظیم CM رو بزنم", a: "این تنظیم رو هم بزن", e: ["این تنظیم رو هم بزن"], s: 80 },
              { t: 1, q: "CM بعد از نصب دات نت", a: "این تنظیم رو هم بزن", e: ["این تنظیم رو هم بزن"], s: 75 },
            ],
          }),
          1234,
        );
      },
      "generativelanguage.googleapis.com": geminiHost({
        chat: (body: any) => {
          judged = JSON.parse(body.messages[1].content.split("کارت‌ها:\n")[1]);
          return answer(
            JSON.stringify({
              checks: [
                { i: 0, keep: true, s: 90 },
                { i: 1, keep: false, s: 20, why: "نامشخص" },
                { i: 2, keep: true, s: 80 },
              ],
            }),
            100,
          );
        },
      }),
      "proj.supabase.co": { __status: 200, __body: { Key: "uhm-ai-kb/cards/41/u3.jpg" } },
    },
  });
  assertEquals(JSON.parse(response(t).text), {
    notified: 0,
    messages: 0,
    knowledge: true,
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
  assertEquals(fetches(t).filter((e) => e.url.includes("api.groq.com")).length, 1, "the extraction prefers Groq");
  assertEquals(providerCalls(t).length, 1, "the judge is another provider");
  assertEquals(
    transcript,
    "## T1\nA: سلام کسی میدونه چرا Content Manager باز نمیشه؟\nB★ ↩A: دات نت ۴.۸ رو نصب کن، این تنظیم رو هم بزن\n" +
      "B★ ↩A: [📷P1]\nA ↩B★: ✔ مرسی درست شد",
  );
  assert(!transcript.includes("خخخ"), "chit-chat never reaches the model");
  assert(!transcript.includes("۱۲۳۴"), "the test account never reaches the model");
  assertEquals(judged.map((c) => c.q), ["Content Manager باز نمی‌شه", "کدوم تنظیم CM رو بزنم", "CM بعد از نصب دات نت"]);
  const adds = rpcBodies(t, "kb_card_add");
  assertEquals(adds.map((a) => [a.p_status, a.p_source, a.p_confidence, a.p_problem]), [
    ["approved", "auto", 90, "Content Manager باز نمی‌شه"],
    ["pending", "auto", 75, "CM بعد از نصب دات نت"],
  ]);
  assertEquals(adds[0].p_photos, [{ file_id: "file-3", uid: "u3" }]);
  const upload = fetches(t).find((e) => e.url.includes("/storage/v1/object/uhm-ai-kb/"));
  assertEquals(upload.url, "https://proj.supabase.co/storage/v1/object/uhm-ai-kb/cards/41/u3.jpg");
  assertEquals(rpcBodies(t, "kb_card_update")[0].p_photos[0].path, "cards/41/u3.jpg");
  assertEquals(rpcBodies(t, "kb_inbox_done")[0].p_ids.sort(), [1, 2, 3, 4, 5, 6]);
  assertEquals(rpcBodies(t, "kb_note").map((n) => [n.p_scope, n.p_n]), [["kb_calls", 2], ["kb_tokens", 1334], [
    "kb_cards",
    2,
  ]]);
  const notice = tgCalls(t, "sendMessage");
  assertEquals(notice.map((m) => m.chat_id), [111, 222]);
  assertEquals(notice[0].reply_markup.inline_keyboard[0][0].callback_data, "ai:kbr:0");
});

Deno.test("learning job: without the judge's verdict nothing goes live", async () => {
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_kb_is_due": true,
      "rpc:uhm_ai_kb_claim": { ok: true, chat_id: GROUP, calls_left: 1, auto_approve: true },
      "rpc:uhm_ai_kb_inbox_take": inbox,
      "rpc:uhm_ai_candidates": [{ key_id: 2, provider: "groq", model: "llama-3.3-70b-versatile", secret: FAKE.groq }],
      "rpc:uhm_ai_kb_search": { rev: 1, items: [] },
      "rpc:uhm_ai_kb_card_add": { id: 43 },
      "rpc:uhm_ai_kb_notify_claim": true,
    },
    tg: { getChatAdministrators: [{ user: { id: 20, is_bot: false }, status: "administrator" }] },
    http: {
      "api.groq.com": answer(JSON.stringify({
        cards: [{
          t: 1,
          q: "Content Manager باز نمی‌شه",
          a: "دات‌نت ۴.۸ رو نصب کن",
          c: "نصب",
          e: ["دات نت ۴.۸ رو نصب کن"],
          s: 95,
          ok: true,
          adm: true,
        }],
      })),
    },
  });
  assertEquals(
    fetches(t).filter((e) => e.url.includes("api.groq.com")).length,
    1,
    "daily budget: no call left to judge",
  );
  assertEquals(rpcBodies(t, "kb_card_add").map((a) => [a.p_status, a.p_confidence]), [["pending", 70]]);
});

Deno.test("learning job: nothing worth asking about → no AI call; no free key → messages wait", async () => {
  const quiet = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_kb_is_due": true,
      "rpc:uhm_ai_kb_claim": { ok: true, chat_id: GROUP, calls_left: 40 },
      "rpc:uhm_ai_kb_inbox_take": [inbox[4]],
    },
  });
  assertEquals(providerCalls(quiet).length, 0);
  assertEquals(rpcBodies(quiet, "kb_inbox_done")[0].p_ids, [5]);

  const busy = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_kb_is_due": true,
      "rpc:uhm_ai_kb_claim": { ok: true, chat_id: GROUP, calls_left: 40 },
      "rpc:uhm_ai_kb_inbox_take": inbox,
      "rpc:uhm_ai_candidates": [],
    },
  });
  assertEquals(rpcBodies(busy, "kb_inbox_done")[0].p_ids, [5], "the Q&A waits for the next run");
  assertEquals(rpcBodies(busy, "kb_note").length, 0);
});

const adminChat = { chat: privateChat(ADMIN), from: user(ADMIN) };
const view = {
  settings: { enabled: true, chat: GROUP, interval: 60, idle: 10, auto: true, calls: 40, last_run: null },
  chat_title: "AC Help",
  approved: 12,
  pending: 3,
  unanswered: 2,
  inbox: 84,
  today: { kb_calls: 2, kb_tokens: 5200, kb_direct: 4 },
  top: [{ id: 7, problem: "CM باز نمیشه", hits: 9 }],
};

Deno.test("panel: 📚 home, settings cycle, admins only", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:kb", adminChat) },
    db: { "rpc:uhm_ai_kb_view": view },
  });
  const e = tgCalls(t, "editMessageText")[0];
  assert(e.text.includes("دانشنامه‌ی گروه") && e.text.includes("AC Help") && e.text.includes("۵۲۰۰"), e.text);
  assert(e.text.includes("CM باز نمیشه (۹)"));
  const buttons = e.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  for (const d of ["ai:kbr:0", "ai:un:l:0", "ai:kbadd", "ai:kbq", "ai:kbrun", "ai:kbs", "ai:kbimp", "ai:p"]) {
    assert(buttons.includes(d), d);
  }

  const s = await run({
    request: { headers: hook, body: callback("ai:kbsi:120", adminChat) },
    db: { "rpc:uhm_ai_kb_view": view },
  });
  assertEquals(rpcBodies(s, "kb_settings_update")[0], { p_interval: 120 });

  const stranger = await run({
    request: { headers: hook, body: callback("ai:kb", { chat: privateChat(501), from: user(501) }) },
  });
  assertEquals(rpcBodies(stranger, "kb_view").length, 0);

  const main = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "/ai") },
    db: { "rpc:uhm_ai_admin_view": { settings: { enabled: true }, capacity: {}, keys: [], today: {} } },
  });
  const rows = tgCalls(main, "sendMessage")[0].reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(rows.includes("ai:cat:q"), "the /ai panel links the knowledge base (its category)");
});

Deno.test("panel: review queue approve → card goes live, its photos are archived", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:kbok:9:0", adminChat) },
    db: {
      "rpc:uhm_ai_kb_card_update": (
        b: any,
      ) => (b.p_status ? { ...blackCard, photos: [{ file_id: "photo-9", uid: "u9" }] } : {}),
      "rpc:uhm_ai_kb_pending": { total: 0, card: null },
    },
    tg: { getFile: { file_path: "photos/u9.jpg" }, "u9.jpg": { __status: 200, __text: "JPEG" } },
    http: { "proj.supabase.co": { __status: 200, __body: {} } },
  });
  assertEquals(rpcBodies(t, "kb_card_update")[0], { p_id: 9, p_status: "approved" });
  assertEquals(rpcBodies(t, "kb_card_update")[1].p_photos[0].path, "cards/9/u9.jpg");
  assert(tgCalls(t, "editMessageText")[0].text.includes("کارتی منتظر تأیید نیست"));
});

Deno.test("panel: teach by hand (problem → solution with a photo) and answer an unknown question", async () => {
  const q = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "Content Manager باز نمیشه") },
    db: { "rpc:uhm_ai_session_get": { state: "kb_add_q" } },
  });
  assertEquals(handled(q), true);
  assertEquals(rpcBodies(q, "session_put")[0], {
    p_user: ADMIN,
    p_state: "kb_add_a",
    p_data: { q: "Content Manager باز نمیشه" },
  });

  const photoMsg = privateMsg(ADMIN, "", {
    caption: "دات‌نت ۴.۸ نصب کن",
    photo: [{ file_id: "s", file_unique_id: "s" }, { file_id: "big", file_unique_id: "b1" }],
  });
  delete (photoMsg.message as any).text;
  const a = await run({
    request: { headers: hook, body: photoMsg },
    db: {
      "rpc:uhm_ai_session_get": { state: "kb_add_a", data: { q: "Content Manager باز نمیشه" } },
      "rpc:uhm_ai_kb_view": view,
      "rpc:uhm_ai_kb_card_add": { id: 50 },
      "rpc:uhm_ai_kb_card_get": { ...cmCard, id: 50 },
    },
    tg: { getFile: { file_path: "photos/b1.jpg" }, "b1.jpg": { __status: 200, __text: "JPEG" } },
    http: { "proj.supabase.co": { __status: 200, __body: {} } },
  });
  const add = rpcBodies(a, "kb_card_add")[0];
  assertEquals([add.p_problem, add.p_solution, add.p_status, add.p_source, add.p_chat], [
    "Content Manager باز نمیشه",
    "دات‌نت ۴.۸ نصب کن",
    "approved",
    "admin",
    GROUP,
  ]);
  assertEquals(add.p_photos, [{ file_id: "big", uid: "b1" }]);
  assert(tgCalls(a, "sendMessage")[0].text.includes("یاد گرفتم"));

  const u = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "از تنظیمات VR رو روشن کن") },
    db: {
      "rpc:uhm_ai_session_get": { state: "kb_answer", data: { uid: 3 } },
      "rpc:uhm_ai_kb_unanswered_get": { id: 3, question: "VR چطوری فعال میشه؟" },
      "rpc:uhm_ai_kb_card_add": { id: 51 },
    },
  });
  assertEquals(rpcBodies(u, "kb_card_add")[0].p_problem, "VR چطوری فعال میشه؟");
  assertEquals(rpcBodies(u, "kb_unanswered_drop")[0], { p_id: 3 });
});

Deno.test("panel: importing a Telegram Desktop export fills the analysis queue", async () => {
  const exported = {
    messages: [
      { id: 10, type: "message", date_unixtime: String(DATE - 3600), from_id: "user5", text: "سوال؟" },
      {
        id: 11,
        type: "message",
        date_unixtime: String(DATE - 3500),
        from_id: "user6",
        reply_to_message_id: 10,
        text: "جواب",
      },
    ],
  };
  const doc = privateMsg(ADMIN, "", { document: { file_id: "doc", file_name: "result.json", file_size: 500 } });
  delete (doc.message as any).text;
  const t = await run({
    now: new Date(DATE * 1000).toISOString(),
    request: { headers: hook, body: doc },
    db: {
      "rpc:uhm_ai_session_get": { state: "kb_import" },
      "rpc:uhm_ai_kb_view": view,
      "rpc:uhm_ai_kb_import": 2,
    },
    tg: {
      getFile: { file_path: "documents/result.json" },
      "result.json": { __status: 200, __text: JSON.stringify(exported) },
    },
  });
  const imp = rpcBodies(t, "kb_import")[0];
  assertEquals(imp.p_chat, GROUP);
  assertEquals(imp.p_rows.map((r: any) => [r.message_id, r.reply_to]), [[10, null], [11, 10]]);
  assert(tgCalls(t, "sendMessage").at(-1).text.includes("۲ پیام"));
});

Deno.test("group-fun: /learn and admins' private photos go to the assistant", async () => {
  const learn = await runFun({
    request: { headers: hook, body: groupMsg("/learn این راه‌حله", replyTo(user(501))) },
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  assertEquals(forwardedTo(learn), ["uhm-ai-assistant"]);

  const photo = privateMsg(ADMIN, "", { photo: [{ file_id: "p", file_unique_id: "p" }] });
  delete (photo.message as any).text;
  const pv = await runFun({ request: { headers: hook, body: photo }, fn: { "uhm-ai-assistant": { handled: true } } });
  assertEquals(forwardedTo(pv), ["uhm-ai-assistant"]);

  const reply = await runFun({
    request: { headers: hook, body: groupMsg("سلام", replyTo(bot)) },
    fn: { "uhm-ai-assistant": { handled: false } },
  });
  assert(!forwardedTo(reply).includes("uhm-ai-assistant") || forwardedTo(reply)[0] === "uhm-admin-dashboard");
});

Deno.test("cron: new and edited cards get their vectors in one batch; a failure pauses it", async () => {
  let req: any = null;
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_is_due": false,
      "rpc:uhm_ai_kb_emb_due": true,
      "rpc:uhm_ai_kb_emb_todo": [{ id: 7, problem: "CM باز نمی‌شه", keywords: "content manager" }, {
        id: 9,
        problem: "صفحه سیاه",
        keywords: "",
      }],
      "rpc:uhm_ai_kb_emb_set": 2,
    },
    http: {
      "generativelanguage.googleapis.com": geminiHost({
        embed: (body) => {
          req = body;
          return { __status: 200, __body: { embeddings: [{ values: vec(1) }, { values: vec(0.2) }] } };
        },
      }),
    },
  });
  assertEquals(JSON.parse(response(t).text), {
    notified: 0,
    messages: 0,
    knowledge: false,
    embeddings: true,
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
  assertEquals(req.requests.map((r: any) => r.content.parts[0].text), ["CM باز نمی‌شه — content manager", "صفحه سیاه"]);
  const set = rpcBodies(t, "kb_emb_set")[0];
  assertEquals([set.p_model, set.p_items.map((i: any) => i.id), set.p_items[1].v[0]], [
    "gemini-embedding-2@768",
    [7, 9],
    0.2,
  ]);

  const down = await run({
    request: { headers: job, body: {} },
    db: {
      ...embKey,
      "rpc:uhm_ai_kb_emb_due": true,
      "rpc:uhm_ai_kb_emb_todo": [{ id: 7, problem: "x y z" }],
    },
    http: { "generativelanguage.googleapis.com": geminiHost({ embed: () => ({ __status: 429, __body: {} }) }) },
  });
  assertEquals(rpcBodies(down, "kb_emb_set").length, 0);
  assertEquals(rpcBodies(down, "kb_emb_fail")[0], { p_minutes: 30 });
});

Deno.test("panel: past messages of the group are analysed once (📜 → confirm → queue + first run)", async () => {
  const hv = { ...view, history: { available: 3303, done_at: null }, semantic: { key: true, ready: 10 } };
  const home = await run({
    request: { headers: hook, body: callback("ai:kb", adminChat) },
    db: { "rpc:uhm_ai_kb_view": hv },
  });
  const e = tgCalls(home, "editMessageText")[0];
  assert(e.text.includes("۳۳۰۳ پیام هنوز تحلیل نشده"), e.text);
  assert(e.text.includes("جستجوی معنایی: ✅ روشن (۱۰ از ۱۲ کارت آماده)"), e.text);
  assert(e.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === "ai:kbh"));

  const confirm = await run({
    request: { headers: hook, body: callback("ai:kbh", adminChat) },
    db: { "rpc:uhm_ai_kb_view": hv },
  });
  const c = tgCalls(confirm, "editMessageText")[0];
  assert(c.text.includes("۳۳۰۳ پیام"));
  assertEquals(c.reply_markup.inline_keyboard[0][0].callback_data, "ai:kbhy");

  const go = await run({
    request: { headers: hook, body: callback("ai:kbhy", adminChat) },
    db: { "rpc:uhm_ai_kb_history_import": { ok: true, added: 3303 }, "rpc:uhm_ai_kb_claim": { ok: false } },
  });
  assertEquals(rpcBodies(go, "kb_history_import").length, 1);
  assert(tgCalls(go, "editMessageText")[0].text.includes("۳۳۰۳ پیام قبلی وارد صف تحلیل شد"));
  assertEquals(rpcBodies(go, "kb_claim")[0], { p_force: true }, "the first part is analysed right away");

  const nokey = await run({
    request: { headers: hook, body: callback("ai:kb", adminChat) },
    db: { "rpc:uhm_ai_kb_view": { ...view, history: { done_at: "2026-12-05T16:00:00Z" }, semantic: { key: false } } },
  });
  const n = tgCalls(nokey, "editMessageText")[0];
  assert(
    n.text.includes("کلید Gemini") &&
      !n.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === "ai:kbh"),
  );
});

Deno.test("/learn and manual teaching refuse replies that are not solutions", async () => {
  const body = groupMsg("/learn", {
    from: user(ADMIN),
    ...replyTo(user(503), { text: "آره چرا که نه مشکلت رو دقیق شرح بده" }),
  });
  const t = await run({
    request: { headers: hook, body },
    db: { "rpc:uhm_ai_kb_inbox_get": { message_id: 600, parent: { body: "می‌تونی کمکم کنی؟" } } },
  });
  assertEquals(rpcBodies(t, "kb_card_add").length, 0);
  assert(tgCalls(t, "sendMessage")[0].text.includes("«راه‌حل» نیست"));

  const manual = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "اطلاعات بیشتر بده راجع بهش") },
    db: { "rpc:uhm_ai_session_get": { state: "kb_add_a", data: { q: "بازیم خراب شده" } } },
  });
  assertEquals(rpcBodies(manual, "kb_card_add").length, 0);
  assert(tgCalls(manual, "sendMessage")[0].text.includes("خود راه‌حل رو بنویس"));
  assertEquals(rpcBodies(manual, "session_clear").length, 0, "the admin can still type the real solution");
});
