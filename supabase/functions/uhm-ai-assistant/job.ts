// Cron job (uhm-ai-assistant-tick, only when uhm_ai_has_work()):
//   • a provider slot is free again → tag the people on the wait list in their groups;
//   • the knowledge base is due (interval passed, assistant idle) → learn from the group's
//     recent conversations, after the response (the run can take a minute or two);
//   • new / edited cards without an embedding → make them (semantic search).
//   • a group admin answered a question the bot stayed silent on → a draft card for review
//     (auto_learn.ts), after the response.
//   • Friday from 21:00 (Tehran) → the photo of the week + the top 3 (+10 / +6 / +3 league
//     points) in each group (photo_score.ts).
//   • due reminders («ساعت ۱۰ یادم بنداز …», actions.ts) → the member is tagged in the group.
//   • the one-time photo re-score (while nobody chats with the bot): a few photos per run, then
//     the admins' «before → after» report and one note in the group (photo_score.ts).
//   • member insight («🧠 پرونده‌ی اعضا», insight.ts): a chunk of every member's group messages,
//     2 members a run, bg tier (never the chat reserve).
//   • the old «❓ بی‌جواب‌ها» rows are cleaned once by the AI (unanswered.ts).
//   • every 15 minutes the bot's rights in each group (told to the admins on a change) and the
//     deletions Telegram would refuse are dropped (health.ts).
//   • Friday from 21:30 (Tehran) → the weekly report to the bot admins (health.ts).
// Cron job uhm-ai-auto-tick ({"auto":true}, every 10 s when uhm_ai_auto_due()):
//   • automatic answers in the knowledge-base group (auto.ts), after the response.
// {"trial":true}: the automatic answers tried on the group's history (auto_trial.ts).
import { runAuto } from "./auto.ts";
import { runLearn } from "./auto_learn.ts";
import { runTrial } from "./auto_trial.ts";
import { background } from "./background.ts";
import { rpc, sendAssistant, sendGroup } from "./clients.ts";
import { reminderText } from "./actions.ts";
import { runKnowledge } from "./kb_learn.ts";
import { embedPendingCards } from "./embed.ts";
import { embedPendingBank } from "./bank.ts";
import { NOTICE_KEEP_MIN, TAGS_PER_MESSAGE } from "./config.ts";
import { esc } from "./text.ts";
import { runPhotoRescore, runPhotoWeek } from "./photo_score.ts";
import { runStickerLearning, runStickerLosses } from "./stickers.ts";
import { runInsight } from "./insight.ts";
import { runUnansweredClean } from "./unanswered.ts";
import { runHealth, runWeekly } from "./health.ts";

export function backText(users: { user_id: number; name: string }[]) {
  const tags = users.map((u) => `<a href="tg://user?id=${Number(u.user_id)}">${esc(u.name)}</a>`).join("، ");
  return `🔔 <b>دستیار ربات دوباره در دسترسه!</b>\n${tags}\n\n` +
    `الان قابلیت پاسخ‌گویی هست؛ می‌خواید سوالتون رو بپرسید؟ کافیه روی همین پیام ریپلای کنید 👇`;
}

