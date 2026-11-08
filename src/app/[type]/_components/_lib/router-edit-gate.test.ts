/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { routerDeleteGate } from "./router-edit-gate";

describe("routerDeleteGate", () => {
  it("is editable for the owning project", () => {
    expect(
      routerDeleteGate({ project: { id: "proj-a" } }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's router", () => {
    expect(
      routerDeleteGate({ project: { id: "proj-a" } }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses ownership", () => {
    expect(
      routerDeleteGate({ project: { id: "proj-a" } }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when project is unresolved", () => {
    expect(routerDeleteGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
