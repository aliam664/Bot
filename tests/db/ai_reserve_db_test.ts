// Runs the «chat reserve / usage per slot / faster chat» migration on top of the earlier assistant
// migrations on a real PostgreSQL (PGlite): every call counted per slot and quota day (a stopped
// race call too, never as a failure), the tiers (chat 100 %, mid 100 − reserve/2, bg 100 −
// reserve), the reserve changed from /ai, a daily cap learned from a real limit, the sticker
// cap of the day, the latency log and the panel.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const read = (suffix: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) =>
    suffix.test(n)
  )!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const BEFORE = [
  /_uhm_ai_assistant\.sql$/,
  /_uhm_ai_knowledge\.sql$/,
  /_uhm_ai_knowledge_semantic\.sql$/,
  /_uhm_ai_auto_answer\.sql$/,
  /_uhm_ai_settings_keep\.sql$/,
  /_uhm_ai_reply_drafts\.sql$/,
  /_uhm_ai_providers\.sql$/,
  /_uhm_ai_chat\.sql$/,
  /_uhm_ai_photo_admins\.sql$/,
  /_uhm_ai_photo_archive\.sql$/,
  /_uhm_ai_chat_memory\.sql$/,
  /_uhm_ai_stickers_profiles\.sql$/,
  /_uhm_ai_rescore_models\.sql$/,
].map(read);
const MIGRATION = read(/_uhm_ai_reserve_stream\.sql$/);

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
create table public.uhm_group_activity_messages (update_id bigint primary key,chat_id bigint not null check(chat_id<0),
  message_id bigint not null,chat_title text not null default '',user_id bigint,user_name text not null default '',
  username text,message_type text not null,message_text text,sent_at timestamptz not null,
  received_at timestamptz not null default now(),unique(chat_id,message_id));
create table public.uhm_score_events (id bigint generated always as identity primary key, chat_id bigint not null,
  user_id bigint not null, user_name text not null, game_kind text not null,
  source_id bigint not null, event_key text not null, points int not null check (points > 0),
  occurred_at timestamptz not null default now(), unique (game_kind, source_id, user_id, event_key));
create table public.uhm_dooz_games (id bigint generated always as identity primary key, chat_id bigint not null,
  message_id bigint, x_user_id bigint not null, x_name text not null default 'x', o_user_id bigint, o_name text,
  status text not null default 'playing', winner_id bigint, updated_at timestamptz not null default now());
create table public.uhm_duels (id bigserial primary key, chat_id bigint not null, message_id bigint,
  status text not null default 'playing', challenger_id bigint not null, opponent_id bigint, winner_id bigint,
  updated_at timestamptz not null default now());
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
const slots = async (db: PGlite, tier: string) =>
  ((await one(db, `select public.uhm_ai_candidates(12, null, $1)`, [tier])) as any[]).map((c) =>
    `${c.key_id}:${c.model}`
  );
const result = (db: PGlite, key: number, model: string, outcome: string, tokens: number | null = null, reason = "") =>
  one(db, `select public.uhm_ai_slot_result($1, $2, $3, null, $4, $5)`, [key, model, outcome, reason || null, tokens]);
/** Today's usage of one slot. */
const used = (db: PGlite, key: number, model: string) =>
  one(
    db,
    `select jsonb_build_object('req', req, 'tok', tok) from uhm_ai_slot_usage u join uhm_ai_keys k on k.id = u.key_id
     where u.key_id = $1 and u.model = $2 and u.day = uhm_ai_quota_day(k.provider)`,
    [key, model],
  );
/** Sets today's usage of a slot (as if counted from the start of the day). */
const setUse = (db: PGlite, key: number, model: string, req: number, tok = 0) =>
  db.query(
    `insert into uhm_ai_slot_usage (day, key_id, model, req, tok, since)
     select uhm_ai_quota_day(k.provider), k.id, $2, $3, $4,
            uhm_ai_quota_day(k.provider)::timestamp at time zone uhm_ai_quota_tz(k.provider)
     from uhm_ai_keys k where k.id = $1
     on conflict (day, key_id, model) do update set req = excluded.req, tok = excluded.tok, since = excluded.since`,
    [key, model, req, tok],
  );

