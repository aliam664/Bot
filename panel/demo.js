// Fake backend for "?demo" previews outside Telegram. Every name and number here is made up.
const CHAT = -1000000000001;
const now = () => Date.now();
const iso = (ms) => new Date(ms).toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);

const PEOPLE = [
  [101, "سارا", "sara_m"],
  [102, "امیر", "amir_k"],
  [103, "نگار", null],
  [104, "رضا", "reza90"],
  [105, "مهسا", "mahsa"],
  [106, "پویا", null],
  [107, "الناز", "elnaz_r"],
  [108, "کاوه", "kaveh"],
  [109, "شیدا", null],
  [110, "بهراد", "behrad"],
].map(([id, name, username]) => ({ id, name, username }));
const P = (i) => PEOPLE[i];
const GAMES = ["wordle", "quiz", "number", "word", "either", "dooz", "duel", "race", "chain"];

// Saturday 00:00 Tehran (UTC+3:30) of the current week.
function weekStart(ref = now()) {
  const t = ref + 3.5 * 3600e3;
  const d = new Date(t);
  const day = (d.getUTCDay() + 1) % 7; // Saturday = 0
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * 864e5;
  return start - 3.5 * 3600e3;
}

const state = {
  settings: {
    disabled: [],
    quiet_until: null,
    multiplier: 1,
    multiplier_until: null,
    clean: { number: "best3", wordle: "best3" },
  },
  audit: [],
  bans: [],
  notes: [],
  adj: {}, // user → admin points this week
  alerts: [
    {
      id: 1,
      chat_id: CHAT,
      user_id: 104,
      user_name: "رضا",
      game: "quiz",
      kind: "fast_quiz",
      detail: { secs: 1.2 },
      created_at: iso(now() - 40 * 60e3),
      seen_at: null,
    },
    {
      id: 2,
      chat_id: CHAT,
      user_id: 108,
      user_name: "کاوه",
      game: "number",
      kind: "fast_number",
      detail: { secs: 14, guesses: 2 },
      created_at: iso(now() - 26 * 3600e3),
      seen_at: iso(now()),
    },
  ],
  rev: 0,
};
let auditId = 10;

