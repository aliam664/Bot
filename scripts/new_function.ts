// Scaffold a new Edge Function with the project's standard layout.
//
//   deno task new-function <name> [--kind webhook|job] [--next <slug>] [--dry-run]
//
//   deno task new-function quiz                    # uhm-quiz: Telegram updates, chain hop
//   deno task new-function quiz --next uhm-wordle  # forward unhandled updates to uhm-wordle
//   deno task new-function daily-report --kind job # uhm-daily-report: pg_cron worker
//
// It creates supabase/functions/<slug>/ (index.ts, clients.ts, ...), a starter test in
// tests/functions/<slug>_test.ts, and registers the function in supabase/config.toml.
// Nothing is deployed. See docs/ADDING_FEATURES.md for the next steps.

const ROOT = new URL("../", import.meta.url);
const KINDS = ["webhook", "job"] as const;
type Kind = typeof KINDS[number];

function usage(msg?: string): never {
  if (msg) console.error("error: " + msg + "\n");
  console.error("usage: deno task new-function <name> [--kind webhook|job] [--next <slug>] [--dry-run]");
  Deno.exit(msg ? 1 : 0);
}

function parseArgs(args: string[]) {
  let name = "", kind: Kind = "webhook", next = "uhm-analytics-gateway", dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") usage();
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--kind") kind = args[++i] as Kind;
    else if (a === "--next") next = args[++i] || "";
    else if (a.startsWith("-")) usage("unknown option " + a);
    else if (!name) name = a;
    else usage("unexpected argument " + a);
  }
  if (!name) usage("missing <name>");
  if (!KINDS.includes(kind)) usage("--kind must be webhook or job");
  const slug = name.startsWith("uhm-") ? name : "uhm-" + name;
  if (!/^uhm-[a-z][a-z0-9-]*[a-z0-9]$/.test(slug)) usage("name must be lowercase letters, digits and dashes");
  if (!/^uhm-[a-z0-9-]+$/.test(next)) usage("--next must be a function slug like uhm-analytics-gateway");
  return { slug, kind, next, dryRun };
}

/** "uhm-daily-report" -> { short: "daily-report", command: "daily_report", prefix: "uhm_daily_report_" } */
function names(slug: string) {
  const short = slug.slice(4);
  const snake = short.replace(/-/g, "_");
  return { short, command: snake.slice(0, 32), prefix: `uhm_${snake}_` };
}

function webhookFiles(slug: string, next: string): Record<string, string> {
  const { short, command, prefix } = names(slug);
  return {
    "index.ts": `// ${slug} — Telegram webhook hop.
// Handles its own commands/buttons and forwards every other update to ${next}.
import { BOT_TOKEN, SERVICE_ROLE_KEY, SUPABASE_URL, WEBHOOK_SECRET } from "../_shared/env.ts";
import { errorResponse, guard, ok, WEBHOOK_HEADER } from "../_shared/http.ts";
import { handleUpdate } from "./router.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, WEBHOOK_SECRET],
    header: WEBHOOK_HEADER,
    secret: WEBHOOK_SECRET,
  });
  if (denied) return denied;
  try {
    await handleUpdate(await req.json());
    return ok();
  } catch (err) {
    console.error("${short} failure", String(err));
    return errorResponse();
  }
});
`,
    "clients.ts": `// Database + Telegram clients of ${slug}.
import { createRest } from "../_shared/supabase.ts";
import { createTelegram, isNotModified } from "../_shared/telegram.ts";

/** PostgREST client (service role). Paths like "uhm_table?select=*" or "rpc/uhm_fn". */
export const db = createRest({
  fail: (res, path) => {
    console.error("${short} database", path, res.status);
    return Error("database error");
  },
});

/** ${prefix}* SQL functions: rpc("take", { p_limit: 10 }) calls ${prefix}take. */
export const rpc = (name: string, body: Record<string, unknown> = {}) =>
  db(\`rpc/${prefix}\${name}\`, { method: "POST", body });

/** Bot API client: tg("sendMessage", {...}) returns \`result\` or throws. */
export const tg = createTelegram({
  fail: (method, res, data) => {
    if (method === "editMessageText" && isNotModified(data)) return null;
    console.error("${short} telegram", method, res.status, data?.description || "");
    return Error("telegram error");
  },
});

/** Answer a callback query, ignoring errors (e.g. too old). */
export async function answer(q: any, text = "", show_alert = false) {
  try {
    await tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert });
  } catch (_) { /* best effort */ }
}
`,
    "router.ts": `// Routes one Telegram update: "${command.slice(0, 6)}:*" buttons and /${command};
// everything else goes on to ${next}.
import { commandRegex } from "../_shared/bot.ts";
import { forwardUpdate } from "../_shared/http.ts";
import { handleCallback, handleCommand } from "./handlers.ts";

/** Next hop of the webhook chain. */
const NEXT = "${next}";
/** Callback data prefix owned by this function (keep it unique, max 64 bytes per button). */
export const CB = "${command.slice(0, 6)}:";
const COMMAND = commandRegex(["${command}"]);

async function forward(update: unknown) {
  const r = await forwardUpdate(NEXT, update);
  const t = await r.text();
  if (!r.ok || t === "Error") throw Error(NEXT + " failed");
}

export async function handleUpdate(u: any) {
  const m = u.message;
  const q = u.callback_query;
  if (q?.data?.startsWith(CB)) return handleCallback(q, q.data.slice(CB.length));
  if (m?.from?.id && !m.from.is_bot && COMMAND.test(String(m.text || "").trim())) return handleCommand(m);
  await forward(u);
}
`,
    "handlers.ts": `// What ${slug} actually does. Split into more modules as it grows
// (render.ts for texts/keyboards, game.ts for rules, ...).
import { button, keyboard } from "../_shared/keyboard.ts";
import { faNum, playerName } from "../_shared/text.ts";
import { answer, tg } from "./clients.ts";

/** /${command} */
export async function handleCommand(m: any) {
  await tg("sendMessage", {
    chat_id: m.chat.id,
    reply_to_message_id: m.message_id,
    text: \`سلام \${playerName(m.from)}! 👋\`,
    reply_markup: keyboard([[button("👍 " + faNum(0), "${command.slice(0, 6)}:like:0")]]),
  });
}

/** Buttons whose callback_data starts with the router's CB prefix. \`data\` is the rest. */
export async function handleCallback(q: any, data: string) {
  const [action, count] = data.split(":");
  if (action !== "like" || !q.message) return answer(q);
  const n = (Number(count) || 0) + 1;
  await tg("editMessageReplyMarkup", {
    chat_id: q.message.chat.id,
    message_id: q.message.message_id,
    reply_markup: keyboard([[button("👍 " + faNum(n), "${command.slice(0, 6)}:like:" + n)]]),
  });
  await answer(q, "ثبت شد");
}
`,
  };
}

