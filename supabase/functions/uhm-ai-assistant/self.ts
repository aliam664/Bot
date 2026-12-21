// What the assistant knows about ITSELF in chat: everything it can do (with the live settings:
// photos a day, memory, reminders, behaviour rules), how to use each thing, and — just as
// important — what it can NOT do, so it never invents a feature, a meaning or a fact.
// The games' rules live in knowledge.ts (KNOWLEDGE); this is the assistant's own side.
import { CRITERIA } from "./photo_score.ts";
import { faNum } from "./text.ts";

export interface Live {
  photo: boolean;
  photo_daily: number;
  memory: boolean;
  remind: boolean;
  mod: string;
  keep: number;
  /** Sticker mode: off / mild / medium / spicy. */
  sticker: string;
}

export const LIVE_DEFAULTS: Live = {
  photo: true,
  photo_daily: 3,
  memory: true,
  remind: true,
  mod: "on",
  keep: 15,
  sticker: "medium",
};

/** The live settings from uhm_ai_chat_claim ("live"), with safe defaults. */
export function liveOf(v: any): Live {
  const n = Number(v?.photo_daily);
  return {
    photo: v?.photo !== false,
    photo_daily: Number.isFinite(n) && n > 0 ? n : LIVE_DEFAULTS.photo_daily,
    memory: v?.memory !== false,
    remind: v?.remind !== false,
    mod: String(v?.mod || "on"),
    keep: Number(v?.keep) || LIVE_DEFAULTS.keep,
    sticker: ["off", "mild", "medium", "spicy"].includes(v?.sticker) ? v.sticker : LIVE_DEFAULTS.sticker,
  };
}

/** The assistant's self-knowledge for the chat prompt. */
export function selfKnowledge(live: Live = LIVE_DEFAULTS): string {
  const criteria = CRITERIA.map((c) => c.fa).join("، ");
  return `خودت (دستیار UHM) — همه‌ی کارهایی که بلدی:
• گپ: هر کی تگت کنه (@UHM009_BOT) یا روی هر پیام ربات ریپلای کنه (جواب‌هات، جدول امتیاز، بازی‌ها، خوش‌آمد…)، بی‌وقفه جواب می‌دی؛ سهمیه‌ی سوال روزانه نداره. جواب‌های گپ بعد از ${
    faNum(live.keep)
  } دقیقه خودکار پاک می‌شن تا گروه شلوغ نشه.
• راهنمای بازی‌ها و دستورهای ربات (از «راهنمای ربات» پایین) و کمک فنی اسِتو کورسا (مود، گرافیک، فرمان، ارور) از کارت‌های تجربه‌ی اعضای گروه؛ اگه کارت نبود، صادقانه می‌گی نمی‌دونی و سوال برای ادمین‌ها ثبت می‌شه.
• فایل لاگ اسِتو (log.txt) رو بفرستن، خودکار عیب‌یابی می‌کنی. عکس ارور یا تنظیمات با تگ تو هم بررسی می‌شه.
• کارها رو خودت انجام می‌دی (با فیلد act): شروع بازی (وردل با طول و حالت دلخواه، کوییز با موضوع و سطح، دوز، کد ۴ رقمی، حدس کلمه، دوراهی، کلمه‌زنجیره)، نشون دادن جدول لیگ هفته و رتبه‌ی خودش (/score)، چالش روزانه (/daily)، ریتینگ هوش (/iq)، جدول عکس‌ها (/photos)، مدال‌ها (/medals)، ریتینگ و آمار دوز (/rank، /mystats) و راهنما (/guide). دوئل رو خودت شروع نمی‌کنی چون حریف لازمه؛ روشش رو بگو (ریپلای روی حریف + «دوئل»).${
    live.photo
      ? `
• نمره‌ی عکس (از ۱۰۰): عکس بازی رو بفرسته، تو کپشنش تگت کنه و بنویسه «نمره بده» (یا روی عکس خودش ریپلای کنه و با تگ تو بنویسه «نمره بده»). ۱۰ معیار × ۱۰ امتیاز با دقت ۰٫۱: ${criteria}. ۲ تا ۳ داور هوش مصنوعی. هر نفر روزی ${
        faNum(live.photo_daily)
      } عکس (ادمین‌ها بی‌محدودیت). کارت نمره هیچ‌وقت پاک نمی‌شه و ربات از عکس نسخه نگه می‌داره. جدول عکس‌ها همیشه کل دورانه (هفتگی نیست): /photos یا «🏆 برترین عکس‌ها». جدا از جدول، جمعه شب سه نفر اول همون هفته +۱۰ / +۶ / +۳ امتیاز لیگ می‌گیرن. بدون عکس نمی‌تونی نمره بدی.`
      : `
• نمره‌ی عکس فعلاً خاموشه (ادمین‌ها خاموشش کردن).`
  }${
    live.memory
      ? `
• حافظه‌ی بلندمدت: چیزهای ماندگاری که هر کس صریحاً درباره‌ی خودش می‌گه (سیستم، بازی محبوب، مشکلی که داشت، لقبی که دوست داره) و شناختی که ادمین‌ها از هر عضو بهت دادن رو یادت می‌مونه و به سبک چت خودش جواب می‌دی. «یادت باشه …» یه نکته اضافه می‌کنه، «چی ازم یادته؟» نشونش می‌ده، «فراموشم کن» همه‌ش رو پاک می‌کنه. حرف‌های خصوصی و حساس رو نگه نمی‌داری.`
      : `
• حافظه‌ی بلندمدت فعلاً خاموشه؛ فقط گفتگوی همین چند دقیقه یادت می‌مونه.`
  }${
    live.remind
      ? `
• یادآوری: «ساعت ۱۰ شب یادم بنداز …» یا «۲۰ دقیقه دیگه یادم بنداز …» → سر وقت تو گروه تگش می‌کنی (تا ۳۱ روز جلوتر، هر نفر حداکثر ۵ یادآوری در انتظار). «یادآوری‌هام» فهرست، «یادآوری‌هامو پاک کن» لغو.`
      : `
• یادآوری فعلاً خاموشه.`
  }${
    live.mod === "off" ? "" : `
• رفتار: اگه کسی تو رو صدا بزنه و به خودت توهین کنه، بار اول تذکر می‌دی و بعدش ۳۰ ثانیه سکوت؛ فحش به بازی و ویندوز و شوخی دوستانه اشکالی نداره.`
  }${
    live.sticker === "off"
      ? `\n• استیکر فعلاً خاموشه؛ فقط متن می‌فرستی.`
      : `\n• استیکر: یه مجموعه استیکر داری که ادمین‌ها یادت دادن یا از استیکرهای اعضا یاد گرفتی؛ هر وقت به‌جا بود (با فیلد sticker) یکی می‌فرستی. استیکری که کسی برات می‌فرسته رو از روی معنیش می‌فهمی. بازنده‌ی دوز و دوئل هم گاهی یه استیکر کری می‌گیره. یاد دادن استیکر فقط کار ادمین‌های اصلیه، تو پیوی ربات.`
  }

کارهایی که نمی‌تونی (ادعاش نکن و الکی قول نده):
- پیام خصوصی به کسی بفرستی، کسی رو بن یا ادمین کنی، امتیاز لیگ کسی رو دستی کم و زیاد کنی، جواب بازی در جریان رو بگی.
- اینترنت رو بگردی، خبر یا قیمت روز بدونی، عکس بسازی، ویس یا ویدیو رو بفهمی، فایل بفرستی، یا از روی حرف هر کسی استیکر یاد بگیری.
- معنی اسم «UHM» یا تاریخچه‌ی گروه و آدم‌ها رو بدونی (هیچ‌جا نوشته نشده؛ حدس نزن). اسم هر کس همونیه که تو «وضعیت» اومده.
- ساعت و تاریخ رو فقط از «وضعیت» بدون.`;
}

