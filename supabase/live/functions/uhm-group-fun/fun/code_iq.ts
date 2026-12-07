// Code IQ engine for the 4-digit code game: possible codes, decision quality of every guess, luck of the win.
//
// Every guess is judged like a chess move, independent of how lucky its answer was:
//   • the public guess history leaves a set S of codes that are still possible (out of 10,000);
//   • a guess splits S by the feedback it would get; its entropy H (bits) is the information it is
//     expected to give, plus a small bonus (2/|S| bits) when it can still be the answer itself.
//     The value of the best guess and of "sensible" guesses (codes from S) are estimated on a
//     deterministic sample, so the live card and the final card agree;
//   • skill s (0..1) = percentile of the guess among sensible guesses (1 = as good as the best guess);
//     weight w (0..1) = how much the decision mattered there (best vs typical guess);
//   • the winning guess is luck when many codes were still possible (1 of N), deduction when N = 1.
// The feedback rule is the exact copy of uhm_fun_guess (SQL): greens first, then yellows left to right
// with repeated digits counted once per digit of the secret.

export const CODES = 10000;
const POW3 = [1, 3, 9, 27];
const DIG = new Uint8Array(CODES * 4);
for (let c = 0; c < CODES; c++) {
  DIG[c * 4] = Math.floor(c / 1000);
  DIG[c * 4 + 1] = Math.floor(c / 100) % 10;
  DIG[c * 4 + 2] = Math.floor(c / 10) % 10;
  DIG[c * 4 + 3] = c % 10;
}
const counts = new Int8Array(10);
/** All four positions green. */
export const WIN_FB = 80;

/** Feedback of guess g for secret s as a base-3 number (position i: 0 ⬜, 1 🟨, 2 🟩; weight 3^i). */
export function feedback(g: number, s: number): number {
  const G = g * 4, S = s * 4;
  let fb = 0;
  for (let i = 0; i < 4; i++) {
    if (DIG[G + i] === DIG[S + i]) fb += 2 * POW3[i];
    else counts[DIG[S + i]]++;
  }
  for (let i = 0; i < 4; i++) {
    const d = DIG[G + i];
    if (d !== DIG[S + i] && counts[d] > 0) {
      counts[d]--;
      fb += POW3[i];
    }
  }
  for (let i = 0; i < 4; i++) counts[DIG[S + i]] = 0;
  return fb;
}

/** "GYXX" (database feedback) → base-3 code; null when malformed. */
export function parseFeedback(sq: unknown): number | null {
  const s = String(sq ?? "");
  if (!/^[GYX]{4}$/.test(s)) return null;
  let fb = 0;
  for (let i = 0; i < 4; i++) fb += (s[i] === "G" ? 2 : s[i] === "Y" ? 1 : 0) * POW3[i];
  return fb;
}

/** Base-3 code → "GYXX". */
export function feedbackText(fb: number): string {
  let out = "";
  for (let i = 0; i < 4; i++) out += ["X", "Y", "G"][Math.floor(fb / POW3[i]) % 3];
  return out;
}

export const parseCode = (x: unknown): number | null => (/^[0-9]{4}$/.test(String(x)) ? Number(x) : null);
export const codeText = (c: number) => String(c).padStart(4, "0");

/** Small deterministic PRNG (mulberry32): the same round always gets the same samples. */
function rng(seed: number) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample(from: Int32Array, n: number, rand: () => number): Int32Array {
  if (from.length <= n) return from;
  const copy = Int32Array.from(from);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rand() * (copy.length - i));
    const t = copy[i];
    copy[i] = copy[j];
    copy[j] = t;
  }
  return copy.subarray(0, n);
}

const bucket = new Int32Array(81);
/** Expected information (bits) of guess g over the codes in s. */
export function entropy(g: number, s: Int32Array): number {
  bucket.fill(0);
  for (let i = 0; i < s.length; i++) bucket[feedback(g, s[i])]++;
  let h = 0;
  const n = s.length;
  for (let k = 0; k < 81; k++) {
    const c = bucket[k];
    if (c) h -= (c / n) * Math.log2(c / n);
  }
  return h;
}

export function filterCodes(s: Int32Array, g: number, fb: number): Int32Array {
  const out = new Int32Array(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) if (feedback(g, s[i]) === fb) out[n++] = s[i];
  return out.slice(0, n);
}

export const ALL_CODES = Int32Array.from({ length: CODES }, (_, i) => i);

export type GuessIn = { digits: unknown; squares: unknown; user_id?: unknown; name?: unknown };

