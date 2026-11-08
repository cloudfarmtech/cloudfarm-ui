/**
 * @vitest-environment node
 */
/**
 * floating-ips-detail-view.test.ts — unit tests for the floating-IP
 * detail page's PURE transforms (no React, no network):
 *
 *  - `assembleFloatingIpView` / `attachmentOfFip`  the Neutron → view mapping,
 *    including the id fallback every unresolved name takes and the rule that a
 *    raw `device_owner` token never becomes a display name.
 *  - `toPortForwardingRow`  the two sides of a forwarding, singular or range.
 *  - `isFloatingIpInUse` + the three action gates  the constraint this screen
 *    exists to get right: a floating IP that forwards ports is IN USE, and
 *    Neutron refuses both Associate and Release on it with a 409 — while
 *    `status: ERROR` and a missing router block nothing at all.
 *  - `releaseConsequence`  never claims the instance or its port is deleted.
 */

import { describe, it, expect } from "vitest";

import type { FloatingIp, FloatingIpPortForwarding } from "@/lib/openstack/neutron";

import {
  assembleFloatingIpView,
  attachmentOfFip,
  fipAssociateGate,
  fipDisassociateGate,
  fipReleaseGate,
  isFloatingIpInUse,
  releaseConsequence,
  toPortForwardingRow,
  withPortForwardingEvidence,
} from "./floating-ips-detail-view";

const OPEN = { enabled: true } as const;

function fip(over: Partial<FloatingIp> = {}): FloatingIp {
  return {
    id: "fip-1",
    floating_ip_address: "203.0.113.7",
    floating_network_id: "net-ext",
    port_id: null,
    fixed_ip_address: null,
    status: "DOWN",
    ...over,
  };
}

/* ------------------------------- mapping ---------------------------------- */

describe("assembleFloatingIpView", () => {
  it("maps the core Neutron fields onto the view", () => {
    const view = assembleFloatingIpView({
      fip: fip({
        status: "ACTIVE",
        description: "  Public ingress  ",
        created_at: "2025-01-15T09:30:00Z",
        updated_at: "2025-01-16T09:30:00Z",
        project_id: "proj-1",
      }),
    });
    expect(view.ip).toBe("203.0.113.7");
    expect(view.status).toBe("ACTIVE");
    expect(view.description).toBe("Public ingress");
    // RAW ISO through — the ValueCell family owns the format and the dash.
    expect(view.createdAt).toBe("2025-01-15T09:30:00Z");
    expect(view.updatedAt).toBe("2025-01-16T09:30:00Z");
    expect(view.projectId).toBe("proj-1");
  });

  it("falls every unresolved relation back to its id, never to a blank", () => {
    const view = assembleFloatingIpView({
      fip: fip({ router_id: "rtr-9", qos_policy_id: "qos-3" }),
    });
    expect(view.extNet).toEqual({ name: "net-ext", id: "net-ext" });
    expect(view.router).toEqual({ name: "rtr-9", id: "rtr-9" });
    expect(view.qos).toEqual({ name: "qos-3", id: "qos-3" });
  });

  it("uses a resolved name when the join landed", () => {
    const view = assembleFloatingIpView({
      fip: fip({ router_id: "rtr-9", qos_policy_id: "qos-3" }),
      extNetName: "ext-public",
      routerName: "prod-router",
      qosName: "gold",
    });
    expect(view.extNet.name).toBe("ext-public");
    expect(view.router?.name).toBe("prod-router");
    expect(view.qos?.name).toBe("gold");
  });

  it("leaves router and QoS null when Neutron carries neither", () => {
    const view = assembleFloatingIpView({ fip: fip() });
    expect(view.router).toBeNull();
    expect(view.qos).toBeNull();
  });

  it("reads port forwardings for EXISTENCE only", () => {
    expect(assembleFloatingIpView({ fip: fip() }).hasPortForwardings).toBe(false);
    expect(
      assembleFloatingIpView({
        fip: fip({ port_forwardings: [{ id: "pf-1", protocol: "tcp" }] }),
      }).hasPortForwardings,
    ).toBe(true);
  });

  it("carries the dns-integration values through untouched", () => {
    const view = assembleFloatingIpView({
      fip: fip({ dns_name: "web", dns_domain: "example.org." }),
    });
    expect(view.dnsName).toBe("web");
    expect(view.dnsDomain).toBe("example.org.");
  });
});

