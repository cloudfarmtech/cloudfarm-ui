/**
 * @vitest-environment node
 */
/**
 * fip-logic.test.ts — unit tests for the Floating IPs screen's pure business
 * logic (extracted from the dialogs + client + hook bodies). No render, no
 * network.
 *
 *  - isReleaseConfirmed       type-to-confirm token gate ("RELEASE" exactly)
 *  - countStillAttached       bulk-release "N still attached" surface
 *  - requiresFixedIpChoice    Associate conditional Fixed-IP rule (>1 fixed IP)
 *  - resolveAssociateFixedIp  single-IP auto-fill / multi-IP pass-through
 *  - associateReady           Associate submit-enable predicate
 *  - buildAssociableTargets   associable picker projection + excluded-port filter
 *  - hasQosFipExtension       qos-fip capability detection (column/field visibility)
 *  - assembleFloatingIpColumns qos column insert + admin Project column append
 *  - idNameMap / isComputeOwner shared id→name + compute-owner predicate
 *
 * Expectations are transcribed from the documented contracts, not the impl.
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import type { Port } from "@/lib/openstack/neutron";
import {
  assembleFloatingIpColumns,
  associateReady,
  buildAssociableTargets,
  buildTakenFixedIpsByPort,
  countStillAttached,
  forwardingCellText,
  friendlyPortRole,
  hasQosFipExtension,
  idNameMap,
  isComputeOwner,
  isReleaseConfirmed,
  requiresFixedIpChoice,
  resolveAssociateFixedIp,
  toFipForwardingSummary,
} from "./fip-logic";

/* --------------------------------- fixtures ------------------------------- */

const port = (over: Partial<Port> = {}): Port => ({
  id: "port-1",
  name: "",
  status: "ACTIVE",
  network_id: "net-1",
  mac_address: "fa:16:3e:00:00:01",
  fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.5" }],
  device_id: "",
  device_owner: "",
  security_groups: [],
  admin_state_up: true,
  ...over,
});

/* ----------------------------- type-to-confirm ---------------------------- */

describe("isReleaseConfirmed — type-to-confirm token gate", () => {
  it("enables ONLY for the exact token RELEASE", () => {
    expect(isReleaseConfirmed("RELEASE")).toBe(true);
  });

  it("trims surrounding whitespace before matching", () => {
    expect(isReleaseConfirmed("  RELEASE  ")).toBe(true);
    expect(isReleaseConfirmed("\tRELEASE\n")).toBe(true);
  });

  it("rejects empty / whitespace-only", () => {
    expect(isReleaseConfirmed("")).toBe(false);
    expect(isReleaseConfirmed("   ")).toBe(false);
  });

  it("rejects lowercase / mixed case", () => {
    expect(isReleaseConfirmed("release")).toBe(false);
    expect(isReleaseConfirmed("Release")).toBe(false);
    expect(isReleaseConfirmed("ReLeAsE")).toBe(false);
  });

  it("rejects partial / extended tokens", () => {
    expect(isReleaseConfirmed("RELEAS")).toBe(false);
    expect(isReleaseConfirmed("RELEASEE")).toBe(false);
    expect(isReleaseConfirmed("RELEASE NOW")).toBe(false);
    expect(isReleaseConfirmed("DELETE")).toBe(false);
  });
});

/* --------------------------- bulk attached count -------------------------- */

describe("countStillAttached — bulk-release attachment surface", () => {
  it("counts targets with a non-null port_id (NOT status-driven)", () => {
    const targets = [
      { port_id: "p-1" },
      { port_id: null },
      { port_id: "p-2" },
      { port_id: null },
    ];
    expect(countStillAttached(targets)).toBe(2);
  });

  it("is 0 when every selected FIP is free", () => {
    expect(countStillAttached([{ port_id: null }, { port_id: null }])).toBe(0);
  });

  it("is 0 for an empty selection", () => {
    expect(countStillAttached([])).toBe(0);
  });

  it("counts all when every selected FIP is attached", () => {
    expect(countStillAttached([{ port_id: "a" }, { port_id: "b" }])).toBe(2);
  });
});

/* ----------------------- associate conditional fixed IP ------------------- */

