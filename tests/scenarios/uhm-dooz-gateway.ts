// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import { bot, callback, GROUP, groupMsg, hook, privateChat, replyTo, user } from "../support/updates.ts";

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});
const game = (over: Record<string, any> = {}) => ({
  id: 5,
  chat_id: GROUP,
  message_id: 4242,
  x_user_id: 501,
  x_name: "Ali",
  x_display: "Ali ✦",
  o_user_id: 777,
  o_name: "Reza",
  o_display: "Reza",
  board: "XO.X.O...",
  turn: "X",
  status: "playing",
  stake: 0,
  ...over,
});

const casual = (over: Record<string, any> = {}) => ({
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
  series: { games: 1, x: 0, o: 0, draws: 1 },
  ...over,
});

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: groupMsg("x") }),
  S("plain group text forwarded", T(groupMsg("hello"))),
  S("analytics returns Error", T(groupMsg("hello")), {
    changes: "admin alert on failure",
    fn: { "uhm-analytics-gateway": "Error" },
  }),
  S("analytics 500", T(groupMsg("hello")), {
    changes: "admin alert on failure",
    fn: { "uhm-analytics-gateway": { __status: 500, __text: "x" } },
  }),
  S("bot in group forwarded", T(groupMsg("/dooz", { from: bot }))),
  S("/dooz", T(groupMsg("/dooz")), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: {
      "rpc:uhm_dooz_create": { game: game({ status: "waiting", o_user_id: null, o_name: null, o_display: null }) },
      "rpc:uhm_dooz_attach": true,
    },
  }),
  S("/start reply stake", T(groupMsg("/start@UHM009_BOT ۵", replyTo(user(777)))), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: {
      "rpc:uhm_dooz_create": {
        game: game({
          status: "waiting",
          target_user_id: 777,
          target_name: "Reza",
          o_display: null,
          o_name: null,
          stake: 5,
          is_golden: true,
        }),
      },
      "rpc:uhm_dooz_attach": true,
    },
  }),
  S("/dooz stake out of range, reply to bot", T(groupMsg("/dooz 50", replyTo(bot))), {
    changes: "/dooz as a reply to the bot opens the 👹 غول UHM menu",
    db: {
      "rpc:uhm_dooz_create": {
        game: game({ status: "waiting", summary_note: "دعوت باز", o_display: null, o_name: null }),
      },
      "rpc:uhm_dooz_attach": false,
    },
  }),
  S("/dooz attach send fails", T(groupMsg("/dooz")), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: { "rpc:uhm_dooz_create": { game: game({ status: "waiting" }) } },
    tg: { sendMessage: { __status: 400, __body: { ok: false } } },
  }),
  S("/dooz already active", T(groupMsg("/dooz")), { db: { "rpc:uhm_dooz_create": { error: "already_active" } } }),
  S("/dooz insufficient", T(groupMsg("/dooz 7", replyTo(user(777)))), {
    db: { "rpc:uhm_dooz_create": { error: "insufficient_points", stake: 7, have: 3 } },
  }),
  S("/dooz other error", T(groupMsg("/dooz")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_dooz_create": { error: "x" } },
  }),
  S("/rank", T(groupMsg("/rank")), {
    db: {
      "rpc:uhm_dooz_standings": {
        finished_games: 12,
        players: [
          { rank: 1, name: "A\nB", rated_games: 12, rating: 1032.6, wins: 8, draws: 2, losses: 2 },
          { rank: 2, name: null, rated_games: 3, rating: 990, wins: 1, draws: 0, losses: 2 },
          { rank: 4, name: "Z", rated_games: 0, rating: 1000, wins: 0, draws: 0, losses: 0 },
        ],
      },
    },
  }),
  S("/mystats empty", T(groupMsg("/mystats")), {
    changes: "/mystats: 👹 غول UHM record",
    db: { "rpc:uhm_dooz_standings": { players: [] } },
  }),
  S("/doozrules", T(groupMsg("/doozrules")), { changes: "rules: 👹 غول UHM + inline" }),
  S("cb rules", T(callback("dz:rules:5")), { changes: "rules: 👹 غول UHM + inline" }),
  S("cb rank empty", T(callback("dz:rank:5")), { db: { "rpc:uhm_dooz_standings": {} } }),
  S("cb mine", T(callback("dz:mine")), {
    changes: "/mystats: 👹 غول UHM record",
    db: { "rpc:uhm_dooz_standings": { players: [] } },
  }),
  S("cb no id", T(callback("dz:play"))),
  S("cb private", T(callback("dz:rules:5", { chat: privateChat(501) }))),
  S("cb askresign", T(callback("dz:askresign:5")), {
    db: { "GET uhm_dooz_games": [{ id: 5, status: "playing", x_user_id: 501, o_user_id: 777 }] },
  }),
  S("cb askresign inactive", T(callback("dz:askresign:5")), { db: { "GET uhm_dooz_games": [] } }),
  S("cb askresign not player", T(callback("dz:askresign:5")), {
    db: { "GET uhm_dooz_games": [{ id: 5, status: "playing", x_user_id: 1, o_user_id: 2 }] },
  }),
  S("cb keep", T(callback("dz:keep:5:501"))),
  S("cb keep other user", T(callback("dz:keep:5:777"))),
  S("cb giveup ok", T(callback("dz:giveup:5:4242:501")), {
    db: {
      "rpc:uhm_dooz_resign": { game: game({ status: "won", winner_id: 777, finish_reason: "resigned" }) },
      "rpc:uhm_dooz_rating_result": { rated: true, x_before: 1000, x_after: 990.4, o_before: 1000, o_after: 1009.6 },
    },
  }),
  S("cb giveup error", T(callback("dz:giveup:5:4242:501")), {
    db: {
      "rpc:uhm_dooz_resign": {
        error: "not_playing",
        game: game({ status: "draw", summary_note: "؟", x_display: undefined }),
      },
      "GET uhm_dooz_games": [game({ status: "draw" })],
      "rpc:uhm_dooz_rating_result": { rated: false },
    },
  }),
  S("cb giveup wrong user", T(callback("dz:giveup:5:4242:777"))),
  S("cb rematch ok", T(callback("dz:rematch:5")), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: {
      "rpc:uhm_dooz_rematch": {
        game: game({ status: "waiting", target_user_id: 777, target_name: "Reza", o_display: null, o_name: null }),
      },
      "rpc:uhm_dooz_attach": true,
    },
  }),
  S("cb rematch active", T(callback("dz:rematch:5")), { db: { "rpc:uhm_dooz_rematch": { error: "already_active" } } }),
  S("cb rematch error", T(callback("dz:rematch:5")), { db: { "rpc:uhm_dooz_rematch": { error: "x" } } }),
  S("cb new finished", T(callback("dz:new:5")), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: {
      "GET uhm_dooz_games": [{ id: 5, status: "won" }],
      "rpc:uhm_dooz_create": { game: game({ status: "waiting" }) },
      "rpc:uhm_dooz_attach": true,
    },
  }),
  S("cb new unfinished", T(callback("dz:new:5")), { db: { "GET uhm_dooz_games": [{ id: 5, status: "playing" }] } }),
  S("cb invalid action", T(callback("dz:zzz:5"))),
  S("cb join ok", T(callback("dz:join:5")), { db: { "rpc:uhm_dooz_action": { game: game() } } }),
  S("cb decline", T(callback("dz:decline:5")), {
    changes: "invitation keyboard: «🤖 با ربات»",
    db: { "rpc:uhm_dooz_action": { declined: true, game: game({ status: "waiting", o_display: null, o_name: null }) } },
  }),
  S("cb play won", T(callback("dz:play:5:4")), {
    db: {
      "rpc:uhm_dooz_action": { game: game({ status: "won", winner_id: 501, summary_note: "🔥", is_golden: true }) },
      "rpc:uhm_dooz_rating_result": { __status: 500, __text: "x" },
    },
  }),
  S("cb play draw", T(callback("dz:play:5:8")), {
    db: { "rpc:uhm_dooz_action": { game: game({ status: "draw" }) }, "rpc:uhm_dooz_rating_result": {} },
  }),
  S("cb play cancelled", T(callback("dz:play:5:x")), {
    db: { "rpc:uhm_dooz_action": { game: game({ status: "cancelled", o_user_id: null }) } },
  }),
  S("cb play expired view", T(callback("dz:play:5:1")), {
    db: { "rpc:uhm_dooz_action": { game: game({ status: "expired" }) } },
  }),
  S("cb play O turn", T(callback("dz:play:5:1")), {
    db: {
      "rpc:uhm_dooz_action": { game: game({ turn: "O", x_display: null, o_display: null }) },
      "GET uhm_dooz_games": [],
    },
  }),
  S("cb action reserved", T(callback("dz:join:5")), {
    db: { "rpc:uhm_dooz_action": { error: "reserved_target", secs_left: 40, target_name: "Reza" } },
  }),
  S("cb action insufficient", T(callback("dz:join:5")), {
    db: { "rpc:uhm_dooz_action": { error: "insufficient_opponent_points", stake: 5, have: 1 } },
  }),
  S("cb action expired refresh", T(callback("dz:join:5")), {
    db: { "rpc:uhm_dooz_action": { error: "expired", game: game({ status: "expired" }) } },
  }),
  S("cb action occupied", T(callback("dz:play:5:0")), {
    db: { "rpc:uhm_dooz_action": { error: "occupied", game: game() } },
  }),
  S("cb action unknown error", T(callback("dz:play:5:0")), { db: { "rpc:uhm_dooz_action": { error: "zzz" } } }),
  S("cb refresh edit fails", T(callback("dz:join:5")), {
    db: { "rpc:uhm_dooz_action": { game: game() } },
    tg: { editMessageText: { __status: 400, __body: { ok: false, description: "message is not modified" } } },
  }),
  S("cb refresh edit error", T(callback("dz:join:5")), {
    db: { "rpc:uhm_dooz_action": { game: game() } },
    tg: { editMessageText: { __status: 400, __body: { ok: false, description: "bad" } } },
  }),
  // ── 👹 غول UHM (unrated games against the bot) and inline dooz ──
  S("/dooz bot menu", T(groupMsg("/dooz bot")), { changes: "new: 👹 غول UHM" }),
  S("cb bot start (bot opens)", T(callback("dzb:n:501:3:b")), {
    changes: "new: 👹 غول UHM",
    db: { "rpc:uhm_dooz_casual_start": { game: casual({ x_user: null, o_user: 501, board: "X........", turn: "O" }) } },
  }),
  S("cb bot move", T(callback("dzb:p:31:8")), {
    changes: "new: 👹 غول UHM",
    db: {
      "rpc:uhm_dooz_casual_get": casual({ board: "X...O....", moves: 2, last_cell: 4 }),
      "rpc:uhm_dooz_casual_move": { game: casual({ board: "X..OO...X", moves: 4, last_cell: 3 }) },
    },
  }),
  S("cb bot won board", T(callback("dzb:qn:31")), {
    changes: "new: 👹 غول UHM",
    db: {
      "rpc:uhm_dooz_casual_get": casual({ status: "won", winner: "O", line: [2, 4, 6], board: "XXO.O.O.X" }),
    },
  }),
  S(
    "inline query private",
    T({ update_id: 1, inline_query: { id: "iq", from: user(), query: "", chat_type: "private" } }),
    {
      changes: "new: inline dooz",
      db: { "GET uhm_dooz_casual_settings": [{ inline_enabled: true, bot_enabled: true, bot5_enabled: true }] },
    },
  ),
  S(
    "inline cb join",
    T({
      update_id: 2,
      callback_query: { id: "c", data: "dzi:j:501:3", from: user(777), inline_message_id: "IM1", chat_instance: "x" },
    }),
    {
      changes: "new: inline dooz",
      db: {
        "rpc:uhm_dooz_casual_start": {
          game: casual({
            mode: "friend",
            chat_id: null,
            message_id: null,
            inline_id: "IM1",
            o_user: 777,
            o_name: "Reza",
          }),
        },
      },
    },
  ),
  S("other callback forwarded", T(callback("as:menu"))),
];
