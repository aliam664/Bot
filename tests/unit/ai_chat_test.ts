// Pure parts of chat, behaviour rules and the photo contest (uhm-ai-assistant).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";

installEnv();
const BOT = 8000000001;
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");
const chat = await import("../../supabase/functions/uhm-ai-assistant/chat.ts");
const photo = await import("../../supabase/functions/uhm-ai-assistant/photo_score.ts");
const pool = await import("../../supabase/functions/uhm-ai-assistant/pool.ts");
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const admin = await import("../../supabase/functions/uhm-ai-assistant/chat_admin.ts");

const group = { id: -1001234567890, type: "supergroup", title: "G" };
const from = { id: 501, is_bot: false, first_name: "Ali" };
const msg = (extra: Record<string, unknown>) => ({ message_id: 9, chat: group, from, ...extra });

// ─── mute ────────────────────────────────────────────────────────────────────────────
Deno.test("mute: until_date is never under 32 s (Telegram: < 30 s = forever) and at most an hour", () => {
  assertEquals(mod.muteUntil(1000), 1032);
  assertEquals(mod.muteUntil(1000, 5), 1032);
  assertEquals(mod.muteUntil(1000, 0), 1032);
  assertEquals(mod.muteUntil(1000, -40), 1032);
  assertEquals(mod.muteUntil(1000, NaN), 1032);
  assertEquals(mod.muteUntil(1000, 60), 1060);
  assertEquals(mod.muteUntil(1000, 10 ** 9), 4600);
  assertEquals(mod.muteUntil(1000.9), 1032);
  for (let s = -100; s < 200; s += 7) assert(mod.muteUntil(5000, s) - 5000 >= mod.TELEGRAM_MIN_SEC + 2);
});

Deno.test("mute: verification — permanent, too long, not applied, ok", () => {
  assertEquals(mod.checkMute({ status: "restricted", until_date: 1032, can_send_messages: false }, 1000), "ok");
  assertEquals(mod.checkMute({ status: "restricted", until_date: 0, can_send_messages: false }, 1000), "permanent");
  assertEquals(mod.checkMute({ status: "restricted", can_send_messages: false }, 1000), "permanent");
  assertEquals(mod.checkMute({ status: "restricted", until_date: 1000 + 86400 }, 1000), "wrong");
  assertEquals(mod.checkMute({ status: "restricted", until_date: 1032, can_send_messages: true }, 1000), "wrong");
  assertEquals(mod.checkMute({ status: "member" }, 1000), "missing");
  assertEquals(mod.checkMute(null, 1000), "missing");
});

Deno.test("behaviour: escalation — first mild warns, the rest mutes; warn-only / off modes", () => {
  assertEquals(mod.decideAction("mild", 0, "on"), "warn");
  assertEquals(mod.decideAction("mild", 1, "on"), "mute");
  assertEquals(mod.decideAction("medium", 0, "on"), "mute");
  assertEquals(mod.decideAction("severe", 0, "on"), "mute");
  assertEquals(mod.decideAction("severe", 9, "warn"), "warn");
  assertEquals(mod.decideAction("severe", 9, "off"), "none");
  assertEquals(mod.decideAction("none", 9, "on"), "none");
  assertEquals(mod.asLevel("SEVERE"), "none");
  assertEquals(mod.asLevel("medium"), "medium");
  assertEquals(mod.muteText({ first_name: "علی" }), "🤐 علی جان، ۳۰ ثانیه استراحت… بعدش دوباره با هم گپ می‌زنیم.");
  assertEquals(mod.unmuteButton(-100123, 5).inline_keyboard[0][0].callback_data, "ai:um:-100123:5");
});

