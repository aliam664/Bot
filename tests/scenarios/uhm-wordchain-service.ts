// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import {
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

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});

const lobby = {
  id: 9,
  chat_id: GROUP,
  state: "lobby",
  players: [{ user_name: "Ali" }, { user_name: "Reza\nX" }],
  is_golden: true,
};
const legacyResult = {
  id: 3,
  board_id: 70,
  chat_id: GROUP,
  lease_id: "L1",
  reason: "complete",
  turn_count: 6,
  scores: [
    { user_id: 2, name: "B", turns: 2, points: 2 },
    { user_id: 1, name: "A", turns: 4, points: 5, winner: true },
  ],
};
const promptClaim = {
  id: 9,
  chat_id: GROUP,
  board_id: 71,
  stage: 2,
  letters: ["ب", "س"],
  lease_id: "P",
  stages: [{ stage: 1, letter: "ب", winner_id: 1, winner_name: "A", word: "باران" }, { stage: 2, letter: "س" }],
  is_golden: true,
};
const resultClaim = {
  id: 9,
  chat_id: GROUP,
  lease_id: "R",
  state: "finished",
  stages: [{ stage: 1, letter: "ب", winner_id: 1, winner_name: "A", word: "باران" }, { stage: 2, letter: "س" }],
  result: {
    scores: [{ name: "A", round_wins: 1, points: 4, winner: true }, { name: "B", round_wins: 1, points: 1 }],
    summary_note: "🎉",
  },
};
const funCards = [
  {
    chat_id: GROUP,
    message_id: 1,
    id: 5,
    kind: "quiz",
    state: "closed",
    prompt: "?",
    answer: "x",
    quiz_winners: [{ name: "a", pts: 5 }, { name: "b", pts: 3 }, { name: "c", pts: 1 }],
    winner_name: "A!",
    is_golden: true,
  },
  { chat_id: GROUP, message_id: 2, id: 6, kind: "quiz", state: "closed", prompt: "?", voters: ["a"] },
  { chat_id: GROUP, message_id: 3, id: 7, kind: "quiz", state: "closed", prompt: "?", summary_note: "n" },
  {
    chat_id: GROUP,
    message_id: 4,
    id: 8,
    kind: "either",
    state: "closed",
    options: ["a", "b"],
    counts: [3, 1],
    either_winners: ["x"],
  },
  { chat_id: GROUP, message_id: 5, id: 9, kind: "either", state: "closed", options: ["a", "b"], counts: [2, 2] },
  { chat_id: GROUP, message_id: 6, id: 10, kind: "either", state: "closed", options: ["a", "b"], counts: [1, 0] },
  { chat_id: GROUP, message_id: 7, id: 11, kind: "word", state: "closed", prompt: "p", mask: "m", mistakes: 3 },
  { chat_id: GROUP, message_id: 8, id: 12, kind: "number", state: "closed" },
];

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: groupMsg("x") }),
  S("job full", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_chain_expire": 2,
      "rpc:uhm_chain_pending": [legacyResult, { id: 4 }],
      "rpc:uhm_chain_result_claim": legacyResult,
      "rpc:uhm_chain_result_complete": true,
      "rpc:uhm_race_pending": [{ id: 9 }, { id: 10 }],
      "rpc:uhm_race_prompt_claim": (b: any) => (b.p_id === 9 ? promptClaim : null),
      "rpc:uhm_race_prompt_complete": true,
      "rpc:uhm_race_result_claim": (b: any) => (b.p_id === 10 ? { ...resultClaim, id: 10 } : null),
      "rpc:uhm_race_result_complete": true,
      "rpc:uhm_fun_due_reveals": funCards,
      "rpc:uhm_duel_due_timeouts": [
        { id: 1, chat_id: GROUP, message_id: 9, status: "expired", challenger_name: "A", opponent_name: "B" },
        {
          id: 2,
          chat_id: GROUP,
          message_id: 10,
          status: "forfeit",
          room: "rps",
          stake: 10,
          winner_id: 1,
          challenger_id: 1,
          challenger_disp: "A",
          opponent_disp: "B",
          opponent_name: "B",
          summary_note: "!",
        },
        {
          id: 3,
          chat_id: GROUP,
          message_id: 11,
          status: "forfeit",
          room: "zzz",
          winner_id: 2,
          challenger_id: 1,
          challenger_name: "A",
        },
      ],
      "rpc:uhm_guide_pending_auto": { chat_id: GROUP },
      "rpc:uhm_claim_quiet_group_spark": {
        id: 50,
        chat_id: GROUP,
        kind: "word",
        state: "open",
        prompt: "p",
        mask: "_ _",
        is_golden: true,
      },
    },
  }),
  S("job, legacy fails & second minute half", { headers: job, body: {} }, {
    now: "2026-12-05T10:00:30.000Z",
    db: {
      "rpc:uhm_chain_expire": { __status: 500, __text: "x" },
      "rpc:uhm_race_pending": [{ id: 9 }],
      "rpc:uhm_race_prompt_claim": promptClaim,
      "rpc:uhm_race_prompt_complete": false,
      "rpc:uhm_fun_due_reveals": { __status: 500, __text: "x" },
      "rpc:uhm_duel_due_timeouts": { __status: 500, __text: "x" },
    },
  }),
  S("job, publish fails, guide pin fails, spark fails", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_chain_pending": [legacyResult],
      "rpc:uhm_chain_result_claim": legacyResult,
      "rpc:uhm_chain_result_complete": false,
      "rpc:uhm_race_pending": [{ id: 10 }],
      "rpc:uhm_race_result_claim": { ...resultClaim, state: "cancelled", finish_reason: "cancelled" },
      "rpc:uhm_race_result_complete": false,
      "rpc:uhm_guide_pending_auto": { chat_id: GROUP },
      "rpc:uhm_claim_quiet_group_spark": {
        id: 51,
        chat_id: GROUP,
        kind: "quiz",
        state: "open",
        prompt: "?",
        options: ["a", "b"],
      },
    },
    tg: {
      pinChatMessage: { __status: 400, __body: { ok: false } },
      editMessageText: { __status: 400, __body: { ok: false, description: "message is not modified" } },
      sendMessage: (
        b: any,
      ) => (b.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data?.startsWith("fun:pick")
        ? { __status: 400, __body: { ok: false } }
        : { message_id: 61, date: 1 }),
    },
  }),
  S("job, guide send fails, race lobby cancelled", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_race_pending": [{ id: 10 }],
      "rpc:uhm_race_result_claim": { ...resultClaim, state: "cancelled", finish_reason: "timeout" },
      "rpc:uhm_race_result_complete": true,
      "rpc:uhm_guide_pending_auto": { chat_id: GROUP },
      "rpc:uhm_claim_quiet_group_spark": {
        id: 52,
        chat_id: GROUP,
        kind: "either",
        state: "open",
        options: ["a", "b"],
        counts: [0, 0],
      },
    },
    tg: {
      sendMessage: (
        b: any,
      ) => (b.text?.startsWith("سلام") ? { __status: 403, __body: { ok: false } } : { message_id: 62, date: 2 }),
    },
  }),
  S("job, race result without scores", { headers: job, body: {} }, {
    db: {
      "rpc:uhm_race_pending": [{ id: 10 }],
      "rpc:uhm_race_result_claim": { id: 10, chat_id: GROUP, lease_id: "R", state: "finished", result: {} },
      "rpc:uhm_race_result_complete": true,
    },
  }),
  S("race new", T(callback("ad:race:new")), { db: { "rpc:uhm_race_create": lobby, "rpc:uhm_race_attach": true } }),
  S("race new attach fails", T(callback("ad:race:new")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_race_create": lobby, "rpc:uhm_race_attach": false },
  }),
  ...["already_open", "old_game_open", "cooldown", "x"].map((e) =>
    S(`race new error ${e}`, T(callback("ad:race:new")), { db: { "rpc:uhm_race_create": { error: e } } })
  ),
  S("race join stays lobby", T(callback("ad:race:join:9")), {
    db: { "rpc:uhm_race_lobby": { ...lobby, players: [{ user_name: "Ali" }], is_golden: false } },
  }),
  S("race join empty lobby", T(callback("ad:race:ready:9")), {
    db: { "rpc:uhm_race_lobby": { id: 9, state: "lobby" } },
  }),
  S("race start delivers", T(callback("ad:race:start:9")), {
    db: {
      "rpc:uhm_race_lobby": { id: 9, state: "playing" },
      "rpc:uhm_race_prompt_claim": promptClaim,
      "rpc:uhm_race_prompt_complete": true,
    },
  }),
  S("race cancel delivers result", T(callback("ad:race:cancel:9")), {
    db: {
      "rpc:uhm_race_lobby": { id: 9, state: "cancelled" },
      "rpc:uhm_race_result_claim": { ...resultClaim, state: "cancelled", finish_reason: "cancelled" },
      "rpc:uhm_race_result_complete": true,
    },
  }),
  S("race deliver fails", T(callback("ad:race:start:9")), {
    db: {
      "rpc:uhm_race_lobby": { id: 9, state: "playing" },
      "rpc:uhm_race_prompt_claim": { ...promptClaim, board_id: null },
    },
    tg: { sendMessage: { __status: 500, __body: { ok: false } } },
  }),
  ...["need_two", "owner_only", "full", "closed", "expired", "zzz"].map((e) =>
    S(`race lobby error ${e}`, T(callback("ad:race:join:9")), { db: { "rpc:uhm_race_lobby": { error: e } } })
  ),
  S("race bad id", T(callback("ad:race:join:x"))),
  S("race bad act", T(callback("ad:race:kick:9"))),
  S("race in private", T(callback("ad:race:new", { chat: privateChat(501) }))),
  S("non group message", T(privateMsg(501, "/chain"))),
  S("bot message", T(groupMsg("/chain", { from: bot }))),
  S("/chain", T(groupMsg("/chain")), { db: { "rpc:uhm_race_create": lobby, "rpc:uhm_race_attach": true } }),
  S("/chain error", T(groupMsg("/chain@UHM009_BOT")), { db: { "rpc:uhm_race_create": { error: "cooldown" } } }),
  S("/medals", T(groupMsg("/medals")), {
    db: {
      "rpc:uhm_medal_profile": {
        unlocked: 2,
        total: 10,
        achievements: [
          { kind: "dooz", unlocked: true, icon: "❌", title: "دوزباز" },
          { kind: "quiz", unlocked: false, icon: "🧠", title: "دانا", progress: 0, threshold: 5 },
          { kind: "word", unlocked: false, icon: "🔤", title: "واژه", progress: 1, threshold: 10 },
          { kind: "chain", unlocked: false, icon: "⛓", title: "زنجیر", progress: 9, threshold: 3 },
        ],
      },
      "rpc:uhm_leaderboard_view": { me: { streak: 2, best_streak: 4 } },
    },
  }),
  S("/medals all done, leaderboard fails", T(groupMsg("/medals")), {
    db: {
      "rpc:uhm_medal_profile": { unlocked: 0, total: 0, achievements: [] },
      "rpc:uhm_leaderboard_view": { __status: 500, __text: "x" },
    },
  }),
  S("play: plain text ignored", T(groupMsg("سلام"))),
  S("play: numbers ignored", T(groupMsg("بات 1234"))),
  S("play: duel words ignored", T(groupMsg("دوئل", replyTo(bot)))),
  S("play: race guess ok", T(groupMsg("بات سیب")), {
    db: {
      "rpc:uhm_race_active": { id: 9, state: "playing" },
      "rpc:uhm_race_guess": {},
      "rpc:uhm_race_prompt_claim": null,
      "rpc:uhm_race_result_claim": resultClaim,
      "rpc:uhm_race_result_complete": true,
    },
  }),
  ...["not_player", "wait", "late", "wrong_letter", "not_in_dictionary", "not_found", "zzz"].map((e) =>
    S(`play: race error ${e}`, T(groupMsg("سیب", replyTo(bot))), {
      db: {
        "rpc:uhm_race_active": { id: 9, state: "playing" },
        "rpc:uhm_race_guess": { error: e, letter: "ب" },
        "rpc:uhm_race_feedback_allowed": true,
      },
    })
  ),
  S("play: feedback throttled", T(groupMsg("سیب", replyTo(bot))), {
    db: {
      "rpc:uhm_race_active": { id: 9, state: "playing" },
      "rpc:uhm_race_guess": { error: "late" },
      "rpc:uhm_race_feedback_allowed": false,
    },
  }),
  S("play: feedback send fails", T(groupMsg("سیب", replyTo(bot))), {
    db: {
      "rpc:uhm_race_active": { id: 9, state: "playing" },
      "rpc:uhm_race_guess": { error: "not_player" },
      "rpc:uhm_race_feedback_allowed": true,
    },
    tg: { sendMessage: { __status: 400, __body: { ok: false } } },
  }),
  S("play: race in lobby", T(groupMsg("بات سیب")), { db: { "rpc:uhm_race_active": { id: 9, state: "lobby" } } }),
  S("play: reply to someone else", T(groupMsg("سیب", replyTo(user(777))))),
  S("play: reply non persian", T(groupMsg("apple", replyTo(bot)))),
  S("legacy: ok turn", T(groupMsg("بات سیب")), {
    db: { "rpc:uhm_chain_play_active": { round_id: 3, word: "سیب", turn_count: 4, next_letter: "ب" } },
  }),
  S("legacy: not found", T(groupMsg("سیب", replyTo(bot))), {
    db: { "rpc:uhm_chain_play_active": { error: "not_found" } },
  }),
  S("legacy: duplicate", T(groupMsg("سیب", replyTo(bot))), {
    db: { "rpc:uhm_chain_play_active": { error: "duplicate" } },
  }),
  S("legacy: expired with result", T(groupMsg("سیب", replyTo(bot))), {
    db: {
      "rpc:uhm_chain_play_active": { error: "expired", result: legacyResult },
      "rpc:uhm_chain_result_claim": { ...legacyResult, reason: "timeout", scores: [] },
      "rpc:uhm_chain_result_complete": true,
    },
  }),
  S("legacy: expired no result", T(groupMsg("سیب", replyTo(bot))), {
    db: { "rpc:uhm_chain_play_active": { error: "expired" } },
  }),
  ...["same_player", "wrong_letter", "repeated", "not_in_dictionary", "invalid", "zzz"].map((e) =>
    S(`legacy: error ${e}`, T(groupMsg("بات سیب")), {
      db: { "rpc:uhm_chain_play_active": { error: e, letter: "ب", round_id: 3 } },
    })
  ),
  S("legacy: done publishes", T(groupMsg("بات سیب")), {
    db: {
      "rpc:uhm_chain_play_active": { state: "done", result: legacyResult },
      "rpc:uhm_chain_result_claim": { ...legacyResult, scores: [{ user_id: 1, name: "A", turns: 1, points: 1 }] },
      "rpc:uhm_chain_result_complete": true,
    },
  }),
  S("legacy: done publish fails", T(groupMsg("بات سیب")), {
    db: {
      "rpc:uhm_chain_play_active": { state: "done", result: legacyResult },
      "rpc:uhm_chain_result_claim": legacyResult,
    },
    tg: { sendMessage: { __status: 500, __body: { ok: false } } },
  }),
  S("legacy: done but no claim", T(groupMsg("بات سیب")), {
    db: { "rpc:uhm_chain_play_active": { state: "done", result: { id: 1 } } },
  }),
  S("db failure", T(groupMsg("بات سیب")), {
    changes: "admin alert on failure",
    db: { "rpc:uhm_race_active": { __status: 500, __text: "x" } },
  }),
];
