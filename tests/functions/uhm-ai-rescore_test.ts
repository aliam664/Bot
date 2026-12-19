// The one-time photo re-score and the paged photo ranking of uhm-ai-assistant end to end (fake
// Telegram, database and AI providers): /photos offers the ranks after 10, «ai:ph:*» pages edit
// the message (anyone may page); the cron re-scores a photo with two judges and edits the bot's
// card and analysis in place, waits for a second opinion, stops while the judges rest, and at the
// end sends the admins the «before → after» report and the group its short note — once.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { callback, GROUP, groupMsg, hook, job, user } from "../support/updates.ts";
import { FAKE } from "../support/ai_fakes.ts";

const handler = await loadHandler(sourceEntry("uhm-ai-assistant"));
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");
const photos = await import("../../supabase/functions/uhm-ai-assistant/photo_score.ts");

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
const response = (t: TraceEntry[]) => JSON.parse((t.find((e) => e.kind === "response") as any).text);
const buttons = (markup: any) => (markup?.inline_keyboard || []).map((r: any[]) => r.map((b) => b.callback_data));
const cleanupCalls = (t: TraceEntry[]) => fetches(t).filter((e) => e.url.includes("/rpc/uhm_cleanup_")).length;

const gemini1 = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const gemini2 = { key_id: 2, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });
const KEYS = ["art", "quality", "realism", "focus", "light", "composition", "color", "angle", "detail", "mood"];
const judge = (base: number[]) =>
  answer(JSON.stringify({
    kind: "showcase",
    scores: Object.fromEntries(KEYS.map((k, i) => [k, [base[i], `دلیل ${k}`]])),
    strengths: ["نور غروب قشنگه"],
    flaws: ["نشانگر موس دیده می‌شه"],
  }));
const A = [7.2, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3];
const B = [7.0, 6.3, 6.5, 6.9, 7.1, 6.6, 6.8, 6.0, 6.4, 7.6];
const photoFile = {
  getFile: { file_id: "BIG", file_path: "photos/file_9.jpg", file_size: 4 },
  "file_9.jpg": { __status: 200, __text: "JPEG" },
};
const ITEM = {
  id: 12,
  chat_id: GROUP,
  user_id: 501,
  name: "Reza",
  message_id: 640,
  file_id: "BIG",
  path: "1234567890/12.jpg",
  card_id: 641,
  detail_id: 643,
  total: 80.1,
  tries: 1,
  excluded: false,
};
/** photo_rescore_take: the queued items one by one, then null. */
const queue = (...items: any[]) => {
  const list = [...items];
  return () => list.shift() ?? null;
};

// ─── /photos: the ranks after 10 ─────────────────────────────────────────────────────
const TOP = {
  week: [{ rank: 1, name: "Reza", message_id: 640, card_id: 641, total: 81.3 }],
  week_photos: 12,
  week_people: 5,
  all: [{ rank: 1, name: "Sara", message_id: 100, total: 88.8 }],
  all_photos: 31,
  limit: 3,
};

Deno.test("photos: /photos is the all-time table only and offers the ranks after 10 when there are more", async () => {
  let t = await run({ request: { headers: hook, body: groupMsg("/photos") }, db: { "rpc:uhm_ai_photo_top": TOP } });
  const sent = tgCalls(t, "sendMessage")[0];
  assertEquals(buttons(sent.reply_markup), [["ai:ph:a:2"]]);
  assert(sent.reply_markup.inline_keyboard[0][0].text.includes("رتبه‌های بعدی"));
  assert(sent.text.includes("Sara") && !sent.text.includes("Reza") && !sent.text.includes("این هفته"), sent.text);
  t = await run({
    request: { headers: hook, body: groupMsg("/photos") },
    db: { "rpc:uhm_ai_photo_top": { ...TOP, week_photos: 70, all_photos: 10 } },
  });
  assertEquals(tgCalls(t, "sendMessage")[0].reply_markup, undefined);
});

