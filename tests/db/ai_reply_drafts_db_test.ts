// Runs the «✍️ پیش‌نویس از جواب ادمین» migration on top of the assistant / knowledge / auto-answer
// migrations on a real PostgreSQL (PGlite): due test, claiming with the thread, marks, caps, panel view.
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
].map(read);
const CHAT = -1005551112222;
const OWNER = 7001;
const ASKER = 501;

const SETUP = `
${
  ["anon", "authenticated", "service_role"].map((r) =>
    `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).join("\n")
}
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
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

let update = 1000;
function say(db: PGlite, id: number, user: number, text: string, ago: number, extra: Record<string, unknown> = {}) {
  return one(db, "select public.uhm_dash_record($1, $2::jsonb)", [
    update++,
    JSON.stringify({
      message_id: id,
      date: Math.floor(Date.now() / 1000) - ago,
      chat: { id: CHAT, type: "supergroup", title: "UHM Chat" },
      from: { id: user, is_bot: false, first_name: "U" + user },
      text,
      ...extra,
    }),
  ]);
}
const replyTo = (id: number, user: number) => ({ reply_to_message: { message_id: id, from: { id: user } } });
/** The bot looked at the question `ago` seconds ago and stayed silent with `outcome`. */
const silent = (db: PGlite, id: number, ago: number, outcome = "unsure") =>
  db.query(
    `update public.uhm_ai_auto_queue set state = 'done', level = 'owner', outcome = $3,
       created_at = now() - make_interval(secs => $2) where chat_id = ${CHAT} and message_id = $1`,
    [id, ago, outcome],
  );

