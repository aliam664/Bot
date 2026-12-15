// Admin panel «🎭 استیکرها» ("ai:st…" buttons, the "st_note" private-chat session) and the
// stickers the bot admins send in the bot's private chat:
//   • a sticker → its card: what the bot understood (or «در صف بررسی»), the tag and strength
//     buttons (an admin's choice is locked), «✍️ معنیش رو بگم» (the admin's own description
//     always wins), off / on, «📦 کل پک رو اضافه کن» (getStickerSet → everything queued for the
//     background analysis);
//   • the panel: off / mild / medium / spicy, learning from the groups, teasing game losses,
//     the numbers (ready / queued / off, per tag, today), the packs (off / on, 🗑 delete).
import { answerCallback, rpc, tg } from "./clients.ts";
import { textOf } from "./kb.ts";
import { esc, faNum } from "./text.ts";
import { stickerOf, TAG_EMOJI, TAG_FA, TAGS } from "./stickers.ts";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;
type Button = { text: string; callback_data: string };
const b = (text: string, callback_data: string): Button => ({ text, callback_data });
const kb = (rows: Button[][]) => ({ inline_keyboard: rows });
const cut = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + " …" : t;
};

export const MODE_LABEL: Record<string, string> = {
  off: "⏸ خاموش",
  mild: "🟡 ملایم",
  medium: "🟠 متوسط",
  spicy: "🔴 تند",
};
const MODE_ORDER = ["off", "mild", "medium", "spicy"];
const MODE_NOTE: Record<string, string> = {
  off: "ربات هیچ استیکری نمی‌فرسته (یادگیری ادامه داره).",
  mild: "فقط استیکرهای دوستانه (شدت ۱).",
  medium: "تا شدت ۲؛ برای کسایی که کل‌کل دوست دارن تا ۳.",
  spicy: "تا شدت ۳ (کری و مسخره‌ی جدی)، برای بقیه هم.",
};
const STATE_LABEL: Record<string, string> = {
  ready: "✅ آماده",
  new: "⏳ در صف بررسی",
  disabled: "⏸ خاموش",
  failed: "⚠️ بررسی نشد",
};
const SOURCE_LABEL: Record<string, string> = { admin: "ادمین", pack: "پک", group: "یادگرفته از گروه" };

// ─── the panel ───────────────────────────────────────────────────────────────────────
export function stickerView(v: any, note = "") {
  const s = v?.settings || {};
  const st = v?.states || {};
  const n = (k: string) => Number(st[k] || 0);
  const tags = TAGS.filter((t) => Number(v?.tags?.[t]) > 0)
    .map((t) => `${TAG_EMOJI[t]} ${TAG_FA[t]} ${faNum(v.tags[t])}`);
  const sources = Object.keys(SOURCE_LABEL).filter((k) => Number(v?.sources?.[k]) > 0)
    .map((k) => `${SOURCE_LABEL[k]} ${faNum(v.sources[k])}`);
  const today = v?.today || {};
  const packs: any[] = (v?.packs || []).slice(0, 8);
  const mode = String(s.mode || "medium");
  const text = `🎭 <b>استیکرها</b>
━━━━━━━━━━━━━━
${s.enabled === false ? "⚠️ دستیار خاموشه؛ استیکر هم فرستاده نمی‌شه.\n\n" : ""}🎭 <b>فرستادن:</b> ${
    MODE_LABEL[mode] || mode
  }
${MODE_NOTE[mode] || ""}
هوش مصنوعی خودش تصمیم می‌گیره کِی استیکر به‌جاست (حتی کنار هر جواب، اگه بخوره)؛ زیر جواب فنی، تذکر رفتاری، پیام ناراحت و برای تازه‌واردها استیکر مسخره نمی‌فرسته. بین دو استیکر تو گروه حداقل ۱۲ ثانیه و برای هر نفر ۴۰ ثانیه فاصله‌ست و استیکر تکراری نمی‌فرسته.

🧠 <b>یادگیری از گروه:</b> ${s.learn === false ? "⏸ خاموش" : "✅ روشن"}
استیکرهایی که اعضا تو گروه می‌فرستن رو با موقعیتش یاد می‌گیره؛ هر استیکر یه بار با هوش مصنوعی (مدل‌های رایگان) بررسی می‌شه: چی نشون می‌ده، چه حسی داره، کِی بفرستتش و کِی نه، شدت مسخره (۱ تا ۳). استیکر زشت یا سیاسی خودکار خاموش می‌شه.
🎮 <b>کری باخت بازی:</b> ${s.loss === false ? "⏸ خاموش" : "✅ روشن"}
بازنده‌ی دوز و دوئل گاهی یه استیکر «باخت» زیر پیام بازی می‌گیره (هر نفر حداکثر هر ۱۰ دقیقه یه بار).

📚 ${STATE_LABEL.ready} ${faNum(n("ready"))} · ${STATE_LABEL.new} ${faNum(n("new"))} · ${STATE_LABEL.disabled} ${
    faNum(n("disabled"))
  }${n("failed") ? ` · ${STATE_LABEL.failed} ${faNum(n("failed"))}` : ""}${
    sources.length ? `\n${sources.join(" · ")}` : ""
  }${tags.length ? `\n${tags.join(" · ")}` : ""}
📊 امروز: ${faNum(Number(today.sticker_chat || 0))} تو گپ · ${faNum(Number(today.sticker_loss || 0))} برای باخت · ${
    faNum(Number(today.sticker_learned || 0))
  } بررسی شد${
    packs.length
      ? `\n\n<b>پک‌ها:</b>\n${
        packs.map((p, i) =>
          `${faNum(i + 1)}. ${esc(cut(p.title || p.name, 40))} — ${faNum(p.ready)}/${faNum(p.total)} آماده${
            p.state === "disabled" ? " ⏸" : ""
          }`
        ).join("\n")
      }`
      : ""
  }

➕ برای یاد دادن، یه استیکر همین‌جا بفرست: معنیش رو می‌گی یا کل پکش رو اضافه می‌کنی.${note ? `\n\n${note}` : ""}`;
  const packRows = packs.map((p, i) => [
    b(`${p.state === "disabled" ? "▶️" : "⏸"} ${faNum(i + 1)}. ${cut(p.title || p.name, 22)}`, `ai:st:ps:${i}`),
    b("🗑", `ai:st:pd:${i}`),
  ]);
  return {
    text,
    ...HTML,
    reply_markup: kb([
      [b(`🎭 ${MODE_LABEL[mode] || mode}`, "ai:st:m")],
      [
        b(`🧠 یادگیری: ${s.learn === false ? "⏸" : "✅"}`, "ai:st:l"),
        b(`🎮 کری باخت: ${s.loss === false ? "⏸" : "✅"}`, "ai:st:g"),
      ],
      ...packRows,
      [b("🔄 بروزرسانی", "ai:st"), b("« پنل", "ai:p")],
    ]),
  };
}

