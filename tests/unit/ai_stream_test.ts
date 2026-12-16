// Speed and live replies: the streamed JSON (behaviour label first), the smart debounce, the
// smaller photo for the AI, SSE parsing, the model race, the live message (edit / draft) and the
// usage panel.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { FAKE_ENV, installEnv } from "../support/world.ts";

installEnv();
const persona = await import("../../supabase/functions/uhm-ai-assistant/persona.ts");
const chat = await import("../../supabase/functions/uhm-ai-assistant/chat.ts");
const kb = await import("../../supabase/functions/uhm-ai-assistant/kb.ts");
const providers = await import("../../supabase/functions/uhm-ai-assistant/providers.ts");
const pool = await import("../../supabase/functions/uhm-ai-assistant/pool.ts");
const live = await import("../../supabase/functions/uhm-ai-assistant/live.ts");
const admin = await import("../../supabase/functions/uhm-ai-assistant/admin.ts");

// ─── fetch stub ──────────────────────────────────────────────────────────────────────
type Route = (url: URL, body: any, init: RequestInit) => Response | Promise<Response>;
async function withFetch<T>(route: Route, fn: (calls: { url: URL; body: any }[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const calls: { url: URL; body: any }[] = [];
  (globalThis as any).fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    let body: any = init.body;
    try {
      body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    } catch (_) { /* raw */ }
    calls.push({ url, body });
    return await route(url, body, init);
  };
  try {
    return await fn(calls);
  } finally {
    (globalThis as any).fetch = real;
  }
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
/** An SSE answer, one event per piece (each its own chunk). */
const sse = (pieces: string[], usage = 0, delayMs = 0) =>
  new Response(
    new ReadableStream({
      async start(c) {
        const enc = new TextEncoder();
        for (const p of pieces) {
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`));
        }
        if (usage) {
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [], usage: { total_tokens: usage } })}\n\n`));
        }
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const rpcName = (u: URL) => u.pathname.match(/\/rpc\/uhm_ai_(\w+)$/)?.[1] || "";
const tgMethod = (u: URL) => (u.hostname === "api.telegram.org" ? u.pathname.split("/").pop() || "" : "");

// ─── the streamed JSON ───────────────────────────────────────────────────────────────
Deno.test("streamableReply: only after «mod: none», never an action, the reply grows as written", () => {
  const s = persona.streamableReply;
  assertEquals(s('{"mod":"none","why":"","route":"chat","cards":[],"act":null,"reply":"سلام رف'), "سلام رف");
  assertEquals(s('{"mod":"none","route":"chat","act":null,"reply":"خط اول\\nخط \\"دوم\\"'), 'خط اول\nخط "دوم"');
  assertEquals(s('{"mod":"none","act":null,"reply":"\\u0633\\u0644'), "سل");
  assertEquals(s('{"mod":"none","act":null,"reply":"ok \\u06'), "ok ", "a half escape waits");
  assertEquals(s('{"mod":"medium","why":"فحش","reply":"باشه'), null, "an offence never shows");
  assertEquals(s('{"mod":"no'), null, "the label is not complete yet");
  assertEquals(s('{"mod":"none","act":{"type":"game","game":"dooz"},"reply":"بزن بریم'), null, "an action");
  assertEquals(s('```json\n{"mod":"none","act":null,"reply":"هی'), "هی");
  assertEquals(s("<think>hmm {</think>سلام داداش"), "سلام داداش");
  assertEquals(s("<thought>still thinking"), null, "Gemma's thoughts never show");
  assertEquals(s("فقط یه متن ساده"), "فقط یه متن ساده", "a plain answer streams as it is");
  // the format line and every example put the label first
  const ex = persona.PERSONA.match(/✅ \{[^\n]*\}/g) || [];
  assert(ex.length >= 10);
  for (const e of ex) assert(e.startsWith('✅ {"mod"'), e);
});

Deno.test("debounce: a finished message is answered at once, a short unfinished one waits", () => {
  const d = (text: string, sticker = false) => chat.debounceFor({ text, sticker } as any);
  assertEquals(d("چطوری؟"), chat.CHAT_DEBOUNCE_DONE_MS);
  assertEquals(d("بریم یه دست دوز"), chat.CHAT_DEBOUNCE_DONE_MS, "four words");
  assertEquals(d("خخخ 😂"), chat.CHAT_DEBOUNCE_DONE_MS);
  assertEquals(d("", true), chat.CHAT_DEBOUNCE_DONE_MS, "a sticker");
  assertEquals(d("سلام"), chat.CHAT_DEBOUNCE_MS);
  assertEquals(d("یه سوال"), chat.CHAT_DEBOUNCE_MS);
  assert(chat.CHAT_DEBOUNCE_DONE_MS <= 300 && chat.CHAT_DEBOUNCE_MS < 1500);
  // chat speed settings
  assertEquals(chat.CHAT_AI.effort, "minimal");
  assertEquals(chat.CHAT_AI.tier, "chat");
  assert(chat.CHAT_AI.raceAfterMs! <= 3000 && chat.CHAT_AI.maxTokens <= 500);
});

Deno.test("photoOf: the AI looks at the ≤1280 px size, the bot keeps the original", () => {
  const p = kb.photoOf({
    photo: [
      { file_id: "S", file_unique_id: "s", width: 90, height: 60 },
      { file_id: "M", file_unique_id: "m", width: 800, height: 533 },
      { file_id: "L", file_unique_id: "l", width: 1280, height: 853 },
      { file_id: "X", file_unique_id: "x", width: 2560, height: 1706 },
    ],
  });
  assertEquals(p, { file_id: "X", uid: "x", view: "L" });
  // already small, or sizes unknown: just the original
  assertEquals(kb.photoOf({ photo: [{ file_id: "M", file_unique_id: "m", width: 800, height: 600 }] }), {
    file_id: "M",
    uid: "m",
  });
  assertEquals(kb.photoOf({ photo: [{ file_id: "A" }, { file_id: "B" }] }), { file_id: "B", uid: null });
});

// ─── SSE + effort ────────────────────────────────────────────────────────────────────
Deno.test("callChat: an SSE answer streams piece by piece; tokens from the last event", async () => {
  const seen: string[] = [];
  const r = await withFetch(() => sse(['{"mod":"none",', '"reply":"سل', "ام", '!"}'], 321), async (calls) => {
    const r = await providers.callChat(providers.PROVIDERS.gemini, "AIzaFAKE", "gemini-3.6-flash", [
      { role: "user", content: "hi" },
    ], { maxTokens: 500, timeoutMs: 5000, stream: true, effort: "minimal", onText: (t) => seen.push(t) });
    assertEquals(calls[0].body.stream, true);
    assertEquals(calls[0].body.reasoning_effort, "minimal");
    return r;
  });
  assert(r.ok);
  assertEquals(r.text, '{"mod":"none","reply":"سلام!"}');
  assertEquals(r.tokens, 321);
  assertEquals(seen.length, 4);
  assertEquals(seen.map((t) => persona.streamableReply(t)), [null, "سل", "سلام", "سلام!"]);
});

Deno.test("callChat: «minimal» refused → the same model again with «low»", async () => {
  const efforts: unknown[] = [];
  const r = await withFetch(
    (_u, body) => {
      efforts.push(body.reasoning_effort);
      return body.reasoning_effort === "minimal"
        ? json({ error: { code: 400, message: "Thinking level MINIMAL is not supported for this model." } }, 400)
        : json({ choices: [{ message: { content: "ok" } }], usage: { total_tokens: 9 } });
    },
    () =>
      providers.callChat(providers.PROVIDERS.gemini, "AIzaFAKE", "gemini-3.6-flash", [{ role: "user", content: "x" }], {
        maxTokens: 50,
        timeoutMs: 5000,
        effort: "minimal",
      }),
  );
  assertEquals(efforts, ["minimal", "low"]);
  assert(r.ok && r.text === "ok");
});

Deno.test("Groq: a prompt over its 8K-token request limit skips Groq instead of a 413", () => {
  const big = [{ role: "system" as const, content: "س".repeat(18_000) }];
  assert(pool.tooBig(providers.PROVIDERS.groq, big, 500));
  assert(!pool.tooBig(providers.PROVIDERS.groq, [{ role: "user" as const, content: "سلام" }], 500));
  assert(!pool.tooBig(providers.PROVIDERS.gemini, big, 500));
});

// ─── the race ────────────────────────────────────────────────────────────────────────
const slot = (key_id: number, provider: string, model: string) => ({ key_id, provider, model, secret: "FAKE" });

Deno.test("race: a silent first model gets company; the first to write wins, the other is stopped", async () => {
  const results: any[] = [];
  const res = await withFetch((url, body, init) => {
    const name = rpcName(url);
    if (name === "candidates") {
      assertEquals(body.p_tier, "chat");
      return json([slot(1, "gemini", "gemini-3.6-flash"), slot(2, "groq", "openai/gpt-oss-120b")]);
    }
    if (name === "slot_result") return (results.push(body), json(null));
    if (url.hostname === "generativelanguage.googleapis.com") {
      // never writes: hangs until stopped
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
      );
    }
    if (url.hostname === "api.groq.com") return sse(['{"mod":"none","reply":"', "سلام", '"}'], 50);
    return json(null);
  }, () =>
    pool.complete([{ role: "user", content: "سلام" }], {
      maxTokens: 300,
      budgetMs: 5000,
      callTimeoutMs: 4000,
      attempts: 3,
      raw: true,
      tier: "chat",
      raceAfterMs: 30,
    }));
  assert(res.ok, JSON.stringify(res));
  assertEquals((res as any).provider, "groq");
  const by = Object.fromEntries(results.map((r) => [r.p_key_id ?? r.p_key, r.p_outcome]));
  assertEquals(by[2], "ok");
  assertEquals(by[1], "cancel", "the stopped one is not a failure");
  assertEquals(results.find((r) => r.p_outcome === "ok").p_tokens, 50);
});

Deno.test("race: a background job asks with its tier; nothing tried → untried (stickers stop for now)", async () => {
  const res = await withFetch((url, body) => {
    if (rpcName(url) === "candidates") {
      assertEquals(body.p_tier, "bg");
      return json([]);
    }
    if (rpcName(url) === "capacity") return json({ available: 3 });
    return json(null);
  }, () =>
    pool.complete([{ role: "user", content: "x" }], {
      maxTokens: 100,
      budgetMs: 3000,
      callTimeoutMs: 2000,
      attempts: 2,
      tier: "bg",
    }));
  assertEquals(res.ok, false);
  assertEquals((res as any).untried, true);
});

// ─── the live message ────────────────────────────────────────────────────────────────
const tgOk = (result: unknown) => json({ ok: true, result });

Deno.test("live (group): the first words go out as a reply, the same message is edited, the last edit is final", async () => {
  await withFetch((url) => {
    const m = tgMethod(url);
    if (m === "sendMessage") return tgOk({ message_id: 900, chat: { id: -100 } });
    if (m) return tgOk(true);
    return json(null);
  }, async (calls) => {
    const lr = new live.LiveReply({
      mode: "edit",
      body: { chat_id: -100, reply_parameters: { message_id: 5 } },
      keepMin: 15,
    });
    lr.push("سلام"); // too short: nothing yet
    await new Promise((r) => setTimeout(r, 5));
    assertEquals(lr.started, false);
    lr.push("سلام رفیق! امروز چطوری؟ یه دست");
    await new Promise((r) => setTimeout(r, 20));
    assert(lr.started);
    const sent = await lr.finish("سلام رفیق! امروز چطوری؟ یه دست دوز بزنیم؟ 😎", { reply_markup: { x: 1 } });
    assertEquals(sent, { message_id: 900 });
    const tg = calls.filter((c) => tgMethod(c.url));
    assertEquals(tgMethod(tg[0].url), "sendMessage");
    assert(tg[0].body.text.endsWith(live.CURSOR) && tg[0].body.reply_parameters.message_id === 5);
    const last = tg[tg.length - 1];
    assertEquals(tgMethod(last.url), "editMessageText");
    assertEquals([last.body.message_id, last.body.text], [900, "سلام رفیق! امروز چطوری؟ یه دست دوز بزنیم؟ 😎"]);
    assertEquals(last.body.reply_markup, { x: 1 });
    assertEquals(tg.filter((c) => tgMethod(c.url) === "sendMessage").length, 1, "one message only");
  });
});

Deno.test("live (group): a turn that ends without the text deletes what was shown", async () => {
  await withFetch((url) => {
    const m = tgMethod(url);
    if (m === "sendMessage") return tgOk({ message_id: 901, chat: { id: -100 } });
    return m ? tgOk(true) : json(null);
  }, async (calls) => {
    const lr = new live.LiveReply({ mode: "edit", body: { chat_id: -100 }, keepMin: 15 });
    lr.push("یه متن به اندازه‌ی کافی بلند");
    await new Promise((r) => setTimeout(r, 20));
    await lr.cancel();
    const del = calls.find((c) => tgMethod(c.url) === "deleteMessage");
    assertEquals(del?.body, { chat_id: -100, message_id: 901 });
  });
});

Deno.test("live (private): sendMessageDraft while writing, then one real message", async () => {
  await withFetch((url) => {
    const m = tgMethod(url);
    if (m === "sendMessage") return tgOk({ message_id: 77, chat: { id: 111 } });
    return m ? tgOk(true) : json(null);
  }, async (calls) => {
    assertEquals(live.liveMode(111), "draft");
    assertEquals(live.liveMode(-1001), "edit");
    const lr = new live.LiveReply({ mode: "draft", body: { chat_id: 111 }, keepMin: 15 });
    lr.push("سلام! این یه جواب آزمایشیه که");
    await new Promise((r) => setTimeout(r, 20));
    await lr.finish("سلام! این یه جواب آزمایشیه که کامل شد.");
    const draft = calls.find((c) => tgMethod(c.url) === "sendMessageDraft");
    assert(draft && draft.body.chat_id === 111 && Number(draft.body.draft_id) > 0, JSON.stringify(draft?.body));
    const real = calls.filter((c) => tgMethod(c.url) === "sendMessage");
    assertEquals(real.length, 1);
    assertEquals(real[0].body.text, "سلام! این یه جواب آزمایشیه که کامل شد.");
  });
});

// ─── /ai: usage and the reserve ──────────────────────────────────────────────────────
Deno.test("/ai usage: per model against the limits, the reserve with ➖ / ➕, the sticker cap and the speed", () => {
  const v = admin.usageView({
    settings: { ai_reserve: 40, sticker_daily: 60 },
    sticker_left: 42,
    today: { sticker_tried: 18 },
    latency: { n: 12, first: 1800, total: 3900, p90: 2600 },
    usage: [
      { provider: "gemini", model: "gemini-3.5-flash-lite", keys: 4, req: 700, tok: 0, cap_req: 1000, cap_tok: 0 },
      {
        provider: "groq",
        model: "openai/gpt-oss-120b",
        keys: 2,
        req: 100,
        tok: 50_000,
        cap_req: 2000,
        cap_tok: 400_000,
        learned: true,
      },
    ],
  });
  assert(v.text.includes("gemini-3.5-flash-lite") && v.text.includes("۷۰۰/۱۰۰۰") && v.text.includes("🔴"), v.text);
  assert(v.text.includes("🟢") && v.text.includes("📏"), v.text);
  assert(v.text.includes("ذخیره‌ی گپ: ۴۰٪") && v.text.includes("تا ۸۰٪") && v.text.includes("تا ۶۰٪"), v.text);
  assert(v.text.includes("حداکثر ۶۰ در روز") && v.text.includes("۴۲ مونده"), v.text);
  assert(v.text.includes("اولین کلمه ۱٫۸ ث"), v.text);
  const row = v.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data);
  assertEquals([row[0], row[2]], ["ai:r:-", "ai:r:+"]);
});

void FAKE_ENV;
