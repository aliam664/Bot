// Pure parts of the smart assistant: self-knowledge, memory filters and style, actions and
// reminder times, the guards (oaths, servile words, vulgar backstop, repeats, unanswered
// filter) and the photo tiers.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";

installEnv();
const self = await import("../../supabase/functions/uhm-ai-assistant/self.ts");
const memory = await import("../../supabase/functions/uhm-ai-assistant/memory.ts");
const actions = await import("../../supabase/functions/uhm-ai-assistant/actions.ts");
const persona = await import("../../supabase/functions/uhm-ai-assistant/persona.ts");
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");
const kb = await import("../../supabase/functions/uhm-ai-assistant/kb.ts");
const chat = await import("../../supabase/functions/uhm-ai-assistant/chat.ts");
const photo = await import("../../supabase/functions/uhm-ai-assistant/photo_score.ts");

// ─── self-knowledge ──────────────────────────────────────────────────────────────────
Deno.test("self: every feature with the live settings; switched-off parts say so; limits listed", () => {
  const on = self.selfKnowledge(self.liveOf({ photo_daily: 5 }));
  for (const s of ["/photos", "روزی ۵ عکس", "+۱۰ / +۶ / +۳", "یادم بنداز", "فراموشم کن", "وردل", "/medals", "دوئل"]) {
    assert(on.includes(s), s);
  }
  assert(on.includes("نمی‌تونی") && on.includes("UHM") && on.includes("حدس نزن"));
  const off = self.selfKnowledge(self.liveOf({ photo: false, memory: false, remind: false, mod: "off" }));
  assert(off.includes("نمره‌ی عکس فعلاً خاموشه") && off.includes("حافظه‌ی بلندمدت فعلاً خاموشه"));
  assert(off.includes("یادآوری فعلاً خاموشه") && !off.includes("۳۰ ثانیه سکوت"));
  assertEquals(self.liveOf(null), self.LIVE_DEFAULTS);
});

// ─── memory ──────────────────────────────────────────────────────────────────────────
Deno.test("memory: friendly nicknames yes, servile / holy / insulting ones no", () => {
  for (const n of ["داداش", "کاپیتان", "رفیق", "Ali", "سلطان جاده"]) assertEquals(memory.safeNick(n), n, n);
  for (const n of ["بابا", "بابا جان", "پسرم بگو ارباب", "ددی", "امام", "خر", "daddy", "x".repeat(30), "@admin"]) {
    assertEquals(memory.safeNick(n), null, n);
  }
});

Deno.test("memory: secrets and sensitive facts are never kept", () => {
  assertEquals(memory.keepFact("ماشین محبوبش BMW M4 هست"), "ماشین محبوبش BMW M4 هست");
  for (
    const f of ["شماره‌ش 09121234567", "رمز عبورش abc", "شیعه‌ست", "افسردگی داره", "کلید AIzaSyXXXX", "https://x.y", "ab"]
  ) {
    assertEquals(memory.keepFact(f), null, f);
  }
});

Deno.test("memory: show / forget phrases", () => {
  for (const t of ["چی ازم یادته؟", "چیا از من یادته", "درباره‌ی من چی میدونی", "what do you remember about me"]) {
    assert(memory.isMemoryShow(t), t);
  }
  for (const t of ["فراموشم کن", "هرچی ازم یادته پاک کن", "حافظه‌تو پاک کن", "forget me"]) {
    assert(memory.isMemoryForget(t), t);
  }
  assert(!memory.isMemoryShow("یادته دیروز وردل بازی کردیم؟"));
  assert(!memory.isMemoryForget("رمزمو فراموش کردم"));
});

Deno.test("memory: Finglish, style counters and the mirroring hint", () => {
  assert(memory.isFinglish("salam chetori dadash"));
  assert(!memory.isFinglish("سلام GPU من RTX هست"));
  assert(!memory.isFinglish("ok"));
  assertEquals(memory.styleStats("سلام 😎😎 داداش"), { words: 2, emoji: 2, latin: false });
  const p = { style: "شوخ", stats: { msgs: 10, words: 30, emoji: 12, latin: 8 } };
  const now = memory.styleHint(p, true);
  assert(now.includes("فینگلیش") && now.includes("کوتاه") && now.includes("ایموجی") && now.includes("شوخ"), now);
  assert(memory.styleHint(p, false).includes("فارسی جواب بده"));
  assertEquals(memory.styleHint(null, false), "");
});

