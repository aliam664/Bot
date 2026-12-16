// «✍️ پیش‌نویس از جواب ادمین»: a group admin answered a question the bot stayed silent on →
// a PENDING card for the bot admins.
//
//   1. rules, no AI (draftFrom): an admin replied, the reply is long enough, not «بیا پی‌وی»,
//      the asker did not say «نشد» — test accounts and the bot itself are left out;
//   2. the AI reads the whole conversation, decides whether the admin really solved a problem,
//      and writes the card: a clear, searchable problem, the solution step by step in the
//      admin's own facts, category and keywords (kb_judge.ts DRAFT_PROMPT);
//   3. grounding: every link / number / setting name of that solution must be in the
//      conversation (nothing invented), then an independent AI judge confirms the card;
//   4. the card waits for review with the admin's original words next to it.
// No free AI slot → the question waits (looked at again in 15 minutes, within its window).
//
// Runs on the minute tick (job.ts, only when uhm_ai_learn_due()). The rules here are pure
// (draftFrom) so tests can feed them threads; uhm_ai_learn_take / _done do the claiming,
// the 10–120 minute window and the limits (learn_daily a day, none while 5 drafts wait).
import { helpersOf } from "./auto.ts";
import { notifyAdmins, rpc } from "./clients.ts";
import { BOT_ID } from "./config.ts";
import { isNonSolution, kbWords, type Photo, sameProblem, termsOf } from "./kb.ts";
import { cardView } from "./kb_admin.ts";
import {
  type AiDraft,
  draftMessages,
  grounding,
  ignoredUser,
  parseDraft,
  VERIFY_MIN_SCORE,
  verifyCards,
} from "./kb_judge.ts";
import { renderThread, type Row } from "./kb_learn.ts";
import { complete } from "./pool.ts";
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
  | { ok: false; reason: "no_admin" | "no_question" | "short" | "non_solution" | "failed" | "ignored" };

const at = (m: ThreadMsg) => Date.parse(m.sent_at);

/**
 * The admin's answer to a question: the first admin who replied to it, their direct replies
 * and the lines they sent right after (≤ FOLLOW_SEC apart, not replying to someone else).
 * The asker saying «نشد» afterwards drops it; «مرسی، درست شد» marks it confirmed.
 */
export function draftFrom(it: LearnItem, admins: Set<string>): Draft {
  if (ignoredUser(it.user_id, BOT_ID)) return { ok: false, reason: "ignored" };
  const thread = [...(it.thread || [])].filter((m) => !ignoredUser(m.user_id, BOT_ID))
    .sort((a, b) => at(a) - at(b) || a.message_id - b.message_id);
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

/** The conversation as the AI sees it: the question first, people as letters, ★ = group admin. */
export function transcriptOf(it: LearnItem, admins: Set<string>, photos: Map<string, Photo>): string {
  const rows: Row[] = [
    {
      id: it.message_id,
      user: it.user_id,
      reply: null,
      kind: "text",
      body: it.body || "",
      file: null,
      uid: null,
      album: null,
      at: "",
    },
    ...[...(it.thread || [])]
      .filter((m) => !ignoredUser(m.user_id, BOT_ID))
      .sort((a, b) => at(a) - at(b) || a.message_id - b.message_id)
      .map((m): Row => ({
        id: m.message_id,
        user: m.user_id,
        reply: m.reply_to,
        kind: m.kind === "photo" ? "photo" : "text",
        body: m.body || "",
        file: m.file_id || null,
        uid: m.file_uid || null,
        album: null,
        at: m.sent_at,
      })),
  ];
  return renderThread(1, { rows, ids: rows.map((r) => r.id) }, admins, photos);
}

export type Written =
  | { ok: true; card: AiDraft; photos: Photo[]; verified: boolean; score: number; calls: number; tokens: number }
  | { ok: false; reason: string; busy?: boolean; calls: number; tokens: number };

/**
 * The AI writes the card from the conversation, the grounding check and a second AI pass
 * (another provider when possible) decide whether it is worth an admin's review.
 */
export async function writeCard(it: LearnItem, d: Extract<Draft, { ok: true }>, admins: Set<string>): Promise<Written> {
  const refs = new Map<string, Photo>();
  const transcript = transcriptOf(it, admins, refs);
  const r = await complete(draftMessages(transcript), {
    maxTokens: 900,
    budgetMs: 40_000,
    callTimeoutMs: 30_000,
    attempts: 3,
    raw: true,
    temperature: 0.1,
    prefer: "groq",
    tier: "bg",
  });
  if (!r.ok) return { ok: false, reason: "busy", busy: true, calls: 0, tokens: 0 };
  let calls = 1, tokens = r.tokens;
  const card = parseDraft(r.text);
  if (!card) return { ok: false, reason: "ai_unreadable", calls, tokens };
  if (!card.keep) return { ok: false, reason: `ai:${card.why || "not a solution"}`.slice(0, 120), calls, tokens };
  const g = grounding(card.a, transcript);
  if (!g.ok) return { ok: false, reason: `ungrounded:${g.issues[0]}`.slice(0, 120), calls, tokens };

  const v = await verifyCards(transcript, [card]);
  let verified = false, score = Math.min(card.s, 70);
  if (v.ok) {
    calls++;
    tokens += v.tokens;
    const c = v.checks[0];
    if (!c.keep || c.s < VERIFY_MIN_SCORE) {
      return { ok: false, reason: `judge:${c.why || "rejected"}`.slice(0, 120), calls, tokens };
    }
    verified = true;
    score = Math.min(card.s, c.s);
  }
  // photos: the admin's own pictures the AI chose, or all of them when the solution points at them
  const own = new Set(d.photos.map((p) => p.file_id));
  let photos = card.p.map((p) => refs.get(p)).filter((p): p is Photo => !!p && own.has(p.file_id));
  if (!photos.length && /عکس/.test(card.a)) photos = d.photos;
  return { ok: true, card, photos: photos.slice(0, 4), verified, score, calls, tokens };
}

/** The note above the card in the admins' private chat. */
export function draftNote(
  it: LearnItem,
  d: Extract<Draft, { ok: true }>,
  similar: { id: number } | null,
  verified = true,
) {
  const original = d.solution.length > 400 ? `${d.solution.slice(0, 400)}…` : d.solution;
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
    `🤖 کارت رو هوش مصنوعی از کل گفتگو نوشته${
      verified ? " و یه داور دوم با گفتگو چکش کرده" : " (داور دوم در دسترس نبود)"
    }؛ لینک‌ها و اعدادش همه تو گفتگو بودن.`,
    `<blockquote>${esc(original)}</blockquote>`,
    "☝️ متن اصلی ادمین. اگه کارت درسته ✅ تأیید رو بزنید.",
  ].filter(Boolean).join("\n");
}

