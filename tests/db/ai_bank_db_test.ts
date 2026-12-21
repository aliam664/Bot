// Runs the «reply to any bot message + reply bank» migration on top of the earlier assistant
// migrations on a real PostgreSQL (PGlite): a reply to any bot message is a chat turn only with
// p_any_bot; the bank keeps a sentence's answers (a repeat counts, at most 6 per sentence),
// finds the same sentence / shared words / the nearest meaning, counts what it served, the
// embeddings for the cron, the admins' view / delete / clear / off, «فراموشم کن», the cron's
// work list and service_role-only grants.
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
  /_uhm_ai_insight_triage\.sql$/,
  /_uhm_ai_weekly_clean\.sql$/,
].map(read);
const MIGRATION = read(/_uhm_ai_reply_bank\.sql$/);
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

const add = (db: PGlite, norm: string, answer: string, user = 501, words: string[] = norm.split(" ")) =>
  one(
    db,
    `select uhm_ai_bank_add($1, $2::text[], $3, $4, 'chat', false, $5::bigint, $6::bigint)`,
    [norm, words, norm + "؟", answer, CHAT, user],
  );
const vec = (x: number) => `{${[x, 1 - x, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1].join(",")}}`;

Deno.test({
  name: "ai reply bank + reply to any bot message migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of BEFORE) await db.exec(m);
    await db.exec(`update uhm_ai_settings set enabled = true, chat_mode = 'on' where id`);
    await db.exec(MIGRATION);

    await t.step("a reply to any bot message is a chat turn only with p_any_bot", async () => {
      const push = (msg: number, any: boolean) =>
        one(db, `select uhm_ai_chat_push($1, 501, $2, 'سلام', 17849, false, $3)`, [CHAT, msg, any]);
      assertEquals(await push(1, false), null); // 17849 is not an assistant message
      const r = await push(2, true);
      assert(Number(r?.id) > 0, JSON.stringify(r));
      // without a reply nothing changes
      assertEquals(await one(db, `select uhm_ai_chat_push($1, 501, 3, 'سلام', null, false, true)`, [CHAT]), null);
      assert(await one(db, `select (uhm_ai_chat_push($1, 501, 4, 'سلام', null, true, false))->>'id'`, [CHAT]));
    });

    await t.step("kept: a repeat counts, at most 6 answers per sentence", async () => {
      const first = await add(db, "سلام خوبی", "سلام {name}! توپم 😎");
      assert(first.ok && first.new);
      const again = await add(db, "سلام خوبی", "سلام {name}!  توپم 😎");
      assertEquals([again.id, again.new], [first.id, false]);
      assertEquals(await one(db, `select saved from uhm_ai_reply_bank where id = $1`, [first.id]), 2);
      for (let i = 0; i < 7; i++) await add(db, "سلام خوبی", `جواب ${i}`);
      assertEquals(Number(await one(db, `select count(*) from uhm_ai_reply_bank where norm = 'سلام خوبی'`)), 6);
      assert(await one(db, `select exists (select 1 from uhm_ai_reply_bank where id = $1)`, [first.id]), "kept 2×");
      assertEquals((await add(db, "", "x")).ok, false);
    });

    await t.step("found: the same sentence, shared words, the nearest meaning (same model only)", async () => {
      await add(db, "بهترین ماشین بازی کدومه", "فراری 😎", 502);
      await add(db, "بارون میاد", "☔️ عشقه", 503, ["بارون", "میاد"]);
      const same = await one(db, `select uhm_ai_bank_find('سلام خوبی', '{}'::text[], null, null)`);
      assert(same.on && same.items.length === 6, JSON.stringify(same));
      const words = await one(db, `select uhm_ai_bank_find('ماشین خوب بازی', '{ماشین,بازی}'::text[], null, null)`);
      assertEquals(words.items.map((x: any) => x.answer), ["فراری 😎"]);
      // embeddings for the cron
      assert(await one(db, `select uhm_ai_bank_emb_due()`) === false, "no Gemini key yet");
      const todo = await one(db, `select uhm_ai_bank_emb_todo(100)`);
      assertEquals(todo.length, 8);
      const items = todo.map((x: any) => ({
        id: x.id,
        v: JSON.parse(vec(x.prompt.startsWith("بارون") ? 0.9 : 0.1).replace("{", "[").replace("}", "]")),
      }));
      assertEquals(
        await one(db, `select uhm_ai_bank_emb_set('gemini-embedding-001', $1::jsonb)`, [JSON.stringify(items)]),
        8,
      );
      const meaning = await one(
        db,
        `select uhm_ai_bank_find('هوا خیسه', '{}'::text[], $1::real[], 'gemini-embedding-001')`,
        [vec(0.9)],
      );
      const rain = meaning.items.find((x: any) => x.answer === "☔️ عشقه");
      assert(rain && rain.sim > 0.99, JSON.stringify(meaning.items));
      const other = await one(db, `select uhm_ai_bank_find('هوا خیسه', '{}'::text[], $1::real[], 'other-model')`, [
        vec(0.9),
      ]);
      assertEquals(other.items.length, 0);
    });

    await t.step("served: counted; the admins' view, delete, off, clear", async () => {
      const id = await one(db, `select id from uhm_ai_reply_bank where answer = '☔️ عشقه'`);
      await db.query(`select uhm_ai_bank_use($1)`, [id]);
      const v = await one(db, `select uhm_ai_bank_view(0, 6)`);
      assertEquals([v.on, v.total, v.served, v.embedded, v.items.length], [true, 8, 1, 8, 6]);
      assertEquals(v.sentences, 3);
      assert(await one(db, `select uhm_ai_bank_delete($1)`, [id]));
      assertEquals(await one(db, `select uhm_ai_bank_delete($1)`, [id]), false);
      assertEquals(await one(db, `select uhm_ai_bank_set(false)`), false);
      assertEquals((await add(db, "سلام", "سلام!")).off, true);
      assertEquals((await one(db, `select uhm_ai_bank_find('سلام خوبی', '{}'::text[], null, null)`)).on, false);
      assertEquals(await one(db, `select uhm_ai_bank_set(true)`), true);
    });

    await t.step("«فراموشم کن» drops the member's sentences; clear drops all", async () => {
      assertEquals(await one(db, `select uhm_ai_bank_forget(502)`), 1);
      assertEquals(await one(db, `select uhm_ai_bank_clear()`), 6);
      assertEquals(Number(await one(db, `select count(*) from uhm_ai_reply_bank`)), 0);
    });

    await t.step("the cron's work list knows the bank; service_role only", async () => {
      assertEquals(typeof await one(db, `select uhm_ai_has_work()`), "boolean");
      for (
        const f of [
          "uhm_ai_bank_add(text,text[],text,text,text,boolean,bigint,bigint)",
          "uhm_ai_bank_find(text,text[],real[],text)",
          "uhm_ai_chat_push(bigint,bigint,bigint,text,bigint,boolean,boolean)",
          "uhm_ai_bank_clear()",
        ]
      ) {
        assertEquals(await one(db, `select has_function_privilege('anon', $1, 'execute')`, [`public.${f}`]), false, f);
        assert(await one(db, `select has_function_privilege('service_role', $1, 'execute')`, [`public.${f}`]), f);
      }
      assertEquals(await one(db, `select has_table_privilege('anon', 'public.uhm_ai_reply_bank', 'select')`), false);
    });
  },
});
