/**
 * @vitest-environment node
 */
/**
 * ports-list-controller.test.ts — the delete-gating logic the controller drives.
 *
 * `portDeleteEligible` IS the row-menu / selection-bar Delete gate: a port is
 * deletable only when `portEditGate` says so — system-owned ports (any non-empty
 * device_owner: router / compute / dhcp / octavia) are read-only for EVERYONE
 * (admin included), and an unattached port owned by another project is locked for
 * non-admins. Pure — no rendering needed.
 */

import { describe, it, expect } from "vitest";

import type { EditGateSession } from "@/lib/resource-edit-gate";
import type { PortRow } from "./_lib/port-model";
import { portDeleteEligible } from "./ports-list-controller";

const OWNER = "proj-1";
const member: EditGateSession = { projectId: OWNER, isAdmin: false };
const admin: EditGateSession = { projectId: "admin-proj", isAdmin: true };

function mkRow(over: Partial<PortRow> = {}): PortRow {
  return {
    id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
    name: "reserved-ip",
    networkId: "net-1",
    fixedIps: [],
    status: "DOWN",
    adminStateUp: true,
    macAddress: "fa:16:3e:11:22:33",
    deviceOwner: "",
    deviceId: "",
    securityGroups: [],
    portSecurityEnabled: true,
    projectId: OWNER,
    tags: [],
    ...over,
  };
}

describe("portDeleteEligible", () => {
  it("allows deleting an unattached port owned by the caller", () => {
    expect(portDeleteEligible(mkRow(), member)).toBe(true);
  });

  it("blocks a system-owned router-interface port even for its owner", () => {
    expect(
      portDeleteEligible(mkRow({ deviceOwner: "network:router_interface", deviceId: "r-1" }), member),
    ).toBe(false);
  });

  it("blocks a compute:nova (instance-managed) port for its owner", () => {
    expect(
      portDeleteEligible(mkRow({ deviceOwner: "compute:nova", deviceId: "srv-1" }), member),
    ).toBe(false);
  });

  it("blocks a DHCP / other system port even for an admin (system is read-only for all)", () => {
    expect(portDeleteEligible(mkRow({ deviceOwner: "network:dhcp" }), admin)).toBe(false);
    expect(portDeleteEligible(mkRow({ deviceOwner: "network:floatingip" }), admin)).toBe(false);
  });

  it("blocks an unattached port owned by another project for a non-admin", () => {
    expect(portDeleteEligible(mkRow({ projectId: "other-proj" }), member)).toBe(false);
  });

  it("allows an admin to delete an unattached port owned by another project", () => {
    expect(portDeleteEligible(mkRow({ projectId: "other-proj" }), admin)).toBe(true);
  });

  it("allows delete when the port carries no owner project (unknown ownership never locks)", () => {
    expect(portDeleteEligible(mkRow({ projectId: undefined }), member)).toBe(true);
  });
});
