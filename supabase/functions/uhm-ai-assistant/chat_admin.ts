// Admin panel «💬 گپ، رفتار و عکس» ("ai:ch…" buttons, the "ch_photo" private-chat session):
// chat on/off and its hidden daily caps, how long chat replies stay, behaviour rules
// (off / warn only / on), the photo contest on/off, today's numbers, the latest offences,
// the latest scored photos (🗑 remove), and «🗑 حذف عکس با لینک» (paste a t.me/c/… link);
// long-term memory on/off + «🧹 پاک کردن همه‌ی حافظه‌ها» (asks once more), reminders on/off.
// The «🔓 رفع سکوت» button the admins get in private ("ai:um:<chat>:<user>") is handled here too.
import { answerCallback, rpc, tg, tgQuiet } from "./clients.ts";
import { messageLink } from "./auto_signal.ts";
import { textOf } from "./kb.ts";
import { resetModCaches, unmuteMember } from "./moderation.ts";
import { esc, faNum, tehranTime } from "./text.ts";
import { PHOTO_BUCKET, signedUrl } from "./media.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
const cancelKb = kb([[b("✖️ انصراف", "ai:ch:x")]]);
const cut = (s: unknown, n: number) => {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n).trimEnd() + " …" : t;
};

export const MOD_LABEL: Record<string, string> = {
  off: "⏸ خاموش",
  warn: "⚠️ فقط تذکر",
  on: "✅ روشن (تذکر + سکوت ۳۰ ثانیه)",
};
const MOD_ORDER = ["off", "warn", "on"];
const LEVEL_LABEL: Record<string, string> = { mild: "🟡 سبک", medium: "🟠 متوسط", severe: "🔴 شدید" };
const ACTION_LABEL: Record<string, string> = {
  warn: "تذکر",
  mute: "سکوت",
  ignore: "نادیده (ربات دسترسی نداشت)",
  admin: "ادمین بود",
  failed: "سکوت نشد",
  none: "—",
};
/** Route names of chat replies (uhm_ai_usage "chat_<route>"). */
const ROUTE_LABEL: Record<string, string> = {
  chat: "گپ",
  bot: "راهنمای ربات",
  ac: "اسِتو کورسا",
  bored: "پیشنهاد بازی",
  bank: "از حافظه‌ی جواب‌ها",
  canned: "جواب آماده",
};

const STEPS: Record<string, { field: string; param: string; step: number; min: number; max: number }> = {
  u: { field: "user_daily", param: "p_user_daily", step: 50, min: 0, max: 5000 },
  g: { field: "group_daily", param: "p_group_daily", step: 500, min: 0, max: 50000 },
  k: { field: "keep", param: "p_keep", step: 5, min: 1, max: 1440 },
  p: { field: "photo_daily", param: "p_photo_daily", step: 1, min: 1, max: 20 },
};

