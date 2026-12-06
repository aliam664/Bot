// Speed word race (/chain): lobby buttons ("ad:race:*"), delivering stages, guesses.
import { isGroupChat } from "../../_shared/chat.ts";
import { blocked, blockText, gate, noticeBanned } from "../../_shared/gate.ts";
import { faNum, playerName } from "../../_shared/text.ts";
import { answer, queue, raceTrack, rpc, send, telegram } from "../clients.ts";
import { legacyPlay } from "../legacy_chain.ts";
import { raceLobbyView, racePlayingBoardText, raceResultPayload } from "./render.ts";
import { BOT_ID_TEXT, cleanText, parseUserId } from "../util.ts";

export async function deliver(id: number) {
  const promptClaim = await rpc("uhm_race_prompt_claim", { p_id: id });
  if (promptClaim) {
    try {
      const letter = Array.isArray(promptClaim.letters) ? promptClaim.letters[Number(promptClaim.stage) - 1] : "";
      if (promptClaim.board_id) {
        try {
          await telegram("editMessageText", {
            chat_id: promptClaim.chat_id,
            message_id: promptClaim.board_id,
            text: racePlayingBoardText(promptClaim),
          });
        } catch (_) { /* best effort */ }
      }
      const promptMsg = await telegram("sendMessage", {
        chat_id: promptClaim.chat_id,
        text: `⚡ مرحلهٔ ${faNum(promptClaim.stage)} از ۵ — حرف «${letter}»!\n` +
          `اولین کلمهٔ درست با «${letter}» برندهٔ این مرحله‌ست (۱۵ ثانیه)\n` +
          `ریپلای کن یا بنویس: بات ${letter}…`,
      });
      if (!Number.isSafeInteger(promptMsg?.message_id)) throw Error("missing stage prompt id");
      const ok = await rpc("uhm_race_prompt_complete", {
        p_id: promptClaim.id,
        p_stage: promptClaim.stage,
        p_lease: promptClaim.lease_id,
        p_message: promptMsg.message_id,
        p_sent_at: new Date((promptMsg.date || Date.now() / 1000) * 1000).toISOString(),
      });
      if (!ok) throw Error("prompt complete rejected");
      return true;
    } catch (e) {
      try {
        await rpc("uhm_race_prompt_release", { p_id: promptClaim.id, p_lease: promptClaim.lease_id });
      } catch (_) { /* best effort */ }
      throw e;
    }
  }

  const resClaim = await rpc("uhm_race_result_claim", { p_id: id });
  if (resClaim) {
    try {
      const payload = raceResultPayload(resClaim);
      const resMsg = await telegram("sendMessage", {
        chat_id: resClaim.chat_id,
        ...payload,
      });
      if (!Number.isSafeInteger(resMsg?.message_id)) throw Error("missing race result msg id");
      const ok = await rpc("uhm_race_result_complete", {
        p_id: resClaim.id,
        p_lease: resClaim.lease_id,
        p_message: resMsg.message_id,
        p_sent_at: new Date((resMsg.date || Date.now() / 1000) * 1000).toISOString(),
      });
      if (!ok) throw Error("race result complete rejected");
      return true;
    } catch (e) {
      try {
        await rpc("uhm_race_result_release", { p_id: resClaim.id, p_lease: resClaim.lease_id });
      } catch (_) { /* best effort */ }
      throw e;
    }
  }

  return false;
}

export async function startRace(chat: number, user: any, cmdMsgId?: number, cmdDate?: unknown) {
  if (cmdMsgId) await queue(chat, cmdMsgId, cmdDate, "command");
  const rules = await gate(chat, user.id, "race");
  const why = blocked(rules);
  if (why) return { errorText: blockText(why, rules!, "race"), ban: why === "banned" ? rules : null };
  const g = await rpc("uhm_race_create", {
    p_chat: chat,
    p_user: user.id,
    p_name: playerName(user),
  });
  if (g?.error) {
    const errMap: Record<string, string> = {
      already_open: "یه مسابقه سرعت همین الان تو گروه بازه! همونو ادامه بدین ⚡",
      old_game_open: "یه بازی زنجیره همین الان فعاله؛ اول همونو تموم کنین.",
      cooldown: "چند ثانیه صبر کن و دوباره بزن!",
    };
    return { errorText: errMap[g.error] || "الان نشد مسابقه رو بسازم." };
  }

  let board: any;
  try {
    board = await telegram("sendMessage", {
      chat_id: chat,
      ...raceLobbyView(g),
    });
    const ok = await rpc("uhm_race_attach", {
      p_id: g.id,
      p_chat: chat,
      p_board: board.message_id,
    });
    if (!ok) throw Error("race attach failed");
    await raceTrack(g.id, chat, board.message_id, "bot", board.date);
    return { started: true };
  } catch (e) {
    try {
      await rpc("uhm_race_abort_unattached", { p_id: g.id, p_chat: chat });
    } catch (_) { /* best effort */ }
    if (board?.message_id) {
      try {
        await telegram("editMessageText", {
          chat_id: chat,
          message_id: board.message_id,
          text: "ساخت لابی کامل نشد؛ دوباره /chain رو بزن.",
        });
      } catch (_) { /* best effort */ }
    }
    throw e;
  }
}

