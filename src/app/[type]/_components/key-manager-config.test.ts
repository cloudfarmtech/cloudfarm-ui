/**
 * @vitest-environment node
 */
/**
 * key-manager-config.test.ts — the Key Manager list config's pure ordering
 * logic. No render, no network.
 *
 * Sort accessors are state logic, and every one of them here encodes a
 * judgement about ABSENCE that a reader could plausibly get backwards:
 *  - a secret with no expiration outlives every dated one, so it sorts LAST
 *    ascending, not first;
 *  - an absent bit length is unknown, not zero;
 *  - a nameless secret falls back to its id rather than collapsing to "".
 *
 * `numericSortKeys` is checked against the accessors too. `orderRows` does NOT
 * auto-detect numeric columns — a numeric column omitted from that list falls
 * back to string comparison and sorts "512" above "4096" with no error.
 */

import { describe, it, expect } from "vitest";

import { keyManagerConfig } from "./key-manager-config";
import type { SecretRow } from "@/hooks/use-secrets";

const row = (over: Partial<SecretRow> = {}): SecretRow => ({
  id: "00000000-1111-4222-8333-444444444444",
  ref: "https://openstack.example.com:9311/v1/secrets/00000000-1111-4222-8333-444444444444",
  name: "lb-prod-tls",
  status: "ACTIVE",
  statusBucket: "active",
  secretType: "opaque",
  algorithm: "",
  bitLength: null,
  mode: "",
  expiration: "",
  created: "2025-01-15T09:30:00",
  updated: "2025-01-15T09:30:00",
  creatorId: "u-1",
  ...over,
});

const column = (key: string) => {
  const col = keyManagerConfig.columns.find((c) => c.key === key);
  if (!col) throw new Error(`no column "${key}"`);
  return col;
};

const accessor = (key: string) => {
  const fn = column(key).sortAccessor;
  if (!fn) throw new Error(`column "${key}" has no sortAccessor`);
  return fn;
};

/* ---------------------------------- name ---------------------------------- */

describe("name sort", () => {
  it("falls back to the id for a nameless secret", () => {
    // Matches what the Name cell actually shows. Returning "" would pile every
    // nameless secret at the top of an ascending sort under a blank key.
    expect(accessor("name")(row({ name: "", id: "zz-1" }))).toBe("zz-1");
  });

  it("uses the name when there is one", () => {
    expect(accessor("name")(row({ name: "lb-prod-tls" }))).toBe("lb-prod-tls");
  });
});

/* ------------------------------- expiration ------------------------------- */

describe("expiration sort", () => {
  it("sorts a never-expiring secret LAST ascending", () => {
    const never = accessor("expiration")(row({ expiration: "" })) as number;
    const dated = accessor("expiration")(row({ expiration: "2030-01-01T00:00:00" })) as number;
    expect(never).toBe(Infinity);
    expect(never).toBeGreaterThan(dated);
  });

  it("orders two dated secrets chronologically", () => {
    const early = accessor("expiration")(row({ expiration: "2027-01-01T00:00:00" })) as number;
    const late = accessor("expiration")(row({ expiration: "2030-01-01T00:00:00" })) as number;
    expect(early).toBeLessThan(late);
  });

  it("reads a naive Barbican datetime as UTC, not browser-local", () => {
    // `new Date("2030-01-01T00:00:00")` is local time; `toUtcDate` appends the
    // Z. Getting this wrong shifts every timestamp by the viewer's offset.
    expect(accessor("expiration")(row({ expiration: "2030-01-01T00:00:00" }))).toBe(
      Date.UTC(2030, 0, 1),
    );
  });
});

/* -------------------------------- bitLength ------------------------------- */

describe("bitLength sort", () => {
  it("sorts an absent bit length BELOW every real one", () => {
    const absent = accessor("bitLength")(row({ bitLength: null })) as number;
    expect(absent).toBe(-1);
    expect(absent).toBeLessThan(accessor("bitLength")(row({ bitLength: 128 })) as number);
  });

  it("compares numerically, not lexicographically", () => {
    // The trap `numericSortKeys` exists to prevent: as strings, "512" > "4096".
    const small = accessor("bitLength")(row({ bitLength: 512 })) as number;
    const large = accessor("bitLength")(row({ bitLength: 4096 })) as number;
    expect(small).toBeLessThan(large);
  });
});

/* ------------------------------ numericSortKeys ---------------------------- */

describe("numericSortKeys", () => {
  it("declares every column whose accessor returns a number", () => {
    const numeric = keyManagerConfig.columns
      .filter((c) => c.sortAccessor && typeof c.sortAccessor(row()) === "number")
      .map((c) => c.key);
    expect([...(keyManagerConfig.numericSortKeys ?? [])].sort()).toEqual([...numeric].sort());
  });
});

/* -------------------------------- defaultSort ------------------------------ */

describe("defaultSort", () => {
  const sort = keyManagerConfig.defaultSort!;

  it("puts the newest secret first", () => {
    const older = row({ created: "2024-01-01T00:00:00" });
    const newer = row({ created: "2025-01-15T09:30:00" });
    expect([older, newer].sort(sort)[0]).toBe(newer);
  });

  it("stays a finite comparator when a timestamp is missing", () => {
    // `toUtcDate("")` is NaN, and a NaN comparator does not merely misplace one
    // row — it destabilises the whole order.
    expect(Number.isNaN(sort(row({ created: "" }), row()))).toBe(false);
    expect(Number.isNaN(sort(row(), row({ created: "" })))).toBe(false);
  });
});

/* --------------------------------- contract -------------------------------- */

describe("surface contract", () => {
  it("labels create but names no href, because create is a dialog", () => {
    // `ResourceListClient` renders a <Link> whenever `createHref` is present
    // AND suppresses `headerActions` — which is what opens the dialog. A href
    // here would draw a link to `/key-manager/new`, a route that renders the
    // "not available yet" stub.
    expect(keyManagerConfig.createLabel).toBe("Create Secret");
    expect(keyManagerConfig.createHref).toBeUndefined();
  });

  it("does not poll by default — a secret's status never transitions on its own", () => {
    // The Auto control itself is unconditional (every list has the same
    // toolbar); what this resource opts out of is a non-Off DEFAULT, so it
    // issues no polling until the operator asks for it.
    expect(keyManagerConfig.autoRefreshDefault ?? "off").toBe("off");
  });

  it("keeps row selection on, because bulk delete is real", () => {
    expect(keyManagerConfig.selectable).toBe(true);
  });

  it("names the capability, never the Barbican codename, in user copy", () => {
    const copy = [
      keyManagerConfig.title,
      keyManagerConfig.subtitle ?? "",
      keyManagerConfig.emptyTitle,
      keyManagerConfig.emptyMessage,
      keyManagerConfig.filterPlaceholder,
      keyManagerConfig.errorServiceLabel ?? "",
      keyManagerConfig.createLabel ?? "",
    ].join(" ");
    expect(copy.toLowerCase()).not.toContain("barbican");
  });
});
