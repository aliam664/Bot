// /quiz topic + level picker (uhm-group-fun source only — this is new behaviour, so the
// live copy is not the reference here; see tests/parity-pending.json).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { callback, GROUP, groupMsg, hook } from "../support/updates.ts";

const handler = await loadHandler(sourceEntry("uhm-group-fun"));
// Imported after loadHandler (which installs the fake env): render.ts pulls in
// _shared/env.ts, which reads the environment once at module load.
const fn = "../../supabase/functions/uhm-group-fun/fun/";
const { parseQuizArgs, QUIZ_LEVELS, QUIZ_TOPICS, quizLevelMenu, quizTag, quizTopicMenu } = await import(
  `${fn}quiz_topics.ts`
) as typeof import("../../supabase/functions/uhm-group-fun/fun/quiz_topics.ts");
const { funView } = await import(
  `${fn}render.ts`
) as typeof import("../../supabase/functions/uhm-group-fun/fun/render.ts");

const run = (s: Omit<Scenario, "name">) => runScenario(handler, "uhm-group-fun", { name: "t", ...s });
const tgCalls = (trace: TraceEntry[], method: string) =>
  trace.filter((e) =>
    e.kind === "fetch" && String(e.url).includes("api.telegram.org") && String(e.url).endsWith(`/${method}`)
  )
    .map((e) => e.body as any);
const rpcBodies = (trace: TraceEntry[], name: string) =>
  trace.filter((e) => e.kind === "fetch" && String(e.url).includes(`/rest/v1/rpc/${name}`)).map((e) => e.body as any);
const allButtons = (markup: any): string[] => markup.inline_keyboard.flat().map((b: any) => b.callback_data);
const okResponse = (trace: TraceEntry[]) => {
  const r = trace.find((e) => e.kind === "response") as any;
  assertEquals(r.status, 200);
};

const quizRound = (over: Record<string, any> = {}) => ({
  id: 88,
  chat_id: GROUP,
  message_id: 4242,
  kind: "quiz",
  state: "open",
  prompt: "پایتخت ژاپن؟",
  options: ["کیوتو", "توکیو", "اوساکا", "ناگویا"],
  voters: [],
  ...over,
});
const startDb = (round: any, extra: Record<string, any> = {}) => ({
  "rpc:uhm_fun_start": { round },
  "rpc:uhm_fun_attach": true,
  "rpc:uhm_guide_claim": { should_send: false },
  ...extra,
});

Deno.test("topics match content/quiz/*.json (slug, title, emoji)", async () => {
  const dir = new URL("../../content/quiz/", import.meta.url);
  const files: string[] = [];
  for await (const f of Deno.readDir(dir)) if (f.name.endsWith(".json")) files.push(f.name.replace(/\.json$/, ""));
  assertEquals(QUIZ_TOPICS.map((t) => t.slug).sort(), files.sort());
  for (const t of QUIZ_TOPICS) {
    const j = JSON.parse(await Deno.readTextFile(new URL(`${t.slug}.json`, dir)));
    assertEquals(j.emoji, t.emoji, t.slug);
  }
});

Deno.test("every callback_data fits Telegram's 64-byte limit", () => {
  const data = [
    ...allButtons(quizTopicMenu().reply_markup),
    ...["all", ...QUIZ_TOPICS.map((t) => t.slug)].flatMap((t) => allButtons(quizLevelMenu(t).reply_markup)),
    ...QUIZ_TOPICS.flatMap((t) => [...QUIZ_LEVELS.map((l) => l.slug), "any"].map((l) => `fun:qa:${t.slug}:${l}`)),
  ];
  for (const d of data) assert(new TextEncoder().encode(d).length <= 64, d);
});

Deno.test("parseQuizArgs understands Persian names, aliases and Arabic letters", () => {
  assertEquals(parseQuizArgs(""), {});
  assertEquals(parseQuizArgs(" تاریخ سخت"), { category: "history", level: "hard" });
  assertEquals(parseQuizArgs("آسان"), { category: undefined, level: "easy" });
  assertEquals(parseQuizArgs("فوتبال"), { category: "sports", level: undefined });
  assertEquals(parseQuizArgs("فناوری و کامپیوتر متوسط"), { category: "tech", level: "medium" });
  assertEquals(parseQuizArgs("علمي"), { category: "science", level: undefined }); // Arabic yeh
  assertEquals(parseQuizArgs("history HARD"), { category: "history", level: "hard" });
  assertEquals(parseQuizArgs("چرت و پرت"), { category: undefined, level: undefined });
});

