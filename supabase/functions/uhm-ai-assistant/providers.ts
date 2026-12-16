// AI providers: key detection, model discovery + ranking ("classification"), the
// OpenAI-compatible chat call and the classification of errors into cooldowns.
//
// Every provider speaks the OpenAI chat-completions format:
//   gemini      https://generativelanguage.googleapis.com/v1beta/openai/   (Google AI Studio)
//   groq        https://api.groq.com/openai/v1/
//   openrouter  https://openrouter.ai/api/v1/                               (only ":free" models)
//   cloudflare  https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1/   (Workers AI)
//   xkiro       https://api.xkiro.com/v1/                                   (only access_tier "free")
//   orcarouter  https://api.orcarouter.ai/v1/                               (only "-free" routes)
//   llm7        https://api.llm7.io/v1/                                     (only the free "turbo" tier)
import { redact } from "./text.ts";

export type ProviderId = "gemini" | "groq" | "openrouter" | "cloudflare" | "xkiro" | "orcarouter" | "llm7";
export const PROVIDER_IDS: ProviderId[] = ["gemini", "groq", "openrouter", "cloudflare", "xkiro", "orcarouter", "llm7"];

export interface ModelPick {
  model: string;
  /** Lower = preferred. Ranks are global, so slots of different providers interleave. */
  rank: number;
}

interface Pattern {
  re: RegExp;
  rank: number;
  /** How many versions of this pattern to keep (newest first; default 1) — each Gemini model has its own quota. */
  n?: number;
}

/** How much the model may think: `minimal` for a quick chat turn, `low` otherwise. */
export type Effort = "minimal" | "low";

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
  extra(model: string, effort?: Effort): Record<string, unknown>;
  /** Models kept per key (rankModels; default 3). */
  maxModels?: number;
  /**
   * The largest request (estimated prompt + answer tokens) a slot takes; bigger ones skip the
   * provider instead of failing (Groq free: 8K tokens a minute — one big prompt answered 413).
   */
  maxRequestTokens?: number;
  /** Streams report the token usage only when asked (stream_options.include_usage). */
  streamUsage?: boolean;
  /** When a daily quota of this provider resets. */
  dailyReset(now: Date): Date;
  /** Which limit a 429 hits: the model of this key, or the whole key/account. */
  limitScope(daily: boolean, body: string): "model" | "key";
  /** Keeps only the free models of a model list entry (default: all). */
  free?(m: any): boolean;
  /** Models that understand images (OpenAI \`image_url\` parts). Postgres-compatible regex. */
  vision?: RegExp;
  /** A slow provider gets at least this long per call (still inside the question's budget). */
  minTimeoutMs?: number;
  /** Provider-specific meaning of an error, before the generic rules. */
  special?(status: number, body: string, now: Date): Verdict | null;
}