Deno.test({
  name: "ai chat reserve / usage per slot / latency migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of BEFORE) await db.exec(m);

    // ── live-like data before the migration ──
    const gem = (await addKey(db, 1, "gemini", models(["gemini-2.5-flash-lite", 10], ["gemini-3.6-flash", 15]))).id;
    const groq = (await addKey(db, 2, "groq", models(["openai/gpt-oss-120b", 12]))).id;
    const orr = (await addKey(db, 3, "openrouter", models(["openai/gpt-oss-120b:free", 30], ["qwen/qwen3:free", 31])))
      .id;
    await db.exec(`update uhm_ai_models set fail_streak = 6, cooldown_until = now() + interval '1 hour',
                     cooldown_reason = 'error · timeout' where model = 'gemini-3.6-flash'`);

    await db.exec(MIGRATION);

    await t.step("settings, Gemini models (the quick ones first), a fresh start for the timed-out flash", async () => {
      const s = await one(db, "select to_jsonb(s) from uhm_ai_settings s where s.id");
      assertEquals([s.ai_reserve, s.sticker_daily], [40, 60]);
      const m = (await db.query<any>(
        "select model, rank, enabled, fail_streak, cooldown_until from uhm_ai_models where key_id = $1 order by rank, model",
        [gem],
      )).rows;
      const on = m.filter((x) => x.enabled).map((x) => `${x.model}:${x.rank}`);
      assertEquals(on, [
        "gemini-3.5-flash-lite:10",
        "gemini-3.1-flash-lite:11",
        "gemini-3.6-flash:14",
        "gemini-3.5-flash:15",
        "gemini-3-flash-preview:16",
        "gemini-3.8-flash:19",
        "gemini-3.7-flash:20",
        "gemma-4-31b-it:22",
        "gemma-4-26b-a4b-it:23",
        "gemini-4-hydrogen:25",
      ]);
      assertEquals(m.find((x) => x.model === "gemini-2.5-flash-lite").enabled, false, "gone for new keys");
      const f = m.find((x) => x.model === "gemini-3.6-flash");
      assertEquals([f.fail_streak, f.cooldown_until], [0, null]);
    });

    await t.step("every call is counted per slot; a stopped race call is never a failure", async () => {
      await result(db, groq, "openai/gpt-oss-120b", "ok", 1200);
      await result(db, groq, "openai/gpt-oss-120b", "cancel", 300);
      await result(db, groq, "openai/gpt-oss-120b", "error", null, "error · timeout");
      assertEquals(await used(db, groq, "openai/gpt-oss-120b"), { req: 3, tok: 1500 });
      const m = (await db.query<any>(
        "select ok_total, fail_total, fail_streak from uhm_ai_models where key_id = $1",
        [groq],
      )).rows[0];
      assertEquals([m.ok_total, m.fail_total, m.fail_streak], [1, 1, 1], "the cancel counted neither way");
      await db.exec("update uhm_ai_models set cooldown_until = null, fail_streak = 0");
    });

    await t.step("tiers: chat may use all of a limit, photos / answers 80 %, background 60 %", async () => {
      const g = `${groq}:openai/gpt-oss-120b`;
      await setUse(db, groq, "openai/gpt-oss-120b", 500);
      assert((await slots(db, "bg")).includes(g), "50 %: everyone");
      await setUse(db, groq, "openai/gpt-oss-120b", 700);
      assert(!(await slots(db, "bg")).includes(g), "70 %: no background work");
      assert((await slots(db, "mid")).includes(g));
      await setUse(db, groq, "openai/gpt-oss-120b", 850);
      assert(!(await slots(db, "mid")).includes(g), "85 %: chat only");
      assert((await slots(db, "chat")).includes(g));
      await setUse(db, groq, "openai/gpt-oss-120b", 100, 170_000);
      assert(!(await slots(db, "mid")).includes(g), "the token limit counts too (85 %)");
      // OpenRouter: one limit for the whole account (50 a day), both models share it
      await setUse(db, orr, "openai/gpt-oss-120b:free", 20);
      await setUse(db, orr, "qwen/qwen3:free", 15);
      const bg = await slots(db, "bg");
      assert(!bg.some((x) => x.startsWith(`${orr}:`)), "35 of 50 = 70 %");
      assert((await slots(db, "mid")).some((x) => x.startsWith(`${orr}:`)));
      // the old two-argument call still works (chat)
      assert(((await one(db, "select public.uhm_ai_candidates(6)")) as any[]).length > 0);
    });

    await t.step("/ai: the reserve ➖ / ➕ (0–80 %) moves the tiers", async () => {
      assertEquals(await one(db, "select public.uhm_ai_reserve_set(20)"), 20);
      await setUse(db, groq, "openai/gpt-oss-120b", 700);
      assert((await slots(db, "bg")).includes(`${groq}:openai/gpt-oss-120b`), "20 % reserve: background up to 80 %");
      assertEquals(await one(db, "select public.uhm_ai_reserve_set(500)"), 80);
      assertEquals(await one(db, "select public.uhm_ai_reserve_set(-5)"), 0);
      assertEquals(await one(db, "select public.uhm_ai_reserve_set(40)"), 40);
    });

    await t.step("a daily limit teaches the slot its real cap; more without a limit raises it", async () => {
      await setUse(db, gem, "gemini-3.5-flash-lite", 37);
      await result(db, gem, "gemini-3.5-flash-lite", "model_cooldown", null, "daily · quota exceeded");
      const m = (await db.query<any>(
        "select cap_req, cap_learned_at from uhm_ai_models where key_id = $1 and model = 'gemini-3.5-flash-lite'",
        [gem],
      )).rows[0];
      assertEquals(m.cap_req, 37);
      assert(m.cap_learned_at);
      // a minute limit teaches nothing
      await setUse(db, gem, "gemini-3.6-flash", 30);
      await result(db, gem, "gemini-3.6-flash", "model_cooldown", null, "rate · per minute");
      assertEquals(
        await one(db, "select cap_req from uhm_ai_models where key_id = $1 and model = 'gemini-3.6-flash'", [gem]),
        null,
      );
      await db.exec("update uhm_ai_models set cooldown_until = null, fail_streak = 0");
      await result(db, gem, "gemini-3.5-flash-lite", "ok", 10); // the 38th of the day
      assertEquals(
        await one(db, "select cap_req from uhm_ai_models where key_id = $1 and model = 'gemini-3.5-flash-lite'", [gem]),
        38,
      );
      const u = ((await one(db, "select public.uhm_ai_usage_view()")) as any[]).find((r) =>
        r.model === "gemini-3.5-flash-lite"
      );
      assertEquals([u.req, u.cap_req, u.learned], [38, 38, true]);
      const orrRow = ((await one(db, "select public.uhm_ai_usage_view()")) as any[]).find((r) =>
        r.provider === "openrouter"
      );
      assertEquals([orrRow.model, orrRow.req, orrRow.cap_req], ["*", 35, 50]);
    });

    await t.step("stickers: at most sticker_daily analyses a day", async () => {
      await db.exec("update uhm_ai_settings set sticker_daily = 3");
      assertEquals(await one(db, "select public.uhm_ai_sticker_learn_left()"), 3);
      await db.exec("insert into uhm_ai_usage (day, scope, n) values (uhm_ai_today(), 'sticker_tried', 2)");
      assertEquals(await one(db, "select public.uhm_ai_sticker_learn_left()"), 1);
      await db.exec(`insert into uhm_ai_stickers (uid, file_id, kind, source, state)
                     values ('s1', 'F1', 'static', 'group', 'new'), ('s2', 'F2', 'static', 'group', 'new')`);
      assertEquals(((await one(db, "select public.uhm_ai_sticker_take(5)")) as any[]).length, 1, "only what is left");
      await db.exec("update uhm_ai_usage set n = 3 where scope = 'sticker_tried'");
      assertEquals(await one(db, "select public.uhm_ai_sticker_learn_due()"), false);
      assertEquals(await one(db, "select public.uhm_ai_sticker_take(5)"), []);
    });

    await t.step("latency log and the panel (usage, speed, reserve, stickers left)", async () => {
      await one(db, "select public.uhm_ai_latency_add('chat', 1200, 3400, 'gemini', 'gemini-3.6-flash')");
      await one(db, "select public.uhm_ai_latency_add('chat', 2000, 4000, 'groq', 'openai/gpt-oss-120b')");
      const v = await one(db, "select public.uhm_ai_admin_view()");
      assertEquals([v.latency.n, Number(v.latency.first), Number(v.latency.total)], [2, 1600, 3700]);
      assert(Array.isArray(v.usage) && v.usage.length >= 3);
      assertEquals([v.settings.ai_reserve, v.settings.sticker_daily, v.sticker_left], [40, 3, 0]);
      assert(Array.isArray(v.keys) && v.capacity);
    });

    await t.step("only service_role may call the new functions", async () => {
      const bad = await one(
        db,
        `select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_%'
           and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`,
      );
      assertEquals(bad, 0);
    });

    await db.close();
  },
});
