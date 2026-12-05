// Small HTTP helpers for Deno.serve handlers.
import { SUPABASE_URL, WEBHOOK_SECRET } from "./env.ts";

/** Header Telegram (and our own function chain) uses to prove the request is ours. */
export const WEBHOOK_HEADER = "x-telegram-bot-api-secret-token";
/** Header pg_cron uses for scheduled jobs. */
export const JOB_HEADER = "x-uhm-job-secret";

export const methodNotAllowed = () => new Response("Method not allowed", { status: 405 });
export const notConfigured = () => new Response("Not configured", { status: 503 });
export const unauthorized = () => new Response("Unauthorized", { status: 401 });
export const jobError = () => new Response("Job error", { status: 500 });
export const errorResponse = (status = 500) => new Response("Error", { status });
export const ok = () => new Response("ok");

/**
 * The standard checks every endpoint starts with:
 *   1. only POST  -> 405
 *   2. every required config value present -> otherwise 503
 *   3. the secret header matches -> otherwise 401
 * Returns the error response, or null when the request may continue.
 */
export function guard(
  req: Request,
  opts: { required: unknown[]; header: string; secret: string },
): Response | null {
  if (req.method !== "POST") return methodNotAllowed();
  if (opts.required.some((v) => !v)) return notConfigured();
  if (req.headers.get(opts.header) !== opts.secret) return unauthorized();
  return null;
}

/** POST a Telegram update to the next Edge Function of the webhook chain. */
export function forwardUpdate(slug: string, update: unknown): Promise<Response> {
  return fetch(`${SUPABASE_URL}/functions/v1/${slug}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [WEBHOOK_HEADER]: WEBHOOK_SECRET },
    body: JSON.stringify(update),
  });
}
