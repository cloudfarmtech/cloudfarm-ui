/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  attachmentDisplay,
  attachmentOf,
  isInstanceOwner,
  portStatusMeta,
} from "./port-model";

describe("attachmentOf — device_owner → user-facing label (never the raw token)", () => {
  it("empty device_owner is Unattached and user-manageable", () => {
    const a = attachmentOf("", "", undefined);
    expect(a.label).toBe("Unattached");
    expect(a.klass).toBe("unattached");
    expect(a.manageable).toBe(true);
    expect(a.link).toBeUndefined();
  });

  it("compute:nova links to the instance and is NOT port-manageable", () => {
    const a = attachmentOf("compute:nova", "srv-1", "web-01");
    expect(a.label).toBe("Attached to web-01");
    expect(a.klass).toBe("instance");
    expect(a.manageable).toBe(false);
    expect(a.link).toEqual({ type: "instance", id: "srv-1" });
  });

  it("compute:nova with no resolved server name falls back to a generic label, still links", () => {
    const a = attachmentOf("compute:nova", "srv-2", undefined);
    expect(a.label).toBe("Attached to an instance");
    expect(a.link).toEqual({ type: "instance", id: "srv-2" });
  });

  it("compute:<az> (Nova sets device_owner per AZ) is an instance attachment with a link", () => {
    const a = attachmentOf("compute:az1", "srv-3", "vm-1");
    expect(a.label).toBe("Attached to vm-1");
    expect(a.klass).toBe("instance");
    expect(a.manageable).toBe(false);
    expect(a.link).toEqual({ type: "instance", id: "srv-3" });
  });

  it("compute:<az> with no resolved server name still links and reads generic", () => {
    const a = attachmentOf("compute:fra1-a", "srv-4", null);
    expect(a.label).toBe("Attached to an instance");
    expect(a.klass).toBe("instance");
    expect(a.link).toEqual({ type: "instance", id: "srv-4" });
  });

  it("compute:kuryr STILL resolves to Container port — a container port, not an instance", () => {
    const a = attachmentOf("compute:kuryr", "k", undefined);
    expect(a.label).toBe("Container port");
    expect(a.klass).toBe("system");
    expect(a.link).toBeUndefined();
  });

  it("every router owner maps to Router interface / gateway and links to the router", () => {
    for (const owner of [
      "network:router_interface",
      "network:router_interface_distributed",
      "network:router_ha_interface",
      "network:ha_router_replicated_interface",
    ]) {
      const a = attachmentOf(owner, "rtr-1", undefined);
      expect(a.label).toBe("Router interface");
      expect(a.klass).toBe("router");
      expect(a.manageable).toBe(false);
      expect(a.link).toEqual({ type: "router", id: "rtr-1" });
    }
    expect(attachmentOf("network:router_gateway", "rtr-2", undefined).label).toBe("Router gateway");
    expect(attachmentOf("network:router_centralized_snat", "rtr-3", undefined).label).toBe("Router SNAT");
  });

  it("dhcp / floating-ip / octavia / local-ip map to their system labels, no link, not manageable", () => {
    expect(attachmentOf("network:dhcp", "d", undefined).label).toBe("DHCP");
    expect(attachmentOf("network:floatingip", "f", undefined).label).toBe("Floating IP");
    expect(attachmentOf("network:floatingip_agent_gateway", "f", undefined).label).toBe("Floating IP gateway");
    expect(attachmentOf("Octavia", "lb", undefined).label).toBe("Load balancer");
    expect(attachmentOf("compute:kuryr", "k", undefined).label).toBe("Container port");
    const a = attachmentOf("network:dhcp", "d", undefined);
    expect(a.klass).toBe("system");
    expect(a.manageable).toBe(false);
    expect(a.link).toBeUndefined();
  });

  it("an unmapped non-empty owner is System-managed — never the raw token", () => {
    const a = attachmentOf("network:something_new", "x", undefined);
    expect(a.label).toBe("System-managed");
    expect(a.klass).toBe("system");
    expect(a.manageable).toBe(false);
    // the raw token must not leak into the label
    expect(a.label).not.toContain("network:");
    expect(a.label).not.toContain("something_new");
  });
});

