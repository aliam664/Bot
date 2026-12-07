// «✍️ پیش‌نویس از جواب ادمین»: a group admin answered a question the bot stayed silent on →
// a PENDING card with the admin's words kept verbatim (no AI, links untouched) for the bot admins.
//
// Runs on the minute tick (job.ts, only when uhm_ai_learn_due()). The rules here are pure
// (draftFrom) so tests can feed them threads; uhm_ai_learn_take / _done do the claiming,
// the 10–120 minute window and the limits (learn_daily a day, none while 5 drafts wait).
import { helpersOf } from "./auto.ts";
import { notifyAdmins, rpc } from "./clients.ts";
import { isNonSolution, kbWords, type Photo, sameProblem, termsOf } from "./kb.ts";
import { cardView } from "./kb_admin.ts";
import { esc, faNum, normalizeQuestion } from "./text.ts";

/** An admin's next lines belong to the answer if they come within this many seconds. */
export const FOLLOW_SEC = 180;
/** Shorter answers (without a photo) are not worth a card: «آره»، «پیوی»، «کانالو ببین». */
export const MIN_SOLUTION = 15;
/** A question this short is a tag or «سلام» — no problem to store. */
export const MIN_PROBLEM = 8;

const THANKS =
  /(مرسی|ممنون|دمت گرم|دمتون گرم|حل شد|درست شد|اوکی شد|ok شد|جواب داد|ایول|عالی شد|سپاس|thanks|thank you|thx)/i;
