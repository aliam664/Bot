// AI providers: key detection, model discovery + ranking ("classification"), the
// OpenAI-compatible chat call and the classification of errors into cooldowns.
//
// Every provider speaks the OpenAI chat-completions format:
//   gemini      https://generativelanguage.googleapis.com/v1beta/openai/   (Google AI Studio)
//   groq        https://api.groq.com/openai/v1/
//   openrouter  https://openrouter.ai/api/v1/                               (only ":free" models)
//   cloudflare  https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1/   (Workers AI)
import { redact } from "./text.ts";

export type ProviderId = "gemini" | "groq" | "openrouter" | "cloudflare";
export const PROVIDER_IDS: ProviderId[] = ["gemini", "groq", "openrouter", "cloudflare"];

export interface ModelPick {
  model: string;
  /** Lower = preferred. Ranks are global, so slots of different providers interleave. */
  rank: number;
}

interface Pattern {
  re: RegExp;
  rank: number;
}

export interface Provider {
  id: ProviderId;
  title: string;
  emoji: string;
  chatUrl(secret: string): string;
  token(secret: string): string;
  /** Model list endpoint (OpenAI format) or null when the provider has none we can use. */
  modelsUrl: ((secret: string) => string) | null;
  /** Endpoint that answers 401 for a bad key (when the model list is public). */
  verifyUrl?: string;
  patterns: Pattern[];
  /** Used when the model list cannot be fetched. */
  defaults: ModelPick[];
  /** Extra request fields for a model (e.g. low reasoning effort for speed). */
  extra(model: string): Record<string, unknown>;
  /** When a daily quota of this provider resets. */
  dailyReset(now: Date): Date;
  /** Which limit a 429 hits: the model of this key, or the whole key/account. */
  limitScope(daily: boolean, body: string): "model" | "key";
}

const GEMINI_KEY = /^AIza[0-9A-Za-z_\-]{35}$/;
const GROQ_KEY = /^gsk_[0-9A-Za-z]{40,64}$/;
const OPENROUTER_KEY = /^sk-or-(?:v1-)?[0-9A-Za-z]{32,128}$/;
const CF_ACCOUNT = /^[0-9a-f]{32}$/i;
const CF_TOKEN = /^[A-Za-z0-9_\-]{30,120}$/;

/** Next local midnight in a time zone (+1 minute margin). */
export function nextMidnight(timeZone: string, now: Date): Date {
  const [h, m, s] = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(now).split(":").map(Number);
  return new Date(now.getTime() + (86_400 - (h * 3600 + m * 60 + s)) * 1000 + 60_000);
}

const VERSION = /(\d+(?:\.\d+)?)/;
const version = (id: string) => Number(id.match(VERSION)?.[1] || 0);

