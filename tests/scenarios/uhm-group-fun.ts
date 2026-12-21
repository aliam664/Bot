// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import {
  bot,
  callback,
  GROUP,
  groupMsg,
  hook,
  privateChat,
  privateMsg,
  replyTo,
  setup,
  user,
} from "../support/updates.ts";

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});

const duelBase = {
  id: 41,
  challenger_id: 501,
  challenger_name: "Ali",
  challenger_disp: "Ali (۱۲۰)",
  opponent_id: 777,
  opponent_name: "Reza",
  opponent_disp: "Reza (۸۰)",
  opponent_username: "reza",
  stake: 25,
  room: "dice",
  message_id: 4242,
};
const duel = (over: Record<string, any>) => ({ ...duelBase, ...over });
const duels: Record<string, any> = {
  setup_dice: duel({ status: "setup", max_stake: 80, c_avail: 120, o_avail: 80 }),
  setup_zero: duel({ status: "setup", max_stake: 0, stake: 0, c_avail: 0, o_avail: null, room: "rps" }),
  setup_big: duel({ status: "setup", max_stake: 5000, stake: 5000, room: "number" }),
  waiting: duel({ status: "waiting", room: "rps" }),
  waiting_named: duel({ status: "waiting", opponent_name: "@reza", stake: 0, room: "quiz" }),
  dice_play: duel({ status: "playing", state: { round: 2, history: [{ c: 3, o: 3 }], c_roll: 5, o_rolling: true } }),
  dice_fresh: duel({ status: "playing", state: {} }),
  rps_play: duel({
    status: "playing",
    room: "rps",
    state: {
      c_score: 1,
      o_score: 0,
      round: 3,
      c_locked: true,
      history: [{ r: 1, c: "r", o: "s", w: "c" }, { r: 2, c: "p", o: "p", w: "t" }, { r: 3, c: "s", o: "r", w: "o" }],
    },
  }),
  dooz_play: duel({
    status: "playing",
    room: "dooz",
    state: { board: "X.O..X...", x_is_challenger: false, turn: "O" },
  }),
  quiz_play: duel({
    status: "playing",
    room: "quiz",
    state: {
      c_score: 1,
      o_score: 1,
      q_num: 3,
      question: "پایتخت؟",
      options: ["تهران", "قم", "یزد", "ری"],
      c_missed: true,
      o_missed: true,
    },
  }),
  number_play: duel({
    status: "playing",
    room: "number",
    state: {
      guesses: [{ squares: "GYXX", digits: "1234", name: "Ali" }, { squares: "GGGX", digits: "1243", name: "Reza" }],
    },
  }),
  declined: duel({ status: "declined" }),
  cancelled: duel({ status: "cancelled" }),
  expired: duel({ status: "expired" }),
  won_dice: duel({ status: "won", winner_id: 501, state: { history: [{ c: 6, o: 2 }] }, summary_note: "🔥 نوار ۳" }),
  won_rps: duel({ status: "won", room: "rps", winner_id: 777, state: { c_score: 1, o_score: 2 } }),
  won_quiz: duel({ status: "won", room: "quiz", winner_id: 777, stake: 0, state: { c_score: 0, o_score: 2 } }),
  won_number: duel({ status: "won", room: "number", winner_id: 501, state: { secret: "9081" } }),
  draw: duel({ status: "draw", room: "dooz", state: {} }),
  forfeit: duel({ status: "forfeit", winner_id: 777, state: { timeout_forfeit: true } }),
  forfeit_manual: duel({ status: "forfeit", winner_id: 501, stake: 0, state: {} }),
};

