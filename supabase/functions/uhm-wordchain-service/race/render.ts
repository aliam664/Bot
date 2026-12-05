// Speed word race texts: lobby, playing board, result.
import { button, keyboard } from "../../_shared/keyboard.ts";
import { faNum } from "../../_shared/text.ts";
import { cleanText } from "../util.ts";

// ============================================================================
// Upgraded Speed Word Race (/chain)
// ============================================================================
export function raceLobbyView(v: any) {
  const players: any[] = Array.isArray(v.players) ? v.players : [];
  const mult = v.is_golden ? 2 : 1;
  const goldLine = v.is_golden ? "\n✦ دور طلایی · امتیاز ۲ برابر!" : "";
  const namesList = players.length
    ? players.map((p, idx) => `${faNum(idx + 1)}. ${cleanText(p.user_name)}`).join("\n")
    : "هنوز کسی وارد نشده";

  const readyHint = players.length >= 2
    ? "⏳ نفرات تکمیله! تا چند ثانیه دیگه خودکار شروع می‌شه (یا بزن رو شروع فوری)."
    : "حداقل ۱ نفر دیگه لازمه تا استارت بخوره!";

  const out = `UHM | مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n\n` +
    `۵ مرحلهٔ ۱۵ ثانیه‌ای · هر مرحله یه حرف اعلام می‌شه و اولین نفری که کلمهٔ درست با اون حرف بفرسته، مرحله رو می‌بره!\n` +
    `(هر مرحله +${faNum(1 * mult)} و قهرمان نهایی +${faNum(3 * mult)} امتیاز)\n\n` +
    `👥 بازیکن‌های حاضر (${faNum(players.length)} نفر):\n${namesList}\n\n` +
    `${readyHint}`;

  const rows = [
    [button("پایه‌ام! ورود ⚡", `ad:race:join:${v.id}`), button("شروع فوری 🚀", `ad:race:start:${v.id}`)],
    [button("لغو لابی", `ad:race:cancel:${v.id}`)],
  ];
  return { text: out, reply_markup: keyboard(rows) };
}

export function racePlayingBoardText(v: any) {
  const stages: any[] = Array.isArray(v.stages) ? v.stages : [];
  const goldLine = v.is_golden ? "\n✦ دور طلایی · امتیاز ۲ برابر!" : "";
  const history = stages.length
    ? stages
      .map((s) =>
        s.winner_id
          ? `مرحله ${faNum(s.stage)} («${s.letter}»): 🏆 ${cleanText(s.winner_name)} با «${cleanText(s.word)}»`
          : `مرحله ${faNum(s.stage)} («${s.letter}»): بدون پاسخ درست`
      )
      .join("\n")
    : "مسابقه شروع شد!";

  return (
    `UHM | مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n` +
    `در حال برگزاری مرحلهٔ ${faNum(v.stage)} از ۵…\n\n` +
    `${history}\n\n` +
    `✍️ روی پیام مرحله ریپلای کن یا بنویس: بات کلمه`
  );
}

export function raceResultPayload(v: any) {
  const res = v.result || {};
  const isGolden = !!(v.is_golden || res.is_golden);
  const goldLine = isGolden ? "\n✦ دور طلایی · امتیاز ۲ برابر" : "";

  if (v.state === "cancelled") {
    return {
      text: `UHM | مسابقه سرعت کلمات\n━━━━━━━━━━━━━━\n\n` +
        (v.finish_reason === "cancelled"
          ? "لابی مسابقه توسط شروع‌کننده بسته شد."
          : "به خاطر نرسیدن به حدنصاب ۲ بازیکن، لابی بسته شد."),
      reply_markup: keyboard([
        [button("شروع دوباره 🔄", "ad:race:new"), button("بازی شانسی 🎲", "fun:next:random")],
      ]),
    };
  }

  const scores: any[] = Array.isArray(res.scores) ? res.scores : [];
  const stages: any[] = Array.isArray(v.stages) ? v.stages : [];
  const champ = scores.find((s) => s.winner);
  const note = v.summary_note || res.summary_note;

  let out = `UHM | پایان مسابقه سرعت کلمات${goldLine}\n━━━━━━━━━━━━━━\n\n`;
  if (champ) {
    out += `🏆 قهرمان سرعت: ${cleanText(champ.name)}\n\n`;
  } else {
    out += `🤝 رقابت بدون تک‌برنده (مساوی در صدر) تمام شد!\n\n`;
  }

  if (stages.length) {
    out += stages
      .map((s) =>
        s.winner_id
          ? `• مرحله ${faNum(s.stage)} («${s.letter}»): ${cleanText(s.winner_name)} ← ${cleanText(s.word)}`
          : `• مرحله ${faNum(s.stage)} («${s.letter}»): —`
      )
      .join("\n") + "\n\n";
  }

  if (scores.length) {
    out += "امتیازهای ثبت‌شده:\n" +
      [...scores]
        .sort((a, b) => Number(b.round_wins) - Number(a.round_wins) || Number(b.points) - Number(a.points))
        .map((s) =>
          `${s.winner ? "🥇" : "•"} ${cleanText(s.name)} — ${faNum(s.round_wins)} مرحله · +${faNum(s.points)} امتیاز`
        )
        .join("\n");
  }

  if (note) out += `\n\n${note}`;

  return {
    text: out,
    reply_markup: keyboard([
      [button("یه دست دیگه 🔄", "ad:race:new"), button("بازی شانسی 🎲", "fun:next:random")],
      [button("لیگ هفته 🏆", "fun:score:week")],
    ]),
  };
}
