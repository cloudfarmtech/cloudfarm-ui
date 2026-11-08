/**
 * use-security-group-actions.test.ts — unit tests for the PURE write-action
 * helpers behind the Security Groups create / edit / delete actions (no React, no
 * network):
 *  - `buildCreateBody`  create values → Neutron POST body (name + desc only)
 *  - `buildEditPatch`   edit values → PUT patch
 *  - `failedDetail`     thrown Neutron error → per-row delete failure detail
 *
 * The delete RUNNER itself (`runDelete`) is a hook closure that drives the
 * operations store and issues real DELETEs, so its bulk partial-success
 * accounting is not exercised here. The one client-side delete guard that IS
 * pure (the default-group filter) lives in `canDelete` and is covered in
 * security-group-config.test.ts.
 *
 * `useSecurityGroupCreate` (section below): the create toast must report the
 * REAL count of returned `security_group_rules`, not a hard-coded "4" — the
 * Neutron mock returns 2 (IPv4 + IPv6 egress) and the test asserts the resolved
 * `successDescription` says "2", never "4".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

/* Partial mock: only `createSecurityGroup` is replaced — everything else (incl.
 * `buildCreateBody` callers above) keeps hitting the real, un-mocked module. */
vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return { ...actual, createSecurityGroup: vi.fn() };
});

/* `trackOperation` is replaced with a capture so the toast's resolved
 * `successDescription` can be read WITHOUT the real toast/poll machinery —
 * mirrors use-backup-actions.test.ts. */
vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return { ...actual, trackOperation: vi.fn() };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import * as neutron from "@/lib/openstack/neutron";
import { trackOperation, type TrackOperationConfig } from "@/lib/notifications";
import {
  type CreateSecurityGroupValues,
  buildCreateBody,
  buildEditPatch,
  failedDetail,
  useSecurityGroupCreate,
} from "./use-security-group-actions";

const mockCreateSecurityGroup = vi.mocked(neutron.createSecurityGroup);
const mockTrack = vi.mocked(trackOperation);

/** Resolve a `Resolvable<T, A>` (plain value or `(arg) => T`) the same way
 *  `trackOperation`'s internals do — used to read the toast copy the hook
 *  configured without running the real store/poll machinery. */
function resolveValue<T, A>(value: T | ((arg: A) => T), arg: A): T {
  return typeof value === "function" ? (value as (arg: A) => T)(arg) : value;
}

const NEUTRON_409 = JSON.stringify({
  NeutronError: {
    type: "SecurityGroupInUse",
    message: "Security Group d1e9 in use.",
    detail: "",
  },
});

const create = (over: Partial<CreateSecurityGroupValues> = {}): CreateSecurityGroupValues => ({
  name: "web-tier",
  description: "",
  ...over,
});

/* ===========================================================================
 * buildCreateBody — name + description only; `stateful` NEVER sent.
 * ========================================================================= */

describe("buildCreateBody", () => {
  it("trims the name and includes a trimmed non-empty description", () => {
    const body = buildCreateBody(create({ name: "  api-tier  ", description: "  public ingress " }));
    expect(body.name).toBe("api-tier");
    expect(body.description).toBe("public ingress");
  });

  it("omits the description when blank / whitespace", () => {
    expect("description" in buildCreateBody(create({ description: "   " }))).toBe(false);
  });

  it("NEVER sends `stateful` (Neutron default true is left implicit)", () => {
    expect("stateful" in buildCreateBody(create())).toBe(false);
  });

  it("carries only name (+ optional description) — no other keys", () => {
    expect(Object.keys(buildCreateBody(create({ description: "x" }))).sort()).toEqual(["description", "name"]);
    expect(Object.keys(buildCreateBody(create()))).toEqual(["name"]);
  });
});

/* ===========================================================================
 * buildEditPatch — trimmed name + raw description; never `stateful`.
 * ========================================================================= */

describe("buildEditPatch", () => {
  it("trims the name and passes the description through", () => {
    const patch = buildEditPatch({ name: "  db-tier ", description: "postgres only" });
    expect(patch.name).toBe("db-tier");
    expect(patch.description).toBe("postgres only");
  });

  it("emits exactly name + description (no `stateful`)", () => {
    const patch = buildEditPatch({ name: "n", description: "" });
    expect(Object.keys(patch).sort()).toEqual(["description", "name"]);
    expect("stateful" in patch).toBe(false);
  });
});

