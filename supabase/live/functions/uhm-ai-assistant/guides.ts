// Step-by-step "how do I get a key" pages shown in the admin panel (HTML).
import type { ProviderId } from "./providers.ts";

export const GUIDES: Record<ProviderId, string> = {
  gemini: `🔷 <b>گرفتن کلید Google Gemini (Google AI Studio)</b>

۱. برو به <a href="https://aistudio.google.com/apikey">aistudio.google.com/apikey</a> و با حساب گوگل وارد شو.
۲. روی <b>Create API key</b> بزن. اگه پرسید، یه پروژه (Project) انتخاب کن یا پروژه‌ی جدید بساز.
۳. کلید ساخته‌شده رو کپی کن (با <code>AIza</code> یا <code>AQ.</code> شروع می‌شه) و همین‌جا برای ربات بفرست.

💡 نکته‌ها
• رایگانه و کارت بانکی نمی‌خواد. ربات خودش بهترین مدل‌های رایگان (Flash-Lite، Flash، Gemma) رو پیدا می‌کنه.
• سهمیه‌ی رایگان مال <b>پروژه</b> است، نه کلید: چند کلید از یه پروژه ظرفیت بیشتری نمی‌دن. برای ظرفیت بیشتر، هر کلید رو تو یه پروژه‌ی جدا (یا حساب گوگل جدا) بساز.
• سهمیه‌ی روزانه نیمه‌شب به وقت آمریکا (حدود ۱۰:۳۰ یا ۱۱:۳۰ صبح ایران) پر می‌شه.
• گوگل ممکنه متن سوال‌های نسخه‌ی رایگان رو برای بهبود مدل‌هاش استفاده کنه (ربات فقط متن خود سوال رو می‌فرسته، نه اسم یا اطلاعات کاربر).`,

  groq: `⚡ <b>گرفتن کلید Groq</b>

۱. برو به <a href="https://console.groq.com/keys">console.groq.com/keys</a> و ثبت‌نام/ورود کن (گوگل، گیت‌هاب یا ایمیل).
۲. روی <b>Create API Key</b> بزن، یه اسم دلخواه بنویس و <b>Submit</b> کن.
۳. کلید رو همون لحظه کپی کن (با <code>gsk_</code> شروع می‌شه؛ بعداً دیگه نشون داده نمی‌شه) و همین‌جا بفرست.

💡 نکته‌ها
• رایگانه و کارت نمی‌خواد؛ خیلی سریعه. ربات مدل‌هایی مثل gpt-oss-120b و Llama 3.3 70B رو انتخاب می‌کنه.
• محدودیت‌ها مال کل حساب (Organization) و هر مدل جداست؛ چند کلید از یه حساب ظرفیت بیشتری نمی‌دن.`,

  openrouter: `🌐 <b>گرفتن کلید OpenRouter</b>

۱. برو به <a href="https://openrouter.ai">openrouter.ai</a> و با گوگل/گیت‌هاب/ایمیل وارد شو.
۲. برو به <a href="https://openrouter.ai/settings/keys">openrouter.ai/settings/keys</a> و <b>Create Key</b> رو بزن. اسم بذار؛ قسمت Credit limit رو خالی بذار.
۳. کلید رو کپی کن (با <code>sk-or-v1-</code> شروع می‌شه) و همین‌جا بفرست.

💡 نکته‌ها
• ربات فقط از مدل‌های <b>رایگان</b> (آخرشون <code>:free</code>) استفاده می‌کنه؛ هیچ هزینه‌ای کم نمی‌شه.
• سهمیه‌ی رایگان: روزی ۵۰ درخواست (اگه یه بار ۱۰ دلار شارژ کرده باشی روزی ۱۰۰۰)؛ ساعت ۳:۳۰ بامداد ایران پر می‌شه.`,

  cloudflare: `🟠 <b>گرفتن کلید Cloudflare Workers AI</b>

۱. تو <a href="https://dash.cloudflare.com/sign-up">dash.cloudflare.com</a> ثبت‌نام کن (رایگان).
۲. <b>Account ID</b>: تو داشبورد، صفحه‌ی <b>Workers &amp; Pages</b> ستون سمت راست (یا آدرس صفحه بعد از dash.cloudflare.com/) یه کد ۳۲ حرفیه؛ کپیش کن.
۳. برو به <a href="https://dash.cloudflare.com/profile/api-tokens">My Profile ← API Tokens</a> و <b>Create Token</b> رو بزن، قالب <b>Workers AI</b> رو انتخاب کن (Use template) و بعد Continue و <b>Create Token</b>. توکن رو کپی کن.
۴. هر دو رو <b>تو یه پیام</b> بفرست: اول Account ID، بعد توکن (با فاصله یا تو دو خط).

💡 نکته‌ها
• روزی ۱۰٬۰۰۰ «نورون» رایگان (حدود چند صد جواب)؛ ساعت ۳:۳۰ بامداد ایران پر می‌شه.
• ربات مدل‌های gpt-oss-120b و Llama 3.3 70B رو استفاده می‌کنه.`,

  xkiro: `🟣 <b>گرفتن کلید xKiro</b>

۱. برو به <a href="https://xkiro.com">xkiro.com</a> و ثبت‌نام/ورود کن.
۲. تو داشبورد بخش <b>API Keys</b> یه کلید جدید بساز.
۳. کلید رو کپی کن (با <code>sk-xt-</code> شروع می‌شه) و همین‌جا بفرست.

💡 نکته‌ها
• ربات فقط مدل‌هایی رو برمی‌داره که تو فهرست xKiro «رایگان» (free) علامت خوردن؛ مدل‌های پولی هیچ‌وقت صدا زده نمی‌شن.
• پلن رایگان روزی حدود ۵ میلیون توکن داره (چند هزار جواب)؛ ساعت ۳:۳۰ بامداد ایران پر می‌شه.
• چند مدل رایگانش عکس هم می‌فهمن و برای تحلیل اسکرین‌شات‌ها استفاده می‌شن.`,

  orcarouter: `🐋 <b>گرفتن کلید OrcaRouter</b>

۱. برو به <a href="https://orcarouter.ai">orcarouter.ai</a> و ثبت‌نام/ورود کن.
۲. برای مدل‌های رایگان باید یه حساب <b>گیت‌هاب</b> قدیمی و فعال به حسابت وصل باشه (وگرنه خطای err_free_access_denied می‌ده).
۳. تو داشبورد بخش <b>API Keys</b> یه کلید بساز، کپیش کن (با <code>sk-orca-</code> شروع می‌شه) و همین‌جا بفرست.

💡 نکته‌ها
• ربات فقط مسیرهای رایگان (آخرشون <code>-free</code> و <code>orcarouter/free</code>) رو صدا می‌زنه؛ این مسیرها هیچ‌وقت سراغ مدل پولی نمی‌رن.
• بدون شارژ: هر مدل دقیقه‌ای ۱۰ و روزی ۵۰ درخواست؛ ساعت ۳:۳۰ بامداد ایران پر می‌شه.`,

  llm7: `7️⃣ <b>گرفتن توکن LLM7</b>

۱. برو به <a href="https://token.llm7.io">token.llm7.io</a> و با گوگل یا گیت‌هاب وارد شو.
۲. یه توکن بساز و کپیش کن.
۳. تو پنل ربات «➕ افزودن کلید» ← دکمه‌ی <b>LLM7</b> رو بزن و توکن رو بفرست (توکن LLM7 شکل ثابتی نداره، برای همین ربات خودش تشخیصش نمی‌ده).

💡 نکته‌ها
• فقط مدل‌های رایگان ردیف turbo (مثل Gemma 4 و gpt-oss-20b) استفاده می‌شن.
• سهمیه‌ی رایگان: دقیقه‌ای حدود ۶۰ درخواست و روزی حدود ۱۰۰ هزار توکن.`,
};

export const KEY_FORMATS = `• Gemini: با <code>AIza</code> یا <code>AQ.</code> شروع می‌شه
• Groq: با <code>gsk_</code> شروع می‌شه
• OpenRouter: با <code>sk-or-</code> شروع می‌شه
• xKiro: با <code>sk-xt-</code> شروع می‌شه
• OrcaRouter: با <code>sk-orca-</code> شروع می‌شه
• Cloudflare: Account ID (۳۲ حرف) + توکن، تو یه پیام
• LLM7: اول دکمه‌ی LLM7 رو بزن، بعد توکن رو بفرست`;
