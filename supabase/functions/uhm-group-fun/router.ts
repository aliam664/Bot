// Routes one Telegram update (called by uhm-wordle):
//   0. AI assistant traffic ("ai:*" buttons, admins' private messages incl. photos/files,
//      /learn in groups, /faq and /mysetup anywhere, new members to welcome) → uhm-ai-assistant
//   1. dashboard traffic → uhm-admin-dashboard (which may hand it to uhm-wordchain-service)
//      1b. Assetto Corsa log files (log.txt, …) in groups / private chats → uhm-ai-assistant
//   2. "duel:*" / "fun:*" buttons, guide phrases, duel invitations, fun commands, number guesses,
//      /photos («🏆 برترین عکس‌ها»), then group questions to the bot (reply to the bot / tag, also photos with such a caption)
//      → uhm-ai-assistant
//   3. everything else → uhm-dooz-gateway
import { BOT_USERNAME, commandRegex } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { ADMIN_IDS, BOT_ID } from "../_shared/env.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { reportDownstream, ReportedError } from "../_shared/alert.ts";
import { isLogFile } from "../_shared/log_file.ts";
import { enqueueCleanup, syncMember, tg } from "./clients.ts";
import { ensureCommands } from "./commands.ts";
import { CMD_CLEANUP, CMD_FUN } from "./config.ts";
import { duelCallback, duelStart } from "./duel/duel.ts";
import { parseDuelMessage } from "./duel/parse.ts";
import {
  funCallback,
  funDaily,
  funQuizCommand,
  funScore,
  funStart,
  handleNumericInputs,
  sayStartError,
} from "./fun/fun.ts";
import { cleanCommand } from "./fun/clean.ts";
import { iqBoard } from "./fun/iq.ts";
import { handleGuideCommand } from "./guide.ts";
import { background } from "./background.ts";
import { enDigits } from "../_shared/text.ts";

const DASHBOARD = "uhm-admin-dashboard";
const AI = "uhm-ai-assistant";
const NEXT = "uhm-dooz-gateway";
/** Something that looks like an AI provider API key (never forwarded to the analytics logger). */
const KEY_LIKE =
  /AIza[0-9A-Za-z_\-]{35}|AQ\.[0-9A-Za-z_\-]{30,}|gsk_[0-9A-Za-z]{40,}|sk-or-[0-9A-Za-z\-]{32,}|sk-(?:orca|xt)-[0-9A-Za-z_\-]{16,}/;
const MENTION = new RegExp(`@${BOT_USERNAME}\\b`, "i");
const DASHBOARD_COMMAND = commandRegex(["dashboard"]);
/** "/learn …" (text or photo caption): an admin teaching the assistant's knowledge base. */
const LEARN_COMMAND = new RegExp(`^/learn(?:@${BOT_USERNAME})?(?:\\s|$)`, "i");
const ADMIN_COMMAND = commandRegex(["admin"]);
/** The assistant's member commands: /faq (top problems) and /mysetup («🖥 سیستم من»), groups and private. */
const ASSISTANT_COMMAND = commandRegex(["faq", "mysetup"]);
/** "پین راهنما" / "پین بازی" — pin the guide. */
const PIN_GUIDE = /^(پین\s+راهنما|پین\s+بازی)$/u;
/** "/photos" or «🏆 برترین عکس‌ها»: the photo contest ranking of uhm-ai-assistant. */
const PHOTOS_COMMAND = new RegExp(
  `^(?:\\/photos(?:@${BOT_USERNAME})?|(?:🏆\\s*)?برترین\\s*عکس(?:\\u200c|\\s)?(?:ها|های\\s*گروه))\\s*$`,
  "iu",
);
/** "راهنمای بازی" / "راهنمای ربات" — show the guide. */
const SHOW_GUIDE = /^(راهنمای\s+بازی|راهنمای\s+ربات)$/u;

/** 1–7 digits (Persian digits allowed): a code guess or a custom duel stake. */
const NUMBER = /^\d{1,7}$/;
/** "بات <word>" — a word-chain answer (uhm-admin-dashboard hands it to uhm-wordchain-service). */
const BOT_WORD = /^\s*بات[ \t]/u;

/**
 * A group message uhm-admin-dashboard can only record, never handle: no command (/chain, /medals…),
 * no reply and no "بات <word>" (word-chain candidates), no file (log files wait for the record),
 * nothing addressed to the bot.
 */
