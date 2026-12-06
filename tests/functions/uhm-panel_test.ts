// uhm-panel (admin Mini App API) end to end with fake Telegram + database.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, forwards, response, runFunction, telegramCalls } from "../support/harness.ts";
import { ADMIN, hook, job, privateMsg } from "../support/updates.ts";
import { FAKE_ENV, installEnv, type Scenario } from "../support/world.ts";

installEnv(); // before any module reads _shared/env.ts

const { signInitData, verifyInitData } = await import("../../supabase/functions/uhm-panel/auth.ts");
const { fingerprint, liveStream } = await import("../../supabase/functions/uhm-panel/stream.ts");
const { winnersText } = await import("../../supabase/functions/uhm-panel/text.ts");

const TOKEN = FAKE_ENV.TELEGRAM_BOT_TOKEN;
const NOW = Math.floor(Date.parse("2026-12-05T10:00:03.000Z") / 1000);
const CHAT = -1001234567890;

const init = (id = 111, authDate = NOW - 60) =>
  signInitData({
    auth_date: String(authDate),
    query_id: "AAH",
    user: JSON.stringify({ id, first_name: "Sara", last_name: "Admin" }),
  }, TOKEN);

async function call(body: unknown, extra: Partial<Scenario> = {}, initData?: string) {
  const headers: Record<string, string> = { "x-telegram-init-data": initData ?? await init() };
  return await runFunction("uhm-panel", { name: "panel", request: { headers, body }, ...extra });
}
const json = (t: any[]) => JSON.parse(response(t).text);
const rpcBody = (t: any[], name: string) => dbCalls(t).find((c) => c.path === `rpc/uhm_panel_${name}`)?.body;

// ── auth ────────────────────────────────────────────────────────────────────
Deno.test("initData: a Telegram-signed string verifies; tampering, age and garbage are refused", async () => {
  const good = await init(111, NOW - 60);
  const ok = await verifyInitData(good, TOKEN, 86400, NOW);
  assert(ok.ok && ok.user.id === 111 && ok.user.name === "Sara Admin", "valid initData accepted");

  const tampered = good.replace("Sara", "Eve");
  assertEquals((await verifyInitData(tampered, TOKEN, 86400, NOW)).ok, false);
  assertEquals(await verifyInitData(good, "1:other-token", 86400, NOW), { ok: false, code: "bad_auth" });
  assertEquals(await verifyInitData(await init(111, NOW - 90000), TOKEN, 86400, NOW), { ok: false, code: "expired" });
  assertEquals(await verifyInitData("", TOKEN, 86400, NOW), { ok: false, code: "bad_auth" });
  assertEquals(await verifyInitData("user=%7B%7D&hash=zz", TOKEN, 86400, NOW), { ok: false, code: "bad_auth" });
});

Deno.test("CORS preflight and access control", async () => {
  const pre = await runFunction("uhm-panel", { name: "options", request: { method: "OPTIONS" } });
  assertEquals(response(pre).status, 204);

  const none = await call({ op: "me" }, {}, "");
  assertEquals([response(none).status, json(none).error], [401, "bad_auth"]);

  const old = await call({ op: "me" }, {}, await init(111, NOW - 90000));
  assertEquals([response(old).status, json(old).error], [401, "expired"]);

  const stranger = await call({ op: "me" }, {}, await init(999));
  assertEquals([response(stranger).status, json(stranger).error], [403, "forbidden"]);
  assertEquals(dbCalls(stranger).length, 0);

  const bad = await call("not json");
  assertEquals(json(bad).error, "bad_json");
  const unknown = await call({ op: "drop_tables" });
  assertEquals([response(unknown).status, json(unknown).error], [400, "unknown_op"]);
});

// ── reads ───────────────────────────────────────────────────────────────────
Deno.test("me: the admin and their groups", async () => {
  const t = await call({ op: "me" }, { db: { "rpc:uhm_panel_chats": [{ id: CHAT, title: "UHM" }] } });
  assertEquals(json(t).data, {
    user: { id: 111, name: "Sara Admin", username: null },
    chats: [{ id: CHAT, title: "UHM" }],
  });
});

Deno.test("board: this week from the league clock, with last week's rank for ▲▼", async () => {
  const t = await call({ op: "board", chat: CHAT, period: "week" }, {
    db: {
      "rpc:uhm_iran_week_start": "2026-12-04T20:30:00+00:00",
      "rpc:uhm_panel_board": (b: any) =>
        b.p_since.startsWith("2026-12-04")
          ? [{ rank: 1, user_id: 7, name: "A", total: 30 }, { rank: 2, user_id: 8, name: "B", total: 20 }]
          : [{ rank: 1, user_id: 8, name: "B", total: 50 }],
    },
  });
  const d = json(t).data;
  assertEquals(d.since, "2026-12-04T20:30:00.000Z");
  assertEquals(d.rows.map((r: any) => [r.user_id, r.prev_rank, r.prev_total]), [[7, null, 0], [8, 1, 50]]);
  const boards = dbCalls(t).filter((c) => c.path === "rpc/uhm_panel_board").map((c) => c.body);
  assertEquals(boards[1], { p_chat: CHAT, p_since: "2026-11-27T20:30:00.000Z", p_until: "2026-12-04T20:30:00.000Z" });
});

