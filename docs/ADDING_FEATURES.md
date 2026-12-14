<div dir="rtl">

# ➕ راهنمای افزودن قابلیت

هر دستورالعمل این صفحه واقعاً اجرا و تست شده است. ساختار کد در [`ARCHITECTURE.md`](ARCHITECTURE.md) توضیح داده شده.

## پیش‌نیاز (یک بار)

```bash
curl -fsSL https://deno.land/install.sh | sh     # Deno 2
deno task ci                                      # باید سبز باشد
```

| دستور                              | کار                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `deno task test`                   | همه‌ی تست‌ها (Parity + واحد + تابع‌ها)                                               |
| `deno task parity`                 | فقط مقایسه با نسخه‌ی زنده (`PARITY_ONLY=uhm-wordle deno task parity` برای یک تابع) |
| `deno task check`                  | بررسی نوع‌ها (TypeScript)                                                          |
| `deno task fmt` / `deno task lint` | مرتب‌سازی و بررسی کد                                                               |
| `deno task ci`                     | همه‌ی موارد بالا — همان چیزی که GitHub Actions اجرا می‌کند                           |
| `deno task new-function <name>`    | ساخت تابع جدید با ساختار استاندارد                                                |

## قابلیتم کجا برود؟

| می‌خواهم…                                           | جای درست                                                                                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| یک دستور یا بازی گروهی کوچک                        | `uhm-group-fun` (دستورالعمل ۱)                                                                |
| چیزی مربوط به وردل / دوز / زنجیره‌ی کلمات / نوبت‌دهی | همان تابع (`uhm-wordle`، `uhm-dooz-gateway`، `uhm-wordchain-service`، `uhm-telegram-booking`) |
| گزارش یا ابزار مدیریتی                             | `uhm-admin-dashboard` یا `uhm-analytics-gateway`                                              |
| یک بخش بزرگ و مستقل                                | تابع جدید (دستورالعمل ۳)                                                                      |
| کاری که هر چند دقیقه خودکار اجرا شود               | تابع کرون جدید (دستورالعمل ۴)                                                                 |

---

## ۱) دستور جدید در یک تابع موجود — مثال: `/coin` در `uhm-group-fun`

**الف) منطق** — فایل جدید `supabase/functions/uhm-group-fun/fun/coin.ts`:

```ts
// /coin — flip a coin for the sender.
import { playerName } from "../../_shared/text.ts";
import { extendCleanup, tg } from "../clients.ts";

export async function coinFlip(chat: number, from: any) {
  const side = Math.random() < 0.5 ? "شیر 🦁" : "خط ✍️";
  const sent = await tg("sendMessage", { chat_id: chat, text: `🪙 ${playerName(from)}: ${side}` });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 15); // پیام بعداً از گروه پاک می‌شود
}
```

**ب) شناختن دستور** — در `uhm-group-fun/config.ts` کلمه‌ی `coin` را به هر دو Regex `CMD_FUN` و `CMD_CLEANUP` اضافه کنید:

```ts
export const CMD_FUN = /^\/(quiz|word|either|number|score|daily|guide|help|pin|coin)(?:@UHM009_BOT)?(?:\s|$)/i;
```

**ج) مسیردهی** — در `uhm-group-fun/router.ts`:

```ts
import { coinFlip } from "./fun/coin.ts";
// ...
      } else if (action === "coin") {
        await coinFlip(m.chat.id, m.from);
      } else if (action === "pin") {
```

**د) منوی دستورات تلگرام (اختیاری)** — اگر می‌خواهید `/coin` در منوی گروه دیده شود، آن را به `GROUP_COMMANDS` در **هر
دو** فایل `uhm-group-fun/config.ts` و `uhm-wordle/guide.ts` اضافه کنید و `CMD_VERSION` را در `uhm-wordle/config.ts` یکی
بالا ببرید (مثلاً `wd3`) تا گروه‌ها منوی تازه را بگیرند.

**هـ) تست** — `tests/functions/uhm-group-fun_test.ts`:

```ts
import { assertEquals } from "../support/assert.ts";
import { forwards, response, runFunction, telegramCalls } from "../support/harness.ts";
import { groupMsg, hook } from "../support/updates.ts";

Deno.test("uhm-group-fun: /coin flips a coin", async () => {
  const trace = await runFunction("uhm-group-fun", {
    name: "coin",
    request: { headers: hook, body: groupMsg("/coin") },
  });
  assertEquals(response(trace).status, 200);
  const sent = telegramCalls(trace).filter((c) => c.method === "sendMessage");
  assertEquals(sent.length, 1);
  assertEquals(sent[0].body.text.startsWith("🪙"), true);
  assertEquals(forwards(trace).some((f) => f.slug === "uhm-dooz-gateway"), false); // دیگر به تابع بعدی نمی‌رود
});
```

