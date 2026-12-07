// /rank, /mystats and /doozrules.
import { faNum } from "../_shared/text.ts";
import { recordLines } from "./casual_render.ts";
import { rpc, tg } from "./clients.ts";
import { RULES_TEXT } from "./render.ts";

/** "👹 غول UHM" record lines for /mystats ("" when unavailable or never played). */
async function botRecord(user: number | null) {
  if (!user) return "";
  try {
    return recordLines(await rpc("casual_record", { p_user: user }));
  } catch (_) {
    return "";
  }
}

export async function showRules(chat: number) {
  return tg("sendMessage", { chat_id: chat, text: RULES_TEXT });
}

export async function showRank(chat: number, user: number | null = null) {
  const result = await rpc("standings", { p_chat: chat, p_user: user, p_limit: 10 });
  const list = result.players || [];
  const extra = await botRecord(user);
  if (!list.length) {
    return tg("sendMessage", {
      chat_id: chat,
      text: (user ? "هنوز بازی تمام‌شده‌ای برات تو این گروه ثبت نشده." : "هنوز هیچ دست دوزی تو این گروه تمام نشده.") +
        extra,
    });
  }
  const title = user ? "UHM | آمار دوز من" : "UHM | ریتینگ تخصصی دوز";
  const body = list
    .map((x: any) => {
      const n = Number(x.rated_games || 0);
      const rating = n ? faNum(Math.round(Number(x.rating))) : "—";
      const mark = n < 10 ? " (موقت)" : "";
      const badge = ["🥇", "🥈", "🥉"][Number(x.rank) - 1] || `${faNum(x.rank)}.`;
      return (
        `${badge} ${String(x.name || "بازیکن").replace(/[\r\n]+/g, " ").slice(0, 80)}\n` +
        `ریتینگ ${rating}${mark} · ${faNum(n)} بازی | برد ${faNum(x.wins)} · مساوی ${faNum(x.draws)} · باخت ${
          faNum(x.losses)
        }`
      );
    })
    .join("\n\n");
  return tg("sendMessage", {
    chat_id: chat,
    text: `${title}\n━━━━━━━━━━━━━━\n\n${body}\n\nکل بازی‌های گروه: ${faNum(result.finished_games)}${extra}`,
  });
}
