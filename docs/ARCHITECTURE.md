<div dir="rtl">

# 🏗 معماری کد

این سند می‌گوید کد ربات کجاست، هر فایل چه کاری می‌کند و یک آپدیت تلگرام از کجا به کجا می‌رود. برای افزودن قابلیت تازه،
[`ADDING_FEATURES.md`](ADDING_FEATURES.md) را ببینید.

## سه لایه

| مسیر                       | چیست                                                                                                       | چه کسی تغییرش می‌دهد                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `supabase/functions/`      | **کد اصلی و قابل‌نگهداری**: ۱۳ Edge Function، هرکدام در چند ماژول کوچک، به‌اضافه‌ی کتابخانه‌ی مشترک `_shared/` | شما (Pull Request)                   |
| `supabase/live/functions/` | **کپی دقیق کدی که الان روی Supabase اجرا می‌شود** (مینیفای‌شده، تک‌فایلی). فقط مرجع مقایسه است                 | فقط ورک‌فلوی Sync — دستی ویرایش نکنید |
| `tests/`                   | تست‌ها: Parity (مقایسه‌ی رفتار با نسخه‌ی زنده)، تست واحد `_shared` و تست تابع‌های جدید                         | شما                                  |

> Deploy همیشه از `supabase/functions/` انجام می‌شود. بعد از Deploy و اجرای Sync، `supabase/live/` دوباره با آن هم‌خوان
> می‌شود.

## مسیر یک آپدیت تلگرام

وبهوک تلگرام روی `uhm-wordle` تنظیم است. هر تابع آپدیت‌هایی را که مال خودش است جواب می‌دهد و بقیه را **بدون تغییر** به
تابع بعدی می‌فرستد (`forwardUpdate` از `_shared/http.ts` با همان هدر `x-telegram-bot-api-secret-token`):

```text
Telegram
  └─► uhm-wordle               وردل (/wordle، دکمه‌های wd:*، «کلمه‌ی من» در پی‌وی)
        └─► uhm-group-fun       بازی‌های گروهی، دوئل، راهنمای سنجاق‌شده، منوی دستورات
              ├─► uhm-admin-dashboard     /admin، /dashboard، دکمه‌های ad:* و پیام‌های گروه
              │     └─► uhm-wordchain-service   زنجیره‌ی کلمات، /chain (مسابقه)، /medals، ad:race:*
              └─► uhm-dooz-gateway         دوز (dz:*، /dooz، /rank، /mystats)
                    └─► uhm-analytics-gateway   ثبت پیام‌های خصوصی، /stats و دکمه‌های as:*
                          └─► uhm-telegram-booking   ربات نوبت‌دهی (آخرین حلقه)
```

نام تابع بعدی در هر `router.ts` با ثابت `NEXT` (و در `uhm-wordle` با `FUN_URL` در `config.ts`) مشخص است.

## کارهای زمان‌بندی‌شده (pg_cron)

| تابع                                     | چه می‌کند                                                   | فراخوانی                                |
| ---------------------------------------- | ---------------------------------------------------------- | --------------------------------------- |
| `uhm-group-cleanup`                      | حذف پیام‌های صف‌شده‌ی ربات/گروه، بستن بُردهای منقضی            | هر دقیقه، هدر `x-uhm-job-secret`        |
| `uhm-idle-cleanup`                       | حذف پیام‌های کاربران داوطلب بعد از بی‌فعالیتی                | هر ۱۰ ثانیه (اگر `uhm_idle_due`)        |
| `uhm-notification-worker`                | یادآوری‌ها و اعلان‌های نوبت‌دهی                                | هر دقیقه                                |
| `uhm-rank-tags`                          | همگام‌سازی برچسب رتبه‌ی اعضا                                 | هر دقیقه                                |
| `uhm-wordle` (`jobs.ts`)                 | پایان دورهای وردل، مراحل نردبان، به‌روزرسانی راهنما         | هر ۵ ثانیه، `x-uhm-job-secret`          |
| `uhm-wordchain-service` (`scheduler.ts`) | مراحل مسابقه، اعلام نتیجه‌ها، پایان دوئل‌ها                   | هر ۵ ثانیه (اگر سررسید دارد) + هر دقیقه |
| `uhm-telegram-booking` (`jobs.ts`)       | انقضای درخواست‌ها و یادآوری                                 | `?job=1` + `x-uhm-job-secret`           |
| `uhm-panel` (`side.ts`)                  | هشدار جواب‌های مشکوک به ادمین‌ها، یادآوری اعلام برنده‌های هفته | هر ۳۰ ثانیه (اگر `uhm_panel_has_work`)  |
| `uhm-ai-assistant` (`job.ts`)            | تگ کردن صف انتظار، یادگیری دانشنامه، بردار کارت‌ها          | هر دقیقه (اگر `uhm_ai_has_work`)        |
| `uhm-ai-assistant` (`auto.ts`)           | جواب خودکار در گروه دانشنامه (`{"auto":true}`)             | هر ۱۰ ثانیه (اگر `uhm_ai_auto_due`)     |