const funRound = (over: Record<string, any>) => ({ id: 88, chat_id: GROUP, message_id: 4242, ...over });
const rounds: Record<string, any> = {
  quiz_open: funRound({
    kind: "quiz",
    state: "open",
    prompt: "۲+۲؟",
    options: ["۳", "۴", "۵", "۶"],
    voters: ["a", "b", "c", "d", "e", "f", "g"],
    is_golden: true,
  }),
  quiz_open_reveal: funRound({
    kind: "quiz",
    state: "open",
    prompt: "?",
    options: ["x", "y"],
    voters: [],
    reveal_secs: 2,
  }),
  quiz_closed: funRound({
    kind: "quiz",
    state: "closed",
    prompt: "?",
    answer: "۴",
    quiz_winners: [{ name: "a", pts: 5 }, { name: "b", pts: 3 }, { name: "c", pts: 2 }],
    winner_name: "A*",
    summary_note: "note",
  }),
  quiz_closed_nobody: funRound({ kind: "quiz", state: "closed", prompt: "?", voters: ["a"] }),
  quiz_closed_empty: funRound({ kind: "quiz", state: "closed", prompt: "?" }),
  word_open: funRound({ kind: "word", state: "open", prompt: "میوه", mask: "س _ ب", guessed: "سبکم", mistakes: 7 }),
  word_won: funRound({
    kind: "word",
    state: "closed",
    prompt: "میوه",
    mask: "سیب",
    answer: "سیب",
    guessed: "سیبک",
    mistakes: 1,
    winner_name: "Ali",
    word_helpers: [{ name: "B", pts: 2 }],
  }),
  word_lost: funRound({ kind: "word", state: "closed", prompt: "میوه", mask: "س _ ب", answer: "سیب", mistakes: 8 }),
  word_closed: funRound({ kind: "word", state: "closed", prompt: "میوه", mask: "س _ ب", mistakes: 2 }),
  number_open_empty: funRound({ kind: "number", state: "open", guesses: [] }),
  number_open: funRound({
    kind: "number",
    state: "open",
    is_golden: true,
    guesses: Array.from(
      { length: 11 },
      (_, i) => ({ squares: "GYXX", digits: String(1000 + i), name: i % 2 ? "Ali" : null }),
    ),
    best_guess: { squares: "GGGX", digits: "4321", name: "Sara" },
  }),
  number_won: funRound({
    kind: "number",
    state: "closed",
    answer: "4321",
    winner_name: "Sara",
    guesses: [{ squares: "GGGG", digits: "4321", name: "Sara" }],
  }),
  number_lost: funRound({ kind: "number", state: "closed", guesses: [] }),
  either_open: funRound({
    kind: "either",
    state: "open",
    options: ["چای", "قهوه"],
    voters: ["a", "b"],
    reveal_secs: 9,
  }),
  either_open_empty: funRound({ kind: "either", state: "open", options: ["چای", "قهوه"] }),
  either_major: funRound({
    kind: "either",
    state: "closed",
    options: ["چای", "قهوه"],
    counts: [3, 1],
    either_winners: ["a", "b", "c"],
  }),
  either_tie: funRound({ kind: "either", state: "closed", options: ["چای", "قهوه"], counts: [2, 2] }),
  either_few: funRound({ kind: "either", state: "closed", options: ["چای", "قهوه"], counts: [1, 0] }),
  either_b_only: funRound({
    kind: "either",
    state: "closed",
    options: ["چای", "قهوه"],
    counts: [0, 5],
    is_golden: true,
  }),
};

/** Typed numbers now take one database call (uhm_fun_number_input) and react before the card update. */
const FAST = "one database call for typed numbers; reaction first";
const fastNumber = (kind: string, extra: Record<string, any> = {}) => ({
  "rpc:uhm_fun_number_input": { kind, ...extra },
});
/** A guess in round 88 (card 4242): the live step-by-step mocks plus the same answer from the fast call. */
const numberRound = (r: Record<string, any>) => ({
  "GET uhm_fun_rounds": [{ id: 88, message_id: 4242 }],
  "rpc:uhm_clean_number_guess": r,
  ...fastNumber("round", { id: 88, message_id: 4242, r }),
});

