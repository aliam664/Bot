// "📚 دانشنامه‌ی گروه" in the bot admins' private panel: review learnt cards, teach by
// hand, answer the questions the bot did not know, search, settings, "analyse now" and a
// one-off import of the group history (Telegram Desktop → Export chat history → JSON).
import { BOT_ID } from "../_shared/env.ts";
import { answerCallback, rpc, tg, tgQuiet } from "./clients.ts";
import { isNonSolution, NOT_A_SOLUTION, type Photo, photoOf, termsOf, textOf } from "./kb.ts";
import { meaningSearch, wordSearch } from "./kb_find.ts";
import { runKnowledge, type RunResult, saveCard } from "./kb_learn.ts";
import { archivePhotos, downloadFile, MAX_PHOTOS, sendPhotos } from "./media.ts";
import { esc, faNum, tehranTime } from "./text.ts";
import { background } from "./background.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
const cut = (s: unknown, n: number) => {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n).trimEnd() + " …" : t;
};

const INTERVALS = [30, 60, 120, 240];
const IDLES = [0, 5, 10, 20, 30];
const CALLS = [10, 20, 40, 80, 150];
const next = (list: number[], cur: number) => list[(list.indexOf(cur) + 1) % list.length] ?? list[0];
const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const IMPORT_DAYS = 120;

// ─── views ───────────────────────────────────────────────────────────────────────────
export function homeView(v: any) {
  const s = v.settings || {};
  const t = v.today || {};
  const top: any[] = v.top || [];
  const fromKb = Number(t.kb_direct || 0) + Number(t.kb_answer || 0) + Number(t.kb_cache || 0);
  const sem = v.semantic || {};
  const hist = v.history || {};
  const semLine = !sem.key
    ? "⏸ خاموش — برای روشن شدن، از پنل دستیار یک کلید Gemini اضافه کن (فعلاً جستجو با کلمه‌هاست)"
    : `✅ روشن (${faNum(sem.ready || 0)} از ${faNum(v.approved || 0)} کارت آماده)${
      sem.retry_at && Date.parse(sem.retry_at) > Date.parse(v.now || "") ? " · ⚠️ الان خطا داد، کمی بعد دوباره" : ""
    }`;
  const histLine = hist.done_at
    ? `\nپیام‌های قبلی گروه: ✅ ${tehranTime(hist.done_at)} به صف تحلیل اضافه شد`
    : Number(hist.available) > 0
    ? `\nپیام‌های قبلی گروه: ${faNum(hist.available)} پیام هنوز تحلیل نشده (دکمه‌ی 📜)`
    : "";
  const text = `📚 <b>دانشنامه‌ی گروه</b>
━━━━━━━━━━━━━━
یادگیری خودکار: ${s.enabled ? "✅ روشن" : "⏸ خاموش"}
گروه: ${s.chat ? esc(v.chat_title || String(s.chat)) : "— (از تنظیمات انتخاب کن)"}
کارت‌ها: ${faNum(v.approved || 0)} فعال · ${faNum(v.pending || 0)} منتظر تأیید
سوال‌های بی‌جواب: ${faNum(v.unanswered || 0)}
پیام‌های در صف تحلیل: ${faNum(v.inbox || 0)} · آخرین تحلیل: ${tehranTime(s.last_run)}${histLine}
🧠 جستجوی معنایی: ${semLine}
زمان‌بندی: هر ${faNum(s.interval)} دقیقه، وقتی ${faNum(s.idle)} دقیقه کسی از دستیار سوال نپرسیده
امروز: ${faNum(t.kb_calls || 0)} از ${faNum(s.calls)} تحلیل (~${faNum(t.kb_tokens || 0)} توکن) · ${
    faNum(t.kb_cards || 0)
  } کارت تازه
جواب از دانشنامه: ${faNum(fromKb)} · «نمی‌دونم»: ${faNum(t.kb_unknown || 0)}${
    top.length
      ? `\n\n🔥 پرکاربردترین‌ها:\n${top.map((c) => `• ${esc(cut(c.problem, 60))} (${faNum(c.hits)})`).join("\n")}`
      : ""
  }

<i>ادمین‌های گروه هم می‌تونن یاد بدن: روی پیام مشکل ریپلای کنن و بنویسن «/learn راه‌حل» — پیامشون بی‌صدا پاک می‌شه.</i>`;
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [
        b(`📥 منتظر تأیید (${faNum(v.pending || 0)})`, "ai:kbr:0"),
        b(`❓ بی‌جواب‌ها (${faNum(v.unanswered || 0)})`, "ai:kbu:0"),
      ],
      [b("➕ آموزش دستی", "ai:kbadd"), b("🔎 جستجو", "ai:kbq")],
      [b("▶️ تحلیل همین الان", "ai:kbrun"), b("⚙️ تنظیمات", "ai:kbs")],
      ...(!hist.done_at && Number(hist.available) > 0
        ? [[b(`📜 تحلیل پیام‌های قبلی (${faNum(hist.available)})`, "ai:kbh")]]
        : []),
      [b("📦 وارد کردن تاریخچه", "ai:kbimp"), b("« پنل دستیار", "ai:p")],
    ]),
  };
}

