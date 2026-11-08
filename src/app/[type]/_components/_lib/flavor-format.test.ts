/**
 * @vitest-environment node
 */
/**
 * flavor-format.test.ts — unit tests for the pure Flavors-list helpers
 * (no React, no network):
 *
 *  - ramGiB            RAM MiB → GiB (integer when whole, else ONE decimal)
 *  - fmtInt            thousands-separated integer (Swap MiB)
 *  - specSort          extra_specs ordering: namespace A-Z, then full key A-Z
 *  - specKeyLabel      one extra_specs key read as a field label
 *  - specKeyLabels     a whole dict's labels, with colliding ones disambiguated
 *  - matchFlavorField  FilterBar facet matching (Name / Category / Access)
 *  - defaultFlavorSort default comparator: vCPUs asc → RAM asc (stable)
 *  - canLaunchFlavor   disabled-flavor Launch suppression predicate
 *
 * Expectations are transcribed from the documented contract, NOT derived from
 * the implementation.
 */

import { describe, it, expect } from "vitest";

import type { FlavorRow } from "../flavor-config";
import {
  ramGiB,
  fmtInt,
  specSort,
  specKeyLabel,
  specKeyLabels,
  matchFlavorField,
  defaultFlavorSort,
  canLaunchFlavor,
} from "./flavor-format";

/* ---------------------------------- ramGiB -------------------------------- */

describe("ramGiB — RAM MiB → GiB", () => {
  it("renders an integer when the GiB value is whole", () => {
    expect(ramGiB(2048)).toBe("2 GiB");
    expect(ramGiB(4096)).toBe("4 GiB");
    expect(ramGiB(8192)).toBe("8 GiB");
    expect(ramGiB(12288)).toBe("12 GiB");
    expect(ramGiB(65536)).toBe("64 GiB");
  });

  it("renders ONE decimal for a clean fractional GiB (512 → 0.5)", () => {
    expect(ramGiB(512)).toBe("0.5 GiB");
  });

  it("rounds a non-clean value to a SINGLE decimal", () => {
    // 3000 / 1024 = 2.9296875 → "2.9 GiB"
    expect(ramGiB(3000)).toBe("2.9 GiB");
    // 1536 / 1024 = 1.5 exactly → "1.5 GiB"
    expect(ramGiB(1536)).toBe("1.5 GiB");
  });

  it("handles 0 MiB → 0 GiB", () => {
    expect(ramGiB(0)).toBe("0 GiB");
  });
});

/* ---------------------------------- fmtInt -------------------------------- */

describe("fmtInt — thousands separator (Swap MiB)", () => {
  it("inserts a comma every three digits", () => {
    expect(fmtInt(2048)).toBe("2,048");
    expect(fmtInt(512)).toBe("512");
    expect(fmtInt(0)).toBe("0");
    expect(fmtInt(1000000)).toBe("1,000,000");
  });
});

/* --------------------------------- specSort ------------------------------- */

describe("specSort — extra_specs ordering", () => {
  it("orders by namespace prefix A-Z, then full key A-Z (mixed set)", () => {
    const keys = [
      "hw:numa_nodes",
      "aggregate_instance_extra_specs:pinned",
      "hw:cpu_policy",
      "trait:CUSTOM_X",
      "bare", // no colon → its own namespace ("bare")
    ];
    expect([...keys].sort(specSort)).toEqual([
      "aggregate_instance_extra_specs:pinned", // ns "aggregate..."
      "bare", // ns "bare"
      "hw:cpu_policy", // ns "hw", key < numa
      "hw:numa_nodes", // ns "hw"
      "trait:CUSTOM_X", // ns "trait"
    ]);
  });

  it("is deterministic regardless of input order", () => {
    const a = ["hw:numa_nodes", "hw:cpu_policy"];
    const b = ["hw:cpu_policy", "hw:numa_nodes"];
    expect([...a].sort(specSort)).toEqual([...b].sort(specSort));
  });
});

/* ------------------------------ spec key labels --------------------------- */

describe("specKeyLabel — an extra_specs key read as a field label", () => {
  it("drops the namespace and spaces the underscores", () => {
    expect(specKeyLabel("hw:cpu_policy")).toBe("cpu policy");
    expect(specKeyLabel("hw:mem_page_size")).toBe("mem page size");
    expect(specKeyLabel("pci_passthrough:alias")).toBe("alias");
    expect(specKeyLabel("aggregate_instance_extra_specs:pinned")).toBe("pinned");
  });

  it("handles an EMPTY namespace — a key that literally starts with ':'", () => {
    expect(specKeyLabel(":architecture")).toBe("architecture");
    expect(specKeyLabel(":category")).toBe("category");
  });

  it("keeps a bare key that carries no namespace at all", () => {
    expect(specKeyLabel("architecture")).toBe("architecture");
    expect(specKeyLabel("hw_rng_allowed")).toBe("hw rng allowed");
  });

  it("never reduces to an empty label — a key ending in ':' keeps the whole key", () => {
    expect(specKeyLabel("hw:")).toBe("hw:");
    expect(specKeyLabel(":")).toBe(":");
  });

  it("keeps every segment after the namespace — a capabilities key addresses a nested field", () => {
    // `capabilities:` walks the host-state object, so cpu_info / maxphysaddr /
    // bits are all load-bearing. Splitting on the LAST colon would leave "bits".
    expect(specKeyLabel("capabilities:cpu_info:maxphysaddr:bits")).toBe(
      "cpu info:maxphysaddr:bits",
    );
    expect(specKeyLabel("capabilities:cpu_info:vendor")).toBe("cpu info:vendor");
  });

  it("keeps a granular-request group digit distinguishable — it lives in the namespace", () => {
    // resources1:VCPU and resources2:VCPU are DIFFERENT requests; the tails
    // alone cannot tell them apart, which is what specKeyLabels resolves.
    expect(specKeyLabel("resources1:VCPU")).toBe("VCPU");
    expect(specKeyLabel("resources2:VCPU")).toBe("VCPU");
  });

  it("leaves the key's own casing alone — casing is the row label's job", () => {
    expect(specKeyLabel("resources:VGPU")).toBe("VGPU");
    expect(specKeyLabel("trait:CUSTOM_HW_GPU_NVIDIA_A100_80GB")).toBe(
      "CUSTOM HW GPU NVIDIA A100 80GB",
    );
  });
});

