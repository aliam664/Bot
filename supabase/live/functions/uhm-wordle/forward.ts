// Pass an update unchanged (same raw body and secret) to uhm-group-fun.
import { FUN_URL } from "./config.ts";

export async function forward(raw: string, hdr: string) {
  try {
    const r = await fetch(FUN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-telegram-bot-api-secret-token": hdr },
      body: raw,
    });
    return new Response(await r.text(), { status: r.status });
  } catch (e) {
    console.error("forward failed", String(e));
    return new Response("Error", { status: 500 });
  }
}
