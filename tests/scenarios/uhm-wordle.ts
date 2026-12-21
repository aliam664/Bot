// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import {
  ADMIN,
  bot,
  callback,
  GROUP,
  groupChat,
  groupMsg,
  hook,
  job,
  privateChat,
  privateMsg,
  user,
} from "../support/updates.ts";

const round = (over: Record<string, any> = {}) => ({
  id: 77,
  chat_id: GROUP,
  thread_id: 0,
  board: 900,
  state: "open",
  len: 5,
  mode: "classic",
  boards: 1,
  guesses: [
    { w: "سلامت", n: "Ali Test", k: "سلامت", f: "GYXXG" },
    { w: "کتابی", n: "Reza", k: "کتابی", f: "XXYGX" },
  ],
  count: 2,
  max: 6,
  revision: 3,
  hints: [],
  has_hint: true,
  hint_from: 4,
  golden: false,
  deadline_left: null,
  solved_at: [0],
  solved_name: [null],
  ...over,
});
const twin = round({
  mode: "twin",
  boards: 2,
  guesses: [{ w: "سلامت", n: "Ali", k: "سلامت", f: ["GGXXY", "XYXXG"] }],
  solved_at: [0, 2],
  solved_name: [null, "Sara"],
  hints: ["حیوان", ""],
});
const won = round({
  state: "won",
  answers: ["سلامت"],
  hints: ["تندرستی"],
  solved_name: ["Ali"],
  solved_at: [3],
  result: { awards: [{ name: "Ali", pts: 6 }, { name: "Reza", pts: 1 }], notes: "تیمی <عالی>" },
});
const tgUpdate = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});