Deno.test("bad arguments never reach the database", async () => {
  const t = await call({ op: "profile", chat: CHAT, user: "1; drop" });
  assertEquals([response(t).status, json(t).error], [400, "bad_user"]);
  assertEquals(dbCalls(t).length, 0);
  const p = await call({ op: "points", chat: 5, user: 7, points: 3 });
  assertEquals(json(p).error, "bad_chat");
});

// ── writes ──────────────────────────────────────────────────────────────────
Deno.test("points: completely silent — nobody is told, the admin is logged by the database", async () => {
  const t = await call({ op: "points", chat: CHAT, user: 7, name: "Ali", points: -5, reason: "تقلب" }, {
    db: { "rpc:uhm_panel_points": { ok: true, audit_id: 9, name: "Ali" } },
  });
  assertEquals(json(t).data, { ok: true, audit_id: 9, name: "Ali" });
  assertEquals(rpcBody(t, "points"), {
    p_chat: CHAT,
    p_user: 7,
    p_name: "Ali",
    p_points: -5,
    p_reason: "تقلب",
    p_admin: 111,
    p_admin_name: "Sara Admin",
  });
  assertEquals(telegramCalls(t).length, 0);
});

Deno.test("set_clean: tidy game chat mode per game, quietly (not a sensitive action)", async () => {
  const t = await call({ op: "set_clean", chat: CHAT, game: "number", mode: "last5" }, {
    db: { "rpc:uhm_panel_set_clean": { ok: true, audit_id: 5, settings: { clean: { number: "last5" } } } },
  });
  assertEquals(json(t).data.audit_id, 5);
  assertEquals(rpcBody(t, "set_clean"), {
    p_chat: CHAT,
    p_game: "number",
    p_mode: "last5",
    p_admin: 111,
    p_admin_name: "Sara Admin",
  });
  assertEquals(telegramCalls(t).length, 0, "other admins are not bothered");
  for (const bad of [{ game: "chess", mode: "off" }, { game: "wordle", mode: "all" }]) {
    const b = await call({ op: "set_clean", chat: CHAT, ...bad });
    assertEquals(response(b).status, 400);
    assertEquals(dbCalls(b).filter((c) => c.path.includes("set_clean")).length, 0);
  }
});

Deno.test("sensitive actions are announced to the OTHER admins only (never to players)", async () => {
  const t = await call({ op: "void", chat: CHAT, kind: "quiz", id: 44, reason: "باگ" }, {
    db: { "rpc:uhm_panel_void": { ok: true, audit_id: 3, total: 12, users: 4, chat_id: CHAT } },
  });
  const sent = telegramCalls(t);
  assertEquals(sent.map((c) => [c.method, c.body.chat_id]), [["sendMessage", 222]]);
  assert(sent[0].body.text.includes("Sara Admin") && sent[0].body.text.includes("ابطال"), "summary names the actor");

  const big = await call({ op: "points", chat: CHAT, user: 7, points: 100 }, {
    db: { "rpc:uhm_panel_points": { ok: true, audit_id: 4, name: "Ali" } },
  });
  assertEquals(telegramCalls(big).map((c) => c.body.chat_id), [222]);
});

Deno.test("database refusals come back as {error}", async () => {
  const t = await call({ op: "void", chat: CHAT, kind: "quiz", id: 44 }, {
    db: { "rpc:uhm_panel_void": { error: "already_void" } },
  });
  assertEquals([response(t).status, json(t)], [400, { error: "already_void" }]);
  assertEquals(telegramCalls(t).length, 0);
});

Deno.test("close: the game's messages say it was closed by the admins", async () => {
  const t = await call({ op: "close", chat: CHAT, kind: "dooz", id: 5 }, {
    db: { "rpc:uhm_panel_close": { ok: true, audit_id: 2, chat_id: CHAT, messages: [4242], players: [] } },
  });
  const edits = telegramCalls(t);
  assertEquals(edits[0].method, "editMessageText");
  assertEquals([edits[0].body.chat_id, edits[0].body.message_id], [CHAT, 4242]);
  assert(edits[0].body.text.includes("بسته شد"), "closed text");
});

Deno.test("warn: private message; delivered=false when the user never started the bot", async () => {
  const ok = await call({ op: "warn", chat: CHAT, user: 7, text: "لطفاً منصف باش" });
  assertEquals(json(ok).data, { ok: true, delivered: true });
  assertEquals(telegramCalls(ok)[0].body.chat_id, 7);
  assertEquals(rpcBody(ok, "log").p_action, "warn");

  const blocked = await call({ op: "warn", chat: CHAT, user: 7, text: "" }, {
    tg: {
      sendMessage: { __status: 403, __body: { ok: false, description: "Forbidden: bot can't initiate conversation" } },
    },
  });
  assertEquals(json(blocked).data, { ok: true, delivered: false });
  assertEquals(rpcBody(blocked, "log").p_payload, { delivered: false });
});

