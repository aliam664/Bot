// Runs the Code IQ migration on top of the schema snapshot (PGlite) and rates real rounds: the Elo update,
// provisional K, skill bonuses (deduction / smart_solve / clue_master, ×2 golden), no more guess-count
// bonuses, one rating per round, the checks on the winner, rating old rounds without points, /iq and grants.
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
const PANEL = read(/_uhm_admin_panel\.sql$/);
const TIDY = read(/_uhm_tidy_games\.sql$/);
const IQ = read(/_uhm_number_iq\.sql$/);

const CHAT = -1001;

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
  await db.exec(PANEL);
  await db.exec(TIDY);
  await db.exec(IQ);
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

let msg = 100;
/** A number round with the given guesses [user, code]; the last one may be the secret (a win). */
async function play(db: PGlite, secret: string, guesses: [number, string][], golden = false) {
  await db.exec(`update uhm_fun_rounds set state = 'expired' where chat_id = ${CHAT} and state = 'open'`);
  const card = ++msg;
  const id = Number(
    await one(
      db,
      `insert into uhm_fun_rounds (chat_id, kind, item_id, owner_id, prompt, secret_answer, state, expires_at,
         message_id, is_golden)
       values ($1, 'number', 1, 7, 'کد', $2, 'open', now() + interval '60 minutes', $3, $4) returning id`,
      [CHAT, secret, card, golden],
    ),
  );
  for (const [u, code] of guesses) {
    await one(db, `select public.uhm_fun_guess($1, $2, $3, $4, $5, $6)`, [id, CHAT, card, u, "u" + u, code]);
  }
  return id;
}

const finish = (db: PGlite, round: number, players: unknown[], win: unknown, award = true) =>
  one(db, `select public.uhm_number_iq_finish($1, $2, $3::jsonb, $4::jsonb, $5)`, [
    round,
    CHAT,
    JSON.stringify(players),
    JSON.stringify(win),
    award,
  ]);
const events = (db: PGlite, round: number) =>
  db.query<{ user_id: number; event_key: string; points: number }>(
    `select user_id::int, event_key, points from uhm_score_events where game_kind = 'number' and source_id = $1
     and event_key <> 'participation' order by event_key`,
    [round],
  ).then((r) => r.rows);
const rating = (db: PGlite, user: number) =>
  one(db, `select rating from uhm_number_iq where chat_id = $1 and user_id = $2`, [CHAT, user]);

Deno.test("number iq: a deduction win is rated and paid; the old guess-count bonuses are gone", async () => {
  const db = await fresh();
  const id = await play(db, "9620", [[1, "1234"], [1, "5678"], [2, "4700"], [1, "9620"]]);
  assertEquals(await events(db, id), [], "no sharpshooter / fast_solve any more");
  const res = await finish(db, id, [
    { user_id: 1, name: "Ali", perf: 0.8, weight: 3, moves: 3, brilliant: 1, share: 70 },
    { user_id: 2, name: "Sara", perf: 0, weight: 1, moves: 1, brilliant: 0, share: 30 },
  ], { user_id: 1, before: 1 });
  // provisional K = 40: 1200 + 40·(0.8 − 0.151) = 1226; Sara 1200 + 40·(1/1.5)·(0 − 0.151) = 1196
  assertEquals(res.players.map((p: any) => [p.user_id, p.old, p.new, p.delta]), [[1, 1200, 1226, 26], [
    2,
    1200,
    1196,
    -4,
  ]]);
  assertEquals(res.bonuses, [{ user_id: 1, name: "u1", key: "deduction", pts: 2 }], "Sara played badly: no clue bonus");
  assertEquals(await events(db, id), [{ user_id: 1, event_key: "deduction", points: 2 }]);
  const row = (await db.query(`select * from uhm_number_iq where user_id = 1`)).rows[0] as any;
  assertEquals([row.rounds, row.wins, row.deductions, row.brilliant, row.moves, row.peak], [1, 1, 1, 1, 3, 1226]);

  // the same round again: stored result, no second rating
  const again = await finish(db, id, [{ user_id: 1, name: "Ali", perf: 1, weight: 9 }], { user_id: 1, before: 1 });
  assertEquals(again.repeat, true);
  assertEquals(await rating(db, 1), 1226);
});

