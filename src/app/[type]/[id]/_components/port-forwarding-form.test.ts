/**
 * port-forwarding-form.test.ts — the Forward-port form's rules, pinned.
 *
 * Three things here are worth a test rather than a reading, and each has a
 * Neutron behaviour behind it that a plausible-looking implementation gets wrong:
 *  - a range is `lo-hi` in the UI and `lo:hi` on the wire, and the width rule
 *    between the two sides is asymmetric (fan-in is legal, fan-out is a 400);
 *  - a request must carry exactly ONE form per side and BOTH sides, because
 *    Neutron answers neither mistake with a 400 — it discards a range, or 500s;
 *  - a rejection has to land on the field it is about, and the one fault that
 *    quotes a field name it is NOT about must stay off that field.
 */

import { describe, it, expect } from "vitest";

import type { Port } from "@/lib/openstack/neutron";
import {
  PF_BLANK_VALUES,
  buildPfCandidates,
  pfCandidateReason,
  pfFaultField,
  pfPairLabel,
  pfSubmitBlocker,
  pfWithCurrentTarget,
  toPortForwardingWrite,
  validatePfPorts,
  type PfCandidate,
  type PfEligibilityContext,
  type PfFormValues,
} from "./port-forwarding-form";

/* --------------------------------- helpers -------------------------------- */

const port = (over: Partial<Port> = {}): Port =>
  ({
    id: "p-1",
    name: "",
    status: "ACTIVE",
    network_id: "net-app",
    mac_address: "fa:16:3e:00:00:01",
    fixed_ips: [{ ip_address: "10.0.0.5", subnet_id: "sub-app" }],
    device_id: "srv-1",
    device_owner: "compute:nova",
    security_groups: [],
    admin_state_up: true,
    ...over,
  }) as Port;

const candidate = (over: Partial<PfCandidate> = {}): PfCandidate => ({
  portId: "p-1",
  instanceName: "web-prod-01",
  networkName: "app-net",
  ipv4: ["10.0.0.5"],
  routerId: "rtr-prod",
  routerName: "prod-router",
  reachesExternalNet: true,
  boundFloatingIp: null,
  ...over,
});

const ctx = (over: Partial<PfEligibilityContext> = {}): PfEligibilityContext => ({
  externalNetworkName: "ext-public",
  pinnedRouterId: null,
  pinnedRouterName: null,
  ...over,
});

const values = (over: Partial<PfFormValues> = {}): PfFormValues => ({
  ...PF_BLANK_VALUES,
  portId: "p-1",
  address: "10.0.0.5",
  ...over,
});

/* ------------------------------- candidates ------------------------------- */

describe("buildPfCandidates", () => {
  const sources = {
    servers: [{ id: "srv-1", name: "web-prod-01" }],
    networks: [{ id: "net-app", name: "app-net" }],
    routers: [
      { id: "rtr-prod", name: "prod-router", external_gateway_info: { network_id: "net-ext" } },
    ],
    floatingIps: [],
    externalNetworkId: "net-ext",
  };

  it("offers instance interfaces only, joined to instance, network and router", () => {
    const built = buildPfCandidates({
      ...sources,
      ports: [
        port(),
        port({ id: "p-router", device_owner: "network:router_interface", device_id: "rtr-prod" }),
        port({ id: "p-dhcp", device_owner: "network:dhcp", device_id: "" }),
      ],
    });
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({
      portId: "p-1",
      instanceName: "web-prod-01",
      networkName: "app-net",
      routerName: "prod-router",
      reachesExternalNet: true,
      ipv4: ["10.0.0.5"],
    });
  });

  it("keeps IPv4 only — an IPv6-only interface stays listed, with nothing to map", () => {
    const built = buildPfCandidates({
      ...sources,
      ports: [
        port({
          fixed_ips: [
            { ip_address: "2001:db8::5", subnet_id: "sub-v6" },
            { ip_address: "10.0.0.5", subnet_id: "sub-app" },
          ],
        }),
      ],
    });
    expect(built[0].ipv4).toEqual(["10.0.0.5"]);
  });

  // A tenant network can be plugged into two routers. Taking whichever
  // interface came first would report "doesn't reach" for a port that the other
  // router reaches perfectly well.
  it("prefers the router whose gateway IS this address's external network", () => {
    const built = buildPfCandidates({
      ...sources,
      routers: [
        { id: "rtr-other", name: "backup-router", external_gateway_info: { network_id: "net-other" } },
        { id: "rtr-prod", name: "prod-router", external_gateway_info: { network_id: "net-ext" } },
      ],
      ports: [
        port(),
        port({ id: "p-if-other", device_owner: "network:router_interface", device_id: "rtr-other" }),
        port({ id: "p-if-prod", device_owner: "network:router_interface", device_id: "rtr-prod" }),
      ],
    });
    expect(built[0].routerName).toBe("prod-router");
    expect(built[0].reachesExternalNet).toBe(true);
  });

  it("marks a port that already holds a floating IP with the address that holds it", () => {
    const built = buildPfCandidates({
      ...sources,
      ports: [port()],
      floatingIps: [{ port_id: "p-1", floating_ip_address: "203.0.113.11" }],
    });
    expect(built[0].boundFloatingIp).toBe("203.0.113.11");
  });

  it("reports no router rather than a wrong one when nothing reaches the network", () => {
    const built = buildPfCandidates({ ...sources, ports: [port()] });
    expect(built[0].routerId).toBeNull();
    expect(built[0].reachesExternalNet).toBe(false);
  });

  it("falls a missing join back to the id, never to a fabricated name", () => {
    const built = buildPfCandidates({
      ...sources,
      servers: [],
      networks: [],
      ports: [port()],
    });
    expect(built[0].instanceName).toBe("srv-1");
    expect(built[0].networkName).toBe("net-app");
  });
});

