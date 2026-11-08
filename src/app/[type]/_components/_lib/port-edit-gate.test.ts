/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { portEditGate } from "./port-edit-gate";

const me = { projectId: "p-me", isAdmin: false };
const admin = { projectId: "p-admin", isAdmin: true };

describe("portEditGate — system-managed ports are read-only for everyone", () => {
  it("a router-interface port is locked, with a router-specific reason and no port-level edit", () => {
    const g = portEditGate({ deviceOwner: "network:router_interface", deviceId: "r1", projectId: "p-me" }, me);
    expect(g.editable).toBe(false);
    expect(g.systemManaged).toBe(true);
    expect(g.attachmentClass).toBe("router");
    expect(g.reason).toMatch(/router/i);
  });

  it("a compute:nova port is locked at the port level with an instance/detach reason", () => {
    const g = portEditGate({ deviceOwner: "compute:nova", deviceId: "s1", projectId: "p-me" }, me);
    expect(g.editable).toBe(false);
    expect(g.systemManaged).toBe(true);
    expect(g.attachmentClass).toBe("instance");
    expect(g.reason).toMatch(/instance/i);
  });

  it("a DHCP port is locked even for an admin (system service owns it)", () => {
    const g = portEditGate({ deviceOwner: "network:dhcp", deviceId: "d1", projectId: "p-other" }, admin);
    expect(g.editable).toBe(false);
    expect(g.systemManaged).toBe(true);
    expect(g.reason).toBeTruthy();
  });
});

describe("portEditGate — unattached ports gate on ownership", () => {
  it("an unattached port owned by me is editable", () => {
    const g = portEditGate({ deviceOwner: "", deviceId: "", projectId: "p-me" }, me);
    expect(g.editable).toBe(true);
    expect(g.systemManaged).toBe(false);
    expect(g.attachmentClass).toBe("unattached");
    expect(g.reason).toBeUndefined();
  });

  it("an unattached port owned by another project is locked (ownership) with a reason", () => {
    const g = portEditGate({ deviceOwner: "", deviceId: "", projectId: "p-other" }, me);
    expect(g.editable).toBe(false);
    expect(g.systemManaged).toBe(false);
    expect(g.lockReason).toBe("not-owned");
    expect(g.reason).toBeTruthy();
  });

  it("an admin may edit an unattached port owned by another project", () => {
    const g = portEditGate({ deviceOwner: "", deviceId: "", projectId: "p-other" }, admin);
    expect(g.editable).toBe(true);
  });

  it("fails open when ownership is unknown (no projectId) — never a false lock", () => {
    const g = portEditGate({ deviceOwner: "", deviceId: "", projectId: undefined }, me);
    expect(g.editable).toBe(true);
  });
});
