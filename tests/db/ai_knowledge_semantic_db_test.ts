// Runs the knowledge-base v2 migration (semantic search, history import, backlog) on top of
// the assistant and knowledge migrations against a real PostgreSQL with pgvector (PGlite).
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
const BASE = read(/_uhm_ai_assistant\.sql$/);
const KB = read(/_uhm_ai_knowledge\.sql$/);
const V2 = read(/_uhm_ai_knowledge_semantic\.sql$/);
const CHAT = -1005551112222;

// History in the dashboard table (before the capture starts), as live.
const history = [
  [1, "text", "کسی میدونه چرا CM باز نمیشه؟", "u1", "2 days"],
  [2, "text", "دات نت ۴.۸ رو نصب کن", "u2", "2 days"],
  [3, "text", "/wordle", "u3", "2 days"],
  [4, "text", "سلام من رباتم", "helperbot", "2 days"],
  [5, "text", "😂", "u4", "2 days"],
  [6, "photo", "این تنظیمو بزن", "u2", "2 days"],
  [7, "sticker", null, "u4", "2 days"],
  [8, "text", "این پیام بعد از شروع یادگیریه", "u5", "10 minutes"],
] as const;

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
${
  history.map(([id, type, text, username, ago]) =>
    `insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,user_id,username,message_type,message_text,sent_at)
     values (${id}, ${CHAT}, ${id}, 'AC Help', ${500 + id}, '${username}', '${type}', ${
      text === null ? "null" : `'${text}'`
    }, now() - interval '${ago}');`
  ).join("\n")
}
insert into public.uhm_group_activity_messages(update_id,chat_id,message_id,chat_title,message_type,message_text,sent_at)
  values (99, -1009, 99, 'Other', 'text', 'یه گروه دیگه', now() - interval '2 days');
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const card = (db: PGlite, problem: string, status = "approved") =>
  one(
    db,
    `select (public.uhm_ai_kb_card_add($1, $2, 'راه‌حل', 'نصب', 'kw', '', '', '[]'::jsonb, 'auto', $3, 90)->>'id')::int`,
    [CHAT, problem, status],
  );
const setVec = (db: PGlite, model: string, items: { id: number; v: number[] }[]) =>
  one(db, "select public.uhm_ai_kb_emb_set($1, $2::jsonb)", [model, JSON.stringify(items)]);
const semantic = (db: PGlite, v: number[], model = "m@3", status = "approved", min = 0.5) =>
  one(db, "select public.uhm_ai_kb_semantic($1::real[], $2, 6, $3, $4)", [v, model, min, status]);