describe("requiresFixedIpChoice — Associate conditional Fixed-IP rule", () => {
  it("requires a choice ONLY when the port has >1 fixed IP", () => {
    expect(requiresFixedIpChoice(["10.0.0.5", "10.0.0.6"])).toBe(true);
    expect(requiresFixedIpChoice(["10.0.0.5", "10.0.0.6", "10.0.0.7"])).toBe(true);
  });

  it("does NOT require a choice for a single-IP port", () => {
    expect(requiresFixedIpChoice(["10.0.0.5"])).toBe(false);
  });

  it("does NOT require a choice for a port with no fixed IPs", () => {
    expect(requiresFixedIpChoice([])).toBe(false);
  });
});

describe("resolveAssociateFixedIp — auto-fill vs pass-through", () => {
  it("auto-fills the single fixed IP, ignoring the (hidden) pick", () => {
    expect(resolveAssociateFixedIp(["10.0.0.5"], "")).toBe("10.0.0.5");
  });

  it("passes the user's pick through for a multi-IP port", () => {
    expect(resolveAssociateFixedIp(["10.0.0.5", "10.0.0.6"], "10.0.0.6")).toBe("10.0.0.6");
  });

  it("returns empty string when a port has no fixed IPs", () => {
    expect(resolveAssociateFixedIp([], "")).toBe("");
  });

  it("never resolves to a taken fixed IP (defense-in-depth guard)", () => {
    expect(
      resolveAssociateFixedIp(["10.0.0.5", "10.0.0.6"], "10.0.0.6", ["10.0.0.6"]),
    ).toBe("");
    expect(
      resolveAssociateFixedIp(["10.0.0.5", "10.0.0.6"], "10.0.0.5", ["10.0.0.6"]),
    ).toBe("10.0.0.5");
  });
});

describe("associateReady — submit-enable predicate", () => {
  it("is false until a target is chosen", () => {
    expect(associateReady("", ["10.0.0.5"], "")).toBe(false);
  });

  it("is true once a single-IP target is chosen (no fixed-IP pick needed)", () => {
    expect(associateReady("port-1", ["10.0.0.5"], "")).toBe(true);
  });

  it("requires a fixed-IP pick for a multi-IP target", () => {
    expect(associateReady("port-1", ["10.0.0.5", "10.0.0.6"], "")).toBe(false);
    expect(associateReady("port-1", ["10.0.0.5", "10.0.0.6"], "10.0.0.6")).toBe(true);
  });

  it("rejects a taken fixed IP even if somehow picked (defense-in-depth guard)", () => {
    expect(
      associateReady("port-1", ["10.0.0.5", "10.0.0.6"], "10.0.0.6", ["10.0.0.6"]),
    ).toBe(false);
    expect(
      associateReady("port-1", ["10.0.0.5", "10.0.0.6"], "10.0.0.5", ["10.0.0.6"]),
    ).toBe(true);
  });
});

/* ----------------------------- picker exclusion --------------------------- */

