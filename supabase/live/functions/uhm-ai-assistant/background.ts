// Work after the response (EdgeRuntime.waitUntil); inline when the runtime has no such hook (tests).
//
// A failure is told to the bot admins (_shared/alert.ts) with the part's name; with `m` and
// `tell` the member who asked also hears that something went wrong (instead of silence).
import { alertAdmins } from "../_shared/alert.ts";
import { tgQuiet, trackGroup } from "./clients.ts";

export const SORRY_TEXT =
  "😔 یه مشکلی پیش اومد و نتونستم جواب بدم؛ به ادمین خبر دادم. چند دقیقه دیگه دوباره امتحان کن.";

export interface BackgroundOptions {
  /** What the work is («chat», «photo score» …) — the admins read it. */
  part?: string;
  /** The member's message it answers. */
  m?: any;
  /** Tell the member (a reply, deleted after 5 minutes in groups). */
  tell?: boolean;
}

/** Replies the apology to `m` (best effort); true when it went out. */
export async function saySorry(m: any): Promise<boolean> {
  if (!m?.chat?.id) return false;
  const sent = await tgQuiet("sendMessage", {
    chat_id: m.chat.id,
    text: SORRY_TEXT,
    ...(m.message_id ? { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } } : {}),
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
  });
  if (sent) await trackGroup(Number(m.chat.id), sent, 5).catch(() => null);
  return !!sent;
}

export function background(task: () => Promise<unknown>, o: BackgroundOptions = {}): Promise<void> {
  const run = () =>
    task().then(() => undefined, async (e) => {
      console.error("ai background failure", String(e));
      const told = o.tell && o.m ? await saySorry(o.m) : false;
      await alertAdmins("uhm-ai-assistant", { part: o.part || "background", error: e, message: o.m, told });
    });
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) {
    rt.waitUntil(run());
    return Promise.resolve();
  }
  return run();
}
