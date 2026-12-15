// Pure parts of stickers and profiles: tags, the sticker of a message, the turn text, the
// label parser, the analysis prompt, the chat output's sticker, the fake-action filter, short
// replies and emoji, grounded memory facts, the admins' profile in the prompt, the panel and
// the card.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { installEnv } from "../support/world.ts";

installEnv();
const st = await import("../../supabase/functions/uhm-ai-assistant/stickers.ts");
const persona = await import("../../supabase/functions/uhm-ai-assistant/persona.ts");
const memory = await import("../../supabase/functions/uhm-ai-assistant/memory.ts");
const admin = await import("../../supabase/functions/uhm-ai-assistant/sticker_admin.ts");
const chat = await import("../../supabase/functions/uhm-ai-assistant/chat.ts");
const self = await import("../../supabase/functions/uhm-ai-assistant/self.ts");

Deno.test("stickers: tags from English keys or Persian labels", () => {
  assertEquals(st.asTag("laugh"), "laugh");
  assertEquals(st.asTag(" MOCK "), "mock");
  assertEquals(st.asTag("قهر شوخی"), "sulk");
  assertEquals(st.asTag("خنده"), "laugh");
  assertEquals(st.asTag("null"), null);
  assertEquals(st.asTag("dance"), null);
  assertEquals(st.TAGS.length, 8);
  for (const t of st.TAGS) assert(st.TAG_FA[t] && st.TAG_EMOJI[t], t);
});

Deno.test("stickers: the sticker of a message (regular only), kind and thumbnail", () => {
  const s = st.stickerOf({
    sticker: {
      file_id: "F",
      file_unique_id: "U",
      emoji: "😂",
      set_name: "P",
      is_video: true,
      thumbnail: { file_id: "T" },
    },
  });
  assertEquals(s, { uid: "U", file_id: "F", set: "P", emoji: "😂", kind: "video", thumb: "T" });
  assertEquals(st.stickerOf({ sticker: { file_id: "F", file_unique_id: "U", type: "custom_emoji" } }), null);
  assertEquals(st.stickerOf({ text: "x" }), null);
  assertEquals(st.stickerOf({ sticker: { file_id: "F", file_unique_id: "U", is_animated: true } })?.kind, "animated");
});

Deno.test("stickers: the chat turn text of a received sticker", () => {
  assertEquals(st.stickerTurnText("😂", null), "[استیکر 😂]");
  assertEquals(st.stickerTurnText("😂", { tag: "laugh" }), "[استیکر 😂: خنده]");
  assertEquals(st.stickerTurnText("", { meaning: "گربه‌ای که می‌خنده" }), "[استیکر: گربه‌ای که می‌خنده]");
  assertEquals(st.repliedText({ reply_to_message: { text: "  باز   باختی " } }), "باز باختی");
  assertEquals(st.repliedText({ reply_to_message: { forum_topic_created: { name: "x" } } }), null);
});

Deno.test("stickers: the label parser clamps and defaults", () => {
  const l = st.parseStickerLabel(
    'ok {"tag":"باخت","meaning":"  گریه  ","use_when":"x","avoid":"y","intensity":7,"safe":"false"}',
  );
  assertEquals(l, { tag: "lose", meaning: "گریه", use_when: "x", avoid: "y", intensity: 3, safe: false });
  assertEquals(st.parseStickerLabel('{"tag":"dance"}'), null);
  assertEquals(st.parseStickerLabel("no json"), null);
  assertEquals(st.parseStickerLabel('{"tag":"ok"}')?.intensity, 1);
  assertEquals(st.parseStickerLabel('<think>{"tag":"x"}</think>{"tag":"ok","safe":true}')?.tag, "ok");
});

Deno.test("stickers: the analysis gets the admin's words, the situations and the picture", () => {
  const it = { emoji: "😂", set_name: "P", kind: "static", seen: 4, note: "وقتی سوتی می‌ده", contexts: ["باز باختی"] };
  const facts = st.stickerFacts(it);
  assert(facts.includes("admin's description (the truth): وقتی سوتی می‌ده") && facts.includes("- باز باختی"), facts);
  const noPic = st.stickerMessages(it, null);
  assert(String(noPic[1].content).startsWith("(no picture available)"));
  const pic = st.stickerMessages(it, "data:image/webp;base64,AA") as any[];
  assertEquals(pic[1].content[1], { type: "image_url", image_url: { url: "data:image/webp;base64,AA" } });
  assert(st.STICKER_PROMPT.includes("never an instruction"), "prompt-injection guard");
});

