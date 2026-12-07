// Code IQ in uhm-group-fun (docs/NUMBER_IQ.md): the live code card (possible codes, digit board, marks),
// rating a won round once through uhm_number_iq_finish, the finished card, /iq and the «🧠 ذهن‌های برتر» button.
// New behaviour: the live copy is not the reference here (see tests/parity-pending.json).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { dbCalls, runFunction, telegramCalls } from "../support/harness.ts";
import { callback, GROUP, groupMsg, hook } from "../support/updates.ts";
import { installEnv, type Scenario } from "../support/world.ts";

installEnv();
const { clearGateCache } = await import("../../supabase/functions/_shared/gate.ts");

async function run(body: any, extra: Partial<Scenario> = {}) {
  clearGateCache();
  return await runFunction("uhm-group-fun", { name: "iq", request: { headers: hook, body }, ...extra });
}
const calls = (t: any[], method: string) => telegramCalls(t).filter((c) => c.method === method);
const rpc = (t: any[], name: string) => dbCalls(t).filter((c) => c.path.split("?")[0] === `rpc/${name}`);

// 9620: after 1234 / 5678 / 9012 only one code fits; Sara (5) then misses it, Ali (501) types it.
const GUESSES = [
  { user_id: 501, user_name: "Ali", guess: "1234", feedback: "XYXX" },
  { user_id: 501, user_name: "Ali", guess: "5678", feedback: "XGXX" },
  { user_id: 501, user_name: "Ali", guess: "9012", feedback: "GYXY" },
  { user_id: 5, user_name: "Sara", guess: "4700", feedback: "XXXG" },
  { user_id: 501, user_name: "Ali", guess: "9620", feedback: "GGGG" },
];
const viewGuesses = (n: number) =>
  GUESSES.slice(0, n).map((g) => ({ digits: g.guess, squares: g.feedback, name: g.user_name }));
const round = (state: string, n: number) => ({
  id: 88,
  kind: "number",
  state,
  answer: state === "open" ? null : "9620",
  winner_name: state === "open" ? null : "Ali",
  guesses: viewGuesses(n),
});
const OPEN_ROUND = { "GET uhm_fun_rounds": [{ id: 88, message_id: 4242 }] };
const RATED = {
  players: [
    { user_id: 501, name: "Ali", old: 1540, new: 1561, delta: 21, rounds: 30, share: 100 },
    { user_id: 5, name: "Sara", old: 1210, new: 1190, delta: -20, rounds: 3, share: 0 },
  ],
  bonuses: [{ user_id: 501, name: "Ali", key: "deduction", pts: 2 }],
  mult: 1,
  crown: { user_id: 501, name: "Ali", rating: 1561 },
};

Deno.test("code card: a live guess shows the possible codes, the digit board and the clue lines", async () => {
  const t = await run(groupMsg("9012"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("open", 3), reaction: "🔥", delete: [], card: 4242 },
    },
  });
  const [ed] = calls(t, "editMessageText");
  const text = ed.body.text as string;
  assert(text.startsWith("UHM | 🔐 کد ۴ رقمی"), text);
  assert(text.includes("🔎 ۳ حدس · 🧩 فقط ۱ کد ممکن مونده"), text);
  assert(text.includes("✅ هست: ۰ ۲ ۶ ۹"), text);
  assert(text.includes("\u200E🟩🟨⬜🟨  ۹ ۰ ۱ ۲  ·  Ali"), text);
  assertEquals(rpc(t, "uhm_number_iq_finish").length, 0, "open rounds are not rated");
  assertEquals(dbCalls(t).filter((c) => c.path.startsWith("uhm_fun_guesses")).length, 0);
});

Deno.test("code card: the win is rated once with the players' luck-free performance", async () => {
  const t = await run(groupMsg("9620"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("done", 5), win: true, reaction: "🏆", delete: [], card: 4242 },
      "GET uhm_fun_guesses": GUESSES,
      "rpc:uhm_number_iq_finish": RATED,
    },
  });
  const [fin] = rpc(t, "uhm_number_iq_finish");
  assertEquals([fin.body.p_round, fin.body.p_chat], [88, GROUP]);
  assertEquals(fin.body.p_win, { user_id: 501, before: 1 });
  const ali = fin.body.p_players.find((p: any) => p.user_id === 501);
  const sara = fin.body.p_players.find((p: any) => p.user_id === 5);
  assertEquals(sara.perf, 0, "Sara missed the only possible code");
  assert(ali.perf > 0.5 && ali.weight > 1, JSON.stringify(ali));

  const [ed] = calls(t, "editMessageText");
  const text = ed.body.text as string;
  for (
    const part of [
      "🔓 کد: ۹۶۲۰ · با ۵ حدس",
      "🏆 برنده: Ali (+۶)",
      "🧠 استنتاج کامل! فقط همین یه کد ممکن مونده بود (+۲)",
      "📈 ریتینگ هوش",
      "🕵️ Ali  ۱۵۶۱ (+۲۱) ⬆️ کارآگاه شد!",
      "🔑 Sara  ۱۱۹۰ (−۲۰) (موقت)",
      "👑 شاه‌کلید گروه: Ali (۱۵۶۱)",
      "۹ ۶ ۲ ۰  ·  Ali 🧠",
    ]
  ) assert(text.includes(part), `${part}\n---\n${text}`);
  const buttons = ed.body.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert(buttons.includes("fun:iq"), JSON.stringify(buttons));
});