export type Move = {
  index: number;
  code: number;
  /** codes still possible before / after this guess */
  before: number;
  after: number;
  /** skill 0..1 (percentile among sensible guesses; 1 = best) */
  skill: number;
  /** importance of the decision 0..1 */
  weight: number;
  /** information the guess was expected to give (bits); the clue shares are built from it */
  info: number;
  /** "brilliant" (best guess where it mattered) / "great" / "good" / "" */
  mark: "" | "good" | "great" | "brilliant" | "deduction";
  /** the guess could not be the answer any more (a deliberate probe or a slip) */
  probe: boolean;
};

export type DigitBoard = { present: number[]; absent: number[]; fixed: (number | null)[] };

export type Analysis = {
  /** codes still possible now */
  remaining: number;
  board: DigitBoard;
  moves: (Move | null)[];
};

const SAMPLE = 360;
const POOL_FROM_S = 110;
const POOL_RANDOM = 70;

function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** Digit pattern of a code: 0 abcd · 1 aabc · 2 aabb · 3 aaab · 4 aaaa. */
function pattern(c: number) {
  const m = new Map<number, number>();
  for (let p = 0; p < 4; p++) m.set(DIG[c * 4 + p], (m.get(DIG[c * 4 + p]) || 0) + 1);
  const top = Math.max(...m.values());
  return top === 4 ? 4 : top === 3 ? 3 : top === 2 ? (m.size === 2 ? 2 : 1) : 0;
}
/** Codes of each pattern among the 10,000 (abcd, aabc, aabb, aaab, aaaa). */
const PATTERN_SHARE = [5040, 4320, 270, 360, 10];
let firstH: number[] | null = null;

/** The first guess: every code of a pattern is equivalent (symmetry), so it is judged exactly. */
function judgeFirst(g: number) {
  firstH ??= [1234, 1123, 1122, 1112, 1111].map((c) => entropy(c, ALL_CODES));
  const p = pattern(g);
  let below = 0;
  for (let k = 0; k < 5; k++) if (firstH[k] < firstH[p] - 1e-9) below += PATTERN_SHARE[k];
  const skill = p === 0 ? 1 : (below + 0.5 * PATTERN_SHARE[p]) / CODES;
  return { skill, weight: 0.15, best: false, info: firstH[p] };
}

/** Judges guess g in the position where the codes in s are still possible. */
function judge(g: number, s: Int32Array, first: boolean, seed: number) {
  if (s.length === 1) {
    return { skill: g === s[0] ? 1 : 0, weight: 1, best: g === s[0], info: 0 };
  }
  if (first && s.length === CODES) return judgeFirst(g);
  const rand = rng(seed);
  const smp = sample(s, SAMPLE, rand);
  const fromS = sample(s, POOL_FROM_S, rand);
  const inS = new Uint8Array(CODES);
  for (let i = 0; i < s.length; i++) inS[s[i]] = 1;
  const bonus = 2 / s.length;
  const value = (c: number) => entropy(c, smp) + (inS[c] ? bonus : 0);
  const ref: number[] = [];
  for (let i = 0; i < fromS.length; i++) ref.push(value(fromS[i]));
  let best = Math.max(...ref);
  for (let i = 0; i < POOL_RANDOM; i++) best = Math.max(best, value(Math.floor(rand() * CODES)));
  const info = entropy(g, smp);
  const h = info + (inS[g] ? bonus : 0);
  best = Math.max(best, h);
  const eps = 1e-9;
  let skill: number;
  if (h >= best - eps) skill = 1;
  else {
    let below = 0, equal = 0;
    for (const x of ref) {
      if (x < h - eps) below++;
      else if (x <= h + eps) equal++;
    }
    skill = (below + 0.5 * equal) / ref.length;
  }
  const lev = best - median(ref);
  let weight = Math.min(1, Math.max(0.15, lev / 0.5));
  if (first) weight = Math.min(weight, 0.25);
  // "best" only counts where choosing well was not trivial.
  return { skill, weight, best: h >= best - 0.02 && lev >= 0.15, info };
}

/**
 * What the guesses show directly (like Wordle's keyboard) — never deduced from the possible codes,
 * so the card helps reading the clues without solving the code for anyone:
 * present = got 🟩/🟨 somewhere; absent = got ⬜ in a guess where that digit had no 🟩/🟨; fixed = 🟩.
 */
export function boardOf(guesses: GuessIn[]): DigitBoard {
  const present = new Set<number>(), absent = new Set<number>();
  const fixed: (number | null)[] = [null, null, null, null];
  for (const g of guesses) {
    const code = parseCode(g.digits), sq = String(g.squares ?? "");
    if (code === null || !/^[GYX]{4}$/.test(sq)) continue;
    const ds = codeText(code).split("").map(Number);
    for (let p = 0; p < 4; p++) {
      if (sq[p] !== "X") present.add(ds[p]);
      if (sq[p] === "G") fixed[p] = ds[p];
    }
    for (let p = 0; p < 4; p++) {
      if (sq[p] === "X" && !ds.some((d, q) => d === ds[p] && sq[q] !== "X")) absent.add(ds[p]);
    }
  }
  return {
    present: [...present].sort((a, b) => a - b),
    absent: [...absent].filter((d) => !present.has(d)).sort((a, b) => a - b),
    fixed,
  };
}

