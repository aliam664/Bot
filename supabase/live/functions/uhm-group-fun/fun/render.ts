// Fun round cards (quiz, either, word, number) and the score / league card.
import { FUN_ALPHABET, splitBar } from "../../_shared/games.ts";
import { button, keyboard } from "../../_shared/keyboard.ts";
import { FA_DIGITS, faNum } from "../../_shared/text.ts";
import { feedbackSquares } from "../config.ts";
import { quizTag } from "./quiz_topics.ts";

// ============================================================================
// Group Fun Games & Leaderboards
// ============================================================================

export function funView(g: any) {
  const close = button("بستن دور", `fun:close:${g.id}`);
  const rows: any[][] = [];
  const mult = g.is_golden ? 2 : 1;
  const goldTag = g.is_golden ? "\n✦ دور طلایی · امتیاز ۲ برابر!" : "";
  const noteBlock = g.summary_note ? `\n\n${g.summary_note}` : "";
  let text = "";

  if (g.kind === "quiz") {
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: any[] = Array.isArray(g.quiz_winners) ? g.quiz_winners : [];
    // Rounds from the topic picker carry category/level (uhm_fun_view); older ones don't.
    const tag = quizTag(g.category, g.level);
    const head = tag ? `UHM | کوییز · ${tag}` : "UHM | اطلاعات عمومی";
    text = `${head}${goldTag}\n━━━━━━━━━━━━━━\n\n${g.prompt}\n\n`;

    if (g.state === "open") {
      if (voters.length > 0) {
        text += `👥 شرکت‌کننده‌ها (${faNum(voters.length)}): ${voters.slice(0, 6).join("، ")}${
          voters.length > 6 ? "…" : ""
        }\n`;
      }
      if (g.reveal_secs !== null && g.reveal_secs !== undefined) {
        text += `⏳ بسته شدن تا حدود ${faNum(Math.max(4, Number(g.reveal_secs)))} ثانیه دیگه — جا نمونی!\n`;
      } else {
        text += `هرکی سریع‌تر درست بزنه امتیاز بیشتری می‌گیره (${faNum(5 * mult)} / ${faNum(3 * mult)} / ${
          faNum(2 * mult)
        }).`;
      }
      for (let i = 0; i < (g.options || []).length; i++) {
        rows.push([button(`${FA_DIGITS[i + 1]} · ${g.options[i]}`, `fun:pick:${g.id}:${i}`)]);
      }
    } else {
      text += `✅ جواب درست: ${g.answer || "—"}`;
      if (winners.length > 0) {
        const lines = winners.slice(0, 5).map((w, idx) => {
          const disp = idx === 0 && g.winner_name ? g.winner_name : w.name;
          const medal = idx === 0 ? "🏆" : idx === 1 ? "🥈" : "🥉";
          return `${medal} ${disp} (+${faNum(w.pts)})`;
        });
        text += `\n\n${lines.join("\n")}`;
      } else if (voters.length > 0) {
        text += "\n\nاین یکی رو هیچ‌کس درست نزد!";
      } else {
        text += "\n\nمهلت این سوال تموم شد.";
      }
      text += noteBlock;
    }
  } else if (g.kind === "word") {
    const remaining = Math.max(0, 8 - Number(g.mistakes || 0));
    const guessed = Array.from(String(g.guessed || ""));
    const wrong = guessed.filter((c) => !String(g.mask || "").includes(c));
    const hearts = "❤️".repeat(remaining) + "🖤".repeat(8 - remaining);
    const helpers: any[] = Array.isArray(g.word_helpers) ? g.word_helpers : [];

    text = `UHM | حدس کلمه${goldTag}\n━━━━━━━━━━━━━━\n\n` +
      `راهنما: ${g.prompt}\n` +
      `کلمه:  ${g.mask}\n\n` +
      `${hearts}  (${faNum(remaining)} فرصت)${
        remaining === 1 && g.state === "open" ? " · آخرین قلب! (+امتیاز نجات)" : ""
      }\n` +
      `حروف اشتباه: ${wrong.length ? wrong.join(" · ") : "—"}`;

    if (g.state === "open") {
      text += `\n\nتکمیل کلمه +${faNum(5 * mult)} · هر حرف درست +${faNum(1 * mult)}`;
      const indices = Array.from({ length: FUN_ALPHABET.length }, (_, i) => i).filter(
        (i) => FUN_ALPHABET.indexOf(FUN_ALPHABET[i]) === i,
      );
      const anchor = indices[Number(g.id) % indices.length];
      const slot = guessed.length % indices.length;
      const order = indices.filter((i) => i !== anchor);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      order.splice(slot, 0, anchor);
      let row: any[] = [];
      for (const i of order) {
        const c = FUN_ALPHABET[i];
        row.push(button(String(g.guessed || "").includes(c) ? `✓${c}` : c, `fun:letter:${g.id}:${i}`));
        if (row.length === 6) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length) rows.push(row);
    } else {
      if (g.winner_name) {
        text += `\n\n✅ جواب: ${g.answer}\n🏆 تمام‌کننده: ${g.winner_name} (+${faNum(5 * mult)})`;
      } else if (remaining === 0) {
        text += `\n\n💔 قلب‌ها تموم شد! کلمه «${g.answer || "—"}» بود.`;
      } else {
        text += `\n\nاین دست بسته شد${g.answer ? ` · جواب: ${g.answer}` : ""}`;
      }
      if (helpers.length > 0) {
        text += `\nکمک در حروف: ${helpers.map((h) => `${h.name} (+${faNum(h.pts)})`).join(" · ")}`;
      }
      text += noteBlock;
    }
  } else if (g.kind === "number") {
    const gs: any[] = Array.isArray(g.guesses) ? g.guesses : [];
    const shown = gs.slice(-9);
    text = `UHM | کد ۴ رقمی${goldTag}\n━━━━━━━━━━━━━━\n\n`;

    if (g.state === "open") {
      if (gs.length === 0) {
        text += `یه کد ۴ رقمی مخفی انتخاب شد (۰۰۰۰ تا ۹۹۹۹).\n` +
          `همین‌جا تو گروه یه عدد ۴ رقمی بفرست؛ ریپلای لازم نیست.\n\n` +
          `🟩 رقم و جای درست · 🟨 رقم درست، جای اشتباه · ⬜ نیست\n` +
          `پیدا کردن کد +${faNum(6 * mult)} امتیاز داره (زیر ۴ حدس جایزه ویژه داره!).`;
      } else {
        text += `یه عدد ۴ رقمی بفرست (🟩 جای درست · 🟨 جای اشتباه)\n`;
        if (g.best_guess && !shown.some((x) => x.digits === g.best_guess.digits && x.name === g.best_guess.name)) {
          text += `\n📌 بهترین سرنخ: ${feedbackSquares(g.best_guess.squares)}  ${
            faNum(String(g.best_guess.digits).split("").join(" "))
          } · ${g.best_guess.name}\n`;
        }
        text += `\nآخرین حدس‌ها (${faNum(gs.length)} تلاش):\n` +
          shown
            .map((x) =>
              `${feedbackSquares(x.squares)}  ${faNum(String(x.digits).split("").join(" "))}  ·  ${x.name || "بازیکن"}`
            )
            .join("\n");
      }
    } else {
      if (shown.length > 0) {
        text += shown
          .slice(-6)
          .map((x) =>
            `${feedbackSquares(x.squares)}  ${faNum(String(x.digits).split("").join(" "))}  ·  ${x.name || "بازیکن"}`
          )
          .join("\n") + "\n\n";
      }
      if (g.winner_name) {
        text += `🔓 کد باز شد: ${faNum(g.answer)}\n🏆 برنده: ${g.winner_name} (+${faNum(6 * mult)}) با ${
          faNum(gs.length)
        } حدس`;
      } else {
        text += `مهلت تموم شد · کد مخفی ${faNum(g.answer || "----")} بود.`;
      }
      text += noteBlock;
    }
  } else {
    const [a, b] = g.counts || [0, 0];
    const voters: string[] = Array.isArray(g.voters) ? g.voters : [];
    const winners: string[] = Array.isArray(g.either_winners) ? g.either_winners : [];
    text = `UHM | دوراهی گروه${goldTag}\n━━━━━━━━━━━━━━\n\n«${g.options[0]}»  یا  «${g.options[1]}»؟\n\n`;

    if (g.state === "open") {
      text += `رای‌های ثبت‌شده: ${faNum(voters.length)} از ۵ نفر${
        voters.length ? `\n(${voters.slice(0, 6).join("، ")})` : ""
      }\n\n`;
      if (g.reveal_secs !== null && g.reveal_secs !== undefined) {
        text += `⏳ نمایش نتیجه تا حدود ${faNum(Math.max(4, Number(g.reveal_secs)))} ثانیه دیگه\n`;
      }
      text += `آمار تا پایان رای‌گیری مخفیه؛ هرکی هم‌نظرِ اکثریت دربیاد +${faNum(2 * mult)} امتیاز می‌گیره.`;
      rows.push([button(`🟩 ${g.options[0]}`, `fun:pick:${g.id}:0`)]);
      rows.push([button(`🟦 ${g.options[1]}`, `fun:pick:${g.id}:1`)]);
    } else {
      const { bar, pa, pb } = splitBar(Number(a), Number(b));
      text += `🟩 ${g.options[0]}: ${faNum(a)} رای (${faNum(pa)}٪)\n` +
        `🟦 ${g.options[1]}: ${faNum(b)} رای (${faNum(pb)}٪)\n` +
        `${bar}\n\n`;
      if (Number(a) + Number(b) < 2) {
        text += "رای کافی برای امتیاز اکثریت جمع نشد.";
      } else if (Number(a) === Number(b)) {
        text += `دقیقاً مساوی شد! همه رای‌دهنده‌ها +${faNum(1 * mult)} امتیاز گرفتن.`;
      } else {
        const maj = Number(a) > Number(b) ? g.options[0] : g.options[1];
        text += `اکثریت با «${maj}» بود!`;
        if (winners.length) {
          text += `\n+${faNum(2 * mult)} امتیاز هم‌فکری: ${winners.join("، ")}`;
        }
      }
      text += noteBlock;
    }
  }

  if (g.state === "open") {
    rows.push([close]);
  } else if (g.kind === "quiz" && g.category) {
    rows.push([
      button("یه دست دیگه 🔄", `fun:qa:${g.category}:${g.level || "any"}`),
      button("موضوع دیگه 📚", "fun:qm"),
    ]);
    rows.push([button("بازی شانسی 🎲", "fun:next:random"), button("جدول این هفته 🏆", "fun:score:week")]);
  } else {
    rows.push([
      button("یه دست دیگه 🔄", `fun:again:${g.kind}`),
      button("بازی شانسی 🎲", "fun:next:random"),
    ]);
    rows.push([button("جدول این هفته 🏆", "fun:score:week")]);
  }
  return { text, reply_markup: keyboard(rows) };
}

