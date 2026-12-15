// The key pool: asks the best free slot, rotates past slots that hit a limit or fail,
// and records every outcome so a resting slot is skipped until its limit resets.
import { notifyAdmins, rpc } from "./clients.ts";
import { ASK_BUDGET_MS, CALL_TIMEOUT_MS, MAX_ANSWER_CHARS, MAX_ATTEMPTS } from "./config.ts";
import { buildMessages } from "./knowledge.ts";
import {
  callChat,
  canSee,
  type ChatMessage,
  classify,
  listModels,
  type ModelPick,
  type Outcome,
  type Provider,
  type ProviderId,
  PROVIDERS,
  rankModels,
  type RichMessage,
  VISION_MODELS,
} from "./providers.ts";
import { cleanAnswer, esc, keyHint, redact } from "./text.ts";

export type AskResult =
  | { ok: true; text: string; provider: ProviderId; model: string; tokens: number; key_id?: number }
  | { ok: false; exhausted: boolean };

export interface CompleteOptions {
  maxTokens: number;
  budgetMs: number;
  callTimeoutMs: number;
  attempts: number;
  /** Raw model text (no answer clean-up / length cut) — for JSON output. */
  raw?: boolean;
  temperature?: number;
  /** Try this provider's slots first (background work spares the members' fast slots); a list = in this order. */
  prefer?: string | string[];
  /** Providers / models tried only after all others (a second photo judge avoids the first one's model). */
  avoid?: string[];
  /** The messages hold an image: only vision-capable models. */
  vision?: boolean;
  /** Keys tried only after all others (a second judge on another key = another quota). */
  avoidKeys?: number[];
  /** Models never tried (e.g. slow thinking models for a chat turn that must be quick). */
  skip?: RegExp;
}

interface Candidate {
  key_id: number;
  provider: ProviderId;
  model: string;
  secret: string;
  /** Failed several times in a row: tried only after the healthy slots. */
  shaky?: boolean;
}

async function record(c: Candidate, outcome: Outcome, until?: string, reason?: string) {
  try {
    const r = await rpc("slot_result", {
      p_key: c.key_id,
      p_model: c.model,
      p_outcome: outcome,
      p_until: until || null,
      p_reason: reason ? redact(reason, c.secret) : null,
    });
    if (r?.notify) {
      const p = PROVIDERS[c.provider];
      await notifyAdmins(
        `⛔ کلید ${esc(p.title)} …${esc(keyHint(c.secret))} دیگه کار نمی‌کنه (رد شد یا حذف شده).\n` +
          `از پنل /ai ← «کلیدها» می‌تونی تستش کنی یا حذفش کنی.`,
      );
    }
  } catch (_) { /* logged by the client */ }
}

const ANSWER: CompleteOptions = {
  maxTokens: 900,
  budgetMs: ASK_BUDGET_MS,
  callTimeoutMs: CALL_TIMEOUT_MS,
  attempts: MAX_ATTEMPTS,
};

/** Answers one question about the bot with the pool. */
export function ask(question: string): Promise<AskResult> {
  return complete(buildMessages(question));
}

/**
 * Preferred providers first (in the given order), avoided providers / models after them and
 * "shaky" slots (several failures in a row, uhm_ai_candidates) last of all; stable otherwise.
 */
export function orderCandidates<T extends { provider: string; model: string; shaky?: boolean }>(
  found: T[],
  prefer?: string | string[],
  avoid?: string[],
): T[] {
  const pref = prefer === undefined ? [] : Array.isArray(prefer) ? prefer : [prefer];
  const bad = new Set(avoid || []);
  const rank = (c: T) => {
    const avoided = bad.has(c.provider) || bad.has(c.model) ? 1 : 0;
    const p = pref.indexOf(c.provider);
    return (c.shaky ? 2000 : 0) + avoided * 1000 + (p < 0 ? pref.length : p);
  };
  return found.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
}