export function chatView(v: any, note = "") {
  const s = v?.settings || {};
  const t = v?.today || {};
  const n = (k: string) => Number(t[k] || 0);
  const routes = Object.keys(ROUTE_LABEL).filter((k) => n(`chat_${k}`) > 0)
    .map((k) => `${ROUTE_LABEL[k]} ${faNum(n(`chat_${k}`))}`);
  const replies = Object.keys(ROUTE_LABEL).reduce((s2, k) => s2 + n(`chat_${k}`), 0);
  const mods = ["warn", "mute", "ignore", "admin", "failed"].filter((k) => n(`mod_${k}`) > 0)
    .map((k) => `${ACTION_LABEL[k]} ${faNum(n(`mod_${k}`))}`);
  const offenses: any[] = v?.offenses || [];
  const photos: any[] = v?.photos || [];
  const text = `💬 <b>گپ، رفتار و عکس</b>
━━━━━━━━━━━━━━
${s.enabled === false ? "⚠️ دستیار خاموشه؛ این بخش‌ها هم کار نمی‌کنن.\n\n" : ""}💬 <b>گپ با ربات:</b> ${
    s.chat === "on" ? "✅ روشن" : "⏸ خاموش"
  }
با تگ @UHM009_BOT یا ریپلای روی هر پیام ربات (جواب‌هاش، جدول، بازی‌ها، خوش‌آمد…)، بدون فاصله و بدون سهمیه‌ی سوال جواب می‌ده. وقتی هوش مصنوعی در دسترس نیست از «🗂 حافظه‌ی جواب‌ها» جواب می‌ده.
🚦 سقف پنهان روزانه: هر نفر ${faNum(s.user_daily)} · کل گروه ${faNum(s.group_daily)}
🧹 پاک شدن جواب‌های گپ بعد از ${faNum(s.keep)} دقیقه

🛡 <b>رفتار با ربات:</b> ${MOD_LABEL[s.mod] || s.mod}
فقط وقتی کسی ربات رو صدا زده و حرفش به خود ربات توهینه (سیاست، فحش، محتوای جنسی، نفرت، تهدید، اسپم، اصرار به تقلب). فحش به بازی و ویندوز و شوخی عادی جرم نیست. بار اول تخلف سبک: تذکر؛ بعدش: ۳۰ ثانیه سکوت واقعی. ادمین‌ها هیچ‌وقت ساکت نمی‌شن.

📸 <b>نمره‌ی عکس (از ۱۰۰):</b> ${s.photo ? "✅ روشن" : "⏸ خاموش"}
عکس + تگ + «نمره بده»؛ هر نفر روزی ${
    faNum(s.photo_daily || 3)
  } عکس (ادمین‌ها بی‌محدودیت). ربات از هر عکس یه نسخه نگه می‌داره و کارت نمره (عکس + نمره) پاک نمی‌شه؛ اگه صاحبش عکس رو پاک کنه هم از جدول باز می‌شه. جدول: /photos (همه‌ی عکس‌ها) — جمعه شب سه نفر اول هفته (بهترین عکس هر نفر) +۱۰/+۶/+۳ امتیاز لیگ.

🧠 <b>حافظه‌ی بلندمدت:</b> ${s.memory === false ? "⏸ خاموش" : "✅ روشن"} · ${faNum(v?.memories || 0)} نفر
نکته‌های ماندگار هر نفر، لقبش و سبک چتش (بدون رمز، شماره و موضوع‌های حساس)؛ هر کس با «چی ازم یادته؟» می‌بینه و با «فراموشم کن» پاکش می‌کنه.
⏰ <b>یادآوری:</b> ${s.remind === false ? "⏸ خاموش" : "✅ روشن"} · ${faNum(v?.reminders || 0)} در انتظار
«ساعت ۱۰ یادم بنداز …» → سر وقت تو گروه تگش می‌کنه (هر نفر حداکثر ۵ تا، تا ۳۱ روز جلوتر).

📊 <b>امروز:</b> ${faNum(replies)} جواب گپ${routes.length ? ` (${routes.join(" · ")})` : ""} به ${
    faNum(v?.people || 0)
  } نفر · ${faNum(n("photo_scored"))} عکس نمره گرفت${mods.length ? `\n🛡 ${mods.join(" · ")}` : ""}${
    acts(t) ? `\n🎮 کارها: ${acts(t)}` : ""
  }${
    offenses.length
      ? `\n\n<b>آخرین تخلف‌ها:</b>\n${
        offenses.map((o) =>
          `${LEVEL_LABEL[o.level] || o.level} ${tehranTime(o.at)} — ${esc(cut(o.name, 20))}: ${
            esc(cut(o.reason, 40))
          } (${ACTION_LABEL[o.action] || o.action})`
        ).join("\n")
      }`
      : ""
  }${
    photos.length
      ? `\n\n<b>آخرین عکس‌ها:</b>\n${
        photos.map((p, i) => {
          const link = messageLink(Number(p.chat_id), Number(p.card_id || p.message_id));
          const name = esc(cut(p.name, 20));
          return `${faNum(i + 1)}. ${link ? `<a href="${link}">${name}</a>` : name} — ${
            faNum(Number(p.total).toFixed(1)).replace(".", "٫")
          }${p.saved ? " 💾" : ""}`;
        }).join("\n")
      }`
      : ""
  }${note ? `\n\n${note}` : ""}`;
  const removeRow = photos.slice(0, 8).map((p, i) => b(`🗑 ${faNum(i + 1)}`, `ai:ch:rm:${p.id}`));
  const showRow = photos.slice(0, 8).map((p, i) => b(`🖼 ${faNum(i + 1)}`, `ai:ch:v:${p.id}`));
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b(`💬 گپ: ${s.chat === "on" ? "✅" : "⏸"}`, "ai:ch:c"), b(`📸 نمره‌ی عکس: ${s.photo ? "✅" : "⏸"}`, "ai:ch:f")],
      [b(`🛡 رفتار: ${MOD_LABEL[s.mod]?.split(" (")[0] || s.mod}`, "ai:ch:m")],
      [
        b(`🧠 حافظه: ${s.memory === false ? "⏸" : "✅"}`, "ai:ch:mem"),
        b(`⏰ یادآوری: ${s.remind === false ? "⏸" : "✅"}`, "ai:ch:rem"),
      ],
      [b("➖", "ai:ch:u:-"), b(`هر نفر ${faNum(s.user_daily)}`, "ai:noop"), b("➕", "ai:ch:u:+")],
      [b("➖", "ai:ch:g:-"), b(`گروه ${faNum(s.group_daily)}`, "ai:noop"), b("➕", "ai:ch:g:+")],
      [b("➖", "ai:ch:k:-"), b(`پاک شدن ${faNum(s.keep)} د`, "ai:noop"), b("➕", "ai:ch:k:+")],
      [b("➖", "ai:ch:p:-"), b(`📸 روزی ${faNum(s.photo_daily || 3)} عکس`, "ai:noop"), b("➕", "ai:ch:p:+")],
      ...(showRow.length ? [showRow.slice(0, 4), showRow.slice(4)].filter((r) => r.length) : []),
      ...(removeRow.length ? [removeRow.slice(0, 4), removeRow.slice(4)].filter((r) => r.length) : []),
      [b("🗑 حذف عکس با لینک", "ai:ch:rl"), b("🧹 پاک کردن حافظه‌ها", "ai:ch:wipe")],
      [b("🗂 حافظه‌ی جواب‌ها", "ai:rb")],
      [b("🔄 بروزرسانی", "ai:ch"), b("« پنل", "ai:p")],
    ]),
  };
}

