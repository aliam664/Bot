// Checks the categorized quiz bank in content/quiz/*.json (see content/quiz/README.md).
import { assert, assertEquals } from "../support/assert.ts";

const DIR = new URL("../../content/quiz/", import.meta.url);
const LEVELS = ["easy", "medium", "hard"] as const;
const MIN_PER_LEVEL = 30;
const SOURCES = new Set(["otdb", "uhm"]);

type Item = { q: string; o: string[]; src: string };
type Topic = { topic: string; title: string; emoji: string } & Record<(typeof LEVELS)[number], Item[]>;

const files: string[] = [];
for await (const e of Deno.readDir(DIR)) if (e.isFile && e.name.endsWith(".json")) files.push(e.name);
files.sort();

/** "؟"-less, space-less, Arabic-letter-normalised text, to catch near duplicates. */
const key = (s: string) => s.replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\s\u200c؟?.،,«»"]/g, "");

Deno.test("quiz bank: topic files exist", () => {
  assert(files.length >= 1, "no content/quiz/*.json files");
});

const seenAll = new Map<string, string>();
for (const f of files) {
  Deno.test(`quiz bank: ${f}`, async () => {
    const t: Topic = JSON.parse(await Deno.readTextFile(new URL(f, DIR)));
    assertEquals(`${t.topic}.json`, f, "file name must match topic");
    assert(t.title && t.emoji, `${f}: title/emoji missing`);
    for (const lv of LEVELS) {
      const items = t[lv];
      assert(Array.isArray(items), `${f}: ${lv} missing`);
      assert(items.length >= MIN_PER_LEVEL, `${f}: ${lv} has ${items.length} < ${MIN_PER_LEVEL} questions`);
      for (const [i, it] of items.entries()) {
        const where = `${f} ${lv}[${i}] «${it.q}»`;
        assert(typeof it.q === "string" && it.q.trim().length >= 8 && it.q.length <= 300, `${where}: bad question`);
        assert(Array.isArray(it.o) && it.o.length === 4, `${where}: needs exactly 4 options`);
        assert(
          it.o.every((o) => typeof o === "string" && o.trim() && o.length <= 60),
          `${where}: bad option (≤60 chars)`,
        );
        assertEquals(new Set(it.o.map(key)).size, 4, `${where}: options must be distinct`);
        assert(SOURCES.has(it.src), `${where}: src must be otdb|uhm`);
        assert(!/[يك]/.test(it.q + it.o.join("")), `${where}: use Persian ی/ک`);
        const k = key(it.q);
        const prev = seenAll.get(k);
        assert(!prev, `${where}: duplicate of ${prev}`);
        seenAll.set(k, `${f} ${lv}[${i}]`);
      }
    }
  });
}
