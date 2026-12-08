// Fun games: /quiz (topic + level picker) /either /word /number, /score, /daily, /iq, number guesses, "fun:*" callbacks.
import { isGroupChat } from "../../_shared/chat.ts";
import { FUN_ALPHABET } from "../../_shared/games.ts";
import { blocked, blockText, gate, noticeBanned } from "../../_shared/gate.ts";
import { button, keyboard } from "../../_shared/keyboard.ts";
import { enDigits, faNum, playerName } from "../../_shared/text.ts";
import {
  answer,
  cleanRpc,
  db,
  deleteMessages,
  duelRpc,
  enqueueCleanup,
  extendCleanup,
  funRpc,
  quiet,
  react,
  syncMember,
  tg,
} from "../clients.ts";
import { parseId } from "../config.ts";
import { duelErrorText } from "../duel/duel.ts";
import { duelView } from "../duel/render.ts";
import { funView, renderScorePayload } from "./render.ts";
import {
  isQuizMenu,
  parseQuizArgs,
  type QuizFilter,
  quizFilter,
  quizLevelMenu,
  quizTopic,
  quizTopicMenu,
} from "./quiz_topics.ts";
import { ensureGroupGuide } from "../guide.ts";
import { cleanCallback } from "./clean.ts";
import { iqBoard, withCodeIq } from "./iq.ts";
import { background } from "../background.ts";
import { SUPABASE_URL } from "../../_shared/env.ts";
import { serviceHeaders } from "../../_shared/supabase.ts";

const FUN_KINDS = ["quiz", "word", "number", "either"];

/** Admin panel rules for starting a fun round; "random" avoids the kinds switched off in the panel. */
async function funGate(chat: number, user: any, kind: string) {
  const g = await gate(chat, user.id, kind === "random" ? "all" : kind);
  const why = blocked(g);
  if (why) return { block: { errorText: blockText(why, g!, kind), ban: why === "banned" ? g : null } };
  if (kind === "random" && g?.off?.some((k) => FUN_KINDS.includes(k))) {
    const on = FUN_KINDS.filter((k) => !g.off!.includes(k));
    if (!on.length) return { block: { errorText: blockText("off", g, "random"), ban: null } };
    return { kind: on[Math.floor(Math.random() * on.length)] };
  }
  return { kind };
}

/** Error of a start typed in the group: panel bans are told only to the player (privately). */
export async function sayStartError(chat: number, user: any, res: any) {
  if (res?.ban) await noticeBanned(chat, user.id, res.ban);
  else if (res?.errorText) await tg("sendMessage", { chat_id: chat, text: res.errorText });
}

export async function funStart(chat: number, user: any, requested: string, filter: QuizFilter = {}) {
  const ruled = await funGate(chat, user, requested);
  if (ruled.block) return ruled.block;
  const kind = ruled.kind!;
  const base = { p_chat: chat, p_user: user.id, p_kind: kind, p_force_golden: false };
  const filtered = kind === "quiz" && Boolean(filter.category || filter.level);
  let result: any;
  if (filtered) {
    try {
      result = await db("rpc/uhm_fun_start", {
        method: "POST",
        body: { ...base, p_category: filter.category ?? null, p_level: filter.level ?? null },
      });
    } catch (_) {
      // Database without the topic/level migration yet: play a random quiz instead.
      console.error("quiz topic filter unavailable, falling back to a random quiz");
      result = await db("rpc/uhm_fun_start", { method: "POST", body: base });
    }
  } else {
    result = await db("rpc/uhm_fun_start", { method: "POST", body: base });
  }
  const errors: Record<string, string> = {
    already_open: "یه دست از این بازی همین الان تو گروه بازه؛ اول همونو تموم کنین.",
    cooldown: "چند ثانیه نفس بگیر، الان می‌تونی بزنی!",
    exhausted: filtered
      ? "برای این موضوع و سطح فعلاً سوالی نداریم؛ یه موضوع دیگه انتخاب کن."
      : "سوال‌های این بخش فعلاً تموم شده.",
  };
  if (result?.error) {
    return { errorText: errors[result.error] || "الان نشد بازی رو باز کنم، دوباره امتحان کن." };
  }
  const round = result.round;
  let sent: any;
  try {
    sent = await tg("sendMessage", { chat_id: chat, ...funView(round) });
    const attached = await funRpc("attach", { p_id: round.id, p_chat: chat, p_msg: sent.message_id });
    if (!attached) throw Error("attach failed");
    await ensureGroupGuide(chat, false);
    return { sent };
  } catch (e) {
    try {
      await funRpc("cancel_unattached", { p_id: round.id, p_chat: chat });
    } catch (_) { /* best effort */ }
    if (sent?.message_id) {
      try {
        await tg("editMessageText", {
          chat_id: chat,
          message_id: sent.message_id,
          text: "شروع بازی ناقص موند؛ یه بار دیگه امتحان کن.",
        });
      } catch (_) { /* best effort */ }
    }
    throw e;
  }
}

