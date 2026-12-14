// Admin panel of the automatic answers ("ai:au…" buttons, "au_*" private-chat sessions):
// switches per level (off / shadow / on), strictness, wait, limits, today's numbers, the
// ready answers (add / edit / turn off) and «🧪 امتحان» — what the bot would do with a message.
import { answerCallback, rpc, tg } from "./clients.ts";
import { background } from "./background.ts";
import { runTrial } from "./auto_trial.ts";
import { explain, resetAutoCaches, STRICTNESS, type Verdict } from "./auto.ts";
import { learnLine } from "./auto_learn.ts";
import { parsePhrases } from "./auto_signal.ts";
import { textOf } from "./kb.ts";
import { esc, faNum, tehranTime } from "./text.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
const cancelKb = kb([[b("✖️ انصراف", "ai:au:x")]]);
const cut = (s: unknown, n: number) => {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n).trimEnd() + " …" : t;
};

const MODES = ["off", "shadow", "on"] as const;
const MODE_LABEL: Record<string, string> = { off: "⏸ خاموش", shadow: "🧪 آزمایشی", on: "✅ روشن" };
const STRICT_LABEL: Record<string, string> = { normal: "معمولی", strict: "سخت‌گیر", max: "خیلی سخت‌گیر" };
const STRICT_ORDER = ["normal", "strict", "max"];

/** Outcome names (uhm_ai_usage "auto_<outcome>") → panel labels. */
export const OUTCOMES: Record<string, string> = {
  answered: "یکی دیگه جواب داد",
  talking: "ادمین داشت باهاش حرف می‌زد",
  merged: "پیام بعدیش رو جواب دادم",
  asked_bot: "از خود ربات پرسید",
  unsure: "کارت مطمئن پیدا نشد",
  unsure_ai: "هوش مصنوعی مطمئن نبود",
  busy: "ظرفیت هوش مصنوعی نبود",
  limit_gap: "سقف هر نفر",
  limit_hour: "سقف ساعتی",
  limit_daily: "سقف روزانه",
  limit_ai: "سقف هوش مصنوعی",
  gone: "پیام پاک شده بود",
  quick_dup: "تکراری (همون نفر)",
  photo_showcase: "عکس بدون مشکل",
  photo_unrelated: "عکس بی‌ربط",
  photo_fail: "عکس باز نشد",
};

