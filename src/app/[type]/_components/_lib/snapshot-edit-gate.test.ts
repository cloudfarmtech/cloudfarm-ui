/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { snapshotEditGate } from "./snapshot-edit-gate";

describe("snapshotEditGate", () => {
  it("is editable when the caller's project owns the snapshot", () => {
    expect(
      snapshotEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's snapshot", () => {
    expect(
      snapshotEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses an ownership mismatch", () => {
    expect(
      snapshotEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when ownerProjectId is unresolved", () => {
    expect(snapshotEditGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
