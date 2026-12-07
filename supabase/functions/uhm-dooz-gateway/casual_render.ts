// Rendering of unrated games (👹 غول UHM in groups, inline dooz in private chats): the board message,
// the start menu, the inline invitation and the record line.
import { faNum, oneLine } from "../_shared/text.ts";

export const BOT_NAME = "👹 غول UHM";
/** Callback prefixes: group bot games / inline games. */
export const GROUP = "dzb";
export const INLINE = "dzi";

type Btn = { text: string; callback_data: string; style?: string };
const btn = (text: string, callback_data: string, style?: string): Btn =>
  style ? { text, callback_data, style } : { text, callback_data };
const kb = (rows: Btn[][]) => ({ inline_keyboard: rows });

export const sizeLabel = (size: number) => (size === 5 ? "۵×۵ · چهارتا پشت هم" : "۳×۳");
const sym = (s: string) => (s === "X" ? "✕" : "◯");
const nameOf = (g: any, side: "X" | "O") => {
  const id = side === "X" ? g.x_user : g.o_user;
  if (id === null || id === undefined) return BOT_NAME;
  return oneLine((side === "X" ? g.x_name : g.o_name) || "بازیکن", 40);
};
/** The side the bot plays in a bot game (null for friends). */
export const botSide = (g: any): "X" | "O" | null =>
  g.mode !== "bot" ? null : g.x_user === null || g.x_user === undefined ? "X" : "O";
export const humanSide = (g: any): "X" | "O" | null => {
  const b = botSide(g);
  return b ? (b === "X" ? "O" : "X") : null;
};
/** Which side a user plays (null = not a player). */
export const sideOf = (g: any, user: number): "X" | "O" | null =>
  String(g.x_user) === String(user) ? "X" : String(g.o_user) === String(user) ? "O" : null;

/** "ردیف ۲، ستون ۳" for a cell. */
export const cellName = (cell: number, size: number) =>
  `ردیف ${faNum(Math.floor(cell / size) + 1)}، ستون ${faNum((cell % size) + 1)}`;

const TAUNTS = [
  "غول همیشه بیداره 😈",
  "یه بار دیگه؟ این دفعه شاید… 😏",
  "حرکت خوبی بود، ولی کافی نبود 👹",
  "غول گرسنه‌ست، باز هم بیا 🍽",
];
const DRAWS3 = [
  "🤝 مساوی! غول رو نگه داشتی — تو ۳×۳ این یعنی بازی بی‌نقص 💪",
  "🤝 مساوی! یه اشتباه نکردی؛ آفرین 👏",
];

function statusLine(g: any): string {
  const bot = botSide(g);
  const size = Number(g.size) || 3;
  if (g.status === "playing") {
    const turnName = nameOf(g, g.turn);
    if (!bot) return `🎯 نوبت ${turnName} (${sym(g.turn)})`;
    const lastByBot = g.last_cell !== null && g.last_cell !== undefined && g.board?.[g.last_cell] === bot;
    return (lastByBot ? `👹 حرکت غول: ${cellName(Number(g.last_cell), size)}\n` : "") +
      `🎯 نوبت توئه (${sym(g.turn)}) — یه خونه رو بزن`;
  }
  if (g.status === "draw") return bot && size === 3 ? DRAWS3[Number(g.id) % DRAWS3.length] : "🤝 مساوی شد!";
  if (g.status === "expired") return "⏰ این دست به خاطر بی‌حرکتی تموم شد.";
  const winner = g.winner === "X" || g.winner === "O" ? g.winner : null;
  const loserSide = winner === "X" ? "O" : "X";
  if (g.status === "resigned") {
    return bot
      ? `🏳️ ${nameOf(g, loserSide)} تسلیم شد. ${BOT_NAME} برد.`
      : `🏳️ ${nameOf(g, loserSide)} تسلیم شد؛ 🏆 ${nameOf(g, winner || "X")} برد.`;
  }
  if (bot && winner === bot) return `${BOT_NAME} برد! ${TAUNTS[Number(g.id) % TAUNTS.length]}`;
  if (bot) return `🏆 ${nameOf(g, winner || "X")} غول رو شکست داد! واقعاً کار هر کسی نیست 🔥`;
  return `🏆 برنده: ${nameOf(g, winner || "X")}`;
}