/**
 * /quiz [topic] [level]: no arguments → topic menu; topic only → level menu;
 * topic and/or level → start right away (e.g. "/quiz تاریخ سخت").
 */
export async function funQuizCommand(m: any, rest: string) {
  const chat = m.chat.id;
  const filter = parseQuizArgs(rest);
  if (filter.category && !filter.level) {
    await tg("sendMessage", { chat_id: chat, ...quizLevelMenu(filter.category) });
    return;
  }
  if (filter.category || filter.level) {
    await sayStartError(chat, m.from, await funStart(chat, m.from, "quiz", filter));
    return;
  }
  await tg("sendMessage", { chat_id: chat, ...quizTopicMenu() });
}

/** Topic / level picker buttons ("fun:qm|qb|qt|ql|qa"); see quiz_topics.ts. */
async function quizMenuCallback(q: any, chat: number, act: string, parts: string[]) {
  const msg = q.message;
  const onMenu = isQuizMenu(msg.text);
  const show = async (view: { text: string; reply_markup: any }) => {
    if (onMenu) {
      await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...view });
    } else {
      await tg("sendMessage", { chat_id: chat, ...view });
    }
  };

  if (act === "qm" || act === "qb") {
    await answer(q);
    if (act === "qm" || !onMenu) {
      await tg("sendMessage", { chat_id: chat, ...quizTopicMenu() });
    } else {
      await show(quizTopicMenu());
    }
    return;
  }

  if (act === "qt") {
    const topic = parts[2] || "";
    await answer(q);
    if (topic !== "all" && !quizTopic(topic)) return;
    await show(quizLevelMenu(topic));
    return;
  }

  // "ql" (from the level menu) / "qa" (play again on a finished card)
  const res = await funStart(chat, q.from, "quiz", quizFilter(parts[2], parts[3]));
  if (res?.errorText) {
    await answer(q, res.errorText, true);
    return;
  }
  await answer(q, "بزن بریم! 🎯");
  if (act === "ql" && onMenu) {
    try {
      await tg("deleteMessage", { chat_id: chat, message_id: msg.message_id });
    } catch (_) { /* best effort: the cleanup queue removes it later anyway */ }
  }
}

export async function funScore(chat: number, userId?: number, mode = "week", editMsgId?: number) {
  const data = await db("rpc/uhm_leaderboard_view", {
    method: "POST",
    body: { p_chat: chat, p_mode: mode === "all" ? "all" : "week", p_user: userId || null },
  });
  const payload = renderScorePayload(data);
  if (editMsgId) {
    await tg("editMessageText", { chat_id: chat, message_id: editMsgId, ...payload });
    await extendCleanup(chat, editMsgId, 15);
    return;
  }
  const sent = await tg("sendMessage", { chat_id: chat, ...payload });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 15);
}

