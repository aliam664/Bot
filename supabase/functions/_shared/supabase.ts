// Service-role access to the Supabase database through PostgREST.
// All database logic lives in SQL functions (rpc) — see supabase/migrations.
import { SERVICE_ROLE_KEY, SUPABASE_URL } from "./env.ts";

/** Headers for a service-role PostgREST request. */
export function serviceHeaders(prefer?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
  if (prefer) h.Prefer = prefer;
  return h;
}

/** Turns a failed response into the Error to throw (may log first). */
export type DbFailure = (res: Response, what: string) => Error | Promise<Error>;

/**
 * `rpc(name, body)` → POST /rest/v1/rpc/<prefix><name>, returns the parsed JSON.
 * Example: createRpc("uhm_rank_", ...)("take", { p_limit: 3 }) calls uhm_rank_take.
 * parse "text" turns an empty response into null instead of throwing.
 */
export function createRpc(prefix: string, fail: DbFailure, parse: "json" | "text" = "json") {
  return async function rpc(name: string, body: Record<string, unknown> = {}): Promise<any> {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${prefix}${name}`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await fail(res, name);
    if (parse === "json") return res.json();
    const text = await res.text();
    return text ? JSON.parse(text) : null; // void SQL functions answer with an empty body
  };
}

export interface RestRequest {
  method?: string;
  body?: unknown;
  /** Overrides the client's default Prefer header. */
  prefer?: string;
}

/**
 * Generic PostgREST client: `rest("uhm_table?col=eq.1")`, `rest("rpc/fn", { method: "POST", body })`.
 * Empty responses become null.
 */
export function createRest(opts: { prefer?: string | null; parse?: "text" | "json"; fail: DbFailure }) {
  const { prefer = "return=representation", parse = "text", fail } = opts;
  return async function rest(path: string, req: RestRequest = {}): Promise<any> {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method: req.method || "GET",
      headers: serviceHeaders(req.prefer || prefer),
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
    });
    if (!res.ok) throw await fail(res, path);
    if (parse === "json") return await res.json();
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
}