/** Runs one chat with the best free slot, rotating past slots that are resting or failing. */
export async function complete(messages: RichMessage[], o: CompleteOptions = ANSWER): Promise<AskResult> {
  const deadline = Date.now() + o.budgetMs;
  const found: Candidate[] = o.vision
    ? ((await rpc("candidates", { p_limit: 12, p_models: VISION_MODELS })
      .catch(() => rpc("candidates", { p_limit: 12 }))) || [])
      .filter((c: Candidate) => canSee(c.provider, c.model))
    : (await rpc("candidates", { p_limit: o.prefer || o.avoid || o.skip || o.avoidKeys ? 12 : o.attempts + 2 })) || [];
  const avoidKeys = new Set(o.avoidKeys || []);
  const list = orderCandidates(found.filter((c) => !o.skip?.test(c.model)), o.prefer, o.avoid)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(avoidKeys.has(a.c.key_id)) - Number(avoidKeys.has(b.c.key_id)) || a.i - b.i)
    .map((x) => x.c);
  let tried = 0;
  for (const c of list) {
    if (tried >= o.attempts || Date.now() > deadline) break;
    const p = PROVIDERS[c.provider];
    if (!p) continue;
    tried++;
    const r = await callChat(p, c.secret, c.model, messages, {
      maxTokens: o.maxTokens,
      timeoutMs: Math.min(Math.max(o.callTimeoutMs, p.minTimeoutMs || 0), Math.max(2000, deadline - Date.now())),
      ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
    });
    const text = !r.ok ? "" : o.raw ? r.text.trim() : cleanAnswer(r.text, MAX_ANSWER_CHARS);
    if (r.ok && text) {
      await record(c, "ok");
      return { ok: true, text, provider: c.provider, model: c.model, tokens: r.tokens || 0, key_id: c.key_id };
    }
    const v = r.ok
      ? {
        outcome: "error" as Outcome,
        until: new Date(Date.now() + 2 * 60_000).toISOString(),
        reason: "error · empty answer",
      }
      : classify(p, r.status, r.headers, r.body);
    console.error("ai slot failed", c.provider, c.model, v.outcome, r.status);
    await record(c, v.outcome, v.until, v.reason);
  }
  const cap = await rpc("capacity").catch(() => null);
  return { ok: false, exhausted: !cap || Number(cap.available) === 0 };
}

// ─── adding / testing a key ──────────────────────────────────────────────────────────
export interface SlotPlan extends ModelPick {
  cooldown_until?: string;
  cooldown_reason?: string;
}

export type Validation =
  | { ok: true; models: SlotPlan[]; keyCooldown?: { until: string; reason: string }; working: string | null }
  | { ok: false; error: string };

const PING: ChatMessage[] = [
  { role: "system", content: "Answer with one word." },
  { role: "user", content: "سلام" },
];

/**
 * Validates a key and classifies it: lists its models, ranks them, and test-calls them
 * until one answers (a rate-limited answer also proves the key works).
 */
export async function validateKey(provider: ProviderId, secret: string): Promise<Validation> {
  const p: Provider = PROVIDERS[provider];
  const listed = await listModels(p, secret);
  if (listed.status === "invalid") return { ok: false, error: `کلید رد شد: ${listed.reason}` };
  let models: SlotPlan[] = listed.status === "ok" ? rankModels(p, listed.models) : [];
  if (!models.length) models = p.defaults.map((m) => ({ ...m }));

  let proven = false;
  let working: string | null = null;
  let keyCooldown: { until: string; reason: string } | undefined;
  let lastError = "";
  const kept: SlotPlan[] = [];
  for (const m of models) {
    if (proven) {
      kept.push(m);
      continue;
    }
    const r = await callChat(p, secret, m.model, PING, {
      maxTokens: 64,
      timeoutMs: Math.max(CALL_TIMEOUT_MS, p.minTimeoutMs || 0),
    });
    if (r.ok) {
      proven = true;
      working = m.model;
      kept.push(m);
      continue;
    }
    const v = classify(p, r.status, r.headers, r.body);
    lastError = redact(v.reason, secret);
    if (v.outcome === "invalid") return { ok: false, error: `کلید رد شد: ${lastError}` };
    if (v.outcome === "model_disabled") continue; // model not available for this key
    if (v.outcome === "key_cooldown") {
      proven = true;
      keyCooldown = { until: v.until!, reason: lastError };
      kept.push(m);
      continue;
    }
    if (v.outcome === "model_cooldown") proven = true; // limit hit: key works, model rests
    kept.push({ ...m, cooldown_until: v.until, cooldown_reason: lastError });
  }
  if (!proven) {
    return {
      ok: false,
      error: `نتونستم کلید رو امتحان کنم${lastError ? ` (${lastError})` : ""}. چند دقیقه بعد دوباره بفرست.`,
    };
  }
  if (!kept.length) return { ok: false, error: "هیچ مدل رایگانی روی این کلید پیدا نشد." };
  return { ok: true, models: kept, keyCooldown, working };
}
