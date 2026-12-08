// Runs the one-call number input (uhm_fun_number_input) on top of the schema snapshot + panel, tidy-games and
// Code IQ migrations (PGlite): member sync, custom duel stake, duel guess, the group round with clean-up
// queue and reaction, duplicates, panel bans, numbers that are nothing, and the grants.
//
//   deno task test-db
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const read = (re: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) => re.test(n))!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const SCHEMA = Deno.readTextFileSync(new URL("supabase/snapshots/schema.sql", root));
const MIGRATIONS = [/_uhm_admin_panel\.sql$/, /_uhm_tidy_games\.sql$/, /_uhm_number_iq\.sql$/, /_uhm_number_fast\.sql$/]
  .map(read);

const CHAT = -1001;
const CARD = 100;
let msg = 500;

async function fresh() {
  const db = new PGlite();
  for (const r of ["anon", "authenticated", "service_role", "postgres"]) {
    try {
      await db.exec(`CREATE ROLE ${r}`);
    } catch (_) { /* exists */ }
  }
  await db.exec(SCHEMA);
  await db.exec(`SET search_path = public, extensions; SET check_function_bodies = true;`);
  await db.exec(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`,
  );
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(
    `insert into uhm_fun_bank (kind, item_id, payload) values ('number', 1, '{}'::jsonb) on conflict do nothing`,
  );
  if (!(await one(db, `select count(*) from uhm_score_config`))) {
    await db.exec(`insert into uhm_score_config (id, v2_since) values (true, now() - interval '30 days')`);
  }
  return db;
}

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

async function openRound(db: PGlite, secret = "9620") {
  return Number(
    await one(
      db,
      `insert into uhm_fun_rounds (chat_id, kind, item_id, owner_id, prompt, secret_answer, state, expires_at, message_id)
       values ($1, 'number', 1, 7, 'کد', $2, 'open', now() + interval '60 minutes', $3) returning id`,
      [CHAT, secret, CARD],
    ),
  );
}

/** uhm_fun_number_input as uhm-group-fun calls it (message ids go up like in a real chat). */
const input = (db: PGlite, user: number, guess: string, username: string | null = null) =>
  one(db, `select public.uhm_fun_number_input($1, $2, $3, $4, $5, $6, now())`, [
    CHAT,
    user,
    username,
    "u" + user,
    guess,
    ++msg,
  ]);
const queued = (db: PGlite) => one(db, `select count(*)::int from uhm_group_cleanup where kind = 'command'`);

Deno.test("number input: a round guess is synced, queued, scored and reacted in one call", async () => {
  const db = await fresh();
  const id = await openRound(db);
  const res = await input(db, 1, "1234", "@Ali");
  assertEquals([res.kind, res.id, res.message_id], ["round", id, CARD]);
  assertEquals(res.r.round.state, "open");
  assert(["🔥", "⚡", "🗿", "🤯"].includes(res.r.reaction), res.r.reaction);
  assertEquals(res.r.card, CARD);
  assertEquals(
    await one(db, `select username_lower from uhm_chat_members where chat_id = $1 and user_id = 1`, [CHAT]),
    "ali",
  );
  assertEquals(await queued(db), 1, "the typed guess goes later like other commands");
  assertEquals(await one(db, `select message_id::int from uhm_fun_guesses where round_id = $1`, [id]), msg);

  const dup = await input(db, 2, "1234");
  assertEquals([dup.kind, dup.r.error, dup.r.reaction], ["round", "dup", "👀"]);

  const win = await input(db, 2, "9620");
  assertEquals([win.r.win, win.r.reaction, win.r.round.state !== "open"], [true, "🏆", true]);
});

Deno.test("number input: banned players are only told, the guess is not stored", async () => {
  const db = await fresh();
  const id = await openRound(db);
  await db.exec(`insert into uhm_panel_bans (chat_id, user_id, game, created_by) values (${CHAT}, 3, 'number', 9)`);
  const res = await input(db, 3, "1234");
  assertEquals([res.kind, res.gate.banned, res.gate.ban_game], ["banned", true, "number"]);
  assertEquals(await one(db, `select count(*)::int from uhm_fun_guesses where round_id = $1`, [id]), 0);
  assertEquals(await queued(db), 1, "the typed number still goes later");
});

Deno.test("number input: numbers that are nothing still sync the member, nothing else", async () => {
  const db = await fresh();
  assertEquals((await input(db, 4, "5555")).kind, "none", "no open round");
  assertEquals((await input(db, 4, "12")).kind, "none", "no stake to set");
  assertEquals((await input(db, 4, "12345678")).kind, "none", "too long");
  assertEquals((await input(db, 4, "12a4")).kind, "none");
  assertEquals(await one(db, `select count(*)::int from uhm_chat_members where user_id = 4`), 1);
  assertEquals(await queued(db), 0);
});

Deno.test("number input: a custom stake and a duel guess come before the group round", async () => {
  const db = await fresh();
  await openRound(db);
  await db.exec(
    `insert into uhm_duels (id, chat_id, message_id, room, status, challenger_id, opponent_id, expires_at)
     values (41, ${CHAT}, 300, 'dice', 'setup', 5, 6, now() + interval '3 minutes')`,
  );
  const stake = await input(db, 5, "30");
  assertEquals(stake.kind, "stake");
  assertEquals(stake.custom.error, "challenger_insufficient", "no points to stake yet");

  await db.exec(
    `insert into uhm_duels (id, chat_id, message_id, room, status, challenger_id, opponent_id, state_json, expires_at)
     values (42, ${CHAT}, 301, 'number', 'playing', 7, 8, '{"secret":"5678","guesses":[]}', now() + interval '3 minutes')`,
  );
  const duel = await input(db, 8, "1111");
  assertEquals([duel.kind, duel.duel.finished], ["duel", false]);
  assertEquals(duel.duel.duel.message_id, 301);
  assertEquals(await queued(db), 2);
});

Deno.test("number input: only the service role may call it", async () => {
  const db = await fresh();
  const can = (role: string, fn: string) => one(db, `select has_function_privilege($1, $2, 'execute')`, [role, fn]);
  const fn = "public.uhm_fun_number_input(bigint, bigint, text, text, text, bigint, timestamptz)";
  assertEquals([await can("anon", fn), await can("authenticated", fn), await can("service_role", fn)], [
    false,
    false,
    true,
  ]);
});
