// Telegram Mini App authentication: checks the signed initData string.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
//   secret = HMAC_SHA256(key "WebAppData", bot token)
//   hash   = hex(HMAC_SHA256(key secret, "k=v\n…" of every other field, sorted by key))

export interface PanelUser {
  id: number;
  name: string;
  username: string | null;
}

export type AuthResult = { ok: true; user: PanelUser } | { ok: false; code: "bad_auth" | "expired" };

const enc = new TextEncoder();

async function hmac(key: Uint8Array, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Constant-time string comparison. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Signs fields the way Telegram does (used by tests and the demo tooling). */
export async function signInitData(fields: Record<string, string>, botToken: string): Promise<string> {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const hash = hex(await hmac(secret, check));
  return new URLSearchParams({ ...fields, hash }).toString();
}

/** Validates initData; maxAge in seconds (default 24h). */
export async function verifyInitData(
  raw: string,
  botToken: string,
  maxAge = 86400,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<AuthResult> {
  if (!raw || raw.length > 8192 || !botToken) return { ok: false, code: "bad_auth" };
  const params = new URLSearchParams(raw);
  const hash = params.get("hash") || "";
  if (!/^[a-f0-9]{64}$/.test(hash)) return { ok: false, code: "bad_auth" };
  const pairs: string[] = [];
  for (const [k, v] of params) if (k !== "hash") pairs.push(`${k}=${v}`);
  pairs.sort();
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  if (!same(hex(await hmac(secret, pairs.join("\n"))), hash)) return { ok: false, code: "bad_auth" };

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSec - authDate > maxAge || authDate - nowSec > 300) {
    return { ok: false, code: "expired" };
  }
  let u: any;
  try {
    u = JSON.parse(params.get("user") || "null");
  } catch (_) {
    return { ok: false, code: "bad_auth" };
  }
  if (!u || !Number.isSafeInteger(u.id) || u.id <= 0) return { ok: false, code: "bad_auth" };
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ").trim().slice(0, 120) || "ادمین";
  return { ok: true, user: { id: u.id, name, username: typeof u.username === "string" ? u.username : null } };
}
