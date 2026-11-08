import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

import {
  COLVIS_KEY,
  effectiveColVis,
  loadColVis,
  saveColVis,
  toggleColVis,
  type ColVisColumn,
} from "./list-logic";
import { vmsConfig } from "../resource-config";

/**
 * Column-visibility persistence for the `/servers` list.
 *
 * Tests the pure helpers `ResourceListClient` renders from: effectiveColVis /
 * toggleColVis (decision logic) and loadColVis / saveColVis (localStorage
 * round-trip under `cf-servers-colvis`). No rendering — just the logic.
 * localStorage is the jsdom implementation from the test env.
 *
 * SPEC (resource-config column classes):
 *   locked   → Name, Status                       (always shown, cannot be hidden)
 *   default  → Fixed IP, Floating IP, Flavor, Image (visible out of the box;
 *              Fixed and Floating IP are separate columns, so neither silently
 *              falls back to the other)
 *   optional → Availability zone, ID, Created, Key pair (hidden)
 * Default-visible set = the 6 locked+default columns.
 */

// The REAL shipped columns, so these assertions track the shipped config.
const cols = vmsConfig.columns as unknown as ColVisColumn[];

const DEFAULT_VISIBLE = ["name", "status", "ip", "floating", "flavor", "image"];
const OPTIONAL_HIDDEN = ["az", "id", "created", "keypair"];

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("effectiveColVis — defaults (no stored preference)", () => {
  it("shows EXACTLY Name · Status · Fixed IP · Floating IP · Flavor · Image; optional hidden", () => {
    const eff = effectiveColVis(cols, null);
    const visible = Object.keys(eff).filter((k) => eff[k]);
    expect(visible.sort()).toEqual([...DEFAULT_VISIBLE].sort());
    for (const k of DEFAULT_VISIBLE) expect(eff[k]).toBe(true);
    for (const k of OPTIONAL_HIDDEN) expect(eff[k]).toBe(false);
  });

  it("the default-visible set is exactly six columns", () => {
    const eff = effectiveColVis(cols, null);
    expect(Object.values(eff).filter(Boolean)).toHaveLength(6);
  });
});

describe("effectiveColVis — locked columns are always on", () => {
  it("Name and Status stay visible even if the stored map says false", () => {
    const eff = effectiveColVis(cols, { name: false, status: false });
    expect(eff.name).toBe(true);
    expect(eff.status).toBe(true);
  });
});

describe("effectiveColVis — stored preferences override class defaults", () => {
  it("an enabled optional column becomes visible", () => {
    expect(effectiveColVis(cols, { az: true }).az).toBe(true);
  });
  it("a disabled default column becomes hidden", () => {
    expect(effectiveColVis(cols, { ip: false }).ip).toBe(false);
  });
  it("columns absent from the stored map fall back to their class default", () => {
    const eff = effectiveColVis(cols, { az: true });
    // `id` not in the map → still hidden (optional default)
    expect(eff.id).toBe(false);
    // `flavor` not in the map → still shown (default class)
    expect(eff.flavor).toBe(true);
  });
});

describe("toggleColVis — flip one column", () => {
  it("turning ON an optional column returns a map with it enabled", () => {
    const eff = effectiveColVis(cols, null);
    const next = toggleColVis(cols, eff, "az");
    expect(next).not.toBeNull();
    expect(next!.az).toBe(true);
  });
  it("turning OFF a default column returns a map with it disabled", () => {
    const eff = effectiveColVis(cols, null);
    const next = toggleColVis(cols, eff, "ip");
    expect(next!.ip).toBe(false);
  });
  it("toggling is idempotent across two flips (off → on → off)", () => {
    const eff = effectiveColVis(cols, null);
    const on = toggleColVis(cols, eff, "az")!;
    const off = toggleColVis(cols, on, "az")!;
    expect(off.az).toBe(false);
  });
});

describe("toggleColVis — locked columns cannot be hidden (no-op)", () => {
  it("returns null for a locked column (Name / Status)", () => {
    const eff = effectiveColVis(cols, null);
    expect(toggleColVis(cols, eff, "name")).toBeNull();
    expect(toggleColVis(cols, eff, "status")).toBeNull();
  });
  it("returns null for an unknown column key", () => {
    const eff = effectiveColVis(cols, null);
    expect(toggleColVis(cols, eff, "does-not-exist")).toBeNull();
  });
});

describe("saveColVis / loadColVis — localStorage round-trip", () => {
  it("persists under the cf-servers-colvis key and reads back the same map", () => {
    expect(COLVIS_KEY).toBe("cf-servers-colvis");
    saveColVis({ az: true, ip: false });
    expect(JSON.parse(localStorage.getItem(COLVIS_KEY)!)).toEqual({
      az: true,
      ip: false,
    });
    expect(loadColVis()).toEqual({ az: true, ip: false });
  });

  it("saveColVis(null) clears the stored preference (Reset)", () => {
    saveColVis({ az: true });
    saveColVis(null);
    expect(localStorage.getItem(COLVIS_KEY)).toBeNull();
    expect(loadColVis()).toBeNull();
  });

  it("loadColVis returns null when nothing is stored", () => {
    expect(loadColVis()).toBeNull();
  });

  it("loadColVis returns null (no throw) on corrupt JSON", () => {
    localStorage.setItem(COLVIS_KEY, "{not valid json");
    expect(() => loadColVis()).not.toThrow();
    expect(loadColVis()).toBeNull();
  });

  it("loadColVis returns null when the stored value is the JSON literal null", () => {
    localStorage.setItem(COLVIS_KEY, "null");
    expect(loadColVis()).toBeNull();
  });

  it("loadColVis returns null (no throw) when localStorage.getItem throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    expect(() => loadColVis()).not.toThrow();
    expect(loadColVis()).toBeNull();
  });
});

describe("toggle → save → load → effective (the full persistence cycle)", () => {
  it("an optional column toggled on round-trips to a visible column on reload", () => {
    // 1. user enables Availability zone
    const next = toggleColVis(cols, effectiveColVis(cols, null), "az")!;
    saveColVis(next);
    // 2. fresh load (e.g. navigating back to /servers)
    const reloaded = loadColVis();
    const eff = effectiveColVis(cols, reloaded);
    expect(eff.az).toBe(true);
    // defaults that were not touched are still in their default state
    expect(eff.ip).toBe(true);
    expect(eff.floating).toBe(true);
    expect(eff.id).toBe(false);
  });

  it("Reset clears storage so the next load falls back to defaults", () => {
    saveColVis(toggleColVis(cols, effectiveColVis(cols, null), "id")!);
    // resetCols persists null
    saveColVis(null);
    const eff = effectiveColVis(cols, loadColVis());
    expect(eff.id).toBe(false);
    expect(Object.values(eff).filter(Boolean)).toHaveLength(6);
  });
});
