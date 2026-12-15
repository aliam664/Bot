// Runs the stickers / hand-written profiles migration on top of the earlier assistant
// migrations on a real PostgreSQL (PGlite): the profile in the chat claim (not overwritten by the
// automatic memory, deleted by «فراموشم کن»), stickers learned in the group with their context
// (queued again after a few more uses), an admin's sticker / pack, the background analysis
// (admin tag locked, unsafe ones switched off), the pick (settings, teasing level, newcomers,
// cool-downs, no repeats), game losses (each game once) and the panel.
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
const MIGRATIONS = [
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
const CHAT = -1005551112222;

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

let n = 0;
const seen = (db: PGlite, uid: string, user = 501, reply: string | null = null, set: string | null = null) =>
  one(db, "select public.uhm_ai_sticker_seen($1, $2, $3, $4, $5, $6, '😂', 'static', null, $7)", [
    CHAT,
    user,
    9000 + ++n,
    uid,
    "F-" + uid,
    set,
    reply,
  ]);
const pick = (db: PGlite, user: number, tag: string, reason = "chat") =>
  one(db, "select public.uhm_ai_sticker_pick($1, $2, $3, $4)", [CHAT, user, tag, reason]);
const ready = (db: PGlite, uid: string, tag: string, intensity = 1, source = "pack") =>
  db.query(
    `insert into uhm_ai_stickers (uid, file_id, source, state, tag, intensity) values ($1, $2, $3, 'ready', $4, $5)`,
    [uid, "F-" + uid, source, tag, intensity],
  );
const clearLog = (db: PGlite) => db.exec("delete from uhm_ai_sticker_log");

Deno.test({
  name: "ai stickers / profiles migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of MIGRATIONS) await db.exec(m);

    await t.step("defaults: stickers medium, learning and game losses on", async () => {
      const v = await one(db, "select public.uhm_ai_sticker_view()");
      assertEquals(v.settings, { enabled: true, mode: "medium", learn: true, loss: true });
      assertEquals([v.states, v.packs, v.today], [{}, [], {}]);
      assertEquals(await one(db, "select public.uhm_ai_sticker_tags()"), []);
    });

    await t.step(
      "profile: in the claim only for that member, kept by the memory rewrite, gone with «فراموشم کن»",
      async () => {
        await one(db, "select public.uhm_ai_profile_set(701, 'Edward', 'RTX 4060 داره', 'کوتاه جواب بده', 2, 1)");
        let p = await one(db, "select public.uhm_ai_memory_get(701)");
        assertEquals(p.manual, { about: "RTX 4060 داره", tone: "کوتاه جواب بده", mock: 2 });
        assertEquals(p.facts, []);
        assertEquals(await one(db, "select public.uhm_ai_memory_get(702)"), null);
        // the automatic memory of the same member: both together, the rewrite leaves the profile alone
        await one(db, "select public.uhm_ai_memory_add(701, 'Edward', 'فرمون نداره')");
        await one(db, "select public.uhm_ai_memory_save(701, '[\"فرمون نداره\"]'::jsonb, 'کوتاه', null)");
        p = await one(db, "select public.uhm_ai_memory_get(701)");
        assertEquals([p.facts, p.manual.about], [["فرمون نداره"], "RTX 4060 داره"]);
        // a chat turn claims it
        const id = (await one(db, "select public.uhm_ai_chat_push($1, 701, 50, 'سلام', null, true)", [CHAT])).id;
        const c = await one(db, "select public.uhm_ai_chat_claim($1)", [id]);
        assertEquals(c.profile.manual.mock, 2);
        assertEquals(c.live.sticker, "medium");
        assertEquals(c.stickers, []);
        // memory off: nothing
        await db.exec("update uhm_ai_settings set memory_mode = false");
        assertEquals(await one(db, "select public.uhm_ai_memory_get(701)"), null);
        await db.exec("update uhm_ai_settings set memory_mode = true");
        // the panel wipe keeps the hand-written profiles; «فراموشم کن» removes both
        await one(db, "select public.uhm_ai_memory_wipe()");
        assertEquals((await one(db, "select public.uhm_ai_memory_get(701)")).manual.mock, 2);
        assertEquals(await one(db, "select public.uhm_ai_memory_forget(701)"), true);
        assertEquals(await one(db, "select public.uhm_ai_memory_get(701)"), null);
        assertEquals(await one(db, "select public.uhm_ai_memory_forget(701)"), false);
        assertEquals((await one(db, "select public.uhm_ai_chat_view()")).profiles, 0);
      },
    );

    await t.step(
      "group: a new sticker is learned with its context, counted, queued again after more uses",
      async () => {
        await db.query(
          `insert into uhm_group_activity_messages (update_id, chat_id, message_id, user_name, message_type, message_text,
           sent_at) values (1, $1, 100, 'Mahan', 'text', 'باختی داش', now() - interval '20 seconds'),
                           (2, $1, 101, 'nimol', 'text', 'نه بابا', now() - interval '10 seconds')`,
          [CHAT],
        );
        let r = await seen(db, "S1");
        assertEquals(r.known, false);
        let s = await one(db, "select to_jsonb(s) from uhm_ai_stickers s where uid = 'S1'");
        assertEquals([s.source, s.state, s.seen], ["group", "new", 1]);
        assertEquals(s.contexts, ["Mahan: باختی داش ⏎ nimol: نه بابا"]);
        // a reply: the replied text is the context
        r = await seen(db, "S1", 502, "ربات باخت 😂");
        s = await one(db, "select to_jsonb(s) from uhm_ai_stickers s where uid = 'S1'");
        assertEquals([s.seen, s.contexts.length, s.contexts[1]], [2, 2, "ربات باخت 😂"]);
        // analysed → ready; three more uses → a second look
        assert(await one(db, "select public.uhm_ai_sticker_learn_due()"));
        assert(await one(db, "select public.uhm_ai_has_work()"));
        const taken = await one(db, "select public.uhm_ai_sticker_take(5)");
        assertEquals(taken.map((x: any) => x.uid), ["S1"]);
        assertEquals(await one(db, "select public.uhm_ai_sticker_take(5)"), []); // claimed
        assert(
          await one(
            db,
            "select public.uhm_ai_sticker_save('S1', 'laugh', 'گربه‌ای که از خنده غش کرده', 'وقتی یه چیز خیلی خنده‌داره', 'وقتی کسی ناراحته', 1, true)",
          ),
        );
        s = await one(db, "select to_jsonb(s) from uhm_ai_stickers s where uid = 'S1'");
        assertEquals([s.state, s.tag, s.analyzed_seen], ["ready", "laugh", 2]);
        r = await seen(db, "S1");
        assertEquals([r.known, r.tag, r.meaning], [true, "laugh", "گربه‌ای که از خنده غش کرده"]);
        r = await seen(db, "S1"); // 4 → max(2*3, 4) = 6 not yet
        assertEquals(await one(db, "select state from uhm_ai_stickers where uid = 'S1'"), "ready");
        await seen(db, "S1");
        await seen(db, "S1");
        assertEquals(await one(db, "select state from uhm_ai_stickers where uid = 'S1'"), "new");
        await one(db, "select public.uhm_ai_sticker_take(5)");
        await one(db, "select public.uhm_ai_sticker_save('S1', 'laugh', 'گربه خندان', '', '', 1, true)");
        // learning off: counted no more, but known ones are still recognised
        await db.exec("update uhm_ai_settings set sticker_learn = false");
        assertEquals(await seen(db, "S9"), null);
        assertEquals((await seen(db, "S1")).tag, "laugh");
        assertEquals(await one(db, "select count(*)::int from uhm_ai_stickers where uid = 'S9'"), 0);
        await db.exec("update uhm_ai_settings set sticker_learn = true");
      },
    );

    await t.step("analysis: unsafe → off; no tag → failed; failures retried then given up", async () => {
      await seen(db, "BAD");
      await one(db, "select public.uhm_ai_sticker_take(5)");
      await one(db, "select public.uhm_ai_sticker_save('BAD', 'laugh', 'محتوای زشت', '', '', 1, false)");
      assertEquals(await one(db, "select state from uhm_ai_stickers where uid = 'BAD'"), "disabled");
      await seen(db, "NOTAG");
      await one(db, "select public.uhm_ai_sticker_take(5)");
      await one(db, "select public.uhm_ai_sticker_save('NOTAG', 'whatever', 'یه چیزی', '', '', 1, true)");
      assertEquals(await one(db, "select state from uhm_ai_stickers where uid = 'NOTAG'"), "failed");
      await seen(db, "FAIL");
      for (let i = 0; i < 4; i++) {
        await db.exec("update uhm_ai_stickers set next_try_at = now() where uid = 'FAIL'");
        await one(db, "select public.uhm_ai_sticker_take(5)");
        await one(db, "select public.uhm_ai_sticker_fail('FAIL')");
      }
      assertEquals(await one(db, "select state from uhm_ai_stickers where uid = 'FAIL'"), "failed");
    });

    await t.step("admin: a sticker, its tag (locked), a note (analysed again), off / on; a pack", async () => {
      const a = await one(db, "select public.uhm_ai_sticker_add('A1', 'FA1', 'uhm_pack', '🗿', 'static', null, 1)");
      assertEquals([a.source, a.state, a.set_known], ["admin", "new", 1]);
      let s = await one(db, "select public.uhm_ai_sticker_set('A1', 'mock', 3)");
      assertEquals([s.tag, s.intensity, s.locked, s.state], ["mock", 3, true, "ready"]);
      s = await one(db, "select public.uhm_ai_sticker_set('A1', null, null, null, 'وقتی یکی کری می‌خونه')");
      assertEquals([s.note, s.state], ["وقتی یکی کری می‌خونه", "new"]);
      const taken = await one(db, "select public.uhm_ai_sticker_take(1)");
      assertEquals([taken[0].uid, taken[0].note, taken[0].locked], ["A1", "وقتی یکی کری می‌خونه", true]);
      await one(db, "select public.uhm_ai_sticker_save('A1', 'laugh', 'مجسمه', '', '', 1, false)");
      s = await one(db, "select public.uhm_ai_sticker_get('A1')");
      // the admin's tag and strength stay; the admin's note vouches for it
      assertEquals([s.tag, s.intensity, s.state, s.safe], ["mock", 3, "ready", true]);
      s = await one(db, "select public.uhm_ai_sticker_set('A1', null, null, 'disabled')");
      assertEquals(s.state, "disabled");
      s = await one(db, "select public.uhm_ai_sticker_set('A1', null, null, 'ready')");
      assertEquals(s.state, "ready");
      // the whole pack
      const items = [
        { uid: "A1", file_id: "FA1", emoji: "🗿" },
        { uid: "P2", file_id: "FP2", emoji: "😂", kind: "animated", thumb: "T2" },
        { uid: "P3", file_id: "FP3", emoji: "😭", kind: "video" },
        { uid: "", file_id: "x" },
      ];
      const r = await one(db, "select public.uhm_ai_sticker_pack_add('uhm_pack', 'Uhm pack', 1, $1::jsonb)", [
        JSON.stringify(items),
      ]);
      assertEquals(r, { added: 2, total: 3, queued: 2 });
      const v = await one(db, "select public.uhm_ai_sticker_view()");
      assertEquals(v.packs, [{ name: "uhm_pack", title: "Uhm pack", state: "active", total: 3, ready: 1 }]);
      assertEquals(
        await one(db, "select kind || '/' || thumb_id from uhm_ai_stickers where uid = 'P2'"),
        "animated/T2",
      );
    });

    await t.step("pick: tag + cap + teasing level, newcomers, cool-downs, no repeats, pack off", async () => {
      await db.exec("delete from uhm_ai_stickers");
      await ready(db, "L1", "laugh");
      await ready(db, "L2", "laugh");
      await ready(db, "M1", "mock", 1);
      await ready(db, "M3", "mock", 3);
      assertEquals((await one(db, "select public.uhm_ai_sticker_tags()")).sort(), ["laugh", "mock"]);
      // a newcomer (no profile, no memory, few messages): friendly only
      assertEquals(await pick(db, 801, "mock"), null);
      const l = await pick(db, 801, "laugh");
      assert(["L1", "L2"].includes(l.uid));
      // group cool-down 12 s, member 40 s
      assertEquals(await pick(db, 802, "laugh"), null);
      await db.exec("update uhm_ai_sticker_log set created_at = now() - interval '20 seconds'");
      assertEquals(await pick(db, 801, "laugh"), null);
      const other = await pick(db, 803, "laugh");
      assert(other && other.uid !== l.uid, "no repeat of a recent sticker");
      // a known member (profile mock 1): medium cap 2 → never the strength-3 one
      await clearLog(db);
      await one(db, "select public.uhm_ai_profile_set(804, 'Souren', '', '', 0, 1)");
      await one(db, "select public.uhm_ai_profile_set(805, 'Mahan', '', '', 2, 1)");
      await one(db, "select public.uhm_ai_profile_set(806, 'Ali', '', '', 1, 1)");
      assertEquals(await pick(db, 804, "mock"), null, "profile says: only friendly");
      assertEquals((await pick(db, 806, "mock")).uid, "M1");
      await clearLog(db);
      // mock 2 → cap 3: sometimes M3 (both allowed); with M1 used recently only M3 is left
      await db.query("insert into uhm_ai_sticker_log (chat_id, user_id, uid) values ($1, 1, 'M1')", [CHAT]);
      await db.exec("update uhm_ai_sticker_log set created_at = now() - interval '1 minute'");
      assertEquals((await pick(db, 805, "mock")).uid, "M3");
      // mild: cap 1 for everybody
      await clearLog(db);
      await db.exec("update uhm_ai_settings set sticker_mode = 'mild'");
      await db.exec("update uhm_ai_stickers set state = 'disabled' where uid = 'M1'");
      assertEquals(await pick(db, 805, "mock"), null);
      // off: nothing at all
      await db.exec("update uhm_ai_settings set sticker_mode = 'off'");
      assertEquals(await pick(db, 806, "laugh"), null);
      assertEquals(await one(db, "select public.uhm_ai_sticker_tags()"), []);
      await db.exec("update uhm_ai_settings set sticker_mode = 'medium'");
      // a switched-off pack is never used
      await db.exec("update uhm_ai_stickers set set_name = 'p_off' where tag = 'laugh'");
      await one(db, "select public.uhm_ai_sticker_pack_set('p_off', 'disabled')");
      assertEquals(await pick(db, 806, "laugh"), null);
      assertEquals(await one(db, "select public.uhm_ai_sticker_tags()"), ["mock"]);
      assertEquals(await one(db, "select public.uhm_ai_sticker_pack_delete('p_off')"), 2);
      const today = (await one(db, "select public.uhm_ai_sticker_view()")).today;
      assert(Number(today.sticker_chat) >= 3, JSON.stringify(today));
    });

    await t.step("game losses: each finished game once, the loser; the bot's own wins in friendly dooz", async () => {
      await clearLog(db);
      await db.query(
        `insert into uhm_dooz_games (chat_id, message_id, x_user_id, o_user_id, status, winner_id)
         values ($1, 300, 901, 902, 'won', 901), ($1, 301, 903, 904, 'draw', null),
                ($1, 302, 905, 906, 'won', 906)`,
        [CHAT],
      );
      await db.query(
        `insert into uhm_duels (chat_id, message_id, status, challenger_id, opponent_id, winner_id)
         values ($1, 400, 'won', 907, 908, 907)`,
        [CHAT],
      );
      assert(await one(db, "select public.uhm_ai_sticker_loss_due()"));
      const l = await one(db, "select public.uhm_ai_sticker_losses(10)");
      assertEquals(
        l.map((x: any) => `${x.kind}:${x.loser}:${x.message_id}`).sort(),
        ["dooz:902:300", "dooz:905:302", "duel:908:400"],
      );
      assertEquals(await one(db, "select public.uhm_ai_sticker_losses(10)"), []);
      assertEquals(await one(db, "select public.uhm_ai_sticker_loss_due()"), false);
      // a loss sticker: once per group in 3 minutes
      await ready(db, "LOSE1", "lose");
      await ready(db, "LOSE2", "lose");
      await one(db, "select public.uhm_ai_profile_set(902, 'x', '', '', 1, 1)");
      await one(db, "select public.uhm_ai_profile_set(905, 'y', '', '', 1, 1)");
      assert(await pick(db, 902, "lose", "loss"));
      await db.exec("update uhm_ai_sticker_log set created_at = now() - interval '1 minute'");
      assertEquals(await pick(db, 905, "lose", "loss"), null);
      // switched off: no game is even looked at
      await db.exec("update uhm_ai_settings set sticker_loss = false");
      await db.query(
        `insert into uhm_dooz_games (chat_id, message_id, x_user_id, o_user_id, status, winner_id)
         values ($1, 303, 909, 910, 'won', 909)`,
        [CHAT],
      );
      assertEquals(await one(db, "select public.uhm_ai_sticker_loss_due()"), false);
      assertEquals(await one(db, "select public.uhm_ai_sticker_losses(10)"), []);
      await db.exec("update uhm_ai_settings set sticker_loss = true");
    });

    await t.step("settings, cleanup and grants", async () => {
      await one(db, "select public.uhm_ai_sticker_settings('spicy', false, null)");
      const v = await one(db, "select public.uhm_ai_sticker_view()");
      assertEquals(v.settings, { enabled: true, mode: "spicy", learn: false, loss: true });
      await one(db, "select public.uhm_ai_sticker_settings('bogus')");
      assertEquals((await one(db, "select public.uhm_ai_sticker_view()")).settings.mode, "spicy");
      await one(db, "select public.uhm_ai_maintain()");
      const anon = await one(
        db,
        `select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_sticker%'
           and has_function_privilege('anon', p.oid, 'execute')`,
      );
      assertEquals(anon, 0);
      const svc = await one(
        db,
        `select bool_and(has_function_privilege('service_role', p.oid, 'execute')) from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_%'`,
      );
      assertEquals(svc, true);
    });
    await db.close();
  },
});