/* ------------------------------- eligibility ------------------------------ */

describe("pfCandidateReason", () => {
  it("opens a candidate that passes every rule", () => {
    expect(pfCandidateReason(candidate(), ctx())).toBeNull();
  });

  it("closes an interface with no IPv4 address first of all", () => {
    // Also fails rule 2 — the first failing rule is the one reported, because it
    // is the one an operator can act on soonest.
    const reason = pfCandidateReason(
      candidate({ ipv4: [], boundFloatingIp: "203.0.113.11" }),
      ctx(),
    );
    expect(reason).toBe("Has no IPv4 address");
  });

  it("closes an interface that already holds a floating IP, and names it", () => {
    expect(pfCandidateReason(candidate({ boundFloatingIp: "203.0.113.11" }), ctx())).toBe(
      "Already bound to floating IP 203.0.113.11",
    );
  });

  it("closes an interface no router connects to the external network", () => {
    expect(
      pfCandidateReason(candidate({ routerId: null, routerName: null }), ctx()),
    ).toBe("No router connects app-net to ext-public");
  });

  it("names the router when there is one but it does not reach the pool", () => {
    expect(
      pfCandidateReason(
        candidate({ routerId: "rtr-stg", routerName: "backup-router", reachesExternalNet: false }),
        ctx(),
      ),
    ).toBe("Its router, backup-router, doesn’t reach ext-public");
  });

  // Neutron pins every forwarding on one address to the router the FIRST one
  // resolved, and refuses a later one behind a different router with a 400.
  it("closes an interface behind a router other than the address's pinned one", () => {
    expect(
      pfCandidateReason(
        candidate({ routerId: "rtr-edge", routerName: "edge-router" }),
        ctx({ pinnedRouterId: "rtr-prod", pinnedRouterName: "prod-router" }),
      ),
    ).toBe("Behind edge-router — forwardings on this address go through prod-router");
  });

  it("does not re-judge the target a rule already points at", () => {
    const current = pfWithCurrentTarget([], {
      internalPortId: "p-vip",
      internalAddress: "10.0.0.9",
    });
    expect(pfCandidateReason(current[0], ctx({ pinnedRouterId: "rtr-prod" }))).toBeNull();
  });
});

describe("pfWithCurrentTarget", () => {
  it("carries a target the picker would never have offered", () => {
    const out = pfWithCurrentTarget([candidate()], {
      internalPortId: "p-vip",
      internalAddress: "10.0.0.9",
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ portId: "p-vip", isCurrentTarget: true, ipv4: ["10.0.0.9"] });
  });

  it("adds nothing when the target is already among the candidates", () => {
    const out = pfWithCurrentTarget([candidate()], {
      internalPortId: "p-1",
      internalAddress: "10.0.0.5",
    });
    expect(out).toHaveLength(1);
    expect(out[0].isCurrentTarget).toBeUndefined();
  });

  it("adds nothing for a create", () => {
    expect(pfWithCurrentTarget([candidate()], null)).toHaveLength(1);
  });
});

/* ------------------------------- validation ------------------------------- */

