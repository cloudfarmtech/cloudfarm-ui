/**
 * use-security-group-detail.test.ts — unit tests for the Security Group
 * DETAIL data layer's PURE resolvers / mappers (no network):
 *  - `resolveRemote`               rule remote → {cidr|group(+self)|any} view-model
 *  - `toDetailRule`                Neutron rule → detail rule view-model
 *  - `assembleSecurityGroupView`   group + name map → detail view-model
 *  - `fmtDateTime`                 ISO → "07 Jun 2026, HH:MM"
 *
 * Plus the `pageState` mapping, exercised via `renderHook` with the reads mocked:
 * a 404 is `not-found`, but ANY OTHER failed primary read is `error` — the input
 * to the shared full-page `DetailLoadError` surface.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// PARTIAL mocks (importOriginal): keep every real export, override only the two
// reads the hook's queryFn issues + the scope source, so the query is enabled
// without a real session.
vi.mock("@/hooks/use-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-overview")>();
  return { ...actual, useScope: () => ({ projectId: "proj-1", region: "fra1" }) };
});
vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return {
    ...actual,
    getSecurityGroup: vi.fn(),
    listSecurityGroups: vi.fn(() => Promise.resolve({ security_groups: [] })),
  };
});

import type * as neutron from "@/lib/openstack/neutron";
import * as neutronReads from "@/lib/openstack/neutron";
import { ApiError } from "@/lib/api";
import {
  resolveRemote,
  toDetailRule,
  assembleSecurityGroupView,
  fmtDateTime,
  useSecurityGroupDetail,
} from "./use-security-group-detail";

const THIS = "sg-web";

function mkRule(over: Partial<neutron.SecurityGroupRule> = {}): neutron.SecurityGroupRule {
  return {
    id: "r-1",
    direction: "ingress",
    protocol: "tcp",
    port_range_min: 80,
    port_range_max: 80,
    remote_ip_prefix: null,
    remote_group_id: null,
    ethertype: "IPv4",
    ...over,
  };
}

function mkGroup(over: Partial<neutron.SecurityGroup> = {}): neutron.SecurityGroup {
  return {
    id: THIS,
    name: "web-tier",
    description: "public ingress",
    security_group_rules: [],
    shared: false,
    project_id: "proj-1",
    created_at: "2026-06-07T09:14:00Z",
    updated_at: "2026-06-08T10:20:00Z",
    ...over,
  };
}

/* -------------------------------- resolveRemote --------------------------- */

describe("resolveRemote", () => {
  it("CIDR → {kind:'cidr', cidr}", () => {
    expect(resolveRemote(mkRule({ remote_ip_prefix: "10.8.0.0/16" }), THIS)).toEqual({
      kind: "cidr",
      cidr: "10.8.0.0/16",
    });
  });

  it("peer group → {kind:'group', group:<name>, groupId, self:false}", () => {
    expect(resolveRemote(mkRule({ remote_group_id: "sg-db" }), THIS, { "sg-db": "db-tier" })).toEqual({
      kind: "group",
      group: "db-tier",
      groupId: "sg-db",
      self: false,
    });
  });

  it("intra-group → resolves to its own name with self:true", () => {
    expect(resolveRemote(mkRule({ remote_group_id: THIS }), THIS, { [THIS]: "web-tier" })).toEqual({
      kind: "group",
      group: "web-tier",
      groupId: THIS,
      self: true,
    });
  });

  it("falls back to the raw id only when the name is unknown", () => {
    expect(resolveRemote(mkRule({ remote_group_id: "sg-x" }), THIS, {})).toEqual({
      kind: "group",
      group: "sg-x",
      groupId: "sg-x",
      self: false,
    });
  });

  it("carries groupId through even when the name resolves — the cross-link target", () => {
    expect(resolveRemote(mkRule({ remote_group_id: "sg-db" }), THIS, { "sg-db": "db-tier" }).groupId).toBe("sg-db");
  });

  it("neither remote → {kind:'any'}", () => {
    expect(resolveRemote(mkRule(), THIS)).toEqual({ kind: "any" });
  });
});

/* -------------------------------- toDetailRule ---------------------------- */

