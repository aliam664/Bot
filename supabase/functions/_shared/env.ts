// Environment / secrets shared by every Edge Function.
//
// Values are read once when the function boots. Missing values become "" so each
// function can answer `503 Not configured` instead of crashing.

/** Read an environment variable ("" when missing). */
export const env = (name: string): string => Deno.env.get(name) || "";

export const SUPABASE_URL = env("SUPABASE_URL");
export const SERVICE_ROLE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
export const BOT_TOKEN = env("TELEGRAM_BOT_TOKEN");
/** Secret Telegram sends in `x-telegram-bot-api-secret-token` (also used between our own functions). */
export const WEBHOOK_SECRET = env("TELEGRAM_WEBHOOK_SECRET");
/** Secret pg_cron sends in `x-uhm-job-secret`. */
export const JOB_SECRET = env("UHM_JOB_SECRET");

/** Parse a comma separated list of numeric Telegram user ids (duplicates and junk removed). */
export const parseIdList = (raw: string): string[] => [
  ...new Set(raw.split(",").map((x) => x.trim()).filter((x) => /^[1-9]\d*$/.test(x))),
];

/** Bot administrators from TELEGRAM_ADMIN_IDS (or the legacy single TELEGRAM_ADMIN_ID). */
export const ADMIN_IDS: string[] = parseIdList(env("TELEGRAM_ADMIN_IDS") || env("TELEGRAM_ADMIN_ID"));

/** Numeric id of the bot itself (the part of the token before ":"). */
export const BOT_ID = Number(BOT_TOKEN.split(":")[0]);