export async function handleChainCommand(m: any) {
  const res = await startRace(m.chat.id, m.from, m.message_id, m.date);
  if (res?.ban) {
    await noticeBanned(m.chat.id, m.from.id, res.ban); // only the player is told
  } else if (res?.errorText) {
    await send(m.chat.id, res.errorText, m.message_id);
  }
}

export async function handleRaceCallback(q: any) {
  const msg = q.message;
  if (!isGroupChat(msg?.chat) || !q.from?.id || q.from.is_bot || !Number.isSafeInteger(msg.message_id)) {
    await answer(q);
    return;
  }
  const chat = msg.chat.id;
  const parts = String(q.data || "").split(":");
  const act = parts[2];

  if (act === "new") {
    const res = await startRace(chat, q.from);
    if (res?.errorText) {
      await answer(q, res.errorText, true);
    } else {
      await answer(q, "لابی جدید باز شد! ⚡");
    }
    return;
  }

  const id = parseUserId(parts[3]);
  if (!id || !["join", "ready", "start", "cancel"].includes(act)) {
    await answer(q);
    return;
  }

  if (act === "join" || act === "ready") {
    const rules = await gate(chat, q.from.id, "race");
    const why = blocked(rules);
    if (why) {
      await answer(q, blockText(why, rules!, "race"), true);
      return;
    }
  }

  const r = await rpc("uhm_race_lobby", {
    p_id: id,
    p_chat: chat,
    p_board: msg.message_id,
    p_user: q.from.id,
    p_name: playerName(q.from),
    p_action: act,
  });

  if (r?.error) {
    const errMap: Record<string, string> = {
      need_two: "حداقل ۲ نفر باید تو لابی باشن تا مسابقه شروع شه!",
      owner_only: "فعلاً فقط سازندهٔ لابی می‌تونه‌ استارت بزنه (بعد از ۲۰ ثانیه برای همه باز می‌شه).",
      full: "ظرفیت این دست پر شده!",
      closed: "این لابی بسته شده یا بازی شروع شده.",
      expired: "مهلت لابی تموم شد.",
    };
    await answer(q, errMap[r.error] || "انجام نشد.", true);
    if (r.error === "expired") {
      try {
        await deliver(id);
      } catch (_) { /* best effort */ }
    }
    return;
  }

  if (act === "join" || act === "ready") {
    await answer(q, "رفتی تو لیست! آماده باش ⚡");
  } else if (act === "start") {
    await answer(q, "مسابقه شروع شد! 🚀");
  } else {
    await answer(q, "لابی بسته شد.");
  }

  if (r.state === "lobby") {
    try {
      await telegram("editMessageText", {
        chat_id: chat,
        message_id: msg.message_id,
        ...raceLobbyView(r),
      });
    } catch (_) { /* best effort */ }
  } else {
    try {
      await deliver(id);
    } catch (e) {
      console.error("immediate race deliver deferred", String(e));
    }
  }
}

export async function handlePlay(m: any) {
  if (typeof m.text !== "string") return false;
  const raw = m.text.trim();
  if (
    !raw ||
    raw.startsWith("/") ||
    /^[0-9\u06f0-\u06f9\u0660-\u0669]{1,7}$/.test(raw) ||
    /^(دوئل|پین\s+راهنما|پین\s+بازی|راهنمای\s+بازی|راهنمای\s+ربات)(?:\s|$)/u.test(raw)
  ) {
    return false;
  }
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

  const g = await rpc("uhm_race_active", { p_chat: m.chat.id });
  if (!g) return legacyPlay(m);
  if (g.state !== "playing") return false;

  const r = await rpc("uhm_race_guess", {
    p_chat: m.chat.id,
    p_user: m.from.id,
    p_name: playerName(m.from),
    p_msg: m.message_id,
    p_word: word,
  });
  await raceTrack(g.id, m.chat.id, m.message_id, "user", m.date);
  if (r.error === "not_found") return true;

  const errors: Record<string, string> = {
    not_player: "فقط کسایی که تو لابی وارد شدن می‌تونن تو این دست جواب بدن!",
    wait: "صبر کن حرف بعدی اعلام شه…",
    late: "وقت این مرحله تموم شد!",
    wrong_letter: `کلمه باید با «${cleanText(r.letter)}» شروع شه!`,
    not_in_dictionary: "این کلمه تو واژه‌نامه نبود؛ سریع یکی دیگه بگو!",
  };

  if (
    r.error && errors[r.error] && r.error !== "wait" &&
    (await rpc("uhm_race_feedback_allowed", { p_id: g.id, p_user: m.from.id }))
  ) {
    try {
      const out = await telegram("sendMessage", {
        chat_id: m.chat.id,
        text: errors[r.error],
        reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
      });
      await raceTrack(g.id, m.chat.id, out.message_id, "bot", out.date);
    } catch (_) {
      console.error("race feedback failed");
    }
  }

  if (!r.error || r.error === "late") {
    try {
      await deliver(g.id);
    } catch (e) {
      console.error("race delivery deferred", String(e));
    }
  }
  return true;
}
