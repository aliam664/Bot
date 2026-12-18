// Pure logic of the «smarter detection / unanswered cards / health / extras / member insight»
// round: the triage verdicts, the «میرم یه شات بگیرم» plan guard, solved-only learning, the
// unanswered list and card, the bot's rights, the weekly report, «خلاصه بگو», the welcome and
// the member's setup (grounded in their own words, never secrets or sensitive topics).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";

installEnv();
const triage = await import("../../supabase/functions/uhm-ai-assistant/triage.ts");
const sig = await import("../../supabase/functions/uhm-ai-assistant/auto_signal.ts");
const learn = await import("../../supabase/functions/uhm-ai-assistant/kb_learn.ts");
const un = await import("../../supabase/functions/uhm-ai-assistant/unanswered.ts");
const health = await import("../../supabase/functions/uhm-ai-assistant/health.ts");
const extras = await import("../../supabase/functions/uhm-ai-assistant/extras.ts");
const insight = await import("../../supabase/functions/uhm-ai-assistant/insight.ts");

const GROUP = { id: -1005551112222, type: "supergroup" };

// ─── triage ──────────────────────────────────────────────────────────────────────────
Deno.test("triage: the verdict is parsed strictly; only a sure problem / how-to is answerable", () => {
  const t = triage.parseTriage(
    'بفرما: {"kind":"problem","confidence":88.6,"q":"  بازی   بعد از لود کرش می‌کنه ","vague":false,"clarify":"x"}',
  )!;
  assertEquals(t, { kind: "problem", confidence: 89, q: "بازی بعد از لود کرش می‌کنه", vague: false, clarify: "" });
  assert(triage.isAnswerable(t));
  assert(!triage.isAnswerable({ ...t, confidence: 60 }), "below TRIAGE_MIN");
  const chat = triage.parseTriage('{"kind":"chat","confidence":95,"q":"لگ میشم","vague":false,"clarify":""}')!;
  assertEquals([chat.kind, chat.q], ["chat", ""], "no clean question for chatter");
  assert(!triage.isAnswerable(chat));
  assertEquals(triage.parseTriage('{"kind":"weird","confidence":99}'), null);
  assertEquals(triage.parseTriage("نمی‌دونم"), null);
  assertEquals(
    triage.parseTriage('{"kind":"problem","confidence":250,"q":"خراب شد","vague":true,"clarify":"کارت گرافیکت چیه؟"}'),
    { kind: "problem", confidence: 100, q: "خراب شد", vague: true, clarify: "کارت گرافیکت چیه؟" },
  );
  assert(!triage.isAnswerable(null));
});

Deno.test("triage: the prompt carries the conversation, the reply, the setup and the admins' examples", () => {
  const msgs = triage.triageMessages(
    {
      text: "منم همینو دارم",
      around: Array.from({ length: 12 }, (_, i) => `U${i}: پیام ${i}`),
      parent: "کسی می‌دونه چرا فرمون برعکسه",
      toOther: true,
      setup: "RTX 3060 · فرمون G29",
      photoNote: "خطای Invert",
    },
    [
      { body: "تا ساعت چند بیداری داداش", label: "not_problem" },
      { body: "CM باز نمیشه", label: "problem" },
    ],
  );
  assertEquals(msgs[0].role, "system");
  assert(msgs[0].content.includes("تا ساعت چند بیداری داداش") && msgs[0].content.includes("CM باز نمیشه"));
  const user = String(msgs[1].content);
  assert(!user.includes("U3: پیام 3") && user.includes("U4: پیام 4") && user.includes("U11: پیام 11"), "last 8 only");
  for (const s of ["کسی می‌دونه چرا فرمون برعکسه", "RTX 3060", "خطای Invert", "منم همینو دارم"]) {
    assert(user.includes(s), s);
  }
});

Deno.test("quick answers: a plan («میرم یه شات بگیرم») is not a request", () => {
  for (const t of ["میرم یه شات با dlss بگیرم بیام", "برم عکس بگیرم", "بذار برم یه اسکرین بگیرم"]) {
    assertEquals(sig.quickGate(t), "plan", t);
  }
  for (const t of ["پک گرافیکی بدید", "لینک csp رو بفرستید", "sol از کجا بگیرم"]) {
    assertEquals(sig.quickGate(t), null, t);
  }
});