Deno.test("photos: an old «ai:ph:w:2» button → page 2 of the all-time table in place, with ◀️ / ▶️ and the summary", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    rank: 11 + i,
    name: `P${i}`,
    message_id: 700 + i,
    card_id: i % 2 ? 800 + i : null,
    total: 70 - i,
  }));
  const t = await run({
    request: { headers: hook, body: callback("ai:ph:w:2", { from: user(777) }) },
    db: {
      "rpc:uhm_ai_photo_page": { scope: "all", page: 2, pages: 3, size: 10, total: 24, people: 9, rows },
    },
  });
  assertEquals(response(t).handled, true);
  assertEquals(rpcBodies(t, "photo_page")[0], { p_chat: GROUP, p_scope: "all", p_page: 2, p_size: 10 });
  const e = tgCalls(t, "editMessageText")[0];
  assertEquals([e.chat_id, e.message_id, e.parse_mode], [GROUP, 4242, "HTML"]);
  assert(e.text.includes("جدول کامل عکس‌ها — همه‌ی دوران") && e.text.includes("صفحه‌ی ۲ از ۳"), e.text);
  assert(e.text.includes("۲۴ عکس از ۹ نفر"), e.text);
  assert(
    e.text.includes("۱۱. P0 — <b>۷۰٫۰</b>") || e.text.includes('۱۱. <a href="https://t.me/c/1234567890/700">P0</a>'),
  );
  assert(e.text.includes('<a href="https://t.me/c/1234567890/801">P1</a>'), "the card when there is one");
  assertEquals(buttons(e.reply_markup), [["ai:ph:a:1", "ai:ph:n", "ai:ph:a:3"], ["ai:ph:s"]]);
  assertEquals(e.reply_markup.inline_keyboard[0].map((b: any) => b.text), ["◀️ قبلی", "صفحه‌ی ۲ از ۳", "بعدی ▶️"]);
  assertEquals(tgCalls(t, "answerCallbackQuery").length, 1);
  assertEquals(cleanupCalls(t), 0);
});

Deno.test("photos: the last page has no ▶️, the first no ◀️; the label does nothing; 🏠 back to the summary", async () => {
  const last = photos.pageMarkup({ scope: "all", page: 4, pages: 4 });
  assertEquals(buttons(last), [["ai:ph:a:3", "ai:ph:n"], ["ai:ph:s"]]);
  assertEquals(buttons(photos.pageMarkup({ scope: "week", page: 1, pages: 1 })), [["ai:ph:n"], ["ai:ph:s"]]);
  const noop = await run({ request: { headers: hook, body: callback("ai:ph:n") } });
  assertEquals([rpcBodies(noop, "photo_page").length, tgCalls(noop, "editMessageText").length], [0, 0]);
  assertEquals(tgCalls(noop, "answerCallbackQuery").length, 1);
  const back = await run({
    request: { headers: hook, body: callback("ai:ph:s", { from: user(502) }) },
    db: { "rpc:uhm_ai_photo_top": TOP },
  });
  assertEquals(rpcBodies(back, "photo_top")[0], { p_chat: GROUP, p_user: 502 });
  const e = tgCalls(back, "editMessageText")[0];
  assert(e.text.includes("برترین عکس‌های گروه — همه‌ی دوران"), e.text);
  assertEquals(buttons(e.reply_markup), [["ai:ph:a:2"]]);
});

// ─── the one-time re-score ───────────────────────────────────────────────────────────
Deno.test("re-score: two judges, the new score saved, the card and the analysis edited in place", async () => {
  const judges: number[] = [];
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_take": queue(ITEM),
      "rpc:uhm_ai_candidates": [gemini1, gemini2],
      "rpc:uhm_ai_photo_rescore_save": { prev: 80.1, total: 68.6 },
    },
    tg: photoFile,
    http: {
      "generativelanguage.googleapis.com": () => (judges.push(1), judge(judges.length === 1 ? A : B)),
    },
  });
  assertEquals(response(t).rescore, true);
  assertEquals(judges.length, 2, "Gemini + a second Gemini on another key");
  const save = rpcBodies(t, "photo_rescore_save")[0];
  const expected = KEYS.map((_, i) => Math.round(((A[i] + B[i]) / 2) * 10) / 10);
  assertEquals(KEYS.map((k) => save.p_scores[k]), expected);
  assertEquals([save.p_id, save.p_judges, save.p_detail.rescored], [12, 2, true]);
  const cap = tgCalls(t, "editMessageCaption")[0];
  assertEquals([cap.chat_id, cap.message_id], [GROUP, 641]);
  assert(cap.caption.includes("♻️ نمره‌ی بازبینی‌شده (قبلاً ۸۰٫۱)") && cap.caption.includes("نمره‌ی عکس Reza"));
  assert(!cap.caption.includes("🏆 رتبه"), "ranks move during the re-score: /photos has them");
  const d = tgCalls(t, "editMessageText")[0];
  assertEquals([d.chat_id, d.message_id], [GROUP, 643]);
  assert(d.text.includes("تحلیل داورها") && d.text.includes("نمره‌ی قبلی ۸۰٫۱ بود"), d.text);
  assertEquals(rpcBodies(t, "photo_rescore_take").length, 2, "then the queue was empty");
  assertEquals(rpcBodies(t, "photo_rescore_finish").length, 1);
  assertEquals(tgCalls(t, "sendMessage").length, 0, "no report before the end");
});

