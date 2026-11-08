/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { resourceEditGate } from "./resource-edit-gate";

const owner = { projectId: "proj-a", isAdmin: false };
const otherProject = { projectId: "proj-b", isAdmin: false };
const admin = { projectId: "proj-b", isAdmin: true };

describe("resourceEditGate", () => {
  it("is editable when the caller's project owns the resource", () => {
    expect(resourceEditGate({ ownerProjectId: "proj-a" }, owner)).toEqual({
      editable: true,
      readOnly: false,
    });
  });

  it("locks with lockReason 'not-owned' when another project owns the resource and it isn't shared", () => {
    expect(resourceEditGate({ ownerProjectId: "proj-a" }, otherProject)).toEqual({
      editable: false,
      readOnly: true,
      lockReason: "not-owned",
    });
  });

  it("locks with lockReason 'shared' when another project owns the resource and it is RBAC-shared", () => {
    expect(
      resourceEditGate({ ownerProjectId: "proj-a", shared: true }, otherProject),
    ).toEqual({
      editable: false,
      readOnly: true,
      lockReason: "shared",
    });
  });

  it("is editable when ownerProjectId is unknown (resource type doesn't track ownership)", () => {
    expect(resourceEditGate({}, otherProject)).toEqual({
      editable: true,
      readOnly: false,
    });
  });

  it("locks with lockReason 'protected' even for the owning project", () => {
    expect(resourceEditGate({ ownerProjectId: "proj-a", protected: true }, owner)).toEqual(
      {
        editable: false,
        readOnly: true,
        lockReason: "protected",
      },
    );
  });

  it("locks with lockReason 'protected' even for an admin", () => {
    expect(
      resourceEditGate({ ownerProjectId: "proj-a", protected: true }, admin),
    ).toEqual({
      editable: false,
      readOnly: true,
      lockReason: "protected",
    });
  });

  it("an admin bypasses an ownership mismatch", () => {
    expect(resourceEditGate({ ownerProjectId: "proj-a" }, admin)).toEqual({
      editable: true,
      readOnly: false,
    });
  });

  it("locks a non-admin out of a requiresAdmin action even when they own the resource", () => {
    expect(
      resourceEditGate({ ownerProjectId: "proj-a", requiresAdmin: true }, owner),
    ).toEqual({
      editable: false,
      readOnly: true,
      lockReason: "role",
    });
  });

  it("an admin passes a requiresAdmin action", () => {
    expect(
      resourceEditGate({ ownerProjectId: "proj-a", requiresAdmin: true }, admin),
    ).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
