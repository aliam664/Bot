// Unit tests for uhm-ai-assistant: key detection, model classification, rate-limit
// handling, question detection and text helpers.
// Fake keys are built at runtime so no key-shaped literal lands in the (public) repo.
import { assert, assertEquals } from "../support/assert.ts";
import { FAKE } from "../support/ai_fakes.ts";
import { installEnv } from "../support/world.ts";
import {
  classify,
  detectKey,
  nextMidnight,
  parseDuration,
  PROVIDERS,
  rankModels,
  retryAfterMs,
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
    { model: "gemini-2.5-flash", rank: 15 },
    { model: "gemma-4-31b-it", rank: 20 },
  ]);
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
    { model: "meta-llama/llama-3.3-70b-instruct:free", rank: 33 },
  ]);
  assertEquals(rankModels(PROVIDERS.gemini, ["gemini-2.5-pro"]), []);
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
