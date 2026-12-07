// Inline dooz: type @UHM009_BOT in any private chat → a game with that friend or against "👹 غول UHM"
// (3×3 or 5×5, unrated). Only private chats: groups have /dooz with the league and the rating.
// The message belongs to Telegram (inline_message_id); games are rows keyed by it. "dzi:" buttons:
//   j:<owner>:<size>          a friend accepts (creates the game)   b:<owner>:<size>:<h|b>  start against the bot
//   p:<cell>                  a move                                a[:h|b]                 the next hand
//   q / qy / qn               resign: ask / yes / no                r / h / z               record / rules / nothing
import { playerName } from "../_shared/text.ts";
import { answer, db, rpc, tg } from "./clients.ts";
import { errorText, playCell, rematchArgs, startCasual } from "./casual.ts";
import {
  BOT_NAME,
  botInviteMarkup,
  botInviteText,
  INLINE_RULES,
  inviteMarkup,
  inviteText,
  recordPopup,
  renderCasual,
  sideOf,
} from "./casual_render.ts";

const parseId = (x: unknown) => (/^\d{1,16}$/.test(String(x)) ? Number(x) : null);

async function settings(): Promise<any> {
  try {
    const rows = await db("uhm_dooz_casual_settings?id=eq.true&select=bot_enabled,bot5_enabled,inline_enabled");
    return rows?.[0] || {};
  } catch (_) {
    return {};
  }
}

const article = (id: string, title: string, description: string, text: string, markup: unknown) => ({
  type: "article",
  id,
  title,
  description,
  input_message_content: { message_text: text },
  reply_markup: markup,
});

/** inline_query → the game choices (personal: the buttons carry the sender's id). */
export async function inlineQuery(iq: any) {
  const from = iq.from;
  const s = await settings();
  const results: any[] = [];
  const type = String(iq.chat_type || "");
  if (from?.id && !from.is_bot && s.inline_enabled !== false && (type === "private" || type === "sender")) {
    const name = playerName(from);
    // the inviter's name for the board (an inline button cannot carry it)
    await rpc("casual_name_put", { p_user: from.id, p_name: name }).catch(() => null);
    if (type === "private") {
      results.push(
        article(
          "f3",
          "⚔️ دوز با دوستم · ۳×۳",
          "کلاسیک؛ هرکی زودتر سه‌تا پشت هم بچینه",
          inviteText(name, 3),
          inviteMarkup(from.id, 3),
        ),
        article(
          "f5",
          "🟦 دوز با دوستم · ۵×۵",
          "چهارتا پشت هم — طولانی‌تر و پر از تله",
          inviteText(name, 5),
          inviteMarkup(from.id, 5),
        ),
      );
    }
    if (s.bot_enabled !== false) {
      results.push(
        article(
          "b3",
          `${BOT_NAME} · ۳×۳`,
          "غول هیچ‌وقت نمی‌بازه — مساوی می‌گیری؟",
          botInviteText(name, 3),
          botInviteMarkup(from.id, 3),
        ),
      );
      if (s.bot5_enabled !== false) {
        results.push(
          article(
            "b5",
            `${BOT_NAME} · ۵×۵`,
            "خیلی قوی، ولی شکست‌پذیر 🔥",
            botInviteText(name, 5),
            botInviteMarkup(from.id, 5),
          ),
        );
      }
    }
  }
  await tg("answerInlineQuery", { inline_query_id: iq.id, results, cache_time: 30, is_personal: true });
}

async function edit(inline: string, view: { text: string; reply_markup: unknown }) {
  try {
    await tg("editMessageText", { inline_message_id: inline, ...view });
  } catch (_) {
    console.error("inline dooz update failed");
  }
}

/** "dzi:*" buttons (callback queries of inline messages: inline_message_id, no message). */
export async function inlineCallback(q: any) {
  const inline = String(q.inline_message_id || "");
  if (!inline || inline.length > 200 || !q.from?.id || q.from.is_bot) return answer(q);
  const parts = String(q.data || "").split(":");
  const action = parts[1];
  const user = Number(q.from.id);
  const name = playerName(q.from);

  if (action === "z") return answer(q);
  if (action === "h") return answer(q, INLINE_RULES, true);
  if (action === "r") {
    const rec = await rpc("casual_record", { p_user: user }).catch(() => null);
    return answer(q, recordPopup(rec), true);
  }

  if (action === "j" || action === "b") {
    const owner = parseId(parts[2]);
    const size = parts[3] === "5" ? 5 : 3;
    if (!owner) return answer(q);
    let r: any;
    if (action === "j") {
      if (owner === user) return answer(q, "منتظر بمون تا دوستت «قبول بازی» رو بزنه 🙂", true);
      r = await startCasual({
        mode: "friend",
        size,
        inline,
        by: user,
        x: { id: owner, name: "" }, // the database fills in the inviter's name
        o: { id: user, name },
      });
    } else {
      if (owner !== user) return answer(q, "این دست مال دوستته؛ خودت با @UHM009_BOT یه بازی راه بنداز 😉", true);
      const self = { id: user, name };
      const humanFirst = parts[4] !== "b";
      r = await startCasual({
        mode: "bot",
        size,
        inline,
        by: user,
        x: humanFirst ? self : null,
        o: humanFirst ? null : self,
      });
    }
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(inline, renderCasual(r.game, { inline: true }));
      return;
    }
    await answer(q, "بزن بریم! 🎯");
    return edit(inline, renderCasual(r.game, { inline: true }));
  }

  const g = await rpc("casual_get", { p_inline: inline });
  if (!g) return answer(q, errorText("not_found"), true);

  if (action === "p") {
    const cell = /^\d{1,2}$/.test(parts[2] || "") ? Number(parts[2]) : -1;
    const r = await playCell(g, user, cell);
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(inline, renderCasual(r.game, { inline: true }));
      return;
    }
    await answer(q);
    return edit(inline, renderCasual(r.game, { inline: true }));
  }

  if (action === "q" || action === "qn") {
    if (!sideOf(g, user)) return answer(q, errorText("not_player"), true);
    await answer(q);
    return edit(inline, renderCasual(g, { inline: true, confirmQuit: action === "q" && g.status === "playing" }));
  }
  if (action === "qy") {
    const r = await rpc("casual_resign", { p_id: g.id, p_user: user });
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(inline, renderCasual(r.game, { inline: true }));
      return;
    }
    await answer(q, "تسلیم ثبت شد.");
    return edit(inline, renderCasual(r.game, { inline: true }));
  }

  if (action === "a") {
    if (g.status === "playing") return answer(q, "این دست هنوز تموم نشده!");
    const args = rematchArgs(g, user, name, parts[2] !== "b");
    if (!args) return answer(q, errorText("not_player"), true);
    const r = await startCasual(args);
    if (r?.error) {
      await answer(q, errorText(r.error), true);
      if (r.game) await edit(inline, renderCasual(r.game, { inline: true }));
      return;
    }
    await answer(q, "دست بعد! 🔄");
    return edit(inline, renderCasual(r.game, { inline: true }));
  }
  return answer(q);
}
