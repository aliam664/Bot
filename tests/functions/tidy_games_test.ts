// Tidy game chat in uhm-group-fun (docs/TIDY_GAMES.md): reactions on number guesses, deleting the
// guesses the database picked, moving the card down, and /clean for the group's admins.
// The rules themselves (which messages stay) are tested on a real database in tests/db/tidy_games_db_test.ts.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, runFunction, telegramCalls } from "../support/harness.ts";
import { callback, GROUP, groupMsg, hook } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

const round = (state: string) => ({
  id: 88,
  kind: "number",
  state,
  answer: state === "open" ? null : "1234",
  winner_name: state === "open" ? null : "Ali",
  guesses: [{ digits: "1200", squares: "GGXX", name: "Ali" }],
  best_guess: { digits: "1200", squares: "GGXX", name: "Ali" },
});
const OPEN_ROUND = { "GET uhm_fun_rounds": [{ id: 88, message_id: 4242 }] };

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-group-fun", { name: "tidy", request: { headers: hook, body }, ...extra });
}
const calls = (t: any[], method: string) => telegramCalls(t).filter((c) => c.method === method);
const rpc = (t: any[], name: string) => dbCalls(t).filter((c) => c.path.split("?")[0] === `rpc/${name}`);

Deno.test("number guess: the player's message id goes to the database, the reaction and deletes come back", async () => {
  const u = groupMsg("4320");
  const t = await run(u, {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("open"), reaction: "🔥", delete: [690, 691], card: 4242 },
    },
  });
  const [g] = rpc(t, "uhm_clean_number_guess");
  assertEquals(g.body.p_msg, u.message.message_id);
  assertEquals(g.body.p_guess, "4320");
  assertEquals(g.body.p_id, 88);
  assertEquals(rpc(t, "uhm_fun_guess").length, 0, "scoring goes through the wrapper");

  const [r] = calls(t, "setMessageReaction");
  assertEquals(r.body.message_id, u.message.message_id);
  assertEquals(r.body.reaction, [{ type: "emoji", emoji: "🔥" }]);
  assertEquals(r.body.is_big, false);
  assertEquals(calls(t, "deleteMessages").map((c) => c.body.message_ids), [[690, 691]]);
  assertEquals(calls(t, "editMessageText").map((c) => c.body.message_id), [4242]);
  assertEquals(calls(t, "sendMessage").length, 0, "nothing new in the group");
});

Deno.test("number guess: the win gets the big 🏆 and the card stays 15 more minutes", async () => {
  const t = await run(groupMsg("1234"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("done"), win: true, reaction: "🏆", delete: [1, 2], card: 4242 },
    },
  });
  const [r] = calls(t, "setMessageReaction");
  assertEquals(r.body.is_big, true);
  assertEquals(calls(t, "deleteMessages").length, 1);
  const ext = rpc(t, "uhm_cleanup_extend");
  assert(
    ext.some((c) => Number(c.body.p_message_id ?? c.body.p_msg ?? c.body.p_message) === 4242),
    JSON.stringify(ext),
  );
});

Deno.test("number guess: a code that was already tried only gets 👀", async () => {
  const u = groupMsg("4320");
  const t = await run(u, { db: { ...OPEN_ROUND, "rpc:uhm_clean_number_guess": { error: "dup", reaction: "👀" } } });
  assertEquals(calls(t, "setMessageReaction").map((c) => c.body.reaction[0].emoji), ["👀"]);
  assertEquals(calls(t, "editMessageText").length, 0);
  assertEquals(calls(t, "deleteMessages").length, 0);
  assertEquals(calls(t, "sendMessage").length, 0);
});

Deno.test("number guess: the card moves to the bottom and the old one is deleted", async () => {
  const t = await run(groupMsg("4320"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("open"), reaction: "⚡", delete: [], card: 4242, relocate: true },
      "rpc:uhm_clean_number_move": true,
    },
  });
  const [sent] = calls(t, "sendMessage");
  assertEquals(sent.body.chat_id, GROUP);
  assert(sent.body.text.includes("کد ۴ رقمی"), sent.body.text);
  const [mv] = rpc(t, "uhm_clean_number_move");
  assertEquals([mv.body.p_old, mv.body.p_new > 0], [4242, true]);
  assertEquals(calls(t, "deleteMessage").map((c) => c.body.message_id), [4242]);
  assertEquals(calls(t, "editMessageText").length, 0);
  assertEquals(calls(t, "deleteMessages").length, 0, "no empty delete call");
});

