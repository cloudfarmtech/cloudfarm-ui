/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { securityGroupEditGate } from "./security-group-edit-gate";

const session = (projectId: string, isAdmin = false) => ({ projectId, isAdmin });

describe("securityGroupEditGate", () => {
  it("is editable for the owning project", () => {
    expect(
      securityGroupEditGate({ project: { id: "proj-a" }, shared: false }, session("proj-a")),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'shared' for another project's RBAC-shared group", () => {
    expect(
      securityGroupEditGate({ project: { id: "proj-a" }, shared: true }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "shared" });
  });

  it("an admin bypasses ownership", () => {
    expect(
      securityGroupEditGate({ project: { id: "proj-a" }, shared: true }, session("proj-b", true)),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when project is unresolved", () => {
    expect(securityGroupEditGate({ shared: false }, session("proj-b"))).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