// ─── one sticker ─────────────────────────────────────────────────────────────────────
export function stickerCard(s: any, note = "") {
  if (!s?.uid) {
    return {
      text: "⚠️ این استیکر پیدا نشد (شاید پکش حذف شده).",
      ...HTML,
      reply_markup: kb([[b("« استیکرها", "ai:st")]]),
    };
  }
  const tag = TAGS.includes(s.tag) ? s.tag : null;
  const ctx: string[] = (Array.isArray(s.contexts) ? s.contexts : []).slice(-2);
  const pack = s.pack?.title || s.set_name;
  const text = `🎭 <b>استیکر ${esc(s.emoji || "")}</b>
${
    pack
      ? `📦 پک: ${esc(cut(pack, 60))} · ${faNum(Number(s.set_known || 0))} تاش رو می‌شناسم${
        s.pack?.state === "disabled" ? " (پک خاموشه)" : ""
      }\n`
      : ""
  }وضعیت: ${STATE_LABEL[s.state] || s.state} · منبع: ${SOURCE_LABEL[s.source] || s.source}
برچسب: ${
    tag ? `${TAG_EMOJI[tag as keyof typeof TAG_EMOJI]} ${TAG_FA[tag as keyof typeof TAG_FA]}` : "—"
  } · شدت مسخره: ${faNum(s.intensity || 1)}${s.locked ? " 🔒 (دست تو)" : ""}${
    s.note ? `\n✍️ توضیح تو: ${esc(cut(s.note, 200))}` : ""
  }${s.meaning ? `\n🤖 برداشت هوش مصنوعی: ${esc(cut(s.meaning, 160))}` : ""}${
    s.use_when ? `\n✅ کِی: ${esc(cut(s.use_when, 160))}` : ""
  }${s.avoid ? `\n🚫 کِی نه: ${esc(cut(s.avoid, 120))}` : ""}${
    s.safe === false ? "\n⚠️ هوش مصنوعی این رو مناسب ندونست." : ""
  }${Number(s.seen) ? `\n👥 اعضا ${faNum(s.seen)} بار تو گروه فرستادنش` : ""}${
    Number(s.uses) ? ` · ربات ${faNum(s.uses)} بار فرستاده` : ""
  }${ctx.length ? `\n💬 آخرین موقعیت: ${esc(cut(ctx[ctx.length - 1], 120))}` : ""}${note ? `\n\n${note}` : ""}`;
  const uid = String(s.uid);
  const tagButton = (t: typeof TAGS[number], i: number) =>
    b(`${t === tag ? "✓ " : ""}${TAG_EMOJI[t]} ${TAG_FA[t]}`, `ai:st:t:${uid}:${i}`);
  return {
    text,
    ...HTML,
    reply_markup: kb([
      TAGS.slice(0, 4).map((t, i) => tagButton(t, i)),
      TAGS.slice(4).map((t, i) => tagButton(t, i + 4)),
      [1, 2, 3].map((k) => b(`${Number(s.intensity) === k ? "✓ " : ""}شدت ${faNum(k)}`, `ai:st:i:${uid}:${k}`)),
      [
        b("✍️ معنیش رو بگم", `ai:st:n:${uid}`),
        s.state === "disabled" ? b("▶️ استفاده کن", `ai:st:on:${uid}`) : b("⏸ استفاده نکن", `ai:st:off:${uid}`),
      ],
      ...(s.set_name && !s.pack?.name ? [[b("📦 کل پک رو اضافه کن", `ai:st:pa:${uid}`)]] : []),
      ...(s.set_name && s.pack?.name ? [[b("📦 دوباره خوندن پک", `ai:st:pa:${uid}`)]] : []),
      [b("« استیکرها", "ai:st")],
    ]),
  };
}

