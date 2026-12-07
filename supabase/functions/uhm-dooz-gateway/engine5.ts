// 5×5 dooz engine (four in a row) of "👹 غول UHM": iterative-deepening alpha-beta (negamax) on
// bitboards with a transposition table, forced-move pruning (win → block → double threat) and an
// exact solve near the end. Strong but human-beatable with a deep trap; ~0.2 s CPU per move so a
// webhook stays far below the 2 s Edge Function CPU limit. Pure — no I/O.
//
// Board: 25 chars of "X" | "O" | "." (row by row).
import type { Side } from "./engine3.ts";

export const SIZE5 = 5;
export const CELLS5 = 25;
export const K5 = 4;

/** The 28 lines of four: 10 rows, 10 columns, 8 diagonals. */
export const LINES5: number[][] = (() => {
  const out: number[][] = [];
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < SIZE5; r++) {
    for (let c = 0; c < SIZE5; c++) {
      for (const [dr, dc] of dirs) {
        const er = r + dr * (K5 - 1), ec = c + dc * (K5 - 1);
        if (er < 0 || er >= SIZE5 || ec < 0 || ec >= SIZE5) continue;
        out.push(Array.from({ length: K5 }, (_, k) => (r + dr * k) * SIZE5 + c + dc * k));
      }
    }
  }
  return out;
})();
const MASKS = LINES5.map((l) => l.reduce((m, i) => m | (1 << i), 0));
const CELL_LINES: number[][] = Array.from(
  { length: CELLS5 },
  (_, i) => MASKS.flatMap((m, j) => (m & (1 << i) ? [j] : [])),
);
const FULL = (1 << CELLS5) - 1;
/** Small preference for central cells (they belong to more lines). */
const CENTER = Array.from({ length: CELLS5 }, (_, i) => CELL_LINES[i].length);

const bits = (n: number) => {
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
};
const has4 = (m: number) => MASKS.some((l) => (m & l) === l);

export interface Bitboard {
  x: number;
  o: number;
}

export function parse5(board: string): Bitboard {
  let x = 0, o = 0;
  for (let i = 0; i < CELLS5; i++) {
    if (board[i] === "X") x |= 1 << i;
    else if (board[i] === "O") o |= 1 << i;
  }
  return { x, o };
}

/** The winning side and its line, "draw" on a full board, null while the game goes on. */
export function outcome5(board: string): { winner: Side | "draw"; line: number[] } | null {
  const { x, o } = parse5(board);
  for (let j = 0; j < MASKS.length; j++) {
    if ((x & MASKS[j]) === MASKS[j]) return { winner: "X", line: [...LINES5[j]] };
    if ((o & MASKS[j]) === MASKS[j]) return { winner: "O", line: [...LINES5[j]] };
  }
  return (x | o) === FULL ? { winner: "draw", line: [] } : null;
}

/** Empty cells where `me` completes four right now. */
export function winningCells(me: number, opp: number): number[] {
  const out: number[] = [];
  const free = ~(me | opp) & FULL;
  for (const l of MASKS) {
    if (opp & l) continue;
    const gap = l & ~me;
    if (bits(gap) === 1 && gap & free) {
      const i = 31 - Math.clz32(gap);
      if (!out.includes(i)) out.push(i);
    }
  }
  return out;
}

const W = [0, 1, 7, 45];
/** Static score for `me` (positive = good for me). */
function evaluate(me: number, opp: number): number {
  let s = 0;
  for (const l of MASKS) {
    const a = me & l, b = opp & l;
    if (a && !b) s += W[bits(a)];
    else if (b && !a) s -= W[bits(b)];
  }
  // the opponent (to move next) with one threat must be answered: worth a little for them
  if (winningCells(opp, me).length) s -= 25;
  return s;
}

/** Ordering score of a move: lines it extends for me + lines it blocks for the opponent. */
function moveScore(i: number, me: number, opp: number): number {
  let s = CENTER[i];
  for (const j of CELL_LINES[i]) {
    const l = MASKS[j];
    const a = me & l, b = opp & l;
    if (!b) s += [1, 4, 20, 1000][bits(a)];
    if (!a) s += [0, 3, 15, 500][bits(b)];
  }
  return s;
}

const WIN = 100_000;

export interface SearchOptions {
  /** Node budget (deterministic strength). */
  nodes?: number;
  /** Wall-clock safety limit in ms. */
  ms?: number;
  rand?: () => number;
}
export interface SearchResult {
  move: number;
  score: number;
  depth: number;
  nodes: number;
  exact: boolean;
}

/** Default strength: about 0.1–0.25 s of CPU on an Edge Function. */
export const DEFAULT_NODES = 70_000;
export const DEFAULT_MS = 250;

