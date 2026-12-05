// Cron job (uhm-ai-assistant-tick, only when uhm_ai_has_work()):
//   • a provider slot is free again → tag the people on the wait list in their groups;
//   • the knowledge base is due (interval passed, assistant idle) → learn from the group's
//     recent conversations, after the response (the run can take a minute or two);
//   • new / edited cards without an embedding → make them (semantic search).
import { background } from "./background.ts";
import { rpc, sendGroup } from "./clients.ts";
import { runKnowledge } from "./kb_learn.ts";
import { embedPendingCards } from "./embed.ts";
import { NOTICE_KEEP_MIN, TAGS_PER_MESSAGE } from "./config.ts";
import { esc } from "./text.ts";

export function backText(users: { user_id: number; name: string }[]) {
  const tags = users.map((u) => `<a href="tg://user?id=${Number(u.user_id)}">${esc(u.name)}</a>`).join("، ");
  return `🔔 <b>دستیار ربات دوباره در دسترسه!</b>\n${tags}\n\n` +
    `الان قابلیت پاسخ‌گویی هست؛ می‌خواید سوالتون رو بپرسید؟ کافیه روی همین پیام ریپلای کنید 👇`;
}

export async function runJob() {
  const waiting = await notifyWaiting();
  let knowledge = false;
  const learn = await rpc("kb_is_due").catch(() => false);
  const vectors = await rpc("kb_emb_due").catch(() => false);
  if (learn || vectors) {
    knowledge = !!learn;
    await background(async () => {
      if (learn) await runKnowledge();
      if (learn || vectors) await embedPendingCards(); // also the cards this run has just made
    });
  }
  return { ...waiting, knowledge, embeddings: !!vectors };
}

async function notifyWaiting() {
  const r = await rpc("wait_take", { p_max: 200 });
  if (!r?.available) return { notified: 0, messages: 0 };
  const groups = new Map<string, any[]>();
  for (const it of r.items || []) {
    const k = `${it.chat_id}:${it.thread_id || ""}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  let notified = 0, messages = 0;
  for (const items of groups.values()) {
    for (let i = 0; i < items.length; i += TAGS_PER_MESSAGE) {
      const part = items.slice(i, i + TAGS_PER_MESSAGE);
      try {
        await sendGroup({
          chat_id: part[0].chat_id,
          text: backText(part),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...(part[0].thread_id ? { message_thread_id: part[0].thread_id } : {}),
        }, NOTICE_KEEP_MIN);
        notified += part.length;
        messages++;
      } catch (_) { /* bot removed from the group etc. — logged by the client */ }
    }
  }
  return { notified, messages };
}