export async function funDaily(chat: number, user: any) {
  const data = await db("rpc/uhm_leaderboard_view", {
    method: "POST",
    body: { p_chat: chat, p_mode: "week", p_user: user.id },
  });
  const me = data?.me || {};
  const played: string[] = Array.isArray(me.daily_kinds) ? me.daily_kinds : [];
  const catalog: Array<{ k: string; label: string; btn?: string }> = [
    { k: "quiz", label: "اطلاعات عمومی", btn: "fun:again:quiz" },
    { k: "word", label: "حدس کلمه", btn: "fun:again:word" },
    { k: "number", label: "کد ۴ رقمی", btn: "fun:again:number" },
    { k: "either", label: "دوراهی گروه", btn: "fun:again:either" },
    { k: "duel", label: "دوئل دو نفره (دوئل)" },
    { k: "dooz", label: "دوز (/dooz)" },
    { k: "chain", label: "زنجیره سرعت (/chain)" },
  ];

  const doneNames = catalog.filter((c) => played.includes(c.k)).map((c) => c.label);
  const missing = catalog.filter((c) => !played.includes(c.k) && c.btn);

  let text = `UHM | وضعیت امروز ${playerName(user)}\n━━━━━━━━━━━━━━\n\n` +
    `🔥 نوار برد فعلی: ${faNum(me.streak || 0)} برد پیاپی (بهترین رکوردت: ${faNum(me.best_streak || 0)})\n` +
    `🏆 رتبه تو در لیگ این هفته: ${
      me.rank ? faNum(me.rank) + ` (${faNum(me.total)} امتیاز)` : "هنوز وارد جدول نشدی"
    }\n\n` +
    `🎯 چالش روزانه (۳ مدل بازی مختلف = +۶ امتیاز):\n` +
    `پیشرفت امروز: ${faNum(Math.min(3, played.length))} از ۳ ${me.daily_claimed ? "✅ (جایزه دریافت شد!)" : ""}\n` +
    `انجام‌شده: ${doneNames.length ? doneNames.join(" ، ") : "هنوز امروز بازی نکردی"}`;

  if (!me.daily_claimed && me.gap_to_above && me.above_name) {
    text += `\n\n💡 با تکمیل چالش امروز، راحت می‌تونی به ${me.above_name} برسی!`;
  }

  const rows: any[][] = [];
  if (!me.daily_claimed && missing.length > 0) {
    const pick = missing.slice(0, 2);
    rows.push(pick.map((c) => button(`شروع ${c.label}`, c.btn!)));
  }
  rows.push([
    button("بازی شانسی 🎲", "fun:next:random"),
    button("لیگ این هفته 🏆", "fun:score:week"),
  ]);

  const sent = await tg("sendMessage", { chat_id: chat, text, reply_markup: keyboard(rows) });
  if (sent?.message_id) await extendCleanup(chat, sent.message_id, 10);
}

/** Edit the number card in place; returns its message id. */
async function editNumberCard(chat: number, card: number, view: any): Promise<number> {
  try {
    await tg("editMessageText", { chat_id: chat, message_id: card, ...funView(view) });
  } catch (_) { /* best effort */ }
  return card;
}

/**
 * The card drifted too far up: send it again at the bottom, point the round at it, delete the old one.
 * If another guess moved it at the same moment, our copy is deleted instead.
 */
async function moveNumberCard(chat: number, round: number, old: number, view: any): Promise<number> {
  const sent = await quiet(tg("sendMessage", { chat_id: chat, ...funView(view), disable_notification: true }));
  if (!sent?.message_id) return editNumberCard(chat, old, view);
  const moved = await quiet(cleanRpc("number_move", { p_id: round, p_chat: chat, p_old: old, p_new: sent.message_id }));
  await quiet(tg("deleteMessage", { chat_id: chat, message_id: moved === true ? old : sent.message_id }));
  return moved === true ? sent.message_id : 0;
}

/** Result of a typed number: handled, or not handled (true = "the member is already synced"). */
export type NumericResult = boolean | "synced";

/** false until a fast call fails with 404 (migration not applied yet): then the step-by-step path is used. */
let fastMissing = false;