Deno.test("quizTag", () => {
  assertEquals(quizTag("history", "hard"), "📜 تاریخ · 🔴 سخت");
  assertEquals(quizTag("animals", null), "🐾 حیوانات");
  assertEquals(quizTag(null, null), "");
  assertEquals(quizTag("nope", "nope"), "");
});

Deno.test("/quiz alone opens the topic menu and does not start a round", async () => {
  const trace = await run({ request: { headers: hook, body: groupMsg("/quiz") } });
  okResponse(trace);
  assertEquals(rpcBodies(trace, "uhm_fun_start").length, 0);
  const sent = tgCalls(trace, "sendMessage");
  assertEquals(sent.length, 1);
  assert(sent[0].text.includes("موضوع سوال‌ها"));
  const data = allButtons(sent[0].reply_markup);
  assertEquals(data.length, QUIZ_TOPICS.length + 1);
  assert(data.includes("fun:qt:history") && data.includes("fun:qt:all"));
});

Deno.test("/quiz <topic> opens that topic's level menu", async () => {
  const trace = await run({ request: { headers: hook, body: groupMsg("/quiz@UHM009_BOT جغرافیا") } });
  assertEquals(rpcBodies(trace, "uhm_fun_start").length, 0);
  const sent = tgCalls(trace, "sendMessage");
  assertEquals(sent.length, 1);
  assert(sent[0].text.includes("🌍 جغرافیا"));
  assertEquals(allButtons(sent[0].reply_markup), [
    "fun:ql:geography:easy",
    "fun:ql:geography:medium",
    "fun:ql:geography:hard",
    "fun:ql:geography:any",
    "fun:qb",
  ]);
});

Deno.test("/quiz <topic> <level> starts right away with both filters", async () => {
  const trace = await run({
    request: { headers: hook, body: groupMsg("/quiz تاریخ سخت") },
    db: startDb(quizRound({ category: "history", level: "hard" })),
  });
  const [body] = rpcBodies(trace, "uhm_fun_start");
  assertEquals(body.p_kind, "quiz");
  assertEquals(body.p_category, "history");
  assertEquals(body.p_level, "hard");
  const card = tgCalls(trace, "sendMessage")[0];
  assert(card.text.startsWith("UHM | کوییز · 📜 تاریخ · 🔴 سخت"), card.text);
});

Deno.test("level menu edits the menu message in place", async () => {
  const menu = quizTopicMenu().text;
  const trace = await run({ request: { headers: hook, body: callback("fun:qt:sports", { text: menu }) } });
  const edits = tgCalls(trace, "editMessageText");
  assertEquals(edits.length, 1);
  assertEquals(edits[0].message_id, 4242);
  assert(allButtons(edits[0].reply_markup).includes("fun:ql:sports:hard"));
  assertEquals(tgCalls(trace, "sendMessage").length, 0);
  assertEquals(tgCalls(trace, "answerCallbackQuery").length, 1);

  const back = await run({ request: { headers: hook, body: callback("fun:qb", { text: edits[0].text }) } });
  assert(tgCalls(back, "editMessageText")[0].text.includes("موضوع سوال‌ها"));
});

Deno.test("unknown topic in a callback is ignored (answered, nothing sent)", async () => {
  const trace = await run({
    request: { headers: hook, body: callback("fun:qt:x'); drop", { text: quizTopicMenu().text }) },
  });
  assertEquals(tgCalls(trace, "editMessageText").length + tgCalls(trace, "sendMessage").length, 0);
  assertEquals(tgCalls(trace, "answerCallbackQuery").length, 1);
});

Deno.test("picking a level starts the quiz and removes the menu", async () => {
  const menu = quizLevelMenu("animals").text;
  const trace = await run({
    request: { headers: hook, body: callback("fun:ql:animals:easy", { text: menu }) },
    db: startDb(quizRound({ category: "animals", level: "easy" })),
  });
  const [body] = rpcBodies(trace, "uhm_fun_start");
  assertEquals([body.p_category, body.p_level], ["animals", "easy"]);
  assertEquals(tgCalls(trace, "deleteMessage")[0]?.message_id, 4242);
  assert(tgCalls(trace, "sendMessage")[0].text.includes("🐾 حیوانات · 🟢 آسون"));
});

