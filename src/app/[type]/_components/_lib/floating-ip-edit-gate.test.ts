/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { floatingIpEditGate } from "./floating-ip-edit-gate";

describe("floatingIpEditGate", () => {
  it("is editable for the owning project", () => {
    expect(
      floatingIpEditGate({ project: { id: "proj-a" } }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's floating IP", () => {
    expect(
      floatingIpEditGate({ project: { id: "proj-a" } }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses ownership", () => {
    expect(
      floatingIpEditGate({ project: { id: "proj-a" } }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when project is unresolved", () => {
    expect(floatingIpEditGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
