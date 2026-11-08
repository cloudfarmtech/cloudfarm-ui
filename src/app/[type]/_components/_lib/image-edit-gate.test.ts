/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  imageBlockedByProtectionOnly,
  imageDeleteEligible,
  imageEditGate,
} from "./image-edit-gate";

const session = (projectId: string, isAdmin = false) => ({ projectId, isAdmin });

const img = (over: Partial<Parameters<typeof imageDeleteEligible>[0]> = {}) => ({
  status: "active",
  protected: false,
  owner: "proj-a",
  visibility: "private" as const,
  ...over,
});

describe("imageEditGate", () => {
  it("is editable for the owning project", () => {
    expect(
      imageEditGate({ owner: "proj-a", visibility: "private" }, session("proj-a")),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("locks with 'not-owned' for a public image owned by another project", () => {
    expect(
      imageEditGate({ owner: "proj-a", visibility: "public" }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("locks with 'not-owned' for a community image owned by another project", () => {
    expect(
      imageEditGate({ owner: "proj-a", visibility: "community" }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "not-owned" });
  });

  it("locks with 'shared' for an RBAC-shared image owned by another project", () => {
    expect(
      imageEditGate({ owner: "proj-a", visibility: "shared" }, session("proj-b")),
    ).toEqual({ editable: false, readOnly: true, lockReason: "shared" });
  });

  it("an admin bypasses ownership regardless of visibility", () => {
    expect(
      imageEditGate({ owner: "proj-a", visibility: "private" }, session("proj-b", true)),
    ).toEqual({ editable: true, readOnly: false });
  });

  it("is editable when owner is unresolved (admin/all-projects-only field absent on a project-scoped read)", () => {
    expect(
      imageEditGate({ owner: undefined, visibility: "private" }, session("proj-b")),
    ).toEqual({ editable: true, readOnly: false });
  });
});

describe("imageDeleteEligible", () => {
  it("is eligible for an active, unprotected, owned image", () => {
    expect(imageDeleteEligible(img(), session("proj-a"))).toBe(true);
  });

  it("is ineligible while the image is transient", () => {
    for (const status of ["queued", "saving", "importing", "pending_delete"]) {
      expect(imageDeleteEligible(img({ status }), session("proj-a"))).toBe(false);
    }
  });

  it("is ineligible while the image is protected", () => {
    expect(imageDeleteEligible(img({ protected: true }), session("proj-a"))).toBe(false);
  });

  it("is ineligible for an image owned by another project", () => {
    expect(imageDeleteEligible(img(), session("proj-b"))).toBe(false);
  });

  it("is ineligible for a public image owned by another project", () => {
    expect(
      imageDeleteEligible(img({ visibility: "public" }), session("proj-b")),
    ).toBe(false);
  });

  it("is ineligible for a community image owned by another project", () => {
    expect(
      imageDeleteEligible(img({ visibility: "community" }), session("proj-b")),
    ).toBe(false);
  });

  it("is ineligible for an RBAC-shared image owned by another project", () => {
    expect(
      imageDeleteEligible(img({ visibility: "shared" }), session("proj-b")),
    ).toBe(false);
  });

  it("is eligible for an image the caller's project owns but shares outward", () => {
    expect(
      imageDeleteEligible(img({ visibility: "shared" }), session("proj-a")),
    ).toBe(true);
  });

  it("lets an admin delete another project's image, but never a protected one", () => {
    expect(imageDeleteEligible(img(), session("proj-b", true))).toBe(true);
    expect(
      imageDeleteEligible(img({ protected: true }), session("proj-b", true)),
    ).toBe(false);
  });

  it("is ineligible before the session resolves (no project id, owner known)", () => {
    expect(imageDeleteEligible(img(), { projectId: undefined, isAdmin: false })).toBe(false);
  });
});

// The list row's Delete stays clickable for a row held back ONLY by protection,
// so it opens the same blocked confirm — primary "Unprotect" — that the detail
// screen shows, rather than a dead menu item. Every other reason for
// ineligibility must stay false, which is exactly what this predicate exists to
// separate.
describe("imageBlockedByProtectionOnly", () => {
  it("is true for a protected image the operator owns", () => {
    expect(imageBlockedByProtectionOnly(img({ protected: true }), session("proj-a"))).toBe(true);
  });

  it("is false for an unprotected image — that row deletes normally", () => {
    expect(imageBlockedByProtectionOnly(img(), session("proj-a"))).toBe(false);
  });

  // A transient protected row also satisfies `!imageDeleteEligible(r) && r.protected`,
  // and must not open a delete flow.
  it("is false while the image is transient, even when protected", () => {
    for (const status of ["queued", "saving", "importing", "pending_delete"]) {
      expect(
        imageBlockedByProtectionOnly(img({ status, protected: true }), session("proj-a")),
      ).toBe(false);
    }
  });

  it("is false for a protected image owned by another project", () => {
    expect(imageBlockedByProtectionOnly(img({ protected: true }), session("proj-b"))).toBe(false);
    for (const visibility of ["public", "community", "shared"] as const) {
      expect(
        imageBlockedByProtectionOnly({ ...img({ protected: true }), visibility }, session("proj-b")),
      ).toBe(false);
    }
  });

  it("is true for an admin acting on another project's protected image", () => {
    expect(imageBlockedByProtectionOnly(img({ protected: true }), session("proj-b", true))).toBe(
      true,
    );
  });

  it("is false before the session resolves", () => {
    expect(
      imageBlockedByProtectionOnly(img({ protected: true }), {
        projectId: undefined,
        isAdmin: false,
      }),
    ).toBe(false);
  });

  // The two predicates are mutually exclusive by construction — a row is never
  // both "deletable now" and "held back only by protection".
  it("never agrees with imageDeleteEligible", () => {
    for (const status of ["active", "deactivated", "killed", "queued"]) {
      for (const isProtected of [true, false]) {
        const row = img({ status, protected: isProtected });
        expect(
          imageDeleteEligible(row, session("proj-a")) &&
            imageBlockedByProtectionOnly(row, session("proj-a")),
        ).toBe(false);
      }
    }
  });
});
