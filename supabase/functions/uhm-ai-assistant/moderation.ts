// Behaviour towards the bot («🛡 رفتار»). Only messages that talk TO the bot (a tag or a reply
// to the assistant) and are aimed AT the bot count: politics, insults, adult content, hate,
// threats, spam, persistent requests for cheating. Swearing at the game / Windows / lag and
// friendly banter are not offences. The chat call itself labels the message (persona.ts):
// none · mild · medium · severe.
//
//   first mild offence (24 h)  → a polite warning
//   anything else              → a real 32-second mute (restrictChatMember), verified with
//                                getChatMember: a mute Telegram took as permanent (until_date 0)
//                                or longer than asked is lifted at once
//   severe                     → also the message is deleted and the bot admins get a private
//                                message with «🔓 رفع سکوت»
//   group / bot admins         → never muted (a joke instead)
//   bot without the right      → the member is ignored for 30 s and the admins are told
//
// Telegram treats an until_date less than 30 s (or more than 366 days) away as "forever":
// muteUntil() never asks for less than MUTE_SEC = 32 s.
import { callTelegram } from "../_shared/telegram.ts";
import { playerName } from "../_shared/text.ts";
import { notifyAdmins, rpc, sendAssistant, tgQuiet } from "./clients.ts";
import { BOT_ID } from "./config.ts";
import { esc } from "./text.ts";

export type ModLevel = "none" | "mild" | "medium" | "severe";
export type ModMode = "off" | "warn" | "on";
export type ModAction = "none" | "warn" | "mute";

/** Length of a mute (seconds). Never below 30: Telegram would make it permanent. */
export const MUTE_SEC = 32;
/** Telegram's own lower bound; anything under it means "forever". */
export const TELEGRAM_MIN_SEC = 30;
/** How long the bot ignores a member when it may not mute. */
export const IGNORE_SEC = 30;
/** Slack for clocks when the mute is verified. */
const VERIFY_SLACK_SEC = 90;

/**
 * Very vulgar words (insults to someone's family, sexual swearing) — a backstop: when the AI
 * call fails on them (seen live: «کص ننت» got no answer, no label) or labels them "none".
 * A word on its own («کس» = anyone) never counts, only the swearing forms.
 */
const B = "(?<![\\u0621-\\u064A\\u067E-\\u06D3])";
const E = "(?![\\u0621-\\u064A\\u067E-\\u06D3])";
export const RUDE = new RegExp(
  [
    `${B}(?:کص|کس|کث)\\s*(?:ننت|ننه|ننتو|مادرت|خواهرت|عمت|خارت|ناموست|کش|خل|مغز)${E}`,
    `${B}ک\\s*کش${E}`,
    `${B}(?:مادر|ننه|خواهر)\\s*(?:جنده|قحبه|سگ)${E}`,
    `${B}(?:جنده|قحبه|کیر|کیرم|کیری|کونی|کونده|حرومزاده|حرام\\s*زاده|حرومی|گاییدم|بگامت|میگامت|جاکش|دیوث|پفیوز)${E}`,
    `\\b(?:kos\\s*nanat|kir(?:am|i)?|jende|koni|madar\\s*jende|jakesh)\\b`,
  ].join("|"),
  "iu",
);
export const isRude = (t: string) => RUDE.test(String(t || ""));

export const LEVELS: ModLevel[] = ["none", "mild", "medium", "severe"];
export const asLevel = (v: unknown): ModLevel => (LEVELS.includes(v as ModLevel) ? (v as ModLevel) : "none");

/** until_date for a mute of `sec` seconds from `nowSec` — clamped so it is never "forever". */
export function muteUntil(nowSec: number, sec = MUTE_SEC): number {
  const s = Number.isFinite(sec) ? Math.round(sec) : MUTE_SEC;
  return Math.floor(nowSec) + Math.min(Math.max(s, MUTE_SEC), 3600);
}

/** First mild offence of the last 24 h → warning; everything else → mute (warn-only mode: warning). */
export function decideAction(level: ModLevel, prior: number, mode: ModMode | string): ModAction {
  if (level === "none" || mode === "off") return "none";
  if (mode === "warn") return "warn";
  return level === "mild" && prior <= 0 ? "warn" : "mute";
}

export type MuteCheck = "ok" | "permanent" | "wrong" | "missing";

