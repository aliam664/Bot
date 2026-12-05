// Decides whether an update is for the assistant (called by uhm-group-fun, which
// continues the webhook chain when the answer is {handled:false}):
//   • "ai:*" buttons and admin private messages (/ai, add-key session, pasted keys)
//   • group questions: reply to the bot's message / tag @UHM009_BOT
// Group questions are answered in the background (EdgeRuntime.waitUntil) so the chain
// is not held up by the AI provider.
import { isGroupChat } from "../_shared/chat.ts";
import { answerCallback } from "./clients.ts";
import { handleAdminMessage, handleCallback } from "./admin.ts";
import { answerGroup, groupTrigger } from "./group.ts";

/** Runs a task after the response when the runtime supports it, inline otherwise (tests). */
export function background(task: () => Promise<unknown>): Promise<void> {
  const run = () => task().then(() => undefined, (e) => console.error("ai background failure", String(e)));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) {
    rt.waitUntil(run());
    return Promise.resolve();
  }
  return run();
}

export async function handleUpdate(u: any): Promise<boolean> {
  const q = u?.callback_query;
  const m = u?.message;

  if (typeof q?.data === "string" && q.data.startsWith("ai:")) {
    try {
      await handleCallback(q);
    } catch (e) {
      console.error("ai callback failure", String(e));
      await answerCallback(q, "خطا؛ دوباره امتحان کن.");
    }
    return true;
  }

  if (m?.chat?.type === "private") {
    try {
      return await handleAdminMessage(m);
    } catch (e) {
      // The message was already claimed (it may hold a key): never let it travel on.
      console.error("ai admin failure", String(e));
      return true;
    }
  }

  if (isGroupChat(m?.chat)) {
    const t = groupTrigger(m);
    if (!t) return false;
    await background(() => answerGroup(m, t.question));
    return true;
  }
  return false;
}
