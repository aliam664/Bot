// Pure logic of the knowledge base: words, matching, topics, threads, transcript,
// model output parsing and the Telegram export reader.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";

installEnv();
const kb = await import("../../supabase/functions/uhm-ai-assistant/kb.ts");
const learn = await import("../../supabase/functions/uhm-ai-assistant/kb_learn.ts");
const admin = await import("../../supabase/functions/uhm-ai-assistant/kb_admin.ts");
const judge = await import("../../supabase/functions/uhm-ai-assistant/kb_judge.ts");

const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 10, 0) + min * 60_000).toISOString();
const row = (id: number, user: number, body: string, min: number, extra: Record<string, unknown> = {}) => ({
  id,
  user,
  reply: null,
  kind: "text" as const,
  body,
  file: null,
  uid: null,
  album: null,
  at: at(min),
  ...extra,
});

Deno.test("words: normalised, no stop words, unique", () => {
  assertEquals(kb.kbWords("سلام بچه‌ها، کسی می‌دونه چرا Content Manager باز نمیشه؟؟"), ["content", "manager", "باز"]);
  assertEquals(kb.kbWords("كانتنت منيجر"), ["کانتنت", "منیجر"], "Arabic letters → Persian");
  assertEquals(kb.termsOf("CSP", "csp شیدر"), "csp شیدر");
});

Deno.test("matching: share of the question's words, prefixes count", () => {
  const terms = kb.termsOf("Content Manager باز نمی‌شه", "cm دات‌نت");
  assertEquals(kb.matchScore(["content", "manager", "باز"], terms), { score: 1, common: 3 });
  assertEquals(kb.matchScore(["managers", "گرافیک"], terms).common, 1);
  assert(kb.sameProblem("Content Manager باز نمی‌شه", "content manager اصلا باز نمیشه"));
  assert(!kb.sameProblem("Content Manager باز نمی‌شه", "فرمان لاجیتک کار نمی‌کنه"));
  const scored = kb.scoreCards(["فرمان", "لاجیتک"], [
    { id: 1, problem: "", solution: "", terms_a: "صفحه سیاه" },
    { id: 2, problem: "", solution: "", terms_a: "فرمان لاجیتک کار" },
  ]);
  assertEquals(scored[0].id, 2);
  assert(kb.isDirect(scored[0], ["فرمان", "لاجیتک"]) && !kb.isRelevant(scored[1]));
});

Deno.test("topics: the bot's games vs the racing game", () => {
  assertEquals(kb.topicOf("وردل چطوری بازی میشه؟"), "bot");
  assertEquals(kb.topicOf("امتیاز دوز چنده"), "bot");
  assertEquals(kb.topicOf("Content Manager ارور میده"), "game");
  assertEquals(kb.topicOf("مود ماشین رو کجا بریزم؟"), "game");
  assertEquals(kb.topicOf("فرمان G29 رو نمی‌شناسه"), "game");
  assertEquals(kb.topicOf("پایتخت فرانسه کجاست"), "unknown");
  assertEquals(kb.topicOf("فرمان رو ویندوز نمیشناسه"), "game", "«ویندوز» is not the dooz game");
  assertEquals(kb.topicOf("/dooz چطوریه"), "bot");
});

Deno.test("card references and the 'no answer' marker", () => {
  assertEquals(kb.takeRefs("اول CSP رو آپدیت کن [[2]]\n[[1, 2]]", 2), { text: "اول CSP رو آپدیت کن", used: [1, 0] });
  assertEquals(kb.takeRefs("جواب [[7]]", 2).used, [], "out of range");
  assert(kb.isNoAnswer("NO_ANSWER") && kb.isNoAnswer("متاسفم NO_ANSWER") && !kb.isNoAnswer("جواب"));
  const msgs = kb.buildKbMessages("سوال؟", [{ id: 5, problem: "مشکل", solution: "x".repeat(2000) }]);
  assert(msgs[0].content.includes("[1] مشکل: مشکل"));
  assert(msgs[0].content.length < 2200, "a card's solution is cut");
  assert(!msgs[0].content.includes("ربات بازی‌های گروهی فارسی"), "the bot knowledge is not sent with card answers");
});

