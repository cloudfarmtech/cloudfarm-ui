/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { portActionSet, portActionShortReason } from "./port-action-set";

describe("portActionSet — control placement by attachment class", () => {
  it("instance: Go-to-instance + Detach are primary; Edit + Add fixed IP overflow (no Delete)", () => {
    expect(portActionSet("instance")).toEqual({
      primary: ["goInstance", "detach"],
      more: ["edit", "addFixedIp"],
    });
  });

  it("router: only Go-to-router is primary; Edit/Add fixed IP/Delete overflow (no Detach)", () => {
    expect(portActionSet("router")).toEqual({
      primary: ["goRouter"],
      more: ["edit", "addFixedIp", "delete"],
    });
  });

  it("unattached: Edit + Add fixed IP are primary; Delete overflows", () => {
    expect(portActionSet("unattached")).toEqual({
      primary: ["edit", "addFixedIp"],
      more: ["delete"],
    });
  });

  it("system: no primary controls; everything overflows (all gated at render)", () => {
    expect(portActionSet("system")).toEqual({
      primary: [],
      more: ["edit", "addFixedIp", "delete"],
    });
  });

  it("addPair never appears in the bar for any class (it lives only in the Address Pairs section header)", () => {
    for (const cls of ["instance", "router", "unattached", "system"] as const) {
      const set = portActionSet(cls);
      expect([...set.primary, ...set.more]).not.toContain("addPair");
    }
  });

  it("Detach only ever appears for the instance class", () => {
    for (const cls of ["router", "unattached", "system"] as const) {
      const set = portActionSet(cls);
      expect([...set.primary, ...set.more]).not.toContain("detach");
    }
  });

  it("Delete never appears for the instance class (Detach replaces it)", () => {
    const set = portActionSet("instance");
    expect([...set.primary, ...set.more]).not.toContain("delete");
  });
});

describe("portActionShortReason — menu-sized gate reason", () => {
  it("maps each managed class to its short reason", () => {
    expect(portActionShortReason("instance")).toBe("managed by its instance");
    expect(portActionShortReason("router")).toBe("managed by its router");
    expect(portActionShortReason("system")).toBe("system-managed port");
  });
  it("is empty for an unattached (editable) port", () => {
    expect(portActionShortReason("unattached")).toBe("");
  });
});