describe("attachmentOfFip", () => {
  it("resolves an instance-owned port to a linked instance", () => {
    const at = attachmentOfFip({
      fip: fip({
        port_id: "port-1",
        port_details: { device_id: "srv-1", device_owner: "compute:az-2" },
      }),
      instanceName: "web-prod-01",
    });
    expect(at).toEqual({ name: "web-prod-01", instanceId: "srv-1" });
  });

  it("resolves the instance on a cloud with NO fip-port-details, from the port read", () => {
    // Reading `port_details` alone would reduce every cloud without that extension to the
    // PORT's name, even though the fallback `GET /ports/{id}` has already named the instance.
    const at = attachmentOfFip({
      fip: fip({ port_id: "port-1", port_details: null }),
      deviceId: "srv-1",
      deviceOwner: "compute:nova",
      instanceName: "web-prod-01",
      portName: "web-01-port",
    });
    expect(at).toEqual({ name: "web-prod-01", instanceId: "srv-1" });
  });

  it("names a non-instance port WITHOUT a link", () => {
    const at = attachmentOfFip({
      fip: fip({
        port_id: "port-2",
        port_details: { device_id: "rtr-1", device_owner: "network:router_interface" },
      }),
      portName: "gw-port",
    });
    expect(at).toEqual({ name: "gw-port", instanceId: null });
  });

  it("never renders the raw device_owner token as a name", () => {
    const at = attachmentOfFip({
      fip: fip({
        port_id: "port-3",
        port_details: { device_id: "lb-1", device_owner: "Octavia" },
      }),
    });
    // No port name anywhere → the port id, which is at least an identifier the
    // operator can paste. Never "Octavia", never "network:router_interface".
    expect(at).toEqual({ name: "port-3", instanceId: null });
  });

  it("is null for an unbound floating IP", () => {
    expect(attachmentOfFip({ fip: fip() })).toBeNull();
  });

  it("does not link a compute port whose instance name never resolved", () => {
    const at = attachmentOfFip({
      fip: fip({
        port_id: "port-4",
        port_details: { device_id: "srv-x", device_owner: "compute:nova", name: "tap-x" },
      }),
    });
    // A link to an instance this project cannot read is a dead end dressed as
    // navigation — the port keeps its own name instead.
    expect(at).toEqual({ name: "tap-x", instanceId: null });
  });
});

/* --------------------------- port forwardings ------------------------------ */