const GEMINI_KEY = /^AIza[0-9A-Za-z_\-]{35}$/;
/** Google's newer API key format (AI Studio). */
const GEMINI_KEY_AQ = /^AQ\.[0-9A-Za-z_\-]{30,160}$/;
const GROQ_KEY = /^gsk_[0-9A-Za-z]{40,64}$/;
const OPENROUTER_KEY = /^sk-or-(?:v1-)?[0-9A-Za-z]{32,128}$/;
const CF_ACCOUNT = /^[0-9a-f]{32}$/i;
const CF_TOKEN = /^[A-Za-z0-9_\-]{30,120}$/;
const XKIRO_KEY = /^sk-xt-[0-9A-Za-z_\-]{16,160}$/;
const ORCA_KEY = /^sk-orca-[0-9A-Za-z_\-]{16,160}$/;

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
    // Every model has its own free quota (per project), so a key keeps up to 10 of them, the
    // quick ones first. Measured 2026-12-15 (a Persian sentence, ~300 tokens): 3.1 / 3.5 flash-lite,
    // 3 flash preview, 3.5 / 3.6 flash answer in 1–4 s with "minimal" thinking; 3.7 / 3.8 flash
    // refuse "minimal" (400) and with "low" often ran out of time; Gemma 4 26B needs ~14 s (and
    // writes its thoughts), 31B is often overloaded (503); Gemini 4 Hydrogen always thinks (with a
    // small max_tokens the answer is empty) — last. 2.5 flash-lite is gone for new keys (404).
    patterns: [
      { re: /^gemini-\d+(?:\.\d+)?-flash-lite(?:-preview(?:-[\d-]+)?)?$/, rank: 10, n: 2 },
      { re: /^gemini-3(?:\.[0-6])?-flash(?:-preview(?:-[\d-]+)?)?$/, rank: 14, n: 3 },
      { re: /^gemini-\d+(?:\.\d+)?-flash(?:-preview(?:-[\d-]+)?)?$/, rank: 19, n: 2 },
      { re: /^gemma-4-31b-it$/, rank: 22 },
      { re: /^gemma-4-[0-9a-z-]+-it$/, rank: 23 },
      { re: /^gemini-\d+-hydrogen(?:-preview(?:-[\d-]+)?)?$/, rank: 25 },
      { re: /^gemma-3-27b-it$/, rank: 28 },
    ],
    maxModels: 10,
    defaults: [{ model: "gemini-3.1-flash-lite", rank: 10 }, { model: "gemma-4-31b-it", rank: 22 }],
    // "none" hung for 20 s on 3.6 / 3.7 flash; a model that refuses "minimal" gets "low" (callChat).
    extra: (m, effort) =>
      /^gemini-2\.5-flash/.test(m)
        ? { reasoning_effort: "none" }
        : /^gemini-3(?:\.[0-6])?-flash/.test(m)
        ? { reasoning_effort: effort || "low" }
        : /^gemini-/.test(m)
        ? { reasoning_effort: "low" }
        : {},
    // Google resets the requests-per-day quota at midnight Pacific time.
    dailyReset: (now) => nextMidnight("America/Los_Angeles", now),
    // Gemini limits are per project and model.
    limitScope: () => "model",
    vision: /^(?:gemini-[0-9]|gemma-4-)/,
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
    defaults: [{ model: "openai/gpt-oss-120b", rank: 12 }, { model: "openai/gpt-oss-20b", rank: 22 }],
    extra: (m) => (/gpt-oss/.test(m) ? { reasoning_effort: "low" } : {}),
    // Free tier (2026-12): 30 requests and 8K tokens a minute, 1000 requests / 200K tokens a day.
    maxRequestTokens: 7000,
    streamUsage: true,
    dailyReset: (now) => nextMidnight("UTC", now),
    // Groq limits are per organization and model.
    limitScope: () => "model",
    vision: /^meta-llama\/llama-4-/,
  },
  openrouter: {
    id: "openrouter",
    title: "OpenRouter",
    emoji: "🌐",
    chatUrl: () => "https://openrouter.ai/api/v1/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://openrouter.ai/api/v1/models",
    verifyUrl: "https://openrouter.ai/api/v1/key",
    // The free list changes often (2026-12: Gemma 4, Nemotron 3 / 3.5, Muse, Flint …). Tool-only
    // and music models never match.
    patterns: [
      { re: /^google\/gemma-4-31b-it:free$/, rank: 30 },
      { re: /^google\/gemini[0-9a-z.\-]*:free$/, rank: 31 },
      { re: /^deepseek\/deepseek-(?:chat|v[0-9])[0-9a-z.\-]*:free$/, rank: 31 },
      { re: /^nvidia\/nemotron-[0-9.]+-ultra[0-9a-z.\-]*:free$/, rank: 32 },
      { re: /^openai\/gpt-oss-120b:free$/, rank: 32 },
      { re: /^nvidia\/nemotron-[0-9.]+-super[0-9a-z.\-]*:free$/, rank: 33 },
      { re: /^google\/gemma-4-[0-9a-z\-]+-it:free$/, rank: 33 },
      { re: /^qwen\/qwen3[0-9a-z.\-]*:free$/, rank: 34 },
      { re: /^(?:z-ai\/glm|moonshotai\/kimi)[0-9a-z.\-]*:free$/, rank: 34 },
      { re: /^meta-llama\/llama-3\.3-70b-instruct:free$/, rank: 35 },
      { re: /^nvidia\/nemotron-[0-9.]+-lightning[0-9a-z.\-]*:free$/, rank: 35 },
    ],
    defaults: [{ model: "google/gemma-4-31b-it:free", rank: 30 }],
    extra: () => ({ reasoning: { effort: "low", exclude: true } }),
    // Free-model daily counters reset at 00:00 UTC.
    dailyReset: (now) => nextMidnight("UTC", now),
    // The free quota (20/min, 50 or 1000/day) belongs to the account; "rate-limited
    // upstream" is one busy model.
    limitScope: (_daily, body) => (/upstream/i.test(body) ? "model" : "key"),
    free: (m) => String(m?.id || "").endsWith(":free"),
    vision: /(?:gemma-4-|nemotron-[0-9.]+-super-vl|nano-omni|^google\/gemini)/,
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
  xkiro: {
    id: "xkiro",
    title: "xKiro",
    emoji: "🟣",
    chatUrl: () => "https://api.xkiro.com/v1/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://api.xkiro.com/v1/models",
    // The model list is public; /v1/usage answers 401 for a bad key.
    verifyUrl: "https://api.xkiro.com/v1/usage",
    patterns: [
      { re: /^qwen\/qwen3\.[0-9]+-max(?:-preview)?:free$/, rank: 36 },
      { re: /^cohere\/command-a-plus$/, rank: 37 },
      { re: /^qwen\/qwen3\.[0-9]+-(?:plus|flash):free$/, rank: 38 },
      { re: /^cohere\/command-a$/, rank: 39 },
    ],
    defaults: [{ model: "cohere/command-a-plus", rank: 37 }],
    extra: () => ({}),
    // Free plan: 5M tokens a day for the account.
    dailyReset: (now) => nextMidnight("UTC", now),
    limitScope: (daily) => (daily ? "key" : "model"),
    free: (m) => m?.access_tier === "free",
    vision:
      /^(?:qwen\/qwen3\.(?:[0-9]+-(?:plus|flash|omni[a-z-]*|vl[a-z-]*)|8-max[a-z-]*):free|cohere\/(?:command-a-(?:plus|vision)|aya-vision))/,
    // Answers may block for a long time (the provider recommends long client timeouts).
    minTimeoutMs: 20_000,
    // A paid model on a free account: 403 "premium model" / "requires a paid account" — the
    // key is fine, only this model is not for us.
    special: (status, body) =>
      status === 403 && /premium|paid|upgrade|subscription|plan/i.test(body)
        ? { outcome: "model_disabled", reason: `model · ${shortError(status, body)}` }
        : null,
  },
  orcarouter: {
    id: "orcarouter",
    title: "OrcaRouter",
    emoji: "🐋",
    chatUrl: () => "https://api.orcarouter.ai/v1/chat/completions",
    token: (s) => s,
    // Needs the key, so it also validates it.
    modelsUrl: () => "https://api.orcarouter.ai/v1/models",
    // Only the "-free" routes (without the suffix the paid model is billed).
    patterns: [
      { re: /^deepseek\/deepseek-v[0-9.]+-flash-free$/, rank: 40 },
      { re: /^z-ai\/glm-[0-9.]+-flash-free$/, rank: 41 },
      { re: /^tencent\/hy[0-9]+(?:-preview)?-free$/, rank: 42 },
      { re: /^orcarouter\/free$/, rank: 43 },
    ],
    defaults: [{ model: "deepseek/deepseek-v4-flash-free", rank: 40 }, { model: "orcarouter/free", rank: 43 }],
    extra: () => ({}),
    // 10 requests a minute / 50 a day per free route, reset at 00:00 UTC.
    dailyReset: (now) => nextMidnight("UTC", now),
    limitScope: () => "model",
    free: (m) => /-free$|^orcarouter\/free$/.test(String(m?.id || "")),
    special: (status, body, now) => {
      // The account owner has to link an established GitHub account first.
      if (/err_free_access_denied/.test(body)) {
        return {
          outcome: "key_cooldown",
          until: nextMidnight("UTC", now).toISOString(),
          reason: `credit · ${shortError(status, body)}`,
        };
      }
      // Prompt too long for the free route: not the slot's fault, try the next one.
      if (/err_free_prompt_cap/.test(body)) {
        return {
          outcome: "error",
          until: new Date(now.getTime() + 15_000).toISOString(),
          reason: `error · ${shortError(status, body)}`,
        };
      }
      return null;
    },
  },
  llm7: {
    id: "llm7",
    title: "LLM7",
    emoji: "7️⃣",
    chatUrl: () => "https://api.llm7.io/v1/chat/completions",
    token: (s) => s,
    modelsUrl: () => "https://api.llm7.io/v1/models",
    patterns: [
      { re: /^gemma4:[0-9]+b$/, rank: 44 },
      { re: /^gpt-oss:[0-9]+b$/, rank: 45 },
      { re: /^mistral-nemo/i, rank: 46 },
    ],
    defaults: [{ model: "gemma4:31b", rank: 44 }, { model: "gpt-oss:20b", rank: 45 }],
    extra: () => ({}),
    // About 100k tokens a day and 60 requests a minute per token.
    dailyReset: (now) => nextMidnight("UTC", now),
    limitScope: (daily) => (daily ? "key" : "model"),
    // The free tier is "turbo"; "pro" / usage-based models are paid.
    free: (m) => m?.tier === "turbo" && m?.usage_based_only !== true && (m?.model_type ?? "chat") === "chat",
    vision: /^gemma4:/,
  },
};

