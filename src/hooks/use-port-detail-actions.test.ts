/**
 * @vitest-environment node
 */
/**
 * use-port-detail-actions.test.ts — unit tests for the PURE PUT-body
 * builders behind the Port detail actions. No React, no network.
 *
 * Neutron PUT REPLACES the whole array, so every add/remove builder must emit the
 * COMPLETE intended `fixed_ips` / `allowed_address_pairs` array — existing entries
 * survive, blanks are omitted, and removing the last row yields `[]`.
 */

import { describe, it, expect } from "vitest";

import {
  buildPortPatch,
  buildFixedIpsForAdd,
  buildFixedIpsForRemove,
  buildAddressPairsForAdd,
  buildAddressPairsForRemove,
} from "./use-port-detail-actions";
import type { PortFixedIp, PortAddressPair } from "@/app/[type]/_components/_lib/port-model";

/* ========================================================================== *
 * buildPortPatch
 * ========================================================================== */

describe("buildPortPatch", () => {
  it("trims the name and passes admin state + port security + security groups through", () => {
    const patch = buildPortPatch({
      name: "  web-nic  ",
      description: "front NIC",
      admin_state_up: false,
      port_security_enabled: true,
      security_groups: ["sg-1", "sg-2"],
    });
    expect(patch).toEqual({
      name: "web-nic",
      description: "front NIC",
      admin_state_up: false,
      port_security_enabled: true,
      security_groups: ["sg-1", "sg-2"],
    });
  });

  it("maps the '—' empty sentinel description to an empty string", () => {
    expect(
      buildPortPatch({ name: "x", description: "—", admin_state_up: true, port_security_enabled: true, security_groups: [] })
        .description,
    ).toBe("");
  });

  // A save that does not KNOW the port's group set must leave membership alone:
  // sending `[]` would strip a live port's only security group during an edit
  // to its description.
  it("OMITS security_groups entirely when the caller could not establish a set", () => {
    const patch = buildPortPatch({
      name: "web-nic",
      description: "front NIC",
      admin_state_up: true,
      port_security_enabled: true,
      security_groups: undefined,
    });
    expect("security_groups" in patch).toBe(false);
    expect(patch).toEqual({
      name: "web-nic",
      description: "front NIC",
      admin_state_up: true,
      port_security_enabled: true,
    });
  });

  it("still sends an EXPLICIT empty set when that is what the caller means", () => {
    const patch = buildPortPatch({
      name: "web-nic",
      description: "",
      admin_state_up: true,
      port_security_enabled: true,
      security_groups: [],
    });
    expect(patch.security_groups).toEqual([]);
  });

  it("emits port_security_enabled: false with an empty security_groups when port security is off", () => {
    const patch = buildPortPatch({
      name: "web-nic",
      description: "front NIC",
      admin_state_up: true,
      port_security_enabled: false,
      security_groups: [],
    });
    expect(patch.port_security_enabled).toBe(false);
    expect(patch.security_groups).toEqual([]);
  });
});

/* ========================================================================== *
 * fixed_ips builders
 * ========================================================================== */

describe("buildFixedIpsForAdd", () => {
  const current: PortFixedIp[] = [{ ip: "10.0.0.5", subnetId: "sub-a", subnetName: "prod-v4" }];

  it("preserves existing rows (re-serialized) and appends the new subnet+IP row", () => {
    const body = buildFixedIpsForAdd(current, { subnetId: "sub-b", ip: "10.0.1.9" });
    expect(body).toEqual([
      { subnet_id: "sub-a", ip_address: "10.0.0.5" },
      { subnet_id: "sub-b", ip_address: "10.0.1.9" },
    ]);
  });

  it("a subnet-only add omits ip_address (Neutron auto-assigns)", () => {
    const body = buildFixedIpsForAdd([], { subnetId: "sub-b", ip: "  " });
    expect(body).toEqual([{ subnet_id: "sub-b" }]);
  });

  it("an IP-only add omits subnet_id", () => {
    const body = buildFixedIpsForAdd([], { subnetId: "", ip: "10.0.1.9" });
    expect(body).toEqual([{ ip_address: "10.0.1.9" }]);
  });
});

describe("buildFixedIpsForRemove", () => {
  const current: PortFixedIp[] = [
    { ip: "10.0.0.5", subnetId: "sub-a" },
    { ip: "10.0.0.6", subnetId: "sub-b" },
  ];

  it("filters the matched row (by IP + subnet), keeping the rest", () => {
    const body = buildFixedIpsForRemove(current, { ip: "10.0.0.5", subnetId: "sub-a" });
    expect(body).toEqual([{ subnet_id: "sub-b", ip_address: "10.0.0.6" }]);
  });

  it("removing the last row yields []", () => {
    const body = buildFixedIpsForRemove([{ ip: "10.0.0.5", subnetId: "sub-a" }], { ip: "10.0.0.5", subnetId: "sub-a" });
    expect(body).toEqual([]);
  });
});

/* ========================================================================== *
 * allowed_address_pairs builders
 * ========================================================================== */

describe("buildAddressPairsForAdd", () => {
  const current: PortAddressPair[] = [{ ip: "10.0.0.9", mac: "fa:16:3e:00:00:11" }];

  it("preserves existing pairs and appends the new IP+MAC pair", () => {
    const body = buildAddressPairsForAdd(current, { ip: "10.0.0.10", mac: "fa:16:3e:00:00:22" });
    expect(body).toEqual([
      { ip_address: "10.0.0.9", mac_address: "fa:16:3e:00:00:11" },
      { ip_address: "10.0.0.10", mac_address: "fa:16:3e:00:00:22" },
    ]);
  });

  it("omits mac_address when the new pair has no MAC", () => {
    const body = buildAddressPairsForAdd([], { ip: "10.0.0.10", mac: "  " });
    expect(body).toEqual([{ ip_address: "10.0.0.10" }]);
  });
});

describe("buildAddressPairsForRemove", () => {
  const current: PortAddressPair[] = [
    { ip: "10.0.0.9", mac: "fa:16:3e:00:00:11" },
    { ip: "10.0.0.10" },
  ];

  it("filters the matched pair (by IP + MAC), keeping the rest", () => {
    const body = buildAddressPairsForRemove(current, { ip: "10.0.0.9", mac: "fa:16:3e:00:00:11" });
    expect(body).toEqual([{ ip_address: "10.0.0.10" }]);
  });

  it("matches a MAC-less pair", () => {
    const body = buildAddressPairsForRemove(current, { ip: "10.0.0.10" });
    expect(body).toEqual([{ ip_address: "10.0.0.9", mac_address: "fa:16:3e:00:00:11" }]);
  });

  it("removing the last pair yields []", () => {
    expect(buildAddressPairsForRemove([{ ip: "10.0.0.10" }], { ip: "10.0.0.10" })).toEqual([]);
  });
});
