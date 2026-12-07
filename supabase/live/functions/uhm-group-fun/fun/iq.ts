// Code IQ in the group code game: live analysis for the card, rating a finished round once, the /iq board
// (docs/NUMBER_IQ.md; old rounds were rated once with p_award=false).
import { db, extendCleanup, quiet, tg } from "../clients.ts";
import { analyze, type GuessIn, summarize } from "./code_iq.ts";
import { IQ_BOARD_HEAD, iqBoardView } from "./number_card.ts";

/** Guesses of a round with their authors, oldest first (the order uhm_fun_view uses). */
async function roundGuesses(id: number): Promise<GuessIn[] | null> {
  const rows = await quiet(
    db(`uhm_fun_guesses?round_id=eq.${id}&select=user_id,user_name,guess,feedback&order=created_at.asc,id.asc`),
  );
  if (!Array.isArray(rows) || !rows.length) return null;
  return rows.map((r: any) => ({ user_id: r.user_id, name: r.user_name, digits: r.guess, squares: r.feedback }));
}

/**
 * Adds `iq` to a number round view: the live analysis (possible codes, digit board, marks) and, for a
 * round that was just won, the per-player summary plus the rating result (uhm_number_iq_finish, once
 * per round — a repeat returns the stored result). Never throws: the card simply shows less.
 */
export async function withCodeIq(round: any, chat: number): Promise<any> {
  if (round?.kind !== "number" || !Number.isSafeInteger(Number(round.id))) return round;
  const id = Number(round.id);
  const view: GuessIn[] = Array.isArray(round.guesses) ? round.guesses : [];
  try {
    if (round.state === "open") {
      // Older guesses are only replayed; the card marks the 9 it shows.
      const live = analyze(view, id, Math.max(0, view.length - 9));
      return live ? { ...round, iq: { live } } : round;
    }
    if (!round.winner_name) {
      const live = view.length ? analyze(view, id, view.length) : null;
      return live ? { ...round, iq: { live } } : round;
    }
    const list = (await roundGuesses(id)) ?? view;
    const live = analyze(list, id);
    if (!live) return round;
    const summary = summarize(list, live);
    let rated: any = null;
    if (summary.win && Number.isSafeInteger(summary.win.user_id)) {
      rated = await quiet(db("rpc/uhm_number_iq_finish", {
        method: "POST",
        body: {
          p_round: id,
          p_chat: chat,
          p_players: summary.players.map((p) => ({ ...p, perf: Math.round(p.perf * 10000) / 10000 })),
          p_win: { user_id: summary.win.user_id, before: summary.win.before },
        },
      }));
      if (!rated || rated.error) rated = null;
    }
    return { ...round, iq: { live, summary, rated } };
  } catch (e) {
    console.error("code iq skipped", String(e));
    return round;
  }
}

/** /iq and the «🧠 ذهن‌های برتر» button: the group's brain-rating board (edits the board it was pressed on). */
export async function iqBoard(chat: number, userId?: number, editMsg?: { message_id: number; text?: string }) {
  const data = await db("rpc/uhm_number_iq_board", {
    method: "POST",
    body: { p_chat: chat, p_user: userId || null, p_limit: 10 },
  });
  const view = iqBoardView(data);
  if (editMsg && String(editMsg.text || "").startsWith(IQ_BOARD_HEAD)) {
    await tg("editMessageText", { chat_id: chat, message_id: editMsg.message_id, ...view });
    await extendCleanup(chat, editMsg.message_id, 15);
    return;
  }
  const sent = await tg("sendMessage", { chat_id: chat, ...view });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 15);
}
