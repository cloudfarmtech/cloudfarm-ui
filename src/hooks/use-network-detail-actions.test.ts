/**
 * @vitest-environment node
 */
/**
 * use-network-detail-actions.test.ts — unit tests for the PURE payload
 * builders + error mapping behind the Network detail-page dialogs. No React, no
 * toast, no network.
 *
 * Coverage:
 *  - `buildNetworkPatch`      PUT /networks/{id} body — admin-only fields
 *                             (shared, router:external) OMITTED unless supplied;
 *                             name/description/admin_state_up/mtu/
 *                             port_security_enabled always present.
 *  - `buildSubnetCreateBody`  POST /subnets body — network_id + ip_version + cidr.
 *  - `buildSubnetUpdatePatch` PUT /subnets/{id} body — NEVER carries cidr /
 *                             ip_version (immutable in Neutron).
 *  - `parseDns`               free-text nameserver field → clean list.
 *  - `subnetDeleteError`      Neutron 409 → the honest "ports holding IP addresses"
 *                             message (not a bare error).
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import {
  buildNetworkPatch,
  buildSubnetCreateBody,
  buildSubnetUpdatePatch,
  parseDns,
  subnetDeleteError,
  type EditNetworkValues,
  type AddSubnetValues,
  type EditSubnetValues,
} from "./use-network-detail-actions";

/* ========================================================================== *
 * buildNetworkPatch — admin-only field omission
 * ========================================================================== */

const BASE_NET: EditNetworkValues = {
  name: "prod-vpc",
  description: "EU web tier",
  admin_state_up: true,
  mtu: 1500,
  port_security_enabled: true,
};

describe("buildNetworkPatch", () => {
  it("includes every project-editable field when no baseline is supplied", () => {
    expect(buildNetworkPatch(BASE_NET)).toEqual({
      name: "prod-vpc",
      description: "EU web tier",
      admin_state_up: true,
      mtu: 1500,
      port_security_enabled: true,
    });
  });

  it("sends ONLY what changed against the values the dialog loaded", () => {
    // PUTting all five fields on every save would make a description-only edit
    // re-assert the MTU and port security read when the dialog opened,
    // overwriting whatever another operator changed in between.
    const patch = buildNetworkPatch({ ...BASE_NET, description: "new copy" }, BASE_NET);
    expect(patch).toEqual({ description: "new copy" });
  });

  it("sends an empty patch when nothing changed", () => {
    // The hook treats this as "no write at all" — PUTting `{"network":{}}` is
    // accepted by Neutron with a 200 and a bumped revision_number, which would
    // show the user a success toast for a request that changed nothing.
    expect(buildNetworkPatch(BASE_NET, BASE_NET)).toEqual({});
    expect(Object.keys(buildNetworkPatch(BASE_NET, BASE_NET))).toHaveLength(0);
  });

  it("keeps a field whose new value is falsy (false and 0 are real writes)", () => {
    const patch = buildNetworkPatch(
      { ...BASE_NET, admin_state_up: false, description: "" },
      BASE_NET,
    );
    expect(patch).toEqual({ admin_state_up: false, description: "" });
  });

  it("diffs the admin-only fields too, and still omits ones never supplied", () => {
    const base = { ...BASE_NET, shared: false, external: false };
    const patch = buildNetworkPatch({ ...base, shared: true }, base);
    expect(patch).toEqual({ shared: true });
    expect("router:external" in patch).toBe(false);
  });

  it("OMITS shared and router:external when not supplied (non-admin editor)", () => {
    const patch = buildNetworkPatch(BASE_NET);
    expect("shared" in patch).toBe(false);
    expect("router:external" in patch).toBe(false);
  });

  it("includes shared / router:external only when the admin editor supplied them", () => {
    const patch = buildNetworkPatch({ ...BASE_NET, shared: true, external: false });
    expect(patch.shared).toBe(true);
    expect(patch["router:external"]).toBe(false);
  });

  it("includes an admin field even when its value is false (presence, not truthiness)", () => {
    // `shared: false` is a meaningful admin write — must NOT be dropped as falsy.
    const patch = buildNetworkPatch({ ...BASE_NET, shared: false });
    expect("shared" in patch).toBe(true);
    expect(patch.shared).toBe(false);
    expect("router:external" in patch).toBe(false); // external still omitted
  });

  it("maps the friendly `external` value onto Neutron's colon key `router:external`", () => {
    const patch = buildNetworkPatch({ ...BASE_NET, external: true });
    expect(patch["router:external"]).toBe(true);
    // there is no bare `external` key on the wire
    expect("external" in patch).toBe(false);
  });
});

