// Admin alerts inside the assistant (the alerts themselves: _shared/alert.ts).
//
//   «🔕 ۱ ساعت بی‌صدا» / «🔕 ۲۴ ساعت» / «🔔 دوباره روشن کن» under an alert («ai:al:m:<minutes>»,
//   bot admins only): every alert waits (counted) until then; the summary comes afterwards.
//
//   runWatch — cron {"watch":true}, every minute:
//     • the summary of failures that kept coming after their alert (uhm_alert_digest)
//     • Telegram cannot deliver updates (getWebhookInfo: a fresh last_error_date) → the whole
//       bot is silent; 100+ updates waiting → the bot answers late
//     • a function crashed before it could tell (pg_net answers: timeout, boot error, worker limit)
//     • the AI pool: no slot that really answers (all resting / failing) → the assistant is mute;
//       keys still switched on that have not answered for two days (once a day)
import {
  alertAdmins,
  checkCronFailures,
  checkWebhook,
  errorText,
  muteAlerts,
  NO_ANSWER,
  sendAlertDigest,
} from "../_shared/alert.ts";
import { answerCallback, db, tgQuiet } from "./clients.ts";
import { isAdminUser } from "./config.ts";
import { PROVIDERS } from "./providers.ts";
import { tehranTime } from "./text.ts";

const MUTE_BUTTONS = {
  inline_keyboard: [[
    { text: "🔕 ۱ ساعت بی‌صدا", callback_data: "ai:al:m:60" },
    { text: "🔕 ۲۴ ساعت", callback_data: "ai:al:m:1440" },
  ]],
};
const UNMUTE_BUTTONS = { inline_keyboard: [[{ text: "🔔 دوباره روشن کن", callback_data: "ai:al:m:0" }]] };

export async function alertCallback(q: any) {
  if (!isAdminUser(q.from)) return answerCallback(q, "این دکمه مال ادمین‌های رباته.", true);
  const hit = String(q.data || "").match(/^ai:al:m:(\d{1,5})$/);
  if (!hit) return answerCallback(q);
  const minutes = Math.min(Number(hit[1]), 10080);
  const until = await muteAlerts(minutes);
  if (minutes > 0 && !until) return answerCallback(q, "نشد؛ چند ثانیه دیگه دوباره بزن.", true);
  await answerCallback(
    q,
    minutes ? `🔕 هشدارها تا ${tehranTime(until)} بی‌صدا شد (برای همه‌ی ادمین‌ها).` : "🔔 هشدارها دوباره روشن شد.",
    true,
  );
  if (q.message?.chat?.id && q.message?.message_id) {
    await tgQuiet("editMessageReplyMarkup", {
      chat_id: q.message.chat.id,
      message_id: q.message.message_id,
      reply_markup: minutes ? UNMUTE_BUTTONS : MUTE_BUTTONS,
    });
  }
}

interface AiHealth {
  keys: number;
  healthy: number;
  working: number;
  dead: { id: number; provider: string; last_ok: string | null; error: string | null }[];
}

/** The AI pool part of the watch. */
export async function watchAi(h: AiHealth | null): Promise<string> {
  if (!h || typeof h.keys !== "number") return "unknown";
  if (h.keys === 0) {
    await alertAdmins("uhm-ai-assistant", {
      part: "AI keys",
      error: "هیچ کلید فعالی برای هوش مصنوعی ثبت نشده",
      impact: "دستیار هوشمند هیچ کلید فعالی نداره و به هیچ سوالی جواب نمی‌ده. از پنل /ai کلید اضافه کن.",
      cooldownMin: 360,
    });
    return "no_keys";
  }
  if (Number(h.healthy) === 0) {
    await alertAdmins("uhm-ai-assistant", {
      part: "AI pool",
      error: "هیچ مدل سالمی نمونده: همه‌ی کلیدها و مدل‌ها در حال استراحت‌ان یا پشت سر هم خطا می‌دن",
      impact: "دستیار هوشمند فعلاً نمی‌تونه جواب بده (چت، نمره‌ی عکس، جواب خودکار). " +
        "اگه چند دقیقه دیگه درست نشد، از پنل /ai ← «کلیدها» وضعیت رو ببین یا کلید تازه اضافه کن.",
      cooldownMin: 60,
    });
  }
  const dead = Array.isArray(h.dead) ? h.dead : [];
  if (dead.length) {
    const list = dead.map((k) =>
      `${PROVIDERS[k.provider as keyof typeof PROVIDERS]?.title || k.provider} #${k.id}` +
      ` (${k.last_ok ? `آخرین جواب ${String(k.last_ok).slice(0, 10)}` : "هیچ‌وقت جواب نداده"}${
        k.error ? `: ${String(k.error).slice(0, 60)}` : ""
      })`
    ).join(" · ");
    await alertAdmins("uhm-ai-assistant", {
      part: "AI keys",
      error: "کلیدهایی که بیش از ۲ روزه جواب نمی‌دن",
      detail: list,
      impact: "این کلیدها روشن‌ان ولی جواب نمی‌دن و فقط وقت می‌گیرن. از پنل /ai ← «کلیدها» تستشون کن یا حذفشون کن.",
      cooldownMin: 1440,
    });
  }
  return Number(h.healthy) === 0 ? "down" : "ok";
}

export async function runWatch() {
  const step = async <T>(name: string, f: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      console.error("ai watch", name, errorText(e));
      return fallback;
    }
  };
  const digest = await step("digest", () => sendAlertDigest(), 0);
  const webhook = await step("webhook", () => checkWebhook(), false);
  const crashes = await step("crashes", () => checkCronFailures(), 0);
  const health = await step(
    "ai",
    async () => watchAi(await db("rpc/uhm_alert_ai_health", { method: "POST", body: {} })),
    "unknown",
  );
  return { watch: true, digest, webhook, crashes, ai: health };
}

/** What complete() said when no model answered. */
export interface Failed {
  exhausted?: boolean;
  untried?: boolean;
  errors?: string[];
}

/** No model could answer a member (the member already heard FAIL / BUSY). */
export function aiFailed(part: string, res: Failed, m: any, told = true, impact?: string): Promise<boolean> {
  const error = res.exhausted
    ? "سهمیه‌ی همه‌ی کلیدهای هوش مصنوعی تموم شده"
    : res.untried
    ? "هیچ مدلی قابل امتحان نبود (همه در حال استراحت‌ان، یا سهم این بخش از سهمیه تموم شده)"
    : "همه‌ی مدل‌های هوش مصنوعی که امتحان شدن خطا دادن";
  return alertAdmins("uhm-ai-assistant", {
    part,
    error,
    ...(res.errors?.length ? { detail: res.errors.join(" | ") } : {}),
    message: m,
    told,
    impact: impact ||
      (res.exhausted ? "ظرفیت امروز کلیدهای هوش مصنوعی پر شده؛ ربات تا برگشتن ظرفیت جواب نمی‌ده." : NO_ANSWER),
    cooldownMin: res.exhausted ? 60 : 10,
  });
}
