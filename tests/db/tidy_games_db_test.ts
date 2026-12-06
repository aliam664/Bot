// Runs the tidy-games migration on top of the schema snapshot + the admin panel migration (PGlite)
// and plays real rounds: reactions, "3 latest + best" pruning, duplicates, the win, the other modes,
// moving the number card, Wordle's pruning, the setting with audit + undo, and the grants.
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

const CHAT = -1001;
const CARD = 100;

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

async function numberRound(db: PGlite, secret = "1234") {
  await db.exec(`update uhm_fun_rounds set state = 'expired' where chat_id = ${CHAT} and state = 'open'`);
  return Number(
    await one(
      db,
      `insert into uhm_fun_rounds (chat_id, kind, item_id, owner_id, prompt, secret_answer, state, expires_at, message_id)
       values ($1, 'number', 1, 7, 'کد', $2, 'open', now() + interval '60 minutes', $3) returning id`,
      [CHAT, secret, CARD],
    ),
  );
}

/** What uhm-group-fun does for a typed guess: queue the message (5 min), then the RPC. */
async function guess(db: PGlite, round: number, user: number, code: string, msg: number) {
  await db.query(`select public.uhm_cleanup_enqueue($1, $2, now(), 'command')`, [CHAT, msg]);
  return await one(db, `select public.uhm_clean_number_guess($1, $2, $3, $4, $5, $6)`, [
    round,
    CHAT,
    user,
    "u" + user,
    code,
    msg,
  ]);
}

const liveMsgs = async (db: PGlite, round: number) =>
  ((await one(
    db,
    `select coalesce(array_agg(message_id order by message_id), '{}') from uhm_fun_guesses
     where round_id = $1 and message_id is not null and not msg_deleted`,
    [round],
  )) as unknown[]).map(Number);
const ids = (r: any) => (r?.delete || []).map(Number);
const dueIn = async (db: PGlite, msg: number) =>
  Number(
    await one(
      db,
      `select extract(epoch from due_at - now()) from uhm_group_cleanup where chat_id = $1 and message_id = $2`,
      [
        CHAT,
        msg,
      ],
    ),
  );