// ─── solved-only learning ────────────────────────────────────────────────────────────
const row = (id: number, user: number, body: string): any => ({
  id,
  user,
  reply: null,
  kind: "text",
  body,
  file: null,
  uid: null,
  album: null,
});
Deno.test("learning: only solved conversations (an admin answered, or the asker confirmed)", () => {
  const q = row(1, 10, "چطوری فرمونو تو CM تنظیم کنم؟ برعکس میچرخه");
  const a = row(2, 20, "برو Controls و تیک Invert رو بزن، بعد سیو کن");
  const thread = (rows: any[]) => ({ rows, ids: rows.map((r) => r.id) });
  const admins = new Set(["99"]);
  assert(!learn.isCandidate(thread([q, a]), admins), "answered but not confirmed");
  assert(learn.isCandidate(thread([q, a, row(3, 10, "درست شد مرسی داداش")]), admins), "the asker confirmed");
  assert(learn.isCandidate(thread([q, { ...a, user: 99 }]), admins), "an admin answered");
  assert(!learn.isCandidate(thread([row(0, 10, "مرسی"), q, a]), admins), "a thanks before any answer does not count");
  assert(learn.isCandidate(thread([q, a])), "without the admin list (old callers) the rule is as before");
});

// ─── unanswered ──────────────────────────────────────────────────────────────────────
Deno.test("unanswered: one line per question with who / when / photo; card buttons", () => {
  const now = new Date().toISOString();
  const v = un.unansweredList({
    total: 8,
    dirty: 2,
    items: [
      { id: 5, question: "بازی\nبعد از لود کرش می‌کنه", user_name: "Ali <b>", last_at: now, asks: 3, photo: true },
      { id: 6, question: "CM باز نمیشه", last_at: now, asks: 1, draft: "x" },
    ],
  }, 0);
  assert(v.text.includes("بازی بعد از لود کرش می‌کنه"), "one line");
  assert(v.text.includes("Ali &lt;b&gt;") && v.text.includes("📷") && v.text.includes("🤖 پیش‌نویس داره"));
  assert(v.text.includes("🧹"), "the clean-up note");
  const data = v.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(data.includes("ai:un:c:5") && data.includes(`ai:un:l:${un.UN_PAGE}`) && data.includes("ai:kb"));

  const card = un.unansweredCard({
    id: 5,
    question: "بازی بعد از لود کرش می‌کنه",
    raw: "داداش بازیم بعد لود میپره بیرون چیکار کنم",
    photo_note: "پنجره‌ی خطای CSP",
    photo_file: "PH",
    user_id: 501,
    user_name: "Ali",
    chat_id: -1005551112222,
    message_id: 77,
    last_at: now,
    asks: 2,
    position: 0,
    total: 3,
  });
  assert(card.text.includes("t.me/c/5551112222/77"), card.text);
  assert(card.text.includes("💬 متن اصلی") && card.text.includes("📷 عکس: پنجره‌ی خطای CSP"));
  const cd = card.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  for (const d of ["ai:kbua:5", "ai:un:d:5", "ai:un:p:5", "ai:un:n:5", "ai:un:x:5", "ai:un:f:5", "ai:un:o:1"]) {
    assert(cd.includes(d), d);
  }
  const noMsg = un.unansweredCard({ id: 9, question: "x", last_at: now, position: 0, total: 1 });
  assert(!noMsg.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data.startsWith("ai:un:p")));

  const g = un.groupAnswerText({ user_id: 501, user_name: "<Ali>" }, "تیک Invert رو بزن");
  assert(g.startsWith('<a href="tg://user?id=501">&lt;Ali&gt;</a>') && g.includes("تیک Invert رو بزن"));
});

// ─── health / weekly ─────────────────────────────────────────────────────────────────
Deno.test("health: the bot's rights and what is missing", () => {
  const full = health.rightsOf({
    status: "administrator",
    can_delete_messages: true,
    can_restrict_members: true,
    can_pin_messages: true,
  });
  assertEquals(health.missingRights(full), []);
  assertEquals(health.missingRights(health.rightsOf({ status: "creator" })), []);
  const restricted = health.missingRights(health.rightsOf({ status: "restricted" }));
  assert(restricted[0].includes("restricted") && restricted.length === 4);
  const noPin = health.missingRights(
    health.rightsOf({ status: "administrator", can_delete_messages: true, can_restrict_members: true }),
  );
  assertEquals(noPin.length, 1);
  assert(noPin[0].includes("سنجاق"));
  assert(health.missingRights(health.rightsOf(null))[0].includes("ادمین نیست"));
});

Deno.test("weekly report: satisfaction, top unanswered, cards, latency", () => {
  const t = health.weeklyText({
    people: 31,
    msgs: 2400,
    chat: 180,
    auto: { answers: 20, quick: 9, up: 9, down: 3, clarify: 4, unsure: 6 },
    cards_new: 5,
    cards_flagged: 1,
    top_cards: [{ id: 12, hits: 7 }],
    unanswered_new: 4,
    unanswered_open: 6,
    top_unanswered: [{ question: "<b>CM</b> باز نمیشه", asks: 3 }],
    photos: 11,
    insight: 22,
    latency: { n: 50, first: 3200, p90: 6100 },
  });
  assert(t.includes("۷۵٪"), t);
  assert(t.includes("&lt;b&gt;CM&lt;/b&gt; باز نمیشه (۳ بار)"));
  assert(t.includes("#۱۲ (۷ بار)") && t.includes("⚠️ ۱ کارت"));
  assert(t.includes("۳٫۲") && t.includes("۶٫۱"), "seconds from milliseconds");
  assert(!health.weeklyText({}).includes("undefined"));
});

