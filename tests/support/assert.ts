// Tiny assertion helpers (no network dependency on jsr:/deno.land).

/** JSON with object keys sorted, so key order never matters. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

/** Deep equality via canonical JSON, with a readable line diff on failure. */
export function assertEquals(actual: unknown, expected: unknown, label = "") {
  const a = canonical(actual), e = canonical(expected);
  if (a === e) return;
  const al = a.split("\n"), el = e.split("\n");
  let i = 0;
  while (i < al.length && i < el.length && al[i] === el[i]) i++;
  const ctx = (lines: string[]) => lines.slice(Math.max(0, i - 6), i + 6).join("\n");
  throw new Error(
    `${label ? label + ": " : ""}values differ at line ${i + 1}\n` +
      `--- expected\n${ctx(el)}\n+++ actual\n${ctx(al)}`,
  );
}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new Error(msg);
}
