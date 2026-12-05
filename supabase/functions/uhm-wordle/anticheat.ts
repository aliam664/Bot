// Wordle anti-cheat (live v6). Detection lives in SQL (uhm_wd_ac_*); this module captures
// copy/paste traces on guesses, enforces bans, announces strikes and gives admins their tools
// (group commands, "wd:ac:*" buttons, private «اعتراض» appeals, daily shadow-mode report).
// Admins are exempt from detection.
import { enDigits, faNum, playerName } from "../_shared/text.ts";
import { HTML, isAdmin, queueDelete, quiet, rpc, say, tg } from "./clients.ts";
import { WORD_RE } from "./parse.ts";
import { clip, esc, norm, threadOf, Z } from "./text.ts";

export const INVIS = /[\u200b\u200e\u200f\u2060\ufeff\u00a0\u202a-\u202e\u2066-\u2069]/g;
const DIAC = /[\u064b-\u065f\u0670]/;
const FMT = new Set([
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "spoiler",
  "code",
  "pre",
  "blockquote",
  "expandable_blockquote",
]);
export function guessCandidate(m: any, text: string): { word: string; flags: Record<string, number> | null } | null {
  let t = String(text || "").trim();
  if (!t || t.length > 40 || t.includes("\n")) return null;
  const f: Record<string, number> = {};
  if ((m?.entities || []).some((e: any) => FMT.has(e?.type))) f.fmt = 1;
  if (t.match(INVIS)) {
    f.inv = 1;
    t = t.replace(INVIS, "").trim();
  }
  for (let pass = 0; pass < 2; pass++) {
    const li = t.match(/^(?:[0-9۰-۹]{1,2}\s*[.)\-–]|[-•*]\s)\s*/);
    if (li) {
      f.list = 1;
      t = t.slice(li[0].length).trim();
    }
    if (/^(?:\*\*|__|`)|(?:\*\*|__|`)$/.test(t)) {
      f.md = 1;
      t = t.replace(/^[*_`]+|[*_`]+$/g, "").trim();
    }
    if (/^["'«“”»]|["'«»“”]$/.test(t)) {
      f.quote = 1;
      t = t.replace(/^["'«“”»]+|["'«»“”]+$/g, "").trim();
    }
  }
  if (DIAC.test(t)) f.diac = 1;
  if (!WORD_RE.test(t)) return null;
  return { word: t, flags: Object.keys(f).length ? f : null };
}

const AC_CHANNEL: Record<string, string> = {
  ai: Z`الگوی حدس~های «کمک~گرفته» (سازگاری و سرعت غیرعادی / ردِ کپی)`,
  know: Z`حل~های بعید (کلمه~ی درست وقتی هنوز گزینه~های زیادی باقی بود)`,
  viabot: Z`فرستادن کلمه با ربات اینلاین`,
};
const adminCache = new Map<number, { at: number; ids: number[] }>();
async function chatAdmins(chat: number): Promise<number[]> {
  const c = adminCache.get(chat);
  if (c && Date.now() - c.at < 300_000) return c.ids;
  const r = (await quiet(tg("getChatAdministrators", { chat_id: chat }), "admins")) as any[] | null;
  const ids = (r || []).filter((x) => x?.user?.id && !x.user.is_bot).map((x) => Number(x.user.id));
  if (r) adminCache.set(chat, { at: Date.now(), ids });
  return ids;
}
async function isAdminId(chat: number, user: number) {
  const r = await quiet(tg("getChatMember", { chat_id: chat, user_id: user }));
  return ["creator", "administrator"].includes((r as any)?.status);
}
async function dmAdmins(chat: number, text: string, reply_markup?: unknown) {
  let n = 0;
  for (const id of await chatAdmins(chat)) {
    if (await quiet(tg("sendMessage", { chat_id: id, text, ...HTML, ...(reply_markup ? { reply_markup } : {}) }))) n++;
  }
  return n;
}
const dm = (user: number, text: string) => quiet(tg("sendMessage", { chat_id: user, text, ...HTML }));
const bits = (x: unknown) => faNum(Number(x || 0).toFixed(1));
const FLAG_FA: Record<string, string> = {
  fmt: Z`متن فرمت~دار`,
  md: Z`ستاره/علامت مارک~داون`,
  list: Z`شماره~ی لیست`,
  quote: Z`گیومه`,
  diac: Z`اعراب`,
  inv: Z`کاراکتر نامرئی`,
};
function renderEvidence(ev: any, c?: any) {
  const u = c || ev?.user || {};
  const L = [
    Z`📊 امتیاز شک: کمک~گرفتن ${bits(u.e_ai)} (در ${faNum(u.ai_rounds || 0)} دست) · حل بعید ${bits(u.e_know)} (در ${
      faNum(u.know_rounds || 0)
    } دست)`,
  ];
  const top: any[] = ev?.top || [];
  if (top.length) L.push(Z`🔎 حدس~های شاخص:`);
  for (const g of top) {
    const parts = [Z`${faNum(g.len)} حرفی`];
    if (g.n != null) parts.push(Z`${faNum(g.n)} گزینه~ی باقی`);
    if (g.hard) parts.push(g.cons ? Z`سازگار با رنگ~ها ✓` : Z`ناسازگار ✗`);
    if (g.lat != null) parts.push(Z`${faNum(Math.round(Number(g.lat)))} ثانیه`);
    if (g.solved) parts.push(Z`حل کرد ✅`);
    const fl = Object.keys(g.flags || {}).map((k) => FLAG_FA[k] || k);
    if (fl.length) parts.push(Z`ردِ کپی: ${fl.join("، ")}`);
    L.push(`• «${esc(g.w)}» — ${parts.join(" · ")}`);
  }
  return L.join("\n");
}

async function acAnnounce(
  chat: number,
  thread: number,
  who: { id: number; name: string },
  s: any,
  channel: string,
  c?: any,
) {
  const name = esc(clip(who.name, 24));
  const ev = await quiet(rpc("uhm_wd_ac_evidence", { p_chat: chat, p_user: who.id }));
  const detail = renderEvidence(ev, c);
  if (s.shadow) {
    await dmAdmins(
      chat,
      Z`🧪 <b>ضدتقلب وردل — حالت آزمایشی</b>\nاگه سیستم فعال بود، <b>${name}</b> (<code>${who.id}</code>) الان اخطار می~گرفت.\nدلیل: ${
        AC_CHANNEL[channel] || channel
      }\n\n${detail}\n\nهیچ اقدامی انجام نشد و کسی خبردار نشد. اگه به نظرتون اشتباهه، یعنی باید حساسیت کمتر بشه — بهم بگین.`,
    );
    return;
  }
  const no = Number(s.strike_no || 0);
  const voided = Number(s.voided || 0) > 0 ? Z`\nامتیاز وردلِ اون دست (${faNum(s.voided)}) باطل شد.` : "";
  if (s.banned) {
    await say(
      chat,
      thread,
      Z`⛔️ <b>${name}</b> به~خاطر اخطار سوم از همه~ی بازی~های وردل محروم شد.${voided}\nرفع محرومیت فقط با ادمین~هاست.`,
      180,
    );
    await dm(
      who.id,
      Z`⛔️ به~خاطر سومین اخطار ضدتقلب، از وردل گروه محروم شدی. حدس~هات دیگه حساب نمی~شه و نمی~تونی وردل شروع کنی.\nاگه فکر می~کنی اشتباه شده، همین~جا بنویس «اعتراض» (و اگه خواستی توضیحت رو هم بعدش بنویس) تا برای ادمین~ها فرستاده بشه.`,
    );
  } else {
    await say(
      chat,
      thread,
      Z`⚠️ <b>اخطار ${
        faNum(no)
      } از ۲ وردل برای ${name}</b>\nالگوی بازیت به استفاده از هوش مصنوعی یا ابزار کمکی می~خوره.${voided}\nاخطار سوم = محرومیت از وردل. بازی تمیز صفای بیشتری داره 🙂`,
      60,
    );
    await dm(
      who.id,
      Z`⚠️ <b>اخطار ${
        faNum(no)
      } از ۲ وردل</b>\nسیستم ضدتقلب الگوی حدس~هات رو شبیه کمک گرفتن از هوش مصنوعی/ابزار دیده.${voided}\nاخطارها پاک نمی~شن و بار سوم از همه~ی وردل~ها محروم می~شی.\nاگه فکر می~کنی اشتباه شده، همین~جا بنویس «اعتراض».`,
    );
  }
  const kb = { inline_keyboard: [[{ text: Z`↩️ لغو این اخطار`, callback_data: `wd:ac:u:${chat}:${who.id}:${no}` }]] };
  await dmAdmins(
    chat,
    Z`${s.banned ? "⛔️" : "⚠️"} <b>ضدتقلب وردل — اخطار ${faNum(no)}${
      s.banned ? Z` (محرومیت)` : Z` از ۲`
    }</b>\nبازیکن: <b>${name}</b> (<code>${who.id}</code>)\nدلیل: ${
      AC_CHANNEL[channel] || channel
    }${voided}\n\n${detail}`,
    kb,
  );
}

export async function acPunish(chat: number, thread: number, c: any, round: number | null) {
  const uid = Number(c.user_id);
  if (await isAdminId(chat, uid)) {
    await quiet(rpc("uhm_wd_ac_exempt", { p_chat: chat, p_user: uid }));
    return;
  }
  const s = await rpc("uhm_wd_ac_strike", {
    p_chat: chat,
    p_user: uid,
    p_name: String(c.name || ""),
    p_round: round,
    p_channel: c.channel,
    p_evidence: c,
  });
  if (s?.ok) await acAnnounce(chat, thread, { id: uid, name: String(c.name || "") }, s, c.channel, c);
}

export async function acViaBot(m: any, text: string) {
  const t = String(text || "").replace(INVIS, "").trim();
  if (!WORD_RE.test(t) || m.from?.is_bot) return;
  const chat = m.chat.id;
  const r = await rpc("uhm_wd_ac_viabot", { p_chat: chat, p_thread: threadOf(m), p_text: t });
  if (!r?.hit || (await isAdmin(chat, m))) return;
  const s = await rpc("uhm_wd_ac_strike", {
    p_chat: chat,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_round: r.round_id,
    p_channel: "viabot",
    p_evidence: { via_bot: m.via_bot?.username || null, word: t },
  });
  if (s?.ok && !s.shadow) await quiet(tg("deleteMessage", { chat_id: chat, message_id: m.message_id }));
  if (s?.ok) await acAnnounce(chat, threadOf(m), { id: m.from.id, name: playerName(m.from) }, s, "viabot", null);
}

export async function acBanned(chat: number, user: number) {
  const r = await quiet(rpc("uhm_wd_ac_check", { p_chat: chat, p_user: user }));
  return !!r?.banned;
}
export const BANNED_TEXT =
  Z`⛔️ تو از وردل محرومی؛ رفع محرومیت فقط با ادمین~هاست. (اعتراض: تو پی~وی ربات بنویس «اعتراض»)`;

export type AcCmd = { act: "lift" | "record" | "forgive" | "status" | "mode"; arg: string; mode?: string };
export function parseAcCommand(text: string): AcCmd | null {
  const t = norm(text);
  if (t.length > 80) return null;
  let x = t.match(/^(?:رفع محرومیت|رفع ممنوعیت|آزادی|unban) وردل(?:\s+(.*))?$/i);
  if (x) return { act: "lift", arg: x[1] || "" };
  x = t.match(/^(?:اخطار ?ها|اخطار ?های) وردل(?:\s+(.*))?$/);
  if (x) return { act: "record", arg: x[1] || "" };
  x = t.match(/^بخشش اخطار(?: وردل)?(?:\s+(.*))?$/);
  if (x) return { act: "forgive", arg: x[1] || "" };
  x = t.match(/^ضد ?تقلب(?: وردل)?(?:\s+(.*))?$/);
  if (x) {
    const a = (x[1] || "").trim();
    if (!a) return { act: "status", arg: "" };
    const mode = /^(روشن|فعال|on)$/i.test(a)
      ? "active"
      : /^(خاموش|غیر ?فعال|off)$/i.test(a)
      ? "off"
      : /^(آزمایشی|ازمایشی|تست|shadow)$/i.test(a)
      ? "shadow"
      : "";
    return mode ? { act: "mode", arg: a, mode } : { act: "status", arg: "" };
  }
  return null;
}
async function acTarget(m: any, arg: string): Promise<{ id: number; name: string } | null> {
  const rp = m.reply_to_message;
  if (rp?.from?.id && !rp.from.is_bot && !rp.forum_topic_created) {
    return { id: Number(rp.from.id), name: playerName(rp.from) };
  }
  const tm = (m.entities || []).find((e: any) => e?.type === "text_mention" && e.user?.id);
  if (tm) return { id: Number(tm.user.id), name: playerName(tm.user) };
  const a = enDigits(arg || "").trim();
  const un = a.match(/@([A-Za-z0-9_]{4,32})/) || a.match(/^([A-Za-z][A-Za-z0-9_]{3,31})$/);
  if (un) {
    const f = await quiet(rpc("uhm_wd_ac_find_user", { p_chat: m.chat.id, p_username: un[1] }));
    if (f?.user_id) return { id: Number(f.user_id), name: String(f.name || un[1]) };
    return null;
  }
  const id = a.match(/^(\d{5,15})$/);
  if (id) return { id: Number(id[1]), name: id[1] };
  return null;
}
const MODE_FA = (c: any) =>
  c?.mode === "shadow"
    ? Z`🧪 آزمایشی — فقط گزارش به ادمین~ها، بدون اخطار (${faNum(c.days_left ?? 0)} روز مونده تا فعال شدن)`
    : c?.mode === "off"
    ? Z`⏸ خاموش`
    : Z`✅ فعال`;

export async function acCommand(m: any, c: AcCmd) {
  const chat = m.chat.id, thread = threadOf(m);
  await queueDelete(chat, [m.message_id], 60, "command");
  const admin = await isAdmin(chat, m);
  if (c.act === "record" && !admin) {
    const r = await quiet(rpc("uhm_wd_ac_check", { p_chat: chat, p_user: m.from.id }));
    const n = Number(r?.strikes || 0);
    await say(
      chat,
      thread,
      r?.banned
        ? BANNED_TEXT
        : n
        ? Z`⚠️ ${esc(clip(playerName(m.from), 24))}، ${faNum(n)} اخطار وردل داری (از ۲).`
        : Z`✅ ${esc(clip(playerName(m.from), 24))}، هیچ اخطار وردلی نداری.`,
      30,
    );
    return;
  }
  if (!admin) {
    await say(chat, thread, Z`این دستور فقط برای ادمین~هاست.`, 10);
    return;
  }

  if (
    c.act === "status" || c.act === "mode" ||
    (c.act === "record" && !c.arg && !m.reply_to_message &&
      !(m.entities || []).some((e: any) => e?.type === "text_mention"))
  ) {
    if (c.act === "mode") await rpc("uhm_wd_ac_set_mode", { p_mode: c.mode });
    const st = await rpc("uhm_wd_ac_status", { p_chat: chat });
    const ban: any[] = st?.banned || [], warned: any[] = st?.warned || [];
    const L = [
      Z`🛡 <b>ضدتقلب وردل</b>`,
      Z`وضعیت: ${MODE_FA(st)}`,
      Z`دست~های بررسی~شده: ${faNum(st?.audited_rounds || 0)}`,
    ];
    L.push(Z`⛔️ محروم~ها: ${ban.length ? ban.map((b) => esc(clip(b.name, 18))).join("، ") : "هیچ~کس"}`);
    L.push(
      Z`⚠️ اخطار~دارها: ${
        warned.length ? warned.map((w) => `${esc(clip(w.name, 18))} (${faNum(w.strikes)})`).join("، ") : "هیچ~کس"
      }`,
    );
    if (c.act === "mode") L.push("", Z`حالت عوض شد ✔️`);
    L.push(
      "",
      Z`<i>دستورها (ریپلای یا @یوزرنیم): «اخطارهای وردل» · «بخشش اخطار» · «رفع محرومیت وردل» · «ضدتقلب وردل روشن/خاموش/آزمایشی»</i>`,
    );
    await say(chat, thread, L.join("\n"), 60);
    const top: any[] = st?.top || [], sh: any[] = st?.shadow_14d || [];
    if (top.length || sh.length) {
      const D = [Z`🛡 <b>جزئیات محرمانه~ی ضدتقلب وردل</b>`];
      if (sh.length) D.push(Z`🧪 اخطارهای آزمایشی ۱۴ روز اخیر: ` + sh.map((x) => esc(clip(x.name, 18))).join("، "));
      if (top.length) {
        D.push(
          Z`🔎 بیشترین امتیاز شک (آستانه ${faNum(st?.threshold ?? 12)}):`,
          ...top.map((x) =>
            Z`• ${esc(clip(x.name, 18))} — کمک~گرفتن ${bits(x.ai)} (${faNum(x.ai_rounds)} دست) · حل بعید ${
              bits(x.know)
            } (${faNum(x.know_rounds)} دست)`
          ),
        );
      }
      await dm(m.from.id, D.join("\n"));
    }
    return;
  }

  const who = await acTarget(m, c.arg);
  if (!who) {
    await say(chat, thread, Z`روی پیام اون شخص ریپلای کن یا @یوزرنیمش رو بنویس.`, 20);
    return;
  }
  const name = esc(clip(who.name, 24));
  if (c.act === "record") {
    const r = await rpc("uhm_wd_ac_record", { p_chat: chat, p_user: who.id });
    await say(
      chat,
      thread,
      r?.banned ? Z`⛔️ ${name} از وردل محرومه.` : Z`📋 ${name}: ${faNum(r?.strikes || 0)} اخطار وردل.`,
      30,
    );
    const H = (r?.history || []).map((h: any) =>
      `• ${h.kind === "shadow" ? Z`🧪 آزمایشی` : Z`اخطار ${faNum(h.no)}`} — ${
        new Date(h.at).toLocaleDateString("fa-IR", { timeZone: "Asia/Tehran" })
      }${h.revoked ? Z` (لغو شد)` : h.cleared ? Z` (پاک شد)` : ""}`
    );
    await dm(
      m.from.id,
      Z`📋 <b>پرونده~ی وردل ${name}</b> (<code>${who.id}</code>)\nاخطار فعال: ${faNum(r?.strikes || 0)}${
        r?.banned ? Z` · ⛔️ محروم` : ""
      }\nحدس~های بررسی~شده (۳۰ روز): ${faNum(r?.guesses_30d || 0)}\n\n${renderEvidence(r?.evidence)}${
        H.length ? "\n\n" + H.join("\n") : ""
      }`,
    );
    return;
  }
  if (c.act === "lift") {
    const r = await rpc("uhm_wd_ac_lift", { p_chat: chat, p_user: who.id, p_admin: m.from.id });
    if (!r?.ok) {
      await say(chat, thread, Z`${name} محرومیت یا اخطاری نداره.`, 20);
      return;
    }
    await say(
      chat,
      thread,
      Z`✅ ${r.was_banned ? "محرومیت وردل" : "اخطارهای وردل"} <b>${name}</b> برداشته شد و اخطارهاش صفر شد.`,
      60,
    );
    await dm(
      who.id,
      Z`✅ ادمین~ها ${r.was_banned ? "محرومیت" : "اخطارهای"} وردلت رو برداشتن و اخطارهات صفر شد. خوش برگشتی 🟩`,
    );
    return;
  }
  if (c.act === "forgive") {
    const r = await rpc("uhm_wd_ac_forgive", { p_chat: chat, p_user: who.id, p_admin: m.from.id });
    if (!r?.ok) {
      await say(chat, thread, Z`${name} اخطار وردلی نداره.`, 20);
      return;
    }
    const back = Number(r.restored || 0) > 0 ? Z` و ${faNum(r.restored)} امتیازش برگشت` : "";
    await say(
      chat,
      thread,
      Z`↩️ یه اخطار وردل <b>${name}</b> بخشیده شد${back}. (اخطار فعلی: ${faNum(r.strikes)} از ۲${
        r.was_banned ? Z` · محرومیت برداشته شد` : ""
      })`,
      60,
    );
    await dm(who.id, Z`↩️ ادمین~ها یکی از اخطارهای وردلت رو بخشیدن. اخطار فعلی: ${faNum(r.strikes)} از ۲.`);
  }
}

export async function acCallback(q: any) {
  const ans = (text = "", alert = false) =>
    quiet(tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: alert }));
  const x = String(q.data || "").match(/^wd:ac:([ul]):(-\d+):(\d+)(?::(\d+))?$/);
  if (!x) {
    await ans();
    return;
  }
  const chat = Number(x[2]), user = Number(x[3]), no = Number(x[4] || 0);
  if (!(await isAdminId(chat, q.from.id))) {
    await ans(Z`فقط ادمین~های گروه`, true);
    return;
  }
  const cur = await quiet(rpc("uhm_wd_ac_check", { p_chat: chat, p_user: user }));
  let note = "";
  if (x[1] === "u") {
    if (!cur || Number(cur.strikes) !== no) {
      await ans(Z`این اخطار قبلاً لغو یا عوض شده.`, true);
      return;
    }
    const r = await rpc("uhm_wd_ac_forgive", { p_chat: chat, p_user: user, p_admin: q.from.id });
    if (!r?.ok) {
      await ans(Z`اخطاری برای لغو نیست.`, true);
      return;
    }
    const back = Number(r.restored || 0) > 0 ? Z` و ${faNum(r.restored)} امتیازش برگشت` : "";
    await say(chat, 0, Z`↩️ اخطار وردل <b>${esc(clip(r.name, 24))}</b> توسط ادمین لغو شد${back}.`, 60);
    await dm(user, Z`↩️ ادمین~ها اخطار وردلت رو لغو کردن. اخطار فعلی: ${faNum(r.strikes)} از ۲.`);
    note = Z`↩️ لغو شد توسط ${esc(playerName(q.from))}`;
  } else {
    const r = await rpc("uhm_wd_ac_lift", { p_chat: chat, p_user: user, p_admin: q.from.id });
    if (!r?.ok) {
      await ans(Z`این کاربر محرومیت یا اخطاری نداره.`, true);
      return;
    }
    await say(chat, 0, Z`✅ محرومیت/اخطارهای وردل <b>${esc(clip(r.name, 24))}</b> توسط ادمین برداشته شد.`, 60);
    await dm(user, Z`✅ ادمین~ها محرومیت و اخطارهای وردلت رو برداشتن. خوش برگشتی 🟩`);
    note = Z`✅ رفع شد توسط ${esc(playerName(q.from))}`;
  }
  await ans(Z`انجام شد ✔️`);
  if (q.message?.message_id) {
    await quiet(
      tg("editMessageReplyMarkup", {
        chat_id: q.message.chat.id,
        message_id: q.message.message_id,
        reply_markup: { inline_keyboard: [] },
      }),
    );
    await quiet(
      tg("sendMessage", {
        chat_id: q.message.chat.id,
        text: note,
        ...HTML,
        reply_parameters: { message_id: q.message.message_id },
      }),
    );
  }
}

