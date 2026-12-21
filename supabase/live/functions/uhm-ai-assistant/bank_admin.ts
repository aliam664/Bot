// Admin panel «🗂 حافظه‌ی جواب‌ها» ("ai:rb…" buttons; reached from «💬 گپ، رفتار و عکس»):
// how many sentences / answers are kept, how often the bot answered from them (today and in
// total), how many can be found by meaning; the newest kept answers page by page (🗑 one),
// on / off, and «🧹 پاک کردن همه» (asks once more).
import { answerCallback, rpc, tg } from "./clients.ts";
import { NAME_SLOT } from "./bank.ts";
import { esc, faNum } from "./text.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
/** Kept answers per page. */
export const BANK_PAGE = 6;

const cut = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? [...t].slice(0, n).join("").trimEnd() + " …" : t;
};
/** «{name}» shown as the admins understand it. */
const shown = (answer: string) => answer.split(NAME_SLOT).join("‹اسم›");

export function bankView(v: any, note = "") {
  const on = v?.on !== false;
  const items: any[] = Array.isArray(v?.items) ? v.items : [];
  const offset = Math.max(Number(v?.offset) || 0, 0);
  const total = Number(v?.total) || 0;
  const list = items.map((it, i) =>
    `${faNum(offset + i + 1)}. «${esc(cut(it.prompt, 50))}»\n   ↩️ ${esc(cut(shown(String(it.answer || "")), 90))}${
      Number(it.saved) > 1 ? ` · ${faNum(it.saved)}×` : ""
    }${Number(it.used) ? ` · 📤 ${faNum(it.used)}` : ""}`
  ).join("\n");
  const text = `🗂 <b>حافظه‌ی جواب‌ها</b> ${on ? "✅ روشن" : "⏸ خاموش"}
━━━━━━━━━━━━━━
جواب‌های عمومی ربات به جمله‌های مختلف اینجا نگه داشته می‌شن. وقتی هوش مصنوعی نمی‌تونه جواب بده (سهمیه یا توکن تموم شده، همه‌ی مدل‌ها خطا می‌دن، جواب خراب)، ربات از همین‌ها جواب می‌ده: همون جمله، جمله‌ی تقریباً یکسان یا هم‌معنی. برای سلام، تشکر، خداحافظی و… هم جواب آماده داره.
نگه داشته نمی‌شه: جواب‌های شخصی، ساعت و تاریخ، عدد و لینک، کارها (بازی، یادآوری)، جواب‌های فنی و پیام‌هایی که بدون پیام قبلی معنی ندارن («آره»، «اینو»). اسم کاربر جای خالی می‌شه تا برای نفر بعدی اسم خودش بیاد. «فراموشم کن» جمله‌های هر کس رو هم پاک می‌کنه.

📦 ${faNum(total)} جواب برای ${faNum(Number(v?.sentences) || 0)} جمله · 🔎 ${
    faNum(Number(v?.embedded) || 0)
  } با جستجوی معنایی
📤 جواب از حافظه: امروز ${faNum(Number(v?.today_bank) || 0)} · جواب آماده: امروز ${
    faNum(Number(v?.today_canned) || 0)
  } · کل ${faNum(Number(v?.served) || 0)}${
    list ? `\n\n<b>تازه‌ترین‌ها:</b>\n${list}` : "\n\nهنوز جوابی نگه داشته نشده؛ با گپ زدن اعضا پر می‌شه."
  }${note ? `\n\n${note}` : ""}`;
  const del = items.map((it, i) => b(`🗑 ${faNum(offset + i + 1)}`, `ai:rb:d:${it.id}:${offset}`));
  const nav: Button[] = [];
  if (offset > 0) nav.push(b("« قبلی", `ai:rb:p:${Math.max(offset - BANK_PAGE, 0)}`));
  if (offset + items.length < total) nav.push(b("بعدی »", `ai:rb:p:${offset + BANK_PAGE}`));
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b(on ? "⏸ خاموش کن" : "✅ روشن کن", `ai:rb:t:${offset}`), b("🧹 پاک کردن همه", "ai:rb:x")],
      ...[del.slice(0, 3), del.slice(3, 6)].filter((r) => r.length),
      ...(nav.length ? [nav] : []),
      [b("🔄 بروزرسانی", `ai:rb:p:${offset}`), b("« گپ", "ai:ch"), b("« پنل", "ai:p")],
    ]),
  };
}

export async function bankCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action = "", arg = "", arg2 = ""] = parts;
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const view = (offset = 0) => rpc("bank_view", { p_offset: Math.max(offset, 0), p_limit: BANK_PAGE });

  switch (action) {
    case "":
    case "p": {
      await answerCallback(q);
      return edit(bankView(await view(Number(arg) || 0)));
    }
    case "t": {
      const cur = (await view())?.on !== false;
      await rpc("bank_set", { p_on: !cur });
      await answerCallback(q, cur ? "حافظه‌ی جواب‌ها خاموش شد" : "حافظه‌ی جواب‌ها روشن شد");
      return edit(bankView(await view(Number(arg) || 0)));
    }
    case "d": {
      const ok = await rpc("bank_delete", { p_id: Number(arg) }).catch(() => false);
      await answerCallback(q, ok ? "حذف شد" : "پیدا نشد");
      let v = await view(Number(arg2) || 0);
      if (!v?.items?.length && Number(arg2) > 0) v = await view(Math.max(Number(arg2) - BANK_PAGE, 0));
      return edit(bankView(v));
    }
    case "x": {
      await answerCallback(q);
      return edit({
        text: "🧹 همه‌ی جواب‌های نگه‌داشته پاک بشه؟ این کار برگشت نداره.",
        reply_markup: kb([[b("✅ آره، پاک کن", "ai:rb:xy"), b("✖️ نه", "ai:rb")]]),
      });
    }
    case "xy": {
      const n = Number(await rpc("bank_clear").catch(() => 0)) || 0;
      await answerCallback(q, `${faNum(n)} جواب پاک شد`);
      return edit(bankView(await view(), `🧹 ${faNum(n)} جواب پاک شد.`));
    }
    default:
      return answerCallback(q);
  }
}
