// A fake "world" for running Edge Functions offline and deterministically.
//
// It replaces fetch (Telegram, Supabase REST/RPC, other Edge Functions), the clock,
// Math.random, setTimeout and console.error, and records every outgoing call so two
// implementations of the same function can be compared call-by-call.
// deno-lint-ignore-file no-explicit-any

export const FAKE_ENV: Record<string, string> = {
  SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  TELEGRAM_BOT_TOKEN: "8000000001:TEST_TOKEN",
  TELEGRAM_WEBHOOK_SECRET: "hook-secret",
  TELEGRAM_ADMIN_IDS: "111,222",
  UHM_JOB_SECRET: "job-secret",
  UHM_FUN_SETUP_SECRET: "setup-secret",
};
export const BOT_ID = 8000000001;

export function installEnv() {
  for (const [k, v] of Object.entries(FAKE_ENV)) Deno.env.set(k, v);
  Deno.env.delete("UHM_WD_TEST");
}

/** Value returned by a scripted responder. `undefined` = use the default. */
export type Reply =
  | undefined
  | unknown
  | {
    __status: number;
    __body?: unknown;
    /** A raw body: text, or bytes for downloaded files (e.g. a ZIP). */
    __text?: string | Uint8Array<ArrayBuffer>;
    __headers?: Record<string, string>;
  };

export type DbResponder = (
  key: string,
  body: any,
  url: URL,
  method: string,
) => Reply;
export type TgResponder = (method: string, body: any) => Reply;
export type FnResponder = (slug: string, body: string) => Reply;

export interface Scenario {
  name: string;
  /** Request sent to the function under test. */
  request: {
    method?: string;
    path?: string; // query string etc, appended to the function URL
    headers?: Record<string, string>;
    body?: unknown; // object -> JSON, string -> raw
  };
  /** Supabase responses, keyed by "rpc:<name>" or "<METHOD> <table>". */
  db?: Record<string, unknown | ((body: any, url: URL) => unknown)>;
  /** Telegram results keyed by method name (value = `result`, or {__status, __body}). */
  tg?: Record<string, unknown | ((body: any, n: number) => unknown)>;
  /** Responses of other Edge Functions keyed by slug. */
  fn?: Record<string, unknown>;
  /** Responses of external HTTP APIs keyed by host name (e.g. AI providers). */
  http?: Record<string, unknown | ((body: any, url: URL, headers: Record<string, string>) => unknown)>;
  /** Fixed wall clock for this scenario (ISO). */
  now?: string;
  seed?: number;
  /**
   * Intentional behaviour change that is not deployed yet (what changed). gate_parity_test.ts skips
   * the scenario while its slug is in tests/parity-pending.json; after the deploy it is compared again.
   */
  changes?: string;
}

export interface TraceEntry {
  kind: "fetch" | "console" | "response";
  [k: string]: unknown;
}

const realFetch = globalThis.fetch;
const RealDate = Date;
const realRandom = Math.random;
const realSetTimeout = globalThis.setTimeout;
const realConsoleError = console.error;
const realConsoleLog = console.log;

let current: {
  scenario: Scenario;
  trace: TraceEntry[];
  tgCount: number;
  nowMs: number;
} | null = null;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class FakeDate extends RealDate {
  constructor(...args: any[]) {
    super(...((args.length === 0 ? [current ? current.nowMs : RealDate.now()] : args) as [any]));
  }
  static override now() {
    return current ? current.nowMs : RealDate.now();
  }
}

function jsonResponse(value: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(value === undefined ? "" : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });
}

function materialize(reply: any, fallback: () => Response): Response {
  if (reply === undefined) return fallback();
  if (reply && typeof reply === "object" && "__status" in reply) {
    if ("__text" in reply) {
      return new Response(reply.__text, { status: reply.__status, headers: reply.__headers });
    }
    return jsonResponse(reply.__body ?? null, reply.__status, reply.__headers);
  }
  return jsonResponse(reply);
}

async function serializeBody(body: unknown): Promise<unknown> {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }
  if (body instanceof FormData) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of body.entries()) {
      out[k] = typeof v === "string" ? v : { file: (v as File).name, type: v.type, text: await v.text() };
    }
    return out;
  }
  return String(body);
}

function headerRecord(h: HeadersInit | undefined) {
  const out: Record<string, string> = {};
  new Headers(h).forEach((v, k) => (out[k] = v));
  return out;
}