/** Actions of today ("act_<kind>" counters): "🎮 بازی ۳ · 📊 جدول ۲ · ⏰ یادآوری ۱". */
const ACT_LABEL: Record<string, string> = {
  game: "شروع بازی",
  show: "نمایش جدول",
  remind: "یادآوری",
  reminders: "فهرست یادآوری",
  cancel_reminders: "لغو یادآوری",
  remember: "یادت باشه",
  nick: "لقب",
};
function acts(t: Record<string, number>): string {
  return Object.keys(ACT_LABEL).filter((k) => Number(t[`act_${k}`]) > 0)
    .map((k) => `${ACT_LABEL[k]} ${faNum(t[`act_${k}`])}`).join(" · ");
}

/** "https://t.me/c/5905317184/10433" → {chat: -1005905317184, message: 10433}. */
export function parseMessageLink(text: string): { chat: number; message: number } | null {
  const m = String(text || "").match(/t\.me\/c\/(\d{5,})\/(?:\d+\/)?(\d+)/i);
  if (!m) return null;
  return { chat: Number(`-100${m[1]}`), message: Number(m[2]) };
}

const removedNote = (r: any) =>
  r?.ok
    ? `🗑 عکس ${esc(String(r.name || ""))} (${faNum(Number(r.total).toFixed(1)).replace(".", "٫")}) از جدول حذف شد.`
    : "⚠️ این عکس تو جدول نبود (یا قبلاً حذف شده).";

export async function chatCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action = "", arg = ""] = parts;
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const view = () => rpc("chat_view");

  switch (action) {
    case "":
      await answerCallback(q);
      return edit(chatView(await view()));
    case "c": {
      const cur = String((await view())?.settings?.chat || "off");
      await rpc("chat_settings_update", { p_chat_mode: cur === "on" ? "off" : "on" });
      await answerCallback(q, cur === "on" ? "گپ خاموش شد" : "گپ روشن شد");
      return edit(chatView(await view()));
    }
    case "f": {
      const cur = !!(await view())?.settings?.photo;
      await rpc("chat_settings_update", { p_photo: !cur });
      await answerCallback(q, cur ? "نمره‌ی عکس خاموش شد" : "نمره‌ی عکس روشن شد");
      return edit(chatView(await view()));
    }
    case "m": {
      const cur = String((await view())?.settings?.mod || "on");
      const next = MOD_ORDER[(MOD_ORDER.indexOf(cur) + 1) % MOD_ORDER.length];
      await rpc("chat_settings_update", { p_mod: next });
      resetModCaches();
      await answerCallback(q, MOD_LABEL[next]);
      return edit(chatView(await view()));
    }
    case "u":
    case "g":
    case "k":
    case "p": {
      const st = STEPS[action];
      const cur = Number((await view())?.settings?.[st.field] || 0);
      const next = Math.min(Math.max(cur + (arg === "-" ? -st.step : st.step), st.min), st.max);
      await rpc("chat_settings_update", { [st.param]: next });
      await answerCallback(q);
      return edit(chatView(await view()));
    }
    case "rm": {
      const r = await rpc("photo_remove", { p_id: Number(arg) }).catch(() => null);
      await dropCard(r);
      await answerCallback(q, r?.ok ? "حذف شد" : "پیدا نشد");
      return edit(chatView(await view(), removedNote(r)));
    }
    case "v": {
      const p = await rpc("photo_get", { p_id: Number(arg) }).catch(() => null);
      if (!p?.id) return answerCallback(q, "پیدا نشد");
      await answerCallback(q);
      return await showPhoto(msg.chat.id, p);
    }
    case "mem": {
      const cur = (await view())?.settings?.memory !== false;
      await rpc("chat_settings_update", { p_memory: !cur });
      await answerCallback(q, cur ? "حافظه خاموش شد" : "حافظه روشن شد");
      return edit(chatView(await view()));
    }
    case "rem": {
      const cur = (await view())?.settings?.remind !== false;
      await rpc("chat_settings_update", { p_remind: !cur });
      await answerCallback(q, cur ? "یادآوری خاموش شد" : "یادآوری روشن شد");
      return edit(chatView(await view()));
    }
    case "wipe": {
      if (arg !== "ok") {
        await answerCallback(q);
        return edit({
          text: "🧹 <b>همه‌ی حافظه‌های بلندمدت پاک بشه؟</b>\nنکته‌ها، لقب‌ها و سبک چت همه‌ی اعضا پاک می‌شه و برنمی‌گرده.",
          ...HTML,
          reply_markup: kb([[b("✅ آره، پاک کن", "ai:ch:wipe:ok"), b("✖️ نه", "ai:ch")]]),
        });
      }
      const n = Number(await rpc("memory_wipe").catch(() => 0)) || 0;
      await answerCallback(q, "پاک شد");
      return edit(chatView(await view(), `🧹 حافظه‌ی ${faNum(n)} نفر پاک شد.`));
    }
    case "rl":
      await rpc("session_put", { p_user: q.from.id, p_state: "ch_photo", p_data: {} });
      await answerCallback(q);
      return tg("sendMessage", {
        chat_id: msg.chat.id,
        text: "🔗 لینک پیام عکس رو بفرست (مثل https://t.me/c/5905317184/12345)؛ از جدول عکس‌ها حذف می‌شه.",
        ...HTML,
        reply_markup: cancelKb,
      });
    case "x":
      await rpc("session_clear", { p_user: q.from.id }).catch(() => null);
      await answerCallback(q, "لغو شد");
      return edit(chatView(await view()));
    default:
      return answerCallback(q);
  }
}

