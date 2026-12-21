// Pass an update unchanged (same raw body and secret) to uhm-group-fun.
// uhm-group-fun answers 500 after telling the admins itself; a timeout, a boot error, a worker
// limit or no connection at all is told from here (_shared/alert.ts).
import { reportDownstream } from "../_shared/alert.ts";
import { FUN_URL } from "./config.ts";

const updateOf = (raw: string) => {
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
};

export async function forward(raw: string, hdr: string) {
  try {
    const r = await fetch(FUN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-telegram-bot-api-secret-token": hdr },
      body: raw,
    });
    const body = await r.text();
    if (r.status >= 500) {
      await reportDownstream("uhm-wordle", "uhm-group-fun", { status: r.status }, { update: updateOf(raw) });
    }
    return new Response(body, { status: r.status });
  } catch (e) {
    console.error("forward failed", String(e));
    await reportDownstream("uhm-wordle", "uhm-group-fun", { error: e }, { update: updateOf(raw) });
    return new Response("Error", { status: 500 });
  }
}
