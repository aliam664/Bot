// Runs the «model health / one-time photo re-score / /photos pages / safer stickers» migration on
// top of the earlier assistant migrations on a real PostgreSQL (PGlite), with live-like data in
// place BEFORE it runs: failing slots start shaky and rest longer and longer (any success resets),
// every scored photo is queued once (members first, the test account last, the analysis reply
// found), the old score kept in detail.prev, the report exactly once; the full ranking page by
// page; vulgar stickers / packs switched off, failed analyses queued again, the no-repeat window
// and «یه استیکر بفرست».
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
].map(read);
const MIGRATION = read(/_uhm_ai_rescore_models\.sql$/);
const CHAT = -1005551112222;
const TEST_ACCOUNT = 7999822666;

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

let photoN = 0;
/** A scored photo (this league week unless `week` is given). */
const photo = (db: PGlite, user: number, name: string, total: number, extra: Record<string, unknown> = {}) => {
  photoN++;
  const c = Math.round((total / 10) * 10) / 10;
  return one(
    db,
    `insert into uhm_ai_photos (chat_id, user_id, name, message_id, file_id, file_uid, day, week_start, status,
       total, c_art, c_quality, c_realism, c_focus, c_light, c_composition, c_color, c_angle, c_detail, c_mood,
       judges, detail, card_id, photo_path, extra)
     values ($1, $2, $3, $4, $5, $6, uhm_ai_today() - $7::int, uhm_ai_week_of(uhm_ai_today() - $7::int), 'scored',
       $8, $9, $9, $9, $9, $9, $9, $9, $9, $9, $9, 1, '{"models":["gemini-3.5-flash-lite"]}'::jsonb, $10, $11, true)
     returning id`,
    [
      CHAT,
      user,
      name,
      1000 + photoN * 10,
      "F" + photoN,
      "u" + photoN,
      Number(extra.daysAgo || 0),
      total,
      c,
      extra.card === false ? null : 1000 + photoN * 10 + 1,
      `${Math.abs(CHAT)}/${photoN}.jpg`,
    ],
  );
};