const SOURCES: Record<string, string> = {
  auto: "یادگیری خودکار",
  admin: "آموزش ادمین",
  import: "تاریخچه",
  reply: "✍️ جواب ادمین تو گروه",
};

/** One card. `offset` set = review mode (pending queue). */
export function cardView(c: any, note = "", offset?: number) {
  const photos: Photo[] = c.photos || [];
  const status = c.status === "approved" ? "✅ فعال" : c.status === "pending" ? "⏳ منتظر تأیید" : "🗑 ردشده";
  const text = `${note ? `${note}\n\n` : ""}🗂 <b>کارت #${faNum(c.id)}</b> · ${esc(c.category || "سایر")} · ${status}
━━━━━━━━━━━━━━
❓ <b>مشکل:</b> ${esc(cut(c.problem, 400))}

💡 <b>راه‌حل:</b> ${esc(cut(c.solution, 2000))}

${photos.length ? `📷 ${faNum(photos.length)} عکس · ` : ""}${SOURCES[c.source] || c.source}${
    c.source === "auto" ? ` (اطمینان ${faNum(c.confidence)}٪)` : ""
  } · دیده‌شده ${faNum(c.seen || 1)} بار · استفاده ${faNum(c.hits || 0)} · 👍${faNum(c.up || 0)} 👎${
    faNum(c.down || 0)
  }`;
  const id = c.id;
  const rows: Button[][] = [];
  if (c.status !== "approved") {
    rows.push([b("✅ تأیید", `ai:kbok:${id}:${offset ?? 0}`), b("🗑 رد", `ai:kbno:${id}:${offset ?? 0}`)]);
  }
  rows.push([b("✏️ مشکل", `ai:kbeq:${id}`), b("✏️ راه‌حل", `ai:kbea:${id}`)]);
  const media: Button[] = [];
  if (photos.length) media.push(b("📷 دیدن عکس‌ها", `ai:kbph:${id}`));
  if (photos.length < MAX_PHOTOS) media.push(b("➕ عکس", `ai:kbpa:${id}`));
  rows.push(media);
  if (offset !== undefined) rows.push([b("⏭ بعدی", `ai:kbr:${offset + 1}`), b("« دانشنامه", "ai:kb")]);
  else rows.push([...(c.status === "approved" ? [b("🗑 حذف", `ai:kbd:${id}`)] : []), b("« دانشنامه", "ai:kb")]);
  return { text: text.slice(0, 4000), ...HTML, reply_markup: kb(rows) };
}

