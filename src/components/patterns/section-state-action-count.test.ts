/**
 * @vitest-environment node
 */
/**
 * section-state-action-count.test.ts — a `SectionState` that sizes its loading
 * skeleton from `columns` reserves the same action track as the
 * `SubResourceTable` it wraps. The table reads `actionCount`, or 2 when only
 * `rowActions` is set; the skeleton reads only `actionCount`, default 0. A
 * difference makes the columns shift when the section finishes loading.
 *
 * A source scan, not a render test: it covers every call site at once.
 * Sections drawn by a generic wrapper (ServerDetailClient) carry no table in
 * the same JSX block and are skipped.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The opening tag starting at `from`, up to its first `>` outside braces. */
function openingTag(src: string, from: number): string {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0 && src[i - 1] !== "=") return src.slice(from, i + 1);
  }
  return src.slice(from);
}

function actionCountOf(tag: string): string | null {
  return /actionCount=\{([^}]*)\}/.exec(tag)?.[1].trim() ?? null;
}

describe("SectionState skeleton action track", () => {
  it("matches the wrapped SubResourceTable's action track at every call site", () => {
    const files = execSync("git grep -l '<SectionState' -- 'src/*.tsx'", { encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !f.includes(".test."));
    const mismatches: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/<SectionState\b/g)) {
        const start = m.index;
        const end = src.indexOf("</SectionState>", start);
        if (end < 0) continue;
        const sectionTag = openingTag(src, start);
        if (!sectionTag.includes("columns=")) continue;
        const tableAt = src.indexOf("<SubResourceTable", start + sectionTag.length);
        if (tableAt < 0 || tableAt > end) continue;
        const tableTag = openingTag(src, tableAt);
        const table = actionCountOf(tableTag) ?? (tableTag.includes("rowActions=") ? "2" : "0");
        const skeleton = actionCountOf(sectionTag) ?? "0";
        if (table !== skeleton) {
          const line = src.slice(0, start).split("\n").length;
          mismatches.push(`${file}:${line} skeleton=${skeleton} table=${table}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
