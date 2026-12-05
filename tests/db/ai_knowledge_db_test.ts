// Runs the knowledge-base migration (on top of the uhm-ai-assistant one) against a real
// PostgreSQL (PGlite): message capture through uhm_dash_record, analysis scheduling,
// full-text search, cards, votes, retention and grants.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const read = (suffix: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) =>
    suffix.test(n)
  )!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const BASE = read(/_uhm_ai_assistant\.sql$/);
const KB = read(/_uhm_ai_knowledge\.sql$/);
const CHAT = -1005551112222;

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
-- The admin dashboard's message table (20261202215604), as live.
create table public.uhm_group_activity_messages (update_id bigint primary key,chat_id bigint not null check(chat_id<0),
  message_id bigint not null,chat_title text not null default '',user_id bigint,user_name text not null default '',
  username text,message_type text not null,message_text text,sent_at timestamptz not null,
  received_at timestamptz not null default now(),unique(chat_id,message_id));
insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,message_type,sent_at)
  select g, ${CHAT}, g, 'AC Help', 'text', now() - interval '1 hour' from generate_series(1, 5) g;
insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,message_type,sent_at)
  values (99, -1009, 99, 'Other', 'text', now());
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const msg = (id: number, text: string | null, extra: Record<string, unknown> = {}) => ({
  message_id: id,
  date: Math.floor(Date.now() / 1000) - 3600,
  chat: { id: CHAT, type: "supergroup", title: "AC Help" },
  from: { id: 500 + id, is_bot: false, first_name: "N" },
  ...(text === null ? {} : { text }),
  ...extra,
});
const record = (db: PGlite, update: number, m: unknown) =>
  one(db, "select public.uhm_dash_record($1, $2::jsonb)", [update, JSON.stringify(m)]);
const card = (db: PGlite, problem: string, solution: string, terms: string, status = "approved") =>
  one(
    db,
    `select public.uhm_ai_kb_card_add($1, $2, $3, 'نصب', '', $4, '', '[]'::jsonb, 'auto', $5, 90)`,
    [CHAT, problem, solution, terms, status],
  );

