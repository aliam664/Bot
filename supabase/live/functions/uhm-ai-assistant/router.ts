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
//   • chat (chat.ts): a tag of @UHM009_BOT or a reply to any message of the assistant —
//     friendly replies, bot guide, Assetto Corsa cards, behaviour rules (moderation.ts)
//   • photo contest (photo_score.ts): photo + tag / reply + «نمره بده» (or a tag + «نمره بده»
//     as a reply to the member's own photo); /photos = ranking, «ai:ph:*» its pages (anyone)
//   • stickers (stickers.ts): every sticker members send in a group is counted and learned
//     with its context (not claimed, the chain goes on); a sticker sent as a reply to the
//     assistant is a chat turn. Admins teach stickers / whole packs in private (sticker_admin.ts).
// Replies to messages that are not the assistant's (game messages) keep the old question
// flow (chat_push answers null for them, and when chat is switched off).
// Group questions are answered in the background (EdgeRuntime.waitUntil) so the chain
// is not held up by the AI provider.
import { isGroupChat } from "../_shared/chat.ts";
import { alertAdmins } from "../_shared/alert.ts";
import { alertCallback } from "./alerts.ts";
import { answerCallback, rpc } from "./clients.ts";
import { handleAdminMessage, handleCallback } from "./admin.ts";
import { answerGroup, answerPhoto, groupTrigger } from "./group.ts";
import { background } from "./background.ts";
import { feedbackCallback, isLearn, learnInGroup } from "./kb_group.ts";
import { autoFeedback } from "./auto.ts";
import { checkLog, isLogFile } from "./log_check.ts";
import { chatTrigger, runChat } from "./chat.ts";
import { clip } from "./text.ts";
import {
  faq,
  faqCallback,
  isFaq,
  isJoin,
  isMySetup,
  isSummaryAsk,
  mySetup,
  mySetupCallback,
  summary,
  welcome,
} from "./extras.ts";
import { recordSticker, stickerOf, stickerTurnText } from "./stickers.ts";
import {
  isPhotosCommand,
  photoBoard,
  photoPageCallback,
  scorePhoto,
  scoreReplyTrigger,
  scoreTrigger,
} from "./photo_score.ts";

export { background };

export async function handleUpdate(u: any): Promise<boolean> {
  const q = u?.callback_query;
  const m = u?.message;

  if (typeof q?.data === "string" && q.data.startsWith("ai:fb:")) {
    await feedbackCallback(q);
    return true;
  }
  if (q?.data === "ai:pb" && q.message?.chat) {
    // «📸 جدول عکس‌ها» under the pinned guide: the ranking as a new message (the guide stays)
    await answerCallback(q);
    const pm = { chat: q.message.chat, from: q.from, message_id: q.message.message_id, is_topic_message: false };
    await background(() => photoBoard(pm), { part: "photo board", m: pm, tell: true });
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:ph:")) {
    await photoPageCallback(q); // the photo ranking's pages (anyone)
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:af:")) {
    await autoFeedback(q);
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:my:")) {
    await mySetupCallback(q); // «🖥 سیستم من» buttons (only the owner)
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:fq:")) {
    await faqCallback(q); // /faq solutions (anyone)
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:al:")) {
    await alertCallback(q); // «🔕» under an admin alert
    return true;
  }
  if (typeof q?.data === "string" && q.data.startsWith("ai:")) {
    try {
      await handleCallback(q);
    } catch (e) {
      console.error("ai callback failure", String(e));
      await answerCallback(q, "خطا؛ دوباره امتحان کن.");
      await alertAdmins("uhm-ai-assistant", { part: "admin button", error: e, update: u, told: true });
    }
    return true;
  }

  if (isLogFile(m) && (m.chat?.type === "private" || isGroupChat(m.chat)) && !m.from?.is_bot) {
    await background(() => checkLog(m), { part: "log check", m, tell: true });
    return true;
  }

  // members' commands (groups and private): «🖥 سیستم من» and the most asked problems
  if ((m?.chat?.type === "private" || isGroupChat(m?.chat)) && m.from?.id && !m.from.is_bot) {
    if (isMySetup(m)) {
      await background(() => mySetup(m), { part: "my setup", m, tell: true });
      return true;
    }
    if (isFaq(m)) {
      await background(() => faq(m), { part: "faq", m, tell: true });
      return true;
    }
  }
  if (isJoin(m)) {
    await background(() => welcome(m), { part: "welcome", m }); // the chain goes on (other services see the join too)
    return false;
  }

  if (m?.chat?.type === "private") {
    try {
      return await handleAdminMessage(m);
    } catch (e) {
      // The message was already claimed (it may hold a key): never let it travel on.
      console.error("ai admin failure", String(e));
      await alertAdmins("uhm-ai-assistant", { part: "private message", error: e, message: m });
      return true;
    }
  }

  if (isGroupChat(m?.chat) && isLearn(m)) {
    await background(() => learnInGroup(m), { part: "learn", m, tell: true });
    return true;
  }
  if (isGroupChat(m?.chat) && isPhotosCommand(m)) {
    await background(() => photoBoard(m), { part: "photo board", m, tell: true });
    return true;
  }
  if (isSummaryAsk(m) && !m.from?.is_bot) {
    await background(() => summary(m), { part: "summary", m, tell: true }); // «@UHM009_BOT خلاصه بگو»
    return true;
  }
  if (isGroupChat(m?.chat)) {
    const st = scoreTrigger(m);
    if (st) {
      await background(() => scorePhoto(m, st), { part: "photo score", m, tell: true });
      return true;
    }
    const rt = scoreReplyTrigger(m);
    if (rt) {
      await background(() => scorePhoto(rt.msg, rt.trigger), { part: "photo score", m, tell: true });
      return true;
    }
    const sticker = m.from?.is_bot ? null : stickerOf(m);
    const ct = chatTrigger(m);
    if (sticker && ct?.sticker) {
      // what the bot knows about it goes into the turn («[استیکر 😂: خنده]»)
      const info = await recordSticker(m, sticker);
      ct.text = stickerTurnText(sticker.emoji, info);
    } else if (sticker) {
      await background(() => recordSticker(m, sticker), { part: "sticker record", m });
      return false;
    }
    if (ct) {
      const push = await rpc("chat_push", {
        p_chat: m.chat.id,
        p_user: m.from.id,
        p_message: m.message_id,
        p_text: clip(ct.text, 1200),
        p_reply_to: ct.replyTo,
        p_mentioned: ct.mentioned,
        p_any_bot: true, // a reply to any bot message (a game board, the score table…) is a chat turn
      }).catch(() => null);
      if (push?.ignored) return true; // 30 s without answers (moderation)
      if (push?.id) {
        await background(() => runChat(m, ct, Number(push.id)), { part: "chat", m, tell: true });
        return true;
      }
    }
    const t = groupTrigger(m);
    if (!t) return false;
    await background(() => (t.photo ? answerPhoto(m, t.question, t.photo) : answerGroup(m, t.question)), {
      part: t.photo ? "photo question" : "question",
      m,
      tell: true,
    });
    return true;
  }
  return false;
}
