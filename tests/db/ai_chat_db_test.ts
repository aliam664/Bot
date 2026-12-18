// Runs the chat / behaviour / photo-contest migration on top of the earlier assistant
// migrations on a real PostgreSQL (PGlite): who may start a chat turn, the 1.5 s merge, the
// memory, the hidden caps (one notice), offences and the 30 s ignore, one photo a day,
// duplicates, the ranking (best photo per member, ties art → quality → realism → focus),
// the Friday league points (+10 / +6 / +3, once), photos queued for the automatic answers,
// the useful context, the panel and the grants.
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
  /_uhm_ai_providers\.sql$/,
  /_uhm_ai_chat\.sql$/,
  /_uhm_ai_photo_admins\.sql$/,
  /_uhm_ai_photo_archive\.sql$/,
  /_uhm_ai_chat_memory\.sql$/,
].map(read);
const CHAT = -1005551112222;
const OTHER = -1005553334444;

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
create table public.uhm_score_events (id bigint generated always as identity primary key, chat_id bigint not null,
  user_id bigint not null, user_name text not null, game_kind text not null
  check (game_kind in ('dooz','word','number','either','chain','quiz','duel','bonus','medal','wordle','admin')),
  source_id bigint not null, event_key text not null, points int not null check (points > 0),
  occurred_at timestamptz not null default now(), unique (game_kind, source_id, user_id, event_key));