/** The first judge answers, every later call finds the model overloaded. */
const onlyFirst = () => {
  let n = 0;
  return () => (++n === 1 ? judge(A) : { __status: 503, __body: { error: { message: "high demand" } } });
};

Deno.test("re-score: one judge only → later (a second opinion is the point); no judge at all → stop", async () => {
  const one = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_take": queue(ITEM),
      "rpc:uhm_ai_candidates": [gemini1],
    },
    tg: photoFile,
    http: { "generativelanguage.googleapis.com": onlyFirst() },
  });
  assertEquals(rpcBodies(one, "photo_rescore_save").length, 0);
  assertEquals(rpcBodies(one, "photo_rescore_skip")[0], { p_id: 12, p_final: false, p_free: false });
  // the third try takes what it gets
  const third = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_take": queue({ ...ITEM, tries: 3, card_id: null, detail_id: null }),
      "rpc:uhm_ai_candidates": [gemini1],
      "rpc:uhm_ai_photo_rescore_save": { prev: 80.1, total: 69 },
    },
    tg: photoFile,
    http: { "generativelanguage.googleapis.com": onlyFirst() },
  });
  assertEquals(rpcBodies(third, "photo_rescore_save")[0].p_judges, 1);
  assertEquals(tgCalls(third, "editMessageCaption").length, 0, "no card (the first photos had none)");
  // every judge is resting: that try does not count and the run stops
  const busy = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_take": queue(ITEM, { ...ITEM, id: 13 }),
      "rpc:uhm_ai_candidates": [],
    },
    tg: photoFile,
  });
  assertEquals(rpcBodies(busy, "photo_rescore_skip"), [{ p_id: 12, p_final: false, p_free: true }]);
  assertEquals(rpcBodies(busy, "photo_rescore_take").length, 1);
  assertEquals(rpcBodies(busy, "photo_rescore_finish").length, 0);
});

Deno.test("re-score: Telegram lost the file → the bot's stored copy is judged", async () => {
  const paths: string[] = [];
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_take": queue(ITEM),
      "rpc:uhm_ai_candidates": [gemini1, gemini2],
      "rpc:uhm_ai_photo_rescore_save": { prev: 80.1, total: 70 },
    },
    tg: { getFile: { __status: 400, __body: { ok: false, description: "Bad Request: wrong file identifier" } } },
    http: {
      "proj.supabase.co": (_b: unknown, url: URL) => (paths.push(url.pathname), { __status: 200, __text: "JPEG" }),
      "generativelanguage.googleapis.com": () => judge(A),
    },
  });
  assert(paths.includes("/storage/v1/object/uhm-ai-photos/1234567890/12.jpg"), JSON.stringify(paths));
  assertEquals(rpcBodies(t, "photo_rescore_save").length, 1);
});

Deno.test("re-score: at the end the admins get «before → after» and the group its short note, once", async () => {
  const report = {
    counts: { done: 3, failed: 1, kept: 1 },
    rows: [
      { id: 1, chat_id: GROUP, user_id: 501, name: "Reza", card_id: 641, state: "done", prev: 80.1, total: 74.2 },
      { id: 2, chat_id: GROUP, user_id: 502, name: "Ali", message_id: 650, state: "done", prev: 66, total: 70.4 },
      { id: 3, chat_id: GROUP, user_id: 503, name: "Sara", card_id: 661, state: "failed", prev: 69, total: 69 },
      { id: 4, chat_id: GROUP, user_id: 7999822666, name: "Test", state: "done", prev: 75, total: 60, excluded: true },
      { id: 5, chat_id: GROUP, user_id: 504, name: "Omid", card_id: 671, state: "kept", prev: 58, total: 58 },
    ],
  };
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_photo_rescore_due": true,
      "rpc:uhm_ai_photo_rescore_finish": report,
    },
  });
  const admins = tgCalls(t, "sendMessage").filter((b) => b.chat_id === 111 || b.chat_id === 222);
  assertEquals(admins.length, 2);
  const text = admins[0].text;
  assert(text.includes("بازبینی نمره‌ی عکس‌ها تموم شد") && text.includes("قبل ← بعد"), text);
  assert(text.includes('۱. <a href="https://t.me/c/1234567890/641">Reza</a>: ۸۰٫۱ ← <b>۷۴٫۲</b> 🔻'), text);
  assert(text.includes('<a href="https://t.me/c/1234567890/650">Ali</a>: ۶۶٫۰ ← <b>۷۰٫۴</b> 🔺'), text);
  assert(text.includes("Sara") && text.includes("(بدون تغییر)"), text);
  assert(text.includes("۱ ناموفق") && text.includes("اکانت تست: ۱ عکس") && !text.includes("Test"), text);
  assert(text.includes("📈 ۱ بالاتر · 📉 ۱ پایین‌تر"), text);
  const group = tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
  assertEquals(group.length, 1);
  assertEquals(group[0].text, photos.RESCORE_GROUP_TEXT);
  assertEquals(group[0].text.split("\n").length, 5, "short: five lines");
  assertEquals(cleanupCalls(t), 0, "the note stays");
});

