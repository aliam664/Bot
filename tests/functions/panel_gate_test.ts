// Admin panel rules inside the game services (supabase/functions/_shared/gate.ts):
// bans are told only to the player, quiet mode / switched-off games stop new rounds.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, response, runFunction, telegramCalls } from "../support/harness.ts";
import { callback, GROUP, groupMsg, hook, job } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

const banned = (game: string) => ({
  game,
  banned: true,
  ban_game: game,
  ban_until: "2026-12-05T11:00:00Z",
  disabled: false,
  off: [],
  quiet_until: null,
});
const quiet = { game: "all", banned: false, disabled: false, off: [], quiet_until: "2026-12-05T12:00:00Z" };

async function run(slug: string, body: unknown, extra: Partial<Scenario> = {}, headers: Record<string, string> = hook) {
  clearGateCache();
  return await runFunction(slug, { name: "gate", request: { headers, body }, ...extra });
}
const rpcs = (t: any[]) => dbCalls(t).map((c) => c.path.split("?")[0]);

Deno.test("wordle: a banned player's guess is ignored and only they get a private note", async () => {
  const t = await run("uhm-wordle", groupMsg("کتاب"), {
    db: {
      "rpc:uhm_panel_gate": banned("wordle"),
      "GET uhm_wd_rounds": [{ id: 3 }],
      "rpc:uhm_panel_notice_once": true,
    },
  });
  assert(!rpcs(t).includes("rpc/uhm_wd_ac_guess"), "guess not submitted");
  const sent = telegramCalls(t).filter((c) => c.method === "sendMessage");
  assertEquals(sent.map((c) => c.body.chat_id), [501]);
  assert(sent[0].body.text.includes("محرومی"), sent[0].body.text);

  // already told within 6h → nothing at all
  const again = await run("uhm-wordle", groupMsg("کتاب"), {
    db: {
      "rpc:uhm_panel_gate": banned("wordle"),
      "GET uhm_wd_rounds": [{ id: 3 }],
      "rpc:uhm_panel_notice_once": false,
    },
  });
  assertEquals(telegramCalls(again).filter((c) => c.method === "sendMessage").length, 0);
});

Deno.test("wordle: quiet mode stops a new round with a short group note", async () => {
  const t = await run("uhm-wordle", groupMsg("/wordle"), { db: { "rpc:uhm_panel_gate": quiet } });
  assert(!rpcs(t).includes("rpc/uhm_wd_start"), "no round started");
  const sent = telegramCalls(t).filter((c) => c.method === "sendMessage");
  assertEquals(sent.length, 1);
  assert(sent[0].body.text.includes("متوقف"), sent[0].body.text);
});

Deno.test("wordle button: a banned player gets a popup only they see", async () => {
  const t = await run("uhm-wordle", callback("wd:new"), { db: { "rpc:uhm_panel_gate": banned("wordle") } });
  const calls = telegramCalls(t);
  assertEquals(calls.map((c) => c.method), ["answerCallbackQuery"]);
  assertEquals(calls[0].body.show_alert, true);
});

Deno.test("fun: a banned player's answer button shows a popup and is not counted", async () => {
  const t = await run("uhm-group-fun", callback("fun:pick:12:1"), { db: { "rpc:uhm_panel_gate": banned("quiz") } });
  assert(!rpcs(t).includes("rpc/uhm_fun_action"), "vote not recorded");
  const pop = telegramCalls(t).find((c) => c.method === "answerCallbackQuery");
  assertEquals(pop?.body.show_alert, true);
  assert(String(pop?.body.text).includes("کوییز"), String(pop?.body.text));
});

Deno.test("fun: a banned player's /quiz is refused privately, the group sees nothing", async () => {
  const t = await run("uhm-group-fun", groupMsg("/quiz عمومی آسان"), {
    db: { "rpc:uhm_panel_gate": banned("quiz"), "rpc:uhm_panel_notice_once": true },
  });
  assert(!rpcs(t).includes("rpc/uhm_fun_start"), "no round");
  assertEquals(telegramCalls(t).filter((c) => c.method === "sendMessage").map((c) => c.body.chat_id), [501]);
});

Deno.test("fun: a random round skips the games switched off in the panel", async () => {
  const t = await run("uhm-group-fun", callback("fun:next:random"), {
    db: {
      "rpc:uhm_panel_gate": {
        game: "all",
        banned: false,
        disabled: false,
        off: ["quiz", "word", "number"],
        quiet_until: null,
      },
    },
  });
  const start = dbCalls(t).find((c) => c.path === "rpc/uhm_fun_start");
  assertEquals(start?.body.p_kind, "either");
});

Deno.test("dooz: joining while banned → popup, game untouched", async () => {
  const t = await run("uhm-dooz-gateway", callback("dz:join:5"), { db: { "rpc:uhm_panel_gate": banned("dooz") } });
  assert(!rpcs(t).includes("rpc/uhm_dooz_action"), "no join");
  const pop = telegramCalls(t).find((c) => c.method === "answerCallbackQuery");
  assertEquals(pop?.body.show_alert, true);
});

Deno.test("scheduler: no quiet-group spark during quiet mode (the claimed round is dropped)", async () => {
  const t = await run("uhm-wordchain-service", {}, {
    db: {
      "rpc:uhm_claim_quiet_group_spark": { id: 77, chat_id: GROUP, kind: "quiz", prompt: "?", options: ["a", "b"] },
      "rpc:uhm_panel_gate": quiet,
    },
  }, job);
  assert(rpcs(t).includes("rpc/uhm_fun_cancel_unattached"), "claimed spark cancelled");
  assertEquals(telegramCalls(t).filter((c) => c.method === "sendMessage").length, 0);
  assert(response(t).status === 200, "job ok");
});