/** Did Telegram apply the mute the way it was asked? (getChatMember result) */
export function checkMute(member: any, nowSec: number, sec = MUTE_SEC): MuteCheck {
  if (member?.status !== "restricted") return "missing";
  const until = Number(member.until_date || 0);
  if (!until) return "permanent";
  if (until > nowSec + sec + VERIFY_SLACK_SEC || member.can_send_messages === true) return "wrong";
  return "ok";
}

// ─── rights of the bot (cached 10 minutes per group) ─────────────────────────────────
interface Rights {
  at: number;
  restrict: boolean;
  delete: boolean;
}
const rightsCache = new Map<number, Rights>();

export async function botRights(chat: number): Promise<Rights> {
  const hit = rightsCache.get(Number(chat));
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const me = BOT_ID ? await tgQuiet("getChatMember", { chat_id: chat, user_id: BOT_ID }) : null;
  const admin = me?.status === "administrator" || me?.status === "creator";
  const v = {
    at: Date.now(),
    restrict: !!admin && (me.status === "creator" || me.can_restrict_members === true),
    delete: !!admin && (me.status === "creator" || me.can_delete_messages === true),
  };
  if (me) rightsCache.set(Number(chat), v);
  return v;
}

export function resetModCaches() {
  rightsCache.clear();
}

// ─── mute / unmute ───────────────────────────────────────────────────────────────────
export type MuteResult = "ok" | "admin" | "no_rights" | "lifted" | "failed";

/** A real 32-second mute, verified; a mute that went wrong is lifted at once. */
export async function muteMember(chat: number, user: number, sec = MUTE_SEC): Promise<MuteResult> {
  const now = Math.floor(Date.now() / 1000);
  let data: any = null, status = 0;
  try {
    const r = await callTelegram("restrictChatMember", {
      chat_id: chat,
      user_id: user,
      permissions: { can_send_messages: false },
      use_independent_chat_permissions: true,
      until_date: muteUntil(now, sec),
    });
    data = r.data;
    status = r.res.status;
  } catch (e) {
    console.error("ai mute failed", String(e));
    return "failed";
  }
  if (!data?.ok) {
    const d = String(data?.description || "");
    console.error("ai mute refused", status, d);
    if (/administrator|creator|owner/i.test(d) && !/rights/i.test(d)) return "admin";
    if (/not enough rights|rights|CHAT_ADMIN_REQUIRED|need administrator/i.test(d) || status === 403) {
      return "no_rights";
    }
    return "failed";
  }
  const member = await tgQuiet("getChatMember", { chat_id: chat, user_id: user });
  const check = checkMute(member, now, Math.max(sec, MUTE_SEC));
  if (check === "ok") return "ok";
  if (check === "missing") return member ? "failed" : "ok"; // no answer: trust Telegram's ok
  console.error("ai mute not as asked, lifting", check);
  await unmuteMember(chat, user);
  return "lifted";
}

/** Gives the member the group's default permissions back. */
export async function unmuteMember(chat: number, user: number): Promise<boolean> {
  const info = await tgQuiet("getChat", { chat_id: chat });
  const permissions = info?.permissions && typeof info.permissions === "object" ? info.permissions : {
    can_send_messages: true,
    can_send_audios: true,
    can_send_documents: true,
    can_send_photos: true,
    can_send_videos: true,
    can_send_video_notes: true,
    can_send_voice_notes: true,
    can_send_polls: true,
    can_send_other_messages: true,
    can_add_web_page_previews: true,
  };
  const r = await tgQuiet("restrictChatMember", {
    chat_id: chat,
    user_id: user,
    permissions,
    use_independent_chat_permissions: true,
  });
  return r === true || !!r;
}

// ─── the whole reaction ──────────────────────────────────────────────────────────────
export interface Offence {
  level: ModLevel;
  reason: string;
}

const firstName = (u: any) => String(u?.first_name || playerName(u) || "دوست").trim().slice(0, 30);

export const warnText = (u: any) => `⚠️ ${firstName(u)} جان، بیا محترمانه گپ بزنیم 🙂 دفعه‌ی بعد ۳۰ ثانیه سکوت می‌گیری.`;
export const muteText = (u: any) => `🤐 ${firstName(u)} جان، ۳۰ ثانیه استراحت… بعدش دوباره با هم گپ می‌زنیم.`;
export const ignoreText = (u: any) => `🤫 ${firstName(u)} جان، ۳۰ ثانیه جوابت رو نمی‌دم؛ بعدش با احترام ادامه بدیم.`;
export const ADMIN_JOKE = "😅 ادمین‌ها رو نمی‌شه ساکت کرد… ولی دلم شکست! بیا با هم مهربون باشیم 🙏";