/** One regex for every vision-capable model of every provider (sent to the database). */
export const VISION_MODELS = PROVIDER_IDS.map((p) => PROVIDERS[p].vision?.source).filter(Boolean).join("|");
export const canSee = (p: ProviderId, model: string) => !!PROVIDERS[p]?.vision?.test(model);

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
    const k = find(GEMINI_KEY) || find(GEMINI_KEY_AQ);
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
  if (want("xkiro")) {
    const k = find(XKIRO_KEY);
    if (k) return { provider: "xkiro", secret: k };
  }
  if (want("orcarouter")) {
    const k = find(ORCA_KEY);
    if (k) return { provider: "orcarouter", secret: k };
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
 * Picks the best model(s) of every pattern (newest version first, stable before preview; a
 * pattern's `n` keeps that many versions) and returns the `max` best ranked ones.
 */
export function rankModels(p: Provider, ids: string[], max = p.maxModels ?? 3): ModelPick[] {
  const clean = [...new Set(ids.map((id) => String(id).replace(/^models\//, "")))];
  const picks: ModelPick[] = [];
  for (const { re, rank, n = 1 } of p.patterns) {
    const hits = clean.filter((id) => re.test(id) && !picks.some((x) => x.model === id));
    if (!hits.length) continue;
    hits.sort((a, b) =>
      version(b) - version(a) || Number(/preview/.test(a)) - Number(/preview/.test(b)) || a.localeCompare(b)
    );
    // one model per version (`3.5-flash` before `3.5-flash-preview-09`), newer ones a step later
    const seen = new Set<number>();
    for (const id of hits) {
      if (seen.size >= n) break;
      if (seen.has(version(id))) continue;
      seen.add(version(id));
      picks.push({ model: id, rank: rank + seen.size - 1 });
    }
  }
  return picks.sort((a, b) => a.rank - b.rank).slice(0, max);
}

// ─── HTTP ────────────────────────────────────────────────────────────────────────────
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** A message that may also carry images (only for vision-capable models). */
export interface RichMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface CallResult {
  ok: boolean;
  status: number;
  text: string;
  body: string;
  headers: Headers;
  /** Total tokens of the call when the provider reports them. */
  tokens?: number;
  /** Milliseconds until the first text arrived (streams) or the whole answer (no stream). */
  firstMs?: number;
  /** Stopped by the caller (another slot won the race): not the slot's fault. */
  aborted?: boolean;
}

export interface CallOptions {
  maxTokens: number;
  /** Until the first text (streams) / the whole answer. */
  timeoutMs: number;
  /** Streams: the whole answer may take this long once the text has started (default timeoutMs). */
  totalMs?: number;
  temperature?: number;
  effort?: Effort;
  /** Stream the answer (SSE); `onText` gets the whole text so far after every piece. */
  stream?: boolean;
  onText?: (text: string) => void;
  /** The caller gives up (a race was won by another slot). */
  signal?: AbortSignal;
}

/** Rough token count of a prompt (Persian ≈ 2.5 characters a token, Latin ≈ 4). */
export function estimateTokens(messages: RichMessage[]): number {
  let n = 0;
  for (const m of messages) {
    const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    for (const part of parts as ContentPart[]) {
      if (part.type === "text") {
        const latin = (part.text.match(/[ -~]/g) || []).length;
        n += Math.ceil((part.text.length - latin) / 2.3 + latin / 3.8);
      } else n += 1100; // an image
    }
    n += 4;
  }
  return n;
}

/** Thinking level refused by the model (Gemini Hydrogen: "Thinking level MINIMAL is not supported"). */
const EFFORT_REFUSED = /thinking level|reasoning[_ ]effort|thinking_level|reasoning effort/i;

/**
 * One chat completion. Never throws: network errors / timeouts become status 0. With `stream`
 * the answer is read as server-sent events (a provider that answers plain JSON works too).
 */
export async function callChat(
  p: Provider,
  secret: string,
  model: string,
  messages: RichMessage[],
  opts: CallOptions,
): Promise<CallResult> {
  const r = await callOnce(p, secret, model, messages, opts);
  if (!r.ok && r.status === 400 && opts.effort === "minimal" && EFFORT_REFUSED.test(r.body)) {
    return await callOnce(p, secret, model, messages, { ...opts, effort: "low" });
  }
  return r;
}

async function callOnce(
  p: Provider,
  secret: string,
  model: string,
  messages: RichMessage[],
  opts: CallOptions,
): Promise<CallResult> {
  const started = Date.now();
  const ctl = new AbortController();
  let timedOut = false;
  let timer = setTimeout(() => (timedOut = true, ctl.abort()), opts.timeoutMs);
  const stop = () => ctl.abort();
  if (opts.signal?.aborted) ctl.abort();
  opts.signal?.addEventListener("abort", stop);
  const fail = (status: number, body: string, headers = new Headers()): CallResult => ({
    ok: false,
    status,
    text: "",
    body,
    headers,
  });
  try {
    const res = await fetch(p.chatUrl(secret), {
      method: "POST",
      headers: { Authorization: `Bearer ${p.token(secret)}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: opts.maxTokens,
        temperature: opts.temperature ?? 0.3,
        ...p.extra(model, opts.effort),
        ...(opts.stream ? { stream: true, ...(p.streamUsage ? { stream_options: { include_usage: true } } : {}) } : {}),
      }),
      signal: ctl.signal,
    });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !opts.stream || !res.body || !/event-stream/i.test(type)) {
      const body = await res.text();
      if (!res.ok) return fail(res.status, body, res.headers);
      const done = parseWhole(body, res.headers);
      if (done.ok && done.text) opts.onText?.(done.text);
      return { ...done, firstMs: Date.now() - started };
    }
    // server-sent events: "data: {...}" lines, "data: [DONE]" at the end
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", text = "", tokens = 0, firstMs: number | undefined;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev: any;
        try {
          ev = JSON.parse(data);
        } catch (_) {
          continue;
        }
        if (ev?.error) {
          await reader.cancel().catch(() => null);
          const code = Number(ev.error.code);
          return fail(code >= 400 && code < 600 ? code : 502, JSON.stringify(ev), res.headers);
        }
        const used = Number(ev?.usage?.total_tokens);
        if (Number.isFinite(used) && used > 0) tokens = used;
        const piece = ev?.choices?.[0]?.delta?.content;
        if (typeof piece === "string" && piece) {
          text += piece;
          if (firstMs === undefined) {
            firstMs = Date.now() - started;
            // the answer has started: it may take the rest of the time it was given
            clearTimeout(timer);
            timer = setTimeout(
              () => (timedOut = true, ctl.abort()),
              Math.max(1000, (opts.totalMs ?? opts.timeoutMs) - firstMs),
            );
          }
          opts.onText?.(text);
        }
      }
    }
    return {
      ok: true,
      status: res.status,
      text,
      body: "",
      headers: res.headers,
      ...(tokens > 0 ? { tokens } : {}),
      ...(firstMs !== undefined ? { firstMs } : {}),
    };
  } catch (e) {
    if (opts.signal?.aborted && !timedOut) return { ...fail(0, "aborted"), aborted: true };
    const name = (e as Error)?.name || "";
    return fail(0, timedOut || /Timeout|Abort/i.test(name) ? "timeout" : "network error");
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stop);
  }
}

/** A whole (non-stream) completion body. */
function parseWhole(body: string, headers: Headers): CallResult {
  let data: any;
  try {
    data = JSON.parse(body);
  } catch (_) {
    return { ok: false, status: 502, text: "", body: "invalid json", headers };
  }
  // OpenRouter may answer 200 with an error object.
  if (data?.error) {
    const code = Number(data.error.code);
    return { ok: false, status: code >= 400 && code < 600 ? code : 502, text: "", body: JSON.stringify(data), headers };
  }
  const content = data?.choices?.[0]?.message?.content;
  const tokens = Number(data?.usage?.total_tokens);
  return {
    ok: true,
    status: 200,
    text: typeof content === "string" ? content : "",
    body: "",
    headers,
    ...(Number.isFinite(tokens) && tokens > 0 ? { tokens } : {}),
  };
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
      .filter((m) => !p.free || p.free(m))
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
  const own = p.special?.(status, text, now);
  if (own) return own;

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