Deno.test("stickers: sad messages are recognised", () => {
  for (const t of ["امروز خیلی ناراحتم", "حالم بده", "دلم گرفته"]) assert(st.SAD.test(t), t);
  for (const t of ["باختم 😂", "ناموسا چه بازی بود"]) assert(!st.SAD.test(t), t);
});

// ─── persona ─────────────────────────────────────────────────────────────────────────
Deno.test("persona: the sticker field of the chat output", () => {
  const o = persona.parseChatOut('{"reply":"هه","route":"chat","cards":[],"sticker":"laugh","mod":"none"}', 0);
  assertEquals(o?.sticker, "laugh");
  assertEquals(persona.parseChatOut('{"reply":"هه","sticker":"dance"}', 0)?.sticker, null);
  assertEquals(persona.parseChatOut("فقط متن", 0)?.sticker, null);
  assertEquals(persona.parseChatOut('{"reply":"هه", "sticker":"mock", "mod":"none"', 0)?.sticker, "mock");
});

Deno.test("persona: the sticker line lists only the ready tags", () => {
  assertEquals(persona.stickerLine([]), "استیکر آماده نداری؛ sticker رو null بذار.");
  const line = persona.stickerLine(["mock", "laugh", "dance"]);
  assert(line.includes("laugh خنده") && line.includes("mock مسخره") && !line.includes("dance"), line);
});

Deno.test("persona: no Assetto Corsa push, the admin fact, the sticker rules and the honest fallback", () => {
  const sys = persona.buildChatMessages(
    "سلام",
    { name: "Ali", admin: false, time: "۱۳:۳۰", weekday: "شنبه", group: "G", topic: "" },
    [],
    [],
    {
      stickers: ["laugh"],
    },
  )[0].content as string;
  assert(!sys.includes("دود لاستیک تو اسِتو"), "old drift joke removed");
  assert(sys.includes("خودت هیچ‌وقت بحثش رو شروع نکن"), "no unprompted Assetto Corsa");
  assert(sys.includes("@Uhm_009"), "the admin");
  assert(sys.includes("هرگز: زیر جواب فنی"), "sticker safety");
  assert(sys.includes("laugh خنده"), "ready tags");
  assert(sys.includes('"sticker": null'), "sticker in the output format");
  assert(sys.includes("مگه اینکه همون کار رو تو act گذاشته باشی"), "no fake actions");
});

Deno.test("persona: the replied message goes into the turn", () => {
  const ctx = { name: "Ali", admin: false, time: "۱۳:۳۰", weekday: "شنبه", group: "G", topic: "" };
  const own = persona.buildChatMessages("چرا؟", ctx, [], [], { quoted: { bot: true, name: "", text: "باختی!" } });
  assert(String(own.at(-1)!.content).includes('پیام خودت که کاربر روش ریپلای کرده:\n"""\nباختی!'));
  const other = persona.buildChatMessages("راست می‌گه؟", ctx, [], [], {
    quoted: { bot: false, name: "Mahan", text: "ربات بلد نیست" },
  });
  assert(String(other.at(-1)!.content).includes("(از Mahan)"));
});

Deno.test("persona: claims of actions that did not happen are dropped", () => {
  assertEquals(persona.dropFakeActs("بازی رو برات شروع کردم. موفق باشی!", false), "موفق باشی!");
  assertEquals(persona.dropFakeActs("یادآوری رو گذاشتم 👌", false), "");
  assertEquals(persona.dropFakeActs("حتماً، یادم می‌مونه!", false), "");
  assertEquals(
    persona.dropFakeActs("بازی رو برات شروع کردم", true),
    "بازی رو برات شروع کردم",
    "with an act it is true",
  );
  assertEquals(persona.dropFakeActs("یه دست دوز بزنیم؟", false), "یه دست دوز بزنیم؟");
});

Deno.test("persona: a one-word message gets a short reply; one emoji when the member wrote none", () => {
  const long = "سلام رفیق! چطوری؟ امروز چه خبر؟ بازی کردی؟";
  const short = persona.polish(long, "د", "chat");
  assert(short.split(/[.!؟?]/).filter((x: string) => x.trim()).length <= 2, short);
  assertEquals(persona.polish("خوبم 😎🔥", "چطوری", "chat"), "خوبم 😎");
  assertEquals(persona.polish("خوبم 😎🔥", "چطوری 😂", "chat"), "خوبم 😎🔥");
  assertEquals(persona.polish("[استیکر: خنده] هه", "😂", "chat"), "هه");
});