متن دقیق همه‌ی کرون‌جاب‌ها در `supabase/snapshots/cron_jobs.sql` است.

## ساختار یکسان هر تابع

هر تابع از یک الگوی ثابت پیروی می‌کند؛ اگر یکی را بشناسید، بقیه را هم می‌شناسید:

| فایل                                     | نقش                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `index.ts`                               | فقط ورودی HTTP: `guard()` (فقط POST → 405، تنظیمات ناقص → 503، Secret اشتباه → 401)، فراخوانی روتر، و پاسخ خطا |
| `router.ts`                              | تصمیم می‌گیرد آپدیت مال کدام هندلر است یا باید به `NEXT` برود                                                   |
| `clients.ts`                             | ساخت `db`/`rpc` (Supabase) و `tg` (تلگرام) با پیام‌های خطای مخصوص همان تابع                                     |
| `config.ts`                              | ثابت‌ها و تنظیمات                                                                                               |
| `render.ts`                              | ساخت متن پیام‌ها و کیبوردها — بدون فراخوانی شبکه                                                                |
| `parse.ts` / `util.ts`                   | تجزیه‌ی ورودی و کمکی‌های کوچک — توابع خالص                                                                       |
| `callbacks.ts`                           | دکمه‌های شیشه‌ای با پیشوند مخصوص همان تابع (`wd:`، `dz:`، `ad:`، `as:`، `fun:`، `duel:`…)                        |
| `jobs.ts` / `scheduler.ts` / `worker.ts` | منطق اجراشونده با کرون                                                                                         |
| زیرپوشه‌ها                                | قابلیت‌های بزرگ (`uhm-group-fun/duel/`، `uhm-group-fun/fun/`، `uhm-wordchain-service/race/`)                    |

قاعده‌ی وابستگی: `index → router → (handlers) → render/parse → _shared`. فایل‌های `render`/`parse` هیچ‌وقت `clients` را
import نمی‌کنند، پس بدون شبکه قابل تست‌اند.

## کتابخانه‌ی مشترک `supabase/functions/_shared/`

Supabase CLI هنگام Deploy، فایل‌های import‌شده از `../_shared/` را داخل هر تابع bundle می‌کند. پوشه‌هایی که با `_` شروع
می‌شوند خودشان Deploy نمی‌شوند.

| فایل          | محتوا                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `env.ts`      | `SUPABASE_URL`، `SERVICE_ROLE_KEY`، `BOT_TOKEN`، `WEBHOOK_SECRET`، `JOB_SECRET`، `ADMIN_IDS`، `BOT_ID`                                                 |
| `http.ts`     | `guard()`، پاسخ‌های استاندارد (`ok`، `errorResponse`، `jobError`…)، `forwardUpdate(slug, update)`، نام هدرها                                            |
| `supabase.ts` | `createRpc(prefix, fail)` و `createRest({ fail })` — دسترسی service-role به PostgREST                                                                  |
| `telegram.ts` | `postTelegram`، `callTelegram`، `createTelegram({ fail, after })`، `isNotModified`، `isAlreadyDeleted`                                                 |
| `cleanup.ts`  | `createCleanupQueue(db)` — صف حذف بعدی پیام‌های ربات در گروه                                                                                            |
| `keyboard.ts` | `button(text, data)`، `keyboard(rows)`، `webAppButton` و `PANEL_URL` (مینی‌اپ مدیریت)                                                                   |
| `text.ts`     | `faNum` (ارقام فارسی)، `enDigits`، `oneLine`، `playerName`                                                                                             |
| `time.ts`     | تاریخ و ساعت به وقت تهران با تقویم شمسی                                                                                                                |
| `chat.ts`     | `isGroupChat`، `validUserId`، `validGroupId`                                                                                                           |
| `bot.ts`      | `BOT_USERNAME` و `commandRegex([...])` برای `/cmd` و `/cmd@UHM009_BOT`                                                                                 |
| `games.ts`    | تعریف اتاق‌های بازی، `splitBar`، راهنمای نسخه‌ی ۱ (مشترک group-fun و wordchain)                                                                          |
| `gate.ts`     | قواعد پنل مدیریت برای بازی‌ها: `gate()` (کش ۱۰ ثانیه)، `blocked()`، `blockText()`، `noticeBanned()`، `groupQuiet()` — اگر جدول‌های پنل نباشند، بی‌اثر است |

## نقشه‌ی فایل‌ها

<details>
<summary>همه‌ی ماژول‌ها (کلیک کنید)</summary>

