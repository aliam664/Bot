// "👹 غول UHM" and inline dooz in uhm-dooz-gateway (docs/DOOZ_BOT.md): the start menu and its three
// entry points, moves with the engine's reply (the database is the referee), resign, rematch, the
// record, and inline mode (choices only in private chats, friends, the bot, inline callbacks).
// The referee itself is tested on a real database in tests/db/dooz_casual_db_test.ts.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, forwards, runFunction, telegramCalls } from "../support/harness.ts";
import { bot, callback, GROUP, groupMsg, hook, replyTo, user } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-dooz-gateway", { name: "dooz bot", request: { headers: hook, body }, ...extra });
}
const calls = (t: any[], method: string) => telegramCalls(t).filter((c) => c.method === method);
const rpc = (t: any[], name: string) => dbCalls(t).filter((c) => c.path.split("?")[0] === `rpc/${name}`);
const cells = (markup: any, size: number) => markup.inline_keyboard.slice(0, size).flat();

const game = (over: Record<string, any> = {}) => ({
  id: 31,
  mode: "bot",
  size: 3,
  chat_id: GROUP,
  message_id: 4242,
  inline_id: null,
  x_user: 501,
  x_name: "Ali",
  o_user: null,
  o_name: null,
  board: ".........",
  turn: "X",
  status: "playing",
  winner: null,
  line: null,
  last_cell: null,
  moves: 0,
  series: { games: 0, x: 0, o: 0, draws: 0 },
  ...over,
});

const inlineCb = (data: string, from = user(), inline = "INL-1") => ({
  update_id: 77001,
  callback_query: { id: "cbi", data, from, inline_message_id: inline, chat_instance: "ci" },
});

Deno.test("«/dooz bot», «/dooz ربات» and /dooz as a reply to the bot open the start menu", async () => {
  for (const u of [groupMsg("/dooz bot"), groupMsg("/dooz@UHM009_BOT ربات"), groupMsg("/dooz", replyTo(bot))]) {
    const t = await run(u);
    const [m] = calls(t, "sendMessage");
    assert(m.body.text.includes("غول UHM"), m.body.text);
    const data = m.body.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    assertEquals(data, ["dzb:n:501:3:h", "dzb:n:501:3:b", "dzb:n:501:5:h", "dzb:n:501:5:b", "dzb:hu:501", "dzb:x:501"]);
    assertEquals(rpc(t, "uhm_dooz_create").length, 0, "no league game");
  }
  // a stake as a reply to the bot is still a normal duel invitation
  const t = await run(groupMsg("/dooz 5", replyTo(bot)), {
    db: { "rpc:uhm_dooz_create": { error: "x" } },
  });
  assertEquals(rpc(t, "uhm_dooz_create").length, 1);
});

Deno.test("the invitation has «🤖 با ربات», which opens a menu for whoever presses it", async () => {
  const t = await run(groupMsg("/dooz"), {
    db: {
      "rpc:uhm_dooz_create": {
        game: { id: 5, chat_id: GROUP, status: "waiting", x_user_id: 501, x_name: "Ali", board: "........." },
      },
      "rpc:uhm_dooz_attach": true,
    },
  });
  const kb = calls(t, "sendMessage")[0].body.reply_markup.inline_keyboard.flat();
  assert(kb.some((b: any) => b.callback_data === "dzb:m"));
  const t2 = await run(callback("dzb:m", { from: user(777, { first_name: "Reza", last_name: "" }) }));
  const [m] = calls(t2, "sendMessage");
  assert(m.body.reply_markup.inline_keyboard[0][0].callback_data === "dzb:n:777:3:h");
});