/**
 * Replays the round. `judgeFrom`: moves before this index are only replayed (cheaper live cards);
 * returns null when the history is inconsistent (no code fits every feedback).
 */
export function analyze(guesses: GuessIn[], seed: number, judgeFrom = 0): Analysis | null {
  let s: Int32Array = ALL_CODES;
  const moves: (Move | null)[] = [];
  for (let i = 0; i < guesses.length; i++) {
    const code = parseCode(guesses[i].digits);
    const fb = parseFeedback(guesses[i].squares);
    if (code === null || fb === null) return null;
    const next = filterCodes(s, code, fb);
    if (!next.length) return null;
    if (i >= judgeFrom) {
      const j = judge(code, s, i === 0, (seed * 7919 + i * 104729) >>> 0);
      const mark: Move["mark"] = s.length === 1 && j.best
        ? "deduction"
        : j.best
        ? "brilliant"
        : j.skill >= 0.85 && j.weight >= 0.4
        ? "great"
        : "";
      moves.push({
        index: i,
        code,
        before: s.length,
        after: next.length,
        skill: j.skill,
        weight: j.weight,
        info: j.info,
        mark: mark || (j.skill >= 0.6 && j.weight >= 0.4 ? "good" : ""),
        probe: s.length > 1 && !s.includes(code),
      });
    } else moves.push(null);
    s = next;
  }
  return { remaining: s.length, board: boardOf(guesses), moves };
}

/** How the code was found: by the number of codes still possible at the winning guess. */
export type WinKind = "deduction" | "smart" | "semi" | "lucky";
export function winKind(before: number): WinKind {
  if (before <= 1) return "deduction";
  if (before <= 5) return "smart";
  if (before <= 50) return "semi";
  return "lucky";
}

export type PlayerPerf = {
  user_id: number;
  name: string;
  /** weighted skill 0..1 */
  perf: number;
  /** sum of decision weights (how much this round says about the player) */
  weight: number;
  moves: number;
  brilliant: number;
  /** share of the clues (expected information of the player's guesses), % */
  share: number;
};

export type RoundSummary = {
  players: PlayerPerf[];
  win: { user_id: number; name: string; before: number; kind: WinKind; guesses: number } | null;
  best: { user_id: number; name: string; digits: string } | null;
};

/** Per-player results of a finished round (guesses with user ids, oldest first). */
export function summarize(guesses: GuessIn[], a: Analysis): RoundSummary {
  const by = new Map<number, PlayerPerf & { ws: number; infoSum: number }>();
  let totalInfo = 0;
  let best: { m: Move; g: GuessIn } | null = null;
  guesses.forEach((g, i) => {
    const m = a.moves[i];
    const uid = Number(g.user_id);
    if (!m || !Number.isSafeInteger(uid)) return;
    const p = by.get(uid) ??
      { user_id: uid, name: "", perf: 0, weight: 0, moves: 0, brilliant: 0, share: 0, ws: 0, infoSum: 0 };
    p.name = String(g.name || "بازیکن");
    p.moves++;
    p.weight += m.weight;
    p.ws += m.weight * m.skill;
    p.infoSum += m.info;
    if (m.mark === "brilliant") p.brilliant++;
    totalInfo += m.info;
    by.set(uid, p);
    const winning = parseFeedback(g.squares) === WIN_FB;
    if (!winning && m.before > 1 && (!best || m.skill * m.weight > best.m.skill * best.m.weight)) best = { m, g };
  });
  const players = [...by.values()].map(({ ws, infoSum, ...p }) => ({
    ...p,
    perf: p.weight ? ws / p.weight : 0,
    share: totalInfo ? Math.round((100 * infoSum) / totalInfo) : 0,
    weight: Math.round(p.weight * 1000) / 1000,
  }));
  players.sort((x, y) => y.share - x.share);
  const last = guesses[guesses.length - 1];
  const lm = a.moves[guesses.length - 1];
  const win = last && lm && parseFeedback(last.squares) === WIN_FB
    ? {
      user_id: Number(last.user_id),
      name: String(last.name || "بازیکن"),
      before: lm.before,
      kind: winKind(lm.before),
      guesses: guesses.length,
    }
    : null;
  const b = best as { m: Move; g: GuessIn } | null;
  return {
    players,
    win,
    best: b && b.m.mark === "brilliant"
      ? { user_id: Number(b.g.user_id), name: String(b.g.name || "بازیکن"), digits: codeText(b.m.code) }
      : null,
  };
}
