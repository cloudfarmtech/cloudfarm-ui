/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { networkEditGate } from "./network-edit-gate";

const session = (projectId: string, isAdmin = false) => ({ projectId, isAdmin });

describe("networkEditGate", () => {
  it("is editable for the owning project, shared or not", () => {
    expect(
      networkEditGate({ project: { id: "proj-a" }, shared: true }, session("proj-a")),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'shared' when another project's shared network reaches the caller", () => {
    expect(
      networkEditGate({ project: { id: "proj-a" }, shared: true }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "shared" });
  });

  it("locks with 'not-owned' for another project's non-shared network (an admin all-projects view)", () => {
    expect(
      networkEditGate({ project: { id: "proj-a" }, shared: false }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses ownership regardless of shared", () => {
    expect(
      networkEditGate({ project: { id: "proj-a" }, shared: true }, session("proj-b", true)),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when project is unresolved (list row hasn't been backfilled yet)", () => {
    expect(networkEditGate({ shared: true }, session("proj-b"))).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
