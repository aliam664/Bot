<div dir="rtl">

# 🤖 UHM Bot — ربات تلگرام UHM (`@UHM009_BOT`) روی Supabase

این مخزن، **کپی دقیق بخش ربات تلگرام** از پروژه‌ی Supabase است: سورس کامل Edge Functionها، همه‌ی Migrationهای دیتابیس، کرون‌جاب‌ها، اسکیما و داده‌های مرجع (دیکشنری‌ها، بانک سؤال و تنظیمات). از این به بعد تغییرات ربات از طریق گیت‌هاب (Branch → Pull Request → Deploy) روی پروژه‌ی زنده اعمال می‌شود.

> **پروژه‌ی منبع:** `UHM Launcher` — ref: `ewjvnqlqacljflvjbpbv` — منطقه: `us-east-1` — Postgres 17 — حساب مالک: `mardmy89524@gmail.com`
> آخرین همگام‌سازی: **۴ دسامبر ۲۰۲۶، 22:13 UTC** (جزئیات در [`supabase/SNAPSHOT.md`](supabase/SNAPSHOT.md))

### ✂️ چه چیزهایی عمداً در این مخزن نیست

| مورد | دلیل |
|---|---|
| **پیام‌ها و داده‌های کاربران** (نوبت‌ها، آمار، پیام‌های گروه، اعضا، امتیازها، جلسات، صف‌ها…) | حریم خصوصی — اسکریپت Sync جدول‌های حاوی داده‌ی کاربر را هرگز خروجی نمی‌گیرد (فهرست سیاه `NEVER_EXPORT`) |
| مقدار Secretها و توکن‌ها | امنیت — فقط **نام** Secretها ذخیره شده |
| کد **UHM Launcher** (توابع `api` و `update-key-broker`، اسکیما‌ی `uhm`) | به ربات مربوط نیست. ۸ Migration لانچر فقط به‌صورت فایل جانگهدار یک‌خطی آمده‌اند تا تاریخچه‌ی Migrationها با دیتابیس زنده هم‌خوان بماند |
| پروژه‌ی `TikTacProject` | هیچ ربطی به ربات ندارد |

---

## فهرست

