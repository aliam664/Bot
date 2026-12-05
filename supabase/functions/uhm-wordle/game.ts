// Round lifecycle: start, post / move / edit the board, finish.
import { playerName } from "../_shared/text.ts";
import { type Block, blocked, blockText, gate, noticeBanned } from "../_shared/gate.ts";
import { acBanned, BANNED_TEXT } from "./anticheat.ts";
import { HTML, queueDelete, quiet, rpc, say, tg, where } from "./clients.ts";
import { renderBoard, renderResult } from "./render.ts";
import { Z } from "./text.ts";

export async function postBoard(v: any, silent: boolean) {
  const m = await quiet(
    tg("sendMessage", {
      ...where(v.chat_id, v.thread_id),
      text: renderBoard(v),
      ...HTML,
      disable_notification: silent,
    }),
    "board send",
  );
  if (!m?.message_id) return null;
  if (!(await quiet(rpc("uhm_wd_attach", { p_id: v.id, p_msg: m.message_id })))) {
    await quiet(tg("deleteMessage", { chat_id: v.chat_id, message_id: m.message_id }));
    return null;
  }
  await quiet(rpc("uhm_wd_rendered", { p_id: v.id, p_rev: v.revision }));
  return m.message_id as number;
}
export async function newRound(v: any, silent = false) {
  const id = await postBoard(v, silent);
  if (!id) await quiet(rpc("uhm_wd_cancel", { p_id: v.id }), "cancel");
  return id;
}
export async function relocate(v: any) {
  const old = Number(v.board || 0);
  const id = await postBoard(v, true);
  if (!id) return;
  const cur = await quiet(rpc("uhm_wd_view", { p_id: v.id }));
  if (Number(cur?.board) !== id) {
    await quiet(tg("deleteMessage", { chat_id: v.chat_id, message_id: id }));
    return;
  }
  if (old && old !== id) await quiet(tg("deleteMessage", { chat_id: v.chat_id, message_id: old }));
}
export async function editBoard(v: any, mark = true) {
  if (!v?.board || v.state !== "open") return;
  try {
    await tg("editMessageText", { chat_id: v.chat_id, message_id: v.board, text: renderBoard(v), ...HTML });
    if (mark) await quiet(rpc("uhm_wd_rendered", { p_id: v.id, p_rev: v.revision }));
  } catch (e) {
    if (/not found|can't be edited/i.test(String(e))) await relocate(v);
    else console.error("board edit", String(e));
  }
}
export async function finish(v: any) {
  const text = renderResult(v);
  const s = await quiet(
    tg("sendMessage", { ...where(v.chat_id, v.thread_id), text, ...HTML, disable_notification: v.state !== "won" }),
    "result send",
  );
  if (s?.message_id) {
    if (v.board) await quiet(tg("deleteMessage", { chat_id: v.chat_id, message_id: v.board }));
    await queueDelete(v.chat_id, [s.message_id], ["won", "lost"].includes(v.state) ? 600 : 180, "bot");
  } else if (v.board) {
    await quiet(tg("editMessageText", { chat_id: v.chat_id, message_id: v.board, text, ...HTML }), "result edit");
  }
}
export const START_ERR: Record<string, string> = {
  busy_other: Z`⏳ الان یه مسابقه~ی کلمه (زنجیره/سرعتی) در جریانه؛ بعد از تموم شدنش وردل رو شروع کنین.`,
  no_words: Z`فعلاً کلمه~ی تازه~ای برای این طول ندارم؛ یه طول دیگه امتحان کن.`,
  invalid: Z`طول کلمه باید بین ۳ تا ۹ باشه؛ مثلاً «وردل ۶».`,
};
/** Admin panel rules (game off, quiet mode, panel ban) for starting/playing Wordle. */
export async function panelBlock(chat: number, user: number): Promise<{ why: Block; text: string } | null> {
  const g = await gate(chat, user, "wordle");
  const why = blocked(g);
  return why ? { why, text: blockText(why, g!, "wordle") } : null;
}

/** `button`: started from an inline button — the caller shows panel blocks as a popup. */
export async function start(
  chat: number,
  thread: number,
  from: any,
  mode: string,
  len: number | null,
  button = false,
) {
  if (await acBanned(chat, from.id)) {
    await say(chat, thread, BANNED_TEXT, 20);
    return "banned";
  }
  const g = await gate(chat, from.id, "wordle");
  const why = blocked(g);
  if (why) {
    if (!button && why === "banned") await noticeBanned(chat, from.id, g!);
    else if (!button) await say(chat, thread, blockText(why, g!, "wordle"), 15);
    return "panel";
  }
  const p = { p_chat: chat, p_thread: thread, p_user: from.id, p_name: playerName(from) };
  const res = mode === "ladder"
    ? await rpc("uhm_wd_ladder_start", p)
    : await rpc("uhm_wd_start", { ...p, p_mode: mode, p_len: len });
  if (res?.round && !res.error) {
    await newRound(res.round);
    return "ok";
  }
  if (res?.error === "already_open" && res.round) {
    await relocate(res.round);
    return "open";
  }
  if (res?.error === "cooldown") return "cooldown";
  await say(chat, thread, START_ERR[res?.error] || START_ERR.invalid, 25);
  return res?.error || "error";
}