function webhookTest(slug: string, next: string): string {
  const { command } = names(slug);
  const cb = command.slice(0, 6);
  return `// Behaviour tests for ${slug}.
import { assertEquals } from "../support/assert.ts";
import { forwards, response, runFunction, telegramCalls } from "../support/harness.ts";
import { badHook, callback, groupMsg, hook } from "../support/updates.ts";

const SLUG = "${slug}";

Deno.test("${slug}: rejects GET and a wrong secret", async () => {
  assertEquals(response(await runFunction(SLUG, { name: "get", request: { method: "GET" } })).status, 405);
  assertEquals(response(await runFunction(SLUG, { name: "bad", request: { headers: badHook, body: {} } })).status, 401);
});

Deno.test("${slug}: /${command} replies", async () => {
  const trace = await runFunction(SLUG, { name: "cmd", request: { headers: hook, body: groupMsg("/${command}") } });
  assertEquals(response(trace), { status: 200, text: "ok" });
  assertEquals(telegramCalls(trace).map((c) => c.method), ["sendMessage"]);
  assertEquals(forwards(trace), []);
});

Deno.test("${slug}: like button", async () => {
  const trace = await runFunction(SLUG, { name: "cb", request: { headers: hook, body: callback("${cb}:like:2") } });
  assertEquals(telegramCalls(trace).map((c) => c.method), ["editMessageReplyMarkup", "answerCallbackQuery"]);
  assertEquals(telegramCalls(trace)[0].body.reply_markup.inline_keyboard[0][0].callback_data, "${cb}:like:3");
});

Deno.test("${slug}: other updates go to ${next}", async () => {
  const trace = await runFunction(SLUG, { name: "fwd", request: { headers: hook, body: groupMsg("hello") } });
  assertEquals(forwards(trace).map((f) => f.slug), ["${next}"]);
  assertEquals(telegramCalls(trace), []);
});
`;
}

function jobFiles(slug: string): Record<string, string> {
  const { short, prefix } = names(slug);
  return {
    "index.ts": `// ${slug} — cron worker (x-uhm-job-secret), called by pg_cron.
import { BOT_TOKEN, JOB_SECRET, SERVICE_ROLE_KEY, SUPABASE_URL } from "../_shared/env.ts";
import { guard, JOB_HEADER, jobError } from "../_shared/http.ts";
import { run } from "./worker.ts";

Deno.serve(async (req) => {
  const denied = guard(req, {
    required: [SUPABASE_URL, SERVICE_ROLE_KEY, BOT_TOKEN, JOB_SECRET],
    header: JOB_HEADER,
    secret: JOB_SECRET,
  });
  if (denied) return denied;
  try {
    return Response.json(await run());
  } catch (e) {
    console.error("${short} failure", String(e));
    return jobError();
  }
});
`,
    "worker.ts": `// One run of ${slug}: take a batch of work from the database, do it, report back.
// Keep each run short (pg_cron calls it again next minute) and idempotent.
import { createRpc } from "../_shared/supabase.ts";
import { callTelegram } from "../_shared/telegram.ts";

/** ${prefix}* SQL functions. */
const rpc = createRpc("${prefix}", (res, name) => Error("${short} database " + name + " " + res.status));

interface Item {
  id: number;
  chat_id: number;
  text: string;
}

export async function run() {
  const items: Item[] = await rpc("take", { p_limit: 20 });
  let sent = 0, failed = 0;
  for (const x of items) {
    const { res, data } = await callTelegram("sendMessage", { chat_id: x.chat_id, text: x.text });
    const ok = res.ok && data.ok;
    await rpc("finish", { p_id: x.id, p_ok: ok, p_error: ok ? null : String(data.description || res.status) });
    ok ? sent++ : failed++;
  }
  return { taken: items.length, sent, failed };
}
`,
  };
}