describe("specKeyLabels — a whole dict, with collisions disambiguated", () => {
  it("uses the short label when nothing else reduces to it", () => {
    expect(specKeyLabels(["hw:cpu_policy", "resources:VGPU"])).toEqual({
      "hw:cpu_policy": "cpu policy",
      "resources:VGPU": "VGPU",
    });
  });

  it("brings the namespace back for keys that would otherwise read alike", () => {
    // Two rows may never carry the same name.
    expect(specKeyLabels(["hw:numa_nodes", "quota:numa_nodes", "hw:cpu_policy"])).toEqual({
      "hw:numa_nodes": "hw numa nodes",
      "quota:numa_nodes": "quota numa nodes",
      "hw:cpu_policy": "cpu policy",
    });
  });

  it("disambiguates ONLY the colliding keys, leaving the rest short", () => {
    const out = specKeyLabels(["hw:numa_nodes", "quota:numa_nodes", ":architecture"]);
    expect(out[":architecture"]).toBe("architecture");
  });

  it("disambiguates granular resource groups, whose difference is the namespace digit", () => {
    expect(specKeyLabels(["resources1:VCPU", "resources2:VCPU"])).toEqual({
      "resources1:VCPU": "resources1 VCPU",
      "resources2:VCPU": "resources2 VCPU",
    });
  });

  it("returns an empty map for an empty dict", () => {
    expect(specKeyLabels([])).toEqual({});
  });
});

/* ----------------------------- matchFlavorField --------------------------- */

type FilterableRow = Pick<FlavorRow, "name" | "category" | "isPublic">;

const row = (over: Partial<FilterableRow> = {}): FilterableRow => ({
  name: "m1.large",
  category: "general",
  isPublic: true,
  ...over,
});

describe("matchFlavorField — FilterBar facets", () => {
  it("Name: case-insensitive substring", () => {
    expect(matchFlavorField(row({ name: "m1.large" }), "name", "LARGE")).toBe(true);
    expect(matchFlavorField(row({ name: "m1.large" }), "name", "m1")).toBe(true);
    expect(matchFlavorField(row({ name: "m1.large" }), "name", "xl")).toBe(false);
  });

  it("Category: exact id equality", () => {
    expect(matchFlavorField(row({ category: "memory" }), "category", "memory")).toBe(true);
    expect(matchFlavorField(row({ category: "memory" }), "category", "general")).toBe(false);
    expect(matchFlavorField(row({ category: null }), "category", "general")).toBe(false);
  });

  it("Access: isPublic maps to the public or private facet", () => {
    expect(matchFlavorField(row({ isPublic: true }), "access", "public")).toBe(true);
    expect(matchFlavorField(row({ isPublic: true }), "access", "private")).toBe(false);
    expect(matchFlavorField(row({ isPublic: false }), "access", "private")).toBe(true);
    expect(matchFlavorField(row({ isPublic: false }), "access", "public")).toBe(false);
  });

  it("unknown field → never matches", () => {
    expect(matchFlavorField(row(), "disk", "80")).toBe(false);
  });
});

/* ---------------------------- defaultFlavorSort --------------------------- */

describe("defaultFlavorSort — vCPUs asc → RAM asc (stable)", () => {
  it("orders primarily by vCPUs ascending", () => {
    const rows = [
      { vcpus: 8, ram: 1024 },
      { vcpus: 1, ram: 8192 },
      { vcpus: 4, ram: 2048 },
    ];
    expect([...rows].sort(defaultFlavorSort).map((r) => r.vcpus)).toEqual([1, 4, 8]);
  });

  it("tiebreaks equal vCPUs by RAM ascending (m1.xlarge 16 GiB before r1.large 32 GiB)", () => {
    const m1xlarge = { name: "m1.xlarge", vcpus: 4, ram: 16384 };
    const r1large = { name: "r1.large", vcpus: 4, ram: 32768 };
    // Feed the higher-RAM one FIRST to prove the sort reorders by RAM.
    const sorted = [r1large, m1xlarge].sort(defaultFlavorSort);
    expect(sorted.map((r) => r.name)).toEqual(["m1.xlarge", "r1.large"]);
  });

  it("is stable for fully-equal (vcpus, ram) pairs", () => {
    const a = { name: "a", vcpus: 2, ram: 4096 };
    const b = { name: "b", vcpus: 2, ram: 4096 };
    const c = { name: "c", vcpus: 2, ram: 4096 };
    expect([a, b, c].sort(defaultFlavorSort).map((r) => r.name)).toEqual(["a", "b", "c"]);
  });
});

/* ----------------------------- canLaunchFlavor ---------------------------- */

describe("canLaunchFlavor — disabled suppresses Launch", () => {
  it("disabled flavor → not launchable", () => {
    expect(canLaunchFlavor({ disabled: true })).toBe(false);
  });

  it("non-disabled flavor → launchable", () => {
    expect(canLaunchFlavor({ disabled: false })).toBe(true);
  });
});