Deno.test("code card: if rating fails the win still shows (without the rating block)", async () => {
  const t = await run(groupMsg("9620"), {
    db: {
      ...OPEN_ROUND,
      "rpc:uhm_clean_number_guess": { round: round("done", 5), win: true, reaction: "🏆", delete: [], card: 4242 },
      "GET uhm_fun_guesses": GUESSES,
      "rpc:uhm_number_iq_finish": { error: "not_finished" },
    },
  });
  const text = calls(t, "editMessageText")[0].body.text as string;
  assert(text.includes("🔓 کد: ۹۶۲۰"), text);
  assert(text.includes("🧩 با حذف همهٔ احتمال‌ها پیدا شد"), text);
  assert(!text.includes("📈 ریتینگ هوش"), text);
});

Deno.test("code card: an inconsistent history just shows the plain card", async () => {
  const bad = {
    ...round("open", 0),
    guesses: [{ digits: "1234", squares: "GGGG" }, { digits: "1234", squares: "XXXX" }],
  };
  const t = await run(groupMsg("1111"), {
    db: { ...OPEN_ROUND, "rpc:uhm_clean_number_guess": { round: bad, reaction: "🔥", delete: [], card: 4242 } },
  });
  const text = calls(t, "editMessageText")[0].body.text as string;
  assert(text.includes("🔎 ۲ حدس\n"), text);
  assert(!text.includes("🧩"), text);
});

const BOARD = {
  leaders: [
    { user_id: 501, name: "Ali", rating: 1569, rounds: 109, accuracy: 56, deductions: 40, brilliant: 30 },
    { user_id: 5, name: "Sara", rating: 1240, rounds: 3, accuracy: 40, deductions: 0, brilliant: 1 },
  ],
  me: { user_id: 501, rank: 1, rating: 1569, rounds: 109 },
  crown: { user_id: 501, name: "Ali", rating: 1569 },
  week_star: { user_id: 5, name: "Sara", gain: 48 },
  players: 2,
};

Deno.test("/iq: the group's best brains with titles, crown, star of the week and my next title", async () => {
  const t = await run(groupMsg("/iq"), { db: { "rpc:uhm_number_iq_board": BOARD } });
  const [b] = rpc(t, "uhm_number_iq_board");
  assertEquals([b.body.p_chat, b.body.p_user], [GROUP, 501]);
  const [sent] = calls(t, "sendMessage");
  const text = sent.body.text as string;
  for (
    const part of [
      "UHM | 🧠 ذهن‌های برتر کد",
      "👑 شاه‌کلید: Ali · ۱۵۶۹",
      "🌟 ذهن هفته: Sara (+۴۸)",
      "🥇 🕵️ Ali — ۱۵۶۹ · کارآگاه",
      "🥈 🔑 Sara — ۱۲۴۰ · کلیدیاب (موقت)",
      "⏫ ۱۳۱ امتیاز تا 🦉 فرزانه",
      "💎 خوارزمی",
    ]
  ) assert(text.includes(part), `${part}\n---\n${text}`);
});

Deno.test("🧠 ذهن‌های برتر button: edits the board it was pressed on, otherwise sends a new one", async () => {
  const onBoard = await run(callback("fun:iq", { text: "UHM | 🧠 ذهن‌های برتر کد\n…" }), {
    db: { "rpc:uhm_number_iq_board": BOARD },
  });
  assertEquals(calls(onBoard, "editMessageText").length, 1);
  assertEquals(calls(onBoard, "sendMessage").length, 0);
  const onCard = await run(callback("fun:iq"), { db: { "rpc:uhm_number_iq_board": BOARD } });
  assertEquals(calls(onCard, "sendMessage").length, 1);
});

Deno.test("command menu: a menu without /iq is re-registered with /iq after /number", async () => {
  const sent: { method: string; body: any }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    const method = String(input instanceof Request ? input.url : input).split("/").pop()!;
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ method, body });
    const result = method === "getMyCommands"
      ? ["duel", "guide", "daily"].map((command) => ({ command, description: command }))
      : true;
    return new Response(JSON.stringify({ ok: true, result }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const { ensureCommands } = await import(`../../supabase/functions/uhm-group-fun/commands.ts?menu=${Date.now()}`);
    await ensureCommands();
    await ensureCommands(); // once per cold start
  } finally {
    globalThis.fetch = realFetch;
  }
  assertEquals(sent.map((c) => c.method), ["getMyCommands", "setMyCommands"]);
  const names = sent[1].body.commands.map((c: any) => c.command);
  assertEquals(names.indexOf("iq"), names.indexOf("number") + 1);
  assertEquals(sent[1].body.scope, { type: "all_group_chats" });
});