const leaderboard = {
  mode: "week",
  hours_left: 50,
  last_champion: { name: "Champ", total: 300 },
  leaders: [
    { name: "A", total: 90, streak: 3, dooz_points: 20, fun_points: 70 },
    { name: "B", total: 60, streak: 1, dooz_points: 0, fun_points: 60 },
    { name: "C", total: 30, dooz_points: 10, fun_points: 20 },
    { name: "D", total: 10, dooz_points: 0, fun_points: 10 },
  ],
  me: {
    rank: 2,
    total: 60,
    gap_to_above: 30,
    above_name: "A",
    daily_kinds: ["quiz"],
    daily_claimed: false,
    streak: 2,
    best_streak: 5,
  },
};

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: groupMsg("x") }),
  S("setup probe", { headers: setup, body: { action: "probe" } }),
  S("setup activate", { headers: setup, body: { action: "activate" } }, {
    changes: "allowed_updates + inline_query; /iq in the command menu",
  }),
  S("setup activate unexpected webhook", { headers: setup, body: { action: "activate" } }, {
    tg: { getWebhookInfo: { url: "https://elsewhere" } },
  }),
  S("setup bad action", { headers: setup, body: { action: "x" } }),
  S("setup failure", { headers: setup, body: { action: "probe" } }, {
    changes: "admin alert on failure",
    fn: { "uhm-dooz-gateway": "Error" },
  }),
  S("dashboard handles private /dashboard", T(privateMsg(111, "/dashboard")), {
    fn: { "uhm-admin-dashboard": { handled: true } },
  }),
  S("dashboard down for /dashboard", T(privateMsg(111, "/dashboard")), {
    changes: "admin alert on failure",
    fn: { "uhm-admin-dashboard": { __status: 500, __text: "Error" } },
  }),
  S("dashboard declines private /admin -> forward", T(privateMsg(111, "/admin@UHM009_BOT"))),
  S(
    "CSP crash report -> ai assistant (log check)",
    T(groupMsg(undefined, {
      document: { file_id: "R1", file_unique_id: "uR1", file_name: "crash_20261208_182628.report" },
    })),
    { changes: "crash_….report files go to the log check", fn: { "uhm-ai-assistant": { handled: true } } },
  ),
  S(
    "photo whose caption tags the bot -> ai assistant",
    T(groupMsg(undefined, {
      photo: [{ file_id: "P1", file_unique_id: "uP1" }],
      caption: "@UHM009_BOT این ارور چیه؟",
    })),
    {
      changes: "photos tagging/replying to the bot go to uhm-ai-assistant",
      fn: { "uhm-ai-assistant": { handled: true } },
    },
  ),
  S(
    "photo reply to the bot with a caption",
    T(groupMsg(undefined, { photo: [{ file_id: "P2" }], caption: "اینو ببین", ...replyTo(bot) })),
    {
      changes: "photos tagging/replying to the bot go to uhm-ai-assistant",
      fn: { "uhm-ai-assistant": { handled: false } },
    },
  ),
  S("dashboard down for group msg -> continue", T(groupMsg("hello")), {
    changes: "admin alert on failure",
    fn: { "uhm-admin-dashboard": { __status: 500, __text: "x" } },
  }),
  S("dashboard handles group msg", T(groupMsg("/chain")), {
    fn: { "uhm-admin-dashboard": { handled: true } },
  }),
  S("ad: callback handled", T(callback("ad:home", { chat: privateChat(111), from: user(111) })), {
    fn: { "uhm-admin-dashboard": { handled: true } },
  }),
  S("plain group text forwarded", T(groupMsg("سلام", replyTo(user(777))))),
  S("reply to bot not synced", T(groupMsg("سلام", replyTo(bot)))),
  S("forward to dooz fails", T(groupMsg("hello")), {
    changes: "admin alert on failure",
    fn: { "uhm-dooz-gateway": "Error" },
  }),
  S("bot sender forwarded", T(groupMsg("/quiz", { from: bot }))),
  S("private text forwarded", T(privateMsg(501, "hello"))),
  // fun commands
  // the menu is already complete here (live and source agree); the /iq menu sync has its own function test
  S("/quiz opens the topic menu", T(groupMsg("/quiz")), {
    tg: { getMyCommands: ["duel", "guide", "daily", "iq"].map((command) => ({ command, description: command })) },
  }),
  S("/quiz topic only opens the level menu", T(groupMsg("/quiz تاریخ"))),
  S("/quiz topic + level starts a round", T(groupMsg("/quiz تاریخ سخت")), {
    db: {
      "rpc:uhm_fun_start": { round: rounds.quiz_open },
      "rpc:uhm_fun_attach": true,
      "rpc:uhm_guide_claim": { should_send: false },
    },
  }),
  S("/quiz level only (commands cached)", T(groupMsg("/quiz@UHM009_BOT آسون")), {
    db: { "rpc:uhm_fun_start": { round: rounds.quiz_open_reveal }, "rpc:uhm_fun_attach": true },
  }),
  S("/word starts", T(groupMsg("/word")), {
    seed: 3,
    db: { "rpc:uhm_fun_start": { round: rounds.word_open }, "rpc:uhm_fun_attach": true },
  }),
  S("/number starts", T(groupMsg("/number")), {
    changes: "code card redesign",
    db: { "rpc:uhm_fun_start": { round: rounds.number_open_empty }, "rpc:uhm_fun_attach": true },
  }),
  S("/either attach fails", T(groupMsg("/either")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_fun_start": { round: rounds.either_open }, "rpc:uhm_fun_attach": false },
  }),
  ...["already_open", "cooldown", "exhausted", "other"].map((e) =>
    S(`/quiz error ${e}`, T(groupMsg("/quiz ورزش")), { db: { "rpc:uhm_fun_start": { error: e } } })
  ),
  S("/score", T(groupMsg("/score")), { db: { "rpc:uhm_leaderboard_view": leaderboard } }),
  S("/score empty all", T(groupMsg("/score")), {
    db: { "rpc:uhm_leaderboard_view": { mode: "all", leaders: [], me: { daily_claimed: true } } },
  }),
  S("/score empty week few hours", T(groupMsg("/score")), {
    db: { "rpc:uhm_leaderboard_view": { mode: "week", hours_left: 5, leaders: [] } },
  }),
  S("/daily", T(groupMsg("/daily")), { db: { "rpc:uhm_leaderboard_view": leaderboard } }),
  S("/daily claimed", T(groupMsg("/daily")), {
    db: {
      "rpc:uhm_leaderboard_view": {
        me: { daily_claimed: true, daily_kinds: ["quiz", "word", "dooz"], rank: 1, total: 9 },
      },
    },
  }),
  S("/daily no data", T(groupMsg("/daily"))),
  S("/guide", T(groupMsg("/guide"))),
  S("/help", T(groupMsg("/help"))),
  S("/pin non-admin", T(groupMsg("/pin"))),
  S("/pin admin sends and pins", T(groupMsg("/pin")), {
    tg: { getChatMember: { status: "administrator" } },
    db: { "rpc:uhm_guide_claim": { should_send: true, prev_message_id: 12 } },
  }),
  S("/pin admin edit fails, pin fails", T(groupMsg("پین راهنما")), {
    tg: {
      getChatMember: { status: "creator" },
      editMessageText: { __status: 400, __body: { ok: false, description: "message to edit not found" } },
      pinChatMessage: { __status: 400, __body: { ok: false, description: "not enough rights" } },
    },
    db: { "rpc:uhm_guide_claim": { should_send: true, prev_message_id: 12 } },
  }),
  S("guide claim db error", T(groupMsg("پین بازی")), {
    tg: { getChatMember: { status: "creator" } },
    db: { "rpc:uhm_guide_claim": { __status: 500, __text: "x" } },
  }),
  S("راهنمای ربات", T(groupMsg("راهنمای ربات"))),
  // duel start
  S("دوئل reply", T(groupMsg("دوئل", replyTo(user(777)))), {
    db: {
      "rpc:uhm_duel_create": { duel: duels.setup_dice },
      "rpc:uhm_duel_attach": true,
      "rpc:uhm_guide_claim": { should_send: false },
    },
  }),
  S("دوئل reply to bot", T(groupMsg("دوئل", replyTo(bot)))),
  S("دوئل to topic creation message", T(groupMsg("دوئل", replyTo(user(777), { forum_topic_created: { name: "t" } })))),
  S("/duel no target", T(groupMsg("/duel"))),
  S("دوئل mention stake room", T(groupMsg("دوئل @reza_99 50 تاس")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_duel_create": { duel: duels.setup_big }, "rpc:uhm_duel_attach": false },
  }),
  S(
    "دوئل text mention all-in",
    T(groupMsg("دوئل کل سنگ", {
      entities: [{
        type: "text_mention",
        offset: 5,
        length: 3,
        user: user(888, { first_name: "Mina", last_name: undefined }),
      }],
    })),
    { db: { "rpc:uhm_duel_create": { error: "zero_balance_allin", c_avail: 0 } } },
  ),
  ...[
    ["missing_target", {}],
    ["self_duel", {}],
    ["already_playing", {}],
    ["zero_balance_allin", { c_avail: 5, opp_name: "Reza" }],
    ["challenger_insufficient", { c_avail: 3 }],
    ["opponent_insufficient", { o_avail: 4, opp_name: "Reza" }],
    ["invalid_stake", {}],
    ["mystery", {}],
  ].map(([e, extra]) =>
    S(`duel create error ${e}`, T(groupMsg("دوئل ۱۰ دوز", replyTo(user(777)))), {
      db: { "rpc:uhm_duel_create": { error: e, ...(extra as any) } },
    })
  ),
  S("دوئل chatter is not a command", T(groupMsg("دوئل خیلی باحال بود امروز"))),
  S("دوئل quiz word", T(groupMsg("دوئل کوییز", replyTo(user(777)))), {
    db: { "rpc:uhm_duel_create": { duel: duels.waiting_named }, "rpc:uhm_duel_attach": true },
  }),
  S("دوئل number word", T(groupMsg("دوئل کد", replyTo(user(777)))), {
    db: { "rpc:uhm_duel_create": { duel: duels.setup_zero }, "rpc:uhm_duel_attach": true },
  }),
  // numeric inputs: one uhm_fun_number_input call (the live code still makes one call per step, mocked too)
  S("custom stake ok", T(groupMsg("۳۰")), {
    changes: FAST,
    db: {
      "rpc:uhm_duel_set_custom_stake": { duel: duels.setup_dice },
      ...fastNumber("stake", { custom: { duel: duels.setup_dice } }),
    },
  }),
  S("custom stake error", T(groupMsg("30")), {
    changes: FAST,
    db: {
      "rpc:uhm_duel_set_custom_stake": { error: "challenger_insufficient", c_avail: 10 },
      ...fastNumber("stake", { custom: { error: "challenger_insufficient", c_avail: 10 } }),
    },
  }),
  S("duel number guess", T(groupMsg("1234")), {
    changes: FAST,
    db: {
      "rpc:uhm_duel_number_guess": { duel: duels.number_play, finished: true },
      ...fastNumber("duel", { duel: { duel: duels.number_play, finished: true } }),
    },
  }),
  // number code game + tidy game chat (uhm_clean_number_guess: reaction, deletes, moving the card)
  S("fun number guess", T(groupMsg("4321")), {
    changes: FAST,
    db: {
      "rpc:uhm_fun_guess": { round: rounds.number_won },
      ...numberRound({
        round: rounds.number_won,
        win: true,
        reaction: "🏆",
        delete: [701, 702, 703],
        card: 4242,
        relocate: false,
      }),
    },
  }),
  S("fun number guess open", T(groupMsg("4320")), {
    changes: FAST,
    db: {
      "rpc:uhm_fun_guess": { round: rounds.number_open },
      ...numberRound({ round: rounds.number_open, reaction: "🔥", delete: [690], card: 4242, relocate: false }),
    },
  }),
  S("fun number guess, nothing to delete", T(groupMsg("4322")), {
    changes: FAST,
    db: numberRound({ round: rounds.number_open, reaction: "🗿", delete: [], card: 4242 }),
  }),
  S("fun number guess duplicate -> 👀 only", T(groupMsg("4323")), {
    changes: FAST,
    db: numberRound({ error: "dup", reaction: "👀" }),
  }),
  S("fun number guess moves the card down", T(groupMsg("4324")), {
    changes: FAST,
    db: {
      ...numberRound({ round: rounds.number_open, reaction: "⚡", delete: [], card: 4242, relocate: true }),
      "rpc:uhm_clean_number_move": true,
    },
  }),
  S("fun number guess, card already moved by another guess", T(groupMsg("4325")), {
    changes: FAST,
    db: {
      ...numberRound({ round: rounds.number_won, reaction: "🏆", delete: [], card: 4242, relocate: true }),
      "rpc:uhm_clean_number_move": false,
    },
  }),
  S("fun number guess, reaction fails", T(groupMsg("4326")), {
    changes: FAST,
    db: numberRound({ round: rounds.number_open, reaction: "🗿", delete: [5], card: 4242 }),
    tg: {
      setMessageReaction: { __status: 400, __body: { ok: false, description: "Bad Request: REACTION_INVALID" } },
      deleteMessages: { __status: 400, __body: { ok: false, description: "Bad Request: message can't be deleted" } },
    },
  }),
  S("fun number guess, number game ban", T(groupMsg("4327")), {
    changes: FAST,
    db: {
      ...fastNumber("banned", {
        gate: { game: "number", banned: true, ban_game: "number", ban_until: null, disabled: false },
      }),
      "rpc:uhm_panel_notice_once": true,
    },
  }),
  S("fun number guess, fast call missing -> step by step", T(groupMsg("4328")), {
    changes: FAST,
    db: {
      "GET uhm_fun_rounds": [{ id: 88, message_id: 4242 }],
      "rpc:uhm_clean_number_guess": { round: rounds.number_open, reaction: "⚡", delete: [], card: 4242 },
      "rpc:uhm_fun_number_input": { __status: 500, __body: { message: "boom" } },
    },
  }),
  // /clean: tidy game chat setting (group admins + bot admins)
  S("/clean by a group admin", T(groupMsg("/clean")), {
    changes: "tidy game chat; Code IQ card",
    db: { "rpc:uhm_panel_settings_get": { disabled: [], clean: { number: "last5", wordle: "best3" } } },
    tg: { getChatMember: { status: "administrator" } },
  }),
  S("/clean by a member -> refused", T(groupMsg("/clean@UHM009_BOT")), {
    changes: "tidy game chat; Code IQ card",
    tg: { getChatMember: { status: "member" } },
  }),
  S("fun:clean set by an admin", T(callback("fun:clean:number:off")), {
    changes: "tidy game chat; Code IQ card",
    db: {
      "rpc:uhm_panel_set_clean": { ok: true, audit_id: 9, settings: { clean: { number: "off", wordle: "best3" } } },
    },
    tg: { getChatMember: { status: "creator" } },
  }),
  S("fun:clean unchanged", T(callback("fun:clean:wordle:best3")), {
    changes: "tidy game chat; Code IQ card",
    db: { "rpc:uhm_panel_set_clean": { ok: true, unchanged: true, settings: {} } },
    tg: { getChatMember: { status: "administrator" } },
  }),
  S("fun:clean by a member -> alert", T(callback("fun:clean:number:off")), {
    changes: "tidy game chat; Code IQ card",
    tg: { getChatMember: { status: "member" } },
  }),
  S("fun:clean bad game", T(callback("fun:clean:chess:off")), { changes: "tidy game chat" }),
  S("fun:clean db error", T(callback("fun:clean:number:last5")), {
    changes: "tidy game chat; Code IQ card",
    db: { "rpc:uhm_panel_set_clean": { __status: 500, __body: { message: "boom" } } },
    tg: { getChatMember: { status: "administrator" } },
  }),
  S("number with no game -> forward", T(groupMsg("5555")), {
    changes: FAST,
    db: { "GET uhm_fun_rounds": [], ...fastNumber("none") },
  }),
  S("short number with no stake -> forward", T(groupMsg("12")), { changes: FAST, db: fastNumber("none") }),
  // duel callbacks
  ...Object.entries(duels).map(([k, d]) =>
    S(`duel cfg renders ${k}`, T(callback(`duel:cfg:41:room:${d.room}`)), {
      db: { "rpc:uhm_duel_configure": { duel: d } },
    })
  ),
  S("duel cfg send", T(callback("duel:cfg:41:send:1")), { db: { "rpc:uhm_duel_configure": { duel: duels.waiting } } }),
  S("duel cfg cancel", T(callback("duel:cfg:41:cancel:1")), { db: { "rpc:uhm_duel_configure": {} } }),
  S("duel cfg error with duel", T(callback("duel:cfg:41:stake:10")), {
    db: { "rpc:uhm_duel_configure": { error: "challenger_only", duel: duels.setup_dice } },
  }),
  S("duel cfg error generic", T(callback("duel:cfg:41:stake:10")), {
    db: { "rpc:uhm_duel_configure": { error: "opponent_insufficient", o_avail: 3 } },
  }),
  S("duel cfg bad id", T(callback("duel:cfg:x:room:dice"))),
  ...["accept", "decline", "cancel"].map((a) =>
    S(`duel resp ${a}`, T(callback(`duel:resp:41:${a}`)), {
      db: { "rpc:uhm_duel_respond": { duel: duels.dice_fresh } },
    })
  ),
  S("duel resp bad action", T(callback("duel:resp:41:maybe"))),
  S("duel resp error", T(callback("duel:resp:41:accept")), {
    db: { "rpc:uhm_duel_respond": { error: "not_target", opp_name: "Reza", duel: duels.waiting } },
  }),
  S("duel resp error unknown", T(callback("duel:resp:41:accept")), {
    db: { "rpc:uhm_duel_respond": { error: "zzz" } },
  }),
  S("duel roll", T(callback("duel:roll:41")), {
    db: {
      "rpc:uhm_duel_claim_roll": { ok: true },
      "rpc:uhm_duel_record_roll": { phase: "finished", duel: duels.won_dice },
    },
  }),
  S("duel roll waiting other", T(callback("duel:roll:41")), {
    db: {
      "rpc:uhm_duel_claim_roll": { ok: true },
      "rpc:uhm_duel_record_roll": { phase: "waiting_other", duel: duels.dice_play },
    },
  }),
  S("duel roll dice send fails", T(callback("duel:roll:41")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_duel_claim_roll": { ok: true } },
    tg: { sendDice: { __status: 400, __body: { ok: false, description: "no" } } },
  }),
  S("duel roll claim error", T(callback("duel:roll:41")), {
    db: { "rpc:uhm_duel_claim_roll": { error: "not_participant", duel: duels.dice_play } },
  }),
  S("duel roll claim error other", T(callback("duel:roll:41")), { db: { "rpc:uhm_duel_claim_roll": { error: "x" } } }),
  S("duel roll bad id", T(callback("duel:roll:"))),
  S("duel play ok finished", T(callback("duel:play:41:cell:4")), {
    db: { "rpc:uhm_duel_play": { duel: duels.draw, toast: "مساوی!" } },
  }),
  S("duel play ok", T(callback("duel:play:41:rps:r")), { db: { "rpc:uhm_duel_play": { duel: duels.rps_play } } }),
  S("duel play error", T(callback("duel:play:41:cell:4")), {
    db: { "rpc:uhm_duel_play": { error: "cell_taken", duel: duels.dooz_play } },
  }),
  S("duel play error participant", T(callback("duel:play:41:qpick:1")), {
    db: { "rpc:uhm_duel_play": { error: "not_participant" } },
  }),
  S("duel play bad id", T(callback("duel:play:0x:cell:1"))),
  S("duel rematch ok", T(callback("duel:rematch:41")), {
    db: { "rpc:uhm_duel_rematch": { duel: duels.waiting }, "rpc:uhm_duel_attach": true },
  }),
  S("duel rematch attach fails", T(callback("duel:rematch:41")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_duel_rematch": { duel: duels.waiting }, "rpc:uhm_duel_attach": false },
  }),
  S("duel rematch error", T(callback("duel:rematch:41")), {
    db: { "rpc:uhm_duel_rematch": { error: "not_participant" } },
  }),
  S("duel rematch error other", T(callback("duel:rematch:41")), {
    db: { "rpc:uhm_duel_rematch": { error: "self_duel" } },
  }),
  S("duel rematch bad id", T(callback("duel:rematch:"))),
  S("duel unknown kind", T(callback("duel:zzz:1"))),
  S("duel callback in private", T(callback("duel:roll:41", { chat: privateChat(501) }))),
  S("duel callback from bot", T(callback("duel:roll:41", { from: bot }))),
  // fun callbacks
  S("fun next random", T(callback("fun:next:random")), {
    db: { "rpc:uhm_fun_start": { round: rounds.either_open_empty }, "rpc:uhm_fun_attach": true },
  }),
  S("fun next random error", T(callback("fun:next:random")), { db: { "rpc:uhm_fun_start": { error: "cooldown" } } }),
  S("fun score edit card", T(callback("fun:score:all", { text: "UHM | لیگ هفتگی گروه\n..." })), {
    db: { "rpc:uhm_leaderboard_view": { ...leaderboard, mode: "all" } },
  }),
  S("fun score new card", T(callback("fun:score:week")), { db: { "rpc:uhm_leaderboard_view": leaderboard } }),
  S("fun again quiz", T(callback("fun:again:quiz")), {
    db: { "rpc:uhm_fun_start": { round: rounds.quiz_open }, "rpc:uhm_fun_attach": true },
  }),
  S("fun again by round id", T(callback("fun:again:88")), {
    db: { "GET uhm_fun_rounds": [{ kind: "word" }], "rpc:uhm_fun_start": { error: "already_open" } },
  }),
  S("fun again unknown kind", T(callback("fun:again:chess")), { db: { "rpc:uhm_fun_start": { error: "exhausted" } } }),
  // /quiz topic + level picker
  S(
    "quiz menu: topic → level menu",
    T(callback("fun:qt:history", { text: "UHM | کوییز\n━━\n\n📚 موضوع سوال‌ها رو انتخاب کن:" })),
  ),
  S("quiz menu: all topics", T(callback("fun:qt:all", { text: "UHM | کوییز\n━━\n\n📚 موضوع سوال‌ها رو انتخاب کن:" }))),
  S("quiz menu: unknown topic", T(callback("fun:qt:zzz"))),
  S("quiz menu: back", T(callback("fun:qb", { text: "UHM | کوییز · 📜 تاریخ\n━━\n\nسطح سختی رو انتخاب کن:" }))),
  S("quiz menu: open from card", T(callback("fun:qm", { text: "UHM | کوییز · 📜 تاریخ" }))),
  S(
    "quiz menu: level starts",
    T(callback("fun:ql:history:hard", { text: "UHM | کوییز · 📜 تاریخ\n━━\n\nسطح سختی رو انتخاب کن:" })),
    {
      db: {
        "rpc:uhm_fun_start": { round: { ...rounds.quiz_open, category: "history", level: "hard" } },
        "rpc:uhm_fun_attach": true,
      },
    },
  ),
  S("quiz menu: level exhausted", T(callback("fun:ql:all:easy")), {
    db: { "rpc:uhm_fun_start": { error: "exhausted" } },
  }),
  S("quiz play again keeps topic", T(callback("fun:qa:animals:any")), {
    db: {
      "rpc:uhm_fun_start": { round: { ...rounds.quiz_open, category: "animals", level: "medium" } },
      "rpc:uhm_fun_attach": true,
    },
  }),
  S("quiz card closed with topic", T(callback("fun:close:88")), {
    db: { "rpc:uhm_fun_action": { round: { ...rounds.quiz_closed, category: "geography", level: "easy" } } },
  }),
  S("fun bad id", T(callback("fun:pick:abc:1"))),
  S("fun bad pick", T(callback("fun:pick:88:9"))),
  S("fun bad letter index", T(callback("fun:letter:88:99"))),
  S("fun unknown act", T(callback("fun:zzz:88"))),
  ...Object.entries(rounds).map(([k, r]) =>
    S(`fun close renders ${k}`, T(callback("fun:close:88")), {
      seed: 11,
      db: { "rpc:uhm_fun_action": { round: r } },
      ...(k.startsWith("number") ? { changes: "code card redesign" } : {}),
    })
  ),
  S("fun pick correct open", T(callback("fun:pick:88:1")), {
    db: { "rpc:uhm_fun_action": { my_result: "correct", my_rank: 2, round: rounds.quiz_open } },
  }),
  S("fun pick correct closed", T(callback("fun:pick:88:1")), {
    db: { "rpc:uhm_fun_action": { my_result: "correct", round: rounds.quiz_closed } },
  }),
  S("fun pick wrong", T(callback("fun:pick:88:0")), {
    db: { "rpc:uhm_fun_action": { my_result: "wrong", round: rounds.quiz_open } },
  }),
  S("fun pick wrong closed", T(callback("fun:pick:88:0")), {
    db: { "rpc:uhm_fun_action": { my_result: "wrong", round: rounds.quiz_closed } },
  }),
  S("fun vote", T(callback("fun:pick:88:0")), {
    db: { "rpc:uhm_fun_action": { my_result: "voted", round: rounds.either_open } },
  }),
  S("fun vote closed", T(callback("fun:pick:88:1")), {
    db: { "rpc:uhm_fun_action": { my_result: "voted", round: rounds.either_major } },
  }),
  S("fun letter hit", T(callback("fun:letter:88:3")), {
    seed: 5,
    db: { "rpc:uhm_fun_action": { hit: true, round: rounds.word_open } },
  }),
  S("fun letter miss", T(callback("fun:letter:88:4")), { db: { "rpc:uhm_fun_action": { hit: false } } }),
  ...["already_voted", "already_guessed", "not_owner", "expired", "closed", "other"].map((e) =>
    S(`fun action error ${e}`, T(callback("fun:close:88")), {
      db: { "rpc:uhm_fun_action": { error: e, round: rounds.quiz_closed } },
    })
  ),
  S("fun callback in private", T(callback("fun:close:88", { chat: privateChat(501) }))),
  S("fun action db error", T(callback("fun:close:88")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_fun_action": { __status: 500, __text: "x" } },
  }),
  S("other callback forwarded", T(callback("dz:join:5"))),
];