function unansweredView(r: any, offset: number) {
  const items: any[] = r?.items || [];
  const total = Number(r?.total || 0);
  const text = !items.length
    ? "❓ <b>سوال‌های بی‌جواب</b>\n\nفعلاً سوالی نیست که جوابش رو ندونم 🎉"
    : `❓ <b>سوال‌های بی‌جواب</b> (${
      faNum(total)
    })\nسوال‌هایی که تو گروه پرسیدن و بلد نبودم. روی ✍️ بزن و جوابش رو بنویس تا یاد بگیرم.\n\n` +
      items.map((u, i) =>
        `${faNum(offset + i + 1)}. ${esc(cut(u.question, 160))}${u.asks > 1 ? ` (${faNum(u.asks)} بار)` : ""}`
      ).join("\n");
  const rows: Button[][] = items.map((u, i) => [
    b(`✍️ جواب ${faNum(offset + i + 1)}`, `ai:kbua:${u.id}`),
    b("✖️ بی‌خیال", `ai:kbux:${u.id}:${offset}`),
  ]);
  const nav: Button[] = [];
  if (offset > 0) nav.push(b("« قبلی", `ai:kbu:${Math.max(0, offset - 5)}`));
  if (offset + items.length < total) nav.push(b("بعدی »", `ai:kbu:${offset + 5}`));
  if (nav.length) rows.push(nav);
  rows.push([b("« دانشنامه", "ai:kb")]);
  return { text, ...HTML, reply_markup: kb(rows) };
}

async function settingsView() {
  const v = await rpc("kb_view");
  const s = v?.settings || {};
  const text = `⚙️ <b>تنظیمات دانشنامه</b>

• یادگیری خودکار: ${s.enabled ? "روشن" : "خاموش"}
• گروه: ${s.chat ? esc(v.chat_title || String(s.chat)) : "—"}
• تحلیل هر ${faNum(s.interval)} دقیقه، فقط وقتی ${
    faNum(s.idle)
  } دقیقه کسی از دستیار سوال نپرسیده (اگه سه برابرِ این زمان بگذره، به‌هرحال انجام می‌شه)
• سقف تحلیل روزانه: ${faNum(s.calls)} درخواست هوش مصنوعی (جدا از سهمیه‌ی سوال کاربرها؛ فقط وقتی کلید آزاد هست)
• تأیید خودکار: ${
    s.auto
      ? "روشن — راه‌حل‌های خیلی مطمئن که پرسنده یا ادمین تأییدشون کرده، مستقیم فعال می‌شن"
      : "خاموش — همه‌ی کارت‌ها منتظر تأیید تو می‌مونن"
  }

پیام‌های خام حداکثر ۴۸ ساعت بعد از تحلیل پاک می‌شن؛ کارت‌ها بدون اسم و آیدی‌ان.`;
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b(s.enabled ? "⏸ خاموش کردن یادگیری" : "▶️ روشن کردن یادگیری", "ai:kbse")],
      [
        b(`⏱ هر ${faNum(s.interval)} دقیقه`, `ai:kbsi:${next(INTERVALS, s.interval)}`),
        b(
          `💤 بیکاری ${faNum(s.idle)} دقیقه`,
          `ai:kbsd:${next(IDLES, s.idle)}`,
        ),
      ],
      [
        b(`🔢 سقف روزانه ${faNum(s.calls)}`, `ai:kbsc:${next(CALLS, s.calls)}`),
        b(
          s.auto ? "🤖 تأیید خودکار: روشن" : "🤖 تأیید خودکار: خاموش",
          "ai:kbsa",
        ),
      ],
      [b("👥 انتخاب گروه", "ai:kbsg")],
      [b("« دانشنامه", "ai:kb")],
    ]),
  };
}

const runText = (r: RunResult) =>
  !r.ran
    ? "⏸ الان چیزی برای تحلیل نیست (یا کلید آزاد / سقف امروز تموم شده). پیام‌ها ۱۰ دقیقه بعد از ارسال آماده‌ی تحلیل می‌شن."
    : `✅ تحلیل انجام شد: ${faNum(r.messages || 0)} پیام، ${faNum(r.candidates || 0)} گفتگوی سوال‌وجواب، ${
      faNum(r.calls || 0)
    } درخواست هوش مصنوعی (~${faNum(r.tokens || 0)} توکن).\n` +
      `کارت تازه: ${faNum(r.approved || 0)} فعال، ${faNum(r.pending || 0)} منتظر تأیید، ${
        faNum(r.merged || 0)
      } تکراری (ادغام شد)` +
      (r.left ? `\n${faNum(r.left)} بخش دیگه برای دفعه‌ی بعد موند.` : "");

