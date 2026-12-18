// «❓ بی‌جواب‌ها» — real questions nobody (and no card) could answer, for the bot admins.
//
// Stored with who asked, the message (link), the photo and what it shows, the question in one
// clean line (the triage AI writes it; otherwise the clean-up job below) and how many times it
// was asked. The same problem in other words is counted on the existing row (sameProblem), not
// added again.
//
// The admin opens one question as a card:
//   ✍️ جواب بده           write the answer → a knowledge card (approved) + optional 📣
//   🤖 پیش‌نویس جواب       the AI drafts an answer from the nearest cards and what it knows
//   📣 جواب تو گروه        the answer (the draft or what the admin types) as a reply to the asker's
//                         message in the group (the asker is tagged) + saved as a card
//   🚫 این مشکل نبود       removed and remembered as a "not a problem" example for the triage
//   🗑 بی‌خیال              removed
// The old rows (before this version) are cleaned once by the AI (runUnansweredClean): junk is
// dropped, real questions are rewritten as one line.
import { answerCallback, notifyAdmins, rpc, sendGroup, tg, tgQuiet } from "./clients.ts";
import { ANSWER_KEEP_MIN } from "./config.ts";
import { type Card, CARD_CHARS, KB_TOPIC, kbWords, sameProblem, worthUnanswered } from "./kb.ts";
import { meaningSearch, wordSearch } from "./kb_find.ts";
import { jsonOf } from "./kb_judge.ts";
import { saveCard } from "./kb_learn.ts";
import { messageLink } from "./auto_signal.ts";
import { complete } from "./pool.ts";
import { clip, esc, faNum, normalizeQuestion, sha256Hex, tehranTime } from "./text.ts";
import { addExample } from "./triage.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
const oneLine = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

export const UN_PAGE = 6;

// ─── adding ──────────────────────────────────────────────────────────────────────────
export interface UnansweredNote {
  /** What the member wrote (with the photo's description, if any). */
  question: string;
  chat: number;
  message?: number | null;
  user?: number | null;
  name?: string | null;
  photo?: string | null;
  photoNote?: string | null;
  /** The question in one clean line (the triage AI); without it the clean-up job writes one. */
  clean?: string | null;
}

let recentCache: { at: number; items: { id: number; question: string }[] } | null = null;
export const resetUnansweredCache = () => (recentCache = null);

async function recent(): Promise<{ id: number; question: string }[]> {
  if (recentCache && Date.now() - recentCache.at < 60_000) return recentCache.items;
  const items = (await rpc("kb_unanswered_recent", { p_limit: 80 }).catch(() => null)) || [];
  recentCache = { at: Date.now(), items };
  return items;
}

/** A real question → the list (the same problem again only counts). Returns the row id. */
export async function noteUnanswered(n: UnansweredNote): Promise<number | null> {
  const raw = oneLine(n.question);
  const clean = oneLine(n.clean);
  const line = clean || raw;
  if (!worthUnanswered(line) && !(clean && kbWords(clean).length >= 2)) return null;
  const same = (await recent()).find((r) => sameProblem(line, r.question) || sameProblem(raw, r.question));
  if (same) {
    await rpc("kb_unanswered_bump", {
      p_id: same.id,
      p_chat: n.chat,
      p_message: n.message ?? null,
      p_user: n.user ?? null,
      p_name: n.name ? clip(n.name, 80) : null,
    }).catch(() => null);
    return Number(same.id);
  }
  const hash = await sha256Hex(`unanswered|${normalizeQuestion(line)}`);
  const id = await rpc("kb_unanswered_add", {
    p_hash: hash,
    p_question: clip(line, 300),
    p_chat: n.chat,
    p_message: n.message ?? null,
    p_user: n.user ?? null,
    p_name: n.name ? clip(n.name, 80) : null,
    p_raw: clip(raw, 1500),
    p_photo: n.photo ?? null,
    p_photo_note: n.photoNote ? clip(oneLine(n.photoNote), 400) : null,
    p_clean: !!clean,
  }).catch(() => null);
  recentCache = null;
  return id ? Number(id) : null;
}

