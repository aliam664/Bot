// Talks to the uhm-panel Edge Function. Every request carries Telegram's signed initData;
// the server checks the signature and that the user is one of the bot's admins.
// "?demo" (outside Telegram) swaps in a fake backend with made-up data for previews.

export const API_URL = "https://ewjvnqlqacljflvjbpbv.supabase.co/functions/v1/uhm-panel";

export const tg = globalThis.Telegram?.WebApp;
export const initData = tg?.initData || "";
export const demo = !initData && new URLSearchParams(location.search).has("demo");

let mock = null;
async function backend() {
  if (!demo) return null;
  if (!mock) mock = await import("./demo.js");
  return mock;
}

export class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** One API call: call("board", { chat, period: "week" }). */
export async function call(op, args = {}) {
  const fake = await backend();
  if (fake) return fake.call(op, args);
  let res;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData },
      body: JSON.stringify({ op, ...args }),
    });
  } catch (_) {
    throw new ApiError("network", 0);
  }
  let body = null;
  try {
    body = await res.json();
  } catch (_) { /* empty */ }
  if (!res.ok || body?.error) throw new ApiError(body?.error || "http_" + res.status, res.status);
  return body?.data;
}

/**
 * Live stream of open games. onData(snapshot) on every change, onState("live" | "retry").
 * The server ends each stream after ~2 minutes; we reconnect right away (and back off on errors).
 * Returns stop().
 */
export function liveStream(onData, onState) {
  let stopped = false;
  let ctrl = null;
  let fails = 0;
  let lastRev = "";

  const run = async () => {
    while (!stopped) {
      const fake = await backend();
      if (fake) {
        onState("live");
        await fake.stream((d) => onData(d), () => stopped);
        continue;
      }
      ctrl = new AbortController();
      try {
        const res = await fetch(API_URL, {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData },
          body: JSON.stringify({ op: "stream", rev: lastRev }),
        });
        if (!res.ok || !res.body) throw new ApiError("http_" + res.status, res.status);
        onState("live");
        fails = 0;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line);
              if (msg.t === "live") {
                lastRev = msg.rev || "";
                onData(msg.data);
              }
            } catch (_) { /* ignore a broken line */ }
          }
        }
      } catch (e) {
        if (stopped) return;
        if (e?.status === 401 || e?.status === 403) {
          onState("denied");
          return;
        }
        fails++;
        onState("retry");
        await sleep(Math.min(8000, 600 * 2 ** Math.min(fails, 4)));
      }
    }
  };
  run();
  return () => {
    stopped = true;
    try {
      ctrl?.abort();
    } catch (_) { /* ignore */ }
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Telegram niceties ────────────────────────────────────────────
export const haptic = {
  tap: () => tg?.HapticFeedback?.impactOccurred?.("light"),
  ok: () => tg?.HapticFeedback?.notificationOccurred?.("success"),
  bad: () => tg?.HapticFeedback?.notificationOccurred?.("error"),
  pick: () => tg?.HapticFeedback?.selectionChanged?.(),
};

/** Native confirm inside Telegram, window.confirm elsewhere. */
export function confirmBox(text) {
  return new Promise((resolve) => {
    if (tg?.showConfirm && tg.isVersionAtLeast?.("6.2")) tg.showConfirm(text, (ok) => resolve(!!ok));
    else resolve(globalThis.confirm(text));
  });
}