function jobTest(slug: string): string {
  const { prefix } = names(slug);
  return `// Behaviour tests for ${slug}.
import { assertEquals } from "../support/assert.ts";
import { dbCalls, response, runFunction, telegramCalls } from "../support/harness.ts";
import { hook, job } from "../support/updates.ts";

const SLUG = "${slug}";

Deno.test("${slug}: needs the job secret", async () => {
  assertEquals(response(await runFunction(SLUG, { name: "get", request: { method: "GET" } })).status, 405);
  assertEquals(response(await runFunction(SLUG, { name: "hook", request: { headers: hook, body: {} } })).status, 401);
});

Deno.test("${slug}: processes a batch", async () => {
  const trace = await runFunction(SLUG, {
    name: "run",
    request: { headers: job, body: {} },
    db: { "rpc:${prefix}take": [{ id: 1, chat_id: 5, text: "hi" }, { id: 2, chat_id: 6, text: "yo" }] },
    tg: {
      sendMessage: (b: any) =>
        b.chat_id === 6 ? { __status: 403, __body: { ok: false, description: "blocked" } } : undefined,
    },
  });
  assertEquals(response(trace), { status: 200, text: JSON.stringify({ taken: 2, sent: 1, failed: 1 }) });
  assertEquals(telegramCalls(trace).length, 2);
  assertEquals(dbCalls(trace).map((c) => c.path), [
    "rpc/${prefix}take",
    "rpc/${prefix}finish",
    "rpc/${prefix}finish",
  ]);
});

Deno.test("${slug}: database failure -> 500", async () => {
  const trace = await runFunction(SLUG, {
    name: "fail",
    request: { headers: job, body: {} },
    db: { "rpc:${prefix}take": { __status: 500, __text: "boom" } },
  });
  assertEquals(response(trace).status, 500);
});
`;
}

async function exists(url: URL) {
  try {
    await Deno.stat(url);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { slug, kind, next, dryRun } = parseArgs(Deno.args);
  const dir = new URL(`supabase/functions/${slug}/`, ROOT);
  if (await exists(dir)) usage(`supabase/functions/${slug} already exists`);

  const files: Record<string, string> = {};
  for (const [name, body] of Object.entries(kind === "job" ? jobFiles(slug) : webhookFiles(slug, next))) {
    files[`supabase/functions/${slug}/${name}`] = body;
  }
  files[`tests/functions/${slug}_test.ts`] = kind === "job" ? jobTest(slug) : webhookTest(slug, next);

  const configUrl = new URL("supabase/config.toml", ROOT);
  const config = await Deno.readTextFile(configUrl);
  const section = `[functions.${slug}]`;
  const addConfig = !config.includes(section);

  for (const [path, body] of Object.entries(files)) {
    console.log((dryRun ? "would create " : "created ") + path);
    if (!dryRun) {
      const url = new URL(path, ROOT);
      await Deno.mkdir(new URL("./", url), { recursive: true });
      await Deno.writeTextFile(url, body, { createNew: true });
    }
  }
  if (!dryRun) {
    // Format the generated code with the repo's settings (line width depends on the name).
    const paths = Object.keys(files).map((p) => new URL(p, ROOT).pathname);
    try {
      await new Deno.Command(Deno.execPath(), { args: ["fmt", "--quiet", ...paths], cwd: ROOT }).output();
    } catch (e) {
      console.error("note: could not run deno fmt (" + String(e) + "); run `deno task fmt` yourself");
    }
  }
  if (addConfig) {
    console.log((dryRun ? "would add " : "added ") + section + " to supabase/config.toml");
    if (!dryRun) await Deno.writeTextFile(configUrl, config.trimEnd() + `\n\n${section}\nverify_jwt = false\n`);
  }

  const { prefix } = names(slug);
  console.log(`
Next steps (details: docs/ADDING_FEATURES.md):
  1. deno task test                      # the starter tests must pass
  2. write the real logic; SQL functions go in a new migration named ${prefix}*`);
  if (kind === "webhook") {
    console.log(`  3. plug it into the webhook chain: in the function that should hand updates to ${slug},
     change its NEXT constant to "${slug}" (this one forwards to "${next}")
  4. add the slug to tests/parity-pending.json if that changed an existing function`);
  } else {
    console.log(`  3. schedule it with pg_cron in a migration (copy a job from supabase/snapshots/cron_jobs.sql
     and change the URL to /functions/v1/${slug})`);
  }
  console.log('  5. deploy: Actions → "Supabase deploy" (manual) once the PR is merged');
}

if (import.meta.main) await main();