```text
supabase/functions/
├── _shared/                     کتابخانه‌ی مشترک (جدول بالا)
├── uhm-wordle/                  ورودی وبهوک
│   ├── index.ts  router.ts  forward.ts  config.ts  clients.ts
│   ├── commands.ts  callbacks.ts  guess.ts  game.ts  private_word.ts
│   ├── anticheat.ts             ضدتقلب: ردّ کپی در حدس، محرومیت، اخطار، دستورات ادمین، اعتراض
│   ├── render.ts  text.ts  parse.ts  guide.ts  jobs.ts
├── uhm-group-fun/
│   ├── index.ts  router.ts  setup.ts  config.ts  clients.ts  commands.ts  guide.ts
│   ├── fun/   fun.ts  render.ts           کوییز، این‌یا‌آن، کلمه، عدد، امتیاز، روزانه
│   └── duel/  duel.ts  parse.ts  render.ts دوئل‌های ۱ به ۱
├── uhm-admin-dashboard/
│   └── index.ts  router.ts  access.ts  clients.ts  ui.ts  group_reports.ts  personal_cleanup.ts
├── uhm-panel/                     API مینی‌اپ مدیریت (panel/) — docs/ADMIN_PANEL.md
│   └── index.ts  auth.ts  ops.ts  side.ts  stream.ts  clients.ts  text.ts
├── uhm-wordchain-service/
│   ├── index.ts  router.ts  clients.ts  util.ts  legacy_chain.ts  medals.ts  fun_cards.ts  scheduler.ts
│   └── race/  race.ts  render.ts
├── uhm-dooz-gateway/
│   └── index.ts  router.ts  clients.ts  callbacks.ts  game.ts  render.ts  standings.ts
├── uhm-analytics-gateway/
│   └── index.ts  router.ts  access.ts  admin_session.ts  callbacks.ts  clients.ts  format.ts  overview.ts  user_profile.ts
├── uhm-telegram-booking/
│   └── index.ts  messages.ts  callbacks.ts  booking_flow.ts  admin_panel.ts  membership.ts  jobs.ts
│       access.ts  db.ts  messaging.ts  keyboards.ts  tehran_time.ts  util.ts
└── uhm-group-cleanup/ uhm-idle-cleanup/ uhm-notification-worker/ uhm-rank-tags/
    └── index.ts  worker.ts
```

</details>

## تست‌ها

| مسیر                        | چه چیزی را می‌سنجد                                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/parity_test.ts`      | برای هر تابع، سناریوهای `tests/scenarios/<slug>.ts` را هم روی `supabase/live/functions` و هم روی `supabase/functions` اجرا می‌کند و **تک‌تک درخواست‌های خروجی** (تلگرام، دیتابیس، توابع دیگر)، لاگ‌ها و پاسخ نهایی را مقایسه می‌کند. ۵۵۷ مرحله |
| `tests/unit/`               | تست واحد `_shared`                                                                                                                                                                                                                       |
| `tests/functions/`          | تست رفتاری تابع‌هایی که نسخه‌ی زنده ندارند (توسط `deno task new-function` ساخته می‌شود)                                                                                                                                                     |
| `tests/support/world.ts`    | «دنیای جعلی»: `fetch`، ساعت، `Math.random` و `setTimeout` را جایگزین می‌کند تا همه‌چیز آفلاین و قطعی باشد                                                                                                                                   |
| `tests/support/harness.ts`  | `runFunction`، `telegramCalls`، `dbCalls`، `forwards`، `response`، `logs`                                                                                                                                                                |
| `tests/support/updates.ts`  | سازنده‌ی آپدیت‌های تلگرام: `groupMsg`، `privateMsg`، `callback`، `replyTo` و هدرهای `hook`/`job`                                                                                                                                           |
| `tests/parity-pending.json` | تابع‌هایی که عمداً رفتارشان عوض شده و هنوز Deploy نشده‌اند (Parity آن‌ها موقتاً رد می‌شود)                                                                                                                                                     |

## رفتارهای عجیبی که عمداً حفظ شده‌اند

بازنویسی **هیچ** رفتاری را عوض نکرده (Parity این را تضمین می‌کند). چند مورد که شاید باگ به نظر برسند ولی همان رفتار نسخه‌ی
زنده‌اند و اگر خواستید باید آگاهانه و جداگانه اصلاح شوند:

- `PERSONAL_ID = 7999822666` در `uhm-admin-dashboard/access.ts` ثابت نوشته شده است.
- `uhm-telegram-booking` در خطای وبهوک پاسخ HTTP 200 با متن `Error` می‌دهد و به کاربر «⚠️ …» می‌فرستد؛ خطای job را با 500
  برمی‌گرداند.
- Regexهای `/admin` در booking و `/stats` در analytics پسوند `@UHM009_BOT` را نمی‌پذیرند.
- تاس دوئل در group-fun اگر پاسخ `sendDice` مقدار نداشته باشد، عدد را با `Math.random` می‌سازد.
- کارت پایانی بازی کلمه در wordchain همیشه «حروف اشتباه: —» نشان می‌دهد.
- نسخه‌ی راهنماها: group-fun و wordchain نسخه‌ی ۱، وردل نسخه‌ی ۲.

</div>
