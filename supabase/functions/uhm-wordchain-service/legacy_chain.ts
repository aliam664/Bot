// Legacy word chain (rounds started before the race existed): turns, results.
import { button, keyboard } from "../_shared/keyboard.ts";
import { faNum, playerName } from "../_shared/text.ts";
import { rpc, sendTracked, telegram } from "./clients.ts";
import { BOT_ID_TEXT, cleanText } from "./util.ts";

// ============================================================================
// Legacy Chain Compatibility
// ============================================================================
export function resultText(r: any) {
  const scores = Array.isArray(r.scores) ? r.scores : [];
  const winner = scores.find((s: any) => s.winner);
  let out = "UHM | نتیجهٔ زنجیرهٔ کلمات\n━━━━━━━━━━━━━━\n\n";
  if (r.reason !== "complete") {
    out += "بازی تمام شد؛ برای امتیاز حداقل ۲ بازیکن و ۴ کلمه لازم بود.\n";
  } else {
    out += winner ? `🏆 برنده: ${cleanText(winner.name)}\n` : "🤝 نتیجه: مساوی\n";
  }
  if (scores.length) {
    out += "\nامتیازهای این دست:\n" +
      [...scores]
        .sort((a: any, b: any) => Number(b.turns) - Number(a.turns) || Number(a.user_id) - Number(b.user_id))
        .map((s: any) => `• ${cleanText(s.name)} · ${faNum(s.turns)} کلمه · +${faNum(s.points)} امتیاز`)
        .join("\n");
  }
  return out + `\n\nتعداد کلمه‌ها: ${faNum(r.turn_count)}`;
}

export async function publish(r: any) {
  if (!r?.id || !r?.board_id) return false;
  const claimed = await rpc("uhm_chain_result_claim", { p_id: r.id });
  if (!claimed) return false;
  try {
    const m = await telegram("sendMessage", {
      chat_id: claimed.chat_id,
      text: resultText(claimed),
      reply_markup: keyboard([
        [button("یه دست دیگه 🔄", "ad:race:new"), button("بازی شانسی 🎲", "fun:next:random")],
        [button("لیگ هفته 🏆", "fun:score:week")],
      ]),
    });
    if (!Number.isSafeInteger(m?.message_id) || !Number.isFinite(m?.date)) {
      throw Error("missing result message id or date");
    }
    const done = await rpc("uhm_chain_result_complete", {
      p_id: claimed.id,
      p_lease: claimed.lease_id,
      p_message: m.message_id,
      p_sent_at: new Date(m.date * 1000).toISOString(),
    });
    if (!done) throw Error("result acknowledgement failed");
    return true;
  } catch (e) {
    try {
      await rpc("uhm_chain_result_release", { p_id: claimed.id, p_lease: claimed.lease_id });
    } catch (_) { /* best effort */ }
    throw e;
  }
}

export async function legacyPlay(m: any) {
  if (typeof m.text !== "string") return false;
  const raw = m.text.trim();
  if (!raw || raw.startsWith("/") || /^[0-9\u06f0-\u06f9\u0660-\u0669]{4}$/.test(raw)) return false;
  const pref = raw.match(/^بات[ \t]+([^\s]+)$/u);
  const reply = m.reply_to_message;
  const replyToOurBot = Number.isSafeInteger(reply?.message_id) && String(reply?.from?.id || "") === BOT_ID_TEXT &&
    /^[1-9]\d*$/.test(BOT_ID_TEXT);
  if (!pref && !replyToOurBot) return false;
  const word = pref ? pref[1] : raw;
  if (/^[0-9\u06f0-\u06f9\u0660-\u0669]{4}$/.test(word)) return false;
  if (
    !pref &&
    !/^[\u0621-\u063a\u0641-\u064a\u0670\u067e\u0686\u0698\u06a9\u06af\u06cc\u200c\u064b-\u065f\u06d6-\u06ed]+$/u.test(
      word,
    )
  ) {
    return false;
  }
  const r = await rpc("uhm_chain_play_active", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_msg: m.message_id,
    p_word: word,
  });
  if (r.error === "not_found") return false;
  if (r.error === "duplicate") return true;
  if (r.error === "expired") {
    if (r.result) {
      try {
        await publish(r.result);
      } catch (_) { /* best effort */ }
    }
    return true;
  }
  const errors: Record<string, string> = {
    same_player: "الان نوبت یکی دیگه‌ست!",
    wrong_letter: `کلمه باید با «${cleanText(r.letter)}» شروع شه.`,
    repeated: "این کلمه همین الان گفته شد!",
    not_in_dictionary: "این کلمه تو واژه‌نامهٔ بات نبود؛ یه کلمهٔ دیگه بگو.",
    invalid: "کلمه نامعتبره.",
  };
  if (r.error) {
    await sendTracked(r.round_id, m.chat.id, errors[r.error] || "ثبت کلمه نشد.", m.message_id);
    return true;
  }
  if (r.state === "done") {
    try {
      await publish(r.result);
    } catch (_) {
      console.error("chain publish deferred");
    }
    return true;
  }
  await sendTracked(
    r.round_id,
    m.chat.id,
    `✅ ${cleanText(r.word)} (${faNum(r.turn_count)} از ۱۲)\nحرف بعدی: «${
      cleanText(r.next_letter)
    }» — ریپلای کن یا بنویس «بات کلمه»`,
    m.message_id,
  );
  return true;
}

export async function legacyJob() {
  const expired = await rpc("uhm_chain_expire");
  const pending = await rpc("uhm_chain_pending");
  let n = 0;
  if (Array.isArray(pending)) {
    for (const r of pending) {
      try {
        if (await publish(r)) n++;
      } catch (e) {
        console.error("legacy chain publish failed", String(e));
      }
    }
  }
  return { legacy_expired: expired, legacy_published: n };
}