// ─── chat trigger ────────────────────────────────────────────────────────────────────
Deno.test("chat: a tag or a reply to the bot (any text); not commands, forwards, other bots, private", () => {
  assertEquals(chat.chatTrigger(msg({ text: "@UHM009_BOT سلام" })), { text: "سلام", mentioned: true, replyTo: null });
  assertEquals(chat.chatTrigger(msg({ text: "خخخ", reply_to_message: { message_id: 4, from: { id: BOT } } })), {
    text: "خخخ",
    mentioned: false,
    replyTo: 4,
  });
  assertEquals(chat.chatTrigger(msg({ text: "سلام @uhm009_bot چطوری" }))?.text, "سلام چطوری");
  assertEquals(chat.chatTrigger(msg({ text: "@UHM009_BOT" }))?.text, "");
  assertEquals(chat.chatTrigger(msg({ text: "سلام" })), null);
  assertEquals(chat.chatTrigger(msg({ text: "@UHM009_BOTX سلام" })), null);
  assertEquals(chat.chatTrigger(msg({ text: "/score", reply_to_message: { message_id: 4, from: { id: BOT } } })), null);
  assertEquals(chat.chatTrigger(msg({ text: "@UHM009_BOT hi", forward_origin: { type: "user" } })), null);
  assertEquals(chat.chatTrigger(msg({ text: "@UHM009_BOT hi", from: { id: 7, is_bot: true } })), null);
  assertEquals(chat.chatTrigger({ ...msg({ text: "@UHM009_BOT hi" }), chat: { id: 5, type: "private" } }), null);
  assertEquals(chat.chatTrigger(msg({ caption: "@UHM009_BOT", photo: [{ file_id: "x" }] })), null, "photos elsewhere");
});

Deno.test("chat: context — Tehran time and weekday in Persian", () => {
  const n = chat.tehranNow(new Date("2026-12-05T10:00:03Z"));
  assertEquals(n, { time: "۱۳:۳۰", weekday: "شنبه" });
  assertEquals(chat.tehranNow(new Date("2026-12-11T18:00:00Z")).weekday, "جمعه");
  const c = chat.contextOf({ from: { first_name: "Ali" }, chat: { title: "UHM" } }, true);
  assertEquals([c.name, c.admin, c.group, c.topic], ["Ali", true, "UHM", ""]);
});

// ─── pool ordering ───────────────────────────────────────────────────────────────────
Deno.test("pool: preferred providers in order, avoided providers / models last, stable otherwise", () => {
  const c = (provider: string, model: string) => ({ provider, model });
  const list = [c("groq", "g1"), c("openrouter", "o1"), c("gemini", "m1"), c("gemini", "m2"), c("groq", "g2")];
  const names = (x: any[]) => x.map((y) => y.model);
  assertEquals(names(pool.orderCandidates(list, ["gemini", "groq"])), ["m1", "m2", "g1", "g2", "o1"]);
  assertEquals(names(pool.orderCandidates(list, "groq")), ["g1", "g2", "o1", "m1", "m2"]);
  assertEquals(names(pool.orderCandidates(list, undefined, ["gemini"])), ["g1", "o1", "g2", "m1", "m2"]);
  assertEquals(names(pool.orderCandidates(list, ["gemini"], ["m1"])), ["m2", "g1", "o1", "g2", "m1"]);
  assertEquals(names(pool.orderCandidates(list)), names(list));
});

Deno.test("pool: shaky slots (failing in a row) come after every healthy one, even a preferred provider's", () => {
  const c = (provider: string, model: string, shaky = false) => ({ provider, model, shaky });
  const list = [
    c("gemini", "flash-lite"),
    c("gemini", "3.8-flash", true),
    c("groq", "oss"),
    c("openrouter", "vl", true),
  ];
  const names = (x: any[]) => x.map((y) => y.model);
  assertEquals(names(pool.orderCandidates(list, ["gemini"])), ["flash-lite", "oss", "3.8-flash", "vl"]);
  assertEquals(names(pool.orderCandidates(list, ["openrouter"], ["flash-lite"])), [
    "oss",
    "flash-lite",
    "vl",
    "3.8-flash",
  ]);
});

// ─── photo scoring ───────────────────────────────────────────────────────────────────
const KEYS = photo.KEYS;
const judgeJson = (vals: number[], kind = "showcase") =>
  JSON.stringify({ kind, scores: Object.fromEntries(KEYS.map((k: string, i: number) => [k, [vals[i], "x"]])) });

