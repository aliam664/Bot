// Unit tests for uhm-ai-assistant: key detection, model classification, rate-limit
// handling, question detection and text helpers.
// Fake keys are built at runtime so no key-shaped literal lands in the (public) repo.
import { assert, assertEquals } from "../support/assert.ts";
import { FAKE } from "../support/ai_fakes.ts";
import { installEnv } from "../support/world.ts";
import {
  canSee,
  classify,
  detectKey,
  nextMidnight,
  parseDuration,
  PROVIDER_IDS,
  PROVIDERS,
  rankModels,
  retryAfterMs,
  VISION_MODELS,
} from "../../supabase/functions/uhm-ai-assistant/providers.ts";
import { cleanAnswer, normalizeQuestion, redact, tehranTime } from "../../supabase/functions/uhm-ai-assistant/text.ts";

installEnv(); // group.ts reads the bot id from the environment when it loads
const { groupTrigger } = await import(
  "../../supabase/functions/uhm-ai-assistant/group.ts"
) as typeof import("../../supabase/functions/uhm-ai-assistant/group.ts");

const NOW = new Date("2026-12-05T10:00:00Z");
const h = (o: Record<string, string> = {}) => new Headers(o);

Deno.test("detectKey recognises every provider format", () => {
  assertEquals(detectKey(FAKE.gemini), { provider: "gemini", secret: FAKE.gemini });
  assertEquals(detectKey(` \`${FAKE.groq}\` `), { provider: "groq", secret: FAKE.groq });
  assertEquals(detectKey(`my key: ${FAKE.openrouter}`), { provider: "openrouter", secret: FAKE.openrouter });
  assertEquals(detectKey(`${FAKE.cfAccount}\n${FAKE.cfToken}`), {
    provider: "cloudflare",
    secret: `${FAKE.cfAccount}:${FAKE.cfToken}`,
  });
  assertEquals(
    detectKey(`${FAKE.cfAccount.toUpperCase()}:${FAKE.cfToken}`)?.secret,
    `${FAKE.cfAccount}:${FAKE.cfToken}`,
  );
  assertEquals(detectKey("سلام خوبی؟"), null);
  assertEquals(detectKey("/admin"), null);
  // forced provider accepts an unknown single token, never prose
  assertEquals(detectKey("NEWFORMAT_" + "x".repeat(30), "gemini")?.provider, "gemini");
  assertEquals(detectKey("this is not a key at all", "groq"), null);
  assertEquals(detectKey(FAKE.gemini, "groq"), null);
  // newer formats
  assertEquals(detectKey(FAKE.geminiAq), { provider: "gemini", secret: FAKE.geminiAq });
  assertEquals(detectKey(`key: ${FAKE.xkiro}`), { provider: "xkiro", secret: FAKE.xkiro });
  assertEquals(detectKey(FAKE.orca), { provider: "orcarouter", secret: FAKE.orca });
  // LLM7 tokens have no fixed shape: only with the LLM7 button
  assertEquals(detectKey(FAKE.llm7), null);
  assertEquals(detectKey(FAKE.llm7, "llm7"), { provider: "llm7", secret: FAKE.llm7 });
  assertEquals(detectKey(FAKE.xkiro, "llm7"), null); // clearly another provider's key
});