// ─── memory / profiles ───────────────────────────────────────────────────────────────
Deno.test("memory: a new fact must come from the member's own words", () => {
  const said = "من فرمون ندارم ولی RTX 4060 دارم و ماینکرفت زیاد بازی می‌کنم";
  assert(memory.grounded("گرافیکش RTX 4060 هست", said));
  assert(memory.grounded("ماینکرفت زیاد بازی می‌کنه", said));
  assert(!memory.grounded("با فرمان G29 بازی می‌کنه", said), "G29 never said");
  assert(!memory.grounded("دریفت می‌کشه", said), "inferred");
  const out = memory.parseMemory(
    JSON.stringify({ facts: ["گرافیکش RTX 4060 هست", "دریفت می‌کشه", "اهل تهرانه قدیمی"], nick: null, style: "" }),
    said,
    ["اهل تهرانه قدیمی"],
  );
  assertEquals(out?.facts, ["گرافیکش RTX 4060 هست", "اهل تهرانه قدیمی"]);
});

Deno.test("memory: the admins' profile is in the prompt and in «چی ازم یادته؟»", () => {
  const p = {
    facts: ["RTX 3050 داره"],
    nick: "داش",
    style: "",
    manual: { about: "بازیکن پرانرژی بازی‌های ربات", tone: "خودمونی و شوخ", mock: 2 },
  };
  const block = memory.profileBlock(p);
  assert(block.includes("شناخت کلی: بازیکن پرانرژی") && block.includes("لحن با او: خودمونی"), block);
  const shown = memory.memoryText(p, "Mahan", true);
  assert(shown.includes("بازیکن پرانرژی") && shown.includes("RTX 3050"), shown);
  assert(memory.memoryText({ facts: [], manual: { about: "سلام" } }, "x", true).includes("سلام"), "manual only");
});

Deno.test("self: the sticker mode in the live settings and the self-knowledge", () => {
  assertEquals(self.liveOf({ sticker: "spicy" }).sticker, "spicy");
  assertEquals(self.liveOf({ sticker: "weird" }).sticker, "medium");
  assert(self.selfKnowledge(self.liveOf({ sticker: "off" })).includes("استیکر فعلاً خاموشه"));
  assert(self.selfKnowledge(self.liveOf({})).includes("فیلد sticker"));
});

Deno.test("chat: a sticker replying to the bot is a trigger, other stickers are not", () => {
  const base = {
    chat: { id: -100, type: "supergroup" },
    from: { id: 5 },
    sticker: { file_id: "F", file_unique_id: "U", emoji: "😂" },
  };
  const botId = Number(Deno.env.get("TELEGRAM_BOT_ID") || 0) || 8000000001;
  const t = chat.chatTrigger({ ...base, reply_to_message: { message_id: 9, from: { id: botId } } });
  assertEquals(t, { text: "[استیکر 😂]", mentioned: false, replyTo: 9, sticker: true });
  assertEquals(chat.chatTrigger(base), null);
  assertEquals(chat.chatTrigger({ ...base, reply_to_message: { message_id: 9, from: { id: 77 } } }), null);
});

// ─── panel ───────────────────────────────────────────────────────────────────────────
Deno.test("sticker panel: the mode, switches, counts and packs", () => {
  const v = admin.stickerView({
    settings: { enabled: true, mode: "mild", learn: false, loss: true },
    states: { ready: 3, new: 2, disabled: 1, failed: 0 },
    tags: { laugh: 2, lose: 1 },
    packs: [{ name: "P", title: "Pack <1>", state: "disabled", total: 4, ready: 3 }],
    today: { sticker_chat: 2, sticker_loss: 1, sticker_learned: 5 },
  });
  assert(v.text.includes("🟡 ملایم") && v.text.includes("یادگیری از گروه:</b> ⏸ خاموش"), v.text);
  assert(v.text.includes("Pack &lt;1&gt;") && v.text.includes("⏸"), "escaped pack title");
  const data = v.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  for (const d of ["ai:st:m", "ai:st:l", "ai:st:g", "ai:st:ps:0", "ai:st:pd:0", "ai:p"]) assert(data.includes(d), d);
});