const LEVEL_FA: Record<ModLevel, string> = { none: "—", mild: "خفیف", medium: "متوسط", severe: "شدید" };

export const unmuteButton = (chat: number, user: number) => ({
  inline_keyboard: [[{ text: "🔓 رفع سکوت", callback_data: `ai:um:${chat}:${user}` }]],
});

/**
 * Reacts to an offence of a member who talked to the bot. `isAdmin` = group / bot admin.
 * Returns what was done (the chat reply is not sent when something was done).
 */
export async function punish(
  m: any,
  o: Offence,
  mode: ModMode | string,
  isAdmin: boolean,
  replyBody: (text: string) => Record<string, unknown>,
): Promise<"none" | "warn" | "mute" | "ignore" | "admin" | "failed"> {
  const chat = Number(m.chat.id), user = Number(m.from.id);
  const name = playerName(m.from);
  const body = String(m.text ?? m.caption ?? "").slice(0, 500);
  const log = (action: string, ignoreSec?: number) =>
    rpc("offense_add", {
      p_chat: chat,
      p_user: user,
      p_name: name,
      p_level: o.level,
      p_reason: o.reason.slice(0, 200),
      p_body: body,
      p_action: action,
      p_ignore_sec: ignoreSec ?? null,
    }).catch(() => null);

  if (o.level === "none" || mode === "off") return "none";
  // Every group message here is an assistant message: a reply to it continues the chat.
  const say = (body: Record<string, unknown>) => sendAssistant(body, 5, "mod", user).catch(() => null);
  if (isAdmin || m.from?.is_bot) {
    await log("admin");
    await say(replyBody(ADMIN_JOKE)).catch(() => null);
    return "admin";
  }
  const prior = Number(await rpc("offense_prior", { p_chat: chat, p_user: user }).catch(() => 0)) || 0;
  const action = decideAction(o.level, prior, mode);
  const rights = await botRights(chat);
  const deleted = o.level === "severe" && rights.delete &&
    (await tgQuiet("deleteMessage", { chat_id: chat, message_id: m.message_id })) === true;
  const tell = (text: string) => say({ ...replyBody(text), reply_parameters: undefined });
  let done: "warn" | "mute" | "ignore" | "admin" | "failed" = "warn";
  if (action === "warn") {
    await log("warn");
    await (deleted ? tell(warnText(m.from)) : say(replyBody(warnText(m.from))));
  } else {
    const r = rights.restrict ? await muteMember(chat, user) : "no_rights";
    if (r === "ok") {
      done = "mute";
      await log("mute");
      await tell(muteText(m.from));
    } else if (r === "admin") {
      done = "admin";
      await log("admin");
      await say(replyBody(ADMIN_JOKE)).catch(() => null);
    } else {
      // No right to mute (or the mute went wrong): ignore the member for 30 s and tell the admins.
      done = r === "no_rights" ? "ignore" : "failed";
      await log(done, IGNORE_SEC);
      await tell(ignoreText(m.from));
      await notifyAdmins(
        r === "no_rights"
          ? `🛡 <b>نتونستم ${esc(name)} رو ساکت کنم</b>: ربات تو گروه دسترسی «Ban users / محدود کردن اعضا» نداره.\n` +
            `فعلاً ۳۰ ثانیه جوابش رو نمی‌دم. برای سکوت واقعی این دسترسی (و «Delete messages») رو به ربات بدید.`
          : `🛡 سکوت ${esc(name)} درست اعمال نشد و برداشته شد؛ ۳۰ ثانیه نادیده گرفته می‌شه.`,
      );
    }
  }
  if (o.level === "severe" && done !== "admin") {
    await notifyAdmins(
      `🛡 <b>تخلف شدید علیه ربات</b>\n👤 ${esc(name)} (<code>${user}</code>)\n` +
        `📌 دلیل: ${esc(o.reason || LEVEL_FA[o.level])}\n💬 «${esc(body.slice(0, 200))}»\n` +
        `اقدام: ${deleted ? "پیام پاک شد · " : ""}${
          done === "mute" ? "۳۰ ثانیه سکوت" : done === "warn" ? "اخطار" : "۳۰ ثانیه نادیده"
        }`,
      done === "mute" ? unmuteButton(chat, user) : undefined,
    );
  }
  return done;
}
