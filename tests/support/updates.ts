// Builders for Telegram updates and request headers used by the tests.
// deno-lint-ignore-file no-explicit-any
import { BOT_ID, FAKE_ENV } from "./world.ts";

export const GROUP = -1001234567890;
export const ADMIN = 111; // listed in TELEGRAM_ADMIN_IDS
export const PERSONAL = 7999822666; // hard-coded personal owner in uhm-admin-dashboard
export const DATE = 1796464800;

export const hook = { "x-telegram-bot-api-secret-token": FAKE_ENV.TELEGRAM_WEBHOOK_SECRET };
export const badHook = { "x-telegram-bot-api-secret-token": "nope" };
export const job = { "x-uhm-job-secret": FAKE_ENV.UHM_JOB_SECRET };
export const setup = { "x-uhm-setup-secret": FAKE_ENV.UHM_FUN_SETUP_SECRET };

export const user = (id = 501, extra: Record<string, unknown> = {}) => ({
  id,
  is_bot: false,
  first_name: "Ali",
  last_name: "Test",
  username: `user${id}`,
  ...extra,
});
export const bot = { id: BOT_ID, is_bot: true, first_name: "UHM", username: "UHM009_BOT" };
export const groupChat = { id: GROUP, type: "supergroup", title: "Test group" };
export const privateChat = (id: number) => ({ id, type: "private", first_name: "P" });

let updateId = 9000;
export function groupMsg(text: string | undefined, extra: Record<string, any> = {}) {
  return {
    update_id: ++updateId,
    message: {
      message_id: 700 + (updateId % 100),
      date: DATE,
      chat: groupChat,
      from: user(),
      ...(text === undefined ? {} : { text }),
      ...extra,
    },
  };
}
export function privateMsg(from: number, text: string, extra: Record<string, any> = {}) {
  return {
    update_id: ++updateId,
    message: {
      message_id: 50 + (updateId % 100),
      date: DATE,
      chat: privateChat(from),
      from: user(from),
      text,
      ...extra,
    },
  };
}
export function callback(
  data: string,
  opts: { chat?: any; from?: any; messageId?: number; text?: string } = {},
) {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `cb${updateId}`,
      data,
      from: opts.from ?? user(),
      message: {
        message_id: opts.messageId ?? 4242,
        date: DATE,
        chat: opts.chat ?? groupChat,
        ...(opts.text ? { text: opts.text } : {}),
      },
    },
  };
}
export const replyTo = (from: any, extra: Record<string, any> = {}) => ({
  reply_to_message: { message_id: 600, date: DATE, chat: groupChat, from, text: "x", ...extra },
});
