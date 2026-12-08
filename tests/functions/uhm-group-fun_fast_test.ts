// Fast path for numbers typed in a group (uhm-group-fun): one uhm_fun_number_input call instead of six,
// the reaction before the card update, the dashboard record off the critical path, and the old
// step-by-step calls when the fast call is unavailable.
// New behaviour: the live copy is not the reference here (see tests/parity-pending.json).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, forwards, runFunction, telegramCalls } from "../support/harness.ts";
import { GROUP, groupMsg, hook, replyTo, user } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-group-fun", { name: "fast", request: { headers: hook, body }, ...extra });
}
const paths = (t: any[]) => dbCalls(t).map((c) => c.path.split("?")[0]);
const methods = (t: any[]) => telegramCalls(t).map((c) => c.method);
const OPEN = { id: 88, kind: "number", state: "open", answer: null, winner_name: null, guesses: [] };
const fast = (out: any) => ({ "rpc:uhm_fun_number_input": out });

Deno.test("number guess: one database call, then the reaction, then the old guesses and the card", async () => {
  const t = await run(groupMsg("۴۳۲۱"), {
    db: fast({
      kind: "round",
      id: 88,
      message_id: 4242,
      r: { round: OPEN, reaction: "🔥", delete: [690], card: 4242, relocate: false },
    }),
  });
  assertEquals(paths(t), ["rpc/uhm_fun_number_input"], "no sync / enqueue / round lookup / gate calls");
  const [call] = dbCalls(t);
  assertEquals(call.body.p_chat, GROUP);
  assertEquals(call.body.p_user, 501);
  assertEquals(call.body.p_guess, "4321", "Persian digits are converted");
  assertEquals(typeof call.body.p_sent_at, "string");
  assert(Number.isSafeInteger(call.body.p_msg));
  assertEquals(methods(t), ["setMessageReaction", "deleteMessages", "editMessageText"]);
  assertEquals(telegramCalls(t)[0].body.reaction, [{ type: "emoji", emoji: "🔥" }]);
  assertEquals(forwards(t).map((f) => f.slug), ["uhm-admin-dashboard"], "recorded, not forwarded further");
});

Deno.test("number guess: duplicate code → 👀 only", async () => {
  const t = await run(groupMsg("4323"), {
    db: fast({ kind: "round", id: 88, message_id: 4242, r: { error: "dup", reaction: "👀" } }),
  });
  assertEquals(methods(t), ["setMessageReaction"]);
  assertEquals(telegramCalls(t)[0].body.reaction[0].emoji, "👀");
});

Deno.test("number guess: a ban is told privately, the guess is ignored", async () => {
  const t = await run(groupMsg("4327"), {
    db: {
      ...fast({ kind: "banned", gate: { game: "number", banned: true, ban_game: "number", ban_until: null } }),
      "rpc:uhm_panel_notice_once": true,
    },
  });
  assertEquals(paths(t), ["rpc/uhm_fun_number_input", "rpc/uhm_panel_notice_once"]);
  const [pm] = telegramCalls(t);
  assertEquals(pm.method, "sendMessage");
  assertEquals(pm.body.chat_id, 501);
});

Deno.test("typed number that is not a guess: the member is not synced twice and the update moves on", async () => {
  const t = await run(groupMsg("5555"), { db: fast({ kind: "none" }) });
  assertEquals(paths(t), ["rpc/uhm_fun_number_input"]);
  assertEquals(forwards(t).map((f) => f.slug), ["uhm-admin-dashboard", "uhm-dooz-gateway"]);
});

Deno.test("reply with a number: the replied-to member is still synced", async () => {
  const t = await run(groupMsg("4321", replyTo(user(777))), {
    db: fast({ kind: "round", id: 88, message_id: 4242, r: { round: OPEN, reaction: "⚡", delete: [], card: 4242 } }),
  });
  const sync = dbCalls(t).filter((c) => c.path === "rpc/uhm_sync_member");
  assertEquals(sync.map((c) => c.body.p_user), [777]);
});

Deno.test("fast call fails → the step-by-step calls (sync, stake, duel, round, enqueue, gate, guess)", async () => {
  const t = await run(groupMsg("4328"), {
    db: {
      ...fast({ __status: 500, __body: { message: "boom" } }),
      "GET uhm_fun_rounds": [{ id: 88, message_id: 4242 }],
      "rpc:uhm_clean_number_guess": { round: OPEN, reaction: "⚡", delete: [], card: 4242 },
    },
  });
  assertEquals(paths(t), [
    "rpc/uhm_fun_number_input",
    "rpc/uhm_sync_member",
    "rpc/uhm_duel_set_custom_stake",
    "rpc/uhm_duel_number_guess",
    "uhm_fun_rounds",
    "rpc/uhm_cleanup_enqueue",
    "rpc/uhm_panel_gate",
    "rpc/uhm_clean_number_guess",
  ]);
  assertEquals(methods(t), ["setMessageReaction", "editMessageText"]);
});

Deno.test("production: card work and plain-message records run after the response (EdgeRuntime.waitUntil)", async () => {
  const held: Promise<unknown>[] = [];
  const g = globalThis as any;
  const realError = console.error;
  /** Runs one update with EdgeRuntime present; returns how many tasks were handed to waitUntil. */
  const deferred = async (body: any, extra: Partial<Scenario> = {}) => {
    held.length = 0;
    g.EdgeRuntime = { waitUntil: (p: Promise<unknown>) => held.push(p) };
    try {
      await run(body, extra);
    } finally {
      delete g.EdgeRuntime;
      console.error = () => {};
      await Promise.allSettled(held); // late fetches outside the scenario just fail quietly
      console.error = realError;
    }
    return held.length;
  };
  const guess = fast({
    kind: "round",
    id: 88,
    message_id: 4242,
    r: { round: OPEN, reaction: "⚡", delete: [], card: 4242 },
  });
  assertEquals(await deferred(groupMsg("4321"), { db: guess }), 2, "the dashboard record + the card update");
  assertEquals(
    await deferred(groupMsg("4321", replyTo(user(777))), { db: guess }),
    1,
    "a reply may be word-chain traffic: the dashboard is awaited",
  );
  assertEquals(await deferred(groupMsg("/chain")), 0, "commands wait for the dashboard");
});