interface Entry {
  d: number;
  v: number;
  f: 0 | 1 | 2; // exact | lower | upper
  m: number;
}

/** The engine's move for `side` on a 5×5 board (-1 when the game is over). */
export function search5(board: string, side: Side, opts: SearchOptions = {}): SearchResult {
  const p = parse5(board);
  const me0 = side === "X" ? p.x : p.o;
  const opp0 = side === "X" ? p.o : p.x;
  const empty0 = CELLS5 - bits(p.x | p.o);
  if (has4(p.x) || has4(p.o) || empty0 === 0) return { move: -1, score: 0, depth: 0, nodes: 0, exact: true };
  const rand = opts.rand || Math.random;
  const nodeCap = opts.nodes ?? DEFAULT_NODES;
  const deadline = performance.now() + (opts.ms ?? DEFAULT_MS);
  let nodes = 0;
  let stop = false;
  const tt = new Map<number, Entry>();

  // forced first: win now, else block the opponent's only win
  const winNow = winningCells(me0, opp0);
  if (winNow.length) return { move: winNow[0], score: WIN, depth: 1, nodes: 1, exact: true };

  function ordered(me: number, opp: number, ttMove: number): number[] {
    const threats = winningCells(opp, me);
    const free = ~(me | opp) & FULL;
    let list: number[] = [];
    if (threats.length) list = threats; // must block (two threats: lost anyway, block one)
    else for (let i = 0; i < CELLS5; i++) if (free & (1 << i)) list.push(i);
    const sc = new Map(list.map((i) => [i, moveScore(i, me, opp) + (i === ttMove ? 1e6 : 0)]));
    return list.sort((a, b) => sc.get(b)! - sc.get(a)!);
  }

  function negamax(me: number, opp: number, depth: number, alpha: number, beta: number, ply: number): number {
    if ((++nodes & 1023) === 0 && (nodes > nodeCap || performance.now() > deadline)) stop = true;
    if (stop) return 0;
    const free = ~(me | opp) & FULL;
    if (!free) return 0;
    if (winningCells(me, opp).length) return WIN - ply - 1; // I win with this move
    if (winningCells(opp, me).length >= 2) return -(WIN - ply - 2); // two threats: one gets through
    if (depth <= 0) return evaluate(me, opp);
    const key = me * 33554432 + opp; // side to move is implied by the piece counts
    const e = tt.get(key);
    const a0 = alpha;
    if (e && e.d >= depth) {
      if (e.f === 0) return e.v;
      if (e.f === 1 && e.v > alpha) alpha = e.v;
      else if (e.f === 2 && e.v < beta) beta = e.v;
      if (alpha >= beta) return e.v;
    }
    let best = -Infinity, bestMove = -1;
    for (const i of ordered(me, opp, e?.m ?? -1)) {
      const nm = me | (1 << i);
      const v = -negamax(opp, nm, depth - 1, -beta, -alpha, ply + 1);
      if (stop) return 0;
      if (v > best) [best, bestMove] = [v, i];
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
    tt.set(key, { d: depth, v: best, f: best <= a0 ? 2 : best >= beta ? 1 : 0, m: bestMove });
    return best;
  }

  const roots = ordered(me0, opp0, -1);
  let result: SearchResult = { move: roots[0], score: 0, depth: 0, nodes: 0, exact: false };
  for (let depth = 1; depth <= empty0; depth++) {
    let alpha = -Infinity;
    const scores: { i: number; v: number }[] = [];
    const order = result.depth ? [result.move, ...roots.filter((i) => i !== result.move)] : roots;
    for (const i of order) {
      const v = -negamax(opp0, me0 | (1 << i), depth - 1, -Infinity, -alpha + 3, 1);
      if (stop) break;
      scores.push({ i, v });
      if (v > alpha) alpha = v;
    }
    if (stop) break; // keep the last completed depth
    const top = Math.max(...scores.map((s) => s.v));
    // near-equal moves: pick one at random so games differ (never trading a win or a forced draw)
    const tol = Math.abs(top) >= WIN - 100 ? 0 : 2;
    const near = scores.filter((s) => s.v >= top - tol);
    const pick = near[Math.min(near.length - 1, Math.floor(rand() * near.length))];
    result = { move: pick.i, score: top, depth, nodes, exact: depth === empty0 || Math.abs(top) >= WIN - 100 };
    if (result.exact) break;
  }
  result.nodes = nodes;
  return result;
}

/** Convenience wrapper: the cell the engine plays. */
export const pickMove5 = (board: string, side: Side, opts: SearchOptions = {}) => search5(board, side, opts).move;
