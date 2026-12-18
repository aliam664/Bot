# Last sync from Supabase

- Time: 2026-12-04 22:13 UTC
- Project: UHM Launcher (`ewjvnqlqacljflvjbpbv`), region `us-east-1`
- Postgres: 17.11.0.011
- Edge Functions: 11
- Migrations: 70 (latest `20261204214446_uhm_wordle_front`)
- Scope: Telegram bot only (functions `uhm-*`, schema `public.uhm_*`); 8 launcher migrations kept as placeholders
- Tables (public.uhm_*): 61 | SQL functions: 164 | cron jobs: 14
- Full schema dump: yes

| Function                  | Version | verify_jwt |
| ------------------------- | ------- | ---------- |
| `uhm-admin-dashboard`     | 5       | False      |
| `uhm-analytics-gateway`   | 3       | False      |
| `uhm-dooz-gateway`        | 7       | False      |
| `uhm-group-cleanup`       | 2       | False      |
| `uhm-group-fun`           | 13      | False      |
| `uhm-idle-cleanup`        | 1       | False      |
| `uhm-notification-worker` | 4       | False      |
| `uhm-rank-tags`           | 3       | False      |
| `uhm-telegram-booking`    | 8       | False      |
| `uhm-wordchain-service`   | 8       | False      |
| `uhm-wordle`              | 5       | False      |

| Seed table             | Rows  |
| ---------------------- | ----- |
| `uhm_config`           | 1     |
| `uhm_score_config`     | 1     |
| `uhm_channels`         | 1     |
| `uhm_questions`        | 3     |
| `uhm_weekly`           | 7     |
| `uhm_fun_bank`         | 698   |
| `uhm_wd_words`         | 1461  |
| `uhm_wd_stop`          | 139   |
| `uhm_wd_dict`          | 76771 |
| `uhm_chain_dictionary` | 98290 |
