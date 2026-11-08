/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { serverGroupDeleteGate } from "./server-group-edit-gate";

describe("serverGroupDeleteGate", () => {
  it("is editable when the caller's project owns the server group", () => {
    expect(
      serverGroupDeleteGate({ project: "proj-a" }, { projectId: "proj-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks a non-admin out of another project's server group", () => {
    expect(
      serverGroupDeleteGate({ project: "proj-a" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses another project's server group", () => {
    expect(
      serverGroupDeleteGate({ project: "proj-a" }, { projectId: "proj-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when project is an empty string (Nova didn't report one)", () => {
    expect(
      serverGroupDeleteGate({ project: "" }, { projectId: "proj-b", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });
});
