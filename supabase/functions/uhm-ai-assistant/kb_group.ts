// Knowledge base in the group: /learn by admins and the 👍 / 👎 buttons under answers.
//
// /learn is quiet: the command message is deleted at once and nothing is posted in the
// group — the admin gets the new card (with edit buttons) in the bot's private chat.
//   • reply to the question:  /learn <solution>   (a photo with this caption is kept)
//   • reply to an answer:     /learn              (the question is the message it replied to)
//   • without a reply:        /learn <problem> :: <solution>
import { BOT_USERNAME } from "../_shared/bot.ts";
import { ADMIN_IDS } from "../_shared/env.ts";
import { answerCallback, notifyAdmins, rpc, tgQuiet } from "./clients.ts";
import { isNonSolution, NOT_A_SOLUTION, type Photo, photoOf, textOf } from "./kb.ts";
import { cardView } from "./kb_admin.ts";
import { saveCard } from "./kb_learn.ts";

const LEARN = new RegExp(`^/learn(?:@${BOT_USERNAME})?(?:\\s+([\\s\\S]*))?$`, "i");

export const isLearn = (m: any) => LEARN.test(textOf(m));

async function canTeach(m: any): Promise<boolean> {
  if (m.sender_chat?.id && m.sender_chat.id === m.chat.id) return true; // anonymous group admin
  if (!m.from?.id || m.from.is_bot) return false;
  if (ADMIN_IDS.includes(String(m.from.id))) return true;
  const member = await tgQuiet("getChatMember", { chat_id: m.chat.id, user_id: m.from.id });
  return member?.status === "creator" || member?.status === "administrator";
}

const HELP = "📚 برای یاد دادن به دستیار:\n" +
  "• روی پیام مشکل ریپلای کن و بنویس: /learn راه‌حل…\n" +
  "• یا روی پیام جوابِ درست ریپلای کن و فقط بنویس: /learn\n" +
  "• یا بدون ریپلای: /learn مشکل :: راه‌حل";

export async function learnInGroup(m: any) {
  await tgQuiet("deleteMessage", { chat_id: m.chat.id, message_id: m.message_id });
  if (!(await canTeach(m))) return;
  const dmTo = m.from?.is_bot ? null : m.from?.id;
  const dm = (payload: Record<string, unknown>) =>
    dmTo ? tgQuiet("sendMessage", { chat_id: dmTo, link_preview_options: { is_disabled: true }, ...payload }) : null;

  const arg = (LEARN.exec(textOf(m))?.[1] || "").trim();
  const own = photoOf(m);
  const target = m.reply_to_message;
  const photos: Photo[] = own ? [own] : [];
  let problem = "", solution = "";
  if (target) {
    if (arg || own) {
      problem = textOf(target);
      solution = arg;
    } else {
      solution = textOf(target);
      const p = photoOf(target);
      if (p) photos.push(p);
      const row = await rpc("kb_inbox_get", { p_chat: m.chat.id, p_message: target.message_id }).catch(() => null);
      problem = String(row?.parent?.body || "").trim();
    }
  } else if (arg.includes("::")) {
    [problem, solution] = arg.split("::", 2).map((s) => s.trim());
  }
  if (!solution && photos.length) solution = "عکس زیر رو ببین 👇";
  if (!solution) return dm({ text: HELP });
  if (!photos.length && isNonSolution(solution)) return dm({ text: NOT_A_SOLUTION });

  const saved = await saveCard({
    chat: m.chat.id,
    problem: problem || "❔ (مشکل هنوز نوشته نشده)",
    solution,
    photos,
    source: "admin",
    status: problem ? "approved" : "pending",
    confidence: 100,
    by: dmTo,
  });
  if (!saved) return dm({ text: "⚠️ نتونستم ذخیره‌اش کنم؛ دوباره امتحان کن." });
  if (!problem) {
    if (dmTo) await rpc("session_put", { p_user: dmTo, p_state: "kb_edit_q", p_data: { id: saved.id, approve: true } });
    return dm({ text: "📚 راه‌حل رو گرفتم 👌 فقط بگو مشکلش چی بود؟ همین‌جا بنویس تا کارت فعال بشه." });
  }
  const card = await rpc("kb_card_get", { p_id: saved.id }).catch(() => null);
  if (card) return dm({ ...cardView(card, "✅ یاد گرفتم! از این به بعد این سوال رو جواب می‌دم.") });
}

/** One member's 👍 / 👎 for a card; a card with many 👎 goes back to review (admins told). */
export async function voteCard(card: number, user: number, vote: 1 | -1) {
  const r = await rpc("kb_vote", { p_card: card, p_user: user, p_vote: vote }).catch(() => null);
  if (r?.flagged && (await rpc("kb_notify_claim").catch(() => false))) {
    await notifyAdmins("📚 چند نفر گفتن یکی از جواب‌های دانشنامه مشکلشون رو حل نکرده؛ برگشت تو صف بررسی.", {
      inline_keyboard: [[{ text: "📥 بررسی", callback_data: "ai:kbr:0" }]],
    });
  }
}

/** "ai:fb:<card>:<1|0>" — anyone in the group. */
export async function feedbackCallback(q: any) {
  const [, , id, v] = String(q.data).split(":");
  const r = await rpc("kb_vote", { p_card: Number(id), p_user: q.from?.id, p_vote: v === "1" ? 1 : -1 }).catch(
    () => null,
  );
  await answerCallback(q, v === "1" ? "عالی، خوشحالم که حل شد 🙌" : "ممنون که گفتی؛ ادمین‌ها بررسیش می‌کنن 🙏");
  if (r?.flagged && (await rpc("kb_notify_claim").catch(() => false))) {
    await notifyAdmins("📚 چند نفر گفتن یکی از جواب‌های دانشنامه مشکلشون رو حل نکرده؛ برگشت تو صف بررسی.", {
      inline_keyboard: [[{ text: "📥 بررسی", callback_data: "ai:kbr:0" }]],
    });
  }
}