describe("buildAssociableTargets — projection + per-fixed-IP taken filter", () => {
  const servers = [{ id: "srv-1", name: "web-prod-01" }];

  it("maps a compute port to an instance target labelled with the server name", () => {
    const { instances, ports } = buildAssociableTargets(
      servers,
      [port({ id: "p-c", device_owner: "compute:nova", device_id: "srv-1" })],
      {},
    );
    expect(instances).toEqual([
      { value: "p-c", label: "web-prod-01", fixedIps: ["10.0.0.5"], takenFixedIps: [] },
    ]);
    expect(ports).toEqual([]);
  });

  it("EXCLUDES a port whose single fixed IP is already taken", () => {
    const { instances } = buildAssociableTargets(
      servers,
      [port({ id: "p-c", device_owner: "compute:nova", device_id: "srv-1" })],
      { "p-c": new Set(["10.0.0.5"]) },
    );
    expect(instances).toEqual([]);
  });

  it("KEEPS a multi-fixed-IP port with one taken IP, marking only that IP taken", () => {
    const { instances } = buildAssociableTargets(
      servers,
      [
        port({
          id: "p-multi",
          device_owner: "compute:nova",
          device_id: "srv-1",
          fixed_ips: [
            { subnet_id: "sub-1", ip_address: "10.0.0.5" },
            { subnet_id: "sub-1", ip_address: "10.0.0.6" },
          ],
        }),
      ],
      { "p-multi": new Set(["10.0.0.5"]) },
    );
    expect(instances).toEqual([
      {
        value: "p-multi",
        label: "web-prod-01",
        fixedIps: ["10.0.0.5", "10.0.0.6"],
        takenFixedIps: ["10.0.0.5"],
      },
    ]);
  });

  it("EXCLUDES a multi-fixed-IP port only when EVERY fixed IP is taken", () => {
    const { instances } = buildAssociableTargets(
      servers,
      [
        port({
          id: "p-multi",
          device_owner: "compute:nova",
          device_id: "srv-1",
          fixed_ips: [
            { subnet_id: "sub-1", ip_address: "10.0.0.5" },
            { subnet_id: "sub-1", ip_address: "10.0.0.6" },
          ],
        }),
      ],
      { "p-multi": new Set(["10.0.0.5", "10.0.0.6"]) },
    );
    expect(instances).toEqual([]);
  });

  it("treats a FIP with a port_id but no fixed_ip_address as taking the WHOLE port", () => {
    const takenFixedIpsByPort = buildTakenFixedIpsByPort([
      { port_id: "p-multi", fixed_ip_address: null },
    ]);
    const { instances } = buildAssociableTargets(
      servers,
      [
        port({
          id: "p-multi",
          device_owner: "compute:nova",
          device_id: "srv-1",
          fixed_ips: [
            { subnet_id: "sub-1", ip_address: "10.0.0.5" },
            { subnet_id: "sub-1", ip_address: "10.0.0.6" },
          ],
        }),
      ],
      takenFixedIpsByPort,
    );
    expect(instances).toEqual([]);
  });

  it("skips ports with no fixed IP (nothing to map a floating IP to)", () => {
    const { instances, ports } = buildAssociableTargets(
      servers,
      [port({ id: "p-empty", device_owner: "compute:nova", device_id: "srv-1", fixed_ips: [] })],
      {},
    );
    expect(instances).toEqual([]);
    expect(ports).toEqual([]);
  });

  it("routes a router-interface port to the `ports` list (not instances), with a FRIENDLY role tag", () => {
    const { instances, ports } = buildAssociableTargets(
      servers,
      [port({ id: "p-r", name: "router-if", device_owner: "network:router_interface" })],
      {},
    );
    expect(instances).toEqual([]);
    expect(ports).toEqual([
      { value: "p-r", label: "router-if · router-iface", fixedIps: ["10.0.0.5"], takenFixedIps: [] },
    ]);
    // No raw colon-enum ever leaks into the picker label.
    expect(ports[0].label).not.toContain(":");
  });

  it("excludes DHCP ports and unowned ports entirely", () => {
    const { instances, ports } = buildAssociableTargets(
      servers,
      [
        port({ id: "p-dhcp", device_owner: "network:dhcp" }),
        port({ id: "p-none", device_owner: "" }),
      ],
      {},
    );
    expect(instances).toEqual([]);
    expect(ports).toEqual([]);
  });

  it("falls back to the port name / id when the server can't be resolved", () => {
    const { instances } = buildAssociableTargets(
      [],
      [port({ id: "p-c", name: "orphan-port", device_owner: "compute:nova", device_id: "missing" })],
      {},
    );
    expect(instances).toEqual([
      { value: "p-c", label: "orphan-port", fixedIps: ["10.0.0.5"], takenFixedIps: [] },
    ]);
  });

  it("tolerates undefined servers and ports", () => {
    expect(buildAssociableTargets(undefined, undefined, {})).toEqual({
      instances: [],
      ports: [],
    });
  });
});

/* ------------------------- taken-fixed-IPs-by-port ------------------------- */

describe("buildTakenFixedIpsByPort — per-port taken-IP map from the loaded FIPs", () => {
  it("groups fixed IPs taken by port_id", () => {
    const map = buildTakenFixedIpsByPort([
      { port_id: "p-1", fixed_ip_address: "10.0.0.5" },
      { port_id: "p-1", fixed_ip_address: "10.0.0.6" },
      { port_id: "p-2", fixed_ip_address: "10.0.0.9" },
    ]);
    expect(map["p-1"]).toEqual(new Set(["10.0.0.5", "10.0.0.6"]));
    expect(map["p-2"]).toEqual(new Set(["10.0.0.9"]));
  });

  it("ignores FIPs with no port_id (free FIPs)", () => {
    const map = buildTakenFixedIpsByPort([{ port_id: null, fixed_ip_address: null }]);
    expect(map).toEqual({});
  });

  it("returns an empty map for an empty list", () => {
    expect(buildTakenFixedIpsByPort([])).toEqual({});
  });
});

/* ---------------------------- qos-fip capability -------------------------- */