function seriesLine(g: any): string {
  const s = g.series;
  if (!s || Number(s.games) < 1) return "";
  return `\n\n📊 این سری: ${nameOf(g, "X")} ${faNum(s.x || 0)} – ${faNum(s.o || 0)} ${nameOf(g, "O")}` +
    (Number(s.draws) ? ` · مساوی ${faNum(s.draws)}` : "");
}

export interface RenderOptions {
  /** Inline message (no group buttons). */
  inline?: boolean;
  /** Show the "really resign?" row. */
  confirmQuit?: boolean;
}

/** The board message of an unrated game. */
export function renderCasual(g: any, o: RenderOptions = {}) {
  const size = Number(g.size) === 5 ? 5 : 3;
  const p = o.inline ? INLINE : GROUP;
  const title = g.mode === "bot" ? `UHM | ${BOT_NAME} · ${sizeLabel(size)}` : `UHM | دوز دوستانه · ${sizeLabel(size)}`;
  const text = `${title}\n━━━━━━━━━━━━━━\n\n✕  ${nameOf(g, "X")}\n◯  ${nameOf(g, "O")}\n\n${statusLine(g)}${
    seriesLine(g)
  }`;

  const line = new Set<number>((g.line || []).map(Number));
  const playing = g.status === "playing";
  const bot = botSide(g);
  const rows: Btn[][] = [];
  for (let r = 0; r < size; r++) {
    const row: Btn[] = [];
    for (let c = 0; c < size; c++) {
      const i = r * size + c;
      const v = g.board?.[i] || ".";
      const win = line.has(i);
      const label = v === "X" ? (win ? "❌" : "✕") : v === "O" ? (win ? "⭕" : "◯") : "·";
      const style = win ? "success" : playing && bot && i === Number(g.last_cell) && v === bot ? "primary" : undefined;
      const data = playing && v === "." ? (o.inline ? `${p}:p:${i}` : `${p}:p:${g.id}:${i}`) : `${p}:z`;
      row.push(btn(label, data, style));
    }
    rows.push(row);
  }
  const ref = o.inline ? "" : `:${g.id}`;
  if (playing) {
    rows.push(
      o.confirmQuit
        ? [btn("✅ آره، تسلیم", `${p}:qy${ref}`, "danger"), btn("↩️ ادامه می‌دم", `${p}:qn${ref}`)]
        : [btn("🏳️ تسلیم", `${p}:q${ref}`), btn("❓ راهنما", o.inline ? `${p}:h` : `dz:rules:${g.id}`)],
    );
  } else if (g.mode === "bot") {
    rows.push([btn("▶️ دوباره · من اول", `${p}:a${ref}:h`), btn("👹 دوباره · غول اول", `${p}:a${ref}:b`)]);
    rows.push(
      o.inline
        ? [btn("📊 رکورد من", `${p}:r`)]
        : [btn("📊 رکورد من", `${p}:r`), btn("بازی شانسی 🎲", "fun:next:random")],
    );
  } else {
    rows.push([btn("🔄 دست بعد (جابه‌جا)", `${p}:a${ref}`), btn("📊 رکورد من", `${p}:r`)]);
  }
  return { text, reply_markup: kb(rows) };
}

