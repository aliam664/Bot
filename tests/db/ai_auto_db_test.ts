// Runs the automatic-answers migration on top of the assistant / knowledge migrations on a
// real PostgreSQL (PGlite): capture → queue, wait / context / limits, ready answers, votes.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { assert, assertEquals } from "../support/assert.ts";
import { askSignal, quickGate, quickTopic } from "../../supabase/functions/uhm-ai-assistant/auto_signal.ts";
import { ASKS, CHATTER, NOT_PACK, PACK_ASKS } from "../unit/ai_auto_samples.ts";

const root = new URL("../../", import.meta.url);
const read = (suffix: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) =>
    suffix.test(n)
  )!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const BASE = read(/_uhm_ai_assistant\.sql$/);
const KB = read(/_uhm_ai_knowledge\.sql$/);
const V2 = read(/_uhm_ai_knowledge_semantic\.sql$/);
const AUTO = read(/_uhm_ai_auto_answer\.sql$/);
const CHAT = -1005551112222;
const OWNER = 7001;
const BOT = 9000;

const SETUP = `
${
  ["anon", "authenticated", "service_role"].map((r) =>
    `DO $$ BEGIN CREATE ROLE ${r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).join("\n")
}
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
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
/** A group message through the real dashboard record (→ uhm_ai_kb_capture). */
function say(db: PGlite, id: number, user: number, text: string, extra: Record<string, unknown> = {}, ago = 0) {
  return one(db, "select public.uhm_dash_record($1, $2::jsonb)", [
    update++,
    JSON.stringify({
      message_id: id,
      date: Math.floor(Date.now() / 1000) - ago,
      chat: { id: CHAT, type: "supergroup", title: "UHM Chat" },
      from: { id: user, is_bot: user === BOT, first_name: "U" + user },
      text,
      ...extra,
    }),
  ]);
}
const replyTo = (id: number, user: number) => ({ reply_to_message: { message_id: id, from: { id: user } } });
const queued = (db: PGlite, id: number) =>
  one(db, "select to_jsonb(q) from public.uhm_ai_auto_queue q where chat_id = $1 and message_id = $2", [CHAT, id]);
