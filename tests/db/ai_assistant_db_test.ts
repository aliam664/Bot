// Runs the uhm-ai-assistant migration against a real PostgreSQL (PGlite, in-process WASM)
// with a minimal stand-in for Supabase Vault, and checks the key pool, limits, wait list
// and grants.
//
//   deno task test-db
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const migration = [...Deno.readDirSync(new URL("supabase/migrations/", root))]
  .map((e) => e.name)
  .find((n) => /_uhm_ai_assistant\.sql$/.test(n))!;
const SQL = Deno.readTextFileSync(new URL(`supabase/migrations/${migration}`, root));

const SETUP = `
${
  ["anon", "authenticated", "service_role"].map((r) =>
    `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).join("\n")
}
-- Supabase's default privileges (the migration must revoke them).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
-- Vault stand-in (same names as supabase_vault; no encryption here).
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text,
  description text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '')
  RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO vault.secrets (name, secret, description) VALUES (new_name, new_secret, new_description) RETURNING id $$;
`;

async function fresh() {
  const db = new PGlite();
  await db.exec(SETUP);
  await db.exec(SQL);
  return db;
}

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const hash = (n: number) => n.toString(16).repeat(64).slice(0, 64);
const models = (...m: [string, number][]) => JSON.stringify(m.map(([model, rank]) => ({ model, rank })));
async function addKey(db: PGlite, n: number, provider: string, m: string, extra = "null, null") {
  return await one(
    db,
    `select public.uhm_ai_key_add($1, $2, $3, $4, $5::jsonb, 111, ${extra})`,
    [provider, `secret-${n}`, hash(n), `h${n}`, m],
  );
}

Deno.test({
  name: "ai assistant migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = await fresh();

    await t.step("defaults: on, 5 per user, 40 per group, 20 s gap", async () => {
      const s = await one(db, "select to_jsonb(s) from public.uhm_ai_settings s");
      assertEquals([s.enabled, s.user_daily, s.group_daily, s.min_gap_seconds], [true, 5, 40, 20]);
    });

    await t.step("only service_role may run the functions; tables are closed", async () => {
      const fns = await db.query<{ sig: string }>(
        `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_%'`,
      );
      assert(fns.rows.length >= 20, `functions: ${fns.rows.length}`);
      for (const { sig } of fns.rows) {
        for (const role of ["anon", "authenticated"]) {
          assertEquals(
            await one(db, `select has_function_privilege($1, $2, 'execute')`, [role, sig]),
            false,
            `${role} ${sig}`,
          );
        }
        assertEquals(await one(db, `select has_function_privilege('service_role', $1, 'execute')`, [sig]), true, sig);
      }
      for (const table of ["uhm_ai_keys", "uhm_ai_models", "uhm_ai_cache", "uhm_ai_waitlist"]) {
        assertEquals(await one(db, `select has_table_privilege('anon', $1, 'select')`, [`public.${table}`]), false);
        assertEquals(
          await one(db, `select relrowsecurity from pg_class where oid = $1::regclass`, [`public.${table}`]),
          true,
        );
      }
    });

    await t.step("keys go to the vault; duplicates are refused", async () => {
      const r = await addKey(db, 1, "gemini", models(["gemini-flash-lite", 10], ["gemma", 20]));
      assertEquals(typeof r.id, "number");
      assertEquals(await one(db, "select count(*)::int from vault.secrets where secret = 'secret-1'"), 1);
      const row = await one(db, "select to_jsonb(k) from public.uhm_ai_keys k where id = $1", [r.id]);
      assert(!JSON.stringify(row).includes("secret-1"), "key row must not hold the key");
      assertEquals(row.hint, "h1");
      assertEquals(await addKey(db, 1, "gemini", models(["x", 1])), { error: "duplicate" });
      assertEquals(await addKey(db, 9, "gemini", "[]"), { error: "no_models" });
      const view = JSON.stringify(await one(db, "select public.uhm_ai_admin_view()"));
      assert(!view.includes("secret-1"), "admin view must not hold keys");
    });

    await t.step("candidates: best rank first, secrets included, max 2 keys per model", async () => {
      await addKey(db, 2, "groq", models(["gpt-oss-120b", 12]));
      await addKey(db, 3, "gemini", models(["gemini-flash-lite", 10]));
      await addKey(db, 4, "gemini", models(["gemini-flash-lite", 10]));
      const c = await one(db, "select public.uhm_ai_candidates(10)");
      assertEquals(c.map((x: any) => `${x.provider}/${x.model}`), [
        "gemini/gemini-flash-lite",
        "gemini/gemini-flash-lite",
        "groq/gpt-oss-120b",
        "gemini/gemma",
      ]);
      assert(c.every((x: any) => /^secret-\d$/.test(x.secret)));
      assertEquals((await one(db, "select public.uhm_ai_capacity()")).available, 5);
    });

    await t.step("a resting slot is skipped until its cooldown ends", async () => {
      const k1 = await one(db, "select id from public.uhm_ai_keys where key_hash = $1", [hash(1)]);
      await one(
        db,
        `select public.uhm_ai_slot_result($1, 'gemini-flash-lite', 'model_cooldown',
        now() + interval '1 hour', 'daily · 429')`,
        [k1],
      );
      const k2 = await one(db, "select id from public.uhm_ai_keys where key_hash = $1", [hash(2)]);
      await one(
        db,
        `select public.uhm_ai_slot_result($1, 'gpt-oss-120b', 'key_cooldown', now() + interval '1 hour', 'x')`,
        [k2],
      );
      const c = await one(db, "select public.uhm_ai_candidates(10)");
      assertEquals(
        c.map((x: any) => `${x.key_id}/${x.model}`).sort(),
        [
          `${k1}/gemma`,
          ...(await db.query<{ k: string }>(
            `select id || '/gemini-flash-lite' as k from public.uhm_ai_keys where key_hash in ($1, $2) order by id`,
            [hash(3), hash(4)],
          )).rows.map((r) => r.k),
        ].sort(),
      );
      // an expired cooldown counts as free again
      await db.query(`update public.uhm_ai_models set cooldown_until = now() - interval '1 second' where key_id = $1`, [
        k1,
      ]);
      assertEquals((await one(db, "select public.uhm_ai_capacity()")).available, 4);
      // success: least recently used rotates to the other key of the same model
      const before = (await one(db, "select public.uhm_ai_candidates(1)"))[0];
      await one(db, `select public.uhm_ai_slot_result($1, $2, 'ok')`, [before.key_id, before.model]);
      const after = (await one(db, "select public.uhm_ai_candidates(1)"))[0];
      assert(after.key_id !== before.key_id, "rotation");
    });

    await t.step("an invalid key notifies once and leaves the pool", async () => {
      const k3 = await one(db, "select id from public.uhm_ai_keys where key_hash = $1", [hash(3)]);
      assertEquals(
        await one(db, `select public.uhm_ai_slot_result($1, 'gemini-flash-lite', 'invalid', null, 'auth · 401')`, [k3]),
        {
          notify: true,
        },
      );
      assertEquals(
        await one(db, `select public.uhm_ai_slot_result($1, 'gemini-flash-lite', 'invalid', null, 'auth · 401')`, [k3]),
        {
          notify: false,
        },
      );
      const c = await one(db, "select public.uhm_ai_candidates(10)");
      assert(!c.some((x: any) => x.key_id === k3));
      assertEquals(await one(db, "select public.uhm_ai_key_set_status($1, 'active')", [k3]), false); // test first
      assertEquals(
        await one(db, "select public.uhm_ai_key_refresh($1, $2::jsonb)", [k3, models(["new-model", 11])]),
        true,
      );
      assertEquals(await one(db, "select status from public.uhm_ai_keys where id = $1", [k3]), "active");
      assertEquals(
        await one(db, "select string_agg(model, ',') from public.uhm_ai_models where key_id = $1", [k3]),
        "new-model",
      );
    });

    await t.step("pause / delete (vault secret removed too)", async () => {
      const k4 = await one(db, "select id from public.uhm_ai_keys where key_hash = $1", [hash(4)]);
      assertEquals(await one(db, "select public.uhm_ai_key_set_status($1, 'paused')", [k4]), true);
      assert(!(await one(db, "select public.uhm_ai_candidates(10)")).some((x: any) => x.key_id === k4));
      assertEquals(await one(db, "select public.uhm_ai_key_secret($1)->>'secret'", [k4]), "secret-4");
      assertEquals(await one(db, "select public.uhm_ai_key_delete($1)", [k4]), true);
      assertEquals(await one(db, "select count(*)::int from vault.secrets where secret = 'secret-4'"), 0);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_models where key_id = $1", [k4]), 0);
      assertEquals(await one(db, "select public.uhm_ai_key_delete($1)", [k4]), false);
    });

    await t.step("limits: gap, per user, per group, refund, admins unlimited", async () => {
      const take = (chat: number, user: number, admin = false) =>
        one(db, "select public.uhm_ai_quota_take($1, $2, $3)", [chat, user, admin]);
      const r1 = await take(-1, 10);
      assertEquals([r1.ok, r1.used, r1.limit], [true, 1, 5]);
      const gap = await take(-1, 10);
      assertEquals([gap.ok, gap.reason], [false, "gap"]);
      assert(gap.wait >= 1 && gap.wait <= 20, `wait ${gap.wait}`);

      await one(db, "select public.uhm_ai_settings_update(p_min_gap => 0, p_group_daily => 7)");
      for (let i = 2; i <= 5; i++) assertEquals((await take(-1, 10)).used, i);
      assertEquals(await take(-1, 10), { ok: false, reason: "user_daily", limit: 5 });
      await one(db, "select public.uhm_ai_quota_refund(-1, 10)");
      assertEquals((await take(-1, 10)).used, 5);

      assertEquals((await take(-1, 11)).ok, true); // 6 in the group
      assertEquals((await take(-1, 12)).ok, true); // 7
      assertEquals(await take(-1, 13), { ok: false, reason: "group_daily", limit: 7 });
      assertEquals((await take(-2, 13)).ok, true); // other group
      assertEquals((await take(-1, 111, true)).ok, true); // admin

      await one(db, "select public.uhm_ai_settings_update(p_enabled => false)");
      assertEquals(await take(-2, 14), { ok: false, reason: "disabled" });
      await one(db, "select public.uhm_ai_settings_update(p_enabled => true, p_user_daily => 500, p_min_gap => -3)");
      const s = await one(db, "select to_jsonb(s) from public.uhm_ai_settings s");
      assertEquals([s.user_daily, s.min_gap_seconds], [100, 0]); // clamped
    });

    await t.step("cache by question hash", async () => {
      assertEquals(await one(db, "select public.uhm_ai_cache_get($1)", [hash(77)]), null);
      await one(db, "select public.uhm_ai_cache_put($1, 'جواب')", [hash(77)]);
      assertEquals(await one(db, "select public.uhm_ai_cache_get($1)", [hash(77)]), "جواب");
      assertEquals(await one(db, "select hits from public.uhm_ai_cache where qhash = $1", [hash(77)]), 1);
    });

    await t.step("wait list: kept while everything rests, handed out when a slot is free", async () => {
      await db.query("update public.uhm_ai_models set cooldown_until = now() + interval '2 hours'");
      assertEquals((await one(db, "select public.uhm_ai_capacity()")).available, 0);
      assertEquals(await one(db, "select public.uhm_ai_mark_exhausted()"), true);
      assertEquals(await one(db, "select public.uhm_ai_mark_exhausted()"), false); // once per 6 h
      assertEquals(await one(db, "select public.uhm_ai_wait_add(-1, 10, 'علی', null)"), 1);
      assertEquals(await one(db, "select public.uhm_ai_wait_add(-1, 11, 'سارا', 5)"), 2);
      assertEquals(await one(db, "select public.uhm_ai_wait_add(-1, 10, 'علی ۲', null)"), 2); // no duplicates
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), false);
      assertEquals(await one(db, "select public.uhm_ai_wait_take(200)"), { available: false, items: [] });
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_waitlist"), 2);

      await db.query("update public.uhm_ai_models set cooldown_until = null where model = 'gemma'");
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), true);
      const r = await one(db, "select public.uhm_ai_wait_take(200)");
      assertEquals(r.available, true);
      assertEquals(r.items.map((x: any) => [x.user_id, x.name, x.thread_id]).sort(), [[10, "علی ۲", null], [
        11,
        "سارا",
        5,
      ]]);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_waitlist"), 0);
      assertEquals(await one(db, "select exhausted_since from public.uhm_ai_settings"), null);
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), false);
    });

    await t.step("admin sessions expire", async () => {
      assertEquals(await one(db, "select public.uhm_ai_session_get(111)"), null);
      await one(db, "select public.uhm_ai_session_set(111, 'await_key', 'groq')");
      assertEquals(await one(db, "select public.uhm_ai_session_get(111)"), { state: "await_key", provider: "groq" });
      await db.query("update public.uhm_ai_sessions set expires_at = now() - interval '1 second'");
      assertEquals(await one(db, "select public.uhm_ai_session_get(111)"), null);
      await one(db, "select public.uhm_ai_session_clear(111)");
      await one(db, "select public.uhm_ai_maintain()");
    });

    await t.step("admin view summarises without secrets", async () => {
      const v = await one(db, "select public.uhm_ai_admin_view()");
      assertEquals(v.keys.length, 3);
      assert(v.today.answer === undefined && v.waiting === 0);
      assert(!JSON.stringify(v).includes("secret-"));
    });

    await db.close();
  },
});