export async function acAppeal(m: any, text: string) {
  const t = norm(text);
  const x = t.match(/^اعتراض(?:\s+([\s\S]*))?$/);
  if (!x) return false;
  const targets: any[] = (await quiet(rpc("uhm_wd_ac_appeal_targets", { p_user: m.from.id }))) || [];
  if (!targets.length) {
    await dm(m.from.id, Z`تو هیچ اخطار یا محرومیت وردلی نداری 🙂`);
    return true;
  }
  const day = new Date().toISOString().slice(0, 10);
  if (!(await quiet(rpc("uhm_wd_flag_once", { p_key: `appeal:${m.from.id}:${day}` })))) {
    await dm(m.from.id, Z`اعتراضت امروز فرستاده شده؛ ادمین~ها بررسی می~کنن.`);
    return true;
  }
  const why = esc(String(text).trim().replace(/^اعتراض\s*/, "").slice(0, 400));
  for (const g of targets) {
    const chat = Number(g.chat_id);
    const kb = {
      inline_keyboard: [[
        g.banned
          ? { text: Z`✅ رفع محرومیت`, callback_data: `wd:ac:l:${chat}:${m.from.id}` }
          : { text: Z`↩️ بخشش آخرین اخطار`, callback_data: `wd:ac:u:${chat}:${m.from.id}:${Number(g.strikes)}` },
      ]],
    };
    const ev = await quiet(rpc("uhm_wd_ac_evidence", { p_chat: chat, p_user: m.from.id }));
    await dmAdmins(
      chat,
      Z`📨 <b>اعتراض به ضدتقلب وردل</b>\nاز: <b>${
        esc(clip(playerName(m.from), 24))
      }</b> (<code>${m.from.id}</code>)\nوضعیت: ${g.banned ? Z`⛔️ محروم` : Z`⚠️ ${faNum(g.strikes)} اخطار`}${
        why ? Z`\nتوضیح: «${why}»` : ""
      }\n\n${renderEvidence(ev)}`,
      kb,
    );
  }
  await dm(m.from.id, Z`📨 اعتراضت برای ادمین~های گروه فرستاده شد. تصمیم با اوناست.`);
  return true;
}

