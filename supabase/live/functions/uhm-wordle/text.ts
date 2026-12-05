// Text helpers: ZWNJ template tag, HTML escaping, clipping, normalisation of guesses.
import { enDigits } from "../_shared/text.ts";

// "~" in static Persian text = ZWNJ (half-space)
export const Z = (s: TemplateStringsArray, ...v: unknown[]) =>
  s.reduce((a, p, i) => a + p.replace(/~/g, "\u200c") + (i < v.length ? String(v[i]) : ""), "");
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const RLM = "\u200f";
export const clip = (s: unknown, n = 16) => {
  const c = [...String(s ?? "").replace(/\s+/g, " ").trim()];
  return c.length > n ? c.slice(0, n - 1).join("") + "…" : c.join("");
};
export const threadOf = (m: any) => (m?.is_topic_message && m?.message_thread_id ? Number(m.message_thread_id) : 0);
export const norm = (t: string) =>
  enDigits(String(t || ""))
    .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200d]/g, " ")
    .replace(/[!?.؟،,]+$/g, "").replace(/\s+/g, " ").trim();