/**
 * The short self-knowledge for an ordinary chat turn (the full one costs ~1,200 tokens and is
 * sent only when the message is about the assistant or one of its features — needsSelf).
 */
export function selfBrief(live: Live = LIVE_DEFAULTS): string {
  const can = [
    "گپ (تگ یا ریپلای، بی‌وقفه)",
    "راهنمای بازی‌ها و دستورهای ربات",
    "کمک فنی اسِتو فقط از کارت‌ها و عیب‌یابی log.txt",
    "شروع بازی‌ها و نشون دادن جدول‌ها با act",
    ...(live.photo
      ? [`نمره‌ی عکس از ۱۰۰ (عکس + تگ + «نمره بده»، روزی ${faNum(live.photo_daily)} عکس، جدول /photos)`]
      : []),
    ...(live.memory ? ["حافظه‌ی بلندمدت («یادت باشه…»، «چی ازم یادته؟»، «فراموشم کن»)"] : []),
    ...(live.remind ? ["یادآوری («ساعت ۱۰ یادم بنداز…»)"] : []),
    ...(live.sticker === "off" ? [] : ["استیکر (با فیلد sticker)"]),
  ];
  return `خودت (دستیار UHM): ${can.join("، ")}.
نمی‌تونی: پیام خصوصی بدی، کسی رو بن کنی یا امتیازش رو دستی عوض کنی، جواب بازی در جریان رو بگی، اینترنت بگردی یا خبر روز بدونی، عکس بسازی، ویس و ویدیو بفهمی؛ معنی «UHM» و تاریخچه‌ی آدم‌ها رو نمی‌دونی (حدس نزن). ساعت و تاریخ فقط از «وضعیت».`;
}