// ─── views ───────────────────────────────────────────────────────────────────────────
const ago = (iso: unknown) => {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(String(iso || ""))) / 60_000));
  if (!Number.isFinite(min)) return "";
  if (min < 60) return `${faNum(min)} دقیقه پیش`;
  if (min < 48 * 60) return `${faNum(Math.round(min / 60))} ساعت پیش`;
  return `${faNum(Math.round(min / 1440))} روز پیش`;
};

export function unansweredList(r: any, offset: number) {
  const items: any[] = r?.items || [];
  const total = Number(r?.total || 0);
  const dirty = Number(r?.dirty || 0);
  const text = !items.length
    ? "❓ <b>سوال‌های بی‌جواب</b>\n\nفعلاً سوالی نیست که جوابش رو ندونم 🎉"
    : `❓ <b>سوال‌های بی‌جواب</b> (${faNum(total)})\n` +
      `سوال‌های واقعی‌ای که تو گروه پرسیدن و جوابش تو دانشنامه نبود. روی شماره بزن تا کاملش رو ببینی، جواب بدی یا پیش‌نویس بگیری.` +
      (dirty ? `\n🧹 ${faNum(dirty)} مورد قدیمی در حال مرتب شدن با هوش مصنوعیه.` : "") +
      "\n\n" +
      items.map((u, i) =>
        `<b>${faNum(offset + i + 1)}.</b> ${esc(clip(oneLine(u.question), 110))}` +
        `\n    ${u.user_name ? `👤 ${esc(clip(u.user_name, 24))} · ` : ""}🕒 ${ago(u.last_at)}${
          u.asks > 1 ? ` · 🔁 ${faNum(u.asks)} بار` : ""
        }${u.photo ? " · 📷" : ""}${u.draft ? " · 🤖 پیش‌نویس داره" : ""}`
      ).join("\n");
  const rows: Button[][] = [];
  for (let i = 0; i < items.length; i += 3) {
    rows.push(items.slice(i, i + 3).map((u, j) => b(`🔎 ${faNum(offset + i + j + 1)}`, `ai:un:c:${u.id}`)));
  }
  const nav: Button[] = [];
  if (offset > 0) nav.push(b("« قبلی", `ai:un:l:${Math.max(0, offset - UN_PAGE)}`));
  if (offset + items.length < total) nav.push(b("بعدی »", `ai:un:l:${offset + UN_PAGE}`));
  if (nav.length) rows.push(nav);
  rows.push([b("« دانشنامه", "ai:kb")]);
  return { text, ...HTML, reply_markup: kb(rows) };
}

export function unansweredCard(u: any, note = "") {
  const link = u.message_id ? messageLink(Number(u.chat_id), Number(u.message_id)) : "";
  const raw = oneLine(u.raw);
  const text =
    `${note ? `${note}\n\n` : ""}❓ <b>سوال بی‌جواب</b> · ${faNum(Number(u.position || 0) + 1)} از ${
      faNum(u.total || 1)
    }\n\n<b>${esc(clip(oneLine(u.question), 300))}</b>\n` +
    (raw && normalizeQuestion(raw) !== normalizeQuestion(u.question) ? `\n💬 متن اصلی: «${esc(clip(raw, 500))}»` : "") +
    (u.photo_note ? `\n📷 عکس: ${esc(clip(oneLine(u.photo_note), 200))}` : "") +
    `\n\n👤 ${u.user_name ? esc(clip(u.user_name, 40)) : "—"}${u.user_id ? ` <code>${u.user_id}</code>` : ""}` +
    `\n🕒 ${tehranTime(u.last_at)} (${ago(u.last_at)})${u.asks > 1 ? ` · 🔁 ${faNum(u.asks)} بار پرسیده شده` : ""}` +
    (link ? `\n🔗 <a href="${link}">رفتن به پیام تو گروه</a>` : "") +
    (u.draft ? `\n\n🤖 <b>پیش‌نویس جواب:</b>\n${esc(clip(u.draft, 1200))}` : "");
  const id = Number(u.id);
  const pos = Number(u.position || 0);
  const rows: Button[][] = [
    [b("✍️ جواب بده", `ai:kbua:${id}`), b(u.draft ? "🔁 پیش‌نویس تازه" : "🤖 پیش‌نویس جواب", `ai:un:d:${id}`)],
  ];
  if (u.message_id) {
    rows.push(
      u.draft
        ? [b("📣 همین پیش‌نویس تو گروه", `ai:un:s:${id}`), b("📣 جواب خودم تو گروه", `ai:un:p:${id}`)]
        : [b("📣 جواب تو گروه", `ai:un:p:${id}`)],
    );
  }
  rows.push([b("🚫 این مشکل نبود", `ai:un:n:${id}`), b("🗑 بی‌خیال", `ai:un:x:${id}`)]);
  if (u.photo_file) rows.push([b("📷 دیدن عکس", `ai:un:f:${id}`)]);
  const nav: Button[] = [];
  if (pos + 1 < Number(u.total || 0)) nav.push(b("⏭ بعدی", `ai:un:o:${pos + 1}`));
  nav.push(b("« لیست", `ai:un:l:${Math.floor(pos / UN_PAGE) * UN_PAGE}`));
  rows.push(nav);
  return { text: clip(text, 4000), ...HTML, reply_markup: kb(rows) };
}

