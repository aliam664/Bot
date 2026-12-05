// Routes one update: Wordle traffic is handled here, everything else is forwarded.
import { isGroupChat } from "../_shared/chat.ts";
import { acAppeal, acCallback, acCommand, acViaBot, guessCandidate, parseAcCommand } from "./anticheat.ts";
import { wdCallback } from "./callbacks.ts";
import { quiet } from "./clients.ts";
import { wordleCommand } from "./commands.ts";
import { forward } from "./forward.ts";
import { onGuess } from "./guess.ts";
import { guideCommand } from "./guide.ts";
import { parseGroupCommand } from "./parse.ts";
import { privateStart, privateText } from "./private_word.ts";

export const OK = () => new Response("ok");
export async function handleUpdate(u: any, raw: string, hdr: string): Promise<Response> {
  const q = u?.callback_query;
  if (q) {
    if (String(q.data || "").startsWith("wd:ac:")) {
      await quiet(acCallback(q), "ac callback");
      return OK();
    }
    if (String(q.data || "").startsWith("wd:")) {
      await quiet(wdCallback(q), "wd callback");
      return OK();
    }
    return await forward(raw, hdr);
  }
  const m = u?.message;
  const text = typeof m?.text === "string" ? m.text : "";
  // inline-bot messages in groups: still forwarded, but checked for "word sent via a bot"
  if (m?.via_bot && text && isGroupChat(m.chat) && m.from?.id && Number.isSafeInteger(m?.message_id)) {
    const fwd = forward(raw, hdr);
    await quiet(acViaBot(m, text), "ac viabot");
    return await fwd;
  }
  const human = m?.from?.id && !m.from.is_bot && !m.via_bot && Number.isSafeInteger(m?.message_id);
  if (!human || !text) return await forward(raw, hdr);

  if (isGroupChat(m.chat)) {
    if (m.forward_origin || m.forward_date) return await forward(raw, hdr);
    const ac = parseAcCommand(text);
    if (ac) {
      await quiet(acCommand(m, ac), "ac command");
      return OK();
    }
    const c = parseGroupCommand(text);
    if (c?.kind === "wordle") {
      await quiet(wordleCommand(m, c.p), "wordle command");
      return OK();
    }
    if (c?.kind === "guide") {
      await quiet(guideCommand(m, c.pin), "guide command");
      return OK();
    }
    const cand = guessCandidate(m, text);
    if (cand) {
      const fwd = forward(raw, hdr);
      const used = await quiet(onGuess(m, cand.word, cand.flags), "guess");
      const fr = await fwd;
      return used ? OK() : fr;
    }
    return await forward(raw, hdr);
  }
  if (m.chat?.type === "private") {
    const st = text.trim().match(/^\/start(?:@UHM009_BOT)?\s+wd_([a-f0-9]{6,32})$/i);
    if (st) {
      await quiet(privateStart(m, st[1]), "pm start");
      return OK();
    }
    if (/^\s*اعتراض/.test(text) && text.length <= 600) {
      if (await quiet(acAppeal(m, text), "appeal")) return OK();
    }
    if (!text.startsWith("/") && text.length <= 200) {
      const used = await quiet(privateText(m), "pm text");
      if (used) return OK();
    }
  }
  return await forward(raw, hdr);
}