Deno.test("the menu belongs to its owner; the start turns the menu into the board", async () => {
  const t = await run(callback("dzb:n:777:3:h"));
  assert(calls(t, "answerCallbackQuery")[0].body.show_alert);
  assertEquals(rpc(t, "uhm_dooz_casual_start").length, 0);

  const t2 = await run(callback("dzb:n:501:3:h"), { db: { "rpc:uhm_dooz_casual_start": { game: game() } } });
  const [s] = rpc(t2, "uhm_dooz_casual_start");
  assertEquals(s.body.p_mode, "bot");
  assertEquals(s.body.p_size, 3);
  assertEquals(s.body.p_chat, GROUP);
  assertEquals(s.body.p_message, 4242);
  assertEquals(s.body.p_x, 501);
  assertEquals(s.body.p_o, null);
  assertEquals(s.body.p_first, null);
  const [e] = calls(t2, "editMessageText");
  assertEquals(e.body.message_id, 4242);
  assertEquals(cells(e.body.reply_markup, 3).map((b: any) => b.callback_data)[4], "dzb:p:31:4");

  // the bot starts as ✕: it opens in a corner (3×3) / the centre (5×5)
  const t3 = await run(callback("dzb:n:501:3:b"), { db: { "rpc:uhm_dooz_casual_start": { error: "daily_cap" } } });
  const [s3] = rpc(t3, "uhm_dooz_casual_start");
  assertEquals(s3.body.p_x, null);
  assertEquals(s3.body.p_o, 501);
  assert([0, 2, 6, 8].includes(s3.body.p_first));
  assert(calls(t3, "answerCallbackQuery")[0].body.text.includes("فردا"));
  const t4 = await run(callback("dzb:n:501:5:b"), { db: { "rpc:uhm_dooz_casual_start": { error: "off" } } });
  assertEquals(rpc(t4, "uhm_dooz_casual_start")[0].body.p_first, 12);
});

Deno.test("a move goes to the referee together with the engine's (best) reply", async () => {
  const g = game({ board: "X...O....", moves: 2, last_cell: 4 });
  const t = await run(callback("dzb:p:31:8"), {
    db: {
      "rpc:uhm_dooz_casual_get": g,
      "rpc:uhm_dooz_casual_move": (b: any) => ({
        game: game({ board: "X...O...X", moves: 4, last_cell: b.p_bot }),
      }),
    },
  });
  const [m] = rpc(t, "uhm_dooz_casual_move");
  assertEquals(m.body.p_expect, "X...O....");
  assertEquals(m.body.p_cell, 8);
  assertEquals(m.body.p_user, 501);
  // X in two opposite corners, O in the centre: a corner reply loses to a fork → an edge
  assert([1, 3, 5, 7].includes(m.body.p_bot), String(m.body.p_bot));
  assertEquals(calls(t, "editMessageText").length, 1);

  // a winning human move needs no reply
  const w = game({ x_user: null, o_user: 501, o_name: "Ali", board: "XO.XO..X.", turn: "O", moves: 5 });
  const t2 = await run(callback("dzb:p:31:7"), {
    db: { "rpc:uhm_dooz_casual_get": w, "rpc:uhm_dooz_casual_move": { error: "occupied", game: w } },
  });
  assert(calls(t2, "answerCallbackQuery")[0].body.show_alert);
  assertEquals(rpc(t2, "uhm_dooz_casual_move").length, 0, "7 is taken: checked before the referee");
  const t3 = await run(callback("dzb:p:31:6"), {
    db: { "rpc:uhm_dooz_casual_get": w, "rpc:uhm_dooz_casual_move": { game: w } },
  });
  assertEquals(rpc(t3, "uhm_dooz_casual_move")[0].body.p_bot, 2, "the bot blocks 2-4-6");

  // strangers, other messages, finished cells
  const t4 = await run(callback("dzb:p:31:8", { from: user(999) }), { db: { "rpc:uhm_dooz_casual_get": g } });
  assert(calls(t4, "answerCallbackQuery")[0].body.text.includes("دو نفر دیگه"));
  const t5 = await run(callback("dzb:p:31:8", { messageId: 1 }), { db: { "rpc:uhm_dooz_casual_get": g } });
  assertEquals(rpc(t5, "uhm_dooz_casual_move").length, 0);
  const t6 = await run(callback("dzb:z"));
  assertEquals(dbCalls(t6).length, 0);
});

