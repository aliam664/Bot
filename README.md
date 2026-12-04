<div dir="rtl">

# 🤖 UHM Bot — ربات تلگرام UHM (`@UHM009_BOT`) روی Supabase

این مخزن، **نسخه‌ی گیت‌هاب پروژه‌ی Supabase ربات تلگرام UHM** است. از این به بعد کد ربات (Edge Functionها)، ساختار دیتابیس (Migrationها)، کرون‌جاب‌ها و داده‌های مرجع (دیکشنری‌ها، بانک سؤال و تنظیمات) این‌جا نگه‌داری می‌شوند و تغییرات از طریق گیت‌هاب (Branch → Pull Request → Deploy) روی پروژه‌ی زنده اعمال می‌شود.

> **پروژه‌ی منبع:** `UHM Launcher` — ref: `ewjvnqlqacljflvjbpbv` — منطقه: `us-east-1` — Postgres 17
> پروژه‌ی دیگر حساب (`TikTacProject`، ref: `vnnjrnpgyvtuuqkaiyut`) هیچ Edge Functionی ندارد و به ربات مربوط نیست؛ در این مخزن کپی نشده.

---

## فهرست

1. [وضعیت کلون و اولین همگام‌سازی](#-وضعیت-کلون-و-اولین-همگامسازی-مهم)
2. [ساختار مخزن](#-ساختار-مخزن)
3. [معماری کلی](#-معماری-کلی)
4. [Edge Functionها](#-edge-functionها-۱۲-سرویس)
5. [دستورات و قابلیت‌های ربات](#-دستورات-و-قابلیتهای-ربات)
6. [دیتابیس](#-دیتابیس)
7. [کرون‌جاب‌ها (pg_cron)](#-کرونجابها-pg_cron)
8. [Secretها و متغیرهای محیطی](#-secretها-و-متغیرهای-محیطی)
9. [تاریخچه‌ی Migrationها](#-تاریخچهی-migrationها-۶۶-مورد)
10. [روال کار با گیت‌هاب](#-روال-کار-از-این-به-بعد)
11. [توسعه‌ی محلی](#-توسعهی-محلی)
12. [ساخت یک کپی کامل در پروژه‌ی جدید](#-ساخت-یک-کپی-کامل-در-پروژهی-جدید-بازیابی)
13. [نکات امنیتی](#-نکات-امنیتی)
14. [عیب‌یابی](#-عیبیابی)

---

## 🚦 وضعیت کلون و اولین همگام‌سازی (مهم)

برای این‌که کپی **دقیقاً همان** کدی باشد که الان روی Supabase اجرا می‌شود (بدون حتی یک کاراکتر تغییر)، کپی کردن با دست انجام نشده. به‌جای آن یک ورک‌فلوی گیت‌هاب ساخته شده که مستقیم از API مدیریتی Supabase می‌خواند و فایل‌ها را کامیت می‌کند:

| چه چیزی | از کجا خوانده می‌شود | مقصد در مخزن |
|---|---|---|
| سورس هر ۱۲ Edge Function | `supabase functions download` | `supabase/functions/<slug>/` |
| مشخصات Functionها (نسخه، verify_jwt…) | Management API | `supabase/functions.json` |
| ۶۶ Migration (متن SQL دقیق) | جدول `supabase_migrations.schema_migrations` | `supabase/migrations/<version>_<name>.sql` |
| کرون‌جاب‌ها | `cron.job` | `supabase/snapshots/cron_jobs.sql` |
| نام Secretها، اکستنشن‌ها، فهرست جدول‌ها و توابع SQL | Management API / کاتالوگ Postgres | `supabase/snapshots/project.json` |
| Dump کامل اسکیما (اختیاری) | `supabase db dump` | `supabase/snapshots/schema.sql` |
| داده‌های مرجع (بدون اطلاعات شخصی کاربران) | جدول‌های محتوایی | `supabase/seed/*.sql` |
| خلاصه‌ی آخرین همگام‌سازی | — | `supabase/SNAPSHOT.md` |

### فقط یک بار لازم است این کارها را انجام دهید

1. در داشبورد Supabase یک **Access Token** بسازید: <https://supabase.com/dashboard/account/tokens>
2. در گیت‌هاب: `Settings → Secrets and variables → Actions → New repository secret`
   - `SUPABASE_ACCESS_TOKEN` = توکن مرحله‌ی ۱ (**الزامی**)
   - `SUPABASE_DB_PASSWORD` = رمز دیتابیس پروژه (اختیاری؛ برای `schema.sql` و برای Deploy کردن Migration لازم است)
3. ورک‌فلو را اجرا کنید:
   - از تب **Actions → «Supabase → GitHub sync» → Run workflow** (وقتی این شاخه در `main` مرج شده باشد)، **یا**
   - هر تغییری در فایل `.github/supabase-sync-request` بدهید و پوش کنید (روی هر شاخه‌ای کار می‌کند).
4. چند دقیقه بعد یک کامیت با پیام `sync: pull live Supabase project (...)` روی همان شاخه اضافه می‌شود و کپی کامل است. ✅

> هر وقت از داشبورد Supabase یا ابزار دیگری مستقیم چیزی را روی پروژه‌ی زنده عوض کردید، همین ورک‌فلو را دوباره اجرا کنید تا گیت‌هاب با Supabase یکی شود.

---

## 📁 ساختار مخزن

```text
.
├── README.md                         ← همین فایل
├── .env.example                      ← فهرست نام همه‌ی Secretها (بدون مقدار)
├── .gitignore
├── scripts/
│   └── sync_from_supabase.py         ← اسکریپت کپی دقیق از Supabase به مخزن
├── .github/
│   ├── supabase-sync-request         ← با تغییر این فایل، همگام‌سازی اجرا می‌شود
│   └── workflows/
│       ├── supabase-sync.yml         ← Supabase → GitHub (کپی/به‌روزرسانی)
│       └── supabase-deploy.yml       ← GitHub → Supabase (استقرار دستی و محافظت‌شده)
└── supabase/
    ├── config.toml                   ← تنظیمات Supabase CLI (project_id و verify_jwt توابع)
    ├── functions/                    ← سورس Edge Functionها (پس از اولین sync)
    │   ├── uhm-group-fun/index.ts
    │   ├── uhm-dooz-gateway/index.ts
    │   └── ...
    ├── functions.json
    ├── migrations/                   ← ۶۶ فایل SQL به ترتیب نسخه
    ├── seed/                         ← داده‌های مرجع
    ├── snapshots/                    ← cron_jobs.sql, project.json, schema.sql
    └── SNAPSHOT.md
```

---

## 🏗 معماری کلی

کل بک‌اند ربات **Serverless** است: هیچ سرور جداگانه‌ای وجود ندارد. تلگرام آپدیت‌ها را به یک Edge Function (وبهوک) می‌فرستد، منطق بازی‌ها و امتیازدهی تا حد ممکن داخل **توابع PL/pgSQL** دیتابیس (RPC) پیاده شده و کارهای زمان‌بندی‌شده با **pg_cron + pg_net** انجام می‌شوند.

```mermaid
flowchart LR
    TG[Telegram<br/>@UHM009_BOT] -- webhook + x-telegram-bot-api-secret-token --> FUN[uhm-group-fun<br/>روتر اصلی]
    FUN -- آمار گروه / admin در پیوی --> DASH[uhm-admin-dashboard]
    FUN -- duel:* / fun:* / دستورات بازی --> RPC[(Postgres RPC<br/>uhm_fun_* / uhm_duel_*)]
    FUN -- آپدیت‌های رسیدگی‌نشده --> DOOZ[uhm-dooz-gateway]
    DOOZ --> OTHERS[سرویس‌های بعدی زنجیره<br/>booking / analytics / wordchain]
    subgraph Supabase
      RPC
      CRON[pg_cron] -- pg_net + x-uhm-job-secret --> WORKERS[notification-worker<br/>group-cleanup<br/>rank-tags<br/>wordchain-service<br/>idle-cleanup]
      VAULT[(Vault<br/>uhm_booking_job_secret)] --> CRON
    end
    WORKERS -- Bot API --> TG
```

**الگوهای مشترک در همه‌ی سرویس‌ها**

- دسترسی به دیتابیس از طریق REST (`/rest/v1`) با `SUPABASE_SERVICE_ROLE_KEY`؛ همه‌ی جدول‌ها **RLS فعال** دارند و از سمت کلاینت عمومی قابل دسترس نیستند.
- احراز هویت وبهوک با هدر `x-telegram-bot-api-secret-token` (= `TELEGRAM_WEBHOOK_SECRET`).
- احراز هویت فراخوانی‌های کرون با هدر `x-uhm-job-secret` که مقدارش از Vault (`uhm_booking_job_secret`) خوانده می‌شود و باید با `UHM_JOB_SECRET` یکی باشد.
- `verify_jwt = false` برای همه‌ی توابع (احراز هویت با همین هدرهای اختصاصی انجام می‌شود).
- مجوزهای ادمین فقط بر اساس **شناسه‌ی عددی تلگرام** (`TELEGRAM_ADMIN_IDS`).
- الگوی صف قابل‌اعتماد (Outbox + Lease): رکوردها با `lease_id/lease_until` برداشته می‌شوند، با `attempts/next_at` دوباره تلاش می‌شوند و در نهایت `done/dead` می‌شوند.
- پاک‌سازی خودکار پیام‌های ربات و دستورات در گروه‌ها (`uhm_cleanup_enqueue` → صف `uhm_group_cleanup`).
- زمان‌ها به وقت **ایران (Asia/Tehran)** و تقویم شمسی نمایش داده می‌شوند؛ ارقام فارسی/عربی ورودی نرمال می‌شوند.

> ترتیب دقیق زنجیره‌ی بعد از `uhm-dooz-gateway` پس از اولین sync در سورس قابل مشاهده است. آنچه بالا آمده از کامنت‌ها و کد توابع زنده استخراج شده است.

---

## ⚡ Edge Functionها (۱۲ سرویس)

| Slug | نام در داشبورد | نسخه | نقش | فراخوانی توسط |
|---|---|---|---|---|
| `uhm-group-fun` | UHM Group Fun Games | v13 | **روتر اصلی وبهوک**؛ بازی‌های گروهی (`/quiz` `/word` `/either` `/number`)، امتیاز هفتگی و چالش روزانه، دوئل ۱به۱ با شرط امتیاز، راهنمای پین‌شده؛ آپدیت‌های دیگر را به `uhm-dooz-gateway` پاس می‌دهد و آمار را به `uhm-admin-dashboard` | Telegram webhook |
| `uhm-admin-dashboard` | UHM Private Admin Reporting | v5 | ثبت فعالیت گروه‌ها و گزارش خصوصی ادمین (`/admin` در پیوی) | `uhm-group-fun` |
| `uhm-dooz-gateway` | UHM Group Dooz | v7 | بازی دوز (XO) گروهی، ریتینگ ELO، `/dooz` `/rank` `/mystats` `/doozrules` | زنجیره‌ی وبهوک |
| `uhm-wordchain-service` | UHM Word Chain and Medals | v8 | کلمه‌زنجیره و مسابقه‌ی سرعت کلمات (`/chain`)، مدال‌ها، انتشار نتایج | وبهوک + کرون (هر دقیقه و هر ۵ ثانیه) |
| `uhm-analytics-gateway` | UHM Analytics Gateway | v3 | ثبت آمار کاربران و پیام‌ها (`uhm_analytics_*`) | زنجیره‌ی وبهوک |
| `uhm-telegram-booking` | UHM Telegram Booking | v8 | سیستم نوبت‌دهی چندادمینه: `/start`، انتخاب زمان خالی، سؤالات فرم، تأیید/رد ادمین، پنل `/admin` (برنامه‌ی هفتگی، استثناها، کانال‌های اجباری، سؤال‌ها، تنظیمات)، حالت `?job=1` برای انقضا و یادآوری | زنجیره‌ی وبهوک + job |
| `uhm-notification-worker` | UHM Reliable Notification Worker | v4 | ارسال پیام‌های صف `uhm_notification_outbox` با تلاش مجدد | کرون هر دقیقه |
| `uhm-group-cleanup` | UHM Group Message Cleanup | v2 | حذف زمان‌بندی‌شده‌ی پیام‌های ربات/دستورات در گروه | کرون هر دقیقه |
| `uhm-idle-cleanup` | UHM Personal Inactivity Cleanup | v1 | پاک‌سازی پیام‌های کاربرانی که پاک‌سازی شخصی بعد از عدم فعالیت را فعال کرده‌اند | کرون هر ۱۰ ثانیه (اگر `uhm_idle_due()`) |
| `uhm-rank-tags` | UHM Rank Tag Synchronizer | v3 | همگام‌سازی تگ/عنوان اعضا بر اساس رتبه‌ی امتیازی | کرون هر دقیقه |
| `api` | UHM Production API | v25 | API تولیدی **UHM Launcher** (لایسنس، پکیج‌ها، تلمتری، تنظیمات تماس) — بخش غیرتلگرامی پروژه | کلاینت لانچر |
| `update-key-broker` | update-key-broker | v12 | امضای آپدیت‌های لانچر (`UHM_UPDATER_SIGNING_PRIVATE_KEY`) | کلاینت لانچر |

---

## 🎮 دستورات و قابلیت‌های ربات

**دستورات گروه** (منوی دستورات توسط `uhm-group-fun` با `setMyCommands` تنظیم می‌شود):

| دستور | کاربرد |
|---|---|
| `/duel` | دوئل و شرط‌بندی دو نفره (ریپلای روی پیام حریف یا `دوئل @username 50`) — ۵ روم: 🎲 تاس تلگرام، ✂️ سنگ‌کاغذقیچی، ❌ دوز ۳×۳، ⚡ کوییز سرعتی ۱به۱، 🔐 کد ۴ رقمی |
| `/quiz` | مسابقه‌ی اطلاعات عمومی چندنفره |
| `/either` | دوراهی؛ حدس نظر جمع |
| `/word` | حدس کلمه‌ی گروهی با راهنما |
| `/number` | پیدا کردن کد مخفی ۴ رقمی |
| `/chain` | مسابقه‌ی سرعت کلمات / کلمه‌زنجیره (دیکشنری ~۹۸ هزار واژه‌ی فارسی Lilak) |
| `/dooz` | دوز دو نفره‌ی آزاد با ریتینگ ELO |
| `/score` | لیگ هفتگی و جدول امتیازها |
| `/daily` | چالش روزانه و نوار برد |
| `/medals` | مدال‌ها و افتخارات |
| `/guide` ، `/help` ، `/pin` | راهنما و پین کردن راهنمای بازی‌ها (همچنین متن‌های «پین راهنما»، «راهنمای بازی») |
| `/rank` ، `/mystats` ، `/doozrules` | رتبه و آمار دوز |

**پیوی ربات:** `/start` (منوی نوبت‌دهی: درخواست نوبت، نوبت‌های من، بررسی عضویت در کانال‌ها) و `/admin` (پنل مدیریت برای ادمین‌ها).

**در حال توسعه:** اسکیما‌ی بازی **Wordle فارسی** (`uhm_wd_*`، Migration `20261204210314_uhm_wordle_schema`) با دیکشنری ۷۶٬۷۱۴ کلیدی ساخته شده ولی هنوز Edge Function جداگانه‌ای برای آن منتشر نشده است.

---

## 🗄 دیتابیس

- **اسکیماها:** `public` (ربات تلگرام، ۶۲ جدول با پیشوند `uhm_`) و `uhm` (لانچر، ۱۷ جدول)
- **اکستنشن‌ها:** `pg_cron 1.6.4`، `pg_net 0.20.4`، `pgcrypto`، `uuid-ossp`، `pg_stat_statements`، `supabase_vault`
- **توابع SQL:** ۱۴۳ تابع در `public` (تقریباً همه `SECURITY DEFINER`) + ۱۷ تابع در `uhm`
- **Storage:** هیچ باکتی وجود ندارد
- **RLS:** روی تمام جدول‌ها فعال است

### جدول‌ها بر اساس قابلیت

| قابلیت | جدول‌ها |
|---|---|
| نوبت‌دهی | `uhm_bookings`, `uhm_config`, `uhm_channels`, `uhm_questions`, `uhm_weekly`, `uhm_exceptions`, `uhm_sessions`, `uhm_notification_outbox`, `uhm_notification_admins` |
| آمار و داشبورد | `uhm_analytics_users`, `uhm_analytics_messages`, `uhm_analytics_sessions`, `uhm_analytics_seen`, `uhm_analytics_meta`, `uhm_group_activity_messages` (نگهداری ۹۰ روز) |
| دوز | `uhm_dooz_games`, `uhm_dooz_ratings`, `uhm_dooz_rating_matches` |
| بازی‌های گروهی | `uhm_fun_bank` (۶۹۸ آیتم سؤال/کلمه/دوراهی), `uhm_fun_rounds`, `uhm_fun_guesses`, `uhm_fun_votes`, `uhm_fun_points`, `uhm_fun_seen`, `uhm_number_messages` |
| دوئل و راهنما | `uhm_duels`, `uhm_group_guides`, `uhm_group_sparks` |
| امتیاز، مدال، رتبه | `uhm_score_config`, `uhm_score_events`, `uhm_score_dooz_awards`, `uhm_player_progress`, `uhm_rank_jobs`, `uhm_rank_managed`, `uhm_rank_notes`, `uhm_chat_members` |
| کلمه‌زنجیره | `uhm_chain_dictionary` (۹۸٬۲۹۰ واژه), `uhm_chain_dictionary_import`, `uhm_chain_rounds`, `uhm_chain_turns`, `uhm_chain_cleanup_messages` |
| مسابقه‌ی سرعت | `uhm_race_matches`, `uhm_race_players`, `uhm_race_stages`, `uhm_race_messages`, `uhm_race_feedback` |
| پاک‌سازی | `uhm_group_cleanup`, `uhm_idle_groups`, `uhm_idle_users`, `uhm_idle_messages`, `uhm_idle_manual_requests`, `uhm_idle_manual_items` |
| Wordle (جدید) | `uhm_wd_dict` (۷۶٬۷۱۴), `uhm_wd_words`, `uhm_wd_rounds`, `uhm_wd_guesses`, `uhm_wd_series`, `uhm_wd_custom`, `uhm_wd_seen`, `uhm_wd_stop`, `uhm_wd_meta` |
| لانچر (اسکیما `uhm`) | `licenses`, `packages`, `package_*`, `custom_roles`, `admin_access`, `admin_memberships`, `audit_events`, `telemetry_events`, `install_reports`, `challenges`, `rate_limits`, `service_settings`, `contact_settings` |

### تریگرها

| جدول | تریگر → تابع |
|---|---|
| `uhm_bookings` | `uhm_expired_notification` → `uhm_on_expired` |
| `uhm_dooz_games` | امتیازدهی (`uhm_score_dooz_finished`)، ELO (`uhm_dooz_elo_trigger`)، رتبه (`uhm_rank_score_changed`)، ثبت راهنمای گروه |
| `uhm_fun_rounds` | پاک‌سازی پایان بازی عدد/کلمه، ثبت راهنمای گروه |
| `uhm_fun_guesses` / `uhm_fun_votes` / `uhm_fun_points` | امتیازدهی و به‌روزرسانی رتبه |
| `uhm_score_events` | `uhm_rank_score_changed` |
| `uhm_chain_rounds` | `uhm_chain_cleanup_on_finish` |
| `uhm_duels` / `uhm_race_matches` | `uhm_register_game_group_guide_trg` |
| `uhm_group_activity_messages` | `uhm_idle_capture` |
| `uhm.packages` | `snapshot_release`, `sync_package_children` |

### داده‌های مرجع (seed)

این جدول‌ها در `supabase/seed/` خروجی گرفته می‌شوند چون برای کار ربات لازم‌اند و اطلاعات شخصی ندارند:
`uhm_config`, `uhm_score_config`, `uhm_channels`, `uhm_questions`, `uhm_weekly`, `uhm_fun_bank`, `uhm_wd_meta`, `uhm_wd_words`, `uhm_wd_stop`, `uhm_wd_dict`, `uhm_chain_dictionary`.

جدول‌های حاوی داده‌ی کاربران (نوبت‌ها، آمار، اعضا، امتیازها، جلسات و…) **عمداً** در گیت‌هاب ذخیره نمی‌شوند.

---

## ⏰ کرون‌جاب‌ها (pg_cron)

| # | نام | زمان‌بندی | کار |
|---|---|---|---|
| 1 | `uhm-ephemeral-cleanup` | `17 * * * *` | `uhm.cleanup_ephemeral()` (لانچر) |
| 2 | `uhm-booking-reminders` | هر دقیقه | POST به `uhm-notification-worker` |
| 4 | `uhm-group-message-cleanup` | هر دقیقه | POST به `uhm-group-cleanup` |
| 5 | `uhm-rank-tag-sync` | هر دقیقه | POST به `uhm-rank-tags` |
| 6 | `uhm-group-activity-90d-retention` | هر ۵ دقیقه | حذف فعالیت‌های قدیمی‌تر از ۹۰ روز |
| 7 | `uhm-wordchain-expire` | هر دقیقه | `public.uhm_chain_expire()` |
| 8 | `uhm-wordchain-notify` | هر دقیقه | POST به `uhm-wordchain-service` |
| 9 | `uhm-wordchain-cleanup-tracking` | `30 3 * * *` | حذف ردیابی پیام‌های کلمه‌زنجیره‌ی تمام‌شده (> ۷ روز) |
| 11 | `uhm-speed-race-tick` | هر **۵ ثانیه** | POST به `uhm-wordchain-service` فقط وقتی مسابقه‌ای سررسید دارد |
| 12 | `uhm-speed-race-log-retention` | `15 4 * * *` | پاک کردن لاگ کرون tick (> ۲ روز) |
| 13 | `uhm-speed-race-tracking-retention` | `45 3 * * *` | حذف پیام/فیدبک مسابقه‌های تمام‌شده (> ۷ روز) |
| 14 | `uhm-idle-cleanup-tick` | هر **۱۰ ثانیه** | POST به `uhm-idle-cleanup` وقتی `uhm_idle_due()` |
| 15 | `uhm-idle-cleanup-retention` | `25 4 * * *` | پاک‌سازی لاگ و صف پاک‌سازی شخصی |
| 16 | `uhm-idle-manual-retention` | `35 4 * * *` | حذف درخواست‌های پاک‌سازی دستی (> ۷ روز) |

فراخوانی‌های HTTP همه با `net.http_post` و هدر `x-uhm-job-secret` از Vault انجام می‌شوند. متن کامل در `supabase/snapshots/cron_jobs.sql`.

---

## 🔐 Secretها و متغیرهای محیطی

**مقادیر هرگز در مخزن ذخیره نمی‌شوند**؛ فقط نام‌ها در `.env.example` آمده‌اند.

| نام | استفاده |
|---|---|
| `TELEGRAM_BOT_TOKEN` | توکن ربات `@UHM009_BOT` |
| `TELEGRAM_WEBHOOK_SECRET` | راستی‌آزمایی وبهوک تلگرام و فوروارد داخلی بین توابع |
| `TELEGRAM_ADMIN_IDS` / `TELEGRAM_ADMIN_ID` | شناسه‌های عددی ادمین‌ها (جدا با کاما) |
| `UHM_JOB_SECRET` | راستی‌آزمایی فراخوانی‌های کرون (برابر Vault: `uhm_booking_job_secret`) |
| `UHM_FUN_SETUP_SECRET` | (اختیاری) عملیات راه‌اندازی در `uhm-group-fun` |
| `ALLOWED_ORIGINS`, `LICENSE_*`, `UHM_UPDATER_SIGNING_PRIVATE_KEY` | مخصوص `api` و `update-key-broker` لانچر |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, … | به‌طور خودکار توسط Supabase تزریق می‌شوند |

**Secretهای گیت‌هاب (Actions):** `SUPABASE_ACCESS_TOKEN` (الزامی)، `SUPABASE_DB_PASSWORD` (برای Migration و schema dump).

---

## 🧾 تاریخچه‌ی Migrationها (۶۶ مورد)

<details>
<summary>نمایش فهرست کامل</summary>

| بازه | Migrationها |
|---|---|
| لانچر (نوامبر ۲۰۲۶) | `202611010001_platform`, `202611010002_live_catalog`, `202611020003_admin_telemetry`, `20261102201702_content_packages`, `20261104085627_custom_roles`, `20261104085636_license_windows`, `20261104085700_package_workflows`, `20261112101846_contact_settings` |
| نوبت‌دهی و اعلان‌ها (۱ دسامبر) | `uhm_booking_v1`, `uhm_booking_schedule`, `uhm_reliable_notifications`, `uhm_worker_schedule`, `uhm_welcome_style_refresh` |
| آمار (۱ دسامبر) | `uhm_analytics_v1`, `uhm_analytics_privacy_notice` |
| دوز (۱ دسامبر) | `uhm_dooz_v1`, `uhm_dooz_rules_v2`, `uhm_dooz_elo_v1` |
| بازی‌های گروهی و پاک‌سازی (۲ دسامبر) | `uhm_fun_games_v1`, `uhm_fun_service_refresh`, `uhm_group_cleanup_queue`, `uhm_group_cleanup_schedule`, `add_number_guessing_game`, `secure_number_game_access`, `number_unthreaded_and_five_minute_cleanup`, `protect_live_dooz_from_cleanup`, `word_result_five_minute_display` |
| امتیاز و رتبه (۲ دسامبر) | `professional_scoring_v2`, `preserve_unscored_dooz_players_on_board`, `rank_member_tag_synchronization`, `fix_rank_queue_trigger_scoring_compatibility`, `activate_rank_tag_updates`, `admin_group_activity_dashboard`, `group_activity_retention_schedule` |
| کلمه‌زنجیره (۲ دسامبر) | `prepare_word_chain_dictionary`, `load_lilak_persian_words`, `prepare_word_chain_engine`, `prepare_game_medal_profiles`, `word_chain_result_delivery`, `word_chain_safe_boundaries_and_worker`, `wordchain_targeted_cleanup`, `wordchain_flexible_input`, `wordchain_separate_result_outbox` |
| مسابقه‌ی سرعت (۲ دسامبر) | `stage_speed_word_game_engine`, `speed_game_lock_time_deadline_fix`, `stage_speed_game_expiry_worker`, `stage_speed_game_scoring`, `stage_speed_game_delivery_and_cleanup`, `stage_speed_game_helpers`, `speed_game_stale_messages_guard`, `stage_speed_game_medal_integration`, `speed_game_ready_idempotency`, `stage_speed_game_feedback_throttle`, `activate_speed_race_timing_worker` |
| پاک‌سازی شخصی (۲ دسامبر) | `stage_personal_group_inactivity_cleanup`, `backfill_personal_inactivity_messages_disabled`, `idle_cleanup_permission_safety`, `activate_personal_inactivity_cleanup`, `add_personal_immediate_cleanup_backend`, `personal_cleanup_exact_preview_snapshot` |
| درگیرسازی، دوئل و راهنما (۳ دسامبر) | `uhm_engagement_core_and_fun_v1`, `uhm_engagement_dooz_race_spark_v1`, `uhm_duel_rooms_and_pinned_guides_v1`, `uhm_duel_rpcs_and_guides_v1`, `uhm_auto_register_game_groups_guide_v1` |
| Wordle (۴ دسامبر) | `20261204210314_uhm_wordle_schema` |

</details>

> ⚠️ بعضی Migrationها (مثل `load_lilak_persian_words`) داده را از منبع بیرونی بارگذاری می‌کنند؛ برای بازسازی مطمئن از `supabase/seed/` استفاده کنید.

---

## 🔁 روال کار از این به بعد

```text
1) شاخه‌ی جدید          git checkout -b feature/my-change
2) تغییر کد              supabase/functions/<slug>/index.ts  یا  migration جدید
3) PR به main            بررسی تغییرات در گیت‌هاب
4) Merge
5) Deploy                Actions → «Deploy to Supabase» → Run workflow
                         target = functions | migrations | all
                         function = نام تابع یا all
                         confirm = DEPLOY
6) (اختیاری) Sync        برای اطمینان از یکی بودن گیت‌هاب و Supabase
```

### قوانین مهم

- **تابع جدید:** پوشه‌ی `supabase/functions/<slug>/index.ts` بسازید و در `supabase/config.toml` بخش `[functions.<slug>] verify_jwt = false` را اضافه کنید.
- **Migration جدید:** همیشه فایل جدید بسازید (`supabase migration new <name>`) و Migrationهای قبلی را **ویرایش نکنید**؛ نسخه‌ی جدید باید از `20261204210314` بزرگ‌تر باشد.
- **کرون‌جاب جدید:** داخل یک Migration با `cron.schedule(...)` تعریف کنید و Secret را از Vault بخوانید، نه به صورت متن ثابت.
- قبل از Deploy، تغییرات مستقیمی که در داشبورد داده شده را با اجرای Sync وارد گیت‌هاب کنید تا رونویسی نشوند.
- ورک‌فلوی Deploy اگر پوشه‌ی تابعی `index.ts` نداشته باشد، اجرا نمی‌شود (جلوگیری از خالی شدن تابع زنده).

---

## 💻 توسعه‌ی محلی

پیش‌نیازها: [Supabase CLI](https://supabase.com/docs/guides/cli)، [Deno](https://deno.com)، Docker (برای دیتابیس محلی).

```bash
# ورود و اتصال به پروژه
supabase login
supabase link --project-ref ewjvnqlqacljflvjbpbv

# دریافت مستقیم سورس یک تابع (بدون گیت‌هاب اکشن)
supabase functions download uhm-group-fun

# اجرای محلی دیتابیس + اعمال migrationها و seed
supabase start
supabase db reset                 # همه‌ی migrationها
for f in supabase/seed/*.sql; do psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -f "$f"; done

# اجرای محلی توابع
cp .env.example supabase/.env     # و مقداردهی
supabase functions serve --env-file supabase/.env --no-verify-jwt

# استقرار دستی یک تابع
supabase functions deploy uhm-group-fun --no-verify-jwt --project-ref ewjvnqlqacljflvjbpbv

# تنظیم Secretها
supabase secrets set --env-file supabase/.env --project-ref ewjvnqlqacljflvjbpbv

# اجرای همگام‌سازی کامل به‌صورت محلی
SUPABASE_ACCESS_TOKEN=... python3 scripts/sync_from_supabase.py
```

### تنظیم وبهوک تلگرام

نقطه‌ی ورود آپدیت‌ها روتر `uhm-group-fun` است:

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-group-fun" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","edited_message","callback_query","chat_member","my_chat_member"]'

# بررسی وضعیت فعلی
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
```

> قبل از تغییر وبهوک، خروجی `getWebhookInfo` فعلی را یادداشت کنید (به‌خصوص `allowed_updates`) تا همان تنظیمات حفظ شود.

---

## ♻️ ساخت یک کپی کامل در پروژه‌ی جدید (بازیابی)

1. پروژه‌ی جدید Supabase بسازید و `project_id` در `supabase/config.toml` را عوض کنید.
2. `supabase link --project-ref <NEW_REF>` و سپس `supabase db push` (همه‌ی ۶۶ Migration).
3. فایل‌های `supabase/seed/*.sql` را روی دیتابیس جدید اجرا کنید.
4. Secret مربوط به Vault را بسازید: `select vault.create_secret('<UHM_JOB_SECRET>', 'uhm_booking_job_secret');`
5. آدرس‌های `https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/...` در کرون‌جاب‌ها را با ref جدید جایگزین کنید (`supabase/snapshots/cron_jobs.sql`).
6. Secretهای توابع را تنظیم کنید و همه‌ی توابع را Deploy کنید.
7. وبهوک تلگرام را به آدرس جدید `uhm-group-fun` تغییر دهید.

---

## 🛡 نکات امنیتی

- هیچ توکن، کلید یا رمزی را کامیت نکنید (`.env` در `.gitignore` است). مخزن **عمومی (public)** است؛ پیشنهاد می‌شود آن را **Private** کنید.
- `SUPABASE_SERVICE_ROLE_KEY` فقط داخل Edge Functionها استفاده می‌شود و نباید در هیچ کلاینتی قرار بگیرد.
- اسکریپت Sync فقط **نام** Secretها را ذخیره می‌کند و داده‌ی شخصی کاربران را خروجی نمی‌گیرد.
- اگر Access Token سوپابیس لو رفت، از <https://supabase.com/dashboard/account/tokens> باطلش کنید و Secret گیت‌هاب را عوض کنید.

---

## 🩺 عیب‌یابی

| مشکل | راه‌حل |
|---|---|
| ورک‌فلوی Sync فقط هشدار «Missing secret» می‌دهد | `SUPABASE_ACCESS_TOKEN` را در Secretهای Actions اضافه کنید و دوباره اجرا کنید |
| `schema dump skipped` در لاگ | `SUPABASE_DB_PASSWORD` را اضافه کنید (بقیه‌ی خروجی‌ها بدون آن هم کامل‌اند) |
| دکمه‌ی Run workflow دیده نمی‌شود | ورک‌فلو باید در شاخه‌ی پیش‌فرض (`main`) باشد؛ یا فایل `.github/supabase-sync-request` را تغییر دهید و پوش کنید |
| ربات جواب نمی‌دهد | `getWebhookInfo` را بررسی کنید؛ لاگ‌های تابع `uhm-group-fun` در داشبورد Supabase → Edge Functions → Logs |
| کرون‌ها کار نمی‌کنند | `select * from cron.job_run_details order by start_time desc limit 20;` و برابر بودن `uhm_booking_job_secret` با `UHM_JOB_SECRET` |

</div>