Deno.test("rankModels picks the newest model of each family, best first", () => {
  const gem = rankModels(PROVIDERS.gemini, [
    "models/gemini-2.5-flash-lite",
    "models/gemini-3.1-flash-lite-preview",
    "models/gemini-2.5-flash",
    "models/gemini-2.5-flash-preview-tts",
    "models/gemini-2.5-pro",
    "models/gemma-4-31b-it",
    "models/text-embedding-004",
  ]);
  assertEquals(gem, [
    { model: "gemini-3.1-flash-lite-preview", rank: 10 },
    { model: "gemini-2.5-flash-lite", rank: 11 },
    { model: "gemini-2.5-flash", rank: 19 },
    { model: "gemma-4-31b-it", rank: 22 },
  ]);
  // the free list of 2026-12 (measured 2026-12-15): the quick flash versions (3.0–3.6) before the
  // slow 3.7 / 3.8, Hydrogen (always thinks) last; up to 10 models a key, each with its own quota
  assertEquals(
    rankModels(PROVIDERS.gemini, [
      "models/gemini-4-hydrogen",
      "models/gemini-3.8-flash",
      "models/gemini-3.7-flash",
      "models/gemini-3.6-flash",
      "models/gemini-3.5-flash",
      "models/gemini-3-flash-preview",
      "models/gemini-3.5-flash-lite",
      "models/gemini-3.1-flash-lite",
      "models/gemma-4-31b-it",
      "models/gemma-4-26b-a4b-it",
      "models/gemini-4-carbon",
    ]),
    [
      { model: "gemini-3.5-flash-lite", rank: 10 },
      { model: "gemini-3.1-flash-lite", rank: 11 },
      { model: "gemini-3.6-flash", rank: 14 },
      { model: "gemini-3.5-flash", rank: 15 },
      { model: "gemini-3-flash-preview", rank: 16 },
      { model: "gemini-3.8-flash", rank: 19 },
      { model: "gemini-3.7-flash", rank: 20 },
      { model: "gemma-4-31b-it", rank: 22 },
      { model: "gemma-4-26b-a4b-it", rank: 23 },
      { model: "gemini-4-hydrogen", rank: 25 },
    ],
  );
  // stable beats preview of the same version
  assertEquals(
    rankModels(PROVIDERS.gemini, ["gemini-2.5-flash-lite-preview-06-17", "gemini-2.5-flash-lite"])[0].model,
    "gemini-2.5-flash-lite",
  );
  assertEquals(
    rankModels(PROVIDERS.groq, [
      "whisper-large-v3",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-120b",
      "llama-3.3-70b-versatile",
    ]),
    [
      { model: "openai/gpt-oss-120b", rank: 12 },
      { model: "llama-3.3-70b-versatile", rank: 18 },
      { model: "openai/gpt-oss-20b", rank: 22 },
    ],
  );
  assertEquals(rankModels(PROVIDERS.openrouter, ["openai/gpt-4o", "meta-llama/llama-3.3-70b-instruct:free"]), [
    { model: "meta-llama/llama-3.3-70b-instruct:free", rank: 35 },
  ]);
  assertEquals(rankModels(PROVIDERS.gemini, ["gemini-2.5-pro"]), []);
});

Deno.test("rankModels: the free lists of OpenRouter, xKiro, OrcaRouter and LLM7 (2026-12)", () => {
  // OpenRouter's whole free list on 2026-12-04 (tool-only and music models never match)
  assertEquals(
    rankModels(PROVIDERS.openrouter, [
      "meta/muse-ember-1.1:free",
      "~recursive/flint-latest:free",
      "recursive/flint-v1.1:free",
      "scaledown/toolcall:free",
      "liquid/lfm-3-1.7b:free",
      "particle-ai/particle-1:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3.5-lightning:free",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
      "google/gemma-4-26b-a4b-it:free",
      "google/gemma-4-31b-it:free",
      "google/lyria-3-pro:free",
    ]),
    [
      { model: "google/gemma-4-31b-it:free", rank: 30 },
      { model: "nvidia/nemotron-3-ultra-550b-a55b:free", rank: 32 },
      { model: "nvidia/nemotron-3.5-super-vl:free", rank: 33 },
    ],
  );
  assertEquals(
    rankModels(PROVIDERS.xkiro, [
      "qwen/qwen3.8-max:free",
      "qwen/qwen3.7-max:free",
      "qwen/qwen3.8-max-preview:free",
      "qwen/qwen3.7-flash:free",
      "cohere/command-a-plus",
      "cohere/command-a",
      "stealth/glyph-cluster:free",
    ]),
    [
      { model: "qwen/qwen3.8-max:free", rank: 36 },
      { model: "cohere/command-a-plus", rank: 37 },
      { model: "qwen/qwen3.7-flash:free", rank: 38 },
    ],
  );
  assertEquals(
    rankModels(PROVIDERS.orcarouter, [
      "deepseek/deepseek-v4.1-flash-free",
      "deepseek/deepseek-v4-flash-free",
      "deepseek/deepseek-v4.1-flash", // paid
      "z-ai/glm-5.3-flash-free",
      "tencent/hy4-preview-free",
      "orcarouter/free",
    ]),
    [
      { model: "deepseek/deepseek-v4.1-flash-free", rank: 40 },
      { model: "z-ai/glm-5.3-flash-free", rank: 41 },
      { model: "tencent/hy4-preview-free", rank: 42 },
    ],
  );
  assertEquals(rankModels(PROVIDERS.llm7, ["gemma4:31b", "gpt-oss:20b", "mistral-Nemo-Instruct-2407"]), [
    { model: "gemma4:31b", rank: 44 },
    { model: "gpt-oss:20b", rank: 45 },
    { model: "mistral-Nemo-Instruct-2407", rank: 46 },
  ]);
});

