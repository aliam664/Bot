// Stickers end to end (fake Telegram, database and AI providers): an admin teaches a sticker in
// private (card, tag / strength buttons, «✍️ معنیش رو بگم», the whole pack), the panel switches,
// group stickers are learned without claiming the update, a sticker replying to the bot is a
// chat turn, the chat model's sticker goes out after the reply (never under a sad message or a
// card answer, alone when the reply is empty), the cron teases game losers and labels queued
// stickers.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import {
  ADMIN,
  bot,
  callback,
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
const auto = await import("../../supabase/functions/uhm-ai-assistant/auto.ts");
const mod = await import("../../supabase/functions/uhm-ai-assistant/moderation.ts");
const stickers = await import("../../supabase/functions/uhm-ai-assistant/stickers.ts");
const chat = await import("../../supabase/functions/uhm-ai-assistant/chat.ts");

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
const groupSends = (t: TraceEntry[]) => tgCalls(t, "sendMessage").filter((b) => b.chat_id === GROUP);
const buttons = (body: any) => (body?.reply_markup?.inline_keyboard || []).flat() as any[];

const gemini = { key_id: 1, provider: "gemini", model: "gemini-2.5-flash", secret: FAKE.gemini };
const groq = { key_id: 2, provider: "groq", model: "openai/gpt-oss-120b", secret: FAKE.groq };
const answer = (content: string) => ({ __status: 200, __body: { choices: [{ message: { content } }] } });
const out = (v: Record<string, unknown>) =>
  answer(JSON.stringify({ reply: "", route: "chat", cards: [], mod: "none", why: "", ...v }));
const tag = (text: string, extra: Record<string, unknown> = {}) => groupMsg(`@UHM009_BOT ${text}`, extra);

const STICKER = {
  file_id: "FILE-1",
  file_unique_id: "U1",
  type: "regular",
  emoji: "😂",
  set_name: "UhmPack",
  is_animated: false,
  is_video: false,
  width: 512,
  height: 512,
};
const CARD = {
  uid: "U1",
  file_id: "FILE-1",
  set_name: "UhmPack",
  emoji: "😂",
  kind: "static",
  source: "admin",
  state: "new",
  tag: null,
  intensity: 1,
  seen: 0,
  uses: 0,
  set_known: 1,
  pack: null,
};
const admin = { from: user(ADMIN), chat: privateChat(ADMIN) };

const claim = (texts: string[], extra: Record<string, unknown> = {}) => ({
  ok: true,
  chat_id: GROUP,
  user_id: 501,
  message_id: 777,
  texts,
  memory: [],
  mod: "on",
  keep: 15,
  profile: null,
  stickers: ["laugh", "mock", "lose"],
  live: { photo: true, photo_daily: 3, memory: true, remind: true, mod: "on", keep: 15, sticker: "medium" },
  ...extra,
});
const chatDb = (texts: string[], extra: Record<string, unknown> = {}, db: Record<string, unknown> = {}) => ({
  "rpc:uhm_ai_chat_push": { id: 91 },
  "rpc:uhm_ai_chat_claim": claim(texts, extra),
  "rpc:uhm_ai_candidates": [gemini, groq],
  "rpc:uhm_ai_memory_turn": { due: false, turns: 3 },
  "rpc:uhm_ai_sticker_pick": { uid: "U9", file_id: "PICK-9", tag: "laugh", intensity: 1 },
  ...db,
});

/** An RPC that answers `first` once, then an empty list (the queue ran dry). */
const once = (first: unknown) => {
  let n = 0;
  return () => (n++ === 0 ? first : []);
};

// ─── admin: teach in private ─────────────────────────────────────────────────────────
Deno.test("stickers: an admin's sticker in private is kept and gets its card with the teach buttons", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "", { text: undefined, sticker: STICKER }) },
    db: { "rpc:uhm_ai_sticker_add": CARD },
  });
  assertEquals(response(t), { handled: true });
  const add = rpcBodies(t, "sticker_add")[0];
  assertEquals([add.p_uid, add.p_file_id, add.p_set, add.p_emoji, add.p_kind, add.p_by], [
    "U1",
    "FILE-1",
    "UhmPack",
    "😂",
    "static",
    ADMIN,
  ]);
  const card = tgCalls(t, "sendMessage")[0];
  assert(card.text.includes("در صف بررسی"), card.text);
  const data = buttons(card).map((b) => b.callback_data);
  assert(data.includes("ai:st:t:U1:0") && data.includes("ai:st:i:U1:3"), "tag and strength buttons");
  assert(data.includes("ai:st:n:U1") && data.includes("ai:st:off:U1"), "describe / switch off");
  assert(data.includes("ai:st:pa:U1"), "add the whole pack");
});

