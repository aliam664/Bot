// Panel operations: { op, ...args } → data. Every write is logged in uhm_panel_audit by its SQL function.
import { ADMIN_IDS, BOT_ID } from "../_shared/env.ts";
import type { PanelUser } from "./auth.ts";
import { PanelError, rpc } from "./clients.ts";
import { markClosed, notifyAdmins, sendWarning, sendWinners, startGame, weekStart, winnersDraft } from "./side.ts";
import { dangerSummary } from "./text.ts";

type Args = Record<string, unknown>;
type Op = (a: Args, admin: PanelUser) => Promise<unknown>;

const CLEAN_GAMES = ["number", "wordle"];
const CLEAN_MODES = ["best3", "last5", "off"];
const KINDS = ["wordle", "quiz", "number", "word", "either", "dooz", "duel", "race", "chain"];

// ── argument helpers (bad input → 400 bad_args) ─────────────────────────────
function int(v: unknown, what: string, opts: { min?: number; max?: number; optional?: boolean } = {}): number {
  if ((v === undefined || v === null || v === "") && opts.optional) return NaN;
  const n = Number(v);
  if (
    !Number.isSafeInteger(n) || (opts.min !== undefined && n < opts.min) || (opts.max !== undefined && n > opts.max)
  ) {
    throw new PanelError(`bad_${what}`);
  }
  return n;
}
const chatOf = (a: Args) => int(a.chat, "chat", { max: -1 });
const userOf = (a: Args) => int(a.user, "user", { min: 1 });
const idOf = (a: Args, k = "id") => int(a[k], k, { min: 1 });
const kindOf = (a: Args) => {
  if (!KINDS.includes(String(a.kind))) throw new PanelError("bad_kind");
  return String(a.kind);
};
const text = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);
const who = (admin: PanelUser) => ({ p_admin: admin.id, p_admin_name: admin.name });
const time = (v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(String(v));
  if (isNaN(d.getTime())) throw new PanelError("bad_time");
  return d.toISOString();
};

/** Week board with last week's rank/total for the ▲▼ column. */
async function board(a: Args) {
  const chat = chatOf(a);
  if (a.period === "all") return { since: null, until: null, rows: await rpc("board", { p_chat: chat }) };
  const since = a.period === "range" ? time(a.since) : await weekStart();
  if (!since) throw new PanelError("bad_time");
  const s = new Date(since).getTime();
  const until = new Date(s + 7 * 864e5).toISOString();
  const prevSince = new Date(s - 7 * 864e5).toISOString();
  const [rows, prev] = await Promise.all([
    rpc("board", { p_chat: chat, p_since: since, p_until: a.period === "range" ? until : null }),
    rpc("board", { p_chat: chat, p_since: prevSince, p_until: since }),
  ]);
  const before = new Map<number, any>(prev.map((r: any) => [Number(r.user_id), r]));
  return {
    since,
    until,
    rows: rows.map((r: any) => {
      const p = before.get(Number(r.user_id));
      return { ...r, prev_rank: p ? p.rank : null, prev_total: p ? p.total : 0 };
    }),
  };
}

const adminIds = () => ADMIN_IDS.map(Number).filter((n) => n > 0 && n !== BOT_ID);