Deno.test("re-score: a long report is split into Telegram-sized messages", () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({
    id: i,
    chat_id: GROUP,
    name: `Member number ${i}`,
    card_id: 1000 + i,
    state: "done",
    prev: 70,
    total: 60 + (i % 20),
  }));
  const parts = photos.rescoreReport({ counts: { done: 80 }, rows });
  assert(parts.length >= 2);
  for (const p of parts) assert(p.length <= 3900, String(p.length));
  assertEquals(parts.join("\n").split("\n").filter((l) => /^\S+\. <a/.test(l)).length, 80);
});

// The real names of page 4 (fancy fonts / emoji are two UTF-16 units each): cutting one in
// half made Telegram reject the whole page, so the button silently did nothing.
const FANCY = JSON.parse(
  '["Edward Newgate","\\u26a1\\ufe0f\\ud835\\udc7a\\ud835\\udc90\\ud835\\udc96\\ud835\\udc93\\ud835\\udc86\\ud835\\udc8f\\u26a1\\ufe0f \\ud835\\udc75\\ud835\\udc74 \\ud835\\udc7b\\ud835\\udc86\\ud835\\udc82\\ud835\\udc8e \\ud83c\\udfab","\\ud83d\\udca4","\\ud835\\udcdc\\ud835\\udcd6.\\ud835\\udcd2\\ud835\\udce1\\ud835\\udcd0\\ud835\\udcd5\\ud835\\udce3","\\ud80c\\udda9\\u2661\\ud80c\\uddaa \\ud835\\udc6b\\ud835\\udc82\\ud835\\udc93\\ud835\\udc8c.\\ud835\\udc6a\\ud835\\udc8d\\ud835\\udc90\\ud835\\udc98\\ud835\\udc8f \\ud80c\\udda9\\u2661\\ud80c\\uddaa \\ud835\\udfed\\ud835\\udff3:\\ud835\\udfee\\ud835\\udff5"]',
) as string[];
const wellFormedText = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

Deno.test("photos: fancy-font names are never cut in half — the pages and the summary stay valid", () => {
  const rows = FANCY.map((name, i) => ({ rank: 31 + i, name, total: 58 - i, card_id: 900 + i }));
  const page = photos.pageText(GROUP, { scope: "all", page: 4, pages: 4, total: 35, people: 9, rows });
  assert(wellFormedText(page), "page 4 has half a character");
  assert(page.includes("𓆩♡𓆪 𝑫𝒂𝒓𝒌.𝑪𝒍𝒐𝒘𝒏"), "the long name is cut on whole characters");
  const board = photos.boardText(GROUP, { week: rows, all: rows, limit: 3 });
  assert(wellFormedText(board), "the summary has half a character");
});

Deno.test("photos: clip() cuts on whole characters; tg() repairs any half character before sending", async () => {
  const { clip } = await import("../../supabase/functions/uhm-ai-assistant/text.ts");
  for (const name of FANCY) {
    for (let n = 1; n <= name.length; n++) {
      const c = clip(name, n);
      assert(c.length <= n && wellFormedText(c) && name.startsWith(c), `${n}: ${c}`);
    }
  }
  assertEquals(clip("سلام", 30), "سلام");
  assertEquals(clip("👍🏽👍🏽", 5), "👍🏽", "an emoji and its skin tone stay together");
  const rows = [{ rank: 31, name: FANCY[4], total: 51.1, card_id: 901 }];
  const t = await run({
    request: { headers: hook, body: callback("ai:ph:a:4", { from: user(777) }) },
    db: { "rpc:uhm_ai_photo_page": { scope: "all", page: 4, pages: 4, total: 31, people: 9, rows } },
  });
  const e = tgCalls(t, "editMessageText")[0];
  assert(e && wellFormedText(e.text), "the page is sent and valid");
});

Deno.test("photos: when Telegram refuses a page the member gets a note, not a dead button", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:ph:a:2", { from: user(777) }) },
    db: { "rpc:uhm_ai_photo_page": { scope: "all", page: 2, pages: 4, total: 37, people: 9, rows: [] } },
    tg: {
      editMessageText: {
        __status: 400,
        __body: { ok: false, description: "Bad Request: text must be encoded in UTF-8" },
      },
    },
  });
  const a = tgCalls(t, "answerCallbackQuery");
  assertEquals(a.length, 1);
  assert(String(a[0].text).includes("دوباره امتحان کن"), a[0].text);
});