describe("validatePfPorts", () => {
  it("says nothing about a field that is still empty", () => {
    expect(validatePfPorts("single", "", "")).toEqual({});
  });

  it("accepts the bounds Neutron accepts, and refuses the ones it does not", () => {
    expect(validatePfPorts("single", "1", "65535")).toEqual({});
    expect(validatePfPorts("single", "0", "65536").external).toBe(
      "Enter a port from 1 to 65535.",
    );
    expect(validatePfPorts("single", "1", "65536").internal).toBe(
      "Enter a port from 1 to 65535.",
    );
    expect(validatePfPorts("single", "80x", "80").external).toBeTruthy();
  });

  it("requires the external side of a range to BE a range, lowest port first", () => {
    expect(validatePfPorts("range", "9010-9000", "8000-8010").external).toBe(
      "Enter a range such as 9000-9010, lowest port first.",
    );
    expect(validatePfPorts("range", "9000", "8000-8010").external).toBeTruthy();
  });

  it("accepts equal-width ranges (Neutron's N-N)", () => {
    expect(validatePfPorts("range", "9000-9010", "8000-8010")).toEqual({});
  });

  // `_validate_ranges` skips its check when the internal width is 0, and the
  // agent emits one DNAT to the single port for the whole external range.
  it("accepts one internal port receiving the whole external range (1-N fan-in)", () => {
    expect(validatePfPorts("range", "9000-9010", "80")).toEqual({});
  });

  it("refuses an internal range of a different width, and says what width fits", () => {
    expect(validatePfPorts("range", "9000-9010", "8000-8005").internal).toBe(
      "Must span 11 ports like the external range, or be one port.",
    );
  });

  it("refuses an internal side that is neither a port nor a range", () => {
    expect(validatePfPorts("range", "9000-9010", "eighty").internal).toBe(
      "Enter one port, or a range such as 8000-8010.",
    );
  });
});

describe("pfSubmitBlocker", () => {
  it("names the first thing still to do, in the order the form reads", () => {
    expect(pfSubmitBlocker(values(), {}, undefined)).toBe("Choose an instance interface");
    expect(pfSubmitBlocker(values({ address: "" }), {}, candidate())).toBe(
      "Choose an internal address",
    );
    expect(pfSubmitBlocker(values(), {}, candidate())).toBe("Enter the external port");
    expect(pfSubmitBlocker(values({ singleExternal: "8080" }), {}, candidate())).toBe(
      "Enter the internal port",
    );
  });

  it("holds submit while a field is marked, and releases it when nothing is", () => {
    const filled = values({ singleExternal: "8080", singleInternal: "80" });
    expect(pfSubmitBlocker(filled, { external: "bad" }, candidate())).toBe(
      "Fix the highlighted fields",
    );
    expect(pfSubmitBlocker(filled, {}, candidate())).toBeNull();
  });

  it("reads the side the shape in force actually uses", () => {
    const ranged = values({ shape: "range", singleExternal: "8080", singleInternal: "80" });
    expect(pfSubmitBlocker(ranged, {}, candidate())).toBe("Enter the external port");
  });
});

/* -------------------------------- rejections ------------------------------ */

describe("pfFaultField", () => {
  it("puts an external-port collision on the External port field", () => {
    expect(
      pfFaultField(
        "There is a port collision with the external_port_range. The following ranges collide: 8080:8080 and 8080:8080",
      ),
    ).toBe("external");
  });

  it("puts an internal-socket collision on the Internal port field", () => {
    expect(
      pfFaultField(
        "There is a port collision with the internal_port_range. The following ranges collide: 80:80 and 80:80",
      ),
    ).toBe("internal");
  });

  it("puts every target fault on the Instance interface field", () => {
    for (const fault of [
      "Cannot create port forwarding to floating IP 203.0.113.20 (id) with port p-1 using fixed IP 10.0.0.5, as that port already has a binding floating IP.",
      "External network net-ext is not reachable from subnet sub-app. Cannot set Port forwarding for port p-1 with Floating IP 203.0.113.20",
      "The Floating IP 203.0.113.20 had been set on router prod-router, the internal Neutron port p-1 can not reach it",
      "Requested internal port p-1 must allocate an IPv4 address at least.",
    ]) {
      expect(pfFaultField(fault)).toBe("port");
    }
  });

  it("puts an unsuitable address on the Internal address field", () => {
    expect(
      pfFaultField(
        "Requested internal IP address 10.0.0.9 is not suitable for internal neutron port p-1, as its fixed_ips are [10.0.0.5]",
      ),
    ).toBe("address");
  });

  it("leaves a duplicate field-less — the form panel owns it", () => {
    expect(
      pfFaultField(
        "A duplicate port forwarding entry with same attributes already exists, conflicting values are {}",
      ),
    ).toBeNull();
  });

  // Neutron's own bug: a PUT on a range rule collides with a DISJOINT sibling
  // range of the same protocol, because both read `external_port: None`. The
  // message quotes `external_port`, and the External port field is precisely
  // where this cannot be fixed.
  it("keeps the spurious update collision off the External port field", () => {
    expect(
      pfFaultField(
        "Another port forwarding entry with the same attributes already exists, conflicting values are {'floatingip_id': 'f-1', 'external_port': None}",
      ),
    ).toBeNull();
  });

  it("hands a fault it cannot place to the form panel", () => {
    expect(pfFaultField("The service is unavailable.")).toBeNull();
  });
});