describe("toPortForwardingRow", () => {
  const pf = (over: Partial<FloatingIpPortForwarding> = {}): FloatingIpPortForwarding => ({
    id: "pf-1",
    protocol: "tcp",
    ...over,
  });

  it("renders the singular ports as address:port", () => {
    expect(
      toPortForwardingRow(
        pf({ external_port: 8080, internal_ip_address: "10.10.0.21", internal_port: 80 }),
      ),
    ).toEqual({
      id: "pf-1",
      protocol: "TCP",
      external: "8080",
      internal: "10.10.0.21:80",
      description: "",
      // The raw sides the Edit dialog pre-fills from, alongside the two the
      // table renders — one object per forwarding, so the screen never holds a
      // display copy and a form copy that can disagree.
      protocolValue: "tcp",
      internalPortId: "",
      internalAddress: "10.10.0.21",
      internalPorts: "80",
      shape: "single",
    });
  });

  // The honest single-vs-range test is the SINGULAR attribute's presence, not a
  // dash in the rendered string: a cloud with the port-ranges extension answers
  // a one-port rule with BOTH forms, so "the range pair is there" proves nothing.
  it("calls a degenerate range single, although Neutron sent both forms", () => {
    const row = toPortForwardingRow(
      pf({
        external_port: 65000,
        external_port_range: "65000:65000",
        internal_ip_address: "10.10.0.80",
        internal_port: 65000,
        internal_port_range: "65000:65000",
        internal_port_id: "port-9",
      }),
    );
    expect(row.shape).toBe("single");
    expect(row.external).toBe("65000");
    expect(row.internalPorts).toBe("65000");
    expect(row.internalPortId).toBe("port-9");
  });

  it("calls a real range a range, and keeps its sides apart", () => {
    const row = toPortForwardingRow(
      pf({
        external_port_range: "9000:9010",
        internal_ip_address: "10.10.0.70",
        internal_port_range: "8000:8010",
      }),
    );
    expect(row.shape).toBe("range");
    expect(row.external).toBe("9000-9010");
    expect(row.internalAddress).toBe("10.10.0.70");
    expect(row.internalPorts).toBe("8000-8010");
  });

  it("falls back to the port RANGE attributes on a cloud that sends only the range", () => {
    const row = toPortForwardingRow(
      pf({
        protocol: "udp",
        external_port_range: "8000:8010",
        internal_ip_address: "10.10.0.22",
        internal_port_range: "9000:9010",
      }),
    );
    // Neutron writes a range colon-separated; the internal side already joins
    // its address with a colon, so the range takes a dash and the one colon
    // left is the address separator. The numbers are Neutron's, untouched.
    expect(row.external).toBe("8000-8010");
    expect(row.internal).toBe("10.10.0.22:9000-9010");
    expect(row.protocol).toBe("UDP");
  });

  // On a cloud with the port-ranges extension a single-port forwarding comes back carrying
  // BOTH the singular and the range attributes (Neutron's `modify_fields_from_db` always emits
  // the range pair when the DB row has `*_port_start`/`*_port_end`, and additionally emits the
  // singular pair when `start == end`; upstream source; not observed). The singular must win
  // here, or a plain 65000 renders as the degenerate range "65000-65000".
  it("prefers the singular port when the response carries both forms for a degenerate range", () => {
    const row = toPortForwardingRow(
      pf({
        protocol: "tcp",
        external_port: 65000,
        external_port_range: "65000:65000",
        internal_ip_address: "10.10.10.80",
        internal_port: 65000,
        internal_port_range: "65000:65000",
        internal_port_id: "00000000-1111-4222-8333-444444444444",
      }),
    );
    expect(row.external).toBe("65000");
    expect(row.internal).toBe("10.10.10.80:65000");
  });

  it("leaves a side empty rather than rendering a stray separator", () => {
    const row = toPortForwardingRow(pf({ internal_ip_address: "10.10.0.23" }));
    expect(row.external).toBe("");
    expect(row.internal).toBe("10.10.0.23");
  });
});

describe("withPortForwardingEvidence", () => {
  const base = () => assembleFloatingIpView({ fip: fip({ status: "ACTIVE" }) });

  it("turns the flag ON from the sub-collection when the inlined array was absent", () => {
    // The trap: `port_forwardings` is gated on `expose-port-forwarding-in-fip`,
    // which is NOT the extension that serves the forwardings. A cloud can have
    // the forwardings and not inline them — and then the seed reads false for
    // an address Neutron will refuse to associate or release.
    const seeded = base();
    expect(seeded.hasPortForwardings).toBe(false);
    const corrected = withPortForwardingEvidence(seeded, { state: "ready", count: 1 });
    expect(corrected.hasPortForwardings).toBe(true);
    expect(fipReleaseGate(corrected, OPEN).enabled).toBe(false);
    expect(fipAssociateGate(corrected, OPEN).enabled).toBe(false);
  });

  it("turns the flag OFF when the authority says zero", () => {
    const seeded = assembleFloatingIpView({
      fip: fip({ port_forwardings: [{ id: "pf-1", protocol: "tcp" }] }),
    });
    expect(seeded.hasPortForwardings).toBe(true);
    expect(
      withPortForwardingEvidence(seeded, { state: "ready", count: 0 }).hasPortForwardings,
    ).toBe(false);
  });

  it("keeps the seed while the read is in flight or has failed", () => {
    // A transient read failure must not start blocking actions that are fine.
    const seeded = base();
    for (const state of ["loading", "error"] as const) {
      expect(withPortForwardingEvidence(seeded, { state, count: 3 })).toBe(seeded);
    }
  });
});

/* -------------------------------- gating ---------------------------------- */