1. [ساختار مخزن](#-ساختار-مخزن)
   - [ساختار کد، تست‌ها و افزودن قابلیت](#-ساختار-کد-تستها-و-افزودن-قابلیت)
2. [معماری و مسیر آپدیت‌ها](#-معماری-و-مسیر-آپدیتها)
3. [Edge Functionها](#-edge-functionها-۱۱-سرویس)
4. [دستورات و قابلیت‌های ربات](#-دستورات-و-قابلیتهای-ربات)
5. [دیتابیس](#-دیتابیس)
6. [کرون‌جاب‌ها](#-کرونجابها-pg_cron)
7. [Secretها](#-secretها-و-متغیرهای-محیطی)
8. [Migrationها](#-migrationها-۷۳-مورد)
9. [روال کار با گیت‌هاب](#-روال-کار-از-این-به-بعد)
10. [همگام‌سازی دوباره از Supabase](#-همگامسازی-دوباره-از-supabase)
11. [توسعه‌ی محلی](#-توسعهی-محلی)
12. [بازسازی در پروژه‌ی جدید](#-ساخت-یک-کپی-کامل-در-پروژهی-جدید)
13. [امنیت و حریم خصوصی](#-امنیت-و-حریم-خصوصی)
14. [عیب‌یابی](#-عیبیابی)

---

## 📁 ساختار مخزن

```text
.
├── README.md  CONTRIBUTING.md
├── deno.json                         ← دستورهای deno task (test، parity، check، ci، new-function…) و تنظیمات fmt/lint
├── .env.example                      ← نام Secretهای ربات (بدون مقدار)
├── docs/
│   ├── SYNC.md                       ← اتصال دوطرفه‌ی گیت‌هاب ⇄ Supabase
│   ├── ARCHITECTURE.md               ← نقشه‌ی کامل کد، مسیر آپدیت‌ها، کتابخانه‌ی مشترک
│   ├── ADDING_FEATURES.md            ← دستورالعمل گام‌به‌گام افزودن دستور، دکمه، تابع، کرون، Migration
│   ├── QUIZ_BANK.md                  ← بانک سوال کوییز: ۸ موضوع × ۳ سطح، افزودن سوال، مجوز OpenTDB
│   ├── AI_ASSISTANT.md               ← دستیار هوشمند: مخزن کلید چندسرویسه، پنل /ai، سقف‌ها، صف انتظار
│   ├── AI_KNOWLEDGE.md               ← دانشنامه‌ی گروه: یادگیری از گفت‌وگوها، /learn، جواب از کارت‌ها
│   └── AI_AUTO_ANSWER.md             ← جواب خودکار در گروه دانشنامه: بدون تگ، فقط وقتی مطمئنه، جواب‌های آماده
├── content/quiz/                     ← ✏️ سوال‌های کوییز به‌صورت JSON (۸ فایل، ۷۳۶ سوال)
├── scripts/
│   ├── new_function.ts               ← ساخت تابع جدید با ساختار استاندارد + تست (deno task new-function)
│   ├── functions_sync.py             ← اتصال دوطرفه‌ی Edge Functionها (check / pull / guard) + tests/
│   ├── build_quiz_bank.py            ← JSONهای کوییز → SQL (deno task quiz-bank برای بررسی)
│   ├── sync_from_supabase.py         ← کپی کامل Supabase → مخزن، شامل اسنپ‌شات دیتابیس (فقط بخش ربات)
│   └── supabase_device_login.py      ← ورود یک‌باره و امن به Supabase از داخل GitHub Actions
├── tests/
│   ├── parity_test.ts                ← مقایسه‌ی رفتار کد مرتب‌شده با کد زنده (۵۵۷ مرحله)
│   ├── parity-pending.json           ← تابع‌هایی که عمداً تغییر کرده‌اند و هنوز Deploy نشده‌اند
│   ├── scenarios/                    ← سناریوهای تست هر تابع (آپدیت تلگرام + پاسخ جعلی دیتابیس/تلگرام)
│   ├── unit/                         ← تست واحد کتابخانه‌ی مشترک و محتوای بانک سوال
│   ├── db/                           ← تست Migrationها روی Postgres واقعی درون‌حافظه‌ای (PGlite؛ deno task test-db)
│   ├── functions/                    ← تست رفتاری تابع‌ها/قابلیت‌های جدید
│   └── support/                      ← دنیای جعلی آفلاین (world.ts)، harness.ts، سازنده‌ی آپدیت‌ها
├── .github/
│   ├── supabase-sync-request         ← با تغییر این فایل، همگام‌سازی اجرا می‌شود
│   └── workflows/
│       ├── ci.yml                    ← بررسی خودکار هر Push و PR (fmt، lint، type، تست‌ها)
│       ├── supabase-sync.yml         ← Supabase → GitHub (هر ۵ دقیقه، فقط تابع‌های تغییرکرده)
│       └── supabase-deploy.yml       ← GitHub → Supabase (خودکار با push به main، بعد از CI و محافظ)
└── supabase/
    ├── config.toml                   ← تنظیمات CLI (project_id و verify_jwt=false برای هر تابع)
    ├── functions.json                ← نسخه و مشخصات هر تابع روی Supabase
    ├── functions/                    ← ✏️ سورس اصلی و مرتب‌شده (اینجا را تغییر دهید؛ Deploy از اینجاست)
    │   ├── _shared/                  ←   کتابخانه‌ی مشترک: env، http، supabase، telegram، text، time، keyboard…
    │   ├── uhm-wordle/               ←   هر تابع = چند ماژول کوچک: index → router → handlers → render/parse
    │   ├── uhm-group-fun/{fun,duel}/
    │   └── ...                       ←   (۱۱ تابع، ~۹۳ فایل TypeScript)
    ├── live/functions/               ← 🔒 کپی دقیق کد Deploy‌شده (مرجع Parity؛ فقط Sync آن را عوض می‌کند)
    ├── migrations/                   ← ۷۳ فایل SQL (متن دقیق از supabase_migrations)
    ├── seed/                         ← ۱۰ فایل داده‌ی مرجع (~۱۳ MB، عمدتاً دیکشنری‌ها)
    ├── snapshots/
    │   ├── schema.sql                ← dump کامل اسکیما‌ی public (فقط ساختار، بدون داده)
    │   ├── cron_jobs.sql             ← ۱۴ کرون‌جاب ربات
    │   └── project.json              ← فهرست جدول‌ها، ۱۶۴ تابع SQL، اکستنشن‌ها، نام Secretها
    └── SNAPSHOT.md                   ← خلاصه‌ی آخرین همگام‌سازی
```

---

## 🧱 ساختار کد، تست‌ها و افزودن قابلیت

کد ۱۱ تابع از فایل‌های بزرگ و مینیفای‌شده به **ماژول‌های کوچک و نام‌گذاری‌شده** تقسیم شده و همه‌ی تکرارها (کلاینت تلگرام و دیتابیس، ارقام فارسی، بررسی Secret، صف پاک‌سازی، ساعت تهران…) به `supabase/functions/_shared/` رفته است. **رفتار ربات ذره‌ای تغییر نکرده**: تست Parity برای هر تابع همان آپدیت‌ها را به نسخه‌ی زنده و نسخه‌ی مرتب‌شده می‌دهد و تک‌تک درخواست‌های تلگرام/دیتابیس، لاگ‌ها و پاسخ‌ها را مقایسه می‌کند (۱۱ تابع، ۵۵۷ مرحله، پوشش ~۹۷٪ خطوط).

| تابع | ماژول‌ها |
|---|---|
| `uhm-wordle` | `router` `forward` `commands` `callbacks` `guess` `game` `anticheat` `private_word` `render` `text` `parse` `guide` `jobs` |
| `uhm-group-fun` | `router` `setup` `commands` `guide` · `fun/{fun,render}` · `duel/{duel,parse,render}` |
| `uhm-admin-dashboard` | `router` `access` `ui` `group_reports` `personal_cleanup` |
| `uhm-wordchain-service` | `router` `legacy_chain` `medals` `fun_cards` `scheduler` · `race/{race,render}` |
| `uhm-dooz-gateway` | `router` `callbacks` `game` `render` `standings` · غول: `engine3` `engine5` `casual` `casual_render` `bot` `inline` |
| `uhm-analytics-gateway` | `router` `access` `admin_session` `callbacks` `overview` `user_profile` `format` |
| `uhm-telegram-booking` | `messages` `callbacks` `booking_flow` `admin_panel` `membership` `jobs` `db` `messaging` `keyboards` `tehran_time` |
| ۴ ورکر کرون | `index` (guard) + `worker` (منطق) |

```bash
deno task ci                                   # fmt + lint + type check + همه‌ی تست‌ها
deno task parity                               # فقط مقایسه با نسخه‌ی زنده
deno task new-function quiz                    # تابع وبهوک جدید + تست + ثبت در config.toml
deno task new-function daily-report --kind job # تابع کرون جدید
```

📘 جزئیات: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · ➕ افزودن قابلیت: [`docs/ADDING_FEATURES.md`](docs/ADDING_FEATURES.md) · 📚 افزودن سوال کوییز: [`docs/QUIZ_BANK.md`](docs/QUIZ_BANK.md)

---

## 🏗 معماری و مسیر آپدیت‌ها

کل بک‌اند ربات **Serverless** است: تلگرام آپدیت‌ها را به یک Edge Function می‌فرستد، هر سرویس کار خودش را انجام می‌دهد و بقیه را **بدون تغییر** به سرویس بعدی پاس می‌دهد. منطق بازی‌ها، امتیازدهی و صف‌ها داخل **توابع PL/pgSQL** دیتابیس است و کارهای زمان‌بندی‌شده با **pg_cron + pg_net** انجام می‌شوند.

مسیر زیر از خود کد استخراج شده (`fetch(.../functions/v1/...)` در هر تابع):

```mermaid
flowchart TD
    TG["Telegram — @UHM009_BOT"] -->|"webhook (message, callback_query)"| WD["uhm-wordle<br/>وبهوک جلویی: Wordle + راهنمای پین v2"]
    WD -->|بقیه‌ی آپدیت‌ها| FUN["uhm-group-fun<br/>بازی‌های گروهی، دوئل، راهنما"]
    FUN -->|"پیام‌های گروه و /admin"| DASH["uhm-admin-dashboard<br/>آمار گروه و پنل ادمین"]
    DASH -->|"کلمه‌زنجیره / مسابقه‌ی سرعت"| WC["uhm-wordchain-service"]
    FUN -->|"ریپلای/تگ ربات، پی‌وی ادمین، ai:*"| AI["uhm-ai-assistant<br/>دستیار هوشمند"]
    FUN -->|بقیه| DOOZ["uhm-dooz-gateway<br/>دوز + ELO"]
    DOOZ -->|بقیه| AN["uhm-analytics-gateway<br/>ثبت آمار کاربران"]
    AN -->|بقیه| BK["uhm-telegram-booking<br/>نوبت‌دهی، /start، پنل ادمین"]

    subgraph CRON["pg_cron → pg_net (هدر x-uhm-job-secret از Vault)"]
      C1["هر ۵ ثانیه"] --> WD
      C2["هر ۵ ثانیه (اگر مسابقه‌ای سررسید دارد) + هر دقیقه"] --> WC
      C3["هر ۱۰ ثانیه (اگر uhm_idle_due)"] --> IDLE["uhm-idle-cleanup"]
      C4["هر دقیقه"] --> NW["uhm-notification-worker"]
      C4 --> GC["uhm-group-cleanup"]
      C4 --> RT["uhm-rank-tags"]
      C5["هر دقیقه (اگر uhm_ai_has_work)"] --> AI
    end
```

> بازگشت سریع (rollback): طبق کامنت `uhm-wordle`، اگر Wordle مشکل داشت کافی است وبهوک را دوباره روی `uhm-group-fun` بگذارید.

**الگوهای مشترک**

- دسترسی به دیتابیس از طریق REST (`/rest/v1` و `rpc/uhm_*`) با `SUPABASE_SERVICE_ROLE_KEY`؛ **RLS روی همه‌ی ۶۱ جدول فعال است** و ۱۵۴ تابع از ۱۶۴ تابع `SECURITY DEFINER` هستند.
- احراز هویت وبهوک و فوروارد داخلی با هدر `x-telegram-bot-api-secret-token` (= `TELEGRAM_WEBHOOK_SECRET`).
- احراز هویت کرون با هدر `x-uhm-job-secret` (مقدار از Vault: `uhm_booking_job_secret` = `UHM_JOB_SECRET`).
- `verify_jwt = false` برای همه‌ی توابع.
- مجوز ادمین فقط با **شناسه‌ی عددی تلگرام**.
- صف‌های قابل‌اعتماد با الگوی Lease (`lease_id`, `lease_until`, `attempts`, `next_at`).
- پاک‌سازی خودکار پیام‌های ربات/دستورات در گروه (`uhm_cleanup_enqueue` → `uhm_group_cleanup`).
- وقت **ایران (Asia/Tehran)** و تقویم شمسی؛ نرمال‌سازی ارقام فارسی/عربی.

---

## ⚡ Edge Functionها (۱۲ سرویس)

> «حجم» = اندازه‌ی کد Deploy‌شده (`supabase/live/functions/`). سورس مرتب‌شده‌ی هر تابع در `supabase/functions/<slug>/` است؛ فهرست ماژول‌ها در [ساختار کد](#-ساختار-کد-تستها-و-افزودن-قابلیت).

| Slug | نام در داشبورد | نسخه | حجم | نقش | فراخوانی |
|---|---|---|---|---|---|
| `uhm-wordle` | UHM Group Wordle | v6 | 64 KB | **وبهوک جلویی**؛ Wordle گروهی ۳ تا ۹ حرفی، «کلمه‌ی من» در پیوی، راهنمای پین‌شده‌ی v3، **ضدتقلب** (اخطار/محرومیت/اعتراض)، تنظیم وبهوک/دستورات | Telegram + کرون ۵ ثانیه‌ای |
| `uhm-group-fun` | UHM Group Fun Games | v13 | 69 KB | بازی‌های گروهی (`/quiz` `/word` `/either` `/number` + ریتینگ هوش `/iq`)، لیگ هفتگی، چالش روزانه، دوئل ۱به۱ با شرط امتیاز، راهنما | از `uhm-wordle` |
| `uhm-ai-assistant` | UHM AI Assistant | جدید | 75 KB | دستیار هوشمند: جواب سوال‌های اعضا درباره‌ی ربات با مخزن کلید رایگان (Gemini، Groq، Cloudflare، OpenRouter، xKiro، OrcaRouter، LLM7)، تحلیل عکس، پنل `/ai` برای ادمین‌ها، صف انتظار و تگ — [جزئیات](docs/AI_ASSISTANT.md) | از `uhm-group-fun` + کرون |
| `uhm-admin-dashboard` | UHM Private Admin Reporting | v5 | 16 KB | ثبت فعالیت گروه‌ها و گزارش خصوصی ادمین؛ ارسال درخواست‌های کلمه‌زنجیره به سرویس مربوط | از `uhm-group-fun` |
| `uhm-wordchain-service` | UHM Word Chain and Medals | v8 | 40 KB | کلمه‌زنجیره و مسابقه‌ی سرعت (`/chain`)، مدال‌ها، انتشار نتایج | از داشبورد + کرون |
| `uhm-dooz-gateway` | UHM Group Dooz | v7 | 20 KB | دوز (XO) گروهی با ریتینگ ELO | از `uhm-group-fun` |
| `uhm-analytics-gateway` | UHM Analytics Gateway | v3 | 13 KB | ثبت آمار کاربران/پیام‌ها | از `uhm-dooz-gateway` |
| `uhm-telegram-booking` | UHM Telegram Booking | v8 | 22 KB | نوبت‌دهی چندادمینه: `/start`، انتخاب زمان، فرم سؤالات، تأیید/رد، پنل `/admin` (برنامه‌ی هفتگی، استثناها، کانال‌های اجباری، سؤال‌ها، تنظیمات) | آخر زنجیره |
| `uhm-notification-worker` | UHM Reliable Notification Worker | v4 | 3 KB | ارسال صف `uhm_notification_outbox` | کرون هر دقیقه |
| `uhm-group-cleanup` | UHM Group Message Cleanup | v2 | 2 KB | حذف زمان‌بندی‌شده‌ی پیام‌های ربات/دستورات | کرون هر دقیقه |
| `uhm-idle-cleanup` | UHM Personal Inactivity Cleanup | v1 | 3 KB | پاک‌سازی شخصی پیام‌ها بعد از عدم فعالیت | کرون هر ۱۰ ثانیه |
| `uhm-rank-tags` | UHM Rank Tag Synchronizer | v3 | 4 KB | همگام‌سازی تگ اعضا با رتبه‌ی امتیازی | کرون هر دقیقه |

---

## 🎮 دستورات و قابلیت‌های ربات

| دستور | کاربرد |
|---|---|
| `/wordle` | Wordle فارسی گروهی (۳ تا ۹ حرف، دیکشنری ۷۶٬۷۷۱ کلید + ۱٬۴۶۱ واژه‌ی منتخب با راهنما) |
| `/duel` | دوئل دو نفره با شرط امتیاز (ریپلای روی حریف + «دوئل» یا `دوئل @username 50`) — روم‌ها: 🎲 تاس، ✂️ سنگ‌کاغذقیچی، ❌ دوز ۳×۳، ⚡ کوییز ۱به۱، 🔐 کد ۴ رقمی |
| `/quiz` | کوییز چندنفره با **۸ موضوع × ۳ سطح** (آسون/متوسط/سخت)؛ منوی انتخاب، یا مستقیم `/quiz تاریخ سخت` — [بانک سوال‌ها](docs/QUIZ_BANK.md) |
| `/either` | دوراهی؛ حدس نظر جمع |
| `/word` | حدس کلمه با راهنما |
| `/number` | پیدا کردن کد مخفی ۴ رقمی — کارت با شمارنده‌ی «🧩 کدهای هنوز ممکن» و تشخیص هوش/شانس — [جزئیات](docs/NUMBER_IQ.md) |
| `/iq` | 🧠 ذهن‌های برتر کد: ریتینگ هوش (Elo بدون شانس)، لقب‌ها، 👑 شاه‌کلید و 🌟 ذهن هفته — [جزئیات](docs/NUMBER_IQ.md) |
| `/chain` | مسابقه‌ی سرعت کلمات / کلمه‌زنجیره (۹۸٬۲۹۰ واژه‌ی فارسی Lilak، Apache-2.0) |
| `/dooz` ، `/rank` ، `/mystats` ، `/doozrules` | دوز دو نفره و رتبه‌بندی ELO |
| `/dooz bot` یا «🤖 با ربات» زیر دعوت | 👹 دوز با غول UHM: ۳×۳ (هیچ‌وقت نمی‌بازه) و ۵×۵ چهارتا پشت هم (خیلی قوی ولی شکست‌دادنی)؛ بی‌امتیاز، رکورد در `/mystats` — [جزئیات](docs/DOOZ_BOT.md) |
| `@UHM009_BOT` تو هر چت خصوصی | دوز اینلاین با دوستت یا با غول — [جزئیات](docs/DOOZ_BOT.md) |
| فرستادن `log.txt` یا گزارش کرش `crash_….report` (گروه یا پیوی) | 🔎 بررسی لاگ Assetto Corsa بدون هوش مصنوعی: مود خراب، تداخل CSP/Pure، ReShade، حافظه، درایور، اپ پایتون — [جزئیات](docs/LOG_CHECK.md) |
| `/score` | لیگ هفتگی |
| `/daily` | چالش روزانه |
| `/medals` | مدال‌ها |
| ریپلای روی پیام ربات / تگ `@UHM009_BOT` | 🤖 دستیار هوشمند: جواب سوال درباره‌ی بازی‌ها و دستورها (هر نفر ۵ و هر گروه ۴۰ سوال در روز) و مشکلات Assetto Corsa از دانشنامه‌ی گروه — [جزئیات](docs/AI_ASSISTANT.md)، [دانشنامه](docs/AI_KNOWLEDGE.md) |
| سوال بدون تگ ربات در گروه دانشنامه (تگ / ریپلای ادمین یا بدون تگ)، «پک بده»، «لینک ترافیک» | 🙋 جواب خودکار: فقط با کارت مطمئن و بعد از ۶۰ ثانیه صبر برای ادمین؛ درخواست‌های پرتکرار فوراً جواب آماده می‌گیرن؛ جواب ادمین به سوال‌هایی که ربات بلد نبود، کارت پیش‌نویس می‌شه — [جزئیات](docs/AI_AUTO_ANSWER.md) |
| `/learn` (فقط ادمین‌های گروه) | 📚 یاد دادن راه‌حل به ربات: ریپلای روی سوال یا جواب، یا `مشکل :: راه‌حل` |
| `/guide` ، `/help` ، `/pin` | راهنما و پین کردن آن («پین راهنما»، «راهنمای بازی») |

**پیوی ربات:** `/start` (درخواست نوبت، نوبت‌های من، بررسی عضویت در کانال اجباری `@UhmChannel009`)، `/admin` (پنل ادمین‌ها)، `/ai` یا دکمه‌ی «🤖 دستیار هوشمند و کلیدهای API» زیر `/admin` (پنل دستیار هوشمند برای ادمین‌ها: افزودن کلید، وضعیت کلیدها، راهنمای گرفتن کلید، سقف‌ها).

---

## 🗄 دیتابیس

- **۶۱ جدول** در اسکیما‌ی `public` با پیشوند `uhm_` — همه با RLS
- **۱۶۴ تابع SQL** (`uhm_*`) — ساختار کامل در `supabase/snapshots/schema.sql`
- **اکستنشن‌ها:** `pg_cron`، `pg_net`، `pgcrypto`، `uuid-ossp`، `supabase_vault`، `pg_stat_statements`
- **Vault:** یک secret به نام `uhm_booking_job_secret`
- **Storage:** بدون باکت

| قابلیت | جدول‌ها |
|---|---|
| نوبت‌دهی | `uhm_bookings`, `uhm_config`, `uhm_channels`, `uhm_questions`, `uhm_weekly`, `uhm_exceptions`, `uhm_sessions`, `uhm_notification_outbox`, `uhm_notification_admins` |
| آمار و داشبورد | `uhm_analytics_users`, `uhm_analytics_messages`, `uhm_analytics_sessions`, `uhm_analytics_seen`, `uhm_analytics_meta`, `uhm_group_activity_messages` (نگهداری ۹۰ روز) |
| Wordle | `uhm_wd_dict`, `uhm_wd_words`, `uhm_wd_stop`, `uhm_wd_rounds`, `uhm_wd_guesses`, `uhm_wd_series`, `uhm_wd_custom`, `uhm_wd_seen`, `uhm_wd_meta` |
| بازی‌های گروهی | `uhm_fun_bank` (۶۹۸ آیتم), `uhm_fun_rounds`, `uhm_fun_guesses`, `uhm_fun_votes`, `uhm_fun_points`, `uhm_fun_seen`, `uhm_number_messages`, `uhm_number_iq`, `uhm_number_iq_rounds` |
| دوز | `uhm_dooz_games`, `uhm_dooz_ratings`, `uhm_dooz_rating_matches` · غول/اینلاین: `uhm_dooz_casual_settings`, `uhm_dooz_casual_games`, `uhm_dooz_casual_names` |
| دوئل و راهنما | `uhm_duels`, `uhm_group_guides`, `uhm_group_sparks` |
| امتیاز، مدال، رتبه | `uhm_score_config`, `uhm_score_events`, `uhm_score_dooz_awards`, `uhm_player_progress`, `uhm_rank_jobs`, `uhm_rank_managed`, `uhm_rank_notes`, `uhm_chat_members` |
| کلمه‌زنجیره | `uhm_chain_dictionary`, `uhm_chain_dictionary_import`, `uhm_chain_rounds`, `uhm_chain_turns`, `uhm_chain_cleanup_messages` |
| مسابقه‌ی سرعت | `uhm_race_matches`, `uhm_race_players`, `uhm_race_stages`, `uhm_race_messages`, `uhm_race_feedback` |
| پاک‌سازی | `uhm_group_cleanup`, `uhm_idle_groups`, `uhm_idle_users`, `uhm_idle_messages`, `uhm_idle_manual_requests`, `uhm_idle_manual_items` |
| دستیار هوشمند | `uhm_ai_settings`, `uhm_ai_keys` (کلید فقط در Vault), `uhm_ai_models`, `uhm_ai_usage`, `uhm_ai_last_ask`, `uhm_ai_cache`, `uhm_ai_waitlist`, `uhm_ai_sessions`; دانشنامه: `uhm_ai_kb_inbox` (۴۸ ساعت), `uhm_ai_kb_cards`, `uhm_ai_kb_feedback`, `uhm_ai_kb_unanswered` + باکت خصوصی `uhm-ai-kb` |

### داده‌های مرجع (`supabase/seed/`)

فقط جدول‌های **محتوایی** که ربات برای کار به آن‌ها نیاز دارد و هیچ اطلاعات کاربری ندارند:

| فایل | ردیف | محتوا |
|---|---|---|
| `uhm_config.sql` | 1 | تنظیمات نوبت‌دهی و متن خوش‌آمد |
| `uhm_score_config.sql` | 1 | تاریخ شروع امتیازدهی v2 |
| `uhm_channels.sql` | 1 | کانال عضویت اجباری |
| `uhm_questions.sql` | 3 | سؤالات فرم نوبت |
| `uhm_weekly.sql` | 7 | برنامه‌ی هفتگی نوبت‌دهی |
| `uhm_fun_bank.sql` | 698 | بانک سؤال/کلمه/دوراهی/عدد |
| `uhm_wd_words.sql` | 1,461 | واژه‌های منتخب Wordle با راهنما |
| `uhm_wd_stop.sql` | 139 | واژه‌های ممنوع Wordle |
| `uhm_wd_dict.sql` | 76,771 | دیکشنری Wordle |
| `uhm_chain_dictionary.sql` | 98,290 | دیکشنری کلمه‌زنجیره (Lilak) |

---

## ⏰ کرون‌جاب‌ها (pg_cron)

| نام | زمان‌بندی | کار |
|---|---|---|
| `uhm-wordle-tick` | هر **۵ ثانیه** | POST به `uhm-wordle` (تایمرها و پایان دورها) |
| `uhm-speed-race-tick` | هر **۵ ثانیه** | POST به `uhm-wordchain-service` فقط وقتی مسابقه‌ای سررسید دارد |
| `uhm-idle-cleanup-tick` | هر **۱۰ ثانیه** | POST به `uhm-idle-cleanup` وقتی `uhm_idle_due()` |
| `uhm-booking-reminders` | هر دقیقه | POST به `uhm-notification-worker` |
| `uhm-group-message-cleanup` | هر دقیقه | POST به `uhm-group-cleanup` |
| `uhm-rank-tag-sync` | هر دقیقه | POST به `uhm-rank-tags` |
| `uhm-wordchain-expire` | هر دقیقه | `public.uhm_chain_expire()` |
| `uhm-wordchain-notify` | هر دقیقه | POST به `uhm-wordchain-service` |
| `uhm-group-activity-90d-retention` | هر ۵ دقیقه | حذف فعالیت‌های قدیمی‌تر از ۹۰ روز |
| `uhm-wordchain-cleanup-tracking` | `30 3 * * *` | حذف ردیابی کلمه‌زنجیره‌های تمام‌شده (> ۷ روز) |
| `uhm-speed-race-tracking-retention` | `45 3 * * *` | حذف پیام/فیدبک مسابقه‌های تمام‌شده (> ۷ روز) |
| `uhm-speed-race-log-retention` | `15 4 * * *` | پاک کردن لاگ کرون tick (> ۲ روز) |
| `uhm-idle-cleanup-retention` | `25 4 * * *` | پاک‌سازی لاگ و صف پاک‌سازی شخصی |
| `uhm-idle-manual-retention` | `35 4 * * *` | حذف درخواست‌های پاک‌سازی دستی (> ۷ روز) |
| `uhm-ai-assistant-tick` | هر دقیقه | POST به `uhm-ai-assistant` فقط وقتی کسی در صف انتظار است و کلیدی آزاد شده (`uhm_ai_has_work()`) |
| `uhm-ai-assistant-maintain` | `50 4 * * *` | نگهداری دستیار: حافظه‌ی جواب (> ۱۴ روز)، شمارنده‌ها، صف قدیمی |
| `uhm-ai-kb-trim` | `17 * * * *` | پاک کردن پیام‌های خام دانشنامه (۴۸ ساعت بعد از بررسی / ۷ روز) |

متن کامل: `supabase/snapshots/cron_jobs.sql` (Secretها در زمان اجرا از Vault خوانده می‌شوند).

---

## 🔐 Secretها و متغیرهای محیطی

| نام | استفاده‌کننده‌ها |
|---|---|
| `TELEGRAM_BOT_TOKEN` | همه‌ی توابع |
| `TELEGRAM_WEBHOOK_SECRET` | wordle، group-fun، admin-dashboard، dooz، analytics، booking، wordchain |
| `TELEGRAM_ADMIN_IDS` / `TELEGRAM_ADMIN_ID` | admin-dashboard، analytics، booking |
| `UHM_JOB_SECRET` | wordle، wordchain، booking، notification-worker، group-cleanup، idle-cleanup، rank-tags |
| `UHM_FUN_SETUP_SECRET` (اختیاری) | group-fun |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | همه (به‌طور خودکار توسط Supabase تزریق می‌شوند) |

**Secretهای GitHub Actions (اختیاری، برای کار بدون ورود دستی):** `SUPABASE_ACCESS_TOKEN`، `SUPABASE_DB_PASSWORD`.

---

## 🧾 Migrationها (۷۵ مورد)

همه‌ی فایل‌ها متن **دقیق** ثبت‌شده در `supabase_migrations.schema_migrations` هستند، به‌جز ۸ Migration لانچر که فقط جانگهدار دارند.

<details>
<summary>نمایش فهرست</summary>

| بازه | Migrationها |
|---|---|
| لانچر (جانگهدار) | `202611010001_platform` … `20261112101846_contact_settings` (۸ فایل) |
| نوبت‌دهی و اعلان‌ها | `uhm_booking_v1`, `uhm_booking_schedule`, `uhm_reliable_notifications`, `uhm_worker_schedule`, `uhm_welcome_style_refresh` |
| آمار | `uhm_analytics_v1`, `uhm_analytics_privacy_notice` |
| دوز | `uhm_dooz_v1`, `uhm_dooz_rules_v2`, `uhm_dooz_elo_v1` |
| بازی‌های گروهی و پاک‌سازی | `uhm_fun_games_v1`, `uhm_fun_service_refresh`, `uhm_group_cleanup_queue`, `uhm_group_cleanup_schedule`, `add_number_guessing_game`, `secure_number_game_access`, `number_unthreaded_and_five_minute_cleanup`, `protect_live_dooz_from_cleanup`, `word_result_five_minute_display` |
| امتیاز و رتبه | `professional_scoring_v2`, `preserve_unscored_dooz_players_on_board`, `rank_member_tag_synchronization`, `fix_rank_queue_trigger_scoring_compatibility`, `activate_rank_tag_updates`, `admin_group_activity_dashboard`, `group_activity_retention_schedule` |
| کلمه‌زنجیره | `prepare_word_chain_dictionary`, `load_lilak_persian_words`, `prepare_word_chain_engine`, `prepare_game_medal_profiles`, `word_chain_result_delivery`, `word_chain_safe_boundaries_and_worker`, `wordchain_targeted_cleanup`, `wordchain_flexible_input`, `wordchain_separate_result_outbox` |
| مسابقه‌ی سرعت | `stage_speed_word_game_engine` … `activate_speed_race_timing_worker` (۱۱ فایل) |
| پاک‌سازی شخصی | `stage_personal_group_inactivity_cleanup` … `personal_cleanup_exact_preview_snapshot` (۶ فایل) |
| درگیرسازی، دوئل، راهنما | `uhm_engagement_core_and_fun_v1`, `uhm_engagement_dooz_race_spark_v1`, `uhm_duel_rooms_and_pinned_guides_v1`, `uhm_duel_rpcs_and_guides_v1`, `uhm_auto_register_game_groups_guide_v1` |
| Wordle | `uhm_wordle_schema`, `uhm_wordle_engine`, `uhm_wordle_display_fix`, `uhm_wordle_words`, `uhm_wordle_front` |
| کوییز موضوعی (۵ دسامبر ۲۰۲۶) | `uhm_quiz_topics_functions`, `uhm_quiz_topics_data`, `uhm_quiz_topics_grants` — [جزئیات](docs/QUIZ_BANK.md) |
| دستیار هوشمند | `uhm_ai_assistant`, `uhm_ai_assistant_cron` — [جزئیات](docs/AI_ASSISTANT.md) |
| دانشنامه‌ی گروه | `uhm_ai_knowledge`, `uhm_ai_knowledge_cron` — [جزئیات](docs/AI_KNOWLEDGE.md) |
| جواب خودکار | `uhm_ai_auto_answer`, `uhm_ai_auto_answer_cron` — [جزئیات](docs/AI_AUTO_ANSWER.md) |

</details>

> دو Migration ضدتقلب Wordle (`20261204233646_uhm_wordle_anticheat_core`، `20261204233801_uhm_wordle_anticheat_enforce`) فعلاً فقط روی دیتابیس زنده‌اند و در همگام‌سازی کامل بعدی به این پوشه اضافه می‌شوند.

> بعضی Migrationها (مثل `load_lilak_persian_words`) داده را از منبع بیرونی می‌خوانند؛ برای بازسازی مطمئن از `supabase/seed/` استفاده کنید.

---

## 🔁 روال کار از این به بعد

> 🔗 **گیت‌هاب و Supabase برای Edge Functionها به هم وصل‌اند** (بدون دیتابیس). push به `main` ← Deploy خودکار. تغییر روی Supabase ← حداکثر حدود ۵ دقیقه بعد در گیت‌هاب. جزئیات و راه‌اندازی: [`docs/SYNC.md`](docs/SYNC.md)

```text
1) شاخه‌ی جدید        git checkout -b feature/my-change
2) تغییر              supabase/functions/<slug>/...  (یا deno task new-function)  یا  Migration جدید
3) بررسی محلی         deno task ci
4) Pull Request به main ← ورک‌فلوی CI خودکار همان بررسی‌ها را اجرا می‌کند
5) Merge              ← Deploy خودکار تابع‌های تغییرکرده (تست ← محافظ ← deploy ← ثبت نسخه)
6) Migration (دستی)   Actions → «Deploy to Supabase» → target = migrations ، confirm = DEPLOY
```

- **تابع جدید:** `deno task new-function <name>` (پوشه، تست و بخش `[functions.<slug>]` در `config.toml` را می‌سازد). راهنمای کامل: [`docs/ADDING_FEATURES.md`](docs/ADDING_FEATURES.md).
- **فقط** `supabase/functions/` را ویرایش کنید؛ `supabase/live/functions/` کپی نسخه‌ی زنده است و Sync آن را بازنویسی می‌کند.
- **Migration جدید:** همیشه فایل جدید (`supabase migration new <name>`)، نسخه بزرگ‌تر از `20261204214446`. فایل‌های قبلی (به‌خصوص جانگهدارهای لانچر) را ویرایش نکنید.
- **کرون جدید:** داخل Migration با `cron.schedule(...)` و خواندن Secret از Vault.
- هر دو جهت به Secret گیت‌هاب `SUPABASE_ACCESS_TOKEN` نیاز دارند ([راه‌اندازی](docs/SYNC.md#راهاندازی-یک-بار)).
- اگر مستقیم از داشبورد Supabase چیزی را عوض کردید، خودکار به گیت‌هاب می‌آید. Deploy خودکار هم تابعی را که روی Supabase تغییر کرده و هنوز به گیت‌هاب نیامده **بازنویسی نمی‌کند**.

---

## 🔄 همگام‌سازی دوباره از Supabase

ورک‌فلوی **«Supabase → GitHub sync»** همه‌چیز را دوباره از پروژه‌ی زنده می‌خواند و اگر تغییری بود روی همان شاخه کامیت می‌کند. دو روش احراز هویت دارد:

1. **Secret دائمی (پیشنهادی):** `SUPABASE_ACCESS_TOKEN` را در `Settings → Secrets and variables → Actions` بگذارید؛ از آن به بعد با `Run workflow` یا تغییر فایل `.github/supabase-sync-request` اجرا می‌شود.
2. **ورود یک‌باره (بدون Secret):** در `.github/supabase-sync-request` علامت `# ` را از اول خط `login_issue=1` بردارید و پوش کنید. ورک‌فلو یک لینک ورود در [Issue #1](https://github.com/aliam664/Bot/issues/1) می‌گذارد. با حساب `mardmy89524@gmail.com` روی لینک کلیک و Authorize کنید و کد تأیید را زیر همان Issue کامنت کنید. توکن با کلید خصوصی موقتی که فقط داخل سرور گیت‌هاب است رمزگشایی می‌شود و هیچ‌جا ذخیره یا چاپ نمی‌شود.

> هر بار ورود یک‌باره یک Access Token با نام `github_bot_sync_<run>` در حساب Supabase می‌سازد؛ بعد از کار می‌توانید آن را از <https://supabase.com/dashboard/account/tokens> حذف کنید.

---

## 💻 توسعه‌ی محلی

**تست‌ها (بدون نیاز به Supabase، Docker یا اینترنت):**

```bash
deno task ci          # همه‌چیز
deno task test        # فقط تست‌ها
PARITY_ONLY=uhm-group-fun deno task parity
```

**اجرای واقعی** — پیش‌نیاز: [Supabase CLI](https://supabase.com/docs/guides/cli)، [Deno](https://deno.com)، Docker.

```bash
supabase login
supabase link --project-ref ewjvnqlqacljflvjbpbv

# دیتابیس محلی + Migrationها + داده‌های مرجع
supabase start
supabase db reset
for f in supabase/seed/*.sql; do psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -f "$f"; done

# اجرای توابع
cp .env.example supabase/.env      # و مقداردهی
supabase functions serve --env-file supabase/.env --no-verify-jwt

# استقرار دستی یک تابع
supabase functions deploy uhm-wordle --no-verify-jwt --project-ref ewjvnqlqacljflvjbpbv
```

### وبهوک تلگرام

نقطه‌ی ورود فعلی `uhm-wordle` است (`allowed_updates` = `message`, `callback_query`):

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"

curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-wordle" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","callback_query"]' -d "max_connections=40"
```

---

## ♻️ ساخت یک کپی کامل در پروژه‌ی جدید

1. پروژه‌ی جدید بسازید و `project_id` در `supabase/config.toml` را عوض کنید.
2. `supabase link --project-ref <NEW_REF>` و `supabase db push` (جانگهدارهای لانچر فقط `select 1` اجرا می‌کنند).
3. فایل‌های `supabase/seed/*.sql` را اجرا کنید.
4. `select vault.create_secret('<UHM_JOB_SECRET>', 'uhm_booking_job_secret');`
5. در Migrationها و `snapshots/cron_jobs.sql` آدرس `https://ewjvnqlqacljflvjbpbv.supabase.co` را با ref جدید جایگزین کنید.
6. Secretها را تنظیم و همه‌ی توابع را Deploy کنید.
7. وبهوک تلگرام را روی `uhm-wordle` پروژه‌ی جدید بگذارید.

---

## 🛡 امنیت و حریم خصوصی

- هیچ توکن یا رمزی در مخزن نیست (`.env` در `.gitignore` است). فقط نام Secretها آمده.
- هیچ پیام، نام، شناسه یا داده‌ی کاربری از جدول‌ها خروجی گرفته نشده؛ `schema.sql` فقط ساختار است.
- در خود کد و Migrationها شناسه‌ی عددی تلگرام **ادمین‌ها** (برای مجوزها) ثابت نوشته شده؛ این بخشی از منطق ربات است.
- مخزن الان **عمومی** است؛ چون کد ربات و شناسه‌ی ادمین‌ها داخلش هست، پیشنهاد جدی: `Settings → General → Danger Zone → Change visibility → Private`.

---

## 🩺 عیب‌یابی

| مشکل | راه‌حل |
|---|---|
| Sync هشدار «No Supabase credentials» می‌دهد | `SUPABASE_ACCESS_TOKEN` را اضافه کنید یا `login_issue=1` را در فایل درخواست بگذارید |
| خطای «Public key is not valid» موقع ورود | لینک ناقص کپی شده؛ از داخل Issue #1 روی لینک کلیک کنید |
| کد تأیید قبول نشد | فقط لینک **آخرین** کامنت را استفاده کنید و با حساب `mardmy89524@gmail.com` وارد باشید |
| ربات جواب نمی‌دهد | `getWebhookInfo` و لاگ `uhm-wordle` در Supabase → Edge Functions → Logs |
| CI قرمز شد: `deno fmt --check` | `deno task fmt` را اجرا و دوباره کامیت کنید |
| CI قرمز شد: `parity: …` | رفتار یک تابع با نسخه‌ی زنده فرق کرده؛ اگر عمدی است نامش را در `tests/parity-pending.json` بگذارید ([راهنما](docs/ADDING_FEATURES.md#-بعد-از-merge-deploy-و-sync)) |
| کرون‌ها کار نمی‌کنند | `select * from cron.job_run_details order by start_time desc limit 20;` و برابری `uhm_booking_job_secret` با `UHM_JOB_SECRET` |

</div>