export async function runJob() {
  const waiting = await notifyWaiting();
  let knowledge = false;
  const learn = await rpc("kb_is_due").catch(() => false);
  const vectors = await rpc("kb_emb_due").catch(() => false);
  const drafts = await rpc("learn_due").catch(() => false);
  const week = await rpc("photo_week_due").catch(() => false);
  const reminders = await runReminders();
  const losses = await runStickerLosses().catch((e) => (console.error("ai sticker losses", String(e)), 0));
  const stickers = await rpc("sticker_learn_due").catch(() => false);
  if (stickers) await background(() => runStickerLearning().then(() => undefined), { part: "sticker learning" });
  if (drafts) await background(() => runLearn(), { part: "kb drafts" });
  if (week) await background(() => runPhotoWeek(), { part: "photo of the week" });
  const rescore = await rpc("photo_rescore_due").catch(() => false);
  if (rescore) await background(() => runPhotoRescore().then(() => undefined), { part: "photo rescore" });
  const [insight, cleanup, health, weekly] = await Promise.all([
    rpc("insight_due").catch(() => false),
    rpc("unanswered_dirty_due").catch(() => false),
    rpc("health_due").catch(() => false),
    rpc("weekly_due").catch(() => false),
  ]);
  if (health) await background(() => runHealth().then(() => undefined), { part: "health check" });
  if (weekly) await background(() => runWeekly().then(() => undefined), { part: "weekly report" });
  if (cleanup) await background(() => runUnansweredClean().then(() => undefined), { part: "unanswered clean" });
  if (insight) await background(() => runInsight().then(() => undefined), { part: "member insight" });
  if (learn || vectors) {
    knowledge = !!learn;
    await background(async () => {
      if (learn) await runKnowledge();
      if (learn || vectors) await embedPendingCards(); // also the cards this run has just made
    }, { part: "knowledge base" });
  }
  // the reply bank's new sentences (meaning search when the AI is down)
  const bankVectors = await rpc("bank_emb_due").catch(() => false);
  if (bankVectors) await background(() => embedPendingBank().then(() => undefined), { part: "حافظه‌ی جواب‌ها" });
  return {
    ...waiting,
    knowledge,
    embeddings: !!vectors,
    bank_embeddings: !!bankVectors,
    drafts: !!drafts,
    photo_week: !!week,
    rescore: !!rescore,
    reminders,
    stickers: !!stickers,
    losses,
    insight: !!insight,
    unanswered_clean: !!cleanup,
    health: !!health,
    weekly: !!weekly,
  };
}

export async function runAutoJob() {
  await background(() => runAuto(), { part: "auto answers" });
  return { auto: true };
}

/** {"trial": true, "hours"?: n, "ai"?: n} — the trial on history; the report goes to the admins. */
export async function runTrialJob(body: any) {
  const hours = Math.min(Math.max(Number(body?.hours) || 24 * 7, 1), 24 * 14);
  const ai = Math.min(Math.max(Number(body?.ai ?? 20) || 0, 0), 40);
  await background(() => runTrial({ hours, ai }), { part: "auto trial" });
  return { trial: true, hours, ai };
}

/** How long a reminder stays in the group (minutes). */
export const REMIND_KEEP_MIN = 120;

/** Due reminders: the member is tagged (a reply to it is a chat turn). Each goes out once. */
export async function runReminders(): Promise<number> {
  const due = await rpc("remind_due").catch(() => false);
  if (!due) return 0;
  const items: any[] = (await rpc("remind_take", { p_limit: 30 }).catch(() => [])) || [];
  let sent = 0;
  for (const r of items) {
    const ok = await sendAssistant(
      {
        chat_id: Number(r.chat_id),
        text: reminderText(r),
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(r.message_id
          ? { reply_parameters: { message_id: Number(r.message_id), allow_sending_without_reply: true } }
          : {}),
        ...(r.thread_id ? { message_thread_id: Number(r.thread_id) } : {}),
      },
      REMIND_KEEP_MIN,
      "remind",
      Number(r.user_id),
    ).catch(() => null);
    if (ok) sent++;
  }
  if (sent) await rpc("note", { p_what: "remind_sent" }).catch(() => null);
  return sent;
}

async function notifyWaiting() {
  const r = await rpc("wait_take", { p_max: 200 });
  if (!r?.available) return { notified: 0, messages: 0 };
  const groups = new Map<string, any[]>();
  for (const it of r.items || []) {
    const k = `${it.chat_id}:${it.thread_id || ""}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  let notified = 0, messages = 0;
  for (const items of groups.values()) {
    for (let i = 0; i < items.length; i += TAGS_PER_MESSAGE) {
      const part = items.slice(i, i + TAGS_PER_MESSAGE);
      try {
        await sendGroup({
          chat_id: part[0].chat_id,
          text: backText(part),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...(part[0].thread_id ? { message_thread_id: part[0].thread_id } : {}),
        }, NOTICE_KEEP_MIN);
        notified += part.length;
        messages++;
      } catch (_) { /* bot removed from the group etc. — logged by the client */ }
    }
  }
  return { notified, messages };
}
