// Duel card rendering: stakes, rooms (dice, rps, dooz, quiz, number), results.
import { ROOM_META } from "../../_shared/games.ts";
import { button, keyboard } from "../../_shared/keyboard.ts";
import { FA_DIGITS, faNum } from "../../_shared/text.ts";
import { feedbackSquares } from "../config.ts";

export const RPS_SHORT: Record<string, string> = { r: "🪨", p: "📄", s: "✂️" };

// ============================================================================
// 1v1 Duel & Uncapped Betting Engine
// ============================================================================

export function stakeLine(d: any) {
  const s = Number(d.stake || 0);
  if (s <= 0) return "🤝 نوع دوئل: کل‌کل افتخاری (بدون کسر امتیاز)";
  return `💰 شرط هر نفر: ${faNum(s)} امتیاز  ·  بانک وسط: ${faNum(s * 2)} امتیاز`;
}

export function buildStakePresets(maxStake: number, currentStake: number) {
  const candidates = [5, 10, 25, 50, 100, 250, 500, 1000].filter((x) => x < maxStake);
  const picked = candidates.slice(0, 4);
  const buttons: any[] = [];
  if (maxStake === 0) {
    buttons.push(button(`${currentStake === 0 ? "✓ " : ""}کل‌کل افتخاری (۰)`, `duel:cfg:stake:0`));
  } else {
    for (const v of picked) {
      buttons.push(button(`${currentStake === v ? "✓ " : ""}${faNum(v)}`, `duel:cfg:stake:${v}`));
    }
    buttons.push(
      button(
        `${currentStake === maxStake ? "✓ " : ""}🔥 کل موجودی (${faNum(maxStake)})`,
        `duel:cfg:allin:max`,
      ),
    );
  }
  const rows: any[][] = [];
  for (let i = 0; i < buttons.length; i += 3) {
    rows.push(buttons.slice(i, i + 3));
  }
  return rows;
}

