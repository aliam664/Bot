// Final cards of fun rounds and duels, edited in when the job reveals / times them out.
import { FUN_ALPHABET, ROOM_META, splitBar } from "../_shared/games.ts";
import { button, keyboard } from "../_shared/keyboard.ts";
import { FA_DIGITS, faNum } from "../_shared/text.ts";

export function renderFunCard(g: any, sparkIntro = false) {
  const rows: any[][] = [];
  const mult = g.is_golden ? 2 : 1;
  const goldTag = g.is_golden ? "\n✦ دور طلایی · امتیاز ۲ برابر!" : "";
  const intro = sparkIntro ? "✦ یه چالش طلاییِ یهویی برای بچه‌های گروه!\n\n" : "";
  const noteBlock = g.summary_note ? `\n\n${g.summary_note}` : "";
  let out = "";

  if (g.kind === "quiz") {
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: any[] = Array.isArray(g.quiz_winners) ? g.quiz_winners : [];
    out = `${intro}UHM | اطلاعات عمومی${goldTag}\n━━━━━━━━━━━━━━\n\n${g.prompt}\n\n`;
    if (g.state === "open") {
      out += `هرکی سریع‌تر درست بزنه امتیاز بیشتری می‌گیره (${faNum(5 * mult)} / ${faNum(3 * mult)} / ${
        faNum(2 * mult)
      }).`;
      for (let i = 0; i < (g.options || []).length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${g.options[i]}`, `fun:pick:${g.id}:${i}`)]);
      }
    } else {
      out += `✅ جواب درست: ${g.answer || "—"}`;
      if (winners.length > 0) {
        const lines = winners.slice(0, 5).map((w, idx) => {
          const disp = idx === 0 && g.winner_name ? g.winner_name : w.name;
          const medal = idx === 0 ? "🏆" : idx === 1 ? "🥈" : "🥉";
          return `${medal} ${disp} (+${faNum(w.pts)})`;
        });
        out += `\n\n${lines.join("\n")}`;
      } else if (voters.length > 0) {
        out += "\n\nاین یکی رو هیچ‌کس درست نزد!";
      } else {
        out += "\n\nمهلت این سوال تموم شد.";
      }
      out += noteBlock;
    }
  } else if (g.kind === "word") {
    const remaining = Math.max(0, 8 - Number(g.mistakes || 0));
    const hearts = "❤️".repeat(remaining) + "🖤".repeat(8 - remaining);
    out = `${intro}UHM | حدس کلمه${goldTag}\n━━━━━━━━━━━━━━\n\n` +
      `راهنما: ${g.prompt}\n` +
      `کلمه:  ${g.mask}\n\n` +
      `${hearts}  (${faNum(remaining)} فرصت)\n` +
      `حروف اشتباه: —\n\n` +
      `تکمیل کلمه +${faNum(5 * mult)} · هر حرف درست +${faNum(1 * mult)}`;
    if (g.state === "open") {
      const indices = Array.from({ length: FUN_ALPHABET.length }, (_, i) => i).filter(
        (i) => FUN_ALPHABET.indexOf(FUN_ALPHABET[i]) === i,
      );
      let row: any[] = [];
      for (const i of indices) {
        row.push(button(FUN_ALPHABET[i], `fun:letter:${g.id}:${i}`));
        if (row.length === 6) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length) rows.push(row);
    }
  } else if (g.kind === "either") {
    const [a, b] = g.counts || [0, 0];
    const winners: string[] = Array.isArray(g.either_winners) ? g.either_winners : [];
    const { bar, pa, pb } = splitBar(Number(a), Number(b));
    out = `UHM | دوراهی گروه${goldTag}\n━━━━━━━━━━━━━━\n\n«${g.options[0]}»  یا  «${g.options[1]}»؟\n\n` +
      `🟩 ${g.options[0]}: ${faNum(a)} رای (${faNum(pa)}٪)\n` +
      `🟦 ${g.options[1]}: ${faNum(b)} رای (${faNum(pb)}٪)\n` +
      `${bar}\n\n`;
    if (Number(a) + Number(b) < 2) {
      out += "رای کافی برای امتیاز اکثریت جمع نشد.";
    } else if (Number(a) === Number(b)) {
      out += `دقیقاً مساوی شد! همه رای‌دهنده‌ها +${faNum(1 * mult)} امتیاز گرفتن.`;
    } else {
      const maj = Number(a) > Number(b) ? g.options[0] : g.options[1];
      out += `اکثریت با «${maj}» بود!`;
      if (winners.length) out += `\n+${faNum(2 * mult)} امتیاز هم‌فکری: ${winners.join("، ")}`;
    }
    out += noteBlock;
  }

  if (g.state === "open") {
    rows.push([button("بستن دور", `fun:close:${g.id}`)]);
  } else {
    rows.push([
      button("یه دست دیگه 🔄", `fun:again:${g.kind}`),
      button("بازی شانسی 🎲", "fun:next:random"),
    ]);
    rows.push([button("جدول این هفته 🏆", "fun:score:week")]);
  }
  return { text: out, reply_markup: keyboard(rows) };
}

export function renderTerminalDuelCard(d: any) {
  const rm = ROOM_META[d.room] || ROOM_META.dice;
  const stake = Number(d.stake || 0);
  const noteBlock = d.summary_note ? `\n\n${d.summary_note}` : "";
  const rows: any[][] = [];

  if (d.status === "expired") {
    return {
      text: `UHM | پایان مهلت دوئل ⌛\n━━━━━━━━━━━━━━\n` +
        `مهلت این دوئل بین ${d.challenger_name} و ${d.opponent_name} تموم شد و امتیاز کسی کم نشد.`,
      reply_markup: keyboard([]),
    };
  }

  const cWon = Number(d.winner_id) === Number(d.challenger_id);
  const wDisp = cWon ? d.challenger_disp : d.opponent_disp;
  const lName = cWon ? d.opponent_name : d.challenger_name;

  let out = `UHM | نتیجه دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
    `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n\n` +
    `🏆 برنده: ${wDisp} (به خاطر اتمام وقت حرکت حریف)\n`;

  if (stake > 0) {
    out += `💰 انتقال شرط: +${faNum(stake)} امتیاز از ${lName} به حساب برنده رفت!`;
  }
  out += noteBlock;

  rows.push([
    button("انتقام با همین شرط 🔄", `duel:rematch:${d.id}`),
    button("جدول این هفته 🏆", "fun:score:week"),
  ]);
  return { text: out, reply_markup: keyboard(rows) };
}