Deno.test("number iq: smart solve, clue master and the golden ×2; a luck win pays nothing extra", async () => {
  const db = await fresh();
  const id = await play(db, "4719", [[1, "1234"], [2, "5678"], [3, "4710"], [1, "4719"]], true);
  const res = await finish(db, id, [
    { user_id: 1, name: "Ali", perf: 0.7, weight: 2, share: 40 },
    { user_id: 2, name: "Sara", perf: 0.9, weight: 2, share: 45 },
    { user_id: 3, name: "Reza", perf: 0.6, weight: 2, share: 15 },
    { user_id: 99, name: "intruder", perf: 1, weight: 9, share: 90 },
  ], { user_id: 1, before: 3 });
  assertEquals(res.players.length, 3, "only members who guessed in the round");
  assertEquals(await events(db, id), [
    { user_id: 2, event_key: "clue_master", points: 2 },
    { user_id: 1, event_key: "smart_solve", points: 2 },
  ]);
  assertEquals(res.mult, 2);

  const lucky = await play(db, "4719", [[1, "4719"]]);
  const r2 = await finish(db, lucky, [{ user_id: 1, name: "Ali", perf: 1, weight: 0.15, share: 100 }], {
    user_id: 1,
    before: 10000,
  });
  assertEquals(r2.bonuses, []);
  assertEquals(r2.players[0].delta, null, "a round where the decisions did not matter does not move the rating");
  assertEquals(await one(db, `select lucky_wins from uhm_number_iq where user_id = 1`), 1);
});

Deno.test("number iq: refuses open rounds and a wrong winner; old rounds are rated without points", async () => {
  const db = await fresh();
  const open = await play(db, "1111", [[1, "1234"]]);
  assertEquals((await finish(db, open, [], { user_id: 1, before: 1 })).error, "not_finished");
  const won = await play(db, "1111", [[1, "1234"], [2, "1111"]]);
  assertEquals((await finish(db, won, [], { user_id: 1, before: 1 })).error, "winner_mismatch");
  assertEquals((await finish(db, 999999, [], { user_id: 1, before: 1 })).error, "not_found");

  const res = await finish(db, won, [{ user_id: 2, name: "Sara", perf: 1, weight: 2, share: 100 }], {
    user_id: 2,
    before: 1,
  }, false);
  assertEquals(res.awarded, false);
  assertEquals(res.bonuses, []);
  assertEquals(await events(db, won), []);
  assert(Number(await rating(db, 2)) > 1200);
});

Deno.test("number iq: established ratings use K 24, the crown needs 5 rounds, /iq lists the board", async () => {
  const db = await fresh();
  for (let i = 0; i < 6; i++) {
    const id = await play(db, "2781", [[1, "1234"], [2, "5678"], [1, "2781"]]);
    await finish(db, id, [
      { user_id: 1, name: "Ali", perf: 0.9, weight: 3, share: 60, brilliant: 1 },
      { user_id: 2, name: "Sara", perf: 0.3, weight: 1.5, share: 40 },
    ], { user_id: 1, before: 1 });
  }
  const board = await one(db, `select public.uhm_number_iq_board($1, $2, 10)`, [CHAT, 2]);
  assertEquals(board.leaders.map((l: any) => l.user_id), [1, 2]);
  assertEquals(board.leaders[0].rounds, 6);
  assertEquals(board.leaders[0].accuracy, 90);
  assertEquals(board.leaders[0].brilliant, 6);
  assertEquals(board.crown.user_id, 1);
  assertEquals(board.me.rank, 2);
  assertEquals(board.players, 2);
  assertEquals(board.week_star.user_id, 1);

  // 6th round used K = 24 (rounds ≥ 5)
  const last = (await db.query(`select result from uhm_number_iq_rounds order by round_id desc limit 1`))
    .rows[0] as any;
  const ali = last.result.players.find((p: any) => p.user_id === 1);
  const expected = 1 / (1 + 10 ** ((1500 - ali.old) / 400));
  assertEquals(ali.delta, Math.round(24 * (0.9 - expected)));
});

Deno.test("number iq: grants — only the service role can rate or read", async () => {
  const db = await fresh();
  for (const fn of ["uhm_number_iq_finish", "uhm_number_iq_board", "uhm_number_iq_crown"]) {
    for (const role of ["anon", "authenticated"]) {
      assertEquals(
        await one(db, `select has_function_privilege($1, oid, 'execute') from pg_proc where proname = $2`, [role, fn]),
        false,
        `${role} ${fn}`,
      );
    }
    assertEquals(
      await one(db, `select has_function_privilege('service_role', oid, 'execute') from pg_proc where proname = $1`, [
        fn,
      ]),
      true,
    );
  }
  assertEquals(await one(db, `select has_table_privilege('anon', 'uhm_number_iq', 'select')`), false);
});