/* --------------------------------- request -------------------------------- */

describe("toPortForwardingWrite", () => {
  const opts = { descriptionSupported: true };

  it("sends the singular pair for a single-port rule", () => {
    expect(
      toPortForwardingWrite(
        values({ singleExternal: "8080", singleInternal: "80", description: " Web ingress " }),
        opts,
      ),
    ).toEqual({
      protocol: "tcp",
      internal_port_id: "p-1",
      internal_ip_address: "10.0.0.5",
      external_port: 8080,
      internal_port: 80,
      description: "Web ingress",
    });
  });

  // The UI's dash is a display form and never leaves it; Neutron's range is
  // colon-separated on the request exactly as it is in the response.
  it("sends a range colon-separated, on both sides", () => {
    expect(
      toPortForwardingWrite(
        values({ shape: "range", rangeExternal: "9000-9010", rangeInternal: "8000-8010" }),
        opts,
      ),
    ).toMatchObject({
      external_port_range: "9000:9010",
      internal_port_range: "8000:8010",
    });
  });

  it("sends the fan-in internal side as the SINGULAR port, not a degenerate range", () => {
    const body = toPortForwardingWrite(
      values({ shape: "range", rangeExternal: "9000-9010", rangeInternal: "80" }),
      opts,
    );
    expect(body).toMatchObject({ external_port_range: "9000:9010", internal_port: 80 });
    expect(body.internal_port_range).toBeUndefined();
  });

  // Exactly one form per side: Neutron does not refuse a body carrying both, it
  // silently keeps the singular and throws the range away.
  it("never carries both forms for one side", () => {
    const single = toPortForwardingWrite(
      values({ singleExternal: "8080", singleInternal: "80" }),
      opts,
    );
    expect(single.external_port_range).toBeUndefined();
    expect(single.internal_port_range).toBeUndefined();

    const ranged = toPortForwardingWrite(
      values({ shape: "range", rangeExternal: "9000-9010", rangeInternal: "8000-8010" }),
      opts,
    );
    expect(ranged.external_port).toBeUndefined();
    expect(ranged.internal_port).toBeUndefined();
  });

  it("always carries both sides — an absent side is a 500, not a 400", () => {
    const body = toPortForwardingWrite(
      values({ shape: "range", rangeExternal: "9000-9010", rangeInternal: "8000-8010" }),
      opts,
    );
    expect(body.external_port_range).toBeTruthy();
    expect(body.internal_port_range).toBeTruthy();
  });

  it("omits description entirely on a cloud without that extension", () => {
    const body = toPortForwardingWrite(
      values({ singleExternal: "8080", singleInternal: "80", description: "ignored" }),
      { descriptionSupported: false },
    );
    expect("description" in body).toBe(false);
  });

  it("carries the whole socket, so a re-point cannot take Neutron's KeyError path", () => {
    const body = toPortForwardingWrite(
      values({ portId: "p-9", address: "10.0.0.9", singleExternal: "8080", singleInternal: "80" }),
      opts,
    );
    expect(body).toMatchObject({
      protocol: "tcp",
      internal_port_id: "p-9",
      internal_ip_address: "10.0.0.9",
      internal_port: 80,
    });
  });
});

describe("pfPairLabel", () => {
  it("names both sides of a single-port rule, public side included", () => {
    expect(
      pfPairLabel("203.0.113.20", {
        external_port: 8080,
        internal_ip_address: "10.0.0.6",
        internal_port: 80,
      }),
    ).toBe("203.0.113.20:8080 → 10.0.0.6:80");
  });

  it("reads a range back in the product's own dash spelling", () => {
    expect(
      pfPairLabel("203.0.113.20", {
        external_port_range: "9100:9110",
        internal_ip_address: "10.0.0.70",
        internal_port_range: "8000:8010",
      }),
    ).toBe("203.0.113.20:9100-9110 → 10.0.0.70:8000-8010");
  });
});
