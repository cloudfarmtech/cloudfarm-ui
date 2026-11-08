/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { assembleSgSections, isUnreadable, sgUnreadableNote } from "./use-sg-rules";
import { ApiError } from "@/lib/api";
import type { SecurityGroup } from "@/lib/openstack/neutron";

function group(over: Partial<SecurityGroup>): SecurityGroup {
  return {
    id: "sg-x",
    name: "x",
    description: "",
    security_group_rules: [],
    ...over,
  };
}

describe("assembleSgSections", () => {
  it("preserves the given group order and maps id/name/description", () => {
    const sections = assembleSgSections([
      group({ id: "sg-web", name: "web", description: "web tier" }),
      group({ id: "sg-default", name: "default", description: "" }),
    ]);
    expect(sections.map((s) => s.id)).toEqual(["sg-web", "sg-default"]);
    expect(sections[0]).toMatchObject({ name: "web", description: "web tier" });
  });

  it("projects each embedded rule via the SG-detail mapper (direction/protocol/port/remote)", () => {
    const [section] = assembleSgSections([
      group({
        id: "sg-web",
        name: "web",
        security_group_rules: [
          {
            id: "r-80",
            direction: "ingress",
            protocol: "tcp",
            port_range_min: 80,
            port_range_max: 80,
            remote_ip_prefix: "0.0.0.0/0",
            remote_group_id: null,
            ethertype: "IPv4",
            description: "HTTP",
          },
        ],
      }),
    ]);
    expect(section.rules).toHaveLength(1);
    expect(section.rules[0]).toMatchObject({
      direction: "ingress",
      protocol: "tcp",
      portMin: 80,
      portMax: 80,
      remote: { kind: "cidr", cidr: "0.0.0.0/0" },
    });
  });

  it("resolves an intra-group (self) peer to the group's own name", () => {
    const [section] = assembleSgSections([
      group({
        id: "sg-default",
        name: "default",
        security_group_rules: [
          {
            id: "r-self",
            direction: "ingress",
            protocol: null,
            port_range_min: null,
            port_range_max: null,
            remote_ip_prefix: null,
            remote_group_id: "sg-default",
            ethertype: "IPv4",
            description: "",
          },
        ],
      }),
    ]);
    expect(section.rules[0].remote).toEqual({ kind: "group", group: "default", groupId: "sg-default", self: true });
  });

  it("resolves a cross-group peer name from a sibling fetched group", () => {
    const [web] = assembleSgSections([
      group({
        id: "sg-web",
        name: "web",
        security_group_rules: [
          {
            id: "r-peer",
            direction: "ingress",
            protocol: "tcp",
            port_range_min: 6379,
            port_range_max: 6379,
            remote_ip_prefix: null,
            remote_group_id: "sg-cache",
            ethertype: "IPv4",
            description: "",
          },
        ],
      }),
      group({ id: "sg-cache", name: "cache", security_group_rules: [] }),
    ]);
    expect(web.rules[0].remote).toEqual({ kind: "group", group: "cache", groupId: "sg-cache", self: false });
  });
});

/* ========================================================================== *
 * A group the project may not read is not a failed load
 * ========================================================================== */

describe("isUnreadable", () => {
  it("classifies Neutron's 404 SecurityGroupNotFound (a service-project group) as unreadable", () => {
    expect(isUnreadable(new ApiError("not found", 404))).toBe(true);
  });

  it("classifies a 403 the same way — policy, not outage", () => {
    expect(isUnreadable(new ApiError("forbidden", 403))).toBe(true);
  });

  it("leaves every other failure retryable", () => {
    expect(isUnreadable(new ApiError("boom", 500))).toBe(false);
    expect(isUnreadable(new ApiError("gateway", 502))).toBe(false);
    expect(isUnreadable(new TypeError("network down"))).toBe(false);
  });
});

describe("sgUnreadableNote", () => {
  it("says nothing when every group could be read", () => {
    expect(sgUnreadableNote(0, 3)).toBe("");
  });

  it("explains the whole section when NONE could be read", () => {
    expect(sgUnreadableNote(1, 0)).toBe(
      "This security group belongs to another project and can’t be shown here.",
    );
    expect(sgUnreadableNote(2, 0)).toBe(
      "These security groups belong to another project and can’t be shown here.",
    );
  });

  it("counts the remainder when some could be read", () => {
    expect(sgUnreadableNote(1, 2)).toBe(
      "1 more security group belongs to another project and can’t be shown here.",
    );
    expect(sgUnreadableNote(3, 1)).toBe(
      "3 more security groups belong to another project and can’t be shown here.",
    );
  });

  it("never offers a retry — the copy states a boundary, not a failure", () => {
    expect(sgUnreadableNote(2, 0).toLowerCase()).not.toContain("retry");
    expect(sgUnreadableNote(2, 0).toLowerCase()).not.toContain("couldn");
  });
});
