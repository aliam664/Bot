// The reply bank's pure parts: the normalised sentence, what is close enough, what is kept,
// the name slot, which kept answer is given and the ready answers.
import { assert, assertEquals } from "../support/assert.ts";
import {
  bankable,
  bankNorm,
  bankWords,
  cannedReply,
  fillName,
  type KeepInput,
  matchScore,
  pickAnswer,
  similarity,
  withNameSlot,
} from "../../supabase/functions/uhm-ai-assistant/bank.ts";

Deno.test("bank: the sentence is compared without letters stretched, ZWNJ, punctuation, Arabic letters or the tag", () => {
  assertEquals(bankNorm("@UHM009_BOT سلاااام، خوبی؟؟ 😍"), "سلام خوبی");
  assertEquals(bankNorm("می‌خوام بازی کنم"), bankNorm("میخوام بازی کنم"));
  assertEquals(bankNorm("كيه ي"), "کیه ی");
  assertEquals(bankNorm("Salaaam KHOOBI?"), "salam khobi");
  assertEquals(bankNorm("😂😂😂"), "😂");
  assertEquals(bankNorm("..."), "");
  assertEquals(bankNorm("۱۲ تا"), "12 تا");
  assertEquals(bankWords("سلام خوبی چه خبر"), ["سلام", "خوبی", "چه", "خبر"]);
});

Deno.test("bank: short sentences must be the same; longer ones nearly; meaning needs a high score", () => {
  assertEquals(matchScore("سلام", { norm: "سلام" }), 1);
  assertEquals(matchScore("سلام", { norm: "سلامتی" }), 0);
  assert(matchScore("بهترین ماشین بازی کدومه", { norm: "بهترین ماشین بازی کدوم" }) > 0.86);
  assertEquals(matchScore("بهترین ماشین بازی کدومه", { norm: "بدترین پیست بازی کجاست" }), 0);
  // the same meaning in other words
  assert(matchScore("بهترین ماشین چیه", { norm: "کدوم خودرو از همه بهتره", sim: 0.93 }) >= 0.9);
  assertEquals(matchScore("بهترین ماشین چیه", { norm: "کدوم پیست قشنگ تره", sim: 0.8 }), 0);
  assert(similarity("abc", "abc") === 1 && similarity("", "x") === 0);
});

const keep = (v: Partial<KeepInput>): KeepInput => ({
  prompt: "سلام خوبی؟",
  reply: "سلام! توپم 😎 تو چطوری؟",
  route: "chat",
  mod: "none",
  act: null,
  again: 0,
  quotedOther: false,
  notes: 0,
  cards: 0,
  ...v,
});

Deno.test("bank: only general replies are kept", () => {
  assert(bankable(keep({})));
  assert(bankable(keep({ route: "bot", prompt: "تو چی بلدی", reply: "بازی، جدول، راهنما… 😎" })));
  assert(!bankable(keep({ mod: "mild" })), "behaviour");
  assert(!bankable(keep({ act: { type: "game" } })), "an action");
  assert(!bankable(keep({ cards: 1 })), "a card answer");
  assert(!bankable(keep({ again: 1 })), "a repeat");
  assert(!bankable(keep({ quotedOther: true })), "about another message");
  assert(!bankable(keep({ notes: 1 })), "special instructions");
  assert(!bankable(keep({ route: "game" })), "a game question");
  assert(!bankable(keep({ prompt: "آره" })), "context only");
  assert(!bankable(keep({ prompt: "چرا؟" })), "context only");
  assert(!bankable(keep({ prompt: "اینو ببین چی میگه" })), "points away");
  assert(!bankable(keep({ prompt: "اسمم چیه؟" })), "personal");
  assert(!bankable(keep({ prompt: "ساعت چنده", reply: "الان ساعت ۱۰ـه" })), "time");
  assert(!bankable(keep({ reply: "امروز جمعه‌ست" })), "time");
  assert(!bankable(keep({ reply: "برو @ali رو ببین" })), "a tag");
  assert(!bankable(keep({ reply: "یادمه گفتی 3060 داری" })), "memory");
  assert(!bankable(keep({ prompt: "[استیکر 😂]" })), "a sticker");
  assert(!bankable(keep({ prompt: "ربات کصکش" })), "vulgar");
});

Deno.test("bank: the member's name becomes a slot and the next member gets theirs", () => {
  const kept = withNameSlot("سلام علی! خوبی علی جان؟ علیرضا کجاست", ["علی", null, ""]);
  assertEquals(kept, "سلام {name}! خوبی {name} جان؟ علیرضا کجاست");
  assertEquals(fillName(kept, "Sara"), "سلام Sara! خوبی Sara جان؟ علیرضا کجاست");
  assertEquals(fillName("سلام {name}", ""), "سلام رفیق");
});

Deno.test("bank: the closest answers, in the member's script, never what was just said, least used first", () => {
  const items = [
    { id: 1, norm: "سلام خوبی", answer: "سلام! توپم", used: 9, used_at: "2026-12-05T09:00:00Z" },
    { id: 2, norm: "سلام خوبی", answer: "درود {name} 😎", used: 1, used_at: "2026-12-01T09:00:00Z" },
    { id: 3, norm: "سلام خوبی", answer: "salam! khobam", finglish: true },
    { id: 4, norm: "بارون میاد", answer: "☔️" },
  ];
  const first = () => 0;
  assertEquals(pickAnswer("سلام خوبی", items, { finglish: false, random: first })?.id, 2);
  assertEquals(pickAnswer("سلام خوبی", items, { finglish: true, random: first })?.id, 3);
  assertEquals(
    pickAnswer("سلام خوبی", items, { finglish: false, name: "Ali", avoid: ["درود Ali 😎"], random: first })?.id,
    1,
  );
  assertEquals(pickAnswer("یه چیز دیگه", items, { finglish: false }), null);
});

Deno.test("bank: ready answers for everyday short messages only", () => {
  const r = () => 0;
  assert(cannedReply("سلام", { finglish: false, name: "Ali", random: r })!.includes("Ali"));
  assert(cannedReply("salam", { finglish: true, random: r })!.startsWith("salam"));
  assert(cannedReply("مرسی داداش", { finglish: false, random: r })!.includes("خواهش"));
  assert(cannedReply("خخخخخ", { finglish: false, random: r }));
  assert(cannedReply("خدافظ", { finglish: false, random: r }));
  assert(cannedReply("چطوری؟", { finglish: false, random: r }));
  assertEquals(cannedReply("سلام چرا بازی تو گرافیک بالا کرش میکنه", { finglish: false }), null);
  assertEquals(cannedReply("نظرت درباره بارون چیه", { finglish: false }), null);
  assertEquals(cannedReply("سلام کصکش", { finglish: false }), null);
});
