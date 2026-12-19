/**
 * list-route-types.test.ts — the `/[type]` 404 guard agrees with the sidebar
 * and with `page.tsx`'s own dispatch branches.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { NAV_GROUPS } from "@/components/console/nav";
import { RESOURCE_CONFIGS } from "./resource-config";
import { DEDICATED_LIST_TYPES, hasListPage } from "./list-route-types";

describe("hasListPage", () => {
  it("accepts every sidebar destination", () => {
    const missing = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.type)).filter(
      (t) => !hasListPage(t, RESOURCE_CONFIGS),
    );
    expect(missing).toEqual([]);
  });

  it("rejects a slug that is no type, including inherited object names", () => {
    expect(hasListPage("foo", RESOURCE_CONFIGS)).toBe(false);
    expect(hasListPage("constructor", RESOURCE_CONFIGS)).toBe(false);
  });

  it("agrees with page.tsx: every slug it dispatches passes, and every dedicated slug has a branch", () => {
    const src = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");
    const compared = new Set([...src.matchAll(/type === "([a-z-]+)"/g)].map((m) => m[1]));
    expect([...compared].filter((t) => !hasListPage(t, RESOURCE_CONFIGS))).toEqual([]);
    expect([...DEDICATED_LIST_TYPES].filter((t) => !src.includes(`type === "${t}" ? (`))).toEqual([]);
  });
});