// ─── the AI draft ────────────────────────────────────────────────────────────────────
export function draftMessages(u: any, cards: Card[]) {
  const list = cards.map((c, i) => `[${i + 1}] مشکل: ${clip(c.problem, 300)}\nراه‌حل: ${clip(c.solution, CARD_CHARS)}`)
    .join("\n\n");
  return [
    {
      role: "system" as const,
      content: `تو دستیار ادمین یه گروه تلگرامی فارسی درباره‌ی ${KB_TOPIC} هستی.
یه عضو سوال زیر رو پرسیده و کسی جواب نداده. برای ادمین یه «پیش‌نویس جواب» بنویس که اگه درست بود همونو تو گروه بفرسته.
- اول از کارت‌های دانشنامه (تجربه‌ی واقعی گروه) استفاده کن؛ اگه کافی نبود از دانسته‌های مطمئن خودت درباره‌ی بازی، ولی چیزی که مطمئن نیستی رو ننویس.
- دوستانه، کوتاه، قدم‌به‌قدم (حداکثر ۶ قدم)، متن ساده بدون مارک‌داون، فارسی محاوره‌ی مودب.
- اگه سوال گنگه، به‌جای جواب یه سوال روشن‌کننده‌ی کوتاه بنویس (مثلاً «کارت گرافیکت چیه؟ تو چه مپی این‌طوری می‌شه؟»).
- لینک یا عدد یا اسم تنظیماتی که نمی‌دونی رو از خودت نساز.`,
    },
    {
      role: "user" as const,
      content: `سوال: ${clip(oneLine(u.question), 400)}` +
        (u.raw ? `\nمتن اصلی: ${clip(oneLine(u.raw), 700)}` : "") +
        (u.photo_note ? `\nعکسی که فرستاده: ${clip(oneLine(u.photo_note), 300)}` : "") +
        (u.setup ? `\nسیستم پرسنده: ${clip(u.setup, 200)}` : "") +
        (list ? `\n\nکارت‌های نزدیک دانشنامه:\n${list}` : "\n\n(کارت نزدیکی تو دانشنامه نیست)"),
    },
  ];
}

