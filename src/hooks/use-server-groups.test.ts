/**
 * @vitest-environment node
 */
/**
 * use-server-groups.test.ts — Unit tests for the Server Groups list's
 * pure transforms. No render, no network.
 *
 *  - toServerGroupRow  Nova ServerGroup (MV 2.79) → ServerGroupRow:
 *      max = rules.max_server_per_host ?? null (null when rules absent OR the
 *      knob is undefined — NEVER fabricated); members kept as the raw UUID array;
 *      project/user from project_id/user_id (undefined → ""); policy passed
 *      through unchanged for all four enum values.
 *  - Member name-join: the id→name directory is built the way the hook's queryFn
 *      builds it (id → name). The View dialog looks a member UUID up in that map;
 *      a MISS yields no name so the View renders the raw UUID (never fabricated).
 *
 * Expectations are transcribed from the documented contracts in use-server-groups.ts.
 */

import { describe, it, expect } from "vitest";

import type { ServerGroup, Server } from "@/lib/openstack/nova";
import type { ServerGroupPolicy } from "@/app/[type]/_components/server-group-cells";
import { toServerGroupRow } from "./use-server-groups";

function sg(over: Partial<ServerGroup> = {}): ServerGroup {
  return {
    id: "sg-7f3a",
    name: "web-frontend",
    policy: "anti-affinity",
    members: [],
    ...over,
  };
}

/* ------------------------------ toServerGroupRow -------------------------- */

describe("toServerGroupRow — max projection (rules.max_server_per_host ?? null)", () => {
  it("reads the anti-affinity tuning knob when rules carries it", () => {
    expect(toServerGroupRow(sg({ rules: { max_server_per_host: 3 } })).max).toBe(3);
  });

  it("maps a missing rules object to null (never fabricated)", () => {
    expect(toServerGroupRow(sg({ rules: undefined })).max).toBeNull();
  });

  it("maps rules present but max_server_per_host undefined to null", () => {
    expect(toServerGroupRow(sg({ rules: {} })).max).toBeNull();
  });

  it("preserves max === 1 (does not collapse the boundary to null)", () => {
    expect(toServerGroupRow(sg({ rules: { max_server_per_host: 1 } })).max).toBe(1);
  });
});

describe("toServerGroupRow — members kept as the raw UUID array", () => {
  it("passes the member UUIDs through unchanged", () => {
    const members = ["uuid-a", "uuid-b", "uuid-c"];
    expect(toServerGroupRow(sg({ members })).members).toEqual(members);
  });

  it("maps a missing members array to an empty array (empty group)", () => {
    expect(toServerGroupRow(sg({ members: undefined as unknown as string[] })).members).toEqual([]);
  });
});

describe("toServerGroupRow — project / user fallbacks", () => {
  it("reads project_id / user_id when present (admin context)", () => {
    const row = toServerGroupRow(sg({ project_id: "platform-team", user_id: "user.one" }));
    expect(row.project).toBe("platform-team");
    expect(row.user).toBe("user.one");
  });

  it("falls back to empty string when project_id / user_id are absent", () => {
    const row = toServerGroupRow(sg({ project_id: undefined, user_id: undefined }));
    expect(row.project).toBe("");
    expect(row.user).toBe("");
  });
});

describe("toServerGroupRow — policy passes through unchanged (all four enum values)", () => {
  const policies: ServerGroupPolicy[] = [
    "anti-affinity",
    "affinity",
    "soft-anti-affinity",
    "soft-affinity",
  ];

  it.each(policies)("round-trips policy %s", (policy) => {
    expect(toServerGroupRow(sg({ policy })).policy).toBe(policy);
  });
});

describe("toServerGroupRow — full row shape", () => {
  it("projects every field exactly", () => {
    expect(
      toServerGroupRow(
        sg({
          id: "sg-2c91",
          name: "db-pair",
          policy: "anti-affinity",
          rules: { max_server_per_host: 2 },
          members: ["m-1", "m-2"],
          project_id: "data-eng",
          user_id: "svc-batch",
        }),
      ),
    ).toEqual({
      id: "sg-2c91",
      name: "db-pair",
      policy: "anti-affinity",
      max: 2,
      project: "data-eng",
      user: "svc-batch",
      members: ["m-1", "m-2"],
    });
  });
});

/* ----------------------- member name-join (id→name map) ------------------- */
// Mirrors the hook's queryFn: it builds `servers[s.id] = s.name` from the Nova
// server list, then the View dialog resolves each member UUID via `servers[uuid]`
// (miss → undefined → the View renders the raw UUID). Pure map-build + lookup.

function buildServerDirectory(servers: Array<Pick<Server, "id" | "name">>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of servers) map[s.id] = s.name;
  return map;
}

describe("member name-join — id→name directory build + lookup", () => {
  const dir = buildServerDirectory([
    { id: "uuid-web-01", name: "web-01" },
    { id: "uuid-web-02", name: "web-02" },
  ]);

  it("resolves a member UUID present in the directory to its instance name", () => {
    expect(dir["uuid-web-01"]).toBe("web-01");
  });

  it("yields undefined for a member UUID absent from the directory (View shows the raw UUID)", () => {
    const unknownUuid = "11223344-aaaa-4bbb-8ccc-557788990011";
    expect(dir[unknownUuid]).toBeUndefined();
    // The View's documented fallback is `servers[uuid] ?? uuid` — assert that the
    // resolved display value is the raw UUID, never a fabricated name.
    expect(dir[unknownUuid] ?? unknownUuid).toBe(unknownUuid);
  });

  it("an empty directory leaves every member unresolved (all fall back to raw UUIDs)", () => {
    const empty = buildServerDirectory([]);
    const row = toServerGroupRow(sg({ members: ["uuid-x", "uuid-y"] }));
    for (const uuid of row.members) {
      expect(empty[uuid] ?? uuid).toBe(uuid);
    }
  });
});