describe("buildEditPatch — the default group's name is not sent", () => {
  it("omits name entirely for a default group", () => {
    expect(buildEditPatch({ name: "default", description: "d" }, { isDefault: true })).toEqual({
      description: "d",
    });
  });

  it("sends the trimmed name for every other group", () => {
    expect(buildEditPatch({ name: "  web  ", description: "d" })).toEqual({
      name: "web",
      description: "d",
    });
  });

  it("treats a missing option as not-default", () => {
    expect(buildEditPatch({ name: "web", description: "d" }, {})).toEqual({
      name: "web",
      description: "d",
    });
  });
});

/* ===========================================================================
 * failedDetail — map a thrown error onto the per-row delete failure string.
 * ========================================================================= */

describe("failedDetail", () => {
  it("surfaces Neutron's verbatim message for a 409 SecurityGroupInUse", () => {
    expect(failedDetail(new ApiError("generic", 409, "unknown", NEUTRON_409))).toBe("Security Group d1e9 in use.");
  });

  it("falls back to the in-use hint for a 409 with no usable message", () => {
    expect(failedDetail(new ApiError("", 409, "unknown"))).toBe("failed — still in use by a port");
  });

  it("includes the status (+ message) for a non-409 ApiError", () => {
    const body = JSON.stringify({ NeutronError: { message: "Invalid combination." } });
    expect(failedDetail(new ApiError("generic", 400, "unknown", body))).toBe("failed — 400 Invalid combination.");
  });

  it("uses just the status for a non-409 ApiError with no usable message", () => {
    expect(failedDetail(new ApiError("", 500, "unavailable"))).toBe("failed — 500");
  });

  it("surfaces a plain Error message for a non-ApiError throw", () => {
    expect(failedDetail(new Error("network down"))).toBe("failed — network down");
  });

  it("falls back to a generic detail for an unrecognisable throw", () => {
    expect(failedDetail("boom")).toBe("failed — request failed");
  });
});

/* ===========================================================================
 * useSecurityGroupCreate — the success toast must report the REAL rule count
 * from the create response, never a hard-coded "4".
 * ========================================================================= */

/** Minimal rule fixture — direction/ethertype are the only fields the create
 *  response's default rules vary on; nothing else matters for a count. */
function rule(direction: "ingress" | "egress", ethertype: "IPv4" | "IPv6"): neutron.SecurityGroupRule {
  return {
    id: `${direction}-${ethertype}`,
    direction,
    protocol: null,
    port_range_min: null,
    port_range_max: null,
    remote_ip_prefix: null,
    ethertype,
  };
}

function setupCreate() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: qc }, children);
  }
  return renderHook(() => useSecurityGroupCreate(), { wrapper }).result;
}

describe("useSecurityGroupCreate — success toast rule count", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTrack.mockReturnValue({ id: "op-x", result: Promise.resolve({ id: "sg-1" }) } as never);
  });

  it("derives the toast description from the REAL returned rule count (2), not a hard-coded 4", async () => {
    mockCreateSecurityGroup.mockResolvedValue({
      security_group: {
        id: "sg-1",
        name: "web-tier",
        description: "",
        // The typical shape: exactly 2 default rules (IPv4 + IPv6 egress).
        security_group_rules: [rule("egress", "IPv4"), rule("egress", "IPv6")],
      },
    });

    const result = setupCreate();
    act(() => {
      result.current.launch({ name: "web-tier", description: "" });
    });

    const config = mockTrack.mock.calls[0][0] as TrackOperationConfig<{ id: string; ruleCount: number }>;
    const data = await config.run();
    expect(data).toEqual({ id: "sg-1", ruleCount: 2 });

    const description = resolveValue(config.successDescription, data);
    expect(description).toBe("web-tier is ready — it already has its 2 default rules.");
    expect(description).not.toContain("its 4 default rules");
  });

  it("derives a different count (5) just as faithfully — not coincidentally right at 2", async () => {
    mockCreateSecurityGroup.mockResolvedValue({
      security_group: {
        id: "sg-2",
        name: "db-tier",
        description: "",
        security_group_rules: [
          rule("ingress", "IPv4"),
          rule("ingress", "IPv6"),
          rule("egress", "IPv4"),
          rule("egress", "IPv6"),
          rule("ingress", "IPv4"),
        ],
      },
    });

    const result = setupCreate();
    act(() => {
      result.current.launch({ name: "db-tier", description: "" });
    });

    const config = mockTrack.mock.calls[0][0] as TrackOperationConfig<{ id: string; ruleCount: number }>;
    const data = await config.run();
    expect(data.ruleCount).toBe(5);
    expect(resolveValue(config.successDescription, data)).toBe(
      "db-tier is ready — it already has its 5 default rules.",
    );
  });
});
