// Unrated games shared by the group bot games (bot.ts) and inline dooz (inline.ts): the engine's
// reply, a move, starting / rematching, resigning and the player-facing error texts.
// The database (uhm_dooz_casual_*) is the referee; this side only computes the bot's move.
import { pickMove3, type Side } from "./engine3.ts";
import { outcome5, search5 } from "./engine5.ts";
import { outcome3 } from "./engine3.ts";
import { rpc } from "./clients.ts";
import { botSide, sideOf } from "./casual_render.ts";

/** Opening of the bot on 5×5 when it starts (the centre belongs to the most lines). */
export const OPEN5 = 12;

export const put = (board: string, i: number, s: Side) => board.slice(0, i) + s + board.slice(i + 1);
const over = (board: string, size: number) => (size === 5 ? outcome5(board) : outcome3(board));

/** The bot's move on a board (size 3: perfect play; size 5: the search engine). */
export function botMove(board: string, size: number, side: Side): number {
  if (size === 5) return board.includes("X") || board.includes("O") ? search5(board, side).move : OPEN5;
  return pickMove3(board, side);
}

export const CASUAL_ERRORS: Record<string, string> = {
  off: "⏸ این بازی فعلاً توسط مدیر خاموشه.",
  daily_cap: "برای امروز بسه 😄 فردا دوباره بیا سراغ غول.",
  not_player: "این بازی مال دو نفر دیگه‌ست؛ خودت یه دست جدید شروع کن 😉",
  not_turn: "الان نوبت تو نیست.",
  occupied: "این خونه پره، یه خونه‌ی خالی بزن.",
  stale: "صفحه عوض شده بود؛ دوباره نگاه کن و بزن.",
  not_playing: "این دست تموم شده.",
  expired: "⏰ این دست به خاطر بی‌حرکتی تموم شد.",
  not_found: "این بازی دیگه پیدا نمی‌شه.",
  started: "این دست قبلاً شروع شده.",
  bad_move: "یه مشکل پیش اومد؛ دوباره بزن.",
  already_active: "یه دست باز با غول تو همین گروه داری؛ اول همونو تموم کن 👆",
};
export const errorText = (code: unknown) => CASUAL_ERRORS[String(code)] || "الان نشد؛ دوباره امتحان کن.";

/** A player's move (+ the bot's reply in a bot game). Returns the RPC answer ({game} or {error, game?}). */
export async function playCell(g: any, user: number, cell: number): Promise<any> {
  const me = sideOf(g, user);
  if (!me) return { error: "not_player" };
  if (g.status !== "playing") return { error: "not_playing", game: g };
  if (g.turn !== me) return { error: "not_turn" };
  const size = Number(g.size) === 5 ? 5 : 3;
  if (!Number.isInteger(cell) || cell < 0 || cell >= size * size || g.board[cell] !== ".") {
    return { error: "occupied" };
  }
  let reply: number | null = null;
  const bot = botSide(g);
  if (bot) {
    const after = put(g.board, cell, me);
    if (!over(after, size)) reply = botMove(after, size, bot);
  }
  return await rpc("casual_move", { p_id: g.id, p_user: user, p_expect: g.board, p_cell: cell, p_bot: reply });
}

export interface StartArgs {
  mode: "bot" | "friend";
  size: number;
  chat?: number | null;
  message?: number | null;
  inline?: string | null;
  by: number;
  /** ✕ player (null = the bot) */
  x: { id: number; name: string } | null;
  /** ◯ player (null = the bot) */
  o: { id: number; name: string } | null;
}

/** Starts a game (the bot opens when it plays ✕). */
export async function startCasual(a: StartArgs): Promise<any> {
  const size = a.size === 5 ? 5 : 3;
  const first = a.mode === "bot" && !a.x ? botMove(".".repeat(size * size), size, "X") : null;
  return await rpc("casual_start", {
    p_mode: a.mode,
    p_size: size,
    p_chat: a.chat ?? null,
    p_message: a.message ?? null,
    p_inline: a.inline ?? null,
    p_by: a.by,
    p_x: a.x?.id ?? null,
    p_x_name: a.x?.name ?? null,
    p_o: a.o?.id ?? null,
    p_o_name: a.o?.name ?? null,
    p_first: first,
  });
}

/** The next hand on the same message: bot games with the chosen starter, friends swap sides. */
export function rematchArgs(g: any, user: number, name: string, humanFirst: boolean): StartArgs | null {
  const me = sideOf(g, user);
  if (!me) return null;
  const size = Number(g.size) === 5 ? 5 : 3;
  const where = { chat: g.chat_id ?? null, message: g.message_id ?? null, inline: g.inline_id ?? null };
  const self = { id: user, name };
  if (g.mode === "bot") {
    return { mode: "bot", size, ...where, by: user, x: humanFirst ? self : null, o: humanFirst ? null : self };
  }
  const other = me === "X"
    ? { id: Number(g.o_user), name: String(g.o_name || "") }
    : { id: Number(g.x_user), name: String(g.x_name || "") };
  // the one who played ◯ starts the next hand
  const [x, o] = me === "X" ? [other, self] : [self, other];
  return { mode: "friend", size, ...where, by: user, x, o };
}
