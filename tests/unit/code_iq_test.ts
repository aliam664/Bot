// Code IQ engine (uhm-group-fun/fun/code_iq.ts): the feedback rule is the SQL one, possible codes, the
// luck-free judgement of guesses, win kinds, the direct digit board, clue shares and speed.
import { assert, assertEquals } from "../support/assert.ts";
import {
  analyze,
  boardOf,
  codeText,
  feedback,
  feedbackText,
  type GuessIn,
  parseFeedback,
  summarize,
  winKind,
} from "../../supabase/functions/uhm-group-fun/fun/code_iq.ts";

/** Line-by-line port of the loop in uhm_fun_guess (SQL), the reference for the engine. */
function sqlFeedback(gg: string, t: string): string {
  const used = [false, false, false, false];
  const fb = [".", ".", ".", "."];
  for (let i = 0; i < 4; i++) {
    if (gg[i] === t[i]) {
      fb[i] = "G";
      used[i] = true;
    }
  }
  for (let i = 0; i < 4; i++) {
    if (fb[i] === "G") continue;
    for (let j = 0; j < 4; j++) {
      if (!used[j] && t[j] === gg[i]) {
        used[j] = true;
        fb[i] = "Y";
        break;
      }
    }
    if (fb[i] !== "Y") fb[i] = "X";
  }
  return fb.join("");
}

/** Plays a round against `secret` with the given guesses (feedback from the SQL port). */
const round = (secret: string, guesses: string[], users: number[] = [1]): GuessIn[] =>
  guesses.map((g, i) => ({
    digits: g,
    squares: sqlFeedback(g, secret),
    user_id: users[i % users.length],
    name: `u${users[i % users.length]}`,
  }));

Deno.test("code iq: feedback is exactly the SQL rule, repeated digits included", () => {
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 10000;
  for (let n = 0; n < 20000; n++) {
    const g = n < 100 ? [1111, 1122, 1212, 1123, 2211][n % 5] : next();
    const s = n < 100 ? [1231, 2211, 1122, 1111, 1000][Math.floor(n / 5) % 5] : next();
    assertEquals(
      feedbackText(feedback(g, s)),
      sqlFeedback(codeText(g), codeText(s)),
      `${codeText(g)} vs ${codeText(s)}`,
    );
  }
  assertEquals(feedbackText(feedback(1123, 1231)), "GYYY");
  assertEquals(feedbackText(feedback(1111, 1231)), "GXXG");
  assertEquals(parseFeedback("GYYX"), feedback(1200, 1023));
  assertEquals(parseFeedback("G.XX"), null);
});

Deno.test("code iq: the possible codes shrink with the clues; contradictions give no analysis", () => {
  const a = analyze(round("4719", ["1234", "5678"]), 1)!;
  assert(a.remaining > 1 && a.remaining < 10000, String(a.remaining));
  assertEquals(analyze([{ digits: "1234", squares: "GGGX" }, { digits: "1234", squares: "XXXX" }], 1), null);
  assertEquals(analyze([{ digits: "12a4", squares: "GGGX" }], 1), null);
});

Deno.test("code iq: first guess — four different digits is the best opening, 0000 a weak one", () => {
  const good = analyze(round("4719", ["1234"]), 3)!.moves[0]!;
  const weak = analyze(round("4719", ["0000"]), 3)!.moves[0]!;
  assertEquals(good.skill, 1);
  assert(weak.skill < 0.01, String(weak.skill));
  assert(good.weight <= 0.25, "the opening barely counts");
});

Deno.test("code iq: typing the only possible code is a deduction; a wrong code there scores 0", () => {
  // after 1234 / 5678 / 9012 against 9620 only one code fits (see the live card example)
  const gs = round("9620", ["1234", "5678", "9012", "4700", "9620"], [9, 9, 9, 5, 9]);
  const a = analyze(gs, 137)!;
  assertEquals(a.moves[3]!.before, 1);
  assertEquals(a.moves[3]!.skill, 0);
  assertEquals(a.moves[4]!.mark, "deduction");
  const s = summarize(gs, a);
  assertEquals(s.win, { user_id: 9, name: "u9", before: 1, kind: "deduction", guesses: 5 });
  assertEquals(s.players.find((p) => p.user_id === 5)!.perf, 0);
});

Deno.test("code iq: a first-try hit is a lucky win, not a smart one", () => {
  const gs = round("4719", ["4719"]);
  const s = summarize(gs, analyze(gs, 5)!);
  assertEquals(s.win?.kind, "lucky");
  assertEquals(s.win?.before, 10000);
  assertEquals([winKind(1), winKind(2), winKind(5), winKind(6), winKind(50), winKind(51)], [
    "deduction",
    "smart",
    "smart",
    "semi",
    "semi",
    "lucky",
  ]);
});

Deno.test("code iq: the digit board shows only what the guesses show directly", () => {
  // 1123 vs 1456: the second 1 is ⬜ but 1 is green elsewhere, so 1 is present (not absent)
  const b = boardOf([{ digits: "1123", squares: sqlFeedback("1123", "1456") }]);
  assertEquals(b.present, [1]);
  assertEquals(b.absent, [2, 3]);
  assertEquals(b.fixed, [1, null, null, null]);
  assertEquals(boardOf([]).present, []);
});

Deno.test("code iq: the same round always gets the same judgement (live card = final card)", () => {
  const gs = round("3907", ["1234", "5678", "9012", "3950", "3907"], [1, 2]);
  const a = JSON.stringify(analyze(gs, 77));
  const b = JSON.stringify(analyze(gs, 77));
  assertEquals(a, b);
  const partial = analyze(gs, 77, 3)!;
  assertEquals(partial.moves[0], null);
  assertEquals(JSON.stringify(partial.moves[4]), JSON.stringify(JSON.parse(a).moves[4]));
});

Deno.test("code iq: clue shares add up and skill stays between 0 and 1", () => {
  const gs = round("2781", ["1234", "5678", "9012", "7821", "2721", "8721", "2781"], [1, 2, 3]);
  const s = summarize(gs, analyze(gs, 130)!);
  const total = s.players.reduce((n, p) => n + p.share, 0);
  assert(total >= 98 && total <= 102, String(total));
  for (const p of s.players) assert(p.perf >= 0 && p.perf <= 1 && p.weight > 0, JSON.stringify(p));
});

Deno.test("code iq: a long round (28 guesses) is analysed well within the Edge CPU budget", () => {
  const secret = "7808";
  const guesses = ["1111", "1234", "5678", "9012", "6608", "0808"];
  for (const d of "5329410692087") guesses.push(`${d}808`);
  while (guesses.length < 27) guesses.push(`${guesses.length % 10}80${guesses.length % 7}`);
  guesses.push(secret);
  const gs = round(secret, guesses, [1, 2, 3]);
  const t0 = performance.now();
  const a = analyze(gs, 164);
  const ms = performance.now() - t0;
  assert(a !== null);
  assert(ms < 800, `${ms.toFixed(0)} ms`);
});
