/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { loadBalancerDeleteGate } from "./load-balancer-edit-gate";

describe("loadBalancerDeleteGate", () => {
  it("is editable for the owning project", () => {
    expect(
      loadBalancerDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for another project's load balancer", () => {
    expect(
      loadBalancerDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses ownership", () => {
    expect(
      loadBalancerDeleteGate({ ownerProjectId: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when ownerProjectId is unresolved", () => {
    expect(loadBalancerDeleteGate({}, { projectId: "proj-b", isAdmin: false })).toEqual({
      editable: true,
      readOnly: false,
    });
  });
});