/** Start menu of a bot game in a group (only `owner` may press). */
export function renderMenu(owner: any, ownerName: string) {
  const id = Number(owner);
  return {
    text: `UHM | ${BOT_NAME}\n━━━━━━━━━━━━━━\n\n${oneLine(ownerName, 40)}، می‌خوای با غول دوز بزنی؟\n\n` +
      `• ۳×۳ کلاسیک: غول هیچ‌وقت نمی‌بازه — مساوی یعنی بازی بی‌نقص 😏\n` +
      `• ۵×۵ (چهارتا پشت هم): خیلی قویه، ولی با یه تله‌ی خوب می‌شه زدش 🔥\n\n` +
      `بی‌امتیازه؛ فقط رکوردت تو /mystats ثبت می‌شه. اندازه و نوبت رو انتخاب کن 👇`,
    reply_markup: kb([
      [btn("۳×۳ · من اول ▶️", `${GROUP}:n:${id}:3:h`), btn("۳×۳ · غول اول 👹", `${GROUP}:n:${id}:3:b`)],
      [btn("۵×۵ · من اول ▶️", `${GROUP}:n:${id}:5:h`), btn("۵×۵ · غول اول 👹", `${GROUP}:n:${id}:5:b`)],
      [btn("👥 نه، با بچه‌های گروه", `${GROUP}:hu:${id}`), btn("✖️ بستن", `${GROUP}:x:${id}`)],
    ]),
  };
}

/** Inline invitation to a friend (the first other person who presses «قبول» plays ◯). */
export function inviteText(name: string, size: number) {
  return `UHM | دوز دوستانه · ${sizeLabel(size)}\n━━━━━━━━━━━━━━\n\n✕  ${oneLine(name, 40)}\n◯  منتظر حریف…\n\n` +
    (size === 5 ? "روی صفحه‌ی ۵×۵ هر کی زودتر چهارتا پشت هم بچینه می‌بره.\n" : "") +
    `دکمه‌ی «قبول بازی» رو بزن تا شروع کنیم ⚔️`;
}
export const inviteMarkup = (owner: number, size: number) =>
  kb([[btn("⚔️ قبول بازی", `${INLINE}:j:${owner}:${size}`)]]);

/** Inline: a member against the bot, before choosing who starts. */
export function botInviteText(name: string, size: number) {
  return `UHM | ${BOT_NAME} · ${sizeLabel(size)}\n━━━━━━━━━━━━━━\n\n${oneLine(name, 40)} می‌خواد با غول دوز بزنه!\n` +
    (size === 3 ? "غول تو ۳×۳ هیچ‌وقت نمی‌بازه… بیا ببینیم مساوی می‌گیری؟ 😏\n" : "۵×۵ سخته، ولی غیرممکن نیست 🔥\n") +
    `\nنوبت رو انتخاب کن 👇`;
}
export const botInviteMarkup = (owner: number, size: number) =>
  kb([[btn("▶️ من اول", `${INLINE}:b:${owner}:${size}:h`), btn("👹 غول اول", `${INLINE}:b:${owner}:${size}:b`)]]);

const wdl = (r: any) => `برد ${faNum(r?.w || 0)} · مساوی ${faNum(r?.d || 0)} · باخت ${faNum(r?.l || 0)}`;
const played = (r: any) => Number(r?.w || 0) + Number(r?.d || 0) + Number(r?.l || 0);

/** Record lines for /mystats ("" when the member never played the bot). */
export function recordLines(rec: any): string {
  if (!rec) return "";
  const parts: string[] = [];
  if (played(rec.bot3)) parts.push(`۳×۳: ${wdl(rec.bot3)}`);
  if (played(rec.bot5)) parts.push(`۵×۵: ${wdl(rec.bot5)}`);
  return parts.length ? `\n\n${BOT_NAME} (بی‌امتیاز)\n${parts.join("\n")}` : "";
}

/** Short record for a popup (≤ 200 characters). */
export function recordPopup(rec: any): string {
  const lines = [
    `📊 رکورد تو مقابل غول`,
    `۳×۳: ${wdl(rec?.bot3)}`,
    `۵×۵: ${wdl(rec?.bot5)}`,
  ];
  if (played(rec?.friend)) lines.push(`با دوستان (اینلاین): ${wdl(rec.friend)}`);
  return lines.join("\n").slice(0, 200);
}

export const INLINE_RULES = "دوز اینلاین UHM\n• ۳×۳: سه‌تا پشت هم\n• ۵×۵: چهارتا پشت هم (افقی، عمودی، مورب)\n" +
  "• بی‌امتیازه؛ نتیجه فقط تو رکوردت ثبت می‌شه\n• ۱۰ دقیقه بی‌حرکتی با غول = پایان دست";