export function renderScorePayload(data: any) {
  const isWeek = data.mode !== "all";
  const leaders: any[] = Array.isArray(data.leaders) ? data.leaders : [];
  const hrs = Number(data.hours_left || 24);
  const remText = hrs >= 24 ? `${faNum(Math.floor(hrs / 24))} روز و ${faNum(hrs % 24)} ساعت` : `${faNum(hrs)} ساعت`;

  let text = isWeek
    ? `UHM | لیگ هفتگی گروه\n━━━━━━━━━━━━━━\n⏳ تا پایان رقابت این هفته: ${remText}\n`
    : `UHM | جدول کل دوران\n━━━━━━━━━━━━━━\nمجموع تمام امتیازهای ثبت‌شده در گروه\n`;

  if (isWeek && data.last_champion?.name) {
    text += `👑 قهرمان هفتهٔ قبل: ${data.last_champion.name} (${faNum(data.last_champion.total)} امتیاز)\n`;
  }

  if (!leaders.length) {
    text += isWeek ? "\nهنوز این هفته کسی امتیازی نگرفته — استارتش با تو!" : "\nهنوز امتیازی تو این گروه ثبت نشده.";
  } else {
    const lines = leaders.map((p: any, idx: number) => {
      const rankMark = idx === 0 ? "👑" : idx === 1 ? "⚡" : idx === 2 ? "✦" : `${faNum(idx + 1)}.`;
      const hot = Number(p.streak || 0) >= 2 ? ` 🔥${faNum(p.streak)}` : "";
      return `${rankMark} ${p.name}${hot} — ${faNum(p.total)} امتیاز (دوز ${faNum(p.dooz_points)} · سرگرمی ${
        faNum(p.fun_points)
      })`;
    });
    text += `\n${lines.join("\n")}`;
  }

  const me = data.me;
  if (me) {
    const parts: string[] = [];
    if (me.rank) {
      let line = `📍 جایگاه تو: رتبهٔ ${faNum(me.rank)} (${faNum(me.total)} امتیاز)`;
      if (me.gap_to_above && me.above_name) {
        line += ` · فقط ${faNum(me.gap_to_above)} امتیاز تا رد کردن ${me.above_name}!`;
      }
      parts.push(line);
    }
    const dk: string[] = Array.isArray(me.daily_kinds) ? me.daily_kinds : [];
    parts.push(
      me.daily_claimed
        ? "🎯 چالش ۳ بازی امروزت تکمیل شده (+۶ امتیاز گرفتی)"
        : `🎯 چالش امروزت: ${faNum(dk.length)} از ۳ بازی مختلف (+۶ امتیاز جایزه)`,
    );
    if (parts.length) {
      text += `\n\n${parts.join("\n")}`;
    }
  }

  const rows = [
    [
      isWeek ? button("جدول کل دوران 📊", "fun:score:all") : button("لیگ این هفته 🏆", "fun:score:week"),
      button("بازی شانسی 🎲", "fun:next:random"),
    ],
  ];
  return { text, reply_markup: keyboard(rows) };
}
