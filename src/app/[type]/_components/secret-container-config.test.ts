/**
 * @vitest-environment node
 */
/**
 * secret-container-config.test.ts — the containers list's pure ordering logic
 * and its surface contract.
 *
 * `defaultSort` matters MORE here than on any other list: Barbican ignores
 * `sort` on this collection entirely, so the server contributes no ordering at
 * all and this comparator is the only thing between the operator and raw
 * database order.
 */

import { describe, it, expect } from "vitest";

import { NAV_GROUPS } from "@/components/console/nav";
import { secretContainersConfig } from "./secret-container-config";
import type { SecretContainerRow } from "@/hooks/use-secret-containers";

const row = (over: Partial<SecretContainerRow> = {}): SecretContainerRow => ({
  id: "00000000-bbbb-4ccc-8ddd-000000000001",
  name: "lb-prod-tls",
  status: "ACTIVE",
  statusBucket: "active",
  type: "certificate",
  secretCount: 2,
  created: "2025-01-15T09:30:00",
  updated: "2025-01-15T09:30:00",
  creatorId: "u-1",
  ...over,
});

const accessor = (key: string) => {
  const col = secretContainersConfig.columns.find((c) => c.key === key);
  if (!col?.sortAccessor) throw new Error(`no sortAccessor for "${key}"`);
  return col.sortAccessor;
};

describe("name sort", () => {
  it("falls back to the id for a nameless container", () => {
    expect(accessor("name")(row({ name: "", id: "zz-1" }))).toBe("zz-1");
  });
});

describe("secretCount sort", () => {
  it("compares numerically", () => {
    expect(accessor("secretCount")(row({ secretCount: 2 }))).toBe(2);
    expect(accessor("secretCount")(row({ secretCount: 0 }))).toBe(0);
  });

  it("treats an empty container as 0, which sorts below a populated one", () => {
    const empty = accessor("secretCount")(row({ secretCount: 0 })) as number;
    const full = accessor("secretCount")(row({ secretCount: 2 })) as number;
    expect(empty).toBeLessThan(full);
  });
});

describe("numericSortKeys", () => {
  it("declares every column whose accessor returns a number", () => {
    // `orderRows` does NOT auto-detect. A numeric column missing from this list
    // silently string-sorts.
    const numeric = secretContainersConfig.columns
      .filter((c) => c.sortAccessor && typeof c.sortAccessor(row()) === "number")
      .map((c) => c.key);
    expect([...(secretContainersConfig.numericSortKeys ?? [])].sort()).toEqual(
      [...numeric].sort(),
    );
  });
});

describe("defaultSort", () => {
  const sort = secretContainersConfig.defaultSort!;

  it("puts the newest container first", () => {
    const older = row({ created: "2025-01-01T00:00:00" });
    const newer = row({ created: "2025-01-15T09:30:00" });
    expect([older, newer].sort(sort)[0]).toBe(newer);
  });

  it("stays a finite comparator when a timestamp is missing", () => {
    // A NaN comparator destabilises the whole order, and here there is no
    // server-side ordering underneath to fall back on.
    expect(Number.isNaN(sort(row({ created: "" }), row()))).toBe(false);
    expect(Number.isNaN(sort(row(), row({ created: "" })))).toBe(false);
  });

  it("reads naive Barbican datetimes as UTC, not browser-local", () => {
    const a = row({ created: "2026-01-01T00:00:00" });
    const b = row({ created: "2026-01-01T00:00:01" });
    expect(sort(a, b)).toBe(1000);
  });
});

describe("surface contract", () => {
  it("wears the same mark as the sidebar row that reaches it", () => {
    // Two distinct glyphs exist on purpose — `SecretContainerIcon` (a package)
    // for this resource and `KeyManagerIcon` (a safe) for its sibling — so the
    // two Security nav rows stay apart at a glance. A page header disagreeing
    // with the row that got you there undoes exactly that, so this pins them
    // to ONE source rather than to a name.
    const navIcon = NAV_GROUPS.flatMap((g) => g.items).find(
      (i) => i.type === "secret-containers",
    )?.icon;
    expect(navIcon).toBeDefined();
    expect(secretContainersConfig.icon).toBe(navIcon);
  });

  it("offers the create CTA as a dialog, never as a route", () => {
    // `createHref` would render a <Link> to `/secret-containers/new`, which is
    // not a route. The header button comes from `headerActions` instead, and
    // the empty state is handed the same label — one string, two mount points.
    expect(secretContainersConfig.createHref).toBeUndefined();
    expect(secretContainersConfig.createLabel).toBe("Create Secret Container");
  });

  it("does not poll by default", () => {
    // The Auto control is unconditional across every list; this resource simply
    // never pre-selects a cadence.
    expect(secretContainersConfig.autoRefreshDefault ?? "off").toBe("off");
  });

  it("keeps Status OFF by default — it stays ACTIVE even when gutted", () => {
    const status = secretContainersConfig.columns.find((c) => c.key === "status");
    expect(status?.colClass).toBe("optional");
    // The count is what carries health here, so it IS default-visible.
    const count = secretContainersConfig.columns.find((c) => c.key === "secretCount");
    expect(count?.colClass).toBe("default");
  });

  it("never says Barbican, and never says bare 'Container', in user copy", () => {
    const copy = [
      secretContainersConfig.title,
      secretContainersConfig.subtitle ?? "",
      secretContainersConfig.emptyTitle,
      secretContainersConfig.emptyMessage,
      secretContainersConfig.filterPlaceholder,
      secretContainersConfig.errorLabel ?? "",
    ].join(" ");
    expect(copy.toLowerCase()).not.toContain("barbican");
    // Every "container" must be qualified — an unqualified one reads as a
    // compute container in a cloud console.
    expect(/(?<!secret )containers?/i.test(copy)).toBe(false);
  });
});
