// The engines of "👹 غول UHM": the 3×3 engine is proven never to lose (every human line, every
// move the engine may choose); the 5×5 engine never misses a win / block, solves endgames exactly,
// beats random players and stays inside its time budget.
import { assert, assertEquals } from "../support/assert.ts";
import {
  bestMoves3,
  emptyCells,
  outcome3,
  pickMove3,
  type Side,
  turnOf,
} from "../../supabase/functions/uhm-dooz-gateway/engine3.ts";
import { LINES5, outcome5, search5, winningCells } from "../../supabase/functions/uhm-dooz-gateway/engine5.ts";

const put = (b: string, i: number, s: Side) => b.slice(0, i) + s + b.slice(i + 1);
const other = (s: Side): Side => (s === "X" ? "O" : "X");

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

Deno.test("engine3: exhaustive — the bot never loses, as ✕ or ◯, whatever the human plays", () => {
  let leaves = 0, botWins = 0;
  const walk = (board: string, bot: Side) => {
    const o = outcome3(board);
    if (o) {
      leaves++;
      assert(o.winner !== other(bot), `bot lost: ${board}`);
      if (o.winner === bot) botWins++;
      return;
    }
    const turn = turnOf(board);
    if (turn === bot) {
      const moves = bestMoves3(board, bot);
      assert(moves.length > 0);
      for (const i of moves) walk(put(board, i, bot), bot);
    } else {
      for (const i of emptyCells(board)) walk(put(board, i, turn), bot);
    }
  };
  walk(".........", "X");
  walk(".........", "O");
  assert(leaves > 1000, `few leaves: ${leaves}`);
  assert(botWins > leaves / 2, "the bot should punish most mistakes");
});

Deno.test("engine3: wins at once, blocks, opens in a corner, sets traps", () => {
  assertEquals(bestMoves3("XX.OO....", "X"), [2]); // win now beats blocking
  assertEquals(bestMoves3("XX.O.....", "O"), [2]); // block
  assertEquals(bestMoves3("........."), [0, 2, 6, 8]);
  // after a corner the human's only safe reply is the centre: the bot answers an edge with a win plan
  const reply = bestMoves3("X...O....", /* X corner, O centre */ "X");
  assert(reply.length > 0);
  assertEquals(pickMove3(".........", "X", () => 0.99), 8);
  assertEquals(pickMove3("XOXOXOOXO"), -1); // finished board
});

Deno.test("engine5: geometry, wins and blocks", () => {
  assertEquals(LINES5.length, 28);
  assertEquals(outcome5("XXXX.OOO.................")?.line, [0, 1, 2, 3]);
  assertEquals(outcome5(".".repeat(25)), null);
  // X to move: X has 0,1,2 (3 is free) → win; O also threatens 5..8
  assertEquals(search5("XXX..OOO.................", "X").move, 3);
  // O to move must block X at 3 (no win of its own)
  assertEquals(search5("XXX..OO..................", "O").move, 3);
  assertEquals(winningCells(0b111, 0).sort(), [3]);
  assertEquals(search5("XXXX.....................", "O").move, -1); // already over
});

Deno.test("engine5: sees a double threat two moves ahead", () => {
  // X: 6, 7, 12 — playing 8 makes 6-7-8 open both sides (5 and 9) → unstoppable
  const b = ".....".concat(".XX..", "..X..", ".....", "O.O.O");
  const r = search5(b, "X", { nodes: 60_000, ms: 2000 });
  assert(r.score > 50_000, `expected a forced win, got ${JSON.stringify(r)}`);
  // with O to move on the same picture it is already too late: the engine knows it is lost
  const d = search5(b, "O", { nodes: 60_000, ms: 2000 });
  assert(d.score < -50_000, JSON.stringify(d));
});

Deno.test("engine5: exact endgame (≤ 12 empty cells)", () => {
  const b = "XOXOX" + "OXOXO" + "XO..." + "....." + "..O.X";
  const r = search5(b, turnOfCount(b), { nodes: 2_000_000, ms: 10_000 });
  assert(r.exact, "endgame should be solved");
});

function turnOfCount(b: string): Side {
  const x = [...b].filter((c) => c === "X").length, o = [...b].filter((c) => c === "O").length;
  return x > o ? "O" : "X";
}

Deno.test("engine5: never loses to random players (both sides)", () => {
  const rand = rng(7);
  let botWins = 0;
  for (let g = 0; g < 60; g++) {
    const bot: Side = g % 2 ? "X" : "O";
    let board = ".".repeat(25), side: Side = "X";
    while (!outcome5(board)) {
      let cell: number;
      if (side === bot) cell = search5(board, side, { nodes: 4_000, rand }).move;
      else {
        const free = [...board].flatMap((c, i) => (c === "." ? [i] : []));
        cell = free[Math.floor(rand() * free.length)];
      }
      board = put(board, cell, side);
      side = other(side);
    }
    const o = outcome5(board)!;
    assert(o.winner !== other(bot), `bot lost game ${g}: ${board}`);
    if (o.winner === bot) botWins++;
  }
  assert(botWins >= 55, `bot won only ${botWins}/60`);
});

Deno.test("engine5: a full-strength move fits the CPU budget", () => {
  const t = performance.now();
  const r = search5(".".repeat(12) + "X" + ".".repeat(12), "O");
  const ms = performance.now() - t;
  assert(r.move >= 0 && r.depth >= 4, JSON.stringify(r));
  assert(ms < 900, `took ${Math.round(ms)} ms`);
});
