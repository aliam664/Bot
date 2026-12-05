<div dir="rtl">

# مشارکت

1. یک شاخه بسازید و تغییر را در `supabase/functions/` بدهید (هرگز در `supabase/live/` — آن کپی نسخه‌ی زنده است).
2. `deno task ci` را اجرا کنید؛ باید سبز باشد.
3. Pull Request به `main` بزنید. ورک‌فلوی **CI** همان بررسی‌ها را دوباره انجام می‌دهد.
4. بعد از Merge، تابع‌های تغییرکرده خودکار روی Supabase Deploy می‌شوند ([`docs/SYNC.md`](docs/SYNC.md)). Migrationها دستی‌اند.

- افزودن قابلیت، دستور، دکمه، تابع یا کرون: [`docs/ADDING_FEATURES.md`](docs/ADDING_FEATURES.md)
- ساختار کد و مسیر آپدیت‌ها: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

قواعد کوتاه:

- کد مشترک در `supabase/functions/_shared/`؛ هر تابع: `index.ts` (ورودی) ← `router.ts` ← هندلرها ← `render`/`parse`.
- هر فایل با یک خط توضیح شروع می‌شود که می‌گوید چه کاری می‌کند.
- نام جدول‌ها و توابع SQL با `uhm_` شروع شود؛ Migration همیشه فایل جدید.
- هیچ Secret یا داده‌ی کاربری در مخزن نیاید.

</div>