describe("portStatusMeta — ports status buckets (NOT Nova; DOWN is benign)", () => {
  it("ACTIVE is success", () => {
    expect(portStatusMeta("ACTIVE")).toMatchObject({ kind: "success", label: "Active" });
  });
  it("DOWN is NEUTRAL, never error", () => {
    const m = portStatusMeta("DOWN");
    expect(m.kind).toBe("neutral");
    expect(m.label).toBe("Down");
  });
  it("BUILD is progress, ERROR is error", () => {
    expect(portStatusMeta("BUILD").kind).toBe("progress");
    expect(portStatusMeta("ERROR").kind).toBe("error");
  });
  it("N/A and unknown are neutral with the raw string preserved as label", () => {
    expect(portStatusMeta("N/A").kind).toBe("neutral");
    expect(portStatusMeta("WEIRD")).toMatchObject({ kind: "neutral", label: "WEIRD" });
  });
  it("is case-insensitive on the raw status", () => {
    expect(portStatusMeta("active").kind).toBe("success");
  });
});

/**
 * `attachmentDisplay` — what the Attachment column SHOWS (the attached
 * resource, not the relationship). It is a separate function from
 * `attachmentOf` on purpose: the sentence label `attachmentOf` returns feeds the
 * filter facet, the delete hints and the network-detail blockers.
 */
describe("attachmentDisplay — the attached resource, by name or short id", () => {
  it("names the instance when the server-name join resolved", () => {
    const a = attachmentOf("compute:nova", "srv-1", "web-01");
    expect(attachmentDisplay(a, "srv-1", "web-01")).toEqual({ text: "web-01", named: true });
  });

  it("falls back to the instance's SHORT id when the name did not resolve", () => {
    const id = "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83";
    const a = attachmentOf("compute:az1", id, undefined);
    expect(attachmentDisplay(a, id, undefined)).toEqual({ text: "d4e5f6a7", named: false });
  });

  it("names the router when a caller joined the router name", () => {
    const a = attachmentOf("network:router_gateway", "rtr-1", undefined);
    expect(attachmentDisplay(a, "rtr-1", undefined, "edge-router")).toEqual({
      text: "edge-router",
      named: true,
    });
  });

  it("falls back to the router's short id — the ports LIST runs no router-name read", () => {
    const id = "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94";
    const a = attachmentOf("network:router_interface", id, undefined);
    expect(attachmentDisplay(a, id, undefined)).toEqual({ text: "e5f6a7b8", named: false });
  });

  it("keeps the translated class label when there is no resource to name", () => {
    expect(attachmentDisplay(attachmentOf("", "", undefined), "")).toEqual({
      text: "Unattached",
      named: true,
    });
    expect(attachmentDisplay(attachmentOf("network:dhcp", "agent-1", undefined), "agent-1")).toEqual({
      text: "DHCP",
      named: true,
    });
  });
});

/**
 * `isInstanceOwner` is shared with `use-ports.ts`, which uses it to decide which
 * ports get an instance-name lookup. The two MUST agree: a port this module
 * translates as an instance but the hook skips renders a bare id in a column
 * that promises a name.
 */
describe("isInstanceOwner — the one instance-attachment predicate", () => {
  it("accepts every compute:<availability zone> spelling Nova actually emits", () => {
    for (const owner of ["compute:nova", "compute:az1", "compute:fra1-a", "compute:"]) {
      expect(isInstanceOwner(owner)).toBe(true);
    }
  });

  it("rejects the container port and every non-compute owner", () => {
    for (const owner of [
      "compute:kuryr",
      "network:router_interface",
      "network:dhcp",
      "network:floatingip",
      "Octavia",
      "",
      null,
      undefined,
    ]) {
      expect(isInstanceOwner(owner)).toBe(false);
    }
  });

  it("agrees with attachmentOf on every owner it is asked about", () => {
    const owners = [
      "compute:nova",
      "compute:az1",
      "compute:kuryr",
      "network:router_interface",
      "network:router_gateway",
      "network:dhcp",
      "",
    ];
    for (const owner of owners) {
      expect(isInstanceOwner(owner)).toBe(
        attachmentOf(owner, "dev-1", undefined).klass === "instance",
      );
    }
  });
});
