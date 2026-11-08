/**
 * @vitest-environment node
 */
/**
 * use-create-network.test.ts — unit tests for the exported pure payload
 * builder `buildSubnetBody`: the screen's bundled subnet → the Neutron
 * `POST /v2.0/subnets` wire body. No network, no mutation, no render here.
 *
 * Scope note:
 *   - The dns comma/space split, the CreateNetworkBody assembly, and the
 *     ipv6-mode-only-for-v6 gating live INLINE in NetworksCreateClient.tsx and
 *     the mutation closure — they are NOT exported, so they are covered by
 *     flow tests rather than asserted here. `buildSubnetBody` receives an
 *     already-parsed `dns_nameservers` array, so this file asserts the
 *     length-gate (omit-when-empty) and the "(none)" sentinel handling it owns.
 */

import { describe, it, expect } from "vitest";

import {
  type NetworkCreateSubnet,
  azHintsForCreate,
  buildSubnetBody,
  networkCreateSuccessBody,
  networkCreateErrorBody,
  subnetCreateErrorBody,
} from "./use-create-network";

function subnet(over: Partial<NetworkCreateSubnet> = {}): NetworkCreateSubnet {
  return {
    name: "prod-vpc-v4",
    ip_version: 4,
    cidr: "10.0.0.0/24",
    gateway_ip: "10.0.0.1",
    enable_dhcp: true,
    dns_nameservers: ["1.1.1.1", "9.9.9.9"],
    allocation_pools: [],
    host_routes: [],
    ...over,
  };
}

describe("buildSubnetBody — network_id + core fields", () => {
  it("injects the created network id and passes the core fields through", () => {
    const body = buildSubnetBody(subnet(), "net-uuid-123");
    expect(body.network_id).toBe("net-uuid-123");
    expect(body.cidr).toBe("10.0.0.0/24");
    expect(body.name).toBe("prod-vpc-v4");
    expect(body.gateway_ip).toBe("10.0.0.1");
    expect(body.enable_dhcp).toBe(true);
  });

  it("coerces ip_version to exactly 4 or 6", () => {
    expect(buildSubnetBody(subnet({ ip_version: 4 }), "n").ip_version).toBe(4);
    expect(buildSubnetBody(subnet({ ip_version: 6 }), "n").ip_version).toBe(6);
    // Anything not 6 collapses to 4 (defensive coercion).
    expect(
      buildSubnetBody(subnet({ ip_version: 99 as unknown as 4 }), "n").ip_version,
    ).toBe(4);
  });
});

describe("buildSubnetBody — dns_nameservers length gate", () => {
  it("passes a non-empty array through verbatim", () => {
    const body = buildSubnetBody(
      subnet({ dns_nameservers: ["1.1.1.1", "9.9.9.9"] }),
      "n",
    );
    expect(body.dns_nameservers).toEqual(["1.1.1.1", "9.9.9.9"]);
  });

  it("omits dns_nameservers entirely when the array is empty", () => {
    const body = buildSubnetBody(subnet({ dns_nameservers: [] }), "n");
    expect(body.dns_nameservers).toBeUndefined();
  });
});

describe("buildSubnetBody — allocation_pools / host_routes omitted when empty", () => {
  it("omits both when empty (no empty arrays on the wire)", () => {
    const body = buildSubnetBody(
      subnet({ allocation_pools: [], host_routes: [] }),
      "n",
    );
    expect(body.allocation_pools).toBeUndefined();
    expect(body.host_routes).toBeUndefined();
  });

  it("includes allocation_pools and host_routes when present", () => {
    const pools = [{ start: "10.0.0.10", end: "10.0.0.200" }];
    const routes = [{ destination: "0.0.0.0/0", nexthop: "10.0.0.1" }];
    const body = buildSubnetBody(
      subnet({ allocation_pools: pools, host_routes: routes }),
      "n",
    );
    expect(body.allocation_pools).toEqual(pools);
    expect(body.host_routes).toEqual(routes);
  });
});

describe("networkCreateSuccessBody — full-sentence body ends with a period", () => {
  // A full-sentence toast body ends with a period (`docs/UI-CONVENTIONS.md`,
  // "Notifications"). Both create-success branches are full sentences, so both
  // terminate with a period.
  it("terminates the with-subnet branch with a period", () => {
    const body = networkCreateSuccessBody("prod-vpc", true);
    expect(body).toBe("prod-vpc and its subnet are ready.");
    expect(body.endsWith(".")).toBe(true);
  });

  it("terminates the no-subnet branch with a period", () => {
    const body = networkCreateSuccessBody("prod-vpc", false);
    expect(body).toBe("prod-vpc is ready — no subnet yet.");
    expect(body.endsWith(".")).toBe(true);
  });
});

