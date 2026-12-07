// Board rendering: the game message text + keyboard, rating lines and the rules text.
import { button, keyboard } from "../_shared/keyboard.ts";
import { faNum } from "../_shared/text.ts";

export function renderGame(g: any) {
  const a = g.x_display || g.x_name || "بازیکن اول";
  const hasTarget = g.status === "waiting" && g.target_user_id;
  const b = g.o_display || g.o_name || (hasTarget ? `${g.target_name || "حریف"} (دعوت‌شده)` : "منتظر حریف…");
  const mult = g.is_golden ? 2 : 1;

  const tags: string[] = [];
  if (g.is_golden) tags.push("✦ دور طلایی · امتیاز ۲ برابر");
  if (Number(g.stake || 0) > 0) tags.push(`⚔️ شرط دوئل: ${faNum(g.stake)} امتیاز`);
  const tagHeader = tags.length ? `\n${tags.join(" | ")}` : "";

  let status = "";
  if (g.status === "waiting") {
    if (hasTarget) {
      status = `⚔️ دعوت مستقیم برای ${g.target_name || "حریف"}!\n` +
        `تا ۹۰ ثانیه اولویت با اونه؛ بعدش هرکسی می‌تونه بیاد وسط.`;
    } else {
      status = g.summary_note
        ? `${g.summary_note}`
        : `کی پایه‌ست؟ دکمهٔ «قبول بازی» رو بزن تا شروع شه (برد +${faNum(6 * mult)} امتیاز).`;
    }
  } else if (g.status === "playing") {
    status = `نوبت ${g.turn === "X" ? a : b} (${g.turn === "X" ? "✕" : "◯"})`;
  } else if (g.status === "won") {
    const winDisp = String(g.winner_id) === String(g.x_user_id) ? a : b;
    status = `🏆 برنده: ${winDisp}${g.finish_reason === "resigned" ? " (حریف تسلیم شد)" : ""}`;
    if (g.summary_note) status += `\n\n${g.summary_note}`;
  } else if (g.status === "draw") {
    status = `🤝 مساوی شد! (هر نفر +${faNum(2 * mult)} امتیاز)`;
    if (g.summary_note) status += `\n\n${g.summary_note}`;
  } else if (g.status === "cancelled") {
    status = "دعوت لغو شد.";
  } else {
    status = "مهلت این دست تموم شد.";
  }

  const header = `UHM | دوز${tagHeader}\n━━━━━━━━━━━━━━\n\n✕  ${a}\n◯  ${b}\n\n${status}`;

  if (g.status === "waiting") {
    const topRow = hasTarget
      ? [button("قبول دوئل ⚔️", `dz:join:${g.id}`), button("فعلاً نه", `dz:decline:${g.id}`)]
      : [button("قبول بازی ⚔️", `dz:join:${g.id}`)];
    return {
      text: header,
      reply_markup: keyboard([
        topRow,
        [button("🤖 با ربات", "dzb:m"), button("راهنما", `dz:rules:${g.id}`), button("لغو دعوت", `dz:cancel:${g.id}`)],
      ]),
    };
  }

  const rows: any[][] = [];
  for (let row = 0; row < 3; row++) {
    const r: any[] = [];
    for (let col = 0; col < 3; col++) {
      const i = row * 3 + col;
      const c = g.board[i];
      r.push(button(c === "X" ? "✕" : c === "O" ? "◯" : "·", `dz:play:${g.id}:${i}`));
    }
    rows.push(r);
  }

  if (g.status === "playing") {
    rows.push([button("تسلیم", `dz:askresign:${g.id}`), button("راهنما", `dz:rules:${g.id}`)]);
  } else {
    if (g.o_user_id && ["won", "draw"].includes(g.status)) {
      rows.push([
        button("انتقام / دست بعد 🔄", `dz:rematch:${g.id}`),
        button("بازی شانسی 🎲", "fun:next:random"),
      ]);
    } else {
      rows.push([
        button("دوز جدید 🔄", `dz:new:${g.id}`),
        button("بازی شانسی 🎲", "fun:next:random"),
      ]);
    }
    rows.push([
      button("ریتینگ دوز 📊", `dz:rank:${g.id}`),
      button("لیگ هفته 🏆", "fun:score:week"),
    ]);
  }

  return { text: header, reply_markup: keyboard(rows) };
}

export function ratingDetails(g: any, r: any) {
  if (!r || r.rated === undefined) return "";
  if (!r.rated) return "\n\n(قبل از حرکت هر دو نفر تسلیم ثبت شد؛ بدون تغییر ریتینگ)";
  const line = (label: string, a: unknown, b: unknown) => {
    const before = Math.round(Number(a));
    const after = Math.round(Number(b));
    const change = after - before;
    return `${label}: ${faNum(before)} ← ${faNum(after)} (${change > 0 ? "+" : ""}${faNum(change)})`;
  };
  return `\n\n📈 ریتینگ دوز:\n${line("✕ " + g.x_name, r.x_before, r.x_after)}\n${
    line("◯ " + g.o_name, r.o_before, r.o_after)
  }`;
}

export const RULES_TEXT = `UHM | راهنمای دوز\n━━━━━━━━━━━━━━\n\n` +
  `• دوز روی صفحهٔ ۳×۳ بین دو نفر برگزار می‌شه (شروع‌کننده ✕ و حریف ◯).\n` +
  `• برد در لیگ گروه +۶ امتیاز و مساوی +۲ امتیاز داره (در دور طلایی ۲ برابر!).\n` +
  `• دعوت مستقیم: روی پیام هرکسی ریپلای کن و بنویس /dooz تا مستقیم به دوئل دعوتش کنی.\n` +
  `• دوئل امتیازی: با دستور «/dooz 5» (بین ۱ تا ۱۰) می‌تونی سر امتیاز کل رقابت کنی!\n` +
  `• ریتینگ مهارتی (از پایهٔ ۱۰۰۰) هم جداگانه بر اساس قدرت حریف محاسبه می‌شه.\n\n` +
  `👹 غول UHM (بی‌امتیاز):\n` +
  `• «/dooz bot» یا دکمهٔ «🤖 با ربات» زیر دعوت: بازی با ربات روی ۳×۳ (غول هیچ‌وقت نمی‌بازه!) ` +
  `یا ۵×۵ با چهارتا پشت هم (خیلی قوی، ولی شکست‌پذیر).\n` +
  `• فقط رکوردت تو /mystats ثبت می‌شه.\n` +
  `• تو PV هر کسی هم بنویس @UHM009_BOT تا با دوستت یا غول دوز بزنی.`;
