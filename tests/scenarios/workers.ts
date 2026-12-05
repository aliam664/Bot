// Scenarios for the cron-driven workers.
// deno-lint-ignore-file no-explicit-any
import type { Scenario } from "../support/world.ts";
import { BOT_ID } from "../support/world.ts";
import { GROUP, hook, job } from "../support/updates.ts";

const S = (name: string, request: Scenario["request"], extra: Partial<Scenario> = {}): Scenario => ({
  name,
  request,
  ...extra,
});
const common = [
  S("GET rejected", { method: "GET" }),
  S("unauthorized", { headers: hook, body: {} }),
];
const err = (description = "", status = 400) => ({ __status: status, __body: { ok: false, description } });

export const scenarios: Record<string, Scenario[]> = {
  "uhm-group-cleanup": [
    ...common,
    S("cleanup run", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_cleanup_expire_numbers": [{ chat_id: GROUP, message_id: 3 }, { chat_id: GROUP, message_id: null }],
        "rpc:uhm_cleanup_take": [
          { chat_id: GROUP, message_id: 10, lease_id: "a" },
          { chat_id: GROUP, message_id: 11, lease_id: "b" },
          { chat_id: GROUP, message_id: 12, lease_id: "c" },
        ],
        "rpc:uhm_cleanup_finish": true,
      },
      tg: {
        deleteMessage: (b: any) =>
          b.message_id === 11
            ? err("Bad Request: message to delete not found")
            : b.message_id === 12
            ? err("forbidden", 403)
            : true,
      },
    }),
    S("cleanup expire fails", { headers: job, body: {} }, {
      db: { "rpc:uhm_cleanup_expire_numbers": { __status: 500, __text: "x" }, "rpc:uhm_cleanup_take": [] },
    }),
    S("cleanup take fails", { headers: job, body: {} }, {
      db: { "rpc:uhm_cleanup_expire_numbers": [], "rpc:uhm_cleanup_take": { __status: 500, __text: "x" } },
    }),
  ],
  "uhm-idle-cleanup": [
    ...common,
    S("idle run", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_idle_take": [
          { chat_id: GROUP, user_id: 1, message_id: 1, lease_id: "a" },
          { chat_id: GROUP, user_id: 1, message_id: 2, lease_id: "b" },
          { chat_id: GROUP, user_id: 1, message_id: 3, lease_id: "c" },
          { chat_id: GROUP - 1, user_id: 2, message_id: 4, lease_id: "d" },
          { chat_id: GROUP - 2, user_id: 3, message_id: 5, lease_id: "e" },
          { chat_id: GROUP - 2, user_id: 3, message_id: 6, lease_id: "f" },
        ],
        "rpc:uhm_idle_permission_ok": (b: any) => b.p_user !== 3 || true,
        "rpc:uhm_idle_check": (b: any) => b.p_message !== 2,
        "rpc:uhm_idle_finish": true,
      },
      tg: {
        getChatMember: (b: any) =>
          b.chat_id === GROUP
            ? { status: "administrator", can_delete_messages: true }
            : b.chat_id === GROUP - 1
            ? { status: "member" }
            : { status: "creator" },
        deleteMessage: (b: any) =>
          b.message_id === 3
            ? err("message to delete not found")
            : b.message_id === 5
            ? { __status: 429, __body: { ok: false, parameters: { retry_after: 30 } } }
            : true,
      },
    }),
    S("idle permission paused", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_idle_take": [{ chat_id: GROUP, user_id: 1, message_id: 1, lease_id: "a" }],
        "rpc:uhm_idle_permission_ok": false,
      },
      tg: { getChatMember: { status: "creator" } },
    }),
    S("idle telegram error", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_idle_take": [{ chat_id: GROUP, user_id: 1, message_id: 1, lease_id: "a" }],
        "rpc:uhm_idle_permission_ok": true,
        "rpc:uhm_idle_check": true,
      },
      tg: { getChatMember: { status: "creator" }, deleteMessage: err("forbidden", 403) },
    }),
    S("idle db failure", { headers: job, body: {} }, { db: { "rpc:uhm_idle_take": { __status: 500, __text: "x" } } }),
  ],
  "uhm-notification-worker": [
    ...common,
    S("notifications", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_enqueue_notifications": 3,
        "rpc:uhm_take_notifications": [
          { id: 1, lease_id: "a", booking_id: 10, event: "reminder", recipient_type: "customer", recipient_id: 501 },
          { id: 2, lease_id: "b", booking_id: 10, event: "reminder", recipient_type: "admin", recipient_id: 111 },
          { id: 3, lease_id: "c", booking_id: 11, event: "expired", recipient_type: "customer", recipient_id: 502 },
          { id: 4, lease_id: "d", booking_id: 12, event: "reminder", recipient_type: "customer", recipient_id: 503 },
          { id: 5, lease_id: "e", booking_id: 13, event: "expired", recipient_type: "admin", recipient_id: 504 },
          { id: 6, lease_id: "f", booking_id: 14, event: "reminder", recipient_type: "customer", recipient_id: 505 },
          { id: 7, lease_id: "g", booking_id: 15, event: "reminder", recipient_type: "customer", recipient_id: 506 },
        ],
        "GET uhm_bookings": (_b: any, url: URL) => {
          const id = url.searchParams.get("id");
          if (id === "eq.10") {
            return [{ id: 10, status: "confirmed", starts_at: "2026-12-06T08:00:00Z", display_name: "Ali" }];
          }
          if (id === "eq.11") return [{ id: 11, status: "expired", starts_at: "2026-12-06T08:00:00Z" }];
          if (id === "eq.12") return [{ id: 12, status: "cancelled", starts_at: "2026-12-06T08:00:00Z" }];
          if (id === "eq.13") return [{ id: 13, status: "expired", starts_at: "2026-12-06T08:00:00Z" }];
          if (id === "eq.14") return { __status: 500, __text: "x" };
          if (id === "eq.15") return [{ id: 15, status: "confirmed", starts_at: "2026-12-01T08:00:00Z" }];
          return [];
        },
        "rpc:uhm_finish_notification": true,
      },
      tg: {
        sendMessage: (
          b: any,
        ) => (b.chat_id === 502 ? err("blocked", 403) : b.chat_id === 504 ? err("", 500) : { message_id: 1 }),
      },
    }),
    S("notifications db failure", { headers: job, body: {} }, {
      db: { "rpc:uhm_enqueue_notifications": { __status: 500, __text: "x" } },
    }),
  ],
  "uhm-rank-tags": [
    ...common,
    S("rank tags", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_rank_take": [
          { chat_id: GROUP, lease_id: "L", revision: 3 },
          { chat_id: GROUP - 1, lease_id: "M", revision: 1 },
          { chat_id: GROUP - 2, lease_id: "N", revision: 1 },
        ],
        "rpc:uhm_rank_snapshot": (b: any) =>
          b.p_chat === GROUP
            ? {
              leaders: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }, { user_id: 4 }],
              managed: [
                { user_id: 2, base_tag: "Pro", applied_tag: "Pro 𝟐ⁿᵈ", planned_tag: null },
                { user_id: 5, base_tag: "", applied_tag: "𝟏ˢᵗ", planned_tag: null },
                { user_id: 6, blocked: true },
                { user_id: 7, base_tag: "x", applied_tag: "x", planned_tag: null },
                { user_id: 8, base_tag: "", applied_tag: "", planned_tag: null },
              ],
            }
            : b.p_chat === GROUP - 1
            ? { leaders: [{ user_id: 9 }], managed: [] }
            : null,
        "rpc:uhm_rank_plan": (b: any) => b.p_user !== 8,
        "rpc:uhm_rank_commit": true,
        "rpc:uhm_rank_note": (b: any) => (b.p_user === 9 ? { __status: 500, __text: "x" } : true),
        "rpc:uhm_rank_block": true,
        "rpc:uhm_rank_finish": true,
      },
      tg: {
        getChatMember: (b: any) =>
          ({
            1: { status: "member", tag: "" },
            2: { status: "administrator", can_be_edited: true, custom_title: "Pro 𝟐ⁿᵈ" },
            3: { status: "administrator", can_be_edited: false },
            5: { status: "member", tag: "𝟏ˢᵗ" },
            7: { status: "restricted", tag: "changed" },
            8: { status: "member", tag: "" },
            9: { status: "member", tag: "a very long tag here" },
          } as any)[b.user_id] ?? { status: "left" },
        setChatMemberTag: (b: any) => (b.user_id === 1 ? true : { message_id: 1 }),
      },
    }),
    S("rank take fails", { headers: job, body: {} }, { db: { "rpc:uhm_rank_take": { __status: 500, __text: "x" } } }),
    S("rank tg failure", { headers: job, body: {} }, {
      db: {
        "rpc:uhm_rank_take": [{ chat_id: GROUP, lease_id: "L", revision: 3 }],
        "rpc:uhm_rank_snapshot": { leaders: [{ user_id: 1 }] },
        "rpc:uhm_rank_plan": true,
        "rpc:uhm_rank_commit": false,
        "rpc:uhm_rank_finish": true,
      },
    }),
  ],
};
void BOT_ID;
