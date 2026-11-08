import { describe, expect, it } from "vitest";

import { NAV_GROUPS, resourceListHref } from "./nav";

/**
 * Pins the sidebar order and, more importantly, its inventory.
 *
 * A reorder is the kind of edit that silently drops a row: the diff is a block
 * move, every line looks familiar, and a missing item reads as one that simply
 * moved somewhere off-screen. So the inventory assertions below matter more
 * than the sequence ones, and they are written as a set comparison rather than
 * a count, which a swap would pass.
 *
 * `/overview`'s Resources panel walks the same list
 * (`app/_components/resource-rows.tsx`), so this covers its order too.
 */

const EXPECTED: Array<[string, string[]]> = [
  [
    "Compute",
    ["servers", "k8s", "images", "instance-snapshots", "key-pairs", "server-groups", "flavors"],
  ],
  ["Storage", ["volumes", "volume-snapshots", "backups", "buckets"]],
  ["Databases", ["databases", "database-configurations", "database-backups"]],
  [
    "Networking",
    ["networks", "routers", "floating-ips", "load-balancers", "security-groups", "ports"],
  ],
  ["Security", ["key-manager", "secret-containers", "certificates"]],
];

/** Every item the sidebar carries, by slug. */
const INVENTORY_BEFORE = [
  "servers", "images", "key-pairs", "flavors", "server-groups", "instance-snapshots", "k8s",
  "volumes", "volume-snapshots", "backups", "buckets",
  "networks", "ports", "routers", "floating-ips", "security-groups", "load-balancers",
  "certificates", "key-manager", "secret-containers",
  "databases", "database-configurations",
  "database-backups",
];

const allItems = NAV_GROUPS.flatMap((g) => g.items);

describe("sidebar order", () => {
  it("lists the groups in the expected order", () => {
    expect(NAV_GROUPS.map((g) => g.group)).toEqual(EXPECTED.map(([name]) => name));
  });

  it.each(EXPECTED)("orders %s as expected", (name, types) => {
    const group = NAV_GROUPS.find((g) => g.group === name);
    expect(group?.items.map((i) => i.type)).toEqual(types);
  });
});

describe("the nav inventory", () => {
  it("lists every expected item — none dropped, none invented", () => {
    expect(new Set(allItems.map((i) => i.type))).toEqual(new Set(INVENTORY_BEFORE));
    // A set comparison alone would pass a duplicated slug, which would render
    // the same row twice and break the active-item match below.
    expect(allItems).toHaveLength(INVENTORY_BEFORE.length);
  });

  it("keeps each item's label and icon attached to its own slug", () => {
    const byType = new Map(allItems.map((i) => [i.type, i]));
    expect(byType.get("servers")?.label).toBe("Instances");
    expect(byType.get("k8s")?.label).toBe("Kubernetes");
    expect(byType.get("buckets")?.label).toBe("Object Storage");
    expect(byType.get("key-manager")?.label).toBe("Secrets");
    expect(byType.get("database-configurations")?.label).toBe("Configuration Groups");
    // Every row has a label and an icon; a move that dropped either
    // would render a nameless or blank row rather than failing outright.
    for (const item of allItems) {
      expect(item.label.trim()).not.toBe("");
      expect(typeof item.icon).toBe("function");
    }
  });

  it("maps every item to its `/<slug>` route", () => {
    for (const item of allItems) {
      expect(resourceListHref(item.type)).toBe(`/${item.type}`);
    }
  });

  it("keeps each slug in exactly one group, so the active item resolves to one row", () => {
    for (const type of INVENTORY_BEFORE) {
      const owning = NAV_GROUPS.filter((g) => g.items.some((i) => i.type === type));
      expect(owning).toHaveLength(1);
    }
  });
});

describe("the two deliberate placements", () => {
  it("keeps Security Groups in Networking — network access, not a credential", () => {
    const owner = NAV_GROUPS.find((g) => g.items.some((i) => i.type === "security-groups"));
    expect(owner?.group).toBe("Networking");
  });

  it("keeps Key Pairs in Compute — how you get into an instance", () => {
    const owner = NAV_GROUPS.find((g) => g.items.some((i) => i.type === "key-pairs"));
    expect(owner?.group).toBe("Compute");
  });
});