Deno.test("the finished board highlights the line; resign asks first; rematch on the same message", async () => {
  const won = game({ status: "won", winner: "O", line: [2, 4, 6], board: "XXO.O.O.X", last_cell: 6, moves: 6 });
  const t = await run(callback("dzb:qn:31"), { db: { "rpc:uhm_dooz_casual_get": won } });
  const e = calls(t, "editMessageText")[0].body;
  assert(e.text.includes("غول UHM برد"), e.text);
  const kb = cells(e.reply_markup, 3);
  assertEquals(kb.filter((b: any) => b.style === "success").length, 3);
  assertEquals(kb[2].text, "⭕");
  assert(kb.every((b: any) => b.callback_data === "dzb:z"));
  const rows = e.reply_markup.inline_keyboard.slice(3).flat().map((b: any) => b.callback_data);
  assert(rows.includes("dzb:a:31:h") && rows.includes("dzb:a:31:b") && rows.includes("dzb:r"));

  const live = game({ board: "X...O....", moves: 2, last_cell: 4 });
  const q = await run(callback("dzb:q:31"), { db: { "rpc:uhm_dooz_casual_get": live } });
  const confirm = calls(q, "editMessageText")[0].body.reply_markup.inline_keyboard.at(-1);
  assertEquals(confirm.map((b: any) => b.callback_data), ["dzb:qy:31", "dzb:qn:31"]);
  const y = await run(callback("dzb:qy:31"), {
    db: { "rpc:uhm_dooz_casual_get": live, "rpc:uhm_dooz_casual_resign": { game: { ...live, status: "resigned" } } },
  });
  assertEquals(rpc(y, "uhm_dooz_casual_resign")[0].body, { p_id: 31, p_user: 501 });

  const a = await run(callback("dzb:a:31:b"), {
    db: { "rpc:uhm_dooz_casual_get": won, "rpc:uhm_dooz_casual_start": { game: game({ id: 32 }) } },
  });
  const [s] = rpc(a, "uhm_dooz_casual_start");
  assertEquals([s.body.p_x, s.body.p_o, s.body.p_message], [null, 501, 4242]);
  assert([0, 2, 6, 8].includes(s.body.p_first));
  const busy = await run(callback("dzb:a:31:h"), { db: { "rpc:uhm_dooz_casual_get": live } });
  assertEquals(rpc(busy, "uhm_dooz_casual_start").length, 0);
});

Deno.test("record: popup and /mystats line", async () => {
  const rec = { bot3: { w: 0, d: 4, l: 1 }, bot5: { w: 2, d: 0, l: 3 }, friend: { w: 0, d: 0, l: 0 } };
  const t = await run(callback("dzb:r"), { db: { "rpc:uhm_dooz_casual_record": rec } });
  const a = calls(t, "answerCallbackQuery")[0].body;
  assert(a.show_alert && a.text.includes("مساوی ۴"), a.text);
  const t2 = await run(groupMsg("/mystats"), {
    db: { "rpc:uhm_dooz_standings": { players: [] }, "rpc:uhm_dooz_casual_record": rec },
  });
  const txt = calls(t2, "sendMessage")[0].body.text;
  assert(txt.includes("۳×۳: برد ۰ · مساوی ۴ · باخت ۱") && txt.includes("۵×۵: برد ۲"), txt);
  // the record is optional: a failing lookup changes nothing
  const t3 = await run(groupMsg("/mystats"), {
    db: { "rpc:uhm_dooz_standings": { players: [] }, "rpc:uhm_dooz_casual_record": { __status: 500, __text: "x" } },
  });
  assertEquals(calls(t3, "sendMessage")[0].body.text, "هنوز بازی تمام‌شده‌ای برات تو این گروه ثبت نشده.");
});

Deno.test("inline: choices only in private chats; the sender's chat gets the bot only", async () => {
  const q = (chat_type?: string) => ({
    update_id: 77000,
    inline_query: { id: "iq1", from: user(), query: "", offset: "", ...(chat_type ? { chat_type } : {}) },
  });
  const t = await run(q("private"), { db: { "GET uhm_dooz_casual_settings": [{ inline_enabled: true }] } });
  const [a] = calls(t, "answerInlineQuery");
  assertEquals(a.body.results.map((r: any) => r.id), ["f3", "f5", "b3", "b5"]);
  assertEquals(a.body.is_personal, true);
  assertEquals(a.body.results[0].reply_markup.inline_keyboard[0][0].callback_data, "dzi:j:501:3");
  assertEquals(a.body.results[3].reply_markup.inline_keyboard[0][1].callback_data, "dzi:b:501:5:b");
  assertEquals(rpc(t, "uhm_dooz_casual_name_put")[0].body.p_user, 501);
  assertEquals(forwards(t).length, 0, "inline queries never travel down the chain");

  const s = await run(q("sender"), { db: { "GET uhm_dooz_casual_settings": [{ bot5_enabled: false }] } });
  assertEquals(calls(s, "answerInlineQuery")[0].body.results.map((r: any) => r.id), ["b3"]);
  for (const type of ["group", "supergroup", "channel", undefined]) {
    const g = await run(q(type));
    assertEquals(calls(g, "answerInlineQuery")[0].body.results, []);
  }
  const off = await run(q("private"), { db: { "GET uhm_dooz_casual_settings": [{ inline_enabled: false }] } });
  assertEquals(calls(off, "answerInlineQuery")[0].body.results, []);
});

