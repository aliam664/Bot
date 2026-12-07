// pg_cron tick (timeouts, ladder stages, guide upgrades) and webhook setup actions.
import { ALLOWED_UPDATES, INLINE_PLACEHOLDER } from "../_shared/bot.ts";
import { WEBHOOK_SECRET } from "../_shared/env.ts";
import { acDailyReport, acPunish } from "./anticheat.ts";
import { HTML, queueDelete, quiet, rpc, tg, where } from "./clients.ts";
import { FUN_URL, SELF_URL } from "./config.ts";
import { editBoard, finish, newRound } from "./game.ts";
import { upgradeGuide } from "./guide.ts";
import { renderLadderSummary } from "./render.ts";

export async function tick() {
  const w = await rpc("uhm_wd_tick_work");
  const out = { due: 0, ladders: 0, guides: 0, audits: 0, reports: 0 };
  for (const it of w?.due || []) {
    out.due++;
    if (it.type === "finished") await quiet(finish(it.round), "tick finish");
    else if (it.type === "render") await quiet(editBoard(it.round, false), "tick render");
  }
  for (const sid of w?.ladders || []) {
    out.ladders++;
    const x = await quiet(rpc("uhm_wd_ladder_next", { p_series: sid }), "ladder next");
    if (x?.type === "next" && x.round) await newRound(x.round, true);
    else if (x?.type === "summary") {
      const s = await quiet(
        tg("sendMessage", { ...where(x.chat_id, x.thread_id), text: renderLadderSummary(x), ...HTML }),
        "ladder summary",
      );
      if (s?.message_id) await queueDelete(x.chat_id, [s.message_id], 900, "bot");
    }
  }
  for (const g of w?.guides || []) {
    out.guides++;
    await quiet(upgradeGuide(Number(g.chat_id), Number(g.message_id), !!g.is_pinned), "guide upgrade");
  }
  // anti-cheat: audit finished rounds, then strike the candidates; daily shadow-mode reports
  for (const rid of w?.audits || []) {
    out.audits++;
    const a = await quiet(rpc("uhm_wd_ac_audit", { p_round: rid }), "ac audit");
    for (const c of a?.candidates || []) {
      await quiet(acPunish(Number(a.chat_id), Number(a.thread_id || 0), c, Number(rid)), "ac punish");
    }
  }
  for (const rep of w?.reports || []) {
    out.reports++;
    await quiet(acDailyReport(rep), "ac report");
  }
  return out;
}
export async function setup(action: string) {
  if (action === "hook" || action === "unhook") {
    const url = action === "hook" ? SELF_URL : FUN_URL;
    const r = await tg("setWebhook", {
      url,
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ALLOWED_UPDATES,
      max_connections: 40,
    });
    return { ok: r, url };
  }
  if (action === "inline" || action === "inline_off") {
    // Bot API 10.5: inline mode without BotFather (inline dooz, uhm-dooz-gateway/inline.ts)
    const on = action === "inline";
    const r = await tg("setMySettings", {
      supports_inline_queries: on,
      ...(on ? { inline_query_placeholder: INLINE_PLACEHOLDER } : {}),
    });
    return { ok: r, inline: on };
  }
  const info = await tg("getWebhookInfo", {});
  return {
    url: info?.url,
    pending: info?.pending_update_count,
    last_error: info?.last_error_message,
    last_error_date: info?.last_error_date,
    allowed: info?.allowed_updates,
  };
}
