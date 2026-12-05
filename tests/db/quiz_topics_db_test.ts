// Runs the quiz-topic migrations against a real PostgreSQL (PGlite, in-process WASM).
// The minimal schema (uhm_fun_* tables + the current uhm_fun_start / uhm_fun_view)
// is taken verbatim from supabase/snapshots/schema.sql, so the test exercises the
// exact functions the migration replaces.
//
//   deno task test-db
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => Deno.readTextFileSync(new URL(p, root));
const schema = read("supabase/snapshots/schema.sql");
const migrations = [...Deno.readDirSync(new URL("supabase/migrations/", root))]
  .map((e) => e.name)
  .filter((n) => /_uhm_quiz_topics_(functions|data|grants)\.sql$/.test(n))
  .sort();

const TABLES = [
  "uhm_fun_bank",
  "uhm_fun_rounds",
  "uhm_fun_seen",
  "uhm_fun_votes",
  "uhm_fun_guesses",
  "uhm_score_config",
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function pick(re: RegExp, required = true): string[] {
  const found = schema.match(re) || [];
  if (required && !found.length) throw Error(`snapshot: nothing matches ${re}`);
  return found;
}

function minimalSchema(): string {
  const out: string[] = [
    ...["anon", "authenticated", "service_role"].map((r) =>
      `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
    ),
    // Supabase's default privileges: every new function in public is executable by
    // anon/authenticated unless a migration revokes it (verbatim from the snapshot).
    ...pick(/ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "[a-z_]+";/g),
    // Name decoration (badges etc.) is irrelevant here.
    `CREATE FUNCTION public.uhm_decorated_name(p_chat bigint, p_user bigint, p_name text) RETURNS text
       LANGUAGE sql AS $$ SELECT p_name $$;`,
  ];
  for (const t of TABLES) {
    const T = esc(t);
    out.push(...pick(new RegExp(`CREATE TABLE IF NOT EXISTS "public"\\."${T}" \\([\\s\\S]*?\\n\\);`, "g")));
    out.push(...pick(new RegExp(`CREATE SEQUENCE IF NOT EXISTS "public"\\."${T}_id_seq"[\\s\\S]*?;`, "g"), false));
    out.push(
      ...pick(
        new RegExp(
          `ALTER TABLE "public"\\."${T}" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY \\([\\s\\S]*?\\n\\);`,
          "g",
        ),
        false,
      ),
    );
    out.push(
      ...pick(new RegExp(`ALTER TABLE ONLY "public"\\."${T}" ALTER COLUMN "id" SET DEFAULT [^;]*;`, "g"), false),
    );
    for (const c of pick(new RegExp(`ALTER TABLE ONLY "public"\\."${T}"\\n\\s+ADD CONSTRAINT [^;]*;`, "g"), false)) {
      const ref = /REFERENCES "public"\."([a-z_]+)"/.exec(c)?.[1];
      if (!ref || TABLES.includes(ref)) out.push(c);
    }
    out.push(...pick(new RegExp(`CREATE UNIQUE INDEX "[^"]+" ON "public"\\."${T}" [^;]*;`, "g"), false));
  }
  for (const fn of ["uhm_fun_start", "uhm_fun_view"]) {
    out.push(...pick(new RegExp(`CREATE OR REPLACE FUNCTION "public"\\."${fn}"\\([\\s\\S]*?\\n\\$\\$;`, "g")));
  }
  // Live permissions of the two functions before the migration: owner + service_role only.
  for (const sig of ["uhm_fun_start(bigint,bigint,text,boolean)", "uhm_fun_view(bigint)"]) {
    out.push(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`);
    out.push(`GRANT ALL ON FUNCTION public.${sig} TO service_role;`);
  }
  out.push(`INSERT INTO public.uhm_score_config (id, v2_since) VALUES (true, now() - interval '1 day');`);
  return out.join("\n\n");
}

const CHAT = -1001;
type Bank = Map<number, { question: string; options: string[]; category?: string; level?: string }>;

async function setup(withMigration: boolean) {
  const db = new PGlite();
  await db.exec(minimalSchema());
  await db.exec(read("supabase/seed/uhm_fun_bank.sql"));
  if (withMigration) { for (const m of migrations) await db.exec(read(`supabase/migrations/${m}`)); }
  const bank: Bank = new Map();
  for (const r of (await db.query<any>(`SELECT item_id, payload FROM public.uhm_fun_bank WHERE kind = 'quiz'`)).rows) {
    bank.set(r.item_id, r.payload);
  }
  return { db, bank };
}

/** One /quiz round, closed straight away so the next start is allowed. */
async function start(db: PGlite, sql: string): Promise<any> {
  const res = (await db.query<any>(`SELECT ${sql} AS r`)).rows[0].r;
  if (res?.round?.id) await db.query(`UPDATE public.uhm_fun_rounds SET state = 'done' WHERE id = $1`, [res.round.id]);
  return res;
}

async function itemOf(db: PGlite, roundId: number): Promise<number> {
  return (await db.query<any>(`SELECT item_id FROM public.uhm_fun_rounds WHERE id = $1`, [roundId])).rows[0].item_id;
}

Deno.test("quiz topics db: all three migrations are present", () => {
  assertEquals(migrations.length, 3, `found ${migrations.join(", ")}`);
});

Deno.test("quiz topics db: only service_role may call the functions (same as before)", async () => {
  const { db } = await setup(true);
  for (const fn of ["public.uhm_fun_start(bigint,bigint,text,boolean,text,text)", "public.uhm_fun_view(bigint)"]) {
    for (const [role, allowed] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
      const r = (await db.query<any>(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn])).rows[0];
      assertEquals(r.ok, allowed, `${role} on ${fn}`);
    }
  }
  await db.close();
});

Deno.test("quiz topics db: data migration loads 736 categorized questions next to the old 220", async () => {
  const { db, bank } = await setup(true);
  const counts = (await db.query<any>(
    `SELECT payload->>'category' AS c, payload->>'level' AS l, count(*)::int AS n
       FROM public.uhm_fun_bank WHERE kind = 'quiz' GROUP BY 1, 2`,
  )).rows;
  const old = counts.find((r) => r.c === null)?.n;
  assertEquals(old, 220, "the original rows are untouched");
  assertEquals(counts.filter((r) => r.c !== null).reduce((a, r) => a + r.n, 0), 736);
  assertEquals(counts.filter((r) => r.c !== null).length, 24, "8 topics × 3 levels");
  for (const [id, p] of bank) {
    if (id > 220) assert(id >= 10001 && id <= 17900 && p.category && p.level, `bad row ${id}`);
  }
  // Re-running the data migration is a no-op (idempotent upsert).
  await db.exec(read(`supabase/migrations/${migrations.find((m) => m.endsWith("_data.sql"))}`));
  assertEquals((await db.query<any>(`SELECT count(*)::int AS n FROM public.uhm_fun_bank`)).rows[0].n, 698 + 736);
  await db.close();
});

Deno.test("quiz topics db: old 4-argument calls keep working (edge function + cron)", async () => {
  const { db } = await setup(true);
  const named = await start(
    db,
    `public.uhm_fun_start(p_chat => ${CHAT}, p_user => 0, p_kind => 'quiz', p_force_golden => false)`,
  );
  assertEquals(named.round.kind, "quiz");
  const positional = await start(db, `public.uhm_fun_start(${CHAT}, 0, 'either', true)`);
  assertEquals(positional.round.kind, "either");
  assertEquals(positional.round.is_golden, true);
  const fns = (await db.query<any>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'uhm_fun_start'`)).rows[0];
  assertEquals(fns.n, 1, "the old signature was dropped, so calls are never ambiguous");
  await db.close();
});