Deno.test({
  name: "ai reply-drafts migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of MIGRATIONS) await db.exec(m);
    await db.exec(`update public.uhm_ai_settings set kb_chat = ${CHAT}, kb_enabled = true`);

    await t.step("defaults: on, 10 a day; the panel view shows them", async () => {
      const v = await one(db, "select public.uhm_ai_auto_view()");
      assertEquals([v.settings.learn, v.settings.learn_daily, v.drafts], [true, 10, 0]);
      assertEquals(await one(db, "select public.uhm_ai_learn_room()"), 5);
      assertEquals(await one(db, "select public.uhm_ai_learn_due()"), false);
    });

    await t.step("one setting changed in the panel keeps all the others (null ≠ minimum)", async () => {
      const before = (await one(db, "select public.uhm_ai_auto_view()")).settings;
      await db.exec("select public.uhm_ai_auto_settings_update(p_quick => false)");
      await db.exec("select public.uhm_ai_kb_settings_update(p_auto => false)");
      await db.exec("select public.uhm_ai_learn_settings_update(p_on => true)");
      const after = (await one(db, "select public.uhm_ai_auto_view()")).settings;
      assertEquals({ ...after, quick: true }, before);
      const kb = await one(db, "select to_jsonb(s) from public.uhm_ai_settings s");
      assertEquals([kb.kb_interval_min, kb.kb_idle_min, kb.kb_daily_calls, kb.kb_auto_approve], [60, 10, 40, false]);
      await db.exec("select public.uhm_ai_auto_settings_update(p_delay => 9999, p_gap => -3)");
      const c = (await one(db, "select public.uhm_ai_auto_view()")).settings;
      assertEquals([c.delay, c.gap, c.hour, c.daily], [600, 0, 15, 60]);
      await db.exec("select public.uhm_ai_auto_settings_update(p_quick => true, p_delay => 60, p_gap => 5)");
    });

    await t.step("a silent question with an admin reply is claimed with its thread", async () => {
      await say(db, 10, ASKER, "داداش پک رو نصب کردم ماشینا سیاه شدن چیکار کنم؟", 1800);
      await say(
        db,
        11,
        OWNER,
        "از تنظیمات CM برو تو Custom Shaders Patch و Smart Mirror رو خاموش کن",
        1700,
        replyTo(10, ASKER),
      );
      await say(db, 12, OWNER, "بعد بازی رو یه بار ریست کن", 1680);
      await say(db, 13, ASKER, "مرسی درست شد", 1500, replyTo(11, OWNER));
      await say(db, 14, 777, "کسی آنلاین هست؟", 1400);
      await silent(db, 10, 1800);
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), true);
      const r = await one(db, "select public.uhm_ai_learn_take(5)");
      assertEquals(r.room, 5);
      assertEquals(r.items.length, 1);
      const it = r.items[0];
      assertEquals([it.message_id, it.user_id, it.outcome], [10, ASKER, "unsure"]);
      assertEquals(it.thread.map((x: any) => [x.message_id, x.direct]), [[11, true], [12, false], [13, false]]);
      assert(it.thread[0].body.includes("Smart Mirror"));
      // claimed: not again for 15 minutes
      assertEquals(await one(db, "select public.uhm_ai_learn_due()"), false);
      assertEquals((await one(db, "select public.uhm_ai_learn_take(5)")).items.length, 0);
    });

    await t.step("too fresh, too old, answered by the bot or never replied → not due", async () => {
      await say(db, 20, ASKER, "لایت پچ کجاست؟", 120);
      await say(db, 21, OWNER, "کانال رو ببین", 100, replyTo(20, ASKER));
      await silent(db, 20, 120); // 2 minutes: the admin may still be typing
      await say(db, 30, ASKER, "چرا بازی کرش میکنه", 3 * 3600);
      await say(db, 31, OWNER, "لاگ رو بفرست", 3 * 3600 - 60, replyTo(30, ASKER));
      await silent(db, 30, 3 * 3600);
      await say(db, 40, ASKER, "فرمون شناخته نمیشه چرا", 1800);
      await say(db, 41, OWNER, "از تنظیمات کنترل دوباره بایندش کن", 1700, replyTo(40, ASKER));
      await silent(db, 40, 1800, "answer");
      await say(db, 50, ASKER, "کسی میدونه چرا لگ میزنه", 1800);
      await silent(db, 50, 1800);
      assertEquals(await one(db, "select public.uhm_ai_learn_due()"), false);
    });

    await t.step("marks: a draft counts towards the day; 'checked' items come back after 15 minutes", async () => {
      const id = await one(db, `select id from public.uhm_ai_auto_queue where chat_id = ${CHAT} and message_id = 10`);
      await db.query(`update public.uhm_ai_auto_queue set learn_at = now() - interval '16 minutes' where id = $1`, [
        id,
      ]);
      assertEquals(await one(db, "select public.uhm_ai_learn_due()"), true);
      await db.query("select public.uhm_ai_learn_done($1, 'draft', null, 77)", [id]);
      const q = await one(db, "select to_jsonb(q) from public.uhm_ai_auto_queue q where id = $1", [id]);
      assertEquals([q.learn_state, q.learn_card], ["draft", 77]);
      assertEquals(await one(db, "select n from public.uhm_ai_usage where scope = 'learn_draft'"), 1);
      assertEquals(await one(db, "select public.uhm_ai_learn_due()"), false);
      let bad = "";
      await db.query("select public.uhm_ai_learn_done($1, 'nope')", [id]).catch((e) => bad = String(e));
      assert(bad.includes("bad learn state"));
    });

    await t.step("limits: the daily cap and the review backlog (5 drafts) stop new drafts", async () => {
      await db.exec("select public.uhm_ai_learn_settings_update(null, 1)");
      assertEquals(await one(db, "select public.uhm_ai_learn_room()"), 0);
      await db.exec("select public.uhm_ai_learn_settings_update(null, 99)");
      assertEquals((await one(db, "select public.uhm_ai_auto_view()")).settings.learn_daily, 50);
      for (let i = 0; i < 5; i++) {
        await db.query(
          `select public.uhm_ai_kb_card_add($1, $2, $3, 'سایر', '', 'a', 'b', '[]'::jsonb, 'reply', 'pending', 70, $4)`,
          [CHAT, `مشکل ${i}`, `راه‌حل شماره ${i} برای تست`, OWNER],
        );
      }
      assertEquals((await one(db, "select public.uhm_ai_auto_view()")).drafts, 5);
      assertEquals(await one(db, "select public.uhm_ai_learn_room()"), 0);
      assertEquals((await one(db, "select public.uhm_ai_learn_take(5)")).items, []);
      await db.exec("select public.uhm_ai_learn_settings_update(false)");
      await db.exec("update public.uhm_ai_kb_cards set status = 'approved' where source = 'reply'");
      assertEquals(await one(db, "select public.uhm_ai_learn_room()"), 0);
      await db.exec("select public.uhm_ai_learn_settings_update(true)");
      assertEquals(await one(db, "select public.uhm_ai_learn_room()"), 5);
    });
  },
});
