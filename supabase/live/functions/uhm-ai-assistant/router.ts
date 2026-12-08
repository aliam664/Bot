// Decides whether an update is for the assistant (called by uhm-group-fun, which
// continues the webhook chain when the answer is {handled:false}):
//   • "ai:*" buttons and admin private messages (/ai, add-key session, pasted keys)
//   • group questions: reply to the bot's message / tag @UHM009_BOT (also photos with such a
//     caption: the picture is described by a vision model, see vision.ts)
//   • knowledge base: /learn by group admins, 👍/👎 under answers ("ai:fb:*", anyone)
//   • Assetto Corsa log files (log.txt, …) in groups and private chats → rule-based
//     diagnosis (log_check.ts, no AI)
//   • 👍/👎 under automatic answers ("ai:af:*", anyone; the answers themselves come from
//     the cron job — see auto.ts)
// Group questions are answered in the background (EdgeRuntime.waitUntil) so the chain
// is not held up by the AI provider.
import { isGroupChat } from "../_shared/chat.ts";
import { answerCallback } from "./clients.ts";
import { handleAdminMessage, handleCallback } from "./admin.ts";
import { answerGroup, answerPhoto, groupTrigger } from "./group.ts";
import { background } from "./background.ts";
import { feedbackCallback, isLearn, learnInGroup } from "./kb_group.ts";
import { autoFeedback } from "./auto.ts";
import { checkLog, isLogFile } from "./log_check.ts";

export { background };

export async function handleUpdate(u: any): Promise<boolean> {
  const q = u?.callback_query;
  const m = u?.message;

  if (typeof q?.data === "string" && q.data.startsWith("ai:fb:")) {
    await feedbackCallback(q);
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:af:")) {
    await autoFeedback(q);
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:")) {
    try {
      await handleCallback(q);
    } catch (e) {
      console.error("ai callback failure", String(e));
      await answerCallback(q, "خطا؛ دوباره امتحان کن.");
    }
    return true;
  }

  if (isLogFile(m) && (m.chat?.type === "private" || isGroupChat(m.chat)) && !m.from?.is_bot) {
    await background(() => checkLog(m));
    return true;
  }

  if (m?.chat?.type === "private") {
    try {
      return await handleAdminMessage(m);
    } catch (e) {
      // The message was already claimed (it may hold a key): never let it travel on.
      console.error("ai admin failure", String(e));
      return true;
    }
  }

  if (isGroupChat(m?.chat) && isLearn(m)) {
    await background(() => learnInGroup(m));
    return true;
  }
  if (isGroupChat(m?.chat)) {
    const t = groupTrigger(m);
    if (!t) return false;
    await background(() => (t.photo ? answerPhoto(m, t.question, t.photo) : answerGroup(m, t.question)));
    return true;
  }
  return false;
}