export async function chatSessionMessage(m: any, session: any): Promise<boolean> {
  const chat = m.chat.id, user = m.from.id;
  const reply = (payload: Record<string, unknown>) => tg("sendMessage", { chat_id: chat, ...HTML, ...payload });
  if (session.state !== "ch_photo") return false;
  const link = parseMessageLink(textOf(m));
  if (!link) {
    await reply({ text: "این لینک پیام گروه نیست؛ لینک t.me/c/… رو بفرست.", reply_markup: cancelKb });
    return true;
  }
  await rpc("session_clear", { p_user: user }).catch(() => null);
  const r = await rpc("photo_remove", { p_chat: link.chat, p_message: link.message }).catch(() => null);
  await dropCard(r);
  await reply(chatView(await rpc("chat_view"), removedNote(r)));
  return true;
}

/** A removed entry: the bot's score card goes too (its analysis reply stays as plain text). */
async function dropCard(r: any) {
  if (r?.ok && r.card_id) await tgQuiet("deleteMessage", { chat_id: Number(r.chat_id), message_id: Number(r.card_id) });
}

/** 🖼: the photo itself in the admin's chat (Telegram's copy, else the bot's stored copy). */
async function showPhoto(to: number, p: any) {
  const link = messageLink(Number(p.chat_id), Number(p.card_id || p.message_id));
  const caption = `📸 ${esc(cut(p.name, 30))} — <b>${faNum(Number(p.total ?? 0).toFixed(1)).replace(".", "٫")}</b>${
    p.status === "removed" ? " (حذف‌شده)" : ""
  }${link ? `\n${link}` : ""}`;
  const send = (photo: string) => tgQuiet("sendPhoto", { chat_id: to, photo, caption, ...HTML });
  if (p.file_id && (await send(p.file_id))) return;
  const url = p.path ? await signedUrl(p.path, PHOTO_BUCKET) : null;
  if (url && (await send(url))) return;
  await tg("sendMessage", { chat_id: to, text: "⚠️ این عکس دیگه در دسترس نیست (نسخه‌ای ازش ذخیره نشده بود).", ...HTML });
}

/** «🔓 رفع سکوت» under the admins' notice: "ai:um:<chat>:<user>". */
export async function unmuteCallback(q: any, parts: string[]) {
  const chat = Number(parts[0]), user = Number(parts[1]);
  if (!chat || !user) return answerCallback(q);
  const ok = await unmuteMember(chat, user);
  await answerCallback(q, ok ? "🔓 سکوتش برداشته شد" : "⚠️ نشد؛ شاید ربات دسترسی محدود کردن نداره", !ok);
  if (ok && q.message?.message_id) {
    await tg("editMessageReplyMarkup", {
      chat_id: q.message.chat.id,
      message_id: q.message.message_id,
      reply_markup: { inline_keyboard: [[{ text: "✅ سکوت برداشته شد", callback_data: "ai:noop" }]] },
    }).catch(() => null);
  }
}