export const OPS: Record<string, Op> = {
  me: async (_a, admin) => ({ user: admin, chats: await rpc("chats") }),
  live: (a) => rpc("live", { p_chat: a.chat === undefined || a.chat === null ? null : chatOf(a) }),
  board: (a) => board(a),
  weeks: (a) => rpc("weeks", { p_chat: chatOf(a), p_limit: 26 }),
  people: (a) => rpc("people", { p_chat: chatOf(a), p_q: text(a.q, 64) || null }),
  profile: (a) => rpc("profile", { p_chat: chatOf(a), p_user: userOf(a) }),
  recent: (a) => rpc("recent", { p_chat: chatOf(a), p_limit: 60 }),
  stats: (a) => rpc("stats", { p_chat: chatOf(a) }),
  bans: (a) => rpc("bans_list", { p_chat: chatOf(a) }),
  settings: (a) => rpc("settings_get", { p_chat: chatOf(a) }),
  audit: (a) =>
    rpc("audit_list", { p_chat: chatOf(a), p_before: int(a.before, "before", { min: 1, optional: true }) || null }),
  alerts: async (a) => {
    await rpc("alerts_ignore", { p_users: adminIds() });
    return rpc("alerts_list", { p_chat: chatOf(a), p_limit: 50 });
  },
  alerts_seen: (a) => rpc("alerts_seen", { p_chat: chatOf(a) }),

  points: (a, admin) =>
    rpc("points", {
      p_chat: chatOf(a),
      p_user: userOf(a),
      p_name: text(a.name, 120) || null,
      p_points: int(a.points, "points", { min: -100000, max: 100000 }),
      p_reason: text(a.reason) || null,
      ...who(admin),
    }),
  bulk_points: (a, admin) =>
    rpc("bulk_points", {
      p_kind: kindOf(a),
      p_id: idOf(a),
      p_points: int(a.points, "points", { min: -10000, max: 10000 }),
      p_reason: text(a.reason) || null,
      ...who(admin),
    }),
  void: (a, admin) =>
    rpc("void", { p_kind: kindOf(a), p_id: idOf(a), p_reason: text(a.reason) || null, ...who(admin) }),
  close: async (a, admin) => {
    const r = await rpc("close", { p_kind: kindOf(a), p_id: idOf(a), ...who(admin) });
    if (r?.ok) await markClosed(Number(r.chat_id), (r.messages || []).map(Number));
    return r;
  },
  ban: (a, admin) =>
    rpc("ban", {
      p_chat: chatOf(a),
      p_user: userOf(a),
      p_name: text(a.name, 120) || null,
      p_game: String(a.game || "all"),
      p_minutes: int(a.minutes ?? 0, "time", { min: 0, max: 525600 }),
      p_reason: text(a.reason) || null,
      ...who(admin),
    }),
  unban: (a, admin) => rpc("unban", { p_ban: idOf(a, "ban_id"), ...who(admin) }),
  ac_lift: (a, admin) => rpc("ac_lift", { p_chat: chatOf(a), p_user: userOf(a), ...who(admin) }),
  warn: async (a, admin) => {
    const chat = chatOf(a);
    const user = userOf(a);
    const delivered = await sendWarning(user, text(a.text, 600));
    await rpc("log", {
      p_chat: chat,
      p_admin: admin.id,
      p_admin_name: admin.name,
      p_action: "warn",
      p_target: user,
      p_reason: text(a.text, 500) || null,
      p_payload: { delivered },
    });
    return { ok: true, delivered };
  },
  set_game: (a, admin) =>
    rpc("set_game", { p_chat: chatOf(a), p_game: String(a.game), p_on: a.on === true, ...who(admin) }),
  set_quiet: (a, admin) =>
    rpc("set_quiet", { p_chat: chatOf(a), p_minutes: int(a.minutes, "time", { min: 0, max: 10080 }), ...who(admin) }),
  set_multiplier: (a, admin) => {
    const f = Number(a.factor);
    const h = Number(a.hours);
    if (!Number.isFinite(f) || !Number.isFinite(h)) throw new PanelError("bad_factor");
    return rpc("set_multiplier", { p_chat: chatOf(a), p_factor: f, p_hours: h, ...who(admin) });
  },
  // tidy game chat (docs/TIDY_GAMES.md): which guess messages stay while a game runs
  set_clean: (a, admin) => {
    if (!CLEAN_GAMES.includes(String(a.game))) throw new PanelError("bad_game");
    if (!CLEAN_MODES.includes(String(a.mode))) throw new PanelError("bad_mode");
    return rpc("set_clean", { p_chat: chatOf(a), p_game: String(a.game), p_mode: String(a.mode), ...who(admin) });
  },
  undo: (a, admin) => rpc("undo", { p_audit: idOf(a, "audit_id"), ...who(admin) }),
  note_add: (a, admin) =>
    rpc("note_add", { p_chat: chatOf(a), p_user: userOf(a), p_body: text(a.body, 2000), ...who(admin) }),
  note_delete: (a, admin) => rpc("note_delete", { p_id: idOf(a), p_admin: admin.id }),

  start: async (a, admin) => {
    const chat = chatOf(a);
    const game = String(a.game || "");
    const gate = await rpc("gate", { p_chat: chat, p_user: admin.id, p_game: game });
    if (gate?.disabled) throw new PanelError("game_off");
    if (gate?.quiet_until) throw new PanelError("quiet");
    await startGame(chat, admin, game, text(a.opt, 40));
    await rpc("log", {
      p_chat: chat,
      p_admin: admin.id,
      p_admin_name: admin.name,
      p_action: "start",
      p_game: game,
      p_payload: { opt: text(a.opt, 40) },
    });
    return { ok: true };
  },
  winners_draft: (a) => winnersDraft(chatOf(a)),
  winners_send: async (a, admin) => {
    const chat = chatOf(a);
    const sent = await sendWinners(chat, text(a.text, 3800));
    await rpc("log", { p_chat: chat, p_admin: admin.id, p_admin_name: admin.name, p_action: "winners" });
    return { ok: true, message_id: sent?.message_id };
  },
};

/** Runs one op; sensitive ones are announced to the other admins afterwards. */
export async function runOp(op: string, args: Args, admin: PanelUser): Promise<unknown> {
  const fn = OPS[op];
  if (!fn) throw new PanelError("unknown_op");
  const result: any = await fn(args, admin);
  if (result && typeof result === "object" && !result.error) {
    const summary = dangerSummary(op, args, result);
    if (summary) await notifyAdmins(admin, summary).catch((e) => console.error("admin notify failed", String(e)));
  }
  return result;
}
