// Routes one Telegram update (called by uhm-wordle):
//   1. dashboard traffic → uhm-admin-dashboard (which may hand it to uhm-wordchain-service)
//   2. "duel:*" / "fun:*" buttons, guide phrases, duel invitations, fun commands, number guesses
//   3. everything else → uhm-dooz-gateway
import { commandRegex } from "../_shared/bot.ts";
import { isGroupChat } from "../_shared/chat.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { enqueueCleanup, syncMember, tg } from "./clients.ts";
import { ensureCommands } from "./commands.ts";
import { CMD_CLEANUP, CMD_FUN } from "./config.ts";
import { duelCallback, duelStart } from "./duel/duel.ts";
import { parseDuelMessage } from "./duel/parse.ts";
import { funCallback, funDaily, funQuizCommand, funScore, funStart, handleNumericInputs } from "./fun/fun.ts";
import { handleGuideCommand } from "./guide.ts";

const DASHBOARD = "uhm-admin-dashboard";
const NEXT = "uhm-dooz-gateway";
const DASHBOARD_COMMAND = commandRegex(["dashboard"]);
const ADMIN_COMMAND = commandRegex(["admin"]);
/** "پین راهنما" / "پین بازی" — pin the guide. */
const PIN_GUIDE = /^(پین\s+راهنما|پین\s+بازی)$/u;
/** "راهنمای بازی" / "راهنمای ربات" — show the guide. */
const SHOW_GUIDE = /^(راهنمای\s+بازی|راهنمای\s+ربات)$/u;

export async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const t = await r.text();
  if (!r.ok || t === "Error") throw Error("dooz gateway failed");
}

export async function handleUpdate(u: any) {
  const m = u.message;
  const q = u.callback_query;

  // ── 1. Admin dashboard ───────────────────────────────────────────────────
  const dashboardOnly = q?.data?.startsWith("ad:") ||
    (m?.chat?.type === "private" && DASHBOARD_COMMAND.test(String(m.text || "")));
  const dashboardInput = dashboardOnly ||
    (isGroupChat(m?.chat) && Number.isSafeInteger(m.message_id)) ||
    (m?.chat?.type === "private" && ADMIN_COMMAND.test(String(m.text || "")));
  if (dashboardInput) {
    try {
      const dr = await forwardUpdate(DASHBOARD, u);
      if (!dr.ok) throw Error("dashboard unavailable");
      if ((await dr.json()).handled) return;
    } catch (e) {
      console.error("dashboard forwarding failed", String(e));
      if (dashboardOnly) throw e;
    }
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
    await syncMember(m.chat.id, m.from);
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

    const cmd = CMD_FUN.exec(txtTrim);
    if (cmd) {
      await ensureCommands();
      const action = cmd[1].toLowerCase();
      if (action === "score") {
        await funScore(m.chat.id, m.from.id, "week");
      } else if (action === "daily") {
        await funDaily(m.chat.id, m.from);
      } else if (action === "pin") {
        await handleGuideCommand(m, true);
      } else if (action === "guide" || action === "help") {
        await handleGuideCommand(m, false);
      } else if (action === "quiz") {
        await funQuizCommand(m, txtTrim.slice(cmd[0].length));
      } else {
        const res = await funStart(m.chat.id, m.from, action);
        if (res?.errorText) await tg("sendMessage", { chat_id: m.chat.id, text: res.errorText });
      }
      return;
    }

    if (m.text && Number.isSafeInteger(m.message_id) && (await handleNumericInputs(m))) return;
  }

  // ── 4. Everything else ───────────────────────────────────────────────────
  await forward(u);
}
