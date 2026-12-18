// Runs the «member insight / triage / unanswered cards / health / weekly report / group helpers»
// migration on top of the earlier assistant migrations on a real PostgreSQL (PGlite): the scanner
// takes members in chunks (first scans first, never an opted-out member, the lease), the setup a
// member typed wins, «فراموشم کن» clears it and stops the scanner, the triage examples, the
// unanswered questions with who / where / photo and the one-time clean-up, the health check
// (told only on a change), stuck deletions dropped, the weekly report once, the welcome once.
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
  /_uhm_ai_reserve_stream\.sql$/,
].map(read);
const MIGRATION = read(/_uhm_ai_insight_triage\.sql$/);
const WEEKLY_CLEAN = read(/_uhm_ai_weekly_clean\.sql$/);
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
create table public.uhm_group_cleanup (chat_id bigint not null check(chat_id<0), message_id bigint not null,
  kind text not null, sent_at timestamptz not null, due_at timestamptz not null, state text not null default 'pending'
  check(state in ('pending','done','dead')), attempts integer not null default 0, next_at timestamptz not null,
  lease_id uuid, lease_until timestamptz, last_error text, updated_at timestamptz not null default now(),
  primary key(chat_id,message_id));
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

const H = (n: number) => n.toString(16).repeat(64).slice(0, 64);
let upd = 1;
const say = (db: PGlite, user: number, text: string, minutesAgo: number, type = "text", chat = CHAT) =>
  db.query(
    `insert into uhm_group_activity_messages (update_id, chat_id, message_id, user_id, user_name, message_type,
       message_text, sent_at, received_at)
     values ($1, $6, $1, $2, $7, $3, $4, now() - make_interval(mins => $5), now() - make_interval(mins => $5))`,
    [upd++, user, type, text, minutesAgo, chat, `U${user}`],
  );

