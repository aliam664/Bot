// Guesses typed in the group while a round is open.
import { playerName } from "../_shared/text.ts";
import { queueDelete, quiet, react, rpc, tg } from "./clients.ts";
import { editBoard, finish, relocate } from "./game.ts";
import { threadOf } from "./text.ts";

// guesses: any single Persian word of 3–9 letters during an open round
export const WORD_RE =
  /^[\u0621-\u063a\u0641-\u064a\u064b-\u065f\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u06c0\u0629\u200c\u200d]{3,30}$/u;
export const REACT: Record<string, string> = { unknown: "🤔", dup: "👀", cooldown: "😴", setter: "🤨" };
export async function onGuess(m: any, text: string) {
  const chat = m.chat.id;
  const r = await rpc("uhm_wd_guess", {
    p_chat: chat,
    p_thread: threadOf(m),
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_text: text,
    p_msg: m.message_id,
  });
  const st = r?.status;
  if (!st || st === "skip") return false;
  if (st !== "ok") {
    await Promise.all([react(chat, m.message_id, REACT[st] || ""), queueDelete(chat, [m.message_id], 8, "command")]);
    return true;
  }
  const v = r.round;
  const jobs: Promise<unknown>[] = [react(chat, m.message_id, r.reaction)];
  if (Array.isArray(r.delete) && r.delete.length) {
    jobs.push(quiet(tg("deleteMessages", { chat_id: chat, message_ids: r.delete })));
  }
  if (r.finished) jobs.push(finish(v));
  else if (!r.concurrent) jobs.push(r.relocate ? relocate(v) : editBoard(v));
  await Promise.all(jobs);
  return true;
}