Deno.test("quiz topics db: topic + level filter, no repeats until the level is used up", async () => {
  const { db, bank } = await setup(true);
  const seen: number[] = [];
  for (let i = 0; i < 40; i++) {
    const r = await start(
      db,
      `public.uhm_fun_start(p_chat => ${CHAT}, p_user => 0, p_kind => 'quiz', p_force_golden => false,
                            p_category => 'history', p_level => 'hard')`,
    );
    assert(r.round, `round ${i}: ${JSON.stringify(r)}`);
    const id = await itemOf(db, r.round.id);
    assert(id >= 13601 && id <= 13630, `round ${i}: item ${id} is not history/hard`);
    assertEquals(r.round.category, "history");
    assertEquals(r.round.level, "hard");
    const q = bank.get(id)!;
    assertEquals(r.round.prompt, q.question);
    assertEquals([...r.round.options].sort(), [...q.options].sort(), "same options, shuffled");
    const secret = (await db.query<any>(`SELECT secret_answer FROM public.uhm_fun_rounds WHERE id = $1`, [r.round.id]))
      .rows[0].secret_answer;
    assertEquals(secret, q.options[0], "first option is the answer");
    seen.push(id);
  }
  assertEquals(new Set(seen.slice(0, 30)).size, 30, "all 30 hard history questions before any repeat");
  await db.close();
});

