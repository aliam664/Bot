<div dir="rtl">

# 🔗 اتصال دوطرفه‌ی گیت‌هاب و Supabase

گیت‌هاب و Supabase برای **Edge Functionها** یکی هستند: تغییر در هر طرف، به طرف دیگر هم می‌رسد. **دیتابیس عمداً بیرون از این اتصال است.** Migrationها خودکار اجرا نمی‌شوند و فقط با اجرای دستی Deploy اعمال می‌شوند.

```text
           push به main (تغییر در supabase/functions/**)
GitHub ─────────────────────────────────────────────────────►  Supabase
  ▲         تست‌ها ← محافظ «بازنویسی نکن» ← deploy ← ثبت نسخه       │
  │                                                                 │
  └──────────────── هر ۵ دقیقه: نسخه‌ها عوض شده؟ ◄─────────────────┘
                    فقط تابع‌های تغییرکرده دانلود و کامیت می‌شوند
```

## راه‌اندازی (یک بار)

1. در <https://supabase.com/dashboard/account/tokens> با حساب صاحب پروژه یک **Access Token** بسازید (مثلاً با نام `github-sync`).
2. در گیت‌هاب: `Settings → Secrets and variables → Actions → New repository secret`
   نام: `SUPABASE_ACCESS_TOKEN`، مقدار: همان توکن.
3. Pull Request این شاخه را در `main` ادغام کنید. اجرای زمان‌بندی‌شده‌ی گیت‌هاب فقط روی شاخه‌ی پیش‌فرض کار می‌کند.

## گیت‌هاب → Supabase (ورک‌فلوی «Deploy to Supabase»)

با هر push به `main` که فایلی در `supabase/functions/` را عوض کند:

| مرحله | توضیح |
|---|---|
| ۱. انتخاب تابع‌ها | فقط تابع‌هایی که فایلشان عوض شده. اگر `_shared/` تغییر کند، همه‌ی تابع‌ها |
| ۲. `deno task ci` | fmt، lint، type، همه‌ی تست‌ها و Parity. اگر یکی رد شود، هیچ چیزی Deploy نمی‌شود |
| ۳. محافظ | اگر نسخه‌ی تابع روی Supabase با نسخه‌ی ثبت‌شده در `supabase/functions.json` یکی نباشد، یعنی کسی آن را روی Supabase عوض کرده و گیت‌هاب هنوز آن را ندارد. **Deploy متوقف می‌شود تا آن تغییر از بین نرود** |
| ۴. Deploy | `supabase functions deploy <slug> --no-verify-jwt --use-api --yes` با Supabase CLI نسخه‌ی ثابت `3.5.0` (نسخه‌ی ۳ بدون `--yes` در Actions هیچ کاری نمی‌کند). اگر Deploy یک تابع رد شود، ۲۵ خط آخر خطای CLI به‌صورت Annotation روی صفحه‌ی همان اجرا نمایش داده می‌شود |
| ۵. ثبت | کد Deploy‌شده دوباره دانلود می‌شود و `supabase/live/functions/` و `functions.json` به‌روز و کامیت می‌شوند |

- حذف پوشه‌ی یک تابع در گیت‌هاب، آن را از Supabase حذف **نمی‌کند** (فقط هشدار می‌دهد).
- اجرای دستی (`Run workflow`) هنوز هست: برای یک تابع خاص، همه، یا Migrationها (`confirm = DEPLOY`).

**Deploy بدون تغییر کد:** فایل `.github/supabase-deploy-request` را روی `main` تغییر دهید (`functions=all` یا نام چند تابع، و یک `requested_at` تازه). این راه وقتی هم کار می‌کند که توکن گیت‌هاب اجازه‌ی اجرای دستی ورک‌فلو را ندارد. این فایل هیچ‌وقت به دیتابیس دست نمی‌زند.

## Supabase → گیت‌هاب (ورک‌فلوی «Supabase → GitHub sync»)

هر ۵ دقیقه نسخه‌ی تابع‌های `uhm-*` را از Supabase می‌پرسد. این کار سبک است و فقط یک درخواست API می‌فرستد. اگر نسخه‌ای عوض شده باشد، آن تابع دانلود می‌شود:

| وضعیت | نتیجه |
|---|---|
| گیت‌هاب و Supabase قبلاً یکی بودند و روی Supabase تغییری داده شد | تغییر هم در `supabase/live/functions/` و هم در **`supabase/functions/`** کامیت می‌شود ← **mirrored** |
| کد دانلودشده با گیت‌هاب یکی است (مثلاً بلافاصله بعد از Deploy از گیت‌هاب) | فقط نسخه ثبت می‌شود ← **in-sync** |
| گیت‌هاب نسخه‌ی متفاوتِ خودش را دارد و Supabase هم عوض شده | کد Supabase فقط در `supabase/live/functions/` ذخیره می‌شود و کد گیت‌هاب دست نمی‌خورد ← **conflict**. تست Parity قرمز می‌شود و Deployها متوقف می‌مانند تا تغییر Supabase به `supabase/functions/` منتقل شود. هیچ تغییری گم نمی‌شود |
| تابع `uhm-*` جدیدی روی Supabase ساخته شد | پوشه‌اش در `supabase/functions/` ساخته می‌شود و به `config.toml` اضافه می‌شود |

- «درجا» یعنی چه؟ گیت‌هاب → Supabase حدود ۲ تا ۴ دقیقه بعد از push انجام می‌شود (بیشترش زمان تست است). Supabase → گیت‌هاب حداکثر حدود ۵ دقیقه طول می‌کشد. Supabase برای Deploy تابع webhook ندارد، پس سریع‌تر از این ممکن نیست. گیت‌هاب هم گاهی اجرای زمان‌بندی‌شده را چند دقیقه دیر می‌اندازد.
- بدون Secret هم می‌شود یک بار همگام‌سازی کرد: در `.github/supabase-sync-request` خط‌های `login_issue=1` و `scope=functions` را بگذارید و push کنید. لینک ورود در Issue #1 می‌آید.
- برای همگام‌سازی فوری: `Actions → Supabase → GitHub sync → Run workflow`.
  - `scope = functions`: فقط تابع‌ها
  - `scope = full`: اسنپ‌شات دیتابیس هم گرفته می‌شود (Migration، کرون، اسکیما، داده‌ی مرجع)؛ فقط خواندن، بدون داده‌ی کاربران

## چرا حلقه‌ی بی‌پایان درست نمی‌شود؟

کامیت‌هایی که خود Actions با `GITHUB_TOKEN` می‌سازد، ورک‌فلوی دیگری را راه نمی‌اندازند. پس کامیت «ثبت نسخه» یا «mirrored» دوباره Deploy نمی‌شود.

## دستورها (محلی یا داخل Actions)

```bash
export SUPABASE_ACCESS_TOKEN=...            # فقط برای اجرای محلی
python3 scripts/functions_sync.py check     # چه چیزی روی Supabase عوض شده؟
python3 scripts/functions_sync.py pull      # دانلود تغییرات (به Supabase CLI نیاز دارد)
python3 scripts/functions_sync.py guard uhm-wordle
deno task test-sync                         # تست‌های منطق همگام‌سازی (آفلاین)
```

</div>