Deno.test({
  name: "ai knowledge v2 migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    await db.exec(BASE);
    await db.exec(KB);
    // The capture is running: one message 30 minutes ago (the start of the capture).
    await one(db, "select public.uhm_dash_record(5000, $1::jsonb)", [JSON.stringify({
      message_id: 40,
      date: Math.floor(Date.now() / 1000) - 1800,
      chat: { id: CHAT, type: "supergroup", title: "AC Help" },
      from: { id: 777, is_bot: false, first_name: "N" },
      text: "اولین پیام بعد از شروع",
    })]);
    await db.exec(V2);

    await t.step("history starts where the capture started", async () => {
      const s = await one(db, "select to_jsonb(s) from public.uhm_ai_settings s");
      const first = await one(db, "select min(sent_at) from public.uhm_ai_kb_inbox");
      assertEquals(Date.parse(s.kb_history_before), first.getTime());
      assertEquals(s.kb_history_at, null);
    });

    await t.step("history: text and captions of real people, once", async () => {
      assertEquals(await one(db, "select public.uhm_ai_kb_history_count()"), 3);
      const v = await one(db, "select public.uhm_ai_kb_view()");
      assertEquals(v.history, { available: 3, done_at: null });
      const r = await one(db, "select public.uhm_ai_kb_history_import()");
      assertEquals(r, { ok: true, added: 3 });
      const rows = (await db.query<any>(
        "select message_id, kind, body, reply_to, file_id from public.uhm_ai_kb_inbox where message_id < 40 order by 1",
      )).rows;
      assertEquals(rows.map((x) => [Number(x.message_id), x.kind, x.reply_to, x.file_id]), [
        [1, "text", null, null],
        [2, "text", null, null],
        [6, "photo", null, null],
      ]);
      assertEquals((await one(db, "select public.uhm_ai_kb_history_import()")).reason, "done");
      assertEquals(await one(db, "select public.uhm_ai_kb_history_count()"), 0);
      assert((await one(db, "select public.uhm_ai_kb_view()")).history.done_at);
    });

    await t.step("another group: its capture starts now and its history can be imported", async () => {
      await one(db, "select public.uhm_ai_kb_settings_update(p_chat => -1009)");
      assertEquals(await one(db, "select public.uhm_ai_kb_history_count()"), 1);
      await one(db, `select public.uhm_ai_kb_settings_update(p_chat => ${CHAT})`);
      await db.exec("update public.uhm_ai_settings set kb_history_at = now()");
    });

    let a = 0, b = 0, c = 0;
    await t.step("embeddings: todo list, stored vectors, a Gemini key", async () => {
      a = await card(db, "Content Manager باز نمی‌شه");
      b = await card(db, "فرمان لاجیتک کار نمی‌کنه");
      c = await card(db, "صفحه سیاه بعد از اجرا", "pending");
      const todo = await one(db, "select public.uhm_ai_kb_emb_todo(10)");
      assertEquals(todo.map((x: any) => Number(x.id)), [a, b, c], "approved first");
      assertEquals(todo[0].keywords, "kw");
      assertEquals(await one(db, "select public.uhm_ai_kb_emb_due()"), false, "no Gemini key yet");
      assertEquals(await one(db, "select public.uhm_ai_kb_emb_key()"), null);
      await one(
        db,
        `select public.uhm_ai_key_add('gemini', 'AIza-secret', $1, 'h9', '[{"model":"g","rank":1}]'::jsonb, 111, null, null)`,
        ["9".repeat(64)],
      );
      assertEquals(await one(db, "select public.uhm_ai_kb_emb_due()"), true);
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), true, "the cron makes the vectors");
      assertEquals((await one(db, "select public.uhm_ai_kb_emb_key()")).secret, "AIza-secret");
      await one(db, "select public.uhm_ai_kb_emb_fail(30)");
      assertEquals(await one(db, "select public.uhm_ai_kb_emb_due()"), false, "paused after a failure");
      assertEquals(
        await setVec(db, "m@3", [{ id: a, v: [1, 0, 0] }, { id: b, v: [0, 1, 0] }, { id: c, v: [0.9, 0.2, 0] }]),
        0,
        "fewer than 8 numbers is not a vector",
      );
      const pad = (v: number[]) => [...v, 0, 0, 0, 0, 0];
      assertEquals(
        await setVec(db, "m@3", [{ id: a, v: pad([1, 0, 0]) }, { id: b, v: pad([0, 1, 0]) }, {
          id: c,
          v: pad([0.9, 0.2, 0]),
        }]),
        3,
      );
      assertEquals(await one(db, "select public.uhm_ai_kb_emb_due()"), false, "nothing left");
      assertEquals(await one(db, "select kb_emb_retry_at from public.uhm_ai_settings"), null, "a success un-pauses");
      assertEquals((await one(db, "select public.uhm_ai_kb_view()")).semantic.ready, 2);
    });

    await t.step("semantic search: nearest approved cards of the same model, most similar first", async () => {
      const q = [0.95, 0.1, 0, 0, 0, 0, 0, 0];
      const r = await semantic(db, q);
      assertEquals(r.items.map((x: any) => Number(x.id)), [a], "the wheel card is below the minimum");
      assert(r.items[0].sim > 0.99, String(r.items[0].sim));
      assertEquals(r.items[0].problem, "Content Manager باز نمی‌شه");
      assertEquals((await semantic(db, q, "m@3", "any")).items.map((x: any) => Number(x.id)), [a, c]);
      assertEquals((await semantic(db, q, "other@3")).items, [], "vectors of another model are not compared");
      assertEquals((await semantic(db, [1, 0, 0])).items, [], "another size is not compared");
      assertEquals((await semantic(db, q, "m@3", "approved", 0)).items.length, 2);
      assertEquals(typeof (await semantic(db, q)).rev, "number");
    });

    await t.step("a changed problem needs a new vector; a changed solution does not", async () => {
      await one(db, "select public.uhm_ai_kb_card_update($1, p_solution => 'راه‌حل تازه')", [a]);
      assertEquals(await one(db, "select emb is not null from public.uhm_ai_kb_cards where id = $1", [a]), true);
      await one(db, "select public.uhm_ai_kb_card_update($1, p_problem => 'CM اجرا نمی‌شه')", [a]);
      assertEquals(await one(db, "select emb is null from public.uhm_ai_kb_cards where id = $1", [a]), true);
      assertEquals((await one(db, "select public.uhm_ai_kb_emb_todo(10)")).map((x: any) => Number(x.id)), [a]);
    });

    await t.step("cached answers fetch their cards (approved only, in order)", async () => {
      const r = await one(db, "select public.uhm_ai_kb_cards_get($1::bigint[])", [[b, c, a]]);
      assertEquals(r.map((x: any) => Number(x.id)), [b, a]);
    });

    await t.step("backlog: 200+ settled messages are drained every 4 minutes", async () => {
      await db.exec("delete from public.uhm_ai_last_ask");
      await db.exec(`insert into public.uhm_ai_kb_inbox (chat_id, message_id, kind, body, sent_at)
        select ${CHAT}, 1000 + g, 'text', 'پیام ' || g, now() - interval '1 hour' from generate_series(1, 195) g`);
      await one(db, "select public.uhm_ai_kb_settings_update(p_calls => 40, p_idle => 20)");
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '5 minutes'");
      const settled = await one(
        db,
        "select count(*)::int from public.uhm_ai_kb_inbox where processed_at is null and sent_at <= now() - interval '10 minutes'",
      );
      assertEquals(settled, 199);
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), false, "199 waits for the interval");
      await db.exec(`insert into public.uhm_ai_kb_inbox (chat_id, message_id, kind, body, sent_at)
        values (${CHAT}, 2000, 'text', 'یکی دیگه', now() - interval '1 hour')`);
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), true);
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '2 minutes'");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), false, "not more often than every 4 minutes");
      await db.exec("update public.uhm_ai_settings set kb_last_run = now() - interval '5 minutes'");
      await db.exec("insert into public.uhm_ai_last_ask values (501, now())");
      assertEquals(await one(db, "select public.uhm_ai_kb_is_due()"), false, "still only while the assistant is idle");
    });

    await t.step("only service_role may run the new functions", async () => {
      for (
        const f of [
          "uhm_ai_kb_emb_key()",
          "uhm_ai_kb_emb_todo(integer)",
          "uhm_ai_kb_emb_set(text,jsonb)",
          "uhm_ai_kb_emb_fail(integer)",
          "uhm_ai_kb_emb_due()",
          "uhm_ai_kb_semantic(real[],text,integer,real,text)",
          "uhm_ai_kb_cards_get(bigint[])",
          "uhm_ai_kb_history_count()",
          "uhm_ai_kb_history_import()",
        ]
      ) {
        const sig = `public.${f}`;
        assertEquals(await one(db, `select has_function_privilege('anon', $1, 'execute')`, [sig]), false, sig);
        assertEquals(await one(db, `select has_function_privilege('authenticated', $1, 'execute')`, [sig]), false, sig);
        assertEquals(await one(db, `select has_function_privilege('service_role', $1, 'execute')`, [sig]), true, sig);
      }
    });
  },
});