Deno.test({
  name: "ai knowledge migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite();
    await db.exec(SETUP);
    await db.exec(BASE);
    await db.exec(KB);

    await t.step("defaults: learning on, the busiest group, every 60 minutes, 40 calls a day", async () => {
      const s = await one(db, "select to_jsonb(s) from public.uhm_ai_settings s");
      assertEquals(
        [s.kb_enabled, s.kb_chat, s.kb_interval_min, s.kb_idle_min, s.kb_daily_calls, s.kb_auto_approve],
        [true, CHAT, 60, 10, 40, true],
      );
    });

    await t.step("uhm_dash_record still records and also captures the knowledge group", async () => {
      assertEquals(await record(db, 1001, msg(11, "کسی می‌دونه چرا CM باز نمیشه؟")), true);
      assertEquals(
        await one(db, "select count(*)::int from public.uhm_group_activity_messages where update_id = 1001"),
        1,
      );
      await record(
        db,
        1002,
        msg(12, null, {
          caption: "اینو نصب کن",
          photo: [{ file_id: "small", file_unique_id: "s" }, { file_id: "big", file_unique_id: "b" }],
          reply_to_message: { message_id: 11 },
        }),
      );
      await record(db, 1003, msg(13, "/wordle"));
      await record(db, 1004, msg(14, "ربات", { from: { id: 9, is_bot: true } }));
      await record(db, 1005, msg(15, "😂", {}));
      await record(db, 1006, msg(16, null, { sticker: { file_id: "st" } }));
      await record(db, 1007, { ...msg(17, "سلام همه"), chat: { id: -1009, type: "supergroup" } });
      const rows = (await db.query<any>("select * from public.uhm_ai_kb_inbox order by message_id")).rows;
      assertEquals(rows.map((r) => Number(r.message_id)), [11, 12]);
      assertEquals([rows[1].kind, rows[1].file_id, rows[1].file_uid, Number(rows[1].reply_to)], [
        "photo",
        "big",
        "b",
        11,
      ]);
      assertEquals(await one(db, "select count(*)::int from public.uhm_group_activity_messages"), 13);
    });

    await t.step("a broken capture never breaks the dashboard record", async () => {
      await db.exec("alter table public.uhm_ai_kb_inbox add constraint no_more check (message_id < 0) not valid");
      assertEquals(await record(db, 1010, msg(30, "این پیام هم ثبت بشه")), true);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_kb_inbox where message_id = 30"), 0);
      await db.exec("alter table public.uhm_ai_kb_inbox drop constraint no_more");
    });

    await t.step("due: needs settled messages, a free key and an idle assistant", async () => {
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), false, "no key yet");
      await one(
        db,
        `select public.uhm_ai_key_add('groq', 'secret-1', $1, 'h1', '[{"model":"m","rank":1}]'::jsonb, 111, null, null)`,
        ["1".repeat(64)],
      );
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), true);
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), true, "the cron tick wakes the function");
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '61 minutes'");
      await db.exec("insert into public.uhm_ai_last_ask values (501, now())");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), false, "someone just used the assistant");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due(true)"), true, "the admin's 'analyse now'");
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '181 minutes'");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), true, "never postponed beyond 3 intervals");
      await db.exec("update public.uhm_ai_settings set kb_last_run = null");
      await db.exec("delete from public.uhm_ai_last_ask");
      await db.exec("insert into public.uhm_ai_usage values (public.uhm_ai_today(), 'kb_calls', 40)");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due(true)"), false, "daily AI budget used up");
      await db.exec("delete from public.uhm_ai_usage");
    });

    await t.step("claim starts one run; the next waits for the interval", async () => {
      const c = await one(db, "select public.uhm_ai_kb_claim(false)");
      assertEquals([c.ok, Number(c.chat_id), c.calls_left, c.auto_approve], [true, CHAT, 40, true]);
      assertEquals((await one(db, "select public.uhm_ai_kb_claim(false)")).ok, false);
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '61 minutes'");
    });

    await t.step("take: settled messages + the messages they reply to; done marks them", async () => {
      await db.exec(
        `insert into public.uhm_ai_kb_inbox (chat_id, message_id, user_id, kind, body, sent_at)
         values (${CHAT}, 40, 1, 'text', 'تازه', now())`,
      );
      let rows = await one(db, "select public.uhm_ai_kb_inbox_take($1, 100)", [CHAT]);
      assertEquals(rows.map((r: any) => r.id), [11, 12], "a 1-minute-old message waits");
      assertEquals(await one(db, "select public.uhm_ai_kb_inbox_done($1, array[11, 12]::bigint[])", [CHAT]), 2);
      await db.exec(
        `insert into public.uhm_ai_kb_inbox (chat_id, message_id, user_id, reply_to, kind, body, sent_at)
         values (${CHAT}, 41, 2, 11, 'text', 'جواب دیرتر', now() - interval '20 minutes')`,
      );
      rows = await one(db, "select public.uhm_ai_kb_inbox_take($1, 100)", [CHAT]);
      assertEquals(rows.map((r: any) => [r.id, r.old]), [[11, true], [41, false]]);
    });

    await t.step("search: prefix match over normalised words, approved only for answers", async () => {
      const a = await card(db, "Content Manager باز نمی‌شه", "دات‌نت ۴.۸ نصب کن", "content manager باز نمیشه");
      await card(db, "صفحه سیاه بعد از اجرا", "CSP رو آپدیت کن", "صفحه سیاه اجرا");
      await card(db, "فرمان لاجیتک کار نمی‌کنه", "درایور G Hub", "فرمان لاجیتک کار", "pending");
      const r = await one(db, "select public.uhm_ai_kb_search(array['manag', 'باز'], 3, 'approved')");
      assertEquals(r.items.map((x: any) => x.id), [a.id]);
      assertEquals(typeof r.rev, "number");
      const none = await one(db, "select public.uhm_ai_kb_search(array['لاجیتک'], 3, 'approved')");
      assertEquals(none.items, []);
      const any = await one(db, "select public.uhm_ai_kb_search(array['لاجیتک'], 3, 'any')");
      assertEquals(any.items.length, 1);
      const evil = await one(db, `select public.uhm_ai_kb_search(array['a'' | ''b', '!!', ':*'], 3, 'any')`);
      assertEquals(evil.items, [], "odd words are ignored, never parsed as a query");
    });

    await t.step("an approved card change invalidates cached answers (rev)", async () => {
      const rev = await one(db, "select kb_rev from public.uhm_ai_settings");
      const p = await one(db, "select (public.uhm_ai_kb_pending(0))->'card'");
      const c = await one(db, "select public.uhm_ai_kb_card_update($1, p_status => 'approved')", [p.id]);
      assertEquals(c.status, "approved");
      assertEquals(await one(db, "select kb_rev from public.uhm_ai_settings"), rev + 1);
      assertEquals((await one(db, "select public.uhm_ai_kb_pending(0)")).total, 0);
    });

    await t.step("votes: one per person; a clearly disliked card goes back to review", async () => {
      const id = (await one(db, "select public.uhm_ai_kb_search(array['سیاه'], 1, 'approved')")).items[0].id;
      assertEquals((await one(db, "select public.uhm_ai_kb_vote($1, 1, -1)", [id])).changed, true);
      assertEquals((await one(db, "select public.uhm_ai_kb_vote($1, 1, -1)", [id])).changed, false);
      await one(db, "select public.uhm_ai_kb_vote($1, 2, -1)", [id]);
      const r = await one(db, "select public.uhm_ai_kb_vote($1, 3, -1)", [id]);
      assertEquals(r.flagged, true);
      assertEquals(await one(db, "select status from public.uhm_ai_kb_cards where id = $1", [id]), "pending");
      assertEquals(await one(db, "select public.uhm_ai_kb_notify_claim()"), true);
      assertEquals(await one(db, "select public.uhm_ai_kb_notify_claim()"), false, "at most every 3 hours");
    });

    await t.step("unanswered questions are counted once per question", async () => {
      const h = "a".repeat(64);
      await one(db, "select public.uhm_ai_kb_unanswered_add($1, 'VR چطوری فعال میشه؟', $2)", [h, CHAT]);
      await one(db, "select public.uhm_ai_kb_unanswered_add($1, 'VR چطوری فعال میشه؟', $2)", [h, CHAT]);
      const l = await one(db, "select public.uhm_ai_kb_unanswered_list(0, 5)");
      assertEquals([l.total, l.items[0].asks], [1, 2]);
      assertEquals(await one(db, "select public.uhm_ai_kb_unanswered_drop($1)", [l.items[0].id]), true);
    });

    await t.step("panel view, import and sessions", async () => {
      const v = await one(db, "select public.uhm_ai_kb_view()");
      assertEquals([v.chat_title, v.approved, v.settings.interval], ["AC Help", 2, 60]);
      const n = await one(db, "select public.uhm_ai_kb_import($1, $2::jsonb)", [
        CHAT,
        JSON.stringify([
          { message_id: 900, user_id: 5, body: "قدیمی", sent_at: "2026-10-01T10:00:00Z" },
          { message_id: 901, user_id: 6, reply_to: 900, body: "جواب", sent_at: "2026-10-01T10:01:00Z", photo: true },
          { message_id: "bad", body: "x" },
          { message_id: 11, body: "تکراری" },
        ]),
      ]);
      assertEquals(n, 2);
      await one(db, `select public.uhm_ai_session_put(111, 'kb_answer', '{"uid": 3}'::jsonb)`);
      assertEquals(await one(db, "select public.uhm_ai_session_get(111)"), {
        state: "kb_answer",
        provider: null,
        data: { uid: 3 },
      });
      const groups = await one(db, "select public.uhm_ai_kb_groups()");
      assertEquals(groups.map((g: any) => Number(g.chat_id)), [CHAT, -1009]);
    });

    await t.step("raw messages are short-lived", async () => {
      await db.exec(
        "update public.uhm_ai_kb_inbox set processed_at = now() - interval '49 hours' where message_id = 11",
      );
      await db.exec("update public.uhm_ai_kb_inbox set received_at = now() - interval '8 days' where message_id = 900");
      await one(db, "select public.uhm_ai_kb_trim()");
      const left = (await db.query<any>("select message_id from public.uhm_ai_kb_inbox order by 1")).rows.map((r) =>
        Number(r.message_id)
      );
      assert(!left.includes(11) && !left.includes(900), String(left));
      assert(left.includes(12) && left.includes(901), String(left));
      await one(db, "select public.uhm_ai_maintain()");
    });

    await t.step("only service_role may run the functions; tables are closed", async () => {
      const fns = await db.query<{ sig: string }>(
        `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'uhm\\_ai\\_kb\\_%'`,
      );
      assert(fns.rows.length >= 20, `functions: ${fns.rows.length}`);
      for (const { sig } of fns.rows) {
        assertEquals(await one(db, `select has_function_privilege('anon', $1, 'execute')`, [sig]), false, sig);
        assertEquals(await one(db, `select has_function_privilege('service_role', $1, 'execute')`, [sig]), true, sig);
      }
      for (const table of ["uhm_ai_kb_inbox", "uhm_ai_kb_cards", "uhm_ai_kb_feedback", "uhm_ai_kb_unanswered"]) {
        assertEquals(await one(db, `select has_table_privilege('anon', $1, 'select')`, [`public.${table}`]), false);
        assertEquals(
          await one(db, `select relrowsecurity from pg_class where oid = $1::regclass`, [`public.${table}`]),
          true,
        );
      }
    });
  },
});