Deno.test("number guess: if another guess moved the card first, our copy is deleted", async () => {
  const t = await run(groupMsg("4320"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("open"), reaction: "⚡", delete: [], card: 4242, relocate: true },
      "rpc:uhm_clean_number_move": false,
    },
  });
  const [sent] = calls(t, "sendMessage");
  const newId = Number(dbCalls(t).find((c) => c.path.includes("uhm_clean_number_move"))!.body.p_new);
  assert(sent && newId > 0);
  assertEquals(calls(t, "deleteMessage").map((c) => c.body.message_id), [newId]);
});

Deno.test("number guess: Telegram refusing a reaction or delete does not break the guess", async () => {
  const t = await run(groupMsg("4320"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("open"), reaction: "🗿", delete: [5], card: 4242 },
    },
    tg: {
      setMessageReaction: { __status: 400, __body: { ok: false, description: "Bad Request: REACTION_INVALID" } },
      deleteMessages: { __status: 400, __body: { ok: false, description: "Bad Request: message can't be deleted" } },
    },
  });
  assertEquals(calls(t, "editMessageText").length, 1, "the card is still updated");
});

Deno.test("/clean: a group admin gets the settings card with the current modes", async () => {
  const t = await run(groupMsg("/clean"), {
    db: { "rpc:uhm_panel_settings_get": { clean: { number: "last5", wordle: "best3" } } },
    tg: { getChatMember: { status: "administrator" } },
  });
  const [sent] = calls(t, "sendMessage");
  assert(sent.body.text.includes("🔢 کد ۴ رقمی: ۵ آخر"), sent.body.text);
  assert(sent.body.text.includes("🟩 وردل: ۳ آخر + بهترین"), sent.body.text);
  const rows = sent.body.reply_markup.inline_keyboard;
  assertEquals(rows.length, 2);
  assertEquals(rows[0].map((b: any) => b.callback_data), [
    "fun:clean:number:best3",
    "fun:clean:number:last5",
    "fun:clean:number:off",
  ]);
  assert(rows[0][1].text.includes("✅"), rows[0][1].text);
  // the command itself is cleaned up like other bot commands
  assert(rpc(t, "uhm_cleanup_enqueue").length >= 2);
});

Deno.test("/clean: a normal member is refused, nothing is read or changed", async () => {
  const t = await run(groupMsg("/clean"), { tg: { getChatMember: { status: "member" } } });
  const [sent] = calls(t, "sendMessage");
  assert(sent.body.text.includes("فقط ادمین"), sent.body.text);
  assertEquals(rpc(t, "uhm_panel_settings_get").length, 0);
});

Deno.test("fun:clean: an admin's tap saves the mode with their name and refreshes the card", async () => {
  const t = await run(callback("fun:clean:number:off"), {
    db: {
      "rpc:uhm_panel_set_clean": { ok: true, audit_id: 9, settings: { clean: { number: "off", wordle: "best3" } } },
    },
    tg: { getChatMember: { status: "creator" } },
  });
  const [set] = rpc(t, "uhm_panel_set_clean");
  assertEquals([set.body.p_chat, set.body.p_game, set.body.p_mode, set.body.p_admin], [GROUP, "number", "off", 501]);
  assert(set.body.p_admin_name, "admin name for the audit log");
  const [ed] = calls(t, "editMessageText");
  assertEquals(ed.body.message_id, 4242);
  assert(ed.body.text.includes("🔢 کد ۴ رقمی: خاموش"), ed.body.text);
  assert(calls(t, "answerCallbackQuery")[0].body.text.includes("خاموش"));
});

Deno.test("fun:clean: a member's tap only gets an alert", async () => {
  const t = await run(callback("fun:clean:number:off"), { tg: { getChatMember: { status: "member" } } });
  assertEquals(rpc(t, "uhm_panel_set_clean").length, 0);
  const [a] = calls(t, "answerCallbackQuery");
  assertEquals(a.body.show_alert, true);
});

Deno.test("fun:clean: a bot admin (ADMIN_IDS) may change it without being a group admin", async () => {
  const t = await run(callback("fun:clean:wordle:last5", { from: { id: 111, first_name: "Admin" } }), {
    db: { "rpc:uhm_panel_set_clean": { ok: true, settings: { clean: { number: "best3", wordle: "last5" } } } },
    tg: { getChatMember: { status: "member" } },
  });
  assertEquals(rpc(t, "uhm_panel_set_clean").length, 1);
  assertEquals(calls(t, "getChatMember").length, 0);
});
