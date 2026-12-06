// Pure logic of the automatic answers: question / request rules on real group messages,
// ready-answer matching, mentions, phrases, links, the prompt, the trial's classification
// and the panel texts.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";
import { ASKS, CHATTER, NOT_PACK, PACK_ASKS } from "./ai_auto_samples.ts";

installEnv();
const sig = await import("../../supabase/functions/uhm-ai-assistant/auto_signal.ts");
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const trial = await import("../../supabase/functions/uhm-ai-assistant/auto_trial.ts");
const panel = await import("../../supabase/functions/uhm-ai-assistant/auto_admin.ts");

/** The seed of the migration (tests/db/ai_auto_db_test.ts runs the same samples on the real seed). */
export const TOPICS = [
  { id: 1, slug: "traffic", title: "مود ترافیک", words: ["ترافیک", "traffic"], exclude: ["پاک", "حذف"], prio: 10 },
  {
    id: 2,
    slug: "pack",
    title: "پک گرافیکی",
    words: ["پک", "گرافیک", "مود گرافیکی", "ماد گرافیکی", "graphic", "v8", "ویژوال", "visual", "فیلتر", "filter"],
    exclude: ["پک ماشین", "پک ترافیک", "پک پیست", "پک مپ", "car pack", "دیدی", "دیدم", "نشون", "تنظیمات", "زدی"],
    prio: 20,
  },
  {
    id: 3,
    slug: "lightpatch",
    title: "لایت‌پچ (CSP)",
    words: ["لایت پچ", "لایتپچ", "light patch", "lights patch", "lightpatch", "csp", "کاستوم شیدر", "custom shader"],
    exclude: ["تنظیمات", "setting", "ستینگ", "ultra"],
    prio: 30,
  },
  {
    id: 4,
    slug: "pure",
    title: "Pure",
    words: ["pure", "پیور", "پیوور"],
    exclude: ["کانفیگ", "کانفینگ", "config", "confing", "تاثیر", "تنظیمات", "ستینگ", "setting"],
    prio: 40,
  },
].map((t) => ({ ...t, answer: `جواب ${t.slug}`, enabled: true, cooldown_min: 10 }));

Deno.test("ready answers: real requests get the right topic", () => {
  for (const [text, slug] of PACK_ASKS) {
    assertEquals(sig.quickTopic(text, TOPICS)?.slug ?? null, slug, text);
  }
});

Deno.test("ready answers: lookalikes, jokes, problems and done things get none", () => {
  for (const text of NOT_PACK) assertEquals(sig.quickTopic(text, TOPICS)?.slug ?? null, null, text);
  assertEquals(sig.quickMatch("پیورم درست کار نمیکنه", TOPICS), { miss: "problem" });
  assertEquals(sig.quickMatch("لایت پچ رو نصب کردم", TOPICS), { miss: "done" });
  assertEquals(sig.quickMatch("بیا ترافیکو درست کن😂", TOPICS), { miss: "joke" });
  assertEquals(sig.quickMatch("پک قشنگیه", TOPICS), { miss: "no_request" });
  assertEquals(sig.quickMatch("لینک بده", TOPICS), { miss: "no_topic" });
  assertEquals(sig.quickMatch("پک بده " + "خیلی ".repeat(40), TOPICS), { miss: "long" });
});

Deno.test("ready answers: switched-off topics are skipped, priority decides", () => {
  const off = TOPICS.map((t) => t.slug === "traffic" ? { ...t, enabled: false } : t);
  assertEquals(sig.quickTopic("لینک ترافیک", off), null);
  // «لایت پچ برای پک» → the pack answer (it includes the light patch link)
  assertEquals(sig.quickTopic("لایت پچ برای پک v8 از کجا بگیرم", TOPICS)?.slug, "pack");
  const custom = [{ ...TOPICS[0], id: 9, words: ["سیگنال"], exclude: [], prio: 1 }];
  assertEquals(sig.quickTopic("سیگنال ماشین چطور فعال کنم", custom)?.id, 9);
});

Deno.test("question rules: real questions and problem reports pass, chatter does not", () => {
  for (const text of ASKS) assert(sig.askSignal(text), `missed question: ${text}`);
  for (const text of CHATTER) assertEquals(sig.askSignal(text), false, text);
});

Deno.test("mentions, phrases, message links", () => {
  assert(sig.mentionsAny("@Uhm_009 داداش اینو ببین", ["Uhm_009"]));
  assert(sig.mentionsAny("سلام @uhm_009", ["@Uhm_009"]));
  assertEquals(sig.mentionsAny("@Uhm_0099 سلام", ["Uhm_009"]), false);
  assertEquals(sig.mentionsAny("@Uhm_009", []), false);
  assertEquals(sig.parsePhrases("پک، گرافیک ,  پک \n مود گرافیکی"), ["پک", "گرافیک", "مود گرافیکی"]);
  assertEquals(sig.messageLink(-1005905317184, 4134), "https://t.me/c/5905317184/4134");
  assertEquals(sig.messageLink(-12345, 1), "");
});

Deno.test("strictness: without a tag the bar is higher; max is stricter than strict", () => {
  for (const k of ["normal", "strict", "max"] as const) {
    assert(auto.STRICTNESS[k].plain > auto.STRICTNESS[k].owner, k);
  }
  assert(auto.threshold("max", "plain") > auto.threshold("strict", "plain"));
  assertEquals(auto.threshold("nonsense", "owner"), auto.STRICTNESS.strict.owner);
});

