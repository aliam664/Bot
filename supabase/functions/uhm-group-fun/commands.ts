// Registers the group command menu (setMyCommands) once per cold start.
import { tg } from "./clients.ts";
import { GROUP_COMMANDS } from "./config.ts";

let commandsSynced = false;
export async function ensureCommands() {
  if (commandsSynced) return;
  commandsSynced = true;
  try {
    const scope = { type: "all_group_chats" };
    const existing = await tg("getMyCommands", { scope }, { skipCleanup: true });
    const names = Array.isArray(existing) ? existing.map((c: any) => c.command) : [];
    if (!names.includes("duel") || !names.includes("guide") || !names.includes("daily") || !names.includes("iq")) {
      await tg("setMyCommands", { scope, commands: GROUP_COMMANDS }, { skipCleanup: true });
    }
  } catch (_) {
    console.error("command sync skipped");
  }
}