/** A sticker an admin sent in private: kept and its card shown. */
export async function stickerPrivate(m: any): Promise<boolean> {
  const st = stickerOf(m);
  if (!st) return false;
  await rpc("session_clear", { p_user: m.from.id }).catch(() => null);
  const s = await rpc("sticker_add", {
    p_uid: st.uid,
    p_file_id: st.file_id,
    p_set: st.set,
    p_emoji: st.emoji,
    p_kind: st.kind,
    p_thumb: st.thumb,
    p_by: m.from.id,
  }).catch(() => null);
  const fresh = s?.state === "new" && !s?.meaning;
  await tg("sendMessage", {
    chat_id: m.chat.id,
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
    ...stickerCard(
      s,
      fresh ? "⏳ تو صف بررسی هوش مصنوعیه (معمولاً زیر یه دقیقه). اگه خودت معنیش رو بگی، حرف تو ملاکه." : "",
    ),
  });
  return true;
}

/** «📦 کل پک رو اضافه کن»: every sticker of the set, queued for the analysis. */
async function addPack(uid: string, by: number): Promise<string> {
  const s = await rpc("sticker_get", { p_uid: uid }).catch(() => null);
  if (!s?.set_name) return "⚠️ این استیکر پک نداره.";
  const set = await tg("getStickerSet", { name: s.set_name }).catch(() => null);
  if (!set?.stickers?.length) return "⚠️ نتونستم پک رو از تلگرام بگیرم.";
  const items = set.stickers.filter((x: any) => !x.type || x.type === "regular").slice(0, 200).map((x: any) => ({
    uid: x.file_unique_id,
    file_id: x.file_id,
    emoji: x.emoji || "",
    kind: x.is_video ? "video" : x.is_animated ? "animated" : "static",
    thumb: (x.thumbnail || x.thumb)?.file_id || null,
  }));
  const r = await rpc("sticker_pack_add", {
    p_name: s.set_name,
    p_title: String(set.title || s.set_name).slice(0, 128),
    p_by: by,
    p_items: items,
  }).catch(() => null);
  if (!r) return "⚠️ ذخیره‌ی پک نشد؛ دوباره امتحان کن.";
  return `📦 پک «${esc(cut(set.title || s.set_name, 60))}»: ${faNum(r.added)} استیکر تازه اضافه شد (کل: ${
    faNum(r.total)
  }). ${Number(r.queued) ? `${faNum(r.queued)} تا تو صف بررسی‌ان؛ هر دقیقه چندتاشون بررسی می‌شن.` : "همه آماده‌ان."}`;
}