describe("hasQosFipExtension — capability → visibility derivation", () => {
  it("is true when the qos-fip alias is present", () => {
    expect(hasQosFipExtension([{ alias: "router" }, { alias: "qos-fip" }])).toBe(true);
  });

  it("is false when the extension is absent", () => {
    expect(hasQosFipExtension([{ alias: "router" }, { alias: "qos" }])).toBe(false);
  });

  it("defaults to false for an empty / undefined extension list", () => {
    expect(hasQosFipExtension([])).toBe(false);
    expect(hasQosFipExtension(undefined)).toBe(false);
  });
});

/* ----------------------------- column assembly ---------------------------- */

describe("assembleFloatingIpColumns — qos + admin column gating", () => {
  type Col = { key: string };
  const base: Col[] = [
    { key: "ip" },
    { key: "status" },
    { key: "assoc" },
    { key: "fixed" },
    { key: "description" },
    { key: "router" },
    { key: "extNet" },
    { key: "created" },
    { key: "uid" },
  ];
  const qos: Col = { key: "qos" };
  const project: Col = { key: "project" };

  it("excludes the QoS column when the extension is absent", () => {
    const cols = assembleFloatingIpColumns(base, qos, project, { qosExt: false, admin: false });
    expect(cols.map((c) => c.key)).not.toContain("qos");
  });

  it("inserts the QoS column right after Description when present", () => {
    const cols = assembleFloatingIpColumns(base, qos, project, { qosExt: true, admin: false });
    const keys = cols.map((c) => c.key);
    expect(keys[keys.indexOf("description") + 1]).toBe("qos");
  });

  it("appends the Project column ONLY for an admin scope", () => {
    const member = assembleFloatingIpColumns(base, qos, project, { qosExt: true, admin: false });
    expect(member.map((c) => c.key)).not.toContain("project");

    const admin = assembleFloatingIpColumns(base, qos, project, { qosExt: true, admin: true });
    expect(admin.map((c) => c.key)).toContain("project");
    expect(admin[admin.length - 1].key).toBe("project");
  });

  it("does not mutate the base column array", () => {
    const len = base.length;
    assembleFloatingIpColumns(base, qos, project, { qosExt: true, admin: true });
    expect(base).toHaveLength(len);
  });
});

/* ------------------------------- shared utils ----------------------------- */

describe("idNameMap — id→name map (name falls back to id)", () => {
  it("maps id to trimmed name", () => {
    expect(idNameMap([{ id: "a", name: "  Alpha  " }])).toEqual({ a: "Alpha" });
  });

  it("falls back to the id when name is empty / blank / missing", () => {
    expect(idNameMap([{ id: "a", name: "" }, { id: "b", name: "  " }, { id: "c" }])).toEqual({
      a: "a",
      b: "b",
      c: "c",
    });
  });

  it("returns an empty map for undefined input", () => {
    expect(idNameMap(undefined)).toEqual({});
  });
});

describe("friendlyPortRole — curated tag (never a raw device_owner enum)", () => {
  it("maps every router-interface variant to `router-iface`", () => {
    expect(friendlyPortRole("network:router_interface")).toBe("router-iface");
    expect(friendlyPortRole("network:router_interface_distributed")).toBe("router-iface");
    expect(friendlyPortRole("network:ha_router_replicated_interface")).toBe("router-iface");
  });

  it("maps the router gateway owner to `gateway`", () => {
    expect(friendlyPortRole("network:router_gateway")).toBe("gateway");
  });

  it("maps VIP / load-balancer owners to `vip`", () => {
    expect(friendlyPortRole("neutron:LOADBALANCERV2")).toBe("vip");
    expect(friendlyPortRole("network:f5lbaasv2")).toBe("vip");
    expect(friendlyPortRole("Octavia")).toBe("vip");
  });

  it("maps DHCP and compute owners to `dhcp` / `instance`", () => {
    expect(friendlyPortRole("network:dhcp")).toBe("dhcp");
    expect(friendlyPortRole("compute:nova")).toBe("instance");
    expect(friendlyPortRole("compute:az-1")).toBe("instance");
  });

  it("humanizes an unmapped owner: strips the prefix, lowercases, `_` → `-`", () => {
    expect(friendlyPortRole("network:routed")).toBe("routed");
    expect(friendlyPortRole("network:something_new")).toBe("something-new");
    expect(friendlyPortRole("Neutron:WEIRD_THING")).toBe("weird-thing");
  });

  it("falls back to `port` for empty / nullish owners", () => {
    expect(friendlyPortRole("")).toBe("port");
    expect(friendlyPortRole("   ")).toBe("port");
    expect(friendlyPortRole(null)).toBe("port");
    expect(friendlyPortRole(undefined)).toBe("port");
  });

  it("never returns a string containing a colon (no raw enum can leak)", () => {
    const owners = [
      "network:router_interface",
      "network:router_interface_distributed",
      "network:ha_router_replicated_interface",
      "network:router_gateway",
      "network:dhcp",
      "compute:nova",
      "neutron:LOADBALANCERV2",
      "network:f5lbaasv2",
      "Octavia",
      "network:something_new",
      "Neutron:WEIRD_THING",
      "some:unknown:owner",
      "",
    ];
    for (const o of owners) expect(friendlyPortRole(o)).not.toContain(":");
  });
});

