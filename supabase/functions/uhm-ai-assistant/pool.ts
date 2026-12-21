// The key pool: asks the best free slot, rotates past slots that hit a limit or fail,
// and records every outcome so a resting slot is skipped until its limit resets.
import { notifyAdmins, rpc } from "./clients.ts";
import { ASK_BUDGET_MS, CALL_TIMEOUT_MS, MAX_ANSWER_CHARS, MAX_ATTEMPTS } from "./config.ts";
import { buildMessages } from "./knowledge.ts";
import {
  callChat,
  type CallResult,
  canSee,
  type ChatMessage,
  classify,
  type Effort,
  estimateTokens,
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
  | {
    ok: true;
    text: string;
    provider: ProviderId;
    model: string;
    tokens: number;
    key_id?: number;
    /** Milliseconds until the answer started (streams) / arrived. */
    firstMs?: number;
  }
  | {
    ok: false;
    exhausted: boolean;
    /** No slot could even be tried (all resting, or this tier's share of the limits is used up). */
    untried?: boolean;
    /** Why the tried slots failed («gemini · gemini-3.5-flash-lite: rate · 429 …», keys removed). */
    errors?: string[];
  };

/**
 * Who may use how much of every limit (uhm_ai_candidates): `chat` (chat turns, behaviour, a
 * member's question / photo help) all of it, `mid` (photo scores, automatic answers, memory)
 * up to 100 − reserve/2 %, `bg` (sticker analysis, knowledge base learning, drafts, checks)
 * up to 100 − reserve % — the reserve (40 % by default, /ai panel) always stays for chat.
 */
export type Tier = "chat" | "mid" | "bg";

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
  /** Keys tried only after all others (a second judge on another key = another quota); a
   * function is asked when the slots are ordered (the other judge's key, known only then). */
  avoidKeys?: number[] | (() => number[]);
  /** Models never tried (e.g. slow thinking models for a chat turn that must be quick). */
  skip?: RegExp;
  /** Whose share of the limits this call uses (default `chat`). */
  tier?: Tier;
  /** Thinking: `minimal` for a quick chat turn (Gemini 3+ flash; refused → `low`). */
  effort?: Effort;
  /**
   * The race: when the slot that runs has not written anything for this long, the next slot
   * starts as well (at most RACE_MAX at once) and the first one that writes wins; the others
   * are stopped. Streams the answers. Without it: one slot after another.
   */
  raceAfterMs?: number;
  /** The whole text so far of the slot that answers (streams; starts again after a switch). */
  onText?: (text: string) => void;
  /** The caller gives up. */
  signal?: AbortSignal;
  /** The slot being tried (the other photo judge avoids its key). */
  onPick?: (c: { key_id: number; provider: ProviderId; model: string }) => void;
}

/** Slots running at once in a race. */
export const RACE_MAX = 3;

interface Candidate {
  key_id: number;
  provider: ProviderId;
  model: string;
  secret: string;
  /** Failed several times in a row: tried only after the healthy slots. */
  shaky?: boolean;
}

/** "cancel": the call was stopped (another slot won) — counted as used, no failure. */
type Recorded = Outcome | "cancel";