const PROMPTS: Record<string, string> = {
  kb_add_q: "➕ <b>آموزش دستی</b>\n\nمشکل یا سوال رو بنویس (مثلاً «Content Manager باز نمی‌شه»).",
  kb_search: "🔎 چی رو تو دانشنامه پیدا کنم؟ چند کلمه بنویس.",
  kb_import: "📦 <b>وارد کردن تاریخچه‌ی گروه</b>\n\n" +
    "۱. تو Telegram Desktop گروه رو باز کن ← ⋮ ← Export chat history\n" +
    "۲. تیک عکس‌ها و فایل‌ها رو بردار، فرمت رو <b>Machine-readable JSON</b> بذار و Export بزن\n" +
    "۳. فایل <code>result.json</code> رو همین‌جا بفرست (حداکثر ۲۰ مگابایت)\n\n" +
    `پیام‌های ${faNum(IMPORT_DAYS)} روز اخیر وارد صف تحلیل می‌شن و کم‌کم (با همون سقف روزانه) تبدیل به کارت می‌شن.`,
};

const cancelKb = kb([[b("✖️ انصراف", "ai:kbx")]]);

// ─── callbacks ("ai:kb…") ────────────────────────────────────────────────────────────
export async function kbCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action, arg = "", arg2 = ""] = parts;
  const id = Number(arg);
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const home = async () => edit(homeView(await rpc("kb_view")));
  const review = async (offset: number, note = "") => {
    const r = await rpc("kb_pending", { p_offset: offset });
    if (r?.card) {
      return edit(cardView(r.card, note || `📥 منتظر تأیید: ${faNum(offset + 1)} از ${faNum(r.total)}`, offset));
    }
    if (offset > 0 && Number(r?.total) > 0) return review(0, note);
    return edit({
      text: `${note ? `${note}\n\n` : ""}📥 کارتی منتظر تأیید نیست 🎉`,
      reply_markup: kb([[b("« دانشنامه", "ai:kb")]]),
    });
  };
  const ask = async (state: string, data: Record<string, unknown> | null, text: string) => {
    await rpc("session_put", { p_user: q.from.id, p_state: state, p_data: data });
    await answerCallback(q);
    return tg("sendMessage", { chat_id: msg.chat.id, text, ...HTML, reply_markup: cancelKb });
  };

  switch (action) {
    case "kb":
      await answerCallback(q);
      return home();
    case "kbr":
      await answerCallback(q);
      return review(Math.max(0, id || 0));
    case "kbok":
    case "kbno": {
      const approve = action === "kbok";
      const c = await rpc("kb_card_update", { p_id: id, p_status: approve ? "approved" : "rejected" });
      if (approve && c?.photos?.length) await archivePhotos(id, c.photos);
      await answerCallback(q, approve ? "✅ فعال شد" : "🗑 رد شد");
      return review(Math.max(0, Number(arg2) || 0));
    }
    case "kbc": {
      await answerCallback(q);
      const c = await rpc("kb_card_get", { p_id: id });
      return c ? edit(cardView(c)) : home();
    }
    case "kbeq":
      return ask("kb_edit_q", { id }, "✏️ متن تازه‌ی <b>مشکل</b> رو بنویس:");
    case "kbea":
      return ask("kb_edit_a", { id }, "✏️ متن تازه‌ی <b>راه‌حل</b> رو بنویس:");
    case "kbpa":
      return ask("kb_photo", { id }, `📷 عکس(ها) رو بفرست (حداکثر ${faNum(MAX_PHOTOS)} عکس برای هر کارت).`);
    case "kbph": {
      await answerCallback(q);
      const c = await rpc("kb_card_get", { p_id: id });
      const n = c ? await sendPhotos(id, c.photos || [], { chat_id: msg.chat.id }, 0) : 0;
      if (!n) await tgQuiet("sendMessage", { chat_id: msg.chat.id, text: "⚠️ عکس‌های این کارت دیگه در دسترس نیستن." });
      return;
    }
    case "kbd":
      await answerCallback(q);
      return edit({
        text: `🗑 کارت #${faNum(id)} حذف بشه؟`,
        reply_markup: kb([[b("✅ بله، حذف کن", `ai:kbdy:${id}`), b("✖️ نه", `ai:kbc:${id}`)]]),
      });
    case "kbdy":
      await rpc("kb_card_delete", { p_id: id });
      await answerCallback(q, "حذف شد");
      return home();
    case "kbu":
      await answerCallback(q);
      return edit(
        unansweredView(await rpc("kb_unanswered_list", { p_offset: Math.max(0, id || 0) }), Math.max(0, id || 0)),
      );
    case "kbua": {
      const u = await rpc("kb_unanswered_get", { p_id: id });
      if (!u) {
        await answerCallback(q, "این سوال دیگه تو لیست نیست");
        return edit(unansweredView(await rpc("kb_unanswered_list", { p_offset: 0 }), 0));
      }
      return ask(
        "kb_answer",
        { uid: id },
        `✍️ جواب این سوال رو بنویس (می‌تونی عکس با کپشن هم بفرستی):\n\n❓ ${esc(u.question)}`,
      );
    }
    case "kbux": {
      await rpc("kb_unanswered_drop", { p_id: id });
      await answerCallback(q, "از لیست برداشته شد");
      const off = Math.max(0, Number(arg2) || 0);
      return edit(unansweredView(await rpc("kb_unanswered_list", { p_offset: off }), off));
    }
    case "kbadd":
      return ask("kb_add_q", null, PROMPTS.kb_add_q);
    case "kbq":
      return ask("kb_search", null, PROMPTS.kb_search);
    case "kbimp":
      return ask("kb_import", null, PROMPTS.kb_import);
    case "kbx":
      await rpc("session_clear", { p_user: q.from.id }).catch(() => null);
      await answerCallback(q, "لغو شد");
      return home();
    case "kbrun": {
      await answerCallback(q, "در حال تحلیل… نتیجه رو همین‌جا می‌فرستم.");
      const chat = msg.chat.id;
      await background(async () => {
        const r = await runKnowledge(true);
        await tg("sendMessage", {
          chat_id: chat,
          text: runText(r),
          reply_markup: kb([[b("📥 منتظر تأیید", "ai:kbr:0"), b("« دانشنامه", "ai:kb")]]),
        });
      });
      return;
    }
    case "kbh": {
      await answerCallback(q);
      const v = await rpc("kb_view");
      const n = Number(v?.history?.available || 0);
      if (!n) return home();
      return edit({
        text: `📜 <b>تحلیل پیام‌های قبلی گروه</b>\n\n` +
          `${faNum(n)} پیام از قبل از شروع یادگیری، تو آمار ربات هست. با این دکمه همه‌شون یک‌بار وارد صف تحلیل می‌شن ` +
          `و هوش مصنوعی سوال‌وجواب‌هاشون رو جدا می‌کنه و کارت می‌سازه.\n\n` +
          `• گپ و شوخی بدون هوش مصنوعی کنار گذاشته می‌شه؛ فقط گفتگوهای سوال‌وجواب تحلیل می‌شن.\n` +
          `• هر چند دقیقه یه بخش (فقط وقتی کسی از دستیار سوال نمی‌پرسه)، با همون سقف روزانه‌ی ${
            faNum(v?.settings?.calls || 0)
          } درخواست.\n` +
          `• این پیام‌ها ریپلای و عکس ندارن، پس کارت‌هاشون فقط متن دارن.\n` +
          `• فقط یک بار برای هر گروه انجام می‌شه.`,
        ...HTML,
        reply_markup: kb([[b("✅ شروع کن", "ai:kbhy"), b("« دانشنامه", "ai:kb")]]),
      });
    }
    case "kbhy": {
      const r = await rpc("kb_history_import");
      if (!r?.ok) {
        await answerCallback(q, r?.reason === "done" ? "قبلاً انجام شده" : "الان ممکن نیست");
        return home();
      }
      await answerCallback(q, `${faNum(r.added || 0)} پیام وارد صف شد`);
      const chat = msg.chat.id;
      await edit({
        text: `✅ ${faNum(r.added || 0)} پیام قبلی وارد صف تحلیل شد.\n` +
          "اولین بخش همین الان تحلیل می‌شه و بقیه خودکار هر چند دقیقه یک بار؛ نتیجه‌ها تو «منتظر تأیید» و آمار دانشنامه دیده می‌شن.",
        reply_markup: kb([[b("« دانشنامه", "ai:kb")]]),
      });
      await background(async () => {
        const res = await runKnowledge(true);
        if (res.ran) await tgQuiet("sendMessage", { chat_id: chat, text: runText(res) });
      });
      return;
    }
    case "kbs":
      await answerCallback(q);
      return edit(await settingsView());
    case "kbse":
    case "kbsa": {
      const s = (await rpc("kb_view"))?.settings || {};
      await rpc("kb_settings_update", action === "kbse" ? { p_enabled: !s.enabled } : { p_auto: !s.auto });
      await answerCallback(q);
      return edit(await settingsView());
    }
    case "kbsi":
    case "kbsd":
    case "kbsc": {
      const param = action === "kbsi" ? "p_interval" : action === "kbsd" ? "p_idle" : "p_calls";
      await rpc("kb_settings_update", { [param]: id });
      await answerCallback(q);
      return edit(await settingsView());
    }
    case "kbsg": {
      await answerCallback(q);
      const groups: any[] = (await rpc("kb_groups")) || [];
      return edit({
        text: groups.length ? "👥 دانشنامه از کدوم گروه یاد بگیره؟" : "هنوز گروهی پیدا نشده.",
        reply_markup: kb([
          ...groups.map((
            g,
          ) => [b(`${cut(g.title || g.chat_id, 40)} (${faNum(g.messages)} پیام)`, `ai:kbsgc:${g.chat_id}`)]),
          [b("« تنظیمات", "ai:kbs")],
        ]),
      });
    }
    case "kbsgc":
      if (id < 0) await rpc("kb_settings_update", { p_chat: id });
      await answerCallback(q, "گروه انتخاب شد");
      return edit(await settingsView());
    default:
      return answerCallback(q);
  }
}

