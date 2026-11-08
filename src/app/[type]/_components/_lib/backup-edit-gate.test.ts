/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { backupEditGate } from "./backup-edit-gate";

describe("backupEditGate", () => {
  it("is editable when the caller's project owns the backup", () => {
    expect(
      backupEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's backup", () => {
    expect(
      backupEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses an ownership mismatch", () => {
    expect(
      backupEditGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when ownerProjectId is unresolved", () => {
    expect(backupEditGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