async function makeDraft(u: any): Promise<string | null> {
  const q = [u.question, u.photo_note].filter(Boolean).join(" ");
  const [byMeaning, byWords] = await Promise.all([
    meaningSearch(q, "approved", 4, 0.55).catch(() => null),
    wordSearch(q).catch(() => ({ cards: [] as Card[] })),
  ]);
  const cards: Card[] = [...(byMeaning || [])];
  for (const c of (byWords?.cards || []) as Card[]) {
    if (cards.length < 4 && !cards.some((x) => x.id === c.id)) cards.push(c);
  }
  if (u.user_id) {
    const ins = await rpc("insight_get", { p_user: u.user_id }).catch(() => null);
    const s = ins?.setup || {};
    u.setup = [s.gpu, s.cpu, s.ram, s.wheel, s.csp && `CSP ${s.csp}`].filter(Boolean).join(" · ");
  }
  const r = await complete(draftMessages(u, cards), {
    maxTokens: 600,
    budgetMs: 25_000,
    callTimeoutMs: 15_000,
    attempts: 3,
    temperature: 0.3,
    tier: "mid",
  });
  return r.ok ? clip(r.text.trim(), 2000) : null;
}

// ─── posting the answer in the group ─────────────────────────────────────────────────
export function groupAnswerText(u: any, answer: string): string {
  const tag = u.user_id
    ? `<a href="tg://user?id=${Number(u.user_id)}">${esc(clip(u.user_name || "دوست عزیز", 40))}</a>`
    : "";
  return `${tag ? `${tag} ` : ""}💡 جواب سوالت:\n\n${esc(clip(answer, 3000))}\n\n✅ ادمین تأییدش کرده`;
}

/** The answer → a reply to the asker's message + an approved card; the row goes. */
export async function postAnswer(
  u: any,
  answer: string,
  by: number,
  save = true,
): Promise<{ ok: boolean; card?: number }> {
  let sent: any = null;
  try {
    sent = await sendGroup({
      chat_id: Number(u.chat_id),
      text: groupAnswerText(u, answer),
      ...HTML,
      ...(u.message_id
        ? { reply_parameters: { message_id: Number(u.message_id), allow_sending_without_reply: true } }
        : {}),
    }, ANSWER_KEEP_MIN * 4);
  } catch (_) {
    return { ok: false };
  }
  if (!sent?.message_id) return { ok: false };
  if (!save) return { ok: true };
  const saved = await saveCard({
    chat: Number(u.chat_id),
    problem: clip(oneLine(u.question), 400),
    solution: clip(answer, 2000),
    photos: [],
    source: "admin",
    status: "approved",
    confidence: 100,
    by,
  }).catch(() => null);
  await rpc("kb_unanswered_drop", { p_id: Number(u.id) }).catch(() => null);
  recentCache = null;
  return { ok: true, card: saved?.id };
}

// ─── callbacks «ai:un:*» (admins, private) ───────────────────────────────────────────
const cancelKb = kb([[b("✖️ انصراف", "ai:un:l:0")]]);