/** uhm_fun_number_input: member sync + stake/duel/round checks + clean-up + panel ban + scoring, one trip. */
async function numberInput(m: any, raw: string): Promise<any | null> {
  if (fastMissing) return null;
  const sent = Number(m.date) > 0 ? new Date(Number(m.date) * 1000) : new Date();
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/uhm_fun_number_input`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify({
        p_chat: m.chat.id,
        p_user: m.from.id,
        p_username: m.from.username || null,
        p_name: playerName(m.from),
        p_guess: raw,
        p_msg: m.message_id,
        p_sent_at: sent.toISOString(),
      }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) fastMissing = true;
      console.error("fun number input", res.status);
      return null;
    }
    const out = await res.json();
    return out && typeof out === "object" && typeof out.kind === "string" ? out : null;
  } catch (e) {
    console.error("fun number input failed", String(e));
    return null;
  }
}

/**
 * A number typed in a group: custom duel stake, 1v1 duel guess or a guess in the group's code round.
 * The fast path is one database call; then the reaction goes out at once and the rest (deleting old
 * guesses, Code IQ, the card) runs after the webhook has answered.
 */
export async function handleNumericInputs(m: any): Promise<NumericResult> {
  const raw = enDigits(String(m.text || "").trim());
  if (!/^\d{1,7}$/.test(raw)) return false;

  const fast = await numberInput(m, raw);
  if (!fast) {
    await syncMember(m.chat.id, m.from);
    return (await numericStepByStep(m, raw)) || "synced";
  }
  if (fast.kind === "stake") {
    await stakeTyped(m, fast.custom);
    return true;
  }
  if (fast.kind === "duel") {
    await duelGuessed(m, fast.duel);
    return true;
  }
  if (fast.kind === "banned") {
    await noticeBanned(m.chat.id, m.from.id, fast.gate); // the guess is ignored; only the player is told
    return true;
  }
  if (fast.kind === "round") {
    await roundGuessed(m, { id: Number(fast.id), message_id: Number(fast.message_id) }, fast.r);
    return true;
  }
  return "synced";
}

/** The old path (one call per step); used only while uhm_fun_number_input is unavailable. */
async function numericStepByStep(m: any, raw: string): Promise<boolean> {
  const custom = await duelRpc("set_custom_stake", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_stake: Number(raw),
  });
  if (custom) {
    await enqueueCleanup(m.chat.id, m.message_id, m.date, "command");
    await stakeTyped(m, custom);
    return true;
  }

  if (!/^[0-9]{4}$/.test(raw)) return false;

  const duelGuess = await duelRpc("number_guess", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_guess: raw,
  });
  if (duelGuess?.duel) {
    await enqueueCleanup(m.chat.id, m.message_id, m.date, "command");
    await duelGuessed(m, duelGuess);
    return true;
  }

  const open = await db(
    `uhm_fun_rounds?chat_id=eq.${m.chat.id}&kind=eq.number&state=eq.open&select=id,message_id&order=id.desc&limit=1`,
  );
  if (!Array.isArray(open) || !open.length || !open[0].message_id) return false;

  await enqueueCleanup(m.chat.id, m.message_id, m.date, "command");
  const round = open[0];
  const g = await gate(m.chat.id, m.from.id, "number");
  if (g?.banned) {
    await noticeBanned(m.chat.id, m.from.id, g); // the guess is ignored; only the player is told
    return true;
  }
  // uhm_clean_number_guess = scoring (uhm_fun_guess) + reaction + which guess messages go (the group's
  // tidy mode: 3 latest + best / 5 latest / off) + whether the card should move down.
  const r = await cleanRpc("number_guess", {
    p_id: round.id,
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_guess: raw,
    p_msg: m.message_id,
  });
  await roundGuessed(m, round, r);
  return true;
}

/** Custom stake typed while setting up a duel: the error, or the updated setup card. */
async function stakeTyped(m: any, custom: any) {
  if (custom.error) {
    await tg("sendMessage", { chat_id: m.chat.id, text: duelErrorText(custom) });
  } else if (custom.duel?.message_id) {
    try {
      await tg("editMessageText", {
        chat_id: m.chat.id,
        message_id: custom.duel.message_id,
        ...duelView(custom.duel),
      });
    } catch (_) { /* best effort */ }
  }
}

/** Guess in a 1v1 number duel: refresh the duel card (kept 15 more minutes when it ended). */
async function duelGuessed(m: any, duelGuess: any) {
  try {
    await tg("editMessageText", {
      chat_id: m.chat.id,
      message_id: duelGuess.duel.message_id,
      ...duelView(duelGuess.duel),
    });
    if (duelGuess.finished) {
      await extendCleanup(m.chat.id, duelGuess.duel.message_id, 15);
    }
  } catch (_) { /* best effort */ }
}

/** Guess in the group round (r = uhm_clean_number_guess): reaction first, then the rest in the background. */
async function roundGuessed(m: any, round: { id: number; message_id: number }, r: any) {
  if (r?.error === "dup") {
    await react(m.chat.id, m.message_id, "👀"); // somebody already tried this code; not counted
    return;
  }
  if (!r?.round) return;

  await react(m.chat.id, m.message_id, r.reaction);
  const card = Number(r.card || round.message_id);
  await background(async () => {
    const deleted = deleteMessages(m.chat.id, r.delete);
    // Code IQ: possible codes + digit board on the live card; a win is rated once (fun/iq.ts).
    const view = await withCodeIq(r.round, m.chat.id);
    const [, shown] = await Promise.all([
      deleted,
      r.relocate ? moveNumberCard(m.chat.id, round.id, card, view) : editNumberCard(m.chat.id, card, view),
    ]);
    if (r.round.state !== "open" && shown) await extendCleanup(m.chat.id, shown, 15);
  });
}

export async function funCallback(q: any) {
  const msg = q.message;
  if (!isGroupChat(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }
  const chat = msg.chat.id;
  await syncMember(chat, q.from);
  const parts = String(q.data || "").split(":");
  const act = parts[1];

  if (act === "clean") {
    await cleanCallback(q, parts);
    return;
  }

  if (act === "next" && parts[2] === "random") {
    const res = await funStart(chat, q.from, "random");
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, "بزن بریم! 🎲");
    }
    return;
  }

  if (act === "score") {
    const mode = parts[2] === "all" ? "all" : "week";
    const isScoreCard = typeof msg.text === "string" &&
      (msg.text.includes("UHM | لیگ هفتگی") || msg.text.includes("UHM | جدول کل دوران"));
    await answer(q);
    await funScore(chat, q.from.id, mode, isScoreCard ? msg.message_id : undefined);
    return;
  }

  if (act === "iq") {
    await answer(q);
    await iqBoard(chat, q.from.id, msg);
    return;
  }

  if (act === "qm" || act === "qb" || act === "qt" || act === "ql" || act === "qa") {
    await quizMenuCallback(q, chat, act, parts);
    return;
  }

  if (act === "again") {
    let kind = parts[2] || "";
    if (/^\d+$/.test(kind)) {
      const rows = await db(`uhm_fun_rounds?id=eq.${Number(kind)}&chat_id=eq.${chat}&select=kind&limit=1`);
      kind = rows?.[0]?.kind || "random";
    }
    if (!["quiz", "word", "number", "either", "random"].includes(kind)) kind = "random";
    const res = await funStart(chat, q.from, kind);
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, "دور جدید باز شد!");
    }
    return;
  }

  const id = parseId(parts[2]);
  if (!id) {
    await answer(q);
    return;
  }

  let val = "";
  if (act === "close") {
    val = "close";
  } else if (act === "pick" && /^[0-3]$/.test(parts[3] || "")) {
    val = parts[3];
  } else if (act === "letter" && /^\d{1,2}$/.test(parts[3] || "")) {
    const idx = Number(parts[3]);
    if (idx < 0 || idx >= FUN_ALPHABET.length) {
      await answer(q);
      return;
    }
    val = FUN_ALPHABET[idx];
  } else {
    await answer(q);
    return;
  }

  if (val !== "close") {
    const g = await gate(chat, q.from.id, "fun", id);
    if (g?.banned) {
      await answer(q, blockText("banned", g), true);
      return;
    }
  }

  const r = await funRpc("action", {
    p_id: id,
    p_chat: chat,
    p_msg: msg.message_id,
    p_user: q.from.id,
    p_name: playerName(q.from),
    p_value: val,
  });

  const errMap: Record<string, string> = {
    already_voted: "قبلاً تو این دور شرکت کردی!",
    already_guessed: "این حرف قبلاً زده شده.",
    not_owner: "فقط کسی که این دور رو شروع کرده می‌تونه زودتر ببندتش.",
    expired: "مهلت این دور تموم شده.",
    closed: "این دور تموم شده.",
  };

  if (r?.error) {
    await answer(q, errMap[r.error] || "الان نشد، دوباره امتحان کن.", r.error === "not_owner");
    if (r.round) {
      try {
        await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...funView(r.round) });
      } catch (_) { /* best effort */ }
    }
    return;
  }

  let toast = "";
  if (r?.my_result === "correct") {
    toast = r.round?.state === "open"
      ? `ایول! درست زدی 🎯 (نفر ${faNum(r.my_rank)}) — صبر کن بقیه هم بزنن`
      : `دمت گرم! درست بود 🎯`;
  } else if (r?.my_result === "wrong") {
    toast = r.round?.state === "open"
      ? "نه، این گزینه نبود! صبر کن ببینیم بقیه چی می‌زنن 👀"
      : "نه، این یکی اشتباه بود!";
  } else if (r?.my_result === "voted") {
    toast = r.round?.state === "open" ? "رایت ثبت شد! ببینیم اکثریت با کیه 👀" : "رایت ثبت شد و نتیجه دراومد!";
  } else if (act === "letter") {
    toast = r?.hit ? "درست بود! 👏" : "تو کلمه نبود!";
  }

  await answer(q, toast);
  if (r?.round) {
    try {
      await tg("editMessageText", { chat_id: chat, message_id: msg.message_id, ...funView(r.round) });
      if (r.round.state !== "open") {
        await extendCleanup(chat, msg.message_id, 15);
      }
    } catch (_) { /* best effort */ }
  }
}