const FAILED = /(نشد|نمیشه|درست نشد|حل نشد|کار نکرد|فرقی نکرد|بازم|هنوزم|همچنان|not work|didn'?t work)/i;

export interface ThreadMsg {
  message_id: number;
  user_id: number | null;
  reply_to: number | null;
  kind: "text" | "photo";
  body: string;
  file_id?: string | null;
  file_uid?: string | null;
  sent_at: string;
  direct: boolean;
}

export interface LearnItem {
  id: number;
  chat_id: number;
  message_id: number;
  user_id: number;
  body: string;
  outcome: string;
  thread: ThreadMsg[];
}

export type Draft =
  | { ok: true; by: number; solution: string; photos: Photo[]; confirmed: boolean; messages: number[] }
  | { ok: false; reason: "no_admin" | "no_question" | "short" | "non_solution" | "failed" };

const at = (m: ThreadMsg) => Date.parse(m.sent_at);

/**
 * The admin's answer to a question: the first admin who replied to it, their direct replies
 * and the lines they sent right after (≤ FOLLOW_SEC apart, not replying to someone else).
 * The asker saying «نشد» afterwards drops it; «مرسی، درست شد» marks it confirmed.
 */
export function draftFrom(it: LearnItem, admins: Set<string>): Draft {
  const thread = [...(it.thread || [])].sort((a, b) => at(a) - at(b) || a.message_id - b.message_id);
  const first = thread.find((m) => m.direct && m.user_id !== null && admins.has(String(m.user_id)));
  if (!first) return { ok: false, reason: "no_admin" };
  if (normalizeQuestion(it.body || "").replace(/\s/g, "").length < MIN_PROBLEM) {
    return { ok: false, reason: "no_question" };
  }

  const by = Number(first.user_id);
  const parts: ThreadMsg[] = [first];
  const ids = new Set([it.message_id, first.message_id]);
  let last = at(first);
  for (const m of thread) {
    if (m === first || m.user_id !== by || at(m) < at(first)) continue;
    const belongs = m.direct || (at(m) - last <= FOLLOW_SEC * 1000 && (m.reply_to === null || ids.has(m.reply_to)));
    if (!belongs) continue;
    parts.push(m);
    ids.add(m.message_id);
    last = Math.max(last, at(m));
  }

  const lines = parts.map((m) => String(m.body || "").trim()).filter(Boolean);
  const photos: Photo[] = parts.filter((m) => m.kind === "photo" && m.file_id).map((m) => ({
    file_id: String(m.file_id),
    uid: m.file_uid || null,
  }));
  let solution = lines.join("\n");
  if (!photos.length) {
    if (solution.replace(/\s/g, "").length < MIN_SOLUTION) return { ok: false, reason: "short" };
    if (isNonSolution(solution)) return { ok: false, reason: "non_solution" };
  } else if (!solution) {
    solution = "عکس زیر رو ببین 👇";
  }

  const later = thread.filter((m) => m.user_id === it.user_id && at(m) > at(first)).map((m) => m.body || "");
  if (later.some((t) => FAILED.test(t) && !/(درست شد|حل شد)/.test(t))) return { ok: false, reason: "failed" };
  return {
    ok: true,
    by,
    solution: solution.slice(0, 2000),
    photos: photos.slice(0, 4),
    confirmed: later.some((t) => THANKS.test(t)),
    messages: parts.map((m) => m.message_id),
  };
}

const link = (chat: number, message: number) => `https://t.me/c/${String(chat).replace(/^-100/, "")}/${message}`;

/** The note above the card in the admins' private chat. */
export function draftNote(it: LearnItem, d: Extract<Draft, { ok: true }>, similar: { id: number } | null) {
  return [
    "✍️ <b>پیش‌نویس از جواب ادمین تو گروه</b>",
    `ربات جواب این سوال رو نداد؛ <a href="${link(it.chat_id, it.message_id)}">سوال</a> · ` +
    `<a href="${link(it.chat_id, d.messages[0])}">جواب ادمین</a>${
      d.messages.length > 1 ? ` (${faNum(d.messages.length)} پیام)` : ""
    }`,
    d.confirmed ? "✔ سوال‌کننده گفت مشکلش حل شد." : "",
    similar
      ? `🔁 شبیه کارت #${faNum(similar.id)} است — شاید بهتر باشه این راه‌حل رو به همون اضافه کنید و این یکی رو رد کنید.`
      : "",
    "متن راه‌حل همونیه که ادمین نوشته (بدون تغییر). اگه درسته ✅ تأیید رو بزنید.",
  ].filter(Boolean).join("\n");
}

/** One tick: claim due questions, make drafts, tell the bot admins. */
export async function runLearn(): Promise<{ taken: number; drafts: number; skipped: Record<string, number> }> {
  const r = await rpc("learn_take", { p_limit: 5 }).catch(() => null);
  const items: LearnItem[] = r?.items || [];
  let room = Number(r?.room || 0);
  const skipped: Record<string, number> = {};
  let drafts = 0;
  for (const it of items) {
    const helpers = await helpersOf(Number(it.chat_id));
    const d = draftFrom(it, helpers.ids);
    if (!d.ok) {
      // no admin reply yet: stays 'checked', looked at again in 15 minutes
      if (d.reason !== "no_admin") await rpc("learn_done", { p_id: it.id, p_state: "skip", p_note: d.reason });
      skipped[d.reason] = (skipped[d.reason] || 0) + 1;
      continue;
    }
    if (room <= 0) break;
    const words = kbWords(it.body);
    const found = words.length
      ? await rpc("kb_search", { p_words: words, p_limit: 3, p_status: "any" }).catch(() => null)
      : null;
    const similar = (found?.items || []).find((x: any) => x.status !== "rejected" && sameProblem(x.problem, it.body));
    const card = await rpc("kb_card_add", {
      p_chat: it.chat_id,
      p_problem: it.body.slice(0, 1000),
      p_solution: d.solution,
      p_category: "سایر",
      p_keywords: "",
      p_terms_a: termsOf(it.body),
      p_terms_b: termsOf(d.solution),
      p_photos: d.photos,
      p_source: "reply",
      p_status: "pending",
      p_confidence: d.confirmed ? 90 : 70,
      p_by: d.by,
    });
    if (!card?.id) continue;
    await rpc("learn_done", { p_id: it.id, p_state: "draft", p_card: card.id });
    room--;
    drafts++;
    const c = await rpc("kb_card_get", { p_id: card.id }).catch(() => null);
    const view = cardView(
      c || { ...card, problem: it.body, solution: d.solution, status: "pending", source: "reply" },
      draftNote(it, d, similar ? { id: Number(similar.id) } : null),
    );
    await notifyAdmins(view.text, view.reply_markup);
  }
  return { taken: items.length, drafts, skipped };
}

/** Panel line (auto_admin.ts). */
export const learnLine = (s: any, drafts: number) =>
  `✍️ <b>پیش‌نویس از جواب ادمین:</b> ${s.learn ? "✅ روشن" : "⏸ خاموش"} · حداکثر ${faNum(s.learn_daily ?? 10)} در روز${
    drafts ? ` · ${faNum(drafts)} منتظر تأیید` : ""
  }\n<i>${esc("وقتی ربات ساکت موند و ادمین جواب داد، همون جواب کارت پیش‌نویس می‌شه.")}</i>`;
