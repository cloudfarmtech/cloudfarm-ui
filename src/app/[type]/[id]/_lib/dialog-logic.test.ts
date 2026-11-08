/**
 * @vitest-environment node
 */
/**
 * dialog-logic.test.ts — unit tests for the PURE validation / transform
 * decisions behind the `/servers/[id]` parameter dialogs (extracted from
 * ServerDetailClient.handleDialogSubmit). No React, no toast, no network.
 *
 * Coverage:
 *  - Modify tags: parse (comma-split) and Nova's per-tag rules.
 *  - Manage security groups: selected-vs-current → add / remove diff + no-op.
 *  - Attach floating IP: allocate-new (`new:` prefix) vs associate-existing.
 */

import { describe, it, expect } from "vitest";

import {
  parseTags,
  validateTag,
  validateFixedIp,
  resolveFixedIpCidr,
  diffSecurityGroups,
  isNoOpSecurityGroupDiff,
  classifyFloatingIpSelection,
  FIP_ALLOCATE_PREFIX,
  prepareDescription,
  MAX_DESCRIPTION,
} from "./dialog-logic";

/* ========================================================================== *
 * Modify tags — parse
 * ========================================================================== */

describe("parseTags", () => {
  it("splits on comma, trims each, and drops empties", () => {
    expect(parseTags("web, prod , eu")).toEqual(["web", "prod", "eu"]);
  });

  it("collapses empty segments from trailing / doubled commas", () => {
    expect(parseTags("web,, ,prod,")).toEqual(["web", "prod"]);
  });

  it("an empty / whitespace-only string yields no tags (clears all tags)", () => {
    expect(parseTags("")).toEqual([]);
    expect(parseTags("   ")).toEqual([]);
    expect(parseTags(" , , ")).toEqual([]);
  });

  it("a comma can never survive into a tag (structural no-comma guarantee)", () => {
    for (const t of parseTags("a,b,c")) expect(t).not.toContain(",");
  });
});

/* ========================================================================== *
 * Modify tags — validateTag (Nova's per-tag rules, checked where typed)
 * ========================================================================== */

describe("validateTag", () => {
  it("accepts an ordinary tag", () => {
    expect(validateTag("production")).toBeNull();
  });

  it("rejects a tag over 60 characters", () => {
    expect(validateTag("x".repeat(61))).toEqual({
      field: "tag",
      message: "Tag must be 60 characters or fewer",
    });
  });

  it("accepts a tag at exactly 60 characters", () => {
    expect(validateTag("x".repeat(60))).toBeNull();
  });

  it("rejects a comma", () => {
    expect(validateTag("bad,tag")).toEqual({
      field: "tag",
      message: "Tag cannot contain a comma or a slash",
    });
  });

  it("rejects a slash", () => {
    expect(validateTag("bad/tag")).toEqual({
      field: "tag",
      message: "Tag cannot contain a comma or a slash",
    });
  });
});

/* ========================================================================== *
 * Attach interface — validateFixedIp (the optional Fixed IP vs. the subnet)
 * ========================================================================== */

describe("validateFixedIp", () => {
  it("accepts an address inside the subnet", () => {
    expect(validateFixedIp("10.0.8.140", "10.0.8.0/24")).toBeNull();
  });

  it("rejects an address outside the subnet", () => {
    expect(validateFixedIp("192.0.2.55", "10.0.8.0/24")).toEqual({
      field: "fixedIp",
      message: "Fixed IP must be inside 10.0.8.0/24",
    });
  });

  it("rejects a value that is not an IPv4 address", () => {
    expect(validateFixedIp("not-an-ip", "10.0.8.0/24")?.field).toBe("fixedIp");
  });

  it("accepts an empty value — the field is optional", () => {
    expect(validateFixedIp("", "10.0.8.0/24")).toBeNull();
  });

  it("skips the range check when no subnet CIDR is known", () => {
    expect(validateFixedIp("192.0.2.55", undefined)).toBeNull();
  });
});

/* ========================================================================== *
 * Attach interface — resolveFixedIpCidr (including the auto-collapsed
 * single-subnet case)
 * ========================================================================== */

describe("resolveFixedIpCidr", () => {
  const multi = [
    { value: "Any subnet", cidr: undefined },
    { value: "sub-a", cidr: "10.0.4.0/24" },
    { value: "sub-b", cidr: "10.0.5.0/24" },
  ];

  it("an explicit subnet chosen among several returns that subnet's CIDR", () => {
    expect(resolveFixedIpCidr("sub-a", multi)).toBe("10.0.4.0/24");
    expect(resolveFixedIpCidr("sub-b", multi)).toBe("10.0.5.0/24");
  });

  it("several subnets left at 'Any subnet' — nothing knowable to check against", () => {
    expect(resolveFixedIpCidr("Any subnet", multi)).toBeUndefined();
  });

  it("auto-collapsed single subnet — the field never rendered, but Neutron has only one to use", () => {
    const single = [
      { value: "Any subnet", cidr: undefined },
      { value: "app-subnet", cidr: "10.0.8.0/24" },
    ];
    // The exact shape `pick("subnet")` resolves to when the Subnet field is
    // hidden (a network with one subnet, no Subnet field ever on screen).
    expect(resolveFixedIpCidr("Any subnet", single)).toBe("10.0.8.0/24");
  });

  it("a network with no subnets at all has nothing to check against", () => {
    expect(resolveFixedIpCidr("Any subnet", [])).toBeUndefined();
  });
});