Deno.test({
  name: "tidy games migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = await fresh();

    await t.step("defaults: both games on '3 latest + best'", async () => {
      const s = await one(db, `select public.uhm_panel_settings_get($1)`, [CHAT]);
      assertEquals(s.clean, { number: "best3", wordle: "best3" });
      assertEquals(await one(db, `select public.uhm_clean_mode($1, 'number')`, [CHAT]), "best3");
    });

    await t.step("number: reactions + always 4 messages (best + 3 latest)", async () => {
      const r = await numberRound(db);
      const steps: [string, number, string, number[]][] = [
        ["5678", 101, "🗿", []],
        ["1000", 102, "🔥", []], // 🟩 — best so far
        ["9999", 103, "🗿", []],
        ["8888", 104, "🗿", []], // 4 messages, nothing goes yet
        ["7777", 105, "🗿", [101]], // best (102) + 105, 104, 103
        ["1200", 106, "🔥", [102]], // new best; the old best is just an old guess now
        ["1230", 108, "🤯", [103]], // three 🟩
      ];
      let user = 1;
      for (const [code, msg, react, del] of steps) {
        const res = await guess(db, r, user++, code, msg);
        assertEquals(res.reaction, react, code);
        assertEquals(ids(res), del, code);
        assertEquals(res.round.state, "open");
      }
      assertEquals(await liveMsgs(db, r), [104, 105, 106, 108]);
      // removed ones are also queued for the clean-up worker (fallback if the bot's delete failed)
      assert((await dueIn(db, 101)) <= 60, "pruned message queued soon");
      // a kept guess stays until the round ends, not just the usual 5 minutes
      assert((await dueIn(db, 108)) > 55 * 60, "kept until the round ends");

      // the same code again: not counted, 👀, removed in a few seconds
      const dup = await guess(db, r, 50, "1200", 109);
      assertEquals(dup.error, "dup");
      assertEquals(dup.reaction, "👀");
      assert((await dueIn(db, 109)) <= 8, "duplicate goes soon");
      assertEquals(Number(await one(db, `select count(*) from uhm_fun_guesses where round_id = $1`, [r])), 7);

      // the win: 🏆, every other guess goes, the winning one stays 15 minutes
      const win = await guess(db, r, 9, "1234", 110);
      assertEquals(win.reaction, "🏆");
      assertEquals(win.win, true);
      assertEquals(ids(win), [104, 105, 106, 108]);
      assertEquals(await liveMsgs(db, r), [110]);
      assert((await dueIn(db, 110)) > 14 * 60, "winner stays");
      assertEquals(win.round.state, "done");
    });

    await t.step("number: the card moves down once more than 8 messages are under it", async () => {
      const r = await numberRound(db, "4444");
      const near = await guess(db, r, 1, "1111", CARD + 5);
      assertEquals(near.relocate, false);
      const far = await guess(db, r, 2, "2222", CARD + 30);
      assertEquals(far.relocate, true);
      assertEquals(await one(db, `select public.uhm_clean_number_move($1, $2, $3, 300)`, [r, CHAT, CARD]), true);
      assertEquals(Number(await one(db, `select message_id from uhm_fun_rounds where id = $1`, [r])), 300);
      // somebody else already moved it → false (the caller deletes its copy)
      assertEquals(await one(db, `select public.uhm_clean_number_move($1, $2, $3, 301)`, [r, CHAT, CARD]), false);
      // guesses keep working with the moved card
      const next = await guess(db, r, 3, "4000", 302);
      assertEquals(next.reaction, "🔥");
      assertEquals(next.relocate, false);
    });

    await t.step("setting: '5 latest' and 'off', with audit + undo", async () => {
      const set = await one(db, `select public.uhm_panel_set_clean($1, 'number', 'last5', 99, 'ادمین')`, [CHAT]);
      assert(set.ok && set.audit_id, JSON.stringify(set));
      assertEquals(set.settings.clean.number, "last5");
      assertEquals(
        (await one(db, `select public.uhm_panel_set_clean($1, 'number', 'last5', 99, 'ادمین')`, [CHAT])).unchanged,
        true,
      );
      for (const bad of [["chess", "off"], ["number", "all"]]) {
        const r = await one(db, `select public.uhm_panel_set_clean($1, $2, $3, 99, 'x')`, [CHAT, ...bad]);
        assert(r.error, JSON.stringify(r));
      }

      const r = await numberRound(db, "9876");
      for (let i = 0; i < 7; i++) await guess(db, r, 10 + i, `000${i}`, 200 + i);
      assertEquals(await liveMsgs(db, r), [202, 203, 204, 205, 206]);

      await one(db, `select public.uhm_panel_set_clean($1, 'number', 'off', 99, 'ادمین')`, [CHAT]);
      const r2 = await numberRound(db, "9876");
      for (let i = 0; i < 6; i++) {
        const res = await guess(db, r2, 20 + i, `111${i}`, 400 + i);
        assertEquals(ids(res), []);
        assert(res.reaction, "reactions in every mode");
      }
      const dup = await guess(db, r2, 30, "1110", 410);
      assertEquals(dup.error, "dup");
      assert((await dueIn(db, 410)) > 60, "off: the duplicate is left to the usual clean-up");

      const audit = await one(db, `select id from uhm_panel_audit where action = 'clean' order by id desc limit 1`);
      const undo = await one(db, `select public.uhm_panel_undo($1, 99, 'ادمین')`, [audit]);
      assert(undo.ok, JSON.stringify(undo));
      assertEquals((await one(db, `select public.uhm_panel_settings_get($1)`, [CHAT])).clean.number, "last5");
      const live = await one(db, `select public.uhm_panel_live($1)`, [CHAT]);
      assertEquals(live.settings[String(CHAT)].clean, { number: "last5", wordle: "best3" });
      await one(db, `select public.uhm_panel_set_clean($1, 'number', 'best3', 99, 'ادمین')`, [CHAT]);
    });

    await t.step("wordle: uhm_wd_guess keeps the best guess + the 3 latest", async () => {
      const words = ["کتاب", "کباب", "سراب", "دریا", "لباس", "سلام", "بهار", "نسیم", "گلدان"];
      await db.query(`insert into uhm_wd_dict (key, len) select public.uhm_wd_fold(w), 4 from unnest($1::text[]) w`, [
        words.slice(0, 8),
      ]);
      const key = await one(db, `select public.uhm_wd_fold('کتاب')`);
      const round = Number(
        await one(
          db,
          `insert into uhm_wd_rounds (chat_id, board_message_id, mode, len, answers, keys, solved_by, solved_name, solved_at, max_guesses)
           values ($1, 50, 'classic', 4, array['کتاب'], array[$2], array[0]::bigint[], array['']::text[], array[0], 30) returning id`,
          [CHAT, key],
        ),
      );
      const guesses = ["دریا", "کباب", "سلام", "بهار", "نسیم", "لباس"];
      const out: any[] = [];
      for (let i = 0; i < guesses.length; i++) {
        out.push(
          await one(db, `select public.uhm_wd_guess($1, null, $2, $3, $4, $5)`, [
            CHAT,
            40 + i,
            "w" + i,
            guesses[i],
            60 + i,
          ]),
        );
      }
      assert(out.every((x) => x.status === "ok"), JSON.stringify(out.map((x) => x.status)));
      const live = ((await one(
        db,
        `select array_agg(message_id order by message_id) from uhm_wd_guesses where round_id = $1 and not msg_deleted`,
        [round],
      )) as unknown[]).map(Number);
      assertEquals(live.length, 4);
      assert(live.includes(61), "کباب (3 🟩) is the best guess and stays: " + live);
      assertEquals(live.filter((m) => m !== 61), [63, 64, 65]);
    });

    await t.step("grants: the new functions are not callable by anon / authenticated", async () => {
      const open = await one(
        db,
        `select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and (p.proname like 'uhm\\_clean\\_%' or p.proname = 'uhm_panel_set_clean')
           and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))`,
      );
      assertEquals(Number(open), 0);
    });
  },
});