Deno.test("free filters keep only the models that cost nothing", () => {
  const keep = (p: keyof typeof PROVIDERS, list: any[]) =>
    list.filter((m) => !PROVIDERS[p].free || PROVIDERS[p].free!(m)).map((m) => m.id);
  assertEquals(
    keep("xkiro", [
      { id: "qwen/qwen3.8-max:free", access_tier: "free" },
      { id: "anthropic/claude-opus-5", access_tier: "paid" },
      { id: "qwen/qwen4-max", access_tier: "premium" },
    ]),
    ["qwen/qwen3.8-max:free"],
  );
  assertEquals(
    keep("llm7", [
      { id: "gemma4:31b", tier: "turbo", usage_based_only: false, model_type: "chat" },
      { id: "gpt-oss:120b", tier: "pro", usage_based_only: false, model_type: "chat" },
      { id: "claude-opus-5", tier: "pro", usage_based_only: true, model_type: "chat" },
      { id: "flux-9", tier: "turbo", usage_based_only: false, model_type: "image" },
    ]),
    ["gemma4:31b"],
  );
  assertEquals(
    keep("orcarouter", [{ id: "deepseek/deepseek-v4-flash-free" }, { id: "deepseek/deepseek-v4-flash" }, {
      id: "orcarouter/free",
    }]),
    ["deepseek/deepseek-v4-flash-free", "orcarouter/free"],
  );
  assertEquals(keep("openrouter", [{ id: "a/b:free" }, { id: "a/b" }]), ["a/b:free"]);
});

Deno.test("vision: which slots can see a photo", () => {
  assert(canSee("gemini", "gemini-3.8-flash"));
  assert(canSee("gemini", "gemma-4-31b-it"));
  assert(!canSee("groq", "openai/gpt-oss-120b"));
  assert(canSee("openrouter", "nvidia/nemotron-3.5-super-vl:free"));
  assert(canSee("openrouter", "google/gemma-4-31b-it:free"));
  assert(!canSee("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free"));
  assert(canSee("xkiro", "qwen/qwen3.8-max:free"));
  assert(!canSee("xkiro", "qwen/qwen3.7-max:free")); // text only
  assert(canSee("xkiro", "cohere/command-a-plus"));
  assert(!canSee("orcarouter", "deepseek/deepseek-v4-flash-free"));
  assert(canSee("llm7", "gemma4:31b"));
  assert(!canSee("llm7", "gpt-oss:20b"));
  assert(!canSee("cloudflare", "@cf/openai/gpt-oss-120b"));
  // the combined regex (sent to Postgres) agrees with every provider's own
  const all = new RegExp(VISION_MODELS);
  for (const id of PROVIDER_IDS) {
    for (const m of PROVIDERS[id].defaults) if (canSee(id, m.model)) assert(all.test(m.model), m.model);
  }
  assert(!all.test("openai/gpt-oss-120b"));
});