/** One tick: claim due questions, let the AI write the cards, tell the bot admins. */
export async function runLearn(): Promise<{ taken: number; drafts: number; skipped: Record<string, number> }> {
  const r = await rpc("learn_take", { p_limit: 5 }).catch(() => null);
  const items: LearnItem[] = r?.items || [];
  let room = Number(r?.room || 0);
  const skipped: Record<string, number> = {};
  let drafts = 0, calls = 0, tokens = 0;
  const deadline = Date.now() + 110_000;
  for (const it of items) {
    const helpers = await helpersOf(Number(it.chat_id));
    const d = draftFrom(it, helpers.ids);
    if (!d.ok) {
      // no admin reply yet: stays 'checked', looked at again in 15 minutes
      if (d.reason !== "no_admin") await rpc("learn_done", { p_id: it.id, p_state: "skip", p_note: d.reason });
      skipped[d.reason] = (skipped[d.reason] || 0) + 1;
      continue;
    }
    if (room <= 0 || Date.now() > deadline) break;
    const w = await writeCard(it, d, helpers.ids);
    calls += w.calls;
    tokens += w.tokens;
    if (!w.ok) {
      const key = w.reason.split(":")[0];
      skipped[key] = (skipped[key] || 0) + 1;
      if (w.busy) break; // no free AI slot: these questions wait for a later tick
      await rpc("learn_done", { p_id: it.id, p_state: "skip", p_note: w.reason });
      continue;
    }
    const words = kbWords(`${w.card.q} ${w.card.k}`);
    const found = words.length
      ? await rpc("kb_search", { p_words: words, p_limit: 3, p_status: "any" }).catch(() => null)
      : null;
    const similar = (found?.items || []).find((x: any) =>
      x.status !== "rejected" && (sameProblem(x.problem, w.card.q) || sameProblem(x.problem, it.body))
    );
    const card = await rpc("kb_card_add", {
      p_chat: it.chat_id,
      p_problem: w.card.q,
      p_solution: w.card.a,
      p_category: w.card.c,
      p_keywords: w.card.k,
      p_terms_a: termsOf(w.card.q, w.card.k),
      p_terms_b: termsOf(w.card.a),
      p_photos: w.photos,
      p_source: "reply",
      p_status: "pending",
      p_confidence: Math.min(95, w.score + (d.confirmed ? 5 : 0)),
      p_by: d.by,
    });
    if (!card?.id) continue;
    await rpc("learn_done", { p_id: it.id, p_state: "draft", p_card: card.id });
    room--;
    drafts++;
    const c = await rpc("kb_card_get", { p_id: card.id }).catch(() => null);
    const view = cardView(
      c || { ...card, problem: w.card.q, solution: w.card.a, status: "pending", source: "reply" },
      draftNote(it, d, similar ? { id: Number(similar.id) } : null, w.verified),
    );
    await notifyAdmins(view.text, view.reply_markup);
  }
  if (calls) await rpc("kb_note", { p_scope: "kb_calls", p_n: calls }).catch(() => null);
  if (tokens) await rpc("kb_note", { p_scope: "kb_tokens", p_n: tokens }).catch(() => null);
  return { taken: items.length, drafts, skipped };
}

/** Panel line (auto_admin.ts). */
export const learnLine = (s: any, drafts: number) =>
  `✍️ <b>پیش‌نویس از جواب ادمین:</b> ${s.learn ? "✅ روشن" : "⏸ خاموش"} · حداکثر ${faNum(s.learn_daily ?? 10)} در روز${
    drafts ? ` · ${faNum(drafts)} منتظر تأیید` : ""
  }\n<i>${esc("وقتی ربات ساکت موند و ادمین جواب داد، هوش مصنوعی از اون گفتگو کارت پیش‌نویس می‌سازه و چکش می‌کنه.")}</i>`;
