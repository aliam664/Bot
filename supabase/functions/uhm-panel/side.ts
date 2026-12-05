// Telegram side effects of panel actions + the scheduled job (alerts, weekly winners draft).
import { ADMIN_IDS, BOT_ID } from "../_shared/env.ts";
import { forwardUpdate } from "../_shared/http.ts";
import type { PanelUser } from "./auth.ts";
import { PanelError, rpc, sql, tg, tgTry } from "./clients.ts";
import { alertText, CLOSED_TEXT, PANEL_URL, tehranDate, warningText, weekRange, winnersText } from "./text.ts";

const openButton = (text = "🛡 باز کردن پنل") => ({ inline_keyboard: [[{ text, web_app: { url: PANEL_URL } }]] });

/** Turns the messages of a closed game into "closed by the admins" (text, caption or just no buttons). */
export async function markClosed(chat: number, ids: number[]) {
  await Promise.all(
    ids.filter((id) => Number.isSafeInteger(Number(id))).map(async (message_id) => {
      const empty = { inline_keyboard: [] };
      if (await tgTry("editMessageText", { chat_id: chat, message_id, text: CLOSED_TEXT, reply_markup: empty })) return;
      if (
        await tgTry("editMessageCaption", { chat_id: chat, message_id, caption: CLOSED_TEXT, reply_markup: empty })
      ) return;
      await tgTry("editMessageReplyMarkup", { chat_id: chat, message_id, reply_markup: empty });
    }),
  );
}

/** Private warning; delivered=false when the user never started the bot (or blocked it). */
export async function sendWarning(user: number, custom: string): Promise<boolean> {
  return !!(await tgTry("sendMessage", { chat_id: user, text: warningText(custom) }));
}

/** Tells every other admin about a sensitive action (feature: dangerous actions notify all admins). */
export async function notifyAdmins(actor: PanelUser, summary: string) {
  const text = `🛡 ${actor.name}\n${summary}`;
  await Promise.all(
    ADMIN_IDS.filter((id) => id !== String(actor.id)).map((id) =>
      tgTry("sendMessage", { chat_id: Number(id), text, reply_markup: openButton("🧾 دیدن در پنل") })
    ),
  );
}

const START_COMMANDS: Record<string, string> = {
  wordle: "/wordle",
  quiz: "/quiz",
  number: "/number",
  word: "/word",
  either: "/either",
  chain: "/chain",
  dooz: "/dooz",
};

/**
 * Starts a game as if the admin had typed its command in the group: a synthetic message goes
 * through the normal webhook chain (uhm-wordle → …), so every rule of the game still applies.
 * No update_id → it is not recorded as a group message by the analytics/report recorders.
 */
export async function startGame(chat: number, admin: PanelUser, game: string, opt: string) {
  const cmd = START_COMMANDS[game];
  if (!cmd) throw new PanelError("bad_game");
  const clean = String(opt || "").replace(/[\r\n/@]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  const text = clean ? `${cmd} ${clean}` : cmd;
  const [first, ...rest] = admin.name.split(" ");
  const update = {
    message: {
      message_id: 2147483647, // never a real message: replies use allow_sending_without_reply
      date: Math.floor(Date.now() / 1000),
      chat: { id: chat, type: "supergroup" },
      from: {
        id: admin.id,
        is_bot: false,
        first_name: first || "ادمین",
        last_name: rest.join(" ") || undefined,
        username: admin.username || undefined,
      },
      text,
      entities: [{ type: "bot_command", offset: 0, length: cmd.length }],
    },
  };
  const r = await forwardUpdate("uhm-wordle", update);
  await r.body?.cancel();
  if (!r.ok) throw new PanelError("start_failed", 502);
}

/** Saturday 00:00 Tehran of the current week (from the database: the league's own clock). */
export async function weekStart(): Promise<string> {
  return new Date(await sql("uhm_iran_week_start", {})).toISOString();
}

/** Last week's exact board → editable announcement text. */
export async function winnersDraft(chat: number) {
  const ws = await weekStart();
  const since = new Date(new Date(ws).getTime() - 7 * 864e5).toISOString();
  const rows = await rpc("board", { p_chat: chat, p_since: since, p_until: ws });
  return { since, until: ws, rows: rows.slice(0, 10), text: winnersText(rows, since) };
}

export async function sendWinners(chat: number, text: string) {
  const body = String(text || "").trim().slice(0, 3800);
  if (!body) throw new PanelError("empty");
  return await tg("sendMessage", { chat_id: chat, text: body });
}

/** Cron (every 30s, only when uhm_panel_has_work()): PM alerts + Saturday winners reminder. */
export async function runJob() {
  // Admins are never treated as suspects: their alerts are dropped.
  await rpc("alerts_ignore", { p_users: ADMIN_IDS.map(Number).filter((n) => n > 0 && n !== BOT_ID) });
  const alerts: any[] = await rpc("alerts_take", { p_limit: 10 });
  for (const a of alerts) {
    await Promise.all(
      ADMIN_IDS.map((id) =>
        tgTry("sendMessage", { chat_id: Number(id), text: alertText(a), reply_markup: openButton("🔎 بررسی در پنل") })
      ),
    );
  }
  const ws = await weekStart();
  const age = Date.now() - new Date(ws).getTime();
  if (age >= 0 && age < 15 * 60e3 && await rpc("notice_once", { p_key: `winners:${tehranDate(ws)}` })) {
    const since = new Date(new Date(ws).getTime() - 7 * 864e5).toISOString();
    const text = `📣 هفته‌ی لیگ تمام شد (${
      weekRange(since)
    }).\nپیش‌نویس اعلام برنده‌ها آماده است؛ در پنل ← 🏆 جدول ← 📣 ببین، ویرایش کن و بفرست.`;
    await Promise.all(
      ADMIN_IDS.map((id) => tgTry("sendMessage", { chat_id: Number(id), text, reply_markup: openButton() })),
    );
  }
  return { alerts: alerts.length };
}
