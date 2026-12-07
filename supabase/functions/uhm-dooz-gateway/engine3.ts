// 3×3 dooz engine of "👹 غول UHM": perfect play (never loses), fastest win, then the move that leaves
// the opponent the most losing replies (traps), random among equals. Pure — no I/O.
//
// Board: 9 chars of "X" | "O" | "." (row by row), the same format as uhm_dooz_games.board.
export type Side = "X" | "O";
export type Cell = Side | ".";

export const LINES3: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];
const CORNERS = [0, 2, 6, 8];

export const other = (s: Side): Side => (s === "X" ? "O" : "X");

/** The winning side and its line, "draw" on a full board, null while the game goes on. */
export function outcome3(board: string): { winner: Side | "draw"; line: number[] } | null {
  for (const l of LINES3) {
    const c = board[l[0]];
    if (c !== "." && c === board[l[1]] && c === board[l[2]]) return { winner: c as Side, line: [...l] };
  }
  return board.includes(".") ? null : { winner: "draw", line: [] };
}

export const emptyCells = (board: string) => [...board].flatMap((c, i) => (c === "." ? [i] : []));
const put = (board: string, i: number, s: Side) => board.slice(0, i) + s + board.slice(i + 1);

/** Whose turn it is on a legal board (X always starts). */
export function turnOf(board: string): Side {
  let x = 0, o = 0;
  for (const c of board) c === "X" ? x++ : c === "O" ? o++ : 0;
  return x > o ? "O" : "X";
}

// value of a position for the side to move: >0 win (bigger = sooner), <0 loss (smaller = sooner), 0 draw
const memo = new Map<string, number>();
function value(board: string, me: Side): number {
  const key = board + me;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const empty = emptyCells(board);
  let best = -Infinity;
  for (const i of empty) {
    const next = put(board, i, me);
    const o = outcome3(next);
    const v = o ? (o.winner === "draw" ? 0 : 10 + empty.length) : -value(next, other(me));
    if (v > best) best = v;
    if (best === 10 + empty.length) break; // a win right now cannot be beaten
  }
  memo.set(key, best);
  return best;
}

/** Value of a move for `me` (same scale as value()). */
function moveValue(board: string, i: number, me: Side): number {
  const next = put(board, i, me);
  const o = outcome3(next);
  if (o) return o.winner === "draw" ? 0 : 10 + emptyCells(board).length;
  return -value(next, other(me));
}

/** How many of the opponent's replies lose against perfect play (a trap is a move with many). */
function traps(board: string, i: number, me: Side): number {
  const next = put(board, i, me);
  if (outcome3(next)) return 0;
  const opp = other(me);
  return emptyCells(next).filter((j) => moveValue(next, j, opp) < 0).length;
}

/**
 * Every move the engine considers best: the highest game value; among those the most traps; on an
 * empty board the corners (the opening that sets the most traps for a human).
 */
export function bestMoves3(board: string, me: Side = turnOf(board)): number[] {
  if (outcome3(board)) return [];
  const empty = emptyCells(board);
  if (empty.length === 9) return [...CORNERS];
  let top = -Infinity;
  let best: number[] = [];
  for (const i of empty) {
    const v = moveValue(board, i, me);
    if (v > top) [top, best] = [v, [i]];
    else if (v === top) best.push(i);
  }
  if (best.length < 2) return best;
  const scored = best.map((i) => ({ i, t: traps(board, i, me) }));
  const most = Math.max(...scored.map((s) => s.t));
  return scored.filter((s) => s.t === most).map((s) => s.i);
}

/** The engine's move (random among the best; `rand` is injectable for tests). */
export function pickMove3(board: string, me: Side = turnOf(board), rand: () => number = Math.random): number {
  const moves = bestMoves3(board, me);
  if (!moves.length) return -1;
  return moves[Math.min(moves.length - 1, Math.floor(rand() * moves.length))];
}