const onlyRecorded = (m: any) =>
  isGroupChat(m?.chat) && !m.document && !addressesBot(m) &&
  !(typeof m.text === "string" && (m.text.startsWith("/") || BOT_WORD.test(m.text) || m.reply_to_message));

export async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const t = await r.text();
  // its own 500 ("Error"): uhm-dooz-gateway already told the admins; anything else it could not
  if (r.status === 500 || t === "Error") throw new ReportedError("dooz gateway failed");
  if (!r.ok) throw Error(`dooz gateway failed (${r.status})`);
}

/** Hands the update to uhm-ai-assistant; true when it took it. Failures mean "not handled". */
async function askAssistant(u: unknown): Promise<boolean> {
  try {
    const r = await forwardUpdate(AI, u);
    if (!r.ok) {
      await reportDownstream("uhm-group-fun", AI, { status: r.status }, { update: u });
      throw new ReportedError(`status ${r.status}`);
    }
    return (await r.json())?.handled === true;
  } catch (e) {
    console.error("ai assistant forwarding failed", String(e));
    await reportDownstream("uhm-group-fun", AI, { error: e }, { update: u }); // quiet for ReportedError
    return false;
  }
}

const isAdminPrivate = (m: any) =>
  m?.chat?.type === "private" && !!m.from?.id && !m.from.is_bot && String(m.from.id) === String(m.chat.id) &&
  ADMIN_IDS.includes(String(m.from.id));

/** A photo, or an image sent as a file. */
const isImage = (m: any) => !!m?.photo || String(m?.document?.mime_type || "").startsWith("image/");

/**
 * A group message (or a photo with a caption) replying to the bot or tagging it — the assistant
 * decides if it is a question.
 */
const addressesBot = (m: any) => {
  const text = typeof m.text === "string" ? m.text : isImage(m) && typeof m.caption === "string" ? m.caption : null;
  return text !== null && !text.trim().startsWith("/") &&
    ((!!BOT_ID && Number(m.reply_to_message?.from?.id) === BOT_ID) || MENTION.test(text));
};

