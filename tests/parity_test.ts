// Parity check: the code in supabase/functions/ must behave exactly like the code that
// is currently deployed (supabase/live/functions/, pulled by the sync workflow).
//
// Every scenario sends the same Telegram update / cron call to both versions with the
// same fake Telegram + database, and compares every outgoing HTTP request, every log
// line and the final response.
//
//   deno task parity                     # all functions
//   PARITY_ONLY=uhm-wordle deno task parity
//
// A difference here means "this behaves differently from what is live".
// Intentional changes: add the slug to tests/parity-pending.json (its parity test is
// then reported as "ignored"), deploy, run the sync workflow, remove the slug again.
import { assertEquals } from "./support/assert.ts";
import { liveEntry, sourceEntry, SUITES } from "./support/suites.ts";
import { loadHandler, runScenario } from "./support/world.ts";

const only = Deno.env.get("PARITY_ONLY")?.split(",").filter(Boolean);
/** Slugs with intentional, not yet deployed behaviour changes. */
const pending: string[] = JSON.parse(await Deno.readTextFile(new URL("./parity-pending.json", import.meta.url)));

for (const [slug, scenarios] of Object.entries(SUITES)) {
  if (only && !only.includes(slug)) continue;
  Deno.test({
    name: `parity: ${slug} (${scenarios.length} scenarios)${pending.includes(slug) ? " — pending deploy" : ""}`,
    ignore: pending.includes(slug),
    sanitizeOps: false,
    sanitizeResources: false,
    async fn(t) {
      const live = await loadHandler(liveEntry(slug));
      const source = await loadHandler(sourceEntry(slug));
      for (const s of scenarios) {
        await t.step(s.name, async () => {
          const expected = await runScenario(live, slug, s);
          const actual = await runScenario(source, slug, s);
          assertEquals(actual, expected, `${slug} / ${s.name}`);
        });
      }
    },
  });
}