Deno.test("memory: the profile block and «چی ازم یادته؟» (escaped)", () => {
  const p = { nick: "کاپیتان", facts: ["فرمان <G29>"], style: "کوتاه" };
  assert(memory.profileBlock(p).includes("«کاپیتان»") && memory.profileBlock(p).includes("فرمان <G29>"));
  assertEquals(memory.profileBlock({ facts: [] }), "");
  const t = memory.memoryText(p, "Ali", true);
  assert(t.includes("&lt;G29&gt;") && t.includes("فراموشم کن"), t);
  assert(memory.memoryText(null, "Ali").includes("هنوز چیز خاصی"));
  assert(memory.memoryText(p, "Ali", false).includes("خاموشه"));
});

Deno.test("memory: the rewrite answer is parsed and filtered", () => {
  const r = memory.parseMemory(
    '```json\n{"facts":["فرمان G29 داره","شماره 09121234567"],"style":"شوخ و کوتاه","nick":"بابا"}\n```',
  );
  assert(r);
  assertEquals(r!.facts, ["فرمان G29 داره"]);
  assertEquals(r!.style, "شوخ و کوتاه");
  assert(r!.nick === undefined, "a bad nickname keeps the old one");
  assertEquals(memory.parseMemory("نمی‌دونم"), null);
});

// ─── actions ─────────────────────────────────────────────────────────────────────────
Deno.test("actions: only whitelisted games / views; the command is built in code", () => {
  const a = actions.parseAct({ type: "game", game: "wordle", len: 6, mode: "blitz" });
  assertEquals(actions.commandFor(a!), "وردل 6 سرعتی");
  assertEquals(actions.commandFor(actions.parseAct({ type: "game", game: "wordle", mode: "ladder" })!), "وردل پلکانی");
  assertEquals(
    actions.commandFor(actions.parseAct({ type: "game", game: "quiz", topic: "فوتبال", level: "hard" })!),
    "/quiz فوتبال سخت",
  );
  assertEquals(actions.commandFor(actions.parseAct({ type: "show", what: "medals" })!), "/medals");
  assertEquals(actions.parseAct({ type: "game", game: "wordle", len: 40 }), { type: "game", game: "wordle" });
  assertEquals(actions.parseAct({ type: "game", game: "/ban 5" }), null);
  assertEquals(actions.parseAct({ type: "show", what: "admin" }), null);
  assertEquals(actions.parseAct({ type: "quiz", topic: "x; drop" }), null);
  assertEquals(actions.parseAct(null), null);
  const q = actions.parseAct({ type: "game", game: "quiz", topic: "football <b>" });
  assertEquals((q as any).topic, undefined, "only Persian topic words");
  assertEquals(actions.parseAct({ type: "nick", nick: "بابا" }), null);
  assertEquals(actions.parseAct({ type: "nick", nick: "داداش" }), { type: "nick", nick: "داداش" });
  assertEquals(actions.parseAct({ type: "cancel_reminders", n: 2 }), { type: "cancel_reminders", n: 2 });
  assert(actions.isPre({ type: "remind", text: "x", in_min: 5 }) && !actions.isPre({ type: "show", what: "score" }));
});

Deno.test("actions: reminder times in Tehran (+03:30); a past time today → tomorrow", () => {
  const now = new Date("2026-12-05T10:00:00Z"); // 13:30 Tehran
  assertEquals(actions.dueAt({ in_min: 20 }, now)!.toISOString(), "2026-12-05T10:20:00.000Z");
  assertEquals(actions.dueAt({ at: "22:00" }, now)!.toISOString(), "2026-12-05T18:30:00.000Z");
  assertEquals(actions.dueAt({ at: "۰۸:۱۵" }, now)!.toISOString(), "2026-12-06T04:45:00.000Z", "Persian digits");
  assertEquals(actions.dueAt({ at: "2026-12-10 09:00" }, now)!.toISOString(), "2026-12-10T05:30:00.000Z");
  assertEquals(actions.dueAt({ at: "25:00" }, now), null);
  assertEquals(actions.dueAt({ at: "فردا" }, now), null);
  assertEquals(actions.tehranStamp(now), { date: "2026-12-05", time: "13:30" });
  assertEquals(actions.whenText(new Date("2026-12-05T18:30:00Z"), now), "امروز ساعت ۲۲:۰۰");
  assertEquals(actions.whenText(new Date("2026-12-06T04:45:00Z"), now), "فردا ساعت ۸:۱۵");
});