Deno.test("classify: provider-specific errors of xKiro and OrcaRouter", () => {
  const premium = classify(
    PROVIDERS.xkiro,
    403,
    h(),
    '{"error":{"message":"This is a premium model and requires a paid account"}}',
    NOW,
  );
  assertEquals(premium.outcome, "model_disabled"); // the key is fine
  assertEquals(classify(PROVIDERS.xkiro, 401, h(), '{"error":{"message":"invalid api key"}}', NOW).outcome, "invalid");
  const denied = classify(
    PROVIDERS.orcarouter,
    429,
    h(),
    '{"error":{"code":"err_free_access_denied","message":"link a GitHub account"}}',
    NOW,
  );
  assertEquals([denied.outcome, denied.until], ["key_cooldown", "2026-12-06T00:01:00.000Z"]);
  assert(denied.reason.startsWith("credit · "), denied.reason);
  const rate = classify(
    PROVIDERS.orcarouter,
    429,
    h({ "retry-after": "20" }),
    '{"error":{"code":"err_free_rate"}}',
    NOW,
  );
  assertEquals([rate.outcome, rate.until], ["model_cooldown", "2026-12-05T10:00:20.000Z"]);
  assertEquals(
    classify(PROVIDERS.orcarouter, 400, h(), '{"error":{"code":"err_free_prompt_cap"}}', NOW).outcome,
    "error",
  );
});

Deno.test("parseDuration / retryAfterMs", () => {
  assertEquals(parseDuration("37s"), 37_000);
  assertEquals(parseDuration("2m59.5s"), 179_500);
  assertEquals(parseDuration("1h2m"), 3_720_000);
  assertEquals(parseDuration("450ms"), 450);
  assertEquals(parseDuration("soon"), null);
  assertEquals(retryAfterMs(h({ "retry-after": "12" }), "", NOW), 12_000);
  assertEquals(retryAfterMs(h(), '{"retryDelay": "41s"}', NOW), 41_000);
  assertEquals(retryAfterMs(h(), "Please try again in 7m12s.", NOW), 432_000);
  assertEquals(retryAfterMs(h(), '{"X-RateLimit-Reset":"' + (NOW.getTime() + 90_000) + '"}', NOW), 90_000);
});

Deno.test("nextMidnight follows the provider's time zone", () => {
  // 10:00 UTC = 02:00 in Los Angeles (PST) → midnight PT is 22 h later (+1 min margin)
  assertEquals(nextMidnight("America/Los_Angeles", NOW).toISOString(), "2026-12-06T08:01:00.000Z");
  assertEquals(nextMidnight("UTC", NOW).toISOString(), "2026-12-06T00:01:00.000Z");
});

Deno.test("classify: daily quota rests until the provider's reset", () => {
  const body = JSON.stringify([{
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Quota exceeded for metric generate_content_free_tier_requests",
      details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }, {
        retryDelay: "20s",
      }],
    },
  }]);
  const v = classify(PROVIDERS.gemini, 429, h(), body, NOW);
  assertEquals(v.outcome, "model_cooldown");
  assertEquals(v.until, "2026-12-06T08:01:00.000Z");
  assert(v.reason.startsWith("daily · 429 Quota exceeded"), v.reason);
});

Deno.test("classify: per-minute limits use the provider's wait hint", () => {
  const g = classify(
    PROVIDERS.gemini,
    429,
    h(),
    '{"error":{"message":"per minute","details":[{"retryDelay":"41s"}]}}',
    NOW,
  );
  assertEquals([g.outcome, g.until], ["model_cooldown", "2026-12-05T10:00:41.000Z"]);
  const q = classify(
    PROVIDERS.groq,
    429,
    h({ "retry-after": "8" }),
    '{"error":{"message":"Rate limit reached on tokens per minute (TPM)"}}',
    NOW,
  );
  assertEquals([q.outcome, q.until], ["model_cooldown", "2026-12-05T10:00:15.000Z"]); // clamped to >= 15 s
  // Groq daily windows are rolling: trust "try again in"
  const qd = classify(
    PROVIDERS.groq,
    429,
    h(),
    '{"error":{"message":"requests per day (RPD): Please try again in 7m12s"}}',
    NOW,
  );
  assertEquals([qd.outcome, qd.until, qd.reason.split(" · ")[0]], [
    "model_cooldown",
    "2026-12-05T10:07:12.000Z",
    "daily",
  ]);
  assertEquals(classify(PROVIDERS.gemini, 429, h(), "{}", NOW).until, "2026-12-05T10:01:00.000Z"); // default 1 min
});