// ── live games (they move on their own) ────────────────────────────────────
const t0 = now();
const live = {
  wordle: {
    kind: "wordle",
    id: 501,
    chat_id: CHAT,
    started_at: iso(t0 - 4 * 60e3),
    deadline: iso(t0 + 11 * 60e3),
    golden: false,
    state: "open",
    owner: { id: 101, name: "سارا" },
    d: {
      mode: "classic",
      len: 5,
      answers: ["پرنده"],
      hints: [],
      guess_count: 3,
      max: 30,
      solved: [],
      stage: null,
      setter: null,
      guesses: [
        { u: 102, n: "امیر", w: "پیمان", f: ["G", "X", "X", "Y", "X"] },
        { u: 103, n: "نگار", w: "پرچمی", f: ["G", "G", "X", "X", "X"] },
        { u: 105, n: "مهسا", w: "پرسید", f: ["G", "G", "X", "X", "Y"] },
      ],
    },
    players: [P(1), P(2), P(4)],
  },
  quiz: {
    kind: "quiz",
    id: 502,
    chat_id: CHAT,
    started_at: iso(t0 - 20e3),
    deadline: iso(t0 + 40e3),
    golden: true,
    state: "open",
    owner: { id: 104, name: "رضا" },
    d: {
      prompt: "بلندترین قله‌ی ایران کدام است؟",
      options: ["سبلان", "دماوند", "علم‌کوه", "تفتان"],
      correct: 1,
      answer: "دماوند",
      votes: [{ u: 106, n: "پویا", c: 1, t: 4.3 }, { u: 107, n: "الناز", c: 0, t: 7.9 }],
    },
    players: [P(5), P(6)],
  },
  number: {
    kind: "number",
    id: 503,
    chat_id: CHAT,
    started_at: iso(t0 - 90e3),
    deadline: iso(t0 + 8 * 60e3),
    golden: false,
    state: "open",
    owner: { id: 108, name: "کاوه" },
    d: {
      answer: "4721",
      guesses: [{ u: 109, n: "شیدا", g: "1234", f: "XYXY" }, { u: 110, n: "بهراد", g: "4710", f: "GGGX" }],
    },
    players: [P(8), P(9)],
  },
  dooz: {
    kind: "dooz",
    id: 504,
    chat_id: CHAT,
    started_at: iso(t0 - 60e3),
    deadline: iso(t0 + 2 * 60e3),
    golden: false,
    state: "playing",
    owner: { id: 102, name: "امیر" },
    d: {
      board: "X...O..X.",
      turn: "O",
      stake: 0,
      target: null,
      x: { id: 102, name: "امیر" },
      o: { id: 107, name: "الناز" },
    },
    players: [P(1), P(6)],
  },
};
const WORDS = ["پرواز", "پرتقال", "پردیس", "پرنده"];
function step() {
  const w = live.wordle;
  if (w && w.d.guesses.length < 9 && Math.random() < 0.35) {
    const p = P(rnd(10));
    const word = WORDS[rnd(WORDS.length)];
    const f = [...word].map((c, i) => (w.d.answers[0][i] === c ? "G" : w.d.answers[0].includes(c) ? "Y" : "X"));
    w.d.guesses.push({ u: p.id, n: p.name, w: word, f });
    w.d.guess_count++;
    if (!w.players.some((x) => x.id === p.id)) w.players.push(p);
    if (word === w.d.answers[0]) w.d.solved.push(p.name);
  }
  const q = live.quiz;
  if (q && q.d.votes.length < 8 && Math.random() < 0.4) {
    const p = PEOPLE.find((x) => !q.players.some((y) => y.id === x.id));
    if (p) {
      q.d.votes.push({
        u: p.id,
        n: p.name,
        c: Math.random() < 0.6 ? 1 : rnd(4),
        t: Math.round((now() - Date.parse(q.started_at)) / 100) / 10,
      });
      q.players.push(p);
    }
  }
  if (q && Date.parse(q.deadline) < now()) {
    q.started_at = iso(now());
    q.deadline = iso(now() + 60e3);
    q.d.votes = [];
    q.players = [];
  }
  const d = live.dooz;
  if (d && Math.random() < 0.25) {
    const free = [...d.d.board].map((c, i) => (c === "." ? i : -1)).filter((i) => i >= 0);
    if (free.length) {
      const b = [...d.d.board];
      b[free[rnd(free.length)]] = d.d.turn;
      d.d.board = b.join("");
      d.d.turn = d.d.turn === "X" ? "O" : "X";
    } else d.d.board = ".........";
  }
  const n = live.number;
  if (n && n.d.guesses.length < 10 && Math.random() < 0.2) {
    const p = P(8 + rnd(2));
    const g = String(1000 + rnd(9000));
    const f = [...g].map((c, i) => (n.d.answer[i] === c ? "G" : n.d.answer.includes(c) ? "Y" : "X")).join("");
    n.d.guesses.push({ u: p.id, n: p.name, g, f });
  }
}
const snapshot = () => ({
  games: Object.values(live).filter(Boolean).map((g) => structuredClone(g)),
  settings: { [String(CHAT)]: { ...state.settings } },
  alerts: state.alerts.filter((a) => !a.seen_at).length,
});

export async function stream(onData, stopped) {
  const end = now() + 120e3;
  onData(snapshot());
  while (!stopped() && now() < end) {
    await wait(1400);
    step();
    onData(snapshot());
  }
}

// ── league ─────────────────────────────────────────────────────────────────
function boardRows(seed, bonus = {}) {
  let s = seed;
  const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const rows = PEOPLE.map((p) => {
    const games = {};
    for (const g of GAMES) if (r() < 0.55) games[g] = 1 + Math.floor(r() * 18);
    if (bonus[p.id]) games.admin = bonus[p.id];
    const total = Math.max(0, Object.values(games).reduce((a, b) => a + b, 0));
    return {
      user_id: p.id,
      name: p.name,
      total,
      dooz: games.dooz || 0,
      fun: total - (games.dooz || 0),
      games,
      events: 5 + Math.floor(r() * 30),
      streak: Math.floor(r() * 5),
      banned: state.bans.some((b) => b.user_id === p.id && !b.lifted_at),
    };
  }).filter((x) => x.total > 0).sort((a, b) => b.total - a.total || a.user_id - b.user_id);
  rows.forEach((x, i) => (x.rank = i + 1));
  return rows;
}
function withPrev(rows, prev) {
  return rows.map((r) => {
    const p = prev.find((x) => x.user_id === r.user_id);
    return { ...r, prev_rank: p ? p.rank : null, prev_total: p ? p.total : 0 };
  });
}

