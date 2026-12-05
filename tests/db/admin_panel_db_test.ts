// Runs the admin panel migration on top of the live schema snapshot (PGlite, in-process WASM) and
// checks the scoring filters, the exact league parity with uhm_window_standings, admin points,
// bans, multiplier, close, void, undo, alerts, the live snapshot and the grants.
//
//   deno task test-db
import { PGlite } from "@electric-sql/pglite";
import { assert, assertEquals } from "../support/assert.ts";

const root = new URL("../../", import.meta.url);
const SCHEMA = Deno.readTextFileSync(new URL("supabase/snapshots/schema.sql", root));
const migration = [...Deno.readDirSync(new URL("supabase/migrations/", root))]
  .map((e) => e.name)
  .find((n) => /_uhm_admin_panel\.sql$/.test(n))!;
const SQL = Deno.readTextFileSync(new URL(`supabase/migrations/${migration}`, root));

const CHAT = -1001;
const [ALI, BEN, CYN, ADMIN] = [11, 22, 33, 99];

async function fresh() {
  const db = new PGlite();
  for (const r of ["anon", "authenticated", "service_role", "postgres"]) {
    try {
      await db.exec(`CREATE ROLE ${r}`);
    } catch (_) { /* exists */ }
  }
  await db.exec(SCHEMA);
  // pg_dump leaves search_path empty and body checks off; the live database has neither.
  await db.exec(`SET search_path = public, extensions; SET check_function_bodies = true;`);
  // Supabase's default privileges (the migration must revoke them for its own objects).
  await db.exec(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
                 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;`);
  await db.exec(SQL);
  await db.exec(`insert into uhm_fun_bank (kind, item_id, payload)
                 select k, 1, '{}'::jsonb from unnest(array['quiz','word','either','number']) k on conflict do nothing`);
  return db;
}

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

const ev = (db: PGlite, user: number, kind: string, src: number, key: string, pts: number, at = "now()") =>
  db.query(
    `insert into uhm_score_events (chat_id,user_id,user_name,game_kind,source_id,event_key,points,occurred_at)
     values ($1,$2,$3,$4,$5,$6,$7,${at}) on conflict do nothing`,
    [CHAT, user, "u" + user, kind, src, key, pts],
  );

async function funRound(db: PGlite, kind: string, state = "open", extra = "") {
  return Number(
    await one(
      db,
      `insert into uhm_fun_rounds (chat_id,kind,item_id,owner_id,prompt,options,secret_answer,state,expires_at${
        extra ? "," + extra.split("=")[0] : ""
      })
       values ($1,$2,1,$3,'سوال؟','["الف","ب","ج","د"]'::jsonb,'ب',$4, now()+interval '1 minute'${
        extra ? "," + extra.split("=")[1] : ""
      }) returning id`,
      [CHAT, kind, ALI, state],
    ),
  );
}

const total = async (db: PGlite, user: number, since: string | null = null) => {
  const rows = await one(db, `select public.uhm_panel_board($1, $2::timestamptz, null)`, [CHAT, since]);
  return rows.find((r: any) => Number(r.user_id) === user)?.total ?? 0;
};

Deno.test({
  name: "admin panel migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = await fresh();
    await db.exec(`update uhm_score_config set v2_since = now() - interval '30 days'`).catch(() => {});
    if (!(await one(db, `select count(*) from uhm_score_config`))) {
      await db.exec(`insert into uhm_score_config (id, v2_since) values (true, now() - interval '30 days')`);
    }

    await t.step("admin game_kind is allowed and ordinary scoring still works", async () => {
      await ev(db, ALI, "quiz", 1, "place:1", 6);
      await ev(db, BEN, "wordle", 2, "solve:5", 9);
      await ev(db, BEN, "dooz", 3, "win", 6, "now() - interval '10 days'");
      await ev(db, CYN, "duel", 4, "duel_loss", -5);
      await ev(db, ALI, "duel", 4, "duel_win", 5);
      await ev(db, CYN, "number", 5, "participation", 1);
      assertEquals(await total(db, ALI), 11);
      assertEquals(await total(db, BEN), 15);
    });

    await t.step("board matches uhm_window_standings exactly (all-time and this week)", async () => {
      for (const since of [null, "now() - interval '7 days'"]) {
        const s = since ? `${since}` : "null";
        const ours = await one(db, `select public.uhm_panel_board($1, ${s}, null)`, [CHAT]);
        const theirs = await one(db, `select public.uhm_window_standings($1, ${s}, null, 50)`, [CHAT]);
        assertEquals(
          ours.map((r: any) => [r.rank, Number(r.user_id), r.total, r.dooz, r.fun]),
          theirs.map((r: any) => [r.rank, Number(r.user_id), r.total, r.dooz_points, r.fun_points]),
        );
      }
      const all = await one(db, `select public.uhm_panel_board($1)`, [CHAT]);
      const ben = all.find((r: any) => Number(r.user_id) === BEN);
      assertEquals(ben.games, { wordle: 9, dooz: 6 });
    });

    await t.step("silent admin points + undo", async () => {
      const r = await one(db, `select public.uhm_panel_points($1,$2,'Ali',25,'کمک به گروه',$3,'Admin')`, [
        CHAT,
        ALI,
        ADMIN,
      ]);
      assert(r.ok);
      assertEquals(await total(db, ALI), 36);
      const neg = await one(db, `select public.uhm_panel_points($1,$2,null,-4,'تخلف',$3,'Admin')`, [CHAT, ALI, ADMIN]);
      assertEquals(await total(db, ALI), 32);
      const u = await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [r.audit_id, ADMIN]);
      assert(u.ok);
      assertEquals(await total(db, ALI), 7);
      assertEquals(
        (await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [r.audit_id, ADMIN])).error,
        "cannot_undo",
      );
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [neg.audit_id, ADMIN]);
      assertEquals(await total(db, ALI), 11);
      const bad = await one(db, `select public.uhm_panel_points($1,$2,null,0,'',$3,'A')`, [CHAT, ALI, ADMIN]);
      assertEquals(bad.error, "bad_points");
    });

    await t.step("ban blocks only future positive points of that game", async () => {
      const b = await one(db, `select public.uhm_panel_ban($1,$2,null,'quiz',60,'تقلب',$3,'Admin')`, [
        CHAT,
        CYN,
        ADMIN,
      ]);
      assert(b.ok && b.until);
      await ev(db, CYN, "quiz", 10, "place:1", 6); // dropped
      await ev(db, CYN, "number", 11, "participation", 1); // other game: kept
      await ev(db, CYN, "bonus", 12, "bounty:quiz", 4); // quiz bounty: dropped
      assertEquals(
        Number(await one(db, `select count(*) from uhm_score_events where user_id=$1 and source_id in (10,12)`, [CYN])),
        0,
      );
      assertEquals(
        Number(await one(db, `select count(*) from uhm_score_events where user_id=$1 and source_id=11`, [CYN])),
        1,
      );
      // fun_points row is kept (the round needs it) but worth nothing
      const qr = await funRound(db, "quiz", "done");
      await db.query(`insert into uhm_fun_points (round_id,chat_id,user_id,user_name,points) values ($1,$2,$3,'c',5)`, [
        qr,
        CHAT,
        CYN,
      ]);
      assertEquals(await one(db, `select points from uhm_fun_points where round_id=$1`, [qr]), 0);

      const g = await one(db, `select public.uhm_panel_gate($1,$2,'fun',$3)`, [CHAT, CYN, qr]);
      assertEquals([g.game, g.banned, g.ban_game], ["quiz", true, "quiz"]);
      assertEquals((await one(db, `select public.uhm_panel_gate($1,$2,'dooz')`, [CHAT, CYN])).banned, false);

      const all = await one(db, `select public.uhm_panel_ban($1,$2,'Cyn','all',0,null,$3,'Admin')`, [CHAT, CYN, ADMIN]);
      assertEquals(all.until, null); // permanent
      await ev(db, CYN, "number", 13, "participation", 1);
      assertEquals(Number(await one(db, `select count(*) from uhm_score_events where source_id=13`)), 0);
      const lists = await one(db, `select public.uhm_panel_bans_list($1)`, [CHAT]);
      assertEquals(lists.active.length, 2);

      await one(db, `select public.uhm_panel_unban($1,$2,'Admin')`, [all.ban_id, ADMIN]);
      const un = await one(db, `select public.uhm_panel_unban($1,$2,'Admin')`, [b.ban_id, ADMIN]);
      assert(un.ok);
      await ev(db, CYN, "quiz", 14, "place:1", 6);
      assertEquals(Number(await one(db, `select count(*) from uhm_score_events where source_id=14`)), 1);
      // undo the unban → banned again
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [un.audit_id, ADMIN]);
      assertEquals((await one(db, `select public.uhm_panel_gate($1,$2,'quiz')`, [CHAT, CYN])).banned, true);
      await one(db, `select public.uhm_panel_unban($1,$2,'Admin')`, [b.ban_id, ADMIN]);
    });

    await t.step("multiplier doubles game points only, and undo restores it", async () => {
      const m = await one(db, `select public.uhm_panel_set_multiplier($1,2,3,$2,'Admin')`, [CHAT, ADMIN]);
      assertEquals(Number(m.settings.multiplier), 2);
      await ev(db, BEN, "wordle", 20, "solve:5", 7);
      await ev(db, BEN, "duel", 21, "duel_win", 5);
      await ev(db, BEN, "medal", 22, "medal_level:2", 5);
      const pts =
        (await db.query<any>(`select source_id, points from uhm_score_events where source_id in (20,21,22) order by 1`))
          .rows;
      assertEquals(pts.map((r) => r.points), [14, 5, 5]);
      const fr = await funRound(db, "number", "done");
      await db.query(`insert into uhm_fun_points (round_id,chat_id,user_id,user_name,points) values ($1,$2,$3,'b',6)`, [
        fr,
        CHAT,
        BEN,
      ]);
      assertEquals(await one(db, `select points from uhm_fun_points where round_id=$1`, [fr]), 12);
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [m.audit_id, ADMIN]);
      assertEquals(Number(await one(db, `select public.uhm_panel_multiplier($1)`, [CHAT])), 1);
      assertEquals(
        (await one(db, `select public.uhm_panel_set_multiplier($1,2,0,$2,'A')`, [CHAT, ADMIN])).error,
        "bad_time",
      );
    });

    await t.step("games on/off + quiet mode feed the gate", async () => {
      const off = await one(db, `select public.uhm_panel_set_game($1,'dooz',false,$2,'Admin')`, [CHAT, ADMIN]);
      assertEquals(off.settings.disabled, ["dooz"]);
      assertEquals((await one(db, `select public.uhm_panel_gate($1,$2,'dooz')`, [CHAT, ALI])).disabled, true);
      assertEquals((await one(db, `select public.uhm_panel_gate($1,0,'all')`, [CHAT])).off, ["dooz"]);
      const q = await one(db, `select public.uhm_panel_set_quiet($1,30,$2,'Admin')`, [CHAT, ADMIN]);
      assert((await one(db, `select public.uhm_panel_gate($1,$2,'quiz')`, [CHAT, ALI])).quiet_until);
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [q.audit_id, ADMIN]);
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [off.audit_id, ADMIN]);
      const g = await one(db, `select public.uhm_panel_gate($1,$2,'dooz')`, [CHAT, ALI]);
      assertEquals([g.disabled, g.quiet_until], [false, null]);
    });

    await t.step("live snapshot shows open games with answers; close cancels them", async () => {
      const quiz = await funRound(db, "quiz", "open", "message_id=777");
      await db.query(`insert into uhm_fun_votes (round_id,user_id,user_name,choice) values ($1,$2,'Ali',1)`, [
        quiz,
        ALI,
      ]);
      const num = await funRound(db, "number");
      await db.query(`update uhm_fun_rounds set secret_answer='0037' where id=$1`, [num]);
      await db.query(
        `insert into uhm_fun_guesses (round_id,chat_id,user_id,user_name,guess,feedback) values ($1,$2,$3,'Ben','1234','XXXY')`,
        [num, CHAT, BEN],
      );
      const dz = Number(
        await one(
          db,
          `insert into uhm_dooz_games (chat_id,x_user_id,x_name,o_user_id,o_name,board,turn,status,message_id,expires_at)
           values ($1,$2,'Ali',$3,'Ben','X...O....','X','playing',555, now()+interval '5 minutes') returning id`,
          [CHAT, ALI, BEN],
        ),
      );
      const live = await one(db, `select public.uhm_panel_live($1)`, [CHAT]);
      const q = live.games.find((g: any) => g.kind === "quiz" && Number(g.id) === quiz);
      assertEquals([q.d.answer, q.d.correct, q.d.votes.length, q.players.length], ["ب", 1, 1, 1]);
      const n = live.games.find((g: any) => g.kind === "number");
      assertEquals([n.d.answer, n.d.guesses[0].f], ["0037", "XXXY"]);
      assertEquals(live.games.find((g: any) => g.kind === "dooz").d.board, "X...O....");

      const c = await one(db, `select public.uhm_panel_close('quiz',$1,$2,'Admin')`, [quiz, ADMIN]);
      assertEquals([c.ok, Number(c.chat_id), c.messages.map(Number)], [true, CHAT, [777]]);
      assertEquals(await one(db, `select state from uhm_fun_rounds where id=$1`, [quiz]), "cancelled");
      assertEquals(
        (await one(db, `select public.uhm_panel_close('quiz',$1,$2,'Admin')`, [quiz, ADMIN])).error,
        "not_open",
      );
      const cd = await one(db, `select public.uhm_panel_close('dooz',$1,$2,'Admin')`, [dz, ADMIN]);
      assertEquals(cd.messages.map(Number), [555]);
      const after = await one(db, `select public.uhm_panel_live($1)`, [CHAT]);
      assertEquals(after.games.filter((g: any) => g.kind === "quiz" || g.kind === "dooz").length, 0);
    });

    await t.step("close works for wordle, race and chain too", async () => {
      const wd = Number(
        await one(
          db,
          `insert into uhm_wd_rounds (chat_id,mode,len,answers,keys,solved_by,solved_name,solved_at,max_guesses,state,
                                      board_message_id,owner_id,owner_name)
           values ($1,'classic',5,'{سلامت}','{سلامت}','{}','{}','{}',6,'open',901,$2,'Ali') returning id`,
          [CHAT, ALI],
        ),
      );
      const c1 = await one(db, `select public.uhm_panel_close('wordle',$1,$2,'Admin')`, [wd, ADMIN]);
      assertEquals([c1.ok, c1.messages.map(Number)], [true, [901]]);
      assertEquals(await one(db, `select state from uhm_wd_rounds where id=$1`, [wd]), "cancelled");
      const race = Number(
        await one(
          db,
          `insert into uhm_race_matches (chat_id,owner_id,board_id,state) values ($1,$2,902,'lobby') returning id`,
          [
            CHAT,
            ALI,
          ],
        ),
      );
      const c2 = await one(db, `select public.uhm_panel_close('race',$1,$2,'Admin')`, [race, ADMIN]);
      assertEquals(c2.messages.map(Number), [902]);
      assert(await one(db, `select result_published_at is not null from uhm_race_matches where id=$1`, [race]));
      const ch = Number(
        await one(
          db,
          `insert into uhm_chain_rounds (chat_id,owner_id,board_id,state,ends_at) values ($1,$2,903,'open',now()+interval '5 min') returning id`,
          [CHAT, ALI],
        ),
      );
      assertEquals(
        (await one(db, `select public.uhm_panel_close('chain',$1,$2,'Admin')`, [ch, ADMIN])).messages.map(Number),
        [903],
      );
    });

    await t.step("void takes back a finished game's points (dated like the original) and undo restores", async () => {
      const r = await funRound(db, "quiz", "done");
      await ev(db, ALI, "quiz", r, "place:1", 6, "now() - interval '9 days'");
      await ev(db, BEN, "quiz", r, "place:2", 4, "now() - interval '9 days'");
      await db.query(
        `insert into uhm_fun_points (round_id,chat_id,user_id,user_name,points,created_at) values ($1,$2,$3,'Ali',5, now() - interval '9 days')`,
        [r, CHAT, ALI],
      );
      const before = [await total(db, ALI), await total(db, BEN)];
      const weekBefore = await total(db, ALI, new Date(Date.now() - 7 * 864e5).toISOString());
      const v = await one(db, `select public.uhm_panel_void('quiz',$1,'سوال اشتباه',$2,'Admin')`, [r, ADMIN]);
      assertEquals([v.ok, v.total], [true, 15]);
      assertEquals([await total(db, ALI), await total(db, BEN)], [before[0] - 11, before[1] - 4]);
      // compensation is dated 9 days ago: this week's table is untouched
      assertEquals(await total(db, ALI, new Date(Date.now() - 7 * 864e5).toISOString()), weekBefore);
      assertEquals(
        (await one(db, `select public.uhm_panel_void('quiz',$1,'',$2,'A')`, [r, ADMIN])).error,
        "already_void",
      );
      const recent = await one(db, `select public.uhm_panel_recent($1, 100)`, [CHAT]);
      assert(recent.find((g: any) => g.kind === "quiz" && Number(g.id) === r).voided);
      await one(db, `select public.uhm_panel_undo($1,$2,'Admin')`, [v.audit_id, ADMIN]);
      assertEquals([await total(db, ALI), await total(db, BEN)], before);
      const open = await funRound(db, "word");
      assertEquals(
        (await one(db, `select public.uhm_panel_void('word',$1,'',$2,'A')`, [open, ADMIN])).error,
        "still_open",
      );
    });

    await t.step("bulk points go to every participant", async () => {
      const r = await funRound(db, "either", "done");
      await db.query(
        `insert into uhm_fun_votes (round_id,user_id,user_name,choice) values ($1,$2,'Ali',0),($1,$3,'Ben',1)`,
        [r, ALI, BEN],
      );
      const b = await one(db, `select public.uhm_panel_bulk_points('either',$1,3,'جایزه',$2,'Admin')`, [r, ADMIN]);
      assertEquals([b.ok, b.count], [true, 2]);
      assertEquals(
        Number(
          await one(db, `select sum(points) from uhm_score_events where game_kind='admin' and source_id=$1`, [
            b.audit_id,
          ]),
        ),
        6,
      );
    });

    await t.step("suspiciously fast answers raise one alert each", async () => {
      await db.exec(`update uhm_fun_rounds set state = 'done' where state = 'open';
                     update uhm_panel_alerts set sent_at = now(), seen_at = now();`); // earlier steps' instant votes
      const q = await funRound(db, "quiz");
      await db.query(`insert into uhm_fun_votes (round_id,user_id,user_name,choice) values ($1,$2,'Ali',1)`, [q, ALI]); // correct, instant
      await db.query(`insert into uhm_fun_votes (round_id,user_id,user_name,choice) values ($1,$2,'Ben',0)`, [q, BEN]); // wrong
      const n = await funRound(db, "number");
      await db.query(`update uhm_fun_rounds set secret_answer='4821' where id=$1`, [n]);
      await db.query(
        `insert into uhm_fun_guesses (round_id,chat_id,user_id,user_name,guess,feedback) values ($1,$2,$3,'Ben','4821','GGGG')`,
        [n, CHAT, BEN],
      );
      assert(await one(db, `select public.uhm_panel_has_work()`));
      const taken = await one(db, `select public.uhm_panel_alerts_take(10)`);
      assertEquals(taken.map((a: any) => a.kind).sort(), ["fast_number", "fast_quiz"]);
      assertEquals((await one(db, `select public.uhm_panel_alerts_take(10)`)).length, 0);
      assertEquals((await one(db, `select public.uhm_panel_live($1)`, [CHAT])).alerts, 2);
      await one(db, `select public.uhm_panel_alerts_seen($1)`, [CHAT]);
      assertEquals((await one(db, `select public.uhm_panel_live($1)`, [CHAT])).alerts, 0);
      // admins are never suspects: their alerts are dropped
      await db.query(`insert into uhm_fun_votes (round_id,user_id,user_name,choice) values ($1,$2,'Admin',1)`, [
        q,
        ADMIN,
      ]);
      assertEquals(await one(db, `select public.uhm_panel_alerts_ignore($1::bigint[])`, [[ADMIN]]), 1);
      assertEquals((await one(db, `select public.uhm_panel_alerts_take(10)`)).length, 0);
    });

    await t.step("profile, people, weeks, stats, audit and notes answer", async () => {
      await db.query(
        `insert into uhm_chat_members (chat_id,user_id,username_lower,display_name) values ($1,$2,'ali_x','Ali')`,
        [CHAT, ALI],
      );
      const note = await one(db, `select public.uhm_panel_note_add($1,$2,'بازیکن خوب',$3,'Admin')`, [CHAT, ALI, ADMIN]);
      assert(note.ok);
      const p = await one(db, `select public.uhm_panel_profile($1,$2)`, [CHAT, ALI]);
      assertEquals([p.name, p.username, p.notes.length, p.hours.length, p.weeks.length], ["Ali", "ali_x", 1, 24, 12]);
      assert(p.games.find((g: any) => g.game === "quiz"));
      assert(p.all.rank >= 1);
      const people = await one(db, `select public.uhm_panel_people($1,'ali')`, [CHAT]);
      assertEquals(people.map((x: any) => Number(x.user_id)), [ALI]);
      const weeks = await one(db, `select public.uhm_panel_weeks($1)`, [CHAT]);
      assert(weeks.length >= 1 && weeks[0].top.length >= 1);
      const stats = await one(db, `select public.uhm_panel_stats($1)`, [CHAT]);
      assertEquals(stats.daily.length, 14);
      assert(stats.kpi.games_all >= 1);
      const audit = await one(db, `select public.uhm_panel_audit_list($1, null, 200)`, [CHAT]);
      assert(audit.length > 10 && audit.some((a: any) => a.action === "void"));
      assertEquals((await one(db, `select public.uhm_panel_note_delete($1,$2)`, [note.id, ADMIN])).ok, true);
      const chats = await one(db, `select public.uhm_panel_chats()`);
      assertEquals(Number(chats[0].id), CHAT);
    });

    await t.step("panel functions and tables are service_role only", async () => {
      for (const role of ["anon", "authenticated"]) {
        assertEquals(
          await one(
            db,
            `select has_function_privilege($1, 'public.uhm_panel_points(bigint,bigint,text,integer,text,bigint,text)', 'execute')`,
            [role],
          ),
          false,
        );
        assertEquals(await one(db, `select has_table_privilege($1, 'public.uhm_panel_bans', 'select')`, [role]), false);
      }
      assertEquals(
        await one(db, `select has_function_privilege('service_role', 'public.uhm_panel_live(bigint)', 'execute')`),
        true,
      );
    });
  },
});
