// Helpers for behaviour tests of a single Edge Function (no live copy needed).
//
//   const trace = await runFunction("uhm-example", { name: "ping", request: { headers: hook, body: update } });
//   assertEquals(telegramCalls(trace).map((c) => c.method), ["sendMessage"]);
//
// The function runs against the same fake world as the parity tests: Telegram, the
// database and other Edge Functions are scripted through the scenario (see Scenario in
// world.ts), and every outgoing request is recorded in the returned trace.
// deno-lint-ignore-file no-explicit-any
import { sourceEntry } from "./suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "./world.ts";

const handlers = new Map<string, Promise<(req: Request) => Promise<Response>>>();

/** Run one scenario against supabase/functions/<slug>/index.ts. */
export async function runFunction(slug: string, scenario: Scenario): Promise<TraceEntry[]> {
  if (!handlers.has(slug)) handlers.set(slug, loadHandler(sourceEntry(slug)));
  return runScenario(await handlers.get(slug)!, slug, scenario);
}

/** Final HTTP response of the function. */
export function response(trace: TraceEntry[]): { status: number; text: string } {
  const r: any = trace.find((e) => e.kind === "response");
  return { status: r?.status, text: r?.text };
}

/** Bot API calls in order: { method, body }. */
export function telegramCalls(trace: TraceEntry[]): { method: string; body: any }[] {
  return trace
    .filter((e: any) => e.kind === "fetch" && new URL(e.url).hostname === "api.telegram.org")
    .map((e: any) => ({ method: new URL(e.url).pathname.split("/").pop()!, body: e.body }));
}

/** Supabase REST/RPC calls in order: { method, path, body } (path like "rpc/uhm_x_take"). */
export function dbCalls(trace: TraceEntry[]): { method: string; path: string; body: any }[] {
  return trace
    .filter((e: any) => e.kind === "fetch" && new URL(e.url).pathname.startsWith("/rest/v1/"))
    .map((e: any) => {
      const u = new URL(e.url);
      return { method: e.method, path: u.pathname.slice("/rest/v1/".length) + u.search, body: e.body };
    });
}

/** Updates forwarded to other Edge Functions: { slug, body }. */
export function forwards(trace: TraceEntry[]): { slug: string; body: any }[] {
  return trace
    .filter((e: any) => e.kind === "fetch" && new URL(e.url).pathname.startsWith("/functions/v1/"))
    .map((e: any) => ({ slug: new URL(e.url).pathname.slice("/functions/v1/".length), body: e.body }));
}

/** Lines written with console.error / console.log. */
export function logs(trace: TraceEntry[]): string[] {
  return trace.filter((e) => e.kind === "console").map((e: any) => e.args.join(" "));
}