Deno.test({
  name: "ai member insight / triage / unanswered / health / weekly migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of BEFORE) await db.exec(m);

    // ── live-like data before the migration ──
    for (let i = 0; i < 30; i++) await say(db, 101, `پیام شماره ${i} ` + "x".repeat(300), 600 - i);
    for (let i = 0; i < 6; i++) await say(db, 102, `سلام بچه ها ${i}`, 300 - i);
    for (let i = 0; i < 3; i++) await say(db, 103, `خوبی ${i}`, 200 - i);
    await say(db, 104, "/start", 50);
    await say(db, 104, "a", 49);
    await say(db, 102, "photo", 40, "photo");
    await db.query(
      `insert into uhm_ai_kb_unanswered (qhash, question, chat_id) values ($2, 'کسشر چرا میگم', $1),
      ($3, 'گیم لگ میزنه با فرمون چیکار کنم', $1)`,
      [CHAT, H(1), H(2)],
    );
    await db.query(
      `insert into uhm_group_cleanup (chat_id, message_id, kind, sent_at, due_at, next_at)
       values ($1, 1, 'bot', now() - interval '3 days', now() - interval '3 days', now()),
              ($1, 2, 'bot', now() - interval '1 hour', now(), now())`,
      [CHAT],
    );

    await db.exec(MIGRATION);
    await db.exec(WEEKLY_CLEAN);

    await t.step("stuck deletions older than 47 hours are dropped", async () => {
      assertEquals(await one(db, `select state from uhm_group_cleanup where message_id = 1`), "dead");
      assertEquals(await one(db, `select state from uhm_group_cleanup where message_id = 2`), "pending");
    });

    await t.step("the scanner: who is due, chunks, the lease", async () => {
      const pend = (await db.query<any>(`select * from uhm_ai_insight_pending() order by user_id`)).rows;
      assertEquals(pend.map((r: any) => Number(r.user_id)), [101, 102]);
      assert(await one(db, `select uhm_ai_insight_due()`));
      assert(await one(db, `select uhm_ai_has_work()`));
      const took = await one(db, `select uhm_ai_insight_take(1)`);
      assertEquals(took.length, 1);
      assertEquals(Number(took[0].user_id), 101);
      assert(took[0].more, "30 × 320 chars do not fit one chunk");
      assert(took[0].messages.length >= 15 && took[0].messages.length < 30, String(took[0].messages.length));
      assertEquals(took[0].prev.summary, "");
      // leased: the next take gets the other member
      const next = await one(db, `select uhm_ai_insight_take(2)`);
      assertEquals(next.map((x: any) => Number(x.user_id)), [102]);
      assertEquals(next[0].messages.length, 6, "the photo is not read");
      await db.query(
        `select uhm_ai_insight_save(101, 'Ali', '{"gpu":"RTX 3060"}', '{"tone":"شوخ"}', '[]', 'خلاصه', $1, $2, true)`,
        [took[0].until, took[0].messages.length],
      );
      await db.query(
        `select uhm_ai_insight_save(102, 'Reza', '{"gpu":"rtx-3060"}', '{}', '[]', 'سلام‌کن', $1, 6, false)`,
        [next[0].until],
      );
      // 101 has a chunk left → due again at once; 102 is done
      const p2 = (await db.query<any>(`select user_id from uhm_ai_insight_pending()`)).rows.map((r: any) =>
        Number(r.user_id)
      );
      assertEquals(p2, [101]);
      const rest = await one(db, `select uhm_ai_insight_take(3)`);
      assertEquals(rest[0].prev.setup.gpu, "RTX 3060");
      assertEquals(rest[0].messages.length + took[0].messages.length, 30);
      assert(!rest[0].more);
      await db.query(
        `select uhm_ai_insight_save(101, 'Ali', '{"gpu":"RTX 3060","wheel":"G29"}', '{"tone":"شوخ"}', '[]', 'خلاصه ۲', $1, $2, false)`,
        [rest[0].until, rest[0].messages.length],
      );
      assertEquals(await one(db, `select msgs_used from uhm_ai_member_insight where user_id = 101`), 30);
      assertEquals((await db.query(`select * from uhm_ai_insight_pending()`)).rows.length, 0);
      assertEquals(await one(db, `select uhm_ai_insight_same(101)`), 1, "rtx-3060 = RTX 3060");
    });

    await t.step("a failed analysis rests the member; five failures stop", async () => {
      for (let i = 0; i < 5; i++) await say(db, 103, `باز هم ${i}`, 10 - i);
      assertEquals((await db.query(`select * from uhm_ai_insight_pending()`)).rows.length, 1);
      await one(db, `select uhm_ai_insight_take(1)`);
      await db.query(`select uhm_ai_insight_fail(103)`);
      assertEquals((await db.query(`select * from uhm_ai_insight_pending()`)).rows.length, 0);
    });

    await t.step("memory_get carries the insight; /mysetup wins; forget stops the scanner", async () => {
      const m = await one(db, `select uhm_ai_memory_get(101)`);
      assertEquals(m.insight.setup.wheel, "G29");
      assertEquals(m.nick, null);
      await db.query(
        `select uhm_ai_insight_self(101, 'Ali', 'rx 6600 و فرمون t300', '{"gpu":"RX 6600","wheel":"T300"}')`,
      );
      const s = await one(db, `select uhm_ai_insight_get(101)`);
      assertEquals(s.setup.gpu, "RX 6600");
      assertEquals(s.self_setup, "rx 6600 و فرمون t300");
      assertEquals(await one(db, `select uhm_ai_insight_same(101)`), 0);
      assert(await one(db, `select uhm_ai_insight_clear_setup(101)`));
      assertEquals((await one(db, `select uhm_ai_insight_get(101)`)).setup, {});
      assert(await one(db, `select uhm_ai_memory_forget(101)`));
      assertEquals(await one(db, `select uhm_ai_insight_get(101)`), null);
      assertEquals(await one(db, `select uhm_ai_memory_get(101)`), null);
      for (let i = 0; i < 40; i++) await say(db, 101, `rtx ${i}`, 5);
      assertEquals(
        (await db.query(`select * from uhm_ai_insight_pending() where user_id = 101`)).rows.length,
        0,
        "opted out",
      );
      assert(!(await one(db, `select uhm_ai_memory_forget(101)`)), "nothing more to forget");
      // a member who types /mysetup again opts back in
      await db.query(`select uhm_ai_insight_self(101, 'Ali', 'gtx 1650', '{"gpu":"GTX 1650"}')`);
      assertEquals((await one(db, `select uhm_ai_insight_get(101)`)).setup.gpu, "GTX 1650");
      const list = await one(db, `select uhm_ai_insight_list(0, 8)`);
      assertEquals(Number(list.members), 3, "commands and one-letter messages do not count");
      assert(Number(list.done) >= 1);
      assert(await one(db, `select uhm_ai_insight_admin_get(102)`));
    });

    await t.step("triage examples", async () => {
      await db.query(`select uhm_ai_triage_example_add('تا ساعت چند بیداری داداش', 'not_problem', 7)`);
      await db.query(`select uhm_ai_triage_example_add('تا ساعت چند بیداری داداش', 'not_problem', 8)`);
      await db.query(`select uhm_ai_triage_example_add('x', 'problem', 8)`);
      const ex = await one(db, `select uhm_ai_triage_examples(10)`);
      assertEquals(ex.length, 1);
      assertEquals(ex[0].label, "not_problem");
    });

    await t.step("unanswered: who / where / photo, dedupe, list, draft, clean-up", async () => {
      assertEquals(await one(db, `select (uhm_ai_kb_unanswered_list(0, 6))->>'dirty'`), "2");
      assert(await one(db, `select uhm_ai_unanswered_dirty_due()`));
      const id = await one(
        db,
        `select uhm_ai_kb_unanswered_add($2, 'بازی کرش میکنه', $1, 55, 101, 'Ali', 'بچه ها بازی کرش میکنه', 'F1', 'ارور dx11', true)`,
        [CHAT, H(3)],
      );
      const again = await one(
        db,
        `select uhm_ai_kb_unanswered_add($2, 'بازی کرش میکنه', $1, 77, 102, 'Reza', null, null, null, true)`,
        [CHAT, H(3)],
      );
      assertEquals(again, id);
      let g = await one(db, `select uhm_ai_kb_unanswered_get($1)`, [id]);
      assertEquals(g.asks, 2);
      assertEquals(Number(g.message_id), 77);
      assertEquals(g.user_name, "Reza");
      assertEquals(g.photo_file, "F1");
      assertEquals(g.raw, "بچه ها بازی کرش میکنه");
      assertEquals(g.position, 0);
      await db.query(`select uhm_ai_kb_unanswered_bump($1, $2, 88, 103, 'Sara')`, [id, CHAT]);
      g = await one(db, `select uhm_ai_kb_unanswered_get($1)`, [id]);
      assertEquals(g.asks, 3);
      assertEquals(g.user_name, "Sara");
      await db.query(`select uhm_ai_kb_unanswered_draft($1, 'اول کش رو پاک کن')`, [id]);
      const list = await one(db, `select uhm_ai_kb_unanswered_list(0, 6)`);
      assertEquals(list.total, 3);
      assertEquals(list.items[0].draft, true);
      assertEquals(Number(await one(db, `select uhm_ai_kb_unanswered_at(0)`)), Number(id));
      const dirty = await one(db, `select uhm_ai_kb_unanswered_dirty(4)`);
      assertEquals(dirty.length, 2);
      await db.query(`select uhm_ai_kb_unanswered_drop($1)`, [dirty[0].id]);
      await db.query(`select uhm_ai_kb_unanswered_fix($1, 'لگ بازی با فرمون', null)`, [dirty[1].id]);
      g = await one(db, `select uhm_ai_kb_unanswered_get($1)`, [dirty[1].id]);
      assertEquals(g.question, "لگ بازی با فرمون");
      assertEquals(g.raw, "گیم لگ میزنه با فرمون چیکار کنم");
      assert(!(await one(db, `select uhm_ai_unanswered_dirty_due()`)));
      assertEquals((await one(db, `select uhm_ai_kb_unanswered_recent(10)`)).length, 2);
    });

    await t.step("health: due, told only on a change, the status view", async () => {
      assert(await one(db, `select uhm_ai_health_due()`));
      assertEquals(await one(db, `select uhm_ai_health_chats()`), [CHAT]);
      let r = await one(db, `select uhm_ai_health_put($1, 'G', 'administrator', true, true, true)`, [CHAT]);
      assertEquals(r.changed, false);
      assert(!(await one(db, `select uhm_ai_health_due()`)));
      r = await one(db, `select uhm_ai_health_put($1, 'G', 'restricted', false, false, false)`, [CHAT]);
      assertEquals(r.changed, true);
      assertEquals(r.was, true);
      r = await one(db, `select uhm_ai_health_put($1, 'G', 'member', false, false, false)`, [CHAT]);
      assertEquals(r.changed, false);
      r = await one(db, `select uhm_ai_health_put(-100777, 'New', 'member', false, false, false)`);
      assertEquals(r.changed, true, "a new group that is not ok");
      const v = await one(db, `select uhm_ai_health_view()`);
      assertEquals(v.chats.length, 2);
      assertEquals(v.chats[0].ok, false);
      assertEquals(Number(v.stuck_cleanup), 0);
    });

    await t.step("weekly report once, stats", async () => {
      const key = await one(db, `select uhm_ai_week_key()`);
      assert(/^weekly:\d{4}-\d{2}$/.test(key));
      assert(await one(db, `select uhm_ai_once_claim($1)`, [key]));
      assert(!(await one(db, `select uhm_ai_once_claim($1)`, [key])));
      assert(!(await one(db, `select uhm_ai_weekly_due()`)));
      const s = await one(db, `select uhm_ai_weekly_stats()`);
      assert(Number(s.msgs) > 40);
      assertEquals(s.unanswered_open, 2);
      const cleanLines = (await db.query<any>(`select question from uhm_ai_kb_unanswered where cleaned`)).rows
        .map((r) => r.question);
      assert(
        s.top_unanswered.every((u: any) => cleanLines.includes(u.question)),
        "only cleaned questions in the report",
      );
    });

    await t.step("welcome once, rate limits, recent messages, faq", async () => {
      assert(await one(db, `select uhm_ai_welcome_claim($1, 501)`, [CHAT]));
      assert(!(await one(db, `select uhm_ai_welcome_claim($1, 501)`, [CHAT])));
      assert(await one(db, `select uhm_ai_welcome_claim($1, 502)`, [CHAT]));
      assert(await one(db, `select uhm_ai_welcome_claim($1, 503)`, [CHAT]));
      assert(!(await one(db, `select uhm_ai_welcome_claim($1, 504)`, [CHAT])), "a join wave");
      await one(db, `select uhm_ai_extra_set(null, null, false)`);
      assert(!(await one(db, `select uhm_ai_welcome_claim(-1009, 505)`)));
      assertEquals(await one(db, `select uhm_ai_extra_view()`), { insight: true, triage: true, welcome: false });
      assert(await one(db, `select uhm_ai_rate_claim('sum:1', 600)`));
      assert(!(await one(db, `select uhm_ai_rate_claim('sum:1', 600)`)));
      const recent = await one(db, `select uhm_ai_group_recent($1, 60, 50)`, [CHAT]);
      assert(recent.length > 0 && recent.length <= 50);
      assert(recent.every((m: any) => !m.t.startsWith("/")));
      assertEquals(await one(db, `select uhm_ai_faq_list(10)`), []);
      await db.exec(`insert into uhm_ai_kb_cards (problem, solution, source, status, hits) values
        ('فرمون برعکس', 'Invert رو بزن', 'admin', 'approved', 9),
        ('لگ', 'گرافیک رو کم کن', 'admin', 'approved', 3),
        ('رد شده', 'x', 'auto', 'rejected', 50)`);
      const faq = await one(db, `select uhm_ai_faq_list(10)`);
      assertEquals(faq.map((x: any) => [x.problem, x.hits]), [["فرمون برعکس", 9], ["لگ", 3]]);
      const card = await one(db, `select uhm_ai_faq_card($1)`, [faq[0].id]);
      assertEquals([card.solution, card.photos], ["Invert رو بزن", []]);
      const rejected = (await db.query<any>(`select id from uhm_ai_kb_cards where status = 'rejected'`)).rows[0].id;
      assertEquals(await one(db, `select uhm_ai_faq_card($1)`, [rejected]), null, "only approved cards");
    });

    await t.step("same setup list, member name, the auto item and its retraction", async () => {
      await db.query(`select uhm_ai_insight_self(601, 'Mina', 'rtx 3060', '{"gpu":"RTX 3060","wheel":"G29"}')`);
      await db.query(`select uhm_ai_insight_self(602, 'Reza', 'RTX-3060', '{"gpu":"RTX-3060"}')`);
      await db.query(`select uhm_ai_insight_self(603, 'Sara', 'gtx 1650', '{"gpu":"GTX 1650"}')`);
      const same = await one(db, `select uhm_ai_insight_same_list(601, 12)`);
      const ids = same.people.map((x: any) => Number(x.user_id));
      assertEquals(same.gpu, "RTX 3060");
      assert(ids.includes(602) && !ids.includes(601) && !ids.includes(603), JSON.stringify(ids));
      assertEquals(await one(db, `select uhm_ai_insight_same(602)`), ids.length, "same card, other spelling");
      assertEquals((await one(db, `select uhm_ai_insight_same_list(999, 12)`)).people, [], "no setup → nobody");
      await db.query(`select uhm_ai_insight_rescan(601)`);
      await say(db, 611, "سلام بچه‌ها", 1);
      assert(await one(db, `select uhm_ai_member_name($1, 611)`, [CHAT]));
      assertEquals(await one(db, `select uhm_ai_member_name($1, 99999)`, [CHAT]), null);
      const q = (await db.query<any>(
        `insert into uhm_ai_auto_queue (chat_id, message_id, user_id, body, state, outcome, answer_id, answer, cards)
         values ($1, 9001, 611, 'لگ میشم', 'done', 'answer', 9002, 'گرافیک رو کم کن', '{2}') returning id`,
        [CHAT],
      )).rows[0].id;
      const it = await one(db, `select uhm_ai_auto_item($1)`, [q]);
      assertEquals([it.body, Number(it.answer_id), it.outcome], ["لگ میشم", 9002, "answer"]);
      await db.query(`select uhm_ai_auto_retract($1)`, [q]);
      assertEquals((await one(db, `select uhm_ai_auto_item($1)`, [q])).outcome, "triage_admin");
    });

    await t.step("only service_role runs the new functions", async () => {
      const bad = await one(
        db,
        `select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_%' and has_function_privilege('anon', p.oid, 'execute')`,
      );
      assertEquals(Number(bad), 0);
    });
    await db.close();
  },
});