/* ========================================================================== *
 * Manage security groups — diff
 * ========================================================================== */

describe("diffSecurityGroups", () => {
  it("selecting a group not currently attached → add", () => {
    expect(diffSecurityGroups({ web: true }, [])).toEqual({ add: ["web"], remove: [] });
  });

  it("deselecting a currently-attached group → remove", () => {
    expect(diffSecurityGroups({ web: false }, ["web"])).toEqual({
      add: [],
      remove: ["web"],
    });
  });

  it("computes adds and removes together against the current set", () => {
    const diff = diffSecurityGroups(
      { web: true, ssh: true, old: false, default: true },
      ["default", "old"],
    );
    expect(diff.add.sort()).toEqual(["ssh", "web"]);
    expect(diff.remove).toEqual(["old"]);
  });

  it("no-op: an unchanged selection produces empty add/remove", () => {
    const diff = diffSecurityGroups({ web: true, default: true }, ["web", "default"]);
    expect(diff).toEqual({ add: [], remove: [] });
    expect(isNoOpSecurityGroupDiff(diff)).toBe(true);
  });

  it("a selected group already attached is neither added nor removed", () => {
    expect(diffSecurityGroups({ web: true }, ["web"])).toEqual({ add: [], remove: [] });
  });

  it("an unselected group that was never attached is a no-op", () => {
    expect(diffSecurityGroups({ web: false }, [])).toEqual({ add: [], remove: [] });
  });

  it("isNoOpSecurityGroupDiff is false when anything changes", () => {
    expect(isNoOpSecurityGroupDiff({ add: ["x"], remove: [] })).toBe(false);
    expect(isNoOpSecurityGroupDiff({ add: [], remove: ["y"] })).toBe(false);
    expect(isNoOpSecurityGroupDiff({ add: [], remove: [] })).toBe(true);
  });
});

/* ========================================================================== *
 * Attach floating IP — branch selection
 * ========================================================================== */

describe("classifyFloatingIpSelection", () => {
  it("a `new:<netId>` value selects the allocate-new branch and strips the prefix", () => {
    expect(classifyFloatingIpSelection(`${FIP_ALLOCATE_PREFIX}ext-net-7`)).toEqual({
      mode: "allocate",
      networkId: "ext-net-7",
    });
  });

  it("a bare id selects the associate-existing branch", () => {
    expect(classifyFloatingIpSelection("fip-abc-123")).toEqual({
      mode: "associate",
      fipId: "fip-abc-123",
    });
  });

  it("the prefix is exactly `new:` (an id merely containing 'new' associates)", () => {
    expect(classifyFloatingIpSelection("renewed-fip").mode).toBe("associate");
  });
});

/* ========================================================================== *
 * Edit description (normalize + 255-char cap)
 * ========================================================================== */

describe("prepareDescription", () => {
  it("trims surrounding whitespace and returns the normalized value", () => {
    expect(prepareDescription("  web node  ")).toEqual({ value: "web node" });
  });

  it("an empty / whitespace-only value normalizes to '' (clears the description)", () => {
    expect(prepareDescription("")).toEqual({ value: "" });
    expect(prepareDescription("   ")).toEqual({ value: "" });
  });

  it("accepts a value at exactly the 255-char boundary (inclusive)", () => {
    const v = "a".repeat(MAX_DESCRIPTION);
    expect(prepareDescription(v)).toEqual({ value: v });
  });

  it("addresses an over-long description to its own field", () => {
    const result = prepareDescription("D".repeat(300));
    expect(result).toEqual({
      error: { field: "desc", message: "Description must be 255 characters or fewer" },
    });
  });

  it("rejects a value over 255 chars, addressed to the desc field", () => {
    expect(prepareDescription("a".repeat(MAX_DESCRIPTION + 1))).toEqual({
      error: { field: "desc", message: "Description must be 255 characters or fewer" },
    });
  });

  it("measures the length AFTER trimming (trailing space does not push it over)", () => {
    // 255 real chars + trailing spaces → trims back to 255 → valid.
    const v = "a".repeat(MAX_DESCRIPTION) + "   ";
    expect(prepareDescription(v)).toEqual({ value: "a".repeat(MAX_DESCRIPTION) });
  });
});
