// Stickers in uhm-group-fun: group stickers are handed to uhm-ai-assistant (it learns them; a
// sticker replying to the assistant is a chat turn) and travel on when it does not claim them;
// an admin's sticker in private reaches the assistant's sticker teaching.
// New behaviour: the live copy is not the reference here (see tests/parity-pending.json).
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "../support/assert.ts";
import { forwards, runFunction } from "../support/harness.ts";
import { ADMIN, groupMsg, hook, privateMsg } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-group-fun", { name: "stickers", request: { headers: hook, body }, ...extra });
}
const toAssistant = (t: any[]) => forwards(t).filter((f) => f.slug === "uhm-ai-assistant");
const toNext = (t: any[]) => forwards(t).filter((f) => f.slug === "uhm-dooz-gateway");
const STICKER = { file_id: "F", file_unique_id: "U", emoji: "😂", type: "regular" };

Deno.test("group fun: a group sticker goes to the assistant, then on when not claimed", async () => {
  const t = await run(groupMsg(undefined, { sticker: STICKER }), { fn: { "uhm-ai-assistant": { handled: false } } });
  assertEquals(toAssistant(t).length, 1);
  assertEquals(toNext(t).length, 1);
});

Deno.test("group fun: a sticker the assistant claims (a chat turn) stops there", async () => {
  const t = await run(groupMsg(undefined, { sticker: STICKER }), { fn: { "uhm-ai-assistant": { handled: true } } });
  assertEquals(toAssistant(t).length, 1);
  assertEquals(toNext(t).length, 0);
});

Deno.test("group fun: an admin's sticker in private reaches the assistant", async () => {
  const t = await run(privateMsg(ADMIN, "", { text: undefined, sticker: STICKER }), {
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  assertEquals(toAssistant(t).length, 1);
});
