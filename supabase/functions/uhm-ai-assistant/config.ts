// Configuration and constants of uhm-ai-assistant.
import { ADMIN_IDS, BOT_TOKEN } from "../_shared/env.ts";

/** Numeric id of the bot (replies to its messages trigger the assistant). */
export const BOT_ID = Number(BOT_TOKEN.split(":")[0]) || 0;

/** Bump when knowledge.ts changes so cached answers are not reused. */
export const KNOWLEDGE_VERSION = 1;

/** Time budget for one question (all provider attempts together). */
export const ASK_BUDGET_MS = 25_000;
/** Timeout of one provider HTTP call. */
export const CALL_TIMEOUT_MS = 10_000;
/** How many slots one question may try. */
export const MAX_ATTEMPTS = 4;

export const MAX_QUESTION_CHARS = 500;
export const MAX_ANSWER_CHARS = 1500;

/** Minutes the bot's answers stay in the group before uhm-group-cleanup deletes them. */
export const ANSWER_KEEP_MIN = 30;
export const NOTICE_KEEP_MIN = 60;
/** Users tagged per "assistant is back" message. */
export const TAGS_PER_MESSAGE = 20;

/** A bot administrator in their own private chat with the bot. */
export const isAdminChat = (u: any, chat: any) =>
  chat?.type === "private" && !!u?.id && !u.is_bot && String(u.id) === String(chat.id) &&
  ADMIN_IDS.includes(String(u.id));

export const isAdminUser = (u: any) => !!u?.id && ADMIN_IDS.includes(String(u.id));