`;

async function one(db: PGlite, sql: string, params: unknown[] = []): Promise<any> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
}

let update = 5000;
function say(db: PGlite, id: number, user: number, extra: Record<string, unknown>, ago = 0) {
  return one(db, "select public.uhm_dash_record($1, $2::jsonb)", [
    update++,
    JSON.stringify({
      message_id: id,
      date: Math.floor(Date.now() / 1000) - ago,
      chat: { id: CHAT, type: "supergroup", title: "UHM Chat" },
      from: { id: user, is_bot: false, first_name: "U" + user },
      ...extra,
    }),
  ]);
}

const push = (db: PGlite, user: number, message: number, text: string, reply: number | null, mentioned: boolean) =>
  one(db, "select public.uhm_ai_chat_push($1, $2, $3, $4, $5, $6)", [CHAT, user, message, text, reply, mentioned]);
const claim = (db: PGlite, id: number, unlimited = false) =>
  one(db, "select public.uhm_ai_chat_claim($1, $2)", [id, unlimited]);
const reply = (db: PGlite, user: number, message: number, text: string, kind = "chat") =>
  one(db, "select public.uhm_ai_chat_reply($1, $2, $3, $4, $5)", [CHAT, user, message, text, kind]);
const take = (db: PGlite, user: number, message: number, uid: string, chat = CHAT, unlimited = false) =>
  one(db, "select public.uhm_ai_photo_take($1, $2, $3, $4, $5, $6, $7)", [
    chat,
    user,
    "U" + user,
    message,
    "F" + uid,
    uid,
    unlimited,
  ]);
const scores = (base: number, art = base) =>
  JSON.stringify({
    art,
    quality: base,
    realism: base,
    focus: base,
    light: base,
    composition: base,
    color: base,
    angle: base,
    detail: base,
    mood: base,
  });
const save = (db: PGlite, id: number, total: number, s: string) =>
  one(db, "select public.uhm_ai_photo_save($1, $2, $3::jsonb, 2, '{}'::jsonb)", [id, total, s]);

Deno.test({
  name: "ai chat / behaviour / photos migration",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(SETUP);
    for (const m of MIGRATIONS) await db.exec(m);
    await db.exec(`update public.uhm_ai_settings set kb_chat = ${CHAT}, kb_enabled = true`);

    await t.step("defaults: chat on, 200 / 2000 a day, 15 min, behaviour on, photos on", async () => {
      const v = await one(db, "select public.uhm_ai_chat_view()");
      assertEquals(v.settings, {
        enabled: true,
        chat: "on",
        user_daily: 200,
        group_daily: 2000,
        keep: 15,
        mod: "on",
        photo: true,
        photo_daily: 3,
        memory: true,
        remind: true,
      });
      assertEquals([v.offenses, v.photos, v.people, v.memories, v.reminders], [[], [], 0, 0, 0]);
      assertEquals(await one(db, "select public.uhm_ai_mod_mode()"), "on");
    });

    await t.step(
      "chat turns: a tag, or a reply to a message of the assistant — not to other bot messages",
      async () => {
        assert((await push(db, 501, 10, "سلام", null, true))?.id, "tag");
        assertEquals(await push(db, 502, 11, "خخخ", 600, false), null, "a game message");
        await one(db, "select public.uhm_ai_bot_msg_add($1, 600, 'answer', 502)", [CHAT]);
        await one(db, "select public.uhm_ai_bot_msg_add($1, 600, 'answer', 502)", [CHAT]); // once
        assert((await push(db, 502, 12, "خخخ", 600, false))?.id, "reply to the assistant");
        assertEquals(await push(db, 502, 13, "x", null, false), null);
        assertEquals(await one(db, "select public.uhm_ai_chat_push(5, 1, 1, 'x', null, true)"), null, "private");
        await db.exec("update public.uhm_ai_settings set chat_mode = 'off'");
        assertEquals(await push(db, 501, 14, "سلام", null, true), null, "chat off");
        await db.exec("update public.uhm_ai_settings set chat_mode = 'on', enabled = false");
        assertEquals(await push(db, 501, 15, "سلام", null, true), null, "assistant off");
        await db.exec("update public.uhm_ai_settings set enabled = true; delete from public.uhm_ai_chat_log");
      },
    );

    await t.step("merge: within the debounce only the newest message answers, with all texts", async () => {
      const a = (await push(db, 501, 20, "سلام", null, true)).id;
      const b = (await push(db, 501, 21, "یه سوال داشتم", 600, false)).id;
      const other = (await push(db, 503, 22, "من هم", null, true)).id;
      assertEquals(await claim(db, a), null, "a newer one waits");
      const c = await claim(db, b);
      assertEquals([c.ok, c.message_id, c.texts, c.memory, c.mod, c.keep], [
        true,
        21,
        ["سلام", "یه سوال داشتم"],
        [],
        "on",
        15,
      ]);
      assertEquals(await claim(db, b), null, "claimed once");
      assertEquals((await claim(db, other)).texts, ["من هم"], "per member");
      await reply(db, 501, 900, "سلام رفیق! بپرس");
      assertEquals(
        await one(db, "select count(*)::int from public.uhm_ai_bot_messages where chat_id = $1 and message_id = 900", [
          CHAT,
        ]),
        1,
        "a reply to the answer is a chat turn",
      );
      const next = await claim(db, (await push(db, 501, 23, "وردل چیه", 900, false)).id);
      assertEquals(next.memory, [
        { role: "user", text: "سلام" },
        { role: "user", text: "یه سوال داشتم" },
        { role: "bot", text: "سلام رفیق! بپرس" },
      ]);
      await db.exec("update public.uhm_ai_chat_log set created_at = now() - interval '50 minutes'");
      const old = await claim(db, (await push(db, 501, 24, "باز سلام", null, true)).id);
      assertEquals(old.memory, [], "memory: 45 minutes");
      const today = await one(db, "select public.uhm_ai_chat_view()");
      assertEquals(today.today.chat_chat, 1);
    });

    await t.step("hidden caps: per member and group, one notice a day, bot admins unlimited", async () => {
      await one(db, "select public.uhm_ai_chat_settings_update(p_user_daily => 1, p_group_daily => 3)");
      await db.exec("delete from public.uhm_ai_chat_log");
      await reply(db, 501, 901, "x");
      const c = await claim(db, (await push(db, 501, 30, "باز", null, true)).id);
      assertEquals([c.ok, c.reason, c.limit, c.notice], [false, "user_daily", 1, true]);
      await one(db, "select public.uhm_ai_chat_cap_noted($1, 501, 'user_daily')", [CHAT]);
      const again = await claim(db, (await push(db, 501, 31, "باز", null, true)).id);
      assertEquals([again.ok, again.notice], [false, false]);
      assertEquals((await claim(db, (await push(db, 501, 32, "باز", null, true)).id, true)).ok, true, "unlimited");
      await reply(db, 502, 902, "x");
      await reply(db, 503, 903, "x");
      const g = await claim(db, (await push(db, 504, 33, "سلام", null, true)).id);
      assertEquals([g.ok, g.reason, g.notice], [false, "group_daily", true]);
      const v = await one(db, "select public.uhm_ai_chat_view()");
      assert(!Object.keys(v.today).some((k) => k.startsWith("chat_cap_")), "notices are not panel numbers");
      await one(db, "select public.uhm_ai_chat_settings_update(p_user_daily => 200, p_group_daily => 2000)");
      await one(db, "select public.uhm_ai_chat_settings_update(p_user_daily => 99999, p_keep => 0, p_mod => 'bad')");
      const s = (await one(db, "select public.uhm_ai_chat_view()")).settings;
      assertEquals([s.user_daily, s.keep, s.mod], [5000, 1, "on"], "clamped, invalid ignored");
      await one(db, "select public.uhm_ai_chat_settings_update(p_user_daily => 200, p_keep => 15)");
    });

    await t.step("offences: logged, counted for 24 h (admins not), 30 s ignore blocks chat turns", async () => {
      await one(db, "select public.uhm_ai_offense_add($1, 601, 'Bad', 'mild', 'توهین', 'خنگ', 'warn')", [CHAT]);
      await one(db, "select public.uhm_ai_offense_add($1, 601, 'Bad', 'medium', 'فحش', 'x', 'mute')", [CHAT]);
      await one(db, "select public.uhm_ai_offense_add($1, 602, 'Adm', 'severe', 'x', 'x', 'admin')", [CHAT]);
      assertEquals(await one(db, "select public.uhm_ai_offense_prior($1, 601)", [CHAT]), 2);
      assertEquals(await one(db, "select public.uhm_ai_offense_prior($1, 602)", [CHAT]), 0, "admins");
      await db.exec("update public.uhm_ai_offenses set created_at = now() - interval '25 hours' where level = 'mild'");
      assertEquals(await one(db, "select public.uhm_ai_offense_prior($1, 601)", [CHAT]), 1);
      await one(db, "select public.uhm_ai_offense_add($1, 603, 'N', 'medium', 'x', 'x', 'ignore', 30)", [CHAT]);
      assertEquals(await push(db, 603, 40, "سلام", null, true), { ignored: true });
      await db.exec("update public.uhm_ai_offenses set ignore_until = now() - interval '1 second' where user_id = 603");
      assert((await push(db, 603, 41, "سلام", null, true))?.id);
      const lvl = await one(db, "select public.uhm_ai_offense_add($1, 604, 'N', 'weird', 'x', 'x', 'weird', 99999)", [
        CHAT,
      ]);
      const row = await one(db, "select to_jsonb(o) from public.uhm_ai_offenses o where id = $1", [lvl]);
      assertEquals([row.level, row.action], ["medium", "none"]);
      assert(Date.parse(row.ignore_until) - Date.now() <= 601_000, "at most 10 minutes");
      const v = await one(db, "select public.uhm_ai_chat_view()");
      assertEquals(v.offenses.length, 5);
      assertEquals([v.today.mod_mute, v.today.mod_warn], [1, 1]);
      await db.exec("update public.uhm_ai_settings set mod_mode = 'warn'");
      assertEquals(await one(db, "select public.uhm_ai_mod_mode()"), "warn");
      await db.exec("update public.uhm_ai_settings set mod_mode = 'on'");
    });

    await t.step("league week: Saturday → Friday", async () => {
      assertEquals(await one(db, "select public.uhm_ai_week_of('2026-12-05')::text"), "2026-12-05"); // Saturday
      assertEquals(await one(db, "select public.uhm_ai_week_of('2026-12-11')::text"), "2026-12-05"); // Friday
      assertEquals(await one(db, "select public.uhm_ai_week_of('2026-12-12')::text"), "2026-12-12");
      assertEquals(await one(db, "select public.uhm_ai_week_of('2026-12-07')::text"), "2026-12-05"); // Monday
    });

    await t.step(
      "photos: three a day (pending too), duplicates keep the earlier score, a dropped one frees a slot",
      async () => {
        const a = await take(db, 701, 100, "u1");
        assertEquals([a.ok, a.left], [true, 2]);
        const b = await take(db, 701, 101, "u2");
        assertEquals([b.ok, b.left], [true, 1], "two photos sent together both pass");
        const c = await take(db, 701, 102, "u3");
        assertEquals([c.ok, c.left], [true, 0]);
        const busy = await take(db, 701, 103, "u4");
        assertEquals([busy.ok, busy.reason, busy.limit, busy.count, busy.pending], [false, "daily", 3, 3, true]);
        const s = await save(db, a.id, 72.5, scores(7.25));
        assertEquals(
          [s.week_rank, s.week_photos, s.week_people, s.all_rank, s.all_photos, s.count, s.left, s.limit, s.extra],
          [1, 1, 1, 1, 1, 1, 0, 3, false],
        );
        await save(db, b.id, 60, scores(6));
        await save(db, c.id, 80, scores(8));
        await one(db, "select public.uhm_ai_photo_media($1, '1/3.jpg', 900)", [c.id]);
        const full = await take(db, 701, 104, "u5");
        assertEquals([full.reason, Number(full.total), full.message_id, full.pending, full.count], [
          "daily",
          80,
          900,
          false,
          3,
        ], "the last photo of today, through the bot's card");
        const dup = await take(db, 702, 105, "u1");
        assertEquals([dup.reason, Number(dup.total), dup.user_id, dup.message_id], ["dup", 72.5, 701, 100]);
        assertEquals((await take(db, 702, 105, "u1", OTHER)).ok, true, "per group");
        const d = await take(db, 703, 106, "u6");
        await take(db, 703, 107, "u7");
        await take(db, 703, 108, "u8");
        assertEquals((await take(db, 703, 109, "u9")).reason, "daily");
        await one(db, "select public.uhm_ai_photo_drop($1)", [d.id]);
        assertEquals((await take(db, 703, 109, "u9")).ok, true, "free again");
        assertEquals(await save(db, a.id, 99, scores(9.9)), null, "saved once");
        await one(db, "select public.uhm_ai_chat_settings_update(p_photo_daily => 1)");
        assertEquals((await take(db, 704, 110, "v1")).left, 0, "the limit comes from the settings");
        assertEquals((await take(db, 704, 111, "v2")).limit, 1);
        await one(db, "select public.uhm_ai_chat_settings_update(p_photo_daily => 99)");
        assertEquals((await one(db, "select public.uhm_ai_chat_view()")).settings.photo_daily, 20, "clamped 1–20");
        await one(db, "select public.uhm_ai_chat_settings_update(p_photo_daily => 3)");
        await db.exec("update public.uhm_ai_settings set photo_mode = false");
        assertEquals((await take(db, 705, 112, "v3")).reason, "off");
        await db.exec("update public.uhm_ai_settings set photo_mode = true");
        const p = await one(db, "select to_jsonb(p) from public.uhm_ai_photos p where id = $1", [a.id]);
        assertEquals([Number(p.c_art), Number(p.total), p.status, p.judges], [7.3, 72.5, "scored", 2], "0.1 precision");
      },
    );

    await t.step("the bot's copy and card: stored once, kept when only one is known, shown in the panel", async () => {
      const r = await take(db, 710, 120, "m1");
      await save(db, r.id, 70, scores(7));
      await one(db, "select public.uhm_ai_photo_media($1, $2, null)", [r.id, "1001/1.jpg"]);
      await one(db, "select public.uhm_ai_photo_media($1, null, 950)", [r.id]);
      const g = await one(db, "select public.uhm_ai_photo_get($1)", [r.id]);
      assertEquals([g.path, g.card_id, g.message_id, g.file_id, g.status], ["1001/1.jpg", 950, 120, "Fm1", "scored"]);
      assertEquals(await one(db, "select public.uhm_ai_photo_get(-1)"), null);
      const v = await one(db, "select public.uhm_ai_chat_view()");
      const row = v.photos.find((x: any) => x.id === r.id);
      assertEquals([row.card_id, row.saved], [950, true]);
      // an admin pastes the link of the bot's card
      const rm = await one(db, "select public.uhm_ai_photo_remove(p_chat => $1, p_message => 950)", [CHAT]);
      assertEquals([rm.ok, rm.id, rm.card_id], [true, r.id, 950]);
      assertEquals((await one(db, "select public.uhm_ai_photo_get($1)", [r.id])).status, "removed");
    });

    await t.step(
      "ranking: every photo is a row (a member can appear several times); ties art → quality → realism → focus",
      async () => {
        await db.exec(`delete from public.uhm_ai_photos where chat_id = ${CHAT}`);
        const add = async (user: number, msg: number, total: number, s: string, daysAgo = 0) => {
          const r = await take(db, user, msg, "x" + msg);
          await save(db, r.id, total, s);
          await db.exec(
            `update public.uhm_ai_photos set day = day - ${daysAgo}, week_start = public.uhm_ai_week_of(day - ${daysAgo}),
                    card_id = ${msg + 1000}
           where id = ${r.id}`,
          );
          return r.id;
        };
        await add(801, 1, 60, scores(6));
        const best801 = await add(801, 2, 70, scores(7));
        await add(802, 3, 70, scores(7, 7.5));
        await add(803, 4, 80, scores(8), 400);
        await add(801, 5, 65, scores(6.5));
        const top = await one(db, "select public.uhm_ai_photo_top($1, 801)", [CHAT]);
        assertEquals(top.week.map((x: any) => [x.rank, x.user_id, Number(x.total)]), [
          [1, 802, 70],
          [2, 801, 70],
          [3, 801, 65],
          [4, 801, 60],
        ], "802 wins the tie on art; all photos of 801 are listed");
        assertEquals(top.week[1].id, best801);
        assertEquals(top.week[0].card_id, 1003, "links can open the bot's card");
        assertEquals([top.week_photos, top.week_people, top.limit], [4, 2, 3]);
        assertEquals(top.all.map((x: any) => x.user_id), [803, 802, 801, 801, 801]);
        assertEquals(
          [top.mine.count, top.mine.week_rank, top.mine.week_count, top.mine.all_rank, top.mine.today, top.mine.limit],
          [3, 2, 3, 3, 3, 3],
        );
        assertEquals(top.mine.best.card_id, 1002);
        const r = await one(db, "select public.uhm_ai_photo_remove(p_chat => $1, p_message => 3)", [CHAT]);
        assertEquals([r.ok, r.user_id], [true, 802]);
        assertEquals(
          (await one(db, "select public.uhm_ai_photo_remove(p_chat => $1, p_message => 3)", [CHAT])).ok,
          false,
        );
        const after = await one(db, "select public.uhm_ai_photo_top($1, null)", [CHAT]);
        assertEquals(after.week.map((x: any) => x.user_id), [801, 801, 801]);
        assertEquals(after.mine, null);
        const people =
          (await db.query<any>("select user_id, rn from public.uhm_ai_photo_people($1, null)", [CHAT])).rows;
        assertEquals(people.map((x) => [Number(x.user_id), Number(x.rn)]), [[803, 1], [801, 2]], "best per member");
      },
    );

    await t.step(
      "bot admins: no daily limit (extra photos never take a slot), all listed, duplicates still caught",
      async () => {
        await db.exec(`delete from public.uhm_ai_photos where chat_id = ${CHAT}`);
        for (let i = 0; i < 3; i++) await save(db, (await take(db, 750, 200 + i, "a" + i)).id, 50 + i, scores(5));
        assertEquals((await take(db, 750, 203, "a3")).reason, "daily", "without the flag: the usual limit");
        const ids: number[] = [];
        for (let i = 0; i < 4; i++) {
          const x = await take(db, 750, 210 + i, "b" + i, CHAT, true);
          assertEquals([x.ok, x.left], [true, null]);
          const s = await save(db, x.id, 80 + i, scores(8));
          assertEquals([s.left, s.extra], [null, true]);
          ids.push(x.id);
        }
        assertEquals((await take(db, 750, 220, "a1", CHAT, true)).reason, "dup");
        const top = await one(db, "select public.uhm_ai_photo_top($1, 750)", [CHAT]);
        assertEquals(top.week.length, 7, "all four photos of the admin are listed (+ the three normal ones)");
        assertEquals([top.mine.count, Number(top.mine.best.total), top.mine.today], [7, 83, 3]);
      },
    );

    await t.step("Friday night: three different members (best photo each) get +10 / +6 / +3, once", async () => {
      await db.exec(`delete from public.uhm_ai_photos where chat_id = ${CHAT}`);
      for (
        const [user, msg, total] of [[901, 1, 81], [901, 2, 79], [902, 3, 74], [903, 4, 70.1], [904, 5, 60]] as const
      ) {
        const r = await take(db, user, msg, "w" + msg);
        await save(db, r.id, total, scores(total / 10));
        if (msg === 1) await one(db, "select public.uhm_ai_photo_media($1, '1001/w1.jpg', 7001)", [r.id]);
      }
      // (only meaningful outside Friday night in Tehran; the suite may well run on a Friday evening)
      if (!(await one(db, "select public.uhm_ai_photo_week_due()"))) {
        assertEquals(await one(db, "select public.uhm_ai_photo_week_claim()"), [], "not due outside Friday night");
      }
      await db.exec(`create or replace function public.uhm_ai_photo_week_due() returns boolean
        language sql as $$ select true $$`);
      const list = await one(db, "select public.uhm_ai_photo_week_claim()");
      const w = list.find((x: any) => x.chat_id === CHAT);
      assertEquals([w.people, w.photos], [4, 5]);
      assertEquals(w.top.map((x: any) => [x.rank, x.user_id, x.points]), [[1, 901, 10], [2, 902, 6], [3, 903, 3]]);
      assertEquals([w.top[0].file_id, w.top[0].card_id, w.top[0].path], ["Fw1", 7001, "1001/w1.jpg"]);
      const ev = (await db.query<any>(
        "select user_id, points, game_kind, event_key from public.uhm_score_events order by points desc",
      )).rows;
      assertEquals(ev.map((e) => [Number(e.user_id), e.points, e.game_kind]), [[901, 10, "photo"], [902, 6, "photo"], [
        903,
        3,
        "photo",
      ]]);
      assert(String(ev[0].event_key).startsWith("week:"));
      const again = await one(db, "select public.uhm_ai_photo_week_claim()");
      assertEquals(again.filter((x: any) => x.chat_id === CHAT), [], "announced once");
      assertEquals(await one(db, "select count(*)::int from public.uhm_score_events"), 3);
    });

    await t.step("automatic answers: photos (also without a caption) are queued with their file", async () => {
      await db.exec("update public.uhm_ai_settings set auto_plain = 'on', auto_owner = 'on'");
      await say(db, 3001, 501, { photo: [{ file_id: "S" }, { file_id: "BIGF", file_unique_id: "bu" }] });
      await say(db, 3002, 501, { text: "دمت گرم" });
      const q = await one(db, "select to_jsonb(q) from public.uhm_ai_auto_queue q where message_id = 3001");
      assertEquals([q.photo_file, q.body], ["BIGF", ""]);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_auto_queue where message_id = 3002"), 0);
      const inbox = await one(db, "select to_jsonb(i) from public.uhm_ai_kb_inbox i where message_id = 3001");
      assertEquals([inbox.kind, inbox.file_id], ["photo", "BIGF"]);
      await db.exec("update public.uhm_ai_auto_queue set due_at = now() - interval '1 second'");
      const t2 = await one(db, "select public.uhm_ai_auto_take(6)");
      assertEquals(t2.items.find((x: any) => x.message_id === 3001).photo, "BIGF");
    });

    await t.step("automatic answers: replies of members come as context; only helpers mean 'answered'", async () => {
      await say(db, 3100, 501, { text: "فرمونم برعکس میچرخه چیکار کنم؟" }, 30);
      await say(db, 3099, 505, { text: "کسی پک جدید رو نصب کرده" }, 60);
      const id = await one(db, "select id from public.uhm_ai_auto_queue where message_id = 3100");
      await say(db, 3101, 502, {
        text: "منم همین مشکلو دارم",
        reply_to_message: { message_id: 3100, from: { id: 501 } },
      });
      let ctx = await one(db, "select public.uhm_ai_auto_context($1, $2)", [id, [7001]]);
      assertEquals(ctx.answered, false);
      assertEquals(ctx.replies, [{ kind: "text", body: "منم همین مشکلو دارم" }]);
      assertEquals(ctx.around, ["کسی پک جدید رو نصب کرده"]);
      await say(db, 3102, 7001, {
        text: "از Controls درستش کن",
        reply_to_message: { message_id: 3100, from: { id: 501 } },
      });
      ctx = await one(db, "select public.uhm_ai_auto_context($1, $2)", [id, [7001]]);
      assertEquals(ctx.answered, true);
    });

    await t.step("ready answers: LP for the light patch (the card-based ones need the approved cards)", async () => {
      const lp = await one(db, "select words from public.uhm_ai_quick where slug = 'lightpatch'");
      assert(lp.includes("lp"));
    });

    await t.step("memory: style counters, a rewrite every few turns, save / add / nick / forget / off", async () => {
      const turn = (user: number, words = 3, latin = false) =>
        one(db, "select public.uhm_ai_memory_turn($1, $2, $3, $4, 0, $5)", [CHAT, user, "U" + user, words, latin]);
      assertEquals((await turn(9001)).due, false);
      assertEquals((await turn(9001, 5, true)).due, false);
      const due = await turn(9001);
      assertEquals(due.due, true, "the first rewrite after 3 turns");
      assert(Array.isArray(due.turns));
      assertEquals(due.profile.facts, []);
      for (let i = 0; i < 5; i++) assertEquals((await turn(9001)).due, false);
      assertEquals((await turn(9001)).due, true, "then every 6 turns");

      await one(db, "select public.uhm_ai_memory_save($1, $2::jsonb, $3, $4)", [
        9001,
        JSON.stringify(["فرمان G29 داره", " ", "ماشینش M4"]),
        "کوتاه و شوخ",
        "کاپیتان",
      ]);
      let p = await one(db, "select public.uhm_ai_memory_get(9001)");
      assertEquals([p.facts, p.style, p.nick], [["فرمان G29 داره", "ماشینش M4"], "کوتاه و شوخ", "کاپیتان"]);
      assertEquals(p.stats.msgs, 9);
      assertEquals(p.stats.latin, 1);
      // null nick keeps it; '' clears it
      await one(db, "select public.uhm_ai_memory_save(9001, $1::jsonb, 'x', null)", [JSON.stringify(["a b c"])]);
      assertEquals((await one(db, "select public.uhm_ai_memory_get(9001)")).nick, "کاپیتان");
      await one(db, "select public.uhm_ai_memory_save(9001, $1::jsonb, 'x', '')", [JSON.stringify(["a b c"])]);
      assertEquals((await one(db, "select public.uhm_ai_memory_get(9001)")).nick, null);

      for (let i = 0; i < 17; i++) await one(db, "select public.uhm_ai_memory_add(9001, 'U', $1)", [`نکته ${i}`]);
      await one(db, "select public.uhm_ai_memory_add(9001, 'U', 'نکته 3')");
      p = await one(db, "select public.uhm_ai_memory_get(9001)");
      assertEquals(p.facts.length, 15, "the newest 15");
      assertEquals(p.facts.at(-1), "نکته 3", "a repeated fact moves to the end, once");
      assertEquals(p.facts.filter((f: string) => f === "نکته 3").length, 1);
      assertEquals(await one(db, "select public.uhm_ai_memory_nick(9002, 'U', 'داداش')"), true);
      assertEquals((await one(db, "select public.uhm_ai_memory_get(9002)")).nick, "داداش");

      // the claim carries the profile and the live settings
      await db.exec("delete from public.uhm_ai_chat_log");
      const id = (await push(db, 9001, 4100, "سلام", null, true)).id;
      await db.exec("update public.uhm_ai_chat_log set created_at = now() - interval '5 seconds'");
      const c = await claim(db, id);
      assertEquals(c.profile.facts.length, 15);
      assertEquals(c.live, { photo: true, photo_daily: 3, memory: true, remind: true, mod: "on", keep: 15 });
      assertEquals(c.reminders, 0);

      assertEquals((await one(db, "select public.uhm_ai_chat_view()")).memories, 2);
      await one(db, "select public.uhm_ai_chat_settings_update(p_memory => false)");
      assertEquals(await one(db, "select public.uhm_ai_memory_get(9001)"), null, "off: not used");
      assertEquals((await turn(9001)).due, false, "off: nothing counted");
      assertEquals(await one(db, "select public.uhm_ai_memory_add(9001, 'U', 'x y z')"), false);
      await one(db, "select public.uhm_ai_chat_settings_update(p_memory => true)");

      assertEquals(await one(db, "select public.uhm_ai_memory_forget(9002)"), true);
      assertEquals(await one(db, "select public.uhm_ai_memory_forget(9002)"), false);
      assertEquals(await one(db, "select public.uhm_ai_memory_wipe()"), 1);
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_user_memory"), 0);
    });

    await t.step("reminders: 30 s – 31 days ahead, 5 waiting each, list / cancel, each sent once, off", async () => {
      const add = (user: number, due: string, body = "بازی") =>
        one(
          db,
          `select public.uhm_ai_remind_add($1, 12, $2, 'U', $3, now() + $4::interval, 4100)`,
          [CHAT, user, body, due],
        );
      assertEquals((await add(9101, "5 seconds")).reason, "time");
      assertEquals((await add(9101, "32 days")).reason, "time");
      assertEquals(
        (await one(db, "select public.uhm_ai_remind_add(5, 1, 9101, 'U', 'x', now() + interval '1 hour')")).reason,
        "bad",
      );
      for (let i = 1; i <= 5; i++) assertEquals((await add(9101, `${i} hours`, `کار ${i}`)).ok, true);
      const full = await add(9101, "6 hours");
      assertEquals([full.ok, full.reason], [false, "limit"]);
      assertEquals((await add(9102, "1 hour")).ok, true, "the limit is per member");
      const list = await one(db, `select public.uhm_ai_remind_list(${CHAT}, 9101)`);
      assertEquals(list.map((r: any) => r.body), ["کار 1", "کار 2", "کار 3", "کار 4", "کار 5"]);
      assertEquals(await one(db, `select public.uhm_ai_remind_cancel(${CHAT}, 9101, $1)`, [list[0].id]), 1);
      assertEquals(
        await one(db, `select public.uhm_ai_remind_cancel(${CHAT}, 9102, $1)`, [list[1].id]),
        0,
        "not theirs",
      );
      assertEquals((await one(db, "select public.uhm_ai_chat_view()")).reminders, 5);

      assertEquals(await one(db, "select public.uhm_ai_remind_due()"), false);
      await db.exec(`update public.uhm_ai_reminders set due_at = now() - interval '1 minute' where body = 'کار 2'`);
      assertEquals(await one(db, "select public.uhm_ai_remind_due()"), true);
      assertEquals(await one(db, "select public.uhm_ai_has_work()"), true);
      const got = await one(db, "select public.uhm_ai_remind_take(30)");
      assertEquals(got.map((r: any) => [r.body, r.user_id, r.thread_id, r.message_id]), [["کار 2", 9101, 12, 4100]]);
      assertEquals(await one(db, "select public.uhm_ai_remind_take(30)"), [], "once");
      assertEquals(await one(db, `select public.uhm_ai_remind_cancel(${CHAT}, 9101, null)`), 3);

      await one(db, "select public.uhm_ai_chat_settings_update(p_remind => false)");
      assertEquals((await add(9101, "1 hour")).reason, "off");
      await one(db, "select public.uhm_ai_chat_settings_update(p_remind => true)");
      // old ones are cleaned up after 7 days
      await db.exec("update public.uhm_ai_reminders set created_at = now() - interval '8 days', state = 'sent'");
      await one(db, "select public.uhm_ai_maintain()");
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_reminders"), 0);
    });

    await t.step("photos: the test account is scored but stays out of the rankings and league points", async () => {
      const r = await take(db, 7999822666, 4300, "u-test", CHAT, true);
      assert(r.ok, JSON.stringify(r));
      await save(db, r.id, 99.9, scores(10));
      const ranked = await one(
        db,
        `select count(*)::int from public.uhm_ai_photo_ranked(${CHAT}, null) where user_id = 7999822666`,
      );
      assertEquals(ranked, 0);
      const people = await one(
        db,
        `select count(*)::int from public.uhm_ai_photo_people(${CHAT}, null) where user_id = 7999822666`,
      );
      assertEquals(people, 0);
      assertEquals(await one(db, "select status from public.uhm_ai_photos where id = $1", [r.id]), "scored");
    });

    await t.step("cleanup and grants", async () => {
      await db.exec("update public.uhm_ai_chat_log set created_at = now() - interval '3 days'");
      await one(db, "select public.uhm_ai_maintain()");
      assertEquals(await one(db, "select count(*)::int from public.uhm_ai_chat_log"), 0);
      const fns = [
        "uhm_ai_chat_push(bigint,bigint,bigint,text,bigint,boolean)",
        "uhm_ai_chat_claim(bigint,boolean)",
        "uhm_ai_photo_take(bigint,bigint,text,bigint,text,text,boolean)",
        "uhm_ai_photo_week_claim()",
        "uhm_ai_offense_add(bigint,bigint,text,text,text,text,text,integer)",
        "uhm_ai_chat_view()",
        "uhm_ai_memory_turn(bigint,bigint,text,integer,integer,boolean)",
        "uhm_ai_memory_wipe()",
        "uhm_ai_remind_add(bigint,bigint,bigint,text,text,timestamptz,bigint)",
        "uhm_ai_remind_take(integer)",
      ];
      for (const f of fns) {
        assertEquals(await one(db, `select has_function_privilege('anon', 'public.${f}', 'execute')`), false, f);
        assertEquals(await one(db, `select has_function_privilege('service_role', 'public.${f}', 'execute')`), true, f);
      }
      for (
        const tbl of [
          "uhm_ai_photos",
          "uhm_ai_offenses",
          "uhm_ai_chat_log",
          "uhm_ai_bot_messages",
          "uhm_ai_user_memory",
          "uhm_ai_reminders",
        ]
      ) {
        assertEquals(await one(db, `select has_table_privilege('anon', 'public.${tbl}', 'select')`), false, tbl);
      }
    });
  },
});