export async function acDailyReport(rep: any) {
  const chat = Number(rep.chat_id);
  const half = Number(rep.threshold ?? 12) / 2;
  const sh: any[] = rep.shadow_since || [];
  const top: any[] = (rep.top || []).filter((x: any) => Math.max(Number(x.ai || 0), Number(x.know || 0)) >= half);
  if (!sh.length && !top.length) return;
  const L = [
    Z`🧪 <b>گزارش روزانه~ی ضدتقلب وردل</b> — حالت آزمایشی (${faNum(rep.days_left ?? 0)} روز مونده)`,
    Z`دست~های بررسی~شده از گزارش قبلی: ${faNum(rep.rounds_since || 0)}`,
  ];
  if (sh.length) {
    L.push("", Z`⚠️ اگه سیستم فعال بود اخطار می~گرفتن:`);
    for (const s of sh) L.push(Z`• ${esc(clip(s.name, 18))} — ${AC_CHANNEL[s.channel] || s.channel}`);
  }
  if (top.length) {
    L.push("", Z`🔎 بیشترین امتیاز شک فعلی (آستانه~ی اخطار ${faNum(rep.threshold ?? 12)}):`);
    for (const x of top) {
      L.push(
        Z`• ${esc(clip(x.name, 18))} — کمک~گرفتن ${bits(x.ai)} (${faNum(x.ai_rounds)} دست) · حل بعید ${bits(x.know)} (${
          faNum(x.know_rounds)
        } دست)`,
      );
    }
  }
  L.push(
    "",
    Z`<i>اگه اسم آدمای سالم این~جا زیاد میاد، بگین تا حساسیت رو کم کنم. بعد از دوره~ی آزمایشی خودکار فعال می~شه («ضدتقلب وردل خاموش» برای توقف).</i>`,
  );
  await dmAdmins(chat, L.join("\n"));
}
