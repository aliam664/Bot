// Guesses typed in the group while a round is open.
import { gate, noticeBanned } from "../_shared/gate.ts";
import { playerName } from "../_shared/text.ts";
import { queueDelete, quiet, react, rest, rpc, say, tg } from "./clients.ts";
import { editBoard, finish, relocate } from "./game.ts";
import { clip, esc, threadOf, Z } from "./text.ts";

export { WORD_RE } from "./parse.ts";

export const REACT: Record<string, string> = { unknown: "🤔", dup: "👀", cooldown: "😴", setter: "🤨" };
/** `flags` = copy/paste traces found by anticheat.guessCandidate (stored with the guess). */
export async function onGuess(m: any, text: string, flags: Record<string, number> | null = null) {
  const chat = m.chat.id;
  const args = {
    p_chat: chat,
    p_thread: threadOf(m),
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_text: text,
    p_msg: m.message_id,
  };
  // Panel ban: the guess is ignored and only the player is told (privately, at most every 6h).
  const g = await gate(chat, m.from.id, "wordle");
  if (g?.banned) {
    const open = await quiet(rest(`uhm_wd_rounds?chat_id=eq.${chat}&state=eq.open&select=id&limit=1`));
    if (!open?.length) return false;
    await noticeBanned(chat, m.from.id, g);
    return true;
  }
  let r: any;
  try {
    // anti-cheat wrapper: ban gate + artifact flags; falls back to the plain guess on error
    r = await rpc("uhm_wd_ac_guess", { ...args, p_flags: flags });
  } catch (e) {
    console.error("ac guess fallback", String(e));
    r = await rpc("uhm_wd_guess", args);
  }
  const st = r?.status;
  if (!st || st === "skip") return false;
  if (st === "banned") {
    await quiet(tg("deleteMessage", { chat_id: chat, message_id: m.message_id }));
    if (r.notice) {
      await say(chat, threadOf(m), Z`⛔️ ${esc(clip(playerName(m.from), 24))} از وردل محرومه؛ حدس~هاش حساب نمی~شه.`, 15);
    }
    return true;
  }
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