Deno.test({
  name: "ai auto-answer migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    await db.exec(BASE);
    await db.exec(KB);
    await db.exec(V2);
    await db.exec(AUTO);
    await db.exec(`update public.uhm_ai_settings set kb_chat = ${CHAT}, kb_enabled = true`);

    await t.step("defaults: both levels on, ready answers on, 60 s, strict, 5 min / 15 an hour", async () => {
      const v = await one(db, "select public.uhm_ai_auto_view()");
      assertEquals(v.settings, {
        enabled: true,
        chat: CHAT,
        kb: true,
        owner: "on",
        plain: "on",
        quick: true,
        delay: 60,
        strict: "strict",
        gap: 5,
        hour: 15,
        daily: 60,
      });
      assertEquals(v.topics.map((x: any) => x.title), ["مود ترافیک", "پک گرافیکی", "لایت‌پچ (CSP)", "Pure"]);
      const q = await one(db, "select public.uhm_ai_quick_list()");
      assertEquals([q.chat, q.on, q.items.length], [CHAT, true, 4]);
      assert(q.items[1].answer.includes("t.me/UhmChannel009/28"));
      assert(q.items[1].exclude.includes("پک ماشین"));
    });

    await t.step("the seeded ready answers on real messages", async () => {
      const items = (await one(db, "select public.uhm_ai_quick_list()")).items;
      for (const [text, slug] of PACK_ASKS) assertEquals(quickTopic(text, items)?.slug ?? null, slug, text);
      for (const text of NOT_PACK) assertEquals(quickTopic(text, items)?.slug ?? null, null, text);
    });

    await t.step("the SQL signal never misses what the function accepts", async () => {
      for (const s of [...ASKS, ...PACK_ASKS.map((p) => p[0]), ...NOT_PACK, ...CHATTER]) {
        if (!askSignal(s) && quickGate(s) !== null) continue;
        assert(await one(db, "select public.uhm_ai_auto_signal($1)", [s]), `SQL signal misses: ${s}`);
      }
      assertEquals(await one(db, "select public.uhm_ai_auto_signal($1)", ["آره"]), false);
      assertEquals(await one(db, "select public.uhm_ai_auto_signal($1)", ["دمت گرم"]), false);
    });

    await t.step("capture queues possible questions with reply info; chatter / bots / commands not", async () => {
      await say(db, 1, OWNER, "سلام بچه‌ها، آپدیت جدید اومد", {}, 900);
      await say(db, 2, 501, "داش لایت پچ رو از کجا دانلود کنم؟", replyTo(1, OWNER));
      await say(db, 3, 502, "آره");
      await say(db, 4, BOT, "پک بده");
      await say(db, 5, 503, "/learn چرا ارور میده");
      await say(db, 6, 504, "", { text: undefined, caption: "این ارور رو میده چیکار کنم", photo: [{ file_id: "F" }] });
      const q2 = await queued(db, 2);
      assertEquals([q2.user_id, q2.reply_to, q2.reply_user, q2.state], [501, 1, OWNER, "new"]);
      assertEquals(await queued(db, 3), undefined);
      assertEquals(await queued(db, 4), undefined);
      assertEquals(await queued(db, 5), undefined);
      assertEquals((await queued(db, 6)).body, "این ارور رو میده چیکار کنم");
      assertEquals(await one(db, "select reply_user::int from public.uhm_ai_kb_inbox where message_id = 2"), OWNER);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_kb_inbox"), 4);
    });

    await t.step("other groups and switched-off levels are not queued; learning off still queues", async () => {
      await one(db, "select public.uhm_ai_kb_capture($1::jsonb)", [JSON.stringify({
        message_id: 7,
        chat: { id: -1009, type: "supergroup" },
        from: { id: 505 },
        text: "پک بده",
      })]);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_auto_queue where chat_id = -1009"), 0);
      await db.exec("update public.uhm_ai_settings set kb_enabled = false");
      await say(db, 8, 506, "لینک پک گرافیکی رو بدید");
      assert(await queued(db, 8));
      await db.exec("update public.uhm_ai_settings set auto_owner = 'off', auto_plain = 'off', auto_quick = false");
      await say(db, 9, 507, "مشکل دارم با بازی");
      assertEquals(await queued(db, 9), undefined);
      await db.exec(
        "update public.uhm_ai_settings set kb_enabled = true, auto_owner = 'on', auto_plain = 'on', auto_quick = true",
      );
    });

    await t.step("take: due items once (lease), with the settings; stale ones dropped", async () => {
      assert(await one(db, "select public.uhm_ai_auto_due()"));
      const r = await one(db, "select public.uhm_ai_auto_take(10)");
      assertEquals(r.settings.delay, 60);
      assertEquals(r.items.map((x: any) => x.message_id), [2, 6, 8]);
      assertEquals((await one(db, "select public.uhm_ai_auto_take(10)")).items, []);
      assertEquals(await one(db, "select public.uhm_ai_auto_due()"), false);
      await say(db, 10, 508, "چرا بازی کرش میکنه؟");
      await db.query(
        "update public.uhm_ai_auto_queue set created_at = now() - interval '20 minutes' where message_id = 10",
      );
      assertEquals((await one(db, "select public.uhm_ai_auto_take(10)")).items, []);
      assertEquals((await queued(db, 10)).outcome, "stale");
    });

    await t.step("wait → due later; finish counts the outcome once", async () => {
      const id = (await queued(db, 2)).id;
      await one(db, "select public.uhm_ai_auto_wait($1, 'owner', 60)", [id]);
      const q = await queued(db, 2);
      assertEquals([q.state, q.level, q.lease_until], ["wait", "owner", null]);
      assert(Date.parse(q.due_at) > Date.now() + 50_000);
      assertEquals(await one(db, "select public.uhm_ai_auto_due()"), false);
      const q6 = (await queued(db, 6)).id;
      await one(db, "select public.uhm_ai_auto_finish($1, 'skip', 'unsure', 'plain', null, null, null, null, 0.7)", [
        q6,
      ]);
      await one(db, "select public.uhm_ai_auto_finish($1, 'done', 'answer')", [q6]); // already final: ignored
      const f = await queued(db, 6);
      assertEquals([f.state, f.outcome, Math.round(f.sim * 100)], ["skip", "unsure", 70]);
      assertEquals(await one(db, "select n from public.uhm_ai_usage where scope = 'auto_unsure'"), 1);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_usage where scope = 'auto_answer'"), 0);
    });

    await t.step("context: parent, the asker's earlier lines, someone answered, the admin talking", async () => {
      await say(db, 20, 601, "داش یه مشکلی دارم", {}, 90);
      await say(db, 21, 601, "وقتی میرم تو بازی ارور directx میده چیکار کنم؟", replyTo(1, OWNER), 60);
      const id = (await queued(db, 21)).id;
      let c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [id, [OWNER]]);
      assertEquals(c.parent, { body: "سلام بچه‌ها، آپدیت جدید اومد", user_id: OWNER });
      assertEquals(c.earlier, ["داش یه مشکلی دارم"]);
      assertEquals([c.answered, c.talking, c.newer, c.asked_bot, c.helper_active], [false, false, false, false, false]);
      // another member answers by replying → answered
      await say(db, 22, 602, "دایرکت ایکس رو نصب کن", replyTo(21, 601));
      c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [id, [OWNER]]);
      assert(c.answered);

      // the admin replies to an earlier line of the asker → answered (and active right now)
      await say(db, 30, 603, "سلام", {}, 200);
      await say(db, 31, 603, "بازیم کرش میکنه چرا؟", {}, 30);
      const id31 = (await queued(db, 31)).id;
      await say(db, 32, OWNER, "چه کارت گرافیکی داری", replyTo(30, 603));
      c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [id31, [OWNER]]);
      assertEquals([c.answered, c.helper_active], [true, true]);

      // the admin was talking with the asker 5 minutes before → talking
      await say(db, 40, OWNER, "اون فایل رو ریختی؟", replyTo(39, 604), 300);
      await say(db, 41, 604, "آره ولی هنوز ارور میده چیکار کنم؟", {}, 10);
      c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [(await queued(db, 41)).id, [OWNER]]);
      assert(c.talking);
      c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [(await queued(db, 41)).id, []]);
      assertEquals(c.talking, false);

      // the asker writes again → the older item is merged into the newer one
      await say(db, 50, 605, "فرمون کار نمیکنه", {}, 20);
      await say(db, 51, 605, "لاجیتک g29 دارم چیکار کنم؟", {}, 5);
      c = await one(db, "select public.uhm_ai_auto_context($1, $2)", [(await queued(db, 50)).id, [OWNER]]);
      assert(c.newer);
    });

    await t.step("quota: per member gap, hour cap, daily cap", async () => {
      assertEquals(await one(db, "select public.uhm_ai_auto_quota($1, 700)", [CHAT]), { ok: true });
      await say(db, 60, 700, "چرا فرمونم برعکس میچرخه؟");
      await one(db, "select public.uhm_ai_auto_finish($1, 'done', 'answer', 'plain')", [(await queued(db, 60)).id]);
      assertEquals(await one(db, "select public.uhm_ai_auto_quota($1, 700)", [CHAT]), { ok: false, reason: "gap" });
      assertEquals(await one(db, "select public.uhm_ai_auto_quota($1, 701)", [CHAT]), { ok: true });
      await db.exec("update public.uhm_ai_settings set auto_hour_cap = 1");
      assertEquals(await one(db, "select public.uhm_ai_auto_quota($1, 701)", [CHAT]), { ok: false, reason: "hour" });
      await db.exec("update public.uhm_ai_settings set auto_hour_cap = 15, auto_daily = 1");
      assertEquals(await one(db, "select public.uhm_ai_auto_quota($1, 701)", [CHAT]), { ok: false, reason: "daily" });
      await db.exec("update public.uhm_ai_settings set auto_daily = 60");
    });

    await t.step(
      "ready answers: the first claim sends, then a link for 10 minutes, nothing for the same member",
      async () => {
        const pack = await one(db, "select id from public.uhm_ai_quick where slug = 'pack'");
        assertEquals(await one(db, "select public.uhm_ai_quick_claim($1, $2, 801)", [pack, CHAT]), {
          fresh: true,
          user_recent: false,
        });
        // a second request a moment later (the first not even sent yet) gets no second copy
        assertEquals((await one(db, "select public.uhm_ai_quick_claim($1, $2, 802)", [pack, CHAT])).fresh, false);
        await one(db, "select public.uhm_ai_quick_sent($1, $2, 333)", [pack, CHAT]);
        assertEquals(await one(db, "select public.uhm_ai_quick_claim($1, $2, 802)", [pack, CHAT]), {
          fresh: false,
          user_recent: false,
          last_message: 333,
        });
        await say(db, 70, 801, "پک بده");
        await one(db, "select public.uhm_ai_auto_finish($1, 'done', 'quick', 'quick', $2)", [
          (await queued(db, 70)).id,
          pack,
        ]);
        assertEquals(await one(db, "select public.uhm_ai_quick_claim($1, $2, 801)", [pack, CHAT]), {
          fresh: false,
          user_recent: true,
        });
        // after the cooldown: a full copy again
        await db.query("update public.uhm_ai_quick set last_at = now() - interval '11 minutes' where id = $1", [pack]);
        assertEquals((await one(db, "select public.uhm_ai_quick_claim($1, $2, 802)", [pack, CHAT])).fresh, true);
        assertEquals(await one(db, "select uses from public.uhm_ai_quick where id = $1", [pack]), 1);
      },
    );

    await t.step("ready answers: add / edit / delete from the panel", async () => {
      const t1 = await one(
        db,
        "select public.uhm_ai_quick_save(p_title => 'سیگنال', p_words => array['سیگنال','راهنما'], p_answer => 'کلید Q و E')",
      );
      assertEquals([t1.title, t1.words, t1.enabled, t1.cooldown_min], ["سیگنال", ["سیگنال", "راهنما"], true, 10]);
      const t2 = await one(
        db,
        "select public.uhm_ai_quick_save(p_id => $1, p_enabled => false, p_exclude => array['x'])",
        [
          t1.id,
        ],
      );
      assertEquals([t2.title, t2.enabled, t2.exclude, t2.answer], ["سیگنال", false, ["x"], "کلید Q و E"]);
      assertEquals(await one(db, "select public.uhm_ai_quick_delete($1)", [t1.id]), true);
      assertEquals(await one(db, "select public.uhm_ai_quick_get($1)", [t1.id]), null);
    });

    await t.step("votes: once per member; the first 👎 notifies once", async () => {
      await say(db, 80, 901, "رزولوشن بازی رو چطور عوض کنم؟");
      const id = (await queued(db, 80)).id;
      await one(
        db,
        "select public.uhm_ai_auto_finish($1, 'done', 'answer', 'plain', null, 444, 'از تنظیمات CM', $2::bigint[])",
        [
          id,
          [8],
        ],
      );
      const up = await one(db, "select public.uhm_ai_auto_vote($1, 901, 1)", [id]);
      assertEquals([up.ok, up.asker, up.notify, up.card], [true, true, false, 8]);
      assertEquals((await one(db, "select public.uhm_ai_auto_vote($1, 901, -1)", [id])).again, true);
      const d1 = await one(db, "select public.uhm_ai_auto_vote($1, 902, -1)", [id]);
      assertEquals([d1.notify, d1.body, d1.answer, d1.message_id], [
        true,
        "رزولوشن بازی رو چطور عوض کنم؟",
        "از تنظیمات CM",
        80,
      ]);
      assertEquals((await one(db, "select public.uhm_ai_auto_vote($1, 903, -1)", [id])).notify, false);
      const q = await queued(db, 80);
      assertEquals([q.up, q.down, q.notified], [1, 2, true]);
      const v = await one(db, "select public.uhm_ai_auto_view()");
      assertEquals([v.today.auto_up, v.today.auto_down, v.today.auto_answer], [1, 2, 2]);
      assert(v.recent.some((r: any) => r.body.startsWith("رزولوشن")));
    });

    await t.step("history for the trial: replies and how fast someone else answered", async () => {
      const h = await one(db, "select public.uhm_ai_auto_history($1, 24, 1000)", [CHAT]);
      const m21 = h.find((x: any) => x.message_id === 21);
      assertEquals([m21.reply_user, m21.signal, typeof m21.other_reply_sec], [OWNER, true, "number"]);
      assertEquals(h.find((x: any) => x.message_id === 3).signal, false);
    });

    await t.step("settings update clamps values; the sessions accept the panel states", async () => {
      await one(
        db,
        "select public.uhm_ai_auto_settings_update(p_owner => 'shadow', p_delay => 9999, p_strict => 'bad')",
      );
      const s = (await one(db, "select public.uhm_ai_auto_view()")).settings;
      assertEquals([s.owner, s.delay, s.strict], ["shadow", 600, "strict"]);
      await one(db, "select public.uhm_ai_session_put(1, 'au_new_w', '{\"title\":\"x\"}'::jsonb)");
      assertEquals((await one(db, "select public.uhm_ai_session_get(1)")).state, "au_new_w");
    });

    await t.step("housekeeping keeps text 3 days, rows 14 days", async () => {
      await db.exec("update public.uhm_ai_auto_queue set created_at = now() - interval '4 days' where message_id = 2");
      await db.exec(
        "update public.uhm_ai_auto_queue set created_at = now() - interval '15 days' where message_id = 3 or message_id = 6",
      );
      await one(db, "select public.uhm_ai_maintain()");
      assertEquals((await queued(db, 2)).body, "");
      assertEquals(await queued(db, 6), undefined);
    });

    await t.step("only the service role can call the functions or read the tables", async () => {
      const r = await db.query<any>(`
        select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
               has_function_privilege('service_role', p.oid, 'execute') as service
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'uhm\\_ai\\_auto%' or p.proname like 'uhm\\_ai\\_quick%')`);
      assert(r.rows.length >= 15);
      for (const f of r.rows) assertEquals([f.proname, f.anon, f.service], [f.proname, false, true]);
      assertEquals(await one(db, "select has_table_privilege('anon', 'public.uhm_ai_auto_queue', 'select')"), false);
      assertEquals(
        await one(db, "select has_table_privilege('authenticated', 'public.uhm_ai_quick', 'select')"),
        false,
      );
    });
    await db.close();
  },
});