`deno task ci` → سبز. Parity هم سبز می‌ماند، چون هیچ سناریوی قبلی `/coin` نمی‌فرستد.

> **پاسخ‌های جعلی:** در سناریو می‌توانید جواب دیتابیس و تلگرام را تعیین کنید: `db: { "rpc:uhm_fun_start": { ok: true } }`،
> `tg: { sendMessage: { __status: 403, __body: { ok: false, description: "blocked" } } }`،
> `fn: { "uhm-dooz-gateway": "ok" }`، `now: "2026-12-05T10:00:00Z"`، `seed: 7` (برای `Math.random`).

## ۲) دکمه‌ی شیشه‌ای جدید

1. یک **پیشوند یکتا** انتخاب کنید. پیشوندهای فعلی: `wd:` `duel:` `fun:` `ad:` (شامل `ad:race:` و `ad:mine:`) `dz:` `as:`
   و دکمه‌های نوبت‌دهی (`a:` `approve:` `reject:` `acancel:` `acancel_yes:` `cancel:` `slot:` `page:` و مقدارهای ساده‌ی
   `book` `home` `join` `mine` `submit`). `callback_data` حداکثر ۶۴ بایت است.
2. دکمه را با `button(text, "myp:action:id")` و `keyboard([[...]])` از `_shared/keyboard.ts` بسازید.
3. در `router.ts` همان تابع: `if (q?.data?.startsWith("myp:")) return myCallback(q);` — **قبل از** خطی که آپدیت را به
   `NEXT` می‌فرستد.
4. در هندلر، همیشه `answerCallbackQuery` را صدا بزنید (`answer(q, "…")` در `clients.ts`) تا دکمه در تلگرام «در حال
   بارگذاری» نماند.
5. تست با `callback("myp:action:1")` از `tests/support/updates.ts`.

## ۳) تابع (سرویس) جدید در زنجیره‌ی وبهوک

```bash
deno task new-function quiz                              # → uhm-quiz، بقیه‌ی آپدیت‌ها را به uhm-analytics-gateway می‌دهد
deno task new-function quiz --next uhm-analytics-gateway # همان، صریح
deno task new-function quiz --dry-run                    # فقط نشان می‌دهد چه می‌سازد
```

ساخته می‌شود:

```text
supabase/functions/uhm-quiz/
  index.ts      ورودی HTTP + guard
  router.ts     /quiz و دکمه‌های quiz:* اینجا، بقیه → NEXT
  clients.ts    db / rpc("…") / tg / answer
  handlers.ts   یک دستور نمونه با دکمه‌ی 👍 (جایگزینش کنید)
tests/functions/uhm-quiz_test.ts   ۴ تست آماده (۴۰۵/۴۰۱، دستور، دکمه، فوروارد)
supabase/config.toml               + [functions.uhm-quiz] verify_jwt = false
```

**وصل کردن به زنجیره:** در تابعی که باید آپدیت‌ها را به تابع جدید بدهد، ثابت `NEXT` را عوض کنید. مثلاً برای قرار دادن
`uhm-quiz` بین دوز و آمار:

```ts
// supabase/functions/uhm-dooz-gateway/router.ts
const NEXT = "uhm-quiz"; // قبلاً "uhm-analytics-gateway"
```

این کار رفتار `uhm-dooz-gateway` را عوض می‌کند و Parity آن قرمز می‌شود؛ پس `"uhm-dooz-gateway"` را به
`tests/parity-pending.json` اضافه کنید (بخش «بعد از Deploy» را ببینید). ترتیب Deploy مهم است: **اول تابع جدید، بعد تابعی
که NEXT آن عوض شده.**

> هر حلقه‌ی زنجیره کمی تأخیر اضافه می‌کند. قابلیت کوچک را ترجیحاً داخل یک تابع موجود بگذارید.

## ۴) کار زمان‌بندی‌شده (کرون)

```bash
deno task new-function daily-report --kind job
```

`index.ts` (guard با `x-uhm-job-secret`) و `worker.ts` (الگوی take → انجام → finish با `uhm_daily_report_take` /
`uhm_daily_report_finish`) و تست ساخته می‌شود. سپس یک Migration بنویسید که توابع SQL و زمان‌بندی را بسازد:

```sql
select cron.schedule('uhm-daily-report', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-daily-report',
    headers := jsonb_build_object('Content-Type','application/json','x-uhm-job-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='uhm_booking_job_secret' limit 1)),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
$cron$);
```

هر اجرا را کوتاه و تکرارپذیر (idempotent) نگه دارید؛ برای جلوگیری از اجرای هم‌زمان از lease در SQL استفاده کنید (مثل
`uhm_cleanup_take`).

## ۵) تغییر دیتابیس