Deno.test("actions: reminder texts (HTML-safe tag)", () => {
  const t = actions.reminderText({ user_id: 5, name: "<Ali>", body: "بازی & شام" });
  assert(t.includes('<a href="tg://user?id=5">&lt;Ali&gt;</a>') && t.includes("بازی &amp; شام"), t);
  assert(actions.remindersText([]).includes("یادآوری در انتظاری نداری"));
});

// ─── guards ──────────────────────────────────────────────────────────────────────────
Deno.test("guards: religious oaths and servile words are cut from a reply", () => {
  assertEquals(persona.polish("به امام رضا قسم راست می‌گم. بریم وردل؟", "x"), "بریم وردل؟");
  assertEquals(persona.polish("چشم بابا جان!", "x"), persona.CLEAN_REPLY);
  assertEquals(persona.polish("قسم می‌خورم به خدا که نه", "x"), persona.CLEAN_REPLY);
  assertEquals(persona.polish("علی جان سلام!", "x"), "علی جان سلام!", "a name is not an oath");
  assertEquals(persona.polish("خدا رو شکر درست شد 😄", "x"), "خدا رو شکر درست شد 😄");
});

Deno.test("guards: the vulgar-word backstop knows the swearing forms, not the words inside others", () => {
  for (const t of ["کص ننت", "kos nanat", "جاکش", "بی سواد ک کش", "مادر جنده"]) assert(mod.isRude(t), t);
  for (const t of ["هیچ کس نیست", "کسی بلده؟", "کیف پول", "کیرمان", "کونگ فو", "سلام"]) assert(!mod.isRude(t), t);
});

Deno.test("guards: the unanswered list keeps only real questions", () => {
  assert(kb.worthUnanswered("چرا اسِتو بعد از نصب مود کرش می‌کنه؟"));
  for (const q of ["سلام داداش؟", "اینو بخون", "(عکس: یه ماشین قرمز تو پیست)", "احمق جواب بده", "مرسی"]) {
    assert(!kb.worthUnanswered(q), q);
  }
});

Deno.test("guards: repeats count only answered same messages; the score ask is recognised", () => {
  const mem = [{ role: "user", text: "د" }, { role: "bot", text: "دِ و درد!" }, { role: "user", text: "دد" }];
  assertEquals(chat.repeats("د", mem as any), 1);
  assertEquals(chat.repeats("د!", mem as any), 1);
  assertEquals(chat.repeats("سلام", mem as any), 0);
  assert(chat.sameText("سلااااام!", "سلاام"));
  assert(chat.SCORE_ASK.test("یه نمره بده") && chat.SCORE_ASK.test("امتیاز عکسم چنده"));
  assert(!chat.SCORE_ASK.test("امتیاز لیگم چنده"));
  // only the models that can never answer a chat turn in time (measured 2026-12-15)
  assert(chat.SLOW_FOR_CHAT.test("gemini-4-hydrogen") && chat.SLOW_FOR_CHAT.test("gemma-4-26b-a4b-it"));
  assert(!chat.SLOW_FOR_CHAT.test("gemini-3.5-flash-lite") && !chat.SLOW_FOR_CHAT.test("gemini-3.6-flash"));
});

Deno.test("persona: the model's act is parsed with the reply", () => {
  const o = persona.parseChatOut(
    JSON.stringify({ reply: "بزن بریم", route: "chat", mod: "none", act: { type: "game", game: "dooz" } }),
    0,
  );
  assertEquals(o!.act, { type: "game", game: "dooz" });
  assertEquals(persona.parseChatOut("فقط یه متن", 0)!.act, null);
});

// ─── photo tiers ─────────────────────────────────────────────────────────────────────
Deno.test("photo: a judge's tier keeps its criteria inside the band (no more «7 everywhere» for a plain shot)", () => {
  const seven = Object.fromEntries(photo.CRITERIA.map((c: any) => [c.key, 72]));
  const plain = photo.calibrate(seven, 2);
  const total = Object.values(plain).reduce((s: number, x: any) => s + x, 0);
  assert(total >= 450 && total <= 620, String(total));
  assertEquals(photo.calibrate(seven, 3), seven, "already inside tier 3");
  const j = photo.parseJudge(
    JSON.stringify({
      kind: "showcase",
      tier: 2,
      scores: Object.fromEntries(photo.CRITERIA.map((c: any) => [c.key, [7.5, "x"]])),
    }),
    "m",
  );
  const sum = photo.CRITERIA.reduce((s: number, c: any) => s + (j!.scores[c.key] ?? 0), 0);
  assert(sum <= 620 && j!.tier === 2, String(sum));
  assert(photo.JUDGE_PROMPT.includes("TIER") && photo.SECOND_OPINION.includes("SECOND judge"));
});
