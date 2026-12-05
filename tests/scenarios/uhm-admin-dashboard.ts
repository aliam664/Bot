// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import {
  ADMIN,
  bot,
  callback,
  GROUP,
  groupMsg,
  hook,
  PERSONAL,
  privateChat,
  privateMsg,
  replyTo,
  user,
} from "../support/updates.ts";

const T = (u: any): Scenario["request"] => ({ headers: hook, body: u });
const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});
const adminCb = (data: string) => T(callback(data, { chat: privateChat(ADMIN), from: user(ADMIN) }));
const personalCb = (data: string) => T(callback(data, { chat: privateChat(PERSONAL), from: user(PERSONAL) }));
const groupsList = Array.from(
  { length: 10 },
  (_, i) => ({ chat_id: GROUP - i, title: i === 3 ? "" : `گروه ${i}\nخط`, messages: 10 * i }),
);
const msgs = Array.from({ length: 6 }, (_, i) => ({
  update_id: 100 + i,
  user_id: i === 2 ? null : 500 + i,
  user_name: `U${i}`,
  sent_at: "2026-12-01T10:00:00Z",
  message_text: i === 1 ? "" : `متن ${i}`,
  message_type: "text",
}));

export const scenarios: Scenario[] = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { body: groupMsg("x") }),
  S("group message recorded", T(groupMsg("hello"))),
  S("group record fails", T(groupMsg("hello")), { db: { "rpc:uhm_dash_record": { __status: 500, __text: "x" } } }),
  S("/chain handled by wordchain", T(groupMsg("/chain")), { fn: { "uhm-wordchain-service": { handled: true } } }),
  S("/medals wordchain down", T(groupMsg("/medals@UHM009_BOT")), {
    fn: { "uhm-wordchain-service": { __status: 500, __text: "x" } },
  }),
  S("reply candidate not handled", T(groupMsg("کلمه", replyTo(bot)))),
  S("reply candidate wordchain down", T(groupMsg("کلمه", replyTo(bot))), {
    fn: { "uhm-wordchain-service": { __status: 500, __text: "x" } },
  }),
  S("بات prefix candidate", T(groupMsg("بات سلام")), { fn: { "uhm-wordchain-service": { handled: true } } }),
  S("reply slash not candidate", T(groupMsg("/x", replyTo(bot)))),
  S("bot in group", T(groupMsg("بات سلام", { from: bot }))),
  S("race callback", T(callback("ad:race:join:5")), { fn: { "uhm-wordchain-service": { handled: true } } }),
  S("race callback down", T(callback("ad:race:join:5")), {
    fn: { "uhm-wordchain-service": { __status: 500, __text: "x" } },
  }),
  S("ad:home admin", adminCb("ad:home")),
  S("ad:home personal-only user denied", personalCb("ad:home")),
  S("ad: from group denied", T(callback("ad:home"))),
  S("ad:groups page 0", adminCb("ad:groups:0"), { db: { "rpc:uhm_dash_groups": groupsList } }),
  S("ad:groups page 1", adminCb("ad:groups:1"), { db: { "rpc:uhm_dash_groups": groupsList } }),
  S("ad:groups empty", adminCb("ad:groups:x"), { db: { "rpc:uhm_dash_groups": [] } }),
  S("ad:g view", adminCb(`ad:g:${GROUP}`), {
    db: {
      "rpc:uhm_dash_group": {
        title: "گروه تست",
        total: 10,
        messages_24h: 2,
        messages_7d: 5,
        active_24h: 1,
        active_7d: 3,
        participants: 4,
        top_users: [{ user_id: 501, name: "Ali", messages: 4 }],
        leaderboard: [{ name: "A", total: 9 }, { name: "B", total: 5 }, { name: "C", total: 1 }, {
          name: "D",
          total: 0,
        }],
      },
    },
  }),
  S("ad:g view empty", adminCb(`ad:g:${GROUP}`), { db: { "rpc:uhm_dash_group": { title: "x" } } }),
  S("ad:m page 0", adminCb(`ad:m:${GROUP}:0`), { db: { "rpc:uhm_dash_messages": msgs } }),
  S("ad:m page 2 short", adminCb(`ad:m:${GROUP}:2`), { db: { "rpc:uhm_dash_messages": msgs.slice(0, 2) } }),
  S("ad:um user messages", adminCb(`ad:um:${GROUP}:501:1`), { db: { "rpc:uhm_dash_messages": msgs } }),
  S("ad:um no messages", adminCb(`ad:um:${GROUP}:501:0`), { db: { "rpc:uhm_dash_messages": [] } }),
  S("ad:u user view", adminCb(`ad:u:${GROUP}:501:0`), {
    db: {
      "rpc:uhm_dash_user": {
        name: "Ali",
        username: "ali",
        messages: 3,
        messages_24h: 1,
        messages_7d: 2,
        first_seen: "2026-11-01T00:00:00Z",
        last_seen: null,
        bot_user: true,
        bot_messages: 7,
        bot_last_seen: "2026-12-01T00:00:00Z",
      },
    },
  }),
  S("ad:u user not in bot", adminCb(`ad:u:${GROUP}:501:0`), {
    db: { "rpc:uhm_dash_user": { name: "Ali", bot_user: false } },
  }),
  S("ad:msg view", adminCb(`ad:msg:${GROUP}:101`), {
    db: {
      "rpc:uhm_dash_message": {
        user_id: 501,
        user_name: "Ali",
        username: "ali",
        sent_at: "2026-12-01T00:00:00Z",
        message_type: "photo",
        message_text: null,
      },
    },
  }),
  S("ad:msg missing", adminCb(`ad:msg:${GROUP}:101`), { db: { "rpc:uhm_dash_message": null } }),
  S("ad:msg anonymous", adminCb(`ad:msg:${GROUP}:101`), {
    db: { "rpc:uhm_dash_message": { user_name: "?", message_text: "x".repeat(3100) } },
  }),
  S("ad: bad chat", adminCb("ad:g:123")),
  S("ad: bad user", adminCb(`ad:u:${GROUP}:0:0`)),
  S("ad: bad msg", adminCb(`ad:msg:${GROUP}:abc`)),
  S("ad: unknown action", adminCb(`ad:zzz:${GROUP}`)),
  S("ad: db fails", adminCb("ad:groups:0"), { db: { "rpc:uhm_dash_groups": { __status: 500, __text: "x" } } }),
  S("mine list", personalCb("ad:mine:list:0"), {
    db: {
      "rpc:uhm_idle_manual_groups": Array.from(
        { length: 9 },
        (_, i) => ({ chat_id: GROUP - i, title: i ? `G${i}` : "", pending: i }),
      ),
    },
  }),
  S("mine list page 1", personalCb("ad:mine:list:1"), {
    db: {
      "rpc:uhm_idle_manual_groups": Array.from(
        { length: 9 },
        (_, i) => ({ chat_id: GROUP - i, title: `G${i}`, pending: i }),
      ),
    },
  }),
  S("mine list empty", personalCb("ad:mine:list:0"), { db: { "rpc:uhm_idle_manual_groups": [] } }),
  S("mine pick", personalCb(`ad:mine:pick:${GROUP}:1`), {
    db: { "rpc:uhm_idle_manual_preview": { id: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", title: "گروه", count: 12 } },
  }),
  S("mine pick empty", personalCb(`ad:mine:pick:${GROUP}:0`), {
    db: { "rpc:uhm_idle_manual_preview": { error: "empty" } },
  }),
  S("mine pick unavailable", personalCb(`ad:mine:pick:${GROUP}:0`), {
    db: { "rpc:uhm_idle_manual_preview": { error: "x" } },
  }),
  S("mine pick bad group", personalCb("ad:mine:pick:5:0")),
  S("mine confirm", personalCb("ad:mine:confirm:1b4e28ba-2fa1-11d2-883f-0016d3cca427"), {
    db: { "rpc:uhm_idle_manual_confirm": { count: 9 } },
  }),
  S("mine confirm already", personalCb("ad:mine:confirm:1b4e28ba-2fa1-11d2-883f-0016d3cca427"), {
    db: { "rpc:uhm_idle_manual_confirm": { count: 9, already: true } },
  }),
  S("mine confirm expired", personalCb("ad:mine:confirm:1b4e28ba-2fa1-11d2-883f-0016d3cca427"), {
    db: { "rpc:uhm_idle_manual_confirm": { error: "expired" } },
  }),
  S("mine confirm error", personalCb("ad:mine:confirm:1b4e28ba-2fa1-11d2-883f-0016d3cca427"), {
    db: { "rpc:uhm_idle_manual_confirm": { error: "x" } },
  }),
  S("mine confirm bad id", personalCb("ad:mine:confirm:nope")),
  S("mine unknown", personalCb("ad:mine:zzz")),
  S("mine denied for admin", adminCb("ad:mine:list:0")),
  S("/dashboard admin", T(privateMsg(ADMIN, "/dashboard"))),
  S("/dashboard personal", T(privateMsg(PERSONAL, "/dashboard@UHM009_BOT"))),
  S("/dashboard stranger", T(privateMsg(501, "/dashboard"))),
  S("/admin admin", T(privateMsg(ADMIN, "/admin"))),
  S("/admin stranger", T(privateMsg(501, "/admin"))),
  S("private other", T(privateMsg(ADMIN, "hi"))),
  S("telegram send fails", T(privateMsg(ADMIN, "/dashboard")), {
    tg: { sendMessage: { __status: 403, __body: { ok: false } } },
  }),
];
