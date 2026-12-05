// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import {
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

export const scenarios: Scenario[] = [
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
  }),
  S("job tick, guide edit fails -> republish", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_wd_tick_work": { due: [], ladders: [], guides: [{ chat_id: GROUP, message_id: 31 }] },
      "rpc:uhm_guide_claim": { should_send: true, prev_message_id: 31 },
      "rpc:uhm_wd_flag_once": true,
    },
    tg: { editMessageText: { __status: 400, __body: { ok: false, description: "message to edit not found" } } },
  }),
  S("job tick, empty summary ladder", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_wd_tick_work": { ladders: [9] },
      "rpc:uhm_wd_ladder_next": { type: "summary", chat_id: GROUP, standings: [] },
    },
  }),
  S("job tick failure", { headers: job, body: {} }, {
    db: { "rpc:uhm_wd_tick_work": { __status: 500, __text: "boom" } },
  }),
  S("job setup hook", { headers: job, body: { action: "hook" } }),
  S("job setup unhook", { headers: job, body: { action: "unhook" } }),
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
  S("guide command", tgUpdate(groupMsg("/guide")), { db: { "rpc:uhm_wd_flag_once": true } }),
  S("guide text", tgUpdate(groupMsg("راهنمای بازی")), { db: { "rpc:uhm_wd_flag_once": false } }),
  S("pin by admin, edit existing", tgUpdate(groupMsg("/pin")), {
    tg: { getChatMember: { status: "creator" } },
    db: { "GET uhm_group_guides": [{ pinned_message_id: 31 }], "rpc:uhm_wd_flag_once": true },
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
  }),
  S("pin by admin, nothing to send", tgUpdate(groupMsg("/pin@UHM009_BOT")), {
    tg: { getChatMember: { status: "administrator" }, setMyCommands: { __status: 400, __body: { ok: false } } },
    db: { "GET uhm_group_guides": [], "rpc:uhm_guide_claim": { should_send: false }, "rpc:uhm_wd_flag_once": true },
  }),
  S("pin by member shows guide", tgUpdate(groupMsg("/pin"))),
  S("pin by anonymous admin", tgUpdate(groupMsg("/pin", { sender_chat: { id: GROUP } })), {
    db: { "GET uhm_group_guides": [{ pinned_message_id: 31 }] },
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
  S("guess rpc fails", tgUpdate(groupMsg("سلام")), { db: { "rpc:uhm_wd_guess": { __status: 500, __text: "x" } } }),
  S("plain group text forwarded", tgUpdate(groupMsg("hello there"))),
  S("forwarded message", tgUpdate(groupMsg("وردل", { forward_date: 1 }))),
  S("bot message", tgUpdate(groupMsg("وردل", { from: bot }))),
  S("photo without text", tgUpdate(groupMsg(undefined, { photo: [{ file_id: "x" }] }))),
  S("forward network failure", tgUpdate(groupMsg("hi")), {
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
