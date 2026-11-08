/**
 * @vitest-environment node
 */
/**
 * fip-targets.test.ts — the Associate dialog must not offer the cloud's own
 * machinery as a floating-IP target.
 *
 * Without the filter the Instance picker lists `octavia-lb-vrrp-…` amphora
 * ports and `trove-…` database VMs, and the Port picker lists router-interface
 * and distributed ports beside the legitimate `· vip` entry. All of them pass
 * an ownership check — Octavia and Trove create these ports in the TENANT
 * project, on tenant networks — so nothing but their identity distinguishes
 * them.
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import { buildAssociableTargets, isServiceOwnedPort } from "./fip-logic";

function port(over: Partial<neutron.Port> & { id: string }): neutron.Port {
  return {
    name: "",
    network_id: "net-1",
    device_owner: "compute:az1",
    device_id: "srv-1",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.10.5" }],
    security_groups: [],
    admin_state_up: true,
    status: "ACTIVE",
    ...over,
  } as neutron.Port;
}

describe("isServiceOwnedPort", () => {
  it("recognises the amphora VRRP ports Octavia plugs into the tenant subnet", () => {
    expect(isServiceOwnedPort("octavia-lb-vrrp-00000000-1111-4222-8333-444444444444")).toBe(true);
  });

  it("recognises Trove database VM ports", () => {
    expect(isServiceOwnedPort("trove-00000000-1111-4222-8333-444444444444")).toBe(true);
  });

  it("leaves ordinary workload ports alone, named or not", () => {
    expect(isServiceOwnedPort("web-01")).toBe(false);
    expect(isServiceOwnedPort("")).toBe(false);
    expect(isServiceOwnedPort(null)).toBe(false);
  });

  it("does not catch the load balancer's own VIP port, which IS a valid target", () => {
    expect(isServiceOwnedPort("octavia-lb-00000000-1111-4222-8333-444444444444")).toBe(false);
  });
});

describe("buildAssociableTargets", () => {
  it("drops amphora and Trove ports from the instance picker", () => {
    const { instances } = buildAssociableTargets(
      [{ id: "srv-1", name: "web-01" }],
      [
        port({ id: "p-web", device_id: "srv-1" }),
        port({ id: "p-amp", name: "octavia-lb-vrrp-abc", device_id: "srv-amp" }),
        port({ id: "p-trove", name: "trove-abc", device_id: "srv-trove" }),
      ],
      {},
    );
    expect(instances.map((t) => t.value)).toEqual(["p-web"]);
  });

  it("keeps the load balancer VIP port offered — it is the correct LB target", () => {
    const { ports } = buildAssociableTargets(
      [],
      [port({ id: "p-vip", name: "octavia-lb-00000000", device_owner: "Octavia", device_id: "lb-1" })],
      {},
    );
    expect(ports.map((t) => t.value)).toEqual(["p-vip"]);
    expect(ports[0].label).toContain("vip");
  });

  /* Router-interface and distributed ports STAY offered: whether Neutron
     refuses such an association is not established, and `fip-logic.test.ts`
     pins their presence deliberately. Only the ports that provably belong to
     another service's machinery are filtered. */
  it("leaves router-interface ports where the existing contract puts them", () => {
    const { ports } = buildAssociableTargets(
      [],
      [port({ id: "p-router", name: "router-if", device_owner: "network:router_interface", device_id: "r-1" })],
      {},
    );
    expect(ports.map((t) => t.value)).toEqual(["p-router"]);
  });
});