const base: Scenario[] = [
  S("GET is rejected", { method: "GET" }),
  S("missing webhook secret", { body: groupMsg("سلام") }),
  S("bad json", { headers: hook, body: "{not json" }),
  S("job tick", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_wd_tick_work": {
        due: [
          { type: "finished", round: won },
          { type: "render", round: round() },
          { type: "render", round: twin },
        ],
        ladders: [5, 6],
        guides: [{ chat_id: GROUP, message_id: 31, is_pinned: true }],
      },
      "rpc:uhm_wd_ladder_next": (b: any) =>
        b.p_series === 5
          ? {
            type: "summary",
            chat_id: GROUP,
            thread_id: 12,
            standings: [{ name: "Ali", pts: 9, solves: 2 }, { name: "Reza", pts: 3, solves: 1 }],
            champion: { name: "Ali" },
            bonus: 5,
          }
          : { type: "next", round: round({ mode: "ladder", stage: 2, stages: 4, len: 4 }) },
      "rpc:uhm_wd_attach": true,
    },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("job tick, guide edit fails -> republish", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_wd_tick_work": { due: [], ladders: [], guides: [{ chat_id: GROUP, message_id: 31 }] },
      "rpc:uhm_guide_claim": { should_send: true, prev_message_id: 31 },
      "rpc:uhm_wd_flag_once": true,
    },
    tg: { editMessageText: { __status: 400, __body: { ok: false, description: "message to edit not found" } } },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("job tick, empty summary ladder", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_wd_tick_work": { ladders: [9] },
      "rpc:uhm_wd_ladder_next": { type: "summary", chat_id: GROUP, standings: [] },
    },
  }),
  S("job tick failure", { headers: job, body: {} }, {
    changes: "admin alert on failure",
    db: { "rpc:uhm_wd_tick_work": { __status: 500, __text: "boom" } },
  }),
  S("job setup hook", { headers: job, body: { action: "hook" } }, { changes: "allowed_updates + inline_query" }),
  S("job setup unhook", { headers: job, body: { action: "unhook" } }, { changes: "allowed_updates + inline_query" }),
  S("job setup inline", { headers: job, body: { action: "inline" } }, { changes: "new: setMySettings inline mode" }),
  S("job setup inline off", { headers: job, body: { action: "inline_off" } }, {
    changes: "new: setMySettings inline mode",
  }),
  S("job setup info", { headers: job, body: { action: "info" } }, {
    tg: {
      getWebhookInfo: { url: "u", pending_update_count: 3, last_error_message: "x", allowed_updates: ["message"] },
    },
  }),
  S("start classic", tgUpdate(groupMsg("وردل")), {
    db: { "rpc:uhm_wd_start": { round: round({ guesses: [], count: 0 }) }, "rpc:uhm_wd_attach": true },
  }),
  S("start attach fails", tgUpdate(groupMsg("وردل ۷")), {
    db: { "rpc:uhm_wd_start": { round: round({ len: 7, guesses: [] }) }, "rpc:uhm_wd_attach": false },
  }),
  S("start twin", tgUpdate(groupMsg("وردل دوقلو ۶")), {
    db: { "rpc:uhm_wd_start": { round: twin }, "rpc:uhm_wd_attach": true },
  }),
  S("start blitz golden", tgUpdate(groupMsg("وردل سرعتی")), {
    db: {
      "rpc:uhm_wd_start": { round: round({ mode: "blitz", golden: true, deadline_left: 45, count: 5 }) },
      "rpc:uhm_wd_attach": true,
    },
  }),
  S("start ladder", tgUpdate(groupMsg("وردل پلکانی")), {
    db: {
      "rpc:uhm_wd_ladder_start": { round: round({ mode: "ladder", stage: 1, len: 3 }) },
      "rpc:uhm_wd_attach": true,
    },
  }),
  S("start random", tgUpdate(groupMsg("وردل شانسی")), {
    db: { "rpc:uhm_wd_start": { error: "no_words" } },
  }),
  S("start custom-mode board", tgUpdate(groupMsg("/wordle")), {
    db: {
      "rpc:uhm_wd_start": { round: round({ mode: "custom", setter_name: "Mehdi <b>" }) },
      "rpc:uhm_wd_attach": true,
    },
  }),
  S("already open relocates", tgUpdate(groupMsg("وردل")), {
    db: {
      "rpc:uhm_wd_start": { error: "already_open", round: round() },
      "rpc:uhm_wd_attach": true,
      "rpc:uhm_wd_view": { board: 5001 },
    },
  }),
  S("already open, board raced", tgUpdate(groupMsg("وردل")), {
    db: {
      "rpc:uhm_wd_start": { error: "already_open", round: round() },
      "rpc:uhm_wd_attach": true,
      "rpc:uhm_wd_view": { board: 1 },
    },
  }),
  S("cooldown", tgUpdate(groupMsg("وردل")), { db: { "rpc:uhm_wd_start": { error: "cooldown" } } }),
  S("busy other", tgUpdate(groupMsg("وردل")), { db: { "rpc:uhm_wd_start": { error: "busy_other" } } }),
  S("slash help on bad length", tgUpdate(groupMsg("/wordle@UHM009_BOT 12"))),
  S("text bad length ignored", tgUpdate(groupMsg("وردل ۱۲"))),
  S("help", tgUpdate(groupMsg("راهنمای وردل"))),
  S("top", tgUpdate(groupMsg("وردل برترین‌ها")), {
    db: {
      "rpc:uhm_wd_top": {
        week: [
          { name: "Ali", pts: 12, solves: 3 },
          { name: "B", pts: 5, solves: 1 },
          { name: "C", pts: 2, solves: 0 },
          { name: "D", pts: 1, solves: 0 },
        ],
        all: [{ name: "Ali", solves: 30 }],
        rounds: 9,
        wins: 6,
      },
    },
  }),
  S("top empty", tgUpdate(groupMsg("جدول وردل")), { db: { "rpc:uhm_wd_top": {} } }),
  S("stop by owner", tgUpdate(groupMsg("توقف وردل")), {
    db: { "rpc:uhm_wd_stop": { round: round({ state: "cancelled", answers: ["سلامت"], board: 0 }) } },
  }),
  S("stop not owner", tgUpdate(groupMsg("وردل توقف")), { db: { "rpc:uhm_wd_stop": { error: "not_owner" } } }),
  S("stop none", tgUpdate(groupMsg("بستن وردل")), {
    db: { "rpc:uhm_wd_stop": { error: "none" } },
    tg: { getChatMember: { status: "administrator" } },
  }),
  S("custom word link", tgUpdate(groupMsg("کلمه‌ی من")), {
    db: { "rpc:uhm_wd_custom_create": { token: "abc123ef" } },
  }),
  S("custom busy", tgUpdate(groupMsg("وردل من")), { db: { "rpc:uhm_wd_custom_create": { error: "busy" } } }),
  S("guide command", tgUpdate(groupMsg("/guide")), {
    db: { "rpc:uhm_wd_flag_once": true },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("guide text", tgUpdate(groupMsg("راهنمای بازی")), {
    db: { "rpc:uhm_wd_flag_once": false },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("pin by admin, edit existing", tgUpdate(groupMsg("/pin")), {
    tg: { getChatMember: { status: "creator" } },
    db: { "GET uhm_group_guides": [{ pinned_message_id: 31 }], "rpc:uhm_wd_flag_once": true },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("pin by admin, publish new", tgUpdate(groupMsg("پین راهنما")), {
    tg: {
      getChatMember: { status: "administrator" },
      pinChatMessage: { __status: 400, __body: { ok: false, description: "no rights" } },
    },
    db: {
      "GET uhm_group_guides": [],
      "rpc:uhm_guide_claim": { should_send: true, prev_message_id: 30 },
      "rpc:uhm_wd_flag_once": true,
    },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("pin by admin, nothing to send", tgUpdate(groupMsg("/pin@UHM009_BOT")), {
    tg: { getChatMember: { status: "administrator" }, setMyCommands: { __status: 400, __body: { ok: false } } },
    db: { "GET uhm_group_guides": [], "rpc:uhm_guide_claim": { should_send: false }, "rpc:uhm_wd_flag_once": true },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("pin by member shows guide", tgUpdate(groupMsg("/pin")), { changes: "/iq in the chat command menu (wd3)" }),
  S("pin by anonymous admin", tgUpdate(groupMsg("/pin", { sender_chat: { id: GROUP } })), {
    db: { "GET uhm_group_guides": [{ pinned_message_id: 31 }] },
    changes: "/iq in the chat command menu (wd3)",
  }),
  S("guess ok, edit board", tgUpdate(groupMsg("سلامت")), {
    db: { "rpc:uhm_wd_guess": { status: "ok", round: round(), reaction: "🔥", delete: [11, 12] } },
  }),
  S("guess ok, board gone -> relocate", tgUpdate(groupMsg("کتابی")), {
    db: {
      "rpc:uhm_wd_guess": { status: "ok", round: round(), reaction: "⚡" },
      "rpc:uhm_wd_attach": true,
      "rpc:uhm_wd_view": { board: 5003 },
    },
    tg: { editMessageText: { __status: 400, __body: { ok: false, description: "message can't be edited" } } },
  }),
  S("guess not modified", tgUpdate(groupMsg("کتابی")), {
    db: { "rpc:uhm_wd_guess": { status: "ok", round: round(), reaction: "" } },
    tg: {
      editMessageText: { __status: 400, __body: { ok: false, description: "Bad Request: message is not modified" } },
    },
  }),
  S("guess edit other error", tgUpdate(groupMsg("کتابی")), {
    db: { "rpc:uhm_wd_guess": { status: "ok", round: round(), reaction: "🗿" } },
    tg: { editMessageText: { __status: 429, __body: { ok: false, description: "Too Many Requests" } } },
  }),
  S("guess finished", tgUpdate(groupMsg("سلامت")), {
    db: { "rpc:uhm_wd_guess": { status: "ok", round: won, reaction: "🏆", finished: true } },
  }),
  S("guess finished, send fails -> edit", tgUpdate(groupMsg("سلامت")), {
    changes: "admin alert on failure",
    db: {
      "rpc:uhm_wd_guess": { status: "ok", round: round({ state: "lost", answers: ["الف", "ببب"] }), finished: true },
    },
    tg: { sendMessage: { __status: 403, __body: { ok: false, description: "forbidden" } } },
  }),
  S("guess ladder won", tgUpdate(groupMsg("سلامت")), {
    db: {
      "rpc:uhm_wd_guess": { status: "ok", round: { ...won, mode: "ladder", stage: 2, stages: 4 }, finished: true },
    },
  }),
  S("guess relocate flag", tgUpdate(groupMsg("سلامت")), {
    db: {
      "rpc:uhm_wd_guess": { status: "ok", round: round(), relocate: true },
      "rpc:uhm_wd_attach": true,
      "rpc:uhm_wd_view": { board: 5002 },
    },
  }),
  S("guess concurrent", tgUpdate(groupMsg("سلامت")), {
    db: { "rpc:uhm_wd_guess": { status: "ok", round: round(), concurrent: true, reaction: "👀" } },
  }),
  S("guess unknown word", tgUpdate(groupMsg("ببببب")), { db: { "rpc:uhm_wd_guess": { status: "unknown" } } }),
  S("guess skip -> forward result", tgUpdate(groupMsg("سلام")), {
    db: { "rpc:uhm_wd_guess": { status: "skip" } },
    fn: { "uhm-group-fun": { __status: 500, __text: "Error" } },
  }),
  S("guess rpc fails", tgUpdate(groupMsg("سلام")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_wd_guess": { __status: 500, __text: "x" } },
  }),
  S("plain group text forwarded", tgUpdate(groupMsg("hello there"))),
  S("forwarded message", tgUpdate(groupMsg("وردل", { forward_date: 1 }))),
  S("bot message", tgUpdate(groupMsg("وردل", { from: bot }))),
  S("photo without text", tgUpdate(groupMsg(undefined, { photo: [{ file_id: "x" }] }))),
  S("forward network failure", tgUpdate(groupMsg("hi")), {
    changes: "admin alert on failure",
    fn: { "uhm-group-fun": { __status: 502, __text: "bad gateway" } },
  }),
  S("callback wd:new", tgUpdate(callback("wd:new")), {
    db: { "rpc:uhm_wd_start": { round: round({ guesses: [] }) }, "rpc:uhm_wd_attach": true },
  }),
  S("callback wd:ladder open", tgUpdate(callback("wd:ladder")), {
    db: { "rpc:uhm_wd_ladder_start": { error: "already_open", round: round() }, "rpc:uhm_wd_attach": true },
  }),
  S("callback wd:new cooldown", tgUpdate(callback("wd:new")), { db: { "rpc:uhm_wd_start": { error: "cooldown" } } }),
  S("callback wd:fun:random", tgUpdate(callback("wd:fun:random")), { seed: 7 }),
  S("callback wd:fun:score", tgUpdate(callback("wd:fun:score"))),
  S("callback wd unknown", tgUpdate(callback("wd:zzz"))),
  S("callback wd in private", tgUpdate(callback("wd:new", { chat: privateChat(501) }))),
  S("callback other forwarded", tgUpdate(callback("duel:cfg:1:room:dice"))),
  S("private start token ok", tgUpdate(privateMsg(501, "/start wd_abcdef12")), {
    db: { "rpc:uhm_wd_custom_claim": { ok: true } },
  }),
  S("private start token not yours", tgUpdate(privateMsg(501, "/start@UHM009_BOT wd_abcdef12")), {
    db: { "rpc:uhm_wd_custom_claim": { error: "not_yours" } },
  }),
  S("private start token expired", tgUpdate(privateMsg(501, "/start wd_abcdef12")), {
    db: { "rpc:uhm_wd_custom_claim": { error: "expired" } },
  }),
  S("private custom word started", tgUpdate(privateMsg(501, "پروانه - حشره")), {
    db: {
      "rpc:uhm_wd_custom_submit": {
        status: "started",
        round: round({ mode: "custom", setter_name: "Ali", answers: ["پروانه"] }),
      },
      "rpc:uhm_wd_attach": true,
    },
  }),
  S("private custom word board failed", tgUpdate(privateMsg(501, "پروانه")), {
    db: {
      "rpc:uhm_wd_custom_submit": { status: "started", round: round({ answers: ["پروانه"] }) },
      "rpc:uhm_wd_attach": false,
    },
  }),
  ...["bad_format", "stop", "not_in_dict", "busy", "weird"].map((st) =>
    S(`private custom word ${st}`, tgUpdate(privateMsg(501, "کلمه")), {
      db: { "rpc:uhm_wd_custom_submit": { status: st } },
    })
  ),
  S("private text none -> forward", tgUpdate(privateMsg(501, "سلام")), {
    db: { "rpc:uhm_wd_custom_submit": { status: "none" } },
  }),
  S("private /start forwarded", tgUpdate(privateMsg(501, "/start"))),
  S("channel post", tgUpdate({ update_id: 1, channel_post: { message_id: 1, chat: { id: -100, type: "channel" } } })),
  S("group reply guess", tgUpdate(groupMsg("پرنده", { reply_to_message: { message_id: 1, from: user(9) } })), {
    db: { "rpc:uhm_wd_guess": { status: "dup" } },
  }),
  S(
    "group chat id positive is not a group",
    tgUpdate({ update_id: 3, message: { message_id: 3, chat: { ...groupChat, id: 5 }, from: user(), text: "وردل" } }),
  ),
];

// ───────────────────────────── anti-cheat (live v6) ─────────────────────────────
// v6 sends every guess through uhm_wd_ac_guess (falls back to uhm_wd_guess on error), so
// the guess scenarios above answer both RPCs the same way.
const withAcGuess = (s: Scenario): Scenario =>
  s.db && "rpc:uhm_wd_guess" in s.db && !("rpc:uhm_wd_ac_guess" in s.db)
    ? { ...s, db: { ...s.db, "rpc:uhm_wd_ac_guess": s.db["rpc:uhm_wd_guess"] } }
    : s;

const CHEAT = 777;
const cheater = user(CHEAT, { first_name: "Mamad", last_name: "<Cheat>", username: "mamad_77" });
const admins = [
  { status: "creator", user: { id: ADMIN, is_bot: false } },
  { status: "administrator", user: { id: 222, is_bot: false } },
  { status: "administrator", user: { id: 8000000001, is_bot: true } },
];
/** getChatMember: ADMIN (111) and 222 are admins, everyone else a member. */
const memberStatus = (b: any) => ({ status: [ADMIN, 222].includes(Number(b?.user_id)) ? "administrator" : "member" });
const adminTg = { getChatMember: memberStatus, getChatAdministrators: admins };
const fromAdmin = { from: user(ADMIN, { first_name: "Boss" }) };
const evidence = {
  user: { e_ai: 13.37, e_know: 4, ai_rounds: 3, know_rounds: 1 },
  top: [
    { w: "سلامت", len: 5, n: 120, hard: true, cons: true, lat: 4.4, solved: true, flags: { fmt: 1, inv: 1, x: 1 } },
    { w: "<کتاب>", len: 5, n: null, hard: true, cons: false, lat: null, solved: false, flags: null },
    { w: "پرنده", len: 5, hard: false },
  ],
};
const ok = { status: "ok", round: round(), reaction: "🔥" };

const acScenarios: Scenario[] = [
  // ── guess capture (copy/paste traces) ──
  S("ac guess: bold + quotes", tgUpdate(groupMsg("«سلامت»", { entities: [{ type: "bold", offset: 0, length: 7 }] })), {
    db: { "rpc:uhm_wd_ac_guess": ok },
  }),
  S("ac guess: list, markdown, invisible", tgUpdate(groupMsg("1. **سلامت**\u200f")), {
    db: { "rpc:uhm_wd_ac_guess": ok },
  }),
  S("ac guess: bullet + nested quotes", tgUpdate(groupMsg('- "«کتابی»"')), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S("ac guess: persian list number", tgUpdate(groupMsg("۳) کتابی")), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S("ac guess: diacritics", tgUpdate(groupMsg("سَلامت")), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S(
    "ac guess: code entity ignored link",
    tgUpdate(groupMsg("کتابی", { entities: [{ type: "url", offset: 0, length: 5 }] })),
    {
      db: { "rpc:uhm_wd_ac_guess": ok },
    },
  ),
  S("ac guess: multi-line is not a guess", tgUpdate(groupMsg("سلامت\nکتابی")), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S("ac guess: too long is not a guess", tgUpdate(groupMsg("س".repeat(41))), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S("ac guess: only invisible chars", tgUpdate(groupMsg("\u200b\u200b")), { db: { "rpc:uhm_wd_ac_guess": ok } }),
  S("ac guess: banned with notice", tgUpdate(groupMsg("سلامت", { from: cheater })), {
    db: { "rpc:uhm_wd_ac_guess": { status: "banned", round_id: 77, notice: true } },
  }),
  S("ac guess: banned silent", tgUpdate(groupMsg("سلامت", { from: cheater })), {
    db: { "rpc:uhm_wd_ac_guess": { status: "banned", round_id: 77, notice: false } },
  }),
  S("ac guess: wrapper fails -> plain guess", tgUpdate(groupMsg("سلامت")), {
    db: { "rpc:uhm_wd_ac_guess": { __status: 404, __text: "no function" }, "rpc:uhm_wd_guess": ok },
  }),

  // ── bans block starting games ──
  S("ac banned: start", tgUpdate(groupMsg("وردل", { from: cheater })), {
    db: { "rpc:uhm_wd_ac_check": { banned: true, strikes: 3 } },
  }),
  S("ac banned: check fails -> start", tgUpdate(groupMsg("وردل")), {
    db: { "rpc:uhm_wd_ac_check": { __status: 500, __text: "x" }, "rpc:uhm_wd_start": { round: round() } },
  }),
  S("ac banned: custom word", tgUpdate(groupMsg("کلمه‌ی من", { from: cheater })), {
    db: { "rpc:uhm_wd_ac_check": { banned: true, strikes: 3 } },
  }),
  S("ac banned: callback wd:new", tgUpdate(callback("wd:new", { from: cheater })), {
    db: { "rpc:uhm_wd_ac_check": { banned: true } },
  }),
  S("ac not banned: callback wd:ladder", tgUpdate(callback("wd:ladder")), {
    db: { "rpc:uhm_wd_ac_check": { banned: false }, "rpc:uhm_wd_ladder_start": { round: round({ mode: "ladder" }) } },
  }),

  // ── words sent through inline bots ──
  ...([
    ["active", { ok: true, strike_no: 1, voided: 6 }],
    ["second", { ok: true, strike_no: 2, voided: 0 }],
    ["ban", { ok: true, strike_no: 3, banned: true, voided: 4 }],
    ["shadow", { ok: true, shadow: true }],
    ["not ok", { ok: false }],
  ] as const).map(([n, strike]) =>
    S(
      `ac via_bot: ${n}`,
      tgUpdate(groupMsg("سلامت\u200e", { from: cheater, via_bot: { id: 5, username: "wordbot" } })),
      {
        db: {
          "rpc:uhm_wd_ac_viabot": { hit: true, round_id: 77 },
          "rpc:uhm_wd_ac_strike": strike,
          "rpc:uhm_wd_ac_evidence": evidence,
        },
        tg: adminTg,
      },
    )
  ),
  S("ac via_bot: no hit", tgUpdate(groupMsg("سلامت", { via_bot: { id: 5, username: "wordbot" } })), {
    db: { "rpc:uhm_wd_ac_viabot": { hit: false } },
  }),
  S("ac via_bot: admin exempt", tgUpdate(groupMsg("سلامت", { ...fromAdmin, via_bot: { id: 5 } })), {
    db: { "rpc:uhm_wd_ac_viabot": { hit: true, round_id: 77 } },
    tg: adminTg,
  }),
  S("ac via_bot: not a word", tgUpdate(groupMsg("hello", { via_bot: { id: 5 } }))),
  S("ac via_bot: private chat forwarded", tgUpdate(privateMsg(501, "سلامت", { via_bot: { id: 5 } }))),
  S("ac via_bot: admins list fails", tgUpdate(groupMsg("سلامت", { from: cheater, via_bot: { id: 5 } })), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_wd_ac_viabot": { hit: true, round_id: 77 }, "rpc:uhm_wd_ac_strike": { ok: true, strike_no: 1 } },
    tg: { getChatAdministrators: { __status: 400, __body: { ok: false } } },
    now: "2026-12-05T10:20:03.000Z", // past the 5-minute admin cache of the earlier scenarios
  }),

  // ── group commands ──
  S("ac cmd: my strikes (none)", tgUpdate(groupMsg("اخطارهای وردل")), {
    db: { "rpc:uhm_wd_ac_check": { strikes: 0 } },
  }),
  S("ac cmd: my strikes (two)", tgUpdate(groupMsg("اخطار ها وردل")), { db: { "rpc:uhm_wd_ac_check": { strikes: 2 } } }),
  S("ac cmd: my strikes (banned)", tgUpdate(groupMsg("اخطارهای وردل")), {
    db: { "rpc:uhm_wd_ac_check": { banned: true, strikes: 3 } },
  }),
  S("ac cmd: member cannot lift", tgUpdate(groupMsg("رفع محرومیت وردل @mamad_77"))),
  S("ac cmd: status by admin", tgUpdate(groupMsg("ضدتقلب وردل", fromAdmin)), {
    tg: adminTg,
    db: {
      "rpc:uhm_wd_ac_status": {
        mode: "shadow",
        days_left: 9,
        audited_rounds: 42,
        threshold: 12,
        banned: [{ name: "Mamad <Cheat>" }],
        warned: [{ name: "Reza", strikes: 1 }, { name: "Sara", strikes: 2 }],
        top: [{ name: "Reza", ai: 7.25, ai_rounds: 2, know: 1, know_rounds: 1 }],
        shadow_14d: [{ name: "Neda" }],
      },
    },
  }),
  S("ac cmd: status empty (active)", tgUpdate(groupMsg("ضد تقلب", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_status": { mode: "active" } },
  }),
  ...[["خاموش", "off"], ["روشن", "on"], ["آزمایشی", "shadow"], ["چیز", "?"]].map(([w, n]) =>
    S(`ac cmd: mode ${n}`, tgUpdate(groupMsg(`ضدتقلب وردل ${w}`, fromAdmin)), {
      tg: adminTg,
      db: { "rpc:uhm_wd_ac_status": { mode: n === "off" ? "off" : "active" } },
    })
  ),
  S("ac cmd: record (no target) = status", tgUpdate(groupMsg("اخطارهای وردل", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_status": { mode: "off" } },
  }),
  S(
    "ac cmd: record by reply",
    tgUpdate(groupMsg("اخطارهای وردل", { ...fromAdmin, reply_to_message: { message_id: 1, from: cheater } })),
    {
      tg: adminTg,
      now: "2026-12-05T10:00:03.000Z",
      db: {
        "rpc:uhm_wd_ac_record": {
          strikes: 2,
          banned: false,
          guesses_30d: 87,
          evidence,
          history: [
            { kind: "shadow", at: "2026-11-20T08:00:00Z" },
            { kind: "strike", no: 1, at: "2026-12-01T08:00:00Z", revoked: true },
            { kind: "strike", no: 2, at: "2026-12-03T08:00:00Z", cleared: true },
            { kind: "strike", no: 2, at: "2026-12-04T21:00:00Z" },
          ],
        },
      },
    },
  ),
  S(
    "ac cmd: record banned by text mention",
    tgUpdate(groupMsg("اخطارهای وردل Mamad", {
      ...fromAdmin,
      entities: [{ type: "text_mention", offset: 15, length: 5, user: cheater }],
    })),
    { tg: adminTg, db: { "rpc:uhm_wd_ac_record": { banned: true, strikes: 3 } } },
  ),
  S("ac cmd: lift by @username", tgUpdate(groupMsg("رفع محرومیت وردل @mamad_77", fromAdmin)), {
    tg: adminTg,
    db: {
      "rpc:uhm_wd_ac_find_user": { user_id: CHEAT, name: "Mamad" },
      "rpc:uhm_wd_ac_lift": { ok: true, was_banned: true },
    },
  }),
  S("ac cmd: lift strikes only by bare username", tgUpdate(groupMsg("unban وردل mamad_77", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_find_user": { user_id: CHEAT }, "rpc:uhm_wd_ac_lift": { ok: true, was_banned: false } },
  }),
  S("ac cmd: lift nothing to lift", tgUpdate(groupMsg("آزادی وردل ۷۷۷۷۷", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_lift": { ok: false } },
  }),
  S("ac cmd: lift unknown username", tgUpdate(groupMsg("رفع ممنوعیت وردل @nobody", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_find_user": null },
  }),
  S("ac cmd: forgive by id with points back", tgUpdate(groupMsg("بخشش اخطار 123456", fromAdmin)), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_forgive": { ok: true, restored: 6, strikes: 1, was_banned: true } },
  }),
  S(
    "ac cmd: forgive by reply, nothing to forgive",
    tgUpdate(groupMsg("بخشش اخطار وردل", { ...fromAdmin, reply_to_message: { message_id: 1, from: cheater } })),
    {
      tg: adminTg,
      db: { "rpc:uhm_wd_ac_forgive": { ok: false } },
    },
  ),
  S(
    "ac cmd: forgive, reply to bot = no target",
    tgUpdate(groupMsg("بخشش اخطار", { ...fromAdmin, reply_to_message: { message_id: 1, from: bot } })),
    {
      tg: adminTg,
    },
  ),
  S("ac cmd: anonymous admin", tgUpdate(groupMsg("ضدتقلب", { sender_chat: { id: GROUP } })), {
    db: { "rpc:uhm_wd_ac_status": {} },
  }),

  // ── admin buttons ──
  S(
    "ac button: forgive",
    tgUpdate(callback(`wd:ac:u:${GROUP}:${CHEAT}:2`, { ...fromAdmin, chat: privateChat(ADMIN) })),
    {
      tg: adminTg,
      db: {
        "rpc:uhm_wd_ac_check": { strikes: 2 },
        "rpc:uhm_wd_ac_forgive": { ok: true, name: "Mamad <Cheat>", strikes: 1, restored: 4 },
      },
    },
  ),
  S(
    "ac button: forgive already changed",
    tgUpdate(callback(`wd:ac:u:${GROUP}:${CHEAT}:1`, { ...fromAdmin, chat: privateChat(ADMIN) })),
    {
      tg: adminTg,
      db: { "rpc:uhm_wd_ac_check": { strikes: 2 } },
    },
  ),
  S(
    "ac button: forgive nothing",
    tgUpdate(callback(`wd:ac:u:${GROUP}:${CHEAT}:2`, { ...fromAdmin, chat: privateChat(ADMIN) })),
    {
      tg: adminTg,
      db: { "rpc:uhm_wd_ac_check": { strikes: 2 }, "rpc:uhm_wd_ac_forgive": { ok: false } },
    },
  ),
  S("ac button: lift", tgUpdate(callback(`wd:ac:l:${GROUP}:${CHEAT}`, { ...fromAdmin, chat: privateChat(ADMIN) })), {
    tg: adminTg,
    db: { "rpc:uhm_wd_ac_lift": { ok: true, name: "Mamad" } },
  }),
  S(
    "ac button: lift nothing",
    tgUpdate(callback(`wd:ac:l:${GROUP}:${CHEAT}`, { ...fromAdmin, chat: privateChat(ADMIN) })),
    {
      tg: adminTg,
      db: { "rpc:uhm_wd_ac_lift": { ok: false } },
    },
  ),
  S("ac button: not an admin", tgUpdate(callback(`wd:ac:l:${GROUP}:${CHEAT}`, { chat: privateChat(501) }))),
  S("ac button: malformed", tgUpdate(callback("wd:ac:x:1:2"))),

  // ── private appeals ──
  S("ac appeal: nothing to appeal", tgUpdate(privateMsg(CHEAT, "اعتراض")), {
    db: { "rpc:uhm_wd_ac_appeal_targets": [] },
  }),
  S("ac appeal: already sent today", tgUpdate(privateMsg(CHEAT, "اعتراض")), {
    db: { "rpc:uhm_wd_ac_appeal_targets": [{ chat_id: GROUP, banned: true }], "rpc:uhm_wd_flag_once": false },
  }),
  S("ac appeal: sent with reason", tgUpdate(privateMsg(CHEAT, "اعتراض من <تقلب> نکردم، خودم بلد بودم")), {
    tg: adminTg,
    db: {
      "rpc:uhm_wd_ac_appeal_targets": [{ chat_id: GROUP, banned: true }, {
        chat_id: -100777,
        banned: false,
        strikes: 2,
      }],
      "rpc:uhm_wd_flag_once": true,
      "rpc:uhm_wd_ac_evidence": evidence,
    },
  }),
  S("ac appeal: not the word", tgUpdate(privateMsg(CHEAT, "اعتراضی ندارم")), {
    db: { "rpc:uhm_wd_custom_submit": { status: "none" } },
  }),
  S("ac appeal: too long -> normal private text", tgUpdate(privateMsg(CHEAT, "اعتراض " + "ب".repeat(600)))),
  S("ac appeal: targets rpc fails", tgUpdate(privateMsg(CHEAT, "  اعتراض")), {
    db: { "rpc:uhm_wd_ac_appeal_targets": { __status: 500, __text: "x" } },
  }),

  // ── cron: audits + daily shadow report ──
  S("ac tick: audits and reports", { headers: job, body: {} }, {
    tg: adminTg,
    db: {
      "rpc:uhm_wd_tick_work": {
        audits: [91, 92],
        reports: [
          {
            chat_id: GROUP,
            threshold: 12,
            days_left: 5,
            rounds_since: 14,
            shadow_since: [{ name: "Mamad", channel: "ai" }, { name: "X", channel: "zzz" }],
            top: [
              { name: "Reza", ai: 8, ai_rounds: 2, know: 0, know_rounds: 0 },
              { name: "Low", ai: 1, ai_rounds: 1, know: 2, know_rounds: 1 },
            ],
          },
          { chat_id: GROUP, top: [{ name: "Low", ai: 1 }] },
        ],
      },
      "rpc:uhm_wd_ac_audit": (b: any) =>
        b.p_round === 91
          ? {
            chat_id: GROUP,
            thread_id: 0,
            candidates: [
              { user_id: ADMIN, name: "Boss", channel: "ai" },
              { user_id: CHEAT, name: "Mamad", channel: "ai", user: evidence.user },
              { user_id: 778, name: "Sara", channel: "know" },
              { user_id: 779, name: "Neda", channel: "ai" },
            ],
          }
          : { chat_id: GROUP, thread_id: 12, candidates: [] },
      "rpc:uhm_wd_ac_strike": (b: any) =>
        b.p_user === CHEAT
          ? { ok: true, strike_no: 1, voided: 6 }
          : b.p_user === 778
          ? { ok: true, strike_no: 3, banned: true }
          : { ok: true, shadow: true },
      "rpc:uhm_wd_ac_evidence": evidence,
    },
  }),
];

export const scenarios: Scenario[] = [...base.map(withAcGuess), ...acScenarios];