export function autoView(v: any, note = "") {
  const s = v.settings || {};
  const t = v.today || {};
  const n = (k: string) => Number(t[`auto_${k}`] || 0);
  const answers = n("answer") + n("direct");
  const votes = n("up") + n("down");
  const silent = Object.keys(OUTCOMES)
    .filter((k) => n(k) > 0)
    .map((k) => `${OUTCOMES[k]} ${faNum(n(k))}`);
  const topics: any[] = v.topics || [];
  const recent: any[] = (v.recent || []).slice(0, 5);
  const icon = (r: any) =>
    r.outcome === "answer" || r.outcome === "direct"
      ? (r.down > 0 ? "👎" : r.up > 0 ? "👍" : "🤖")
      : r.outcome === "quick" || r.outcome === "quick_short"
      ? "📦"
      : r.outcome === "shadow"
      ? "🧪"
      : "🤫";
  const text = `🙋 <b>جواب خودکار تو گروه</b>${v.chat_title ? ` (${esc(v.chat_title)})` : ""}
━━━━━━━━━━━━━━
${
    !s.chat
      ? "⚠️ اول از «📚 دانشنامه‌ی گروه» گروه رو انتخاب کنید."
      : !s.enabled
      ? "⚠️ دستیار خاموشه؛ جواب خودکار هم کار نمی‌کنه."
      : "ربات بدون این‌که صداش کنن، به سوال‌های گروه جواب می‌ده — فقط وقتی مطمئنه، وگرنه ساکت می‌مونه."
  }

👤 <b>ادمین رو تگ / ریپلای کردن:</b> ${MODE_LABEL[s.owner] || "—"}
💬 <b>سوال بدون تگ:</b> ${MODE_LABEL[s.plain] || "—"}
📦 <b>جواب‌های آماده</b> (${faNum(topics.filter((x) => x.enabled).length)} موضوع): ${s.quick ? "✅ روشن" : "⏸ خاموش"}

⏱ صبر قبل از جواب: ${faNum(s.delay)} ثانیه (اگه ادمین یا کسی جواب بده، ربات ساکت می‌مونه)
🎯 سخت‌گیری: ${STRICT_LABEL[s.strict] || s.strict}
🚦 سقف: هر نفر یک جواب در ${faNum(s.gap)} دقیقه · ${faNum(s.hour)} در ساعت · ${faNum(s.daily)} در روز
${"learn" in s ? `\n${learnLine(s, Number(v.drafts || 0))}\n` : ""}
📊 <b>امروز:</b> ${faNum(answers)} جواب · ${faNum(n("quick") + n("quick_short"))} جواب آماده${
    n("shadow") ? ` · ${faNum(n("shadow"))} آزمایشی` : ""
  }
${
    votes
      ? `👍 ${faNum(n("up"))} · 👎 ${faNum(n("down"))} (${faNum(Math.round((100 * n("up")) / votes))}٪ راضی)\n`
      : ""
  }${silent.length ? `🤫 ساکت موند: ${silent.join(" · ")}\n` : ""}${
    v.waiting ? `⏳ در انتظار: ${faNum(v.waiting)}\n` : ""
  }${
    recent.length
      ? `\n<b>آخرین‌ها:</b>\n${
        recent.map((r) => `${icon(r)} ${tehranTime(r.at)} — ${esc(cut(r.body, 50))}`).join("\n")
      }\n`
      : ""
  }
🧪 «آزمایشی» یعنی جواب فقط برای ادمین‌های ربات خصوصی فرستاده می‌شه، نه تو گروه.${note ? `\n\n${note}` : ""}`;
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b(`👤 تگ ادمین: ${MODE_LABEL[s.owner] || "—"}`, "ai:au:o")],
      [b(`💬 بدون تگ: ${MODE_LABEL[s.plain] || "—"}`, "ai:au:l")],
      [b(`📦 جواب‌های آماده: ${s.quick ? "✅" : "⏸"}`, "ai:au:q"), b("📝 ویرایش موضوع‌ها", "ai:au:t")],
      [b(`🎯 ${STRICT_LABEL[s.strict] || s.strict}`, "ai:au:s"), b("🧪 امتحان یه پیام", "ai:au:x0")],
      [b("📈 امتحان روی پیام‌های هفته‌ی اخیر", "ai:au:bt")],
      ...("learn" in s
        ? [[
          b(`✍️ پیش‌نویس از جواب ادمین: ${s.learn ? "✅" : "⏸"}`, "ai:au:lr"),
          ...(Number(v.drafts || 0) ? [b(`📝 بررسی (${faNum(v.drafts)})`, "ai:kbr:0")] : []),
        ]]
        : []),
      [b("➖", "ai:au:d:-"), b(`⏱ ${faNum(s.delay)} ث`, "ai:noop"), b("➕", "ai:au:d:+")],
      [b("➖", "ai:au:g:-"), b(`هر نفر ${faNum(s.gap)} د`, "ai:noop"), b("➕", "ai:au:g:+")],
      [b("➖", "ai:au:h:-"), b(`ساعتی ${faNum(s.hour)}`, "ai:noop"), b("➕", "ai:au:h:+")],
      [b("➖", "ai:au:y:-"), b(`روزانه ${faNum(s.daily)}`, "ai:noop"), b("➕", "ai:au:y:+")],
      [b("🔄 بروزرسانی", "ai:au"), b("« پنل", "ai:p")],
    ]),
  };
}

export function topicsView(v: any) {
  const items: any[] = v.items || [];
  const lines = items.map((t, i) =>
    `${faNum(i + 1)}. ${t.enabled ? "✅" : "⏸"} <b>${esc(t.title)}</b> — ${faNum(t.uses || 0)} بار · ${
      esc(cut((t.words || []).join("، "), 60))
    }`
  );
  const text = `📦 <b>جواب‌های آماده</b>\n\n` +
    `وقتی کسی تو گروه چیزی مثل «پک بده» یا «لایت‌پچ کجاست؟» بنویسه، ربات بی‌درنگ (بدون هوش مصنوعی) جواب آماده‌ی همون موضوع رو می‌فرسته. ` +
    `اگه تو چند دقیقه‌ی اخیر فرستاده باشه، فقط یه لینک به همون پیام می‌ده.\n\n${lines.join("\n") || "موضوعی نیست."}`;
  const rows = items.map((t, i) => [b(`${faNum(i + 1)} · ${t.title}`, `ai:au:tv:${t.id}`)]);
  rows.push([b("➕ موضوع جدید", "ai:au:tn"), b("« جواب خودکار", "ai:au")]);
  return { text, ...HTML, reply_markup: kb(rows) };
}