// ─── private messages during a knowledge session ─────────────────────────────────────
export async function kbSessionMessage(m: any, session: any): Promise<boolean> {
  const chat = m.chat.id, user = m.from.id;
  const data = session.data || {};
  const text = textOf(m);
  const photo = photoOf(m);
  const reply = (payload: Record<string, unknown>) => tg("sendMessage", { chat_id: chat, ...HTML, ...payload });
  const showCard = async (id: number, note: string) => {
    await rpc("session_clear", { p_user: user }).catch(() => null);
    const c = await rpc("kb_card_get", { p_id: id });
    return c ? reply(cardView(c, note)) : reply({ text: note });
  };
  /** False (and a hint) when the admin's text is too short. */
  const needText = async (min = 4) => {
    if (text.length >= min) return true;
    await reply({ text: "متن کوتاهه؛ کامل‌تر بنویس.", reply_markup: cancelKb });
    return false;
  };
  const gone = async (note: string) => {
    await rpc("session_clear", { p_user: user }).catch(() => null);
    await reply({ text: note });
    return true;
  };
  const v = () => rpc("kb_view");

  switch (session.state) {
    case "kb_add_q":
      if (!(await needText(6))) return true;
      await rpc("session_put", { p_user: user, p_state: "kb_add_a", p_data: { q: text.slice(0, 400) } });
      await reply({
        text: "حالا <b>راه‌حل</b> رو بنویس (می‌تونی عکس با کپشن هم بفرستی؛ عکس‌های بیشتر رو بعداً از روی کارت اضافه کن).",
        reply_markup: cancelKb,
      });
      return true;
    case "kb_add_a":
    case "kb_answer": {
      if (!text && !photo) return !(await needText());
      if (!photo && isNonSolution(text)) {
        await reply({ text: NOT_A_SOLUTION.split("\n")[0] + "\nخود راه‌حل رو بنویس.", reply_markup: cancelKb });
        return true;
      }
      let problem = String(data.q || "");
      if (session.state === "kb_answer") {
        const u = await rpc("kb_unanswered_get", { p_id: Number(data.uid) });
        problem = String(u?.question || "");
      }
      if (!problem) return gone("⚠️ سوال پیدا نشد؛ از اول امتحان کن.");
      const saved = await saveCard({
        chat: (await v())?.settings?.chat ?? null,
        problem,
        solution: text || "عکس زیر رو ببین 👇",
        photos: photo ? [photo] : [],
        source: "admin",
        status: "approved",
        confidence: 100,
        by: user,
      });
      if (session.state === "kb_answer") await rpc("kb_unanswered_drop", { p_id: Number(data.uid) }).catch(() => null);
      if (!saved) {
        await reply({ text: "⚠️ نتونستم ذخیره کنم؛ دوباره امتحان کن." });
        return true;
      }
      await showCard(saved.id, "✅ یاد گرفتم! از این به بعد این سوال رو جواب می‌دم.");
      return true;
    }
    case "kb_edit_q":
    case "kb_edit_a": {
      if (!(await needText(4))) return true;
      const c = await rpc("kb_card_get", { p_id: Number(data.id) });
      if (!c) return gone("کارت پیدا نشد.");
      const isQ = session.state === "kb_edit_q";
      if (!isQ && isNonSolution(text)) {
        await reply({ text: NOT_A_SOLUTION.split("\n")[0] + "\nخود راه‌حل رو بنویس.", reply_markup: cancelKb });
        return true;
      }
      await rpc("kb_card_update", {
        p_id: c.id,
        ...(isQ ? { p_problem: text, p_terms_a: termsOf(text, c.keywords || "") } : {
          p_solution: text,
          p_terms_b: termsOf(text),
        }),
        ...(data.approve ? { p_status: "approved" } : {}),
      });
      if (data.approve && c.photos?.length) await archivePhotos(c.id, c.photos);
      await showCard(c.id, data.approve ? "✅ کارت فعال شد." : "✏️ ذخیره شد.");
      return true;
    }
    case "kb_photo": {
      const c = await rpc("kb_card_get", { p_id: Number(data.id) });
      if (!c) return gone("کارت پیدا نشد.");
      if (!photo) {
        await reply({ text: "عکس بفرست، یا «تمام» رو بزن.", reply_markup: kb([[b("✅ تمام", `ai:kbc:${c.id}`)]]) });
        return true;
      }
      const photos: Photo[] = [...(c.photos || []), photo].slice(0, MAX_PHOTOS);
      await rpc("kb_card_update", { p_id: c.id, p_photos: photos });
      if (c.status === "approved") await archivePhotos(c.id, photos);
      if (photos.length >= MAX_PHOTOS) {
        await showCard(c.id, "📷 عکس‌ها ذخیره شد.");
        return true;
      }
      await reply({
        text: `📷 عکس اضافه شد (${faNum(photos.length)} از ${faNum(MAX_PHOTOS)}). عکس بعدی رو بفرست یا «تمام» رو بزن.`,
        reply_markup: kb([[b("✅ تمام", `ai:kbc:${c.id}`)]]),
      });
      return true;
    }
    case "kb_search": {
      if (!(await needText(2))) return true;
      await rpc("session_clear", { p_user: user }).catch(() => null);
      const [byMeaning, byWords] = await Promise.all([
        meaningSearch(text, "any", 6, 0.55),
        wordSearch(text, "any", 8),
      ]);
      const items: any[] = [];
      for (const c of [...(byMeaning || []), ...byWords.cards]) {
        if (items.length < 8 && !items.some((x) => x.id === c.id)) items.push(c);
      }
      await reply({
        text: items.length
          ? `🔎 نتیجه‌ها برای «${esc(cut(text, 50))}»:`
          : `🔎 چیزی برای «${esc(cut(text, 50))}» پیدا نشد.`,
        reply_markup: kb([
          ...items.map((c) => [b(`${c.status === "approved" ? "✅" : "⏳"} ${cut(c.problem, 50)}`, `ai:kbc:${c.id}`)]),
          [b("🔎 جستجوی دوباره", "ai:kbq"), b("« دانشنامه", "ai:kb")],
        ]),
      });
      return true;
    }
    case "kb_import":
      await importHistory(m);
      return true;
    default:
      return false;
  }
}