describe("networkCreateErrorBody — create-error voice", () => {
  // `docs/UI-CONVENTIONS.md`, "Voice": calm first-person-plural framing wrapping
  // the VERBATIM backend mutation fault —
  // `We couldn’t create the {resource}. {verbatim fault}`.
  it("frames the verbatim backend fault (no service name, no HTTP code)", () => {
    expect(
      networkCreateErrorBody("Quota exceeded: this project has reached its limit of 10 networks."),
    ).toBe(
      "We couldn’t create the network. Quota exceeded: this project has reached its limit of 10 networks.",
    );
  });

  it("falls back to a calm first-person-plural line when the backend gave no message", () => {
    expect(networkCreateErrorBody(undefined)).toBe(
      "We couldn’t create the network. Please try again.",
    );
    expect(networkCreateErrorBody("")).toBe(
      "We couldn’t create the network. Please try again.",
    );
    expect(networkCreateErrorBody("   ")).toBe(
      "We couldn’t create the network. Please try again.",
    );
  });
});

// A bad DNS server must not be reported to the user as a CIDR or quota
// problem: the partial-failure toast carries Neutron's real cause and invents
// none.
describe("subnetCreateErrorBody — the reason is Neutron's, verbatim", () => {
  const NEUTRON_FAULT =
    "Invalid input for dns_nameservers. Reason: 'not-an-ip' is not a valid IP address.";

  it("carries the backend fault through untouched", () => {
    const body = subnetCreateErrorBody("vt-net", NEUTRON_FAULT);
    expect(body).toContain(NEUTRON_FAULT);
    expect(body).toBe(
      "vt-net was created, but its subnet failed. " +
        NEUTRON_FAULT +
        " The network exists with no subnet — add one from its detail page.",
    );
  });

  it("never invents a cause", () => {
    // A guessed cause would name two causes unrelated to the input.
    for (const fault of [NEUTRON_FAULT, "Quota exceeded.", "", null, undefined]) {
      const body = subnetCreateErrorBody("vt-net", fault);
      expect(body, String(fault)).not.toContain("CIDR overlap");
      expect(body, String(fault)).not.toContain("quota");
    }
  });

  it("keeps the part that is true — the network exists and is fixable", () => {
    // The partial-failure path itself is real, so the sentence that explains it
    // stays on every branch.
    for (const fault of [NEUTRON_FAULT, null]) {
      expect(subnetCreateErrorBody("vt-net", fault)).toContain(
        "The network exists with no subnet — add one from its detail page.",
      );
    }
  });

  it("reads cleanly when the backend gave no message, rather than double-spacing", () => {
    const body = subnetCreateErrorBody("vt-net", null);
    expect(body).toBe(
      "vt-net was created, but its subnet failed. The network exists with no subnet — add one from its detail page.",
    );
    expect(subnetCreateErrorBody("vt-net", "   ")).toBe(body);
    expect(subnetCreateErrorBody("vt-net")).toBe(body);
  });
});

describe("azHintsForCreate — availability_zone_hints omitted when unset", () => {
  // The create body carries availability_zone_hints ONLY when the operator picked
  // at least one AZ chip — Neutron never sees an empty array (create-only field).
  it("returns the selected AZ names when chips are selected", () => {
    expect(azHintsForCreate(["fra1-a"])).toEqual(["fra1-a"]);
    expect(azHintsForCreate(["fra1-a", "fra1-b"])).toEqual(["fra1-a", "fra1-b"]);
  });

  it("returns undefined when no chip is selected (omit the key on the wire)", () => {
    expect(azHintsForCreate([])).toBeUndefined();
  });
});

describe("buildSubnetBody — ipv6 mode + '(none)' sentinel", () => {
  it("passes real ipv6 modes through for a v6 subnet", () => {
    const body = buildSubnetBody(
      subnet({
        ip_version: 6,
        cidr: "fd00::/64",
        ipv6_address_mode: "slaac",
        ipv6_ra_mode: "dhcpv6-stateless",
      }),
      "n",
    );
    expect(body.ipv6_address_mode).toBe("slaac");
    expect(body.ipv6_ra_mode).toBe("dhcpv6-stateless");
  });

  it("translates the '(none)' sentinel to an OMITTED key (never sent literally)", () => {
    const body = buildSubnetBody(
      subnet({
        ip_version: 6,
        cidr: "fd00::/64",
        ipv6_address_mode: "(none)",
        ipv6_ra_mode: "(none)",
      }),
      "n",
    );
    expect(body.ipv6_address_mode).toBeUndefined();
    expect(body.ipv6_ra_mode).toBeUndefined();
    // Belt-and-braces: the literal sentinel never reaches the wire body.
    expect(JSON.stringify(body)).not.toContain("(none)");
  });

  it("omits ipv6 modes when undefined (the v4 case the component produces)", () => {
    const body = buildSubnetBody(
      subnet({ ip_version: 4, ipv6_address_mode: undefined, ipv6_ra_mode: undefined }),
      "n",
    );
    expect(body.ipv6_address_mode).toBeUndefined();
    expect(body.ipv6_ra_mode).toBeUndefined();
  });
});