Deno.test("stickers: a member's sticker in private is not the assistant's", async () => {
  const t = await run({ request: { headers: hook, body: privateMsg(501, "", { text: undefined, sticker: STICKER }) } });
  assertEquals(rpcBodies(t, "sticker_add").length, 0);
});

Deno.test("stickers: the tag and strength buttons lock the admin's choice", async () => {
  const t = await run({
    request: { headers: hook, body: callback("ai:st:t:U1:1", admin) },
    db: {
      "rpc:uhm_ai_sticker_set": null,
      "rpc:uhm_ai_sticker_get": { ...CARD, tag: "mock", locked: true, state: "ready" },
    },
  });
  assertEquals(rpcBodies(t, "sticker_set")[0], { p_uid: "U1", p_tag: "mock" });
  const edited = tgCalls(t, "editMessageText")[0];
  assert(edited.text.includes("مسخره") && edited.text.includes("🔒"), edited.text);

  const t2 = await run({
    request: { headers: hook, body: callback("ai:st:i:U1:3", admin) },
    db: { "rpc:uhm_ai_sticker_get": CARD },
  });
  assertEquals(rpcBodies(t2, "sticker_set")[0], { p_uid: "U1", p_intensity: 3 });
});

Deno.test("stickers: «✍️ معنیش رو بگم» → the admin's words go to the sticker", async () => {
  const t = await run({ request: { headers: hook, body: callback("ai:st:n:U1", admin) } });
  assertEquals(rpcBodies(t, "session_put")[0], { p_user: ADMIN, p_state: "st_note", p_data: { uid: "U1" } });
  const t2 = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "وقتی یکی تو بازی می‌بازه و کری می‌خونه") },
    db: {
      "rpc:uhm_ai_session_get": { state: "st_note", data: { uid: "U1" } },
      "rpc:uhm_ai_sticker_set": { ...CARD, note: "وقتی یکی تو بازی می‌بازه و کری می‌خونه" },
    },
  });
  assertEquals(rpcBodies(t2, "sticker_set")[0], { p_uid: "U1", p_note: "وقتی یکی تو بازی می‌بازه و کری می‌خونه" });
  assert(tgCalls(t2, "sendMessage")[0].text.includes("ثبت شد"));
});

Deno.test("stickers: «📦 کل پک رو اضافه کن» queues every regular sticker of the set", async () => {
  const set = {
    name: "UhmPack",
    title: "Uhm Pack",
    sticker_type: "regular",
    stickers: [
      { ...STICKER },
      {
        ...STICKER,
        file_id: "FILE-2",
        file_unique_id: "U2",
        emoji: "🗿",
        is_video: true,
        thumbnail: { file_id: "TH2" },
      },
    ],
  };
  const t = await run({
    request: { headers: hook, body: callback("ai:st:pa:U1", admin) },
    db: {
      "rpc:uhm_ai_sticker_get": CARD,
      "rpc:uhm_ai_sticker_pack_add": { added: 1, total: 2, queued: 2 },
    },
    tg: { getStickerSet: set },
  });
  const add = rpcBodies(t, "sticker_pack_add")[0];
  assertEquals([add.p_name, add.p_title, add.p_by], ["UhmPack", "Uhm Pack", ADMIN]);
  assertEquals(add.p_items[1], { uid: "U2", file_id: "FILE-2", emoji: "🗿", kind: "video", thumb: "TH2" });
  assert(tgCalls(t, "editMessageText")[0].text.includes("Uhm Pack"));
});

