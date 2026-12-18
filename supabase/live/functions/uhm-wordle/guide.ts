// Pinned guide v4 (short, expandable sections incl. the assistant and the photo contest), /help text, group command menu (/iq added in wd3) and guide upgrades.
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
  const text = Z`سلام بچه~ها! 👋 <b>راهنمای ربات گروه</b>
بازی دسته~جمعی، دوئل و شرط~بندی، لیگ هفتگی، مسابقه~ی عکس و یه دستیار هوشمند که جواب سوال~هاتون رو می~ده. روی هر بخش بزنین تا باز بشه 👇

<blockquote expandable>🎮 <b>بازی~ها</b>
• /wordle — وردل گروهی ۳ تا ۹ حرفی؛ بنویسین «وردل» و هر کلمه~ی هم~طول یه حدسه
🟩 حرف و جاش درسته · 🟨 هست ولی جای دیگه · ⬜ نیست
حالت~ها: «وردل ۷» · «وردل شانسی» · «وردل دوقلو» · «وردل سرعتی» (امتیاز ×۲) · «وردل پلکانی» · «کلمه~ی من» 👑
• /quiz — مسابقه اطلاعات عمومی سرعتی
• /either — دوراهی؛ حدس بزن اکثریت با کدومه
• /word — حدس کلمه تیمی با راهنما
• /number — باز کردن قفل ۴ رقمی (فقط عدد بفرست) · /iq ذهن~های برتر
• /chain — مسابقه سرعت کلمه~سازی
🛡 کمک گرفتن از هوش مصنوعی برای وردل ممنوعه: ۲ اخطار، بار سوم محرومیت</blockquote>
<blockquote expandable>⚔️ <b>دوئل و شرط~بندی</b>
رو پیام هرکسی ریپلای بزن و بنویس «دوئل» (یا: دوئل @username 50 · دوئل تاس کل).
۵ روم: 🎲 تاس · ✂️ سنگ~کاغذقیچی · ❌ دوز · ⚡ کوییز ۱ب۱ · 🔐 کد ۴ رقمی — روی هر مقدار امتیاز، حتی کل موجودیت!</blockquote>
<blockquote expandable>🏆 <b>لیگ و رکوردها</b>
لیگ هفتگی از شنبه تا جمعه؛ همه~ی بازی~ها امتیاز می~دن.
/score جدول و فاصله~ت با صدر · /daily جایزه~ی ۳ بازی روزانه · /medals مدال~ها</blockquote>
<blockquote expandable>🤖 <b>دستیار هوشمند</b>
منو تگ کن (@UHM009_BOT) یا روی پیامم ریپلای بزن و هر چی خواستی بپرس — گپ، بازی، یا مشکل Assetto Corsa.
• مشکل فنی داشتی کامل بنویس + عکس ارور؛ اگه جوابش تو دانشنامه~ی گروه باشه خودم جواب می~دم (با 👍/👎 بگو حل شد یا نه)
• /mysetup — «🖥 سیستم من»: سیستمت رو یه بار ثبت کن تا جواب~ها برای سیستم خودت باشه
• /faq — ۱۰ مشکل پرتکرار با راه~حل
• «@UHM009_BOT خلاصه بگو» — خلاصه~ی دو ساعت اخیر گروه
• «یادم بنداز …» یادآوری · «چی ازم یادته؟» · «فراموشم کن»
🚫 فحش و توهین به ربات یا بقیه = میوت کوتاه</blockquote>
<blockquote expandable>📸 <b>مسابقه~ی عکس</b>
عکس از بازیت بفرست، تو کپشن تگم کن و بنویس «نمره بده» — از ۱۰۰ نمره می~گیره (هنر، کیفیت و واقع~گرایی، سوژه).
روزی ۳ عکس برای هر نفر · جمعه~شب عکس هفته اعلام می~شه و نفرات اول تا سوم امتیاز لیگ می~گیرن · /photos جدول عکس~ها</blockquote>
با دکمه~های پایین سریع شروع کن 👇`;
  const reply_markup = {
    inline_keyboard: [
      [{ text: Z`🟩 وردل گروهی`, callback_data: "wd:new" }, { text: Z`🎮 بازی شانسی`, callback_data: "wd:fun:random" }],
      [{ text: Z`🏆 جدول لیگ هفته`, callback_data: "wd:fun:score" }, {
        text: Z`📸 جدول عکس~ها`,
        callback_data: "ai:pb",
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
  { command: "photos", description: Z`جدول مسابقه~ی عکس` },
  { command: "faq", description: Z`مشکل~های پرتکرار و راه~حلشون` },
  { command: "mysetup", description: "🖥 سیستم من (برای جواب دقیق‌تر)" },
  { command: "guide", description: Z`راهنمای بازی~ها، دوئل و دستیار` },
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