export const PROVIDERS: Record<ProviderId, Provider> = {
  gemini: {
    id: "gemini",
    title: "Google Gemini",
    emoji: "🔷",
    chatUrl: () => "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://generativelanguage.googleapis.com/v1beta/openai/models",
    patterns: [
      { re: /^gemini-\d+(?:\.\d+)?-flash-lite(?:-preview(?:-[\d-]+)?)?$/, rank: 10 },
      { re: /^gemini-\d+(?:\.\d+)?-flash(?:-preview(?:-[\d-]+)?)?$/, rank: 15 },
      { re: /^gemma-4-31b-it$/, rank: 20 },
      { re: /^gemma-4-[0-9a-z-]+-it$/, rank: 21 },
      { re: /^gemma-3-27b-it$/, rank: 28 },
    ],
    defaults: [{ model: "gemini-2.5-flash-lite", rank: 10 }, { model: "gemma-3-27b-it", rank: 28 }],
    extra: (m) =>
      /^gemini-2\.5-flash/.test(m)
        ? { reasoning_effort: "none" }
        : /^gemini-[3-9]/.test(m)
        ? { reasoning_effort: "low" }
        : {},
    // Google resets the requests-per-day quota at midnight Pacific time.
    dailyReset: (now) => nextMidnight("America/Los_Angeles", now),
    // Gemini limits are per project and model.
    limitScope: () => "model",
  },
  groq: {
    id: "groq",
    title: "Groq",
    emoji: "⚡",
    chatUrl: () => "https://api.groq.com/openai/v1/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://api.groq.com/openai/v1/models",
    patterns: [
      { re: /^openai\/gpt-oss-120b$/, rank: 12 },
      { re: /^moonshotai\/kimi-k2[0-9a-z.\-]*$/, rank: 17 },
      { re: /^llama-3\.3-70b-versatile$/, rank: 18 },
      { re: /^qwen\/qwen3[0-9a-z.\-]*$/, rank: 19 },
      { re: /^openai\/gpt-oss-20b$/, rank: 22 },
      { re: /^meta-llama\/llama-4-(?:maverick|scout)[0-9a-z.\-]*$/, rank: 23 },
    ],
    defaults: [{ model: "openai/gpt-oss-120b", rank: 12 }, { model: "llama-3.3-70b-versatile", rank: 18 }],
    extra: (m) => (/gpt-oss/.test(m) ? { reasoning_effort: "low" } : {}),
    dailyReset: (now) => nextMidnight("UTC", now),
    // Groq limits are per organization and model.
    limitScope: () => "model",
  },
  openrouter: {
    id: "openrouter",
    title: "OpenRouter",
    emoji: "🌐",
    chatUrl: () => "https://openrouter.ai/api/v1/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://openrouter.ai/api/v1/models",
    verifyUrl: "https://openrouter.ai/api/v1/key",
    patterns: [
      { re: /^google\/gemini[0-9a-z.\-]*:free$/, rank: 30 },
      { re: /^deepseek\/deepseek-(?:chat|v3)[0-9a-z.\-]*:free$/, rank: 31 },
      { re: /^openai\/gpt-oss-120b:free$/, rank: 32 },
      { re: /^meta-llama\/llama-3\.3-70b-instruct:free$/, rank: 33 },
      { re: /^qwen\/qwen3[0-9a-z.\-]*:free$/, rank: 34 },
      { re: /^(?:z-ai\/glm|moonshotai\/kimi)[0-9a-z.\-]*:free$/, rank: 35 },
    ],
    defaults: [{ model: "meta-llama/llama-3.3-70b-instruct:free", rank: 33 }],
    extra: () => ({ reasoning: { effort: "low", exclude: true } }),
    // Free-model daily counters reset at 00:00 UTC.
    dailyReset: (now) => nextMidnight("UTC", now),
    // The free quota (20/min, 50 or 1000/day) belongs to the account; "rate-limited
    // upstream" is one busy model.
    limitScope: (_daily, body) => (/upstream/i.test(body) ? "model" : "key"),
  },
  cloudflare: {
    id: "cloudflare",
    title: "Cloudflare Workers AI",
    emoji: "🟠",
    chatUrl: (s) => `https://api.cloudflare.com/client/v4/accounts/${s.split(":")[0]}/ai/v1/chat/completions`,
    token: (s) => s.slice(s.indexOf(":") + 1),
    modelsUrl: null,
    patterns: [],
    defaults: [
      { model: "@cf/openai/gpt-oss-120b", rank: 25 },
      { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", rank: 27 },
      { model: "@cf/openai/gpt-oss-20b", rank: 29 },
    ],
    extra: () => ({}),
    // 10,000 free neurons per day, reset at 00:00 UTC, shared by the whole account.
    dailyReset: (now) => nextMidnight("UTC", now),
    limitScope: (daily) => (daily ? "key" : "model"),
  },
};

// ─── key detection ───────────────────────────────────────────────────────────────────
export interface DetectedKey {
  provider: ProviderId;
  /** For Cloudflare "accountId:token". */
  secret: string;
}

/**
 * Finds a provider key in a pasted message. With `forced` the provider is known and any
 * single plausible token is accepted (new key formats); Cloudflare always needs the
 * 32-character account id plus the API token.
 */
export function detectKey(text: string, forced?: ProviderId | null): DetectedKey | null {
  const tokens = String(text || "")
    .split(/[\s,;|]+/)
    .map((w) => w.replace(/^[`'"«<]+|[`'"»>.]+$/g, ""))
    .flatMap((w) => (/^[0-9a-f]{32}:/i.test(w) ? w.split(":") : [w]))
    .filter(Boolean);
  const find = (re: RegExp) => tokens.find((t) => re.test(t));
  const want = (p: ProviderId) => !forced || forced === p;

  if (want("gemini")) {
    const k = find(GEMINI_KEY);
    if (k) return { provider: "gemini", secret: k };
  }
  if (want("groq")) {
    const k = find(GROQ_KEY);
    if (k) return { provider: "groq", secret: k };
  }
  if (want("openrouter")) {
    const k = find(OPENROUTER_KEY);
    if (k) return { provider: "openrouter", secret: k };
  }
  if (want("cloudflare")) {
    const account = find(CF_ACCOUNT);
    const token = tokens.find((t) => t !== account && CF_TOKEN.test(t) && !CF_ACCOUNT.test(t));
    if (account && token) return { provider: "cloudflare", secret: `${account.toLowerCase()}:${token}` };
  }
  if (
    forced && forced !== "cloudflare" && tokens.length === 1 && /^[\x21-\x7e]{20,200}$/.test(tokens[0]) &&
    !detectKey(text) // clearly another provider's key
  ) {
    return { provider: forced, secret: tokens[0] };
  }
  return null;
}

// ─── model ranking ───────────────────────────────────────────────────────────────────
/**
 * Picks the best model of every pattern (newest version first, stable before preview)
 * and returns the `max` best ranked ones.
 */
export function rankModels(p: Provider, ids: string[], max = 3): ModelPick[] {
  const clean = [...new Set(ids.map((id) => String(id).replace(/^models\//, "")))];
  const picks: ModelPick[] = [];
  for (const { re, rank } of p.patterns) {
    const hits = clean.filter((id) => re.test(id) && !picks.some((x) => x.model === id));
    if (!hits.length) continue;
    hits.sort((a, b) =>
      version(b) - version(a) || Number(/preview/.test(a)) - Number(/preview/.test(b)) || a.localeCompare(b)
    );
    picks.push({ model: hits[0], rank });
  }
  return picks.sort((a, b) => a.rank - b.rank).slice(0, max);
}

// ─── HTTP ────────────────────────────────────────────────────────────────────────────
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CallResult {
  ok: boolean;
  status: number;
  text: string;
  body: string;
  headers: Headers;
  /** Total tokens of the call when the provider reports them. */
  tokens?: number;
}

/** One chat completion. Never throws: network errors / timeouts become status 0. */
export async function callChat(
  p: Provider,
  secret: string,
  model: string,
  messages: ChatMessage[],
  opts: { maxTokens: number; timeoutMs: number; temperature?: number },
): Promise<CallResult> {
  try {
    const res = await fetch(p.chatUrl(secret), {
      method: "POST",
      headers: { Authorization: `Bearer ${p.token(secret)}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: opts.maxTokens,
        temperature: opts.temperature ?? 0.3,
        ...p.extra(model),
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, status: res.status, text: "", body, headers: res.headers };
    let data: any;
    try {
      data = JSON.parse(body);
    } catch (_) {
      return { ok: false, status: 502, text: "", body: "invalid json", headers: res.headers };
    }
    // OpenRouter may answer 200 with an error object.
    if (data?.error) {
      const code = Number(data.error.code);
      return {
        ok: false,
        status: code >= 400 && code < 600 ? code : 502,
        text: "",
        body: JSON.stringify(data),
        headers: res.headers,
      };
    }
    const content = data?.choices?.[0]?.message?.content;
    const tokens = Number(data?.usage?.total_tokens);
    return {
      ok: true,
      status: res.status,
      text: typeof content === "string" ? content : "",
      body: "",
      headers: res.headers,
      ...(Number.isFinite(tokens) && tokens > 0 ? { tokens } : {}),
    };
  } catch (e) {
    const name = (e as Error)?.name || "";
    return {
      ok: false,
      status: 0,
      text: "",
      body: /Timeout|Abort/i.test(name) ? "timeout" : "network error",
      headers: new Headers(),
    };
  }
}

export type ListResult =
  | { status: "ok"; models: string[] }
  | { status: "invalid"; reason: string }
  | { status: "unknown"; reason: string };

/** Lists the models of a key (also the cheapest way to validate it). */
export async function listModels(p: Provider, secret: string, timeoutMs = 8000): Promise<ListResult> {
  try {
    if (p.verifyUrl) {
      const v = await fetch(p.verifyUrl, {
        headers: { Authorization: `Bearer ${p.token(secret)}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const vb = await v.text();
      if (v.status === 401 || v.status === 403) return { status: "invalid", reason: shortError(v.status, vb, secret) };
    }
    if (!p.modelsUrl) return { status: "unknown", reason: "no model list" };
    const res = await fetch(p.modelsUrl(secret), {
      headers: { Authorization: `Bearer ${p.token(secret)}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.text();
    if (!res.ok) {
      const v = classify(p, res.status, res.headers, body);
      return v.outcome === "invalid"
        ? { status: "invalid", reason: v.reason }
        : { status: "unknown", reason: shortError(res.status, body, secret) };
    }
    const data = JSON.parse(body);
    const list: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const ids = list
      .filter((m) => p.id !== "openrouter" || (String(m?.id || "").endsWith(":free")))
      .map((m) => String(m?.id || m?.name || ""))
      .filter(Boolean);
    return { status: "ok", models: ids };
  } catch (e) {
    return { status: "unknown", reason: String((e as Error)?.name || "error") };
  }
}

// ─── error classification ────────────────────────────────────────────────────────────
export type Outcome = "ok" | "model_cooldown" | "key_cooldown" | "model_disabled" | "invalid" | "error";

export interface Verdict {
  outcome: Outcome;
  until?: string;
  /** "<kind> · <status> <message>", kind ∈ daily | rate | credit | model | auth | error */
  reason: string;
}

/** The human message inside a provider error body. */
export function errorMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    const e = Array.isArray(j) ? j[0]?.error : j?.error;
    const msg = typeof e === "string" ? e : e?.message || j?.errors?.[0]?.message || j?.message || "";
    if (msg) return String(msg);
  } catch (_) { /* not JSON */ }
  return String(body || "");
}

export const shortError = (status: number, body: string, secret = "") =>
  redact(`${status} ${errorMessage(body)}`.replace(/\s+/g, " "), secret).slice(0, 160);

/** "2m59.56s" / "37s" / "1h2m" / "450ms" → milliseconds. */
export function parseDuration(s: string): number | null {
  const m = String(s || "").trim().match(
    /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/,
  );
  if (!m || !m.slice(1).some(Boolean)) return null;
  const [h, min, sec, ms] = m.slice(1).map((x) => Number(x || 0));
  return Math.round(((h * 60 + min) * 60 + sec) * 1000 + ms);
}

/** Wait hint of a 429: Retry-After, Gemini retryDelay, Groq "try again in", OpenRouter reset. */
export function retryAfterMs(headers: Headers, body: string, now: Date): number | null {
  const ra = headers.get("retry-after");
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra.trim())) return Number(ra) * 1000;
    const t = Date.parse(ra);
    if (!isNaN(t)) return t - now.getTime();
  }
  const delay = body.match(/"retryDelay"\s*:\s*"([\d.]+s)"/);
  if (delay) return parseDuration(delay[1]);
  const again = body.match(/try again in\s+((?:\d+(?:\.\d+)?(?:h|ms|m|s))+)/i);
  if (again) return parseDuration(again[1]);
  const reset = body.match(/X-RateLimit-Reset\\?"?\s*:\s*\\?"?(\d{13})/i) || [];
  if (reset[1]) return Number(reset[1]) - now.getTime();
  return null;
}

const DAILY = /per.?day|PerDay|daily|\bRPD\b|\bTPD\b|requests per day|tokens per day|free-models-per-day|neurons/i;
const AUTH =
  /API[_ ]?KEY[_ ]?(?:INVALID|NOT[_ ]VALID)|api key not valid|invalid[_ ]api[_ ]key|incorrect api key|invalid authentication|authentication error|unauthorized|no auth credentials/i;
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Decides what a failed call means for the slot. */
export function classify(p: Provider, status: number, headers: Headers, body: string, now = new Date()): Verdict {
  const text = String(body || "").slice(0, 4000);
  const msg = shortError(status, text);
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();

  const rateLimited = status === 429 || /RESOURCE_EXHAUSTED/.test(text);
  if (rateLimited) {
    const daily = DAILY.test(text);
    const hint = retryAfterMs(headers, text, now);
    let until: string;
    if (daily && p.id !== "groq") until = p.dailyReset(now).toISOString(); // Groq windows are rolling
    else if (hint !== null && hint > 0) until = at(clamp(hint, 15 * SEC, 24 * HOUR));
    else until = daily ? p.dailyReset(now).toISOString() : at(MIN);
    return {
      outcome: p.limitScope(daily, text) === "key" ? "key_cooldown" : "model_cooldown",
      until,
      reason: `${daily ? "daily" : "rate"} · ${msg}`,
    };
  }
  if (status === 402) {
    return { outcome: "key_cooldown", until: p.dailyReset(now).toISOString(), reason: `credit · ${msg}` };
  }
  const moderation = p.id === "openrouter" && /moderation|flagged/i.test(text);
  if (!moderation && (status === 401 || status === 403 || (status >= 400 && status < 500 && AUTH.test(text)))) {
    return { outcome: "invalid", reason: `auth · ${msg}` };
  }
  if (status === 404 || (status === 400 && /not found|decommission|does not exist|no endpoints found/i.test(text))) {
    return { outcome: "model_disabled", reason: `model · ${msg}` };
  }
  if (status === 0 || status >= 500) return { outcome: "error", until: at(2 * MIN), reason: `error · ${msg}` };
  return { outcome: "error", until: at(10 * MIN), reason: `error · ${msg}` };
}
