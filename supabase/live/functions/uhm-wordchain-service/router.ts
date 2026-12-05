// Routes one Telegram update forwarded by uhm-admin-dashboard.
// Returns { handled } so the dashboard knows whether to continue the chain.
import { isGroupChat } from "../_shared/chat.ts";
import { showMedals } from "./medals.ts";
import { handleChainCommand, handlePlay, handleRaceCallback } from "./race/race.ts";
import { isCommand } from "./util.ts";

export async function handleUpdate(u: any): Promise<{ handled: boolean }> {
  const m = u.message;

  if (u.callback_query?.data?.startsWith("ad:race:")) {
    await handleRaceCallback(u.callback_query);
    return { handled: true };
  }

  if (!isGroupChat(m?.chat) || !m.from?.id || m.from.is_bot || !Number.isSafeInteger(m.message_id)) {
    return { handled: false };
  }
  if (isCommand(m.text, "chain")) {
    await handleChainCommand(m);
    return { handled: true };
  }
  if (isCommand(m.text, "medals")) {
    await showMedals(m);
    return { handled: true };
  }
  // A word for the running race / legacy chain ("بات <word>" or a reply to the bot).
  if (await handlePlay(m)) return { handled: true };
  return { handled: false };
}
