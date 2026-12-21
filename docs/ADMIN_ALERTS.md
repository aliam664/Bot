# هشدار خطا به ادمین‌ها (Admin alerts)

When a part of the bot fails, every bot admin (`TELEGRAM_ADMIN_IDS`) gets a private message instead of the failure
ending silently in the function log.

## What is told

| Where                                                          | When                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every function's `index.ts`                                    | an uncaught error in a webhook update or a cron run                                                                                                                                                                                                                                                                                                                                       |
| `uhm-wordle`                                                   | a handler wrapped in `quiet(…, tag)` fails; `uhm-group-fun` does not answer (timeout, boot error, worker limit, no connection)                                                                                                                                                                                                                                                            |
| `uhm-group-fun`                                                | `uhm-ai-assistant` / `uhm-admin-dashboard` do not answer; a background task fails                                                                                                                                                                                                                                                                                                         |
| `uhm-ai-assistant`                                             | a background task (chat, question, photo score, summary, /faq, …) crashes — the member also gets «😔 یه مشکلی پیش اومد…»; every AI model failed (with each model's reason; in chat the member then gets an answer from the reply bank or a ready one when one fits — the alert says which); the AI answer was unusable; no photo judge answered; an admin button / private message failed |
| watch (cron `uhm-alert-watch`, every minute, `{"watch":true}`) | the summary of repeats; Telegram's `getWebhookInfo` reports a fresh delivery error (the whole bot is silent) or 100+ waiting updates; a cron call crashed before the function could tell (pg_net answers: timeout, 546 worker limit, boot error); no AI slot that really answers; keys switched on that have not answered for 2 days (once a day)                                         |

A failure that the next function in the chain already told (its own HTTP 500, `ReportedError`) is never told twice.
Harmless Telegram answers (the user blocked the bot, a message already deleted, a too-old button …) are no failures.

## The message

Part (Persian names), the error (secrets removed: bot token, service key, provider keys, JWTs, `?key=`), details (e.g.
why each AI model failed), the code place (`uhm-wordle/guess.ts:45`), the member and chat, the text / button, how often
it repeated since the last alert, the consequence and whether the member was told. Buttons: «🔕 ۱ ساعت بی‌صدا» / «🔕 ۲۴
ساعت» (for every admin), then «🔔 دوباره روشن کن».

## No spam

`uhm_alert_take` (migration `20261223090000_uhm_admin_alerts.sql`): the same failure (function + part + error with
numbers and quotes taken out) at most once per cooldown (10 minutes by default, 30–1440 for the watch), at most 8 alerts
in 10 minutes overall; the rest is counted and comes in the next alert or in the watch's summary. When the database
itself is down, the worker counts (the alert still goes out).

Code: `supabase/functions/_shared/alert.ts`, `supabase/functions/uhm-ai-assistant/alerts.ts`. Tests:
`tests/unit/alert_test.ts`, `tests/functions/admin-alerts_test.ts`, `tests/db/admin_alerts_db_test.ts`.