// ─── history import ──────────────────────────────────────────────────────────────────
const flatten = (t: unknown): string =>
  typeof t === "string"
    ? t
    : Array.isArray(t)
    ? t.map((x) => (typeof x === "string" ? x : String((x as any)?.text ?? ""))).join("")
    : "";

export interface ImportRow {
  message_id: number;
  user_id: number | null;
  reply_to: number | null;
  body: string;
  sent_at: string;
  photo: boolean;
}

/** Telegram Desktop "result.json" → inbox rows (recent, non-bot, non-command messages). */
export function exportRows(data: any, now = Date.now(), days = IMPORT_DAYS, botId = BOT_ID): ImportRow[] {
  const since = now - days * 86_400_000;
  const out: ImportRow[] = [];
  for (const msg of Array.isArray(data?.messages) ? data.messages : []) {
    if (msg?.type !== "message" || !Number.isSafeInteger(Number(msg.id)) || Number(msg.id) <= 0) continue;
    const user = /^user(\d+)$/.exec(String(msg.from_id || ""))?.[1];
    const uid = user ? Number(user) : null;
    if (uid && uid === botId) continue;
    if (msg.via_bot) continue;
    const ts = msg.date_unixtime ? Number(msg.date_unixtime) * 1000 : Date.parse(String(msg.date || ""));
    if (!Number.isFinite(ts) || ts < since) continue;
    const body = flatten(msg.text).trim();
    const photo = !!msg.photo || String(msg.mime_type || "").startsWith("image/");
    if (body.startsWith("/") || (!photo && body.length < 2)) continue;
    out.push({
      message_id: Number(msg.id),
      user_id: uid,
      reply_to: Number.isSafeInteger(Number(msg.reply_to_message_id)) ? Number(msg.reply_to_message_id) : null,
      body: body.slice(0, 1200),
      sent_at: new Date(ts).toISOString(),
      photo,
    });
  }
  return out;
}