export function topicView(t: any, note = "") {
  const text = `📦 <b>${esc(t.title)}</b> ${t.enabled ? "✅ روشن" : "⏸ خاموش"}\n━━━━━━━━━━━━━━\n` +
    `🔑 <b>کلمه‌ها</b> (یکی بیاد کافیه): ${esc((t.words || []).join("، ") || "—")}\n` +
    `🚫 <b>به‌جز وقتی</b> این‌ها هم بیاد: ${esc((t.exclude || []).join("، ") || "—")}\n` +
    `↩️ تکرار تو گروه: هر ${faNum(t.cooldown_min)} دقیقه یک بار · ${faNum(t.uses || 0)} بار فرستاده شده\n\n` +
    `<b>جواب:</b>\n${esc(t.answer)}\n\n` +
    `ℹ️ فقط پیام‌های کوتاهی که «درخواست» یا «سوال» دارن (بده، کجاست، لینک، نصب، …) و مشکل گزارش نمی‌کنن (ارور، کار نمی‌کنه، …) جواب آماده می‌گیرن.` +
    (note ? `\n\n${note}` : "");
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b("✏️ متن جواب", `ai:au:ta:${t.id}`), b(t.enabled ? "⏸ خاموش" : "▶️ روشن", `ai:au:te:${t.id}`)],
      [b("🔑 کلمه‌ها", `ai:au:tw:${t.id}`), b("🚫 استثناها", `ai:au:tx:${t.id}`)],
      [b("🗑 حذف", `ai:au:td:${t.id}`), b("« موضوع‌ها", "ai:au:t")],
    ]),
  };
}

const VERDICT: Record<string, string> = {
  mode_off: "این سطح خاموشه",
  chatter: "سوال یا مشکل به نظر نمی‌رسه (گپ)",
  bot_topic: "درباره‌ی خود رباته؛ فقط وقتی جواب می‌دم که صدام کنن",
  unsure: "کارت مطمئنی پیدا نکردم",
  unsure_ai: "هوش مصنوعی تأیید نکرد که کارت دقیقاً همین مشکل رو حل می‌کنه",
  busy: "الان ظرفیت هوش مصنوعی نیست",
};

export function verdictText(raw: string, owner: Verdict, plain: Verdict) {
  const one = (title: string, v: Verdict) => {
    if (v.action === "quick") return `${title}: 📦 جواب آماده‌ی «${esc(v.topic?.title)}»`;
    const sim = v.best ? ` (نزدیک‌ترین کارت ${faNum(Math.round(v.best * 100))}٪)` : "";
    if (v.action === "silent") return `${title}: 🤫 ساکت — ${VERDICT[v.reason] || v.reason}${sim}`;
    return `${title}: 🤖 جواب می‌دم با کارت ${(v.cards || []).map((c) => `#${c}`).join("، ")}${sim}` +
      (v.text ? `\n<blockquote>${esc(cut(v.text, 600))}</blockquote>` : "");
  };
  return `🧪 <b>امتحان</b>\n\n❓ ${esc(cut(raw, 300))}\n\n${one("👤 اگه ادمین رو تگ کرده باشه", owner)}\n\n${
    one("💬 اگه بدون تگ باشه", plain)
  }\n\n(فاصله و سقف‌ها و «کسی جواب داده یا نه» تو امتحان حساب نمی‌شن.)`;
}

// ─── callbacks ("ai:au…") ─────────────────────────────────────────────────────────────
const STEPS: Record<string, { field: string; param: string; step: number }> = {
  d: { field: "delay", param: "p_delay", step: 15 },
  g: { field: "gap", param: "p_gap", step: 1 },
  h: { field: "hour", param: "p_hour", step: 5 },
  y: { field: "daily", param: "p_daily", step: 10 },
};

