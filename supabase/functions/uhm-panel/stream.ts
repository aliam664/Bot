// Live games as an NDJSON stream: one line {"t":"live","rev","data"} whenever the snapshot changes,
// a {"t":"ping"} every ~15s, and the stream ends after ~2 minutes (the client reconnects).
import { rpc } from "./clients.ts";

export const STREAM_TICK_MS = 800;
export const STREAM_LIFETIME_MS = 120_000;
const PING_EVERY_MS = 15_000;

/** Short stable fingerprint of a snapshot (FNV-1a, 32 bit). */
export function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + s.length.toString(36);
}

export function liveStream(
  lastRev: string,
  headers: Record<string, string>,
  load: () => Promise<unknown> = () => rpc("live", { p_chat: null }),
  timing: { tickMs?: number; lifetimeMs?: number } = {},
): Response {
  const tickMs = timing.tickMs ?? STREAM_TICK_MS;
  const lifetimeMs = timing.lifetimeMs ?? STREAM_LIFETIME_MS;
  const enc = new TextEncoder();
  let stopped = false;
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const started = Date.now();
      let rev = String(lastRev || "");
      let lastSend = 0;
      let fails = 0;
      const push = (obj: unknown) => {
        ctrl.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
        lastSend = Date.now();
      };
      try {
        push({ t: "hello" });
        while (!stopped && Date.now() - started < lifetimeMs) {
          try {
            const data = await load();
            const json = JSON.stringify(data);
            const r = fingerprint(json);
            fails = 0;
            if (r !== rev) {
              rev = r;
              ctrl.enqueue(enc.encode(`{"t":"live","rev":"${r}","data":${json}}\n`));
              lastSend = Date.now();
            } else if (Date.now() - lastSend > PING_EVERY_MS) push({ t: "ping" });
          } catch (e) {
            if (++fails >= 5) throw e;
          }
          await new Promise((res) => setTimeout(res, tickMs));
        }
      } catch (e) {
        console.error("panel stream stopped", String(e));
      } finally {
        stopped = true;
        try {
          ctrl.close();
        } catch (_) { /* already closed */ }
      }
    },
    cancel() {
      stopped = true;
    },
  });
  return new Response(body, {
    headers: { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
