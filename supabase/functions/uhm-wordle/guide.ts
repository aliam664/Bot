// Pinned guide v2, /help text, group command menu (with /iq since wd3) and guide upgrades.
import { HTML, isAdmin, queueDelete, quiet, rest, rpc, say, tg } from "./clients.ts";
import { CMD_VERSION, GUIDE_VERSION } from "./config.ts";
import { threadOf, Z } from "./text.ts";

export const HELP_TEXT = Z`🟩 <b>وردل گروهی — راهنمای سریع</b>

بنویسین «وردل» تا یه کلمه~ی مخفی بیارم. هر کی هر کلمه~ی درستِ هم~طول بفرسته یه حدسه (بدون دکمه).
🟩 حرف و جاش درسته · 🟨 هست ولی جای دیگه · ⬜ نیست

• «وردل ۳» تا «وردل ۹» — طول دلخواه (پیش~فرض ۵) · «وردل شانسی»
• «وردل دوقلو» — دو کلمه هم~زمان
• «وردل سرعتی» — مسابقه با ساعت، امتیاز ×۲
• «وردل پلکانی» — ۳←۴←۵←۶ حرفی پشت سر هم
• «کلمه~ی من» — خودت کلمه بذار، گروه حدس بزنه 👑
• «وردل» وسط بازی: آوردن صفحه پایین · «توقف وردل» · «وردل برترین~ها»
🛡 استفاده از هوش مصنوعی/ربات ممنوعه: ۲ اخطار، بار سوم محرومیت از وردل (رفعش فقط با ادمین~ها) · «اخطارهای وردل»`;