```bash
supabase migration new uhm_quiz_tables       # فایل جدید در supabase/migrations/
```

- همیشه **فایل جدید**؛ Migrationهای قبلی (به‌خصوص جانگهدارهای لانچر) را ویرایش نکنید.
- نام جدول‌ها و توابع با `uhm_` شروع شود (اسکریپت Sync فقط `uhm_*` را می‌بیند).
- منطق حساس (شمارنده، قفل، امتیاز) را در تابع SQL بنویسید و از Edge Function با `rpc("…")` صدا بزنید.
- داده‌ی مرجع (دیکشنری، سؤال‌ها) را می‌توانید در `supabase/seed/` بگذارید — **هرگز داده‌ی کاربران را**.
- **دسترسی‌ها:** Supabase به هر تابع تازه در `public` خودکار اجازه‌ی اجرا برای `anon` و `authenticated` می‌دهد. اگر تابعی
  را می‌سازید یا با `DROP` + `CREATE` از نو می‌سازید، صریحاً بنویسید
  `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated;` و `GRANT … TO service_role;` (نمونه:
  `20261205115000_uhm_quiz_topics_grants.sql`). `CREATE OR REPLACE` دسترسی‌های قبلی را نگه می‌دارد.
- قبل از اعمال روی دیتابیس زنده، Migration را روی Postgres واقعی تست کنید (نمونه: `tests/db/quiz_topics_db_test.ts` با
  PGlite؛ `deno task test-db`).
- Deploy: ورک‌فلوی Deploy با `target = migrations`، یا اعمال دستی با تأیید صاحب پروژه (متن فایل عیناً در
  `supabase_migrations.schema_migrations` ثبت شود تا تاریخچه با مخزن یکی بماند).

## ۶) Secret یا تنظیم جدید

1. در `supabase/functions/_shared/env.ts`: `export const MY_KEY = env("UHM_MY_KEY");`
2. اگر بدون آن تابع نباید کار کند، به `required` در `guard()` همان `index.ts` اضافه کنید (→ ۵۰۳ «Not configured»).
3. نامش (بدون مقدار) را به `.env.example` اضافه کنید.
4. مقدار را در Supabase بگذارید: Dashboard → Edge Functions → Secrets، یا `supabase secrets set UHM_MY_KEY=…`.

## ۷) کد مشترک

اگر کدی در دو تابع لازم شد، آن را به `supabase/functions/_shared/` ببرید و تست واحدش را در `tests/unit/shared_test.ts`
بنویسید. فایل‌های `_shared` نباید به هیچ تابع خاصی وابسته باشند.

---

## ✅ چک‌لیست قبل از Pull Request

- [ ] `deno task ci` سبز است (همین را GitHub Actions هم اجرا می‌کند).
- [ ] قابلیت تازه تست دارد (`tests/functions/<slug>_test.ts`).
- [ ] اگر **عمداً** رفتار یک تابع موجود عوض شده، نامش در `tests/parity-pending.json` است (بعد از Deploy خودکار پاک
      می‌شود).
- [ ] هیچ توکن، Secret یا داده‌ی کاربری در کد/Seed نیست.
- [ ] تابع جدید در `supabase/config.toml` ثبت شده (`new-function` خودکار انجام می‌دهد).

## 🚀 بعد از Merge: Deploy و Sync

Deploy خودکار است ([`docs/SYNC.md`](SYNC.md)): ادغام در `main` ← تست‌ها ← محافظ ← Deploy تابع‌های تغییرکرده ← ثبت کد
Deploy‌شده در `supabase/live/functions/`. اگر تابعی در `tests/parity-pending.json` بود، بعد از Deploy خودکار از آن فهرست
حذف می‌شود.

اگر سناریوی Parity برای قابلیت تازه می‌خواهید، آن را به `tests/scenarios/<slug>.ts` اضافه کنید.

## ❓ عیب‌یابی

| مشکل                                          | علت محتمل                                                                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Parity یک تابع قرمز شد و تغییری عمدی نداده‌اید | بازنویسی رفتار را عوض کرده — پیام خطا دقیقاً نشان می‌دهد کدام درخواست فرق دارد (`expected` = نسخه‌ی زنده)               |
| `unexpected fetch https://…` در تست           | کد به آدرسی غیر از تلگرام/Supabase درخواست داده؛ در دنیای تست مجاز نیست                                              |
| دستور جدید جواب نمی‌دهد ولی تست سبز است        | آیا Deploy شده؟ آیا تابع قبلی زنجیره آپدیت را زودتر مصرف می‌کند (مثلاً Regex مشابه در `uhm-wordle` یا `uhm-group-fun`)؟ |
| تلگرام «query is too old»                     | `answerCallbackQuery` دیر یا اصلاً صدا زده نشده                                                                        |

</div>
