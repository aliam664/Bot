// Finding the candidate cards of a question: semantic search (embeddings) first, full-text
// search second; the AI later decides whether one of them really answers the question.
import { rpc } from "./clients.ts";
import { embed } from "./embed.ts";
import {
  type Card,
  CARDS_PER_ANSWER,
  isDirect,
  isRelevant,
  kbWords,
  scoreCards,
  type ScoredCard,
  SEM_MIN,
  SEM_STRONG,
} from "./kb.ts";

export interface Found {
  cards: Card[];
  rev: number;
  /** A card that is almost surely the answer (used only when no AI slot is free). */
  sure: Card | null;
  semantic: boolean;
}

/** Full-text search only (cheap; also gives the cards revision for the answer cache). */
export async function wordSearch(question: string, status = "approved", limit = CARDS_PER_ANSWER + 2) {
  const words = kbWords(question);
  if (!words.length) {
    const r = await rpc("kb_search", { p_words: [], p_limit: 1 }).catch(() => null);
    return { rev: Number(r?.rev || 0), cards: [] as ScoredCard[], words };
  }
  const r = await rpc("kb_search", { p_words: words, p_limit: limit, p_status: status }).catch(() => null);
  return { rev: Number(r?.rev || 0), cards: scoreCards(words, r?.items || []), words };
}

export type SimCard = Card & { sim: number };

/** Nearest cards to an already made question vector (null = the search failed). */
export async function nearestCards(
  vec: number[],
  model: string,
  status = "approved",
  limit = CARDS_PER_ANSWER,
  min = SEM_MIN,
): Promise<SimCard[] | null> {
  const r = await rpc("kb_semantic", {
    p_vec: vec,
    p_model: model,
    p_limit: limit,
    p_min: min,
    p_status: status,
  }).catch(() => null);
  return r ? (r.items || []).map((c: any) => ({ ...c, sim: Number(c.sim) || 0 })) : null;
}

/** Nearest cards by meaning (null = semantic search unavailable). */
export async function meaningSearch(
  question: string,
  status = "approved",
  limit = CARDS_PER_ANSWER,
  min = SEM_MIN,
): Promise<SimCard[] | null> {
  const e = await embed([question]);
  if (!e?.vectors[0]) return null;
  return nearestCards(e.vectors[0], e.model, status, limit, min);
}

/** Candidates for one question: by meaning, then by words; at most CARDS_PER_ANSWER. */
export async function findCards(question: string, words?: Awaited<ReturnType<typeof wordSearch>>): Promise<Found> {
  const [byWords, byMeaning] = await Promise.all([
    words ? Promise.resolve(words) : wordSearch(question),
    meaningSearch(question),
  ]);
  const relevant = byWords.cards.filter(isRelevant);
  const out: Card[] = [];
  for (const c of [...(byMeaning || []), ...relevant]) {
    if (out.length >= CARDS_PER_ANSWER) break;
    if (!out.some((x) => x.id === c.id)) out.push(c);
  }
  const sure = byMeaning?.[0] && byMeaning[0].sim >= SEM_STRONG
    ? byMeaning[0]
    : relevant[0] && isDirect(relevant[0], byWords.words)
    ? relevant[0]
    : null;
  return { cards: out, rev: byWords.rev, sure, semantic: byMeaning !== null };
}