describe("isFloatingIpInUse", () => {
  it("is true for a bound address", () => {
    expect(isFloatingIpInUse({ portId: "port-1", hasPortForwardings: false })).toBe(true);
  });

  it("is true for a forwarding-only address — the defect this guards", () => {
    // Neutron returns port_id: null, status: ACTIVE for exactly this case.
    expect(isFloatingIpInUse({ portId: null, hasPortForwardings: true })).toBe(true);
  });

  it("is false only when neither holds", () => {
    expect(isFloatingIpInUse({ portId: null, hasPortForwardings: false })).toBe(false);
  });
});

describe("fipAssociateGate", () => {
  it("is open for a genuinely free address", () => {
    expect(fipAssociateGate({ portId: null, hasPortForwardings: false }, OPEN)).toEqual({
      enabled: true,
    });
  });

  it("blocks an already-attached address and points at Detach", () => {
    const gate = fipAssociateGate({ portId: "port-1", hasPortForwardings: false }, OPEN);
    expect(gate.enabled).toBe(false);
    expect(gate.reason).toContain("already attached");
  });

  it("blocks a forwarding address — Neutron answers 409", () => {
    const gate = fipAssociateGate({ portId: null, hasPortForwardings: true }, OPEN);
    expect(gate.enabled).toBe(false);
    expect(gate.reason).toContain("forwards ports");
  });

  it("returns the ownership block unchanged when the gate is already shut", () => {
    const owned = { enabled: false, reason: "Owned by another project." };
    expect(fipAssociateGate({ portId: null, hasPortForwardings: false }, owned)).toBe(owned);
  });
});

describe("fipDisassociateGate", () => {
  it("is open while a port is bound", () => {
    expect(fipDisassociateGate({ portId: "port-1" }, OPEN)).toEqual({ enabled: true });
  });

  it("is shut when nothing is bound", () => {
    expect(fipDisassociateGate({ portId: null }, OPEN).enabled).toBe(false);
  });
});

describe("fipReleaseGate", () => {
  it("is open for an ATTACHED address — Neutron detaches and frees in one step", () => {
    expect(fipReleaseGate({ hasPortForwardings: false }, OPEN)).toEqual({ enabled: true });
  });

  it("is shut only by port forwardings", () => {
    const gate = fipReleaseGate({ hasPortForwardings: true }, OPEN);
    expect(gate.enabled).toBe(false);
    expect(gate.reason).toContain("forwards ports");
  });
});

describe("the gates invent no rule Neutron does not have", () => {
  it("ERROR status blocks nothing", () => {
    // status is not an input to any gate — asserted by construction: the gates
    // take only portId / hasPortForwardings, and an ERROR address is free.
    expect(fipAssociateGate({ portId: null, hasPortForwardings: false }, OPEN).enabled).toBe(true);
    expect(fipReleaseGate({ hasPortForwardings: false }, OPEN).enabled).toBe(true);
  });

  it("a missing router blocks nothing — Neutron sets router_id during associate", () => {
    const view = assembleFloatingIpView({ fip: fip() });
    expect(view.router).toBeNull();
    expect(fipAssociateGate(view, OPEN).enabled).toBe(true);
  });
});

/* ----------------------------- release copy -------------------------------- */

describe("releaseConsequence", () => {
  it("names only the pool for a free address", () => {
    const text = releaseConsequence({ portId: null, ip: "203.0.113.7" });
    expect(text).toContain("returns 203.0.113.7 to the public pool");
    expect(text).toContain("cannot be undone");
  });

  it("names the attached resource and its loss of reachability", () => {
    const text = releaseConsequence({ portId: "port-1", ip: "203.0.113.7" }, "web-prod-01");
    expect(text).toContain("web-prod-01 loses this public address");
    expect(text).toContain("detaches and frees it in one step");
  });

  it("never claims the port or the instance is deleted", () => {
    const text = releaseConsequence({ portId: "port-1", ip: "203.0.113.7" }, "web-prod-01");
    expect(text).not.toMatch(/delete/i);
    expect(text).not.toMatch(/\bport\b/i);
  });

  it("falls back to a neutral subject when the attachment never resolved", () => {
    const text = releaseConsequence({ portId: "port-1", ip: "203.0.113.7" });
    expect(text).toContain("The attached resource loses this public address");
  });
});
