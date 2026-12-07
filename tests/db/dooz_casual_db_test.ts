// Runs the unrated-dooz migration (bot games + inline games) on the schema snapshot (PGlite):
// start rules (caps, one live game, kill switches), the referee (moves, stale boards, the bot's reply,
// wins on 3×3 and 5×5), resign, expiry, series, records and the grants.
//
//   deno task test-db
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const read = (re: RegExp) => {
  const name = [...Deno.readDirSync(new URL("supabase/migrations/", root))].map((e) => e.name).find((n) => re.test(n))!;
  return Deno.readTextFileSync(new URL(`supabase/migrations/${name}`, root));
};
const SCHEMA = Deno.readTextFileSync(new URL("supabase/snapshots/schema.sql", root));
const CASUAL = read(/_uhm_dooz_casual\.sql$/);
const CHAT = -1001;
const ME = 501;
const FRIEND = 777;

async function fresh() {
  const db = new PGlite();
  for (const r of ["anon", "authenticated", "service_role", "postgres"]) {
    try {
      await db.exec(`CREATE ROLE ${r}`);
    } catch (_) { /* exists */ }
  }
  await db.exec(SCHEMA);
  await db.exec(`SET search_path = public, extensions; SET check_function_bodies = true;`);
  await db.exec(CASUAL);
  return db;
}

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const start = (db: PGlite, a: Record<string, unknown>) =>
  one(
    db,
    `select public.uhm_dooz_casual_start($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      a.mode ?? "bot",
      a.size ?? 3,
      a.chat === undefined ? CHAT : a.chat,
      a.message === undefined ? 100 : a.message,
      a.inline ?? null,
      a.by ?? ME,
      a.x === undefined ? ME : a.x,
      a.xName ?? "Ali",
      a.o ?? null,
      a.oName ?? null,
      a.first ?? null,
    ],
  );
const move = (db: PGlite, id: number, user: number, expect: string, cell: number, bot: number | null = null) =>
  one(db, `select public.uhm_dooz_casual_move($1, $2, $3, $4, $5)`, [id, user, expect, cell, bot]);

Deno.test("dooz casual: the referee on 3×3 (human ✕ against the bot)", async () => {
  const db = await fresh();
  const s = await start(db, {});
  const g = s.game;
  assertEquals(g.board, ".........");
  assertEquals(g.turn, "X");
  assertEquals(g.status, "playing");
  // human 0, bot 4
  let r = await move(db, g.id, ME, ".........", 0, 4);
  assertEquals(r.game.board, "X...O....");
  assertEquals(r.game.turn, "X");
  assertEquals(r.game.moves, 2);
  assertEquals(r.game.last_cell, 4);
  // stale board (double click) / occupied / not my turn / stranger / bad bot reply
  assertEquals((await move(db, g.id, ME, ".........", 1, 2)).error, "stale");
  assertEquals((await move(db, g.id, ME, "X...O....", 4, 2)).error, "occupied");
  assertEquals((await move(db, g.id, FRIEND, "X...O....", 1, 2)).error, "not_player");
  assertEquals((await move(db, g.id, ME, "X...O....", 1, 1)).error, "bad_move");
  assertEquals((await move(db, g.id, ME, "X...O....", 1, null)).error, "bad_move");
  // the bot wins: X X . / . O . / . . . → human 8, bot 2? no: give the bot the column 4-… line
  r = await move(db, g.id, ME, "X...O....", 1, 2); // X X O / . O . / . . .
  r = await move(db, g.id, ME, "XXO.O....", 8, 6); // bot completes 2-4-6
  assertEquals(r.game.status, "won");
  assertEquals(r.game.winner, "O");
  assertEquals(r.game.line, [2, 4, 6]);
  assertEquals((await move(db, g.id, ME, r.game.board, 3, 5)).error, "not_playing");
  assertEquals(r.game.series, { games: 1, x: 0, o: 1, draws: 0 });
  // record: one loss on 3×3
  const rec = await one(db, `select public.uhm_dooz_casual_record($1)`, [ME]);
  assertEquals(rec.bot3, { w: 0, d: 0, l: 1 });
  assertEquals(rec.bot5, { w: 0, d: 0, l: 0 });
});

Deno.test("dooz casual: the bot starts as ✕, the human wins and the game ends before the bot's reply", async () => {
  const db = await fresh();
  assertEquals((await start(db, { x: null, o: ME, oName: "Ali" })).error, "bad_move"); // no first move
  const g = (await start(db, { x: null, o: ME, oName: "Ali", first: 0 })).game;
  assertEquals(g.board, "X........");
  assertEquals(g.turn, "O");
  assertEquals(g.moves, 1);
  let r = await move(db, g.id, ME, "X........", 1, 3);
  r = await move(db, g.id, ME, r.game.board, 4, 8); // X O . / X O . / . . X
  r = await move(db, g.id, ME, r.game.board, 7, null); // O completes 1-4-7, no bot reply needed
  assertEquals(r.game.status, "won");
  assertEquals(r.game.winner, "O");
  const rec = await one(db, `select public.uhm_dooz_casual_record($1)`, [ME]);
  assertEquals(rec.bot3.w, 1);
});

Deno.test("dooz casual: one live bot game per member and group, rematch on the same message, caps", async () => {
  const db = await fresh();
  const a = (await start(db, {})).game;
  const busy = await start(db, { message: 101 });
  assertEquals(busy.error, "already_active");
  assertEquals(busy.message_id, 100);
  // the same message cannot hold two live games
  assertEquals((await start(db, { by: FRIEND, x: FRIEND })).error, "started");
  // resign → a rematch on the same message is allowed
  assertEquals((await one(db, `select public.uhm_dooz_casual_resign($1, $2)`, [a.id, FRIEND])).error, "not_player");
  const res = await one(db, `select public.uhm_dooz_casual_resign($1, $2)`, [a.id, ME]);
  assertEquals(res.game.status, "resigned");
  assertEquals(res.game.winner, "O");
  const b = (await start(db, { x: null, o: ME, oName: "Ali", first: 4 })).game;
  assert(b.id > a.id);
  assertEquals(b.series.games, 1);
  // expiry: idle games end by themselves
  await db.exec(`update uhm_dooz_casual_games set expires_at = now() - interval '1 second' where id = ${b.id}`);
  assertEquals((await move(db, b.id, ME, b.board, 0, 1)).error, "expired");
  assertEquals((await one(db, `select public.uhm_dooz_casual_get($1)`, [b.id])).status, "expired");
  // daily cap
  await db.exec(`update uhm_dooz_casual_settings set daily_cap = 2`);
  assertEquals((await start(db, {})).error, "daily_cap");
  // kill switches
  await db.exec(`update uhm_dooz_casual_settings set daily_cap = 30, bot5_enabled = false`);
  assertEquals((await start(db, { size: 5, message: 300 })).error, "off");
  await db.exec(`update uhm_dooz_casual_settings set bot_enabled = false`);
  assertEquals((await start(db, { message: 301 })).error, "off");
});

Deno.test("dooz casual: 5×5 four in a row and inline friend games with a series", async () => {
  const db = await fresh();
  const inline = "AgAAAInline123";
  await one(db, `select public.uhm_dooz_casual_name_put($1, $2)`, [ME, "Ali ✦"]);
  const g = (await start(db, {
    mode: "friend",
    size: 5,
    chat: null,
    message: null,
    inline,
    by: FRIEND,
    x: ME,
    xName: "",
    o: FRIEND,
    oName: "Reza",
  })).game;
  assertEquals(g.board.length, 25);
  assertEquals(g.x_name, "Ali ✦"); // filled in from the inline query
  assertEquals(
    (await start(db, { mode: "friend", chat: null, message: null, inline, x: ME, o: FRIEND })).error,
    "started",
  );
  let board = g.board;
  // ✕ plays the diagonal 0, 6, 12, 18; ◯ plays 1, 2, 3
  for (const [user, cell] of [[ME, 0], [FRIEND, 1], [ME, 6], [FRIEND, 2], [ME, 12], [FRIEND, 3]] as const) {
    const r = await move(db, g.id, user, board, cell);
    assertEquals(r.game.status, "playing");
    board = r.game.board;
  }
  assertEquals((await move(db, g.id, FRIEND, board, 4)).error, "not_turn");
  const r = await move(db, g.id, ME, board, 18);
  assertEquals(r.game.status, "won");
  assertEquals(r.game.line, [0, 6, 12, 18]);
  assertEquals(r.game.series, { games: 1, x: 1, o: 0, draws: 0 });
  // the next hand swaps sides; the series follows the players
  const n = (await start(db, {
    mode: "friend",
    size: 5,
    chat: null,
    message: null,
    inline,
    by: FRIEND,
    x: FRIEND,
    xName: "Reza",
    o: ME,
    oName: "Ali",
  })).game;
  assertEquals(n.series, { games: 1, x: 0, o: 1, draws: 0 });
  assertEquals((await one(db, `select public.uhm_dooz_casual_get(null, $1)`, [inline])).id, n.id);
  assertEquals((await one(db, `select public.uhm_dooz_casual_record($1)`, [ME])).friend, { w: 1, d: 0, l: 0 });
  // the referee's line finder
  assertEquals(await one(db, `select public.uhm_dooz_casual_line('....X...X...X...X........', 5)`), [4, 8, 12, 16]);
  assertEquals(await one(db, `select public.uhm_dooz_casual_line('XXX.O.O..', 3)`), [0, 1, 2]);
  assertEquals(await one(db, `select public.uhm_dooz_casual_line('XOXXOOOXX', 3)`), null);
});

Deno.test("dooz casual: draws and grants", async () => {
  const db = await fresh();
  const g = (await start(db, { mode: "friend", chat: null, message: null, inline: "i2", x: ME, o: FRIEND })).game;
  let board = g.board;
  // X O X / X O O / O X X  → draw
  for (
    const [u, c] of [[ME, 0], [FRIEND, 1], [ME, 2], [FRIEND, 4], [ME, 3], [FRIEND, 5], [ME, 7], [FRIEND, 6]] as const
  ) {
    board = (await move(db, g.id, u, board, c)).game.board;
  }
  const r = await move(db, g.id, ME, board, 8);
  assertEquals(r.game.status, "draw");
  assertEquals(r.game.series.draws, 1);
  const grants = await one(
    db,
    `select bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p where proname like 'uhm_dooz_casual_%'`,
  );
  assertEquals(grants, false);
  assertEquals(await one(db, `select has_table_privilege('anon', 'uhm_dooz_casual_games', 'select')`), false);
});
