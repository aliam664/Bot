// /medals — achievements showcase.
import { button, keyboard } from "../_shared/keyboard.ts";
import { faNum, playerName } from "../_shared/text.ts";
import { extendCleanup, queue, rpc, send } from "./clients.ts";

// ============================================================================
// Upgraded Medals Showcase (/medals)
// ============================================================================
export function progressBar(cur: number, max: number) {
  const safeMax = Math.max(1, max);
  const ratio = Math.min(1, Math.max(0, cur / safeMax));
  const filled = cur > 0 && ratio < 0.2 ? 1 : Math.round(ratio * 5);
  return "▰".repeat(filled) + "▱".repeat(5 - filled);
}

export async function showMedals(m: any) {
  await queue(m.chat.id, m.message_id, m.date, "command");
  const [p, lb] = await Promise.all([
    rpc("uhm_medal_profile", { p_chat: m.chat.id, p_user: m.from.id }),
    rpc("uhm_leaderboard_view", { p_chat: m.chat.id, p_mode: "week", p_user: m.from.id }).catch(() => null),
  ]);

  const badges: any[] = p?.achievements || [];
  const won = badges.filter((x) => x.unlocked);
  const next: string[] = [];
  for (const kind of ["dooz", "quiz", "word", "number", "chain"]) {
    const b = badges.find((x) => x.kind === kind && !x.unlocked);
    if (b) {
      const cur = Math.min(Number(b.progress || 0), Number(b.threshold || 1));
      const thr = Number(b.threshold || 1);
      next.push(`${b.icon} ${b.title}  ${progressBar(cur, thr)}  ${faNum(cur)}/${faNum(thr)}`);
    }
  }

  const me = lb?.me;
  const streakLine = me
    ? `\n🔥 نوار برد فعلی: ${faNum(me.streak || 0)} · بهترین رکورد: ${faNum(me.best_streak || 0)}`
    : "";

  const t = `UHM | تالار افتخارات ${playerName(m.from)}\n━━━━━━━━━━━━━━\n` +
    `🏅 مدال‌های بازشده: ${faNum(p.unlocked)} از ${faNum(p.total)}${streakLine}\n\n` +
    (won.length
      ? "افتخارات تو:\n" + won.map((x) => `${x.icon} ${x.title}`).join("  ·  ")
      : "هنوز اولین مدالت رو نگرفتی — با اولین برد باز می‌شه!") +
    `\n\n🎯 مدال‌های در دسترس بعدی (+۵ امتیاز جایزه هر مدال):\n` +
    (next.join("\n") || "👑 تمام مدال‌های گروه رو درو کردی!") +
    `\n\nباز شدن هر مدال جدید +۵ امتیاز مستقیم به جدولت اضافه می‌کنه.`;

  const sent = await send(
    m.chat.id,
    t,
    undefined,
    keyboard([
      [button("بازی شانسی 🎲", "fun:next:random"), button("لیگ هفته 🏆", "fun:score:week")],
    ]),
  );
  if (sent?.message_id) await extendCleanup(m.chat.id, sent.message_id, 12);
}
