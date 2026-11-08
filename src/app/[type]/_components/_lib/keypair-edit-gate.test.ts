/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { keypairDeleteGate } from "./keypair-edit-gate";

describe("keypairDeleteGate", () => {
  it("is editable when the caller owns the key pair", () => {
    expect(
      keypairDeleteGate({ user: "user-a" }, { userId: "user-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks a non-admin out of another user's key pair", () => {
    expect(
      keypairDeleteGate({ user: "user-a" }, { userId: "user-b", isAdmin: false }),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("an admin bypasses another user's key pair", () => {
    expect(
      keypairDeleteGate({ user: "user-a" }, { userId: "user-b", isAdmin: true }),
    ).toEqual({ editable: true, readOnly: false });
  });

  // `GET /os-keypairs` (MV 2.79) omits `user_id` from every LIST row, so
  // `toKeypairRow` maps it to "". The endpoint is self-scoped by Nova, so an
  // unresolved owner means "mine", never "someone else's" — it must fail open.
  it("stays editable when the list omits user_id (unresolved owner fails open)", () => {
    expect(
      keypairDeleteGate({ user: "" }, { userId: "user-a", isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("stays editable when the list omits user_id and the session has no user id yet", () => {
    expect(
      keypairDeleteGate({ user: "" }, { userId: undefined, isAdmin: false }),
    ).toEqual({ editable: true, readOnly: false });
  });
});