async function importHistory(m: any) {
  const chat = m.chat.id;
  const say = (text: string, extra: Record<string, unknown> = {}) =>
    tg("sendMessage", { chat_id: chat, text, ...extra });
  const doc = m.document;
  if (!doc || !/\.json$/i.test(String(doc.file_name || ""))) {
    await say("فایل result.json رو بفرست (یا «انصراف»).", { reply_markup: cancelKb });
    return;
  }
  if (Number(doc.file_size || 0) > IMPORT_MAX_BYTES) {
    await say("⚠️ فایل بزرگ‌تر از ۲۰ مگابایته (سقف تلگرام برای ربات‌ها). بازه‌ی کوتاه‌تری رو Export کن.", {
      reply_markup: cancelKb,
    });
    return;
  }
  const target = (await rpc("kb_view"))?.settings?.chat;
  if (!target) {
    await say("⚠️ اول از تنظیمات دانشنامه گروه رو انتخاب کن.");
    return;
  }
  await rpc("session_clear", { p_user: m.from.id }).catch(() => null);
  await say("⏳ در حال خوندن فایل…");
  const file = await downloadFile(doc.file_id, IMPORT_MAX_BYTES);
  let data: any = null;
  try {
    data = file ? JSON.parse(new TextDecoder().decode(file.bytes)) : null;
  } catch (_) { /* reported below */ }
  if (!data?.messages) {
    await say("⚠️ فایل خونده نشد؛ مطمئن شو فرمت Machine-readable JSON رو انتخاب کردی.");
    return;
  }
  const rows = exportRows(data);
  let added = 0;
  for (let i = 0; i < rows.length; i += 500) {
    added += Number(await rpc("kb_import", { p_chat: target, p_rows: rows.slice(i, i + 500) }).catch(() => 0)) || 0;
  }
  await say(
    `✅ ${faNum(added)} پیام از ${faNum(IMPORT_DAYS)} روز اخیر وارد صف تحلیل شد (${
      faNum(rows.length - added)
    } تکراری).\n` +
      "کم‌کم و با همون سقف روزانه تحلیل می‌شن؛ برای سرعت بیشتر «▶️ تحلیل همین الان» رو بزن. " +
      "عکس‌های فایل Export به ربات نمی‌رسن، پس کارت‌های این بخش فقط متن دارن.",
    { reply_markup: kb([[b("▶️ تحلیل همین الان", "ai:kbrun"), b("« دانشنامه", "ai:kb")]]) },
  );
}
