// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import { ADMIN, callback, groupMsg, hook, privateChat, privateMsg, user } from "../support/updates.ts";

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});
const adminCb = (data: string) => T(callback(data, { chat: privateChat(ADMIN), from: user(ADMIN) }));
const contents = [
  { text: "سلام\nدنیا" },
  { photo: [{ file_id: "p1" }, { file_id: "p2" }], caption: "عکس" },
  { video: { file_id: "v" } },
  { document: { file_id: "d", file_name: "a.pdf" } },
  { voice: { file_id: "vo" } },
  { audio: { file_id: "au" } },
  { sticker: { file_id: "st" } },
  { animation: { file_id: "an" } },
  { video_note: { file_id: "vn" } },
  { location: { latitude: 1.5, longitude: 2.5 } },
  { contact: { first_name: "C", phone_number: "+1" } },
  {},
];
const messages = (offset: number) =>
  contents.slice(offset, offset + 6).map((c, i) => ({
    update_id: 900 + offset + i,
    received_at: "2026-12-01T10:00:00Z",
    content: c,
  }));
const stats = {
  activated_at: "2026-11-01T00:00:00Z",
  users: 10,
  new_24h: 1,
  active_24h: 2,
  active_7d: 5,
  starts: 20,
  unique_start_users: 9,
  messages: 100,
  retained_messages: 50,
  bookings_total: 4,
  bookings_pending: 1,
  bookings_confirmed: 2,
};

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: privateMsg(501, "x") }),
  S("user private message recorded + forwarded", T(privateMsg(501, "hello"))),
  S("record fails", T(privateMsg(501, "hello")), {
    db: { "rpc:uhm_analytics_record": { __status: 500, __text: "x" } },
  }),
  S("booking returns Error", T(privateMsg(501, "hello")), { fn: { "uhm-telegram-booking": "Error" } }),
  S("group message forwarded only", T(groupMsg("hello"))),
  S("admin /stats", T(privateMsg(ADMIN, "/stats")), { db: { "rpc:uhm_analytics_overview": stats } }),
  S("admin search session", T(privateMsg(ADMIN, "@user501")), {
    db: {
      "GET uhm_analytics_sessions": [{ state: "search" }],
      "GET uhm_analytics_users": (_b: any, url: URL) =>
        url.searchParams.get("select") === "user_id" ? [{ user_id: 501 }] : [{
          user_id: 501,
          display_name: "Ali",
          username: "ali",
          first_seen: null,
          last_seen: "2026-12-01T00:00:00Z",
          message_count: 4,
          start_count: 1,
        }],
      "GET uhm_analytics_messages": messages(0),
    },
  }),
  S("admin search by id not found", T(privateMsg(ADMIN, "12345")), {
    db: { "GET uhm_analytics_sessions": [{ state: "search" }], "GET uhm_analytics_users": [] },
  }),
  S("admin search invalid", T(privateMsg(ADMIN, "نام فارسی")), {
    db: { "GET uhm_analytics_sessions": [{ state: "search" }] },
  }),
  S("admin slash clears session", T(privateMsg(ADMIN, "/start")), {
    db: { "GET uhm_analytics_sessions": [{ state: "search" }] },
  }),
  S("admin no session", T(privateMsg(ADMIN, "hi")), { db: { "GET uhm_analytics_sessions": [] } }),
  S("admin /admin", T(privateMsg(ADMIN, "/admin")), { db: { "GET uhm_analytics_sessions": [] } }),
  S("cb menu", adminCb("as:menu"), { db: { "rpc:uhm_analytics_overview": { ...stats, activated_at: null } } }),
  S("cb users page 0", adminCb("as:users:0"), {
    db: {
      "GET uhm_analytics_users": Array.from(
        { length: 9 },
        (_, i) => ({ user_id: 500 + i, display_name: i ? `U${i}` : "", username: i % 2 ? `u${i}` : null }),
      ),
    },
  }),
  S("cb users page 2 empty", adminCb("as:users:2"), { db: { "GET uhm_analytics_users": [] } }),
  S("cb search", adminCb("as:search")),
  S("cb user page 1", adminCb("as:user:501:1"), {
    db: {
      "GET uhm_analytics_users": [{ user_id: 501, display_name: "Ali", message_count: 9, start_count: 0 }],
      "GET uhm_analytics_messages": messages(5),
    },
  }),
  S("cb user no messages", adminCb("as:user:501:0"), {
    db: { "GET uhm_analytics_users": [{ user_id: 501 }], "GET uhm_analytics_messages": [] },
  }),
  S("cb user missing", adminCb("as:user:501:0"), { db: { "GET uhm_analytics_users": [] } }),
  S("cb user bad id", adminCb("as:user:abc:0")),
  S("cb export", adminCb("as:export:501:0"), { db: { "GET uhm_analytics_messages": messages(0) } }),
  S("cb export page 1 empty", adminCb("as:export:501:1"), { db: { "GET uhm_analytics_messages": [] } }),
  S("cb export bad", adminCb("as:export:x:0")),
  S("cb export send fails", adminCb("as:export:501:0"), {
    db: { "GET uhm_analytics_messages": messages(0) },
    tg: { sendDocument: { __status: 400, __body: { ok: false } } },
  }),
  S("cb media photo", adminCb("as:media:901"), { db: { "GET uhm_analytics_messages": [{ content: contents[1] }] } }),
  S("cb media video fails", adminCb("as:media:902"), {
    db: { "GET uhm_analytics_messages": [{ content: contents[2] }] },
    tg: { sendVideo: { __status: 400, __body: { ok: false } } },
  }),
  S("cb media none", adminCb("as:media:900"), { db: { "GET uhm_analytics_messages": [{ content: contents[0] }] } }),
  S("cb media bad", adminCb("as:media:x")),
  S("cb delete", adminCb("as:delete:501")),
  S("cb delete bad", adminCb("as:delete:x")),
  S("cb deleteyes", adminCb("as:deleteyes:501")),
  S("cb deleteyes bad", adminCb("as:deleteyes:")),
  S("cb unknown", adminCb("as:zzz")),
  S("cb non-admin ignored", T(callback("as:menu", { chat: privateChat(501), from: user(501) }))),
  S("cb from group ignored", T(callback("as:menu", { from: user(ADMIN) }))),
  S("cb answer fails", adminCb("as:search"), { tg: { answerCallbackQuery: { __status: 400, __body: { ok: false } } } }),
  S("other callback forwarded", T(callback("home", { chat: privateChat(501) }))),
];
