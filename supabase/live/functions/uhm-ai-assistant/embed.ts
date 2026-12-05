// Semantic search for the knowledge base: Gemini embeddings (a Gemini key of the pool;
// embeddings have their own free quota, separate from chat).
//
//   • every card: one vector of "problem — keywords", made by the cron job in batches;
//   • every question that misses the answer cache: one vector, compared in the database
//     (pgvector, cosine) with the cards' vectors.
// Without a Gemini key (or when it fails) everything falls back to full-text search.
import { rpc } from "./clients.ts";

/** Preferred first; the next one is used only when a model is gone (404). */
export const EMBED_MODELS = ["gemini-embedding-2", "gemini-embedding-001"];
export const EMBED_DIMS = 768;
const BATCH = 100;
const API = "https://generativelanguage.googleapis.com/v1beta/models";

export interface Embedded {
  /** Stored with each card vector: only vectors of the same model are compared. */
  model: string;
  vectors: number[][];
}

const modelTag = (m: string) => `${m}@${EMBED_DIMS}`;

async function call(model: string, secret: string, texts: string[], timeoutMs: number) {
  const res = await fetch(`${API}/${model}:batchEmbedContents`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": secret },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${model}`,
        content: { parts: [{ text: text.slice(0, 2000) }] },
        taskType: "SEMANTIC_SIMILARITY",
        outputDimensionality: EMBED_DIMS,
      })),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/** Vectors for `texts` (same order), or null when no Gemini key / the call failed. */
export async function embed(texts: string[], timeoutMs = 8000): Promise<Embedded | null> {
  if (!texts.length) return { model: modelTag(EMBED_MODELS[0]), vectors: [] };
  const key = await rpc("kb_emb_key").catch(() => null);
  if (!key?.secret) return null;
  for (const model of EMBED_MODELS) {
    const vectors: number[][] = [];
    let gone = false;
    try {
      for (let i = 0; i < texts.length; i += BATCH) {
        const r = await call(model, key.secret, texts.slice(i, i + BATCH), timeoutMs);
        if (r.status === 404) {
          gone = true;
          break;
        }
        const list = r.data?.embeddings;
        if (r.status !== 200 || !Array.isArray(list) || list.length !== Math.min(BATCH, texts.length - i)) return null;
        for (const e of list) {
          if (!Array.isArray(e?.values) || e.values.length < 8) return null;
          vectors.push(e.values.map(Number));
        }
      }
    } catch (e) {
      console.error("embedding failed", String(e));
      return null;
    }
    if (!gone) return { model: modelTag(model), vectors };
  }
  return null;
}

/** The text a card is found by. */
export const cardText = (c: { problem: string; keywords?: string | null }) =>
  [c.problem, c.keywords].filter((s) => s && String(s).trim()).join(" — ");

/** Cron: vectors for new / edited cards. Returns how many were stored. */
export async function embedPendingCards(max = 100): Promise<number> {
  const todo: { id: number; problem: string; keywords?: string }[] = (await rpc("kb_emb_todo", { p_limit: max })) ||
    [];
  if (!todo.length) return 0;
  const r = await embed(todo.map(cardText), 20_000);
  if (!r) {
    await rpc("kb_emb_fail", { p_minutes: 30 }).catch(() => null);
    return 0;
  }
  const items = todo.map((c, i) => ({ id: c.id, v: r.vectors[i] }));
  return Number(await rpc("kb_emb_set", { p_model: r.model, p_items: items })) || 0;
}