Deno.test("threads: reply links, albums, the same person writing on, a loose answer", () => {
  const rows = [
    row(1, 10, "کسی میدونه چرا CM باز نمیشه؟", 0),
    row(2, 10, "ویندوز ۱۰ دارم", 0.5),
    row(3, 20, "دات نت ۴.۸ رو نصب کن درست میشه", 2, { reply: 1 }),
    row(4, 10, "مرسی درست شد", 3, { reply: 3 }),
    row(5, 30, "😂😂", 1),
    row(6, 40, "کسی تا حالا سرور دریفت ایرانی رفته؟", 10),
    row(7, 50, "آره سرور فلان رو برو آدرسش تو کانال هست", 11),
    row(8, 60, "عکس", 30, { kind: "photo", file: "f1", album: "A" }),
    row(9, 60, "", 30.1, { kind: "photo", file: "f2", album: "A" }),
  ];
  const threads = learn.buildThreads(rows as any);
  const of = (id: number) => threads.find((t: any) => t.ids.includes(id))!.ids.sort((a: number, b: number) => a - b);
  assertEquals(of(1), [1, 2, 3, 4]);
  assertEquals(of(5), [5]);
  assertEquals(of(6), [6, 7], "an answer without a reply right after an unanswered question");
  assertEquals(of(8), [8, 9]);
  const cand = threads.filter((t: any) => learn.isCandidate(t)).map((t: any) => t.ids[0]).sort();
  assertEquals(cand, [1, 6]);
});

Deno.test("transcript: anonymous letters, admins starred, photos as placeholders, confirmation", () => {
  const rows = [
    row(1, 10, "@ali_reza کمک! فرمان g29 کار نمیکنه 09121234567", 0),
    row(2, 20, "G Hub رو نصب کن", 1, { reply: 1 }),
    row(3, 20, "اینجا رو تیک بزن", 1.5, { kind: "photo", file: "file-xyz", uid: "u1", reply: 1 }),
    row(4, 10, "مرسی درست شد", 3, { reply: 2 }),
  ];
  const [t] = learn.buildThreads(rows as any);
  const photos = new Map();
  const text = learn.renderThread(1, t, new Set(["20"]), photos);
  assertEquals(
    text,
    "## T1\nA: @user کمک! فرمان g29 کار نمیکنه [شماره]\nB★ ↩A: G Hub رو نصب کن\nB★ ↩A: [📷P1: اینجا رو تیک بزن]\nA ↩B★: ✔ مرسی درست شد",
  );
  assertEquals(photos.get("P1"), { file_id: "file-xyz", uid: "u1" });
  assert(!text.includes("10") && !text.includes("ali_reza"), "no ids or usernames");
});

Deno.test("packing: chunks stay under the size limit", () => {
  const threads = Array.from({ length: 40 }, (_, i) => ({
    rows: [row(i * 2, 1, "سوال؟ " + "الف ".repeat(100), i), row(i * 2 + 1, 2, "جواب " + "ب ".repeat(100), i + 0.5)],
    ids: [i * 2, i * 2 + 1],
  }));
  const chunks = learn.pack(threads as any, new Set());
  assert(chunks.length > 1);
  assert(chunks.every((c: any) => c.text.length <= learn.KB_CHUNK_CHARS));
  assertEquals(chunks.flatMap((c: any) => c.ids).length, 80);
  assert(chunks[1].text.startsWith("## T1\n"), "numbering restarts per chunk");
});