/* ========================================================================== *
 * buildSubnetCreateBody — POST /subnets
 * ========================================================================== */

const BASE_ADD: AddSubnetValues = {
  name: "prod-v4",
  ip_version: 4,
  cidr: "10.10.0.0/24",
  gateway_ip: "10.10.0.1",
  enable_dhcp: true,
  dns: "1.1.1.1, 9.9.9.9",
  allocationPools: [],
  hostRoutes: [],
};

describe("buildSubnetCreateBody", () => {
  it("carries network_id, ip_version and cidr, with parsed dns", () => {
    expect(buildSubnetCreateBody("net-1", BASE_ADD)).toEqual({
      network_id: "net-1",
      ip_version: 4,
      cidr: "10.10.0.0/24",
      name: "prod-v4",
      gateway_ip: "10.10.0.1",
      enable_dhcp: true,
      dns_nameservers: ["1.1.1.1", "9.9.9.9"],
    });
  });

  it("collapses a blank name / gateway to undefined (Neutron then auto-assigns)", () => {
    const body = buildSubnetCreateBody("net-1", { ...BASE_ADD, name: "   ", gateway_ip: "  " });
    expect(body.name).toBeUndefined();
    expect(body.gateway_ip).toBeUndefined();
  });

  it("carries the IPv6 version + cidr through verbatim", () => {
    const body = buildSubnetCreateBody("net-1", {
      ...BASE_ADD,
      ip_version: 6,
      cidr: "fd00:10:10::/64",
      gateway_ip: "fd00:10:10::1",
      dns: "",
    });
    expect(body.ip_version).toBe(6);
    expect(body.cidr).toBe("fd00:10:10::/64");
    expect(body.dns_nameservers).toEqual([]);
  });

  it("OMITS allocation_pools / host_routes when the dialog left both empty", () => {
    const body = buildSubnetCreateBody("net-1", BASE_ADD) as unknown as Record<string, unknown>;
    expect("allocation_pools" in body).toBe(false);
    expect("host_routes" in body).toBe(false);
  });

  it("maps populated allocation pools + host routes onto the Neutron wire shape", () => {
    const body = buildSubnetCreateBody("net-1", {
      ...BASE_ADD,
      allocationPools: [["10.10.0.10", "10.10.0.250"]],
      hostRoutes: [["0.0.0.0/0", "10.10.0.1"]],
    });
    expect(body.allocation_pools).toEqual([{ start: "10.10.0.10", end: "10.10.0.250" }]);
    expect(body.host_routes).toEqual([{ destination: "0.0.0.0/0", nexthop: "10.10.0.1" }]);
  });

  it("trims and drops half-filled / blank pairs, omitting the key when all rows are blank", () => {
    const body = buildSubnetCreateBody("net-1", {
      ...BASE_ADD,
      // a fully-blank row, a half-filled row, and one good (padded) row
      allocationPools: [["", ""], ["10.10.0.10", "  "], [" 10.10.1.10 ", " 10.10.1.250 "]],
      hostRoutes: [["  ", "  "]],
    }) as unknown as Record<string, unknown>;
    expect(body.allocation_pools).toEqual([{ start: "10.10.1.10", end: "10.10.1.250" }]);
    // every host-route row was blank → key omitted entirely
    expect("host_routes" in body).toBe(false);
  });
});

/* ========================================================================== *
 * buildSubnetUpdatePatch — PUT /subnets/{id} (cidr / ip_version immutable)
 * ========================================================================== */

const BASE_EDIT: EditSubnetValues = {
  id: "s-1",
  name: "prod-v4",
  gateway_ip: "10.10.0.1",
  enable_dhcp: false,
  dns: "8.8.8.8",
  allocationPools: [],
  hostRoutes: [],
};