Deno.test({
  name: "ai re-score / model health / photo pages / sticker safety migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of BEFORE) await db.exec(m);

    // ── live-like data before the migration ──
    await addKey(db, 1, "gemini", models(["gemini-3.5-flash-lite", 10], ["gemini-3.8-flash", 15]));
    await addKey(db, 2, "groq", models(["openai/gpt-oss-120b", 12]));
    await addKey(db, 3, "openrouter", models(["google/gemma-4-31b-it:free", 30]));
    await db.exec(`update uhm_ai_models set ok_total = 164, fail_total = 17 where model = 'gemini-3.5-flash-lite';
                   update uhm_ai_models set ok_total = 0, fail_total = 20 where model = 'gemini-3.8-flash';
                   update uhm_ai_models set ok_total = 1, fail_total = 87 where model like 'google/gemma%';`);
    const p1 = await photo(db, 501, "Reza", 80.1);
    const p2 = await photo(db, TEST_ACCOUNT, "Test", 75, { card: false });
    const p3 = await photo(db, 502, "Ali", 70.2);
    await db.query(
      `insert into uhm_ai_bot_messages (chat_id, message_id, kind, user_id) values
         ($1, $2, 'photo', 501), ($1, $2 + 2, 'photo', 501), ($1, $3 + 2, 'photo', 502)`,
      [CHAT, 1000 + 1 * 10 + 1, 1000 + 3 * 10 + 1],
    );
    await db.query(
      `insert into uhm_ai_sticker_packs (name, title, state, source) values
         ('w8d4cdf94331f8b_by_NewPackBot', '@blo0dy_7 پک کیری', 'active', 'admin'),
         ('nice_pack', 'پک باحال', 'active', 'admin'), ('off_pack', 'پک خاموش', 'disabled', 'admin')`,
    );
    await db.exec(`insert into uhm_ai_stickers (uid, file_id, set_name, emoji, source, state, tag, safe) values
      ('V1', 'FV1', 'w8d4cdf94331f8b_by_NewPackBot', '😂', 'pack', 'new', null, true),
      ('E1', 'FE1', 'nice_pack', '🍆', 'pack', 'ready', 'laugh', true),
      ('OK1', 'FOK1', 'nice_pack', '😂', 'pack', 'ready', 'laugh', true),
      ('F1', 'FF1', null, '😎', 'group', 'failed', null, true),
      ('B1', 'FB1', null, '😎', 'group', 'failed', 'wow', true),
      ('D1', 'FD1', 'off_pack', '🙂', 'pack', 'new', null, true)`);

    await db.exec(MIGRATION);

    await t.step("model health: never-working slots start shaky and are listed last", async () => {
      const streaks = await one(
        db,
        "select jsonb_object_agg(model, fail_streak) from uhm_ai_models",
      );
      assertEquals(streaks, {
        "gemini-3.5-flash-lite": 0,
        "gemini-3.8-flash": 8,
        "openai/gpt-oss-120b": 0,
        "google/gemma-4-31b-it:free": 8,
      });
      const c = await one(db, "select public.uhm_ai_candidates(12)");
      assertEquals(c.map((x: any) => `${x.model}:${x.shaky}`), [
        "gemini-3.5-flash-lite:false",
        "openai/gpt-oss-120b:false",
        "gemini-3.8-flash:true",
        "google/gemma-4-31b-it:free:true",
      ]);
    });

    await t.step("model health: failures in a row rest longer, a success resets", async () => {
      const key = await one(db, "select key_id from uhm_ai_models where model = 'openai/gpt-oss-120b'");
      const fail = () =>
        one(db, "select public.uhm_ai_slot_result($1, 'openai/gpt-oss-120b', 'error', null, 'error · 503')", [key]);
      const rest = () =>
        one(
          db,
          `select round(extract(epoch from cooldown_until - now()) / 60)::int from uhm_ai_models
           where model = 'openai/gpt-oss-120b'`,
        );
      await fail();
      assertEquals(await rest(), 2, "first failure: the usual 2 minutes");
      await fail();
      await fail();
      assertEquals(await rest(), 15, "three in a row: 15 minutes");
      await fail();
      await fail();
      assertEquals(await rest(), 60, "five in a row: an hour");
      // a rate limit with its own (longer) reset time keeps it
      await one(
        db,
        `select public.uhm_ai_slot_result($1, 'openai/gpt-oss-120b', 'model_cooldown', now() + interval '3 hours', 'rate')`,
        [key],
      );
      assertEquals(await rest(), 180);
      await one(db, "select public.uhm_ai_slot_result($1, 'openai/gpt-oss-120b', 'ok')", [key]);
      const m = await one(
        db,
        "select to_jsonb(m) from uhm_ai_models m where model = 'openai/gpt-oss-120b'",
      );
      assertEquals([m.fail_streak, m.cooldown_until], [0, null]);
      // an invalid key stays out entirely (and the admins are told once)
      const r = await one(db, "select public.uhm_ai_slot_result($1, 'openai/gpt-oss-120b', 'invalid', null, 'auth')", [
        key,
      ]);
      assertEquals(r.notify, true);
      const c = await one(db, "select public.uhm_ai_candidates(12)");
      assert(!c.some((x: any) => x.provider === "groq"));
    });

    await t.step("re-score: every scored photo queued once, members first, the analysis reply found", async () => {
      assertEquals(await one(db, "select photo_rescore from uhm_ai_settings"), "running");
      assertEquals(await one(db, "select count(*)::int from uhm_ai_photo_rescore where state = 'todo'"), 3);
      assert(await one(db, "select public.uhm_ai_photo_rescore_due()"));
      assert(await one(db, "select public.uhm_ai_has_work()"));
      // somebody is chatting with the bot: wait
      await db.query("insert into uhm_ai_chat_log (chat_id, user_id, role, body) values ($1, 501, 'user', 'سلام')", [
        CHAT,
      ]);
      assertEquals(await one(db, "select public.uhm_ai_photo_rescore_due()"), false);
      await db.exec("update uhm_ai_chat_log set created_at = now() - interval '2 minutes'");
      assert(await one(db, "select public.uhm_ai_photo_rescore_due()"));

      const a = await one(db, "select public.uhm_ai_photo_rescore_take()");
      assertEquals([a.id, a.name, a.tries, a.excluded, a.detail_id], [p1, "Reza", 1, false, 1000 + 10 + 1 + 2]);
      assertEquals(a.path, `${Math.abs(CHAT)}/1.jpg`);
      const b = await one(db, "select public.uhm_ai_photo_rescore_take()");
      assertEquals([b.id, b.detail_id], [p3, 1000 + 30 + 1 + 2]);
      const c = await one(db, "select public.uhm_ai_photo_rescore_take()");
      assertEquals([c.id, c.excluded, c.card_id, c.detail_id], [p2, true, null, null], "the test account last");
      assertEquals(await one(db, "select public.uhm_ai_photo_rescore_take()"), null, "all claimed");
      assertEquals(await one(db, "select public.uhm_ai_photo_rescore_finish()"), null, "not done yet");
    });

    await t.step(
      "re-score: the new score, the old one in detail.prev; resting judges do not use up tries",
      async () => {
        const scores = {
          art: 7,
          quality: 6.5,
          realism: 6.8,
          focus: 7,
          light: 6.9,
          composition: 6.6,
          color: 7,
          angle: 6,
          detail: 6.4,
          mood: 7.1,
        };
        const s = await one(db, "select public.uhm_ai_photo_rescore_save($1, 67.3, $2::jsonb, 2, $3::jsonb)", [
          p1,
          JSON.stringify(scores),
          JSON.stringify({ models: ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite"], rescored: true }),
        ]);
        assertEquals([Number(s.prev), Number(s.total)], [80.1, 67.3]);
        const p = await one(db, "select to_jsonb(p) from uhm_ai_photos p where id = $1", [p1]);
        assertEquals([Number(p.total), Number(p.c_angle), p.judges, p.status], [67.3, 6, 2, "scored"]);
        assertEquals([Number(p.detail.prev.total), p.detail.prev.judges, Number(p.detail.prev.scores.art)], [
          80.1,
          1,
          8,
        ]);
        assertEquals(p.detail.prev.models, ["gemini-3.5-flash-lite"]);
        assertEquals(p.detail.rescored, true);
        // all judges resting: back in the queue, that try does not count
        await one(db, "select public.uhm_ai_photo_rescore_skip($1, false, true)", [p3]);
        assertEquals(
          await one(db, "select state || ':' || tries from uhm_ai_photo_rescore where photo_id = $1", [p3]),
          "todo:0",
        );
        // the judges say «no showcase» this time: the old score stays
        await one(db, "select public.uhm_ai_photo_rescore_skip($1, true)", [p2]);
        assertEquals(await one(db, "select state from uhm_ai_photo_rescore where photo_id = $1", [p2]), "kept");
        assertEquals(Number(await one(db, "select total from uhm_ai_photos where id = $1", [p2])), 75);
        // three failed tries → it keeps its score too
        for (let i = 0; i < 3; i++) {
          const x = await one(db, "select public.uhm_ai_photo_rescore_take()");
          assertEquals(x.id, p3);
          await one(db, "select public.uhm_ai_photo_rescore_skip($1)", [p3]);
        }
        assertEquals(await one(db, "select public.uhm_ai_photo_rescore_take()"), null);
        assertEquals(await one(db, "select state from uhm_ai_photo_rescore where photo_id = $1", [p3]), "failed");
      },
    );

    await t.step("re-score: the report exactly once, then it is over", async () => {
      const r = await one(db, "select public.uhm_ai_photo_rescore_finish()");
      assertEquals(r.counts, { done: 1, kept: 1, failed: 1 });
      assertEquals(
        r.rows.map((x: any) => `${x.name}:${Number(x.prev)}→${Number(x.total)}:${x.state}:${x.excluded}`),
        ["Test:75→75:kept:true", "Ali:70.2→70.2:failed:false", "Reza:80.1→67.3:done:false"],
      );
      assertEquals(await one(db, "select public.uhm_ai_photo_rescore_finish()"), null, "only once");
      assertEquals(await one(db, "select photo_rescore from uhm_ai_settings"), "done");
      assertEquals(await one(db, "select public.uhm_ai_photo_rescore_due()"), false);
    });

    await t.step("photo pages: the whole ranking 10 by 10, this week or all time", async () => {
      for (let i = 0; i < 22; i++) await photo(db, 600 + i, `P${i}`, 50 + i);
      await photo(db, 700, "Old", 99, { daysAgo: 8 });
      await photo(db, TEST_ACCOUNT, "Test", 98); // excluded from the rankings
      let v = await one(db, "select public.uhm_ai_photo_page($1, 'week', 3)", [CHAT]);
      assertEquals([v.scope, v.page, v.pages, v.total, v.people, v.size], ["week", 3, 3, 24, 24, 10]);
      assertEquals(v.rows.map((x: any) => x.rank), [21, 22, 23, 24]);
      assertEquals(v.rows.map((x: any) => x.name), ["P3", "P2", "P1", "P0"]);
      v = await one(db, "select public.uhm_ai_photo_page($1, 'week', 2)", [CHAT]);
      assertEquals([v.rows.length, v.rows[0].rank, v.rows[9].rank], [10, 11, 20]);
      v = await one(db, "select public.uhm_ai_photo_page($1, 'all', 99)", [CHAT]);
      assertEquals([v.scope, v.page, v.total], ["all", 3, 25], "past the end → the last page");
      assertEquals((await one(db, "select public.uhm_ai_photo_page($1, 'all', 1)", [CHAT])).rows[0].name, "Old");
      v = await one(db, "select public.uhm_ai_photo_page(-1009, 'week', 1)");
      assertEquals([v.page, v.pages, v.total, v.rows], [1, 1, 0, []]);
      const top = await one(db, "select public.uhm_ai_photo_top($1, 501)", [CHAT]);
      assertEquals([top.week_photos, top.all_photos, top.week.length, top.all.length], [24, 25, 10, 10]);
    });

    await t.step("stickers: the vulgar pack and emoji off, failed analyses queued again", async () => {
      const packs = await one(db, "select jsonb_object_agg(name, state) from uhm_ai_sticker_packs");
      assertEquals(packs, { w8d4cdf94331f8b_by_NewPackBot: "disabled", nice_pack: "active", off_pack: "disabled" });
      const st = await one(db, "select jsonb_object_agg(uid, state) from uhm_ai_stickers");
      assertEquals(st, { V1: "disabled", E1: "disabled", OK1: "ready", F1: "new", B1: "failed", D1: "new" });
      // a switched-off pack is not analysed (D1 waits)
      const taken = await one(db, "select public.uhm_ai_sticker_take(10)");
      assertEquals(taken.map((x: any) => x.uid), ["F1"]);
      await db.exec("update uhm_ai_stickers set next_try_at = now() where uid = 'F1'");
      // the AI says «safe», but the emoji / the title say otherwise; an admin's note vouches
      await db.exec(`insert into uhm_ai_stickers (uid, file_id, set_name, emoji, source) values
        ('E2', 'FE2', null, '💦', 'group'), ('E3', 'FE3', null, '🖕', 'admin')`);
      await db.exec("update uhm_ai_stickers set note = 'دست تکون می‌ده' where uid = 'E3'");
      await one(db, "select public.uhm_ai_sticker_take(10)");
      for (const uid of ["E2", "E3", "F1"]) {
        await one(db, "select public.uhm_ai_sticker_save($1, 'laugh', 'x', '', '', 1, true)", [uid]);
      }
      const after = await one(
        db,
        "select jsonb_object_agg(uid, state || ':' || safe) from uhm_ai_stickers where uid in ('E2', 'E3', 'F1')",
      );
      assertEquals(after, { E2: "disabled:false", E3: "ready:true", F1: "ready:true" });
      assertEquals(await one(db, "select public.uhm_ai_sticker_vulgar('😂', 'مسکونی')"), false);
      assertEquals(await one(db, "select public.uhm_ai_sticker_vulgar('😂', 'Sexy pack')"), true);
      assertEquals(await one(db, "select public.uhm_ai_sticker_vulgar('🏳️‍🌈', '')"), true);
    });

    await t.step("stickers: the no-repeat window fits the stickers of the tag; «یه استیکر بفرست»", async () => {
      await db.exec("delete from uhm_ai_stickers; delete from uhm_ai_sticker_log");
      await db.exec(`insert into uhm_ai_stickers (uid, file_id, source, state, tag) values
        ('W1', 'FW1', 'pack', 'ready', 'wow'), ('L1', 'FL1', 'pack', 'ready', 'laugh'),
        ('L2', 'FL2', 'pack', 'ready', 'laugh')`);
      const pick = (user: number, tag: string, reason = "chat") =>
        one(db, "select public.uhm_ai_sticker_pick($1, $2, $3, $4)", [CHAT, user, tag, reason]);
      const age = (s: number) =>
        db.exec(`update uhm_ai_sticker_log set created_at = created_at - interval '${s} seconds'`);
      // the only «wow» sticker may come again (the old window of 15 blocked it for good)
      assertEquals((await pick(801, "wow")).uid, "W1");
      await age(60);
      assertEquals((await pick(802, "wow")).uid, "W1");
      // with two «laugh» stickers the last one is skipped
      await age(60);
      const l = (await pick(803, "laugh")).uid;
      await age(60);
      assert((await pick(804, "laugh")).uid !== l);
      // the member asked: no 40-second wait for him, only 5 s for the group
      await age(20);
      assertEquals(await pick(804, "laugh"), null, "chat: the member's 40 s");
      assert(await pick(804, "laugh", "ask"));
      assertEquals(await pick(805, "laugh", "ask"), null, "the group's 5 s");
      await age(6);
      assert(await pick(805, "laugh", "ask"));
      assertEquals(await one(db, "select count(*)::int from uhm_ai_sticker_log where reason = 'chat'"), 6);
    });

    await t.step("grants: service_role only", async () => {
      const anon = await one(
        db,
        `select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_%'
           and has_function_privilege('anon', p.oid, 'execute')`,
      );
      assertEquals(anon, 0);
      for (
        const f of ["photo_rescore_take()", "photo_page(bigint,text,integer,integer)", "sticker_vulgar(text,text)"]
      ) {
        assertEquals(
          await one(db, `select has_function_privilege('service_role', 'public.uhm_ai_${f}', 'execute')`),
          true,
        );
      }
    });
    await db.close();
  },
});