export async function unansweredCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action = "", arg = ""] = parts;
  const id = Number(arg);
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const list = async (offset: number) =>
    edit(unansweredList(await rpc("kb_unanswered_list", { p_offset: offset, p_limit: UN_PAGE }), offset));
  const card = async (uid: number, note = "") => {
    const u = await rpc("kb_unanswered_get", { p_id: uid }).catch(() => null);
    return u ? edit(unansweredCard(u, note)) : list(0);
  };
  const get = () => rpc("kb_unanswered_get", { p_id: id }).catch(() => null);

  switch (action) {
    case "l":
      await answerCallback(q);
      return list(Math.max(0, id || 0));
    case "c":
      await answerCallback(q);
      return card(id);
    case "o": {
      await answerCallback(q);
      const at = await rpc("kb_unanswered_at", { p_offset: Math.max(0, id || 0) }).catch(() => null);
      return at ? card(Number(at)) : list(0);
    }
    case "d": {
      const u = await get();
      if (!u) return answerCallback(q, "این سوال دیگه تو لیست نیست");
      await answerCallback(q, "🤖 دارم پیش‌نویس می‌نویسم…");
      const draft = await makeDraft(u);
      if (!draft) return card(id, "⚠️ الان هوش مصنوعی در دسترس نبود؛ کمی بعد دوباره بزن.");
      await rpc("kb_unanswered_draft", { p_id: id, p_draft: draft });
      return card(id, "🤖 پیش‌نویس آماده شد؛ اگه درسته «📣 همین پیش‌نویس تو گروه» رو بزن.");
    }
    case "s": {
      const u = await get();
      if (!u?.draft) return answerCallback(q, "پیش‌نویسی نیست");
      const r = await postAnswer(u, String(u.draft), q.from.id);
      await answerCallback(q, r.ok ? "📣 تو گروه فرستاده شد" : "نتونستم بفرستم", !r.ok);
      if (!r.ok) return;
      return edit({
        text: `📣 جواب تو گروه فرستاده شد و پرسنده تگ شد.${r.card ? `\n📚 کارت #${faNum(r.card)} هم ساخته شد.` : ""}`,
        ...HTML,
        reply_markup: kb([[b("❓ بقیه‌ی بی‌جواب‌ها", "ai:un:l:0")]]),
      });
    }
    case "p": {
      const u = await get();
      if (!u) return answerCallback(q, "این سوال دیگه تو لیست نیست");
      await rpc("session_put", { p_user: q.from.id, p_state: "un_reply", p_data: { uid: id } });
      await answerCallback(q);
      return tg("sendMessage", {
        chat_id: msg.chat.id,
        text:
          `📣 جوابت رو بنویس؛ به‌عنوان ریپلای روی پیام پرسنده تو گروه فرستاده می‌شه (پرسنده تگ می‌شه) و کارتش هم ساخته می‌شه:\n\n❓ ${
            esc(clip(oneLine(u.question), 300))
          }`,
        ...HTML,
        reply_markup: cancelKb,
      });
    }
    case "n": {
      const u = await get();
      if (u) await addExample(String(u.raw || u.question), "not_problem", q.from.id);
      await rpc("kb_unanswered_drop", { p_id: id }).catch(() => null);
      recentCache = null;
      await answerCallback(q, "🚫 یادم موند؛ از این به بعد این‌جور پیام‌ها رو مشکل حساب نمی‌کنم.");
      return list(0);
    }
    case "x":
      await rpc("kb_unanswered_drop", { p_id: id }).catch(() => null);
      recentCache = null;
      await answerCallback(q, "از لیست برداشته شد");
      return list(0);
    case "f": {
      const u = await get();
      await answerCallback(q);
      if (!u?.photo_file) return;
      const ok = await tgQuiet("sendPhoto", {
        chat_id: msg.chat.id,
        photo: u.photo_file,
        caption: clip(u.question, 900),
      });
      if (!ok) await tgQuiet("sendMessage", { chat_id: msg.chat.id, text: "⚠️ عکس دیگه در دسترس نیست." });
      return;
    }
    case "g": {
      // after «✍️ جواب بده»: the saved card's solution posted in the group too
      const [, cardId, chat, message] = parts;
      const c = await rpc("kb_card_get", { p_id: Number(cardId) }).catch(() => null);
      if (!c) return answerCallback(q, "کارت پیدا نشد");
      const r = await postAnswer(
        { id: 0, chat_id: Number(chat), message_id: Number(message), question: c.problem, user_id: null },
        String(c.solution),
        q.from.id,
        false,
      ).catch(() => ({ ok: false }));
      await answerCallback(q, r.ok ? "📣 تو گروه فرستاده شد" : "نتونستم بفرستم", !r.ok);
      return;
    }
    default:
      return answerCallback(q);
  }
}

/** The admin's text during «📣 جواب تو گروه». */
export async function unSessionMessage(m: any, session: any): Promise<boolean> {
  const chat = m.chat.id, user = m.from.id;
  const text = String(m.text ?? m.caption ?? "").trim();
  if (session.state !== "un_reply") return false;
  if (text.length < 4) {
    await tg("sendMessage", { chat_id: chat, text: "متن کوتاهه؛ کامل‌تر بنویس.", reply_markup: cancelKb });
    return true;
  }
  const u = await rpc("kb_unanswered_get", { p_id: Number(session.data?.uid) }).catch(() => null);
  await rpc("session_clear", { p_user: user }).catch(() => null);
  if (!u) {
    await tg("sendMessage", { chat_id: chat, text: "⚠️ این سوال دیگه تو لیست نیست." });
    return true;
  }
  const r = await postAnswer(u, text, user);
  await tg("sendMessage", {
    chat_id: chat,
    text: r.ok
      ? `📣 جوابت تو گروه فرستاده شد و پرسنده تگ شد.${r.card ? `\n📚 کارت #${faNum(r.card)} هم ساخته شد.` : ""}`
      : "⚠️ نتونستم تو گروه بفرستم (شاید ربات دسترسی نداره).",
    ...HTML,
    reply_markup: kb([[b("❓ بقیه‌ی بی‌جواب‌ها", "ai:un:l:0")]]),
  });
  return true;
}

