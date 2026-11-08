/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { serverDeleteGate } from "./server-edit-gate";

describe("serverDeleteGate", () => {
  it("is editable when the caller's project owns the server", () => {
    expect(
      serverDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' when another project owns the server (admin all-projects view)", () => {
    expect(
      serverDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses an ownership mismatch", () => {
    expect(
      serverDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when ownerProjectId is unresolved (the Nova extended attribute wasn't present)", () => {
    expect(serverDeleteGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