/** parts = data.split(":").slice(2): ["o"], ["d", "+"], ["tv", "3"], … */
export async function autoCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action = "", arg = ""] = parts;
  const id = Number(arg);
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const view = () => rpc("auto_view");
  const send = (p: Record<string, unknown>) => tg("sendMessage", { chat_id: msg.chat.id, ...p });
  const ask = async (state: string, data: Record<string, unknown>, text: string) => {
    await rpc("session_put", { p_user: q.from.id, p_state: state, p_data: data });
    await answerCallback(q);
    return send({ text, ...HTML, reply_markup: cancelKb });
  };
  const topic = async (note = "") => {
    const t = await rpc("quick_get", { p_id: id });
    return t ? edit(topicView(t, note)) : edit(topicsView(await rpc("quick_list")));
  };

  switch (action) {
    case "":
      await answerCallback(q);
      return edit(autoView(await view()));
    case "o":
    case "l": {
      const key = action === "o" ? "owner" : "plain";
      const cur = String((await view()).settings?.[key] || "off");
      const next = MODES[(MODES.indexOf(cur as any) + 1) % MODES.length];
      await rpc("auto_settings_update", { [action === "o" ? "p_owner" : "p_plain"]: next });
      await answerCallback(q, MODE_LABEL[next]);
      return edit(autoView(await view()));
    }
    case "q": {
      const cur = !!(await view()).settings?.quick;
      await rpc("auto_settings_update", { p_quick: !cur });
      resetAutoCaches();
      await answerCallback(q, cur ? "جواب‌های آماده خاموش شد" : "جواب‌های آماده روشن شد");
      return edit(autoView(await view()));
    }
    case "lr": {
      const cur = !!(await view()).settings?.learn;
      await rpc("learn_settings_update", { p_on: !cur });
      await answerCallback(q, cur ? "پیش‌نویس از جواب ادمین خاموش شد" : "پیش‌نویس از جواب ادمین روشن شد");
      return edit(autoView(await view()));
    }
    case "s": {
      const cur = String((await view()).settings?.strict || "strict");
      const next = STRICT_ORDER[(STRICT_ORDER.indexOf(cur) + 1) % STRICT_ORDER.length];
      await rpc("auto_settings_update", { p_strict: next });
      const th = STRICTNESS[next as keyof typeof STRICTNESS];
      await answerCallback(
        q,
        `${STRICT_LABEL[next]}: شباهت لازم ${Math.round(th.owner * 100)}٪ با تگ، ${Math.round(th.plain * 100)}٪ بدون تگ`,
      );
      return edit(autoView(await view()));
    }
    case "d":
    case "g":
    case "h":
    case "y": {
      const st = STEPS[action];
      const cur = Number((await view()).settings?.[st.field] || 0);
      await rpc("auto_settings_update", { [st.param]: arg === "-" ? cur - st.step : cur + st.step });
      await answerCallback(q);
      return edit(autoView(await view()));
    }
    case "x0":
      return ask(
        "au_test",
        {},
        "🧪 یه پیام بنویس (یا از گروه فوروارد کن) تا بگم ربات باهاش چی‌کار می‌کنه.\nبرای جواب واقعی هوش مصنوعی هم صدا زده می‌شه.",
      );
    case "bt":
      await answerCallback(q, "شروع شد؛ چند دقیقه‌ی دیگه گزارشش رو همین‌جا می‌فرستم.", true);
      await background(() => runTrial({ hours: 24 * 7, ai: 20 }));
      return;
    case "x":
      await rpc("session_clear", { p_user: q.from.id }).catch(() => null);
      await answerCallback(q, "لغو شد");
      return edit(autoView(await view()));
    case "t":
      await answerCallback(q);
      return edit(topicsView(await rpc("quick_list")));
    case "tv":
      await answerCallback(q);
      return topic();
    case "te": {
      const t = await rpc("quick_get", { p_id: id });
      if (t) await rpc("quick_save", { p_id: id, p_enabled: !t.enabled });
      resetAutoCaches();
      await answerCallback(q, t?.enabled ? "خاموش شد" : "روشن شد");
      return topic();
    }
    case "ta":
      return ask("au_text", { id }, "✏️ متن جدید جواب رو بفرست (حداکثر ۱۵۰۰ حرف؛ لینک‌ها رو کامل بنویس).");
    case "tw":
      return ask(
        "au_words",
        { id },
        "🔑 کلمه‌ها رو با «،» جدا کن؛ اگه یکی‌شون تو پیام باشه این جواب فرستاده می‌شه.\nمثلاً: پک، گرافیک، مود گرافیکی",
      );
    case "tx":
      return ask(
        "au_excl",
        { id },
        "🚫 استثناها رو با «،» جدا کن؛ اگه یکی‌شون تو پیام باشه جواب آماده فرستاده نمی‌شه.\nمثلاً: پک ماشین، کارت گرافیک\nبرای پاک کردن همه، «-» بفرست.",
      );
    case "tn":
      return ask("au_new_t", {}, "➕ اسم موضوع جدید رو بفرست (مثلاً «مود ترافیک»).");
    case "td":
      await answerCallback(q);
      return edit({
        text: "🗑 این موضوع حذف بشه؟",
        reply_markup: kb([[b("✅ بله، حذف کن", `ai:au:tdy:${id}`), b("✖️ نه", `ai:au:tv:${id}`)]]),
      });
    case "tdy":
      await rpc("quick_delete", { p_id: id });
      resetAutoCaches();
      await answerCallback(q, "حذف شد");
      return edit(topicsView(await rpc("quick_list")));
    default:
      return answerCallback(q);
  }
}