describe("buildSubnetUpdatePatch", () => {
  it("builds the mutable patch (name / gateway_ip / enable_dhcp / dns_nameservers)", () => {
    expect(buildSubnetUpdatePatch(BASE_EDIT)).toEqual({
      name: "prod-v4",
      gateway_ip: "10.10.0.1",
      enable_dhcp: false,
      dns_nameservers: ["8.8.8.8"],
      // Always present on an update; see the dedicated test below.
      allocation_pools: [],
      host_routes: [],
    });
  });

  it("NEVER includes cidr or ip_version (immutable in Neutron)", () => {
    const patch = buildSubnetUpdatePatch(BASE_EDIT) as Record<string, unknown>;
    expect("cidr" in patch).toBe(false);
    expect("ip_version" in patch).toBe(false);
  });

  it("does not leak the subnet id into the patch body", () => {
    const patch = buildSubnetUpdatePatch(BASE_EDIT) as Record<string, unknown>;
    expect("id" in patch).toBe(false);
  });

  it("collapses a blank name / gateway to undefined", () => {
    const patch = buildSubnetUpdatePatch({ ...BASE_EDIT, name: "", gateway_ip: "   " });
    expect(patch.name).toBeUndefined();
    expect(patch.gateway_ip).toBeUndefined();
  });

  it("SENDS an empty allocation_pools / host_routes so clearing every row clears them", () => {
    // The edit dialog is prefilled from the subnet, so "no rows" means the
    // user removed them, not "the dialog never loaded them". Omitting
    // the key here would silently ignore a deliberate clear. Contrast with
    // buildSubnetCreateBody, where empty still means "let Neutron default".
    const patch = buildSubnetUpdatePatch(BASE_EDIT) as Record<string, unknown>;
    expect("allocation_pools" in patch).toBe(true);
    expect(patch.allocation_pools).toEqual([]);
    expect("host_routes" in patch).toBe(true);
    expect(patch.host_routes).toEqual([]);
  });

  it("round-trips prefilled rows unchanged when the user edits an unrelated field", () => {
    // An untouched pools/routes section must re-send what
    // the subnet already had, never drop it.
    const patch = buildSubnetUpdatePatch({
      ...BASE_EDIT,
      name: "renamed-only",
      allocationPools: [["10.10.0.10", "10.10.0.20"]],
      hostRoutes: [["10.99.0.0/16", "10.10.0.1"]],
    });
    expect(patch.allocation_pools).toEqual([{ start: "10.10.0.10", end: "10.10.0.20" }]);
    expect(patch.host_routes).toEqual([{ destination: "10.99.0.0/16", nexthop: "10.10.0.1" }]);
  });

  it("maps populated allocation pools + host routes, filtering blank/half-filled rows", () => {
    const patch = buildSubnetUpdatePatch({
      ...BASE_EDIT,
      allocationPools: [["10.10.0.10", "10.10.0.250"], ["", ""]],
      hostRoutes: [["10.20.0.0/24", "10.10.0.254"], ["10.30.0.0/24", "  "]],
    });
    expect(patch.allocation_pools).toEqual([{ start: "10.10.0.10", end: "10.10.0.250" }]);
    expect(patch.host_routes).toEqual([{ destination: "10.20.0.0/24", nexthop: "10.10.0.254" }]);
  });
});

/* ========================================================================== *
 * parseDns — free-text nameserver field → clean list
 * ========================================================================== */

describe("parseDns", () => {
  it("splits on commas and whitespace, trims, drops empties", () => {
    expect(parseDns("1.1.1.1, 9.9.9.9")).toEqual(["1.1.1.1", "9.9.9.9"]);
    expect(parseDns("1.1.1.1   8.8.8.8")).toEqual(["1.1.1.1", "8.8.8.8"]);
    expect(parseDns("1.1.1.1,,  ,9.9.9.9,")).toEqual(["1.1.1.1", "9.9.9.9"]);
  });

  it("an empty / whitespace-only field yields [] (clears all nameservers)", () => {
    expect(parseDns("")).toEqual([]);
    expect(parseDns("   ")).toEqual([]);
    expect(parseDns(" , , ")).toEqual([]);
  });
});

/* ========================================================================== *
 * subnetDeleteError — honest 409 mapping
 * ========================================================================== */

describe("subnetDeleteError", () => {
  it("maps a Neutron 409 (SubnetInUse) to the honest ports-hold-IPs message", () => {
    expect(subnetDeleteError(new ApiError("SubnetInUse", 409))).toBe(
      "This subnet still has ports holding IP addresses. Release or delete those ports first, then delete the subnet.",
    );
  });

  it("surfaces a non-409 ApiError's own message", () => {
    expect(subnetDeleteError(new ApiError("Not Found", 404))).toBe("Not Found");
  });

  it("falls back to a generic message for a non-ApiError throw", () => {
    expect(subnetDeleteError(new Error("socket reset"))).toBe(
      "The subnet could not be deleted.",
    );
    expect(subnetDeleteError("boom")).toBe("The subnet could not be deleted.");
  });
});