Deno.test("model output: lenient JSON, invalid cards dropped, statuses", () => {
  const raw = '<think>hmm</think>```json\n{"cards":[{"t":1,"q":"CM باز نمیشه","a":"دات نت ۴.۸ نصب کن",' +
    '"c":"نصب","k":"cm dotnet","p":["P1"],"s":92,"ok":true},{"q":"x","a":"y"},' +
    '{"q":"صفحه سیاهه","a":"CSP آپدیت","c":"؟؟","s":60}]}\n```';
  const cards = learn.parseCards(raw)!;
  assertEquals(cards.length, 2);
  assertEquals([cards[0].c, cards[0].p, cards[0].ok, cards[1].c], ["نصب", ["P1"], true, "سایر"]);
  assertEquals(learn.parseCards("not json"), null);
  assertEquals(learn.parseCards('{"cards":[]}'), []);
  assertEquals([cards[0].t, cards[1].t, cards[0].e], [1, 0, []]);
  const sure = { verified: true, vs: 90, admin: true };
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, true, sure), "approved");
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, false, sure), "pending");
  assertEquals(learn.statusFor(cards[0], true, sure), "pending", "the model did not say an admin answered");
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, true, { ...sure, admin: false }), "pending", "no ★ in it");
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, true, { ...sure, vs: 70 }), "pending", "judge unsure");
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, true, { ...sure, vs: 40 }), null, "judge says weak");
  assertEquals(learn.statusFor({ ...cards[0], adm: true }, true, { verified: false, vs: 0, admin: true }), "pending");
  assertEquals(learn.statusFor(cards[1], true, { verified: false, vs: 0, admin: true }), null, "unverified + unsure");
  assertEquals(learn.statusFor(cards[0], true), "pending", "never live without the checks");
  assertEquals(learn.statusFor({ ...cards[1], s: 30 }, true), null);
});

Deno.test("judge: invented links, numbers and menus are caught; the admin's own facts pass", () => {
  const source =
    "## T1\nA: چطور آنلاین بازی کنم؟ لانچر لازمه؟\nB★ ↩A: آموزش کامل تو سایت هست https://gamenub.ir/assetto-corsa/\n" +
    "B★: اول مشخصات سیستمت رو بفرست. روی ۱۳۵ بذار، x2";
  assertEquals(judge.grounding("آموزش: https://gamenub.ir/assetto-corsa/ — درصد رو 135 بذار و x2.", source), {
    ok: true,
    issues: [],
  });
  const fake = judge.grounding(
    "1. Content Manager رو از https://assettocorsa.club/content-manager نصب کن.\n" +
      "2. پورت 9600 (UDP) رو تو Port Forwarding باز کن و تو Server Browser گزینه‌ی Enable Online Official رو بزن.",
    source,
  );
  assertEquals(fake.ok, false);
  assert(fake.issues.includes("link:assettocorsa.club/content-manager"), fake.issues.join());
  assert(fake.issues.includes("number:9600"), fake.issues.join());
  assert(fake.issues.some((i: string) => i.startsWith("terms:")), fake.issues.join());
  assert(judge.grounding("مراحل: 1. برو تو Settings 2. Video رو باز کن", source).ok, "step numbers and UI words");

  assert(judge.evidenceFound(["آموزش کامل تو سایت هست"], source));
  assert(judge.evidenceFound(["اول مشخصات سیستمت رو بفرستید"], source), "small wording changes");
  assert(!judge.evidenceFound(["پورت ۹۶۰۰ رو باز کن"], source));
  assert(!judge.evidenceFound([], source));
  const card = {
    t: 1,
    q: "آنلاین بازی",
    a: "https://gamenub.ir/assetto-corsa/",
    c: "نصب",
    k: "",
    p: [],
    s: 90,
    ok: true,
    adm: true,
    e: ["آموزش کامل تو سایت هست"],
  };
  assertEquals(learn.rejectReason(card, source), null);
  assertEquals(learn.rejectReason({ ...card, e: [] }, source), "evidence");
  assertEquals(learn.rejectReason({ ...card, a: "پورت 9600 رو باز کن" }, source), "number:9600");
});