export function duelView(d: any) {
  const rm = ROOM_META[d.room] || ROOM_META.dice;
  const id = d.id;
  const stake = Number(d.stake || 0);
  const st = d.state || {};
  const rows: any[][] = [];
  const noteBlock = d.summary_note ? `\n\n${d.summary_note}` : "";
  let text = "";

  if (d.status === "setup") {
    const maxS = Number(d.max_stake ?? 0);
    const oBalText = d.o_avail !== null && d.o_avail !== undefined
      ? `${faNum(d.o_avail)} امتیاز`
      : "بررسی موقع قبول دوئل";

    text = `UHM | تنظیم دوئل دو نفره ⚔️\n━━━━━━━━━━━━━━\n` +
      `👤 دعوت‌کننده: ${d.challenger_disp}\n` +
      `🎯 حریف انتخابی: ${d.opponent_disp}\n\n` +
      `💳 موجودی تو: ${faNum(d.c_avail ?? 0)} امتیاز · موجودی حریف: ${oBalText}\n` +
      `${rm.icon} روم انتخاب‌شده: ${rm.title}\n` +
      `«${rm.desc}»\n\n` +
      `${stakeLine(d)}\n` +
      `(می‌تونی از دکمه‌ها انتخاب کنی یا همین‌جا عدد دلخواهت رو تایپ کنی!)`;

    rows.push([
      button(`${d.room === "dice" ? "✓ " : ""}🎲 تاس`, `duel:cfg:${id}:room:dice`),
      button(`${d.room === "rps" ? "✓ " : ""}✂️ سنگ‌کاغذقیچی`, `duel:cfg:${id}:room:rps`),
    ]);
    rows.push([
      button(`${d.room === "dooz" ? "✓ " : ""}❌ دوز`, `duel:cfg:${id}:room:dooz`),
      button(`${d.room === "quiz" ? "✓ " : ""}⚡ کوییز ۱ب۱`, `duel:cfg:${id}:room:quiz`),
      button(`${d.room === "number" ? "✓ " : ""}🔐 کد ۴ رقمی`, `duel:cfg:${id}:room:number`),
    ]);

    const presetRows = buildStakePresets(maxS, stake).map((r) =>
      r.map((b: any) => {
        const tail = String(b.callback_data).replace("duel:cfg:", "");
        return button(b.text, `duel:cfg:${id}:${tail}`);
      })
    );
    rows.push(...presetRows);

    rows.push([
      button(
        stake > 0 ? `ارسال دعوت دوئل (${faNum(stake)} امتیاز) ⚔️` : "ارسال دعوت کل‌کل ⚔️",
        `duel:cfg:${id}:send:1`,
      ),
    ]);
    rows.push([button("انصراف", `duel:cfg:${id}:cancel:1`)]);
    return { text, reply_markup: keyboard(rows) };
  }

  if (d.status === "waiting") {
    const mentionTag = d.opponent_username && !String(d.opponent_name || "").startsWith("@")
      ? `${d.opponent_disp} (@${d.opponent_username})`
      : d.opponent_disp;

    text = `UHM | دعوت به دوئل ⚔️\n━━━━━━━━━━━━━━\n` +
      `${d.challenger_disp} رسماً ${mentionTag} رو به دوئل دعوت کرد!\n\n` +
      `${rm.icon} روم بازی: ${rm.title}\n` +
      `📌 قانون: ${rm.desc}\n` +
      `${stakeLine(d)}\n\n` +
      `فقط ${d.opponent_name} می‌تونه این شرط رو قبول یا رد کنه:`;

    rows.push([
      button(
        stake > 0 ? `قبول شرط (${faNum(stake)} امتیاز) ⚔️` : "قبول دوئل ⚔️",
        `duel:resp:${id}:accept`,
      ),
      button("فعلاً نه 🏳️", `duel:resp:${id}:decline`),
    ]);
    rows.push([button("لغو دعوت (سازنده)", `duel:resp:${id}:cancel`)]);
    return { text, reply_markup: keyboard(rows) };
  }

  if (d.status === "playing") {
    const head = `UHM | دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
      `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n` +
      `${stakeLine(d)}\n\n`;

    if (d.room === "dice") {
      const rnd = Number(st.round || 1);
      const hist: any[] = Array.isArray(st.history) ? st.history : [];
      text = head;
      if (hist.length > 0) {
        const last = hist[hist.length - 1];
        text += `🔄 راند قبل هر دو ${faNum(last.c)} آوردن! رفتیم راند تساوی‌شکن ${faNum(rnd)}:\n\n`;
      }
      const cStatus = st.c_roll != null
        ? `🎲 عدد ${faNum(st.c_roll)}`
        : st.c_rolling
        ? "🎲 در حال چرخش..."
        : "⏳ هنوز تاس ننداخته";
      const oStatus = st.o_roll != null
        ? `🎲 عدد ${faNum(st.o_roll)}`
        : st.o_rolling
        ? "🎲 در حال چرخش..."
        : "⏳ هنوز تاس ننداخته";

      text += `• ${d.challenger_name}: ${cStatus}\n` +
        `• ${d.opponent_name}: ${oStatus}\n\n` +
        `دکمهٔ زیر رو بزن تا تاس واقعی تلگرام برات پرتاب بشه:`;

      rows.push([button("🎲 پرتاب تاس من!", `duel:roll:${id}`)]);
      rows.push([button("تسلیم شدن 🏳️", `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: keyboard(rows) };
    }

    if (d.room === "rps") {
      const cSc = Number(st.c_score || 0);
      const oSc = Number(st.o_score || 0);
      const hist: any[] = Array.isArray(st.history) ? st.history : [];
      text = head +
        `📊 نتیجه دست‌ها (تا ۲ برد):  ${d.challenger_name} ${faNum(cSc)} — ${faNum(oSc)} ${d.opponent_name}\n`;

      if (hist.length > 0) {
        const lines = hist.slice(-3).map((h) => {
          const res = h.w === "t" ? "مساوی" : h.w === "c" ? `برد ${d.challenger_name}` : `برد ${d.opponent_name}`;
          return `دست ${faNum(h.r)}: ${RPS_SHORT[h.c] || ""} در برابر ${RPS_SHORT[h.o] || ""} ← ${res}`;
        });
        text += `\n${lines.join("\n")}\n`;
      }

      text += `\nوضعیت دست ${faNum(st.round || 1)}:\n` +
        `• ${d.challenger_name}: ${st.c_locked ? "✅ انتخابش قفل شد" : "⏳ در حال انتخاب..."}\n` +
        `• ${d.opponent_name}: ${st.o_locked ? "✅ انتخابش قفل شد" : "⏳ در حال انتخاب..."}`;

      rows.push([
        button("🪨 سنگ", `duel:play:${id}:rps:r`),
        button("📄 کاغذ", `duel:play:${id}:rps:p`),
        button("✂️ قیچی", `duel:play:${id}:rps:s`),
      ]);
      rows.push([button("تسلیم شدن 🏳️", `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: keyboard(rows) };
    }

    if (d.room === "dooz") {
      const brd = String(st.board || ".........");
      const xIsC = Boolean(st.x_is_challenger);
      const xName = xIsC ? d.challenger_name : d.opponent_name;
      const oName = xIsC ? d.opponent_name : d.challenger_name;
      const turnName = st.turn === "X" ? xName : oName;
      const turnSym = st.turn === "X" ? "❌" : "⭕";

      text = head +
        `❌ بازیکن اول: ${xName}\n` +
        `⭕ بازیکن دوم: ${oName}\n\n` +
        `👈 نوبت حرکت: ${turnName} (${turnSym})`;

      for (let r = 0; r < 3; r++) {
        const row: any[] = [];
        for (let c = 0; c < 3; c++) {
          const idx = r * 3 + c;
          const ch = brd[idx];
          const lbl = ch === "X" ? "❌" : ch === "O" ? "⭕" : "▫️";
          row.push(button(lbl, `duel:play:${id}:cell:${idx}`));
        }
        rows.push(row);
      }
      rows.push([button("تسلیم شدن 🏳️", `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: keyboard(rows) };
    }

    if (d.room === "quiz") {
      const cSc = Number(st.c_score || 0);
      const oSc = Number(st.o_score || 0);
      const opts: string[] = Array.isArray(st.options) ? st.options : [];
      const missNotes: string[] = [];
      if (st.c_missed) missNotes.push(`❌ ${d.challenger_name} این سوال رو اشتباه زد`);
      if (st.o_missed) missNotes.push(`❌ ${d.opponent_name} این سوال رو اشتباه زد`);

      text = head +
        `📊 امتیاز (تا ۲ برد):  ${d.challenger_name} ${faNum(cSc)} — ${faNum(oSc)} ${d.opponent_name}\n\n` +
        `❓ سوال ${faNum(st.q_num || 1)}:\n${st.question || ""}` +
        (missNotes.length ? `\n\n${missNotes.join("\n")}` : "");

      for (let i = 0; i < opts.length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${opts[i]}`, `duel:play:${id}:qpick:${i}`)]);
      }
      rows.push([button("تسلیم شدن 🏳️", `duel:play:${id}:forfeit:1`)]);
      return { text, reply_markup: keyboard(rows) };
    }

    const gs: any[] = Array.isArray(st.guesses) ? st.guesses : [];
    const shown = gs.slice(-8);
    text = head +
      `یه کد ۴ رقمی مخفی انتخاب شده (${faNum(16 - gs.length)} فرصت باقی‌مانده).\n` +
      `فقط ${d.challenger_name} و ${d.opponent_name} می‌تونن همین‌جا عدد ۴ رقمی بفرستن!\n` +
      `(🟩 رقم و جای درست · 🟨 رقم درست، جای اشتباه)\n`;

    if (shown.length > 0) {
      text += `\nآخرین حدس‌ها:\n` +
        shown
          .map(
            (g) => `${feedbackSquares(g.squares)}  ${faNum(String(g.digits).split("").join(" "))}  ·  ${g.name}`,
          )
          .join("\n");
    }
    rows.push([button("تسلیم شدن 🏳️", `duel:play:${id}:forfeit:1`)]);
    return { text, reply_markup: keyboard(rows) };
  }

  if (d.status === "declined") {
    text = `UHM | دوئل رد شد 🏳️\n━━━━━━━━━━━━━━\n` +
      `${d.opponent_disp} فعلاً دعوت دوئل ${d.challenger_disp} رو قبول نکرد.`;
    return { text, reply_markup: keyboard([]) };
  }

  if (d.status === "cancelled") {
    text = `این دعوت دوئل لغو شد.`;
    return { text, reply_markup: keyboard([]) };
  }

  if (d.status === "expired") {
    text = `UHM | پایان مهلت دوئل ⌛\n━━━━━━━━━━━━━━\n` +
      `مهلت این دوئل بین ${d.challenger_name} و ${d.opponent_name} تموم شد و امتیاز کسی کم نشد.`;
    return { text, reply_markup: keyboard([]) };
  }

  const cWon = Number(d.winner_id) === Number(d.challenger_id);
  const wDisp = cWon ? d.challenger_disp : d.opponent_disp;
  const lName = cWon ? d.opponent_name : d.challenger_name;

  text = `UHM | نتیجه دوئل ${rm.title} ${rm.icon}\n━━━━━━━━━━━━━━\n` +
    `${d.challenger_disp}  ⚡️  ${d.opponent_disp}\n\n`;

  if (d.room === "dice" && Array.isArray(st.history) && st.history.length > 0) {
    const last = st.history[st.history.length - 1];
    text += `🎲 تاس نهایی: ${d.challenger_name} (${faNum(last.c)}) — ${d.opponent_name} (${faNum(last.o)})\n\n`;
  } else if (d.room === "rps") {
    text += `📊 نتیجه دست‌ها: ${d.challenger_name} ${faNum(st.c_score || 0)} — ${
      faNum(st.o_score || 0)
    } ${d.opponent_name}\n\n`;
  } else if (d.room === "quiz") {
    text += `📊 نتیجه کوییز: ${d.challenger_name} ${faNum(st.c_score || 0)} — ${
      faNum(st.o_score || 0)
    } ${d.opponent_name}\n\n`;
  } else if (d.room === "number" && st.secret) {
    text += `🔓 کد مخفی: ${faNum(st.secret)}\n\n`;
  }

  if (d.status === "draw") {
    text += `🤝 بازی مساوی تموم شد! شرط هر دو نفر بدون کسر امتیاز برگشت.`;
  } else if (d.status === "forfeit") {
    const reason = st.timeout_forfeit ? "به خاطر اتمام وقت حرکت حریف" : "با تسلیم شدن حریف";
    text += `🏆 برنده: ${wDisp} (${reason})\n`;
    if (stake > 0) {
      text += `💰 انتقال شرط: +${faNum(stake)} امتیاز از ${lName} به حساب برنده رفت!`;
    }
  } else {
    text += `🏆 برندهٔ دوئل: ${wDisp}\n`;
    if (stake > 0) {
      text += `💰 جایزه: +${faNum(stake)} امتیاز خالص از ${lName} گرفت! (بانک ${faNum(stake * 2)} امتیازی)`;
    }
  }

  text += noteBlock;

  rows.push([
    button("انتقام با همین شرط 🔄", `duel:rematch:${id}`),
    button("جدول این هفته 🏆", "fun:score:week"),
  ]);
  return { text, reply_markup: keyboard(rows) };
}