// ─── buttons ─────────────────────────────────────────────────────────────────────────
export async function stickerCallback(q: any, parts: string[]) {
  const msg = q.message;
  const [action = "", arg = "", arg2 = ""] = parts;
  const edit = (payload: Record<string, unknown>) =>
    tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, ...payload });
  const view = () => rpc("sticker_view");
  const card = async (uid: string, note = "") => edit(stickerCard(await rpc("sticker_get", { p_uid: uid }), note));
  const packAt = async (i: string) => ((await view())?.packs || [])[Number(i)];

  switch (action) {
    case "":
      await answerCallback(q);
      return edit(stickerView(await view()));
    case "m": {
      const cur = String((await view())?.settings?.mode || "medium");
      const next = MODE_ORDER[(MODE_ORDER.indexOf(cur) + 1) % MODE_ORDER.length];
      await rpc("sticker_settings", { p_mode: next });
      await answerCallback(q, MODE_LABEL[next]);
      return edit(stickerView(await view()));
    }
    case "l": {
      const cur = (await view())?.settings?.learn !== false;
      await rpc("sticker_settings", { p_learn: !cur });
      await answerCallback(q, cur ? "یادگیری خاموش شد" : "یادگیری روشن شد");
      return edit(stickerView(await view()));
    }
    case "g": {
      const cur = (await view())?.settings?.loss !== false;
      await rpc("sticker_settings", { p_loss: !cur });
      await answerCallback(q, cur ? "کری باخت خاموش شد" : "کری باخت روشن شد");
      return edit(stickerView(await view()));
    }
    case "ps": {
      const p = await packAt(arg);
      if (!p) return answerCallback(q, "پیدا نشد");
      await rpc("sticker_pack_set", { p_name: p.name, p_state: p.state === "disabled" ? "active" : "disabled" });
      await answerCallback(q, p.state === "disabled" ? "پک روشن شد" : "پک خاموش شد");
      return edit(stickerView(await view()));
    }
    case "pd": {
      const p = await packAt(arg);
      if (!p) return answerCallback(q, "پیدا نشد");
      await answerCallback(q);
      return edit({
        text: `🗑 پک «${esc(cut(p.title || p.name, 60))}» با ${faNum(p.total)} استیکرش حذف بشه؟`,
        ...HTML,
        reply_markup: kb([[b("✅ آره، حذف کن", `ai:st:pdy:${arg}`), b("✖️ نه", "ai:st")]]),
      });
    }
    case "pdy": {
      const p = await packAt(arg);
      const n = p ? Number(await rpc("sticker_pack_delete", { p_name: p.name }).catch(() => 0)) || 0 : 0;
      await answerCallback(q, p ? "حذف شد" : "پیدا نشد");
      return edit(stickerView(await view(), p ? `🗑 پک حذف شد (${faNum(n)} استیکر).` : ""));
    }
    case "t": {
      const tag = TAGS[Number(arg2)];
      if (!tag) return answerCallback(q);
      await rpc("sticker_set", { p_uid: arg, p_tag: tag });
      await answerCallback(q, `برچسب: ${TAG_FA[tag]}`);
      return card(arg);
    }
    case "i": {
      const k = Number(arg2);
      if (!(k >= 1 && k <= 3)) return answerCallback(q);
      await rpc("sticker_set", { p_uid: arg, p_intensity: k });
      await answerCallback(q, `شدت ${faNum(k)}`);
      return card(arg);
    }
    case "off":
    case "on":
      await rpc("sticker_set", { p_uid: arg, p_state: action === "off" ? "disabled" : "ready" });
      await answerCallback(q, action === "off" ? "دیگه فرستاده نمی‌شه" : "دوباره استفاده می‌شه");
      return card(arg);
    case "n":
      await rpc("session_put", { p_user: q.from.id, p_state: "st_note", p_data: { uid: arg } });
      await answerCallback(q);
      return tg("sendMessage", {
        chat_id: msg.chat.id,
        text:
          "✍️ بگو این استیکر یعنی چی و کِی بفرستمش (مثلاً «وقتی یکی تو بازی می‌بازه و کری می‌خونه»). حرف تو همیشه بر برداشت هوش مصنوعی مقدمه.",
        ...HTML,
        reply_markup: kb([[b("✖️ انصراف", "ai:st:x")]]),
      });
    case "pa": {
      await answerCallback(q, "در حال گرفتن پک…");
      return card(arg, await addPack(arg, q.from.id));
    }
    case "x":
      await rpc("session_clear", { p_user: q.from.id }).catch(() => null);
      await answerCallback(q, "لغو شد");
      return edit(stickerView(await view()));
    default:
      return answerCallback(q);
  }
}

/** The admin's description of a sticker ("st_note" session). */
export async function stickerSessionMessage(m: any, session: any): Promise<boolean> {
  if (session.state !== "st_note") return false;
  const uid = String(session.data?.uid || "");
  const note = textOf(m).trim();
  if (!uid || !note) {
    await tg("sendMessage", { chat_id: m.chat.id, text: "متن توضیح رو بفرست (یا «انصراف»)." });
    return true;
  }
  await rpc("session_clear", { p_user: m.from.id }).catch(() => null);
  const s = await rpc("sticker_set", { p_uid: uid, p_note: note.slice(0, 300) }).catch(() => null);
  await tg("sendMessage", {
    chat_id: m.chat.id,
    ...stickerCard(s, "✅ ثبت شد؛ تو بررسی بعدی (معمولاً زیر یه دقیقه) برچسبش با توضیح تو تنظیم می‌شه."),
  });
  return true;
}
