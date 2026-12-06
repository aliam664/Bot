// pg_cron job: legacy chain, race stages, fun reveals, duel timeouts, auto guide, sparks.
import { renderGuidePayload } from "../_shared/games.ts";
import { blocked, gate, groupQuiet } from "../_shared/gate.ts";
import { extendCleanup, queue, rpc, telegram } from "./clients.ts";
import { renderFunCard, renderTerminalDuelCard } from "./fun_cards.ts";
import { legacyJob } from "./legacy_chain.ts";
import { deliver } from "./race/race.ts";

export async function processFunRevealsAndSparks() {
  let revealed = 0;
  let duel_timeouts = 0;
  let guide_sent = false;
  let sparked = false;

  try {
    const due = await rpc("uhm_fun_due_reveals");
    if (Array.isArray(due)) {
      for (const g of due) {
        try {
          await telegram("editMessageText", {
            chat_id: g.chat_id,
            message_id: g.message_id,
            ...renderFunCard(g, false),
          });
          await extendCleanup(g.chat_id, g.message_id, 15);
          revealed++;
        } catch (e) {
          console.error("fun reveal edit failed", String(e));
        }
      }
    }
  } catch (e) {
    console.error("uhm_fun_due_reveals failed", String(e));
  }

  try {
    const dueDuels = await rpc("uhm_duel_due_timeouts");
    if (Array.isArray(dueDuels)) {
      for (const d of dueDuels) {
        try {
          await telegram("editMessageText", {
            chat_id: d.chat_id,
            message_id: d.message_id,
            ...renderTerminalDuelCard(d),
          });
          if (d.status === "forfeit") {
            await extendCleanup(d.chat_id, d.message_id, 15);
          }
          duel_timeouts++;
        } catch (e) {
          console.error("duel timeout edit failed", String(e));
        }
      }
    }
  } catch (e) {
    console.error("uhm_duel_due_timeouts failed", String(e));
  }

  if (new Date().getUTCSeconds() < 6) {
    try {
      const pendingGuide = await rpc("uhm_guide_pending_auto", { p_target_version: 1 });
      // Admin panel quiet mode: the guide waits (it is offered again on a later tick).
      if (pendingGuide?.chat_id && !(await groupQuiet(Number(pendingGuide.chat_id)))) {
        const cid = Number(pendingGuide.chat_id);
        let msgId: number | null = null;
        let pinned = false;
        try {
          const sent = await telegram("sendMessage", {
            chat_id: cid,
            ...renderGuidePayload(),
          });
          msgId = Number.isSafeInteger(sent?.message_id) ? sent.message_id : null;
          if (msgId) {
            guide_sent = true;
            try {
              await telegram("pinChatMessage", {
                chat_id: cid,
                message_id: msgId,
                disable_notification: true,
              });
              pinned = true;
            } catch (_) {
              pinned = false;
            }
          }
        } catch (e) {
          console.error("auto guide send failed", String(e));
        }
        await rpc("uhm_guide_complete", {
          p_chat: cid,
          p_message_id: msgId,
          p_is_pinned: pinned,
          p_version: 1,
        });
      }
    } catch (e) {
      console.error("uhm_guide_pending_auto failed", String(e));
    }

    try {
      const spark = await rpc("uhm_claim_quiet_group_spark");
      // Admin panel: no sparks in quiet mode or for a game switched off — drop the claimed round.
      if (spark?.id && spark?.chat_id && blocked(await gate(Number(spark.chat_id), 0, "fun", Number(spark.id)))) {
        await rpc("uhm_fun_cancel_unattached", { p_id: spark.id, p_chat: spark.chat_id });
      } else if (spark?.id && spark?.chat_id) {
        let sent: any;
        try {
          sent = await telegram("sendMessage", {
            chat_id: spark.chat_id,
            ...renderFunCard(spark, true),
          });
          if (sent?.message_id) {
            await queue(spark.chat_id, sent.message_id, sent.date, "bot");
            await extendCleanup(spark.chat_id, sent.message_id, 20);
            await rpc("uhm_fun_attach", {
              p_id: spark.id,
              p_chat: spark.chat_id,
              p_msg: sent.message_id,
            });
            sparked = true;
          }
        } catch (e) {
          try {
            await rpc("uhm_fun_cancel_unattached", { p_id: spark.id, p_chat: spark.chat_id });
          } catch (_) { /* best effort */ }
          console.error("quiet spark send failed", String(e));
        }
      }
    } catch (e) {
      console.error("quiet spark check failed", String(e));
    }
  }

  return { fun_revealed: revealed, duel_timeouts, guide_sent, fun_sparked: sparked };
}

export async function runJob() {
  let old: Record<string, unknown> = {};
  try {
    old = await legacyJob();
  } catch (e) {
    console.error("legacy chain job failed", String(e));
  }

  await rpc("uhm_race_expire");
  const pending = await rpc("uhm_race_pending");
  let n = 0;
  if (Array.isArray(pending)) {
    for (const x of pending) {
      try {
        if (await deliver(x.id)) n++;
      } catch (e) {
        console.error("race job delivery failed", String(e));
      }
    }
  }

  const funStats = await processFunRevealsAndSparks();
  return {
    ...old,
    race_pending: Array.isArray(pending) ? pending.length : 0,
    race_delivered: n,
    ...funStats,
  };
}