Deno.test("classify: account-wide limits rest the whole key", () => {
  const or = classify(
    PROVIDERS.openrouter,
    429,
    h(),
    '{"error":{"message":"Rate limit exceeded: free-models-per-day"}}',
    NOW,
  );
  assertEquals([or.outcome, or.until], ["key_cooldown", "2026-12-06T00:01:00.000Z"]);
  const up = classify(
    PROVIDERS.openrouter,
    429,
    h(),
    '{"error":{"message":"x is temporarily rate-limited upstream"}}',
    NOW,
  );
  assertEquals(up.outcome, "model_cooldown");
  const cf = classify(
    PROVIDERS.cloudflare,
    429,
    h(),
    '{"errors":[{"message":"daily free allocation of 10,000 neurons used"}]}',
    NOW,
  );
  assertEquals([cf.outcome, cf.until], ["key_cooldown", "2026-12-06T00:01:00.000Z"]);
  assertEquals(classify(PROVIDERS.groq, 402, h(), "{}", NOW).outcome, "key_cooldown");
});

Deno.test("classify: bad keys, missing models and outages", () => {
  assertEquals(classify(PROVIDERS.groq, 401, h(), '{"error":{"message":"Invalid API Key"}}', NOW).outcome, "invalid");
  assertEquals(
    classify(
      PROVIDERS.gemini,
      400,
      h(),
      '[{"error":{"message":"API key not valid. Please pass a valid API key."}}]',
      NOW,
    )
      .outcome,
    "invalid",
  );
  assertEquals(
    classify(PROVIDERS.openrouter, 403, h(), '{"error":{"message":"input was flagged by moderation"}}', NOW).outcome,
    "error",
  );
  assertEquals(
    classify(PROVIDERS.groq, 404, h(), '{"error":{"message":"model not found"}}', NOW).outcome,
    "model_disabled",
  );
  assertEquals(
    classify(PROVIDERS.groq, 400, h(), '{"error":{"message":"model has been decommissioned"}}', NOW).outcome,
    "model_disabled",
  );
  const down = classify(PROVIDERS.groq, 503, h(), "busy", NOW);
  assertEquals([down.outcome, down.until], ["error", "2026-12-05T10:02:00.000Z"]);
  assertEquals(classify(PROVIDERS.groq, 0, h(), "timeout", NOW).outcome, "error");
  assertEquals(classify(PROVIDERS.groq, 422, h(), "?", NOW).until, "2026-12-05T10:10:00.000Z");
});