Deno.test("quiz topics db: topic only / level only", async () => {
  const { db, bank } = await setup(true);
  const levels = new Set<string>();
  for (let i = 0; i < 25; i++) {
    const r = await start(
      db,
      `public.uhm_fun_start(${CHAT}, 0, 'quiz', false, 'iran_culture', NULL)`,
    );
    const p = bank.get(await itemOf(db, r.round.id))!;
    assertEquals(p.category, "iran_culture");
    levels.add(p.level!);
  }
  assert(levels.size >= 2, "any level is allowed");
  for (let i = 0; i < 15; i++) {
    const r = await start(db, `public.uhm_fun_start(${CHAT}, 0, 'quiz', false, NULL, 'easy')`);
    assertEquals(bank.get(await itemOf(db, r.round.id))!.level, "easy");
  }
  await db.close();
});

Deno.test("quiz topics db: no filter still mixes old and new questions", async () => {
  const { db } = await setup(true);
  const ids: number[] = [];
  for (let i = 0; i < 80; i++) {
    const r = await start(db, `public.uhm_fun_start(${CHAT}, 0, 'quiz', false)`);
    ids.push(await itemOf(db, r.round.id));
    if (r.round.category === undefined) throw Error("view must always return the category key");
  }
  assert(ids.some((id) => id <= 220) && ids.some((id) => id > 10000), "both pools are used");
  await db.close();
});

Deno.test("quiz topics db: bad input is rejected", async () => {
  const { db } = await setup(true);
  const call = (args: string) => start(db, `public.uhm_fun_start(${CHAT}, 0, ${args})`);
  assertEquals((await call(`'quiz', false, 'x; drop table', NULL`)).error, "invalid");
  assertEquals((await call(`'quiz', false, NULL, 'expert'`)).error, "invalid");
  assertEquals((await call(`'word', false, 'history', NULL`)).error, "invalid");
  assertEquals((await call(`'quiz', false, 'nope', NULL`)).error, "exhausted", "unknown topic has no questions");
  assertEquals((await call(`'quiz', false, '  HISTORY ', ' Hard'`)).round.category, "history", "normalised");
  await db.close();
});

Deno.test("quiz topics db: snapshot functions still work before the migration (baseline)", async () => {
  const { db } = await setup(false);
  const r = await start(db, `public.uhm_fun_start(${CHAT}, 0, 'quiz', false)`);
  assertEquals(r.round.kind, "quiz");
  assertEquals(r.round.category, undefined);
  await db.close();
});
