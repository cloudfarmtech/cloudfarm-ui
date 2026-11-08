/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { volumeDeleteGate } from "./volume-edit-gate";

describe("volumeDeleteGate", () => {
  it("is editable when the caller's project owns the volume", () => {
    expect(
      volumeDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's volume (admin all-projects view)", () => {
    expect(
      volumeDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses an ownership mismatch", () => {
    expect(
      volumeDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when ownerProjectId is unresolved (Cinder extension unavailable)", () => {
    expect(volumeDeleteGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
