// /photos («🏆 برترین عکس‌ها») in uhm-group-fun: the photo-contest ranking lives in
// uhm-ai-assistant, so the command (no tag needed) is handed to it before the fun commands.
// New behaviour: the live copy is not the reference here (see tests/parity-pending.json).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { forwards, runFunction } from "../support/harness.ts";
import { groupMsg, hook } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-group-fun", { name: "photos", request: { headers: hook, body }, ...extra });
}
const toAssistant = (t: any[]) => forwards(t).filter((f) => f.slug === "uhm-ai-assistant");
const toNext = (t: any[]) => forwards(t).filter((f) => f.slug === "uhm-dooz-gateway");

for (const text of ["/photos", "/photos@UHM009_BOT", "🏆 برترین عکس‌ها", "برترین عکس های گروه"]) {
  Deno.test(`«${text}» goes to the assistant (and stops there when it took it)`, async () => {
    const t = await run(groupMsg(text), { fn: { "uhm-ai-assistant": { handled: true } } });
    assertEquals(toAssistant(t).length, 1);
    assertEquals(toNext(t).length, 0);
  });
}

Deno.test("the assistant does not take it → the update goes on as before", async () => {
  const t = await run(groupMsg("/photos"), { fn: { "uhm-ai-assistant": { handled: false } } });
  assertEquals(toAssistant(t).length, 1);
  assertEquals(toNext(t).length, 1);
});

Deno.test("other text is not handed to the assistant", async () => {
  for (const text of ["برترین عکس رو کی گرفته؟", "/photosx", "/score"]) {
    const t = await run(groupMsg(text), { fn: { "uhm-ai-assistant": { handled: true } } });
    assertEquals(toAssistant(t).length, 0, text);
  }
});

Deno.test("the /photos command message is tidied away like the other commands", async () => {
  const { CMD_CLEANUP } = await import("../../supabase/functions/uhm-group-fun/config.ts");
  assert(CMD_CLEANUP.test("/photos"));
  assert(CMD_CLEANUP.test("/photos@UHM009_BOT"));
});