function log(action, extra) {
  const a = {
    id: ++auditId,
    at: iso(now()),
    admin_id: 1,
    admin: "ادمین نمایشی",
    action,
    can_undo: true,
    undone_at: null,
    ...extra,
  };
  state.audit.unshift(a);
  return a.id;
}

function person(id) {
  return PEOPLE.find((p) => p.id === Number(id)) || { id, name: "بازیکن", username: null };
}

// ── API ────────────────────────────────────────────────────────────────────
export async function call(op, a = {}) {
  await wait(180 + rnd(220));
  const ws = weekStart();
  switch (op) {
    case "me":
      return { user: { id: 1, name: "ادمین نمایشی" }, chats: [{ id: CHAT, title: "گروه نمایشی", games: 1234 }] };
    case "live":
      return snapshot();
    case "board": {
      if (a.period === "all") {
        return { since: null, until: null, rows: boardRows(7, state.adj).map((r) => ({ ...r, total: r.total * 6 })) };
      }
      const since = a.period === "range" ? Date.parse(a.since) : ws;
      const seed = Math.floor(since / 864e5);
      const rows = boardRows(seed, since === ws ? state.adj : {});
      return { since: iso(since), until: iso(since + 7 * 864e5), rows: withPrev(rows, boardRows(seed - 7)) };
    }
    case "weeks":
      return Array.from({ length: 8 }, (_, i) => {
        const s = ws - i * 7 * 864e5;
        const rows = boardRows(Math.floor(s / 864e5));
        return {
          start: iso(s),
          players: rows.length,
          points: rows.reduce((x, r) => x + r.total, 0),
          top: rows.slice(0, 3).map((r) => ({ user_id: r.user_id, name: r.name, total: r.total })),
        };
      });
    case "people": {
      const q = String(a.q || "").replace("@", "").toLowerCase();
      return boardRows(3).concat(
        PEOPLE.filter((p) => !boardRows(3).some((r) => r.user_id === p.id)).map((p) => ({ user_id: p.id, total: 0 })),
      )
        .map((r) => {
          const p = person(r.user_id);
          return {
            user_id: p.id,
            name: p.name,
            username: p.username,
            total: r.total * 5,
            week: r.total,
            events: 40,
            msgs: 120,
            last_seen: iso(now() - rnd(5 * 864e5)),
            banned: state.bans.some((b) => b.user_id === p.id && !b.lifted_at),
            notes: state.notes.filter((n) => n.user_id === p.id && !n.deleted).length,
          };
        })
        .filter((p) => !q || p.name.includes(q) || (p.username || "").includes(q) || String(p.user_id) === q);
    }
    case "profile": {
      const p = person(a.user);
      const games = GAMES.map((g, i) => {
        const plays = (p.id * (i + 3)) % 23;
        const wins = Math.floor(plays * (((p.id + i) % 5) / 6));
        return {
          game: g,
          plays,
          wins,
          draws: g === "dooz" ? 1 : 0,
          points: wins * 3,
          skill: plays ? Math.round((100 * (wins + 1)) / (plays + 2)) : null,
          extra: g === "quiz"
            ? { avg_secs: 6.4 }
            : g === "dooz"
            ? { elo: 1180 + p.id }
            : g === "wordle"
            ? { guesses: plays * 3 }
            : {},
        };
      }).sort((x, y) => y.plays - x.plays);
      return {
        user_id: p.id,
        name: p.name,
        username: p.username,
        first_seen: iso(now() - 90 * 864e5),
        last_seen: iso(now() - 3600e3),
        msgs: 1840,
        msgs_7d: 132,
        week: { rank: 2, total: 64 },
        all: { rank: 3, total: 812 },
        points_by_game: {},
        games,
        rivals: [{ id: 102, name: "امیر", games: 14, wins: 8, losses: 5 }],
        hours: Array.from(
          { length: 24 },
          (_, h) => Math.round(30 * Math.exp(-((h - 21) ** 2) / 18) + 4 * Math.exp(-((h - 13) ** 2) / 8)),
        ),
        history: Array.from(
          { length: 14 },
          (_, i) => ({
            at: iso(now() - i * 5 * 3600e3),
            game: GAMES[i % 9],
            kind: GAMES[i % 9],
            key: "win",
            points: (i % 4) + 1,
          }),
        ),
        weeks: Array.from(
          { length: 12 },
          (_, i) => ({ start: iso(ws - (11 - i) * 7 * 864e5), points: 20 + ((i * 37) % 60) }),
        ),
        notes: state.notes.filter((n) => n.user_id === p.id && !n.deleted),
        bans: state.bans.filter((b) => b.user_id === p.id).map((b) => ({ ...b, active: !b.lifted_at })),
        actions: state.audit.filter((x) => x.target === p.id),
        wordle_ac: null,
        banned_now: state.bans.some((b) => b.user_id === p.id && !b.lifted_at),
        streak: { now: 3, best: 7 },
      };
    }
    case "recent":
      return [
        {
          kind: "quiz",
          id: 480,
          chat_id: CHAT,
          at: iso(now() - 50 * 60e3),
          state: "done",
          label: "کوروش بزرگ",
          points: 14,
          winners: [{ id: 101, name: "سارا", points: 8 }, { id: 104, name: "رضا", points: 6 }],
          voided: false,
        },
        {
          kind: "wordle",
          id: 470,
          chat_id: CHAT,
          at: iso(now() - 3 * 3600e3),
          state: "won",
          label: "آسمان",
          points: 12,
          winners: [{ id: 105, name: "مهسا", points: 12 }],
          voided: false,
        },
        {
          kind: "dooz",
          id: 460,
          chat_id: CHAT,
          at: iso(now() - 26 * 3600e3),
          state: "won",
          label: "امیر ⚔️ الناز",
          points: 6,
          winners: [{ id: 102, name: "امیر", points: 6 }],
          voided: true,
        },
      ];
    case "points": {
      const id = log("points", { target: a.user, target_name: a.name, points: a.points, reason: a.reason || null });
      state.adj[a.user] = (state.adj[a.user] || 0) + a.points;
      return { ok: true, audit_id: id, name: a.name };
    }
    case "bulk_points":
      return {
        ok: true,
        audit_id: log("bulk_points", { game: a.kind, points: a.points, reason: a.reason || null }),
        count: 3,
      };
    case "void":
      return { ok: true, audit_id: log("void", { game: a.kind, reason: a.reason || null }), total: 14 };
    case "close": {
      const k = Object.keys(live).find((x) => live[x]?.id === a.id);
      if (!k) return { error: "not_open" };
      live[k] = null;
      log("close", { game: a.kind, can_undo: false });
      return { ok: true, chat_id: CHAT, messages: [1] };
    }
    case "ban": {
      const b = {
        id: state.bans.length + 1,
        chat_id: CHAT,
        user_id: a.user,
        user_name: a.name,
        game: a.game,
        reason: a.reason || null,
        until: a.minutes ? iso(now() + a.minutes * 60e3) : null,
        created_by_name: "ادمین نمایشی",
        created_at: iso(now()),
        lifted_at: null,
      };
      state.bans.push(b);
      return {
        ok: true,
        ban_id: b.id,
        audit_id: log("ban", { target: a.user, target_name: a.name, game: a.game }),
        until: b.until,
      };
    }
    case "unban": {
      const b = state.bans.find((x) => x.id === a.ban_id);
      if (b) b.lifted_at = iso(now());
      return { ok: true, audit_id: log("unban", { target: b?.user_id, target_name: b?.user_name }) };
    }
    case "ac_lift":
      return { ok: true };
    case "warn":
      log("warn", { target: a.user, can_undo: false });
      return { ok: true, delivered: true };
    case "bans":
      return {
        active: state.bans.filter((b) => !b.lifted_at),
        history: state.bans.filter((b) => b.lifted_at),
        wordle_ac: [{ user_id: 109, name: "شیدا", strikes: 3, banned_at: iso(now() - 2 * 864e5) }],
      };
    case "settings":
      return { ...state.settings };
    case "set_game": {
      const d = new Set(state.settings.disabled);
      a.on ? d.delete(a.game) : d.add(a.game);
      state.settings.disabled = [...d];
      return { ok: true, audit_id: log("set_game", { game: a.game }), settings: state.settings };
    }
    case "set_clean":
      state.settings.clean = { ...state.settings.clean, [a.game]: a.mode };
      return { ok: true, audit_id: log("clean", { game: a.game }), settings: state.settings };
    case "set_quiet":
      state.settings.quiet_until = a.minutes ? iso(now() + a.minutes * 60e3) : null;
      return { ok: true, audit_id: log("quiet", {}), settings: state.settings };
    case "set_multiplier":
      state.settings.multiplier = a.hours ? a.factor : 1;
      state.settings.multiplier_until = a.hours ? iso(now() + a.hours * 3600e3) : null;
      return { ok: true, audit_id: log("multiplier", {}), settings: state.settings };
    case "audit":
      return a.before ? [] : state.audit.slice(0, 50);
    case "undo": {
      const x = state.audit.find((y) => y.id === a.audit_id);
      if (!x || !x.can_undo) return { error: "cannot_undo" };
      x.can_undo = false;
      x.undone_at = iso(now());
      if (x.action === "points") state.adj[x.target] -= x.points;
      return { ok: true };
    }
    case "note_add":
      state.notes.unshift({
        id: state.notes.length + 1,
        user_id: a.user,
        body: a.body,
        admin: "ادمین نمایشی",
        at: iso(now()),
      });
      return { ok: true };
    case "note_delete": {
      const n = state.notes.find((x) => x.id === a.id);
      if (n) n.deleted = true;
      return { ok: true };
    }
    case "alerts":
      return state.alerts;
    case "alerts_seen":
      state.alerts.forEach((x) => (x.seen_at ||= iso(now())));
      return 1;
    case "stats":
      return {
        week_start: iso(ws),
        kpi: {
          players_week: 9,
          players_all: 16,
          games_week: 87,
          games_today: 12,
          games_all: 2140,
          points_week: 642,
          msgs_24h: 380,
          active_7d: 21,
          members: 34,
          admin_actions_7d: state.audit.length,
          alerts_7d: 1,
          bans_active: state.bans.filter((b) => !b.lifted_at).length,
        },
        daily: Array.from(
          { length: 14 },
          (_, i) => ({
            day: iso(now() - (13 - i) * 864e5).slice(0, 10),
            games: 6 + ((i * 7) % 11),
            msgs: 150 + ((i * 53) % 200),
          }),
        ),
        games_week: { quiz: 31, wordle: 18, number: 12, dooz: 10, either: 7, word: 5, duel: 3, race: 1 },
        games_all: { quiz: 720, wordle: 540, number: 300, dooz: 260, either: 140, word: 110, duel: 50, race: 20 },
        hours: Array.from(
          { length: 24 },
          (_, h) => Math.round(80 * Math.exp(-((h - 22) ** 2) / 14) + 30 * Math.exp(-((h - 14) ** 2) / 10)),
        ),
      };
    case "start":
      return { ok: true };
    case "winners_draft": {
      const s = ws - 7 * 864e5;
      const rows = boardRows(Math.floor(s / 864e5));
      const medal = ["🥇", "🥈", "🥉"];
      return {
        since: iso(s),
        rows,
        text: `🏆 برنده‌های لیگ هفته\n\n${
          rows.slice(0, 3).map((r, i) => `${medal[i]} ${r.name} — ${r.total} امتیاز`).join("\n")
        }\n\nتبریک به همه! هفته‌ی جدید از همین الان شروع شده 🔥`,
      };
    }
    case "winners_send":
      log("winners", { can_undo: false });
      return { ok: true };
    default:
      return { error: "unknown_op" };
  }
}