Deno.test("stickers: the panel cycles the mode and lists the packs", async () => {
  const VIEW = {
    settings: { enabled: true, mode: "medium", learn: true, loss: true },
    states: { ready: 12, new: 3 },
    tags: { laugh: 5, mock: 4 },
    sources: { pack: 10, group: 5 },
    packs: [{ name: "UhmPack", title: "Uhm Pack", state: "active", total: 15, ready: 12 }],
    today: { sticker_chat: 4 },
  };
  const shown = await run({
    request: { headers: hook, body: callback("ai:st", admin) },
    db: { "rpc:uhm_ai_sticker_view": VIEW },
  });
  const panel = tgCalls(shown, "editMessageText")[0];
  assert(panel.text.includes("🟠 متوسط") && panel.text.includes("Uhm Pack"), panel.text);
  const t = await run({
    request: { headers: hook, body: callback("ai:st:m", admin) },
    db: { "rpc:uhm_ai_sticker_view": VIEW },
  });
  assertEquals(rpcBodies(t, "sticker_settings")[0], { p_mode: "spicy" });
  const del = await run({
    request: { headers: hook, body: callback("ai:st:pdy:0", admin) },
    db: { "rpc:uhm_ai_sticker_view": VIEW },
  });
  assertEquals(rpcBodies(del, "sticker_pack_delete")[0], { p_name: "UhmPack" });
});

Deno.test("stickers: the main panel has the «🎭 استیکرها» button", async () => {
  const t = await run({
    request: { headers: hook, body: privateMsg(ADMIN, "/ai") },
    db: {
      "rpc:uhm_ai_admin_view": {
        now: "2026-12-05T10:00:03Z",
        settings: { enabled: true, user_daily: 5, group_daily: 40, min_gap_seconds: 20 },
        capacity: { available: 2, slots: 3, keys: 1 },
        waiting: 0,
        today: {},
        keys: [],
      },
    },
  });
  const all = [...tgCalls(t, "sendMessage"), ...tgCalls(t, "editMessageText")];
  assert(all.some((b) => buttons(b).some((x) => x.callback_data === "ai:cat:c")), "panel category");
  const cat = await run({ request: { headers: hook, body: callback("ai:cat:c", admin) } });
  assert(
    tgCalls(cat, "editMessageText").some((b) => buttons(b).some((x) => x.callback_data === "ai:st")),
    "panel button",
  );
});

// ─── groups: learning and chat ───────────────────────────────────────────────────────
Deno.test("stickers: a group sticker is learned with its context and the chain goes on", async () => {
  const t = await run({
    request: {
      headers: hook,
      body: groupMsg(undefined, { sticker: STICKER, ...replyTo(user(502), { text: "باز باختی 😂" }) }),
    },
  });
  assertEquals(response(t), { handled: false });
  const seen = rpcBodies(t, "sticker_seen")[0];
  assertEquals([seen.p_chat, seen.p_user, seen.p_uid, seen.p_reply_text], [GROUP, 501, "U1", "باز باختی 😂"]);
  assertEquals(rpcBodies(t, "chat_push").length, 0);
});

Deno.test("stickers: a sticker replying to the bot is a chat turn with what the bot knows about it", async () => {
  const calls: any[] = [];
  const t = await run({
    request: {
      headers: hook,
      body: groupMsg(undefined, { sticker: STICKER, ...replyTo(bot, { text: "دوز هم باختی؟" }) }),
    },
    db: chatDb(["[استیکر 😂: خنده]"], {}, { "rpc:uhm_ai_sticker_seen": { known: true, tag: "laugh", meaning: "" } }),
    http: { "generativelanguage.googleapis.com": (b: any) => (calls.push(b), out({ reply: "به چی می‌خندی؟ 😄" })) },
  });
  assertEquals(response(t), { handled: true });
  const push = rpcBodies(t, "chat_push")[0];
  assertEquals([push.p_text, push.p_reply_to], ["[استیکر 😂: خنده]", 600]);
  const user = calls[0].messages.at(-1).content;
  assert(user.includes("پیام خودت که کاربر روش ریپلای کرده") && user.includes("دوز هم باختی؟"), user);
  assertEquals(groupSends(t)[0].text, "به چی می‌خندی؟ 😄");
});

Deno.test("stickers: the model's sticker goes out right after the reply", async () => {
  const calls: any[] = [];
  const t = await run({
    request: { headers: hook, body: tag("باز تو دوز باختم 😂") },
    db: chatDb(["باز تو دوز باختم 😂"]),
    tg: { sendSticker: { message_id: 6101, chat: { id: GROUP } } },
    http: {
      "generativelanguage.googleapis.com": (
        b: any,
      ) => (calls.push(b), out({ reply: "یه دست دیگه؟ 😄", sticker: "laugh" })),
    },
  });
  const system = calls[0].messages[0].content;
  assert(system.includes("استیکرهای آماده") && system.includes("laugh خنده"), "the ready tags in the prompt");
  assertEquals(groupSends(t)[0].text, "یه دست دیگه؟ 😄");
  const pick = rpcBodies(t, "sticker_pick")[0];
  assertEquals([pick.p_chat, pick.p_user, pick.p_tag, pick.p_reason], [GROUP, 501, "laugh", "chat"]);
  const sent = tgCalls(t, "sendSticker")[0];
  assertEquals([sent.chat_id, sent.sticker, sent.reply_parameters.message_id], [GROUP, "PICK-9", 777]);
  assertEquals(rpcBodies(t, "bot_msg_add").filter((b) => b.p_kind === "chat").length >= 1, true);
});