// ─── the one-time clean-up of old rows ───────────────────────────────────────────────
export const CLEAN_PROMPT = `تو دستیار ادمین یه گروه تلگرامی فارسی درباره‌ی ${KB_TOPIC} هستی.
یه لیست «سوال بی‌جواب» داری که ربات قبلاً با یه فیلتر ساده جمع کرده و خیلیاش آشغاله (گپ، شوخی، فحش، حرف با یه نفر دیگه، تعریف عکس).
برای هر مورد تصمیم بگیر:
- keep = true فقط اگه یه سوال یا مشکل واقعی فنی/آموزشی درباره‌ی بازی، مودها، سخت‌افزار، نصب یا ربات گروه باشه که ادمین باید جوابش رو بده.
- اگه keep: سوال رو تو «یک خط» روشن و کوتاه فارسی بازنویسی کن (حداکثر ۱۲۰ حرف، بدون اسم آدم‌ها، مثل «بعد از نصب CSP بازی موقع لود کرش می‌کنه»).
خروجی فقط JSON: {"items":[{"id":1,"keep":true,"q":"…"}]}`;

export async function runUnansweredClean(): Promise<{ kept: number; dropped: number }> {
  const items: any[] = (await rpc("kb_unanswered_dirty", { p_limit: 8 }).catch(() => [])) || [];
  if (!items.length) return { kept: 0, dropped: 0 };
  const r = await complete([
    { role: "system", content: CLEAN_PROMPT },
    {
      role: "user",
      content: JSON.stringify(items.map((x) => ({ id: Number(x.id), text: clip(oneLine(x.question), 400) }))),
    },
  ], { maxTokens: 900, budgetMs: 40_000, callTimeoutMs: 25_000, attempts: 3, raw: true, temperature: 0, tier: "bg" });
  if (!r.ok) return { kept: 0, dropped: 0 };
  const out: any[] = Array.isArray(jsonOf(r.text)?.items) ? jsonOf(r.text).items : [];
  let kept = 0, dropped = 0;
  for (const x of items) {
    const v = out.find((o) => Number(o?.id) === Number(x.id));
    if (!v) continue; // judged again next run
    const line = clip(oneLine(v.q), 300);
    if (v.keep === true && line.length >= 6) {
      await rpc("kb_unanswered_fix", { p_id: Number(x.id), p_question: line, p_photo_note: null }).catch(() => null);
      kept++;
    } else {
      await rpc("kb_unanswered_drop", { p_id: Number(x.id) }).catch(() => null);
      dropped++;
    }
  }
  recentCache = null;
  const left = await rpc("unanswered_dirty_due").catch(() => true);
  if (
    !left && (kept || dropped) && (await rpc("once_claim", { p_key: "unanswered_clean_report" }).catch(() => false))
  ) {
    const list = await rpc("kb_unanswered_list", { p_offset: 0, p_limit: 1 }).catch(() => null);
    await notifyAdmins(
      `🧹 <b>لیست «❓ بی‌جواب‌ها» مرتب شد</b>\nپیام‌های گپ و شوخی حذف شدن و سوال‌های واقعی تو یک خط بازنویسی شدن. الان ${
        faNum(list?.total || 0)
      } سوال واقعی مونده.`,
      kb([[b("❓ بی‌جواب‌ها", "ai:un:l:0")]]),
    );
  }
  return { kept, dropped };
}