Deno.test("start: the admin's command goes through the normal webhook chain", async () => {
  const t = await call({ op: "start", chat: CHAT, game: "quiz", opt: "عمومی آسان" }, {
    db: { "rpc:uhm_panel_gate": { banned: false, disabled: false, quiet_until: null } },
    fn: { "uhm-wordle": "ok" },
  });
  assertEquals(json(t).data, { ok: true });
  const f = forwards(t);
  assertEquals(f.map((x) => x.slug), ["uhm-wordle"]);
  assertEquals([f[0].body.message.text, f[0].body.message.from.id, f[0].body.message.chat.id], [
    "/quiz عمومی آسان",
    111,
    CHAT,
  ]);

  const quiet = await call({ op: "start", chat: CHAT, game: "number" }, {
    db: { "rpc:uhm_panel_gate": { banned: false, disabled: false, quiet_until: "2026-12-05T11:00:00Z" } },
  });
  assertEquals(json(quiet).error, "quiet");
  assertEquals(forwards(quiet).length, 0);
});

Deno.test("winners: draft from last week's exact board, sent only on approval", async () => {
  const rows = [{ rank: 1, user_id: 7, name: "Ali", total: 90 }, { rank: 2, user_id: 8, name: "Sara", total: 40 }];
  const draft = await call({ op: "winners_draft", chat: CHAT }, {
    db: { "rpc:uhm_iran_week_start": "2026-12-04T20:30:00+00:00", "rpc:uhm_panel_board": rows },
  });
  assert(json(draft).data.text.includes("🥇 Ali"), "draft names the winner");
  assertEquals(telegramCalls(draft).length, 0);

  const sent = await call({ op: "winners_send", chat: CHAT, text: "🏆 تبریک!" });
  const msgs = telegramCalls(sent);
  assertEquals(msgs[0].body, { chat_id: CHAT, text: "🏆 تبریک!" });
});

// ── scheduled job ───────────────────────────────────────────────────────────
Deno.test("job: suspicious answers go to every admin; admins themselves are never suspects", async () => {
  const t = await runFunction("uhm-panel", {
    name: "job",
    request: { headers: job, body: {} },
    db: {
      "rpc:uhm_panel_alerts_take": [{ kind: "fast_quiz", user_name: "Ali", detail: { secs: 1.2, prompt: "پایتخت؟" } }],
      "rpc:uhm_iran_week_start": "2026-12-04T20:30:00+00:00",
    },
  });
  assertEquals(json(t), { alerts: 1 });
  assertEquals(rpcBody(t, "alerts_ignore"), { p_users: [111, 222] });
  assertEquals(telegramCalls(t).map((c) => c.body.chat_id).sort(), [111, 222]);

  const wrong = await runFunction("uhm-panel", {
    name: "job bad",
    request: { headers: { "x-uhm-job-secret": "nope" }, body: {} },
  });
  assertEquals(response(wrong).status, 401);
});

// ── live stream + texts ─────────────────────────────────────────────────────
Deno.test("stream: one line per change, nothing while the games stand still", async () => {
  const snaps = [{ games: [1] }, { games: [1] }, { games: [1, 2] }];
  let i = 0;
  const res = liveStream("", {}, () => Promise.resolve(snaps[Math.min(i++, snaps.length - 1)]), {
    tickMs: 5,
    lifetimeMs: 60,
  });
  assertEquals(res.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assertEquals(lines.map((l) => l.t), ["hello", "live", "live"]);
  assertEquals(lines[2].data, { games: [1, 2] });
  assertEquals(lines[1].rev, fingerprint(JSON.stringify({ games: [1] })));

  const resumed = liveStream(fingerprint(JSON.stringify({ games: [1] })), {}, () => Promise.resolve({ games: [1] }), {
    tickMs: 5,
    lifetimeMs: 30,
  });
  assertEquals((await resumed.text()).trim().split("\n").map((l) => JSON.parse(l).t), ["hello"]);
});

Deno.test("winners text: medals, then the rest of the top ten", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ rank: i + 1, name: `P${i + 1}`, total: 50 - i }));
  const text = winnersText(rows, "2026-11-27T20:30:00Z");
  assert(text.includes("🥇 P1") && text.includes("🥉 P3") && text.includes("P5"), text);
  assert(winnersText([], "2026-11-27T20:30:00Z").includes("کسی امتیاز نگرفت"), "empty week");
});

Deno.test("/admin in private offers the Mini App button", async () => {
  const t = await runFunction("uhm-admin-dashboard", {
    name: "admin",
    request: { headers: hook, body: privateMsg(ADMIN, "/admin") },
  });
  const kb = telegramCalls(t).find((c) => c.method === "sendMessage")?.body.reply_markup.inline_keyboard;
  assertEquals(kb[0][0], { text: "🛡 پنل زنده‌ی بازی‌ها", web_app: { url: "https://aliam664.github.io/Bot/" } });
  assertEquals(kb[1][0].callback_data, "ad:home");
});