Deno.test("stickers: a sticker alone answers when the reply is empty", async () => {
  const t = await run({
    request: { headers: hook, body: tag("😂😂😂") },
    db: chatDb(["😂😂😂"]),
    tg: { sendSticker: { message_id: 6100, chat: { id: GROUP } } },
    http: { "generativelanguage.googleapis.com": () => out({ reply: "", sticker: "laugh" }) },
  });
  assertEquals(groupSends(t).map((b) => b.text), []);
  assertEquals(tgCalls(t, "sendSticker").length, 1);
  const r = rpcBodies(t, "chat_reply")[0];
  assertEquals([r.p_message, r.p_text], [6100, "[استیکر: خنده]"]);
});

Deno.test("stickers: never under a sad message, a tag without ready stickers, or a card answer", async () => {
  const sad = await run({
    request: { headers: hook, body: tag("امروز خیلی ناراحتم") },
    db: chatDb(["امروز خیلی ناراحتم"]),
    http: { "generativelanguage.googleapis.com": () => out({ reply: "چی شده رفیق؟", sticker: "mock" }) },
  });
  assertEquals(rpcBodies(sad, "sticker_pick").length, 0);
  assertEquals(groupSends(sad)[0].text, "چی شده رفیق؟");

  const none = await run({
    request: { headers: hook, body: tag("خداحافظ") },
    db: chatDb(["خداحافظ"]),
    http: { "generativelanguage.googleapis.com": () => out({ reply: "خدافظ رفیق!", sticker: "bye" }) },
  });
  assertEquals(rpcBodies(none, "sticker_pick").length, 0, "bye has no ready sticker");

  const tech = await run({
    request: { headers: hook, body: tag("فرمانم کار نمی‌کنه چیکار کنم") },
    db: chatDb(["فرمانم کار نمی‌کنه چیکار کنم"]),
    http: { "generativelanguage.googleapis.com": () => out({ reply: "مطمئن نیستم", route: "ac", sticker: "laugh" }) },
  });
  assertEquals(rpcBodies(tech, "sticker_pick").length, 0);
});

Deno.test("stickers: a claimed action that did not happen is dropped from the reply", async () => {
  const t = await run({
    request: { headers: hook, body: tag("یه وردل بزن") },
    db: chatDb(["یه وردل بزن"]),
    http: { "generativelanguage.googleapis.com": () => out({ reply: "بازی رو برات شروع کردم. موفق باشی!" }) },
  });
  assertEquals(groupSends(t)[0].text, "موفق باشی!");
});

// ─── cron ────────────────────────────────────────────────────────────────────────────
Deno.test("stickers: the cron teases a game loser under the game message", async () => {
  const roll = stickers.dice.roll;
  stickers.dice.roll = () => 0;
  try {
    const t = await run({
      request: { headers: job, body: {} },
      db: {
        "rpc:uhm_ai_wait_take": { available: false },
        "rpc:uhm_ai_sticker_loss_due": true,
        "rpc:uhm_ai_sticker_losses": [{ kind: "dooz", game_id: 5, chat_id: GROUP, message_id: 321, loser: 502 }],
        "rpc:uhm_ai_sticker_pick": { uid: "U7", file_id: "LOSE-7", tag: "lose" },
      },
    });
    assertEquals(response(t).losses, 1);
    const pick = rpcBodies(t, "sticker_pick")[0];
    assertEquals([pick.p_user, pick.p_tag, pick.p_reason], [502, "lose", "loss"]);
    const sent = tgCalls(t, "sendSticker")[0];
    assertEquals([sent.sticker, sent.reply_parameters.message_id], ["LOSE-7", 321]);
    assertEquals(rpcBodies(t, "sticker_mocked")[0], { p_kind: "dooz", p_game: 5 });
  } finally {
    stickers.dice.roll = roll;
  }
});