Deno.test("photo: trigger needs a photo, a tag / reply to the bot and a scoring word", () => {
  const p = [{ file_id: "S" }, { file_id: "B", file_unique_id: "u" }];
  assertEquals(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT نمره بده" }))?.photo.file_id, "B");
  assertEquals(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT تحلیل کن" }))?.caption, "تحلیل کن");
  assert(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT چطوره؟" })));
  assert(photo.scoreTrigger(msg({ photo: p, caption: "امتیاز بده", reply_to_message: { from: { id: BOT } } })));
  assertEquals(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT این ارور چیه" })), null);
  // seen live: «نظر بده و امتیاز» was not a score request
  assert(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOTنظر بده و امتیاز" })));
  assert(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT نظرت؟" })));
  assert(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT امتیاز؟" })));
  // …but a question about the games' points is not
  assertEquals(photo.scoreTrigger(msg({ photo: p, caption: "@UHM009_BOT امتیاز دوز چنده؟" })), null);
  assertEquals(photo.scoreTrigger(msg({ photo: p, caption: "نمره بده" })), null, "no tag");
  assertEquals(photo.scoreTrigger(msg({ text: "@UHM009_BOT نمره بده" })), null, "no photo");
  assert(photo.isPhotosCommand(msg({ text: "/photos" })));
  assert(photo.isPhotosCommand(msg({ text: "/photos@UHM009_BOT" })));
  assert(photo.isPhotosCommand(msg({ text: "🏆 برترین عکس‌ها" })));
  assert(photo.isPhotosCommand(msg({ text: "برترین عکسها" })));
  assert(!photo.isPhotosCommand(msg({ text: "برترین عکس‌ها رو کی میده؟" })));
});

Deno.test("photo: judge output — clamps to 0–10, one decimal; a missing criterion = unreadable", () => {
  const j = photo.parseJudge("```json\n" + judgeJson([7.06, 11, -2, 5, 5, 5, 5, 5, 5, 5]) + "\n```", "m")!;
  assertEquals([j.scores.art, j.scores.quality, j.scores.realism], [71, 100, 0]);
  assertEquals(j.model, "m");
  assertEquals(photo.parseJudge('{"kind":"error"}')?.kind, "error");
  assertEquals(photo.parseJudge('{"kind":"showcase","scores":{"art":[5,""]}}'), null);
  assertEquals(photo.parseJudge('{"kind":"selfie"}'), null);
  assertEquals(photo.parseJudge("no json"), null);
  const obj = photo.parseJudge(
    JSON.stringify({
      kind: "showcase",
      scores: Object.fromEntries(KEYS.map((k: string) => [k, { score: 6.5, why: "w" }])),
    }),
  )!;
  assertEquals(obj.scores.mood, 65);
  assertEquals(obj.reasons.mood, "w");
});

Deno.test("photo: score math — mean of two, median of three, rounded per criterion, total summed in tenths", () => {
  const a = photo.parseJudge(judgeJson([7.2, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3]))!;
  const b = photo.parseJudge(judgeJson([7.1, 6.3, 6.5, 6.9, 7.1, 6.6, 6.8, 6.0, 6.4, 7.6]))!;
  const two = photo.combine([a, b]);
  assertEquals(two.scores.art, 72, "7.15 → 7.2 (half up)");
  assertEquals(two.scores.quality, 62, "6.15 → 6.2");
  assertEquals(two.total, KEYS.reduce((s: number, k: string) => s + two.scores[k], 0));
  assertEquals(two.judges, 2);
  assertEquals(photo.fmt(two.total), "۶۸٫۰");
  assert(!photo.needsThird(a, b));
  const c = photo.parseJudge(judgeJson([9.0, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3]))!;
  assert(photo.needsThird(a, c), "1.8 apart on art");
  const d = photo.parseJudge(judgeJson([8.0, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3]))!;
  assertEquals(photo.combine([a, c, d]).scores.art, 80, "median");
  assertEquals(photo.combine([a]).total, KEYS.reduce((s: number, k: string) => s + a.scores[k], 0));
  assert(!photo.needsThird(a, photo.parseJudge(judgeJson([8.7, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3]))!));
  assertEquals(photo.fmt(1000), "۱۰۰٫۰");
  assertEquals(photo.fmtPoints(71.4), "۷۱٫۴");
});

Deno.test("photo: tips come from the cards for the weakest criteria; ranking text and the weekly post", () => {
  const scores = Object.fromEntries(KEYS.map((k: string) => [k, 70])) as any;
  scores.quality = 30;
  scores.light = 40;
  const tips = photo.tipsFor(scores);
  assertEquals(tips.length, 2);
  assert(tips[0].includes("#79"), tips[0]);
  assert(tips[1].includes("#62"), tips[1]);
  const board = photo.boardText(-1001234567890, { week: [], all: [], mine: { count: 0 } });
  assert(board.includes("هنوز عکسی ثبت نشده") && board.includes("هنوز عکسی برای نمره نفرستادی"));
  const w = photo.weekText(-1001234567890, {
    people: 3,
    top: [{ rank: 1, name: "<b>", message_id: 5, total: 80, points: 10 }],
  });
  assert(w.includes("&lt;b&gt;") && w.includes("t.me/c/1234567890/5") && w.includes("+۱۰"));
});

Deno.test("photo: the score card caption fits Telegram's 1024 characters; admins see no daily room", () => {
  const a = photo.parseJudge(judgeJson([7.2, 6.0, 6.8, 7.0, 7.4, 6.5, 7.0, 6.1, 6.6, 7.3]))!;
  const f = photo.combine([a]);
  const long = { ...a, strengths: ["نور خیلی قشنگ <و> واقعی ".repeat(80)], flaws: ["نویز ".repeat(300)] };
  const saved = { week_rank: 3, week_photos: 14, all_rank: 9, all_photos: 40, left: 1, limit: 3 };
  const card = photo.cardCaption("Reza & Co", f, long, saved);
  assert([...card.replace(/<[^>]+>/g, "")].length <= photo.CAPTION_MAX, String(card.length));
  assert(
    card.includes("Reza &amp; Co") && card.includes("رتبه در جدول کل: ۹ از ۴۰ عکس") && !card.includes("هفته"),
    card,
  );
  assert(card.includes("🎨 هنر <b>۷٫۲</b>") && card.includes("🎬 حس <b>۷٫۳</b>"), card);
  assert(card.includes("امروز ۱ عکس دیگه"));
  const short = photo.cardCaption("Ali", f, { ...a, strengths: ["ترکیب خوب"] }, {
    week_rank: 1,
    week_photos: 1,
    left: null,
    extra: true,
  });
  assert(!short.includes("امروز") && short.includes("✅"), short);
  const detail = photo.detailText(f, long, ["نکته <۱>"]);
  assert(detail.includes("نکته &lt;۱&gt;") && detail.includes("🎨 هنر و خلاقیت"), detail);
  assertEquals(photo.photoPath(-1001234567890, 5, "png"), "1001234567890/5.png");
});

// ─── automatic answers ───────────────────────────────────────────────────────────────
Deno.test("auto: useless replies of others do not silence the bot; real answers do", () => {
  for (
    const body of [
      "منم همین مشکلو دارم",
      "منم",
      "من هم همین مشکل رو دارم داداش",
      "😂😂",
      "خخخخ",
      "+1",
      "آپ",
      "کسی نمیدونه؟",
    ]
  ) {
    assert(!auto.usefulReply({ kind: "text", body }), body);
  }
  for (const body of ["باید CSP رو آپدیت کنی", "از Content Manager برو تو settings", "ورژنت چنده؟"]) {
    assert(auto.usefulReply({ kind: "text", body }), body);
  }
  assert(auto.usefulReply({ kind: "photo", body: "" }));
  assert(!auto.usefulReply(null));
  assertEquals(auto.STRICTNESS.normal.plain, 0.74);
  assert(auto.PHOTO_PROBLEM.test("یه پنجره‌ی خطا از Content Manager"));
  assert(!auto.PHOTO_PROBLEM.test("یه ماشین قرمز تو غروب آفتاب کنار جاده"));
});

Deno.test("panel: message links of the group", () => {
  assertEquals(admin.parseMessageLink("https://t.me/c/5905317184/10433"), { chat: -1005905317184, message: 10433 });
  assertEquals(admin.parseMessageLink("t.me/c/5905317184/12/10433"), { chat: -1005905317184, message: 10433 });
  assertEquals(admin.parseMessageLink("https://t.me/UhmChannel009/27"), null);
});
