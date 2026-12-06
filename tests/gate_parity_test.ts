// The admin panel gate (supabase/functions/_shared/gate.ts) must be invisible while the panel
// has no rules: with the uhm_panel_gate lookups removed, every game service behaves exactly like
// the deployed code. Unlike parity_test.ts this keeps running while those slugs are pending.
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "./support/assert.ts";
import { liveEntry, sourceEntry, SUITES } from "./support/suites.ts";
import { loadHandler, runScenario } from "./support/world.ts";
/** Slugs with intentional, not yet deployed changes: their scenarios marked `changes` are skipped. */
const pending: string[] = JSON.parse(await Deno.readTextFile(new URL("./parity-pending.json", import.meta.url)));
const strip = (t: any[]) => t.filter((e) => !(e.kind === "fetch" && String(e.url).includes("/rpc/uhm_panel_gate")));
for (
  const slug of ["uhm-wordle", "uhm-group-fun", "uhm-dooz-gateway", "uhm-wordchain-service"]
) {
  Deno.test({
    name: `gate-parity ${slug}`,
    sanitizeOps: false,
    sanitizeResources: false,
    async fn(t) {
      const live = await loadHandler(liveEntry(slug));
      const source = await loadHandler(sourceEntry(slug));
      const { clearGateCache } = await import("../supabase/functions/_shared/gate.ts");
      for (const s of SUITES[slug]) {
        if (s.changes && pending.includes(slug)) continue;
        await t.step(s.name, async () => {
          clearGateCache();
          const expected = await runScenario(live, slug, s);
          const actual = await runScenario(source, slug, s);
          assertEquals(strip(actual), strip(expected), `${slug} / ${s.name}`);
        });
      }
    },
  });
}