async function record(c: Candidate, outcome: Recorded, until?: string, reason?: string, tokens?: number) {
  try {
    const r = await rpc("slot_result", {
      p_key: c.key_id,
      p_model: c.model,
      p_outcome: outcome,
      p_until: until || null,
      p_reason: reason ? redact(reason, c.secret) : null,
      p_tokens: tokens ?? null,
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

/** The slots for one call, best first (tier, vision, skipped models, preferred providers, avoided keys). */
async function slotsFor(o: CompleteOptions): Promise<Candidate[]> {
  const tier = o.tier || "chat";
  const found: Candidate[] = o.vision
    ? ((await rpc("candidates", { p_limit: 12, p_models: VISION_MODELS, p_tier: tier })
      .catch(() => rpc("candidates", { p_limit: 12, p_tier: tier }))) || [])
      .filter((c: Candidate) => canSee(c.provider, c.model))
    : (await rpc("candidates", {
      p_limit: o.prefer || o.avoid || o.skip || o.avoidKeys || o.raceAfterMs ? 12 : o.attempts + 2,
      p_tier: tier,
    })) || [];
  const avoidKeys = new Set(typeof o.avoidKeys === "function" ? o.avoidKeys() : o.avoidKeys || []);
  return orderCandidates(found.filter((c) => !o.skip?.test(c.model)), o.prefer, o.avoid)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(avoidKeys.has(a.c.key_id)) - Number(avoidKeys.has(b.c.key_id)) || a.i - b.i)
    .map((x) => x.c);
}

/** Too big for the provider's per-request limit (Groq: 8K tokens a minute). */
export const tooBig = (p: Provider, messages: RichMessage[], maxTokens: number) =>
  !!p.maxRequestTokens && estimateTokens(messages) + maxTokens > p.maxRequestTokens;

/**
 * Runs one chat with the best free slot, rotating past slots that are resting or failing.
 * With `raceAfterMs` slots race (see CompleteOptions) and the answer streams to `onText`.
 */
export async function complete(messages: RichMessage[], o: CompleteOptions = ANSWER): Promise<AskResult> {
  const deadline = Date.now() + o.budgetMs;
  const list = await slotsFor(o);
  const streaming = !!(o.raceAfterMs || o.onText);
  const queue = [...list];
  let tried = 0;
  const errors: string[] = [];
  let done = false;
  let leader: Run | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runs = new Set<Run>();
  const settled: Promise<void>[] = [];
  let resolveWin!: (r: AskResult | null) => void;
  const win = new Promise<AskResult | null>((r) => (resolveWin = r));

  interface Run {
    c: Candidate;
    ctl: AbortController;
  }

  const finish = (r: AskResult | null) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const run of runs) run.ctl.abort();
    resolveWin(r);
  };
  const stopOthers = (keep: Run) => {
    for (const run of runs) if (run !== keep) run.ctl.abort();
  };
  const onCallerAbort = () => finish(null);
  o.signal?.addEventListener("abort", onCallerAbort);

  /** Starts the next usable slot; false when none is left. */
  const startNext = (): boolean => {
    while (!done && queue.length && tried < o.attempts && Date.now() < deadline) {
      const c = queue.shift()!;
      const p = PROVIDERS[c.provider];
      if (!p || tooBig(p, messages, o.maxTokens)) continue;
      tried++;
      launch(c, p);
      return true;
    }
    return false;
  };
  /** Race: another slot joins when nobody has written anything for raceAfterMs. */
  const arm = () => {
    clearTimeout(timer);
    if (!o.raceAfterMs || done || leader) return;
    timer = setTimeout(() => {
      if (!done && !leader && runs.size < RACE_MAX && startNext()) arm();
    }, o.raceAfterMs);
  };

  const launch = (c: Candidate, p: Provider) => {
    const run: Run = { c, ctl: new AbortController() };
    runs.add(run);
    o.onPick?.({ key_id: c.key_id, provider: c.provider, model: c.model });
    const left = Math.max(2000, deadline - Date.now());
    const call = callChat(p, c.secret, c.model, messages, {
      maxTokens: o.maxTokens,
      timeoutMs: Math.min(Math.max(o.callTimeoutMs, p.minTimeoutMs || 0), left),
      totalMs: left,
      ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
      ...(o.effort ? { effort: o.effort } : {}),
      stream: streaming,
      signal: run.ctl.signal,
      onText: (t) => {
        if (done) return;
        if (!leader) {
          leader = run; // the first slot that writes wins the race
          clearTimeout(timer);
          stopOthers(run);
        }
        if (leader === run) o.onText?.(t);
      },
    });
    settled.push(call.then((r) => after(run, p, r)));
  };

  const after = async (run: Run, p: Provider, r: CallResult) => {
    runs.delete(run);
    const c = run.c;
    const text = !r.ok ? "" : o.raw ? r.text.trim() : cleanAnswer(r.text, MAX_ANSWER_CHARS);
    if (r.ok && text && !done) {
      finish({
        ok: true,
        text,
        provider: c.provider,
        model: c.model,
        tokens: r.tokens || 0,
        key_id: c.key_id,
        ...(r.firstMs !== undefined ? { firstMs: r.firstMs } : {}),
      });
      await record(c, "ok", undefined, undefined, r.tokens);
      return;
    }
    if (r.aborted || (r.ok && text)) {
      // stopped because another slot won (or answered after the winner): used, not failed
      await record(c, "cancel", undefined, undefined, r.tokens);
      return;
    }
    if (leader === run) leader = null; // the winner broke off: the race goes on
    if (r.status === 413) {
      // the request is too big for this provider right now: not the slot's fault
      console.error("ai slot skipped (too large)", c.provider, c.model);
    } else {
      const v = r.ok
        ? {
          outcome: "error" as Outcome,
          until: new Date(Date.now() + 2 * 60_000).toISOString(),
          reason: "error · empty answer",
        }
        : classify(p, r.status, r.headers, r.body);
      console.error("ai slot failed", c.provider, c.model, v.outcome, r.status);
      if (errors.length < 6) errors.push(`${c.provider} · ${c.model}: ${redact(v.reason || v.outcome, c.secret)}`);
      await record(c, v.outcome, v.until, v.reason);
    }
    if (done || (leader && leader !== run)) return; // another slot is answering
    if (!startNext() && runs.size === 0) finish(null);
    else arm();
  };

  if (!startNext()) finish(null);
  else arm();
  const res = await win;
  o.signal?.removeEventListener("abort", onCallerAbort);
  // every call has ended (the stopped ones within moments) and is recorded
  while (settled.length) await Promise.all(settled.splice(0));
  if (res) return res;
  if (o.signal?.aborted) return { ok: false, exhausted: false };
  const cap = await rpc("capacity").catch(() => null);
  return {
    ok: false,
    exhausted: !cap || Number(cap.available) === 0,
    ...(tried === 0 ? { untried: true } : {}),
    ...(errors.length ? { errors } : {}),
  };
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
      maxTokens: 256,
      effort: "minimal",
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