// ─── extras ──────────────────────────────────────────────────────────────────────────
Deno.test("«خلاصه بگو»: only when the bot is tagged and asked for a summary", () => {
  const m = (text: string) => ({ chat: GROUP, text, from: { id: 5 } });
  for (const t of ["@UHM009_BOT خلاصه بگو", "خلاصه بده @uhm009_bot", "@UHM009_BOT چی شد تو گروه؟", "@UHM009_BOT tldr"]) {
    assert(extras.isSummaryAsk(m(t)), t);
    assert(extras.isSummaryAsk(m(t)), `${t} (twice: no global-regex state)`);
  }
  for (const t of ["خلاصه بگو", "@UHM009_BOT خلاصه‌ی فیلم اینترستلار رو بگو", "@UHM009_BOT سلام"]) {
    assert(!extras.isSummaryAsk(m(t)), t);
  }
  assert(!extras.isSummaryAsk({ chat: { id: 5, type: "private" }, text: "@UHM009_BOT خلاصه بگو" }));
});

Deno.test("welcome: tags the new members, says how to ask, deletes itself", () => {
  const t = extras.welcomeText([{ id: 7, first_name: "<Sara>" }, { id: 8, first_name: "Reza" }], true);
  assert(t.includes('<a href="tg://user?id=7">&lt;Sara&gt;</a>') && t.includes("tg://user?id=8"));
  assert(t.includes("/mysetup") && t.includes("پک بده"));
  assert(t.includes(`${"۱۰"} دقیقه`));
  assert(!extras.welcomeText([{ id: 7, first_name: "S" }], false).includes("/mysetup"), "the games group");
  assert(extras.isJoin({ chat: GROUP, new_chat_members: [{ id: 1 }] }));
  assert(!extras.isJoin({ chat: GROUP, text: "hi" }));
  assert(extras.isFaq({ text: "/faq" }) && extras.isFaq({ text: "/faq@UHM009_BOT" }) && !extras.isFaq({ text: "faq" }));
  assert(extras.isMySetup({ text: "/mysetup rtx 3060" }) && extras.isMySetup({ text: "/mysetup" }));
});

// ─── member insight ──────────────────────────────────────────────────────────────────
Deno.test("insight: a setup is kept only when its numbers are in the member's own words", () => {
  const corpus = "داداش من rtx3060 دارم با فرمون g29، رم 16 گیگ";
  const s = insight.groundedSetup(
    { gpu: "RTX 3060", cpu: "i9-14900K", ram: "16GB", wheel: "Logitech G29", monitor: "نامشخص" },
    corpus,
  );
  assertEquals(s, { gpu: "RTX 3060", ram: "16GB", wheel: "Logitech G29" });
  assertEquals(insight.groundedSetup({ cpu: "i9-14900K" }, "", { cpu: "i9-14900K" }), { cpu: "i9-14900K" }, "known");
  assertEquals(insight.groundedSetup({ ram: "32GB", monitor: "144Hz" }, "رم ۳۲ گیگ دارم، مانیتور ۱۴۴ هرتز"), {
    ram: "32GB",
    monitor: "144Hz",
  }, "Persian digits and units");
  assertEquals(insight.setupLine(s), "RTX 3060 · 16GB · فرمون Logitech G29");
  assert(insight.hasSetup(s) && !insight.hasSetup({}) && !insight.hasSetup(null));
});

Deno.test("insight: never secrets, sensitive topics or insults", () => {
  assertEquals(insight.safeText("کلیدش AIzaSyXXXXXXXX", 80), "");
  assertEquals(insight.safeText("افسرده‌ست", 80), "");
  assertEquals(insight.safeText("یه آدم احمق", 80), "");
  assertEquals(insight.safeText("  شوخ و\nرفیق‌باز  ", 80), "شوخ و رفیق‌باز");
});

Deno.test("insight: /mysetup by rules when no AI is free", () => {
  const s = insight.setupByRules("لپ تاپ دارم gtx1650 با i5-10300h و رم 8 گیگ، فرمون g29 و csp 0.2.3");
  assertEquals(s.gpu, "GTX 1650");
  assertEquals(s.ram, "8GB");
  assertEquals(s.wheel, "G29");
  assertEquals(s.csp, "0.2.3");
  assertEquals(s.device, "لپ‌تاپ");
  assert(/i5-10300h/i.test(String(s.cpu)));
  const v = insight.mySetupView({ setup: s } as any, 3, "Ali", 501);
  const data = v.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(data.includes("ai:my:e:501") && data.includes("ai:my:d:501") && data.includes("ai:my:s:501"), data.join());
});
