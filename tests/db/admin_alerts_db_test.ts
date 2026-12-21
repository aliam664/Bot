// Runs the admin alerts migration on a real PostgreSQL (PGlite): the same failure is told once per
// cooldown and counted meanwhile, the next alert / the summary carry the count, at most 8 alerts
// in 10 minutes, the «🔕» mute, the crashed cron calls from pg_net's answers (only the ones the
// functions could not tell themselves) and the AI pool's health.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name)
  .find((n) => /_uhm_admin_alerts\.sql$/.test(n))!;
const MIGRATION = Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));

const SETUP = `
${
  ["anon", "authenticated", "service_role"].map((r) =>
    `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).join("\n")
}
create table public.uhm_ai_keys (id bigint primary key, provider text not null, status text not null default 'active',
  cooldown_until timestamptz, last_error text, last_ok_at timestamptz, fail_total bigint not null default 0);
create table public.uhm_ai_models (key_id bigint not null, model text not null, enabled boolean not null default true,
  fail_streak integer not null default 0, cooldown_until timestamptz, primary key (key_id, model));
create schema net;
create table net._http_response (id bigint primary key, status_code integer, content text, timed_out boolean,
  error_msg text, created timestamptz not null default now());
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  const row = r.rows[0] as any;
  return row ? Object.values(row)[0] : null;
}
const take = (db: PGlite, key: string, cooldown = 600) =>
  one(db, `select uhm_alert_take($1, 'uhm-wordle', 'guess', 'db 500', 'uhm-wordle/guess.ts:4', $2)`, [key, cooldown]);

Deno.test({
  name: "admin alerts migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite();
    await db.exec(SETUP);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION); // re-runnable

    await t.step("the first failure is told, the next ones within the cooldown are counted", async () => {
      const first = await take(db, "k1");
      assertEquals([first.send, first.repeats, first.total], [true, 0, 1]);
      assertEquals((await take(db, "k1")).send, false);
      assertEquals((await take(db, "k1")).pending, 2);
      const row = (await db.query<any>(`select total, pending, place from uhm_alerts where key = 'k1'`)).rows[0];
      assertEquals([row.total, row.pending, row.place], [3, 2, "uhm-wordle/guess.ts:4"]);
    });

    await t.step("after the cooldown: told again with the repeats", async () => {
      await db.exec(`update uhm_alerts set sent_at = now() - interval '11 minutes' where key = 'k1'`);
      const again = await take(db, "k1");
      assertEquals([again.send, again.repeats, again.total], [true, 2, 4]);
    });

    await t.step("the summary: kinds that kept failing after their alert, once the cooldown is over", async () => {
      await take(db, "k1"); // counted (pending 1)
      assertEquals(await one(db, `select uhm_alert_digest()`), [], "cooldown not over yet");
      await db.exec(`update uhm_alerts set sent_at = now() - interval '11 minutes' where key = 'k1'`);
      const d = await one(db, `select uhm_alert_digest()`);
      assertEquals(d.length, 1);
      assertEquals([d[0].fn, d[0].part, d[0].count, d[0].total], ["uhm-wordle", "guess", 1, 5]);
      assertEquals(await one(db, `select uhm_alert_digest()`), [], "told once");
    });

    await t.step("at most 8 alerts in 10 minutes overall", async () => {
      await db.exec(`delete from uhm_alerts`);
      const sent: boolean[] = [];
      for (let i = 0; i < 10; i++) sent.push((await take(db, `flood${i}`)).send);
      assertEquals(sent.filter(Boolean).length, 8);
      const last = await take(db, "flood9");
      assertEquals(last.flood, true);
    });

    await t.step("mute: nothing is told (all counted), the summary waits; back on → summary", async () => {
      await db.exec(`delete from uhm_alerts`);
      const m = await one(db, `select uhm_alert_mute(60)`);
      assert(m.muted_until, "muted");
      const r = await take(db, "muted");
      assertEquals([r.send, r.muted], [false, true]);
      assertEquals(await one(db, `select uhm_alert_digest()`), []);
      assertEquals(await one(db, `select uhm_alert_mute(0)`), { muted_until: null });
      const d = await one(db, `select uhm_alert_digest()`);
      assertEquals(d.map((x: any) => x.count), [1]);
    });

    await t.step("pg_net answers: only the crashes the functions could not tell", async () => {
      assertEquals(await one(db, `select uhm_alert_http_failures()`), [], "no answers yet");
      await db.exec(`insert into net._http_response (id, status_code, content) values (1, 200, 'ok')`);
      assertEquals(await one(db, `select uhm_alert_http_failures()`), [], "first look only remembers where it is");
      await db.exec(`insert into net._http_response (id, status_code, content, timed_out, error_msg) values
        (2, 200, 'ok', false, null),
        (3, 500, 'Job error', false, null),
        (4, 546, '{"code":"WORKER_LIMIT"}', false, null),
        (5, 546, '{"code":"WORKER_LIMIT"}', false, null),
        (6, null, null, true, 'Timeout of 30000 ms reached'),
        (7, 500, '{"code":"BOOT_ERROR"}', false, null)`);
      const f = await one(db, `select uhm_alert_http_failures()`);
      const kinds = f.map((x: any) => `${x.status ?? "-"}:${x.timed_out}:${x.count}`).sort();
      assertEquals(kinds, ["-:true:1", "500:false:1", "546:false:2"]);
      assertEquals(await one(db, `select uhm_alert_http_failures()`), [], "each answer once");
    });

    await t.step("AI health: slots that really answer, keys dead for two days", async () => {
      await db.exec(`insert into uhm_ai_keys (id, provider, last_ok_at, fail_total, last_error) values
        (1, 'gemini', now() - interval '1 hour', 10, null),
        (7, 'openrouter', now() - interval '5 days', 160, 'error · 0 timeout'),
        (11, 'llm7', null, 4, 'rate · 429');
        insert into uhm_ai_keys (id, provider, status, fail_total) values (9, 'xkiro', 'invalid', 2);
        insert into uhm_ai_models (key_id, model, fail_streak) values
        (1, 'gemini-3.5-flash-lite', 0), (1, 'gemma-4-31b-it', 7), (7, 'x:free', 9), (11, 'gemma4', 1)`);
      const h = await one(db, `select uhm_alert_ai_health()`);
      assertEquals([h.keys, h.healthy, h.working], [3, 2, 1]);
      assertEquals(h.dead.map((k: any) => k.id), [7, 11]);
    });
  },
});