describe("toDetailRule", () => {
  it("projects the full rule view-model, defaulting missing fields", () => {
    const rule = toDetailRule(
      mkRule({ id: "r-9", protocol: null, port_range_min: null, port_range_max: null, description: undefined }),
      THIS,
    );
    expect(rule).toEqual({
      id: "r-9",
      direction: "ingress",
      ether: "IPv4",
      protocol: null,
      portMin: null,
      portMax: null,
      remote: { kind: "any" },
      description: "",
    });
  });

  it("carries ICMP type/code in portMin/portMax untouched (label is a render concern)", () => {
    const rule = toDetailRule(mkRule({ protocol: "icmp", port_range_min: 8, port_range_max: 0 }), THIS);
    expect(rule).toMatchObject({ protocol: "icmp", portMin: 8, portMax: 0 });
  });
});

/* --------------------------- assembleSecurityGroupView -------------------- */

describe("assembleSecurityGroupView", () => {
  it("maps the group head, defaults, and embedded rules", () => {
    const view = assembleSecurityGroupView(
      mkGroup({ security_group_rules: [mkRule(), mkRule({ id: "r-2" })] }),
    );
    expect(view.id).toBe(THIS);
    expect(view.name).toBe("web-tier");
    expect(view.rules).toHaveLength(2);
    expect(view.project.id).toBe("proj-1");
  });

  it("flags the default group and falls back name → id when blank", () => {
    expect(assembleSecurityGroupView(mkGroup({ name: "default" })).isDefault).toBe(true);
    expect(assembleSecurityGroupView(mkGroup({ id: "sg-zz", name: "  " })).name).toBe("sg-zz");
  });

  it("resolves an intra-group rule remote to its own name", () => {
    const view = assembleSecurityGroupView(
      mkGroup({ name: "web-tier", security_group_rules: [mkRule({ remote_group_id: THIS })] }),
      { [THIS]: "web-tier" },
    );
    expect(view.rules[0].remote).toEqual({ kind: "group", group: "web-tier", groupId: THIS, self: true });
  });
});

/* -------------------------------- fmtDateTime ----------------------------- */

describe("fmtDateTime", () => {
  it("formats an ISO timestamp as 'DD Mon YYYY, HH:MM'", () => {
    const out = fmtDateTime("2026-06-07T09:14:00Z");
    expect(out).toMatch(/^07 Jun 2026, \d{2}:\d{2}$/);
  });

  it("returns a dash for null / undefined / unparseable input", () => {
    expect(fmtDateTime(null)).toBe("—");
    expect(fmtDateTime(undefined)).toBe("—");
    expect(fmtDateTime("nope")).toBe("—");
  });
});

/* ---------------------------- pageState mapping --------------------------- */

describe("useSecurityGroupDetail — pageState", () => {
  function makeWrapper() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
      return React.createElement(QueryClientProvider, { client: qc }, children);
    };
  }

  function renderDetail() {
    return renderHook(() => useSecurityGroupDetail(THIS), { wrapper: makeWrapper() });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(neutronReads.listSecurityGroups).mockResolvedValue({ security_groups: [] });
  });

  it("a successful primary read is 'ready'", async () => {
    vi.mocked(neutronReads.getSecurityGroup).mockResolvedValue({ security_group: mkGroup() });
    const r = renderDetail();
    await waitFor(() => expect(r.result.current.pageState).toBe("ready"), { timeout: 5000 });
  });

  it("a 404 on the primary read is 'not-found'", async () => {
    vi.mocked(neutronReads.getSecurityGroup).mockRejectedValue(new ApiError("nope", 404));
    const r = renderDetail();
    await waitFor(() => expect(r.result.current.pageState).toBe("not-found"), { timeout: 5000 });
  });

  it("a 500 on the primary read is 'error', NOT 'not-found'", async () => {
    // A transient service fault must reach the shared full-page DetailLoadError
    // (heading + Retry), never DetailNotFound's "it may have been deleted" —
    // which both misinforms the operator and offers no way to recover.
    vi.mocked(neutronReads.getSecurityGroup).mockRejectedValue(new ApiError("boom", 500));
    const r = renderDetail();
    await waitFor(() => expect(r.result.current.pageState).toBe("error"), { timeout: 5000 });
  });

  it("a transport failure (status 0) on the primary read is 'error'", async () => {
    vi.mocked(neutronReads.getSecurityGroup).mockRejectedValue(new ApiError("offline", 0));
    const r = renderDetail();
    await waitFor(() => expect(r.result.current.pageState).toBe("error"), { timeout: 5000 });
  });
});