describe("isComputeOwner — compute device-owner predicate", () => {
  it("is true for any compute:* owner (case-insensitive, trimmed)", () => {
    expect(isComputeOwner("compute:nova")).toBe(true);
    expect(isComputeOwner("compute:az-1")).toBe(true);
    expect(isComputeOwner("  COMPUTE:nova  ")).toBe(true);
  });

  it("is false for router / dhcp / empty / nullish owners", () => {
    expect(isComputeOwner("network:router_interface")).toBe(false);
    expect(isComputeOwner("network:dhcp")).toBe(false);
    expect(isComputeOwner("")).toBe(false);
    expect(isComputeOwner(null)).toBe(false);
    expect(isComputeOwner(undefined)).toBe(false);
  });
});

/* --------------------------- forwarding summary ---------------------------- */

describe("toFipForwardingSummary", () => {
  const pf = (over: Partial<neutron.FloatingIpPortForwarding> = {}) =>
    ({ id: "pf-1", protocol: "tcp", ...over }) as neutron.FloatingIpPortForwarding;

  it("names the one single-port rule in full, protocol included", () => {
    // Two rules on one address may differ ONLY by protocol — Neutron's unique
    // constraint is (floatingip_id, protocol, external range) — so a cell that
    // dropped it would render two different rules identically.
    expect(
      toFipForwardingSummary([
        pf({ external_port: 8080, internal_ip_address: "10.0.0.5", internal_port: 80 }),
      ]),
    ).toEqual({ count: 1, pair: "TCP 8080 → 10.0.0.5:80" });
  });

  // Neutron adds the singular port only when that side's range start equals its
  // end, and the whitelist pops the range attributes — so an N-N range reaches
  // the list with NO port numbers and nothing to fall back to.
  it("cannot name a range rule, and says so by counting", () => {
    expect(
      toFipForwardingSummary([pf({ internal_ip_address: "10.0.0.70" })]),
    ).toEqual({ count: 1, pair: null });
  });

  // The asymmetric case, and the one that would print the gap first: a fan-in
  // rule keeps its single internal port and loses the external one.
  it("cannot name a fan-in rule either, though one side survives", () => {
    expect(
      toFipForwardingSummary([
        pf({ internal_ip_address: "10.0.0.70", internal_port: 80 }),
      ]),
    ).toEqual({ count: 1, pair: null });
  });

  it("counts rather than picking a favourite when there is more than one", () => {
    expect(
      toFipForwardingSummary([
        pf({ external_port: 8080, internal_ip_address: "10.0.0.5", internal_port: 80 }),
        pf({ id: "pf-2", external_port: 2222, internal_ip_address: "10.0.0.12", internal_port: 22 }),
      ]),
    ).toEqual({ count: 2, pair: null });
  });

  it("reads an absent array as none, never as unknown", () => {
    expect(toFipForwardingSummary(undefined)).toEqual({ count: 0, pair: null });
    expect(toFipForwardingSummary([])).toEqual({ count: 0, pair: null });
  });
});

describe("forwardingCellText", () => {
  it("prefixes the named rule", () => {
    expect(forwardingCellText({ count: 1, pair: "UDP 51820 → 10.0.0.12:51820" })).toBe(
      "Port Forwarding: UDP 51820 → 10.0.0.12:51820",
    );
  });

  it("counts in the singular and the plural", () => {
    expect(forwardingCellText({ count: 1, pair: null })).toBe("Port Forwarding: 1 rule");
    expect(forwardingCellText({ count: 3, pair: null })).toBe("Port Forwarding: 3 rules");
  });
});