export async function handleUpdate(u: any) {
  const m = u.message;
  const q = u.callback_query;

  // ── 0. AI assistant admin panel ──────────────────────────────────────────
  if (q?.data?.startsWith("ai:")) {
    if (await askAssistant(u)) return;
    throw new ReportedError("ai assistant unavailable"); // askAssistant told the admins
  }
  if (isAdminPrivate(m) && (typeof m.text === "string" || m.photo || m.document || m.sticker)) {
    if (await askAssistant(u)) return;
    // Assistant down: a pasted key must still never reach the analytics logger.
    if (typeof m.text === "string" && KEY_LIKE.test(m.text)) {
      try {
        await tg("deleteMessage", { chat_id: m.chat.id, message_id: m.message_id });
      } catch (_) { /* best effort */ }
      return;
    }
  }

  if (isGroupChat(m?.chat) && LEARN_COMMAND.test(String(m.text ?? m.caption ?? "").trim())) {
    if (await askAssistant(u)) return;
  }
  if (
    (isGroupChat(m?.chat) || m?.chat?.type === "private") && m?.from?.id && !m.from.is_bot &&
    ASSISTANT_COMMAND.test(String(m.text ?? "").trim())
  ) {
    if (await askAssistant(u)) return;
  }
  // A new member: the assistant welcomes them (in the background) and the chain goes on.
  if (isGroupChat(m?.chat) && Array.isArray(m.new_chat_members) && m.new_chat_members.length) {
    await askAssistant(u);
  }

  // ── 1. Admin dashboard ───────────────────────────────────────────────────
  const dashboardOnly = q?.data?.startsWith("ad:") ||
    (m?.chat?.type === "private" && DASHBOARD_COMMAND.test(String(m.text || "")));
  const dashboardInput = dashboardOnly ||
    (isGroupChat(m?.chat) && Number.isSafeInteger(m.message_id)) ||
    (m?.chat?.type === "private" && ADMIN_COMMAND.test(String(m.text || "")));
  if (dashboardInput) {
    const toDashboard = async (): Promise<boolean> => {
      try {
        const dr = await forwardUpdate(DASHBOARD, u);
        if (!dr.ok) {
          await reportDownstream("uhm-group-fun", DASHBOARD, { status: dr.status }, { update: u });
          throw new ReportedError("dashboard unavailable");
        }
        return (await dr.json()).handled === true;
      } catch (e) {
        console.error("dashboard forwarding failed", String(e));
        if (!(e instanceof ReportedError)) {
          await reportDownstream("uhm-group-fun", DASHBOARD, { error: e }, { update: u });
        }
        if (dashboardOnly) throw new ReportedError(String((e as Error)?.message || e));
        return false;
      }
    };
    // A group message the dashboard can only record (no word-chain traffic, no file, not for the
    // assistant) does not wait for it: the reaction to a number guess used to wait ~0.2 s here.
    if (!dashboardOnly && onlyRecorded(m)) await background(toDashboard);
    else if (await toDashboard()) return;
  }

  // ── 1b. Assetto Corsa log files (after the dashboard recorded group messages) ──
  if (isLogFile(m) && !m.from?.is_bot && (isGroupChat(m.chat) || m.chat?.type === "private")) {
    if (await askAssistant(u)) return;
  }

  // ── 2. Buttons ───────────────────────────────────────────────────────────
  if (q?.data?.startsWith("duel:")) {
    await ensureCommands();
    return duelCallback(q);
  }
  if (q?.data?.startsWith("fun:")) {
    await ensureCommands();
    return funCallback(q);
  }

  // ── 3. Group messages ────────────────────────────────────────────────────
  if (isGroupChat(m?.chat) && m.from?.id && !m.from.is_bot) {
    // A typed number (code guess, duel guess, custom stake): one database call that also syncs the member.
    let synced = false;
    if (typeof m.text === "string" && Number.isSafeInteger(m.message_id) && NUMBER.test(enDigits(m.text.trim()))) {
      const r = await handleNumericInputs(m);
      if (r === true) {
        if (m.reply_to_message?.from?.id && !m.reply_to_message.from.is_bot) {
          await syncMember(m.chat.id, m.reply_to_message.from);
        }
        return;
      }
      synced = r === "synced";
    }
    if (!synced) await syncMember(m.chat.id, m.from);
    if (m.reply_to_message?.from?.id && !m.reply_to_message.from.is_bot) {
      await syncMember(m.chat.id, m.reply_to_message.from);
    }
    // Bot commands are removed later to keep the group tidy.
    if (Number.isSafeInteger(m.message_id) && CMD_CLEANUP.exec(String(m.text || ""))) {
      await enqueueCleanup(m.chat.id, m.message_id, m.date, "command");
    }

    const txtTrim = String(m.text || "").trim();
    for (const [pattern, pin] of [[PIN_GUIDE, true], [SHOW_GUIDE, false]] as const) {
      if (pattern.test(txtTrim)) {
        await ensureCommands();
        if (Number.isSafeInteger(m.message_id)) await enqueueCleanup(m.chat.id, m.message_id, m.date, "command");
        return handleGuideCommand(m, pin);
      }
    }

    const duelParsed = parseDuelMessage(m);
    if (duelParsed) {
      await ensureCommands();
      return duelStart(m, duelParsed);
    }

    // The photo contest ranking lives in the assistant (no tag needed).
    if (PHOTOS_COMMAND.test(txtTrim) && (await askAssistant(u))) return;

    const cmd = CMD_FUN.exec(txtTrim);
    if (cmd) {
      await ensureCommands();
      const action = cmd[1].toLowerCase();
      if (action === "score") {
        await funScore(m.chat.id, m.from.id, "week");
      } else if (action === "daily") {
        await funDaily(m.chat.id, m.from);
      } else if (action === "iq") {
        await iqBoard(m.chat.id, m.from.id);
      } else if (action === "clean") {
        await cleanCommand(m);
      } else if (action === "pin") {
        await handleGuideCommand(m, true);
      } else if (action === "guide" || action === "help") {
        await handleGuideCommand(m, false);
      } else if (action === "quiz") {
        await funQuizCommand(m, txtTrim.slice(cmd[0].length));
      } else {
        await sayStartError(m.chat.id, m.from, await funStart(m.chat.id, m.from, action));
      }
      return;
    }

    // Questions to the bot → AI help assistant. Stickers: learned by the assistant (a sticker
    // replying to the assistant is a chat turn; the others continue the chain).
    if ((addressesBot(m) || m.sticker) && (await askAssistant(u))) return;
  }

  // ── 4. Everything else ───────────────────────────────────────────────────
  await forward(u);
}