// ─── private-chat sessions ("au_*") ───────────────────────────────────────────────────
export async function autoSessionMessage(m: any, session: any): Promise<boolean> {
  const chat = m.chat.id, user = m.from.id;
  const data = session.data || {};
  const text = textOf(m);
  const reply = (payload: Record<string, unknown>) => tg("sendMessage", { chat_id: chat, ...HTML, ...payload });
  const done = async (t: any, note: string) => {
    await rpc("session_clear", { p_user: user }).catch(() => null);
    resetAutoCaches();
    return reply(t ? topicView(t, note) : { text: "این موضوع دیگه وجود نداره." });
  };
  if (!text) {
    await reply({ text: "متن بفرست.", reply_markup: cancelKb });
    return true;
  }
  switch (session.state) {
    case "au_test": {
      await rpc("session_clear", { p_user: user }).catch(() => null);
      const s = (await rpc("auto_view"))?.settings || {};
      const on = { ...s, owner: "on", plain: "on" };
      const owner = await explain(text, "owner", on, true);
      const plain = owner.action === "quick" ? owner : await explain(text, "plain", on, true);
      await reply({
        text: verdictText(text, owner, plain),
        reply_markup: kb([[b("🧪 یه پیام دیگه", "ai:au:x0"), b("« جواب خودکار", "ai:au")]]),
      });
      return true;
    }
    case "au_text":
      if (text.length < 4) break;
      await done(await rpc("quick_save", { p_id: data.id, p_answer: text.slice(0, 1500) }), "✅ متن جواب عوض شد.");
      return true;
    case "au_words": {
      const words = parsePhrases(text);
      if (!words.length) break;
      await done(await rpc("quick_save", { p_id: data.id, p_words: words }), "✅ کلمه‌ها ذخیره شد.");
      return true;
    }
    case "au_excl": {
      const words = text.trim() === "-" ? [] : parsePhrases(text);
      await done(await rpc("quick_save", { p_id: data.id, p_exclude: words }), "✅ استثناها ذخیره شد.");
      return true;
    }
    case "au_new_t":
      if (text.length < 2) break;
      await rpc("session_put", { p_user: user, p_state: "au_new_w", p_data: { title: text.slice(0, 60) } });
      await reply({ text: "🔑 کلمه‌هاش رو با «،» جدا کن (مثلاً: ترافیک، traffic).", reply_markup: cancelKb });
      return true;
    case "au_new_w": {
      const words = parsePhrases(text);
      if (!words.length) break;
      await rpc("session_put", { p_user: user, p_state: "au_new_a", p_data: { ...data, words } });
      await reply({ text: "✏️ حالا متن جواب رو بفرست (لینک‌ها کامل).", reply_markup: cancelKb });
      return true;
    }
    case "au_new_a":
      if (text.length < 4) break;
      await done(
        await rpc("quick_save", { p_title: data.title, p_words: data.words || [], p_answer: text.slice(0, 1500) }),
        "✅ موضوع جدید ساخته شد.",
      );
      return true;
    default:
      await rpc("session_clear", { p_user: user }).catch(() => null);
      return false;
  }
  await reply({ text: "متن کوتاهه؛ کامل‌تر بنویس.", reply_markup: cancelKb });
  return true;
}