Deno.test("inline: a friend accepts, moves by inline_message_id, the next hand swaps sides", async () => {
  const self = await run(inlineCb("dzi:j:501:3"));
  assert(calls(self, "answerCallbackQuery")[0].body.show_alert);
  const fg = game({ mode: "friend", chat_id: null, message_id: null, inline_id: "INL-1", o_user: 777, o_name: "Reza" });
  const t = await run(inlineCb("dzi:j:501:5", user(777, { first_name: "Reza", last_name: "" })), {
    db: { "rpc:uhm_dooz_casual_start": { game: { ...fg, size: 5, board: ".".repeat(25) } } },
  });
  const [s] = rpc(t, "uhm_dooz_casual_start");
  assertEquals([s.body.p_mode, s.body.p_size, s.body.p_inline, s.body.p_x, s.body.p_o], [
    "friend",
    5,
    "INL-1",
    501,
    777,
  ]);
  const e = calls(t, "editMessageText")[0].body;
  assertEquals(e.inline_message_id, "INL-1");
  assertEquals(e.reply_markup.inline_keyboard.length, 6);
  assertEquals(e.reply_markup.inline_keyboard[2][2].callback_data, "dzi:p:12");

  const m = await run(inlineCb("dzi:p:4"), {
    db: {
      "rpc:uhm_dooz_casual_get": fg,
      "rpc:uhm_dooz_casual_move": { game: { ...fg, board: "....X....", turn: "O" } },
    },
  });
  assertEquals(rpc(m, "uhm_dooz_casual_get")[0].body, { p_inline: "INL-1" });
  assertEquals(rpc(m, "uhm_dooz_casual_move")[0].body.p_bot, null, "friends: no engine");

  const done = { ...fg, status: "won", winner: "X", line: [0, 1, 2], board: "XXXOO....", series: { games: 1, x: 1 } };
  const a = await run(inlineCb("dzi:a", user(777)), {
    db: { "rpc:uhm_dooz_casual_get": done, "rpc:uhm_dooz_casual_start": { game: fg } },
  });
  const [n] = rpc(a, "uhm_dooz_casual_start");
  assertEquals([n.body.p_x, n.body.p_o], [777, 501], "◯ starts the next hand");
});

Deno.test("inline: against the bot — only the sender starts, the engine replies", async () => {
  const other = await run(inlineCb("dzi:b:501:3:h", user(777)));
  assert(calls(other, "answerCallbackQuery")[0].body.show_alert);
  const bg = game({ chat_id: null, message_id: null, inline_id: "INL-1" });
  const t = await run(inlineCb("dzi:b:501:3:h"), { db: { "rpc:uhm_dooz_casual_start": { game: bg } } });
  assertEquals(rpc(t, "uhm_dooz_casual_start")[0].body.p_inline, "INL-1");
  const kb = calls(t, "editMessageText")[0].body.reply_markup.inline_keyboard;
  assertEquals(kb.at(-1).map((b: any) => b.callback_data), ["dzi:q", "dzi:h"]);
  const m = await run(inlineCb("dzi:p:0"), {
    db: { "rpc:uhm_dooz_casual_get": bg, "rpc:uhm_dooz_casual_move": { game: bg } },
  });
  assertEquals(rpc(m, "uhm_dooz_casual_move")[0].body.p_bot, 4, "the only safe answer to a corner is the centre");
  const h = await run(inlineCb("dzi:h"));
  assert(calls(h, "answerCallbackQuery")[0].body.show_alert);
  const none = await run({ update_id: 1, callback_query: { id: "x", data: "dzi:p:1", from: user() } });
  assertEquals(dbCalls(none).length, 0);
});