Deno.test("stickers: the cron labels queued stickers with the AI (admin's words first)", async () => {
  const prompts: string[] = [];
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_sticker_learn_due": true,
      "rpc:uhm_ai_sticker_take": once([{
        uid: "U1",
        file_id: "FILE-1",
        kind: "animated",
        emoji: "😂",
        note: "وقتی یکی سوتی می‌ده",
        contexts: ["باز باختی"],
        seen: 3,
      }]),
      "rpc:uhm_ai_candidates": [groq],
      "rpc:uhm_ai_sticker_save": true,
    },
    http: {
      "api.groq.com": (b: any) => (
        prompts.push(String(b.messages[1].content)),
          answer(
            JSON.stringify({
              tag: "mock",
              meaning: "می‌خنده",
              use_when: "سوتی",
              avoid: "ناراحتی",
              intensity: 2,
              safe: true,
            }),
          )
      ),
    },
  });
  assertEquals(response(t).stickers, true);
  assert(prompts[0].includes("وقتی یکی سوتی می‌ده") && prompts[0].includes("باز باختی"), prompts[0]);
  const save = rpcBodies(t, "sticker_save")[0];
  assertEquals([save.p_uid, save.p_tag, save.p_intensity, save.p_safe], ["U1", "mock", 2, true]);
});

Deno.test("stickers: the cron analyses one sticker at a time, the picture with Gemini first", async () => {
  const order: string[] = [];
  const t = await run({
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_ai_wait_take": { available: false },
      "rpc:uhm_ai_sticker_learn_due": true,
      "rpc:uhm_ai_sticker_take": once([{ uid: "U2", file_id: "FILE-2", kind: "static", emoji: "😂", seen: 0 }]),
      "rpc:uhm_ai_candidates": [
        { key_id: 7, provider: "openrouter", model: "nvidia/nemotron-3.5-super-vl:free", secret: FAKE.openrouter },
        gemini,
      ],
      "rpc:uhm_ai_sticker_save": true,
    },
    tg: {
      getFile: { file_id: "FILE-2", file_path: "stickers/file_2.webp", file_size: 4 },
      "file_2.webp": { __status: 200, __text: "RIFF" },
    },
    http: {
      "generativelanguage.googleapis.com": () => (
        order.push("gemini"),
          answer(JSON.stringify({ tag: "laugh", meaning: "خنده", use_when: "", avoid: "", intensity: 1, safe: true }))
      ),
      "openrouter.ai": () => (order.push("openrouter"), { __status: 200, __body: { choices: [{ message: {} }] } }),
    },
  });
  assertEquals(order, ["gemini"]);
  assertEquals(rpcBodies(t, "sticker_take").map((b) => b.p_limit), [1, 1], "one at a time until the queue is empty");
  assertEquals(rpcBodies(t, "sticker_save")[0].p_tag, "laugh");
});

Deno.test("stickers: «یه استیکر بفرست» → a sticker even when the model named none (no member cool-down)", async () => {
  const t = await run({
    request: { headers: hook, body: tag("یه استیکر بفرست") },
    db: chatDb(["یه استیکر بفرست"]),
    tg: { sendSticker: { message_id: 6102, chat: { id: GROUP } } },
    http: { "generativelanguage.googleapis.com": () => out({ reply: "", sticker: null }) },
  });
  const pick = rpcBodies(t, "sticker_pick")[0];
  assertEquals([pick.p_tag, pick.p_reason], ["laugh", "ask"]);
  assertEquals(tgCalls(t, "sendSticker")[0].sticker, "PICK-9");
  assertEquals(groupSends(t).length, 0, "the sticker is the answer");
});

Deno.test("stickers: asked, but none is free → no «بفرما اینم یه استیکر», a short honest line", async () => {
  const t = await run({
    request: { headers: hook, body: tag("یکی دیگه استیکر") },
    db: chatDb(["یکی دیگه استیکر"], {}, { "rpc:uhm_ai_sticker_pick": null }),
    http: {
      "generativelanguage.googleapis.com": () => out({ reply: "بفرما اینم یه استیکر دیگه 😄", sticker: "laugh" }),
    },
  });
  assertEquals(tgCalls(t, "sendSticker").length, 0);
  assertEquals(groupSends(t)[0].text, chat.NO_STICKER_TEXT);
});
