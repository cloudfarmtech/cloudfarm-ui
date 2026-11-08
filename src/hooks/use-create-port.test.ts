/**
 * @vitest-environment node
 */
/**
 * use-create-port.test.ts — unit tests for the Create-Port body builder.
 * Pure, side-effect-free (no network — the launch flow is covered by e2e):
 *  - `buildPortCreateBody`  create form → Neutron POST /v2.0/ports body
 */

import { describe, it, expect } from "vitest";

import { buildPortCreateBody, type PortCreateForm } from "./use-create-port";

const form = (over: Partial<PortCreateForm> = {}): PortCreateForm => ({
  networkId: "net-1",
  name: "",
  description: "",
  fixedSubnetId: "",
  fixedIp: "",
  securityGroups: [],
  adminStateUp: true,
  portSecurityEnabled: true,
  vnicType: "normal",
  ...over,
});

describe("buildPortCreateBody", () => {
  it("a bare form submits exactly { network_id } and nothing else", () => {
    expect(buildPortCreateBody(form())).toEqual({ network_id: "net-1" });
  });

  it("includes name only when non-empty (trimmed)", () => {
    expect(buildPortCreateBody(form({ name: "  " }))).not.toHaveProperty("name");
    expect(buildPortCreateBody(form({ name: "  web-nic " })).name).toBe("web-nic");
  });

  it("includes description only when non-empty (trimmed)", () => {
    expect(buildPortCreateBody(form({ description: "   " }))).not.toHaveProperty("description");
    expect(buildPortCreateBody(form({ description: "  pre-reserved " })).description).toBe(
      "pre-reserved",
    );
  });

  it("OMITS fixed_ips when neither a subnet nor an IP is provided", () => {
    expect(buildPortCreateBody(form())).not.toHaveProperty("fixed_ips");
  });

  it("subnet-only → a one-element fixed_ips with subnet_id only", () => {
    const body = buildPortCreateBody(form({ fixedSubnetId: "subnet-9" }));
    expect(body.fixed_ips).toEqual([{ subnet_id: "subnet-9" }]);
  });

  it("IP-only → a one-element fixed_ips with ip_address only", () => {
    const body = buildPortCreateBody(form({ fixedIp: "10.0.4.50" }));
    expect(body.fixed_ips).toEqual([{ ip_address: "10.0.4.50" }]);
  });

  it("subnet + IP → a one-element fixed_ips carrying both (trimmed)", () => {
    const body = buildPortCreateBody(form({ fixedSubnetId: " subnet-9 ", fixedIp: " 10.0.4.50 " }));
    expect(body.fixed_ips).toEqual([{ subnet_id: "subnet-9", ip_address: "10.0.4.50" }]);
  });

  it("includes security_groups only when the selection is non-empty", () => {
    expect(buildPortCreateBody(form())).not.toHaveProperty("security_groups");
    expect(buildPortCreateBody(form({ securityGroups: ["sg-a", "sg-b"] })).security_groups).toEqual([
      "sg-a",
      "sg-b",
    ]);
  });

  it("sends admin_state_up ONLY when turned OFF (default true is omitted)", () => {
    expect(buildPortCreateBody(form({ adminStateUp: true }))).not.toHaveProperty("admin_state_up");
    expect(buildPortCreateBody(form({ adminStateUp: false })).admin_state_up).toBe(false);
  });

  it("sends port_security_enabled ONLY when turned OFF (default is omitted)", () => {
    expect(buildPortCreateBody(form({ portSecurityEnabled: true }))).not.toHaveProperty(
      "port_security_enabled",
    );
    expect(buildPortCreateBody(form({ portSecurityEnabled: false })).port_security_enabled).toBe(
      false,
    );
  });

  it("sends binding:vnic_type ONLY when a non-default type is chosen", () => {
    expect(buildPortCreateBody(form({ vnicType: "normal" }))).not.toHaveProperty(
      "binding:vnic_type",
    );
    expect(buildPortCreateBody(form({ vnicType: "direct" }))["binding:vnic_type"]).toBe("direct");
  });
});
