// Runs the «more providers + photo questions» migration on top of the assistant migration on a
// real PostgreSQL (PGlite): the new provider names are accepted, candidates can be limited to
// vision-capable models with the regex from providers.ts, and only service_role may call it.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";
import { VISION_MODELS } from "../../supabase/functions/uhm-ai-assistant/providers.ts";

const root = new URL("../../", import.meta.url);
const read = (suffix: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) =>
    suffix.test(n)
  )!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const MIGRATIONS = [/_uhm_ai_assistant\.sql$/, /_uhm_ai_providers\.sql$/].map(read);

const SETUP = `
${
  ["anon", "authenticated", "service_role"].map((r) =>
    `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).join("\n")
}
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text,
  description text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '')
  RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO vault.secrets (name, secret, description) VALUES (new_name, new_secret, new_description) RETURNING id $$;
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const hash = (n: number) => n.toString(16).repeat(64).slice(0, 64);
const models = (...m: [string, number][]) => JSON.stringify(m.map(([model, rank]) => ({ model, rank })));
const addKey = (db: PGlite, n: number, provider: string, m: string) =>
  one(db, `select public.uhm_ai_key_add($1, $2, $3, $4, $5::jsonb, 111, null, null)`, [
    provider,
    `secret-${n}`,
    hash(n),
    `h${n}`,
    m,
  ]);

Deno.test({
  name: "ai providers migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite();
    await db.exec(SETUP);
    for (const sql of MIGRATIONS) await db.exec(sql);

    await t.step("xKiro, OrcaRouter and LLM7 keys and sessions are accepted", async () => {
      for (const [n, p] of [[1, "xkiro"], [2, "orcarouter"], [3, "llm7"]] as const) {
        assertEquals(typeof (await addKey(db, n, p, models(["m" + n, 40 + n]))).id, "number", p);
      }
      await one(db, "select public.uhm_ai_session_set(7, 'await_key', 'llm7')");
      assertEquals((await one(db, "select public.uhm_ai_session_get(7)")).provider, "llm7");
      let refused = false;
      try {
        await addKey(db, 4, "openai", models(["gpt", 1]));
      } catch (_) {
        refused = true;
      }
      assert(refused, "unknown providers are still refused");
    });

    await t.step("candidates: optional model regex (photos → vision models only)", async () => {
      await addKey(db, 5, "gemini", models(["gemini-3.5-flash-lite", 10], ["gemma-4-31b-it", 20]));
      await addKey(db, 6, "groq", models(["openai/gpt-oss-120b", 12]));
      await addKey(db, 7, "openrouter", models(["nvidia/nemotron-3.5-super-vl:free", 33]));
      const all = await one(db, "select public.uhm_ai_candidates(12)");
      assertEquals(all.length, 7);
      const seen = await one(db, "select public.uhm_ai_candidates(12, $1)", [VISION_MODELS]);
      assertEquals(seen.map((x: any) => x.model), [
        "gemini-3.5-flash-lite",
        "gemma-4-31b-it",
        "nvidia/nemotron-3.5-super-vl:free",
      ]);
      assertEquals((await one(db, "select public.uhm_ai_candidates(1)")).length, 1);
    });

    await t.step("only service_role may run the new function", async () => {
      const sig = "public.uhm_ai_candidates(integer,text)";
      assertEquals(await one(db, `select has_function_privilege('anon', $1, 'execute')`, [sig]), false);
      assertEquals(await one(db, `select has_function_privilege('authenticated', $1, 'execute')`, [sig]), false);
      assertEquals(await one(db, `select has_function_privilege('service_role', $1, 'execute')`, [sig]), true);
      assertEquals(await one(db, "select count(*)::int from pg_proc where proname = 'uhm_ai_candidates'"), 1);
    });
  },
});