Deno.test("judge: verdicts and drafts read leniently; test accounts never teach", () => {
  assertEquals(
    judge.parseChecks('```json\n{"checks":[{"i":1,"keep":true,"s":"88","why":" ok "},{"i":7,"keep":true}]}```', 3),
    [{ keep: false, s: 0, why: "not judged" }, { keep: true, s: 88, why: "ok" }, {
      keep: false,
      s: 0,
      why: "not judged",
    }],
  );
  assertEquals(judge.parseChecks("nope", 1), null);
  const d = judge.parseDraft(
    '{"keep":true,"q":"  بازی موقع اسکرین‌شات کرش می‌کنه ","a":"کیفیت اسکرین‌شات رو مثل عکس کم کن","c":"خطا","k":"اسکرین شات,کرش","p":["P1"],"s":91}',
  )!;
  assertEquals([d.keep, d.q, d.c, d.p, d.s], [true, "بازی موقع اسکرین‌شات کرش می‌کنه", "خطا", ["P1"], 91]);
  assertEquals(judge.parseDraft('{"keep":true,"q":"یه سوال طولانی","a":"بیا پی وی"}')!.keep, false, "not a solution");
  assertEquals(judge.parseDraft('{"keep":true,"q":"x","a":"y","c":"؟"}')!.c, "سایر");
  assert(judge.ignoredUser(7999822666) && judge.ignoredUser("7999822666"));
  assert(judge.ignoredUser(42, 42), "the bot itself");
  assert(!judge.ignoredUser(7244631843) && !judge.ignoredUser(null));
  const msgs = judge.verifyMessages("## T1\nA: سوال؟", [{ q: "سوال", a: "جواب" }]);
  assert(msgs[0].content.includes("ساختگیه") && msgs[1].content.includes('[{"i":0,"q":"سوال","a":"جواب"}]'));
});

Deno.test("Telegram Desktop export → inbox rows", () => {
  const now = Date.UTC(2026, 11, 6);
  const data = {
    messages: [
      { id: 1, type: "message", date_unixtime: String(now / 1000 - 3600), from_id: "user77", text: "سوال؟" },
      {
        id: 2,
        type: "message",
        date_unixtime: String(now / 1000 - 3500),
        from_id: "user88",
        reply_to_message_id: 1,
        text: ["جواب با ", { type: "link", text: "https://x.y" }],
        photo: "photos/p.jpg",
      },
      { id: 3, type: "service", date_unixtime: String(now / 1000), text: "" },
      { id: 4, type: "message", date_unixtime: String(now / 1000), from_id: "user8000000001", text: "ربات" },
      { id: 5, type: "message", date_unixtime: String(now / 1000), from_id: "user9", text: "/wordle" },
      { id: 6, type: "message", date_unixtime: String(now / 1000 - 400 * 86400), from_id: "user9", text: "قدیمی" },
    ],
  };
  const rows = admin.exportRows(data, now);
  assertEquals(rows.map((r: any) => r.message_id), [1, 2]);
  assertEquals([rows[1].reply_to, rows[1].body, rows[1].photo, rows[1].user_id], [1, "جواب با https://x.y", true, 88]);
});

Deno.test("not a solution: requests for details, offers of help, PV — only short texts", () => {
  for (
    const s of [
      "اطلاعات بیشتر بده راجع بهش",
      "آره چرا که نه مشکلت رو دقیق شرح بده",
      "بیا پی وی",
      "اسکرین شات بفرست ببینم",
      "منم همین مشکل رو دارم",
      "چه مشکلی داری؟",
      "باشه",
    ]
  ) assert(kb.isNonSolution(s), s);
  for (
    const s of [
      "دات‌نت ۴.۸ رو نصب کن و ری‌استارت کن",
      "مشکلت رو با آپدیت CSP به ۰.۲ حل کن",
      "از تنظیمات Controls تیک Combine pedals رو بزن. " + "اگه درست نشد بیشتر توضیح بده. ".repeat(4),
    ]
  ) assert(!kb.isNonSolution(s), s);
});

Deno.test("cached answers keep the ids of the cards they used", async () => {
  const { readCached } = await import("../../supabase/functions/uhm-ai-assistant/group.ts");
  assertEquals(readCached('{"t":"جواب","ids":[7,"9"]}'), { text: "جواب", ids: [7, 9] });
  assertEquals(readCached("جواب ساده"), { text: "جواب ساده", ids: [] });
  assertEquals(readCached('{"t": broken'), { text: '{"t": broken', ids: [] });
});

Deno.test("card prompt: at most 5 candidates are sent, each cut short", () => {
  const cards = Array.from({ length: 5 }, (_, i) => ({ id: i, problem: `مشکل ${i}`, solution: "ب".repeat(900) }));
  const msgs = kb.buildKbMessages("سوال؟", cards);
  assert(msgs[0].content.includes("[5] مشکل: مشکل 4"));
  assert(msgs[0].content.length < 5 * 520 + 1500, String(msgs[0].content.length));
  assertEquals(kb.CARDS_PER_ANSWER, 5);
});
