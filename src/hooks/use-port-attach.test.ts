/**
 * @vitest-environment node
 */
/**
 * use-port-attach.test.ts — the PURE attach logic behind the `/ports` list
 * "Attach" row action: the type→call mapping (`planPortAttach`), its executor
 * dispatch (`runPortAttach`), and the tracked-toast copy (`attachToastCopy`).
 *
 * The Attach action offers Instance + Router ONLY — there is NO attach-existing-
 * port-to-load-balancer operation, so the type union has exactly two members.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/openstack/nova", () => ({ attachInterface: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/lib/openstack/neutron", () => ({ addRouterInterface: vi.fn(() => Promise.resolve({})) }));

import * as nova from "@/lib/openstack/nova";
import * as neutron from "@/lib/openstack/neutron";
import { planPortAttach, runPortAttach, attachToastCopy } from "./use-port-attach";

describe("planPortAttach — pure type→call mapping", () => {
  it("maps an Instance target to a Nova os-interface attach", () => {
    expect(planPortAttach("instance", "srv-1", "port-1")).toEqual({
      kind: "instance",
      serverId: "srv-1",
      portId: "port-1",
    });
  });

  it("maps a Router target to a Neutron add_router_interface", () => {
    expect(planPortAttach("router", "rtr-1", "port-1")).toEqual({
      kind: "router",
      routerId: "rtr-1",
      portId: "port-1",
    });
  });
});

describe("runPortAttach — executor dispatch", () => {
  beforeEach(() => {
    vi.mocked(nova.attachInterface).mockClear();
    vi.mocked(neutron.addRouterInterface).mockClear();
  });

  it("Instance → nova.attachInterface(serverId, { port_id })", async () => {
    await runPortAttach({ kind: "instance", serverId: "srv-1", portId: "port-1" });
    expect(nova.attachInterface).toHaveBeenCalledWith("srv-1", { port_id: "port-1" });
    expect(neutron.addRouterInterface).not.toHaveBeenCalled();
  });

  it("Router → neutron.addRouterInterface(routerId, { port_id })", async () => {
    await runPortAttach({ kind: "router", routerId: "rtr-1", portId: "port-1" });
    expect(neutron.addRouterInterface).toHaveBeenCalledWith("rtr-1", { port_id: "port-1" });
    expect(nova.attachInterface).not.toHaveBeenCalled();
  });
});

describe("attachToastCopy — verb-first grammar (attach … to <TargetType> <TargetName>)", () => {
  it("names the port, the target type, and the target name per state", () => {
    expect(attachToastCopy("reserved-db-vip", "instance", "web-01")).toEqual({
      pending: "Attaching Port reserved-db-vip to Instance web-01",
      success: "Attached Port reserved-db-vip to Instance web-01",
      failure: "Failed to attach Port reserved-db-vip to Instance web-01",
    });
    expect(attachToastCopy("reserved-db-vip", "router", "rtr-main").success).toBe(
      "Attached Port reserved-db-vip to Router rtr-main",
    );
  });
});