export function guidePayload() {
  const text = Z`سلام بچه~ها! 👋
اینجا هر وقت جمع جور بود یا حوصله~تون سر رفت، می~تونین هم دسته~جمعی بازی کنین و هم سرِ امتیازاتون با هم کل~کل و دوئل ببندین.

🆕 <b>وردل گروهی — از ۳ تا ۹ حرف</b>
بنویسین «وردل» (یا /wordle) تا یه کلمه~ی مخفی بیارم. بعدش هر کی هر کلمه~ی درستِ هم~طول بفرسته، یه حدس حساب می~شه — بدون دکمه، فقط تایپ کنین!
🟩 حرف و جاش درسته · 🟨 حرف هست ولی جاش فرق داره · ⬜ این حرف نیست
<blockquote expandable>🎛 حالت~ها
• «وردل ۷» — طول دلخواه از ۳ تا ۹ حرف (پیش~فرض ۵) · «وردل شانسی» طول تصادفی
• «وردل دوقلو» — دو کلمه~ی مخفی هم~زمان؛ هر حدس روی هر دوتا چک می~شه
• «وردل سرعتی» — مسابقه با ساعت؛ امتیاز دو برابر ⚡
• «وردل پلکانی» — ۴ پله پشت سر هم: ۳ ← ۴ ← ۵ ← ۶ حرفی؛ قهرمانِ پله~ها +۵ جایزه
• «کلمه~ی من» — تو پی~وی ربات خودت یه کلمه بذار و کل گروه رو به چالش بکش 👑 (اگه نتونن حلش کنن +۵)

🏅 امتیاز
• هر حرف سبزِ تازه +۱ (هر نفر تا ۳ تا)
• حل کردن کلمه: ۳ تا ۱۰ امتیاز، بسته به طولش
• ⭐️ کلمه~ی طلایی (گاهی پیش میاد): امتیاز دو برابر
• حل سریع تیمی: به همه~ی کسایی که حدس زدن جایزه می~رسه 🤝
• امتیاز وردل مستقیم تو لیگ هفتگی (/score) حساب می~شه

💡 نکته~ها
• از نیمه~ی حدس~ها به بعد، راهنمای معنی کلمه رو صفحه میاد
• یه نفر نمی~تونه پشت~سرهم زودزود حدس بزنه (۱۵ ثانیه فاصله، سرعتی ۵ ثانیه) تا همه به بازی برسن
• فقط ۵ پیام حدسِ آخر تو گروه می~مونه و بقیه خودکار پاک می~شن؛ صفحه~ی بازی هم همیشه پایین چت می~مونه
• واکنش ربات به حدست: 🔥 حرف سبز تازه · ⚡ حرف زرد · 🗿 هیچی · 👀 تکراری · 🤔 تو واژه~نامه نیست
• 🛡 کمک گرفتن از هوش مصنوعی یا ربات برای پیدا کردن کلمه ممنوعه: ۲ بار اخطار (امتیاز وردلِ اون دست باطل می~شه) و بار سوم محرومیت از همه~ی وردل~ها؛ رفع محرومیت فقط با ادمین~هاست
• «وردل» وسط بازی = آوردن صفحه پایین چت · «توقف وردل» = بستن بازی · «وردل برترین~ها» = جدول وردل~بازهای هفته</blockquote>
🎮 <b>بازی~های دسته~جمعی گروه</b>
• /wordle — وردل گروهی ۳ تا ۹ حرفی 🆕
• /quiz — مسابقه اطلاعات عمومی سرعتی
• /either — دوراهی؛ حدس بزن اکثریت با کدومه
• /word — حدس کلمه تیمی با راهنما
• /number — باز کردن قفل ۴ رقمی (فقط عدد بفرست)
• /chain — مسابقه سرعت کلمه~سازی با حروف

⚔️ <b>دوئل و شرط~بندی دو نفره</b>
رو پیام هرکسی خواستی ریپلای بزن (یا تگش کن) و بنویس «دوئل»:
• راحت~ترین حالت: ریپلای رو پیام حریف + نوشتنِ «دوئل»
• دعوت مستقیم: دوئل @username 50  یا  دوئل تاس کل
تو ۵ تا روم مختلف (🎲 تاس تلگرام، ✂️ سنگ~کاغذقیچی، ❌ دوز، ⚡ کوییز ۱ب۱ و 🔐 کد ۴ رقمی) می~تونی روی هر مقدار امتیاز — حتی کل موجودیت — شرط ببندی!

🏆 <b>لیگ و رکوردها</b>
هر هفته از شنبه تا جمعه لیگ هفتگی داریم؛ با /score جدول و فاصله~ت با صدر رو ببین، با /daily جایزه~ی ۳ بازی روزانه~ت رو بگیر و با /medals مدال~هاتو چک کن.

با دکمه~های پایین هم هر وقت خواستی می~تونی سریع یه دست بازی راه بندازی 👇`;
  const reply_markup = {
    inline_keyboard: [
      [{ text: Z`🟩 وردل گروهی`, callback_data: "wd:new" }, { text: Z`🪜 وردل پلکانی`, callback_data: "wd:ladder" }],
      [{ text: Z`🎲 یه بازی شانسی`, callback_data: "wd:fun:random" }, {
        text: Z`🏆 جدول لیگ هفته`,
        callback_data: "wd:fun:score",
      }],
    ],
  };
  return { text, ...HTML, reply_markup };
}
export const GROUP_COMMANDS = [
  { command: "wordle", description: Z`وردل گروهی ۳ تا ۹ حرفی 🆕` },
  { command: "duel", description: Z`دوئل و شرط~بندی دو نفره (با ریپلای یا تگ)` },
  { command: "quiz", description: "مسابقه اطلاعات عمومی (چندنفره)" },
  { command: "either", description: "دوراهی و حدس نظر جمع" },
  { command: "word", description: "حدس کلمه گروهی" },
  { command: "number", description: "پیدا کردن کد ۴ رقمی" },
  { command: "iq", description: "ریتینگ هوش کد ۴ رقمی و ذهن‌های برتر" },
  { command: "chain", description: "مسابقه سرعت کلمات" },
  { command: "dooz", description: "دوز دو نفره آزاد" },
  { command: "score", description: "لیگ هفتگی و جدول امتیازها" },
  { command: "daily", description: "چالش روزانه و نوار برد من" },
  { command: "medals", description: Z`مدال~ها و افتخارات من` },
  { command: "guide", description: Z`راهنمای بازی~ها و دوئل` },
];
export async function ensureCommands(chat: number) {
  const key = `cmds:${chat}:${CMD_VERSION}`;
  if (!(await quiet(rpc("uhm_wd_flag_once", { p_key: key })))) return;
  const ok = await quiet(
    tg("setMyCommands", { commands: GROUP_COMMANDS, scope: { type: "chat", chat_id: chat } }),
    "commands",
  );
  if (!ok) await quiet(rpc("uhm_wd_flag_clear", { p_key: key }));
}
export async function publishGuide(chat: number, force: boolean) {
  const c = await rpc("uhm_guide_claim", { p_chat: chat, p_target_version: GUIDE_VERSION, p_force: force });
  if (!c?.should_send) return false;
  const s = await quiet(
    tg("sendMessage", { chat_id: chat, ...guidePayload(), disable_notification: true }),
    "guide send",
  );
  if (!s?.message_id) return false;
  const pinned =
    !!(await quiet(tg("pinChatMessage", { chat_id: chat, message_id: s.message_id, disable_notification: true })));
  await rpc("uhm_guide_complete", {
    p_chat: chat,
    p_message_id: s.message_id,
    p_is_pinned: pinned,
    p_version: GUIDE_VERSION,
  });
  const prev = Number(c.prev_message_id || 0);
  if (prev && prev !== s.message_id) {
    await quiet(tg("unpinChatMessage", { chat_id: chat, message_id: prev }));
    await quiet(tg("deleteMessage", { chat_id: chat, message_id: prev }));
  }
  return true;
}
export async function upgradeGuide(chat: number, msg: number, isPinned: boolean) {
  try {
    await tg("editMessageText", { chat_id: chat, message_id: msg, ...guidePayload() });
    await rpc("uhm_guide_complete", {
      p_chat: chat,
      p_message_id: msg,
      p_is_pinned: isPinned,
      p_version: GUIDE_VERSION,
    });
  } catch (e) {
    console.error("guide edit failed", String(e));
    if (/not found|can't be edited|MESSAGE_ID_INVALID/i.test(String(e))) {
      await quiet(publishGuide(chat, true), "guide republish");
    }
  }
  await ensureCommands(chat);
}
export async function guideCommand(m: any, pin: boolean) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 300, "command");
  if (pin && (await isAdmin(chat, m))) {
    const row = (await quiet(rest(`uhm_group_guides?chat_id=eq.${chat}&select=pinned_message_id`)) as any[] | null)
      ?.[0];
    const msg = Number(row?.pinned_message_id || 0);
    let ok = false;
    if (msg) {
      ok = !!(await quiet(tg("editMessageText", { chat_id: chat, message_id: msg, ...guidePayload() })));
      if (ok) {
        await quiet(tg("pinChatMessage", { chat_id: chat, message_id: msg, disable_notification: true }));
        await quiet(
          rpc("uhm_guide_complete", { p_chat: chat, p_message_id: msg, p_is_pinned: true, p_version: GUIDE_VERSION }),
        );
      }
    }
    if (!ok) ok = !!(await quiet(publishGuide(chat, true), "guide pin"));
    await ensureCommands(chat);
    await say(
      chat,
      thread,
      ok ? Z`📌 راهنمای جدید به~روز و پین شد.` : Z`⚠️ پین راهنما نشد؛ دسترسی پین ربات رو چک کنین.`,
      20,
    );
    return;
  }
  await say(chat, thread, guidePayload().text, 300, { reply_markup: guidePayload().reply_markup });
  await ensureCommands(chat);
}
