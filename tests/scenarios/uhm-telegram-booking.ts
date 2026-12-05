// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import { ADMIN, callback, groupMsg, hook, job, privateChat, privateMsg, user } from "../support/updates.ts";

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});
const cb = (data: string, from = 501) => T(callback(data, { chat: privateChat(from), from: user(from) }));
const adminCb = (data: string) => cb(data, ADMIN);
const config = {
  id: true,
  welcome: "خوش آمدید",
  duration_minutes: 30,
  horizon_days: 14,
  lead_minutes: 60,
  pending_hours: 24,
  cutoff_minutes: 30,
  reminder_minutes: 60,
};
const slots = Array.from(
  { length: 10 },
  (_, i) => ({ starts_at: new Date(Date.UTC(2026, 11, 6, 8 + i)).toISOString() }),
);
const booking = (over: Record<string, any> = {}) => ({
  id: 12,
  user_id: 501,
  display_name: "Ali",
  username: "ali",
  starts_at: "2026-12-06T08:00:00Z",
  expires_at: "2026-12-05T20:00:00Z",
  status: "pending",
  answers: [{ q: "مشکل؟", a: "لگ" }],
  ...over,
});
const base = { "GET uhm_config": [config], "GET uhm_channels": [] as any[] };
const admin = (text: string, operation: string, extra: Record<string, unknown> = {}) =>
  S(`admin input ${operation}: ${text}`, T(privateMsg(ADMIN, text)), {
    db: { ...base, "GET uhm_sessions": [{ state: "admin_input", data: { operation } }], ...extra },
  });

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: privateMsg(501, "x") }),
  S("job unauthorized", { path: "?job=1", headers: hook, body: {} }),
  S("job ok", { path: "?job=1", headers: job, body: {} }, {
    db: {
      ...base,
      "PATCH uhm_bookings": (
        _b: any,
        url: URL,
      ) => (url.searchParams.get("status") === "eq.pending" ? [booking({ status: "expired" })] : []),
      "GET uhm_bookings": [
        booking({ status: "confirmed", id: 13 }),
        booking({ status: "confirmed", id: 14, user_id: 999 }),
      ],
    },
    tg: {
      sendMessage: (
        b: any,
      ) => (b.chat_id === 999 ? { __status: 403, __body: { ok: false, description: "blocked" } } : { message_id: 1 }),
    },
  }),
  S("job db fails", { path: "?job=1", headers: job, body: {} }, {
    db: { "PATCH uhm_bookings": { __status: 500, __text: "x" } },
  }),
  S("/start", T(privateMsg(501, "/start")), { db: base }),
  S("/admin denied", T(privateMsg(501, "/admin"))),
  S("/admin panel", T(privateMsg(ADMIN, "/admin"))),
  S("group message ignored", T(groupMsg("/start"))),
  S(
    "non-text ignored",
    T({ update_id: 1, message: { message_id: 1, chat: privateChat(501), from: user(501), photo: [] } }),
  ),
  S("empty text ignored", T(privateMsg(501, "   "))),
  S("idle text", T(privateMsg(501, "سلام")), { db: { "GET uhm_sessions": [] } }),
  S("answering: required dash", T(privateMsg(501, "-")), {
    db: {
      "GET uhm_sessions": [{
        state: "answering",
        data: { start: "x", index: 0, answers: [], questions: [{ title: "Q1", required: true }] },
      }],
    },
  }),
  S("answering: optional dash", T(privateMsg(501, "-")), {
    db: {
      "GET uhm_sessions": [{
        state: "answering",
        data: { start: "2026-12-06T08:00:00Z", index: 0, answers: [], questions: [{ title: "Q1", required: false }] },
      }],
    },
  }),
  S("answering: next question", T(privateMsg(501, "پاسخ")), {
    db: {
      "GET uhm_sessions": [{
        state: "answering",
        data: {
          start: "x",
          index: 0,
          answers: [],
          questions: [{ title: "Q1", required: true }, { title: "Q2", required: false }],
        },
      }],
    },
  }),
  S("answering: no question left", T(privateMsg(501, "پاسخ")), {
    db: {
      "GET uhm_sessions": [{
        state: "answering",
        data: { start: "x", index: 1, answers: [], questions: [{ title: "Q1" }] },
      }],
    },
  }),
  admin("@my_channel", "add_channel"),
  admin("bad!", "add_channel"),
  admin("سؤال تازه | اجباری", "add_question", { "GET uhm_questions": [{ position: 4 }] }),
  admin("سؤال | شاید", "add_question"),
  admin("#۳", "del_channel", { "DELETE uhm_channels": [{ id: 3 }] }),
  admin("3", "del_question", { "DELETE uhm_questions": [] }),
  admin("x", "del_weekly"),
  admin("3", "del_unknown"),
  admin("۶ | 18:00 | 22:00", "add_weekly"),
  admin("6 | 22:00 | 18:00", "add_weekly"),
  admin("2027-01-15 18:00 | 2027-01-15 21:00", "add_open"),
  admin("2027-01-15 21:00 | 2027-01-15 18:00", "add_block"),
  admin("2027-02-30 18:00 | 2027-03-01 18:00", "add_open"),
  admin("tomorrow", "add_open"),
  admin("2027-01-15 18:00", "add_block"),
  admin("۴۵", "set_duration_minutes"),
  admin("1000", "set_duration_minutes"),
  admin("abc", "set_horizon_days"),
  admin("سلام به همه", "set_welcome"),
  admin("x", "set_nothing"),
  admin("x", "weird"),
  S("admin_input but not admin", T(privateMsg(501, "x")), {
    db: { "GET uhm_sessions": [{ state: "admin_input", data: { operation: "add_channel" } }] },
  }),
  S("cb from group ignored", T(callback("home"))),
  S("cb home", cb("home"), { db: base }),
  S("cb join member ok", cb("join"), {
    db: { ...base, "GET uhm_channels": [{ id: 1, username: "@chan", title: "Chan" }, { id: 2, username: "@chan2" }] },
    tg: {
      getChatMember: (
        b: any,
      ) => (b.chat_id === "@chan" ? { status: "member" } : { status: "restricted", is_member: true }),
    },
  }),
  S("cb join missing", cb("join"), {
    db: { ...base, "GET uhm_channels": [{ id: 1, username: "@chan", title: "Chan" }, { id: 2, username: "@chan2" }] },
    tg: {
      getChatMember: (
        b: any,
      ) => (b.chat_id === "@chan" ? { status: "left" } : { __status: 400, __body: { ok: false } }),
    },
  }),
  S("cb book", cb("book"), { db: { ...base, "rpc:uhm_available_slots": slots } }),
  S("cb book empty", cb("book"), { db: { ...base, "rpc:uhm_available_slots": [] } }),
  S("cb page 1", cb("page:1"), { db: { ...base, "rpc:uhm_available_slots": slots } }),
  S("cb page bad", cb("page:x"), { db: { ...base, "rpc:uhm_available_slots": slots } }),
  S("cb mine", cb("mine"), { db: { "GET uhm_bookings": [booking(), booking({ id: 13, status: "confirmed" })] } }),
  S("cb mine empty", cb("mine"), { db: { "GET uhm_bookings": [] } }),
  S("cb cancel ok", cb("cancel:12"), { db: { "rpc:uhm_decide": booking({ status: "cancelled" }) } }),
  S("cb cancel error", cb("cancel:12"), { db: { "rpc:uhm_decide": { error: "x" } } }),
  S("cb cancel bad", cb("cancel:x")),
  S("cb slot ok", cb(`slot:${Date.UTC(2026, 11, 6, 9) / 1000}`), {
    db: { ...base, "rpc:uhm_available_slots": slots, "GET uhm_questions": [{ id: 1, title: "Q1", required: true }] },
  }),
  S("cb slot no questions", cb(`slot:${Date.UTC(2026, 11, 6, 9) / 1000}`), {
    db: { ...base, "rpc:uhm_available_slots": slots, "GET uhm_questions": [] },
  }),
  S("cb slot gone", cb("slot:100"), { db: { ...base, "rpc:uhm_available_slots": slots } }),
  S("cb slot bad", cb("slot:-5"), { db: base }),
  S("cb submit ok", cb("submit"), {
    db: {
      ...base,
      "GET uhm_sessions": [{
        state: "answering",
        data: { start: "2026-12-06T09:00:00Z", index: 1, questions: [{}], answers: [{ q: "Q", a: "A" }] },
      }],
      "rpc:uhm_claim": booking(),
    },
  }),
  S("cb submit taken", cb("submit"), {
    db: {
      ...base,
      "GET uhm_sessions": [{
        state: "answering",
        data: { start: "2026-12-06T09:00:00Z", index: 0, questions: [], answers: [] },
      }],
      "rpc:uhm_claim": { error: "taken" },
    },
  }),
  S("cb submit stale", cb("submit"), { db: { ...base, "GET uhm_sessions": [] } }),
  S("cb admin denied", cb("a:menu")),
  S("cb a:menu", adminCb("a:menu")),
  S("cb a:pending", adminCb("a:pending"), {
    db: { "GET uhm_bookings": [booking(), booking({ id: 13, status: "confirmed", username: null, answers: null })] },
  }),
  S("cb a:bookings empty", adminCb("a:bookings"), { db: { "GET uhm_bookings": [] } }),
  S("cb a:channels", adminCb("a:channels"), { db: { "GET uhm_channels": [{ id: 1, username: "@c" }] } }),
  S("cb a:channels empty", adminCb("a:channels"), { db: { "GET uhm_channels": [] } }),
  S("cb a:questions", adminCb("a:questions"), {
    db: { "GET uhm_questions": [{ id: 1, title: "Q", required: true }, { id: 2, title: "R", required: false }] },
  }),
  S("cb a:questions empty", adminCb("a:questions"), { db: { "GET uhm_questions": [] } }),
  S("cb a:weekly", adminCb("a:weekly"), {
    db: { "GET uhm_weekly": [{ id: 1, weekday: 6, start_time: "18:00:00", end_time: "22:00:00" }] },
  }),
  S("cb a:weekly empty", adminCb("a:weekly"), { db: { "GET uhm_weekly": [] } }),
  S("cb a:exceptions", adminCb("a:exceptions"), {
    db: {
      "GET uhm_exceptions": [{
        id: 1,
        kind: "open",
        starts_at: "2026-12-06T08:00:00Z",
        ends_at: "2026-12-06T10:00:00Z",
      }, { id: 2, kind: "block", starts_at: "2026-12-07T08:00:00Z", ends_at: "2026-12-07T10:00:00Z" }],
    },
  }),
  S("cb a:exceptions empty", adminCb("a:exceptions"), { db: { "GET uhm_exceptions": [] } }),
  S("cb a:settings", adminCb("a:settings"), { db: base }),
  S("cb a:reset", adminCb("a:reset")),
  S("cb a:add_channel prompt", adminCb("a:add_channel")),
  S("cb a:set_welcome prompt", adminCb("a:set_welcome")),
  S("cb approve", adminCb("approve:12"), { db: { "rpc:uhm_decide": booking({ status: "confirmed" }) } }),
  S("cb reject", adminCb("reject:12"), { db: { "rpc:uhm_decide": booking({ status: "rejected" }) } }),
  S("cb approve expired", adminCb("approve:12"), { db: { "rpc:uhm_decide": { error: "x" } } }),
  S("cb approve bad", adminCb("approve:0")),
  S("cb acancel", adminCb("acancel:12")),
  S("cb acancel bad", adminCb("acancel:x")),
  S("cb acancel_yes", adminCb("acancel_yes:12"), { db: { "rpc:uhm_decide": booking({ status: "admin_cancelled" }) } }),
  S("cb acancel_yes error", adminCb("acancel_yes:12"), { db: { "rpc:uhm_decide": { error: "x" } } }),
  S("cb acancel_yes bad", adminCb("acancel_yes:-1")),
  S("cb unknown", cb("zzz")),
  S("cb answer fails", cb("zzz"), { tg: { answerCallbackQuery: { __status: 400, __body: { ok: false } } } }),
  S("db error message to user", T(privateMsg(501, "/start")), {
    db: { "POST uhm_sessions": { __status: 500, __text: "boom" } },
  }),
  S("missing config row", T(privateMsg(501, "/start")), { db: { "GET uhm_config": [] } }),
  S("telegram error message to user", T(privateMsg(501, "/start")), {
    db: base,
    tg: { sendMessage: { __status: 400, __body: { ok: false, description: "bad" } } },
  }),
  S("bad json", { headers: hook, body: "{" }),
];