Deno.test("prompt: cards, the replied message, the admin was asked", () => {
  const cards = [{ id: 7, problem: "بازی تو ویندوز فول‌اسکرین نمیشه", solution: "F11 رو بزن" }];
  const m = auto.buildAutoMessages("بازیم کوچیکه چیکار کنم", cards, "تست پیام ادمین", "owner");
  assert(m[0].content.includes("[1] مشکل: بازی تو ویندوز فول‌اسکرین نمیشه"));
  assert(m[0].content.includes("ادمین گروه رو صدا زده"));
  assert(m[0].content.includes("NO_ANSWER"));
  assert(m[1].content.includes("تست پیام ادمین"));
  assert(m[1].content.includes("بازیم کوچیکه چیکار کنم"));
  const p = auto.buildAutoMessages("سوال", cards, "", "plain");
  assertEquals(p[0].content.includes("صدا زده"), false);
  assertEquals(p[1].content.includes("ریپلای"), false);
});

Deno.test("trial: classification of history in order", () => {
  const OWNER = 7244631843, BOT = 9000;
  const t0 = Date.UTC(2026, 11, 6, 10, 0);
  const row = (id: number, user: number, body: string, min: number, extra: Record<string, unknown> = {}) => ({
    message_id: id,
    user_id: user,
    body,
    sent_at: new Date(t0 + min * 60_000).toISOString(),
    reply_user: null,
    reply_to: null,
    parent: null,
    other_reply_sec: null,
    ...extra,
  });
  const helpers = { ids: new Set([String(OWNER)]), names: ["Uhm_009"] };
  const rows = [
    row(1, OWNER, "پک بده", 0),
    row(2, 501, "پک بده", 1),
    row(3, 502, "لینک پک گرافیکی رو بدید", 2),
    row(4, 501, "پک بده دیگه", 3),
    row(5, 503, "@UHM009_BOT چرا بازی کرش میکنه", 4),
    row(6, 504, "@Uhm_009 فرمونم برعکس میچرخه", 5),
    row(7, 505, "چرا CM باز نمیشه؟", 6, { other_reply_sec: 20 }),
    row(8, 506, "رزولوشن بازی رو چطور عوض کنم", 7),
    row(9, 507, "منم همین مشکل رو دارم", 8, { reply_user: 506, reply_to: 8, parent: "x" }),
    row(10, 508, "دمت گرم", 9),
    row(11, 509, "چرا بازی کرش میکنه؟", 10, { reply_user: BOT, reply_to: 99 }),
    row(12, 510, "پک بده", 15),
    row(13, 511, "ارور میده چیکار کنم", 16, { reply_to: 98 }),
  ];
  const r = trial.classify(rows, helpers, TOPICS, { quick: true, owner: "on", plain: "on", delay: 60 }, BOT);
  assertEquals(r.map((c: any) => [c.row.message_id, c.route, c.level ?? null]), [
    [1, "helper", null],
    [2, "quick", null],
    [3, "quick_short", null],
    [4, "quick_dup", null],
    [5, "bot", null],
    [6, "candidate", "owner"],
    [7, "answered", "plain"],
    [8, "candidate", "plain"],
    [9, "to_other", "plain"],
    [10, "chatter", "plain"],
    [11, "bot", null],
    [12, "quick", null],
    [13, "to_other", "plain"],
  ]);
});

Deno.test("panel: settings, today's numbers and the recent list", () => {
  const v = {
    settings: {
      enabled: true,
      chat: -100,
      owner: "on",
      plain: "shadow",
      quick: true,
      delay: 60,
      strict: "strict",
      gap: 5,
      hour: 15,
      daily: 60,
    },
    chat_title: "UHM Chat",
    today: { auto_answer: 3, auto_direct: 1, auto_quick: 5, auto_up: 3, auto_down: 1, auto_answered: 2 },
    waiting: 1,
    topics: [{ id: 1, title: "پک گرافیکی", enabled: true, uses: 5 }],
    recent: [{ at: "2026-12-06T10:00:00Z", outcome: "answer", body: "چرا کرش میکنه", up: 1, down: 0 }],
  };
  const p = panel.autoView(v);
  assert(p.text.includes("UHM Chat"));
  assert(p.text.includes("۴ جواب"), p.text);
  assert(p.text.includes("۵ جواب آماده"));
  assert(p.text.includes("۷۵٪ راضی"));
  assert(p.text.includes("یکی دیگه جواب داد ۲"));
  assert(p.text.includes("👍"));
  const buttons = p.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  for (const d of ["ai:au:o", "ai:au:l", "ai:au:q", "ai:au:t", "ai:au:s", "ai:au:x0", "ai:au:bt", "ai:p"]) {
    assert(buttons.includes(d), d);
  }
  for (const d of buttons) assert(new TextEncoder().encode(d).length <= 64, d);
  const t = panel.topicView({ ...TOPICS[1], uses: 2 });
  assert(t.text.includes("پک ماشین"));
  assert(t.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === "ai:au:tw:2"));
});

Deno.test("trial report: numbers and samples", () => {
  const text = trial.reportText({
    messages: 3003,
    routes: { quick: 9, quick_short: 2, chatter: 2000, answered: 40 },
    quick: { "پک گرافیکی": 7, "مود ترافیک": 2 },
    candidates: { owner: 30, plain: 120 },
    answer: { owner: 6, plain: 9 },
    checked: 10,
    confirmed: 7,
    sims: { "80-85": 4 },
    samples: [{ level: "owner", body: "فرمونم <برعکس>", card: 2, sim: 0.83, ok: true, text: "از تنظیمات" }],
    near: [],
  }, 24 * 7);
  assert(text.includes("۳۰۰۳ پیام"));
  assert(text.includes("پک گرافیکی ۷"));
  assert(text.includes("۷۰٪"));
  assert(text.includes("&lt;برعکس&gt;"));
});
