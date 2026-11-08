/**
 * @vitest-environment node
 */
/**
 * security-group-config.test.ts — unit tests for the PURE bits of the Security
 * Groups list config (no React render):
 *  - `canDelete`  the ONE client-side delete guard: the `default` group is never
 *    deletable; everything else is attempted (Neutron's 409 is the authority).
 *  - column / filter shape: a status-free list (NO Status / Admin-state column).
 */

import { describe, it, expect } from "vitest";

import { canDelete, securityGroupsConfig } from "./security-group-config";

describe("canDelete — default-group guard", () => {
  it("blocks the project's `default` group", () => {
    expect(canDelete({ isDefault: true })).toBe(false);
  });

  it("allows any non-default group (Neutron 409s an in-use one on attempt)", () => {
    expect(canDelete({ isDefault: false })).toBe(true);
  });
});

describe("securityGroupsConfig — status-free list", () => {
  it("has NO Status or Admin-state column (an SG has neither field)", () => {
    const keys = securityGroupsConfig.columns.map((c) => c.key.toLowerCase());
    expect(keys).not.toContain("status");
    expect(keys).not.toContain("admin_state");
    expect(keys).not.toContain("adminstate");
    expect(keys).not.toContain("admin-state");
  });

  it("exposes the Name / Description / Rule-count columns", () => {
    const keys = securityGroupsConfig.columns.map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining(["name", "description", "rules"]));
  });

  it("the Rule-count column sorts by the embedded rules length", () => {
    const col = securityGroupsConfig.columns.find((c) => c.key === "rules");
    expect(col?.sortAccessor?.({ rules: [{}, {}, {}] } as never)).toBe(3);
  });

  it("none of the filter fields are a status filter", () => {
    const keys = securityGroupsConfig.filterFields.map((f) => f.key.toLowerCase());
    expect(keys).not.toContain("status");
  });
});