Deno.test("'all' / 'any' mean no filter (plain 4-argument call)", async () => {
  const trace = await run({
    request: { headers: hook, body: callback("fun:ql:all:any", { text: quizLevelMenu("all").text }) },
    db: startDb(quizRound()),
  });
  const [body] = rpcBodies(trace, "uhm_fun_start");
  assert(!("p_category" in body) && !("p_level" in body), JSON.stringify(body));
  // Rounds without a category keep the old header.
  assert(tgCalls(trace, "sendMessage")[0].text.startsWith("UHM | اطلاعات عمومی"));
});

Deno.test("level only: '🎲 همهٔ موضوع‌ها' + 'سخت'", async () => {
  const trace = await run({
    request: { headers: hook, body: callback("fun:ql:all:hard", { text: quizLevelMenu("all").text }) },
    db: startDb(quizRound({ category: "science", level: "hard" })),
  });
  const [body] = rpcBodies(trace, "uhm_fun_start");
  assertEquals([body.p_category, body.p_level], [null, "hard"]);
});

Deno.test("exhausted topic/level → alert, menu stays", async () => {
  const trace = await run({
    request: { headers: hook, body: callback("fun:ql:history:hard", { text: quizLevelMenu("history").text }) },
    db: { "rpc:uhm_fun_start": { error: "exhausted" } },
  });
  const [ans] = tgCalls(trace, "answerCallbackQuery");
  assertEquals(ans.show_alert, true);
  assert(ans.text.includes("موضوع دیگه"));
  assertEquals(tgCalls(trace, "deleteMessage").length, 0);
});

Deno.test("database without the migration → falls back to a random quiz", async () => {
  let calls = 0;
  const trace = await run({
    request: { headers: hook, body: groupMsg("/quiz ورزش آسون") },
    db: {
      ...startDb(quizRound()),
      "rpc:uhm_fun_start": (body: any) => {
        calls++;
        return "p_category" in body ? { __status: 404, __body: { code: "PGRST202" } } : { round: quizRound() };
      },
    },
  });
  assertEquals(calls, 2);
  const bodies = rpcBodies(trace, "uhm_fun_start");
  assert(!("p_category" in bodies[1]));
  assertEquals(tgCalls(trace, "sendMessage").length, 1);
  okResponse(trace);
});

Deno.test("finished topic quiz: 'play again' keeps topic + level, plus a 'other topic' button", async () => {
  const closed = quizRound({
    state: "closed",
    answer: "توکیو",
    category: "geography",
    level: "medium",
    quiz_winners: [],
  });
  const view: any = funView(closed);
  assert(view.text.startsWith("UHM | کوییز · 🌍 جغرافیا · 🟡 متوسط"), view.text);
  const data = allButtons(view.reply_markup);
  assert(data.includes("fun:qa:geography:medium"), JSON.stringify(data));
  assert(data.includes("fun:qm") && !data.includes("fun:again:quiz"));
  // Old rounds (no category) keep the old buttons.
  const old: any = funView(quizRound({ state: "closed", answer: "توکیو", quiz_winners: [] }));
  assert(allButtons(old.reply_markup).includes("fun:again:quiz"));

  const again = await run({
    request: { headers: hook, body: callback("fun:qa:geography:medium", { text: "UHM | کوییز · 🌍 جغرافیا" }) },
    db: startDb(quizRound({ category: "geography", level: "medium" })),
  });
  const [body] = rpcBodies(again, "uhm_fun_start");
  assertEquals([body.p_category, body.p_level], ["geography", "medium"]);
  assertEquals(tgCalls(again, "deleteMessage").length, 0); // the finished card stays

  const other = await run({
    request: { headers: hook, body: callback("fun:qm", { text: "UHM | کوییز · 🌍 جغرافیا" }) },
  });
  assertEquals(tgCalls(other, "editMessageText").length, 0);
  assert(tgCalls(other, "sendMessage")[0].text.includes("موضوع سوال‌ها"));
});
