// "My word" private flow: a player sends a secret word in private chat for the group.
import { playerName } from "../_shared/text.ts";
import { HTML, quiet, rpc, tg } from "./clients.ts";
import { newRound } from "./game.ts";
import { esc, Z } from "./text.ts";

// private "my word" flow
export async function privateStart(m: any, token: string) {
  const r = await rpc("uhm_wd_custom_claim", { p_token: token, p_user: m.from.id });
  const t = r?.ok
    ? Z`🤫 <b>کلمه~ی مخفی~ت رو بفرست</b>\nیه کلمه~ی فارسی ۳ تا ۹ حرفی (از واژه~نامه). اگه خواستی بعد از خط تیره یه راهنما هم بذار:\n<code>پروانه - حشره~ی رنگی</code>\n\nراهنما از نیمه~ی بازی به گروه نشون داده می~شه.`
    : r?.error === "not_yours"
    ? Z`این لینک مال کس دیگه~ست 🙂 برای خودت تو گروه بنویس «کلمه~ی من».`
    : Z`این لینک منقضی شده. دوباره تو گروه بنویس «کلمه~ی من».`;
  await quiet(tg("sendMessage", { chat_id: m.chat.id, text: t, ...HTML }), "pm");
}
export async function privateText(m: any) {
  const r = await rpc("uhm_wd_custom_submit", { p_user: m.from.id, p_name: playerName(m.from), p_text: m.text });
  const st = r?.status;
  if (!st || st === "none") return false;
  const msgs: Record<string, string> = {
    bad_format: Z`فقط یه کلمه~ی فارسی ۳ تا ۹ حرفی بفرست (راهنما اختیاریه):\n<code>پروانه - حشره~ی رنگی</code>`,
    stop: Z`این کلمه مجاز نیست؛ یه کلمه~ی دیگه بفرست.`,
    not_in_dict: Z`این کلمه تو واژه~نامه~ی ربات نیست؛ یه کلمه~ی رایج~تر بفرست تا گروه بتونه حدسش بزنه.`,
    busy: Z`الان تو گروه یه بازی دیگه در جریانه 😕 بعد از تموم شدنش دوباره «کلمه~ی من» رو بزن.`,
  };
  if (st === "started" && r.round) {
    const id = await newRound(r.round);
    await quiet(tg("sendMessage", {
      chat_id: m.chat.id,
      ...HTML,
      text: id
        ? Z`✅ بازی با کلمه~ی «${
          esc(r.round.answers?.[0] ?? "")
        }» تو گروه شروع شد! ببینیم می~تونن حدس بزنن 😈\nخودت حدس نزن 😉 اگه نتونن، +۵ امتیاز می~گیری.`
        : Z`⚠️ نتونستم صفحه~ی بازی رو تو گروه بفرستم. دوباره امتحان کن.`,
    }));
    return true;
  }
  await quiet(tg("sendMessage", { chat_id: m.chat.id, text: msgs[st] || msgs.bad_format, ...HTML }));
  return true;
}