Deno.test("groupTrigger: replies to the bot that ask something, or any tag", () => {
  const BOT = 8000000001;
  const g = { id: -100123, type: "supergroup" };
  const msg = (text: string, extra: Record<string, unknown> = {}) => ({
    message_id: 5,
    chat: g,
    from: { id: 7, is_bot: false, first_name: "A" },
    text,
    ...extra,
  });
  const toBot = { reply_to_message: { from: { id: BOT, is_bot: true } } };
  assertEquals(groupTrigger(msg("وردل چطوری بازی می‌شه؟", toBot)), { question: "وردل چطوری بازی می‌شه؟" });
  assertEquals(groupTrigger(msg("امتیاز دوز چنده", toBot)), { question: "امتیاز دوز چنده" });
  assertEquals(groupTrigger(msg("دوئل یعنی چی", toBot)), { question: "دوئل یعنی چی" });
  assertEquals(groupTrigger(msg("خخخخ عالی بود", toBot)), null); // chatter, not a question
  assertEquals(groupTrigger(msg("چیزی نیست", toBot)), null); // "چی" inside a word
  assertEquals(groupTrigger(msg("/score", toBot)), null);
  assertEquals(groupTrigger(msg("@UHM009_BOT کوییز رو چطور شروع کنم")), { question: "کوییز رو چطور شروع کنم" });
  assertEquals(groupTrigger(msg("سلام @uhm009_bot")), { question: "سلام" });
  assertEquals(groupTrigger(msg("@UHM009_BOT")), { question: "" });
  assertEquals(groupTrigger(msg("وردل چطوریه؟")), null); // not addressed to the bot
  assertEquals(groupTrigger(msg("چطوری؟", { reply_to_message: { from: { id: 99 } } })), null);
  assertEquals(groupTrigger(msg("@UHM009_BOT hi", { from: { id: 9, is_bot: true } })), null);
  assertEquals(groupTrigger({ ...msg("@UHM009_BOT چی؟"), chat: { id: 7, type: "private" } }), null);
  // photos: the caption decides like a text, a tag alone is enough
  const pic = (caption: string | undefined, extra: Record<string, unknown> = {}) => {
    const { text: _t, ...rest } = msg("", extra) as any;
    return {
      ...rest,
      photo: [{ file_id: "s", file_unique_id: "us" }, { file_id: "BIG", file_unique_id: "uB" }],
      caption,
    };
  };
  const photo = { file_id: "BIG", uid: "uB" };
  assertEquals(groupTrigger(pic("@UHM009_BOT")), { question: "", photo });
  assertEquals(groupTrigger(pic("این ارور چیه؟", toBot)), { question: "این ارور چیه؟", photo });
  assertEquals(groupTrigger(pic("خخخ", toBot)), null);
  assertEquals(groupTrigger(pic(undefined, toBot)), null); // a photo reply without a word
  assertEquals(groupTrigger(pic("این ارور چیه؟")), null); // not addressed to the bot
  assertEquals(groupTrigger(pic("/learn x :: y", toBot)), null);
  const doc = {
    ...msg(""),
    text: undefined,
    caption: "@UHM009_BOT",
    document: { file_id: "D", file_unique_id: "uD", mime_type: "image/png" },
  };
  assertEquals(groupTrigger(doc), { question: "", photo: { file_id: "D", uid: "uD" } });
});

Deno.test("normalizeQuestion makes equivalent questions share a cache entry", () => {
  assertEquals(normalizeQuestion("وردل چطوری بازی می‌شه؟"), normalizeQuestion("  وردل  چطوري بازي ميشه ?? "));
  assertEquals(normalizeQuestion("امتیاز ۵ تا"), "امتیاز 5 تا");
});

Deno.test("cleanAnswer strips markdown / reasoning and bounds the length", () => {
  assertEquals(
    cleanAnswer("<think>hmm</think>**وردل** یعنی:\n- حدس\n* رنگ‌ها\n\n\n\n# تمام", 500),
    "وردل یعنی:\n• حدس\n• رنگ‌ها\n\nتمام",
  );
  const long = "جمله‌ی خیلی بلند. ".repeat(200);
  const out = cleanAnswer(long, 300);
  assert(out.length <= 302 && out.endsWith(" …"), out.slice(-20));
});

Deno.test("redact never lets a key through", () => {
  const msg = `bad key ${FAKE.gemini} / ${FAKE.groq} / ${FAKE.openrouter} / Bearer abc.def`;
  const out = redact(msg);
  for (const k of [FAKE.gemini, FAKE.groq, FAKE.openrouter, "abc.def"]) assert(!out.includes(k), out);
  assertEquals(redact(`x ${FAKE.cfToken} y`, `${FAKE.cfAccount}:${FAKE.cfToken}`), "x *** y");
});

Deno.test("tehranTime", () => {
  assertEquals(tehranTime("2026-12-05T10:00:00Z", NOW), "۱۳:۳۰");
  assertEquals(tehranTime("2026-12-06T08:01:00Z", NOW), "فردا ۱۱:۳۱");
  assertEquals(tehranTime(null, NOW), "—");
});