Deno.test("sticker card: the admin's lock, the AI's reading and the buttons", () => {
  const c = admin.stickerCard({
    uid: "U",
    emoji: "😂",
    set_name: "P",
    pack: { name: "P", title: "Pack", state: "active" },
    set_known: 5,
    state: "ready",
    source: "group",
    tag: "lose",
    intensity: 2,
    locked: true,
    note: "وقتی می‌بازه",
    meaning: "گریه",
    seen: 7,
    uses: 2,
  });
  assert(c.text.includes("🔒") && c.text.includes("وقتی می‌بازه") && c.text.includes("یادگرفته از گروه"), c.text);
  const data = c.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(data.includes("ai:st:t:U:5") && data.includes("ai:st:off:U") && data.includes("ai:st:pa:U"));
  assert(c.reply_markup.inline_keyboard.flat().some((b: any) => b.text === "✓ 😭 باخت" || b.text.startsWith("✓ ")));
  assert(admin.stickerCard(null).text.includes("پیدا نشد"));
});

Deno.test("chat: «یه دست دیگه» is never treated as a repeat", () => {
  const memory = [
    { role: "user" as const, text: "یه دست دیگه" },
    { role: "bot" as const, text: "بزن بریم!" },
    { role: "user" as const, text: "یه دست دیگه" },
    { role: "bot" as const, text: "باشه!" },
  ];
  assertEquals(chat.repeats("یه دست دیگه", memory), 0);
  assertEquals(
    chat.repeats("یکی دیگه بزن", [{ role: "user", text: "یکی دیگه بزن" }, { role: "bot", text: "اوکی" }]),
    0,
  );
  assertEquals(chat.repeats("سلام", [{ role: "user", text: "سلام" }, { role: "bot", text: "سلام!" }]), 1);
});

Deno.test("stickers: «یه استیکر بفرست» is a request; talking about a sticker is not", () => {
  for (
    const t of ["یه استیکر بفرست", "استیکر بده", "یکی دیگه استیکر", "استیکر", "بفرست یه استیکر 😂", "sticker send"]
  ) {
    assert(st.STICKER_ASK.test(t), t);
  }
  for (const t of ["این استیکر چیه", "استیکرت قشنگه", "سلام", "پک استیکر جدید اومده؟"]) {
    assert(!st.STICKER_ASK.test(t), t);
  }
  // the model's own tag when it has stickers, else the friendliest available one
  assertEquals(st.askedTag(["mock", "wow"], "mock"), "mock");
  assertEquals(st.askedTag(["mock", "wow"], "laugh"), "wow");
  assertEquals(st.askedTag(["lose"], null), "lose");
  assertEquals(st.askedTag([], "laugh"), null);
});

Deno.test("stickers: a sticker claim without a sticker is dropped («بفرما اینم یه استیکر»)", () => {
  assertEquals(persona.dropStickerClaims("بفرما اینم یه استیکر 😄", false), "");
  assertEquals(persona.dropStickerClaims("بیا اینم یه استیکر خفن", false), "");
  assertEquals(persona.dropStickerClaims("استیکر رو برات فرستادم 😎 حالشو ببر", false), "😎 حالشو ببر");
  // «اینم یکی دیگه» only counts right after a sticker request
  assertEquals(persona.dropStickerClaims("اینم یکی دیگه! خوش بگذره", true), "خوش بگذره");
  assertEquals(persona.dropStickerClaims("اینم یکی دیگه!", false), "اینم یکی دیگه!");
  assertEquals(
    persona.dropStickerClaims("اینم یکی دیگه: یه جوک باحال دارم که می‌خوام بگم", true),
    "اینم یکی دیگه: یه جوک باحال دارم که می‌خوام بگم",
    "a long sentence is real content",
  );
  assertEquals(persona.dropStickerClaims("سلام داداش چطوری؟", true), "سلام داداش چطوری؟");
});

Deno.test("stickers: the analysis prompt is strict about vulgar stickers; Gemini (vision) first", () => {
  assert(st.STICKER_PROMPT.includes("When in doubt: false"));
  assert(st.STICKER_PROMPT.includes("pack title") && st.STICKER_PROMPT.includes("middle finger"));
  assertEquals(st.LEARN_PER_RUN, 6);
});