async function fakeFetch(input: any, init: RequestInit = {}): Promise<Response> {
  if (!current) throw new Error("fake fetch used outside a scenario");
  const s = current.scenario;
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method || "GET").toUpperCase();
  const body = await serializeBody(init.body);
  current.trace.push({
    kind: "fetch",
    method,
    url: url.toString(),
    headers: headerRecord(init.headers),
    body,
    signal: init.signal ? "yes" : "no",
  });

  if (url.hostname === "api.telegram.org") {
    const tgMethod = url.pathname.split("/").pop() || "";
    const n = ++current.tgCount;
    const override = s.tg?.[tgMethod];
    const reply = typeof override === "function" ? (override as any)(body, n) : override;
    return materialize(
      reply === undefined ? undefined : (reply && typeof reply === "object" &&
          "__status" in (reply as any))
        ? reply
        : { __status: 200, __body: { ok: true, result: reply } },
      () => jsonResponse({ ok: true, result: defaultTg(tgMethod, body, n) }),
    );
  }

  if (url.pathname.startsWith("/functions/v1/")) {
    const slug = url.pathname.slice("/functions/v1/".length);
    const reply = s.fn?.[slug];
    if (typeof reply === "string") return new Response(reply);
    return materialize(reply, () => jsonResponse({ handled: false }));
  }

  if (url.pathname.startsWith("/rest/v1/")) {
    const rest = url.pathname.slice("/rest/v1/".length);
    const key = rest.startsWith("rpc/") ? `rpc:${rest.slice(4)}` : `${method} ${rest}`;
    const entry = s.db?.[key];
    const reply = typeof entry === "function" ? (entry as any)(body, url) : entry;
    return materialize(reply, () => jsonResponse(null));
  }

  const ext = s.http?.[url.hostname];
  if (ext !== undefined) {
    const reply = typeof ext === "function" ? (ext as any)(body, url, headerRecord(init.headers)) : ext;
    if (reply instanceof Error) throw reply;
    return materialize(reply, () => jsonResponse(null, 404));
  }

  throw new Error("unexpected fetch " + url);
}

function defaultTg(method: string, body: any, n: number): unknown {
  const date = Math.floor(FakeDate.now() / 1000);
  switch (method) {
    case "getChatMember":
      return { status: "member", user: { id: body?.user_id } };
    case "getMyCommands":
      return [];
    case "getWebhookInfo":
      return {
        url: "https://proj.supabase.co/functions/v1/uhm-group-fun",
        pending_update_count: 0,
      };
    case "sendDice":
      return { message_id: 5000 + n, date, dice: { value: 4 } };
    case "sendMessage":
    case "sendDocument":
    case "sendPhoto":
      return { message_id: 5000 + n, date, chat: { id: body?.chat_id } };
    default:
      return true;
  }
}

/** Run one scenario against a captured Deno.serve handler and return its trace. */
export async function runScenario(
  handler: (req: Request) => Promise<Response> | Response,
  slug: string,
  s: Scenario,
): Promise<TraceEntry[]> {
  current = {
    scenario: s,
    trace: [],
    tgCount: 0,
    nowMs: RealDate.parse(s.now || "2026-12-05T10:00:03.000Z"),
  };
  const rnd = mulberry32(s.seed ?? 42);
  Math.random = rnd;
  (globalThis as any).Date = FakeDate;
  (globalThis as any).fetch = fakeFetch;
  // no real waiting: a 0 ms timer runs as a microtask; a longer one (a race / a time limit) as
  // the next macrotask, so the fake answers (microtasks) that are already on their way win it
  (globalThis as any).setTimeout = (fn: () => void, ms?: number) => {
    if (!ms || ms <= 0) {
      queueMicrotask(fn);
      return 0;
    }
    return realSetTimeout(fn, 0);
  };
  console.error = (...args: unknown[]) => current!.trace.push({ kind: "console", args: args.map(String) });
  console.log = console.error;
  try {
    const r = s.request;
    const headers = new Headers(r.headers || {});
    const body = r.body === undefined ? undefined : typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    const req = new Request(
      `https://proj.supabase.co/functions/v1/${slug}${r.path || ""}`,
      { method: r.method || "POST", headers, body },
    );
    let status = 0, text = "";
    try {
      const res = await handler(req);
      status = res.status;
      text = await res.text();
    } catch (e) {
      status = -1;
      text = "THROWN " + String(e);
    }
    current.trace.push({ kind: "response", status, text });
    return current.trace;
  } finally {
    current = null;
    Math.random = realRandom;
    (globalThis as any).Date = RealDate;
    (globalThis as any).fetch = realFetch;
    (globalThis as any).setTimeout = realSetTimeout;
    console.error = realConsoleError;
    console.log = realConsoleLog;
  }
}

/** Import a module that calls Deno.serve() at load time and return its handler. */
export async function loadHandler(
  specifier: string,
): Promise<(req: Request) => Promise<Response>> {
  installEnv();
  const realServe = Deno.serve;
  let captured: any = null;
  (Deno as any).serve = (a: any, b?: any) => {
    captured = typeof a === "function" ? a : b ?? a.handler;
    return { finished: Promise.resolve(), shutdown() {}, ref() {}, unref() {} };
  };
  try {
    await import(specifier);
  } finally {
    (Deno as any).serve = realServe;
  }
  if (!captured) throw new Error(`${specifier} did not call Deno.serve`);
  return captured;
}
