// Admin panel rules for the game services: per-game on/off, quiet mode and player bans
// (set in the admin Mini App, stored by uhm_panel_* — see docs/ADMIN_PANEL.md).
//
//   const g = await gate(chat, user.id, "quiz");
//   const why = blocked(g);               // "off" | "quiet" | "banned" | null
//
// Bans only stop FUTURE points (the database drops them anyway); the services use the gate to
// tell the player privately: a popup on buttons, a one-time private message on typed guesses.
// Fails open: when the panel tables are missing or the database errors, games run as before.
import { SERVICE_ROLE_KEY, SUPABASE_URL } from "./env.ts";
import { serviceHeaders } from "./supabase.ts";
import { postTelegram } from "./telegram.ts";
import { faNum } from "./text.ts";

export interface Gate {
  game: string | null;
  banned: boolean;
  ban_game: string | null;
  ban_until: string | null;
  disabled: boolean;
  /** Every game switched off in this chat. */
  off?: string[];
  quiet_until: string | null;
}
export type Block = "off" | "quiet" | "banned";

export const PANEL_GAMES = ["wordle", "quiz", "number", "word", "either", "dooz", "duel", "race", "chain"] as const;
const NAMES: Record<string, string> = {
  all: "همه‌ی بازی‌ها",
  wordle: "وردل",
  quiz: "کوییز",
  number: "کد عددی",
  word: "حدس کلمه",
  either: "دوراهی",
  dooz: "دوز",
  duel: "دوئل",
  race: "مسابقه‌ی کلمات",
  chain: "زنجیره",
};
export const gameLabel = (g: string | null | undefined) => NAMES[g || ""] || "این بازی";

const TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: Gate }>();
let downUntil = 0;

/** Forget cached answers (tests; after a panel change the cache expires within 10s anyway). */
export function clearGateCache() {
  cache.clear();
  downUntil = 0;
}

/** Rules for one player and game ("fun" + round id resolves the fun round's kind). null = no rules. */
export async function gate(
  chat: number,
  user: number,
  game: string,
  round: number | null = null,
): Promise<Gate | null> {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !Number.isSafeInteger(chat) || !Number.isSafeInteger(user)) return null;
  const now = Date.now();
  if (now < downUntil) return null;
  const key = `${chat}:${user}:${game}:${round ?? ""}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/uhm_panel_gate`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify({ p_chat: chat, p_user: user, p_game: game, p_round: round }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) downUntil = now + 60_000; // panel migration not applied yet
      return null;
    }
    const value = await res.json();
    if (!value || typeof value !== "object") return null;
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: now, value });
    return value as Gate;
  } catch (e) {
    console.error("panel gate unavailable", String(e));
    return null;
  }
}

/** Why the player may not play right now (quiet/off first: they concern the whole group). */
export function blocked(g: Gate | null): Block | null {
  if (!g) return null;
  if (g.quiet_until && new Date(g.quiet_until).getTime() > Date.now()) return "quiet";
  if (g.disabled) return "off";
  if (g.banned) return "banned";
  return null;
}

const TEHRAN_HM = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "Asia/Tehran",
});
const clock = (iso: string) => faNum(TEHRAN_HM.format(new Date(iso)));
const untilText = (iso: string | null) => {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  return ms < 20 * 3600e3 ? ` تا ساعت ${clock(iso)}` : ` تا ${faNum(Math.ceil(ms / 864e5))} روز دیگه`;
};

/** Short text for a block. "off"/"quiet" can go to the group; "banned" only to the player. */
export function blockText(why: Block, g: Gate, game?: string): string {
  if (why === "quiet") return `🤫 بازی‌ها${untilText(g.quiet_until)} به دستور مدیران متوقفه.`;
  if (why === "off") return `⏸ ${gameLabel(game || g.game)} فعلاً توسط مدیران خاموشه.`;
  const scope = g.ban_game === "all" ? "بازی‌ها" : gameLabel(g.ban_game);
  return `⛔️ فعلاً از ${scope} محرومی${untilText(g.ban_until)}؛ امتیازی برات ثبت نمی‌شه.`;
}

/**
 * Private notice for a banned player who typed a guess: at most once per ban every 6 hours
 * (uhm_panel_notice_once), and only if they ever started the bot (otherwise Telegram refuses
 * and nothing is shown). Never fails.
 */
export async function noticeBanned(chat: number, user: number, g: Gate): Promise<void> {
  try {
    const bucket = Math.floor(Date.now() / (6 * 3600e3));
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/uhm_panel_notice_once`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify({ p_key: `ban:${chat}:${user}:${g.ban_game}:${g.ban_until || "-"}:${bucket}` }),
    });
    if (!res.ok || (await res.json()) !== true) return;
    const r = await postTelegram("sendMessage", { chat_id: user, text: blockText("banned", g) });
    await r.body?.cancel();
  } catch (_) { /* best effort */ }
}

/** Quiet mode for the whole group (scheduler: no sparks, no automatic guide). */
export async function groupQuiet(chat: number): Promise<boolean> {
  return blocked(await gate(chat, 0, "all")) === "quiet";
}
